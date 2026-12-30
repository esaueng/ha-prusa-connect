package xbuddy

import (
	"context"
	"errors"
	"fmt"
	"time"
)

const completionRollbackTimeout = 10 * time.Second

// complete answers one poll. ErrRegistrationPending is the printer's cue to
// keep polling, which is the whole of the wait-for-an-operator behaviour.
func (r *registrar) complete(ctx context.Context, code string) (Registration, error) {
	admitted, write, err := r.completeInTable(code)
	if err != nil {
		return Registration{}, err
	}

	if err = write.run(ctx); err != nil {
		return Registration{}, errors.Join(err, r.uncollect(context.WithoutCancel(ctx), admitted))
	}

	return admitted, nil
}

// completeInTable is complete's table half. It hands back the registration the
// printer walks away with and the write that stores it, which the caller makes
// with the lock released.
func (r *registrar) completeInTable(code string) (Registration, storeWrite, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	item, ok := r.byCode[code]
	if !ok || r.expiredLocked(item) {
		return Registration{}, storeWrite{}, fmt.Errorf("%w: %s", ErrUnknownCode, code)
	}

	if !item.Approved || r.decidingLocked(item.Fingerprint) {
		return Registration{}, storeWrite{}, ErrRegistrationPending
	}
	if item.completed && (r.mode == ModeToken || r.mode == ModeBoth) {
		return Registration{}, storeWrite{}, fmt.Errorf("%w: %s", ErrUnknownCode, code)
	}

	// A registration this process did not mint has a digest and no token.
	// An approved printer that had not collected its token before a restart
	// receives a fresh one here. A completed token registration cannot reach
	// this point, so its code cannot replace the printer's saved credential.
	if item.Token == "" {
		token, err := randomToken()
		if err != nil {
			return Registration{}, storeWrite{}, err
		}

		delete(r.tokens, item.tokenHash)

		item.Token, item.tokenHash = token, digestOf(token)

		r.allowLocked(item)
	}

	item.completed = true

	return item.Registration, r.saveLocked(item), nil
}

// uncollect makes a code usable again whose token could not be stored as
// collected. A registration that was replaced in the meantime is left alone.
//
// The table is put right at once, so the printer may poll again whatever
// happens to the write. That write comes after an approval in progress, which
// may be storing the entry as collected.
func (r *registrar) uncollect(ctx context.Context, admitted Registration) error {
	r.mu.Lock()

	item := r.byCode[admitted.Code]
	if item == nil || !item.completed || item.Token != admitted.Token {
		r.mu.Unlock()

		return nil
	}

	item.completed = false
	r.mu.Unlock()

	if err := r.lockSettled(ctx, admitted.Fingerprint); err != nil {
		return err
	}

	var write storeWrite

	if r.byCode[admitted.Code] == item && !item.completed {
		write = r.saveLocked(item)
	}

	r.mu.Unlock()

	recovery, cancel := context.WithTimeout(ctx, completionRollbackTimeout)
	defer cancel()

	return write.run(recovery)
}
