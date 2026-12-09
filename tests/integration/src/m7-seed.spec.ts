// M7 AC-7 — seeded recall/warranty slice exists (GOAL-011).
//
// Read-only, presence-based assertions over the manufacturing API: the
// seeded recall case TH-000001 (lot LOT-SEED-TH, serials
// SEED-TH-001..003) and the seeded warranty record for SEED-TH-002 are
// visible after a fresh seed. No exact global counts are asserted, so
// the suite also tolerates running after the other M7 suites (which
// declare their own recalls on their own lots), though
// check-m7-integration.sh runs it first on the fresh stack. API-only,
// like m6-seed; the UI entry point is covered by check-ui-smoke.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer } from "./helpers.js";
import {
  getRecall,
  getWarranty,
  groupSerials,
  idOf,
  listRecalls,
  listWarranty,
  recallGroups,
  recallSerialCodes,
  recallSerialEntries,
  statusOf,
  type Auth,
} from "./m7-flow.js";

const TIMEOUT = 60_000;

describe("m7-seed", () => {
  let ownerAuth: Auth;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
  }, TIMEOUT);

  it(
    "seeded recall case TH-000001 lists exactly SEED-TH-001..003",
    async () => {
      const recalls = await listRecalls(ownerAuth);
      const seeded = recalls.find((r) => String(r.code) === "TH-000001");
      expect(seeded, "seeded recall TH-000001 not found").toBeDefined();

      const detail = await getRecall(ownerAuth, idOf(seeded as Record<string, unknown>));
      expect(String(detail.code)).toBe("TH-000001");
      expect(String(detail.lotCode)).toBe("LOT-SEED-TH");
      expect(String(detail.reason ?? "")).not.toBe("");
      expect(Number(detail.affectedCount)).toBe(3);
      expect([...recallSerialCodes(detail)].sort()).toEqual([
        "SEED-TH-001",
        "SEED-TH-002",
        "SEED-TH-003",
      ]);
      for (const entry of recallSerialEntries(detail)) {
        expect(String(entry.status)).toBe("affected");
        expect(String(entry.workOrderCode ?? "")).not.toBe("");
      }
      const grouped = recallGroups(detail).flatMap((group) => groupSerials(group));
      expect([...grouped].sort()).toEqual(["SEED-TH-001", "SEED-TH-002", "SEED-TH-003"]);
    },
    TIMEOUT,
  );

  it(
    "seeded warranty record for SEED-TH-002 is active with a 12-month term",
    async () => {
      const records = await listWarranty(ownerAuth);
      const seeded = records.find((r) => String(r.serial) === "SEED-TH-002");
      expect(seeded, "seeded warranty SEED-TH-002 not found").toBeDefined();

      const record = await getWarranty(ownerAuth, "SEED-TH-002");
      expect(String(record.serial)).toBe("SEED-TH-002");
      expect(statusOf(record)).toBe("active");
      expect(Number(record.termMonths)).toBe(12);
      expect(Date.parse(String(record.expiresAt))).toBeGreaterThan(
        Date.parse(String(record.deliveredAt)),
      );
    },
    TIMEOUT,
  );
});
