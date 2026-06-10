import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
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
  connections?: number;
  lastSeenAt?: string | null;
  latestReceivedAt?: string | null;
  receivedMetrics?: number;
  bufferCount?: number;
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

type BrokerPong = {
  type: "broker.pong";
  timestampMs?: number;
  clientTimestampMs?: number | null;
};

type DashboardState = {
  status: ConnectionStatus;
  brokerUrl: string;
  agents: AgentSummary[];
  samples: NetworkChartPoint[];
  latest: LiveNetworkSample | null;
  pingMs: number | null;
  stats: BrokerStats;
  manualAgentId: string | null;
  selectedAgentId: string | null;
  agentCount: number;
  onlineAgentCount: number;
  lastError: string | null;
};

const MAX_POINTS = 180;
const COMMIT_INTERVAL_MS = 100;
const RECONNECT_MIN_MS = 750;
const RECONNECT_MAX_MS = 6000;
const PING_INTERVAL_MS = 3000;
const PING_ERROR_MS = 10;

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
  const { width } = useWindowDimensions();

  const socketRef = useRef<WebSocket | null>(null);
  const agentsRef = useRef<AgentSummary[]>([]);
  const samplesRef = useRef<NetworkChartPoint[]>([]);
  const seenSampleKeysRef = useRef<Set<string>>(new Set());
  const manualAgentIdRef = useRef<string | null>(null);
  const selectedAgentIdRef = useRef<string | null>(null);
  const latestRef = useRef<LiveNetworkSample | null>(null);
  const pingMsRef = useRef<number | null>(null);
  const statsRef = useRef<BrokerStats>(EMPTY_STATS);
  const agentCountRef = useRef(0);
  const onlineAgentCountRef = useRef(0);
  const commitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastCommitAtRef = useRef(0);

  const [dashboard, setDashboard] = useState<DashboardState>({
    status: "connecting",
    brokerUrl,
    agents: [],
    samples: [],
    latest: null,
    pingMs: null,
    stats: EMPTY_STATS,
    manualAgentId: null,
    selectedAgentId: null,
    agentCount: 0,
    onlineAgentCount: 0,
    lastError: null
  });

  const requestSnapshot = () => {
    const socket = socketRef.current;
    if (socket?.readyState !== 1) {
      return;
    }

    socket.send(JSON.stringify({
      type: "client.getSnapshot",
      includeHistory: true,
      historyLimit: MAX_POINTS
    }));
  };

  const selectDashboardAgent = (agentId: string | null) => {
    manualAgentIdRef.current = agentId;

    const nextAgent = selectAgent(agentsRef.current, agentId);
    const nextAgentId = nextAgent?.agentId ?? null;

    if (selectedAgentIdRef.current !== nextAgentId) {
      samplesRef.current = [];
      seenSampleKeysRef.current.clear();
      latestRef.current = null;
      latestShared.value = null;
    }

    selectedAgentIdRef.current = nextAgentId;

    setDashboard((current) => ({
      ...current,
      manualAgentId: agentId,
      selectedAgentId: nextAgentId,
      samples: samplesRef.current.slice(),
      latest: latestRef.current
    }));

    requestSnapshot();
  };

  useEffect(() => {
    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let reconnectDelayMs = RECONNECT_MIN_MS;
    let disposed = false;

    const clearReconnect = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const clearPing = () => {
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
    };

    const sendPing = () => {
      if (!socket || socket.readyState !== 1) {
        return;
      }

      socket.send(JSON.stringify({
        type: "client.ping",
        timestampMs: Date.now()
      }));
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
          agents: agentsRef.current.slice(),
          samples: samplesRef.current.slice(),
          latest: latestRef.current,
          pingMs: pingMsRef.current,
          stats: statsRef.current,
          manualAgentId: manualAgentIdRef.current,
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
      clearPing();
      setDashboard((current) => ({
        ...current,
        status: current.latest ? "reconnecting" : "connecting",
        lastError: null
      }));

      socket = new WebSocket(brokerUrl);
      socketRef.current = socket;

      socket.onopen = () => {
        reconnectDelayMs = RECONNECT_MIN_MS;
        socket?.send(JSON.stringify({ type: "client.getSnapshot", includeHistory: true, historyLimit: MAX_POINTS }));
        sendPing();
        pingTimer = setInterval(sendPing, PING_INTERVAL_MS);
        scheduleCommit("connected", null);
      };

      socket.onmessage = (event) => {
        const message = parseJson(String(event.data));
        if (isBrokerSnapshot(message)) {
          applySnapshot(message);
          scheduleCommit("connected", null);
          return;
        }

        if (isBrokerPong(message)) {
          applyPong(message);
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
        clearPing();
        scheduleCommit(latestRef.current ? "reconnecting" : "offline", null);
        reconnectTimer = setTimeout(connect, delayMs);
      };
    };

    const applySnapshot = (snapshot: BrokerSnapshot) => {
      const agents = Array.isArray(snapshot.agents) ? snapshot.agents : [];
      const selectedAgent = selectAgent(agents, manualAgentIdRef.current);

      agentsRef.current = agents;
      statsRef.current = normalizeStats(snapshot.stats);
      agentCountRef.current = agents.length;
      onlineAgentCountRef.current = agents.filter((agent) => agent.online).length;

      if (!selectedAgent) {
        if (selectedAgentIdRef.current) {
          selectedAgentIdRef.current = null;
          samplesRef.current = [];
          seenSampleKeysRef.current.clear();
        }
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

    const applyPong = (pong: BrokerPong) => {
      const startedAtMs = safePositiveNumber(pong.clientTimestampMs);
      if (!startedAtMs) {
        return;
      }

      pingMsRef.current = Math.max(0, Math.round(Date.now() - startedAtMs));
    };

    connect();

    return () => {
      disposed = true;
      clearReconnect();
      clearPing();
      if (commitTimerRef.current) {
        clearTimeout(commitTimerRef.current);
        commitTimerRef.current = null;
      }
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        if (socketRef.current === socket) {
          socketRef.current = null;
        }
        socket.close();
      }
    };
  }, [brokerUrl, latestShared]);

  const latest = dashboard.latest;
  const statusLabel = statusText(dashboard.status);
  const chartAgent = dashboard.selectedAgentId ?? "Agent bekleniyor";
  const surfaceLabel = Platform.OS === "web" ? "Web panel" : "Mobil uygulama";
  const chartHeight = width >= 760 ? 320 : 260;
  const pingError = isPingError(dashboard.pingMs);

  return (
    <ScrollView
      style={styles.page}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.header}>
        <View style={styles.headingBlock}>
          <Text style={styles.eyebrow}>Zero-DB Monitoring / {surfaceLabel}</Text>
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
          label="Ping"
          value={formatPing(dashboard.pingMs)}
          detail={`limit ${PING_ERROR_MS}ms`}
          accent={pingError ? "#b15d4a" : "#4b67a1"}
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

      <AgentSelector
        agents={dashboard.agents}
        manualAgentId={dashboard.manualAgentId}
        selectedAgentId={dashboard.selectedAgentId}
        onSelect={selectDashboardAgent}
      />

      <View style={styles.chartPanel}>
        <NetworkChart
          data={dashboard.samples}
          latest={latestShared}
          statusLabel={statusLabel}
          agentLabel={chartAgent}
          title="Network RX/TX"
          height={chartHeight}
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
          value={pingError ? "Hata" : String(dashboard.stats.totalInvalidMessages)}
          detail={pingError ? `${formatPing(dashboard.pingMs)} ping ${PING_ERROR_MS}ms üstü` : dashboard.lastError ?? "akış normal"}
          accent={pingError ? "#b15d4a" : "#946200"}
        />
      </View>
    </ScrollView>
  );
}

