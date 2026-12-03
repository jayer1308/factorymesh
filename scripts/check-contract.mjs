#!/usr/bin/env node
// FactoryMesh M0 — OpenAPI contract gate.
//
// For each of the five business services: starts it with `npx tsx
// services/<name>/src/main.ts` (PORT=<port>, NO DATABASE_URL — the health
// and OpenAPI endpoints must answer without a database), polls /health
// until it returns 200 (up to 30s), GETs /api-json, and asserts the
// document is OpenAPI 3.x with a non-empty info.title and paths containing
// /health and /ready. Prints a per-service summary; exits 1 on any failure.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const SERVICES = [
  { name: "orders", port: 3001 },
  { name: "inventory", port: 3002 },
  { name: "manufacturing", port: 3003 },
  { name: "finance", port: 3004 },
  { name: "telemetry", port: 3005 },
];

const HEALTH_TIMEOUT_MS = 30_000;
const POLL_MS = 500;

async function waitForHealth(port) {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://localhost:${port}/health`, {
        signal: AbortSignal.timeout(2000),
      });
      if (res.status === 200) return true;
    } catch {
      // Not up yet.
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return false;
}

function stop(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    child.once("exit", resolve);
    child.kill("SIGTERM");
    setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    }, 5000).unref();
  });
}

async function checkService({ name, port }) {
  const env = { ...process.env, PORT: String(port) };
  delete env.DATABASE_URL;

  const child = spawn("npx", ["tsx", `services/${name}/src/main.ts`], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });

  try {
    if (!(await waitForHealth(port))) {
      return { name, port, ok: false, detail: "/health did not return 200 within 30s" };
    }

    const res = await fetch(`http://localhost:${port}/api-json`, {
      signal: AbortSignal.timeout(5000),
    });
    if (res.status !== 200) {
      return { name, port, ok: false, detail: `/api-json returned HTTP ${res.status}` };
    }
    let doc;
    try {
      doc = await res.json();
    } catch {
      return { name, port, ok: false, detail: "/api-json is not valid JSON" };
    }
    if (typeof doc.openapi !== "string" || !doc.openapi.startsWith("3.")) {
      return {
        name,
        port,
        ok: false,
        detail: `openapi is not 3.x (got ${JSON.stringify(doc.openapi)})`,
      };
    }
    if (!doc.info || typeof doc.info.title !== "string" || doc.info.title.length === 0) {
      return { name, port, ok: false, detail: "info.title is empty or missing" };
    }
    const paths = doc.paths && typeof doc.paths === "object" ? Object.keys(doc.paths) : [];
    for (const required of ["/health", "/ready"]) {
      if (!paths.includes(required)) {
        return { name, port, ok: false, detail: `paths is missing ${required}` };
      }
    }
    return { name, port, ok: true, detail: `openapi ${doc.openapi}, title "${doc.info.title}"` };
  } finally {
    await stop(child);
  }
}

const results = [];
for (const service of SERVICES) {
  const result = await checkService(service);
  results.push(result);
  console.log(
    `${result.ok ? "PASS" : "FAIL"} | ${result.name} (:${result.port}) | ${result.detail}`,
  );
}

const failed = results.filter((r) => !r.ok);
if (failed.length > 0) {
  console.log(`FAIL: ${failed.length} service(s) failed the contract check`);
  process.exit(1);
}
console.log("PASS: all services expose a valid OpenAPI 3.x contract");
