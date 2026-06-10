#!/usr/bin/env node

import http from "node:http";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import process from "node:process";
import { URL } from "node:url";
import circularBuffer from "@stdlib/utils-circular-buffer";
import {
  AGENT_BUFFER_SIZE,
  BROKER_BROADCAST_HZ,
  BROKER_BROADCAST_INTERVAL_MS
} from "@zero-db-monitoring/core";

const require = createRequire(import.meta.url);
const WebSocket = require("ws");
const WebSocketServer = WebSocket.WebSocketServer || WebSocket.Server;
const WS_OPEN = WebSocket.OPEN;

const DEFAULT_HOST = "0.0.0.0";
const DEFAULT_PORT = 8080;
const DEFAULT_MAX_PAYLOAD_BYTES = 1024 * 1024;
const DEFAULT_MAX_CLIENT_BUFFERED_BYTES = 4 * 1024 * 1024;
const DEFAULT_HISTORY_ON_CONNECT = 120;
const DEFAULT_STALE_AGENT_MS = 15000;

const configuredBroadcastHz = readIntegerEnv("BROKER_BROADCAST_HZ", BROKER_BROADCAST_HZ, 1, 60);

const config = Object.freeze({
  host: process.env.BROKER_HOST || DEFAULT_HOST,
  port: readIntegerEnv("BROKER_PORT", DEFAULT_PORT, 1, 65535),
  agentBufferSize: readIntegerEnv("BROKER_AGENT_BUFFER_SIZE", AGENT_BUFFER_SIZE, 1, 86400),
  broadcastHz: configuredBroadcastHz,
  broadcastIntervalMs: readIntegerEnv(
    "BROKER_BROADCAST_INTERVAL_MS",
    Math.round(1000 / configuredBroadcastHz) || BROKER_BROADCAST_INTERVAL_MS,
    16,
    5000
  ),
  historyOnConnect: readIntegerEnv("BROKER_HISTORY_ON_CONNECT", DEFAULT_HISTORY_ON_CONNECT, 0, 3600),
  maxPayloadBytes: readIntegerEnv(
    "BROKER_MAX_PAYLOAD_BYTES",
    DEFAULT_MAX_PAYLOAD_BYTES,
    1024,
    16 * 1024 * 1024
  ),
  maxClientBufferedBytes: readIntegerEnv(
    "BROKER_MAX_CLIENT_BUFFERED_BYTES",
    DEFAULT_MAX_CLIENT_BUFFERED_BYTES,
    1024,
    64 * 1024 * 1024
  ),
  staleAgentMs: readIntegerEnv("BROKER_STALE_AGENT_MS", DEFAULT_STALE_AGENT_MS, 1000, 300000),
  authToken: String(process.env.BROKER_AUTH_TOKEN || ""),
  verbose: process.env.BROKER_VERBOSE === "1"
});

const agents = new Map();
const agentSockets = new Map();
const uiClients = new Map();

let nextConnectionId = 1;
let broadcastTimer = null;
let totalAgentMessages = 0;
let totalUiMessages = 0;
let totalBroadcasts = 0;
let totalDroppedBroadcasts = 0;
let totalInvalidMessages = 0;
let startedAtMs = Date.now();

const server = http.createServer(handleHttpRequest);
const wsServer = new WebSocketServer({
  noServer: true,
  maxPayload: config.maxPayloadBytes,
  perMessageDeflate: false
});

server.on("upgrade", handleUpgrade);
server.on("error", (error) => {
  log("error", "http server error", { message: error.message });
});

wsServer.on("connection", handleWebSocketConnection);

server.listen(config.port, config.host, () => {
  const address = server.address();
  log("info", "broker started", {
    host: config.host,
    port: typeof address === "object" && address ? address.port : config.port,
    agentEndpoint: `ws://${printableHost(config.host)}:${config.port}/agents`,
    clientEndpoint: `ws://${printableHost(config.host)}:${config.port}/clients`,
    broadcastHz: config.broadcastHz,
    broadcastIntervalMs: config.broadcastIntervalMs,
    agentBufferSize: config.agentBufferSize,
    authEnabled: isAuthEnabled()
  });
});

