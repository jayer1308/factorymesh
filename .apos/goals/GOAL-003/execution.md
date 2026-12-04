# EXEC-3 v1: solo-direct

Add the sales flow to services/orders (quotes, sales orders, revisions, demand records) and the reservation/stock-movement engine to services/inventory (reservations with expiry, per-line quantities, contention-safe reserve), a simulated pay step in services/finance for the saga, and the sales UI + offline PWA in apps/web (service worker, offline queue, sync with conflict handling); the saga (confirm → reserve → pay → ship) is driven by outbox events + inbox/dedup with correlation IDs; gate check scripts scripts/check-m2-*.sh that self-start/stop the core compose stack and assert each criterion; M2 integration suites also run in CI's integration job.

```json
{
  "id": "EXEC-3",
  "version": 1,
  "goalId": "GOAL-003",
  "goalVersion": 1,
  "mode": "solo-direct",
  "approach": "Add the sales flow to services/orders (quotes, sales orders, revisions, demand records) and the reservation/stock-movement engine to services/inventory (reservations with expiry, per-line quantities, contention-safe reserve), a simulated pay step in services/finance for the saga, and the sales UI + offline PWA in apps/web (service worker, offline queue, sync with conflict handling); the saga (confirm → reserve → pay → ship) is driven by outbox events + inbox/dedup with correlation IDs; gate check scripts scripts/check-m2-*.sh that self-start/stop the core compose stack and assert each criterion; M2 integration suites also run in CI's integration job.",
  "risks": [
    "Docker cannot run on the home VM (sandbox blocks setns); the gate runs in the GitHub Codespace gate-runner where Docker and Playwright system deps are installed. The build coordinator does NOT submit — the parent submits and closes in the codespace.",
    "The offline PWA (service worker + sync + conflict) and the saga compensation (killing Inventory mid-saga) need care to drive in a script; if a flow cannot be driven in a script, the check records the block honestly instead of faking it.",
    "Gate check scripts must self-install what they need and self-start/stop the stack; the codespace checkout may have a partial node_modules (M0/M1 lesson) — scripts must run a full pnpm install when needed, and the contracts package must be built before consumers (M1 lesson)."
  ],
  "baseCommit": "22ce969f4d79f49bf7f395155696a09819dbcb38",
  "sourceSha256": "3f788931c69f64a4d85e981f654c752694be7a02c705f0d8e0ee15a8185091bb",
  "estimatedCost": {
    "wallMinutes": 2880
  },
  "rationale": "Single cohesive functional milestone: one package WP-MAIN carries all 11 criteria. The orders, inventory and finance services, the saga, the offline PWA and the UI are interdependent (the sales flow needs reservations and the saga; the offline conflict test needs the same order line the online flow ships; the saga compensation needs the reservation engine). No independent package seam — splitting by service would create cross-package dependencies and the saga criterion cannot be cut across packages.",
  "sharedPaths": [
    "pnpm-workspace.yaml",
    "package.json",
    "infra/compose/docker-compose.yml"
  ],
  "acceptanceMapping": [
    {
      "acceptanceId": "AC-1",
      "verification": "pnpm install --frozen-lockfile && pnpm build"
    },
    {
      "acceptanceId": "AC-2",
      "verification": "bash scripts/check-m2-sales.sh"
    },
    {
      "acceptanceId": "AC-3",
      "verification": "bash scripts/check-m2-contention.sh"
    },
    {
      "acceptanceId": "AC-4",
      "verification": "bash scripts/check-m2-sales.sh"
    },
    {
      "acceptanceId": "AC-5",
      "verification": "bash scripts/check-m2-shortage.sh"
    },
    {
      "acceptanceId": "AC-6",
      "verification": "bash scripts/check-m2-sales.sh"
    },
    {
      "acceptanceId": "AC-7",
      "verification": "bash scripts/check-m2-offline.sh"
    },
    {
      "acceptanceId": "AC-8",
      "verification": "bash scripts/check-m2-saga.sh"
    },
    {
      "acceptanceId": "AC-9",
      "verification": "bash scripts/check-m2-seed.sh"
    },
    {
      "acceptanceId": "AC-10",
      "verification": "node scripts/check-versions.mjs"
    },
    {
      "acceptanceId": "AC-11",
      "verification": "test $(git ls-files | grep -c -E '(^|/)\\.env$') -eq 0"
    }
  ],
  "verificationStrategy": "APOS gate runs CHK-1..CHK-9 on the delivery commit in fresh worktrees in the Codespace gate-runner (Docker + Playwright available there). The build coordinator verifies locally everything that does not need Docker (build, lint, typecheck, unit tests, native service boot where possible) and does NOT submit."
}
```
