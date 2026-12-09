import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import type { SerialPlacement, WarrantyClient } from "./warranty-client";
import { WarrantyService, addMonthsClamped, type WarrantyActor } from "./warranty.service";

const T1 = "10000000-0000-4000-8000-000000000001";
const ITEM = "00000000-0000-4000-8000-000000000101";
const ORDER = "00000000-0000-4000-8000-000000000501";
const SHIPMENT = "00000000-0000-4000-8000-000000000601";
const CUSTOMER = "00000000-0000-4000-8000-000000000701";
const PART_ITEM = "00000000-0000-4000-8000-000000000201";
const LOT = "00000000-0000-4000-8000-000000000301";
const ACTOR: WarrantyActor = { userId: "user-wh-1", role: "warehouse" };
const ADMIN: WarrantyActor = { userId: "user-admin-1", role: "company_admin" };
const TECH: WarrantyActor = { userId: "user-tech-1", role: "production" };

type Row = Record<string, unknown>;

/** In-memory store answering the exact SQL shapes the service issues. */
function fakePool() {
  const tables: Record<string, Row[]> = {
    serials: [],
    warranty_records: [],
    warranty_claims: [],
    warranty_claim_parts: [],
    production_audit_log: [],
    outbox: [],
  };
  const query = async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, " ").trim();
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(normalized)) return { rows: [], rowCount: 0 };

    const insert = normalized.match(/^INSERT INTO (\w+) \(([^)]+)\) VALUES/);
    if (insert) {
      const table = insert[1] as string;
      const columns = (insert[2] as string).split(",").map((c) => c.trim());
      const row: Row = {};
      columns.forEach((col, i) => {
        row[col] =
          col === "details" || col === "payload"
            ? typeof params[i] === "string"
              ? (JSON.parse(params[i] as string) as unknown)
              : params[i]
            : (params[i] ?? null);
      });
      if (table === "warranty_records") {
        const clash = tables[table]?.some(
          (r) => r["tenant_id"] === row["tenant_id"] && r["serial"] === row["serial"],
        );
        if (clash && normalized.includes("DO NOTHING")) return { rows: [], rowCount: 0 };
        if (clash) {
          const err = new Error("duplicate key") as Error & { code: string };
          err.code = "23505";
          throw err;
        }
      }
      tables[table]?.push(row);
      return { rows: [row], rowCount: 1 };
    }

    const update = normalized.match(/^UPDATE (\w+) SET (.+) WHERE tenant_id = \$1 AND id = \$2/);
    if (update) {
      const table = update[1] as string;
      const row = tables[table]?.find((r) => r["tenant_id"] === params[0] && r["id"] === params[1]);
      if (row) {
        for (const assignment of (update[2] as string).split(", ")) {
          const m = assignment.match(/^(\w+) = \$(\d+)$/);
          if (m) row[m[1] as string] = params[Number(m[2]) - 1] ?? null;
        }
      }
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }

    const select = normalized.match(/^SELECT \* FROM (\w+) WHERE tenant_id = \$1(.*)$/);
    if (select) {
      const table = select[1] as string;
      const rest = select[2] as string;
      let rows = (tables[table] ?? []).filter((r) => r["tenant_id"] === params[0]);
      if (rest.includes("AND serial = ANY($2)")) {
        const wanted = new Set(params[1] as string[]);
        rows = rows.filter((r) => wanted.has(r["serial"] as string));
      } else if (rest.includes("AND serial = $2")) {
        rows = rows.filter((r) => r["serial"] === params[1]);
      } else if (rest.includes("AND id = $2")) {
        rows = rows.filter((r) => r["id"] === params[1]);
      }
      return { rows: [...rows], rowCount: rows.length };
    }

    throw new Error(`fake pool: unhandled SQL: ${normalized}`);
  };

  const pool = {
    query,
    connect: async () => ({ query, release: () => undefined }),
  } as unknown as Pool;
  return { pool, tables };
}

function placement(serial: string, deliveredAt?: string): SerialPlacement {
  return {
    serial,
    orderId: ORDER,
    orderCode: "SO-1",
    customerId: CUSTOMER,
    customerName: "Customer One",
    shipmentId: SHIPMENT,
    shipmentCode: "SH-1",
    shipmentStatus: deliveredAt ? "delivered" : "in_transit",
    deliveredAt,
    itemId: ITEM,
    active: true,
  };
}

