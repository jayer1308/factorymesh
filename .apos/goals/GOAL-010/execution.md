# EXEC-10 v1: solo-direct

Solo, one package WP-MAIN. Build the MQTT simulator and telemetry ingestion with dedup, ordering and quarantine in services/telemetry; add threshold rules and maintenance tickets; add telemetry and maintenance UI in apps/web; cover acceptance with self-contained check-m6-*.sh scripts and integration suites in CI. Gate environment: re-apply Docker bind mounts onto /tmp and remove the /tmp default ACL before any Docker use, and pre-warm the cache outside the gate.

```json
{
  "id": "EXEC-10",
  "version": 1,
  "goalId": "GOAL-010",
  "goalVersion": 1,
  "mode": "solo-direct",
  "approach": "Solo, one package WP-MAIN. Build the MQTT simulator and telemetry ingestion with dedup, ordering and quarantine in services/telemetry; add threshold rules and maintenance tickets; add telemetry and maintenance UI in apps/web; cover acceptance with self-contained check-m6-*.sh scripts and integration suites in CI. Gate environment: re-apply Docker bind mounts onto /tmp and remove the /tmp default ACL before any Docker use, and pre-warm the cache outside the gate.",
  "risks": [
    "MQTT delivery duplicates and out-of-order messages must dedup and order deterministically without dropping late data",
    "Quarantine and threshold rules must not create duplicate alerts or maintenance tickets on replay or backfill",
    "Gate environment: Docker bind mounts onto /tmp and the /tmp default ACL must be re-applied/removed before any Docker use, with cache pre-warmed outside the gate"
  ],
  "baseCommit": "5d6a970c3f686f86e9bfe1f1a89e133b19a18339",
  "sourceSha256": "818b0e1209a036276e5662b50c91216b17fdfbb8d124f98ecf6cbfdf33a61201",
  "estimatedCost": {
    "wallMinutes": 1440
  },
  "rationale": "Single package WP-MAIN because ingestion, alerting and maintenance tickets share the same telemetry contracts, so splitting would create cross-package contract churn without parallelism benefit.",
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
      "verification": "bash scripts/check-m6-simulator.sh"
    },
    {
      "acceptanceId": "AC-3",
      "verification": "bash scripts/check-m6-identity.sh"
    },
    {
      "acceptanceId": "AC-4",
      "verification": "bash scripts/check-m6-late.sh"
    },
    {
      "acceptanceId": "AC-5",
      "verification": "bash scripts/check-m6-alerts.sh"
    },
    {
      "acceptanceId": "AC-6",
      "verification": "bash scripts/check-m6-backfill.sh"
    },
    {
      "acceptanceId": "AC-7",
      "verification": "bash scripts/check-m6-seed.sh"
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
  "verificationStrategy": "CI on the PR first, then the APOS gate in this codespace (obscure journey) on the exact submitted commit; each AC-1..AC-9 maps to its CHK command from GOAL-010."
}
```