function AgentSelector({
  agents,
  manualAgentId,
  selectedAgentId,
  onSelect
}: {
  agents: AgentSummary[];
  manualAgentId: string | null;
  selectedAgentId: string | null;
  onSelect: (agentId: string | null) => void;
}) {
  const onlineCount = agents.filter((agent) => agent.online && !agent.stale).length;

  return (
    <View style={styles.selectorPanel}>
      <View style={styles.selectorHeader}>
        <View style={styles.selectorTitleBlock}>
          <Text style={styles.selectorLabel}>Sunucular</Text>
          <Text style={styles.selectorValue}>
            {onlineCount}/{agents.length} canlı
          </Text>
        </View>
        <Text style={styles.selectorHint} numberOfLines={1}>
          {selectedAgentId ?? "seçim bekleniyor"}
        </Text>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.agentRail}
      >
        <AgentChip
          active={manualAgentId === null}
          detail="en canlı"
          label="Otomatik"
          onPress={() => onSelect(null)}
        />
        {agents.map((agent) => (
          <AgentChip
            key={agent.agentId}
            active={manualAgentId === agent.agentId || (manualAgentId === null && selectedAgentId === agent.agentId)}
            detail={formatAgentSignal(agent)}
            label={agent.agentId}
            offline={!agent.online || agent.stale}
            onPress={() => onSelect(agent.agentId)}
          />
        ))}
      </ScrollView>
    </View>
  );
}

