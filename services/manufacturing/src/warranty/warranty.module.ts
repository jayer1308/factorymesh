import { Module } from "@nestjs/common";
import { Pool } from "pg";
import { fetchMembership } from "../auth/membership-client";
import {
  DEFAULT_TOKEN_VALIDATOR,
  MEMBERSHIP_CLIENT,
  TOKEN_VALIDATOR,
  TenantAuthGuard,
} from "../auth/tenant-auth.guard";
import { DEFAULT_WARRANTY_CLIENT, WARRANTY_CLIENT } from "./warranty-client";
import { WarrantyController } from "./warranty.controller";
import { WARRANTY_PG_POOL, WarrantyService } from "./warranty.service";

@Module({
  controllers: [WarrantyController],
  providers: [
    WarrantyService,
    TenantAuthGuard,
    {
      provide: WARRANTY_PG_POOL,
      useFactory: () => new Pool({ connectionString: process.env.DATABASE_URL, max: 5 }),
    },
    { provide: TOKEN_VALIDATOR, useValue: DEFAULT_TOKEN_VALIDATOR },
    {
      provide: MEMBERSHIP_CLIENT,
      useValue: (tenantId: string, token: string) => fetchMembership(tenantId, token),
    },
    { provide: WARRANTY_CLIENT, useValue: DEFAULT_WARRANTY_CLIENT },
  ],
})
export class WarrantyModule {}
