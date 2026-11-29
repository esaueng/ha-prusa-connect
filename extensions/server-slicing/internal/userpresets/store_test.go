package userpresets

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/prusa3d/server-slicing/internal/presets"
)

const base = "vendor:0.20mm SPEED @COREONE"

func draftOf(name string) Draft {
	return Draft{Kind: presets.Print, Name: name, Base: base, Values: map[string]string{"perimeters": "4"}}
}

func open(t *testing.T) (*Store, string) {
	t.Helper()

	dir := t.TempDir()

	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}

	return store, dir
}

// fill makes count presets of the person's.
func fill(t *testing.T, store *Store, by string, count int) {
	t.Helper()

	for at := range count {
		id, name := fmt.Sprintf("fill-%d", at), fmt.Sprintf("Kept %d", at)
		if _, _, err := store.Put(by, id, draftOf(name), false); err != nil {
			t.Fatal(err)
		}
	}
}

func TestCreatesAtTheLastPlaceMakeOnePreset(t *testing.T) {
	t.Parallel()

	store, _ := open(t)
	fill(t, store, "ann", MaxPerPerson-1)

	const racers = 16

	var (
		wait sync.WaitGroup
		mu   sync.Mutex
		made int
		full int
	)

	for at := range racers {
		wait.Go(func() {
			_, created, err := store.Put("ann", fmt.Sprintf("race-%d", at), draftOf(fmt.Sprintf("Race %d", at)), false)

			mu.Lock()
			defer mu.Unlock()

			switch {
			case err == nil && created:
				made++
			case errors.Is(err, ErrFull):
				full++
			default:
				t.Errorf("create %d: created %v, %v", at, created, err)
			}
		})
	}

	wait.Wait()

	if made != 1 || full != racers-1 {
		t.Fatalf("%d creates at the last place made %d presets and %d were refused as full", racers, made, full)
	}

	if got := len(store.List("ann")); got != MaxPerPerson {
		t.Fatalf("the person keeps %d presets, want %d", got, MaxPerPerson)
	}

	// A write over a preset the person has is no create, so it is taken at
	// the limit.
	if _, created, err := store.Put("ann", "fill-0", draftOf("Renamed"), false); err != nil || created {
		t.Fatalf("a write over a kept preset at the limit: created %v, %v", created, err)
	}
}

func TestAWriteSentAgainIsTheSameWrite(t *testing.T) {
	t.Parallel()

	store, dir := open(t)

	first, created, err := store.Put("ann", "a1", draftOf("Strong"), false)
	if err != nil || !created || first.ID != "a1" {
		t.Fatalf("the create answered %+v, created %v, %v", first, created, err)
	}

	again, created, err := store.Put("ann", "a1", draftOf("  Strong  "), false)
	if err != nil || created || again.ID != "a1" || again.Name != "Strong" {
		t.Fatalf("the retry answered %+v, created %v, %v; want the same preset, made before", again, created, err)
	}

	if got := store.List("ann"); len(got) != 1 {
		t.Fatalf("ann keeps %+v, want one preset", got)
	}

	reopened, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}

	if got := reopened.List("ann"); len(got) != 1 || got[0].ID != "a1" {
		t.Fatalf("ann keeps %+v after a reopen", got)
	}
}

// A create retried after the preset it made was deleted made it again.
func TestADeletedPresetIsNotMadeAgain(t *testing.T) {
	t.Parallel()

	store, dir := open(t)

	if _, _, err := store.Put("ann", "a1", draftOf("Strong"), false); err != nil {
		t.Fatal(err)
	}

	if err := store.Delete("ann", "a1"); err != nil {
		t.Fatal(err)
	}

	if _, _, err := store.Put("ann", "a1", draftOf("Strong"), false); !errors.Is(err, ErrDeleted) {
		t.Fatalf("a late write of a deleted preset: %v, want ErrDeleted", err)
	}

	reopened, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}

	if _, _, err = reopened.Put("ann", "a1", draftOf("Strong"), false); !errors.Is(err, ErrDeleted) {
		t.Fatalf("after a reopen, a late write of a deleted preset: %v, want ErrDeleted", err)
	}

	if got := reopened.List("ann"); len(got) != 0 {
		t.Fatalf("ann keeps %+v, want none", got)
	}

	// Another person's id is that person's own.
	if _, created, bobs := reopened.Put("bob", "a1", draftOf("Bob's"), false); bobs != nil || !created {
		t.Fatalf("bob's create of an id ann deleted: created %v, %v", created, bobs)
	}
}

