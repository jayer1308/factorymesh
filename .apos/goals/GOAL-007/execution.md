# EXEC-7 v1: solo-direct

One package WP-MAIN (Solo): work orders + machines + serials in services/manufacturing, lot allocation/consumption/returns against services/inventory, demand from services/orders, manufacturing UI in apps/web, check-m4-*.sh self-contained scripts, integration suites in CI; gate environment: re-apply Docker bind mounts onto /tmp + remove /tmp default ACL before any Docker use, pre-warm cache outside the gate.

```json
{
  "id": "EXEC-7",
  "version": 1,
  "goalId": "GOAL-007",
  "goalVersion": 1,
  "mode": "solo-direct",
  "approach": "One package WP-MAIN (Solo): work orders + machines + serials in services/manufacturing, lot allocation/consumption/returns against services/inventory, demand from services/orders, manufacturing UI in apps/web, check-m4-*.sh self-contained scripts, integration suites in CI; gate environment: re-apply Docker bind mounts onto /tmp + remove /tmp default ACL before any Docker use, pre-warm cache outside the gate.",
  "risks": [
    "Lot allocation/consumption/returns could double-consume or strand lots if allocation, consumption and return paths are not atomic and idempotent against services/inventory; prove reconcile with no negative or orphaned lots.",
    "Serial genealogy could drift from work-order and machine state on pause, move, failure or cancel; snapshot serial, machine and lot links immutably at each transition.",
    "Gate check scripts must be self-contained (check-m4-*.sh): self-install what they need and self-start/stop the stack; re-apply Docker bind mounts onto /tmp + remove /tmp default ACL before any Docker use, and pre-warm cache outside the gate."
  ],
  "baseCommit": "f013f460bd5409c312f020bc0e06a11cbbceebe0",
  "sourceSha256": "4d29067f97581a0c4d0f8bbd18472cd797f919e224c1a429b32632d861ef3208",
  "estimatedCost": {
    "wallMinutes": 1440
  },
  "rationale": "Single package: planning/allocation/serials share manufacturing contracts, so splitting would create cross-package churn; one WP-MAIN keeps work orders, machines, serials, inventory allocation/consumption/returns, order demand and manufacturing UI consistent in one change.",
  "sharedPaths": [
    "pnpm-workspace.yaml",
    "package.json",
    "infra/compose/docker-compose.yml"
  ],
  "acceptanceMapping": [
    {
      "acceptanceId": "AC-1",
      "verification": "CHK-1: pnpm install --frozen-lockfile && pnpm build"
    },
    {
      "acceptanceId": "AC-2",
      "verification": "CHK-2: bash scripts/check-m4-planning.sh"
    },
    {
      "acceptanceId": "AC-3",
      "verification": "CHK-3: bash scripts/check-m4-reconcile.sh"
    },
    {
      "acceptanceId": "AC-4",
      "verification": "CHK-4: bash scripts/check-m4-machine.sh"
    },
    {
      "acceptanceId": "AC-5",
      "verification": "CHK-5: bash scripts/check-m4-failure.sh"
    },
    {
      "acceptanceId": "AC-6",
      "verification": "CHK-6: bash scripts/check-m4-cancel.sh"
    },
    {
      "acceptanceId": "AC-7",
      "verification": "CHK-7: bash scripts/check-m4-seed.sh"
    },
    {
      "acceptanceId": "AC-8",
      "verification": "CHK-8: node scripts/check-versions.mjs"
    },
    {
      "acceptanceId": "AC-9",
      "verification": "CHK-9: test $(git ls-files | grep -c -E '(^|/)\\.env$') -eq 0"
    }
  ],
  "verificationStrategy": "CI on PR first; APOS gate runs CHK-1..CHK-9 on the delivery commit in this Codespace (gate-runner, APOS 0.1.0-beta.2). The build coordinator verifies locally everything that does not need Docker (build, lint, typecheck, unit tests) and does NOT submit. Gate environment: re-apply Docker bind mounts onto /tmp + remove /tmp default ACL before any Docker use, pre-warm cache outside the gate."
}
```
