import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation } from "@nestjs/swagger";
import { RequireRoles, TenantAuthGuard } from "../auth/tenant-auth.guard";
import { PurchasingService, type Actor } from "./purchasing.service";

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

function bearerOf(authorization: string | undefined): string {
  return (authorization ?? "").replace(/^Bearer\s+/i, "");
}

/**
 * Purchasing (M3). All routes are tenant-scoped by the :tenantId URL
 * path; the guard validates the Keycloak token, checks platform
 * membership (no caching) and enforces the role matrix:
 * purchasing + company_admin create PRs/POs and receive/cancel;
 * company_admin + approver approve PRs; warehouse may also receive;
 * quality + company_admin decide QC and disposition (called by
 * Manufacturing's QC endpoints with the user's Bearer token forwarded);
 * company_admin + approver set the over-receipt tolerance policy
 * (GOAL-006); reads require any member.
 */
@Controller("api/v1/tenants/:tenantId")
@UseGuards(TenantAuthGuard)
export class PurchasingController {
  constructor(
    @Inject(PurchasingService)
    private readonly purchasing: PurchasingService,
  ) {}

  // -- over-receipt tolerance policy (GOAL-006) ----------------------------

  @Get("over-receipt-policy")
  @ApiOperation({ summary: "Get the tenant over-receipt tolerance policy (404 when none)" })
  getOverReceiptPolicy(@Param("tenantId") tenantId: string) {
    return this.purchasing.getOverReceiptPolicy(tenantId);
  }

  @Put("over-receipt-policy")
  @RequireRoles("company_admin", "approver")
  @HttpCode(200)
  @ApiOperation({ summary: "Create/replace the over-receipt policy (company_admin or approver)" })
  upsertOverReceiptPolicy(
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.purchasing.upsertOverReceiptPolicy(tenantId, body, actorOf(req));
  }

  // -- purchase requisitions ----------------------------------------------

  @Get("prs")
  @ApiOperation({ summary: "List purchase requisitions of a tenant" })
  listPrs(@Param("tenantId") tenantId: string) {
    return this.purchasing.listPrs(tenantId);
  }

  @Post("prs")
  @RequireRoles("purchasing", "company_admin")
  @HttpCode(201)
  @ApiOperation({ summary: "Create a purchase requisition in draft (purchasing or company_admin)" })
  createPr(@Param("tenantId") tenantId: string, @Body() body: unknown, @Req() req: AuthedRequest) {
    return this.purchasing.createPr(tenantId, body, actorOf(req));
  }

  @Get("prs/:prId")
  @ApiOperation({ summary: "Get one purchase requisition with its lines" })
  getPr(@Param("tenantId") tenantId: string, @Param("prId") prId: string) {
    return this.purchasing.getPr(tenantId, prId);
  }

  @Post("prs/:prId/approve")
  @RequireRoles("company_admin", "approver")
  @HttpCode(200)
  @ApiOperation({ summary: "Approve a draft PR (company_admin or approver)" })
  approvePr(
    @Param("tenantId") tenantId: string,
    @Param("prId") prId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.purchasing.approvePr(tenantId, prId, body, actorOf(req));
  }

  // -- purchase orders -----------------------------------------------------

  @Get("pos")
  @ApiOperation({ summary: "List purchase orders of a tenant" })
  listPos(@Param("tenantId") tenantId: string) {
    return this.purchasing.listPos(tenantId);
  }

  @Post("pos")
  @RequireRoles("purchasing", "company_admin")
  @HttpCode(201)
  @ApiOperation({ summary: "Create a PO from an approved PR (purchasing or company_admin)" })
  createPo(@Param("tenantId") tenantId: string, @Body() body: unknown, @Req() req: AuthedRequest) {
    return this.purchasing.createPo(tenantId, body, actorOf(req));
  }

  @Get("pos/:poId")
  @ApiOperation({ summary: "Get one PO with per-line ordered/received/QC/cancelled" })
  getPo(@Param("tenantId") tenantId: string, @Param("poId") poId: string) {
    return this.purchasing.getPo(tenantId, poId);
  }

  @Post("pos/:poId/receive")
  @RequireRoles("purchasing", "warehouse", "company_admin")
  @HttpCode(201)
  @ApiOperation({
    summary: "Receive goods against a PO into QC-hold (over-receipt beyond tolerance -> 400)",
  })
  receivePo(
    @Param("tenantId") tenantId: string,
    @Param("poId") poId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.purchasing.receivePo(tenantId, poId, body, actorOf(req), bearerOf(authorization));
  }

  @Post("pos/:poId/cancel")
  @RequireRoles("purchasing", "company_admin")
  @HttpCode(200)
  @ApiOperation({ summary: "Cancel unreceived quantity only; received history stays intact" })
  cancelPo(
    @Param("tenantId") tenantId: string,
    @Param("poId") poId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.purchasing.cancelPo(tenantId, poId, body, actorOf(req));
  }

  // -- receipts + incoming QC ----------------------------------------------

  @Get("receipts")
  @ApiOperation({ summary: "List receipts of a tenant (optionally by PO)" })
  listReceipts(@Param("tenantId") tenantId: string, @Query("poId") poId?: string) {
    return this.purchasing.listReceipts(tenantId, poId);
  }

  @Get("receipts/:receiptId")
  @ApiOperation({ summary: "Get one receipt with its lines" })
  getReceipt(@Param("tenantId") tenantId: string, @Param("receiptId") receiptId: string) {
    return this.purchasing.getReceipt(tenantId, receiptId);
  }

  @Post("receipts/:receiptId/qc")
  @RequireRoles("quality", "company_admin")
  @HttpCode(200)
  @ApiOperation({ summary: "Apply a QC outcome to receipt lines (called by Manufacturing QC)" })
  qcReceipt(
    @Param("tenantId") tenantId: string,
    @Param("receiptId") receiptId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.purchasing.qcReceipt(
      tenantId,
      receiptId,
      body,
      actorOf(req),
      bearerOf(authorization),
    );
  }

  @Post("receipts/:receiptId/disposition")
  @RequireRoles("quality", "company_admin")
  @HttpCode(200)
  @ApiOperation({ summary: "Return/scrap failed receipt lines (called by Manufacturing)" })
  disposeReceipt(
    @Param("tenantId") tenantId: string,
    @Param("receiptId") receiptId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.purchasing.disposeReceipt(
      tenantId,
      receiptId,
      body,
      actorOf(req),
      bearerOf(authorization),
    );
  }

  // -- audit ---------------------------------------------------------------

  @Get("audit")
  @RequireRoles("company_admin", "purchasing", "quality")
  @ApiOperation({ summary: "List purchasing audit entries (optionally by resource)" })
  listAudit(
    @Param("tenantId") tenantId: string,
    @Query("resourceId") resourceId?: string,
    @Query("limit") limit?: string,
  ) {
    const parsed = limit ? Number.parseInt(limit, 10) : 100;
    return this.purchasing.listAudit(tenantId, resourceId, Number.isNaN(parsed) ? 100 : parsed);
  }
}
