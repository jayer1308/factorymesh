<p align="center">
  <img src="https://capsule-render.vercel.app/api?type=waving&color=0:0f2027,100:2c5364&height=220&section=header&text=FactoryMesh&fontSize=72&fontColor=ffffff&desc=Multi-tenant%20manufacturing%20operations&descSize=20&descAlignY=76" alt="FactoryMesh" />
</p>

<p align="center">
  <img src="https://readme-typing-svg.demolab.com?font=Fira+Code&size=22&pause=1000&color=2C5364&center=true&vCenter=true&width=650&lines=Multi-tenant+manufacturing+ops;Quote+%E2%86%92+Order+%E2%86%92+Make+%E2%86%92+Ship+%E2%86%92+Paid;Built+with+APOS+%E2%80%94+proof%2C+not+promises" alt="typing" />
</p>

<p align="center">
  <a href="https://github.com/jayer1308/factorymesh/actions/workflows/ci.yml"><img src="https://github.com/jayer1308/factorymesh/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/jayer1308/factorymesh/blob/main/LICENSE"><img src="https://img.shields.io/github/license/jayer1308/factorymesh" alt="License" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D24-339933?logo=nodedotjs&logoColor=white" alt="Node 24" />
  <img src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white" alt="TypeScript strict" />
  <img src="https://img.shields.io/badge/pnpm-workspace-F69220?logo=pnpm&logoColor=white" alt="pnpm workspace" />
  <img src="https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white" alt="NestJS" />
  <img src="https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL 17" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/APOS-managed-7A5CFF" alt="APOS managed" />
</p>

<p align="center">
  <b>FactoryMesh</b> runs a manufacturing group that builds smart irrigation controllers —
  from quote to order, purchase, stock, production, QC, delivery, payment, maintenance,
  warranty and recall — across many tenant companies, with one consistent ledger of
  money, stock and serials.
</p>

<p align="center">
  Vietnamese web UI · Code, API and technical docs in English · Currency: VND (whole dong) ·
  Devices, email, payment and shipping are <b>simulators only</b> — no real hardware, no real money.
</p>

---

## The journey of one order

```mermaid
flowchart LR
    Q["📋 Quote"] --> O["🛒 Order confirmed"]
    O --> R["📦 Stock reserved"]
    R --> P["🏭 Produced"]
    P --> C["🔍 QC passed"]
    C --> S["🚚 Shipped"]
    S --> M["💰 Paid"]
    M --> W["🔧 Warranty / recall"]
    R -. "shortage" .-> B["🧾 Buy / make demand"]
    B --> P
```

## Architecture

```mermaid
flowchart TB
    U["🖥️ Web PWA · React 19<br/>(warehouse offline via IndexedDB)"] --> C["Caddy"]
    C --> B["NestJS BFF<br/>HttpOnly cookie · server-side session · CSRF"]
    B --> O["services/orders<br/>orders · purchasing · logistics"]
    B --> I["services/inventory<br/>stock · reservations · genealogy"]
    B --> M["services/manufacturing<br/>BOM · work orders · QC"]
    B --> F["services/finance<br/>money · refunds · reconciliation"]
    B --> T["services/telemetry<br/>device messages · maintenance"]
    O & I & M & F & T --> PG[("PostgreSQL 17<br/>one DB + user per service")]
    O & I & M & F & T --> RQ[("Redis + BullMQ<br/>events · jobs · outbox")]
    T --> MQ[("Mosquitto · MQTT")]
    B --> K["Keycloak · OIDC + PKCE"]
```

Five business services, each with its own database and DB account on one shared
PostgreSQL server. **No cross-service SQL, join or direct write** — enforced by DB
permissions and verified by test, not by convention. Sync via REST/OpenAPI; async
via versioned events and queues. Business write + outbox in one transaction;
consumers have inbox/dedup.

| Service | Owns | Never touches |
| ------- | ---- | ------------- |
| Orders & Logistics | sales orders, purchase orders, deliveries | another service's tables |
| Inventory | stock movements, reservations, lot → order → serial genealogy | Finance's ledger |
| Manufacturing & Quality | BOM, work orders, inspection, quarantine | Inventory's reservations |
| Finance | money, refunds, reconciliation | stock quantities |
| Telemetry & Maintenance | device messages, maintenance | business documents |

## Layout

- `apps/web` — React 19 PWA (offline warehouse flows, IndexedDB)
- `apps/simulator` — device / payment / shipping simulators
- `services/orders`, `services/inventory`, `services/manufacturing`, `services/finance`, `services/telemetry`
- `packages/contracts` — OpenAPI / event schemas (versioned), generated client
- `packages/api-client`, `packages/ui`, `packages/test-support`
- `tests/e2e`, `tests/load`, `tests/resilience`
- `infra/compose` — Docker Compose profiles (`core` / `iot` / `observability`)
- `docs` — acceptance report/matrix, interventions, runbook, ADRs, fixture/oracle, risks, versions

