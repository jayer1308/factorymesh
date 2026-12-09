# Resilience report — M8 fault injection (R-3)

Status: **harness ready, gate run pending.** No numbers are recorded
in this file yet, because none have been measured: every timeline
value below must be copied from the gate-run artifact
(`artifacts/m8/resilience-timeline.md`, printed by
`scripts/check-m8-faults.sh`), never estimated or filled in by hand
from expectation. When the gate runs, paste the artifact table into
"Gate run results", record the run date/commit, and update the
verdict line. Until then the honest verdict is NOT YET EVALUATED.

## How the evidence is produced

`bash scripts/check-m8-faults.sh` (gate-only, not CI) boots the core
compose stack, migrates, seeds demo data, and runs
`tests/integration/src/m8-faults.spec.ts`. The suite drives docker
compose itself — there is no separate worker container; the BullMQ
workers and outbox relays run in-process inside `orders`,
`inventory` and `finance` — and writes a per-fault timeline to
`${M8_ARTIFACT_DIR:-artifacts/m8}/resilience-timeline.{json,md}`
even when a fault fails. Each fault heals its containers in a
`finally` block so one failure cannot cascade into the next.

Timeline fields, per fault:

- `injectedAt` — when the fault body started (just before injection).
- `healedAt` — when healing began (compose `up --wait`, client
  reconnect, or the reconciling retry for fault 3).
- `recoveredAt` — when every invariant assertion passed.
- `recoveryMs` — `recoveredAt - healedAt`; the suite asserts
  `<= 300_000` (R-3: recovery within 5 minutes of the dependency
  healing).
- `invariant` — the exact no-loss/no-duplication assertion checked.
- `status` / `error` — pass/fail with the failure message.

## Fault mechanisms and invariants

| #   | Fault                        | Injection                                                                                                                                                                | Heal                                                                                | Exact invariant                                                                                                                                                                                                                                                                                                                                                                                         |
| --- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Worker kill                  | `docker compose kill orders` (SIGKILL) immediately after order confirm, saga in flight                                                                                   | `up -d --wait orders` (restart policy may auto-restart first)                       | Order reaches `reserved`, line reserved qty exact, reserved stock +2 vs baseline, on-hand unchanged, exactly one `reserve` stock movement for the reservation                                                                                                                                                                                                                                           |
| 2   | Redis down 60 s              | `docker compose stop redis`; during the window a deposit collection is taken and an order confirm lands in the orders outbox                                             | `up -d --wait redis` after a real 60 s                                              | Collection counted exactly once before and after; pending orders outbox events publish after heal (SQL check); the saga confirmed during the outage times out (30 s step timeout), order never `reserved`, and its late reservation is accounted exactly once (one reservation row, reserved stock baseline+2 while active — TTL-released orphan, see Known limits); a fresh saga then reserves exactly |
| 3   | Payment timeout-after-accept | Collection with `simulate: "timeout_after_accept"` → 504 `PROVIDER_TIMEOUT`, ledger unmoved                                                                              | Retry with the same idempotency key                                                 | Retry reconciles to `paid` with the same provider reference; ledger gains the amount exactly once; a third retry still counts once                                                                                                                                                                                                                                                                      |
| 4   | Inventory death              | `docker compose stop inventory`, then confirm an order                                                                                                                   | `up -d --wait inventory` after the saga shows failure (30 s step timeout + sweeper) | Order never `reserved` while inventory is dead; after heal, the late reservation is accounted exactly once (one row, reserved stock baseline+2 while active — TTL-released orphan); a fresh order reserves exactly                                                                                                                                                                                      |
| 5   | Poison events                | Three jobs added directly to the `factorymesh-orders-events` BullMQ queue: invalid envelope, forged tenant, unknown event type                                           | None needed; containment is measured                                                | All three land in the BullMQ failed set; stock identical to baseline after poison; a legit saga then reserves exactly (worker survived)                                                                                                                                                                                                                                                                 |
| 6   | Device offline               | MQTT client disconnects after seq 1; on reconnect backfills seq 2–11 with measured times spread over the offline window, one duplicate resend of seq 5, then live seq 12 | MQTT reconnect                                                                      | Exactly 12 unique readings in measured order; duplicate counted once (`duplicates` delta 1); current state seq 12 (backfill never regresses); quarantine delta 0                                                                                                                                                                                                                                        |

Isolation: every fault creates fresh orders/devices and reads its
stock/money/stats baseline immediately before injection, asserting
exact deltas afterwards, so faults can share one seeded stack in
sequence.

## Known limits this harness does / does not cover

- **Redis queue durability:** Redis runs with `--appendonly no`
  (compose), so jobs already published to a queue and the
  processed-events dedup sets are lost if Redis dies. Fault 2
  creates its workload while Redis is down, so the events are safe
  in the PostgreSQL outboxes and must drain after heal — that is
  the recovery path the architecture actually guarantees. A job
  that was queue-resident at the moment of Redis death is **not**
  covered by this harness and remains a known exposure; if the gate
  run or a future fault shows saga loss from that path, record it
  here as a finding, do not soften the assertion.
- **Saga timeout semantics:** a saga step with no result in 30 s
  fails; it is never retried. Compensation releases reservations the
  saga already knows about, but a reservation created _after_ the
  timeout (confirm event consumed late) is orphaned: orders ignores
  the late `reservation.created` and the hold is released only by
  the reservation TTL expiry sweeper (default 1 h) — a recorded
  follow-up, not a new finding. Faults 2 and 4 therefore assert the
  exact accounting of that orphan (exactly one reservation row of
  the ordered qty; reserved stock = baseline + qty while active;
  on-hand untouched; fresh work then succeeds), which is the
  no-loss/no-duplication invariant the current design guarantees.
  They do not assert stock returning to baseline within 5 minutes,
  because the current design does not do that; if that bar is
  required, the orphan-compensation gap must be fixed in product
  code first and this harness tightened. Fault 1 asserts late
  completion because the event path (outbox + Redis queue) survives
  an orders-process kill.
- **Device offline wall-clock:** fault 6 keeps the real disconnect
  short (gate quota) and backdates measured times, asserting the
  measured-vs-received lag and ordering — the same approach as the
  M6 backfill suite. It does not hold a device offline for a real
  10 minutes.
- **Single-host scope:** all faults are container-level on one host.
  Host death, disk loss and network partition between hosts are out
  of scope for this environment.

## Gate run results

<!-- Fill ONLY from artifacts/m8/resilience-timeline.md after a real
     gate run. Include: date, commit, gate attempt, the timeline
     table verbatim, and any FAIL lines. Do not edit numbers. -->

_Not yet run. Verdict: NOT YET EVALUATED._

| fault                | injected | healed | recovered | recovery | status | invariant |
| -------------------- | -------- | ------ | --------- | -------- | ------ | --------- |
| _(pending gate run)_ |          |        |           |          |        |           |