broadcastTimer = setInterval(broadcastSnapshot, config.broadcastIntervalMs);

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

function printableHost(host) {
  return host === "0.0.0.0" ? "127.0.0.1" : host;
}

function handleHttpRequest(request, response) {
  const requestUrl = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
  const authenticated = isAuthenticatedRequest(requestUrl, request.headers);

  if (request.method === "GET" && requestUrl.pathname === "/healthz") {
    sendJson(response, 200, {
      ok: true,
      service: "zero-db-broker",
      now: new Date().toISOString(),
      uptimeSeconds: Math.round((Date.now() - startedAtMs) / 1000),
      authRequired: isAuthEnabled(),
      stats: authenticated ? brokerStats() : null
    });
    return;
  }

  if (request.method === "GET" && requestUrl.pathname === "/agents") {
    if (!authenticated) {
      sendUnauthorized(response);
      return;
    }

    sendJson(response, 200, {
      type: "broker.agents",
      version: 1,
      agents: serializeAgents({ includeHistory: false })
    });
    return;
  }

  sendJson(response, 404, {
    ok: false,
    error: "not_found",
    endpoints: {
      health: "/healthz",
      agents: "ws://host:port/agents",
      clients: "ws://host:port/clients"
    }
  });
}

function sendJson(response, statusCode, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
    "content-length": Buffer.byteLength(body)
  });
  response.end(body);
}

function sendUnauthorized(response) {
  sendJson(response, 401, {
    ok: false,
    error: "unauthorized",
    authRequired: true
  });
}

function handleUpgrade(request, socket, head) {
  const requestUrl = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
  const role = roleFromPath(requestUrl.pathname);

  if (!role) {
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
    return;
  }

  if (!isAuthenticatedRequest(requestUrl, request.headers)) {
    totalInvalidMessages += 1;
    socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    socket.destroy();
    log("warn", "websocket rejected", {
      role,
      path: requestUrl.pathname,
      reason: "unauthorized",
      remoteAddress: request.socket.remoteAddress || "unknown"
    });
    return;
  }

  wsServer.handleUpgrade(request, socket, head, (webSocket) => {
    webSocket.connectionMeta = {
      id: nextConnectionId++,
      role,
      path: requestUrl.pathname,
      connectedAtMs: Date.now(),
      remoteAddress: request.socket.remoteAddress || "unknown",
      agentId: sanitizeAgentId(requestUrl.searchParams.get("agentId") || ""),
      authenticated: true,
      subscriptions: null
    };
    wsServer.emit("connection", webSocket, request);
  });
}

function roleFromPath(pathname) {
  if (pathname === "/agents" || pathname === "/agent") {
    return "agent";
  }

  if (pathname === "/clients" || pathname === "/client" || pathname === "/ui") {
    return "client";
  }

  return null;
}

function handleWebSocketConnection(webSocket) {
  const meta = webSocket.connectionMeta;

  webSocket.on("message", (payload, isBinary) => {
    if (meta.role === "agent") {
      handleAgentMessage(webSocket, payload, isBinary);
      return;
    }

    handleClientMessage(webSocket, payload, isBinary);
  });

  webSocket.on("close", (code, reason) => {
    if (meta.role === "agent") {
      removeAgentSocket(webSocket);
    } else {
      uiClients.delete(meta.id);
    }

    log("info", "websocket closed", {
      id: meta.id,
      role: meta.role,
      agentId: meta.agentId || undefined,
      code,
      reason: reason.toString() || "none"
    });
  });

  webSocket.on("error", (error) => {
    log("warn", "websocket error", {
      id: meta.id,
      role: meta.role,
      message: error.message
    });
  });

  if (meta.role === "client") {
    uiClients.set(meta.id, {
      id: meta.id,
      socket: webSocket,
      connectedAtMs: meta.connectedAtMs,
      subscriptions: null,
      sentMessages: 0,
      droppedMessages: 0
    });

    safeSend(webSocket, {
      type: "broker.welcome",
      version: 1,
      clientId: meta.id,
      timestamp: new Date().toISOString(),
      endpoints: {
        agents: "/agents",
        clients: "/clients",
        health: "/healthz"
      },
      broadcastHz: config.broadcastHz,
      authRequired: isAuthEnabled()
    });

    safeSend(webSocket, createSnapshot({
      subscription: null,
      includeHistory: config.historyOnConnect > 0,
      historyLimit: config.historyOnConnect
    }));

    log("info", "ui client connected", {
      id: meta.id,
      connectedClients: uiClients.size
    });
    return;
  }

  if (meta.agentId) {
    attachAgentSocket(meta.agentId, webSocket);
  }

  log("info", "agent socket connected", {
    id: meta.id,
    provisionalAgentId: meta.agentId || undefined,
    connectedAgentSockets: agentSockets.size
  });
}