## Status: complete (2026-12-10)

All milestones M0–M8 are closed with green APOS gates; the final acceptance
report is [docs/acceptance-report.md](docs/acceptance-report.md).

| Milestone | Output | Gate |
| --------- | ------ | ---- |
| M0 — Startup | Workspace, Compose, CI, service skeletons | ✅ 7/7 |
| M1 — Organization & catalog | Login, tenants, roles, partners, items, BOM | ✅ 9/9 |
| M2 — Sales & inventory | Orders, reservations, partial shipping, offline PWA | ✅ 9/9 |
| M3 — Purchasing & incoming QC | Approvals, partial receipt, quarantine, replacement | ✅ 9/9 |
| M4 — Manufacturing | Allocation, work orders, scrap, pause, machine move | ✅ 9/9 |
| M5 — Delivery & payment | Multi-shipment, collection/refund, reconciliation | ✅ 11/11 |
| M6 — IoT & maintenance | MQTT, machine dashboard, alerts, backfill | ✅ 9/9 |
| M7 — Recall & warranty | Traceability, recall, returns, repair/replace | ✅ 9/9 |
| M8 — Operations & acceptance | Golden scenario, fixture, faults, backup/restore, runbook | ✅ 9/9 |

Nine mandatory APOS interventions were run along the way: **8 achieved,
1 not achieved** — APOS beta.2 has no handover mechanism (intervention 5;
handover was later built in the orchestration layer instead). Full records:
[docs/interventions.md](docs/interventions.md).

## Quickstart

```sh
pnpm install
cp infra/compose/.env.example infra/compose/.env   # demo credentials only
docker compose -f infra/compose/docker-compose.yml --profile core up -d
```

Full runbook — fresh install, upgrade, backup/restore, fault injection,
teardown: [docs/runbook.md](docs/runbook.md) (verified by a fresh agent
following the docs alone; record in [docs/handover-m8.md](docs/handover-m8.md)).

## Acceptance

Two separate verdicts, recorded in
[docs/acceptance-report.md](docs/acceptance-report.md):

- **Product: pass.** The golden scenario (500 × FM-01) matches the
  independent oracle exactly — 500M VND gross, 490M net after a 10-unit
  return/refund, exactly 180 faulty-sensor serials recalled (100/80 across
  shipments), stock and money exact. The acceptance fixture (20 tenants,
  100k items, 1M orders, 5M stock movements) seeds in batches with exact
  counts; fault injection 1–6 and backup/restore into a fresh environment
  pass in the gate. Simulators only; known follow-ups are inventoried in
  the report.
- **Load bar: not evaluable here.** The 100-VU profile is specified for an
  8 vCPU / 16 GiB budget; the build/gate machines were below it. The k6
  harness (`scripts/load/`) and a scaled smoke with measured numbers are
  delivered; the bar itself was neither claimed nor lowered.
- **APOS: trustworthy at the verification core, rough around it.** No gate
  in this project ever went falsely green. Recorded limitations: no
  handover mechanism, solo-direct silently collapses a planned
  multi-package split, gate checks must self-install pnpm, appetite counts
  approval-wait time — filed as
  [Kaiser1308/APOS#189](https://github.com/Kaiser1308/APOS/issues/189),
  [#190](https://github.com/Kaiser1308/APOS/issues/190),
  [#191](https://github.com/Kaiser1308/APOS/issues/191),
  [#192](https://github.com/Kaiser1308/APOS/issues/192).

- [Acceptance report](docs/acceptance-report.md) — final verdicts + evidence
- [Acceptance matrix M0–M8](docs/acceptance-matrix.md) — every requirement, its check, its evidence
- [Fixture, oracle & load thresholds](docs/fixture-oracle.md) — golden scenario, fixed acceptance fixture, p95 budgets
- [Interventions 1–9](docs/interventions.md) — verdicts with evidence
- [Resilience report](docs/resilience-report.md) · [Restore comparison](docs/restore-comparison.md)
- [Runbook](docs/runbook.md) · [ADRs](docs/adr/) · [Risks & environment gaps](docs/risks.md) · [Pinned versions](docs/versions.md)

## How this repo is built

This repo is the subject of a **long-term APOS test**. APOS manages the work:
every milestone is one or more Goals with machine-run checks on exact commits.

> An LLM saying "done" is a claim, never evidence. A change counts as done
> only when the gate says so.

## License

[MIT](LICENSE) — © 2026 jayer1308
