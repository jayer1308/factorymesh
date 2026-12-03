import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Inject,
} from "@nestjs/common";
import { ApiOperation, ApiResponse } from "@nestjs/swagger";
import { HealthService } from "./health.service";

@Controller()
export class HealthController {
  // @Inject() with an explicit token: vitest/tsx transpile via esbuild,
  // which does not emit design:paramtypes metadata, so NestJS cannot
  // infer the constructor dependency without it. tsc builds are unaffected.
  constructor(
    @Inject(HealthService)
    private readonly healthService: HealthService,
  ) {}

  @Get("health")
  @ApiOperation({ summary: "Liveness probe (no database required)" })
  @ApiResponse({ status: 200, description: "Service is up." })
  health(): { service: string; status: string; version: string } {
    return this.healthService.check();
  }

  @Get("ready")
  @ApiOperation({ summary: "Readiness probe (requires a database SELECT 1)" })
  @ApiResponse({ status: 200, description: "Database is reachable." })
  @ApiResponse({ status: 503, description: "Database is not reachable." })
  async ready(): Promise<{ status: string }> {
    const result = await this.healthService.ready();
    if (!result.ready) {
      throw new HttpException(
        { status: "not-ready", reason: result.reason },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return { status: "ready" };
  }
}
