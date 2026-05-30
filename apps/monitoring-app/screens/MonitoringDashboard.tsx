import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View
} from "react-native";
import { useSharedValue } from "react-native-reanimated";
import {
  NetworkChart,
  type LiveNetworkSample,
  type NetworkChartPoint
} from "@zero-db-monitoring/ui";

declare const process:
  | {
      env?: Record<string, string | undefined>;
    }
  | undefined;

type ConnectionStatus = "connecting" | "connected" | "reconnecting" | "offline";

type BrokerStats = {
  uptimeSeconds: number;
  knownAgents: number;
  onlineAgents: number;
  agentSockets: number;
  uiClients: number;
  totalAgentMessages: number;
  totalUiMessages: number;
  totalBroadcasts: number;
  totalDroppedBroadcasts: number;
  totalInvalidMessages: number;
};

type AgentSummary = {
  agentId: string;
  online: boolean;
  stale: boolean;
  latest: AgentMetrics | null;
  history?: AgentHistoryEntry[];
};

type AgentHistoryEntry = {
  message?: AgentMetrics;
};

type AgentMetrics = {
  type?: string;
  agentId?: string;
  sequence?: number;
  timestamp?: string;
  timestampMs?: number;
  cpu?: {
    currentLoad?: number;
  };
  memory?: {
    usedPercent?: number;
  };
  network?: {
    totals?: {
      rxBytesPerSecond?: number;
      txBytesPerSecond?: number;
    };
  };
};

type BrokerSnapshot = {
  type: "broker.snapshot";
  timestampMs?: number;
  stats?: Partial<BrokerStats>;
  agents?: AgentSummary[];
};

type DashboardState = {
  status: ConnectionStatus;
  brokerUrl: string;
  samples: NetworkChartPoint[];
  latest: LiveNetworkSample | null;
  stats: BrokerStats;
  selectedAgentId: string | null;
  agentCount: number;
  onlineAgentCount: number;
  lastError: string | null;
};

const MAX_POINTS = 180;
const COMMIT_INTERVAL_MS = 100;
const RECONNECT_MIN_MS = 750;
const RECONNECT_MAX_MS = 6000;

const EMPTY_STATS: BrokerStats = {
  uptimeSeconds: 0,
  knownAgents: 0,
  onlineAgents: 0,
  agentSockets: 0,
  uiClients: 0,
  totalAgentMessages: 0,
  totalUiMessages: 0,
  totalBroadcasts: 0,
  totalDroppedBroadcasts: 0,
  totalInvalidMessages: 0
};

