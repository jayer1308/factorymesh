# EXEC-5 v1: solo-direct

One package WP-MAIN (Solo): add the box-of-10 unit with explicit conversion (conversion factor and base-unit quantity recorded on the line) in contracts/catalog and the orders/purchasing/inventory document lines; prove documents created before the change keep their original unit and quantities unchanged by snapshot; keep all stock reservation/shipping math in base units; ship self-contained check-int1-*.sh gate scripts; apply M3 lessons (per-service event queues already in place, .dockerignore already present).

```json
{
  "id": "EXEC-5",
  "version": 1,
  "goalId": "GOAL-005",
  "goalVersion": 1,
  "mode": "solo-direct",
  "approach": "One package WP-MAIN (Solo): add the box-of-10 unit with explicit conversion (conversion factor and base-unit quantity recorded on the line) in contracts/catalog and the orders/purchasing/inventory document lines; prove documents created before the change keep their original unit and quantities unchanged by snapshot; keep all stock reservation/shipping math in base units; ship self-contained check-int1-*.sh gate scripts; apply M3 lessons (per-service event queues already in place, .dockerignore already present).",
  "risks": [
    "Old documents could be silently reinterpreted if the new unit or its conversion is applied retroactively; snapshot old-document fixtures before the change and prove they are unchanged.",
    "Stock math could double-convert or reserve in box units instead of base units; keep conversion explicit on the line and do all stock arithmetic in base units.",
    "Gate check scripts must be self-contained (check-int1-*.sh): self-install what they need and self-start/stop the stack; per-service event queues and .dockerignore from M3 are already in place and must not be regressed."
  ],
  "baseCommit": "23850c3f098cb1df3b2cea256dc839c79af9f34f",
  "sourceSha256": "8512010f9e4481c93d378c7dc777b06bf772dc361f59806c3e321b5d21cee487",
  "estimatedCost": {
    "wallMinutes": 1440
  },
  "rationale": "Single package: the box-of-10 unit touches shared contracts, so splitting would create cross-package churn; one WP-MAIN keeps contracts, catalog and the three document-line consumers consistent in one change.",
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
      "verification": "bash scripts/check-int1-box-unit.sh"
    },
    {
      "acceptanceId": "AC-3",
      "verification": "bash scripts/check-int1-old-docs.sh"
    },
    {
      "acceptanceId": "AC-4",
      "verification": "bash scripts/check-int1-stock.sh"
    },
    {
      "acceptanceId": "AC-5",
      "verification": "bash scripts/check-int1-box-unit.sh && bash scripts/check-int1-stock.sh"
    },
    {
      "acceptanceId": "AC-6",
      "verification": "node scripts/check-versions.mjs"
    },
    {
      "acceptanceId": "AC-7",
      "verification": "test $(git ls-files | grep -c -E '(^|/)\\.env$') -eq 0"
    }
  ],
  "verificationStrategy": "APOS gate runs CHK-1..CHK-6 on the delivery commit in the Codespace where Docker works (gate-runner, APOS 0.1.0-beta.2); CI on the PR first. The build coordinator verifies locally everything that does not need Docker (build, lint, typecheck, unit tests) and does NOT submit."
}
```
