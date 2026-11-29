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
		if _, _, err := store.Create(by, fmt.Sprintf("fill-%d", at), draftOf(fmt.Sprintf("Kept %d", at))); err != nil {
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
			_, created, err := store.Create("ann", fmt.Sprintf("race-%d", at), draftOf(fmt.Sprintf("Race %d", at)))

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
}

func TestACreateSentAgainAnswersThePresetItMade(t *testing.T) {
	t.Parallel()

	store, dir := open(t)

	first, created, err := store.Create("ann", "key-1", draftOf("Strong"))
	if err != nil || !created {
		t.Fatalf("create: created %v, %v", created, err)
	}

	again, created, err := store.Create("ann", "key-1", draftOf("  Strong  "))
	if err != nil || created || again.ID != first.ID {
		t.Fatalf("the retry answered %+v, created %v, %v; want %s and nothing made", again, created, err, first.ID)
	}

	// After a rename, a late retry of the create still answers the preset.
	renamed := draftOf("Stronger")
	if _, err = store.Put("ann", first.ID, renamed); err != nil {
		t.Fatal(err)
	}

	late, created, err := store.Create("ann", "key-1", draftOf("Strong"))
	if err != nil || created || late.ID != first.ID || late.Name != "Stronger" {
		t.Fatalf("a late retry answered %+v, created %v, %v", late, created, err)
	}

	// The same key with another preset makes nothing and changes nothing.
	if _, _, err = store.Create("ann", "key-1", draftOf("Other")); !errors.Is(err, ErrKeyReused) {
		t.Fatalf("the key sent with another preset: %v, want ErrKeyReused", err)
	}

	// Another person's same key is that person's own.
	bob, created, err := store.Create("bob", "key-1", draftOf("Other"))
	if err != nil || !created || bob.ID == first.ID {
		t.Fatalf("bob's create with ann's key answered %+v, created %v, %v", bob, created, err)
	}

	reopened, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}

	if got := reopened.List("ann"); len(got) != 1 || got[0].Name != "Stronger" {
		t.Fatalf("ann keeps %+v after a reopen, want one preset named Stronger", got)
	}
}

func TestAPersonReadsAndChangesOnlyTheirOwnPresets(t *testing.T) {
	t.Parallel()

	store, _ := open(t)

	ann, _, err := store.Create("ann", "key", draftOf("Ann's"))
	if err != nil {
		t.Fatal(err)
	}

	if got := store.List("bob"); len(got) != 0 {
		t.Fatalf("bob lists %+v, which are ann's", got)
	}

	if _, err = store.Put("bob", ann.ID, draftOf("Bob's now")); !errors.Is(err, ErrNotFound) {
		t.Fatalf("bob's put over ann's preset: %v, want ErrNotFound", err)
	}

	if err = store.Delete("bob", ann.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("bob's delete of ann's preset: %v, want ErrNotFound", err)
	}

	if got := store.List("ann"); len(got) != 1 || got[0].Name != "Ann's" {
		t.Fatalf("ann keeps %+v", got)
	}

	if err = store.Delete("ann", ann.ID); err != nil {
		t.Fatal(err)
	}

	if err = store.Delete("ann", ann.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a second delete: %v, want ErrNotFound", err)
	}
}

func TestAWriteThatFailsChangesNothing(t *testing.T) {
	t.Parallel()

	store, _ := open(t)

	kept, _, err := store.Create("ann", "key", draftOf("Kept"))
	if err != nil {
		t.Fatal(err)
	}

	store.write = func(string, []byte) error { return errors.New("disk full") }

	if _, _, err = store.Create("ann", "other", draftOf("Lost")); !errors.Is(err, ErrStore) {
		t.Fatalf("a create whose write failed: %v, want ErrStore", err)
	}

	if _, err = store.Put("ann", kept.ID, draftOf("Renamed")); !errors.Is(err, ErrStore) {
		t.Fatalf("a put whose write failed: %v, want ErrStore", err)
	}

	if err = store.Delete("ann", kept.ID); !errors.Is(err, ErrStore) {
		t.Fatalf("a delete whose write failed: %v, want ErrStore", err)
	}

	if got := store.List("ann"); len(got) != 1 || got[0].Name != "Kept" {
		t.Fatalf("after failed writes ann keeps %+v, want only Kept as it was", got)
	}
}

func TestTheStoreRefusesWhatItDoesNotTake(t *testing.T) {
	t.Parallel()

	store, _ := open(t)

	cases := map[string]struct {
		key   string
		draft Draft
		want  error
	}{
		"no key":       {"", draftOf("A"), ErrInvalid},
		"a long key":   {strings.Repeat("k", MaxKey+1), draftOf("A"), ErrInvalid},
		"a space key":  {"a b", draftOf("A"), ErrInvalid},
		"no name":      {"k", draftOf("   "), ErrInvalid},
		"a long name":  {"k", draftOf(strings.Repeat("x", MaxName+1)), ErrInvalid},
		"a newline":    {"k", draftOf("A\nB"), ErrInvalid},
		"printer kind": {"k", Draft{Kind: presets.Printer, Name: "A", Base: base}, ErrInvalid},
		"too large": {"k", Draft{Kind: presets.Print, Name: "A", Base: base, Values: map[string]string{
			"start_gcode": strings.Repeat("G1 X1\n", MaxBytes/5),
		}}, ErrTooLarge},
	}

	for name, test := range cases {
		if _, _, err := store.Create("ann", test.key, test.draft); !errors.Is(err, test.want) {
			t.Errorf("%s: %v, want %v", name, err, test.want)
		}
	}

	if got := store.List("ann"); len(got) != 0 {
		t.Fatalf("refused creates made %+v", got)
	}
}
