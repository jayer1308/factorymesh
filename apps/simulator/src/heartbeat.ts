/** Heartbeat payload published by the device simulator. */
export interface HeartbeatPayload {
  deviceId: string;
  tenantId: string;
  machineCode: string;
  seq: number;
  measuredAt: string;
  temperature: number;
  counter: number;
  status: "running";
}

export const HEARTBEAT_TOPIC = "factorymesh/devices/sim-001/status";

/**
 * Build one heartbeat envelope. `seq` and `counter` are the caller's
 * incrementing counters; temperature jitters around 20-25 C.
 */
export function buildHeartbeat(
  seq: number,
  counter: number,
  now: Date = new Date(),
): HeartbeatPayload {
  return {
    deviceId: "sim-001",
    tenantId: "demo",
    machineCode: "MC-001",
    seq,
    measuredAt: now.toISOString(),
    temperature: 20 + Math.random() * 5,
    counter,
    status: "running",
  };
}
