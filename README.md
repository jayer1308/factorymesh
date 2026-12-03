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
- `docs` — ADRs, acceptance matrix, fixture/oracle, interventions, risks

## Milestones

| Milestone | Output | Status |
| --------- | ------ | ------ |
| M0 — Startup | Workspace, Compose, CI, 5 service skeletons | 🚧 in progress |
| M1 — Organization & catalog | Login, tenants, roles, partners, items, BOM | 📋 planned |
| M2 — Sales & inventory | Orders, reservations, partial shipping, offline PWA | 📋 planned |
| M3 — Purchasing & incoming QC | Approvals, partial receipt, quarantine, replacement | 📋 planned |
| M4 — Manufacturing | Allocation, work orders, scrap, pause, machine move | 📋 planned |
| M5 — Delivery & payment | Multi-shipment, collection/refund, reconciliation | 📋 planned |
| M6 — IoT & maintenance | MQTT, machine dashboard, alerts, backfill | 📋 planned |
| M7 — Recall & warranty | Traceability, recall, returns, repair/replace | 📋 planned |
| M8 — Operations & acceptance | Load, recovery, backup/restore, handover | 📋 planned |

## Quickstart

```sh
pnpm install
cp infra/compose/.env.example infra/compose/.env   # demo credentials only
docker compose -f infra/compose/docker-compose.yml --profile core up -d
```

Runbook (start / migrate / seed / test / fault injection / backup-restore /
teardown) lands with M0 in `docs/runbook.md`.

## Acceptance

Two separate verdicts are kept: **product pass/fail** and **APOS pass/fail**.

- [Acceptance matrix M0–M8](docs/acceptance-matrix.md) — every requirement, its check, its evidence
- [Fixture, oracle & load thresholds](docs/fixture-oracle.md) — golden scenario (500 × FM-01, 500M VND gross / 490M net, 180 faulty-sensor serials), fixed acceptance fixture, p95 budgets
- [APOS intervention schedule](docs/interventions.md) — 9 mandatory interventions, one per milestone
- [ADRs](docs/adr/) — stack, service ownership, tenant/auth, events/saga
- [Risks & environment gaps](docs/risks.md)

## How this repo is built

This repo is the subject of a **long-term APOS test**. APOS manages the work:
every milestone is one or more Goals with machine-run checks on exact commits.

> An LLM saying "done" is a claim, never evidence. A change counts as done
> only when the gate says so.

## License

[MIT](LICENSE) — © 2026 jayer1308
