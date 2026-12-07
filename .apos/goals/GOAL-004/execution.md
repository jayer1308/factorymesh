# EXEC-4 v1: solo-direct

Add the purchasing flow to a new services/purchasing service (purchase requisitions, purchase orders, receipts) with incoming QC inspection in services/manufacturing (Manufacturing & Quality owns QC), receipts landing in QC-hold in services/inventory (QC-hold stock is unusable for production/shipping), rejected goods returned/scrapped by audited decision, over-receipt refused 400 in v1, cancel of unreceived quantity keeping received history; the purchasing UI in apps/web; gate check scripts scripts/check-m3-*.sh that self-start/stop the core compose stack and assert each criterion; M3 integration suites also run in CI's integration job.

```json
{
  "id": "EXEC-4",
  "version": 1,
  "goalId": "GOAL-004",
  "goalVersion": 1,
  "mode": "solo-direct",
  "approach": "Add the purchasing flow to a new services/purchasing service (purchase requisitions, purchase orders, receipts) with incoming QC inspection in services/manufacturing (Manufacturing & Quality owns QC), receipts landing in QC-hold in services/inventory (QC-hold stock is unusable for production/shipping), rejected goods returned/scrapped by audited decision, over-receipt refused 400 in v1, cancel of unreceived quantity keeping received history; the purchasing UI in apps/web; gate check scripts scripts/check-m3-*.sh that self-start/stop the core compose stack and assert each criterion; M3 integration suites also run in CI's integration job.",
  "risks": [
    "Docker cannot run on the home VM (sandbox blocks setns); the gate runs in the GitHub Codespace gate-runner where Docker and Playwright system deps are installed. The build coordinator does NOT submit — the parent submits and closes in the codespace. APOS 0.1.0-beta.2 is used for M3 (fixes #124/#127); the APOS home lives in the Codespace.",
    "The QC-hold allocation refusal and the partial-receive + QC + cancel sequence need care to drive in a script; if a flow cannot be driven in a script, the check records the block honestly instead of faking it.",
    "Gate check scripts must self-install what they need and self-start/stop the stack; the codespace checkout may have a partial node_modules (M0/M1 lesson) — scripts must run a full pnpm install when needed, and the contracts package must be built before consumers (M1 lesson)."
  ],
  "baseCommit": "e1b628cd3be218502a12a62a78bf9034c03206ad",
  "sourceSha256": "6a94f3d5eb9ed140d6cb6eabd12d24752536c655eb1de2a64850f88508aa58be",
  "estimatedCost": {
    "wallMinutes": 2880
  },
  "rationale": "Single cohesive functional milestone: one package WP-MAIN carries all 9 criteria. The PO flow needs receipts + QC + inventory hold together (the QC-hold refusal needs the same stock the purchasing flow receives; the cancel-history criterion needs the same receipts the flow creates; the reject decision needs the same QC inspection). No independent package seam — splitting by service would create cross-package dependencies and the purchasing criteria cannot be cut across packages.",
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
      "verification": "bash scripts/check-m3-purchasing.sh"
    },
    {
      "acceptanceId": "AC-3",
      "verification": "bash scripts/check-m3-qc-hold.sh"
    },
    {
      "acceptanceId": "AC-4",
      "verification": "bash scripts/check-m3-reject.sh"
    },
    {
      "acceptanceId": "AC-5",
      "verification": "bash scripts/check-m3-over-receipt.sh"
    },
    {
      "acceptanceId": "AC-6",
      "verification": "bash scripts/check-m3-cancel.sh"
    },
    {
      "acceptanceId": "AC-7",
      "verification": "bash scripts/check-m3-seed.sh"
    },
    {
      "acceptanceId": "AC-8",
      "verification": "node scripts/check-versions.mjs"
    },
    {
      "acceptanceId": "AC-9",
      "verification": "test $(git ls-files | grep -c -E '(^|/)\\.env$') -eq 0"
    }
  ],
  "verificationStrategy": "APOS gate runs CHK-1..CHK-9 on the delivery commit in fresh worktrees in the Codespace gate-runner (Docker + Playwright available there) with APOS 0.1.0-beta.2. The build coordinator verifies locally everything that does not need Docker (build, lint, typecheck, unit tests, native service boot where possible) and does NOT submit."
}
```
