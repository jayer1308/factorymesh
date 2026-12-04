import { Module } from "@nestjs/common";
import { Pool } from "pg";
import { fetchMembership } from "../auth/membership-client";
import {
  DEFAULT_TOKEN_VALIDATOR,
  MEMBERSHIP_CLIENT,
  TOKEN_VALIDATOR,
  TenantAuthGuard,
} from "../auth/tenant-auth.guard";
import { EventsConsumerService } from "./events-consumer.service";
import { ExpirySweeperService } from "./expiry-sweeper.service";
import { InventoryService, PG_POOL } from "./inventory.service";
import { OutboxRelayService } from "./outbox-relay.service";
import { ReservationsController } from "./reservations.controller";

@Module({
  controllers: [ReservationsController],
  providers: [
    InventoryService,
    TenantAuthGuard,
    OutboxRelayService,
    ExpirySweeperService,
    EventsConsumerService,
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
export class InventoryModule {}
