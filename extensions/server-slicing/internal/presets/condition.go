package presets

import (
	"cmp"
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/prusa3d/server-slicing/internal/options"
)

// The conditions of a vendor bundle are boolean expressions of PrusaSlicer's
// placeholder language, such as
//
//	printer_notes=~/.*PRINTER_MODEL_MK4S.*/ and nozzle_diameter[0]==0.4
//
// evaluate reads the part of that language a condition uses: and, or, not
// and !, the comparisons, regular expression matches, parentheses, numbers,
// strings, true and false, and variables with an index. PrusaSlicer treats a
// condition it cannot evaluate as true, and so does Compatible.

// floatEpsilon is how near two numbers are equal, as compare_op has it.
const floatEpsilon = 1e-8

// errCondition is a condition that cannot be evaluated.
var errCondition = errors.New("the condition cannot be evaluated")

// valueType is the type of one value of the expression.
type valueType int

const (
	typeBool valueType = iota + 1
	typeInt
	typeFloat
	typeString
)

type value struct {
	kind valueType
	b    bool
	i    int64
	f    float64
	s    string
}

func (v value) numeric() bool { return v.kind == typeInt || v.kind == typeFloat }

func (v value) float() float64 {
	if v.kind == typeInt {
		return float64(v.i)
	}

	return v.f
}

// text is the value as PrusaSlicer's to_string writes it.
func (v value) text() string {
	switch v.kind {
	case typeBool:
		if v.b {
			return "true"
		}

		return "false"
	case typeInt:
		return strconv.FormatInt(v.i, 10)
	case typeFloat:
		return strconv.FormatFloat(v.f, 'g', -1, 64)
	case typeString:
	}

	return v.s
}

// Variables answers the setting a condition names, as the config text holds
// it.
type Variables func(name string) (string, bool)

// evaluate answers a condition over the variables.
func evaluate(condition string, vars Variables) (bool, error) {
	parser := &parser{text: condition, vars: vars}

	result, err := parser.or()
	if err != nil {
		return false, err
	}

	parser.space()

	if parser.at != len(parser.text) {
		return false, fmt.Errorf("%w: text after the expression at %d", errCondition, parser.at)
	}

	if result.kind != typeBool {
		return false, fmt.Errorf("%w: the condition is not true or false", errCondition)
	}

	return result.b, nil
}

type parser struct {
	text string
	at   int
	vars Variables
}

func (p *parser) space() {
	for p.at < len(p.text) && strings.ContainsRune(" \t\r\n", rune(p.text[p.at])) {
		p.at++
	}
}

// take consumes token when the text continues with it.
func (p *parser) take(token string) bool {
	p.space()

	if !strings.HasPrefix(p.text[p.at:], token) {
		return false
	}

	// A keyword is a whole word.
	if isWordByte(token[len(token)-1]) && p.at+len(token) < len(p.text) && isWordByte(p.text[p.at+len(token)]) {
		return false
	}

	p.at += len(token)

	return true
}

func isWordByte(c byte) bool {
	return c == '_' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
}

func (p *parser) or() (value, error) {
	return p.logical(p.and, func(a, b bool) bool { return a || b }, "or", "||")
}

func (p *parser) and() (value, error) {
	return p.logical(p.equality, func(a, b bool) bool { return a && b }, "and", "&&")
}

// logical reads operands with one of the operators between them, each of
// them true or false.
func (p *parser) logical(
	operand func() (value, error),
	combine func(a, b bool) bool,
	operators ...string,
) (value, error) {
	left, err := operand()
	if err != nil {
		return value{}, err
	}

	for slices.ContainsFunc(operators, p.take) {
		right, rightErr := operand()
		if rightErr != nil {
			return value{}, rightErr
		}

		if left.kind != typeBool || right.kind != typeBool {
			return value{}, fmt.Errorf("%w: %s of a value that is not true or false", errCondition, operators[0])
		}

		left = value{kind: typeBool, b: combine(left.b, right.b)}
	}

	return left, nil
}

func (p *parser) equality() (value, error) {
	left, err := p.relational()
	if err != nil {
		return value{}, err
	}

	for {
		switch {
		case p.take("=="):
			left, err = p.compareWith(left, '=', false)
		case p.take("!="), p.take("<>"):
			left, err = p.compareWith(left, '=', true)
		case p.take("=~"):
			left, err = p.match(left, false)
		case p.take("!~"):
			left, err = p.match(left, true)
		default:
			return left, nil
		}

		if err != nil {
			return value{}, err
		}
	}
}

