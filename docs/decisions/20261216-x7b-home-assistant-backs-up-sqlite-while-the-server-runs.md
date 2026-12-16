---
title: "ADR-20261216-x7b: Home Assistant backs up SQLite while the server runs"
description: "Save SQLite databases during Home Assistant backups and report failed starts."
date: 2026-12-16
status: proposed
supersedes: []
amends: [ADR-20261119-r6y]
tags:
  - adr
---
# ADR-20261216-x7b: Home Assistant backs up SQLite while the server runs

<!-- nav:related -->
> [!NOTE]
> Index: [decisions](README.md)

## rules

1. Keep the server running during a Home Assistant backup. Copy each SQLite
   database with the SQLite backup API before Home Assistant reads the files.
   Complete a full checkpoint so the main file holds the copied transactions
   even if SQLite clears the write-ahead log while Home Assistant reads it.
2. Keep the original files in the archive. Home Assistant skips the hooks
   when the server is stopped, so a backup made then needs the originals.
3. Exclude the origin marker from the archive. On restore, check each database
   with SQLite. Use the copy when the original is missing or corrupt. On the original host, discard
   copies left after an interrupted backup.
4. Retry temporary SQLite startup failures for up to four minutes and
   17 seconds of waiting. Report a failed start through Home Assistant.
   Keep the Home Assistant API token out of the server environment.

## enforcement

The tests in `cmd/home-assistant-config` check a restore with pending log
entries, a restart with a copy left on disk, retries and notification delivery.

## rejected

| option | why not |
|---|---|
| Stop the server for every backup | Each backup disconnects every printer |
| Copy live database files alone | The database and its log can change between reads |
