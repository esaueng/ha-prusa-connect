package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

const (
	dataDir     = "/data/prusa-connect"
	snapshot    = ".ha-sqlite-snapshot"
	staging     = ".ha-sqlite-staging"
	localMarker = ".ha-backup-origin"
	header      = "SQLite format 3\x00"
)

// Supervisor omits the origin marker from the archive. A crash before the
// post hook leaves the marker on the running host, where newer writes win.
func prepareBackup(ctx context.Context, dir string) (err error) {
	if err = finishBackup(dir); err != nil {
		return err
	}
	if err = os.WriteFile(filepath.Join(dir, localMarker), nil, privateFileMode); err != nil {
		return err
	}
	defer func() {
		if err != nil {
			err = errors.Join(err, finishBackup(dir))
		}
	}()
	tmp := filepath.Join(dir, staging)
	if err = os.Mkdir(tmp, 0o700); err != nil {
		return err
	}
	err = filepath.WalkDir(dir, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if path == tmp {
			return filepath.SkipDir
		}
		if !d.Type().IsRegular() || strings.HasSuffix(path, "-wal") || strings.HasSuffix(path, "-shm") {
			return nil
		}
		ok, readErr := isDatabase(path)
		if readErr != nil || !ok {
			return readErr
		}
		rel, relErr := filepath.Rel(dir, path)
		if relErr != nil {
			return relErr
		}
		return copyDatabase(ctx, path, filepath.Join(tmp, rel))
	})
	if err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(dir, snapshot))
}

func isDatabase(path string) (bool, error) {
	f, err := os.Open(path)
	if err != nil {
		return false, err
	}
	var buf [len(header)]byte
	_, err = io.ReadFull(f, buf[:])
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		err = nil
	}
	return string(buf[:]) == header, errors.Join(err, f.Close())
}

func copyDatabase(ctx context.Context, source, dest string) (err error) {
	if err = os.MkdirAll(filepath.Dir(dest), 0o700); err != nil {
		return err
	}
	src := url.URL{Scheme: "file", Path: source, RawQuery: "mode=rw&_pragma=busy_timeout(5000)"}
	dst := url.URL{Scheme: "file", Path: dest}
	db, err := sql.Open("sqlite", src.String())
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, db.Close()) }()
	conn, err := db.Conn(ctx)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, conn.Close()) }()
	err = conn.Raw(func(driver any) error {
		api, ok := driver.(interface {
			NewBackup(string) (*sqlite.Backup, error)
		})
		if !ok {
			return errors.New("SQLite backup API unavailable")
		}
		b, e := api.NewBackup(dst.String())
		if e != nil {
			return e
		}
		_, e = b.Step(-1)
		return errors.Join(e, b.Finish())
	})
	if err != nil {
		return err
	}
	// Supervisor reads the database and WAL separately. If SQLite recycles
	// the WAL between those reads, the main file must already contain every
	// transaction that the snapshot includes.
	var busy, frames, written int
	if err = conn.QueryRowContext(ctx, "PRAGMA wal_checkpoint(FULL)").Scan(&busy, &frames, &written); err != nil {
		return err
	}
	if busy != 0 || written != frames {
		return fmt.Errorf("incomplete SQLite checkpoint (%d of %d frames)", written, frames)
	}
	return nil
}

func finishBackup(dir string) error {
	for _, name := range []string{staging, snapshot, localMarker} {
		if err := os.RemoveAll(filepath.Join(dir, name)); err != nil {
			return err
		}
	}
	return nil
}

// Consume each copy by rename. After an interrupted restore the remaining
// files can be installed before any server process opens a database.
func restoreBackup(ctx context.Context, dir string) error {
	if _, err := os.Lstat(filepath.Join(dir, localMarker)); err == nil {
		return finishBackup(dir)
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	if _, err = root.Lstat(snapshot); errors.Is(err, fs.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	err = fs.WalkDir(root.FS(), snapshot, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			return nil
		}
		if !d.Type().IsRegular() {
			return fmt.Errorf("unexpected snapshot entry %s", path)
		}
		return restoreDatabase(ctx, root, path)
	})
	if err != nil {
		return err
	}
	return finishBackup(dir)
}

func restoreDatabase(ctx context.Context, root *os.Root, path string) error {
	rel := strings.TrimPrefix(path, snapshot+"/")
	if e := root.Remove(rel + "-shm"); e != nil && !errors.Is(e, fs.ErrNotExist) {
		return e
	}
	keep, e := validOriginal(ctx, root, rel)
	if e != nil {
		return e
	}
	if keep {
		return root.Remove(path)
	}
	for _, suffix := range []string{"-shm", "-wal", "-journal"} {
		if e = root.Remove(rel + suffix); e != nil && !errors.Is(e, fs.ErrNotExist) {
			return e
		}
	}
	return root.Rename(path, rel)
}

// A forced stop can leave a snapshot in a later offline archive. SQLite
// reads committed WAL frames during the check. A disk or permission error
// must stop the restore before it replaces a potentially newer database.
func validOriginal(ctx context.Context, root *os.Root, name string) (ok bool, err error) {
	info, err := root.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if !info.Mode().IsRegular() {
		return false, fmt.Errorf("unexpected database entry %s", name)
	}
	source := filepath.Join(root.Name(), name)
	resolved, err := filepath.EvalSymlinks(source)
	if err != nil {
		return false, err
	}
	base, err := filepath.EvalSymlinks(root.Name())
	if err != nil {
		return false, err
	}
	if resolved != filepath.Join(base, name) {
		return false, fmt.Errorf("unexpected database link %s", name)
	}
	if ok, err = isDatabase(source); !ok || err != nil {
		return false, err
	}
	uri := url.URL{Scheme: "file", Path: source, RawQuery: "mode=rw"}
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return false, err
	}
	defer func() { err = errors.Join(err, db.Close()) }()
	var result string
	err = db.QueryRowContext(ctx, "PRAGMA integrity_check").Scan(&result)
	var engine *sqlite.Error
	if errors.As(err, &engine) &&
		(engine.Code()&0xff == sqlite3.SQLITE_CORRUPT || engine.Code() == sqlite3.SQLITE_NOTADB) {
		return false, nil
	}
	return result == "ok", err
}
