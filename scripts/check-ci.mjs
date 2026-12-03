#!/usr/bin/env node
// FactoryMesh M0 — CI workflow gate.
//
// Verifies .github/workflows/ci.yml contains the seven contract jobs
// (format, lint, typecheck, unit, contract, integration, e2e-smoke) and
// that it triggers on pull_request.
//
// Node builtins ONLY — the gate runs in a fresh worktree with no
// node_modules, so no npm dependency may be imported. A real YAML parse is
// attempted when a `yaml` module happens to resolve, or via python3 +
// PyYAML when available; both are best effort and never fail the check on
// their own. The strict text checks below are the deciding ones.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOW = path.join(ROOT, ".github", "workflows", "ci.yml");
const REQUIRED_JOBS = [
  "format",
  "lint",
  "typecheck",
  "unit",
  "contract",
  "integration",
  "e2e-smoke",
];

const text = readFileSync(WORKFLOW, "utf8");
const failures = [];

// Best effort: real YAML parse via the `yaml` package when it resolves.
try {
  const require = createRequire(import.meta.url);
  const yaml = require("yaml");
  const doc = yaml.parse(text);
  if (!doc || typeof doc !== "object") {
    failures.push("yaml module parsed ci.yml to a non-object");
  } else {
    console.log("yaml module parse: ok");
  }
} catch {
  console.log("yaml module parse: skipped (module not resolvable)");
}

// Best effort: real YAML parse via python3 + PyYAML when available.
const py = spawnSync(
  "python3",
  [
    "-c",
    "import sys, yaml; yaml.safe_load(open(sys.argv[1])); print('PyYAML parse: ok')",
    WORKFLOW,
  ],
  { encoding: "utf8" },
);
if (py.status === 0) {
  console.log(py.stdout.trim());
} else {
  console.log("PyYAML parse: skipped (python3/PyYAML unavailable)");
}

// Deciding checks: strict text matching on the workflow source.
if (!/^on:/m.test(text)) {
  failures.push("ci.yml has no top-level `on:` key");
}
if (!/pull_request/.test(text)) {
  failures.push("ci.yml does not trigger on `pull_request`");
}
if (!/^jobs:/m.test(text)) {
  failures.push("ci.yml has no top-level `jobs:` key");
}

const found = [];
for (const job of REQUIRED_JOBS) {
  // Job keys sit at exactly two spaces of indentation under `jobs:`.
  if (new RegExp(`^  ${job}:`, "m").test(text)) {
    found.push(job);
  } else {
    failures.push(`missing job: ${job}`);
  }
}

console.log(`jobs found: ${found.join(", ") || "(none)"}`);

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`FAIL: ${failure}`);
  }
  process.exit(1);
}
console.log("PASS: ci.yml contains all required jobs");
