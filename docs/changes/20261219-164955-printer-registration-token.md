### Security
- In `token` and `both` admission modes, `/p/register` never returns a code or token that a fingerprint already has, and a code cannot return its token twice. If a printer loses its code or token, it asks again and an operator approves the new code shown on the printer.
- Registration events use a separate `admission:<connector>` origin, visible only to callers allowed to admit devices, so driver resource viewers cannot read printer codes.
