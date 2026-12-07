import { describe, expect, it } from "vitest";
import {
  CreateInspectionSchema,
  DecideInspectionSchema,
  DispositionInspectionSchema,
  InspectionSchema,
  QcDecidedEventPayloadSchema,
  QcDispositionedEventPayloadSchema,
  QcNotifyDispositionSchema,
  QcNotifyPurchasingSchema,
} from "./manufacturing.js";

const T1 = "10000000-0000-4000-8000-000000000001";
const RECEIPT = "00000000-0000-4000-8000-000000000601";
const LINE1 = "00000000-0000-4000-8000-000000000701";
const LINE2 = "00000000-0000-4000-8000-000000000702";
const INSPECTION = "00000000-0000-4000-8000-000000000801";
const NOW = "2026-12-07T06:00:00.000Z";

describe("manufacturing QC contracts", () => {
  it("accepts a create-inspection request", () => {
    const parsed = CreateInspectionSchema.parse({ receiptId: RECEIPT, inspectorId: "user-qc-1" });
    expect(parsed.receiptId).toBe(RECEIPT);
  });

  it("rejects a non-UUID receipt id", () => {
    expect(() =>
      CreateInspectionSchema.parse({ receiptId: "not-a-uuid", inspectorId: "user-qc-1" }),
    ).toThrow();
  });

  it("accepts a decide request with pass and fail lines", () => {
    const parsed = DecideInspectionSchema.parse({
      lines: [
        { receiptLineId: LINE1, result: "pass" },
        { receiptLineId: LINE2, result: "fail", reason: "sensor out of tolerance" },
      ],
      decidedBy: "user-qc-1",
    });
    expect(parsed.lines).toHaveLength(2);
    expect(parsed.lines[1]?.reason).toBe("sensor out of tolerance");
  });

  it("rejects a decide with a repeated receipt line or an empty list", () => {
    const line = { receiptLineId: LINE1, result: "pass" as const };
    expect(() => DecideInspectionSchema.parse({ lines: [line, line], decidedBy: "u" })).toThrow();
    expect(() => DecideInspectionSchema.parse({ lines: [], decidedBy: "u" })).toThrow();
    expect(() =>
      DecideInspectionSchema.parse({
        lines: [{ receiptLineId: LINE1, result: "maybe" }],
        decidedBy: "u",
      }),
    ).toThrow();
  });

  it("requires a reason on every disposition line", () => {
    const parsed = DispositionInspectionSchema.parse({
      lines: [{ receiptLineId: LINE2, disposition: "return", reason: "supplier fault" }],
      decidedBy: "user-qc-1",
    });
    expect(parsed.lines[0]?.disposition).toBe("return");
    expect(() =>
      DispositionInspectionSchema.parse({
        lines: [{ receiptLineId: LINE2, disposition: "scrap" }],
        decidedBy: "user-qc-1",
      }),
    ).toThrow();
  });

  it("accepts a full inspection response shape", () => {
    const parsed = InspectionSchema.parse({
      id: INSPECTION,
      tenantId: T1,
      receiptId: RECEIPT,
      inspectorId: "user-qc-1",
      status: "decided",
      decidedBy: "user-qc-1",
      decidedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
      lines: [
        {
          id: "00000000-0000-4000-8000-000000000901",
          inspectionId: INSPECTION,
          receiptLineId: LINE2,
          result: "fail",
          reason: "sensor out of tolerance",
          disposition: "return",
          dispositionReason: "supplier fault",
          dispositionDecidedBy: "user-qc-1",
          dispositionDecidedAt: NOW,
          decidedAt: NOW,
          createdAt: NOW,
        },
      ],
    });
    expect(parsed.lines[0]?.disposition).toBe("return");
  });

  it("builds the fixed Purchasing notification bodies", () => {
    const qc = QcNotifyPurchasingSchema.parse({
      tenantId: T1,
      decidedBy: "user-qc-1",
      lines: [{ receiptLineId: LINE1, result: "pass" }],
    });
    expect(qc.lines[0]?.result).toBe("pass");
    const disp = QcNotifyDispositionSchema.parse({
      tenantId: T1,
      decidedBy: "user-qc-1",
      lines: [{ receiptLineId: LINE2, disposition: "scrap", reason: "beyond repair" }],
    });
    expect(disp.lines[0]?.disposition).toBe("scrap");
  });

  it("accepts the QC outbox event payloads", () => {
    const decided = QcDecidedEventPayloadSchema.parse({
      tenantId: T1,
      inspectionId: INSPECTION,
      receiptId: RECEIPT,
      decidedBy: "user-qc-1",
      actorUserId: "user-qc-1",
      actorRole: "quality",
      lines: [{ receiptLineId: LINE1, result: "pass", reason: null }],
      occurredAt: NOW,
    });
    expect(decided.lines).toHaveLength(1);
    const dispositioned = QcDispositionedEventPayloadSchema.parse({
      tenantId: T1,
      inspectionId: INSPECTION,
      receiptId: RECEIPT,
      decidedBy: "user-qc-1",
      actorUserId: "user-qc-1",
      actorRole: "quality",
      lines: [{ receiptLineId: LINE2, disposition: "return", reason: "supplier fault" }],
      occurredAt: NOW,
    });
    expect(dispositioned.lines[0]?.disposition).toBe("return");
  });
});
