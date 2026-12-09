import { Module } from "@nestjs/common";
import { Pool } from "pg";
import { fetchMembership } from "../auth/membership-client";
import {
  DEFAULT_TOKEN_VALIDATOR,
  MEMBERSHIP_CLIENT,
  TOKEN_VALIDATOR,
  TenantAuthGuard,
} from "../auth/tenant-auth.guard";
import { PG_POOL } from "../partners/partners.service";
import { DeliveryController } from "./delivery.controller";
import { DELIVERY_CLIENT, DeliveryService, defaultDeliveryClient } from "./delivery.service";

@Module({
  controllers: [DeliveryController],
  providers: [
    DeliveryService,
    TenantAuthGuard,
    {
      provide: PG_POOL,
      useFactory: () => new Pool({ connectionString: process.env.DATABASE_URL, max: 5 }),
    },
    { provide: TOKEN_VALIDATOR, useValue: DEFAULT_TOKEN_VALIDATOR },
    {
      provide: MEMBERSHIP_CLIENT,
      useValue: (tenantId: string, token: string) => fetchMembership(tenantId, token),
    },
    { provide: DELIVERY_CLIENT, useValue: defaultDeliveryClient },
  ],
})
export class DeliveryModule {}
