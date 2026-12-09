import { INestApplication } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../app.module";

describe("HealthController (telemetry)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    delete process.env.DATABASE_URL;
    process.env.TELEMETRY_MQTT_ENABLED = "false";
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("GET /health returns the service name and ok status", async () => {
    const res = await request(app.getHttpServer()).get("/health").expect(200);
    expect(res.body).toEqual({
      service: "telemetry",
      status: "ok",
      version: "0.1.0",
    });
  });

  it("GET /ready returns 503 when no database is configured", async () => {
    const res = await request(app.getHttpServer()).get("/ready").expect(503);
    expect(res.body.status).toBe("not-ready");
    expect(typeof res.body.reason).toBe("string");
  });
});