export default function MonitoringDashboard() {
  const brokerUrl = useMemo(resolveBrokerUrl, []);
  const latestShared = useSharedValue<LiveNetworkSample | null>(null);

  const samplesRef = useRef<NetworkChartPoint[]>([]);
  const seenSampleKeysRef = useRef<Set<string>>(new Set());
  const selectedAgentIdRef = useRef<string | null>(null);
  const latestRef = useRef<LiveNetworkSample | null>(null);
  const statsRef = useRef<BrokerStats>(EMPTY_STATS);
  const agentCountRef = useRef(0);
  const onlineAgentCountRef = useRef(0);
  const commitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastCommitAtRef = useRef(0);

  const [dashboard, setDashboard] = useState<DashboardState>({
    status: "connecting",
    brokerUrl,
    samples: [],
    latest: null,
    stats: EMPTY_STATS,
    selectedAgentId: null,
    agentCount: 0,
    onlineAgentCount: 0,
    lastError: null
  });

  useEffect(() => {
    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectDelayMs = RECONNECT_MIN_MS;
    let disposed = false;

    const clearReconnect = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const scheduleCommit = (status?: ConnectionStatus, error?: string | null) => {
      if (disposed || commitTimerRef.current) {
        return;
      }

      const elapsedMs = Date.now() - lastCommitAtRef.current;
      const delayMs = Math.max(0, COMMIT_INTERVAL_MS - elapsedMs);

      commitTimerRef.current = setTimeout(() => {
        commitTimerRef.current = null;
        lastCommitAtRef.current = Date.now();

        setDashboard((current) => ({
          ...current,
          status: status ?? current.status,
          samples: samplesRef.current.slice(),
          latest: latestRef.current,
          stats: statsRef.current,
          selectedAgentId: selectedAgentIdRef.current,
          agentCount: agentCountRef.current,
          onlineAgentCount: onlineAgentCountRef.current,
          lastError: error === undefined ? current.lastError : error
        }));
      }, delayMs);
    };

    const connect = () => {
      if (disposed) {
        return;
      }

      clearReconnect();
      setDashboard((current) => ({
        ...current,
        status: current.latest ? "reconnecting" : "connecting",
        lastError: null
      }));

      socket = new WebSocket(brokerUrl);

      socket.onopen = () => {
        reconnectDelayMs = RECONNECT_MIN_MS;
        socket?.send(JSON.stringify({ type: "client.getSnapshot", includeHistory: true, historyLimit: MAX_POINTS }));
        scheduleCommit("connected", null);
      };

      socket.onmessage = (event) => {
        const message = parseJson(String(event.data));
        if (isBrokerSnapshot(message)) {
          applySnapshot(message);
          scheduleCommit("connected", null);
        }
      };

      socket.onerror = () => {
        scheduleCommit(undefined, "WebSocket bağlantı hatası");
      };

      socket.onclose = () => {
        if (disposed) {
          return;
        }

        const delayMs = reconnectDelayMs;
        reconnectDelayMs = Math.min(RECONNECT_MAX_MS, reconnectDelayMs * 1.7);
        scheduleCommit(latestRef.current ? "reconnecting" : "offline", null);
        reconnectTimer = setTimeout(connect, delayMs);
      };
    };

    const applySnapshot = (snapshot: BrokerSnapshot) => {
      const agents = Array.isArray(snapshot.agents) ? snapshot.agents : [];
      const selectedAgent = selectAgent(agents);

      statsRef.current = normalizeStats(snapshot.stats);
      agentCountRef.current = agents.length;
      onlineAgentCountRef.current = agents.filter((agent) => agent.online).length;

      if (!selectedAgent) {
        latestRef.current = null;
        latestShared.value = null;
        return;
      }

      if (selectedAgentIdRef.current !== selectedAgent.agentId) {
        selectedAgentIdRef.current = selectedAgent.agentId;
        samplesRef.current = [];
        seenSampleKeysRef.current.clear();
      }

      if (Array.isArray(selectedAgent.history)) {
        for (const entry of selectedAgent.history) {
          if (entry.message?.type === "agent.metrics") {
            appendMetric(selectedAgent, entry.message);
          }
        }
      }

      if (selectedAgent.latest?.type === "agent.metrics") {
        appendMetric(selectedAgent, selectedAgent.latest);
      }
    };

    const appendMetric = (agent: AgentSummary, metric: AgentMetrics) => {
      const liveSample = metricToLiveSample(agent, metric);
      const key = `${liveSample.agentId}:${liveSample.timestampMs}:${metric.sequence ?? 0}`;

      latestRef.current = liveSample;
      latestShared.value = liveSample;

      if (seenSampleKeysRef.current.has(key)) {
        return;
      }

      seenSampleKeysRef.current.add(key);
      samplesRef.current = [
        ...samplesRef.current,
        {
          timestampMs: liveSample.timestampMs,
          rxMbps: liveSample.rxMbps,
          txMbps: liveSample.txMbps
        }
      ].slice(-MAX_POINTS);
    };

    connect();

    return () => {
      disposed = true;
      clearReconnect();
      if (commitTimerRef.current) {
        clearTimeout(commitTimerRef.current);
        commitTimerRef.current = null;
      }
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        socket.close();
      }
    };
  }, [brokerUrl, latestShared]);

  const latest = dashboard.latest;
  const statusLabel = statusText(dashboard.status);
  const chartAgent = dashboard.selectedAgentId ?? "Agent bekleniyor";

  return (
    <ScrollView
      style={styles.page}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.header}>
        <View style={styles.headingBlock}>
          <Text style={styles.eyebrow}>Zero-DB Monitoring</Text>
          <Text style={styles.heading}>Gerçek Zamanlı Ağ ve Sistem İzleme</Text>
        </View>
        <View style={[styles.statusPill, statusPillStyle(dashboard.status)]}>
          <Text style={styles.statusPillText}>{statusLabel}</Text>
        </View>
      </View>

      <View style={styles.metricsGrid}>
        <MetricTile
          label="Broker"
          value={statusLabel}
          detail={compactUrl(dashboard.brokerUrl)}
          accent="#007a6a"
        />
        <MetricTile
          label="Agent"
          value={`${dashboard.onlineAgentCount}/${dashboard.agentCount}`}
          detail={chartAgent}
          accent="#b33682"
        />
        <MetricTile
          label="CPU"
          value={formatPercent(latest?.cpuPercent ?? 0)}
          detail="currentLoad"
          accent="#946200"
        />
        <MetricTile
          label="RAM"
          value={formatPercent(latest?.memoryPercent ?? 0)}
          detail="mem.used"
          accent="#4b67a1"
        />
      </View>

      <View style={styles.chartPanel}>
        <NetworkChart
          data={dashboard.samples}
          latest={latestShared}
          statusLabel={statusLabel}
          agentLabel={chartAgent}
          title="Network RX/TX"
          height={300}
        />
      </View>

      <View style={styles.footerGrid}>
        <MetricTile
          label="Mesaj"
          value={String(dashboard.stats.totalAgentMessages)}
          detail={`${dashboard.samples.length} örnek`}
          accent="#007a6a"
        />
        <MetricTile
          label="Yayın"
          value={String(dashboard.stats.totalBroadcasts)}
          detail={`${dashboard.stats.uiClients} UI client`}
          accent="#b33682"
        />
        <MetricTile
          label="Uptime"
          value={formatDuration(dashboard.stats.uptimeSeconds)}
          detail="broker"
          accent="#4b67a1"
        />
        <MetricTile
          label="Hata"
          value={String(dashboard.stats.totalInvalidMessages)}
          detail={dashboard.lastError ?? "akış normal"}
          accent="#946200"
        />
      </View>
    </ScrollView>
  );
}

