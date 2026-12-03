#!/usr/bin/env node
// FactoryMesh M0 — pinned-version gate.
//
// Verifies docs/versions.md against infra/compose/docker-compose.yml:
// every image in the compose file must appear in versions.md with the same
// tag and a well-formed sha256 digest. When the network allows it, each
// digest is also checked against the Docker Hub API (best effort: a
// failed Hub lookup warns but does not fail the check — the coordinator
// fills in unverifiable digests at assembly).
//
// Node builtins ONLY.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMPOSE = path.join(ROOT, "infra", "compose", "docker-compose.yml");
const VERSIONS = path.join(ROOT, "docs", "versions.md");

const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

// Parse `image: <repo>:<tag>` lines out of the compose file (text scan;
// the file's images are all plain `image:` lines).
function composeImages() {
  const images = new Map();
  for (const line of readFileSync(COMPOSE, "utf8").split("\n")) {
    const match = line.match(/^\s*image:\s*(\S+)\s*$/);
    if (!match) continue;
    const ref = match[1];
    const idx = ref.lastIndexOf(":");
    if (idx === -1) {
      images.set(ref, "latest");
    } else {
      images.set(ref.slice(0, idx), ref.slice(idx + 1));
    }
  }
  return images;
}

// Parse the versions table: rows look like
// | PostgreSQL | 17.7 | postgres:17.7 | sha256:... | Docker Hub API |
function versionsRows() {
  const rows = new Map();
  for (const line of readFileSync(VERSIONS, "utf8").split("\n")) {
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length < 6 || cells[1] === "Component" || /^:?-{3,}/.test(cells[1])) continue;
    const imageCell = cells[3];
    const idx = imageCell.lastIndexOf(":");
    if (idx === -1) continue;
    rows.set(imageCell.slice(0, idx), { tag: imageCell.slice(idx + 1), digest: cells[4] });
  }
  return rows;
}

async function hubDigest(repo, tag) {
  // Official images have no namespace in compose but live under `library/`
  // in the Hub API (postgres -> library/postgres).
  const apiRepo = repo.includes("/") ? repo : `library/${repo}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(`https://hub.docker.com/v2/repositories/${apiRepo}/tags/${tag}`, {
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data.digest === "string" ? data.digest : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const images = composeImages();
const rows = versionsRows();
const failures = [];
const warnings = [];

console.log(`compose images: ${images.size}, versions.md rows: ${rows.size}`);
for (const [repo, tag] of images) {
  const row = rows.get(repo);
  if (!row) {
    failures.push(`${repo}:${tag} is in docker-compose.yml but has no row in docs/versions.md`);
    continue;
  }
  if (row.tag !== tag) {
    failures.push(`${repo}: compose tag ${tag} != versions.md tag ${row.tag}`);
    continue;
  }
  if (!DIGEST_RE.test(row.digest)) {
    failures.push(`${repo}:${tag} has a malformed digest in docs/versions.md: ${row.digest}`);
    continue;
  }
  const hub = await hubDigest(repo, tag);
  if (hub === null) {
    warnings.push(`${repo}:${tag} digest could not be verified against the Hub API (offline?)`);
  } else if (hub !== row.digest) {
    failures.push(`${repo}:${tag} digest mismatch: versions.md ${row.digest} != Hub ${hub}`);
  } else {
    console.log(`PASS | ${repo}:${tag} | digest matches Docker Hub`);
  }
}

for (const warning of warnings) {
  console.warn(`WARN: ${warning}`);
}
if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`FAIL: ${failure}`);
  }
  process.exit(1);
}
console.log("PASS: docs/versions.md matches docker-compose.yml");
