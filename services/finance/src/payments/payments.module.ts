import { Module } from "@nestjs/common";
import { Pool } from "pg";
import { fetchMembership } from "../auth/membership-client";
import {
  DEFAULT_TOKEN_VALIDATOR,
  MEMBERSHIP_CLIENT,
  TOKEN_VALIDATOR,
  TenantAuthGuard,
} from "../auth/tenant-auth.guard";
import { FinanceEventsConsumerService } from "../events/finance-events-consumer.service";
import { OutboxRelayService } from "../events/outbox-relay.service";
import { LedgerController, SimulatedWebhookController } from "../ledger/ledger.controller";
import { LedgerService } from "../ledger/ledger.service";
import { DEFAULT_ORDERS_CLIENT, ORDERS_CLIENT } from "../ledger/orders-client";
import { PaymentsController } from "./payments.controller";
import { PaymentsService, PG_POOL } from "./payments.service";

@Module({
  controllers: [PaymentsController, LedgerController, SimulatedWebhookController],
  providers: [
    PaymentsService,
    LedgerService,
    { provide: ORDERS_CLIENT, useValue: DEFAULT_ORDERS_CLIENT },
    TenantAuthGuard,
    OutboxRelayService,
    FinanceEventsConsumerService,
    {
      provide: PG_POOL,
      useFactory: () => new Pool({ connectionString: process.env.DATABASE_URL, max: 5 }),
    },
    { provide: TOKEN_VALIDATOR, useValue: DEFAULT_TOKEN_VALIDATOR },
    {
      provide: MEMBERSHIP_CLIENT,
      useValue: (tenantId: string, token: string) => fetchMembership(tenantId, token),
    },
  ],
})
export class PaymentsModule {}
