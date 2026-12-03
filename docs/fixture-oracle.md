# Fixture, oracle and load thresholds

Locked 2026-12-03 by the simulated product owner, before implementation.

## Demo profile (development)

3 tenants, 2 factories, 5 warehouses, 100 items, 20 machines, 500 orders.
One account per role, with in-progress states for demo. Fixed seed and
fixed reference time. Large seeding runs in batches with progress and
memory measured.

## Acceptance fixture (fixed)

20 tenants, 10 factories, 50 warehouses, 100,000 items, 1,000,000 historical
orders, 5,000,000 stock movements. Locked before implementation; no
reduction of fixture, users or slow requests to make a result pass.

## Golden scenario (expected outputs, computed independently)

Customer orders 500 × FM-01 controllers at 1,000,000 VND = 500,000,000 VND;
30% deposit = 150,000,000 VND. Warehouse holds 120 good units; confirm
reserves 120; production demand 380. Each unit needs 1 sensor; 100 good
sensors on hand; purchase 280. Supplier delivers 200 (180 pass, 20 fail):
180 to available, 20 quarantined. Produce first 200 using 100 on-hand +
100 passed sensors. Ship 320 total; 180 unshipped. Supplier delivers the
remaining 80 and replaces the 20 failed sensors with a new lot (failed lot
stays in history and is returned, never mixed into the replacement lot).
Produce the final 180 with 80 passed (batch 1) + 80 (batch 2) + 20
replacement. In the last order the machine fails after 60 units; pause,
move machine, finish the remaining 120. Total finished goods still 380 —
the 60 before the failure are not double-counted. Ship all 500; collect
the remaining 350,000,000 VND. The payment simulator re-sends the deposit
webhook: total collected stays 500,000,000 VND. Then all 180 passed
sensors from batch 1 are found potentially faulty: the system must find
exactly 180 serials — 100 from the first order, 80 from the later one —
plus the related delivery documents. Receive returns and refund 10 of the
affected units: net collected 490,000,000 VND; the 10 units sit in
quarantine, not back in sellable stock.

The expected 180-serial list is fixed by an independent acceptance fixture,
never taken from the system's own traceability output. Expected values are
computed by an independent oracle, never by reusing production functions.
No hardcoding of tenant, serial, money or golden-scenario answers. Besides
the public fixture there are seed-determined variant fixtures (multiple
faulty lots, several tenants with identical item codes).

## Load thresholds (acceptance, not capability claims)

- API: 100 virtual users, 20 minutes including 5 minutes warm-up; think
  time 1–3 s; 60% read, 25% draft create/edit, 15% valid confirm/reserve/
  ship. p95 list (50 rows) / detail ≤ 500 ms; p95 write ≤ 1 s; unexpected
  system errors < 1%. Business errors count as system errors only when the
  result contradicts the fixture and the pre-set rules.
- Contention: 100 reserve requests on 10 available units; total success ≤ 10.
  Concurrent refunds never exceed the refundable balance.
- IoT: 100 devices × 1 message/s × 30 min; count valid messages after
  dedup; p95 processing ≤ 5 s when no fault is injected.
- API load, IoT load and fault injection are measured separately first;
  combined-load tolerance is never concluded from them.
- Every load report records commit SHA, container config/limits, image
  versions, seed, commands and raw data.

## Environment limit (recorded 2026-12-03)

This VM reports 4 CPUs / ~8 GiB RAM with a 1.5 shared-CPU / 6 GiB cell
limit — below the 8 vCPU / 16 GiB acceptance container budget. The load
profile is therefore NOT evaluable in this environment; M8 load rows stay
"not evaluated here" unless a bigger environment is granted. Functional
milestones M0–M7 proceed with the small demo fixture.
