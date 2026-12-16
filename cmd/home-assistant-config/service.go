package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const notificationURL = "http://supervisor/core/api/services/persistent_notification/create"

func command(mode string) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	token := os.Getenv("SUPERVISOR_TOKEN")
	if token == "" {
		token = os.Getenv("HASSIO_TOKEN")
	}
	for _, key := range []string{"SUPERVISOR_TOKEN", "HASSIO_TOKEN"} {
		if err := os.Unsetenv(key); err != nil {
			return err
		}
	}
	switch mode {
	case "backup":
		return prepareBackup(ctx, dataDir)
	case "finish":
		return finishBackup(dataDir)
	case "restore":
		return restoreBackup(ctx, dataDir)
	case "serve":
		alert := func() {
			if e := notify(ctx, notificationURL, token); e != nil {
				fmt.Fprintln(os.Stderr, "Home Assistant notification failed", e)
			}
		}
		const warningDelay = 75 * time.Second
		err := monitorStart(ctx, warningDelay, serverListening, alert, func() error {
			return recoverService(ctx, startServer, time.Second)
		})
		if ctx.Err() != nil {
			return nil
		}
		if err != nil {
			alert()
		}
		return err
	default:
		return errors.New("unknown Home Assistant command")
	}
}

func serverListening(ctx context.Context) bool {
	const timeout = time.Second
	dialer := net.Dialer{Timeout: timeout}
	conn, err := dialer.DialContext(ctx, "tcp", "127.0.0.1:8080")
	if err != nil {
		return false
	}
	return conn.Close() == nil
}

// A startup can block inside SQLite before the first retry.
func monitorStart(
	ctx context.Context,
	delay time.Duration,
	ready func(context.Context) bool,
	alert func(),
	run func() error,
) error {
	done := make(chan struct{})
	timer := time.AfterFunc(delay, func() {
		defer close(done)
		if ctx.Err() == nil && !ready(ctx) && ctx.Err() == nil {
			alert()
		}
	})
	err := run()
	if !timer.Stop() {
		<-done
	}
	return err
}

func recoverService(
	ctx context.Context,
	start func(context.Context) (bool, error),
	second time.Duration,
) error {
	for _, delay := range []int{2, 5, 10, 20, 40, 60, 60, 60, 0} {
		retry, err := start(ctx)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !retry || delay == 0 {
			return err
		}
		fmt.Fprintf(os.Stderr, "SQLite unavailable. Retrying in %d seconds.\n", delay)
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(time.Duration(delay) * second):
		}
	}
	return nil
}

type errorTail struct{ text string }

func (t *errorTail) Write(p []byte) (int, error) {
	const limit = 4096
	t.text += string(p)
	if len(t.text) > limit {
		t.text = t.text[len(t.text)-limit:]
	}
	return len(p), nil
}

func startServer(ctx context.Context) (bool, error) {
	cmd := exec.CommandContext(ctx, "/usr/local/bin/ha-prusa-connect")
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	var tail errorTail
	cmd.Stdout = os.Stdout
	cmd.Stderr = io.MultiWriter(os.Stderr, &tail)
	err := cmd.Run()
	// A stopped backup skips both hooks. Drop copies the post hook missed.
	if _, e := os.Lstat(filepath.Join(dataDir, localMarker)); e == nil {
		cleanup := exec.CommandContext(
			context.WithoutCancel(ctx),
			"/usr/bin/setpriv",
			"--reuid=prusa",
			"--regid=prusa",
			"--clear-groups",
			"--no-new-privs",
			"/usr/local/bin/ha-prusa-connect-config",
			"finish",
		)
		cleanup.Stderr = os.Stderr
		if e = cleanup.Run(); e != nil {
			fmt.Fprintln(os.Stderr, "Remove interrupted backup", e)
		}
	}
	return err != nil && tail.retryable(), err
}

func (t *errorTail) retryable() bool {
	return strings.Contains(t.text, "disk I/O error (4874)") ||
		strings.Contains(t.text, "database is locked (5)")
}

func notify(ctx context.Context, endpoint, token string) error {
	if token == "" {
		return errors.New("missing Home Assistant API access")
	}
	const body = `{"notification_id":"ha_prusa_connect_failure","title":"Prusa Connect server error","message":"The server failed to start or exited unexpectedly. Check the app status, free disk space and the Prusa Connect log."}`
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	const notificationTimeout = 5 * time.Second
	client := http.Client{
		Timeout:       notificationTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode < http.StatusOK || res.StatusCode >= http.StatusMultipleChoices {
		return fmt.Errorf("notification returned HTTP %d", res.StatusCode)
	}
	return nil
}
