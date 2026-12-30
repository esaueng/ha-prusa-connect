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
		var rollback storeWrite
		r.mu.Lock()
		if item := r.byCode[code]; item != nil && item.completed && item.Token == admitted.Token {
			item.completed = false

			// An approval of the printer's newer code is about to replace this
			// row, and a write behind it would bring the row back.
			if !r.decidingLocked(item.Fingerprint) {
				rollback = r.saveLocked(item)
			}
		}
		r.mu.Unlock()

		// Another decision may have queued a save while this one was in flight.
		// Write the uncollected state after it, even if the request was cancelled.
		recovery, cancel := context.WithTimeout(context.WithoutCancel(ctx), completionRollbackTimeout)
		defer cancel()
		return Registration{}, errors.Join(err, rollback.run(recovery))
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
