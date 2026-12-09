# EXEC-BUG-001 v1: solo-direct

The Tester adds a test that reproduces the bug and is red on the code as it is; it is locked. The Worker then fixes the code until that test and the rest are green

```json
{
  "id": "EXEC-BUG-001",
  "version": 1,
  "goalId": "GOAL-BUG-001",
  "goalVersion": 1,
  "mode": "solo-direct",
  "approach": "The Tester adds a test that reproduces the bug and is red on the code as it is; it is locked. The Worker then fixes the code until that test and the rest are green",
  "risks": [
    "The test passes for another reason than the bug, or the fix reaches past the bug"
  ],
  "baseCommit": "64bea21009b5579cf35244d901c779f836ef3854",
  "sourceSha256": "57b24a1eec044ad7bc38b7fe0ffd18e20dc88a38d10952397ee3454cbc77080f",
  "rationale": "A bug is one small change: one Tester commit with the test, one Worker commit with the fix",
  "sharedPaths": [],
  "stubPaths": [
    "services/inventory/drizzle/0006_m5.sql"
  ],
  "acceptanceMapping": [
    {
      "acceptanceId": "AC-1",
      "verification": "locked reproduction test: red on the base commit, green on the delivery"
    }
  ],
  "verificationStrategy": "the locked reproduction test, then the Goal check and the layers of the stage"
}
```
