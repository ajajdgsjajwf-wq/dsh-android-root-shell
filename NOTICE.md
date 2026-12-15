# Third-party notices

This project is licensed under **AGPL-3.0-only** (see `LICENSE`).

## Prior art / attribution

- **DSH Go** (`ccch1mneyyy/dsh-go`, AGPL-3.0) — the Android host the plugin runs in. This plugin is not DSH Go and is not endorsed by the DSH Go authors.
- **dsh-go-root** (`AtT6669/dsh-go-root`, a root-enabled fork of DSH Go) — the root integration ideas (guest `sudo`/`dsh-root` shims, payment guard concept, mandatory daemon-side review) and the `PaymentGuard` logic were informed by / ported from that project's Root mode. We did not install or ship that fork; the plugin here is an independent Cordis plugin + standalone daemon.
- **payment-guard** (`DivyanshTiwari20/payment-guard`, MIT, Copyright (c) 2026 PaymentGuard contributors) — upstream payment-app/package guard concept; see its MIT license text at https://github.com/DivyanshTiwari20/payment-guard/blob/HEAD/LICENSE .
- **DeepSeek Harness** (`@deepseek-ai/*`) — the plugin API/runtime. DSH itself is not bundled here.
- **Termux** (`termux/termux-app`) and the root managers **KernelSU** / **Magisk** / **APatch** are separate software, not bundled; links are given only for user convenience.

The payment guard is a text/path gate, not a sandbox; the plugin's review service is a local, user-authorized safeguard and cannot defend against a compromised same-uid host or root process. See README's "已知边界".
