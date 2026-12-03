import http from "node:http";
import mqtt from "mqtt";
import { buildHeartbeat, HEARTBEAT_TOPIC } from "./heartbeat.js";

const MQTT_URL = process.env.MQTT_URL ?? "mqtt://localhost:1883";
const SIM_PORT = Number(process.env.SIM_PORT ?? "3006");
const PUBLISH_INTERVAL_MS = 5000;

let seq = 0;
let counter = 0;
let mqttConnected = false;

const client = mqtt.connect(MQTT_URL, {
  reconnectPeriod: 2000,
  connectTimeout: 5000,
});

client.on("connect", () => {
  mqttConnected = true;
  console.log(`[simulator] connected to MQTT at ${MQTT_URL}`);
});

client.on("reconnect", () => {
  console.log("[simulator] reconnecting to MQTT...");
});

client.on("close", () => {
  mqttConnected = false;
  console.log("[simulator] MQTT connection closed, will retry with backoff");
});

client.on("error", (error) => {
  // Log and keep running: the mqtt client retries on its own schedule.
  // Never crash the simulator because the broker is unreachable.
  mqttConnected = false;
  console.error(`[simulator] MQTT error: ${error.message || String(error)}`);
});

function publishHeartbeat(): void {
  seq += 1;
  counter += 1;
  const payload = buildHeartbeat(seq, counter);
  try {
    client.publish(HEARTBEAT_TOPIC, JSON.stringify(payload), (error) => {
      if (error) {
        console.error(`[simulator] publish failed: ${error.message}`);
      }
    });
  } catch (error) {
    console.error(
      `[simulator] publish threw: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

setInterval(publishHeartbeat, PUBLISH_INTERVAL_MS);

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    const body = JSON.stringify({
      service: "simulator",
      status: "ok",
      mqtt: mqttConnected ? "connected" : "disconnected",
      version: "0.1.0",
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(body);
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ code: "NOT_FOUND", message: "not found" }));
});

server.listen(SIM_PORT, () => {
  console.log(`[simulator] health endpoint on http://localhost:${SIM_PORT}/health`);
});
