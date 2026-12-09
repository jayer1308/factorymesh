import { Module } from "@nestjs/common";
import { Pool } from "pg";
import { fetchMembership } from "../auth/membership-client";
import {
  DEFAULT_TOKEN_VALIDATOR,
  MEMBERSHIP_CLIENT,
  TOKEN_VALIDATOR,
  TenantAuthGuard,
} from "../auth/tenant-auth.guard";
import { DEFAULT_RECALL_CLIENT, RECALL_CLIENT } from "./recall-client";
import { RecallController } from "./recall.controller";
import { RECALL_PG_POOL, RecallService } from "./recall.service";

@Module({
  controllers: [RecallController],
  providers: [
    RecallService,
    TenantAuthGuard,
    {
      provide: RECALL_PG_POOL,
      useFactory: () => new Pool({ connectionString: process.env.DATABASE_URL, max: 5 }),
    },
    { provide: TOKEN_VALIDATOR, useValue: DEFAULT_TOKEN_VALIDATOR },
    {
      provide: MEMBERSHIP_CLIENT,
      useValue: (tenantId: string, token: string) => fetchMembership(tenantId, token),
    },
    { provide: RECALL_CLIENT, useValue: DEFAULT_RECALL_CLIENT },
  ],
})
export class RecallModule {}
