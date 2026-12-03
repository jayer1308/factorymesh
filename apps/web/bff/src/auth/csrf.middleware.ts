import type { NextFunction, Request, Response } from "express";
import type { BffSession } from "./session.js";

/**
 * CSRF enforcement for the BFF: every POST/PATCH/PUT/DELETE to /api/*
 * must carry header `X-CSRF-Token` matching the per-session token
 * issued by GET /api/auth/csrf. GETs are exempt.
 */
export const CSRF_HEADER = "x-csrf-token";

const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

export function isCsrfValid(req: Request): boolean {
  if (!MUTATING_METHODS.has(req.method)) {
    return true;
  }
  if (!req.path.startsWith("/api/")) {
    return true;
  }
  const session = req.session as BffSession | undefined;
  const expected = session?.csrfToken;
  if (!expected) {
    return false;
  }
  const provided = req.header(CSRF_HEADER);
  return typeof provided === "string" && provided.length > 0 && provided === expected;
}

export function createCsrfMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (isCsrfValid(req)) {
      next();
      return;
    }
    res.status(403).json({ code: "CSRF_INVALID", message: "CSRF token thiếu hoặc không hợp lệ." });
  };
}
