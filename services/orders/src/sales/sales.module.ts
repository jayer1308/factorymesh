import { Module } from "@nestjs/common";
import { Pool } from "pg";
import { fetchMembership } from "../auth/membership-client";
import {
  DEFAULT_TOKEN_VALIDATOR,
  MEMBERSHIP_CLIENT,
  TOKEN_VALIDATOR,
  TenantAuthGuard,
} from "../auth/tenant-auth.guard";
import { OrdersEventsConsumerService } from "../events/orders-events-consumer.service";
import { OutboxRelayService } from "../events/outbox-relay.service";
import { PG_POOL } from "../partners/partners.service";
import { SagaSweeperService } from "../saga/saga-sweeper.service";
import { SalesController } from "./sales.controller";
import { defaultInventoryClient, INVENTORY_CLIENT, SalesService } from "./sales.service";

@Module({
  controllers: [SalesController],
  providers: [
    SalesService,
    TenantAuthGuard,
    OutboxRelayService,
    OrdersEventsConsumerService,
    SagaSweeperService,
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
export class SalesModule {}
