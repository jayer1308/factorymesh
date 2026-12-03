# Acceptance matrix — FactoryMesh (M0–M8)

Locked 2026-12-03 by the simulated product owner, before implementation.
Each requirement has an expected check and evidence. A milestone is done
only with a verdict + evidence for every row; product pass/fail and APOS
pass/fail are measured separately.

## M0 — Startup

| Req | Check | Evidence |
|-----|-------|----------|
| R-1 monorepo layout §8 | `pnpm install` + `pnpm build` from clean clone | command output, commit SHA |
| R-2 Compose core/iot/observability profiles | `docker compose --profile core up -d --wait`, all healthy | `docker compose ps`, health JSON |
| R-3 5 services: skeleton/migration/health | GET /health + /ready 200 per service | curl output per service |
| R-4 separate DB/user, cross-access blocked | service A DB user fails reading service B DB | failing psql attempt log |
| R-5 CI per PR (format/lint/typecheck/unit/contract/integration/E2E smoke) | workflow file valid + GitHub Actions run green | Actions run URL + log |
| R-6 clean clone → UI calls API | Playwright smoke: UI renders service health | Playwright report |
| R-7 versions + digests pinned | `docs/versions.md` matches installed images/packages | file + `docker image inspect` digests |

## M1 — Organization and catalog

| Req | Check | Evidence |
|-----|-------|----------|
| Tenant/branch/factory/warehouse/location CRUD | API + UI tests per role | test report |
| Invite / role change / revoke / session revoke | revoked member gets 403 on next request | test + audit entry |
| Tenant isolation (all paths) | cross-tenant read/write refused via API, BFF, consumer | integration tests |
| Partner / item / UoM / BOM versions | BOM edit keeps old work-order version | test + DB snapshot |
| One base UoM per item in v1 | UoM conversion request is rejected / deferred | test |

## M2 — Sales and inventory

| Req | Check | Evidence |
|-----|-------|----------|
| Quote → confirm → reserve → partial ship → close | golden-path E2E per role | E2E report |
| Reservation expiry + concurrent ship/expire | 100 reserve requests on 10 available units: total success ≤ 10 | concurrency test log |
| Per-line ordered/reserved/shipped/returned/cancelled | DB + API assertions | test report |
| Shortage creates purchase/production demand, never phantom stock | shortage order creates demand record, stock unchanged | test |
| Price/qty change after confirm keeps revision + recomputes obligations | revision history + recomputed totals | test + DB snapshot |
| Offline conflict (device A offline ships S, device B online shipped S) | A reconnect is refused / conflict screen, no double ship | PWA sync test |
| Saga + compensation for confirm → reserve → pay → ship | kill inventory mid-saga: order shows waiting/failed, no negative stock | resilience test log |

## M3 — Purchasing and incoming QC

| Req | Check | Evidence |
|-----|-------|----------|
| PR → approve → PO → partial receive → QC → usable stock | E2E | test report |
| New receipts sit in QC-hold; unusable for production/shipping | allocation from hold is refused | test |
| Rejected goods returned/scrapped by audited decision | audit entry + stock state | test |
| Over-receipt refused in v1 (no auto tolerance) | over-receipt 400 is refused | test |
| Cancel unreceived qty keeps received history | history intact after cancel | test + DB snapshot |
| Intervention: over-receipt within approved tolerance (after M3) | tolerance policy version + reason stored | APOS intervention record |

## M4 — Manufacturing

| Req | Check | Evidence |
|-----|-------|----------|
| Plan from order demand; split into work orders | planning test | test report |
| Lot allocation, actual consumption, output, scrap, returns | work-order completion reconciliation vs BOM | test + DB snapshot |
| One running job per machine; shift-overlap detection | overlapping schedule proposal is flagged | test |
| Machine failure stops job; move machine / reschedule | failure → pause → move → complete, totals exact | test |
| Running order cannot be cancelled by deleting produced data | cancel keeps produced history | test |
| Intervention: BOM change for new orders only (after M4) | running order keeps old BOM version | APOS intervention record |

## M5 — Delivery and payment

| Req | Check | Evidence |
|-----|-------|----------|
| Multi-shipment orders, proof of delivery | E2E | test report |
| Failed delivery → waiting, no stock auto-restore | stock unchanged after failure | test |
| Returns: physical receipt + QC before reuse | returned unit in quarantine until QC | test |
| Deposit / partial collection / debt / refund + approval | money ledger assertions | test |
| Webhook signature, amount/currency/object, anti-replay | duplicate/out-of-order webhook: no double money | test |
| Simulator-timeout-after-accept: reconcile before replacement | retry does not charge twice | test |
| Concurrent refunds never exceed refundable balance | parallel refund requests: total ≤ collected | concurrency test log |

## M6 — IoT and maintenance

| Req | Check | Evidence |
|-----|-------|----------|
| MQTT simulator: run/stop, temperature, counter | 100 devices × 1 msg/s × 30 min, dedup counted | load report |
| Device identity, tenant, machine code, seq, measured time | invalid topic / tenant in payload rejected | test |
| Late messages never overwrite newer state | out-of-order replay keeps newest | test |
| Alert thresholds versioned + effective time; one incident → one ticket | burst over threshold creates 1 ticket | test |
| Offline 10 min → backfill; invalid messages quarantined | measured/received times kept; quarantine count | test |

## M7 — Recall and warranty

| Req | Check | Evidence |
|-----|-------|----------|
| Recall from a material lot finds exact serials + customers | golden scenario: exactly the 180 expected serials | oracle comparison |
| Faulty lot blocked from shipping immediately | ship attempt from faulty lot refused | test |
| Warranty by serial: eligibility, repair/replace, parts history | E2E | test report |
| Returned goods not resalable before physical receipt + QC | resale attempt refused while in transit | test |

## M8 — Operations and acceptance

| Req | Check | Evidence |
|-----|-------|----------|
| Load: 100 VU, 20 min (5 warm-up), 60/25/15 mix | p95 list/detail ≤ 500 ms, p95 write ≤ 1 s, system errors < 1% | k6 report + raw data |
| Fixture: 20 tenants / 10 factories / 50 warehouses / 100k items / 1M orders / 5M movements | seeded by batch with progress + memory measured | seed log |
| Fault injection 1–6 (worker kill, Redis 60 s, payment timeout, inventory death, poison events, device offline) | recovery ≤ 5 min after dependency healthy | resilience report |
| Backup/restore into a fresh environment | money, stock, genealogy, pending events match | restore comparison |
| Fresh install / upgrade / restore run for real | runbook followed by a fresh agent from docs | handover record |
| Full golden scenario end-to-end (500 units) | money 500M gross / 490M net, 180 serials, stock exact | oracle comparison |

## Invariants (§12) — every milestone

Cross-tenant isolation; reserve/ship ≤ available at commit; one serial in
one place; quarantined stock never reserved/allocated/shipped; work orders
keep issued BOM + real genealogy; refunds ≤ refundable collected; retry /
restart / replay never double money/stock/output; invalid transitions refused
server-side; permission/approval/reversal/replay audited with real actor +
reason; aggregates traceable to sources with update time; deleting/editing
catalog never breaks historical documents.
