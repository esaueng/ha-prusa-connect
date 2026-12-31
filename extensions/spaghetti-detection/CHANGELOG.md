# Changelog

What changed in this module, newest first. The top heading is the version
`module.yaml` declares and the version this process reports to the host, and
`changelog_test.go` fails when the three differ.

## 0.1.0 - 2026-12-31

### Added

- The Spaghetti tab of a printer shows how likely each stored camera picture of the running print shows a failure. Several bad pictures raise an alert, on the tab and on the printer's card.
- The first alert of a print also pauses it, when a person turned that on for the printer. It is off by default. A print that a person let go on is not paused again.
- An administrator downloads the PrintGuard model by Oliver Bravery from Settings, onto this server. No picture leaves the server.