function setup(placements: SerialPlacement[] = []) {
  const { pool, tables } = fakePool();
  const client: WarrantyClient = {
    async serialPlacements(_tenantId, serials, token) {
      expect(token).toBe("user-token");
      return placements.filter((p) => serials.includes(p.serial));
    },
  };
  const service = new WarrantyService(pool, client);
  const seedSerial = (serial: string) =>
    tables["serials"]?.push({
      id: `serial-${serial}`,
      tenant_id: T1,
      serial,
      item_id: ITEM,
      work_order_id: "wo-1",
    });
  return { service, tables, seedSerial };
}

describe("addMonthsClamped", () => {
  it("adds calendar months in UTC and clamps the day", () => {
    expect(addMonthsClamped("2026-01-31T10:00:00.000Z", 1)).toBe("2026-02-28T10:00:00.000Z");
    expect(addMonthsClamped("2024-01-31T00:00:00.000Z", 1)).toBe("2024-02-29T00:00:00.000Z");
    expect(addMonthsClamped("2026-01-15T00:00:00.000Z", 12)).toBe("2027-01-15T00:00:00.000Z");
    expect(addMonthsClamped("2026-12-15T00:00:00.000Z", 2)).toBe("2027-02-15T00:00:00.000Z");
  });
});

describe("WarrantyService (M7 warranty by serial)", () => {
  it("register-batch is idempotent, skips unknown serials, never touches existing", async () => {
    const { service, tables, seedSerial } = setup();
    seedSerial("SN-1");
    seedSerial("SN-2");
    const first = await service.registerBatch(
      T1,
      {
        serials: ["SN-1", "SN-2", "SN-UNKNOWN"],
        deliveredAt: "2026-01-15T08:00:00.000Z",
        termMonths: 12,
        orderId: ORDER,
        shipmentId: SHIPMENT,
        customerId: CUSTOMER,
      },
      ACTOR,
    );
    expect(first).toEqual({ registered: 2, skipped: 1 });

    // Replay with a different POD time: existing records untouched.
    const replay = await service.registerBatch(
      T1,
      { serials: ["SN-1", "SN-2"], deliveredAt: "2026-06-01T08:00:00.000Z", termMonths: 24 },
      ACTOR,
    );
    expect(replay).toEqual({ registered: 0, skipped: 2 });
    expect(tables["warranty_records"]).toHaveLength(2);

    const record = await service.get(T1, "SN-1", ACTOR, "");
    expect(record).toMatchObject({
      serial: "SN-1",
      itemId: ITEM,
      orderId: ORDER,
      shipmentId: SHIPMENT,
      customerId: CUSTOMER,
      deliveredAt: "2026-01-15T08:00:00.000Z",
      termMonths: 12,
      expiresAt: "2027-01-15T08:00:00.000Z",
      status: "active",
      claims: [],
    });
    // One audit entry for the batch that inserted; none for the replay.
    expect(
      tables["production_audit_log"]?.filter((r) => r["action"] === "warranty.registered"),
    ).toHaveLength(1);
    expect(tables["outbox"]?.map((r) => r["event_type"])).toEqual([
      "manufacturing.warranty.registered",
    ]);
  });

  it("register one uses placement POD time, returns existing, 404s unknown serial", async () => {
    const { service, seedSerial } = setup([placement("SN-1", "2026-02-01T09:00:00.000Z")]);
    seedSerial("SN-1");
    const record = await service.register(T1, { serial: "SN-1" }, ACTOR, "user-token");
    expect(record.deliveredAt).toBe("2026-02-01T09:00:00.000Z");
    expect(record.expiresAt).toBe("2027-02-01T09:00:00.000Z");
    expect(record.orderId).toBe(ORDER);
    const again = await service.register(
      T1,
      { serial: "SN-1", deliveredAt: "2026-03-01T09:00:00.000Z", termMonths: 6 },
      ACTOR,
      "user-token",
    );
    expect(again.id).toBe(record.id);
    expect(again.deliveredAt).toBe("2026-02-01T09:00:00.000Z");
    await expect(
      service.register(T1, { serial: "SN-NOPE" }, ACTOR, "user-token"),
    ).rejects.toMatchObject({ response: { code: "SERIAL_NOT_FOUND" }, status: 404 });
  });

  it("lazy-materializes from a delivered placement; undelivered/no-token is 404", async () => {
    const { service, tables, seedSerial } = setup([
      placement("SN-1", "2026-02-01T09:00:00.000Z"),
      placement("SN-2"),
    ]);
    seedSerial("SN-1");
    seedSerial("SN-2");
    const record = await service.get(T1, "SN-1", ACTOR, "user-token");
    expect(record).toMatchObject({
      serial: "SN-1",
      deliveredAt: "2026-02-01T09:00:00.000Z",
      termMonths: 12,
      expiresAt: "2027-02-01T09:00:00.000Z",
      orderId: ORDER,
      customerId: CUSTOMER,
    });
    expect(tables["warranty_records"]).toHaveLength(1);
    // Second read hits the stored record (no token needed anymore).
    expect((await service.get(T1, "SN-1", ACTOR, "")).id).toBe(record.id);
    await expect(service.get(T1, "SN-2", ACTOR, "user-token")).rejects.toMatchObject({
      response: { code: "WARRANTY_NOT_FOUND" },
      status: 404,
    });
    await expect(service.get(T1, "SN-3", ACTOR, "")).rejects.toMatchObject({
      response: { code: "WARRANTY_NOT_FOUND" },
      status: 404,
    });
  });

  it("refuses expired and voided claims with reasons; eligibility computed on list", async () => {
    const { service, seedSerial } = setup();
    seedSerial("SN-OLD");
    seedSerial("SN-VOID");
    await service.registerBatch(
      T1,
      { serials: ["SN-OLD", "SN-VOID"], deliveredAt: "2024-01-15T08:00:00.000Z", termMonths: 12 },
      ACTOR,
    );
    await expect(
      service.createClaim(
        T1,
        "SN-OLD",
        { issue: "sensor dead", claimedAt: "2025-01-16T08:00:00.000Z" },
        ACTOR,
        "",
      ),
    ).rejects.toMatchObject({ response: { code: "WARRANTY_EXPIRED" }, status: 409 });
    // Claimed exactly at expiry is still in term.
    const inTerm = await service.createClaim(
      T1,
      "SN-OLD",
      { issue: "sensor dead", claimedAt: "2025-01-15T08:00:00.000Z" },
      ACTOR,
      "",
    );
    expect(inTerm.status).toBe("open");

    const voided = await service.void(T1, "SN-VOID", { reason: "misuse" }, ADMIN);
    expect(voided.status).toBe("voided");
    expect(voided.eligible).toBe(false);
    expect(voided.eligibilityReason).toContain("misuse");
    expect((await service.void(T1, "SN-VOID", { reason: "again" }, ADMIN)).status).toBe("voided");
    await expect(
      service.createClaim(T1, "SN-VOID", { issue: "broken" }, ACTOR, ""),
    ).rejects.toMatchObject({ response: { code: "WARRANTY_VOIDED" }, status: 409 });

    const listed = await service.list(T1);
    const old = listed.find((r) => r.serial === "SN-OLD");
    expect(old?.eligible).toBe(false);
    expect(old?.eligibilityReason).toContain("expired");
    expect(old?.claims).toHaveLength(1);
  });

  it("repair resolution records parts history in order and is repeat-safe", async () => {
    const { service, tables, seedSerial } = setup();
    seedSerial("SN-1");
    await service.registerBatch(
      T1,
      { serials: ["SN-1"], deliveredAt: "2026-01-15T08:00:00.000Z", termMonths: 12 },
      ACTOR,
    );
    const claim = await service.createClaim(
      T1,
      "SN-1",
      { issue: "pump noisy", claimedAt: "2026-06-01T08:00:00.000Z" },
      ACTOR,
      "",
    );
    const resolved = await service.resolveClaim(
      T1,
      claim.id,
      {
        outcome: "repair",
        note: "swapped sensor + seal",
        parts: [
          { itemId: PART_ITEM, itemCode: "SENSOR-01", lotId: LOT, lotCode: "LOT-9", qty: 1 },
          { itemId: ITEM, qty: 2 },
        ],
      },
      TECH,
    );
    expect(resolved.status).toBe("repaired");
    expect(resolved.outcome).toBe("repair");
    expect(resolved.resolutionNote).toBe("swapped sensor + seal");
    expect(resolved.parts).toHaveLength(2);
    expect(resolved.parts[0]).toMatchObject({
      itemId: PART_ITEM,
      itemCode: "SENSOR-01",
      lotId: LOT,
      lotCode: "LOT-9",
      qty: 1,
      recordedBy: "user-tech-1",
    });
    expect(resolved.parts[1]?.qty).toBe(2);

    // Repeat same outcome returns the claim, no duplicate parts.
    const repeat = await service.resolveClaim(T1, claim.id, { outcome: "repair" }, TECH);
    expect(repeat.status).toBe("repaired");
    expect(repeat.parts).toHaveLength(2);
    expect(tables["warranty_claim_parts"]).toHaveLength(2);
    // A different outcome on a resolved claim is refused.
    await expect(
      service.resolveClaim(T1, claim.id, { outcome: "replace", replacementSerial: "SN-2" }, TECH),
    ).rejects.toMatchObject({ response: { code: "CLAIM_NOT_OPEN" }, status: 409 });

    const record = await service.get(T1, "SN-1", ACTOR, "");
    expect(record.claims[0]?.parts).toHaveLength(2);
    expect(tables["outbox"]?.map((r) => r["event_type"])).toContain(
      "manufacturing.warranty.claim_resolved",
    );
    expect(
      tables["production_audit_log"]?.filter((r) => r["action"] === "warranty.claim_created"),
    ).toHaveLength(1);
  });

  it("replace links old -> new, replacement inherits remaining term", async () => {
    const { service, seedSerial } = setup();
    seedSerial("SN-1");
    seedSerial("SN-2");
    seedSerial("SN-3");
    await service.registerBatch(
      T1,
      {
        serials: ["SN-1"],
        deliveredAt: "2026-01-15T08:00:00.000Z",
        termMonths: 12,
        orderId: ORDER,
        shipmentId: SHIPMENT,
        customerId: CUSTOMER,
      },
      ACTOR,
    );
    // SN-3 already has its own warranty: cannot serve as replacement.
    await service.registerBatch(
      T1,
      { serials: ["SN-3"], deliveredAt: "2026-01-15T08:00:00.000Z" },
      ACTOR,
    );
    const claim = await service.createClaim(
      T1,
      "SN-1",
      { issue: "controller dead", claimedAt: "2026-06-01T08:00:00.000Z" },
      ACTOR,
      "",
    );
    await expect(
      service.resolveClaim(T1, claim.id, { outcome: "replace" }, TECH),
    ).rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" }, status: 400 });
    await expect(
      service.resolveClaim(
        T1,
        claim.id,
        { outcome: "replace", replacementSerial: "SN-UNKNOWN" },
        TECH,
      ),
    ).rejects.toMatchObject({ response: { code: "SERIAL_NOT_FOUND" }, status: 404 });
    await expect(
      service.resolveClaim(T1, claim.id, { outcome: "replace", replacementSerial: "SN-3" }, TECH),
    ).rejects.toMatchObject({ response: { code: "REPLACEMENT_HAS_WARRANTY" }, status: 409 });

    const resolved = await service.resolveClaim(
      T1,
      claim.id,
      {
        outcome: "replace",
        replacementSerial: "SN-2",
        note: "swapped unit",
        parts: [{ itemId: PART_ITEM, qty: 1 }],
      },
      TECH,
    );
    expect(resolved.status).toBe("replaced");
    expect(resolved.replacementSerial).toBe("SN-2");
    expect(resolved.parts).toHaveLength(1);

    const old = await service.get(T1, "SN-1", ACTOR, "");
    expect(old.status).toBe("replaced");
    expect(old.replacedBySerial).toBe("SN-2");
    expect(old.eligible).toBe(false);
    expect(old.eligibilityReason).toContain("SN-2");

    const replacement = await service.get(T1, "SN-2", ACTOR, "");
    expect(replacement.status).toBe("active");
    expect(replacement.replacesSerial).toBe("SN-1");
    // Remaining term: same expiry as the original, not a fresh 12 months.
    expect(replacement.expiresAt).toBe("2027-01-15T08:00:00.000Z");
    expect(replacement.termMonths).toBe(12);
    expect(replacement.deliveredAt).not.toBe("2026-01-15T08:00:00.000Z");
    expect(replacement.orderId).toBe(ORDER);
    expect(replacement.customerId).toBe(CUSTOMER);

    // Claims now belong on the replacement serial.
    await expect(
      service.createClaim(T1, "SN-1", { issue: "still dead" }, ACTOR, ""),
    ).rejects.toMatchObject({ response: { code: "WARRANTY_REPLACED" }, status: 409 });
    await expect(service.void(T1, "SN-1", { reason: "x" }, ADMIN)).rejects.toMatchObject({
      response: { code: "WARRANTY_REPLACED" },
      status: 409,
    });
    // Repeat replace returns the resolved claim.
    const repeat = await service.resolveClaim(T1, claim.id, { outcome: "replace" }, TECH);
    expect(repeat.status).toBe("replaced");
    expect(repeat.replacementSerial).toBe("SN-2");
  });
});
