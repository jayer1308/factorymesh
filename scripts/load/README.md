# Load harness (M8, GOAL-013 R-6)

k6 scripts for the acceptance load profiles in `docs/fixture-oracle.md`.
The acceptance bar (API 100 VU × 20 min, p95 read ≤500 ms, p95 write
≤1 s, errors <1%; IoT 100 devices × 1 msg/s × 30 min, p95 processing
≤5 s) is specified for **8 vCPU / 16 GiB**. This VM (1.5 shared CPUs)
and the gate Codespace (4 cores) are below that budget: **the bar is
NOT EVALUABLE here**. Scaled runs measure and record; they never claim
the bar and the bar is never lowered to fit the machine.

k6 is not installed on the host; it runs from the pinned
`grafana/k6:2.4.0` image (compose profile `load`, see
`docs/versions.md`). A host `k6` binary, if present, can run the same
scripts directly.

## Scaled smoke (gate CHK-7)

```sh
bash scripts/check-m8-load-smoke.sh
```

Self-preparing: installs, brings up the minimal proven stack subset,
migrates, seeds demo data, runs `api-load.js` at 10 VU × 60 s and
`iot-load.js` at 5 devices × 20 s (simulator publishing), prints the
measured p95 / error rate / readings delta, asserts the harness ran
with a sane error rate, and echoes the NOT EVALUABLE record.

## Acceptance run (only on an 8 vCPU / 16 GiB environment)

Stack up and seeded with the acceptance fixture first (see
`docs/runbook.md`), then, with `LOAD_PASSWORD` set for a tenant
company_admin:

```sh
# API: defaults are the acceptance profile (100 VU, 1200 s, 300 s warm-up)
docker compose -f infra/compose/docker-compose.yml --profile load \
  run --rm -e LOAD_PROFILE=acceptance -e LOAD_PASSWORD \
  k6 run /scripts/api-load.js

# IoT: simulator publishes, k6 measures (run both for the same 1800 s)
pnpm --filter @factorymesh/telemetry run simulator -- \
  --broker mqtt://localhost:1883 --tenant <TENANT_ID> \
  --devices 100 --prefix load-sim --machine-prefix LOAD-MAY \
  --seconds 1800 --interval-ms 1000 --seed 42 &
docker compose -f infra/compose/docker-compose.yml --profile load \
  run --rm -e LOAD_PROFILE=acceptance -e LOAD_PASSWORD \
  k6 run /scripts/iot-load.js
```

Every load report must record commit SHA, container config/limits,
image versions, seed, exact commands and raw output
(`docs/fixture-oracle.md`). API load, IoT load and fault injection are
measured separately first; combined-load tolerance is never concluded
from them.
