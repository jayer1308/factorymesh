import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse } from "@nestjs/swagger";
import { RequireWrite, TenantAuthGuard } from "../auth/tenant-auth.guard";
import { BomsService, type BomActor } from "./boms.service";

type AuthedRequest = {
  membership?: { userId: string; tenantId: string; role: string };
  userId?: string;
};

/** Actor for the BOM audit trail (same shape as production.controller). */
function actorOf(req: AuthedRequest): BomActor {
  const membership = req.membership;
  if (!membership) {
    throw new HttpException(
      { code: "NOT_MEMBER", message: "not a member of this tenant" },
      HttpStatus.FORBIDDEN,
    );
  }
  return { userId: req.userId ?? membership.userId, role: membership.role };
}

/**
 * BOM versions (manufacturing service). Tenant-scoped by the :tenantId
 * URL path; the guard validates the Keycloak token, checks platform
 * membership (no caching) and enforces company_admin-only writes.
 * Editing a BOM creates a new version; old versions stay retrievable
 * and are never modified.
 */
@Controller("api/v1/tenants/:tenantId/boms")
@UseGuards(TenantAuthGuard)
export class BomsController {
  constructor(
    @Inject(BomsService)
    private readonly boms: BomsService,
  ) {}

  @Post()
  @RequireWrite()
  @HttpCode(201)
  @ApiOperation({ summary: "Create a BOM (version 1, company_admin only)" })
  @ApiResponse({ status: 201, description: "BOM created at version 1." })
  create(@Param("tenantId") tenantId: string, @Body() body: unknown, @Req() req: AuthedRequest) {
    return this.boms.create(tenantId, body, actorOf(req));
  }

  @Get()
  @ApiOperation({ summary: "List BOMs of a tenant (latest version each)" })
  @ApiResponse({ status: 200, description: "BOMs of the tenant." })
  list(@Param("tenantId") tenantId: string) {
    return this.boms.list(tenantId);
  }

  @Get(":bomId")
  @ApiOperation({ summary: "Get a BOM at its latest version" })
  @ApiResponse({ status: 200, description: "The BOM at its latest version." })
  get(@Param("tenantId") tenantId: string, @Param("bomId") bomId: string) {
    return this.boms.get(tenantId, bomId);
  }

  @Get(":bomId/versions/:version")
  @ApiOperation({ summary: "Get one immutable version of a BOM" })
  @ApiResponse({ status: 200, description: "The requested BOM version." })
  getVersion(
    @Param("tenantId") tenantId: string,
    @Param("bomId") bomId: string,
    @Param("version") version: string,
  ) {
    const parsed = Number(version);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw new HttpException(
        { code: "VALIDATION_FAILED", message: "version must be a positive integer" },
        HttpStatus.BAD_REQUEST,
      );
    }
    return this.boms.getVersion(tenantId, bomId, parsed);
  }

  @Patch(":bomId")
  @RequireWrite()
  @ApiOperation({ summary: "Edit a BOM: creates version N+1 (company_admin only)" })
  @ApiResponse({ status: 200, description: "The new BOM version." })
  update(
    @Param("tenantId") tenantId: string,
    @Param("bomId") bomId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.boms.update(tenantId, bomId, body, actorOf(req));
  }
}
