import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { validateKeycloakToken } from "@factorymesh/contracts";
import { PlatformApiError } from "./errors";

export interface RequestUser {
  userId: string;
  email?: string;
}

/**
 * Validates the Keycloak access token on every request (RS256 via JWKS,
 * issuer + expiry checked) and attaches `{ userId, email }` to the
 * request. Fails closed: any validation failure is a 401.
 *
 * The platform service never trusts a tenant header — the tenantId in the
 * URL path is authoritative and membership is checked per request by the
 * service (no membership caching anywhere in M1).
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      user?: RequestUser;
    }>();
    const auth = req.headers.authorization;
    const token = typeof auth === "string" && auth.startsWith("Bearer ") ? auth.slice(7) : null;
    if (!token) {
      throw PlatformApiError.unauthorized("Missing bearer token");
    }
    try {
      const payload = await validateKeycloakToken(token);
      req.user = { userId: payload.sub, email: payload.email };
      return true;
    } catch {
      throw PlatformApiError.unauthorized("Invalid or expired token");
    }
  }
}
