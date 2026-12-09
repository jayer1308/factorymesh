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

  /**
   * QC-hold (M3): receipts land in hold, not usable stock.
   * qc-hold is called by Purchasing on receive (purchasing /
   * warehouse); qc-release / qc-dispose are called on the QC decision
   * (quality / warehouse). All three are tenant-scoped by the
   * :tenantId path and the guard, like the reservation endpoints.
   */
  @Post("stock/qc-hold")
  @RequireRoles("company_admin", "purchasing", "warehouse")
  @HttpCode(201)
  @ApiOperation({ summary: "Record a receipt into QC-hold (idempotent on receiptLineId)" })
  @ApiResponse({ status: 201, description: "The QC-hold receipt." })
  @ApiResponse({ status: 409, description: "Receipt line already held with different values." })
  qcHoldReceipt(@Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.inventory.qcHoldReceipt(tenantId, body);
  }

  @Post("stock/qc-release")
  @RequireRoles("company_admin", "quality", "warehouse")
  @HttpCode(200)
  @ApiOperation({ summary: "Move QC-hold stock to usable stock (QC pass)" })
  @ApiResponse({ status: 200, description: "The updated QC-hold receipt." })
  @ApiResponse({ status: 409, description: "Qty above the remaining hold." })
  qcReleaseReceipt(@Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.inventory.qcReleaseReceipt(tenantId, body);
  }

  @Post("stock/qc-dispose")
  @RequireRoles("company_admin", "quality", "warehouse")
  @HttpCode(200)
  @ApiOperation({ summary: "Move QC-hold stock out (return to supplier or scrap)" })
  @ApiResponse({ status: 200, description: "The updated QC-hold receipt." })
  @ApiResponse({ status: 409, description: "Qty above the remaining hold." })
  qcDisposeReceipt(@Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.inventory.qcDisposeReceipt(tenantId, body);
  }

  @Get("stock/qc-hold")
  @ApiOperation({ summary: "List QC-hold receipts, newest first" })
  @ApiResponse({ status: 200, description: "QC-hold receipts." })
  listQcHolds(
    @Param("tenantId") tenantId: string,
    @Query("receiptLineId") receiptLineId?: string,
    @Query("itemId") itemId?: string,
    @Query("warehouseId") warehouseId?: string,
    @Query("status") status?: string,
  ) {
    return this.inventory.listQcHolds(tenantId, { receiptLineId, itemId, warehouseId, status });
  }

  /**
   * Stock lots (M4): lot allocation / settlement / production output
   * for work orders. Writes require company_admin, production or
   * warehouse; lot reads require any member. Allocation draws only on
   * usable unallocated stock and lot qty_on_hand (QC-hold never
   * counts); allocate/settle/output are idempotent on their
   * idempotencyKey.
   */
  @Get("stock/lots")
  @ApiOperation({ summary: "List stock lots, oldest first" })
  @ApiResponse({ status: 200, description: "Stock lots." })
  listStockLots(
    @Param("tenantId") tenantId: string,
    @Query("itemId") itemId?: string,
    @Query("warehouseId") warehouseId?: string,
  ) {
    return this.inventory.listStockLots(tenantId, { itemId, warehouseId });
  }

  /**
   * Faulty-lot quarantine (M7): declaring a lot faulty blocks it from
   * allocation / shipping / QC release immediately and moves its
   * remaining usable qty into quarantine. Idempotent: a re-declare
   * returns the same quarantined total.
   */
  @Post("stock/lots/:lotId/quarantine-faulty")
  @RequireRoles("company_admin", "production", "warehouse", "quality")
  @HttpCode(200)
  @ApiOperation({ summary: "Declare a lot faulty: block + quarantine remaining stock" })
  @ApiResponse({ status: 200, description: "The faulty-lot quarantine result." })
  @ApiResponse({ status: 404, description: "Lot not found." })
  quarantineFaultyLot(
    @Param("tenantId") tenantId: string,
    @Param("lotId") lotId: string,
    @Body() body: unknown,
  ) {
    return this.inventory.quarantineFaultyLot(tenantId, lotId, body);
  }

  @Post("stock/lots/allocate")
  @RequireRoles("company_admin", "production", "warehouse")
  @HttpCode(201)
  @ApiOperation({ summary: "Allocate lot quantities to a work order (idempotent)" })
  @ApiResponse({ status: 201, description: "The lot allocations." })
  @ApiResponse({ status: 409, description: "Insufficient available or lot stock." })
  allocateLots(@Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.inventory.allocateLots(tenantId, body);
  }

  @Post("stock/lots/settle")
  @RequireRoles("company_admin", "production", "warehouse")
  @HttpCode(200)
  @ApiOperation({ summary: "Settle allocations: consume, scrap or return (idempotent)" })
  @ApiResponse({ status: 200, description: "The updated lot allocations." })
  @ApiResponse({ status: 409, description: "Settlement exceeds the allocated quantity." })
  settleLots(@Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.inventory.settleLots(tenantId, body);
  }

  @Post("stock/production-output")
  @RequireRoles("company_admin", "production", "warehouse")
  @HttpCode(201)
  @ApiOperation({ summary: "Record finished-goods output into stock + FG lot (idempotent)" })
  @ApiResponse({ status: 201, description: "The finished-goods lot and stock level." })
  productionOutput(@Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.inventory.productionOutput(tenantId, body);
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

  /**
   * Delivery stock (M5): shipment-restore reverses a consume exactly
   * once per idempotency key (return-to-stock decision); quarantine
   * receive/release/dispose move returned units in/out of quarantine
   * (never usable until QC release). Roles mirror the orders-side
   * callers whose Bearer token is forwarded.
   */
  @Post("stock/shipment-restore")
  @RequireRoles("warehouse", "company_admin", "sales")
  @HttpCode(200)
  @ApiOperation({ summary: "Reverse a reservation consume (idempotent per key)" })
  @ApiResponse({ status: 200, description: "The restored reservation." })
  @ApiResponse({ status: 409, description: "Over-restore or idempotency conflict." })
  shipmentRestore(@Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.inventory.shipmentRestore(tenantId, body);
  }

  @Post("stock/quarantine")
  @RequireRoles("warehouse", "company_admin", "sales")
  @HttpCode(201)
  @ApiOperation({ summary: "Receive a returned unit into quarantine (idempotent)" })
  quarantineReceive(@Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.inventory.quarantineReceive(tenantId, body);
  }

  @Post("stock/quarantine/release")
  @RequireRoles("quality", "production", "warehouse", "company_admin")
  @HttpCode(200)
  @ApiOperation({ summary: "QC pass: quarantine -> usable stock (idempotent)" })
  quarantineRelease(@Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.inventory.quarantineRelease(tenantId, body);
  }

  @Post("stock/quarantine/dispose")
  @RequireRoles("quality", "production", "warehouse", "company_admin")
  @HttpCode(200)
  @ApiOperation({ summary: "QC fail: quarantine -> scrap/repair out (idempotent)" })
  quarantineDispose(@Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.inventory.quarantineDispose(tenantId, body);
  }

  @Get("stock/quarantine")
  @ApiOperation({ summary: "List quarantine levels (qty > 0)" })
  listQuarantine(
    @Param("tenantId") tenantId: string,
    @Query("itemId") itemId?: string,
    @Query("warehouseId") warehouseId?: string,
  ) {
    return this.inventory.listQuarantine(tenantId, { itemId, warehouseId });
  }
}
