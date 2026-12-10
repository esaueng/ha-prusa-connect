package sources

// SetWaiting has a Refresh that waits for another read of the fleet call
// waiting first. It is set before any Refresh runs.
func SetWaiting(t *Table, waiting func()) { t.waiting = waiting }