function handleAgentMessage(webSocket, payload, isBinary) {
  const meta = webSocket.connectionMeta;
  if (isBinary) {
    rejectMessage(webSocket, "binary_agent_messages_are_not_supported");
    return;
  }

  const rawJson = payload.toString();
  const parsed = parseJson(rawJson);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    rejectMessage(webSocket, "invalid_json_object");
    return;
  }

  const agentId = sanitizeAgentId(parsed.agentId || meta.agentId || "");
  if (!agentId) {
    rejectMessage(webSocket, "missing_agent_id");
    return;
  }

  attachAgentSocket(agentId, webSocket);
  recordAgentMessage(agentId, parsed, rawJson);
}

function handleClientMessage(webSocket, payload, isBinary) {
  const meta = webSocket.connectionMeta;
  if (isBinary) {
    rejectMessage(webSocket, "binary_client_messages_are_not_supported");
    return;
  }

  const parsed = parseJson(payload.toString());
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    rejectMessage(webSocket, "invalid_json_object");
    return;
  }

  totalUiMessages += 1;

  if (parsed.type === "client.ping") {
    safeSend(webSocket, {
      type: "broker.pong",
      version: 1,
      clientId: meta.id,
      clientTimestampMs: Number(parsed.timestampMs) || null,
      timestamp: new Date().toISOString(),
      timestampMs: Date.now()
    });
    return;
  }

  if (parsed.type === "client.subscribe") {
    const subscriptions = normalizeSubscription(parsed.agentIds);
    meta.subscriptions = subscriptions;

    const client = uiClients.get(meta.id);
    if (client) {
      client.subscriptions = subscriptions;
    }

    safeSend(webSocket, {
      type: "broker.subscription",
      version: 1,
      clientId: meta.id,
      agentIds: subscriptions ? Array.from(subscriptions) : "all",
      timestamp: new Date().toISOString()
    });
    return;
  }

  if (parsed.type === "client.getSnapshot") {
    safeSend(webSocket, createSnapshot({
      subscription: meta.subscriptions,
      includeHistory: parsed.includeHistory === true,
      historyLimit: readPayloadLimit(parsed.historyLimit, config.historyOnConnect)
    }));
    return;
  }

  safeSend(webSocket, {
    type: "broker.error",
    version: 1,
    error: "unsupported_client_message",
    receivedType: parsed.type || null,
    timestamp: new Date().toISOString()
  });
}

function parseJson(rawJson) {
  try {
    return JSON.parse(rawJson);
  } catch {
    return null;
  }
}

function isAuthEnabled() {
  return config.authToken.length > 0;
}

function isAuthenticatedRequest(requestUrl, headers) {
  if (!isAuthEnabled()) {
    return true;
  }

  return safeTokenEqual(readAuthToken(requestUrl, headers), config.authToken);
}

function readAuthToken(requestUrl, headers) {
  const queryToken = requestUrl.searchParams.get("token");
  if (queryToken) {
    return queryToken;
  }

  const monitorToken = headers["x-monitoring-token"];
  if (typeof monitorToken === "string" && monitorToken) {
    return monitorToken;
  }

  const authorization = headers.authorization;
  if (typeof authorization === "string") {
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (match) {
      return match[1].trim();
    }
  }

  return "";
}

