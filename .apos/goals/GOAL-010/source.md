# Brief — M6 IoT and maintenance (FactoryMesh)

Source: assignment §13 milestone M6, plus §3/§4 (tenants, roles,
audit), §6 (mandatory stack — Eclipse Mosquitto MQTT), §7
(architecture), §10 (demo profile), §14 (CI), and
acceptance-matrix.md M6 rows. ADR-003 (tenant+auth) and ADR-005
(platform service) are the governing decisions; M4 machines and the
existing telemetry service skeleton are the base. Devices are
SIMULATED only — no real hardware, no real broker accounts.

The acceptance load profile for IoT (100 devices × 1 msg/s × 30 min,
p95 processing ≤5 s) is an M8 acceptance run on the 8 vCPU/16 GiB
budget; this VM is below that budget (docs/fixture-oracle.md,
docs/risks.md), so M6 proves the pipeline, dedup and ordering
semantics at test scale and does not claim the M8 profile.

## Outcome

A device simulator publishes machine telemetry (run/stop state,
temperature, production counter) over MQTT; ingestion validates
device identity, tenant, machine code, sequence and measured time,
deduplicates, and never lets a late message overwrite newer state;
versioned alert thresholds with effective time turn a burst over
threshold into exactly one maintenance ticket per incident; a device
offline for 10 minutes backfills on reconnect with measured/received
times preserved, and invalid messages are quarantined and counted —
end to end, per role, tenant-scoped and audited.

## Requirements

- R-1 (M6): MQTT simulator: run/stop, temperature, counter. A
  simulator (in-repo, deterministic seed) publishes per-device
  telemetry — run/stop state, temperature, monotonic counter — to
  Mosquitto topics; ingestion stores readings and current device
  state; duplicate deliveries are deduplicated and the dedup count
  is observable. Proven at test scale (e.g. 20 devices × 1 msg/s ×
  60 s with injected duplicates: stored readings exact, dedup count
  exact, processing latency measured); the 100×1×30 acceptance
  profile stays M8.
- R-2 (M6): Device identity enforced. Every message carries device
  identity, tenant, machine code, sequence number and measured
  time. A message on an invalid topic, with a tenant that does not
  match the device registration, an unknown device/machine, or a
  malformed payload is rejected (never stored as a reading) and
  counted/quarantined per R-5.
- R-3 (M6): Late messages never overwrite newer state. Current
  device state follows the highest (sequence, measured time); an
  out-of-order or replayed older message is stored in history (or
  deduplicated) but never regresses current state, counter or
  run/stop.
- R-4 (M6): Alert thresholds versioned + effective time; one
  incident → one ticket. Threshold rules (e.g. temperature above X)
  are versioned with an effective-from time; evaluation uses the
  version effective at the reading's measured time. A burst of
  readings over threshold for one incident creates exactly one
  maintenance ticket; the ticket records device, machine, rule
  version, first/last breach and state; resolving/closing is
  role-gated and audited. A new incident after resolution creates a
  new ticket.
- R-5 (M6): Offline backfill + quarantine. A device offline for
  10 minutes buffers readings and backfills on reconnect; backfilled
  readings keep both measured time and received time, fill history
  in measured order, and do not regress current state (R-3).
  Invalid messages (R-2) land in a quarantine store with reason and
  count, retrievable per tenant/device; they never become readings.
- R-6 (M6): No secrets committed; docs/versions.md stays accurate
  (Mosquitto is already in the pinned stack; any image change is
  listed with its pinned version).
- R-7 (M6): No secrets committed: no tracked .env file and no real
  credential in the tree. Simulator/broker credentials in tests are
  test-only values.

## Exclusions (M6)

No recall/warranty surface (M7), no M8 load/acceptance runs (the
100-device profile is built for, not claimed), no real devices or
broker accounts, no predictive-maintenance ML — threshold rules
only. Interventions 4–9 come at their scheduled points, not here.

## Gate environment (M6, decided from the M0–M5 + intervention experience)

The home VM cannot start Docker containers (its sandbox blocks
setns), so APOS gates run in the GitHub Codespace gate-runner
(4-core/16GB/32GB; see the checkpoints in
workspace/goals/factorymesh/GOAL.md). Docker storage is bind-mounted
onto the /tmp disk with the /tmp default ACL removed (re-apply every
session; neither survives a restart), the compose cache is
pre-warmed outside the gate, and the codespace is stopped
immediately after each session to protect the remaining free
core-hours. The build itself happens on the VM; CI on the PR runs
the integration suites before the gate.