function MetricTile({
  label,
  value,
  detail,
  accent
}: {
  label: string;
  value: string;
  detail: string;
  accent: string;
}) {
  return (
    <View style={styles.metricTile}>
      <View style={[styles.metricAccent, { backgroundColor: accent }]} />
      <Text style={styles.metricLabel}>{label}</Text>
      <Text style={styles.metricValue} numberOfLines={1}>
        {value}
      </Text>
      <Text style={styles.metricDetail} numberOfLines={1}>
        {detail}
      </Text>
    </View>
  );
}

function resolveBrokerUrl() {
  const envUrl =
    typeof process !== "undefined" ? process.env?.EXPO_PUBLIC_BROKER_WS_URL : undefined;

  if (envUrl) {
    return envUrl;
  }

  if (Platform.OS === "android") {
    return "ws://10.0.2.2:8080/clients";
  }

  if (Platform.OS === "web") {
    const runtime = globalThis as unknown as {
      location?: {
        hostname?: string;
        protocol?: string;
      };
    };
    const host = runtime.location?.hostname || "127.0.0.1";
    const protocol = runtime.location?.protocol === "https:" ? "wss" : "ws";
    return `${protocol}://${host}:8080/clients`;
  }

  return "ws://127.0.0.1:8080/clients";
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isBrokerSnapshot(value: unknown): value is BrokerSnapshot {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "broker.snapshot"
  );
}

function selectAgent(agents: AgentSummary[]) {
  const withMetrics = agents.filter((agent) => agent.latest?.type === "agent.metrics");
  return (
    withMetrics.find((agent) => agent.online && !agent.stale) ??
    withMetrics.find((agent) => agent.online) ??
    withMetrics[0] ??
    null
  );
}

function metricToLiveSample(agent: AgentSummary, metric: AgentMetrics): LiveNetworkSample {
  const rxBytesPerSecond = safeNumber(metric.network?.totals?.rxBytesPerSecond);
  const txBytesPerSecond = safeNumber(metric.network?.totals?.txBytesPerSecond);
  const timestampMs =
    safePositiveNumber(metric.timestampMs) ??
    (metric.timestamp ? Date.parse(metric.timestamp) : NaN);

  return {
    agentId: agent.agentId,
    online: agent.online && !agent.stale,
    timestampMs: Number.isFinite(timestampMs) ? timestampMs : Date.now(),
    rxMbps: roundMbps(bytesPerSecondToMbps(rxBytesPerSecond)),
    txMbps: roundMbps(bytesPerSecondToMbps(txBytesPerSecond)),
    cpuPercent: clampPercent(metric.cpu?.currentLoad),
    memoryPercent: clampPercent(metric.memory?.usedPercent)
  };
}

