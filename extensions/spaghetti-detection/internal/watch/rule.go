package watch

import "github.com/esaueng/spaghetti-detection/internal/store"

// The rule of an alert. One bad score is often a hand in front of the camera
// or a nozzle in the way, so it takes several.
const (
	// wanted is how many pictures of the print a camera must have taken.
	wanted = 3
	// confirmFrom is the most a second opinion has to reach. A person who
	// asked for more alerts gets the lower bar of their choice.
	confirmFrom = 0.75
)

// The score that counts as bad, for each choice of a person.
const (
	badLow    = 0.93
	badNormal = 0.85
	badHigh   = 0.70
)

// Threshold is the score from which a picture counts as bad.
func Threshold(s store.Sensitivity) float64 {
	switch s {
	case store.Low:
		return badLow
	case store.High:
		return badHigh
	case store.Normal:
	}

	return badNormal
}

// suspicious answers whether the scores of one camera, oldest first, look
// like a failed print: the newest is bad, and so is one of the two before it.
func suspicious(scores []float64, bad float64) bool {
	if len(scores) < wanted {
		return false
	}

	last := scores[len(scores)-wanted:]

	return last[2] >= bad && max(last[0], last[1]) >= bad
}

// confirmed answers whether the second opinion agrees.
func confirmed(score, bad float64) bool { return score >= min(confirmFrom, bad) }
