#!/bin/bash
# FactoryMesh Intervention 4 (GOAL-012) — currency contract
# compatibility gate (AC-2, AC-3). Light check by design: no Docker,
# no DB. Builds contracts, then runs the contract-compat unit tests
# proving old-shape money requests parse with VND defaulted,
# new-shape responses carry explicit currency "VND", and non-VND
# currency is refused.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# Frozen install is proven by CHK-1; this script only needs the
# contracts build (contracts resolves to dist/) + the compat tests.
# Gate checks run in isolated clones, so install must happen here too
# (CHK-1's install does not persist across checks).
pnpm install --frozen-lockfile
pnpm --filter @factorymesh/contracts build
pnpm --filter @factorymesh/contracts exec vitest run src/currency-compat.test.ts

echo "PASS check-int4-compat"
