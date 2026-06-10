#!/usr/bin/env node

import os from "node:os";
import process from "node:process";
import circularBuffer from "@stdlib/utils-circular-buffer";
import si from "systeminformation";
import WebSocket from "ws";
import {
  AGENT_BUFFER_SIZE,
  SAMPLE_INTERVAL_MS,
  bytesPerSecond
} from "@zero-db-monitoring/core";

const DEFAULT_BROKER_URL = "ws://127.0.0.1:8080/agents";
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 30000;

const args = new Set(process.argv.slice(2));

const config = Object.freeze({
  agentId: sanitizeAgentId(process.env.AGENT_ID || `${os.hostname()}-${os.arch()}`),
  brokerUrl: process.env.BROKER_URL || DEFAULT_BROKER_URL,
  authToken: String(process.env.AGENT_AUTH_TOKEN || process.env.BROKER_AUTH_TOKEN || ""),
  sampleIntervalMs: readIntegerEnv("SAMPLE_INTERVAL_MS", SAMPLE_INTERVAL_MS, 100, 60000),
  bufferSize: readIntegerEnv("AGENT_BUFFER_SIZE", AGENT_BUFFER_SIZE, 1, 86400),
  reconnectMinMs: readIntegerEnv("AGENT_RECONNECT_MIN_MS", RECONNECT_MIN_MS, 250, 60000),
  reconnectMaxMs: readIntegerEnv("AGENT_RECONNECT_MAX_MS", RECONNECT_MAX_MS, 1000, 300000),
  once: args.has("--once"),
  verbose: process.env.AGENT_VERBOSE === "1"
});

const offlineBuffer = circularBuffer(config.bufferSize);
const networkPreviousByIface = new Map();

let sequence = 0;
let socket = null;
let sampleTimer = null;
let reconnectTimer = null;
let reconnectDelayMs = config.reconnectMinMs;
let stopped = false;
let sampling = false;
let sentMessages = 0;
let bufferedMessages = 0;
let droppedMessages = 0;
let failedSamples = 0;

log("info", "agent starting", {
  agentId: config.agentId,
  brokerUrl: redactUrl(config.brokerUrl),
  authEnabled: config.authToken.length > 0,
  sampleIntervalMs: config.sampleIntervalMs,
  bufferSize: config.bufferSize,
  once: config.once
});

if (!config.once) {
  connectToBroker();
}

scheduleNextSample(0);

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

function readIntegerEnv(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") {
    return fallback;
  }

  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value)) {
    return fallback;
  }

  return Math.min(max, Math.max(min, value));
}

function sanitizeAgentId(value) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    || "agent";
}

function withAuthToken(url) {
  if (!config.authToken || /[?&]token=/.test(url)) {
    return url;
  }

  const hashIndex = url.indexOf("#");
  const base = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : url.slice(hashIndex);
  const separator = base.includes("?") ? "&" : "?";
  return `${base}${separator}token=${encodeURIComponent(config.authToken)}${hash}`;
}

function redactUrl(url) {
  return url.replace(/([?&]token=)[^&#]+/g, "$1redacted");
}

function connectToBroker() {
  if (stopped || config.once) {
    return;
  }

  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }

  const socketOptions = {
    handshakeTimeout: 5000,
    perMessageDeflate: false
  };

  if (config.authToken) {
    socketOptions.headers = {
      authorization: `Bearer ${config.authToken}`
    };
  }

  socket = new WebSocket(withAuthToken(config.brokerUrl), socketOptions);

  socket.on("open", () => {
    reconnectDelayMs = config.reconnectMinMs;
    log("info", "connected to broker", { brokerUrl: redactUrl(config.brokerUrl) });
    sendControlMessage(createHelloMessage());
    flushOfflineBuffer();
  });

  socket.on("message", (data) => {
    if (config.verbose) {
      log("info", "broker message received", { bytes: Buffer.byteLength(data) });
    }
  });

  socket.on("close", (code, reason) => {
    log("warn", "broker connection closed", {
      code,
      reason: reason.toString() || "none",
      buffered: offlineBuffer.count
    });
    socket = null;
    scheduleReconnect();
  });

  socket.on("error", (error) => {
    log("warn", "broker connection error", { message: error.message });
  });
}

function scheduleReconnect() {
  if (stopped || config.once || reconnectTimer) {
    return;
  }

  const delayMs = reconnectDelayMs;
  reconnectDelayMs = Math.min(config.reconnectMaxMs, reconnectDelayMs * 2);

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectToBroker();
  }, delayMs);
}

