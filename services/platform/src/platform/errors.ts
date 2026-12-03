import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * API error carrying one of the contract error codes (ApiErrorSchema).
 * Extends HttpException so Nest renders it as `{ code, message }` with
 * the right HTTP status automatically.
 */
export class PlatformApiError extends HttpException {
  readonly code: string;

  constructor(status: HttpStatus, code: string, message: string) {
    super({ code, message }, status);
    this.code = code;
  }

  static unauthorized(message = "Missing or invalid token"): PlatformApiError {
    return new PlatformApiError(HttpStatus.UNAUTHORIZED, "UNAUTHORIZED", message);
  }

  static notMember(message = "User is not a member of this tenant"): PlatformApiError {
    return new PlatformApiError(HttpStatus.FORBIDDEN, "NOT_MEMBER", message);
  }

  static sessionRevoked(message = "Membership was revoked"): PlatformApiError {
    return new PlatformApiError(HttpStatus.FORBIDDEN, "SESSION_REVOKED", message);
  }

  static roleForbidden(message = "Role is not allowed to perform this action"): PlatformApiError {
    return new PlatformApiError(HttpStatus.FORBIDDEN, "ROLE_FORBIDDEN", message);
  }

  static tenantForbidden(
    message = "Tenant in path does not match the session tenant",
  ): PlatformApiError {
    return new PlatformApiError(HttpStatus.FORBIDDEN, "TENANT_FORBIDDEN", message);
  }

  static notFound(message = "Resource not found"): PlatformApiError {
    return new PlatformApiError(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
  }

  static validation(message: string): PlatformApiError {
    return new PlatformApiError(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", message);
  }

  static inviteExpired(message = "Invite has expired"): PlatformApiError {
    return new PlatformApiError(HttpStatus.BAD_REQUEST, "INVITE_EXPIRED", message);
  }
}
