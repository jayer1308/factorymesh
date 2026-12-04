import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse } from "@nestjs/swagger";
import { RequireRoles, TenantAuthGuard } from "../auth/tenant-auth.guard";
import { InventoryService } from "./inventory.service";

/**
 * Reservations + stock reads (inventory service, M2).
 *
 * Tenant-scoped by the :tenantId URL path; the guard validates the
 * Keycloak token, checks platform membership (no caching) and enforces
 * roles: reservation create / release / consume require company_admin,
 * sales or warehouse (the orders service calls consume with the user's
 * Bearer token forwarded); stock and movement reads require any member.
 */
@Controller("api/v1/tenants/:tenantId")
@UseGuards(TenantAuthGuard)
export class ReservationsController {
  constructor(
    @Inject(InventoryService)
    private readonly inventory: InventoryService,
  ) {}

  @Post("reservations")
  @RequireRoles("company_admin", "sales", "warehouse")
  @HttpCode(201)
  @ApiOperation({ summary: "Reserve stock (conditional UPDATE, 409 when short)" })
  @ApiResponse({ status: 201, description: "Reservation created." })
  @ApiResponse({ status: 409, description: "Insufficient stock." })
  createReservation(@Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.inventory.createReservation(tenantId, body);
  }

  @Get("reservations/:reservationId")
  @ApiOperation({ summary: "Get one reservation" })
  @ApiResponse({ status: 200, description: "The reservation." })
  getReservation(
    @Param("tenantId") tenantId: string,
    @Param("reservationId") reservationId: string,
  ) {
    return this.inventory.getReservation(tenantId, reservationId);
  }

  @Post("reservations/:reservationId/release")
  @RequireRoles("company_admin", "sales", "warehouse")
  @HttpCode(200)
  @ApiOperation({ summary: "Release an active reservation" })
  @ApiResponse({ status: 200, description: "Reservation released." })
  releaseReservation(
    @Param("tenantId") tenantId: string,
    @Param("reservationId") reservationId: string,
  ) {
    return this.inventory.releaseReservation(tenantId, reservationId);
  }

  @Post("reservations/:reservationId/consume")
  @RequireRoles("company_admin", "sales", "warehouse")
  @HttpCode(200)
  @ApiOperation({ summary: "Consume (ship) part or all of a reservation" })
  @ApiResponse({ status: 200, description: "Reservation consumed." })
  @ApiResponse({ status: 409, description: "Reservation expired or over-consume." })
  consumeReservation(
    @Param("tenantId") tenantId: string,
    @Param("reservationId") reservationId: string,
    @Body() body: unknown,
  ) {
    return this.inventory.consumeReservation(tenantId, reservationId, body);
  }

  @Get("stock")
  @ApiOperation({ summary: "List stock levels, optionally filtered by item/warehouse" })
  @ApiResponse({ status: 200, description: "Stock levels." })
  listStock(
    @Param("tenantId") tenantId: string,
    @Query("itemId") itemId?: string,
    @Query("warehouseId") warehouseId?: string,
  ) {
    return this.inventory.listStock(tenantId, { itemId, warehouseId });
  }

  @Get("stock-movements")
  @ApiOperation({ summary: "List stock movements, newest first" })
  @ApiResponse({ status: 200, description: "Stock movements." })
  listMovements(
    @Param("tenantId") tenantId: string,
    @Query("itemId") itemId?: string,
    @Query("warehouseId") warehouseId?: string,
    @Query("kind") kind?: string,
    @Query("limit") limit?: string,
  ) {
    return this.inventory.listMovements(tenantId, {
      itemId,
      warehouseId,
      kind,
      limit: limit === undefined ? undefined : Number(limit),
    });
  }
}
