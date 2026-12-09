# WP-MAIN v1: A device simulator publishes machine telemetry (run/stop state, temperature, production counter) over MQTT; ingestion validates device identity, tenant, machine code, sequence and measured time, deduplicates, and never lets a late message overwrite newer state; versioned alert thresholds with effective time turn a burst over threshold into exactly one maintenance ticket per incident; a device offline for 10 minutes backfills on reconnect with measured/received times preserved, and invalid messages are quarantined and counted — end to end, per role, tenant-scoped and audited.

```json
{
  "id": "WP-MAIN",
  "goalId": "GOAL-010",
  "goalVersion": 1,
  "version": 1,
  "owner": "lead",
  "outcome": "A device simulator publishes machine telemetry (run/stop state, temperature, production counter) over MQTT; ingestion validates device identity, tenant, machine code, sequence and measured time, deduplicates, and never lets a late message overwrite newer state; versioned alert thresholds with effective time turn a burst over threshold into exactly one maintenance ticket per incident; a device offline for 10 minutes backfills on reconnect with measured/received times preserved, and invalid messages are quarantined and counted — end to end, per role, tenant-scoped and audited.",
  "scope": [
    "services/telemetry",
    "services/manufacturing",
    "apps/web",
    "packages/contracts",
    "packages/api-client",
    "packages/ui",
    "packages/test-support",
    "tests/e2e",
    "tests/integration",
    "infra/compose",
    "scripts"
  ],
  "exclusions": [
    "No recall/warranty surface (M7) or M8 load/acceptance runs — the 100-device profile is built for, not claimed",
    "No real devices or broker accounts: simulator only",
    "No predictive-maintenance ML: threshold rules only"
  ],
  "dependencies": [],
  "interfaces": [
    "EXEC-10@v1"
  ],
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace including services/telemetry",
      "goalAcceptanceId": "AC-1",
      "checkIds": [
        "CHK-1"
      ]
    },
    {
      "id": "AC-2",
      "text": "MQTT simulator telemetry ingests exactly: run/stop, temperature and counter stored per device, duplicate deliveries deduplicated and counted, processing latency measured (test scale; 100-device profile is M8)",
      "goalAcceptanceId": "AC-2",
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Device identity enforced: invalid topic, tenant mismatch, unknown device/machine or malformed payload is rejected and never stored as a reading",
      "goalAcceptanceId": "AC-3",
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "Late messages never overwrite newer state: out-of-order/replayed older readings do not regress current state, counter or run/stop",
      "goalAcceptanceId": "AC-4",
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "Versioned alert thresholds with effective time; one incident creates exactly one maintenance ticket; resolution is role-gated and audited",
      "goalAcceptanceId": "AC-5",
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "Offline backfill and quarantine: 10-minute offline buffer backfills with measured/received times preserved; invalid messages quarantined with reason and count",
      "goalAcceptanceId": "AC-6",
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "Demo seed carries IoT/maintenance: seeded devices, threshold rules and tickets/readings visible through the API/UI after a fresh seed, Vietnamese UI rendering",
      "goalAcceptanceId": "AC-7",
      "checkIds": [
        "CHK-7"
      ]
    },
    {
      "id": "AC-8",
      "text": "docs/versions.md stays accurate: every image referenced by compose is listed with its pinned version",
      "goalAcceptanceId": "AC-8",
      "checkIds": [
        "CHK-8"
      ]
    },
    {
      "id": "AC-9",
      "text": "No tracked .env file in the tree",
      "goalAcceptanceId": "AC-9",
      "checkIds": [
        "CHK-9"
      ]
    }
  ],
  "integration": "Solo: the package is the whole Goal"
}
```
