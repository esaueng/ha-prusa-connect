package store

import (
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

func open(t *testing.T, dir string) *Store {
	t.Helper()

	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}

	return s
}

func alert(id, printer string) Alert {
	return Alert{
		ID: id, Printer: printer, Job: "job", Raised: time.Now().UTC(), Score: 0.9,
		Pictures: []Picture{{Camera: "cam", Score: 0.9}},
	}
}

func TestWhatIsKeptIsThereAfterARestart(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	s := open(t, dir)

	if got := s.Choices("one"); !got.Enabled || got.Sensitivity != Normal {
		t.Fatalf("nobody chose anything and it is %+v", got)
	}

	if err := errors.Join(
		s.Choose("one", Choices{Sensitivity: High}),
		s.Raise(alert("a", "one"), [][]byte{[]byte("picture")}),
	); err != nil {
		t.Fatal(err)
	}

	s = open(t, dir)

	if got := s.Choices("one"); got.Enabled || got.Sensitivity != High {
		t.Errorf("the choices are %+v", got)
	}

	picture, data, err := s.Picture("one", "a", 0)
	if err != nil || string(data) != "picture" || picture.Camera != "cam" {
		t.Errorf("the picture is %+v %q %v", picture, data, err)
	}

	if len(s.Standing()) != 1 || len(s.Alerts("one")) != 1 || len(s.Alerts("two")) != 0 {
		t.Errorf("the alerts are %+v", s.Standing())
	}
}

// A picture is asked for by the printer in the address, so an alert of
// another printer is not found.
func TestAPictureIsFoundUnderItsPrinterOnly(t *testing.T) {
	t.Parallel()

	s := open(t, t.TempDir())
	if err := s.Raise(alert("a", "one"), [][]byte{[]byte("picture")}); err != nil {
		t.Fatal(err)
	}

	for _, c := range []struct {
		printer, id string
		n           int
	}{{"two", "a", 0}, {"one", "b", 0}, {"one", "a", 1}, {"one", "a", -1}, {"one", "../alerts", 0}} {
		if _, _, err := s.Picture(c.printer, c.id, c.n); !errors.Is(err, ErrNotFound) {
			t.Errorf("%+v answered %v", c, err)
		}
	}
}

func TestTheOldestAlertsGoAndOneThatStandsStays(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	s := open(t, dir)

	for i := range keepAlerts + 3 {
		id := "a" + strconv.Itoa(i)
		if err := s.Raise(alert(id, "one"), [][]byte{[]byte("p")}); err != nil {
			t.Fatal(err)
		}

		if i == 0 {
			continue
		}

		if _, err := s.Change(id, func(a *Alert) { a.End = Dismissed }); err != nil {
			t.Fatal(err)
		}
	}

	held := s.Alerts("one")
	if len(held) != keepAlerts || held[0].ID != "a12" || held[len(held)-1].ID != "a0" {
		t.Fatalf("%d alerts are kept, from %s to %s", len(held), held[0].ID, held[len(held)-1].ID)
	}

	files, err := os.ReadDir(filepath.Join(dir, "pictures"))
	if err != nil || len(files) != keepAlerts {
		t.Fatalf("%d pictures are kept for %d alerts: %v", len(files), keepAlerts, err)
	}
}

func TestAForgottenPrinterLeavesNothing(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	s := open(t, dir)

	if err := errors.Join(
		s.Raise(alert("a", "one"), [][]byte{[]byte("p")}), s.Raise(alert("b", "two"), [][]byte{[]byte("p")}),
		s.Choose("one", Choices{Enabled: true, Sensitivity: Low}), s.Forget("one"),
	); err != nil {
		t.Fatal(err)
	}

	files, _ := os.ReadDir(filepath.Join(dir, "pictures"))
	if got := s.Printers(); len(got) != 1 || got[0] != "two" || len(files) != 1 {
		t.Fatalf("it keeps %v and %v", got, files)
	}
}

// A file that cannot be read stops the module, rather than starting over and
// writing an empty one in its place.
func TestABrokenFileIsNotReplaced(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "alerts.json"), []byte("{"), fileMode); err != nil {
		t.Fatal(err)
	}

	if _, err := Open(dir); err == nil {
		t.Fatal("a broken file was read")
	}
}
