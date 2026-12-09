# WP-MAIN v1: The full golden scenario runs end to end against the real stack with oracle-exact money, serials and stock; the acceptance fixture seeds at full scale by batch with progress and memory measured; fault injections 1-6 recover within 5 minutes of the dependency healing; backup/restore into a fresh environment reproduces money, stock, genealogy and pending events; a fresh agent follows the runbook from docs alone; and the final acceptance report records separate product and APOS verdicts with evidence, including what remains not evaluable and why.

```json
{
  "id": "WP-MAIN",
  "goalId": "GOAL-013",
  "goalVersion": 1,
  "version": 1,
  "owner": "lead",
  "outcome": "The full golden scenario runs end to end against the real stack with oracle-exact money, serials and stock; the acceptance fixture seeds at full scale by batch with progress and memory measured; fault injections 1-6 recover within 5 minutes of the dependency healing; backup/restore into a fresh environment reproduces money, stock, genealogy and pending events; a fresh agent follows the runbook from docs alone; and the final acceptance report records separate product and APOS verdicts with evidence, including what remains not evaluable and why.",
  "scope": [
    "services/platform",
    "services/orders",
    "services/inventory",
    "services/manufacturing",
    "services/finance",
    "services/purchasing",
    "services/telemetry",
    "apps/web",
    "packages/contracts",
    "packages/api-client",
    "packages/test-support",
    "tests/e2e",
    "tests/integration",
    "infra/compose",
    "scripts",
    "docs"
  ],
  "exclusions": [
    "No claiming the load acceptance bar: not evaluable below the 8 vCPU/16 GiB budget",
    "No real payment/shipping/email/device integrations: simulators only",
    "No production deployment"
  ],
  "dependencies": [],
  "interfaces": [
    "EXEC-13@v1"
  ],
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace",
      "goalAcceptanceId": "AC-1",
      "checkIds": [
        "CHK-1"
      ]
    },
    {
      "id": "AC-2",
      "text": "Full golden scenario end-to-end: 500 units, deposit/production/QC/ship/collect/recall/refund with oracle-exact money, serials and stock",
      "goalAcceptanceId": "AC-2",
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Acceptance fixture seeded by batch at full scale with progress and memory measured, counts exact",
      "goalAcceptanceId": "AC-3",
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "Fault injection 1-6 recovers within 5 minutes after the dependency heals, invariants exact, resilience report recorded",
      "goalAcceptanceId": "AC-4",
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "Backup/restore into a fresh environment reproduces money, stock, genealogy and pending events exactly",
      "goalAcceptanceId": "AC-5",
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "Runbook exists and a fresh agent followed it from docs alone, handover record captured",
      "goalAcceptanceId": "AC-6",
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "Load harness exists and runs scaled with measured numbers; the 100 VU acceptance bar is recorded not evaluable in this environment",
      "goalAcceptanceId": "AC-7",
      "checkIds": [
        "CHK-7"
      ]
    },
    {
      "id": "AC-8",
      "text": "Final acceptance report records separate product and APOS verdicts with evidence",
      "goalAcceptanceId": "AC-8",
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-9",
      "text": "docs/versions.md stays accurate: every image referenced by compose is listed with its pinned version",
      "goalAcceptanceId": "AC-9",
      "checkIds": [
        "CHK-8"
      ]
    },
    {
      "id": "AC-10",
      "text": "No tracked .env file in the tree",
      "goalAcceptanceId": "AC-10",
      "checkIds": [
        "CHK-9"
      ]
    }
  ],
  "integration": "Solo: the package is the whole Goal"
}
```
