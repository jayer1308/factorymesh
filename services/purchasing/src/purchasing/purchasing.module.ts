import { Module } from "@nestjs/common";
import { Pool } from "pg";
import { fetchMembership } from "../auth/membership-client";
import {
  DEFAULT_TOKEN_VALIDATOR,
  MEMBERSHIP_CLIENT,
  TOKEN_VALIDATOR,
  TenantAuthGuard,
} from "../auth/tenant-auth.guard";
import { OutboxRelayService } from "../events/outbox-relay.service";
import { PurchasingController } from "./purchasing.controller";
import {
  defaultInventoryClient,
  INVENTORY_CLIENT,
  PG_POOL,
  PurchasingService,
} from "./purchasing.service";

@Module({
  controllers: [PurchasingController],
  providers: [
    PurchasingService,
    TenantAuthGuard,
    OutboxRelayService,
    {
      provide: PG_POOL,
      useFactory: () => new Pool({ connectionString: process.env.DATABASE_URL, max: 5 }),
    },
    { provide: TOKEN_VALIDATOR, useValue: DEFAULT_TOKEN_VALIDATOR },
    {
      provide: MEMBERSHIP_CLIENT,
      useValue: (tenantId: string, token: string) => fetchMembership(tenantId, token),
    },
    { provide: INVENTORY_CLIENT, useValue: defaultInventoryClient },
  ],
})
export class PurchasingModule {}
