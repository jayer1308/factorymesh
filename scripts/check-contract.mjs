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
    // Kill the whole process GROUP, not just npx: `npx tsx ...` leaves the
    // tsx server as npx's child, and killing npx alone orphans it. The
    // orphaned server keeps running and holds the stdio pipes open, which
    // keeps this script's event loop alive forever (the script never
    // exits and `tail` never prints anything). The child is spawned with
    // detached:true so it leads its own group; -pid kills the group.
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
    setTimeout(() => {
      if (child.exitCode === null) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
    }, 5000).unref();
  });
}

async function checkService({ name, port }) {
  const env = { ...process.env, PORT: String(port) };
  delete env.DATABASE_URL;

  const child = spawn("npx", ["tsx", `services/${name}/src/main.ts`], {
    cwd: ROOT,
    env,
    // detached:true so the child leads its own process group: stop() kills
    // the group (npx + the tsx server it spawns). Without it, killing npx
    // alone orphans the server, which holds the stdio pipes open and this
    // script never exits (see stop()).
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const outputTail = () => output.trim().split("\n").slice(-8).join(" | ").slice(0, 600);

  try {
    if (!(await waitForHealth(port))) {
      return {
        name,
        port,
        ok: false,
        detail: `/health did not return 200 within 30s :: ${outputTail()}`,
      };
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
    // Defence in depth: close the pipes even if a grandchild survived the
    // group kill, so nothing keeps this script's event loop alive.
    child.stdout.destroy();
    child.stderr.destroy();
  }
}

// The services import @factorymesh/contracts at runtime, and the package
// resolves to its built output (dist/index.js). Build it first so this
// check works on a fresh checkout with no prior `pnpm build` (CI lesson,
// M1: the contract job runs without building, and tsx then fails with
// MODULE_NOT_FOUND).
function buildContracts() {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "pnpm",
      ["--filter", "@factorymesh/contracts", "run", "build"],
      { cwd: ROOT, stdio: "inherit" },
    );
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`contracts build failed with exit code ${code}`));
    });
  });
}

await buildContracts();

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
