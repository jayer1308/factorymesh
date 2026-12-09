#!/bin/bash
# FactoryMesh M8 (GOAL-013, R-5/R-7 / CHK-6) — docs presence + sections.
#
# Light check, no Docker: docs/runbook.md, docs/handover-m8.md and
# docs/acceptance-report.md exist and carry their required sections.
# handover-m8.md is written by the fresh agent / coordinator after
# following the runbook from docs alone (R-5); this script only checks
# that the record exists with the required sections, never its verdict.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FAILURES=0

require_file() {
  if [ -f "$ROOT/$1" ]; then
    echo "PASS | $1 exists"
  else
    echo "FAIL | $1 missing"
    FAILURES=$((FAILURES + 1))
  fi
}

require_section() {
  local file="$1" pattern="$2" label="$3"
  if [ -f "$ROOT/$file" ] && grep -qiE "$pattern" "$ROOT/$file"; then
    echo "PASS | $file: $label"
  else
    echo "FAIL | $file: missing section: $label"
    FAILURES=$((FAILURES + 1))
  fi
}

require_file "docs/runbook.md"
require_section "docs/runbook.md" "^## .*fresh install" "fresh install"
require_section "docs/runbook.md" "^## .*upgrade" "upgrade"
require_section "docs/runbook.md" "^## .*(backup|restore)" "backup/restore"
require_section "docs/runbook.md" "^## .*(operations|health)" "operations/health checks"
require_section "docs/runbook.md" "^## .*troubleshooting" "troubleshooting"
require_section "docs/runbook.md" "Docker-on-/tmp" "Codespace Docker-on-/tmp recipe"
require_section "docs/runbook.md" "pnpm store" "pnpm store symlink troubleshooting"
require_section "docs/runbook.md" "isolated clone" "gate isolated-clone self-install note"

require_file "docs/handover-m8.md"
require_section "docs/handover-m8.md" "^## .*what worked" "what worked"
require_section "docs/handover-m8.md" "^## .*(what was missing|gaps|missing)" "what was missing/gaps"
require_section "docs/handover-m8.md" "^## .*fixes applied" "fixes applied"

require_file "docs/acceptance-report.md"
require_section "docs/acceptance-report.md" "^## .*product verdict" "product verdict"
require_section "docs/acceptance-report.md" "^## .*APOS verdict" "APOS verdict"
require_section "docs/acceptance-report.md" "^## .*evidence" "evidence"
require_section "docs/acceptance-report.md" "^## .*interventions" "interventions 1-9"
require_section "docs/acceptance-report.md" "^## .*open follow-ups" "open follow-ups"
require_section "docs/acceptance-report.md" "^## .*not evaluable" "not evaluable items"
require_section "docs/acceptance-report.md" "NOT EVALUABLE" "load bar not-evaluable record"

echo ""
if [ "$FAILURES" -gt 0 ]; then
  echo "FAIL: $FAILURES docs check(s) failed"
  exit 1
fi
echo "PASS: m8 docs present with required sections"
