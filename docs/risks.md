# Risks and environment gaps

Recorded 2026-12-03 by actual checks (not assumptions).

## Confirmed gaps

- Docker is NOT installed in this VM (`docker: command not found`). The
  mandatory stack needs Docker Compose (PostgreSQL 17, Redis, Mosquitto,
  Keycloak, Mailpit, Caddy). `apt-get update` is running; the install
  attempt follows. If Docker cannot run here (nested-container limits),
  M0's compose verification is BLOCKED and must be recorded as such — no
  fake "compose works" evidence. Fallback for development only: native
  services (apt PostgreSQL/Redis/Mosquitto); Compose files stay the
  deliverable and are verified where Docker exists.
- Resources are below the acceptance budget: VM reports 4 CPUs / ~8 GiB,
  cell limit 1.5 shared CPU / 6 GiB. Acceptance needs 8 vCPU / 16 GiB.
  Load profile (M8) is NOT evaluable here.
- pnpm was missing; installed 10.34.9 via `npm install -g pnpm@10`.
  Node v24.22.1 present. Disk 146 GiB free.
- APOS is the 0.1.0-beta.1 release (installed 03/12). Known limitations
  from its release notes: #124 (unpinned Goal close with --json may succeed
  yet exit 3 — always check Goal state before retrying), #127 (package
  revision may drop mapped checkIds — verify coverage independently at
  gates), #98 (open assurance discussion).
- Token budget: free weekly limit 15% used, resets 2026-12-07 05:57 +07.
  The 2B additional tokens are NOT to be used. This is a multi-session
  project; every session ends with a checkpoint (APOS state, commits,
  evidence, open defects, next step) — never "done" by session end.

## Watch items

- APOS appetite counts wall-clock from `goal select`; long multi-session
  goals will need appetite raises by the Human delegate, recorded with
  reasons.
- VM restarts kill long-running processes (demo servers, dockerd if
  installed); recovery is manual restart + verify.
- The egress proxy MITMs TLS; npm/gh/apt traffic works, but some services
  (tunnels, zrok) do not. `npm ci` inside gates must tolerate the proxy
  (bcrypt-style binary downloads have flaked before).
