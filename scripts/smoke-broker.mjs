#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";

const require = createRequire(import.meta.url);
const WebSocket = require("ws");

const PORT = Number.parseInt(process.env.SMOKE_BROKER_PORT || "18080", 10);
const HOST = "127.0.0.1";
const TOKEN = `smoke-${Date.now()}`;
const ROOT = process.cwd();
const BROKER_URL = `ws://${HOST}:${PORT}/agents`;
const CLIENT_URL = `ws://${HOST}:${PORT}/clients`;
const HEALTH_URL = `http://${HOST}:${PORT}/healthz`;
const AGENTS_URL = `http://${HOST}:${PORT}/agents`;

const children = [];

process.on("SIGINT", () => shutdown(130));
process.on("SIGTERM", () => shutdown(143));

try {
  const broker = startProcess("broker", ["node", "apps/broker/src/index.js"], {
    BROKER_HOST: HOST,
    BROKER_PORT: String(PORT),
    BROKER_AUTH_TOKEN: TOKEN
  });

  await waitForBroker();
  await expectUnauthorizedAgents();
  await expectClientPing();

  const agent = startProcess("agent", ["node", "apps/agent/src/index.js"], {
    AGENT_ID: "smoke-agent",
    BROKER_URL,
    BROKER_AUTH_TOKEN: TOKEN,
    SAMPLE_INTERVAL_MS: "250"
  });

  const stats = await waitForAgentMessages();
  stopProcess(agent);
  stopProcess(broker);

  console.log(JSON.stringify({
    ok: true,
    knownAgents: stats.knownAgents,
    onlineAgents: stats.onlineAgents,
    totalAgentMessages: stats.totalAgentMessages
  }));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  shutdown(1);
}

function startProcess(name, args, env) {
  const child = spawn(args[0], args.slice(1), {
    cwd: ROOT,
    env: {
      ...process.env,
      ...env
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  child.stdout.on("data", (chunk) => forwardOutput(name, chunk, false));
  child.stderr.on("data", (chunk) => forwardOutput(name, chunk, true));
  child.on("exit", (code, signal) => {
    if (code && code !== 0 && signal !== "SIGTERM") {
      console.error(`[${name}] exited with code ${code}`);
    }
  });

  children.push(child);
  return child;
}

function forwardOutput(name, chunk, isError) {
  const lines = String(chunk).trim().split("\n").filter(Boolean);
  for (const line of lines) {
    const target = isError ? console.error : console.log;
    target(`[${name}] ${line}`);
  }
}

async function waitForBroker() {
  await eventually(async () => {
    const health = await fetchJson(HEALTH_URL, TOKEN);
    if (!health.ok) {
      throw new Error("broker healthcheck is not ok");
    }
  }, "broker did not become healthy");
}

async function expectUnauthorizedAgents() {
  const response = await fetch(AGENTS_URL);
  if (response.status !== 401) {
    throw new Error(`expected /agents without token to return 401, got ${response.status}`);
  }
}

async function expectClientPing() {
  await new Promise((resolve, reject) => {
    const startedAtMs = Date.now();
    const socket = new WebSocket(`${CLIENT_URL}?token=${encodeURIComponent(TOKEN)}`);
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error("client ping timed out"));
    }, 3000);

    socket.on("open", () => {
      socket.send(JSON.stringify({
        type: "client.ping",
        timestampMs: startedAtMs
      }));
    });

    socket.on("message", (payload) => {
      const message = JSON.parse(String(payload));
      if (message.type !== "broker.pong") {
        return;
      }

      clearTimeout(timer);
      const rttMs = Date.now() - startedAtMs;
      socket.close();

      if (rttMs > 1000) {
        reject(new Error(`client ping was too slow: ${rttMs}ms`));
        return;
      }

      resolve();
    });

    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function waitForAgentMessages() {
  let lastStats = null;

  await eventually(async () => {
    const health = await fetchJson(HEALTH_URL, TOKEN);
    lastStats = health.stats;
    if (!lastStats || lastStats.knownAgents < 1 || lastStats.totalAgentMessages < 2) {
      throw new Error("agent metrics have not arrived yet");
    }
  }, "agent metrics did not reach broker");

  return lastStats;
}

async function fetchJson(url, token) {
  const response = await fetch(url, {
    headers: token ? { authorization: `Bearer ${token}` } : undefined
  });

  if (!response.ok) {
    throw new Error(`${url} returned ${response.status}`);
  }

  return response.json();
}

async function eventually(fn, errorMessage) {
  const startedAt = Date.now();
  let lastError = null;

  while (Date.now() - startedAt < 8000) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      await delay(200);
    }
  }

  throw new Error(`${errorMessage}: ${lastError?.message || "timeout"}`);
}

function stopProcess(child) {
  if (!child.killed && child.exitCode === null) {
    child.kill("SIGTERM");
  }
}

function shutdown(code) {
  for (const child of children) {
    stopProcess(child);
  }
  process.exit(code);
}
