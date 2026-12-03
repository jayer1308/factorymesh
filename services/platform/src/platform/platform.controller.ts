import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse } from "@nestjs/swagger";
import { randomUUID } from "node:crypto";
import {
  AddMemberSchema,
  ChangeMemberRoleSchema,
  CreateInviteSchema,
  CreateOrgUnitSchema,
  CreateTenantSchema,
  OrgUnitKindSchema,
  RevokeSessionSchema,
  UpdateOrgUnitSchema,
  UpdateTenantSchema,
  type AuditEntry,
  type Invite,
  type Membership,
  type MyMembershipsEntry,
  type OrgUnit,
  type Role,
  type SessionRevocationStatus,
  type Tenant,
} from "@factorymesh/contracts";
import { JwtAuthGuard, type RequestUser } from "./auth.guard";
import { PlatformApiError } from "./errors";
import { PlatformService } from "./platform.service";

type AuthedRequest = {
  user: RequestUser;
  headers: Record<string, string | string[] | undefined>;
};

/** Structural subset of a Zod schema's safeParse result (no zod dep here). */
type ParseResult<T> =
  | { success: true; data: T }
  | {
      success: false;
      error: { issues: { path: PropertyKey[]; message: string }[] };
    };

function parseBody<T>(schema: { safeParse(body: unknown): ParseResult<T> }, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw PlatformApiError.validation(
      result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
    );
  }
  return result.data;
}

function correlationIdOf(req: AuthedRequest): string {
  const header = req.headers["x-correlation-id"];
  return typeof header === "string" && header.length > 0 ? header : randomUUID();
}

/**
 * Platform API (REST /api/v1, port 3008). All routes are tenant-scoped
 * via the URL path and JWT-validated; the tenantId in the path is
 * authoritative — no X-Tenant-Id header is used.
 */
@Controller("api/v1")
@UseGuards(JwtAuthGuard)
export class PlatformController {
  constructor(
    @Inject(PlatformService)
    private readonly platform: PlatformService,
  ) {}

  // -- tenants ------------------------------------------------------------

  @Post("tenants")
  @ApiOperation({ summary: "Create a tenant (platform_admin only)" })
  @ApiResponse({ status: 201, description: "Tenant created." })
  async createTenant(@Req() req: AuthedRequest, @Body() body: unknown): Promise<Tenant> {
    const input = parseBody(CreateTenantSchema, body);
    return this.platform.createTenant(req.user.userId, input, {
      correlationId: correlationIdOf(req),
    });
  }

  @Get("tenants")
  @ApiOperation({ summary: "List tenants (platform_admin only)" })
  async listTenants(@Req() req: AuthedRequest): Promise<Tenant[]> {
    return this.platform.listTenants(req.user.userId);
  }

  @Get("tenants/:tenantId")
  @ApiOperation({ summary: "Get one tenant (member of the tenant, or platform_admin)" })
  async getTenant(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string): Promise<Tenant> {
    return this.platform.getTenant(req.user.userId, tenantId);
  }

  @Patch("tenants/:tenantId")
  @ApiOperation({ summary: "Update a tenant (platform_admin only)" })
  async updateTenant(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
  ): Promise<Tenant> {
    const input = parseBody(UpdateTenantSchema, body);
    return this.platform.updateTenant(req.user.userId, tenantId, input, {
      correlationId: correlationIdOf(req),
    });
  }

  @Delete("tenants/:tenantId")
  @ApiOperation({ summary: "Delete a tenant (platform_admin only)" })
  async deleteTenant(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
  ): Promise<void> {
    await this.platform.deleteTenant(req.user.userId, tenantId, {
      correlationId: correlationIdOf(req),
    });
  }

  // -- org units ----------------------------------------------------------

  @Get("tenants/:tenantId/org-units")
  @ApiOperation({ summary: "List org units of a tenant, optionally filtered by kind" })
  async listOrgUnits(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
    @Query("kind") kind: string | undefined,
  ): Promise<OrgUnit[]> {
    const parsedKind = kind ? parseBody(OrgUnitKindSchema, kind) : undefined;
    return this.platform.listOrgUnits(req.user.userId, tenantId, parsedKind);
  }

  @Post("tenants/:tenantId/org-units")
  @ApiOperation({ summary: "Create an org unit (company_admin of the tenant)" })
  @ApiResponse({ status: 201, description: "Org unit created." })
  async createOrgUnit(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
  ): Promise<OrgUnit> {
    const input = parseBody(CreateOrgUnitSchema, body);
    return this.platform.createOrgUnit(req.user.userId, tenantId, input, {
      correlationId: correlationIdOf(req),
    });
  }

  @Get("tenants/:tenantId/org-units/:unitId")
  @ApiOperation({ summary: "Get one org unit" })
  async getOrgUnit(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
    @Param("unitId") unitId: string,
  ): Promise<OrgUnit> {
    return this.platform.getOrgUnit(req.user.userId, tenantId, unitId);
  }

  @Patch("tenants/:tenantId/org-units/:unitId")
  @ApiOperation({ summary: "Update an org unit (company_admin of the tenant)" })
  async updateOrgUnit(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
    @Param("unitId") unitId: string,
    @Body() body: unknown,
  ): Promise<OrgUnit> {
    const input = parseBody(UpdateOrgUnitSchema, body);
    return this.platform.updateOrgUnit(req.user.userId, tenantId, unitId, input, {
      correlationId: correlationIdOf(req),
    });
  }

