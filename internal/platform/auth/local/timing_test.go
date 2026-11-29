package local_test

import (
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/prusa3d/prusa-connect/internal/platform/auth"
	"github.com/prusa3d/prusa-connect/internal/platform/auth/local"
	"github.com/prusa3d/prusa-connect/sdk/authapi"
)

// TestEveryRefusedLoginCostsTheSame is the timing defence over the whole login
// path, and it is the reason VerifyCredentials runs the dummy hash on branches
// that never touch a stored one.
//
// Three refusals are timed against each other. A wrong password on an account
// that exists is the baseline. A username nobody holds must cost the same, or
// the response time enumerates accounts. An account whose failure budget is
// spent must cost the same as well: a refusal that skipped the derivation once
// the record was full would make the record itself the oracle, because a fast
// refusal says the account exists and has been guessed at. That branch now
// derives the account's own hash rather than the dummy, because the password is
// checked before the record is consulted, so it is the same work by the same
// route rather than the same work by a parallel one.
//
// It runs in series at the default cost, the printer's cost, and a much
// larger cost.
func TestEveryRefusedLoginCostsTheSame(t *testing.T) {
	// 64 MiB with 3 passes is far from either default. An unknown username
	// checked against a default dummy hash instead of the configured one
	// answers in a fraction of the time there, which the ratio catches.
	costs := []auth.Cost{auth.DefaultCost(), {MemoryKiB: 7 * 1024, Passes: 5}, {MemoryKiB: 64 * 1024, Passes: 3}}

	for _, cost := range costs {
		t.Run(fmt.Sprintf("%d KiB with %d passes", cost.MemoryKiB, cost.Passes), func(t *testing.T) {
			hasher, err := auth.NewHasher(cost)
			require.NoError(t, err)

			refusedLoginsCostTheSame(t, hasher)
		})
	}
}

// refusedLoginsCostTheSame times the three refusals against each other, with
// every account store hashing through one hasher.
func refusedLoginsCostTheSame(t *testing.T, hasher *auth.Hasher) {
	t.Helper()

	const (
		blocks    = 9
		tolerance = 0.5
	)
	const (
		baselineCase = iota
		unknownCase
		spentCase
	)

	baselineClock := newClock()
	known := local.New(local.NewMemoryStore(), baselineClock.Now, local.WithHasher(hasher))
	setUp(t, known)

	// A second store, so spending one account's budget does not disturb the
	// baseline this measurement is taken against.
	spentClock := newClock()
	spent := local.New(local.NewMemoryStore(), spentClock.Now, local.WithHasher(hasher))
	setUp(t, spent)
	spendBudget(t, spent)

	wrongPassword := func() {
		_, err := known.VerifyCredentials(t.Context(), "owner@example.com", "not the password")
		require.ErrorIs(t, err, authapi.ErrInvalidCredentials)
	}

	unknownUser := func() {
		_, err := known.VerifyCredentials(t.Context(), "nobody@example.com", "not the password")
		require.ErrorIs(t, err, authapi.ErrInvalidCredentials)
	}

	overBudget := func() {
		_, err := spent.VerifyCredentials(t.Context(), "owner@example.com", "not the password")
		require.ErrorIs(t, err, authapi.ErrInvalidCredentials)
	}

	checks := [...]func(){baselineCase: wrongPassword, unknownCase: unknownUser, spentCase: overBudget}
	for _, check := range checks {
		check()
	}

	var fastest [len(checks)]time.Duration
	var medians [len(checks)][blocks]time.Duration
	for block := range blocks {
		// Keep the baseline below the failure limit for every measurement.
		// The spent account uses a separate clock, so its record stays full.
		baselineClock.advance(local.FailureWindow)

		// Each case runs first, second and third once per block. A pause
		// that keeps landing in the same position affects every case.
		var samples [len(checks)][len(checks)]time.Duration
		for first := range checks {
			for position := range checks {
				index := (first + position) % len(checks)
				if block%2 != 0 {
					index = len(checks) - 1 - index
				}
				elapsed := timeOf(checks[index])
				samples[index][first] = elapsed
				if fastest[index] == 0 || elapsed < fastest[index] {
					fastest[index] = elapsed
				}
			}
		}

		// A single long pause cannot dominate a case's time for the block.
		for index, times := range samples {
			slices.Sort(times[:])
			medians[index][block] = times[len(times)/2]
		}
	}

	unknownRatio := pairedMedian(medians[unknownCase][:], medians[baselineCase][:])
	refusedRatio := pairedMedian(medians[spentCase][:], medians[baselineCase][:])

	// The deterministic half of the proof, and the one a removed dummy hash
	// trips: an argon2id pass cannot finish in under a millisecond, so a
	// branch that answers faster than that did no work at all.
	require.Greater(t, fastest[baselineCase], time.Millisecond,
		"a wrong password answered in %s, which means no argon2id pass ran", fastest[baselineCase])
	require.Greater(t, fastest[unknownCase], time.Millisecond,
		"an unknown username answered in %s, which enumerates accounts", fastest[unknownCase])
	require.Greater(t, fastest[spentCase], time.Millisecond,
		"a login over the failure budget answered in %s, which says the account exists", fastest[spentCase])

	t.Logf("wrong password %s; unknown username %s (ratio %.3f); over budget %s (ratio %.3f); %d rounds",
		fastest[baselineCase], fastest[unknownCase], unknownRatio, fastest[spentCase], refusedRatio, blocks*len(checks))

	require.InDelta(t, 1.0, unknownRatio, tolerance,
		"an unknown username costs %.3f times a wrong password, which enumerates accounts", unknownRatio)

	require.InDelta(t, 1.0, refusedRatio, tolerance,
		"a login over the budget costs %.3f times a wrong password, which says which accounts are being guessed at",
		refusedRatio)
}

// pairedMedian compares each case with the baseline measured in the same
// block. The median limits the effect of pauses that slow only a few blocks.
func pairedMedian(series, baseline []time.Duration) float64 {
	ratios := make([]float64, len(series))
	for i := range series {
		ratios[i] = float64(series[i]) / float64(baseline[i])
	}

	slices.Sort(ratios)

	return ratios[len(ratios)/2]
}

// TestTheFailureBudgetIsUnderTheStandardsCeiling holds the numbers against the
// source they were chosen from. NIST SP 800-63B section 5.2.2 puts its ceiling
// at 100 consecutive failed attempts per account, so a record that held more
// than that could not be the basis of a limit anybody enforced over it. The
// record refuses nothing here, because a budget keyed by the account id cannot
// tell the owner from whoever is guessing at them. What bounds guessing is the
// last line: the price of a guess, a bounded number at a time.
func TestTheFailureBudgetIsUnderTheStandardsCeiling(t *testing.T) {
	t.Parallel()

	require.Positive(t, local.MaxFailures, "a budget of nothing refuses the first attempt")
	require.LessOrEqual(t, local.MaxFailures, 100,
		"the failure budget is over NIST SP 800-63B section 5.2.2's ceiling of 100 per account")
	require.Positive(t, local.FailureWindow, "a window of zero drains before it is read, so nothing is bounded")
	require.Positive(t, local.DefaultHashesAtOnce,
		"an unbounded number of concurrent argon2id passes is one memory block each to anything holding a socket")
}

// timeOf is one measurement of one call.
func timeOf(run func()) time.Duration {
	start := time.Now()

	run()

	return time.Since(start)
}
