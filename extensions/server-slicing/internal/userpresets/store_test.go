package userpresets

import (
	"errors"
	"fmt"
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
		if _, _, err := store.Put(by, fmt.Sprintf("fill-%d", at), draftOf(fmt.Sprintf("Kept %d", at))); err != nil {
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
			_, created, err := store.Put("ann", fmt.Sprintf("race-%d", at), draftOf(fmt.Sprintf("Race %d", at)))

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
	if _, created, err := store.Put("ann", "fill-0", draftOf("Renamed")); err != nil || created {
		t.Fatalf("a write over a kept preset at the limit: created %v, %v", created, err)
	}
}

func TestAWriteSentAgainIsTheSameWrite(t *testing.T) {
	t.Parallel()

	store, dir := open(t)

	first, created, err := store.Put("ann", "a1", draftOf("Strong"))
	if err != nil || !created || first.ID != "a1" {
		t.Fatalf("the create answered %+v, created %v, %v", first, created, err)
	}

	again, created, err := store.Put("ann", "a1", draftOf("  Strong  "))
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

	if _, _, err := store.Put("ann", "a1", draftOf("Strong")); err != nil {
		t.Fatal(err)
	}

	if err := store.Delete("ann", "a1"); err != nil {
		t.Fatal(err)
	}

	if _, _, err := store.Put("ann", "a1", draftOf("Strong")); !errors.Is(err, ErrDeleted) {
		t.Fatalf("a late write of a deleted preset: %v, want ErrDeleted", err)
	}

	reopened, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}

	if _, _, err = reopened.Put("ann", "a1", draftOf("Strong")); !errors.Is(err, ErrDeleted) {
		t.Fatalf("after a reopen, a late write of a deleted preset: %v, want ErrDeleted", err)
	}

	if got := reopened.List("ann"); len(got) != 0 {
		t.Fatalf("ann keeps %+v, want none", got)
	}

	// Another person's id is that person's own.
	if _, created, bobs := reopened.Put("bob", "a1", draftOf("Bob's")); bobs != nil || !created {
		t.Fatalf("bob's create of an id ann deleted: created %v, %v", created, bobs)
	}
}

func TestTheStoreRemembersTheNewestDeletedIDs(t *testing.T) {
	t.Parallel()

	store, _ := open(t)

	for at := range MaxDeleted + 1 {
		id := fmt.Sprintf("d%d", at)
		if _, _, err := store.Put("ann", id, draftOf("Gone")); err != nil {
			t.Fatal(err)
		}

		if err := store.Delete("ann", id); err != nil {
			t.Fatal(err)
		}
	}

	if _, _, err := store.Put("ann", fmt.Sprintf("d%d", MaxDeleted), draftOf("Gone")); !errors.Is(err, ErrDeleted) {
		t.Fatalf("the newest deleted id: %v, want ErrDeleted", err)
	}

	// The oldest fell out of the bound.
	if _, created, err := store.Put("ann", "d0", draftOf("Back")); err != nil || !created {
		t.Fatalf("the oldest deleted id past the bound: created %v, %v", created, err)
	}
}

func TestAPersonReadsAndChangesOnlyTheirOwnPresets(t *testing.T) {
	t.Parallel()

	store, _ := open(t)

	if _, _, err := store.Put("ann", "same", draftOf("Ann's")); err != nil {
		t.Fatal(err)
	}

	if got := store.List("bob"); len(got) != 0 {
		t.Fatalf("bob lists %+v, which are ann's", got)
	}

	// bob's write of ann's id makes bob's own and leaves ann's alone.
	if _, created, err := store.Put("bob", "same", draftOf("Bob's")); err != nil || !created {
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

	if _, _, err := store.Put("ann", "kept", draftOf("Kept")); err != nil {
		t.Fatal(err)
	}

	store.write = func(string, []byte) error { return errors.New("disk full") }

	if _, _, err := store.Put("ann", "lost", draftOf("Lost")); !errors.Is(err, ErrStore) {
		t.Fatalf("a create whose write failed: %v, want ErrStore", err)
	}

	if _, _, err := store.Put("ann", "kept", draftOf("Renamed")); !errors.Is(err, ErrStore) {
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

	if _, _, err := store.Put("ann", "lost", draftOf("Lost")); err != nil {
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
		if _, _, err := store.Put("ann", test.id, test.draft); !errors.Is(err, test.want) {
			t.Errorf("%s: %v, want %v", name, err, test.want)
		}
	}

	if got := store.List("ann"); len(got) != 0 {
		t.Fatalf("refused writes made %+v", got)
	}
}
