import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation } from "@nestjs/swagger";
import { RequireRoles, TenantAuthGuard } from "../auth/tenant-auth.guard";
import { DeliveryService, type DeliveryActor } from "./delivery.service";

type AuthedRequest = {
  membership?: { userId: string; tenantId: string; role: string };
  userId?: string;
};

function actorOf(req: AuthedRequest): DeliveryActor {
  return {
    userId: req.membership?.userId ?? req.userId ?? "unknown",
    role: req.membership?.role ?? "unknown",
  };
}

function bearerOf(authorization: string | undefined): string {
  return (authorization ?? "").replace(/^Bearer\s+/i, "");
}

/**
 * Delivery (orders service, M5): shipments with serials + proof of
 * delivery, failed-delivery decisions, order returns into quarantine
 * with QC. Tenant-scoped by the :tenantId URL path; the guard
 * validates the token, checks membership and enforces roles:
 * warehouse + company_admin ship/fail/decide; sales may also record
 * POD and receive returns; quality/production/company_admin QC
 * returns; reads any member. The caller's Bearer token is forwarded
 * to Inventory/Manufacturing.
 */
@Controller("api/v1/tenants/:tenantId")
@UseGuards(TenantAuthGuard)
export class DeliveryController {
  constructor(
    @Inject(DeliveryService)
    private readonly delivery: DeliveryService,
  ) {}

  @Post("orders/:orderId/shipments")
  @RequireRoles("warehouse", "company_admin")
  @HttpCode(201)
  @ApiOperation({ summary: "Create a shipment for an order (idempotent)" })
  createShipment(
    @Param("tenantId") tenantId: string,
    @Param("orderId") orderId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.delivery.createShipment(
      tenantId,
      orderId,
      body,
      actorOf(req),
      bearerOf(authorization),
    );
  }

  @Get("shipments")
  @ApiOperation({ summary: "List shipments, optionally by order" })
  listShipments(@Param("tenantId") tenantId: string, @Query("orderId") orderId?: string) {
    return this.delivery.listShipments(tenantId, orderId);
  }

  @Get("shipments/:shipmentId")
  @ApiOperation({ summary: "Get one shipment with lines and serials" })
  getShipment(@Param("tenantId") tenantId: string, @Param("shipmentId") shipmentId: string) {
    return this.delivery.getShipment(tenantId, shipmentId);
  }

  @Post("shipments/:shipmentId/proof-of-delivery")
  @RequireRoles("warehouse", "company_admin", "sales")
  @HttpCode(200)
  @ApiOperation({ summary: "Record proof of delivery for a shipment" })
  recordProofOfDelivery(
    @Param("tenantId") tenantId: string,
    @Param("shipmentId") shipmentId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.delivery.recordProofOfDelivery(
      tenantId,
      shipmentId,
      body,
      actorOf(req),
      bearerOf(authorization),
    );
  }

  @Post("shipments/:shipmentId/fail")
  @RequireRoles("warehouse", "company_admin")
  @HttpCode(200)
  @ApiOperation({ summary: "Fail a delivery attempt — shipment waits, stock untouched" })
  failShipment(
    @Param("tenantId") tenantId: string,
    @Param("shipmentId") shipmentId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.delivery.failShipment(tenantId, shipmentId, body, actorOf(req));
  }

  @Post("shipments/:shipmentId/decision")
  @RequireRoles("warehouse", "company_admin")
  @HttpCode(200)
  @ApiOperation({ summary: "Decide a waiting shipment: reship or return to stock" })
  decideShipment(
    @Param("tenantId") tenantId: string,
    @Param("shipmentId") shipmentId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.delivery.decideShipment(
      tenantId,
      shipmentId,
      body,
      actorOf(req),
      bearerOf(authorization),
    );
  }

  @Post("orders/:orderId/returns")
  @RequireRoles("warehouse", "company_admin", "sales")
  @HttpCode(201)
  @ApiOperation({ summary: "Receive a returned serial into quarantine" })
  createReturn(
    @Param("tenantId") tenantId: string,
    @Param("orderId") orderId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.delivery.createReturn(
      tenantId,
      orderId,
      body,
      actorOf(req),
      bearerOf(authorization),
    );
  }

  @Get("returns")
  @ApiOperation({ summary: "List order returns, optionally by order" })
  listReturns(@Param("tenantId") tenantId: string, @Query("orderId") orderId?: string) {
    return this.delivery.listReturns(tenantId, orderId);
  }

  @Get("returns/:returnId")
  @ApiOperation({ summary: "Get one order return" })
  getReturn(@Param("tenantId") tenantId: string, @Param("returnId") returnId: string) {
    return this.delivery.getReturn(tenantId, returnId);
  }

  @Post("returns/:returnId/qc")
  @RequireRoles("quality", "production", "company_admin")
  @HttpCode(200)
  @ApiOperation({ summary: "QC a quarantined return: pass releases, fail disposes" })
  qcReturn(
    @Param("tenantId") tenantId: string,
    @Param("returnId") returnId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.delivery.qcReturn(tenantId, returnId, body, actorOf(req), bearerOf(authorization));
  }

  /**
   * Recall (M7): serial placements group affected serials by order /
   * shipment / customer for the recall case (any member reads);
   * recall-blocks upserts the shipping block for a recall's serials.
   */
  @Post("delivery/serial-placements")
  @HttpCode(200)
  @ApiOperation({ summary: "Latest shipment placement per serial (order/customer/delivery)" })
  serialPlacements(@Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.delivery.serialPlacements(tenantId, body);
  }

  @Post("delivery/recall-blocks")
  @RequireRoles("company_admin", "production", "quality")
  @HttpCode(200)
  @ApiOperation({ summary: "Block serials from shipping under a recall case (idempotent)" })
  recallBlocks(
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.delivery.recallBlocks(tenantId, body, actorOf(req));
  }
}
