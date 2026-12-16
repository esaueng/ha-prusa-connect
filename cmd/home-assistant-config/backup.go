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
	src := url.URL{Scheme: "file", Path: source, RawQuery: "mode=ro&_pragma=busy_timeout(5000)"}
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
	return conn.Raw(func(driver any) error {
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
func restoreBackup(dir string) error {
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
		rel := strings.TrimPrefix(path, snapshot+"/")
		for _, suffix := range []string{"-shm", "-wal", "-journal"} {
			if e := root.Remove(rel + suffix); e != nil && !errors.Is(e, fs.ErrNotExist) {
				return e
			}
		}
		return root.Rename(path, rel)
	})
	if err != nil {
		return err
	}
	return finishBackup(dir)
}