function normalizeStats(stats: Partial<BrokerStats> | undefined): BrokerStats {
  return {
    uptimeSeconds: safeInteger(stats?.uptimeSeconds),
    knownAgents: safeInteger(stats?.knownAgents),
    onlineAgents: safeInteger(stats?.onlineAgents),
    agentSockets: safeInteger(stats?.agentSockets),
    uiClients: safeInteger(stats?.uiClients),
    totalAgentMessages: safeInteger(stats?.totalAgentMessages),
    totalUiMessages: safeInteger(stats?.totalUiMessages),
    totalBroadcasts: safeInteger(stats?.totalBroadcasts),
    totalDroppedBroadcasts: safeInteger(stats?.totalDroppedBroadcasts),
    totalInvalidMessages: safeInteger(stats?.totalInvalidMessages)
  };
}

function safeNumber(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function safeInteger(value: unknown) {
  return Math.max(0, Math.round(safeNumber(value)));
}

function safePositiveNumber(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function clampPercent(value: unknown) {
  return Math.min(100, Math.max(0, safeNumber(value)));
}

function bytesPerSecondToMbps(value: number) {
  return (value * 8) / 1_000_000;
}

function roundMbps(value: number) {
  return Math.round(value * 100) / 100;
}

function formatPercent(value: number) {
  return `${Math.round(clampPercent(value))}%`;
}

function formatDuration(seconds: number) {
  if (seconds < 60) {
    return `${seconds}s`;
  }

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }

  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function compactUrl(value: string) {
  return value.replace(/^wss?:\/\//, "");
}

function statusText(status: ConnectionStatus) {
  switch (status) {
    case "connected":
      return "Bağlı";
    case "reconnecting":
      return "Yeniden bağlanıyor";
    case "offline":
      return "Çevrimdışı";
    default:
      return "Bağlanıyor";
  }
}

function statusPillStyle(status: ConnectionStatus) {
  if (status === "connected") {
    return {
      backgroundColor: "#e6f5ef",
      borderColor: "#9fd4bd"
    };
  }

  if (status === "offline") {
    return {
      backgroundColor: "#f8e8e6",
      borderColor: "#e1b2aa"
    };
  }

  return {
    backgroundColor: "#fff4d7",
    borderColor: "#e1c46d"
  };
}

const styles = StyleSheet.create({
  page: {
    backgroundColor: "#f5f7f8",
    flex: 1
  },
  content: {
    gap: 18,
    padding: 18,
    paddingBottom: 32
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between"
  },
  headingBlock: {
    flex: 1,
    minWidth: 0
  },
  eyebrow: {
    color: "#5f6e75",
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0,
    textTransform: "uppercase"
  },
  heading: {
    color: "#142026",
    fontSize: 24,
    fontWeight: "900",
    letterSpacing: 0,
    lineHeight: 30
  },
  statusPill: {
    borderRadius: 8,
    borderWidth: 1,
    minHeight: 36,
    paddingHorizontal: 12,
    paddingVertical: 8
  },
  statusPillText: {
    color: "#26343a",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0
  },
  metricsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12
  },
  footerGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12
  },
  metricTile: {
    backgroundColor: "#ffffff",
    borderColor: "#d9e1e4",
    borderRadius: 8,
    borderWidth: 1,
    flexBasis: 170,
    flexGrow: 1,
    gap: 4,
    minHeight: 104,
    minWidth: 0,
    padding: 14
  },
  metricAccent: {
    borderRadius: 999,
    height: 4,
    marginBottom: 4,
    width: 34
  },
  metricLabel: {
    color: "#627078",
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0,
    textTransform: "uppercase"
  },
  metricValue: {
    color: "#142026",
    fontSize: 22,
    fontWeight: "900",
    letterSpacing: 0,
    lineHeight: 28
  },
  metricDetail: {
    color: "#5f6e75",
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0
  },
  chartPanel: {
    backgroundColor: "#ffffff",
    borderColor: "#d9e1e4",
    borderRadius: 8,
    borderWidth: 1,
    padding: 14
  }
});
