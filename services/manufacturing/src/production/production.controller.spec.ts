import { HttpException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { ProductionController } from "./production.controller";
import type { ProductionService } from "./production.service";

const T1 = "10000000-0000-4000-8000-000000000001";

function controller() {
  const service = {
    createMachine: vi.fn(async () => ({ id: "m" })),
    listMachines: vi.fn(async () => []),
    planProduction: vi.fn(async () => ({ created: [], skipped: [] })),
  };
  return {
    service,
    ctrl: new ProductionController(service as unknown as ProductionService),
  };
}

const req = (role: string) => ({
  membership: { userId: "u1", tenantId: T1, role },
  userId: "u1",
});

describe("ProductionController roles (M4)", () => {
  it("allows production and company_admin writes, refuses other roles", async () => {
    const { ctrl, service } = controller();
    await ctrl.createMachine(T1, { code: "M-1", name: "Line" }, req("production"));
    await ctrl.createMachine(T1, { code: "M-2", name: "Line" }, req("company_admin"));
    expect(service.createMachine).toHaveBeenCalledTimes(2);
    for (const role of ["sales", "warehouse", "quality", "purchasing"]) {
      try {
        ctrl.createMachine(T1, { code: "M-3", name: "Line" }, req(role));
        throw new Error("expected ROLE_FORBIDDEN");
      } catch (err) {
        expect(err).toBeInstanceOf(HttpException);
        expect((err as HttpException).getStatus()).toBe(403);
        expect(((err as HttpException).getResponse() as { code: string }).code).toBe(
          "ROLE_FORBIDDEN",
        );
      }
    }
  });

  it("reads are open to any member and bearer is forwarded on planning", async () => {
    const { ctrl, service } = controller();
    await ctrl.listMachines(T1);
    await ctrl.planProduction(T1, { warehouseId: "w" }, req("production"), "Bearer tok-1");
    expect(service.planProduction).toHaveBeenCalledWith(
      T1,
      { warehouseId: "w" },
      { userId: "u1", role: "production" },
      "tok-1",
    );
  });
});
