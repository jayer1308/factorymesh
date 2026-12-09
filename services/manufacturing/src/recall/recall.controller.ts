import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse } from "@nestjs/swagger";
import { TenantAuthGuard } from "../auth/tenant-auth.guard";
import { RecallService, type RecallActor } from "./recall.service";

/**
 * Recall role checks (M7), enforced here like production/QC: declaring
 * a lot faulty is company_admin/production/quality; receiving a return
 * is warehouse/company_admin/sales/production; requesting a refund is
 * finance/company_admin/sales; reads are open to any member. The guard
 * attaches `membership` and `userId`.
 */
export const RECALL_DECLARE_ROLES = ["company_admin", "production", "quality"] as const;
export const RECALL_DISPOSITION_ROLES = ["company_admin", "production", "quality"] as const;
export const RECALL_RETURN_ROLES = ["warehouse", "company_admin", "sales", "production"] as const;
export const RECALL_REFUND_ROLES = ["finance", "company_admin", "sales"] as const;

type AuthedRequest = {
  membership?: { userId: string; tenantId: string; role: string };
  userId?: string;
};

function actorOf(req: AuthedRequest): RecallActor {
  const membership = req.membership;
  if (!membership) {
    throw new HttpException(
      { code: "NOT_MEMBER", message: "not a member of this tenant" },
      HttpStatus.FORBIDDEN,
    );
  }
  return { userId: req.userId ?? membership.userId, role: membership.role };
}

function assertRoles(req: AuthedRequest, roles: readonly string[], label: string): RecallActor {
  const actor = actorOf(req);
  if (!roles.includes(actor.role)) {
    throw new HttpException(
      { code: "ROLE_FORBIDDEN", message: `${label} role required` },
      HttpStatus.FORBIDDEN,
    );
  }
  return actor;
}

/** Strip the "Bearer " prefix; the raw token is forwarded upstream. */
function bearerOf(authorization: string | undefined): string {
  return (authorization ?? "").replace(/^Bearer\s+/i, "");
}

/**
 * Recall (manufacturing service, M7): declare a faulty lot, list/get
 * cases grouped by order/shipment/customer, receive returns into
 * quarantine, request refunds. Tenant-scoped by the :tenantId path.
 */
@Controller("api/v1/tenants/:tenantId")
@UseGuards(TenantAuthGuard)
export class RecallController {
  constructor(
    @Inject(RecallService)
    private readonly recall: RecallService,
  ) {}

  @Post("recalls")
  @HttpCode(201)
  @ApiOperation({ summary: "Declare a lot faulty, opening a recall case" })
  @ApiResponse({ status: 201, description: "Recall case (replay returns the open case)." })
  declareRecall(
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.recall.declareRecall(
      tenantId,
      body,
      assertRoles(req, RECALL_DECLARE_ROLES, "company_admin, production or quality"),
      bearerOf(authorization),
    );
  }

  @Get("recalls")
  @ApiOperation({ summary: "List recall cases with serials and groups (any member)" })
  listRecalls(@Param("tenantId") tenantId: string, @Req() req: AuthedRequest) {
    actorOf(req);
    return this.recall.listRecalls(tenantId);
  }

  @Get("recalls/:recallId")
  @ApiOperation({ summary: "Get a recall case with serials and groups (any member)" })
  getRecall(
    @Param("tenantId") tenantId: string,
    @Param("recallId") recallId: string,
    @Req() req: AuthedRequest,
  ) {
    actorOf(req);
    return this.recall.getRecall(tenantId, recallId);
  }

  @Post("recalls/:recallId/returns")
  @HttpCode(201)
  @ApiOperation({ summary: "Receive an affected serial back into quarantine" })
  @ApiResponse({ status: 201, description: "Return linked to the recall case." })
  createReturn(
    @Param("tenantId") tenantId: string,
    @Param("recallId") recallId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.recall.createReturn(
      tenantId,
      recallId,
      body,
      assertRoles(req, RECALL_RETURN_ROLES, "warehouse, company_admin, sales or production"),
      bearerOf(authorization),
    );
  }

  @Post("recalls/dispositions")
  @HttpCode(200)
  @ApiOperation({ summary: "Mark a returned recalled serial disposed (scrap/repair)" })
  @ApiResponse({ status: 200, description: "Serial disposed in every containing case." })
  recordDisposition(
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.recall.recordDisposition(
      tenantId,
      body,
      assertRoles(req, RECALL_DISPOSITION_ROLES, "company_admin, production or quality"),
    );
  }

  @Post("recalls/:recallId/refunds")
  @HttpCode(201)
  @ApiOperation({ summary: "Request a refund for an affected order" })
  @ApiResponse({ status: 201, description: "Refund requested through Finance." })
  createRefund(
    @Param("tenantId") tenantId: string,
    @Param("recallId") recallId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.recall.createRefund(
      tenantId,
      recallId,
      body,
      assertRoles(req, RECALL_REFUND_ROLES, "finance, company_admin or sales"),
      bearerOf(authorization),
    );
  }
}
