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
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse } from "@nestjs/swagger";
import { TenantAuthGuard } from "../auth/tenant-auth.guard";
import { QcService, type QcActor } from "./qc.service";

/**
 * QC role check (M3). The TenantAuthGuard attaches `membership`
 * ({ userId, tenantId, role }) and `userId` (token subject) to the
 * request; writes to QC require the `quality` (inspector) role or
 * `company_admin`. Reads are open to any member of the tenant.
 * (The guard itself only knows @RequireWrite() = company_admin, so the
 * QC role is enforced here, in the QC module's own code, with the same
 * 403 ROLE_FORBIDDEN error shape.)
 */
export const QC_WRITE_ROLES = ["company_admin", "quality"] as const;

type AuthedRequest = {
  membership?: { userId: string; tenantId: string; role: string };
  userId?: string;
};

function actorOf(req: AuthedRequest): QcActor {
  const membership = req.membership;
  if (!membership) {
    throw new HttpException(
      { code: "NOT_MEMBER", message: "not a member of this tenant" },
      HttpStatus.FORBIDDEN,
    );
  }
  return { userId: req.userId ?? membership.userId, role: membership.role };
}

/** Strip the "Bearer " prefix; the raw token is forwarded to Purchasing. */
function bearerOf(authorization: string | undefined): string {
  return (authorization ?? "").replace(/^Bearer\s+/i, "");
}

function assertQcWrite(req: AuthedRequest): QcActor {
  const actor = actorOf(req);
  if (!(QC_WRITE_ROLES as readonly string[]).includes(actor.role)) {
    throw new HttpException(
      { code: "ROLE_FORBIDDEN", message: "quality or company_admin role required" },
      HttpStatus.FORBIDDEN,
    );
  }
  return actor;
}

/**
 * Incoming QC inspection (manufacturing service, M3). Tenant-scoped by
 * the :tenantId URL path; the guard validates the Keycloak token and
 * checks platform membership on every request.
 */
@Controller("api/v1/tenants/:tenantId/qc")
@UseGuards(TenantAuthGuard)
export class QcController {
  constructor(
    @Inject(QcService)
    private readonly qc: QcService,
  ) {}

  @Post("inspections")
  @HttpCode(201)
  @ApiOperation({ summary: "Open a QC inspection for a receipt (draft, quality or company_admin)" })
  @ApiResponse({ status: 201, description: "Inspection created in draft." })
  @ApiResponse({ status: 409, description: "Receipt already has an inspection." })
  create(@Param("tenantId") tenantId: string, @Body() body: unknown, @Req() req: AuthedRequest) {
    const actor = assertQcWrite(req);
    return this.qc.create(tenantId, body, actor);
  }

  @Get("inspections/:inspectionId")
  @ApiOperation({ summary: "Get an inspection with its decided lines" })
  @ApiResponse({ status: 200, description: "The inspection." })
  get(@Param("tenantId") tenantId: string, @Param("inspectionId") inspectionId: string) {
    return this.qc.get(tenantId, inspectionId);
  }

  @Post("inspections/:inspectionId/decide")
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Record the QC decision per receipt line and notify Purchasing (quality or company_admin)",
  })
  @ApiResponse({ status: 200, description: "Inspection decided; lines + audit recorded." })
  @ApiResponse({ status: 409, description: "Inspection already decided." })
  decide(
    @Param("tenantId") tenantId: string,
    @Param("inspectionId") inspectionId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    const actor = assertQcWrite(req);
    return this.qc.decide(tenantId, inspectionId, body, actor, bearerOf(authorization));
  }

  @Post("inspections/:inspectionId/disposition")
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Decide return/scrap for failed lines and notify Purchasing (quality or company_admin)",
  })
  @ApiResponse({ status: 200, description: "Disposition recorded; lines + audit updated." })
  @ApiResponse({ status: 409, description: "Line was not failed or already dispositioned." })
  disposition(
    @Param("tenantId") tenantId: string,
    @Param("inspectionId") inspectionId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    const actor = assertQcWrite(req);
    return this.qc.disposition(tenantId, inspectionId, body, actor, bearerOf(authorization));
  }

  @Get("audit")
  @ApiOperation({ summary: "List QC audit entries for the tenant (any member)" })
  @ApiResponse({ status: 200, description: "QC audit entries, newest first." })
  listAudit(@Param("tenantId") tenantId: string, @Query("limit") limit: string | undefined) {
    const parsed = limit ? Number.parseInt(limit, 10) : 100;
    return this.qc.listAudit(tenantId, Number.isNaN(parsed) ? 100 : parsed);
  }
}
