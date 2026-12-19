### Security
- In `token` and `both` admission modes, `/p/register` refuses duplicate fingerprints, and a code cannot return its token twice. If a printer loses its code or token, an operator must stop the server, reject the old registration, restart the server, and approve a new code shown on the printer.
- Registration events use a separate `admission:<connector>` origin, visible only to callers allowed to admit devices, so driver resource viewers cannot read printer codes.
