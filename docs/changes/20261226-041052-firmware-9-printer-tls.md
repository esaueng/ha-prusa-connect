### Fixed

- A Prusa printer on firmware 9.0.0 or newer connects over TLS to a server that gives printers a port of their own. That firmware changed its encryption method, so the server refused the printer, and the printer showed `TLS error`.
