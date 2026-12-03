import { describe, expect, it, vi } from "vitest";
import { PlatformApiError } from "./errors";
import { PlatformService } from "./platform.service";

const T1 = "10000000-0000-4000-8000-000000000001";
const ADMIN = "00000000-0000-4000-8000-000000000002";
const SALES = "00000000-0000-4000-8000-000000000003";
const MEMBER_ID = "20000000-0000-4000-8000-000000000001";

interface QueryCall {
  text: string;
  params: unknown[];
}

function actorRow(userId: string, role: string, status = "active"): Record<string, unknown> {
  return { id: "m-1", tenant_id: T1, role, status, keycloak_user_id: userId };
}

function memberRow(status = "active"): Record<string, unknown> {
  return {
    id: MEMBER_ID,
    tenant_id: T1,
    keycloak_user_id: SALES,
    role: "sales",
    status,
    created_at: new Date("2026-12-04T00:00:00.000Z"),
    updated_at: new Date("2026-12-04T00:00:00.000Z"),
  };
}

/**
 * Stub pool/client pair. `poolQuery` answers pool-level SELECTs (actor
 * resolution); `clientQuery` answers in-transaction queries. Every call
 * is recorded so tests can prove the outbox insert happened on the SAME
 * client (same transaction) as the state change.
 */