function safeTokenEqual(received, expected) {
  if (!received) {
    return false;
  }

  const receivedBuffer = Buffer.from(received);
  const expectedBuffer = Buffer.from(expected);
  if (receivedBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(receivedBuffer, expectedBuffer);
}

function rejectMessage(webSocket, error) {
  totalInvalidMessages += 1;
  safeSend(webSocket, {
    type: "broker.error",
    version: 1,
    error,
    timestamp: new Date().toISOString()
  });
}

function normalizeSubscription(agentIds) {
  if (!Array.isArray(agentIds) || agentIds.length === 0) {
    return null;
  }

  const normalized = agentIds
    .map((agentId) => sanitizeAgentId(String(agentId || "")))
    .filter(Boolean);

  return normalized.length > 0 ? new Set(normalized) : null;
}

function readPayloadLimit(value, fallback) {
  const number = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(number)) {
    return fallback;
  }

  return Math.min(config.agentBufferSize, Math.max(0, number));
}

function attachAgentSocket(agentId, webSocket) {
  const meta = webSocket.connectionMeta;
  if (meta.agentId === agentId && agentSockets.get(meta.id) === webSocket) {
    return;
  }

  removeAgentSocket(webSocket);

  meta.agentId = agentId;
  agentSockets.set(meta.id, webSocket);

  const agent = ensureAgent(agentId);
  agent.connectionIds.add(meta.id);
  agent.online = true;
  agent.lastConnectedAtMs = Date.now();
}

function removeAgentSocket(webSocket) {
  const meta = webSocket.connectionMeta;
  if (!meta?.agentId) {
    return;
  }

  agentSockets.delete(meta.id);

  const agent = agents.get(meta.agentId);
  if (agent) {
    agent.connectionIds.delete(meta.id);
    agent.online = agent.connectionIds.size > 0;
    agent.lastDisconnectedAtMs = Date.now();
  }
}

function ensureAgent(agentId) {
  let agent = agents.get(agentId);
  if (agent) {
    return agent;
  }

  agent = {
    agentId,
    buffer: circularBuffer(config.agentBufferSize),
    connectionIds: new Set(),
    online: false,
    firstSeenAtMs: Date.now(),
    lastSeenAtMs: 0,
    lastConnectedAtMs: 0,
    lastDisconnectedAtMs: 0,
    receivedMessages: 0,
    receivedMetrics: 0,
    droppedMessages: 0,
    latestMessage: null,
    latestMetrics: null,
    latestRawJson: null
  };

  agents.set(agentId, agent);
  log("info", "agent registered", {
    agentId,
    bufferSize: config.agentBufferSize,
    knownAgents: agents.size
  });

  return agent;
}

function recordAgentMessage(agentId, message, rawJson) {
  const agent = ensureAgent(agentId);
  const receivedAtMs = Date.now();
  const envelope = {
    receivedAt: new Date(receivedAtMs).toISOString(),
    receivedAtMs,
    rawBytes: Buffer.byteLength(rawJson),
    message
  };

  const removed = agent.buffer.push(envelope);
  if (removed !== undefined) {
    agent.droppedMessages += 1;
  }

  agent.lastSeenAtMs = receivedAtMs;
  agent.receivedMessages += 1;
  agent.latestMessage = envelope;
  agent.latestRawJson = rawJson;

  if (message.type === "agent.metrics") {
    agent.receivedMetrics += 1;
    agent.latestMetrics = envelope;
  }

  totalAgentMessages += 1;

  if (config.verbose) {
    log("info", "agent message recorded", {
      agentId,
      type: message.type || "unknown",
      sequence: message.sequence,
      bufferCount: agent.buffer.count,
      droppedMessages: agent.droppedMessages
    });
  }
}

function broadcastSnapshot() {
  if (uiClients.size === 0) {
    return;
  }

  for (const client of uiClients.values()) {
    const snapshot = createSnapshot({
      subscription: client.subscriptions,
      includeHistory: false,
      historyLimit: 0
    });

    if (safeSend(client.socket, snapshot)) {
      client.sentMessages += 1;
    } else {
      client.droppedMessages += 1;
    }
  }

  totalBroadcasts += 1;
}

