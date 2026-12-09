// M4 AC-2 — production planning from uncovered demand (GOAL-007).
//
// A unique finished item (zero finished stock) with a BOM v1 gets a
// confirmed order for 12 units: nothing can be reserved, so the full 12
// are uncovered. POST /production/plans with maxWorkOrderQty 5 must
// create work orders summing to 12, split 5/5/2, each pinned to BOM
// version 1 with v1 materials. Editing the BOM afterwards (v2) must not
// rewrite the planned work orders, re-planning must not duplicate them,
// and a sales token must be refused (403).
import { beforeAll, describe, expect, it } from "vitest";
import {
  asList,
  asObject,
  bearer,
  expectForbidden,
  expectStatus,
  MANUFACTURING_URL,
  ORDERS_URL,
  pollUntil,
  request,
  T1,
} from "./helpers.js";
import { confirmOrder, createOrderFromQuote, orderIdOf, type Auth } from "./m2-flow.js";
import {
  getWorkOrder,
  patchBom,
  resolveM4Catalog,
  setupFinishedWithComponent,
  woId,
  woMaterials,
  woQty,
  woStatus,
  type WorkOrder,
} from "./m4-flow.js";

const TIMEOUT = 60_000;
const SAGA_TIMEOUT = 120_000;

describe("m4-planning", () => {
  let ownerAuth: Auth;
  let salesAuth: Auth;
  let kho01Id: string;
  let kh01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    salesAuth = await bearer("salesT1");
    ({ kho01Id, kh01Id } = await resolveM4Catalog(ownerAuth));
  }, TIMEOUT);

  async function plan(auth: Auth): Promise<request.Response> {
    return request(MANUFACTURING_URL)
      .post(`/api/v1/tenants/${T1}/production/plans`)
      .set(auth)
      .send({ warehouseId: kho01Id, maxWorkOrderQty: 5 });
  }

  /** Created work orders for our finished item only (other demand is noise). */
  function createdFor(body: unknown, itemId: string): WorkOrder[] {
    const created = asObject(body).created;
    if (!Array.isArray(created)) {
      throw new Error(`plan response has no created array: ${JSON.stringify(body)?.slice(0, 300)}`);
    }
    return (created as WorkOrder[]).filter((wo) => String(wo.itemId) === itemId);
  }

  it(
    "plans uncovered demand into 5/5/2 work orders pinned to BOM v1; BOM edit and re-plan change nothing; sales is refused",
    async () => {
      const { finishedId, componentId, bomId } = await setupFinishedWithComponent(ownerAuth, 1);

      // Order 12 of an item with zero finished stock: fully uncovered.
      const { order } = await createOrderFromQuote(T1, salesAuth, kh01Id, [
        { itemId: finishedId, qty: 12, unitPrice: 1500000 },
      ]);
      const orderId = orderIdOf(order);
      await confirmOrder(T1, ownerAuth, orderId);

      // Wait for the saga to register the shortage (a production demand
      // for our item, as in m2-shortage) so planning sees settled demand.
      await pollUntil(
        `production demand for finished item ${finishedId} (order ${orderId})`,
        async () => {
          const res = await request(ORDERS_URL).get(`/api/v1/tenants/${T1}/demands`).set(ownerAuth);
          expectStatus(res, 200);
          return asList(res.body).some((d) => String(d.itemId ?? d.item_id ?? "") === finishedId);
        },
        SAGA_TIMEOUT,
      );

      // Role refusal: sales may not run production planning.
      expectForbidden(await plan(salesAuth));

      const planned = await plan(ownerAuth);
      expect([200, 201]).toContain(planned.status);
      const created = createdFor(planned.body, finishedId);
      const quantities = created.map((wo) => woQty(wo, "qtyPlanned")).sort((a, b) => b - a);
      expect(quantities).toEqual([5, 5, 2]);
      expect(quantities.reduce((sum, q) => sum + q, 0)).toBe(12);
      for (const wo of created) {
        expect(woQty(wo, "bomVersion")).toBe(1);
        expect(woStatus(wo)).toBe("planned");
        const materials = woMaterials(wo);
        expect(materials).toHaveLength(1);
        expect(String(materials[0].componentItemId)).toBe(componentId);
        expect(Number(materials[0].qtyPerUnit)).toBe(1);
        expect(Number(materials[0].qtyRequired)).toBe(woQty(wo, "qtyPlanned"));
      }

      // Edit the BOM to v2 (2 components per unit): planned work orders
      // stay pinned to v1 with their original materials.
      const edited = await patchBom(ownerAuth, bomId, [{ componentItemId: componentId, qty: 2 }]);
      expect(Number(edited.version ?? 2)).toBe(2);
      for (const wo of created) {
        const fetched = await getWorkOrder(ownerAuth, woId(wo));
        expect(woQty(fetched, "bomVersion")).toBe(1);
        const materials = woMaterials(fetched);
        expect(materials).toHaveLength(1);
        expect(Number(materials[0].qtyPerUnit)).toBe(1);
        expect(Number(materials[0].qtyRequired)).toBe(woQty(fetched, "qtyPlanned"));
      }

      // Re-planning creates no duplicates for the covered demand.
      const replanned = await plan(ownerAuth);
      expect([200, 201]).toContain(replanned.status);
      expect(createdFor(replanned.body, finishedId)).toEqual([]);
    },
    SAGA_TIMEOUT,
  );
});
