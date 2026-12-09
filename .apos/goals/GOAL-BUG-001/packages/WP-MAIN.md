# WP-MAIN v1: Re-running the inventory migration chain on a lived-in database fails once a faulty_lot_quarantine stock movement exists

```json
{
  "id": "WP-MAIN",
  "goalId": "GOAL-BUG-001",
  "goalVersion": 1,
  "version": 1,
  "owner": "lead",
  "outcome": "Re-running the inventory migration chain on a lived-in database fails once a faulty_lot_quarantine stock movement exists",
  "scope": [
    "services/inventory/drizzle/0006_m5.sql"
  ],
  "exclusions": [],
  "dependencies": [],
  "interfaces": [
    "EXEC-BUG-001@v1"
  ],
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Re-running the inventory migration chain on a lived-in database fails once a faulty_lot_quarantine stock movement exists",
      "goalAcceptanceId": "AC-1",
      "checkIds": [
        "CHK-1"
      ]
    }
  ],
  "integration": "Solo: the package is the whole Goal",
  "stubPaths": [
    "services/inventory/drizzle/0006_m5.sql"
  ]
}
```
