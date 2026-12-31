package builtin_test

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/prusa3d/prusa-connect/internal/app/builtin"
	"github.com/prusa3d/prusa-connect/internal/kernel/ref"
)

// The age a picture is deleted at. Only a duration somebody can read deletes
// anything: a mistyped one is an error, and never the default of a week.
func TestACameraSaysHowLongItsPicturesAreKept(t *testing.T) {
	t.Parallel()

	const week = 7 * 24 * time.Hour

	camera, err := ref.New(ref.KindCamera, "bed-cam")
	require.NoError(t, err)

	for _, tc := range []struct {
		name, config string
		want         builtin.CameraKeep
		refused      bool
	}{
		{name: "nothing written", config: `{}`, want: builtin.CameraKeep{For: week, Storage: "local"}},
		{name: "an empty text", config: `{"snapshot_keep":""}`, want: builtin.CameraKeep{For: week, Storage: "local"}},
		{
			name:   "a time and a storage",
			config: `{"snapshot_keep":"24h","snapshot_storage":"nas"}`,
			want:   builtin.CameraKeep{For: 24 * time.Hour, Storage: "nas"},
		},
		{name: "every picture", config: `{"snapshot_keep":"0"}`, want: builtin.CameraKeep{Storage: "local"}},
		{
			name:   "a recording that is off or cannot be read",
			config: `{"snapshot_every":"soon","snapshot_keep":"24h"}`,
			want:   builtin.CameraKeep{For: 24 * time.Hour, Storage: "local"},
		},
		{name: "days, which Go has no unit for", config: `{"snapshot_keep":"30d"}`, refused: true},
		{name: "a number", config: `{"snapshot_keep":30}`, refused: true},
		{name: "a negative time", config: `{"snapshot_keep":"-24h"}`, refused: true},
		{name: "a storage that is no name", config: `{"snapshot_storage":7}`, refused: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			got, refusal := builtin.CameraKeepOf(camera, json.RawMessage(tc.config))
			if tc.refused {
				require.ErrorIs(t, refusal, builtin.ErrAdapterConfig)

				return
			}

			require.NoError(t, refusal)
			require.Equal(t, tc.want, got)
		})
	}
}
