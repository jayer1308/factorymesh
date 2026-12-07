import type {
  QcDecideLine,
  QcDispositionLine,
} from "@factorymesh/contracts";

/**
 * Purchasing notification client (M3).
 *
 * The QC decision lives in Manufacturing, but the stock effect lives in
 * Purchasing: after recording a decision/disposition the QC service
 * notifies Purchasing so it can move the receipt lines out of QC-hold
 * (pass) or mark them returned/scrapped. The endpoint shape is fixed by
 * the M3 task (W1 builds the Purchasing side in parallel):
 *
 *   POST {PURCHASING_URL}/receipts/:receiptId/qc
 *     { tenantId, decidedBy, lines: [{ receiptLineId, result, reason? }] }
 *   POST {PURCHASING_URL}/receipts/:receiptId/disposition
 *     { tenantId, decidedBy, lines: [{ receiptLineId, disposition, reason }] }
 *
 * Default base is http://localhost:3009 (the purchasing service port);
 * override with PURCHASING_URL. The client is injectable so unit tests
 * can substitute a stub; production default is the real fetch client.
 * Any non-2xx or network failure throws PurchasingClientError and the
 * caller must NOT record the decision locally (fail-closed: the
 * inspector retries and no half-applied decision exists).
 */

export const PURCHASING_CLIENT = "PURCHASING_CLIENT";

export interface PurchasingClient {
  notifyQc(
    tenantId: string,
    receiptId: string,
    decidedBy: string,
    lines: QcDecideLine[],
  ): Promise<void>;
  notifyDisposition(
    tenantId: string,
    receiptId: string,
    decidedBy: string,
    lines: QcDispositionLine[],
  ): Promise<void>;
}

export class PurchasingClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const PURCHASING_URL = (): string => process.env.PURCHASING_URL ?? "http://localhost:3009";

async function postJson(path: string, body: unknown): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${PURCHASING_URL()}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new PurchasingClientError(502, "PURCHASING_UNAVAILABLE", "purchasing service unreachable");
  }
  if (!res.ok) {
    throw new PurchasingClientError(
      502,
      "PURCHASING_SYNC_FAILED",
      `purchasing rejected the QC notification with ${res.status}`,
    );
  }
}

export const DEFAULT_PURCHASING_CLIENT: PurchasingClient = {
  async notifyQc(tenantId, receiptId, decidedBy, lines): Promise<void> {
    await postJson(`/receipts/${receiptId}/qc`, { tenantId, decidedBy, lines });
  },
  async notifyDisposition(tenantId, receiptId, decidedBy, lines): Promise<void> {
    await postJson(`/receipts/${receiptId}/disposition`, { tenantId, decidedBy, lines });
  },
};
