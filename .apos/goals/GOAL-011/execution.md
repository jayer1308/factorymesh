# EXEC-11 v1: solo-direct

Solo, one package WP-MAIN. Build recall cases and warranty in services/manufacturing; lot/serial blocks in services/inventory plus the services/orders shipment guard; recall refund via the services/finance ledger; recall/warranty UI in apps/web; cover acceptance with self-contained check-m7-*.sh scripts with oracle-computed expectations and integration suites in CI. Gate environment: re-apply Docker bind mounts onto /tmp and remove the /tmp default ACL before any Docker use, and pre-warm the cache outside the gate.

```json
{
  "id": "EXEC-11",
  "version": 1,
  "goalId": "GOAL-011",
  "goalVersion": 1,
  "mode": "solo-direct",
  "approach": "Solo, one package WP-MAIN. Build recall cases and warranty in services/manufacturing; lot/serial blocks in services/inventory plus the services/orders shipment guard; recall refund via the services/finance ledger; recall/warranty UI in apps/web; cover acceptance with self-contained check-m7-*.sh scripts with oracle-computed expectations and integration suites in CI. Gate environment: re-apply Docker bind mounts onto /tmp and remove the /tmp default ACL before any Docker use, and pre-warm the cache outside the gate.",
  "risks": [
    "Recall scope must resolve lot/serial genealogy exactly, without missing affected serials or sweeping in unaffected ones",
    "Lot/serial blocks and the shipment guard must hold under resale and return paths, and warranty claims must not duplicate on replay",
    "Gate environment: Docker bind mounts onto /tmp and the /tmp default ACL must be re-applied/removed before any Docker use, with cache pre-warmed outside the gate"
  ],
  "baseCommit": "2a2cf18c2f320aa9dd459cc6a35c171c5af02d71",
  "sourceSha256": "7df527b5eb3040c1fc3c926b84914675536a09d71937bea0c9f8d83cf5469d4e",
  "estimatedCost": {
    "wallMinutes": 1440
  },
  "rationale": "Single package: recall, warranty and refund flows share serial/lot contracts, so splitting would create cross-package contract churn with no parallelism benefit.",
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
      "verification": "bash scripts/check-m7-recall.sh"
    },
    {
      "acceptanceId": "AC-3",
      "verification": "bash scripts/check-m7-block.sh"
    },
    {
      "acceptanceId": "AC-4",
      "verification": "bash scripts/check-m7-warranty.sh"
    },
    {
      "acceptanceId": "AC-5",
      "verification": "bash scripts/check-m7-resale.sh"
    },
    {
      "acceptanceId": "AC-6",
      "verification": "bash scripts/check-m7-refund.sh"
    },
    {
      "acceptanceId": "AC-7",
      "verification": "bash scripts/check-m7-seed.sh"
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
  "verificationStrategy": "CI on the PR first, then the APOS gate in this codespace (obscure journey) on the exact submitted commit; each AC-1..AC-9 maps to its CHK command from GOAL-011."
}
```