  @Delete("tenants/:tenantId/org-units/:unitId")
  @ApiOperation({ summary: "Delete an org unit (company_admin; must have no children)" })
  async deleteOrgUnit(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
    @Param("unitId") unitId: string,
  ): Promise<void> {
    await this.platform.deleteOrgUnit(req.user.userId, tenantId, unitId, {
      correlationId: correlationIdOf(req),
    });
  }

  // -- members ------------------------------------------------------------

  @Get("tenants/:tenantId/members/me")
  @ApiOperation({
    summary: "Membership lookup for the caller's own token (used by other services)",
  })
  async getMyMembership(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
  ): Promise<{ userId: string; tenantId: string; role: Role }> {
    return this.platform.getMyMembership(req.user.userId, tenantId);
  }

  @Get("members/me")
  @ApiOperation({
    summary: "All active memberships of the caller (used by the BFF at login)",
  })
  async listMyMemberships(@Req() req: AuthedRequest): Promise<MyMembershipsEntry[]> {
    return this.platform.listMyMemberships(req.user.userId);
  }

  @Get("tenants/:tenantId/members")
  @ApiOperation({ summary: "List members (platform_admin or company_admin)" })
  async listMembers(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
  ): Promise<Membership[]> {
    return this.platform.listMembers(req.user.userId, tenantId);
  }

  @Post("tenants/:tenantId/members")
  @ApiOperation({ summary: "Add a member (platform_admin or company_admin)" })
  @ApiResponse({ status: 201, description: "Member added." })
  async addMember(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
  ): Promise<Membership> {
    const input = parseBody(AddMemberSchema, body);
    return this.platform.addMember(req.user.userId, tenantId, input, {
      correlationId: correlationIdOf(req),
    });
  }

  @Patch("tenants/:tenantId/members/:memberId")
  @ApiOperation({ summary: "Change a member's role (publishes platform.member.role_changed)" })
  async changeMemberRole(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
    @Param("memberId") memberId: string,
    @Body() body: unknown,
  ): Promise<Membership> {
    const input = parseBody(ChangeMemberRoleSchema, body);
    return this.platform.changeMemberRole(req.user.userId, tenantId, memberId, input.role, {
      correlationId: correlationIdOf(req),
    });
  }

  @Delete("tenants/:tenantId/members/:memberId")
  @ApiOperation({ summary: "Revoke a member (publishes platform.member.revoked)" })
  async revokeMember(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
    @Param("memberId") memberId: string,
    @Body() body: Record<string, unknown> | undefined,
  ): Promise<Membership> {
    const reason = body && typeof body.reason === "string" ? (body.reason as string) : undefined;
    return this.platform.revokeMember(req.user.userId, tenantId, memberId, {
      correlationId: correlationIdOf(req),
      reason,
    });
  }

  // -- invites ------------------------------------------------------------

  @Post("tenants/:tenantId/invites")
  @ApiOperation({ summary: "Create an invite (7-day expiry)" })
  @ApiResponse({ status: 201, description: "Invite created." })
  async createInvite(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
  ): Promise<Invite> {
    const input = parseBody(CreateInviteSchema, body);
    return this.platform.createInvite(req.user.userId, tenantId, input, {
      correlationId: correlationIdOf(req),
    });
  }

  @Post("invites/:token/accept")
  @ApiOperation({ summary: "Accept an invite as the logged-in user (creates the membership)" })
  async acceptInvite(
    @Req() req: AuthedRequest,
    @Param("token") token: string,
  ): Promise<Membership> {
    return this.platform.acceptInvite(req.user.userId, token, {
      correlationId: correlationIdOf(req),
    });
  }

  // -- sessions + audit ---------------------------------------------------

  @Post("tenants/:tenantId/sessions/:userId/revoke")
  @ApiOperation({ summary: "Revoke all sessions of a user in the tenant" })
  async revokeSessions(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
    @Param("userId") targetUserId: string,
    @Body() body: unknown,
  ): Promise<{ revoked: boolean }> {
    const parsed =
      body && typeof body === "object"
        ? RevokeSessionSchema.safeParse(body)
        : { success: true as const, data: {} };
    const reason = parsed.success ? parsed.data.reason : undefined;
    await this.platform.revokeSessions(req.user.userId, tenantId, targetUserId, {
      correlationId: correlationIdOf(req),
      reason,
    });
    return { revoked: true };
  }

  @Get("tenants/:tenantId/sessions/me/revoked")
  @ApiOperation({
    summary:
      "Caller's own session-revocation status in the tenant (used by the BFF on every authenticated request)",
  })
  async getMySessionRevocation(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
  ): Promise<SessionRevocationStatus> {
    return this.platform.getMySessionRevocation(req.user.userId, tenantId);
  }

  @Get("tenants/:tenantId/audit")
  @ApiOperation({ summary: "List audit entries (platform_admin or company_admin)" })
  async listAudit(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
    @Query("limit") limit: string | undefined,
  ): Promise<AuditEntry[]> {
    const parsed = limit ? Number.parseInt(limit, 10) : 100;
    return this.platform.listAudit(req.user.userId, tenantId, Number.isNaN(parsed) ? 100 : parsed);
  }
}
