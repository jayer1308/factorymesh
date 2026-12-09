// Intervention 3 AC-2 — a BOM change creates a new version (GOAL-008).
//
// Unique finished item + components A/B, BOM v1 [A x1]. PATCH to
// [A x2, B x1] (quantity changed AND material added) must create
// version 2, version 1 must still read exactly as issued, the latest
// read must be v2, a sales PATCH must be refused 403 creating no v3,
// and the production audit must carry bom.created plus
// bom.version_created for this bomId with fromVersion 1, toVersion 2,
// the exact before/after lines and actorRole company_admin.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, expectStatus } from "./helpers.js";
import type { Auth } from "./m2-flow.js";
import { patchBom } from "./m4-flow.js";
import {
  auditDetails,
  auditEntriesFor,
  auditLines,
  bomLines,
  getBom,
  getBomVersion,
  listProductionAudit,
  patchBomRaw,
  setupFinishedWithTwoComponents,
  waitForAuditEntry,
} from "./int3-flow.js";

const TIMEOUT = 60_000;

describe("int3-bom-version", () => {
  let ownerAuth: Auth;
  let salesAuth: Auth;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    salesAuth = await bearer("salesT1");
  }, TIMEOUT);

  it(
    "PATCH creates v2, v1 reads exactly as issued, sales is refused, and the change is audited with before/after",
    async () => {
      const { finishedId, componentAId, componentBId, bomId } =
        await setupFinishedWithTwoComponents(ownerAuth, 1);

      const v1Before = await getBomVersion(ownerAuth, bomId, 1);
      expect(Number(v1Before.version)).toBe(1);
      expect(bomLines(v1Before)).toEqual([{ componentItemId: componentAId, qty: 1, uom: "cai" }]);

      // Change the quantity and add a material: version 2, never an
      // in-place edit of version 1.
      const edited = await patchBom(ownerAuth, bomId, [
        { componentItemId: componentAId, qty: 2 },
        { componentItemId: componentBId, qty: 1 },
      ]);
      expect(Number(edited.version)).toBe(2);

      const v1After = await getBomVersion(ownerAuth, bomId, 1);
      expect(v1After).toEqual(v1Before);
      expect(bomLines(v1After)).toEqual([{ componentItemId: componentAId, qty: 1, uom: "cai" }]);

      const latest = await getBom(ownerAuth, bomId);
      expect(Number(latest.version)).toBe(2);
      expect(bomLines(latest)).toEqual(
        [
          { componentItemId: componentAId, qty: 2, uom: "cai" },
          { componentItemId: componentBId, qty: 1, uom: "cai" },
        ].sort((a, b) => a.componentItemId.localeCompare(b.componentItemId)),
      );

      // Role gate: sales may not change a BOM, and the refusal creates
      // no version 3 (the latest version is still 2 afterwards).
      const refused = await patchBomRaw(salesAuth, bomId, [
        { componentItemId: componentAId, qty: 9 },
      ]);
      expectStatus(refused, 403);
      const latestAfterRefusal = await getBom(ownerAuth, bomId);
      expect(Number(latestAfterRefusal.version)).toBe(2);
      expect(bomLines(latestAfterRefusal)).toEqual(bomLines(latest));

      // Audit: exactly one version_created entry for this unique BOM,
      // naming who changed which lines; the create entry is there too.
      const changed = await waitForAuditEntry(ownerAuth, bomId, "bom.version_created");
      expect(String(changed.resourceType)).toBe("bom");
      expect(String(changed.resourceId)).toBe(bomId);
      expect(String(changed.actorRole)).toBe("company_admin");
      const details = auditDetails(changed);
      expect(String(details.itemId)).toBe(finishedId);
      expect(Number(details.fromVersion)).toBe(1);
      expect(Number(details.toVersion)).toBe(2);
      expect(auditLines(details, "before")).toEqual([
        { componentItemId: componentAId, qty: 1, uom: "cai" },
      ]);
      expect(auditLines(details, "after")).toEqual(bomLines(latest));

      const entries = await listProductionAudit(ownerAuth);
      expect(auditEntriesFor(entries, bomId, "bom.version_created")).toHaveLength(1);
      const created = auditEntriesFor(entries, bomId, "bom.created");
      expect(created).toHaveLength(1);
      const createdDetails = auditDetails(created[0]);
      expect(createdDetails.fromVersion).toBeNull();
      expect(createdDetails.before).toEqual([]);
    },
    TIMEOUT,
  );
});
