// FactoryMesh M8 (GOAL-013, R-6) — IoT load harness (k6 + simulator).
//
// ACCEPTANCE PROFILE (docs/fixture-oracle.md): 100 devices x 1 msg/s x
// 30 min; count valid messages after dedup; p95 processing <= 5 s with
// no fault injected. Like the API bar this needs the 8 vCPU / 16 GiB
// budget and is NOT EVALUABLE on this VM / gate Codespace — scaled runs
// measure and record, they never claim the bar.
//
// Why two processes: stock k6 (grafana/k6 image) has no MQTT client.
// The proven M6 telemetry simulator CLI is the publisher; this k6 script
// is the measurer: setup registers the devices and snapshots telemetry
// stats, pollers watch stats during the run, teardown waits for
// ingestion to settle and reports the readings/duplicates/quarantine
// delta against the expected unique count. Processing-lag p95 is NOT
// directly observable from stats polling; at acceptance scale it must
// be sampled from device state (seq vs elapsed) or telemetry
// timestamps — recorded as a limitation in docs/acceptance-report.md,
// not silently approximated here.
//
// Publisher (acceptance, run alongside this script, same duration):
//   pnpm --filter @factorymesh/telemetry run simulator -- \
//     --broker mqtt://localhost:1883 --tenant <TENANT_ID> \
//     --devices 100 --prefix load-sim --machine-prefix LOAD-MAY \
//     --seconds 1800 --interval-ms 1000 --seed 42
// Devices are `${prefix}-01..` on machines `${machinePrefix}-01..`
// (simulator-core naming); setup below registers exactly those.
//
// Env:
//   TELEMETRY_URL / KEYCLOAK_URL   service bases (localhost)
//   TENANT_ID        default seeded demo tenant T1
//   LOAD_USERNAME / LOAD_PASSWORD  as api-load.js (password required)
//   DEVICES          default 100    DURATION_SECONDS default 1800
//   RATE_PER_DEVICE  default 1 (msg/s/device; simulator interval =
//                    1000/RATE_PER_DEVICE ms)
//   PREFIX           default load-sim   MACHINE_PREFIX default LOAD-MAY
//   VUS              stats pollers, default 2
//   LOAD_PROFILE     smoke|acceptance (threshold strictness only)
import http from "k6/http";
import { check, sleep } from "k6";

const TELEMETRY_URL = (__ENV.TELEMETRY_URL || "http://localhost:3005").replace(/\/$/, "");
const KEYCLOAK_URL = (__ENV.KEYCLOAK_URL || "http://localhost:8080").replace(/\/$/, "");
const TENANT_ID = __ENV.TENANT_ID || "10000000-0000-4000-8000-000000000001";
const USERNAME = __ENV.LOAD_USERNAME || "owner-t1@demo.local";
const PASSWORD = __ENV.LOAD_PASSWORD || "";
const DEVICES = Number(__ENV.DEVICES || 100);
const DURATION_SECONDS = Number(__ENV.DURATION_SECONDS || 1800);
const RATE = Number(__ENV.RATE_PER_DEVICE || 1);
const PREFIX = __ENV.PREFIX || "load-sim";
const MACHINE_PREFIX = __ENV.MACHINE_PREFIX || "LOAD-MAY";
const ACCEPTANCE = (__ENV.LOAD_PROFILE || "smoke") === "acceptance";
const BASE = `${TELEMETRY_URL}/api/v1/tenants/${TENANT_ID}/telemetry`;
const EXPECTED_UNIQUE = Math.round(DEVICES * RATE * DURATION_SECONDS);

export const options = {
  summaryTrendStats: ["avg", "min", "med", "p(95)", "p(99)", "max"],
  scenarios: {
    pollers: {
      executor: "constant-vus",
      vus: Number(__ENV.VUS || 2),
      duration: `${DURATION_SECONDS}s`,
      gracefulStop: "10s",
    },
  },
  thresholds: {
    // Stats-endpoint latency sanity only; this is NOT the <=5 s
    // processing bar (see header).
    "http_req_duration{kind:stats}": [`p(95)<=${ACCEPTANCE ? 5000 : 60000}`],
    "http_req_failed{kind:stats}": [`rate<${ACCEPTANCE ? 0.01 : 0.05}`],
  },
};

