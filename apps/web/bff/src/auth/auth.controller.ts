import { Controller, Get, Post, Req, Res } from "@nestjs/common";
import type { AuthMeResponse } from "@factorymesh/contracts";
import { SelectTenantRequestSchema } from "@factorymesh/contracts";
import type { Request, Response } from "express";
import {
  buildAuthorizeUrl,
  exchangeCodeForTokens,
  fetchMemberships,
  userFromAccessToken,
} from "./auth.service.js";
import { codeChallenge, generateCodeVerifier, generateState } from "./pkce.js";
import { ensureCsrfToken, isAuthenticated, type BffSession } from "./session.js";
import { getSessionRegistryOrNull } from "../session-store.js";

export function keycloakConfig(): {
  keycloakUrl: string;
  clientId: string;
  redirectUri: string;
} {
  const publicUrl = (process.env.BFF_PUBLIC_URL ?? "http://localhost:3000").replace(/\/+$/, "");
  return {
    keycloakUrl: process.env.KEYCLOAK_URL ?? "http://localhost:8080",
    clientId: process.env.KEYCLOAK_CLIENT_ID ?? "factorymesh-web",
    redirectUri: `${publicUrl}/api/auth/callback`,
  };
}

export function platformUrl(): string {
  return process.env.PLATFORM_URL ?? "http://localhost:3008";
}

function meResponse(req: Request): AuthMeResponse {
  const session = req.session as BffSession | undefined;
  if (!isAuthenticated(session)) {
    return {
      authenticated: false,
      user: null,
      memberships: [],
      selectedTenantId: null,
      isPlatformAdmin: false,
    };
  }
  return {
    authenticated: true,
    user: session!.user ?? null,
    memberships: session!.memberships ?? [],
    selectedTenantId: session!.selectedTenantId ?? null,
    isPlatformAdmin: session!.isPlatformAdmin ?? false,
  };
}

@Controller("api/auth")
export class AuthController {
  @Get("login")
  login(@Req() req: Request, @Res() res: Response): void {
    const verifier = generateCodeVerifier();
    const state = generateState();
    (req.session as BffSession).pkce = { verifier, state };
    const authorizeUrl = buildAuthorizeUrl(keycloakConfig(), state, codeChallenge(verifier));
    res.redirect(authorizeUrl);
  }

  @Get("callback")
  async callback(@Req() req: Request, @Res() res: Response): Promise<void> {
    const session = req.session as BffSession;
    const code = typeof req.query.code === "string" ? req.query.code : undefined;
    const state = typeof req.query.state === "string" ? req.query.state : undefined;
    const pkce = session.pkce;
    if (!code || !state || !pkce || state !== pkce.state) {
      res.status(400).json({ code: "VALIDATION_FAILED", message: "Mã xác thực không hợp lệ." });
      return;
    }
    delete session.pkce;
    try {
      const tokens = await exchangeCodeForTokens(keycloakConfig(), code, pkce.verifier);
      const user = await userFromAccessToken(tokens.access_token);
      const { memberships, isPlatformAdmin } = await fetchMemberships(
        platformUrl(),
        tokens.access_token,
      );
      session.user = { id: user.id, email: user.email, name: user.name };
      session.accessToken = tokens.access_token;
      session.refreshToken = tokens.refresh_token;
      session.memberships = memberships;
      session.isPlatformAdmin = isPlatformAdmin;
      // Login time: the revocation middleware kills sessions created
      // before a session revocation, and lets re-logins (created after
      // the revoke) through.
      session.loginAt = new Date().toISOString();
      // Auto-select when the user belongs to exactly one tenant.
      session.selectedTenantId =
        memberships.length === 1 ? memberships[0].tenantId : (session.selectedTenantId ?? null);
      ensureCsrfToken(session);
      const registry = getSessionRegistryOrNull();
      if (registry) {
        await registry.trackLogin(user.id, req.sessionID);
      }
      res.redirect("/");
    } catch (error) {
      console.error("[auth] callback failed:", error);
      res.status(502).json({ code: "UNAUTHORIZED", message: "Đăng nhập thất bại." });
    }
  }

  @Post("logout")
  async logout(@Req() req: Request, @Res() res: Response): Promise<void> {
    const session = req.session as BffSession | undefined;
    const userId = session?.user?.id;
    const sessionId = req.sessionID;
    const registry = getSessionRegistryOrNull();
    if (userId && registry) {
      await registry.trackLogout(userId, sessionId);
    }
    req.session.destroy((error?: unknown) => {
      if (error) {
        console.error("[auth] session destroy failed:", error);
      }
      res.json({ ok: true });
    });
  }

  @Get("me")
  me(@Req() req: Request, @Res() res: Response): void {
    res.json(meResponse(req));
  }

  @Get("csrf")
  csrf(@Req() req: Request, @Res() res: Response): void {
    const session = req.session as BffSession | undefined;
    if (!isAuthenticated(session)) {
      res.status(401).json({ code: "UNAUTHORIZED", message: "Chưa đăng nhập." });
      return;
    }
    res.json({ csrfToken: ensureCsrfToken(session!) });
  }

  @Post("select-tenant")
  selectTenant(@Req() req: Request, @Res() res: Response): void {
    const session = req.session as BffSession | undefined;
    if (!isAuthenticated(session)) {
      res.status(401).json({ code: "UNAUTHORIZED", message: "Chưa đăng nhập." });
      return;
    }
    const parsed = SelectTenantRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "VALIDATION_FAILED", message: "tenantId không hợp lệ." });
      return;
    }
    const isAdmin = session!.isPlatformAdmin === true;
    const membership = isAdmin
      ? true
      : session!.memberships?.find((m) => m.tenantId === parsed.data.tenantId);
    if (!membership) {
      res.status(403).json({ code: "TENANT_FORBIDDEN", message: "Không thuộc tổ chức này." });
      return;
    }
    session!.selectedTenantId = parsed.data.tenantId;
    res.json(meResponse(req));
  }
}
