import { Module } from "@nestjs/common";
import { Pool } from "pg";
import { fetchMembership } from "../auth/membership-client";
import {
  DEFAULT_TOKEN_VALIDATOR,
  MEMBERSHIP_CLIENT,
  TOKEN_VALIDATOR,
  TenantAuthGuard,
} from "../auth/tenant-auth.guard";
import { DEFAULT_PURCHASING_CLIENT, PURCHASING_CLIENT } from "./purchasing-client";
import { QcController } from "./qc.controller";
import { QC_PG_POOL, QcService } from "./qc.service";

@Module({
  controllers: [QcController],
  providers: [
    QcService,
    TenantAuthGuard,
    {
      provide: QC_PG_POOL,
      useFactory: () => new Pool({ connectionString: process.env.DATABASE_URL, max: 5 }),
    },
    { provide: TOKEN_VALIDATOR, useValue: DEFAULT_TOKEN_VALIDATOR },
    {
      provide: MEMBERSHIP_CLIENT,
      useValue: (tenantId: string, token: string) => fetchMembership(tenantId, token),
    },
    { provide: PURCHASING_CLIENT, useValue: DEFAULT_PURCHASING_CLIENT },
  ],
})
export class QcModule {}
