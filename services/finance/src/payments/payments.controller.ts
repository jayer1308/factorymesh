import { Body, Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiResponse } from "@nestjs/swagger";
import { RequireRoles, TenantAuthGuard } from "../auth/tenant-auth.guard";
import { PaymentsService } from "./payments.service";

/**
 * Payments (finance service). All routes are tenant-scoped by the
 * :tenantId URL path; the guard validates the Keycloak token, checks
 * platform membership (no caching) and enforces roles: sales,
 * company_admin and finance may create payments; every member may read.
 * M2 payments use the simulated adapter (real payment is M5).
 */
@Controller("api/v1/tenants/:tenantId/payments")
@UseGuards(TenantAuthGuard)
export class PaymentsController {
  constructor(
    @Inject(PaymentsService)
    private readonly payments: PaymentsService,
  ) {}

  @Post()
  @RequireRoles("sales", "company_admin", "finance")
  @HttpCode(201)
  @ApiOperation({ summary: "Create a payment (simulated adapter, status paid)" })
  @ApiResponse({ status: 201, description: "Payment created (paid)." })
  create(@Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.payments.createPayment(tenantId, body);
  }

  @Get(":paymentId")
  @ApiOperation({ summary: "Get one payment" })
  @ApiResponse({ status: 200, description: "The payment." })
  get(@Param("tenantId") tenantId: string, @Param("paymentId") paymentId: string) {
    return this.payments.getPayment(tenantId, paymentId);
  }
}