function AgentChip({
  active,
  detail,
  label,
  offline = false,
  onPress
}: {
  active: boolean;
  detail: string;
  label: string;
  offline?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.agentChip,
        active && styles.agentChipActive,
        offline && styles.agentChipOffline,
        pressed && styles.agentChipPressed
      ]}
    >
      <View style={styles.agentChipTopline}>
        <View style={[styles.agentStatusDot, offline && styles.agentStatusDotOffline]} />
        <Text style={styles.agentChipLabel} numberOfLines={1}>
          {label}
        </Text>
      </View>
      <Text style={styles.agentChipDetail} numberOfLines={1}>
        {detail}
      </Text>
    </Pressable>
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
  const authToken =
    typeof process !== "undefined" ? process.env?.EXPO_PUBLIC_BROKER_AUTH_TOKEN : undefined;

  if (envUrl) {
    return withAuthToken(envUrl, authToken);
  }

  let resolvedUrl: string;
  if (Platform.OS === "android") {
    resolvedUrl = "ws://10.0.2.2:8080/clients";
  } else if (Platform.OS === "web") {
    const runtime = globalThis as unknown as {
      location?: {
        hostname?: string;
        protocol?: string;
      };
    };
    const host = runtime.location?.hostname || "127.0.0.1";
    const protocol = runtime.location?.protocol === "https:" ? "wss" : "ws";
    resolvedUrl = `${protocol}://${host}:8080/clients`;
  } else {
    resolvedUrl = "ws://127.0.0.1:8080/clients";
  }

  return withAuthToken(resolvedUrl, authToken);
}

function withAuthToken(url: string, token: string | undefined) {
  if (!token || /[?&]token=/.test(url)) {
    return url;
  }

  const hashIndex = url.indexOf("#");
  const base = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : url.slice(hashIndex);
  const separator = base.includes("?") ? "&" : "?";
  return `${base}${separator}token=${encodeURIComponent(token)}${hash}`;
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

function isBrokerPong(value: unknown): value is BrokerPong {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "broker.pong"
  );
}

function selectAgent(agents: AgentSummary[], requestedAgentId: string | null = null) {
  if (requestedAgentId) {
    const requested = agents.find((agent) => agent.agentId === requestedAgentId);
    if (requested) {
      return requested;
    }
  }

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

function formatPing(value: number | null) {
  if (value === null) {
    return "--";
  }

  return `${Math.round(Math.max(0, value))}ms`;
}

function isPingError(value: number | null) {
  return value !== null && value > PING_ERROR_MS;
}

function compactUrl(value: string) {
  return value
    .replace(/^wss?:\/\//, "")
    .replace(/([?&]token=)[^&#]+/g, "$1redacted");
}

function formatAgentSignal(agent: AgentSummary) {
  if (!agent.online) {
    return "çevrimdışı";
  }

  if (agent.stale) {
    return "gecikmiş";
  }

  if (agent.latest?.type !== "agent.metrics") {
    return "metrik yok";
  }

  return `CPU ${formatPercent(agent.latest.cpu?.currentLoad ?? 0)} RAM ${formatPercent(agent.latest.memory?.usedPercent ?? 0)}`;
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
  selectorPanel: {
    backgroundColor: "#ffffff",
    borderColor: "#d9e1e4",
    borderRadius: 8,
    borderWidth: 1,
    gap: 12,
    padding: 14
  },
  selectorHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between"
  },
  selectorTitleBlock: {
    flexShrink: 0
  },
  selectorLabel: {
    color: "#627078",
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0,
    textTransform: "uppercase"
  },
  selectorValue: {
    color: "#142026",
    fontSize: 18,
    fontWeight: "900",
    letterSpacing: 0,
    lineHeight: 24
  },
  selectorHint: {
    color: "#5f6e75",
    flex: 1,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0,
    textAlign: "right"
  },
  agentRail: {
    gap: 10,
    paddingRight: 2
  },
  agentChip: {
    backgroundColor: "#f8fafb",
    borderColor: "#d3dde1",
    borderRadius: 8,
    borderWidth: 1,
    gap: 6,
    minHeight: 62,
    paddingHorizontal: 12,
    paddingVertical: 10,
    width: 168
  },
  agentChipActive: {
    backgroundColor: "#e6f5ef",
    borderColor: "#007a6a"
  },
  agentChipOffline: {
    backgroundColor: "#faf7f4",
    borderColor: "#e0d4c9"
  },
  agentChipPressed: {
    opacity: 0.72
  },
  agentChipTopline: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8
  },
  agentStatusDot: {
    backgroundColor: "#19a974",
    borderRadius: 5,
    height: 10,
    width: 10
  },
  agentStatusDotOffline: {
    backgroundColor: "#b15d4a"
  },
  agentChipLabel: {
    color: "#142026",
    flex: 1,
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 0
  },
  agentChipDetail: {
    color: "#5f6e75",
    fontSize: 12,
    fontWeight: "700",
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
