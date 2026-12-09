// FactoryMesh M8 (GOAL-013, R-6) — API load harness (k6).
//
// ACCEPTANCE PROFILE (docs/fixture-oracle.md, locked 2026-12-03):
//   100 VU, 20 min total including 5 min warm-up, think time 1-3 s,
//   mix 60% read / 25% draft create / 15% confirm (reserve saga),
//   p95 list/detail <= 500 ms, p95 write <= 1 s, system errors < 1%.
// Those numbers are the k6 thresholds below ONLY when
// LOAD_PROFILE=acceptance. The acceptance bar is specified for an
// 8 vCPU / 16 GiB budget; this VM (1.5 shared CPUs) and the gate
// Codespace (4 cores) are below it, so the bar is NOT EVALUABLE here
// and must never be claimed from a scaled run (brief-m8.md R-6).
//
// SCALED SMOKE (scripts/check-m8-load-smoke.sh): same script, env-scaled
// (VUS=10, DURATION_SECONDS=60, WARMUP_SECONDS=10, LOAD_PROFILE=smoke).
// Smoke thresholds are harness-sanity only (errors < 5%, p95 < 60 s so
// the tagged submetrics exist); the smoke script prints the measured
// p95/errors and asserts the harness ran — it does not assert the bar.
//
// Env:
//   ORDERS_URL / INVENTORY_URL / KEYCLOAK_URL  service bases (localhost)
//   TENANT_ID        default: seeded demo tenant T1
//   LOAD_USERNAME    default: owner-t1@demo.local (company_admin)
//   LOAD_PASSWORD    REQUIRED, no default (demo password lives in
//                    packages/test-support; the smoke script passes it)
//   VUS              default 100      DURATION_SECONDS default 1200
//   WARMUP_SECONDS   default 300      LOAD_PROFILE     smoke|acceptance
//   PARTNER_CODE     default KH-01    ITEM_CODE        default FM-01
//
// Mix detail: read = order list / order detail (alternating); draft =
// create quote (draft document; there is no quote-edit endpoint, and
// order revise is a revision flow, not a draft edit — recorded as a
// follow-up in docs/acceptance-report.md); confirm = create order +
// confirm (starts the reserve/pay saga; ship is not driven because it
// needs reserved serialised stock per order). Note: GET orders has no
// limit/pagination parameter today, so "list (50 rows)" is approximated
// by the full tenant list — at acceptance-fixture scale that endpoint
// needs pagination first (follow-up, acceptance report).
import http from "k6/http";
import { check, sleep } from "k6";

const ORDERS_URL = (__ENV.ORDERS_URL || "http://localhost:3001").replace(/\/$/, "");
const INVENTORY_URL = (__ENV.INVENTORY_URL || "http://localhost:3002").replace(/\/$/, "");
const KEYCLOAK_URL = (__ENV.KEYCLOAK_URL || "http://localhost:8080").replace(/\/$/, "");
const TENANT_ID = __ENV.TENANT_ID || "10000000-0000-4000-8000-000000000001";
const USERNAME = __ENV.LOAD_USERNAME || "owner-t1@demo.local";
const PASSWORD = __ENV.LOAD_PASSWORD || "";
const VUS = Number(__ENV.VUS || 100);
const DURATION_SECONDS = Number(__ENV.DURATION_SECONDS || 1200);
const WARMUP_SECONDS = Number(__ENV.WARMUP_SECONDS || 300);
const ACCEPTANCE = (__ENV.LOAD_PROFILE || "smoke") === "acceptance";
const PARTNER_CODE = __ENV.PARTNER_CODE || "KH-01";
const ITEM_CODE = __ENV.ITEM_CODE || "FM-01";
const BASE = `${ORDERS_URL}/api/v1/tenants/${TENANT_ID}`;