function makeStub(
  poolQuery: (text: string, params: unknown[]) => unknown[],
  clientQuery: (text: string, params: unknown[]) => unknown[],
) {
  const poolCalls: QueryCall[] = [];
  const clientCalls: QueryCall[] = [];
  const client = {
    query: vi.fn((text: string, params: unknown[] = []) => {
      clientCalls.push({ text, params });
      if (/^(BEGIN|COMMIT|ROLLBACK)/.test(text)) {
        return Promise.resolve({ rows: [] });
      }
      return Promise.resolve({ rows: clientQuery(text, params) });
    }),
    release: vi.fn(),
  };
  const pool = {
    query: vi.fn((text: string, params: unknown[] = []) => {
      poolCalls.push({ text, params });
      return Promise.resolve({ rows: poolQuery(text, params) });
    }),
    connect: vi.fn(() => Promise.resolve(client)),
    end: vi.fn(() => Promise.resolve()),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const service = new PlatformService(pool as any);
  return { service, pool, client, poolCalls, clientCalls };
}

function outboxInserts(calls: QueryCall[]): QueryCall[] {
  return calls.filter((c) => c.text.includes("INSERT INTO outbox"));
}

function auditInserts(calls: QueryCall[]): QueryCall[] {
  return calls.filter((c) => c.text.includes("INSERT INTO audit_log"));
}

describe("PlatformService (stubbed pool)", () => {
  it("revoke writes the outbox row in the SAME transaction as the revoke", async () => {
    const { service, pool, clientCalls } = makeStub(
      (text) => (text.includes("FROM memberships") ? [actorRow(ADMIN, "company_admin")] : []),
      (text) => {
        if (text.includes("FROM memberships") && text.includes("FOR UPDATE")) {
          return [memberRow("active")];
        }
        if (text.startsWith("UPDATE memberships")) {
          return [memberRow("revoked")];
        }
        return [];
      },
    );

    const revoked = await service.revokeMember(ADMIN, T1, MEMBER_ID, { reason: "offboarded" });

    expect(revoked.status).toBe("revoked");
    // One client, one transaction: BEGIN ... COMMIT, everything on it.
    expect(pool.connect).toHaveBeenCalledTimes(1);
    const texts = clientCalls.map((c) => c.text);
    expect(texts[0]).toBe("BEGIN");
    expect(texts[texts.length - 1]).toBe("COMMIT");
    expect(texts.some((t) => t.includes("UPDATE memberships"))).toBe(true);
    // Audit + outbox inserts happened on that same client, before COMMIT.
    const audits = auditInserts(clientCalls);
    expect(audits).toHaveLength(1);
    expect(audits[0].params[3]).toBe("member.revoked");
    const outbox = outboxInserts(clientCalls);
    expect(outbox).toHaveLength(1);
    expect(outbox[0].params[3]).toBe("platform.member.revoked");
    const envelope = JSON.parse(outbox[0].params[4] as string) as {
      tenantId: string;
      eventVersion: number;
      payload: { tenantId: string; userId: string; reason: string };
    };
    expect(envelope.tenantId).toBe(T1);
    expect(envelope.eventVersion).toBe(1);
    expect(envelope.payload.tenantId).toBe(T1);
    expect(envelope.payload.userId).toBe(SALES);
    expect(envelope.payload.reason).toBe("offboarded");
    // The outbox insert precedes COMMIT (same transaction).
    expect(clientCalls.indexOf(outbox[0])).toBeLessThan(texts.length - 1);
    await service.onModuleDestroy();
  });

  it("role change writes a platform.member.role_changed outbox row in the same transaction", async () => {
    const { service, clientCalls } = makeStub(
      (text) => (text.includes("FROM memberships") ? [actorRow(ADMIN, "company_admin")] : []),
      (text) => {
        if (text.includes("FROM memberships") && text.includes("FOR UPDATE")) {
          return [memberRow("active")];
        }
        if (text.startsWith("UPDATE memberships")) {
          return [{ ...memberRow("active"), role: "warehouse" }];
        }
        return [];
      },
    );

    const changed = await service.changeMemberRole(ADMIN, T1, MEMBER_ID, "warehouse");

    expect(changed.role).toBe("warehouse");
    const outbox = outboxInserts(clientCalls);
    expect(outbox).toHaveLength(1);
    expect(outbox[0].params[3]).toBe("platform.member.role_changed");
    const envelope = JSON.parse(outbox[0].params[4] as string) as {
      payload: { role: string };
    };
    expect(envelope.payload.role).toBe("warehouse");
    expect(auditInserts(clientCalls)).toHaveLength(1);
    await service.onModuleDestroy();
  });

  it("a sales member cannot revoke another member (ROLE_FORBIDDEN, no transaction started)", async () => {
    const { service, pool } = makeStub(
      (text) => (text.includes("FROM memberships") ? [actorRow(SALES, "sales")] : []),
      () => [],
    );

    await expect(service.revokeMember(SALES, T1, MEMBER_ID)).rejects.toMatchObject({
      code: "ROLE_FORBIDDEN",
    });
    expect(pool.connect).not.toHaveBeenCalled();
    await service.onModuleDestroy();
  });

  it("a non-member cannot list org units (NOT_MEMBER)", async () => {
    const { service } = makeStub(
      () => [],
      () => [],
    );
    await expect(service.listOrgUnits("stranger", T1)).rejects.toMatchObject({
      code: "NOT_MEMBER",
    });
    await service.onModuleDestroy();
  });

  it("accepting an expired invite fails with INVITE_EXPIRED", async () => {
    const { service } = makeStub(
      () => [],
      (text) => {
        if (text.includes("FROM invites")) {
          return [
            {
              id: "inv-1",
              tenant_id: T1,
              email: "invited@demo.local",
              role: "sales",
              token: "tok-1",
              expires_at: new Date("2026-11-01T00:00:00.000Z"),
              accepted_at: null,
              created_at: new Date("2026-10-25T00:00:00.000Z"),
            },
          ];
        }
        return [];
      },
    );

    await expect(service.acceptInvite(SALES, "tok-1")).rejects.toMatchObject({
      code: "INVITE_EXPIRED",
    });
    await service.onModuleDestroy();
  });

  it("createOrgUnit rejects a warehouse under a location (parent rule at service level)", async () => {
    const { service, clientCalls } = makeStub(
      (text) => (text.includes("FROM memberships") ? [actorRow(ADMIN, "company_admin")] : []),
      (text) => {
        if (text.includes("FROM tenants")) {
          return [{ id: T1 }];
        }
        if (text.includes("FROM org_units")) {
          return [{ kind: "location" }];
        }
        return [];
      },
    );

    const err = await service
      .createOrgUnit(ADMIN, T1, {
        kind: "warehouse",
        parentId: "30000000-0000-4000-8000-000000000001",
        name: "Kho sai",
        code: "KHO-X",
      })
      .catch((e: unknown) => e as PlatformApiError);
    expect(err).toBeInstanceOf(PlatformApiError);
    expect((err as PlatformApiError).code).toBe("VALIDATION_FAILED");
    // No INSERT ran — the rule is enforced before the write.
    expect(clientCalls.some((c) => c.text.includes("INSERT INTO org_units"))).toBe(false);
    await service.onModuleDestroy();
  });

  it("revokeSessions writes the session_revocations row in the SAME transaction", async () => {
    const { service, pool, clientCalls } = makeStub(
      (text) => (text.includes("FROM memberships") ? [actorRow(ADMIN, "company_admin")] : []),
      (text) => {
        if (text.includes("FROM memberships")) {
          return [{ id: MEMBER_ID }];
        }
        return [];
      },
    );

    await service.revokeSessions(ADMIN, T1, SALES, {
      reason: "test revoke",
      correlationId: "corr-1",
    });

    expect(pool.connect).toHaveBeenCalledTimes(1);
    const texts = clientCalls.map((c) => c.text);
    expect(texts[0]).toBe("BEGIN");
    expect(texts[texts.length - 1]).toBe("COMMIT");
    // Audit + session_revocations + outbox inserts, all on that client, before COMMIT.
    const audits = auditInserts(clientCalls);
    expect(audits).toHaveLength(1);
    expect(audits[0].params[3]).toBe("session.revoked");
    const revocations = clientCalls.filter((c) =>
      c.text.includes("INSERT INTO session_revocations"),
    );
    expect(revocations).toHaveLength(1);
    expect(revocations[0].params).toEqual([T1, SALES, "test revoke", "corr-1"]);
    const outbox = outboxInserts(clientCalls);
    expect(outbox).toHaveLength(1);
    expect(outbox[0].params[3]).toBe("platform.member.revoked");
    expect(clientCalls.indexOf(revocations[0])).toBeLessThan(texts.length - 1);
    await service.onModuleDestroy();
  });
});

describe("PlatformService.getMySessionRevocation", () => {
  function stubWithRevocation(revokedAt: Date | null) {
    return makeStub(
      (text) => {
        if (text.includes("FROM memberships")) {
          return [actorRow(SALES, "sales")];
        }
        if (text.includes("FROM session_revocations")) {
          return revokedAt === null ? [] : [{ revoked_at: revokedAt }];
        }
        return [];
      },
      () => [],
    );
  }

  it("returns the latest revocation time when one exists", async () => {
    const { service } = stubWithRevocation(new Date("2026-12-04T01:00:00.000Z"));
    const status = await service.getMySessionRevocation(SALES, T1);
    expect(status).toEqual({ revoked: true, revokedAt: "2026-12-04T01:00:00.000Z" });
    await service.onModuleDestroy();
  });

  it("returns revoked=false when the user has no session revocation", async () => {
    const { service } = stubWithRevocation(null);
    const status = await service.getMySessionRevocation(SALES, T1);
    expect(status).toEqual({ revoked: false, revokedAt: null });
    await service.onModuleDestroy();
  });

  it("a non-member gets NOT_MEMBER", async () => {
    const { service } = makeStub(
      () => [],
      () => [],
    );
    await expect(service.getMySessionRevocation("stranger", T1)).rejects.toMatchObject({
      code: "NOT_MEMBER",
    });
    await service.onModuleDestroy();
  });
});

describe("PlatformService.listMyMemberships", () => {
  it("returns active memberships with tenant code/name (SQL filters status='active')", async () => {
    const { service, poolCalls } = makeStub(
      (text) => {
        if (text.includes("FROM memberships")) {
          return [
            {
              tenant_id: T1,
              role: "company_admin",
              tenant_code: "APHAT",
              tenant_name: "An Phat Irrigation",
            },
            { tenant_id: null, role: "platform_admin", tenant_code: null, tenant_name: null },
            {
              tenant_id: "10000000-0000-4000-8000-000000000002",
              role: "sales",
              tenant_code: "MEKONG",
              tenant_name: "Mekong AgriTech",
            },
          ];
        }
        return [];
      },
      () => [],
    );
    const result = await service.listMyMemberships(ADMIN);
    expect(result).toEqual([
      {
        tenantId: T1,
        tenantCode: "APHAT",
        tenantName: "An Phat Irrigation",
        role: "company_admin",
      },
      {
        tenantId: null,
        tenantCode: null,
        tenantName: null,
        role: "platform_admin",
      },
      {
        tenantId: "10000000-0000-4000-8000-000000000002",
        tenantCode: "MEKONG",
        tenantName: "Mekong AgriTech",
        role: "sales",
      },
    ]);
    // Revoked memberships are excluded by the query itself.
    expect(poolCalls.some((c) => c.text.includes("status = 'active'"))).toBe(true);
    await service.onModuleDestroy();
  });
});