function createSnapshot({ subscription, includeHistory, historyLimit }) {
  return {
    type: "broker.snapshot",
    version: 1,
    timestamp: new Date().toISOString(),
    timestampMs: Date.now(),
    broadcastHz: config.broadcastHz,
    stats: brokerStats(),
    agents: serializeAgents({ subscription, includeHistory, historyLimit })
  };
}

function serializeAgents({ subscription = null, includeHistory = false, historyLimit = 0 }) {
  const nowMs = Date.now();
  const items = [];

  for (const agent of agents.values()) {
    if (subscription && !subscription.has(agent.agentId)) {
      continue;
    }

    const stale = agent.lastSeenAtMs > 0 && nowMs - agent.lastSeenAtMs > config.staleAgentMs;
    const serialized = {
      agentId: agent.agentId,
      online: agent.online,
      stale,
      connections: agent.connectionIds.size,
      firstSeenAt: isoOrNull(agent.firstSeenAtMs),
      lastSeenAt: isoOrNull(agent.lastSeenAtMs),
      lastConnectedAt: isoOrNull(agent.lastConnectedAtMs),
      lastDisconnectedAt: isoOrNull(agent.lastDisconnectedAtMs),
      receivedMessages: agent.receivedMessages,
      receivedMetrics: agent.receivedMetrics,
      droppedMessages: agent.droppedMessages,
      bufferCount: agent.buffer.count,
      bufferCapacity: agent.buffer.length,
      latest: agent.latestMetrics?.message ?? agent.latestMessage?.message ?? null,
      latestReceivedAt: agent.latestMetrics?.receivedAt ?? agent.latestMessage?.receivedAt ?? null
    };

    if (includeHistory) {
      serialized.history = takeLast(agent.buffer.toArray(), historyLimit).map((entry) => ({
        receivedAt: entry.receivedAt,
        receivedAtMs: entry.receivedAtMs,
        rawBytes: entry.rawBytes,
        message: entry.message
      }));
    }

    items.push(serialized);
  }

  return items.sort((a, b) => a.agentId.localeCompare(b.agentId));
}

function takeLast(items, limit) {
  if (limit <= 0) {
    return [];
  }

  return items.slice(Math.max(0, items.length - limit));
}

function brokerStats() {
  return {
    uptimeSeconds: Math.round((Date.now() - startedAtMs) / 1000),
    knownAgents: agents.size,
    onlineAgents: Array.from(agents.values()).filter((agent) => agent.online).length,
    agentSockets: agentSockets.size,
    uiClients: uiClients.size,
    totalAgentMessages,
    totalUiMessages,
    totalBroadcasts,
    totalDroppedBroadcasts,
    totalInvalidMessages
  };
}

function isoOrNull(timestampMs) {
  return timestampMs > 0 ? new Date(timestampMs).toISOString() : null;
}

function safeSend(webSocket, payload) {
  if (!webSocket || webSocket.readyState !== WS_OPEN) {
    return false;
  }

  if (webSocket.bufferedAmount > config.maxClientBufferedBytes) {
    totalDroppedBroadcasts += 1;
    return false;
  }

  try {
    webSocket.send(JSON.stringify(payload));
    return true;
  } catch (error) {
    log("warn", "websocket send failed", { message: error.message });
    return false;
  }
}

function sanitizeAgentId(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, "-")
    .replace(/^-+|-+$/g, "");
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
  if (broadcastTimer) {
    clearInterval(broadcastTimer);
  }

  for (const webSocket of agentSockets.values()) {
    webSocket.close(1001, `broker shutdown: ${reason}`);
  }

  for (const client of uiClients.values()) {
    client.socket.close(1001, `broker shutdown: ${reason}`);
  }

  wsServer.close(() => {
    server.close(() => {
      log("info", "broker stopped", {
        reason,
        stats: brokerStats()
      });
      process.exit(0);
    });
  });
}
