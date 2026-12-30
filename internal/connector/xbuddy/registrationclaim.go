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
func (r *registrar) withdraw(item *entry) {
	r.mu.Lock()
	defer r.mu.Unlock()

	if item == nil || item.Approved || r.byCode[item.Code] != item {
		return
	}

	r.forgetLocked(item)
}

// approval is one decision that is in the table and not in the store yet, with
// what it takes to undo it.
type approval struct {
	item *entry
	// before is the entry as it was, and held is the registration it replaced,
	// which is nil for a printer that had none.
	before entry
	held   *entry
	view   admission.Registration
	write  storeWrite
}

// Approve lets one registration through, which is the operator's half of the
// handshake. It is exported because the host's own surface is what an operator
// reaches, and the driver is the only thing holding the table.
//
// An approval the store did not take is no approval. The caller is told it
// failed, so the printer must not get in on it and the registration it would
// have replaced has to keep working.
func (r *registrar) Approve(ctx context.Context, code, by string) (admission.Registration, error) {
	r.approvals.Lock()
	defer r.approvals.Unlock()

	made, err := r.approveInTable(code, by)
	if err != nil {
		return admission.Registration{}, err
	}

	err = made.write.run(ctx)
	r.settle(made, err == nil)

	if err != nil {
		return admission.Registration{}, err
	}

	return made.view, nil
}

// approveInTable is Approve's table half. It hands back what an operator is
// shown and the write that stores the decision, which the caller makes with the
// lock released.
func (r *registrar) approveInTable(code, by string) (approval, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	item, ok := r.byCode[code]
	if !ok || r.expiredLocked(item) {
		return approval{}, fmt.Errorf("%w: %s", ErrUnknownCode, code)
	}

	made := approval{item: item, before: *item}

	item.deciding = true
	item.endorsed = true
	item.admittedBy = by
	item.admittedAt = r.now()
	// The clock stops mattering here. What expires is a code nobody has typed;
	// this one has been typed, and the printer behind it is now the fleet's.
	item.expiresAt = time.Time{}

	if r.claims[item.Fingerprint] == item {
		made.held = r.promoteLocked(item)
	}

	r.approveLocked(item)

	made.view, made.write = r.operatorViewLocked(item), r.saveLocked(item)

	return made, nil
}

// promoteLocked puts a claim in the place of the registration the printer had,
// whose token stops working here, and returns that registration. The caller
// holds the lock.
func (r *registrar) promoteLocked(item *entry) *entry {
	held := r.byFingerprint[item.Fingerprint]

	delete(r.claims, item.Fingerprint)
	delete(r.byCode, held.Code)
	delete(r.tokens, held.tokenHash)

	// The printer keeps its place, because the oldest entry wins a prefix. A
	// newer place would let another registration take over its header.
	item.seq = held.seq

	r.byFingerprint[item.Fingerprint] = item
	r.reindexPrefixesLocked()

	return held
}

// settle ends an approval whose store write was made, and undoes one the store
// did not take. An entry that was rejected or removed in the meantime stays
// gone.
func (r *registrar) settle(made approval, stored bool) {
	r.mu.Lock()
	defer r.mu.Unlock()

	item, held := made.item, made.held
	item.deciding = false

	if stored || r.byFingerprint[item.Fingerprint] != item {
		return
	}

	delete(r.tokens, item.tokenHash)
	delete(r.fingerprints, item.Fingerprint)

	*item = made.before

	if item.Approved {
		r.allowLocked(item)
	}

	if held == nil {
		return
	}

	r.byFingerprint[held.Fingerprint] = held
	r.byCode[held.Code] = held
	r.allowLocked(held)

	// The printer may have asked once more since, and its newest code counts.
	if _, newer := r.claims[item.Fingerprint]; newer {
		delete(r.byCode, item.Code)
	} else {
		r.claims[item.Fingerprint] = item
	}

	r.reindexPrefixesLocked()
}
