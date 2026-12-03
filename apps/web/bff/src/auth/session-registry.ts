/**
 * Index of live sessions per user, kept in Redis so the events consumer
 * can destroy every session of a revoked user (`platform.member.revoked`).
 *
 * Key: `user-sessions:<keycloakUserId>` -> SET of express-session ids.
 * The session data itself lives in the connect-redis store under
 * `sess:<sessionId>`; destroying the session removes it there.
 */

export const USER_SESSIONS_KEY_PREFIX = "user-sessions:";

export interface SessionIndexRedis {
  sAdd(key: string, member: string): Promise<number>;
  sRem(key: string, member: string): Promise<number>;
  sMembers(key: string): Promise<string[]>;
  del(key: string): Promise<number>;
}

export interface SessionStoreLike {
  destroy(sid: string, callback?: (err?: unknown) => void): void;
}

export function userSessionsKey(userId: string): string {
  return `${USER_SESSIONS_KEY_PREFIX}${userId}`;
}

export class SessionRegistry {
  constructor(
    private readonly redis: SessionIndexRedis | null,
    private readonly store: SessionStoreLike | null,
  ) {}

  /** Record a session id at login. No-op when Redis is unavailable. */
  async trackLogin(userId: string, sessionId: string): Promise<void> {
    if (this.redis) {
      await this.redis.sAdd(userSessionsKey(userId), sessionId);
    }
  }

  /** Remove a session id at logout. No-op when Redis is unavailable. */
  async trackLogout(userId: string, sessionId: string): Promise<void> {
    if (this.redis) {
      await this.redis.sRem(userSessionsKey(userId), sessionId);
    }
  }

  /**
   * Destroy every session of the user and drop the index key.
   * Returns the destroyed session ids (empty when Redis is unavailable
   * or the user has no sessions). Failures to destroy one session do
   * not stop the others.
   */
  async revokeUserSessions(userId: string): Promise<string[]> {
    if (!this.redis) {
      return [];
    }
    const key = userSessionsKey(userId);
    const sessionIds = await this.redis.sMembers(key);
    for (const sessionId of sessionIds) {
      if (this.store) {
        await new Promise<void>((resolve) => {
          this.store!.destroy(sessionId, () => resolve());
        });
      }
    }
    await this.redis.del(key);
    return sessionIds;
  }
}
