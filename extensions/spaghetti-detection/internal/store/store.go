// Package store keeps what this module has to remember over a restart: the
// choices for each printer, and the alerts with the pictures behind them.
package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ErrNotFound reports an alert or a picture that is not kept.
var ErrNotFound = errors.New("there is no such alert")

// Sensitivity is how easily a printer raises an alert.
type Sensitivity string

// The choices a person has.
const (
	Low    Sensitivity = "low"
	Normal Sensitivity = "normal"
	High   Sensitivity = "high"
)

// Valid answers whether s is one of the choices.
func (s Sensitivity) Valid() bool { return s == Low || s == Normal || s == High }

// Choices is what a person chose for one printer.
type Choices struct {
	Enabled     bool        `json:"enabled"`
	Sensitivity Sensitivity `json:"sensitivity"`
}

// defaults are the choices for a printer nobody chose anything for. Looking
// at the pictures changes nothing on a printer, so it is on.
func defaults() Choices { return Choices{Enabled: true, Sensitivity: Normal} }

// Pause is what became of the pause an alert asked for.
type Pause string

// The outcomes of a pause.
const (
	// NotAsked is a printer this module may not pause.
	NotAsked Pause = ""
	// Paused is a printer that took the command.
	Paused Pause = "paused"
	// PauseFailed is a printer that did not, or that could not be reached.
	PauseFailed Pause = "failed"
)

// End is why an alert is over.
type End string

// The ends of an alert.
const (
	// Stands is an alert nothing ended yet.
	Stands End = ""
	// Dismissed is a person who said the print is fine.
	Dismissed End = "dismissed"
	// Resumed is a person who resumed the print this module had paused.
	Resumed End = "resumed"
	// PrintEnded is a print that is no longer running.
	PrintEnded End = "print_ended"
)

// Alert is one print that looked like it failed.
type Alert struct {
	ID      string    `json:"id"`
	Printer string    `json:"printer"`
	Job     string    `json:"job"`
	JobName string    `json:"job_name,omitempty"`
	Raised  time.Time `json:"raised"`
	Score   float64   `json:"score"`
	Pause   Pause     `json:"pause,omitempty"`
	End     End       `json:"end,omitempty"`
	Ended   time.Time `json:"ended,omitzero"`
	// Pictures are the ones behind the alert, oldest first.
	Pictures []Picture `json:"pictures"`
}

// Picture is one picture behind an alert, without its bytes.
type Picture struct {
	Camera string    `json:"camera"`
	Taken  time.Time `json:"taken"`
	Score  float64   `json:"score"`
}

// keepAlerts is how many alerts of one printer are kept. The oldest one that
// is over goes first.
const keepAlerts = 10

const (
	folderMode = 0o750
	fileMode   = 0o600
)

// kept is the file this package writes.
type kept struct {
	Printers map[string]Choices `json:"printers"`
	Alerts   []Alert            `json:"alerts"`
}

// Store is the folder of this module.
type Store struct {
	dir string

	mu   sync.Mutex
	kept kept
}

// Open reads what dir holds. A folder with nothing in it is a new one.
func Open(dir string) (*Store, error) {
	s := &Store{dir: dir, kept: kept{Printers: map[string]Choices{}}}

	if err := os.MkdirAll(filepath.Join(dir, "pictures"), folderMode); err != nil {
		return nil, fmt.Errorf("make the folder of the alerts: %w", err)
	}

	data, err := os.ReadFile(s.file())
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}

	if err != nil {
		return nil, fmt.Errorf("read the alerts: %w", err)
	}

	if err = json.Unmarshal(data, &s.kept); err != nil {
		return nil, fmt.Errorf("read the alerts: %w", err)
	}

	if s.kept.Printers == nil {
		s.kept.Printers = map[string]Choices{}
	}

	return s, nil
}

// Choices is what was chosen for a printer.
func (s *Store) Choices(printer string) Choices {
	s.mu.Lock()
	defer s.mu.Unlock()

	if c, ok := s.kept.Printers[printer]; ok {
		return c
	}

	return defaults()
}

// Choose keeps the choices for a printer.
func (s *Store) Choose(printer string, c Choices) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	before, had := s.kept.Printers[printer]
	s.kept.Printers[printer] = c

	if err := s.write(); err != nil {
		if s.kept.Printers[printer] = before; !had {
			delete(s.kept.Printers, printer)
		}

		return err
	}

	return nil
}

// Alerts are the alerts of a printer, newest first.
func (s *Store) Alerts(printer string) []Alert {
	s.mu.Lock()
	defer s.mu.Unlock()

	out := []Alert{}

	for _, a := range slices.Backward(s.kept.Alerts) {
		if a.Printer == printer {
			out = append(out, a)
		}
	}

	return out
}

