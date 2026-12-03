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
import { ItemsService } from "./items.service";

/**
 * Items + UoM (inventory service). Tenant-scoped by the :tenantId URL
 * path; the guard validates the Keycloak token, checks platform
 * membership (no caching) and enforces company_admin-only writes.
 */
@Controller("api/v1/tenants/:tenantId/items")
@UseGuards(TenantAuthGuard)
export class ItemsController {
  constructor(
    @Inject(ItemsService)
    private readonly items: ItemsService,
  ) {}

  @Get()
  @ApiOperation({ summary: "List items of a tenant" })
  @ApiResponse({ status: 200, description: "Items of the tenant." })
  list(@Param("tenantId") tenantId: string) {
    return this.items.list(tenantId);
  }

  @Post()
  @RequireWrite()
  @HttpCode(201)
  @ApiOperation({ summary: "Create an item (company_admin only)" })
  @ApiResponse({ status: 201, description: "Item created." })
  create(@Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.items.create(tenantId, body);
  }

  @Get(":itemId")
  @ApiOperation({ summary: "Get one item" })
  @ApiResponse({ status: 200, description: "The item." })
  get(@Param("tenantId") tenantId: string, @Param("itemId") itemId: string) {
    return this.items.get(tenantId, itemId);
  }

  @Patch(":itemId")
  @RequireWrite()
  @ApiOperation({ summary: "Update an item (company_admin only)" })
  @ApiResponse({ status: 200, description: "Item updated." })
  update(
    @Param("tenantId") tenantId: string,
    @Param("itemId") itemId: string,
    @Body() body: unknown,
  ) {
    return this.items.update(tenantId, itemId, body);
  }

  @Delete(":itemId")
  @RequireWrite()
  @HttpCode(204)
  @ApiOperation({ summary: "Delete an item (company_admin only)" })
  @ApiResponse({ status: 204, description: "Item deleted." })
  async remove(
    @Param("tenantId") tenantId: string,
    @Param("itemId") itemId: string,
  ): Promise<void> {
    await this.items.remove(tenantId, itemId);
  }

  @Post(":itemId/convert")
  @RequireWrite()
  @ApiOperation({ summary: "Convert a quantity between UoMs (rejected in v1)" })
  @ApiResponse({ status: 400, description: "UoM conversion is not supported in v1." })
  convert(
    @Param("tenantId") tenantId: string,
    @Param("itemId") itemId: string,
    @Body() body: unknown,
  ) {
    return this.items.convert(tenantId, itemId, body);
  }
}
