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
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse } from "@nestjs/swagger";
import { TenantAuthGuard } from "../auth/tenant-auth.guard";
import { ProductionService, type ProductionActor } from "./production.service";

/**
 * Production role check (M4), enforced here like QC does: writes require
 * the `production` role or `company_admin`; reads are open to any member
 * of the tenant. The guard attaches `membership` and `userId`.
 */
export const PRODUCTION_WRITE_ROLES = ["company_admin", "production"] as const;

type AuthedRequest = {
  membership?: { userId: string; tenantId: string; role: string };
  userId?: string;
};

function actorOf(req: AuthedRequest): ProductionActor {
  const membership = req.membership;
  if (!membership) {
    throw new HttpException(
      { code: "NOT_MEMBER", message: "not a member of this tenant" },
      HttpStatus.FORBIDDEN,
    );
  }
  return { userId: req.userId ?? membership.userId, role: membership.role };
}

function assertProductionWrite(req: AuthedRequest): ProductionActor {
  const actor = actorOf(req);
  if (!(PRODUCTION_WRITE_ROLES as readonly string[]).includes(actor.role)) {
    throw new HttpException(
      { code: "ROLE_FORBIDDEN", message: "production or company_admin role required" },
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
 * Production (manufacturing service, M4): machines, work orders,
 * planning, allocation/consumption/produce, serial traceability.
 * Tenant-scoped by the :tenantId URL path.
 */
@Controller("api/v1/tenants/:tenantId")
@UseGuards(TenantAuthGuard)
export class ProductionController {
  constructor(
    @Inject(ProductionService)
    private readonly production: ProductionService,
  ) {}

  @Post("machines")
  @HttpCode(201)
  @ApiOperation({ summary: "Create a machine (production or company_admin)" })
  @ApiResponse({ status: 201, description: "Machine created." })
  createMachine(
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.production.createMachine(tenantId, body, assertProductionWrite(req));
  }

  @Get("machines")
  @ApiOperation({ summary: "List machines of a tenant (any member)" })
  listMachines(@Param("tenantId") tenantId: string) {
    return this.production.listMachines(tenantId);
  }

  @Get("machines/:machineId")
  @ApiOperation({ summary: "Get a machine (any member)" })
  getMachine(@Param("tenantId") tenantId: string, @Param("machineId") machineId: string) {
    return this.production.getMachine(tenantId, machineId);
  }

  @Post("machines/:machineId/failure")
  @HttpCode(200)
  @ApiOperation({ summary: "Record a machine failure; pauses the running job" })
  machineFailure(
    @Param("tenantId") tenantId: string,
    @Param("machineId") machineId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.production.machineFailure(tenantId, machineId, body, assertProductionWrite(req));
  }

  @Post("machines/:machineId/repair")
  @HttpCode(200)
  @ApiOperation({ summary: "Repair a machine back to active" })
  repairMachine(
    @Param("tenantId") tenantId: string,
    @Param("machineId") machineId: string,
    @Req() req: AuthedRequest,
  ) {
    return this.production.repairMachine(tenantId, machineId, assertProductionWrite(req));
  }

  @Post("production/plans")
  @HttpCode(201)
  @ApiOperation({ summary: "Plan work orders from uncovered confirmed-order demand" })
  @ApiResponse({ status: 201, description: "Created work orders and skipped demand." })
  planProduction(
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.production.planProduction(
      tenantId,
      body,
      assertProductionWrite(req),
      bearerOf(authorization),
    );
  }

  @Post("work-orders")
  @HttpCode(201)
  @ApiOperation({ summary: "Create a work order manually, pinning the latest BOM version" })
  createWorkOrder(
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.production.createWorkOrder(tenantId, body, assertProductionWrite(req));
  }

  @Get("work-orders")
  @ApiOperation({ summary: "List work orders (?status,machineId,itemId)" })
  listWorkOrders(
    @Param("tenantId") tenantId: string,
    @Query("status") status: string | undefined,
    @Query("machineId") machineId: string | undefined,
    @Query("itemId") itemId: string | undefined,
  ) {
    return this.production.listWorkOrders(tenantId, { status, machineId, itemId });
  }

  @Get("work-orders/:workOrderId")
  @ApiOperation({ summary: "Get a work order with materials and allocations" })
  getWorkOrder(@Param("tenantId") tenantId: string, @Param("workOrderId") workOrderId: string) {
    return this.production.getWorkOrder(tenantId, workOrderId);
  }

  @Post("work-orders/:workOrderId/schedule")
  @HttpCode(200)
  @ApiOperation({ summary: "Schedule a work order on a machine window (overlap -> 409)" })
  scheduleWorkOrder(
    @Param("tenantId") tenantId: string,
    @Param("workOrderId") workOrderId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.production.scheduleWorkOrder(
      tenantId,
      workOrderId,
      body,
      assertProductionWrite(req),
    );
  }

  @Post("work-orders/:workOrderId/start")
  @HttpCode(200)
  @ApiOperation({ summary: "Start/resume a work order on a machine" })
  startWorkOrder(
    @Param("tenantId") tenantId: string,
    @Param("workOrderId") workOrderId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.production.startWorkOrder(tenantId, workOrderId, body, assertProductionWrite(req));
  }

  @Post("work-orders/:workOrderId/allocate")
  @HttpCode(200)
  @ApiOperation({ summary: "Allocate material lots from inventory" })
  allocateMaterials(
    @Param("tenantId") tenantId: string,
    @Param("workOrderId") workOrderId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.production.allocateMaterials(
      tenantId,
      workOrderId,
      body,
      assertProductionWrite(req),
      bearerOf(authorization),
    );
  }

  @Post("work-orders/:workOrderId/material-events")
  @HttpCode(200)
  @ApiOperation({ summary: "Record consume/scrap/return against allocations" })
  materialEvents(
    @Param("tenantId") tenantId: string,
    @Param("workOrderId") workOrderId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.production.materialEvents(
      tenantId,
      workOrderId,
      body,
      assertProductionWrite(req),
      bearerOf(authorization),
    );
  }

  @Post("work-orders/:workOrderId/produce")
  @HttpCode(200)
  @ApiOperation({ summary: "Produce units: finished stock + serials with consumed lots" })
  produce(
    @Param("tenantId") tenantId: string,
    @Param("workOrderId") workOrderId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.production.produce(
      tenantId,
      workOrderId,
      body,
      assertProductionWrite(req),
      bearerOf(authorization),
    );
  }

  @Post("work-orders/:workOrderId/complete")
  @HttpCode(200)
  @ApiOperation({ summary: "Complete a work order if quantities reconcile" })
  completeWorkOrder(
    @Param("tenantId") tenantId: string,
    @Param("workOrderId") workOrderId: string,
    @Req() req: AuthedRequest,
  ) {
    return this.production.completeWorkOrder(tenantId, workOrderId, assertProductionWrite(req));
  }

  @Post("work-orders/:workOrderId/move")
  @HttpCode(200)
  @ApiOperation({ summary: "Move a paused/planned/scheduled work order to another machine" })
  moveWorkOrder(
    @Param("tenantId") tenantId: string,
    @Param("workOrderId") workOrderId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.production.moveWorkOrder(tenantId, workOrderId, body, assertProductionWrite(req));
  }

  @Post("work-orders/:workOrderId/cancel")
  @HttpCode(200)
  @ApiOperation({ summary: "Cancel the unproduced remainder; produced history stays" })
  cancelWorkOrder(
    @Param("tenantId") tenantId: string,
    @Param("workOrderId") workOrderId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Headers("authorization") authorization: string | undefined,
  ) {
    return this.production.cancelWorkOrder(
      tenantId,
      workOrderId,
      body,
      assertProductionWrite(req),
      bearerOf(authorization),
    );
  }

  @Get("serials/:serial")
  @ApiOperation({ summary: "Look up a serial: work order + consumed lots" })
  getSerial(@Param("tenantId") tenantId: string, @Param("serial") serial: string) {
    return this.production.getSerial(tenantId, serial);
  }

  @Get("lots/:lotId/serials")
  @ApiOperation({ summary: "Serials that consumed a material lot" })
  listLotSerials(@Param("tenantId") tenantId: string, @Param("lotId") lotId: string) {
    return this.production.listLotSerials(tenantId, lotId);
  }

  @Get("production/audit")
  @ApiOperation({ summary: "List production audit entries (any member)" })
  listAudit(@Param("tenantId") tenantId: string, @Query("limit") limit: string | undefined) {
    const parsed = limit ? Number.parseInt(limit, 10) : 100;
    return this.production.listAudit(tenantId, Number.isNaN(parsed) ? 100 : parsed);
  }
}