function login() {
  const res = http.post(
    `${KEYCLOAK_URL}/realms/factorymesh/protocol/openid-connect/token`,
    {
      grant_type: "password",
      client_id: "factorymesh-web",
      username: USERNAME,
      password: PASSWORD,
    },
    { tags: { kind: "auth" } },
  );
  if (res.status !== 200) {
    throw new Error(`Keycloak login failed: HTTP ${res.status} ${String(res.body).slice(0, 200)}`);
  }
  return res.json("access_token");
}

let cachedToken = null;
let cachedAtMs = 0;
function token() {
  const now = Date.now();
  if (!cachedToken || now - cachedAtMs > 180000) {
    cachedToken = login();
    cachedAtMs = now;
  }
  return cachedToken;
}

function stats() {
  const res = http.get(`${BASE}/stats`, {
    headers: { Authorization: `Bearer ${token()}` },
    tags: { kind: "stats" },
  });
  if (res.status !== 200) throw new Error(`telemetry stats: HTTP ${res.status}`);
  return res.json();
}

const pad2 = (n) => String(n).padStart(2, "0");

export function setup() {
  if (!PASSWORD) throw new Error("LOAD_PASSWORD is required (no default credential in harness)");
  const headers = {
    Authorization: `Bearer ${token()}`,
    "Content-Type": "application/json",
  };
  for (let i = 1; i <= DEVICES; i += 1) {
    const res = http.post(
      `${BASE}/devices`,
      JSON.stringify({
        deviceId: `${PREFIX}-${pad2(i)}`,
        machineCode: `${MACHINE_PREFIX}-${pad2(i)}`,
        name: `load device ${i}`,
      }),
      { headers, tags: { kind: "register" } },
    );
    // 201 created; 409 = already registered by an earlier run (same
    // prefix/machine pairing), which is fine for a load rerun.
    if (res.status !== 201 && res.status !== 409) {
      throw new Error(`register device ${i}: HTTP ${res.status} ${String(res.body).slice(0, 200)}`);
    }
  }
  const baseline = stats();
  console.log(
    `iot-load profile=${ACCEPTANCE ? "acceptance" : "smoke"} devices=${DEVICES} ` +
      `ratePerDevice=${RATE}/s duration=${DURATION_SECONDS}s expectedUnique=${EXPECTED_UNIQUE}`,
  );
  if (!ACCEPTANCE) {
    console.log(
      "NOT EVALUABLE: scaled smoke only; the 100-device x 1 msg/s x 30 min " +
        "bar needs 8 vCPU/16 GiB and is not claimed here.",
    );
  }
  return { baseline };
}

export default function () {
  const res = http.get(`${BASE}/stats`, {
    headers: { Authorization: `Bearer ${token()}` },
    tags: { kind: "stats" },
  });
  check(res, { "stats 200": (r) => r.status === 200 });
  sleep(5);
}

export function teardown(data) {
  // Ingestion is async (MQTT -> telemetry); wait up to 60 s for the
  // readings delta to reach the expected unique count before reporting.
  let current = stats();
  for (let waited = 0; waited < 60; waited += 2) {
    if (current.readings - data.baseline.readings >= EXPECTED_UNIQUE) break;
    sleep(2);
    current = stats();
  }
  const delta = {
    readings: current.readings - data.baseline.readings,
    duplicates: current.duplicates - data.baseline.duplicates,
    quarantined: current.quarantined - data.baseline.quarantined,
  };
  console.log(
    `IOTLOAD profile=${ACCEPTANCE ? "acceptance" : "smoke"} devices=${DEVICES} ` +
      `durationSeconds=${DURATION_SECONDS} expectedUnique=${EXPECTED_UNIQUE} ` +
      `readingsDelta=${delta.readings} duplicatesDelta=${delta.duplicates} ` +
      `quarantinedDelta=${delta.quarantined}`,
  );
  if (!ACCEPTANCE) {
    console.log(
      "NOT EVALUABLE: scaled smoke numbers above; IoT acceptance bar " +
        "(100 devices x 1 msg/s x 30 min, p95 processing <=5s) is NOT claimed.",
    );
  }
}
