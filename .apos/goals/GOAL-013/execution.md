# EXEC-13 v1: solo-direct

Solo, one package WP-MAIN. Build the golden-scenario E2E suite with oracle-computed expectations; a batch fixture seeder with progress and memory reporting; fault-injection scripts; backup/restore with before/after comparison; runbook plus fresh-agent handover; and a k6 harness run as a scaled smoke, with the full load bar recorded as not evaluable below budget rather than claimed. Finish with an acceptance report carrying separate product and APOS verdicts. Cover acceptance with self-contained check-m8-*.sh scripts. Gate environment: Docker-on-/tmp recipe (re-apply Docker bind mounts onto /tmp and remove the /tmp default ACL before any Docker use) with cache pre-warm outside the gate; codespace stopped after each session.

```json
{
  "id": "EXEC-13",
  "version": 1,
  "goalId": "GOAL-013",
  "goalVersion": 1,
  "mode": "solo-direct",
  "approach": "Solo, one package WP-MAIN. Build the golden-scenario E2E suite with oracle-computed expectations; a batch fixture seeder with progress and memory reporting; fault-injection scripts; backup/restore with before/after comparison; runbook plus fresh-agent handover; and a k6 harness run as a scaled smoke, with the full load bar recorded as not evaluable below budget rather than claimed. Finish with an acceptance report carrying separate product and APOS verdicts. Cover acceptance with self-contained check-m8-*.sh scripts. Gate environment: Docker-on-/tmp recipe (re-apply Docker bind mounts onto /tmp and remove the /tmp default ACL before any Docker use) with cache pre-warm outside the gate; codespace stopped after each session.",
  "risks": [
    "The full load bar is not evaluable below budget on this codespace; the k6 run is a scaled smoke and must be recorded as such, never as a load pass",
    "Fault-injection and backup/restore must run against isolated data so recovery evidence cannot corrupt the golden fixture or other suites",
    "Gate environment: Docker bind mounts onto /tmp and the /tmp default ACL must be re-applied/removed before any Docker use, with cache pre-warmed outside the gate; codespace stopped after each session"
  ],
  "baseCommit": "23ea998ab402f2e2d9f1380ab3b9f13ecf7975db",
  "sourceSha256": "d581d36da7676f37a0df478e83181e6da0d3fcd8d2f2d29ead5a61e88b004130",
  "estimatedCost": {
    "wallMinutes": 1440
  },
  "rationale": "Single package: the evidence suites share the same stack and fixtures, so splitting would create cross-package contract churn with no parallelism benefit.",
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
      "verification": "CHK-2: bash scripts/check-m8-golden.sh"
    },
    {
      "acceptanceId": "AC-3",
      "verification": "CHK-3: bash scripts/check-m8-fixture.sh"
    },
    {
      "acceptanceId": "AC-4",
      "verification": "CHK-4: bash scripts/check-m8-faults.sh"
    },
    {
      "acceptanceId": "AC-5",
      "verification": "CHK-5: bash scripts/check-m8-backup.sh"
    },
    {
      "acceptanceId": "AC-6",
      "verification": "CHK-6: bash scripts/check-m8-docs.sh"
    },
    {
      "acceptanceId": "AC-7",
      "verification": "CHK-7: bash scripts/check-m8-load-smoke.sh"
    },
    {
      "acceptanceId": "AC-8",
      "verification": "CHK-6: bash scripts/check-m8-docs.sh"
    },
    {
      "acceptanceId": "AC-9",
      "verification": "CHK-8: node scripts/check-versions.mjs"
    },
    {
      "acceptanceId": "AC-10",
      "verification": "CHK-9: test $(git ls-files | grep -c -E '(^|/)\\.env$') -eq 0"
    }
  ],
  "verificationStrategy": "CI on the PR first, then the APOS gate in this codespace (obscure journey) on the exact submitted commit; each AC-1..AC-10 maps to its CHK command from GOAL-013."
}
```