func TestTheStoreRemembersTheNewestDeletedIDs(t *testing.T) {
	t.Parallel()

	store, _ := open(t)

	for at := range MaxDeleted + 1 {
		id := fmt.Sprintf("d%d", at)
		if _, _, err := store.Put("ann", id, draftOf("Gone"), false); err != nil {
			t.Fatal(err)
		}

		if err := store.Delete("ann", id); err != nil {
			t.Fatal(err)
		}
	}

	newest := fmt.Sprintf("d%d", MaxDeleted)
	if _, _, err := store.Put("ann", newest, draftOf("Gone"), false); !errors.Is(err, ErrDeleted) {
		t.Fatalf("the newest deleted id: %v, want ErrDeleted", err)
	}

	// The oldest fell out of the bound.
	if _, created, err := store.Put("ann", "d0", draftOf("Back"), false); err != nil || !created {
		t.Fatalf("the oldest deleted id past the bound: created %v, %v", created, err)
	}
}

func TestAPersonReadsAndChangesOnlyTheirOwnPresets(t *testing.T) {
	t.Parallel()

	store, _ := open(t)

	if _, _, err := store.Put("ann", "same", draftOf("Ann's"), false); err != nil {
		t.Fatal(err)
	}

	if got := store.List("bob"); len(got) != 0 {
		t.Fatalf("bob lists %+v, which are ann's", got)
	}

	// bob's write of ann's id makes bob's own and leaves ann's alone.
	if _, created, err := store.Put("bob", "same", draftOf("Bob's"), false); err != nil || !created {
		t.Fatalf("bob's write of ann's id: created %v, %v", created, err)
	}

	if err := store.Delete("bob", "same"); err != nil {
		t.Fatal(err)
	}

	if err := store.Delete("bob", "same"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("bob's second delete: %v, want ErrNotFound", err)
	}

	if got := store.List("ann"); len(got) != 1 || got[0].Name != "Ann's" {
		t.Fatalf("ann keeps %+v", got)
	}
}

func TestAWriteThatFailsChangesNothing(t *testing.T) {
	t.Parallel()

	store, _ := open(t)

	if _, _, err := store.Put("ann", "kept", draftOf("Kept"), false); err != nil {
		t.Fatal(err)
	}

	store.write = func(string, []byte) error { return errors.New("disk full") }

	if _, _, err := store.Put("ann", "lost", draftOf("Lost"), false); !errors.Is(err, ErrStore) {
		t.Fatalf("a create whose write failed: %v, want ErrStore", err)
	}

	if _, _, err := store.Put("ann", "kept", draftOf("Renamed"), false); !errors.Is(err, ErrStore) {
		t.Fatalf("a write whose write failed: %v, want ErrStore", err)
	}

	if err := store.Delete("ann", "kept"); !errors.Is(err, ErrStore) {
		t.Fatalf("a delete whose write failed: %v, want ErrStore", err)
	}

	if got := store.List("ann"); len(got) != 1 || got[0].Name != "Kept" {
		t.Fatalf("after failed writes ann keeps %+v, want only Kept as it was", got)
	}

	// The failed delete left no deleted id behind.
	store.write = func(string, []byte) error { return nil }

	if _, _, err := store.Put("ann", "lost", draftOf("Lost"), false); err != nil {
		t.Fatalf("a create after the failures: %v", err)
	}
}

