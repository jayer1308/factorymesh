import { describe, expect, it } from "vitest";
import {
  ALLOWED_UOMS,
  BomDetailSchema,
  BomVersionSchema,
  ConvertUomSchema,
  CreateBomSchema,
  CreateItemSchema,
  CreatePartnerSchema,
  ItemSchema,
  PartnerSchema,
  UpdateBomSchema,
  UpdateItemSchema,
  UpdatePartnerSchema,
} from "./catalog.js";

const partner = {
  id: "00000000-0000-4000-8000-000000000001",
  tenantId: "10000000-0000-4000-8000-000000000001",
  type: "customer",
  name: "Cong ty A",
  code: "CUST-001",
  contactName: "Nguyen Van A",
  email: "a@example.local",
  phone: "0900000001",
  address: "Binh Duong",
  createdAt: "2026-12-04T00:00:00.000Z",
};

const item = {
  id: "00000000-0000-4000-8000-000000000002",
  tenantId: "10000000-0000-4000-8000-000000000001",
  code: "FM-01",
  name: "Bo dieu khien tuoi thong minh FM-01",
  baseUom: "cai",
  createdAt: "2026-12-04T00:00:00.000Z",
};

describe("catalog schemas", () => {
  it("accepts a valid partner and rejects a bad type", () => {
    expect(PartnerSchema.parse(partner).type).toBe("customer");
    expect(PartnerSchema.safeParse({ ...partner, type: "employee" }).success).toBe(false);
    expect(
      CreatePartnerSchema.safeParse({ type: "supplier", name: "NCC B", code: "SUP-001" }).success,
    ).toBe(true);
    expect(
      CreatePartnerSchema.safeParse({ type: "supplier", name: "", code: "SUP-001" }).success,
    ).toBe(false);
    expect(
      CreatePartnerSchema.safeParse({
        type: "supplier",
        name: "NCC B",
        code: "SUP-001",
        email: "not-an-email",
      }).success,
    ).toBe(false);
  });

  it("rejects an empty partner/item update", () => {
    expect(UpdatePartnerSchema.safeParse({}).success).toBe(false);
    expect(UpdatePartnerSchema.safeParse({ name: "New name" }).success).toBe(true);
    expect(UpdateItemSchema.safeParse({}).success).toBe(false);
  });

  it("accepts the seeded base UoM and rejects unknown ones", () => {
    expect(ALLOWED_UOMS).toContain("cai");
    expect(ItemSchema.parse(item).baseUom).toBe("cai");
    expect(ItemSchema.safeParse({ ...item, baseUom: "box" }).success).toBe(false);
    expect(
      CreateItemSchema.safeParse({ code: "FM-02", name: "Sensor", baseUom: "hop" }).success,
    ).toBe(true);
  });

  it("accepts a valid BOM version and rejects bad lines", () => {
    const version = {
      id: "00000000-0000-4000-8000-000000000003",
      bomId: "00000000-0000-4000-8000-000000000004",
      version: 1,
      createdAt: "2026-12-04T00:00:00.000Z",
      lines: [
        {
          id: "00000000-0000-4000-8000-000000000005",
          bomVersionId: "00000000-0000-4000-8000-000000000003",
          componentItemId: "00000000-0000-4000-8000-000000000006",
          qty: 2,
          uom: "cai",
        },
      ],
    };
    expect(BomVersionSchema.parse(version).lines).toHaveLength(1);
    expect(BomVersionSchema.safeParse({ ...version, version: 0 }).success).toBe(false);
    expect(
      BomVersionSchema.safeParse({ ...version, lines: [{ ...version.lines[0], qty: 0 }] }).success,
    ).toBe(false);
    expect(
      BomVersionSchema.safeParse({ ...version, lines: [{ ...version.lines[0], uom: "box" }] })
        .success,
    ).toBe(false);
    expect(
      BomDetailSchema.parse({
        ...item,
        id: version.bomId,
        itemId: item.id,
        version: 1,
        versionId: version.id,
        versionCreatedAt: version.createdAt,
        lines: version.lines,
      }).version,
    ).toBe(1);
  });

  it("rejects a BOM with no lines or a repeated component", () => {
    const line = { componentItemId: "00000000-0000-4000-8000-000000000006", qty: 1, uom: "cai" };
    expect(CreateBomSchema.safeParse({ itemId: item.id, lines: [] }).success).toBe(false);
    expect(CreateBomSchema.safeParse({ itemId: item.id, lines: [line, line] }).success).toBe(false);
    expect(CreateBomSchema.safeParse({ itemId: item.id, lines: [line] }).success).toBe(true);
    expect(UpdateBomSchema.safeParse({ lines: [line, line] }).success).toBe(false);
  });

  it("accepts a well-formed convert request body (the service still rejects it)", () => {
    expect(ConvertUomSchema.parse({ fromUom: "hop", toUom: "cai", qty: 2 }).qty).toBe(2);
    expect(ConvertUomSchema.safeParse({ fromUom: "box", toUom: "cai", qty: 2 }).success).toBe(
      false,
    );
    expect(ConvertUomSchema.safeParse({ fromUom: "hop", toUom: "cai", qty: 0 }).success).toBe(
      false,
    );
  });
});