function scheduleNextSample(delayMs) {
  if (stopped) {
    return;
  }

  sampleTimer = setTimeout(sampleOnce, delayMs);
}

async function sampleOnce() {
  if (stopped || sampling) {
    return;
  }

  sampling = true;
  const startedAt = Date.now();

  try {
    const sample = await collectSample(startedAt);

    if (config.once) {
      process.stdout.write(`${JSON.stringify(sample, null, 2)}\n`);
      shutdown("once");
      return;
    }

    sendOrBuffer(sample);
  } catch (error) {
    failedSamples += 1;
    log("error", "sample collection failed", {
      message: error.message,
      failedSamples
    });
  } finally {
    sampling = false;
  }

  const elapsedMs = Date.now() - startedAt;
  scheduleNextSample(Math.max(0, config.sampleIntervalMs - elapsedMs));
}

async function collectSample(timestampMs) {
  const [cpuLoad, memory, networkStats] = await Promise.all([
    si.currentLoad(),
    si.mem(),
    si.networkStats("*")
  ]);

  const interfaces = normalizeNetworkStats(networkStats, timestampMs);
  const totals = interfaces.reduce(
    (acc, item) => ({
      rxBytes: acc.rxBytes + item.rxBytes,
      txBytes: acc.txBytes + item.txBytes,
      rxBytesPerSecond: acc.rxBytesPerSecond + item.rxBytesPerSecond,
      txBytesPerSecond: acc.txBytesPerSecond + item.txBytesPerSecond
    }),
    {
      rxBytes: 0,
      txBytes: 0,
      rxBytesPerSecond: 0,
      txBytesPerSecond: 0
    }
  );

  return {
    type: "agent.metrics",
    version: 1,
    agentId: config.agentId,
    sequence: ++sequence,
    timestamp: new Date(timestampMs).toISOString(),
    timestampMs,
    sampleIntervalMs: config.sampleIntervalMs,
    source: hostSource(),
    cpu: {
      currentLoad: round(cpuLoad.currentLoad),
      currentLoadUser: round(cpuLoad.currentLoadUser),
      currentLoadSystem: round(cpuLoad.currentLoadSystem),
      currentLoadIdle: round(cpuLoad.currentLoadIdle),
      avgLoad: round(cpuLoad.avgLoad),
      cpus: Array.isArray(cpuLoad.cpus)
        ? cpuLoad.cpus.map((cpu, index) => ({
            index,
            load: round(cpu.load),
            loadUser: round(cpu.loadUser),
            loadSystem: round(cpu.loadSystem),
            loadIdle: round(cpu.loadIdle)
          }))
        : []
    },
    memory: {
      total: safeNumber(memory.total),
      free: safeNumber(memory.free),
      used: safeNumber(memory.used),
      active: safeNumber(memory.active),
      available: safeNumber(memory.available),
      buffcache: safeNumber(memory.buffcache),
      swapTotal: safeNumber(memory.swaptotal),
      swapUsed: safeNumber(memory.swapused),
      usedPercent: percent(memory.used, memory.total),
      activePercent: percent(memory.active, memory.total),
      swapUsedPercent: percent(memory.swapused, memory.swaptotal)
    },
    network: {
      totals: {
        rxBytes: totals.rxBytes,
        txBytes: totals.txBytes,
        rxBytesPerSecond: Math.round(totals.rxBytesPerSecond),
        txBytesPerSecond: Math.round(totals.txBytesPerSecond)
      },
      interfaces
    }
  };
}

function normalizeNetworkStats(networkStats, timestampMs) {
  const entries = Array.isArray(networkStats) ? networkStats : [networkStats];

  return entries
    .filter(Boolean)
    .map((entry) => {
      const iface = String(entry.iface || "unknown");
      const rxBytes = safeNumber(entry.rx_bytes);
      const txBytes = safeNumber(entry.tx_bytes);
      const previous = networkPreviousByIface.get(iface);
      const apiElapsedMs = finiteOrNull(entry.ms);
      const elapsedMs = apiElapsedMs ?? (previous ? timestampMs - previous.timestampMs : 0);
      const apiRxPerSecond = finiteOrNull(entry.rx_sec);
      const apiTxPerSecond = finiteOrNull(entry.tx_sec);

      const normalized = {
        iface,
        operstate: String(entry.operstate || "unknown"),
        rxBytes,
        txBytes,
        rxDropped: safeNumber(entry.rx_dropped),
        txDropped: safeNumber(entry.tx_dropped),
        rxErrors: safeNumber(entry.rx_errors),
        txErrors: safeNumber(entry.tx_errors),
        rxBytesPerSecond: Math.round(
          apiRxPerSecond ?? (previous ? bytesPerSecond(rxBytes, previous.rxBytes, elapsedMs) : 0)
        ),
        txBytesPerSecond: Math.round(
          apiTxPerSecond ?? (previous ? bytesPerSecond(txBytes, previous.txBytes, elapsedMs) : 0)
        ),
        intervalMs: Math.max(0, Math.round(elapsedMs || 0))
      };

      networkPreviousByIface.set(iface, {
        timestampMs,
        rxBytes,
        txBytes
      });

      return normalized;
    });
}

