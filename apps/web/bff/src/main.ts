import "reflect-metadata";
import { existsSync } from "node:fs";
import { join } from "node:path";
import session from "express-session";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { NextFunction, Request, Response } from "express";
import { AppModule } from "./app.module.js";
import { createCsrfMiddleware } from "./auth/csrf.middleware.js";
import { platformUrl } from "./auth/auth.controller.js";
import { createSessionRevocationMiddleware } from "./auth/session-revocation.js";
import { startEventsConsumer } from "./events/consumer.js";
import { createProxyMiddleware } from "./proxy/proxy.js";
import { initSessionInfrastructure, redisUrl } from "./session-store.js";

/**
 * Locate the built SPA directory (apps/web/dist).
 * Compiled BFF runs from dist-bff/ (one level below it); under tsx the
 * source runs from bff/src/ (two levels below it).
 */
function resolveSpaDir(): string {
  const candidates = [join(__dirname, "..", "dist"), join(__dirname, "..", "..", "dist")];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "index.html"))) {
      return candidate;
    }
  }
  return candidates[0];
}

async function bootstrap(): Promise<void> {
  // Session store (Redis when reachable, in-memory fallback otherwise).
  const infra = await initSessionInfrastructure();
  if (!process.env.SESSION_SECRET) {
    console.warn("[web] WARNING: SESSION_SECRET is not set; using a dev-only default.");
  }

  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const port = Number(process.env.PORT ?? "3000");
  const spaDir = resolveSpaDir();

  // Middleware order matters: session -> revocation -> CSRF -> proxy -> Nest routes.
  app.use(
    session({
      store: infra.store,
      secret: process.env.SESSION_SECRET ?? "factorymesh-dev-only-secret",
      name: "fm_session",
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        // Secure cookies are only sent by browsers over HTTPS. The
        // compose/CI deployment serves the BFF over plain HTTP, so Secure
        // must stay off there — otherwise the session cookie is never sent
        // back and the user is logged out right after login. Enable it
        // with BFF_COOKIE_SECURE=true when the BFF is served over HTTPS.
        secure: process.env.BFF_COOKIE_SECURE === "true",
        sameSite: "lax",
        maxAge: 8 * 60 * 60 * 1000,
      },
    }),
  );
  // Synchronous revocation check (AC-3): a session revoke must take
  // effect on the very next request, which the async outbox -> BullMQ ->
  // consumer path cannot guarantee (the relay polls every 2s).
  app.use(createSessionRevocationMiddleware(platformUrl()));
  app.use(createCsrfMiddleware());
  app.use(createProxyMiddleware());

  // Serve the built SPA (apps/web/dist) as static files.
  app.useStaticAssets(spaDir);
  // SPA fallback: any non-API GET that is not a static file serves index.html.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method === "GET" && !req.path.startsWith("/api") && req.path !== "/health") {
      res.sendFile(join(spaDir, "index.html"));
      return;
    }
    next();
  });

  await app.listen(port);
  console.log(`[web] BFF listening on http://localhost:${port}`);

  // Events consumer (BullMQ). Null when Redis is unreachable.
  const worker = await startEventsConsumer({
    redisUrl: redisUrl(),
    revokeUserSessions: (userId) => infra.sessionRegistry.revokeUserSessions(userId),
  });
  const shutdown = async (): Promise<void> => {
    if (worker) {
      await worker.close();
    }
    if (infra.redis) {
      await infra.redis.quit().catch(() => undefined);
    }
    await app.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

void bootstrap();