// Acceptance thresholds are the fixture-oracle bar; smoke thresholds only
// prove the harness ran sanely. Warm-up is excluded by tagging: every
// threshold and reported p95 is scoped to scenario=main.
const p95 = (barMs) => [`p(95)<=${ACCEPTANCE ? barMs : 60000}`];
export const options = {
  summaryTrendStats: ["avg", "min", "med", "p(95)", "p(99)", "max"],
  scenarios: {
    warmup: {
      executor: "constant-vus",
      vus: VUS,
      duration: `${WARMUP_SECONDS}s`,
      gracefulStop: "10s",
    },
    main: {
      executor: "constant-vus",
      vus: VUS,
      duration: `${Math.max(1, DURATION_SECONDS - WARMUP_SECONDS)}s`,
      startTime: `${WARMUP_SECONDS}s`,
      gracefulStop: "10s",
    },
  },
  thresholds: {
    "http_req_duration{scenario:main,kind:list}": p95(500),
    "http_req_duration{scenario:main,kind:detail}": p95(500),
    "http_req_duration{scenario:main,kind:write}": p95(1000),
    "http_req_failed{scenario:main}": [`rate<${ACCEPTANCE ? 0.01 : 0.05}`],
    "checks{scenario:main}": [`rate>${ACCEPTANCE ? 0.99 : 0.95}`],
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

function findByCode(url, token, code, what) {
  const res = http.get(url, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status !== 200) throw new Error(`list ${what}: HTTP ${res.status}`);
  const body = res.json();
  const rows = Array.isArray(body) ? body : body.items || body.data || [];
  const row = rows.find((r) => r.code === code);
  if (!row) throw new Error(`${what} with code ${code} not found (seeded demo data required)`);
  return row.id;
}

export function setup() {
  if (!PASSWORD) throw new Error("LOAD_PASSWORD is required (no default credential in harness)");
  const token = login();
  const partnerId = findByCode(`${BASE}/partners`, token, PARTNER_CODE, "partners");
  const itemId = findByCode(
    `${INVENTORY_URL}/api/v1/tenants/${TENANT_ID}/items`,
    token,
    ITEM_CODE,
    "items",
  );
  const orders = http.get(`${BASE}/orders`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const rows = orders.status === 200 ? orders.json() : [];
  const detailOrderId = Array.isArray(rows) && rows.length > 0 ? rows[0].id : null;
  if (!detailOrderId) throw new Error("no seeded order available for detail reads");
  console.log(
    `api-load profile=${ACCEPTANCE ? "acceptance" : "smoke"} vus=${VUS} ` +
      `duration=${DURATION_SECONDS}s warmup=${WARMUP_SECONDS}s tenant=${TENANT_ID}`,
  );
  if (!ACCEPTANCE) {
    console.log(
      "NOT EVALUABLE: scaled smoke only; the 100 VU acceptance bar needs " +
        "8 vCPU/16 GiB and is not claimed here.",
    );
  }
  return { partnerId, itemId, detailOrderId };
}

// Per-VU token cache; Keycloak access tokens are short-lived, so re-login
// well inside the acceptance run instead of failing the second half.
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

export default function (data) {
  const headers = {
    Authorization: `Bearer ${token()}`,
    "Content-Type": "application/json",
  };
  const roll = Math.random();
  if (roll < 0.6) {
    // 60% read: list / detail alternating by VU parity + iteration.
    if ((__VU + __ITER) % 2 === 0) {
      const res = http.get(`${BASE}/orders`, { headers, tags: { kind: "list" } });
      check(res, { "list 200": (r) => r.status === 200 });
    } else {
      const res = http.get(`${BASE}/orders/${data.detailOrderId}`, {
        headers,
        tags: { kind: "detail" },
      });
      check(res, { "detail 200": (r) => r.status === 200 });
    }
  } else if (roll < 0.85) {
    // 25% draft create (quote).
    const res = http.post(
      `${BASE}/quotes`,
      JSON.stringify({
        partnerId: data.partnerId,
        lines: [{ itemId: data.itemId, qty: 1, unitPrice: 1000000 }],
      }),
      { headers, tags: { kind: "write" } },
    );
    check(res, { "draft quote 201": (r) => r.status === 201 });
  } else {
    // 15% confirm: create order, then confirm (reserve/pay saga starts;
    // shortage becomes a demand record, confirm itself stays 200).
    const created = http.post(
      `${BASE}/orders`,
      JSON.stringify({
        partnerId: data.partnerId,
        lines: [{ itemId: data.itemId, qty: 1, unitPrice: 1000000 }],
      }),
      { headers, tags: { kind: "write" } },
    );
    const ok = check(created, { "order create 201": (r) => r.status === 201 });
    if (ok) {
      const orderId = created.json("id");
      const confirmed = http.post(`${BASE}/orders/${orderId}/confirm`, "{}", {
        headers,
        tags: { kind: "write" },
      });
      check(confirmed, {
        "order confirm 200": (r) => r.status === 200 || r.status === 201 || r.status === 202,
      });
    }
  }
  sleep(1 + Math.random() * 2); // think time 1-3 s
}

// Machine-readable measured numbers for the smoke script (and acceptance
// record): main scenario only, warm-up excluded.
export function handleSummary(data) {
  const metric = (name) => data.metrics[name] || { values: {} };
  const p95Of = (kind) =>
    metric(`http_req_duration{scenario:main,kind:${kind}}`).values["p(95)"] ?? -1;
  const failed = metric("http_req_failed{scenario:main}").values.rate ?? -1;
  const iterations = metric("iterations").values.count ?? 0;
  const lines = [
    `LOADSMOKE profile=${ACCEPTANCE ? "acceptance" : "smoke"} vus=${VUS} ` +
      `durationSeconds=${DURATION_SECONDS} warmupSeconds=${WARMUP_SECONDS} ` +
      `iterations=${iterations} errorRate=${failed.toFixed(5)} ` +
      `p95ListMs=${p95Of("list").toFixed(1)} p95DetailMs=${p95Of("detail").toFixed(1)} ` +
      `p95WriteMs=${p95Of("write").toFixed(1)}`,
  ];
  if (!ACCEPTANCE) {
    lines.push(
      "NOT EVALUABLE: scaled smoke numbers above; acceptance bar " +
        "(100 VU, p95 read <=500ms, p95 write <=1s, errors <1%) requires " +
        "8 vCPU/16 GiB and is NOT claimed.",
    );
  }
  return { stdout: `${lines.join("\n")}\n` };
}
