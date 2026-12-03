# Risks and environment gaps

Recorded 2026-12-03 by actual checks (not assumptions).

## Confirmed gaps

- **Docker daemon runs but `docker run` is BLOCKED on this VM (confirmed
  2026-12-03, re-confirmed after the 13:34 VM restart).** dockerd 29.1.3
  starts fine (`--iptables=false --bridge=none --storage-driver=vfs
--data-root ~/workspace/docker-data`); all 9 pinned images pull (via
  skopeo) and load. But every `docker run` fails in runc:
  `unable to start container process: error spawning mount remapping
thread: mount source thread: join container mntns: setns: operation not
permitted` (`--privileged` fails identically). Root cause proven: a
  Python `setns` into my OWN mount namespace fails EPERM despite
  CAP_SYS_ADMIN effective; the shell runs under Seccomp:2 with 4 filters,
  and the sandbox seccomp filter blocks setns(2). Namespace creation
  works (`unshare -m` OK) but JOINING does not; every OCI runtime (runc,
  crun) needs setns, so no container can start here. Consequence: M0
  gate CHK-2 (compose up), CHK-3 (DB isolation via compose) and CHK-5
  (UI smoke via compose) CANNOT pass on this VM. `docker build` RUN
  steps cannot execute either. CI on GitHub Actions (normal runners) is
  unaffected — the compose files and Dockerfiles remain valid
  deliverables there. The gate result is recorded as evidence, not faked.
  Native verification done instead (see below): PostgreSQL 16 installed
  via apt; `init-db.sh` + all 5 service migrates + `/ready` 200 verified
  against it.
- **Native verification found and fixed 2 real bugs in
  `infra/compose/init-db.sh` (2026-12-03).** (1) The role-creation
  `DO $$ ... :'usr' ... $$` block failed: psql does NOT interpolate
  `:'var'` inside dollar-quoted blocks, so the literal text reached the
  server (`syntax error at or near ":"`); only the first database had
  been created and the script aborted. Fixed by generating the CREATE
  USER via `SELECT format(...) WHERE NOT EXISTS ... \gexec`, mirroring
  the CREATE DATABASE pattern. (2) After the fix, every migrate failed
  with `permission denied for schema public`: PostgreSQL 15+ no longer
  lets non-owners create objects in `public`, and CONNECT + CREATE ON
  DATABASE does not cover it. Fixed by granting `USAGE, CREATE ON
SCHEMA public` to each role, connected to its own database. After
  both fixes: all 5 databases + roles created; isolation matrix 5/5
  own-DB connects succeed, 20/20 cross-DB connects denied (the
  `postgres` maintenance DB is reachable by all roles, out of scope by
  design); all 5 migrates OK (`outbox` table created); orders booted
  with a real DATABASE_URL returns `/health` 200 and `/ready` 200
  `{"status":"ready"}` (previously only the 503 no-DB path was
  exercised). These bugs would have made CHK-2/CHK-3 red on GitHub
  Actions too — they were caught here only because the native fallback
  exists.
- VM restarts wipe the apt-installed toolchain from the ephemeral root
  filesystem (docker.io, skopeo, postgresql, pnpm all had to be
  reinstalled after the 2026-12-03 13:34 restart; pnpm now lives in
  `~/.npm-global`, which persists). Docker images survive restarts in
  the persistent data-root (`~/workspace/docker-data`).
- Resources are below the acceptance budget: VM reports 4 CPUs / ~8 GiB,
  cell limit 1.5 shared CPU / 6 GiB. Acceptance needs 8 vCPU / 16 GiB.
  Load profile (M8) is NOT evaluable here.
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
