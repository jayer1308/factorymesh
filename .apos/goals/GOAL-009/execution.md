# EXEC-9 v1: solo-direct

One package WP-MAIN (Solo): shipments/POD/returns in services/orders + services/inventory, money ledger/webhooks/refunds in services/finance with simulated provider adapters, returns QC via services/manufacturing, delivery/payment UI in apps/web, check-m5-*.sh self-contained scripts, integration suites in CI; gate environment: re-apply Docker bind mounts onto /tmp + remove /tmp default ACL before any Docker use, pre-warm cache outside the gate.

```json
{
  "id": "EXEC-9",
  "version": 1,
  "goalId": "GOAL-009",
  "goalVersion": 1,
  "mode": "solo-direct",
  "approach": "One package WP-MAIN (Solo): shipments/POD/returns in services/orders + services/inventory, money ledger/webhooks/refunds in services/finance with simulated provider adapters, returns QC via services/manufacturing, delivery/payment UI in apps/web, check-m5-*.sh self-contained scripts, integration suites in CI; gate environment: re-apply Docker bind mounts onto /tmp + remove /tmp default ACL before any Docker use, pre-warm cache outside the gate.",
  "risks": [
    "Gate environment loses Docker bind mounts / /tmp default ACL between sessions; re-apply before any Docker use and pre-warm cache outside the gate.",
    "Webhook replay, out-of-order delivery and provider timeout-after-accept can double-count money unless signature/replay checks and reconciliation run before any replacement charge.",
    "Concurrent refunds and partial shipments race on shared order/stock state; serialize ledger and shipment updates so refunded <= collected and shipped <= ordered."
  ],
  "baseCommit": "993fee8c3f47ba47bef59516fe2601bebcb9c470",
  "sourceSha256": "0779323ea70ba08230ffc1b64c13318c7b5fe3383cc17420718b4f5f43d02223",
  "estimatedCost": {
    "wallMinutes": 1440
  },
  "rationale": "Single package: shipment, returns and money flows share order contracts, so splitting would create cross-package churn; one WP-MAIN keeps shipments, POD, returns QC, ledger, webhooks and refunds consistent in one change.",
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
      "verification": "CHK-2: bash scripts/check-m5-shipment.sh"
    },
    {
      "acceptanceId": "AC-3",
      "verification": "CHK-3: bash scripts/check-m5-failed-delivery.sh"
    },
    {
      "acceptanceId": "AC-4",
      "verification": "CHK-4: bash scripts/check-m5-returns.sh"
    },
    {
      "acceptanceId": "AC-5",
      "verification": "CHK-5: bash scripts/check-m5-money.sh"
    },
    {
      "acceptanceId": "AC-6",
      "verification": "CHK-6: bash scripts/check-m5-webhook.sh"
    },
    {
      "acceptanceId": "AC-7",
      "verification": "CHK-7: bash scripts/check-m5-reconcile.sh"
    },
    {
      "acceptanceId": "AC-8",
      "verification": "CHK-8: bash scripts/check-m5-concurrent-refund.sh"
    },
    {
      "acceptanceId": "AC-9",
      "verification": "CHK-9: bash scripts/check-m5-seed.sh"
    },
    {
      "acceptanceId": "AC-10",
      "verification": "CHK-10: node scripts/check-versions.mjs"
    },
    {
      "acceptanceId": "AC-11",
      "verification": "CHK-11: test $(git ls-files | grep -c -E '(^|/)\\.env$') -eq 0"
    }
  ],
  "verificationStrategy": "CI on PR first; APOS gate runs CHK-1..CHK-11 on the delivery commit in this Codespace (gate-runner, APOS 0.1.0-beta.2). The build coordinator verifies locally everything that does not need Docker (build, lint, typecheck, unit tests) and does NOT submit. Gate environment: re-apply Docker bind mounts onto /tmp + remove /tmp default ACL before any Docker use, pre-warm cache outside the gate."
}
```