function sendOrBuffer(message) {
  if (!isSocketOpen()) {
    bufferMessage(message, "offline");
    return;
  }

  sendMessage(message, true);
}

function sendControlMessage(message) {
  if (isSocketOpen()) {
    sendMessage(message, false);
  }
}

function sendMessage(message, rebufferOnFailure) {
  const payload = JSON.stringify(message);

  try {
    socket.send(payload, (error) => {
      if (error) {
        if (rebufferOnFailure) {
          bufferMessage(message, "send-error");
        }
        log("warn", "websocket send failed", { message: error.message });
        return;
      }

      sentMessages += 1;
      if (config.verbose && message.type === "agent.metrics") {
        log("info", "sample sent", {
          sequence: message.sequence,
          sentMessages
        });
      }
    });
  } catch (error) {
    if (rebufferOnFailure) {
      bufferMessage(message, "send-exception");
    }
    log("warn", "websocket send threw", { message: error.message });
  }
}

function bufferMessage(message, reason) {
  const removed = offlineBuffer.push(message);
  bufferedMessages += 1;

  if (removed !== undefined) {
    droppedMessages += 1;
  }

  if (config.verbose || reason !== "offline") {
    log("warn", "sample buffered", {
      reason,
      buffered: offlineBuffer.count,
      capacity: offlineBuffer.length,
      droppedMessages
    });
  }
}

function flushOfflineBuffer() {
  if (!isSocketOpen() || offlineBuffer.count === 0) {
    return;
  }

  const queued = offlineBuffer.toArray();
  offlineBuffer.clear();

  log("info", "flushing buffered samples", {
    count: queued.length,
    droppedMessages
  });

  for (const message of queued) {
    sendMessage(message, true);
  }
}

function createHelloMessage() {
  return {
    type: "agent.hello",
    version: 1,
    agentId: config.agentId,
    timestamp: new Date().toISOString(),
    timestampMs: Date.now(),
    source: hostSource(),
    capabilities: {
      sampleIntervalMs: config.sampleIntervalMs,
      bufferSize: config.bufferSize,
      metrics: [
        "cpu.currentLoad",
        "memory.mem",
        "network.networkStats"
      ]
    }
  };
}

function isSocketOpen() {
  return socket && socket.readyState === WebSocket.OPEN;
}

function hostSource() {
  return {
    hostname: os.hostname(),
    platform: os.platform(),
    release: os.release(),
    arch: os.arch(),
    uptimeSeconds: Math.round(os.uptime()),
    pid: process.pid,
    nodeVersion: process.version
  };
}

function safeNumber(value) {
  const number = finiteOrNull(value);
  return number ?? 0;
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function round(value, decimals = 2) {
  const number = safeNumber(value);
  const factor = 10 ** decimals;
  return Math.round(number * factor) / factor;
}

function percent(value, total) {
  const current = safeNumber(value);
  const maximum = safeNumber(total);
  if (maximum <= 0) {
    return 0;
  }

  return round((current / maximum) * 100);
}

function log(level, message, data = {}) {
  const entry = {
    time: new Date().toISOString(),
    level,
    message,
    ...data
  };

  const line = JSON.stringify(entry);
  if (level === "error") {
    process.stderr.write(`${line}\n`);
    return;
  }

  process.stdout.write(`${line}\n`);
}

function shutdown(reason) {
  if (stopped) {
    return;
  }

  stopped = true;

  if (sampleTimer) {
    clearTimeout(sampleTimer);
  }

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
  }

  if (socket) {
    socket.close(1000, `agent shutdown: ${reason}`);
  }

  log("info", "agent stopped", {
    reason,
    sentMessages,
    bufferedMessages,
    pendingBufferedMessages: offlineBuffer.count,
    droppedMessages,
    failedSamples
  });
}
