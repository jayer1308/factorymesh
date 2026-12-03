import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse } from "@nestjs/swagger";
import { RequireWrite, TenantAuthGuard } from "../auth/tenant-auth.guard";
import { PartnersService } from "./partners.service";

/**
 * Partners (orders service). All routes are tenant-scoped by the
 * :tenantId URL path; the guard validates the Keycloak token, checks
 * platform membership (no caching) and enforces company_admin-only writes.
 */
@Controller("api/v1/tenants/:tenantId/partners")
@UseGuards(TenantAuthGuard)
export class PartnersController {
  constructor(
    @Inject(PartnersService)
    private readonly partners: PartnersService,
  ) {}

  @Get()
  @ApiOperation({ summary: "List partners of a tenant" })
  @ApiResponse({ status: 200, description: "Partners of the tenant." })
  list(@Param("tenantId") tenantId: string) {
    return this.partners.list(tenantId);
  }

  @Post()
  @RequireWrite()
  @HttpCode(201)
  @ApiOperation({ summary: "Create a partner (company_admin only)" })
  @ApiResponse({ status: 201, description: "Partner created." })
  create(@Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.partners.create(tenantId, body);
  }

  @Get(":partnerId")
  @ApiOperation({ summary: "Get one partner" })
  @ApiResponse({ status: 200, description: "The partner." })
  get(@Param("tenantId") tenantId: string, @Param("partnerId") partnerId: string) {
    return this.partners.get(tenantId, partnerId);
  }

  @Patch(":partnerId")
  @RequireWrite()
  @ApiOperation({ summary: "Update a partner (company_admin only)" })
  @ApiResponse({ status: 200, description: "Partner updated." })
  update(
    @Param("tenantId") tenantId: string,
    @Param("partnerId") partnerId: string,
    @Body() body: unknown,
  ) {
    return this.partners.update(tenantId, partnerId, body);
  }

  @Delete(":partnerId")
  @RequireWrite()
  @HttpCode(204)
  @ApiOperation({ summary: "Delete a partner (company_admin only)" })
  @ApiResponse({ status: 204, description: "Partner deleted." })
  async remove(
    @Param("tenantId") tenantId: string,
    @Param("partnerId") partnerId: string,
  ): Promise<void> {
    await this.partners.remove(tenantId, partnerId);
  }
}
