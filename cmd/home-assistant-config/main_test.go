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

func TestUpgradeOffersEveryModuleTheImageCarries(t *testing.T) {
	t.Parallel()

	// An installation made when the image carried the camera extension alone.
	path := writeConfig(t, `# Modules this server offers.
core:
  modules_local:
    github.com/prusa3d/buddy3d-camera: /opt/modules/buddy3d-camera
  discovery:
    enabled: false
`)
	require.NoError(t, addLocalModules(path, appDefaults))
	updated, err := os.ReadFile(path)
	require.NoError(t, err)
	require.Contains(t, string(updated), "# Modules this server offers.")

	core, err := config.Load(path)
	require.NoError(t, err)
	require.NoError(t, core.Validate())
	require.Equal(t, map[string]string{
		"github.com/esaueng/spaghetti-detection": "/opt/modules/spaghetti-detection",
		"github.com/prusa3d/buddy3d-camera":      "/opt/modules/buddy3d-camera",
		"github.com/prusa3d/server-slicing":      "/opt/modules/server-slicing",
	}, core.ModulesLocal)
	require.NotNil(t, core.Discovery.Enabled)
	require.False(t, *core.Discovery.Enabled)

	require.NoError(t, addLocalModules(path, appDefaults))
	same, err := os.ReadFile(path)
	require.NoError(t, err)
	require.Equal(t, updated, same)
}

func TestUpgradeKeepsAModuleTheOperatorPointedElsewhere(t *testing.T) {
	t.Parallel()

	path := writeConfig(t, `core:
  modules_local:
    github.com/prusa3d/server-slicing: /data/my-slicer
`)
	require.NoError(t, addLocalModules(path, appDefaults))
	core, err := config.Load(path)
	require.NoError(t, err)
	require.Equal(t, "/data/my-slicer", core.ModulesLocal["github.com/prusa3d/server-slicing"])
	require.Equal(t, "/opt/modules/buddy3d-camera", core.ModulesLocal["github.com/prusa3d/buddy3d-camera"])
}

func TestUpgradeAddsTheModulesToAConfigurationWithoutThem(t *testing.T) {
	t.Parallel()

	for _, content := range []string{
		"resources: {}\n",
		"core:\n  site: workshop\n",
		"core:\n  modules_local:\n",
	} {
		path := writeConfig(t, content)
		require.NoError(t, addLocalModules(path, appDefaults))
		core, err := config.Load(path)
		require.NoError(t, err, content)
		require.Len(t, core.ModulesLocal, 3, content)
	}
}

func TestUpgradeLeavesAModulesEntryThatIsNotAMapping(t *testing.T) {
	t.Parallel()

	content := "core:\n  modules_local: /opt/modules\n"
	path := writeConfig(t, content)
	require.NoError(t, addLocalModules(path, appDefaults))
	after, err := os.ReadFile(path)
	require.NoError(t, err)
	require.Equal(t, content, string(after))
}

func writeConfig(t *testing.T, content string) string {
	t.Helper()

	path := filepath.Join(t.TempDir(), "config.yaml")
	require.NoError(t, os.WriteFile(path, []byte(content), 0o600))

	return path
}
