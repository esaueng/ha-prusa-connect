package rtsp

import (
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/stretchr/testify/require"
)

// answering is a snapshot endpoint in the same process, so a test can move the
// clock with synctest.
type answering struct{ handle http.HandlerFunc }

func (a answering) RoundTrip(req *http.Request) (*http.Response, error) {
	recorder := httptest.NewRecorder()
	a.handle(recorder, req)

	return recorder.Result(), nil
}

// TestAFastCameraClockDoesNotFreezeTheStill is a camera whose clock runs a year
// ahead. Its picture is dated on this server's clock, and the next one is
// fetched when the interval has passed.
func TestAFastCameraClockDoesNotFreezeTheStill(t *testing.T) {
	t.Parallel()

	synctest.Test(t, func(t *testing.T) {
		var served atomic.Int32

		stills := newStills(Config{SnapshotURL: "http://camera.invalid/snapshot.jpg"}, nil)
		stills.client.Transport = answering{func(w http.ResponseWriter, _ *http.Request) {
			ahead := time.Now().AddDate(1, 0, 0).UTC()
			w.Header().Set("Date", ahead.Format(http.TimeFormat))
			w.Header().Set("Last-Modified", ahead.Add(-time.Minute).Format(http.TimeFormat))
			_, _ = w.Write([]byte{0xFF, 0xD8, 0xFF, byte(served.Add(1))})
		}}

		first, err := stills.get(t.Context())
		require.NoError(t, err)
		require.WithinDuration(t, time.Now().Add(-time.Minute), first.Taken, time.Second)

		time.Sleep(stillInterval)

		second, err := stills.get(t.Context())
		require.NoError(t, err)
		require.NotEqual(t, first.Bytes, second.Bytes, "the first picture was answered again")
	})
}

// TestADeviceStampIsNeverLaterThanNow covers a camera that sends no Date, whose
// clock cannot be measured.
func TestADeviceStampIsNeverLaterThanNow(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 12, 22, 9, 0, 0, 0, time.UTC)

	for name, tc := range map[string]struct {
		modified string
		want     time.Time
	}{
		"no stamp":       {"", now},
		"a wrong stamp":  {"yesterday", now},
		"in the past":    {now.Add(-time.Hour).Format(http.TimeFormat), now.Add(-time.Hour)},
		"in the future":  {now.Add(time.Hour).Format(http.TimeFormat), now},
		"at this moment": {now.Format(http.TimeFormat), now},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			header := http.Header{}
			header.Set("Last-Modified", tc.modified)
			require.Equal(t, tc.want, takenAt(header, now))
		})
	}
}
