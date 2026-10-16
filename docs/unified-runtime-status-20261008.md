# RiverChat runtime consolidation

> **Historical snapshot (2026-10-09), not current operating instructions.**
> This page preserves a point-in-time report. In particular, its startup-task
> and readiness statements must not be treated as current evidence. Use the
> [current runtime guide](../infrastructure/runtime/README.md) for supported
> startup and verification procedures.

Updated 2026-10-09. This replaces the transitional startup instructions.

## Only supported startup

Run `start-leaf-chat.ps1` from the repository. It delegates to the formal
`infrastructure/runtime/compose.yaml`, project `riverchat`.

- User interface: http://127.0.0.1:33090
- Administration: http://127.0.0.1:3050
- Shared API: http://127.0.0.1:33080

The admin calls `http://api:33080` on the Compose network. The web gateway
proxies to that same API. External MCP/API services use their configured remote
URLs. There is no supported host-bridge administration startup.

## Verified this update

- API and browser returned HTTP 200 and identical application HTML hashes.
- Formal API and administration containers are healthy.
- Ports 3080 and 3090 have no listeners.
- The registered Windows startup task invokes the root wrapper with the correct
  working directory; manual scheduled invocation returned exit code 0.
- This is not reboot acceptance: no actual computer reboot was tested.

## Physical retirement

The transitional admin recovery script, admin unification script and unified
Compose override were physically deleted. The root historical Compose file no
longer defines an admin or API service. Regression tests assert these removals.
Database volumes, accounts, WhatsApp state, attachments and required backups
were not deleted. The recovery record is historical evidence only.

## Remaining work

The admin URL fallback was removed in the formal patch and a rebuilt image.
The formal image updater changed only the admin pin, and root startup returned
`RUNTIME_READY`. The deployed admin source/compiled artifacts were scanned for
the retired URL. This is not full authenticated administration acceptance.
Historical temporary artifacts require individual ownership/data-retention
checks. No claim is made that all such artifacts have been removed.

Navigation/performance work is paused. Its candidate image was not deployed.
