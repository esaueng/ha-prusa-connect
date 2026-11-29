// Package userpresets keeps each person's own print and filament presets on
// the server, in one file of the module's data directory.
//
// A person's own preset is a vendor or saved preset and the settings changed
// over it. A job never names one: the page sends the base preset's id and the
// settings as overrides. Only the person who made a preset reads or changes
// it (ADR-20261129-qy3 rule 8).
//
// The page names each preset. A write of an id the person has no preset
// under makes one, and a write of one the person has changes it, so the same
// write sent again is the same write. A deleted id is remembered, so a write
// sent before the delete and arriving after it makes nothing.
//
// Every change holds the store's lock while it writes the file, and is made
// in memory only once the file is written. So a create and the check of how
// many presets the person keeps are one step, and a write that fails changes
// nothing.
package userpresets

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"

	"github.com/prusa3d/server-slicing/internal/install"
	"github.com/prusa3d/server-slicing/internal/presets"
)

const (
	// MaxPerPerson is how many presets one person keeps.
	MaxPerPerson = 32
	// MaxName is the longest name of a preset, in characters.
	MaxName = 60
	// MaxBytes is the largest preset, as the JSON of its kind, name, base and
	// values.
	MaxBytes = 8 << 10
	// MaxID is the longest id of a preset, in bytes.
	MaxID = 64
	// MaxDeleted is how many deleted ids of one person the store remembers.
	MaxDeleted = 256

	file = "user-presets.json"
)

var (
	// ErrNotFound is a preset that is not there, or is another person's.
	ErrNotFound = errors.New("there is no such preset")
	// ErrDeleted is a write of an id the person deleted.
	ErrDeleted = errors.New("the preset was deleted, and its id is not used again")
	// ErrAlreadyMoved is a legacy discard of a preset the store already has.
	ErrAlreadyMoved = errors.New("the preset has already moved to the server")
	// ErrFull is a create past the presets one person keeps.
	ErrFull = fmt.Errorf("a person keeps at most %d presets", MaxPerPerson)
	// ErrTooLarge is a preset larger than MaxBytes.
	ErrTooLarge = fmt.Errorf("a preset is at most %d bytes", MaxBytes)
	// ErrInvalid is a preset or an id the store does not take.
	ErrInvalid = errors.New("the preset is not one the store takes")
	// ErrStore is a file the store could not write.
	ErrStore = errors.New("the presets could not be written")
)

// Draft is a preset as a person sends it.
type Draft struct {
	Kind presets.Kind `json:"kind"`
	Name string       `json:"name"`
	// Base is the id of the vendor or saved preset it is made over.
	Base   string            `json:"base"`
	Values map[string]string `json:"values"`
}

// Preset is one preset as the store keeps it.
type Preset struct {
	Draft

	ID string `json:"id"`
}

// record is a preset with the person it belongs to.
type record struct {
	Preset

	By string `json:"by"`
}

// held is the file: every preset, and the ids each person deleted, the
// newest last.
type held struct {
	Presets []record            `json:"presets"`
	Deleted map[string][]string `json:"deleted,omitempty"`
}

// Store is every person's presets.
type Store struct {
	path  string
	write func(name string, data []byte) error

	mu   sync.Mutex
	held held
}

// Open reads the presets kept in dir.
func Open(dir string) (*Store, error) {
	store := &Store{path: filepath.Join(dir, file), write: install.WriteFileAtomic}

	data, err := os.ReadFile(store.path)
	if errors.Is(err, os.ErrNotExist) {
		return store, nil
	}

	if err != nil {
		return nil, fmt.Errorf("read %s: %w", file, err)
	}

	// A build before the deleted ids were kept wrote the presets alone, as
	// an array. It is read as presets with no deleted ids, and the next
	// write writes the file as it is now.
	if trimmed := bytes.TrimSpace(data); len(trimmed) > 0 && trimmed[0] == '[' {
		err = json.Unmarshal(trimmed, &store.held.Presets)
	} else {
		err = json.Unmarshal(data, &store.held)
	}

	if err != nil {
		return nil, fmt.Errorf("read %s: %w", file, err)
	}

	return store, nil
}

// Checked answers the draft with its name trimmed and no values as an empty
// set, or why the store does not take it. What the settings may be is the
// catalog's to say.
func (d Draft) Checked() (Draft, error) {
	d.Name = strings.TrimSpace(d.Name)
	if d.Values == nil {
		d.Values = map[string]string{}
	}

	if d.Kind != presets.Print && d.Kind != presets.Filament {
		return d, fmt.Errorf("%w: a preset is a print or a filament preset", ErrInvalid)
	}

	if d.Name == "" || utf8.RuneCountInString(d.Name) > MaxName || strings.ContainsFunc(d.Name, unicode.IsControl) {
		return d, fmt.Errorf("%w: a name is 1 to %d characters, with no control character", ErrInvalid, MaxName)
	}

	data, err := json.Marshal(d)
	if err != nil {
		return d, fmt.Errorf("%w: %w", ErrInvalid, err)
	}

	if len(data) > MaxBytes {
		return d, ErrTooLarge
	}

	return d, nil
}

