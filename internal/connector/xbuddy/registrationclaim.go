package xbuddy

import (
	"context"
	"fmt"
	"time"

	"github.com/prusa3d/prusa-connect/internal/kernel/admission"
)

// How a registration is decided, and how a printer this table already approved
// asks once more. See registrar.claims.

// claimLocked gives a printer that already has an approved registration a new
// code to wait on. A printer loses its token at a factory reset and when its
// settings file is loaded again, and asking is then its only way back.
//
// A second request replaces the first, so one printer never has two codes an
// operator could mix up, and the claims stay within the bound of the table. The
// caller holds the lock.
func (r *registrar) claimLocked(held *entry, meta Registration) (issued, []storeWrite, error) {
	item, err := r.mintLocked(meta)
	if err != nil {
		return issued{}, nil, err
	}

	// An approval writes about the rows of both, so their writes share turns.
	item.turns = held.turns

	var writes []storeWrite

	if previous, waiting := r.claims[item.Fingerprint]; waiting {
		delete(r.byCode, previous.Code)

		writes = append(writes, r.forgetStoredLocked(previous))
	}

	r.claims[item.Fingerprint] = item
	r.byCode[item.Code] = item

	return issued{code: item.Code, item: item}, append(writes, r.announceLocked(item)), nil
}

// withdraw takes back a registration whose store write failed, so its code
// never reached the printer. Left in the table, it would turn the printer away
// for as long as that code lives. One somebody approved since is kept.
func (r *registrar) withdraw(ctx context.Context, item *entry) {
	if item == nil {
		return
	}

	// The printer may have hung up, and its entry has to go all the same.
	if r.lockSettled(context.WithoutCancel(ctx), item.Fingerprint) != nil {
		return
	}
	defer r.mu.Unlock()

	if item.Approved || r.byCode[item.Code] != item {
		return
	}

	r.forgetLocked(item)
}

// Approve lets one registration through, which is the operator's half of the
// handshake. It is exported because the host's own surface is what an operator
// reaches, and the driver is the only thing holding the table.
//
// The store has the approval before the table does. An operator who reads that
// an approval failed has approved nothing: the printer keeps polling, and the
// registration it already had works the whole time.
func (r *registrar) Approve(ctx context.Context, code, by string) (admission.Registration, error) {
	r.decisions.Lock()
	defer r.decisions.Unlock()

	made, err := r.approvalOf(code, by)
	if err != nil {
		return admission.Registration{}, err
	}

	err = made.write.run(ctx)

	r.mu.Lock()
	defer r.mu.Unlock()

	r.deciding = nil
	close(r.settled)

	if err != nil {
		return admission.Registration{}, err
	}

	r.applyLocked(made)

	return r.operatorViewLocked(made.item), nil
}

// approval is one decision on its way through the store.
type approval struct {
	item  *entry
	by    string
	at    time.Time
	write storeWrite
}

// approvalOf is the decision an operator took about one code, with the write
// that stores it. The caller makes that write with the lock released.
func (r *registrar) approvalOf(code, by string) (approval, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	item, ok := r.byCode[code]
	if !ok || r.expiredLocked(item) {
		return approval{}, fmt.Errorf("%w: %s", ErrUnknownCode, code)
	}

	made := approval{item: item, by: by, at: r.now()}

	r.deciding, r.settled = item, make(chan struct{})

	stored := *item
	made.applyTo(&stored, r.byFingerprint[item.Fingerprint])
	made.write = r.saveLocked(&stored)

	return made, nil
}

// applyTo writes the decision into one entry. held is the registration the
// printer has in the table, which is the entry itself when it is no claim.
func (a approval) applyTo(item, held *entry) {
	item.Approved = true
	item.endorsed = true
	item.admittedBy = a.by
	item.admittedAt = a.at
	// The clock stops mattering here. What expires is a code nobody has typed;
	// this one has been typed, and the printer behind it is now the fleet's.
	item.expiresAt = time.Time{}
	// The printer keeps its place, because the oldest entry wins a prefix. A
	// newer place would let another registration take over its header.
	item.seq = held.seq
}

// applyLocked puts a decision in the table. A claim takes the place of the
// registration the printer had, whose code and token stop working here. The
// caller holds the lock.
func (r *registrar) applyLocked(made approval) {
	item := made.item
	held := r.byFingerprint[item.Fingerprint]

	made.applyTo(item, held)

	if held != item {
		delete(r.claims, item.Fingerprint)
		delete(r.byCode, held.Code)
		delete(r.tokens, held.tokenHash)

		r.byFingerprint[item.Fingerprint] = item
		r.reindexPrefixesLocked()
	}

	r.allowLocked(item)
}

// lockSettled takes the table lock at a moment when no approval for this
// printer is on its way to the store. What the caller then reads and writes is
// about the outcome, and no write can come between the approval and the table.
//
// The caller must hold no turn in the printer's writes, because the approval
// may be waiting for that turn. It unlocks unless an error came back.
func (r *registrar) lockSettled(ctx context.Context, fingerprint string) error {
	for {
		r.mu.Lock()

		if !r.decidingLocked(fingerprint) {
			return nil
		}

		settled := r.settled
		r.mu.Unlock()

		select {
		case <-settled:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

// decidingLocked reports whether an approval for this printer is on its way to
// the store. The caller holds the lock.
func (r *registrar) decidingLocked(fingerprint string) bool {
	return r.deciding != nil && r.deciding.Fingerprint == fingerprint
}