func (p *parser) compareWith(left value, op byte, invert bool) (value, error) {
	right, err := p.relational()
	if err != nil {
		return value{}, err
	}

	return compare(left, right, op, invert)
}

func (p *parser) relational() (value, error) {
	left, err := p.additive()
	if err != nil {
		return value{}, err
	}

	for {
		var (
			op     byte
			invert bool
		)

		p.space()

		switch {
		case strings.HasPrefix(p.text[p.at:], "<>"):
			return left, nil
		case p.take("<="):
			op, invert = '>', true
		case p.take(">="):
			op, invert = '<', true
		case p.take("<"):
			op = '<'
		case p.take(">"):
			op = '>'
		default:
			return left, nil
		}

		right, rightErr := p.additive()
		if rightErr != nil {
			return value{}, rightErr
		}

		if left, err = compare(left, right, op, invert); err != nil {
			return value{}, err
		}
	}
}

// additive and multiplicative read + - and * / %, with the precedence and
// the arithmetic of PlaceholderParser.cpp: two whole numbers stay whole, a
// float on either side makes a float, and + joins a string.
func (p *parser) additive() (value, error) {
	left, err := p.multiplicative()
	if err != nil {
		return value{}, err
	}

	for {
		p.space()

		if p.at >= len(p.text) || (p.text[p.at] != '+' && p.text[p.at] != '-') {
			return left, nil
		}

		op := p.text[p.at]
		p.at++

		right, rightErr := p.multiplicative()
		if rightErr != nil {
			return value{}, rightErr
		}

		if left, err = arithmetic(left, right, op); err != nil {
			return value{}, err
		}
	}
}

func (p *parser) multiplicative() (value, error) {
	left, err := p.unary()
	if err != nil {
		return value{}, err
	}

	for {
		p.space()

		if p.at >= len(p.text) || !strings.ContainsRune("*/%", rune(p.text[p.at])) {
			return left, nil
		}

		op := p.text[p.at]
		p.at++

		right, rightErr := p.unary()
		if rightErr != nil {
			return value{}, rightErr
		}

		if left, err = arithmetic(left, right, op); err != nil {
			return value{}, err
		}
	}
}

func arithmetic(left, right value, op byte) (value, error) {
	if op == '+' && (left.kind == typeString || right.kind == typeString) {
		return value{kind: typeString, s: left.text() + right.text()}, nil
	}

	if !left.numeric() || !right.numeric() {
		return value{}, fmt.Errorf("%w: %c of a value that is not a number", errCondition, op)
	}

	if (op == '/' || op == '%') && right.float() == 0 {
		return value{}, fmt.Errorf("%w: division by zero", errCondition)
	}

	if left.kind == typeInt && right.kind == typeInt {
		out := map[byte]func(a, b int64) int64{
			'+': func(a, b int64) int64 { return a + b }, '-': func(a, b int64) int64 { return a - b },
			'*': func(a, b int64) int64 { return a * b }, '/': func(a, b int64) int64 { return a / b },
			'%': func(a, b int64) int64 { return a % b },
		}[op](left.i, right.i)

		return value{kind: typeInt, i: out}, nil
	}

	a, b := left.float(), right.float()
	out := map[byte]float64{'+': a + b, '-': a - b, '*': a * b, '%': math.Mod(a, b)}[op]

	if op == '/' {
		out = a / b
	}

	return value{kind: typeFloat, f: out}, nil
}

// compare is compare_op of PlaceholderParser.cpp: numbers by value, a float
// equal within floatEpsilon, two booleans for equality only, and anything
// beside a string as text.
func compare(left, right value, op byte, invert bool) (value, error) {
	var result bool

	switch {
	case left.numeric() && right.numeric():
		result = compareNumbers(left, right, op)
	case left.kind == typeBool && right.kind == typeBool:
		if op != '=' {
			return value{}, fmt.Errorf("%w: true and false cannot be ordered", errCondition)
		}

		result = left.b == right.b
	case left.kind == typeString || right.kind == typeString:
		result = order(strings.Compare(left.text(), right.text()), op)
	default:
		return value{}, fmt.Errorf("%w: the two sides cannot be compared", errCondition)
	}

	return value{kind: typeBool, b: result != invert}, nil
}

