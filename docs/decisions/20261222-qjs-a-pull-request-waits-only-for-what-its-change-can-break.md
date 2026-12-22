---
title: "ADR-20261222-qjs: a pull request waits only for what its change can break"
description: "Which jobs of ci.yml run for which change, which suites wait for the night, how the jobs share one setup and one cache, and which job gives the result of a run."
date: 2026-12-22
status: accepted
supersedes:
  - ADR-20260923-xcq
amends: []
tags:
  - adr
  - enforcement
---
# ADR-20261222-qjs: a pull request waits only for what its change can break

<!-- nav:related -->
> [!NOTE]
> Index: [decisions](README.md)

A pull request that touched Go started about 35 jobs. Each one waited up to
fourteen minutes for a runner and then worked for one to three. The longest job
checked four extensions one after the other. A run took up to 23 minutes, and
several suites ran twice in it. This record says which checks a merge waits for
and which ones run at night.

## rules

1. Run a job only when the change touches one of its areas. `What changed` runs
   `scripts/ci-areas.sh` over the change and answers in areas:

   | area | the paths | the jobs |
   |---|---|---|
   | none | every change | `Repository gates` |
   | `go` | the Go modules, and every file Go code reads | the `Go /` jobs, `Web / Client, embedded app and journey` |
   | `web` | the client packages, the web app, and every file they read | the `Web /` jobs |
   | `docs`, `changes`, `removed` | the prose, the changelog fragments, a deleted path | `Documentation` |
   | an extension | its folder, and what it builds from | `Extension / <name>` |
   | `image` | what the container image and the Home Assistant app are built from | `Container image and Home Assistant app` |
   | `modules` | the sdk, the examples, `packages/`, the client packages | the `Modules /` jobs |
   | `sign_in` | a path that reaches the sign-in at an identity provider | the `Sign-in at` jobs |

   A path no rule of the script names runs everything. So does a change to
   `ci.yml`, to the shared setup or to the script.
2. Keep an area as wide as its readers. An area holds every file the code of its
   jobs reads, wherever the file lives. The areas `image`, `modules`, `sign_in`
   and the extensions are narrower. They hold the paths most likely to break a
   slow suite, and rule 4 finds the rest within a day.
3. Read a push to `main` the same way, against the commit it was at before.
   The pull request ran the same jobs over the same merge.
4. Run everything every night. `nightly.yml` calls `ci.yml` with every area on,
   and adds what no pull request waits for:

   - the race detector over the unit shards
   - the tests of the minimal and the printer builds
   - the printer binary with the web app in it
   - the linter over the Windows files

   A pull request still compiles each of those builds in
   `Go / Every shipping binary`. A person can
   run `nightly.yml` on any branch before a change that needs all of it.
5. Run a suite once in a run. The architecture tests run in `Repository gates`
   alone, and the end-to-end tests in one Go shard.
6. Give a job enough work to be worth its setup. A Go job spends about half a
   minute on its setup before its first gate. Put gates of one toolchain in one
   job until it takes about four minutes, then start another.
7. Let no gate hide another. Every step after the first gate of a job carries
   `if: ${{ !cancelled() }}`. A make target that runs several gates runs them
   all and names each failure at the end.
8. Use `.github/actions/setup` for the setup of every job, so every job
   reads the same caches under the same keys.
9. Write the Go caches in `go-cache.yml` alone, on `main`, once a day. They hold
   what the jobs of a pull request compile. Each job restores all of an entry,
   so a package only the nightly run needs makes every job slower.
10. Give a job no condition but its areas, and let it need `changes` alone.
    GitHub reads a skipped job as a pass. `CI OK` can then accept a skip,
    because the areas are the only thing that causes one.
11. Read `CI OK` as the one result of a run. Branch protection on `main`
    requires it by that name. It always runs. It fails when the run was
    cancelled, when a job failed or was cancelled, and when `What changed` or
    `Repository gates` skipped. It also fails when `What changed` left out the
    answer for an area.
12. Give every job a `timeout-minutes`, and no job or step a
    `continue-on-error`. A new commit on a pull request cancels the run over the
    commit before it. Every other run goes to its end.

## enforcement

| rule | gate |
|---|---|
| 1, 2 | `internal/arch/ci_areas_test.go` runs the script over known paths and over the paths that code names |
| no other filter | `internal/arch/changefilter_test.go` |
| 10, 11, 12 | `internal/arch/ci_ok_test.go` and `internal/arch/ci_ok_script_test.go` |
| every gate runs somewhere | `internal/arch/ci_gates_test.go` |
| 3 to 9 | none. Review holds them |

## rejected

| option | why not |
|---|---|
| every suite on every pull request | most of the wait was suites the change could not break |
| the race detector on every push to `main` | thirteen more jobs for each merge. The night finds the same race within a day |
| the minimal build's tests on a pull request | the whole suite a second time, in five jobs. That build ships in no release of this fork |
| the container image on every change to Go | six minutes to compile what other jobs compile. `home-assistant-app.yml` tests the app before it publishes one |
| a table of jobs and areas in the `CI OK` script | a third copy of what each condition says. One rule about conditions replaces it |
| `paths:` under `on:` in `ci.yml` | the workflow does not start, so the required `CI OK` never reports |
| a change-detection action | `git diff` answers it, and each action is a supply chain entry |
| built packages passed between jobs as artifacts | a red build then stops every job after it |
| the GitHub cache for the image's layers | it took four of the ten gigabytes a repository has, and the build was no faster |
| `playwright install --with-deps` | the runner image carries Chromium's libraries, and apt adds up to minutes |

## open items

- `sdk/` and the client packages reach every extension, the image and the
  modules, so a change there still starts most jobs.
