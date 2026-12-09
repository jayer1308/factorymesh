# GOAL-010 v1: A device simulator publishes machine telemetry (run/stop state, temperature, production counter) over MQTT; ingestion validates device identity, tenant, machine code, sequence and measured time, deduplicates, and never lets a late message overwrite newer state; versioned alert thresholds with effective time turn a burst over threshold into exactly one maintenance ticket per incident; a device offline for 10 minutes backfills on reconnect with measured/received times preserved, and invalid messages are quarantined and counted — end to end, per role, tenant-scoped and audited.

Status: executing

```json
{
  "id": "GOAL-010",
  "version": 1,
  "outcome": "A device simulator publishes machine telemetry (run/stop state, temperature, production counter) over MQTT; ingestion validates device identity, tenant, machine code, sequence and measured time, deduplicates, and never lets a late message overwrite newer state; versioned alert thresholds with effective time turn a burst over threshold into exactly one maintenance ticket per incident; a device offline for 10 minutes backfills on reconnect with measured/received times preserved, and invalid messages are quarantined and counted — end to end, per role, tenant-scoped and audited.",
  "source": {
    "path": "docs/brief-m6.md",
    "sha256": "818b0e1209a036276e5662b50c91216b17fdfbb8d124f98ecf6cbfdf33a61201",
    "capturedAt": "2026-12-09T09:48:12.615Z",
    "origin": "human"
  },
  "requirements": [
    {
      "id": "R-1",
      "sourceSpan": "brief-m6.md: R-1",
      "text": "MQTT simulator: run/stop, temperature, counter. A simulator (in-repo, deterministic seed) publishes per-device telemetry — run/stop state, temperature, monotonic counter — to Mosquitto topics; ingestion stores readings and current device state; duplicate deliveries are deduplicated and the dedup count is observable. Proven at test scale; the 100-device acceptance profile stays M8.",
      "disposition": "acceptance"
    },
    {
      "id": "R-2",
      "sourceSpan": "brief-m6.md: R-2",
      "text": "Device identity enforced. Every message carries device identity, tenant, machine code, sequence number and measured time. A message on an invalid topic, with a tenant that does not match the device registration, an unknown device/machine, or a malformed payload is rejected (never stored as a reading) and counted/quarantined.",
      "disposition": "acceptance"
    },
    {
      "id": "R-3",
      "sourceSpan": "brief-m6.md: R-3",
      "text": "Late messages never overwrite newer state. Current device state follows the highest (sequence, measured time); an out-of-order or replayed older message is stored in history (or deduplicated) but never regresses current state, counter or run/stop.",
      "disposition": "acceptance"
    },
    {
      "id": "R-4",
      "sourceSpan": "brief-m6.md: R-4",
      "text": "Alert thresholds versioned + effective time; one incident → one ticket. Threshold rules are versioned with an effective-from time; evaluation uses the version effective at the reading's measured time. A burst of readings over threshold for one incident creates exactly one maintenance ticket recording device, machine, rule version, first/last breach and state; resolving/closing is role-gated and audited. A new incident after resolution creates a new ticket.",
      "disposition": "acceptance"
    },
    {
      "id": "R-5",
      "sourceSpan": "brief-m6.md: R-5",
      "text": "Offline backfill + quarantine. A device offline for 10 minutes buffers readings and backfills on reconnect; backfilled readings keep both measured time and received time, fill history in measured order, and do not regress current state. Invalid messages land in a quarantine store with reason and count, retrievable per tenant/device; they never become readings.",
      "disposition": "acceptance"
    },
    {
      "id": "R-6",
      "sourceSpan": "brief-m6.md: R-6",
      "text": "No secrets committed; docs/versions.md stays accurate (Mosquitto is already in the pinned stack; any image change is listed with its pinned version).",
      "disposition": "acceptance"
    },
    {
      "id": "R-7",
      "sourceSpan": "brief-m6.md: R-7",
      "text": "No secrets committed: no tracked .env file and no real credential in the tree. Simulator/broker credentials in tests are test-only values.",
      "disposition": "acceptance"
    }
  ],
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
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace including services/telemetry",
      "requirementIds": [
        "R-1",
        "R-6"
      ],
      "examples": [
        {
          "input": "pnpm install --frozen-lockfile && pnpm build",
          "expected": "exit 0"
        }
      ],
      "boundaries": [
        "pnpm-lock.yaml is committed and frozen install succeeds",
        "every workspace package builds"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-1"
      ]
    },
    {
      "id": "AC-2",
      "text": "MQTT simulator telemetry ingests exactly: run/stop, temperature and counter stored per device, duplicate deliveries deduplicated and counted, processing latency measured (test scale; 100-device profile is M8)",
      "requirementIds": [
        "R-1"
      ],
      "examples": [
        {
          "input": "run the simulator for 20 devices at 1 msg/s for 60s with injected duplicate deliveries",
          "expected": "readings stored exact, duplicates counted not stored twice, run/stop/temperature/counter current"
        }
      ],
      "boundaries": [
        "stored readings equal unique messages sent",
        "dedup count equals injected duplicates",
        "current state per device matches last reading"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Device identity enforced: invalid topic, tenant mismatch, unknown device/machine or malformed payload is rejected and never stored as a reading",
      "requirementIds": [
        "R-2"
      ],
      "examples": [
        {
          "input": "publish with wrong tenant, unknown device, invalid topic and malformed payload",
          "expected": "all invalid messages rejected/quarantined, zero stored as readings"
        }
      ],
      "boundaries": [
        "rejected messages never become readings",
        "rejection reason is recorded"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "Late messages never overwrite newer state: out-of-order/replayed older readings do not regress current state, counter or run/stop",
      "requirementIds": [
        "R-3"
      ],
      "examples": [
        {
          "input": "send seq 10, then replay seq 7 with older measured time and lower counter",
          "expected": "current state still reflects the newest reading after the replay"
        }
      ],
      "boundaries": [
        "current state, counter and run/stop never regress",
        "history keeps the late reading in measured order"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "Versioned alert thresholds with effective time; one incident creates exactly one maintenance ticket; resolution is role-gated and audited",
      "requirementIds": [
        "R-4"
      ],
      "examples": [
        {
          "input": "burst of readings over the temperature threshold, resolve, breach again",
          "expected": "exactly one ticket for the burst, naming rule version and breach window"
        }
      ],
      "boundaries": [
        "evaluation uses the threshold version effective at measured time",
        "a burst over threshold creates exactly one ticket",
        "a new incident after resolution creates a new ticket"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "Offline backfill and quarantine: 10-minute offline buffer backfills with measured/received times preserved; invalid messages quarantined with reason and count",
      "requirementIds": [
        "R-5"
      ],
      "examples": [
        {
          "input": "device offline 10 minutes buffering, reconnect and backfill; interleave invalid messages",
          "expected": "history filled in measured order with both timestamps; invalid messages counted in quarantine"
        }
      ],
      "boundaries": [
        "backfilled readings keep measured and received times",
        "current state does not regress from backfill",
        "quarantine count and reasons are retrievable"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "Demo seed carries IoT/maintenance: seeded devices, threshold rules and tickets/readings visible through the API/UI after a fresh seed, Vietnamese UI rendering",
      "requirementIds": [
        "R-1",
        "R-4"
      ],
      "examples": [
        {
          "input": "fresh compose up + seed, open the telemetry/maintenance pages",
          "expected": "seeded devices, rules and tickets/readings are listed"
        }
      ],
      "boundaries": [
        "a fresh seed produces devices, threshold rules and at least one ticket or reading set",
        "the telemetry/maintenance UI renders seeded data in Vietnamese"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-7"
      ]
    },
    {
      "id": "AC-8",
      "text": "docs/versions.md stays accurate: every image referenced by compose is listed with its pinned version",
      "requirementIds": [
        "R-6"
      ],
      "examples": [
        {
          "input": "node scripts/check-versions.mjs",
          "expected": "exit 0"
        }
      ],
      "boundaries": [
        "no unpinned or unlisted image is introduced"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-8"
      ]
    },
    {
      "id": "AC-9",
      "text": "No tracked .env file in the tree",
      "requirementIds": [
        "R-7"
      ],
      "examples": [
        {
          "input": "git ls-files | grep -E '(^|/)\\.env$'",
          "expected": "no matches"
        }
      ],
      "boundaries": [
        "git ls-files contains no .env"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-9"
      ]
    }
  ],
  "checks": [
    {
      "id": "CHK-1",
      "kind": "command",
      "command": "pnpm install --frozen-lockfile && pnpm build",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-2",
      "kind": "command",
      "command": "bash scripts/check-m6-simulator.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-3",
      "kind": "command",
      "command": "bash scripts/check-m6-identity.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-4",
      "kind": "command",
      "command": "bash scripts/check-m6-late.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-5",
      "kind": "command",
      "command": "bash scripts/check-m6-alerts.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-6",
      "kind": "command",
      "command": "bash scripts/check-m6-backfill.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-7",
      "kind": "command",
      "command": "bash scripts/check-m6-seed.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-8",
      "kind": "command",
      "command": "node scripts/check-versions.mjs",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 300000,
      "env": {}
    },
    {
      "id": "CHK-9",
      "kind": "command",
      "command": "test $(git ls-files | grep -c -E '(^|/)\\.env$') -eq 0",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 60000,
      "env": {}
    }
  ],
  "dependencies": [],
  "priority": 1
}
```