func compareNumbers(left, right value, op byte) bool {
	if left.kind == typeInt && right.kind == typeInt {
		return order(cmp.Compare(left.i, right.i), op)
	}

	if op == '=' {
		return math.Abs(left.float()-right.float()) < floatEpsilon
	}

	return order(cmp.Compare(left.float(), right.float()), op)
}

// order answers whether a comparison's result is the one op asks for.
func order(compared int, op byte) bool {
	switch op {
	case '=':
		return compared == 0
	case '<':
		return compared < 0
	default:
		return compared > 0
	}
}

// match is regex_op: the whole string against the pattern, where a dot also
// matches a new line, as Boost's Perl syntax does.
func (p *parser) match(left value, invert bool) (value, error) {
	p.space()

	if p.at >= len(p.text) || p.text[p.at] != '/' {
		return value{}, fmt.Errorf("%w: a regular expression must follow =~ and !~", errCondition)
	}

	var pattern strings.Builder

	end := p.at + 1
	for ; end < len(p.text) && p.text[end] != '/'; end++ {
		if p.text[end] == '\\' && end+1 < len(p.text) {
			pattern.WriteByte('\\')
			end++
		}

		pattern.WriteByte(p.text[end])
	}

	if end >= len(p.text) {
		return value{}, fmt.Errorf("%w: a regular expression that never ends", errCondition)
	}

	p.at = end + 1

	if left.kind != typeString {
		return value{}, fmt.Errorf("%w: the left side of a match must be text", errCondition)
	}

	compiled, err := compiled(pattern.String())
	if err != nil {
		return value{}, fmt.Errorf("%w: %w", errCondition, err)
	}

	return value{kind: typeBool, b: compiled.MatchString(left.s) != invert}, nil
}

// patterns caches the compiled regular expressions, which a bundle repeats
// thousands of times.
var patterns sync.Map //nolint:gochecknoglobals // a cache of pure values, safe to share.

func compiled(pattern string) (*regexp.Regexp, error) {
	if held, ok := patterns.Load(pattern); ok {
		if re, isRegexp := held.(*regexp.Regexp); isRegexp {
			return re, nil
		}
	}

	re, err := regexp.Compile(`(?s)\A(?:` + pattern + `)\z`)
	if err != nil {
		return nil, err
	}

	patterns.Store(pattern, re)

	return re, nil
}

func (p *parser) unary() (value, error) {
	p.space()

	switch {
	case p.take("("):
		inner, err := p.or()
		if err != nil {
			return value{}, err
		}

		if !p.take(")") {
			return value{}, fmt.Errorf("%w: a parenthesis that is never closed", errCondition)
		}

		return inner, nil
	case p.take("not"), p.take("!"):
		inner, err := p.unary()
		if err != nil {
			return value{}, err
		}

		if inner.kind != typeBool {
			return value{}, fmt.Errorf("%w: not of a value that is not true or false", errCondition)
		}

		return value{kind: typeBool, b: !inner.b}, nil
	case p.take("-"):
		inner, err := p.unary()
		if err != nil {
			return value{}, err
		}

		return negative(inner)
	}

	return p.operand()
}

func negative(inner value) (value, error) {
	switch inner.kind {
	case typeInt:
		return value{kind: typeInt, i: -inner.i}, nil
	case typeFloat:
		return value{kind: typeFloat, f: -inner.f}, nil
	case typeBool, typeString:
	}

	return value{}, fmt.Errorf("%w: a minus before a value that is not a number", errCondition)
}

// operand reads a literal or a variable.
func (p *parser) operand() (value, error) {
	switch {
	case p.take("true"):
		return value{kind: typeBool, b: true}, nil
	case p.take("false"):
		return value{kind: typeBool}, nil
	case p.at >= len(p.text):
		return value{}, fmt.Errorf("%w: the expression ends early", errCondition)
	}

	c := p.text[p.at]

	switch {
	case c == '"':
		text, next, err := quoted(p.text, p.at)
		if err != nil {
			return value{}, fmt.Errorf("%w: %w", errCondition, err)
		}

		p.at = next

		return value{kind: typeString, s: text}, nil
	case c >= '0' && c <= '9' || c == '.':
		return p.number()
	case c == '_' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'):
		return p.variable()
	}

	return value{}, fmt.Errorf("%w: unexpected %q at %d", errCondition, c, p.at)
}

