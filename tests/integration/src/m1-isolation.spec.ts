// M1 CHK-4 — tenant isolation on every access path (AC-4).
//
// Direct service API: a T1 member reading/writing T2 data gets 403.
// BFF proxy: the same attempts through the BFF (with a real session and
// the session tenant selected) also get 403, and a forged tenant in the
// request never creates access. Queue consumer: a forged BullMQ event
// (envelope tenant != payload tenant) is rejected — the target user's
// session survives and the job lands in BullMQ's failed set.
import { Queue } from "bullmq";
import { beforeAll, describe, expect, it } from "vitest";
import { queueForEventType } from "@factorymesh/contracts";
import { DEMO_USERS } from "@factorymesh/test-support";
import {
  bearer,
  expectForbidden,
  INVENTORY_URL,
  MANUFACTURING_URL,
  ORDERS_URL,
  PLATFORM_URL,
  REDIS_URL,
  request,
  T1,
  T2,
} from "./helpers.js";
import { bffFetch, bffSelectTenant, loginBff } from "./bff.js";

const TIMEOUT = 60_000;

describe("m1-isolation", () => {
  let ownerT1Auth: { Authorization: string };

  beforeAll(async () => {
    ownerT1Auth = await bearer("ownerT1");
  }, TIMEOUT);

  it(
    "direct service API: cross-tenant read and write are refused",
    async () => {
      // Platform org tree of T2 with a T1 token.
      const orgRead = await request(PLATFORM_URL)
        .get(`/api/v1/tenants/${T2}/org-units`)
        .set(ownerT1Auth);
      expectForbidden(orgRead);

      const orgWrite = await request(PLATFORM_URL)
        .post(`/api/v1/tenants/${T2}/org-units`)
        .set(ownerT1Auth)
        .send({ kind: "warehouse", parentId: null, name: "No", code: "KHO-X" });
      expectForbidden(orgWrite);

      // Orders partners of T2 with a T1 token.
      const partnerRead = await request(ORDERS_URL)
        .get(`/api/v1/tenants/${T2}/partners`)
        .set(ownerT1Auth);
      expectForbidden(partnerRead);

      const partnerWrite = await request(ORDERS_URL)
        .post(`/api/v1/tenants/${T2}/partners`)
        .set(ownerT1Auth)
        .send({ type: "customer", name: "No", code: "KH-X" });
      expectForbidden(partnerWrite);

      // Inventory items of T2 with a T1 token.
      const itemRead = await request(INVENTORY_URL)
        .get(`/api/v1/tenants/${T2}/items`)
        .set(ownerT1Auth);
      expectForbidden(itemRead);

      // Manufacturing BOMs of T2 with a T1 token.
      const bomRead = await request(MANUFACTURING_URL)
        .get(`/api/v1/tenants/${T2}/boms`)
        .set(ownerT1Auth);
      expectForbidden(bomRead);
    },
    TIMEOUT,
  );

  it(
    "BFF proxy: cross-tenant read/write refused; a forged tenant never grants access",
    async () => {
      const session = await loginBff(DEMO_USERS.ownerT1.email, DEMO_USERS.ownerT1.password);
      const selected = await bffSelectTenant(session, T1);
      expect([200, 201, 204]).toContain(selected.status);

      // Own tenant through the BFF works.
      const own = await bffFetch(session, `/api/v1/tenants/${T1}/org-units?kind=warehouse`);
      expect(own.status).toBe(200);

      // Other tenant through the BFF is refused (path tenant != session tenant).
      const other = await bffFetch(session, `/api/v1/tenants/${T2}/org-units`);
      expect(other.status).toBe(403);

      const otherWrite = await bffFetch(session, `/api/v1/tenants/${T2}/partners`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        },
        body: JSON.stringify({ type: "customer", name: "No", code: "KH-X" }),
      });
      expect(otherWrite.status).toBe(403);

      // Selecting the other tenant as a non-member must also fail.
      const selectOther = await bffSelectTenant(session, T2);
      expect([400, 403]).toContain(selectOther.status);
    },
    TIMEOUT,
  );

  it(
    "queue consumer: a forged event is rejected, the session survives",
    async () => {
      const session = await loginBff(DEMO_USERS.salesT1.email, DEMO_USERS.salesT1.password);
      const meBefore = await bffFetch(session, "/api/auth/me");
      expect(meBefore.status).toBe(200);

      // Forged event: envelope says T1, payload says T2 (mismatched tenant).
      // Inject it on the queue this event type is actually delivered on
      // (queueForEventType): since the round-4 per-service routing the
      // BFF listens on its own queue, and the old shared queue has no
      // consumer — a job injected there is never seen by anyone, so
      // `failed` would stay false and the test would fail without the
      // rejection ever being exercised.
      const eventId = `forged-${Date.now().toString(36)}`;
      const redisUrl = new URL(REDIS_URL);
      const queue = new Queue(queueForEventType("platform.member.revoked"), {
        connection: {
          host: redisUrl.hostname,
          port: Number(redisUrl.port || 6379),
        },
      });
      try {
        await queue.add("platform.member.revoked", {
          eventId,
          tenantId: T1,
          aggregateId: DEMO_USERS.salesT1.keycloakUserId,
          aggregateVersion: 1,
          eventVersion: 1,
          occurredAt: new Date().toISOString(),
          payload: {
            tenantId: T2,
            userId: DEMO_USERS.salesT1.keycloakUserId,
            revokedBy: DEMO_USERS.ownerT1.keycloakUserId,
            reason: "forged event test",
            occurredAt: new Date().toISOString(),
          },
        });

        // Give the BFF consumer time to pick the job up and reject it.
        const deadline = Date.now() + 20_000;
        let failed = false;
        while (Date.now() < deadline) {
          const failedJobs = await queue.getFailed();
          if (failedJobs.some((job) => String(job.data?.eventId ?? job.id) === eventId)) {
            failed = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        expect(failed).toBe(true);
      } finally {
        await queue.close();
      }

      // The target user's session survived the forged event.
      const meAfter = await bffFetch(session, "/api/auth/me");
      expect(meAfter.status).toBe(200);
    },
    TIMEOUT,
  );
});
