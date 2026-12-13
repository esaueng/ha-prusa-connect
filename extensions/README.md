# First-party extensions

This fork keeps four of the extensions that Prusa Research ships through the
marketplace. The web app reads two of them. The other two, server-slicing and
threemf, are kept so that fixes to slicing on the server can be made here.
Each one builds against the in-repo `sdk/` and the packages under
`packages/`, so a change to either is tested against it before it merges.

| folder | what it is | what in this tree reads it |
|---|---|---|
| `fleet-stats/` | job KPIs, a utilization heatmap and a failure breakdown read from history: a browser bundle alone. See [its README](fleet-stats/README.md) | Storybook and the web app's dev server serve its bundle on the module page |
| `materials/` | OpenPrintTag materials and the spools kept of them: a Go half and a browser half. See [its README](materials/README.md) | the web app's stories type their materials fixtures with its client's generated types |
| `server-slicing/` | slices 3MF and STL files into G-code with PrusaSlicer: a Go half and a browser half. See [its README](server-slicing/README.md) | nothing. It is released through the marketplace |
| `threemf/` | 3MF projects: a reader other modules import, file reads for the core, and the project view. See [its README](threemf/README.md) | server-slicing reads and rewrites projects with its reader |

The Home Assistant app ships one extension, `buddy3d-camera`.
`docker/server/Dockerfile` fetches it from prusa3d/prusa-connect at a pinned
commit, so it has no folder here.

## Gates

`extensions/Makefile` holds the gates. It finds every folder holding a
`module.yaml` and runs its `check` target:

```sh
make -C extensions check                  # the shape, then every extension's gate
make -C extensions check EXT=materials    # the shape, then one extension's gate
make -C extensions lint                   # golangci-lint over each extension
make -C extensions shape                  # the shape alone
```

The `Extensions` job of `.github/workflows/ci.yml` runs them. On a pull
request it checks the extensions the change touches, or both when the change
touches code they build against. A push to `main` checks both.

## The shape of an extension

`scripts/check-shape.sh` holds every extension to one layout, and `check` runs
it first. Every extension has these files:

| file | what it holds |
|---|---|
| `module.yaml` | the manifest, with a `version` |
| `CHANGELOG.md` | a `## <version> - YYYY-MM-DD` heading per release, newest first. The top one is the `module.yaml` version |
| `README.md` | what the extension is and how to run its gate |
| `Makefile` | `include ../extension.mk`, and a `check` target running everything its gate needs |

`extension.mk` gives each extension a `lint` target running golangci-lint over
its Go module. It reads the version from `GOLANGCI_VERSION` in the root
`Makefile`, so the repository pins it in one place. An extension with no Go module sets
`NO_GO_MODULE = 1` before the include. A folder here with no `module.yaml` is
refused, because no walk would ever run its gates.

## Where a change is recorded

A change to an extension goes into that extension's `CHANGELOG.md`, in the same
commit. The core does not ship the extension, so `docs/CHANGELOG.md` has no
entry for it, and the commit carries `Changelog: none`. A commit that also
changes the core adds the core's entry as usual. Rule 14 of
[changelog discipline](../.agents/rules/changelog-discipline.md) says the same.

The newest heading is always a release heading, `## 0.1.0 - 2026-10-05`, of
the version `module.yaml` declares. `scripts/check-shape.sh` and the
extension's own tests refuse any other heading at the top. So a change after a
release adds a new version to both files.

A pull request that changes what an extension ships, anything but Markdown,
tests and its `scripts/`, has to raise that `version`.
`scripts/check-version-bump.sh` refuses it otherwise, and the `Extensions` job
of CI runs it on every pull request it starts for.

## Packing a release

`scripts/pack-release.sh` lays a built bundle and its binary out as the
release directory that `core.modules_local` names, with a `checksums.txt` from
`scripts/write-checksums.sh`. The `materials` gate packs with it, and the
server image packs `buddy3d-camera` and the Fractal module with it.
