package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/prusa3d/prusa-connect/internal/app/config"
	"github.com/prusa3d/prusa-connect/internal/app/resource"
	"github.com/prusa3d/prusa-connect/internal/kernel/ref"
)

const appDefaults = "../../deploy/home-assistant/ha-prusa-connect/server.yaml"

func TestUpgradeAddsThePackagedDatabaseAndKeepsOperatorSettings(t *testing.T) {
	t.Parallel()

	path := writeConfig(t, `# Use a local store for print files.
core:
  site: workshop
resources:
  storage:
    print-files:
      type: filesystem
      config:
        root: ./print-files
`)
	require.NoError(t, addRecordDatabase(path, appDefaults))
	updated, err := os.ReadFile(path)
	require.NoError(t, err)
	require.Contains(t, string(updated), "# Use a local store for print files.")

	core, err := config.Load(path)
	require.NoError(t, err)
	require.NoError(t, core.Validate())
	require.Equal(t, "workshop", core.Site)
	doc, err := resource.Load(resource.Paths{File: path, Overlay: core.Overlay})
	require.NoError(t, err)
	require.Empty(t, doc.Failures)
	require.Len(t, doc.Instances, 2)

	storage, err := ref.New(ref.KindStorage, "print-files")
	require.NoError(t, err)
	held, found := doc.Find(storage)
	require.True(t, found)
	require.JSONEq(t, `{"root":"./print-files"}`, string(held.Spec.Config))

	db, err := ref.New(ref.KindDB, "records")
	require.NoError(t, err)
	held, found = doc.Find(db)
	require.True(t, found)
	require.Equal(t, "sqlite", held.Spec.Type)
	require.True(t, held.Spec.Enabled)
	require.JSONEq(t, `{"path":"./records.db"}`, string(held.Spec.Config))

	require.NoError(t, addRecordDatabase(path, appDefaults))
	same, err := os.ReadFile(path)
	require.NoError(t, err)
	require.Equal(t, updated, same)
}

func TestUpgradeKeepsAnOperatorDatabase(t *testing.T) {
	t.Parallel()

	for _, test := range []struct{ name, yaml, overlay string }{
		{
			name: "file",
			yaml: `resources:
  db:
    custom:
      type: sqlite
      enabled: false
      config:
        path: ./operator-records.db
`,
		},
		{
			name:    "overlay",
			overlay: `{"version":1,"instances":[{"kind":"db","name":"custom","type":"sqlite","enabled":true,"config":{"path":"./operator-records.db"}}]}`,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			path := writeConfig(t, test.yaml)
			if test.overlay != "" {
				overlay := filepath.Join(filepath.Dir(path), "resources.json")
				require.NoError(t, os.WriteFile(overlay, []byte(test.overlay), 0o600))
				before := "core:\n  overlay: " + overlay + "\n"
				require.NoError(t, os.WriteFile(path, []byte(before), 0o600))
			}
			before, err := os.ReadFile(path)
			require.NoError(t, err)
			require.NoError(t, addRecordDatabase(path, appDefaults))
			after, err := os.ReadFile(path)
			require.NoError(t, err)
			require.Equal(t, before, after)
		})
	}
}

func writeConfig(t *testing.T, content string) string {
	t.Helper()

	path := filepath.Join(t.TempDir(), "config.yaml")
	require.NoError(t, os.WriteFile(path, []byte(content), 0o600))

	return path
}
