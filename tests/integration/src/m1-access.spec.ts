// M1 CHK-3 — invite / role change / revoke / session revoke + audit (AC-3).
//
// Uses the `invited@demo.local` demo user (no membership initially) so the
// seeded memberships are untouched: invite -> accept -> role change ->
// revoke. The session-revoke step uses sales-t1 (membership untouched —
// only sessions die, and the user can log in again afterwards).
import { beforeAll, describe, expect, it } from "vitest";
import { DEMO_USERS } from "@factorymesh/test-support";
import {
  asList,
  asObject,
  bearer,
  expectForbidden,
  expectStatus,
  PLATFORM_URL,
  request,
  T1,
} from "./helpers.js";
import { bffFetch, loginBff } from "./bff.js";

const TIMEOUT = 30_000;

describe("m1-access", () => {
  let ownerAuth: { Authorization: string };
  let adminAuth: { Authorization: string };
  let invitedAuth: { Authorization: string };
  let invitedMemberId: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    adminAuth = await bearer("admin");
    invitedAuth = await bearer("invited");
  }, TIMEOUT);

  it(
    "invite -> accept creates the membership",
    async () => {
      const invite = await request(PLATFORM_URL)
        .post(`/api/v1/tenants/${T1}/invites`)
        .set(ownerAuth)
        .send({ email: DEMO_USERS.invited.email, role: "sales" });
      expectStatus(invite, 201);
      const token = String(asObject(invite.body).token ?? asObject(invite.body).inviteToken ?? "");
      expect(token.length).toBeGreaterThan(0);

      const accepted = await request(PLATFORM_URL)
        .post(`/api/v1/invites/${token}/accept`)
        .set(invitedAuth)
        .send({});
      expect([200, 201]).toContain(accepted.status);

      const me = await request(PLATFORM_URL)
        .get(`/api/v1/tenants/${T1}/members/me`)
        .set(invitedAuth);
      expectStatus(me, 200);
      expect(asObject(me.body).role).toBe("sales");
      expect(String(asObject(me.body).userId)).toBe(DEMO_USERS.invited.keycloakUserId);

      const members = await request(PLATFORM_URL)
        .get(`/api/v1/tenants/${T1}/members`)
        .set(ownerAuth);
      expectStatus(members, 200);
      const member = asList(members.body).find(
        (m) => String(m.keycloakUserId) === DEMO_USERS.invited.keycloakUserId,
      );
      if (!member) throw new Error("invited member not found after accept");
      invitedMemberId = String(member.id);
    },
    TIMEOUT,
  );

  it(
    "role change takes effect on the next members/me call",
    async () => {
      const changed = await request(PLATFORM_URL)
        .patch(`/api/v1/tenants/${T1}/members/${invitedMemberId}`)
        .set(ownerAuth)
        .send({ role: "executive" });
      expectStatus(changed, 200);
      expect(asObject(changed.body).role).toBe("executive");

      const me = await request(PLATFORM_URL)
        .get(`/api/v1/tenants/${T1}/members/me`)
        .set(invitedAuth);
      expectStatus(me, 200);
      expect(asObject(me.body).role).toBe("executive");
    },
    TIMEOUT,
  );

  it(
    "revoke: the member gets 403 on the very next request",
    async () => {
      const revoked = await request(PLATFORM_URL)
        .delete(`/api/v1/tenants/${T1}/members/${invitedMemberId}`)
        .set(ownerAuth);
      expect([200, 204]).toContain(revoked.status);

      const me = await request(PLATFORM_URL)
        .get(`/api/v1/tenants/${T1}/members/me`)
        .set(invitedAuth);
      expectForbidden(me);

      const orgUnits = await request(PLATFORM_URL)
        .get(`/api/v1/tenants/${T1}/org-units`)
        .set(invitedAuth);
      expectForbidden(orgUnits);
    },
    TIMEOUT,
  );

  it(
    "session revoke kills the BFF session; the revocation is audited",
    async () => {
      const session = await loginBff(DEMO_USERS.salesT1.email, DEMO_USERS.salesT1.password);
      const meBefore = await bffFetch(session, "/api/auth/me");
      expect(meBefore.status).toBe(200);

      const revoked = await request(PLATFORM_URL)
        .post(`/api/v1/tenants/${T1}/sessions/${DEMO_USERS.salesT1.keycloakUserId}/revoke`)
        .set(ownerAuth)
        .send({ reason: "m1-access session revoke test" });
      expect([200, 201, 204]).toContain(revoked.status);

      const meAfter = await bffFetch(session, "/api/auth/me");
      expect(meAfter.status).toBe(401);

      // The user can log in again afterwards (membership untouched).
      const again = await loginBff(DEMO_USERS.salesT1.email, DEMO_USERS.salesT1.password);
      const meAgain = await bffFetch(again, "/api/auth/me");
      expect(meAgain.status).toBe(200);

      // Audit: a revoke entry with actor, tenant, action, resource, reason.
      const audit = await request(PLATFORM_URL).get(`/api/v1/tenants/${T1}/audit`).set(ownerAuth);
      expectStatus(audit, 200);
      const entries = asList(audit.body);
      expect(entries.length).toBeGreaterThan(0);
      const revokeEntry = entries.find(
        (e) => typeof e.action === "string" && /revok/i.test(e.action) && String(e.tenantId) === T1,
      );
      if (!revokeEntry) throw new Error("no revoke entry in the audit log");
      expect(String(revokeEntry.actorUserId)).toBe(DEMO_USERS.ownerT1.keycloakUserId);
      expect(typeof revokeEntry.reason === "string" && revokeEntry.reason.length > 0).toBe(true);
      expect(revokeEntry.resourceId).toBeDefined();
      expect(revokeEntry.occurredAt).toBeDefined();

      // Platform admin can read the audit of any tenant.
      const adminAudit = await request(PLATFORM_URL)
        .get(`/api/v1/tenants/${T1}/audit`)
        .set(adminAuth);
      expectStatus(adminAudit, 200);
    },
    TIMEOUT,
  );
});
