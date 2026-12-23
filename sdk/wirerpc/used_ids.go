package wirerpc

import (
	"cmp"
	"slices"

	"github.com/prusa3d/prusa-connect/sdk/wire"
)

// maxIDRuns bounds the runs usedIDs holds. A peer that takes its ids in order
// needs one run, and one more for each id it has taken and not sent yet.
const maxIDRuns = 1024

// idStep is the distance between two ids of one side, which has every other id.
const idStep = 2

// usedIDs is the set of stream ids the peer has opened a stream with. An id
// opens one stream per connection, so a used id with no stream names one that
// is finished.
//
// It holds runs of ids and not single ones, so it stays small on a connection
// that opens millions of streams. Past maxIDRuns it forgets the lowest run. An
// id that low is then neither known as used nor as unused.
type usedIDs struct {
	// runs are in order and never touch.
	runs []idRun
	// forgotten is the highest id of the runs that were dropped, or zero.
	forgotten uint64
}

// idRun is every id of one side from first to last.
type idRun struct {
	first, last uint64
}

// find returns the run that holds an id, or the place of a new one.
func (u *usedIDs) find(id uint64) (int, bool) {
	return slices.BinarySearchFunc(u.runs, id, func(run idRun, id uint64) int {
		if run.first <= id && id <= run.last {
			return 0
		}

		return cmp.Compare(run.first, id)
	})
}

// has reports whether the peer has opened a stream with this id.
func (u *usedIDs) has(id wire.StreamID) bool {
	_, used := u.find(uint64(id))

	return used
}

// lost reports whether this id may be one the set has forgotten.
func (u *usedIDs) lost(id wire.StreamID) bool {
	return uint64(id) <= u.forgotten && !u.has(id)
}

// add records that the peer opened a stream with this id.
func (u *usedIDs) add(id wire.StreamID) {
	opened := uint64(id)

	at, used := u.find(opened)
	if used {
		return
	}

	follows := at > 0 && u.runs[at-1].last+idStep == opened
	precedes := at < len(u.runs) && opened+idStep == u.runs[at].first

	switch {
	case follows && precedes:
		u.runs[at-1].last = u.runs[at].last
		u.runs = slices.Delete(u.runs, at, at+1)
	case follows:
		u.runs[at-1].last = opened
	case precedes:
		u.runs[at].first = opened
	default:
		u.runs = slices.Insert(u.runs, at, idRun{first: opened, last: opened})
	}

	// The lowest run is the oldest one of a peer that takes its ids in order.
	if len(u.runs) > maxIDRuns {
		u.forgotten = max(u.forgotten, u.runs[0].last)
		u.runs = slices.Delete(u.runs, 0, 1)
	}
}
