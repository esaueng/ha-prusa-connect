// Package userpresets keeps each person's own print and filament presets on
// the server, in one file of the module's data directory.
//
// A person's own preset is a vendor or saved preset and the settings changed
// over it. A job never names one: the page sends the base preset's id and the
// settings as overrides. Only the person who made a preset reads or changes
// it (ADR-20261129-qy3 rule 8).
//
// Every change holds the store's lock while it writes the file, and is made
// in memory only once the file is written. So a create and the check of how
// many presets the person keeps are one step, and a write that fails changes
// nothing.
package userpresets

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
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
	// MaxKey is the longest idempotency key, in bytes.
	MaxKey = 128

	file = "user-presets.json"
	// idBytes is how many random bytes name a preset.
	idBytes = 6
)

var (
	// ErrNotFound is a preset that is not there, or is another person's.
	ErrNotFound = errors.New("there is no such preset")
	// ErrFull is a create past the presets one person keeps.
	ErrFull = fmt.Errorf("a person keeps at most %d presets", MaxPerPerson)
	// ErrKeyReused is an idempotency key sent again with another preset.
	ErrKeyReused = errors.New("the idempotency key was sent before with another preset")
	// ErrTooLarge is a preset larger than MaxBytes.
	ErrTooLarge = fmt.Errorf("a preset is at most %d bytes", MaxBytes)
	// ErrInvalid is a preset or a key the store does not take.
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

// record is a preset with the person it belongs to and the request that
// made it.
type record struct {
	Preset

	By string `json:"by"`
	// Key is the idempotency key of the create, and Sum the hash of the
	// preset that create sent.
	Key string `json:"key"`
	Sum string `json:"sum"`
}

// Store is every person's presets.
type Store struct {
	path  string
	write func(name string, data []byte) error

	mu      sync.Mutex
	records []record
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

	if err = json.Unmarshal(data, &store.records); err != nil {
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

// CheckKey refuses an idempotency key that is empty, too long, or holds a
// character that is not printable ASCII.
func CheckKey(key string) error {
	if key == "" || len(key) > MaxKey || strings.ContainsFunc(key, func(r rune) bool { return r < '!' || r > '~' }) {
		return fmt.Errorf("%w: an idempotency key is 1 to %d printable ASCII characters", ErrInvalid, MaxKey)
	}

	return nil
}

// List answers the person's presets, in the order they were made.
func (s *Store) List(by string) []Preset {
	s.mu.Lock()
	defer s.mu.Unlock()

	out := []Preset{}

	for _, held := range s.records {
		if held.By == by {
			out = append(out, held.copied())
		}
	}

	return out
}

// Create makes a preset of the person's, or answers the one an earlier create
// with the same key made, and whether it made one now. The key is the
// person's: another person's key never names this person's preset.
func (s *Store) Create(by, key string, draft Draft) (Preset, bool, error) {
	if err := CheckKey(key); err != nil {
		return Preset{}, false, err
	}

	draft, err := draft.Checked()
	if err != nil {
		return Preset{}, false, err
	}

	sum := sumOf(draft)

	s.mu.Lock()
	defer s.mu.Unlock()

	kept := 0

	for _, held := range s.records {
		if held.By != by {
			continue
		}

		if held.Key == key {
			if held.Sum != sum {
				return Preset{}, false, ErrKeyReused
			}

			return held.copied(), false, nil
		}

		kept++
	}

	if kept >= MaxPerPerson {
		return Preset{}, false, ErrFull
	}

	made := record{Preset: Preset{Draft: draft, ID: newID()}, By: by, Key: key, Sum: sum}
	if err = s.save(append(slices.Clip(s.records), made)); err != nil {
		return Preset{}, false, err
	}

	return made.copied(), true, nil
}

// Put writes a new draft over one of the person's presets. Writing the same
// draft again changes nothing, so a retry is safe.
func (s *Store) Put(by, id string, draft Draft) (Preset, error) {
	draft, err := draft.Checked()
	if err != nil {
		return Preset{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	at := s.find(by, id)
	if at < 0 {
		return Preset{}, ErrNotFound
	}

	next := slices.Clone(s.records)
	next[at].Draft = draft

	if err = s.save(next); err != nil {
		return Preset{}, err
	}

	return next[at].copied(), nil
}

// Delete removes one of the person's presets.
func (s *Store) Delete(by, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	at := s.find(by, id)
	if at < 0 {
		return ErrNotFound
	}

	return s.save(slices.Delete(slices.Clone(s.records), at, at+1))
}

// find answers where the person's preset is, or -1.
func (s *Store) find(by, id string) int {
	return slices.IndexFunc(s.records, func(held record) bool { return held.By == by && held.ID == id })
}

// save writes records and takes them as the store's once they are written.
// The caller holds the lock.
func (s *Store) save(records []record) error {
	data, err := json.Marshal(records)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrStore, err)
	}

	if err = s.write(s.path, data); err != nil {
		return fmt.Errorf("%w: %w", ErrStore, err)
	}

	s.records = records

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

// sumOf is a hash of a checked draft. encoding/json writes the keys of a map
// sorted, so the same draft gives the same hash.
func sumOf(draft Draft) string {
	data, _ := json.Marshal(draft) //nolint:errchkjson // Checked marshalled the same draft.
	sum := sha256.Sum256(data)

	return hex.EncodeToString(sum[:])
}

func newID() string {
	held := make([]byte, idBytes)
	_, _ = rand.Read(held) // crypto/rand does not fail on a supported platform

	return hex.EncodeToString(held)
}