func TestTheStoreRefusesWhatItDoesNotTake(t *testing.T) {
	t.Parallel()

	store, _ := open(t)

	cases := map[string]struct {
		id    string
		draft Draft
		want  error
	}{
		"no id":        {"", draftOf("A"), ErrInvalid},
		"a long id":    {strings.Repeat("k", MaxID+1), draftOf("A"), ErrInvalid},
		"a slash id":   {"a/b", draftOf("A"), ErrInvalid},
		"no name":      {"k", draftOf("   "), ErrInvalid},
		"a long name":  {"k", draftOf(strings.Repeat("x", MaxName+1)), ErrInvalid},
		"a newline":    {"k", draftOf("A\nB"), ErrInvalid},
		"printer kind": {"k", Draft{Kind: presets.Printer, Name: "A", Base: base}, ErrInvalid},
		"too large": {"k", Draft{Kind: presets.Print, Name: "A", Base: base, Values: map[string]string{
			"start_gcode": strings.Repeat("G1 X1\n", MaxBytes/5),
		}}, ErrTooLarge},
	}

	for name, test := range cases {
		if _, _, err := store.Put("ann", test.id, test.draft, false); !errors.Is(err, test.want) {
			t.Errorf("%s: %v, want %v", name, err, test.want)
		}
	}

	if got := store.List("ann"); len(got) != 0 {
		t.Fatalf("refused writes made %+v", got)
	}
}

// The file a build before the deleted ids held the presets alone, as an
// array, and the module refused to start on it.
func TestAFileOfPresetsAloneIsReadAndWrittenAsItIsNow(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	old := `[{"kind":"print","name":"Old","base":"` + base + `","values":{"perimeters":"3"},"id":"o1","by":"ann"}]`

	if err := os.WriteFile(filepath.Join(dir, file), []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}

	store, err := Open(dir)
	if err != nil {
		t.Fatalf("the store refused the old file: %v", err)
	}

	if got := store.List("ann"); len(got) != 1 || got[0].ID != "o1" || got[0].Name != "Old" {
		t.Fatalf("ann keeps %+v, want the old preset", got)
	}

	if err = store.Delete("ann", "o1"); err != nil {
		t.Fatal(err)
	}

	data, err := os.ReadFile(filepath.Join(dir, file))
	if err != nil {
		t.Fatal(err)
	}

	if !strings.HasPrefix(string(data), `{"presets":`) || !strings.Contains(string(data), `"deleted":{"ann":["o1"]}`) {
		t.Fatalf("the next write wrote %s, want the file as it is now", data)
	}
}

// A move that arrived after the person renamed the moved preset put the old
// draft back.
func TestACreateOnlyPutLeavesAKeptPresetAlone(t *testing.T) {
	t.Parallel()

	store, _ := open(t)

	if _, created, err := store.Put("ann", "moved-o1", draftOf("Old"), true); err != nil || !created {
		t.Fatalf("the move: created %v, %v", created, err)
	}

	if _, _, err := store.Put("ann", "moved-o1", draftOf("Renamed"), false); err != nil {
		t.Fatal(err)
	}

	late, created, err := store.Put("ann", "moved-o1", draftOf("Old"), true)
	if err != nil || created || late.Name != "Renamed" {
		t.Fatalf("a late move answered %+v, created %v, %v; want the renamed preset untouched", late, created, err)
	}

	if got := store.List("ann"); len(got) != 1 || got[0].Name != "Renamed" {
		t.Fatalf("ann keeps %+v", got)
	}

	if err = store.Delete("ann", "moved-o1"); err != nil {
		t.Fatal(err)
	}

	if _, _, err = store.Put("ann", "moved-o1", draftOf("Old"), true); !errors.Is(err, ErrDeleted) {
		t.Fatalf("a move of a deleted preset: %v, want ErrDeleted", err)
	}
}
