# GOAL-BUG-001 v1: Re-running the inventory migration chain on a lived-in database fails once a faulty_lot_quarantine stock movement exists

Status: executing

```json
{
  "id": "GOAL-BUG-001",
  "version": 1,
  "outcome": "Re-running the inventory migration chain on a lived-in database fails once a faulty_lot_quarantine stock movement exists",
  "source": {
    "path": "bug-report",
    "sha256": "57b24a1eec044ad7bc38b7fe0ffd18e20dc88a38d10952397ee3454cbc77080f",
    "capturedAt": "2026-12-09T14:33:14.466Z",
    "origin": "human"
  },
  "requirements": [
    {
      "id": "R-1",
      "sourceSpan": "bug report",
      "text": "Re-running the inventory migration chain on a lived-in database fails once a faulty_lot_quarantine stock movement exists",
      "disposition": "acceptance"
    }
  ],
  "scope": [
    "services/inventory/drizzle/0006_m5.sql"
  ],
  "exclusions": [],
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Re-running the inventory migration chain on a lived-in database fails once a faulty_lot_quarantine stock movement exists",
      "requirementIds": [
        "R-1"
      ],
      "examples": [],
      "boundaries": [],
      "prohibited": [],
      "checkIds": [
        "CHK-1"
      ],
      "given": "inventory DB migrated fresh, then a faulty_lot_quarantine movement row exists (any real recall, post-GOAL-011)",
      "when": "the full migration chain re-runs on service restart/redeploy",
      "then": "migration succeeds and unknown movement kinds are still refused on new writes"
    }
  ],
  "checks": [
    {
      "id": "CHK-1",
      "kind": "command",
      "command": "bash scripts/check-int9-migrate.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 600000,
      "env": {}
    }
  ],
  "dependencies": [],
  "priority": 1,
  "kind": "bugfix",
  "reproHint": "services/inventory/drizzle/0006_m5.sql"
}
```
