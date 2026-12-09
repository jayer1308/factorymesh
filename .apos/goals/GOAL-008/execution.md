# EXEC-8 v1: solo-direct

One package WP-MAIN (Solo): BOM versioning + change audit in services/manufacturing, planning pins current version, running work orders keep issued snapshot, check-int3-*.sh self-contained scripts, integration suites in CI; gate environment: re-apply Docker bind mounts onto /tmp + remove /tmp default ACL before any Docker use, pre-warm cache outside the gate.

```json
{
  "id": "EXEC-8",
  "version": 1,
  "goalId": "GOAL-008",
  "goalVersion": 1,
  "mode": "solo-direct",
  "approach": "One package WP-MAIN (Solo): BOM versioning + change audit in services/manufacturing, planning pins current version, running work orders keep issued snapshot, check-int3-*.sh self-contained scripts, integration suites in CI; gate environment: re-apply Docker bind mounts onto /tmp + remove /tmp default ACL before any Docker use, pre-warm cache outside the gate.",
  "risks": [
    "A BOM change could mutate version N or a running work order snapshot instead of creating version N+1 for new orders only; prove version N and issued snapshots read unchanged after the change, through allocation, consumption, scrap, returns and completion reconciliation.",
    "Planning could pin a stale or partially-written BOM version if version creation and pinning are not atomic and tenant-scoped; prove newly planned work orders pin exactly the current version and role-gated, audited changes show before/after.",
    "Gate check scripts must be self-contained (check-int3-*.sh): self-install what they need and self-start/stop the stack; re-apply Docker bind mounts onto /tmp + remove /tmp default ACL before any Docker use, and pre-warm cache outside the gate."
  ],
  "baseCommit": "421b269dd10cc3de06438f8100f6da852166d0e5",
  "sourceSha256": "de6035dff48be3fea8550431cd0491c7e855538d5d3ab5b95dbaae4e162659a9",
  "estimatedCost": {
    "wallMinutes": 1440
  },
  "rationale": "Single package: BOM versioning and work-order pinning share manufacturing contracts, so splitting would create cross-package churn; one WP-MAIN keeps BOM versions, change audit, planning pin and running work-order snapshot consistent in one change.",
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
      "verification": "CHK-2: bash scripts/check-int3-bom-version.sh"
    },
    {
      "acceptanceId": "AC-3",
      "verification": "CHK-3: bash scripts/check-int3-new-orders.sh"
    },
    {
      "acceptanceId": "AC-4",
      "verification": "CHK-4: bash scripts/check-int3-running.sh"
    },
    {
      "acceptanceId": "AC-5",
      "verification": "CHK-5: bash scripts/check-int3-history.sh"
    },
    {
      "acceptanceId": "AC-6",
      "verification": "CHK-6: node scripts/check-versions.mjs"
    },
    {
      "acceptanceId": "AC-7",
      "verification": "CHK-7: test $(git ls-files | grep -c -E '(^|/)\\.env$') -eq 0"
    }
  ],
  "verificationStrategy": "CI on PR first; APOS gate runs CHK-1..CHK-7 on the delivery commit in this Codespace (gate-runner, APOS 0.1.0-beta.2). The build coordinator verifies locally everything that does not need Docker (build, lint, typecheck, unit tests) and does NOT submit. Gate environment: re-apply Docker bind mounts onto /tmp + remove /tmp default ACL before any Docker use, pre-warm cache outside the gate."
}
```
