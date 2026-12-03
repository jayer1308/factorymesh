import "reflect-metadata";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { NextFunction, Request, Response } from "express";
import { AppModule } from "./app.module.js";

/**
 * Locate the built SPA directory (apps/web/dist).
 * Compiled BFF runs from dist-bff/ (one level below it); under tsx the
 * source runs from bff/src/ (two levels below it).
 */
function resolveSpaDir(): string {
  const candidates = [
    join(__dirname, "..", "dist"),
    join(__dirname, "..", "..", "dist"),
  ];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "index.html"))) {
      return candidate;
    }
  }
  return candidates[0];
}

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const port = Number(process.env.PORT ?? "3000");
  const spaDir = resolveSpaDir();

  // Serve the built SPA (apps/web/dist) as static files.
  app.useStaticAssets(spaDir);
  // SPA fallback: any non-API GET that is not a static file serves index.html.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (
      req.method === "GET" &&
      !req.path.startsWith("/api") &&
      req.path !== "/health"
    ) {
      res.sendFile(join(spaDir, "index.html"));
      return;
    }
    next();
  });

  await app.listen(port);
  console.log(`[web] BFF listening on http://localhost:${port}`);
}

void bootstrap();
