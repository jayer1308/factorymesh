import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse } from "@nestjs/swagger";
import { TenantAuthGuard } from "../auth/tenant-auth.guard";
import { WarrantyService, type WarrantyActor } from "./warranty.service";

/**
 * Warranty role checks (M7), enforced here like production/QC do:
 * registration (POD batch + single) by warehouse/sales/production or
 * admin; claims opened by sales/warehouse/production or admin and
 * resolved by production/quality or admin; voiding is admin-only.
 * Reads are open to any member of the tenant. The guard attaches
 * `membership` and `userId`.
 */
export const WARRANTY_REGISTER_ROLES = [
  "warehouse",
  "company_admin",
  "sales",
  "production",
] as const;
export const WARRANTY_CLAIM_ROLES = ["sales", "company_admin", "production", "warehouse"] as const;
export const WARRANTY_RESOLVE_ROLES = ["production", "company_admin", "quality"] as const;
export const WARRANTY_VOID_ROLES = ["company_admin"] as const;

type AuthedRequest = {
  membership?: { userId: string; tenantId: string; role: string };
  userId?: string;
};

function actorOf(req: AuthedRequest): WarrantyActor {
  const membership = req.membership;
  if (!membership) {
    throw new HttpException(
      { code: "NOT_MEMBER", message: "not a member of this tenant" },
      HttpStatus.FORBIDDEN,
    );
  }
  return { userId: req.userId ?? membership.userId, role: membership.role };
}

function assertRole(req: AuthedRequest, roles: readonly string[]): WarrantyActor {
  const actor = actorOf(req);
  if (!roles.includes(actor.role)) {
    throw new HttpException(
      { code: "ROLE_FORBIDDEN", message: `${roles.join(" or ")} role required` },
      HttpStatus.FORBIDDEN,
    );
  }
  return actor;
}

/** Strip the "Bearer " prefix; the raw token is forwarded upstream. */
function bearerOf(authorization: string | undefined): string {
  return (authorization ?? "").replace(/^Bearer\s+/i, "");
}

/**
 * Warranty by serial (manufacturing service, M7): POD registration,
 * lazy materialization from delivery placement, eligibility, claims
 * with repair/replace + parts history, void. Tenant-scoped by the
 * :tenantId URL path.
 */
@Controller("api/v1/tenants/:tenantId")
@UseGuards(TenantAuthGuard)
export class WarrantyController {
  constructor(
    @Inject(WarrantyService)
    private readonly warranty: WarrantyService,
  ) {}

  @Post("warranty/register-batch")
  @HttpCode(200)
  @ApiOperation({ summary: "Register warranty for delivered serials (POD, idempotent)" })
  @ApiResponse({ status: 200, description: "{registered, skipped} counts." })
  registerBatch(
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.warranty.registerBatch(tenantId, body, assertRole(req, WARRANTY_REGISTER_ROLES));
  }

  @Post("warranty")
  @HttpCode(201)
  @ApiOperation({ summary: "Register warranty for one serial (existing returns as-is)" })
  @ApiResponse({ status: 201, description: "Warranty record." })
  register(
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.warranty.register(
      tenantId,
      body,
      assertRole(req, WARRANTY_REGISTER_ROLES),
      bearerOf(authorization),
    );
  }

  @Get("warranty")
  @ApiOperation({ summary: "List warranty records with claims + eligibility (any member)" })
  list(@Param("tenantId") tenantId: string) {
    return this.warranty.list(tenantId);
  }

  @Get("warranty/:serial")
  @ApiOperation({ summary: "Warranty by serial; lazy-materializes from delivery placement" })
  get(
    @Param("tenantId") tenantId: string,
    @Param("serial") serial: string,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.warranty.get(tenantId, serial, actorOf(req), bearerOf(authorization));
  }

  @Post("warranty/:serial/claims")
  @HttpCode(201)
  @ApiOperation({ summary: "Open a warranty claim (eligibility checked at claimedAt)" })
  @ApiResponse({ status: 201, description: "Open claim." })
  createClaim(
    @Param("tenantId") tenantId: string,
    @Param("serial") serial: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.warranty.createClaim(
      tenantId,
      serial,
      body,
      assertRole(req, WARRANTY_CLAIM_ROLES),
      bearerOf(authorization),
    );
  }

  @Post("warranty/claims/:claimId/resolve")
  @HttpCode(200)
  @ApiOperation({ summary: "Resolve a claim: repair with parts, or replace with linkage" })
  resolveClaim(
    @Param("tenantId") tenantId: string,
    @Param("claimId") claimId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.warranty.resolveClaim(
      tenantId,
      claimId,
      body,
      assertRole(req, WARRANTY_RESOLVE_ROLES),
    );
  }

  @Post("warranty/:serial/void")
  @HttpCode(200)
  @ApiOperation({ summary: "Void a warranty with reason (company_admin)" })
  void(
    @Param("tenantId") tenantId: string,
    @Param("serial") serial: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.warranty.void(tenantId, serial, body, assertRole(req, WARRANTY_VOID_ROLES));
  }
}
