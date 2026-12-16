package main

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestLiveBackup(t *testing.T) {
	t.Parallel()
	for _, restore := range []bool{false, true} {
		name := "restart after interrupted backup"
		if restore {
			name = "restore from archive"
		}
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			dir := t.TempDir()
			path := filepath.Join(dir, "sub", "records.db")
			require.NoError(t, os.Mkdir(filepath.Dir(path), 0o700))
			db, err := sql.Open("sqlite", path)
			require.NoError(t, err)
			_, err = db.Exec("PRAGMA journal_mode=WAL; CREATE TABLE items(id INTEGER); INSERT INTO items VALUES(1)")
			require.NoError(t, err)
			require.FileExists(t, path+"-wal")
			require.NoError(t, prepareBackup(t.Context(), dir))
			_, err = db.Exec("INSERT INTO items VALUES(2)")
			require.NoError(t, err)
			require.NoError(t, db.Close())
			want := 2
			if restore {
				require.NoError(t, os.Remove(filepath.Join(dir, localMarker)))
				for _, suffix := range []string{"", "-wal", "-shm", "-journal"} {
					require.NoError(t, os.WriteFile(path+suffix, []byte("partial live copy"), privateFileMode))
				}
				want = 1
			}
			require.NoError(t, restoreBackup(t.Context(), dir))
			require.NoError(t, restoreBackup(t.Context(), dir))
			require.NoDirExists(t, filepath.Join(dir, snapshot))
			db, err = sql.Open("sqlite", path)
			require.NoError(t, err)
			var count int
			require.NoError(t, db.QueryRow("SELECT count(*) FROM items").Scan(&count))
			require.Equal(t, want, count)
			var status string
			require.NoError(t, db.QueryRow("PRAGMA integrity_check").Scan(&status))
			require.Equal(t, "ok", status)
			require.NoError(t, db.Close())
		})
	}
}

func TestBadDatabaseFailsBackup(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "broken.db"), []byte(header+"broken"), privateFileMode))
	require.Error(t, prepareBackup(t.Context(), dir))
	require.NoDirExists(t, filepath.Join(dir, snapshot))
	require.NoDirExists(t, filepath.Join(dir, staging))
}

func TestRecovery(t *testing.T) {
	t.Parallel()
	failure := errors.New("failed")
	calls := 0
	start := func(context.Context) (bool, error) { calls++; return true, failure }
	require.ErrorIs(t, recoverService(t.Context(), start, 0), failure)

	require.Equal(t, 9, calls)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	require.ErrorIs(
		t,
		recoverService(ctx, func(context.Context) (bool, error) { cancel(); return true, failure }, time.Second),
		context.Canceled,
	)
	require.ErrorIs(
		t,
		recoverService(t.Context(), func(context.Context) (bool, error) { return false, failure }, 0),
		failure,
	)
}

func TestFailureNotification(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil || r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer test-value" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		if !strings.Contains(string(body), "ha_prusa_connect_failure") {
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer server.Close()
	require.NoError(t, notify(t.Context(), server.URL, "test-value"))
	require.Error(t, notify(t.Context(), server.URL, "invalid"))
}

func TestSQLiteFailureAcrossWrites(t *testing.T) {
	t.Parallel()
	var tail errorTail
	_, err := tail.Write([]byte("authz: the graph is not in write-ahead logging after 50 attempts: disk I/O"))
	require.NoError(t, err)
	require.False(t, tail.retryable())
	_, err = tail.Write([]byte(" error (4874)"))
	require.NoError(t, err)
	require.True(t, tail.retryable())
}

func TestBusyMigration(t *testing.T) {
	t.Parallel()
	tail := errorTail{text: "begin the migration: database is locked (5) (SQLITE_BUSY)"}
	require.True(t, tail.retryable())
	tail.text = "database disk image is malformed (11)"
	require.False(t, tail.retryable())
}

func TestSupervisorEnvironment(t *testing.T) {
	t.Setenv("HASSIO_TOKEN", "legacy")
	t.Setenv("SUPERVISOR_TOKEN", "current")
	require.Error(t, command("unknown"))
	for _, key := range []string{"HASSIO_TOKEN", "SUPERVISOR_TOKEN"} {
		_, present := os.LookupEnv(key)
		require.False(t, present)
	}
}

func TestSlowStartAlert(t *testing.T) {
	t.Parallel()
	alerted := make(chan struct{})
	require.NoError(
		t,
		monitorStart(
			t.Context(),
			time.Millisecond,
			func(context.Context) bool { return false },
			func() { close(alerted) },
			func() error {
				select {
				case <-alerted:
					return nil
				case <-time.After(5 * time.Second):
					return errors.New("missing startup alert")
				}
			},
		),
	)
}

func TestStoppedBackupAfterForcedKill(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "records.db")
	db, err := sql.Open("sqlite", path)
	require.NoError(t, err)
	_, err = db.Exec("PRAGMA journal_mode=WAL; CREATE TABLE items(id INTEGER); INSERT INTO items VALUES(1)")
	require.NoError(t, err)
	require.NoError(t, prepareBackup(t.Context(), dir))
	_, err = db.Exec("INSERT INTO items VALUES(2)")
	require.NoError(t, err)
	restored := t.TempDir()
	require.NoError(t, os.CopyFS(restored, os.DirFS(dir)))
	require.NoError(t, db.Close())
	require.NoError(t, os.Remove(filepath.Join(restored, localMarker)))
	require.NoError(t, restoreBackup(t.Context(), restored))
	db, err = sql.Open("sqlite", filepath.Join(restored, "records.db"))
	require.NoError(t, err)
	var rows int
	require.NoError(t, db.QueryRow("SELECT count(*) FROM items").Scan(&rows))
	require.Equal(t, 2, rows)
	require.NoError(t, db.Close())
}

func TestArchiveCrossesWALCheckpoint(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "records.db")
	db, err := sql.Open("sqlite", path)
	require.NoError(t, err)
	_, err = db.Exec(
		"PRAGMA journal_mode=WAL; CREATE TABLE items(id INTEGER); INSERT INTO items VALUES(1); PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO items VALUES(2)",
	)
	require.NoError(t, err)
	require.NoError(t, prepareBackup(t.Context(), dir))
	restored := t.TempDir()
	require.NoError(t, os.CopyFS(restored, os.DirFS(dir)))
	_, err = db.Exec("PRAGMA wal_checkpoint(TRUNCATE)")
	require.NoError(t, err)
	wal, err := os.ReadFile(path + "-wal")
	require.NoError(t, err)
	require.Empty(t, wal)
	require.NoError(t, os.WriteFile(filepath.Join(restored, "records.db-wal"), wal, privateFileMode))
	require.NoError(t, db.Close())
	require.NoError(t, os.Remove(filepath.Join(restored, localMarker)))
	require.NoError(t, restoreBackup(t.Context(), restored))
	db, err = sql.Open("sqlite", filepath.Join(restored, "records.db"))
	require.NoError(t, err)
	var rows int
	require.NoError(t, db.QueryRow("SELECT count(*) FROM items").Scan(&rows))
	require.Equal(t, 2, rows)
	require.NoError(t, db.Close())
}
