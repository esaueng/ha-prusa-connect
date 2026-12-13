---
title: "ADR-20261213-5gj: the Home Assistant app updates from an app repository"
description: "Publish a prebuilt image per architecture and an app repository branch, so Home Assistant offers each version as an update."
date: 2026-12-13
status: proposed
supersedes: []
amends: [ADR-20261119-r6y]
tags:
  - adr
---
# ADR-20261213-5gj: the Home Assistant app updates from an app repository

<!-- nav:related -->
> [!NOTE]
> Index: [decisions](README.md) | Amends [ADR-20261119-r6y](20261119-r6y-home-assistant-runs-the-server-as-a-local-app.md)

A local app updates only when a person copies a new archive into
`local_apps`. Home Assistant offers an update in one click, or by itself,
for an app from an app repository. ADR-20261119-r6y rejected a prebuilt
image because each version would wait for the image. The release workflow
now builds and tests each archive anyway, so it can push the image it tested.

## rules

1. Push the image of each tested archive as
   `ghcr.io/esaueng/<arch>-ha-prusa-connect:<app version>`, from the same
   files the archive holds. Never push over a version that exists. Keep the
   package public.
2. Keep the app repository on the `ha-app` branch: `repository.yaml` and the
   app's folder, whose `config.yaml` names the image and the version. Only
   the release workflow writes the branch.
3. Move the branch to a version only after its release is published and
   anyone can pull the images of both architectures without credentials.
   Release the archives whether or not the images are pushed.
4. Keep publishing the archives. The local app of ADR-20261119-r6y still
   installs from them, and its rule 4 still holds for it.
5. Map the share folder in both apps. A local app with the `handover` option
   on copies `/data/prusa-connect` to `/share/ha-prusa-connect/handover`
   before its server starts, and keeps the server stopped.
6. An app whose data folder is missing or empty takes the handed over copy
   on its start and removes it from the share folder, because it holds the
   app's keys. A local app whose option is turned off removes the copy it
   handed over.

## enforcement

The Home Assistant app check runs the local app with the option on and a
second app on the same share folder. The second app must keep the
administrator, a file and the module settings, and remove the copy from the
share folder. An app with data of its own must leave the copy alone, and
turning the option off must remove it. The workflow checks the release and both images
before it moves the branch.

## rejected

| option | why not |
|---|---|
| Build the image on the Home Assistant host from the branch | The branch would hold each version's binaries, and the build would run on the host |
| Commit each version to `main` | The bot would write to the protected branch the pull requests merge into |
| A second repository for the app repository | A second token would be needed to write to it |
| Copy the data with the Home Assistant backup | A backup restores only into the app it was made from |
