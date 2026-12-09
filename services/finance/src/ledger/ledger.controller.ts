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
import { ApiOperation, ApiResponse } from "@nestjs/swagger";
import { RequireRoles, TenantAuthGuard } from "../auth/tenant-auth.guard";
import { LedgerService } from "./ledger.service";

/**
 * Money ledger routes (finance service, M5). Tenant-scoped by the
 * :tenantId URL path; the guard validates the Keycloak token, checks
 * platform membership and enforces roles: finance/sales/company_admin
 * create collections and refund requests, finance/company_admin
 * approve or reject refunds, every member may read. Amounts are VND
 * whole dong.
 */

interface AuthedRequest {
  membership?: { userId: string; tenantId: string; role: string };
  userId?: string;
}

function actorId(req: AuthedRequest): string | null {
  return req.userId ?? req.membership?.userId ?? null;
}

function bearerToken(authorization: string | undefined): string {
  return authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length).trim() : "";
}

@Controller("api/v1/tenants/:tenantId")
@UseGuards(TenantAuthGuard)
export class LedgerController {
  constructor(
    @Inject(LedgerService)
    private readonly ledger: LedgerService,
  ) {}

  @Post("collections")
  @RequireRoles("finance", "sales", "company_admin")
  @HttpCode(201)
  @ApiOperation({ summary: "Take a deposit/partial collection (simulated provider)" })
  @ApiResponse({ status: 201, description: "Collection created." })
  @ApiResponse({ status: 409, description: "Over-collection or idempotency conflict." })
  @ApiResponse({ status: 504, description: "Provider accepted but timed out; retry to reconcile." })
  createCollection(
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
    @Headers("authorization") authorization: string | undefined,
    @Req() req: AuthedRequest,
  ) {
    return this.ledger.createCollection(tenantId, body, bearerToken(authorization), actorId(req));
  }

  @Get("collections")
  @ApiOperation({ summary: "List collections (optional ?orderId= filter)" })
  listCollections(@Param("tenantId") tenantId: string, @Query("orderId") orderId?: string) {
    return this.ledger.listCollections(tenantId, orderId || undefined);
  }

  @Get("collections/:collectionId")
  @ApiOperation({ summary: "Get one collection" })
  getCollection(@Param("tenantId") tenantId: string, @Param("collectionId") collectionId: string) {
    return this.ledger.getCollection(tenantId, collectionId);
  }

  @Get("finance/orders/:orderId/money-summary")
  @ApiOperation({ summary: "Per-order money state derived from the append-only ledger" })
  moneySummary(@Param("tenantId") tenantId: string, @Param("orderId") orderId: string) {
    return this.ledger.moneySummary(tenantId, orderId);
  }

  @Post("refunds")
  @RequireRoles("finance", "sales", "company_admin")
  @HttpCode(201)
  @ApiOperation({ summary: "Request a refund (pending until approved; no money moves)" })
  @ApiResponse({ status: 201, description: "Refund requested (pending)." })
  createRefund(
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.ledger.createRefund(tenantId, body, actorId(req));
  }

  @Get("refunds")
  @ApiOperation({ summary: "List refunds (optional ?orderId= filter)" })
  listRefunds(@Param("tenantId") tenantId: string, @Query("orderId") orderId?: string) {
    return this.ledger.listRefunds(tenantId, orderId || undefined);
  }

  @Get("refunds/:refundId")
  @ApiOperation({ summary: "Get one refund" })
  getRefund(@Param("tenantId") tenantId: string, @Param("refundId") refundId: string) {
    return this.ledger.getRefund(tenantId, refundId);
  }

  @Post("refunds/:refundId/approve")
  @RequireRoles("finance", "company_admin")
  @HttpCode(200)
  @ApiOperation({ summary: "Approve a refund (money moves; capped at refundable balance)" })
  @ApiResponse({ status: 409, description: "Refund exceeds the refundable balance." })
  approveRefund(
    @Param("tenantId") tenantId: string,
    @Param("refundId") refundId: string,
    @Req() req: AuthedRequest,
  ) {
    return this.ledger.approveRefund(tenantId, refundId, actorId(req));
  }

  @Post("refunds/:refundId/reject")
  @RequireRoles("finance", "company_admin")
  @HttpCode(200)
  @ApiOperation({ summary: "Reject a pending refund (no money moves)" })
  rejectRefund(
    @Param("tenantId") tenantId: string,
    @Param("refundId") refundId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.ledger.rejectRefund(tenantId, refundId, body, actorId(req));
  }
}

/**
 * Simulated payment webhook. PUBLIC — no tenant auth; the
 * x-simulated-signature HMAC is the authentication. Mounted both at
 * /api/v1/payments/webhooks/simulated and under the tenant path
 * /api/v1/tenants/:tenantId/payments/webhooks/simulated (the body
 * tenant must match the route tenant on the latter).
 */
@Controller(["api/v1", "api/v1/tenants/:tenantId"])
export class SimulatedWebhookController {
  constructor(
    @Inject(LedgerService)
    private readonly ledger: LedgerService,
  ) {}

  @Post("payments/webhooks/simulated")
  @HttpCode(200)
  @ApiOperation({ summary: "Simulated provider webhook (HMAC-signed, replay-proof)" })
  @ApiResponse({ status: 200, description: "{status: processed|duplicate|ignored}" })
  @ApiResponse({ status: 401, description: "Bad signature (refused + audited)." })
  @ApiResponse({ status: 400, description: "Amount/currency/object mismatch (refused + audited)." })
  webhook(
    @Param("tenantId") tenantId: string | undefined,
    @Body() body: unknown,
    @Headers("x-simulated-signature") signature: string | undefined,
  ) {
    return this.ledger.handleSimulatedWebhook(body, signature, tenantId || undefined);
  }
}
