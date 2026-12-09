import { Module } from "@nestjs/common";
import { Pool } from "pg";
import { fetchMembership } from "../auth/membership-client";
import {
  DEFAULT_TOKEN_VALIDATOR,
  MEMBERSHIP_CLIENT,
  TOKEN_VALIDATOR,
  TenantAuthGuard,
} from "../auth/tenant-auth.guard";
import { DEFAULT_PRODUCTION_CLIENT, PRODUCTION_CLIENT } from "./production-client";
import { ProductionController } from "./production.controller";
import { PRODUCTION_PG_POOL, ProductionService } from "./production.service";

@Module({
  controllers: [ProductionController],
  providers: [
    ProductionService,
    TenantAuthGuard,
    {
      provide: PRODUCTION_PG_POOL,
      useFactory: () => new Pool({ connectionString: process.env.DATABASE_URL, max: 5 }),
    },
    { provide: TOKEN_VALIDATOR, useValue: DEFAULT_TOKEN_VALIDATOR },
    {
      provide: MEMBERSHIP_CLIENT,
      useValue: (tenantId: string, token: string) => fetchMembership(tenantId, token),
    },
    { provide: PRODUCTION_CLIENT, useValue: DEFAULT_PRODUCTION_CLIENT },
  ],
})
export class ProductionModule {}
