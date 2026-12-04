import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  SetMetadata,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { MembershipClient } from "./membership-client";
import { MembershipCheckError } from "./membership-client";
import type { KeycloakTokenPayload } from "@factorymesh/contracts";
import { validateKeycloakToken } from "@factorymesh/contracts";

/**
 * Tenant auth guard (M1 auth model, coordinator notes).
 *
 * 1. Extract the Bearer token; missing/malformed -> 401 UNAUTHORIZED.
 * 2. Validate the Keycloak token (RS256 via the real helper in
 *    packages/contracts/src/jwt.ts) -> 401 on any failure.
 * 3. Check membership via the platform service (Bearer forwarded, no
 *    caching) -> 403 NOT_MEMBER when the caller is not a member.
 * 4. When the handler is marked with @RequireWrite(), only
 *    `company_admin` may proceed -> 403 ROLE_FORBIDDEN. All other roles
 *    are read-only in M1. When the handler is marked with
 *    @RequireRoles(...), only one of the listed roles may proceed
 *    (M2 reservation writes: company_admin, sales, warehouse).
 * The tenantId in the URL path is authoritative; a membership for a
 * different tenant is refused with 403 TENANT_FORBIDDEN.
 *
 * The token validator and membership client are injectable providers so
 * unit tests can substitute stubs; production defaults are the real
 * implementations (TOKEN_VALIDATOR defaults to the real
 * `validateKeycloakToken` from "@factorymesh/contracts").
 */

export const TOKEN_VALIDATOR = "TOKEN_VALIDATOR";
export const MEMBERSHIP_CLIENT = "MEMBERSHIP_CLIENT";

export type TokenValidator = (token: string) => Promise<KeycloakTokenPayload>;

export const DEFAULT_TOKEN_VALIDATOR: TokenValidator = validateKeycloakToken;

export const RequireWrite = (): MethodDecorator & ClassDecorator =>
  SetMetadata("requireWrite", true) as MethodDecorator & ClassDecorator;

/**
 * Require one of the given roles (M2 writes: reservation create /
 * release / consume accept company_admin, sales or warehouse).
 * Checked after membership; a role outside the list -> 403 ROLE_FORBIDDEN.
 */
export const RequireRoles = (...roles: string[]): MethodDecorator & ClassDecorator =>
  SetMetadata("requireRoles", roles) as MethodDecorator & ClassDecorator;

@Injectable()
export class TenantAuthGuard implements CanActivate {
  constructor(
    @Inject(TOKEN_VALIDATOR)
    private readonly validateToken: TokenValidator,
    @Inject(MEMBERSHIP_CLIENT)
    private readonly checkMembership: MembershipClient,
    @Inject(Reflector)
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest() as {
      headers?: Record<string, string | string[] | undefined>;
      params?: Record<string, string | undefined>;
      membership?: { userId: string; tenantId: string; role: string };
      userId?: string;
    };
    const authorization = request.headers?.["authorization"];
    const bearer = Array.isArray(authorization) ? authorization[0] : authorization;
    if (typeof bearer !== "string" || !bearer.startsWith("Bearer ")) {
      throw new HttpException(
        { code: "UNAUTHORIZED", message: "missing bearer token" },
        HttpStatus.UNAUTHORIZED,
      );
    }
    const token = bearer.slice("Bearer ".length).trim();
    if (!token) {
      throw new HttpException(
        { code: "UNAUTHORIZED", message: "missing bearer token" },
        HttpStatus.UNAUTHORIZED,
      );
    }
    let payload: KeycloakTokenPayload;
    try {
      payload = await this.validateToken(token);
    } catch {
      throw new HttpException(
        { code: "UNAUTHORIZED", message: "invalid token" },
        HttpStatus.UNAUTHORIZED,
      );
    }
    const tenantId = request.params?.["tenantId"];
    if (!tenantId) {
      throw new HttpException(
        { code: "NOT_FOUND", message: "tenant not found" },
        HttpStatus.NOT_FOUND,
      );
    }
    let membership;
    try {
      membership = await this.checkMembership(tenantId, token);
    } catch (err: unknown) {
      if (err instanceof MembershipCheckError) {
        throw new HttpException({ code: err.code, message: err.message }, err.status as HttpStatus);
      }
      throw new HttpException(
        { code: "NOT_MEMBER", message: "membership check failed" },
        HttpStatus.FORBIDDEN,
      );
    }
    if (membership.tenantId !== tenantId) {
      throw new HttpException(
        { code: "TENANT_FORBIDDEN", message: "membership is for a different tenant" },
        HttpStatus.FORBIDDEN,
      );
    }
    request.membership = membership;
    request.userId = payload.sub;
    const requireRoles = this.reflector.getAllAndOverride<string[]>("requireRoles", [
      context.getHandler(),
      context.getClass(),
    ]);
    if (requireRoles && !requireRoles.includes(membership.role)) {
      throw new HttpException(
        { code: "ROLE_FORBIDDEN", message: `one of roles ${requireRoles.join(", ")} required` },
        HttpStatus.FORBIDDEN,
      );
    }
    const requireWrite = this.reflector.getAllAndOverride<boolean>("requireWrite", [
      context.getHandler(),
      context.getClass(),
    ]);
    if (requireWrite && membership.role !== "company_admin") {
      throw new HttpException(
        { code: "ROLE_FORBIDDEN", message: "company_admin role required" },
        HttpStatus.FORBIDDEN,
      );
    }
    return true;
  }
}
