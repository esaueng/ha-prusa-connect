---
title: "ADR-20261222-n6e: the page of the slicer module is a step of a print"
description: "The app lists the page of this repository's slicer module after Storage in its navigation, and a phone's bar shows the steps of a print by name."
date: 2026-12-22
status: proposed
supersedes: []
amends:
  - ADR-20260911-4p6
tags:
  - adr
---
# ADR-20261222-n6e: the page of the slicer module is a step of a print

<!-- nav:related -->
> [!NOTE]
> Index: [decisions](README.md) | Amends [ADR-20260911-4p6](20260911-4p6-a-module-extends-the-ui-through-one-library-and-four-slots.md) rule 15

A print goes from a model in Storage through the slicer to a printer, and ends
as a job. The app listed the slicer under Extensions, below every page of its
own. On a phone the bar held a logo, and each of these pages was two taps away.

## rules

1. List the app's own pages in the order of a print: Storage, Printers, Jobs.
   Dashboards stays first.
2. List the pages of `com.github.aux.prusa3d.server-slicing` right after
   Storage, with no group. This is the only module the app places. The app
   names it in `appNav`, and a manifest has no key that asks for a place.
3. Every other module keeps rule 15 of ADR-20260911-4p6: its pages sort after
   the app's own.
4. On a phone, show Storage, the slicer, Printers and Jobs in the bar with
   their names, then the menu and the bell. A page the server does not have
   leaves no gap.
5. Keep the bar of the library as it was for a product that passes no `tabs`.

## enforcement

`routes.test.ts` holds rules 1 to 4, and `phone-bar.svelte.test.ts` holds rules
4 and 5.

## rejected

| option | why not |
|---|---|
| a key in the manifest that asks for a place | any module could then sort itself above the fleet, which ADR-20260911-4p6 refuses |
| move the slicer into the core | it runs a program of its own and is installed, updated and removed as a module |
| all six pages in the phone's bar | six names do not fit in 320 pixels |
