import {
  Body,
  Controller,
  Get,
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
import { RequireRoles, TenantAuthGuard } from "../auth/tenant-auth.guard";
import { TelemetryService, parseLimit, type TelemetryActor } from "./telemetry.service";

/**
 * Telemetry write roles (M6): device registration, threshold rules and
 * ticket resolve/close require `production` or `company_admin`; reads
 * are open to any member of the tenant. Enforced by the guard's
 * @RequireRoles metadata (finance pattern).
 */
export const TELEMETRY_WRITE_ROLES = ["company_admin", "production"] as const;

type AuthedRequest = {
  membership?: { userId: string; tenantId: string; role: string };
  userId?: string;
};

function actorOf(req: AuthedRequest): TelemetryActor {
  const membership = req.membership;
  if (!membership) {
    throw new HttpException(
      { code: "NOT_MEMBER", message: "not a member of this tenant" },
      HttpStatus.FORBIDDEN,
    );
  }
  return { userId: req.userId ?? membership.userId, role: membership.role };
}

/**
 * Telemetry & maintenance (M6): devices, readings/state, stats,
 * quarantine, versioned threshold rules, maintenance tickets, audit.
 * Tenant-scoped by the :tenantId URL path.
 */
@Controller("api/v1/tenants/:tenantId/telemetry")
@UseGuards(TenantAuthGuard)
export class TelemetryController {
  constructor(
    @Inject(TelemetryService)
    private readonly telemetry: TelemetryService,
  ) {}

  @Post("devices")
  @HttpCode(201)
  @RequireRoles(...TELEMETRY_WRITE_ROLES)
  @ApiOperation({ summary: "Register a device (production or company_admin)" })
  @ApiResponse({ status: 201, description: "Device registered." })
  @ApiResponse({ status: 409, description: "DEVICE_EXISTS." })
  registerDevice(
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.telemetry.registerDevice(tenantId, body, actorOf(req));
  }

  @Get("devices")
  @ApiOperation({ summary: "List registered devices (any member)" })
  listDevices(@Param("tenantId") tenantId: string) {
    return this.telemetry.listDevices(tenantId);
  }

  @Get("devices/:deviceId/state")
  @ApiOperation({ summary: "Current device state (any member)" })
  @ApiResponse({ status: 404, description: "NO_STATE — no reading stored yet." })
  getDeviceState(@Param("tenantId") tenantId: string, @Param("deviceId") deviceId: string) {
    return this.telemetry.getDeviceState(tenantId, deviceId);
  }

  @Get("devices/:deviceId/readings")
  @ApiOperation({ summary: "Reading history, measured order (any member)" })
  listReadings(
    @Param("tenantId") tenantId: string,
    @Param("deviceId") deviceId: string,
    @Query("limit") limit: string | undefined,
  ) {
    return this.telemetry.listReadings(tenantId, deviceId, parseLimit(limit, 500, 5000));
  }

  @Get("stats")
  @ApiOperation({ summary: "Ingestion counters: devices/readings/duplicates/quarantine/tickets" })
  getStats(@Param("tenantId") tenantId: string) {
    return this.telemetry.getStats(tenantId);
  }

  @Get("quarantine")
  @ApiOperation({ summary: "Quarantined invalid messages for this tenant (any member)" })
  listQuarantine(@Param("tenantId") tenantId: string, @Query("limit") limit: string | undefined) {
    return this.telemetry.listQuarantine(tenantId, parseLimit(limit, 500, 5000));
  }

  @Post("threshold-rules")
  @HttpCode(201)
  @RequireRoles(...TELEMETRY_WRITE_ROLES)
  @ApiOperation({ summary: "Append a threshold rule version (production or company_admin)" })
  @ApiResponse({ status: 201, description: "Rule version created." })
  createThresholdRule(
    @Param("tenantId") tenantId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.telemetry.createThresholdRule(tenantId, body, actorOf(req));
  }

  @Get("threshold-rules")
  @ApiOperation({ summary: "All threshold rule versions, code/version order (any member)" })
  listThresholdRules(@Param("tenantId") tenantId: string) {
    return this.telemetry.listThresholdRules(tenantId);
  }

  @Get("tickets")
  @ApiOperation({ summary: "Maintenance tickets, newest first, optional ?status= (any member)" })
  listTickets(@Param("tenantId") tenantId: string, @Query("status") status: string | undefined) {
    return this.telemetry.listTickets(tenantId, status);
  }

  @Post("tickets/:ticketId/resolve")
  @HttpCode(200)
  @RequireRoles(...TELEMETRY_WRITE_ROLES)
  @ApiOperation({ summary: "Resolve a ticket (production or company_admin, idempotent)" })
  @ApiResponse({ status: 409, description: "TICKET_CLOSED." })
  resolveTicket(
    @Param("tenantId") tenantId: string,
    @Param("ticketId") ticketId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.telemetry.resolveTicket(tenantId, ticketId, body, actorOf(req));
  }

  @Post("tickets/:ticketId/close")
  @HttpCode(200)
  @RequireRoles(...TELEMETRY_WRITE_ROLES)
  @ApiOperation({ summary: "Close a ticket (production or company_admin, idempotent)" })
  closeTicket(
    @Param("tenantId") tenantId: string,
    @Param("ticketId") ticketId: string,
    @Body() body: unknown,
    @Req() req: AuthedRequest,
  ) {
    return this.telemetry.closeTicket(tenantId, ticketId, body, actorOf(req));
  }

  @Get("audit")
  @ApiOperation({ summary: "Telemetry audit entries (any member)" })
  listAudit(@Param("tenantId") tenantId: string, @Query("limit") limit: string | undefined) {
    return this.telemetry.listAudit(tenantId, parseLimit(limit, 100, 500));
  }
}