func (p *parser) number() (value, error) {
	start := p.at
	for p.at < len(p.text) && (p.text[p.at] >= '0' && p.text[p.at] <= '9' || p.text[p.at] == '.' ||
		p.text[p.at] == 'e' || p.text[p.at] == 'E' ||
		((p.text[p.at] == '-' || p.text[p.at] == '+') && (p.text[p.at-1] == 'e' || p.text[p.at-1] == 'E'))) {
		p.at++
	}

	text := p.text[start:p.at]

	if !strings.ContainsAny(text, ".eE") {
		whole, err := strconv.ParseInt(text, 10, 32)
		if err == nil {
			return value{kind: typeInt, i: whole}, nil
		}
	}

	number, err := strconv.ParseFloat(text, 64)
	if err != nil {
		return value{}, fmt.Errorf("%w: %q is not a number", errCondition, text)
	}

	return value{kind: typeFloat, f: number}, nil
}

func (p *parser) variable() (value, error) {
	start := p.at
	for p.at < len(p.text) && isWordByte(p.text[p.at]) {
		p.at++
	}

	name := p.text[start:p.at]
	index := -1

	if p.take("[") {
		p.space()

		at := p.at
		for p.at < len(p.text) && p.text[p.at] >= '0' && p.text[p.at] <= '9' {
			p.at++
		}

		n, err := strconv.Atoi(p.text[at:p.at])
		if err != nil || !p.take("]") {
			return value{}, fmt.Errorf("%w: the index of %s is not a whole number", errCondition, name)
		}

		index = n
	}

	return lookup(name, index, p.vars)
}

// lookup reads one variable, typed as PrusaSlicer defines the setting.
func lookup(name string, index int, vars Variables) (value, error) {
	text, found := vars(name)
	if !found {
		return value{}, fmt.Errorf("%w: %s is not a variable", errCondition, name)
	}

	kind, vector := options.KindString, false

	switch name {
	case "printer_preset", "print_preset", "filament_preset", "physical_printer_preset":
	case "num_extruders":
		kind = options.KindInt
	default:
		option, known := options.Setting(name)
		if !known {
			return value{}, fmt.Errorf("%w: %s is not a setting the module knows", errCondition, name)
		}

		kind, vector = option.Kind, option.Vector
	}

	if vector != (index >= 0) {
		return value{}, fmt.Errorf("%w: %s needs an index exactly when it holds a list", errCondition, name)
	}

	if vector {
		items, err := elements(kind, text)
		if err != nil {
			return value{}, err
		}

		if index >= len(items) {
			return value{}, fmt.Errorf("%w: %s has no item %d", errCondition, name, index)
		}

		text = items[index]
	} else if kind == options.KindString {
		text = unescapeString(text)
	}

	return typed(kind, text)
}

// elements splits a list setting into its items.
func elements(kind options.Kind, text string) ([]string, error) {
	if kind == options.KindString {
		items, err := splitList(text)
		if err != nil {
			return nil, fmt.Errorf("%w: %w", errCondition, err)
		}

		return items, nil
	}

	var items []string
	for item := range strings.SplitSeq(text, ",") {
		items = append(items, strings.TrimSpace(item))
	}

	return items, nil
}

func typed(kind options.Kind, text string) (value, error) {
	switch kind {
	case options.KindBool:
		switch text {
		case "1", "true":
			return value{kind: typeBool, b: true}, nil
		case "0", "false":
			return value{kind: typeBool}, nil
		}
	case options.KindInt:
		whole, err := strconv.ParseInt(text, 10, 64)
		if err == nil {
			return value{kind: typeInt, i: whole}, nil
		}
	case options.KindFloat, options.KindPercent, options.KindFloatOrPercent:
		number, err := strconv.ParseFloat(strings.TrimSuffix(text, "%"), 64)
		if err == nil {
			return value{kind: typeFloat, f: number}, nil
		}
	case options.KindEnum, options.KindString:
		return value{kind: typeString, s: text}, nil
	case options.KindPoint:
	}

	return value{}, fmt.Errorf("%w: %q cannot be read as the setting's kind", errCondition, text)
}
