import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation } from "@nestjs/swagger";
import { RequireRoles, TenantAuthGuard } from "../auth/tenant-auth.guard";
import { SalesService, type Actor } from "./sales.service";

type AuthedRequest = {
  membership?: { userId: string; tenantId: string; role: string };
  userId?: string;
};

function actorOf(req: AuthedRequest): Actor {
  return {
    userId: req.membership?.userId ?? req.userId ?? "unknown",
    role: req.membership?.role ?? "unknown",
  };
}

/**
 * Sales (orders service). All routes are tenant-scoped by the :tenantId
 * URL path; the guard validates the Keycloak token, checks platform
 * membership (no caching) and enforces the M2 role matrix:
 * sales + company_admin create quotes/orders + confirm;
 * warehouse + company_admin ship; company_admin only revise/cancel/close;
 * executive and all other roles read-only.
 */
@Controller("api/v1/tenants/:tenantId")
@UseGuards(TenantAuthGuard)
export class SalesController {
  constructor(
    @Inject(SalesService)
    private readonly sales: SalesService,
  ) {}

  // -- quotes ------------------------------------------------------------

  @Get("quotes")
  @ApiOperation({ summary: "List quotes of a tenant" })
  listQuotes(@Param("tenantId") tenantId: string) {
    return this.sales.listQuotes(tenantId);
  }

  @Post("quotes")
  @RequireRoles("sales", "company_admin")
  @HttpCode(201)
  @ApiOperation({ summary: "Create a quote (sales or company_admin)" })
  createQuote(
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.sales.createQuote(tenantId, body, actorOf(req));
  }

  @Get("quotes/:quoteId")
  @ApiOperation({ summary: "Get one quote" })
  getQuote(@Param("tenantId") tenantId: string, @Param("quoteId") quoteId: string) {
    return this.sales.getQuote(tenantId, quoteId);
  }

  @Post("quotes/:quoteId/confirm")
  @RequireRoles("sales", "company_admin")
  @HttpCode(200)
  @ApiOperation({ summary: "Confirm a quote (sales or company_admin)" })
  confirmQuote(@Param("tenantId") tenantId: string, @Param("quoteId") quoteId: string) {
    return this.sales.confirmQuote(tenantId, quoteId);
  }

  // -- orders ------------------------------------------------------------

  @Get("orders")
  @ApiOperation({ summary: "List sales orders of a tenant" })
  listOrders(@Param("tenantId") tenantId: string) {
    return this.sales.listOrders(tenantId);
  }

  @Post("orders")
  @RequireRoles("sales", "company_admin")
  @HttpCode(201)
  @ApiOperation({ summary: "Create a sales order (sales or company_admin)" })
  createOrder(
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.sales.createOrder(tenantId, body, actorOf(req));
  }

  @Get("orders/:orderId")
  @ApiOperation({ summary: "Get one sales order with its lines" })
  getOrder(@Param("tenantId") tenantId: string, @Param("orderId") orderId: string) {
    return this.sales.getOrder(tenantId, orderId);
  }

  @Post("orders/:orderId/confirm")
  @RequireRoles("sales", "company_admin")
  @HttpCode(200)
  @ApiOperation({ summary: "Confirm an order — starts the reserve/pay saga" })
  confirmOrder(@Param("tenantId") tenantId: string, @Param("orderId") orderId: string) {
    return this.sales.confirmOrder(tenantId, orderId);
  }

  @Patch("orders/:orderId")
  @RequireRoles("company_admin")
  @ApiOperation({ summary: "Revise an order — creates a new revision (company_admin only)" })
  reviseOrder(
    @Param("tenantId") tenantId: string,
    @Param("orderId") orderId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.sales.reviseOrder(tenantId, orderId, body, actorOf(req));
  }

  @Post("orders/:orderId/ship")
  @RequireRoles("warehouse", "company_admin")
  @HttpCode(200)
  @ApiOperation({ summary: "Ship one line (warehouse or company_admin, idempotent)" })
  shipOrder(
    @Param("tenantId") tenantId: string,
    @Param("orderId") orderId: string,
    @Body() body: unknown,
    @Headers("authorization") authorization: string | undefined,
    @Headers("x-idempotency-key") idempotencyKey: string | undefined,
  ) {
    const bearerToken = (authorization ?? "").replace(/^Bearer\s+/i, "");
    return this.sales.shipOrder(tenantId, orderId, body, bearerToken, idempotencyKey);
  }

  @Post("orders/:orderId/close")
  @RequireRoles("company_admin")
  @HttpCode(200)
  @ApiOperation({ summary: "Close an order (company_admin only)" })
  closeOrder(@Param("tenantId") tenantId: string, @Param("orderId") orderId: string) {
    return this.sales.closeOrder(tenantId, orderId);
  }

  @Post("orders/:orderId/cancel")
  @RequireRoles("company_admin")
  @HttpCode(200)
  @ApiOperation({ summary: "Cancel an order (company_admin only)" })
  cancelOrder(@Param("tenantId") tenantId: string, @Param("orderId") orderId: string) {
    return this.sales.cancelOrder(tenantId, orderId);
  }

  @Get("orders/:orderId/revisions")
  @ApiOperation({ summary: "List revisions of an order" })
  listRevisions(@Param("tenantId") tenantId: string, @Param("orderId") orderId: string) {
    return this.sales.listRevisions(tenantId, orderId);
  }

  @Get("orders/:orderId/revisions/:rev")
  @ApiOperation({ summary: "Get one revision snapshot (immutable)" })
  getRevision(
    @Param("tenantId") tenantId: string,
    @Param("orderId") orderId: string,
    @Param("rev") rev: string,
  ) {
    return this.sales.getRevision(tenantId, orderId, Number(rev));
  }

  // -- audit -------------------------------------------------------------

  @Get("audit")
  @ApiOperation({ summary: "List orders audit entries (optionally by resource)" })
  listAudit(
    @Param("tenantId") tenantId: string,
    @Query("resourceId") resourceId?: string,
    @Query("limit") limit?: string,
  ) {
    const parsed = limit ? Number.parseInt(limit, 10) : 100;
    return this.sales.listAudit(tenantId, resourceId, Number.isNaN(parsed) ? 100 : parsed);
  }

  // -- demands -----------------------------------------------------------

  @Get("demands")
  @ApiOperation({ summary: "List demands of a tenant (optionally by order)" })
  listDemands(@Param("tenantId") tenantId: string, @Query("orderId") orderId?: string) {
    return this.sales.listDemands(tenantId, orderId);
  }
}
