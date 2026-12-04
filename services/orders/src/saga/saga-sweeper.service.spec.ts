import { describe, expect, it, vi } from "vitest";
import { SagaSweeperService } from "./saga-sweeper.service";

/**
 * M2 CI lesson: the integration gate boots the stack without running
 * migrations, so the saga_instances table does not exist yet. The first
 * sweep tick (~10s after boot) queried it, the rejection escaped
 * checkTimeouts(), and Node exited with an unhandled rejection — the
 * orders service crash-looped and /health went 000. A failed sweep
 * must never kill the service: it logs and retries on the next tick.
 */
function makePool(query: (text: string) => Promise<{ rows: Record<string, unknown>[] }>) {
  return {
    query: vi.fn(async (text: string) => query(text)),
    connect: vi.fn(async () => ({
      query: vi.fn(async () => ({ rows: [] })),
      release: vi.fn(),
    })),
  };
}

describe("SagaSweeperService.checkTimeouts", () => {
  it("returns 0 instead of throwing when the saga table does not exist yet", async () => {
    const pool = makePool(async () => {
      throw new Error('relation "saga_instances" does not exist');
    });
    const sweeper = new SagaSweeperService(pool as never);
    await expect(sweeper.checkTimeouts()).resolves.toBe(0);
  });

  it("returns 0 when no saga is in progress", async () => {
    const pool = makePool(async () => ({ rows: [] }));
    const sweeper = new SagaSweeperService(pool as never);
    await expect(sweeper.checkTimeouts()).resolves.toBe(0);
  });
});