// Standing are the alerts nobody and nothing ended yet, oldest first.
func (s *Store) Standing() []Alert {
	s.mu.Lock()
	defer s.mu.Unlock()

	return slices.DeleteFunc(slices.Clone(s.kept.Alerts), func(a Alert) bool { return a.End != Stands })
}

// Printers are the ones this package keeps something for.
func (s *Store) Printers() []string {
	s.mu.Lock()
	defer s.mu.Unlock()

	out := []string{}
	for id := range s.kept.Printers {
		out = append(out, id)
	}

	for _, a := range s.kept.Alerts {
		out = append(out, a.Printer)
	}

	slices.Sort(out)

	return slices.Compact(out)
}

// Raise keeps a new alert with its pictures, one for each of a.Pictures.
func (s *Store) Raise(a Alert, pictures [][]byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	for i, data := range pictures {
		if err := os.WriteFile(s.picture(a.ID, i), data, fileMode); err != nil {
			s.forgetPictures(a)

			return fmt.Errorf("keep a picture of the alert: %w", err)
		}
	}

	before := s.kept.Alerts
	alerts, dropped := trimmed(append(slices.Clone(before), a), a.Printer)
	s.kept.Alerts = alerts

	if err := s.write(); err != nil {
		s.kept.Alerts = before
		s.forgetPictures(a)

		return err
	}

	for _, old := range dropped {
		s.forgetPictures(old)
	}

	return nil
}

// trimmed drops the oldest alerts of a printer past keepAlerts that are over.
func trimmed(alerts []Alert, printer string) (left, dropped []Alert) {
	over := -keepAlerts

	for _, a := range alerts {
		if a.Printer == printer {
			over++
		}
	}

	for _, a := range alerts {
		if over > 0 && a.Printer == printer && a.End != Stands {
			dropped = append(dropped, a)
			over--

			continue
		}

		left = append(left, a)
	}

	return left, dropped
}

// Change edits one alert and answers it as it is then.
func (s *Store) Change(id string, edit func(a *Alert)) (Alert, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	at := slices.IndexFunc(s.kept.Alerts, func(a Alert) bool { return a.ID == id })
	if at < 0 {
		return Alert{}, ErrNotFound
	}

	before := s.kept.Alerts[at]
	edit(&s.kept.Alerts[at])

	if err := s.write(); err != nil {
		s.kept.Alerts[at] = before

		return Alert{}, err
	}

	return s.kept.Alerts[at], nil
}

// Picture is the bytes of the n-th picture of an alert.
func (s *Store) Picture(printer, id string, n int) (Picture, []byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	at := slices.IndexFunc(s.kept.Alerts, func(a Alert) bool { return a.ID == id && a.Printer == printer })
	if at < 0 || n < 0 || n >= len(s.kept.Alerts[at].Pictures) {
		return Picture{}, nil, ErrNotFound
	}

	data, err := os.ReadFile(s.picture(s.kept.Alerts[at].ID, n))
	if errors.Is(err, os.ErrNotExist) {
		return Picture{}, nil, ErrNotFound
	}

	if err != nil {
		return Picture{}, nil, fmt.Errorf("read a picture of the alert: %w", err)
	}

	return s.kept.Alerts[at].Pictures[n], data, nil
}

// Forget drops everything about a printer.
func (s *Store) Forget(printer string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	dropped := []Alert{}
	left := []Alert{}

	for _, a := range s.kept.Alerts {
		if a.Printer == printer {
			dropped = append(dropped, a)
		} else {
			left = append(left, a)
		}
	}

	delete(s.kept.Printers, printer)

	s.kept.Alerts = left
	if err := s.write(); err != nil {
		return err
	}

	for _, a := range dropped {
		s.forgetPictures(a)
	}

	return nil
}

func (s *Store) file() string { return filepath.Join(s.dir, "alerts.json") }

// picture is where the n-th picture of an alert is. The ids are this module's
// own, so none of them reaches out of the folder.
func (s *Store) picture(id string, n int) string {
	return filepath.Join(s.dir, "pictures", strings.ToLower(id)+"-"+strconv.Itoa(n)+".jpg")
}

func (s *Store) forgetPictures(a Alert) {
	for n := range a.Pictures {
		_ = os.Remove(s.picture(a.ID, n)) // a file that stays costs a little room and nothing else
	}
}

// write puts the file in place in one step, so that a power cut leaves the
// old one or the new one.
func (s *Store) write() error {
	data, err := json.Marshal(s.kept)
	if err != nil {
		return fmt.Errorf("write the alerts: %w", err)
	}

	part := s.file() + ".part"
	if err = os.WriteFile(part, data, fileMode); err != nil {
		return fmt.Errorf("write the alerts: %w", err)
	}

	if err = os.Rename(part, s.file()); err != nil {
		return fmt.Errorf("write the alerts: %w", err)
	}

	return nil
}