// CheckID refuses an id that is empty, too long, or holds a character other
// than a letter, a digit, a hyphen, a dot or an underscore.
func CheckID(id string) error {
	if id == "" || len(id) > MaxID || strings.ContainsFunc(id, func(r rune) bool {
		return (r < 'a' || r > 'z') && (r < 'A' || r > 'Z') && (r < '0' || r > '9') && !strings.ContainsRune("-._", r)
	}) {
		return fmt.Errorf("%w: an id is 1 to %d letters, digits, hyphens, dots and underscores", ErrInvalid, MaxID)
	}

	return nil
}

// List answers the person's presets, in the order they were made.
func (s *Store) List(by string) []Preset {
	s.mu.Lock()
	defer s.mu.Unlock()

	out := []Preset{}

	for _, kept := range s.held.Presets {
		if kept.By == by {
			out = append(out, kept.copied())
		}
	}

	return out
}

// Put writes the draft as the person's preset id, and answers whether it
// made the preset now. An id the person has no preset under is made, unless
// the person deleted it or keeps as many presets as there may be. Writing
// the same draft again changes nothing, so a retry is safe.
//
// With createOnly, an id the person has a preset under is answered as it is
// and nothing is written. A preset moved from elsewhere is put so, and a
// move that arrives late leaves alone what the person changed since.
func (s *Store) Put(by, id string, draft Draft, createOnly bool) (Preset, bool, error) {
	if err := CheckID(id); err != nil {
		return Preset{}, false, err
	}

	draft, err := draft.Checked()
	if err != nil {
		return Preset{}, false, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	next := s.held
	next.Presets = slices.Clone(s.held.Presets)

	if at := s.find(by, id); at >= 0 {
		if createOnly {
			return s.held.Presets[at].copied(), false, nil
		}

		next.Presets[at].Draft = draft

		if err = s.save(next); err != nil {
			return Preset{}, false, err
		}

		return next.Presets[at].copied(), false, nil
	}

	if slices.Contains(s.held.Deleted[by], id) {
		return Preset{}, false, ErrDeleted
	}

	kept := 0

	for _, one := range s.held.Presets {
		if one.By == by {
			kept++
		}
	}

	if kept >= MaxPerPerson {
		return Preset{}, false, ErrFull
	}

	made := record{Preset: Preset{Draft: draft, ID: id}, By: by}
	next.Presets = append(next.Presets, made)

	if err = s.save(next); err != nil {
		return Preset{}, false, err
	}

	return made.copied(), true, nil
}

// Delete removes one of the person's presets and remembers its id, so a
// write of it that arrives later makes nothing.
func (s *Store) Delete(by, id string) error {
	return s.delete(by, id, false)
}

// DiscardLegacy remembers the id of a preset that has not moved.
func (s *Store) DiscardLegacy(by, id string) error {
	if err := CheckID(id); err != nil {
		return err
	}
	if suffix, moved := strings.CutPrefix(id, "moved-"); !moved || suffix == "" {
		return fmt.Errorf("%w: a legacy preset id starts with moved-", ErrInvalid)
	}

	return s.delete(by, id, true)
}

// WasDeleted reports whether the person discarded or deleted the id.
func (s *Store) WasDeleted(by, id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()

	return slices.Contains(s.held.Deleted[by], id)
}

func (s *Store) delete(by, id string, legacy bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	at := s.find(by, id)
	switch {
	case legacy && at >= 0:
		return ErrAlreadyMoved
	case !legacy && at < 0:
		return ErrNotFound
	case legacy && slices.Contains(s.held.Deleted[by], id):
		return nil
	}

	deleted := append(slices.Clone(s.held.Deleted[by]), id)
	if len(deleted) > MaxDeleted {
		deleted = deleted[len(deleted)-MaxDeleted:]
	}

	next := held{
		Presets: s.held.Presets,
		Deleted: maps.Clone(s.held.Deleted),
	}
	if at >= 0 {
		next.Presets = slices.Delete(slices.Clone(s.held.Presets), at, at+1)
	}
	if next.Deleted == nil {
		next.Deleted = map[string][]string{}
	}

	next.Deleted[by] = deleted

	return s.save(next)
}

// find answers where the person's preset is, or -1. Two people may name a
// preset alike, and each has their own.
func (s *Store) find(by, id string) int {
	return slices.IndexFunc(s.held.Presets, func(kept record) bool { return kept.By == by && kept.ID == id })
}

// save writes the file and takes it as the store's once it is written. The
// caller holds the lock.
func (s *Store) save(next held) error {
	data, err := json.Marshal(next)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrStore, err)
	}

	if err = s.write(s.path, data); err != nil {
		return fmt.Errorf("%w: %w", ErrStore, err)
	}

	s.held = next

	return nil
}

// copied is the preset with values of its own, so a caller cannot change
// what the store holds.
func (r record) copied() Preset {
	out := r.Preset
	out.Values = make(map[string]string, len(r.Values))
	maps.Copy(out.Values, r.Values)

	return out
}
