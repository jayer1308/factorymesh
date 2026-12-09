# EXEC-6 v1: solo-direct

One package WP-MAIN (Solo): tolerance policy + versioned receipt/audit in services/purchasing, QC-hold unchanged in inventory, purchasing UI in apps/web, check-int2-*.sh self-contained scripts, integration suites in CI; gate environment: re-apply Docker bind mounts onto /tmp + remove /tmp default ACL before any Docker use, pre-warm cache outside the gate.

```json
{
  "id": "EXEC-6",
  "version": 1,
  "goalId": "GOAL-006",
  "goalVersion": 1,
  "mode": "solo-direct",
  "approach": "One package WP-MAIN (Solo): tolerance policy + versioned receipt/audit in services/purchasing, QC-hold unchanged in inventory, purchasing UI in apps/web, check-int2-*.sh self-contained scripts, integration suites in CI; gate environment: re-apply Docker bind mounts onto /tmp + remove /tmp default ACL before any Docker use, pre-warm cache outside the gate.",
  "risks": [
    "Over-receipt beyond tolerance or without a reason could create stock if the refusal path is not atomic; prove 400 and no stock, QC-hold or audit side effects.",
    "Versioned policy, receipt and audit could drift; snapshot policy version, over-quantity and reason on the receipt and audit them immutably.",
    "Gate check scripts must be self-contained (check-int2-*.sh): self-install what they need and self-start/stop the stack; QC-hold in inventory must remain unchanged; re-apply Docker bind mounts onto /tmp and remove /tmp default ACL before any Docker use, and pre-warm cache outside the gate."
  ],
  "baseCommit": "c06e234000ba1a7df4f7b047bb48de25f26e7490",
  "sourceSha256": "abb2f531106223e7ff53394576f6a6ff99fa8ecec8a13a39ed4bcb3d0aafe19f",
  "estimatedCost": {
    "wallMinutes": 1440
  },
  "rationale": "Single package: policy/receipt/audit share purchasing contracts, so splitting would create cross-package churn; one WP-MAIN keeps policy, receipt, audit, QC-hold integration and purchasing UI consistent in one change.",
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
      "verification": "bash scripts/check-int2-tolerance.sh"
    },
    {
      "acceptanceId": "AC-3",
      "verification": "bash scripts/check-int2-refusal.sh"
    },
    {
      "acceptanceId": "AC-4",
      "verification": "bash scripts/check-int2-audit.sh"
    },
    {
      "acceptanceId": "AC-5",
      "verification": "bash scripts/check-int2-policy.sh"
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
  "verificationStrategy": "CI on PR first; APOS gate runs CHK-1..CHK-7 on the delivery commit in this Codespace (gate-runner, APOS 0.1.0-beta.2). The build coordinator verifies locally everything that does not need Docker (build, lint, typecheck, unit tests) and does NOT submit. Gate environment: re-apply Docker bind mounts onto /tmp + remove /tmp default ACL before any Docker use, pre-warm cache outside the gate."
}
```
