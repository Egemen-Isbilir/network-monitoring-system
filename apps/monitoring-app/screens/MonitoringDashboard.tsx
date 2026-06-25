import React, { useEffect, useMemo, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  Platform,
  Pressable,
  ScrollView,
  Share,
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

type ConnectionStatus = "connecting" | "connected" | "reconnecting" | "offline" | "paused";
type DashboardTab = "live" | "history" | "system";
type HistoryIntervalSeconds = 1 | 5 | 10 | 30 | 60;
type HistoryViewMode = "all" | "errors";
type AccessMode = "admin" | "user";
type ErrorRecordKind = "broker" | "cpu" | "memory" | "download" | "upload" | "internetPing" | "jitter";
type InternetProbeStatus = "idle" | "checking" | "ok" | "error" | "paused";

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

type HistoryRecord = {
  id: string;
  agentId: string;
  timestampMs: number;
  rxMbps: number;
  txMbps: number;
  cpuPercent: number;
  memoryPercent: number;
  online: boolean;
};

type ErrorRecord = {
  id: string;
  alertKey: string;
  agentId: string | null;
  timestampMs: number;
  kind: ErrorRecordKind;
  label: string;
  message: string;
  detail: string;
};

type InternetProbeState = {
  status: InternetProbeStatus;
  pingMs: number | null;
  jitterMs: number | null;
  downloadMbps: number | null;
  uploadMbps: number | null;
  speedStatus: InternetProbeStatus;
  speedSampleCount: number;
  lastSpeedTestAtMs: number | null;
  speedError: string | null;
  sampleCount: number;
  lastCheckedAtMs: number | null;
  error: string | null;
};

type ThresholdSettings = {
  brokerLatencyMs: number;
  cpuPercent: number;
  memoryPercent: number;
  downloadMbps: number;
  uploadMbps: number;
  internetPingMs: number;
  jitterMs: number;
};

type NotificationMessage = {
  id: string;
  message: string;
  timestampMs: number;
};

const MAX_POINTS = 180;
const MAX_HISTORY_RECORDS = 120;
const MAX_ERROR_RECORDS = 240;
const HISTORY_STORAGE_KEY = "zero-db-monitoring.history.v1";
const ERROR_HISTORY_STORAGE_KEY = "zero-db-monitoring.errorHistory.v1";
const HISTORY_INTERVAL_STORAGE_KEY = "zero-db-monitoring.historyIntervalSeconds.v1";
const HISTORY_STARTED_AT_STORAGE_KEY = "zero-db-monitoring.historyStartedAtMs.v1";
const THRESHOLD_SETTINGS_STORAGE_KEY = "zero-db-monitoring.thresholdSettings.v1";
const ACCESS_MODE_STORAGE_KEY = "zero-db-monitoring.accessMode.v1";
const HISTORY_INTERVAL_OPTIONS: HistoryIntervalSeconds[] = [1, 5, 10, 30, 60];
const DEFAULT_HISTORY_INTERVAL_SECONDS: HistoryIntervalSeconds = 5;
const COMMIT_INTERVAL_MS = 100;
const RECONNECT_MIN_MS = 750;
const RECONNECT_MAX_MS = 6000;
const PING_INTERVAL_MS = 3000;
const INTERNET_PROBE_INTERVAL_MS = 5000;
const INTERNET_PROBE_TIMEOUT_MS = 3500;
const DEFAULT_INTERNET_PROBE_URL = "https://www.gstatic.com/generate_204";
const INTERNET_SPEED_TEST_BASE_URL = "https://speed.cloudflare.com";
const INTERNET_SPEED_INTERVAL_MS = 30000;
const INTERNET_SPEED_TIMEOUT_MS = 10000;
const DOWNLOAD_TEST_BYTES = 1_500_000;
const UPLOAD_TEST_BYTES = 750_000;
const DEFAULT_THRESHOLDS: ThresholdSettings = {
  brokerLatencyMs: 10,
  cpuPercent: 80,
  memoryPercent: 90,
  downloadMbps: 10,
  uploadMbps: 3,
  internetPingMs: 150,
  jitterMs: 40
};

type ThemePalette = {
  page: string;
  surface: string;
  text: string;
  muted: string;
  faint: string;
  border: string;
  chip: string;
  chipActive: string;
  chipOffline: string;
  chipOfflineBorder: string;
  switchTrack: string;
  switchKnob: string;
};

const LIGHT_THEME: ThemePalette = {
  page: "#f5f7f8",
  surface: "#ffffff",
  text: "#142026",
  muted: "#5f6e75",
  faint: "#627078",
  border: "#d9e1e4",
  chip: "#f8fafb",
  chipActive: "#e6f5ef",
  chipOffline: "#faf7f4",
  chipOfflineBorder: "#e0d4c9",
  switchTrack: "#d8e2e1",
  switchKnob: "#ffffff"
};

const DARK_THEME: ThemePalette = {
  page: "#101417",
  surface: "#171d21",
  text: "#eef5f4",
  muted: "#aebbc0",
  faint: "#8fa0a7",
  border: "#344148",
  chip: "#20282d",
  chipActive: "#183b35",
  chipOffline: "#302521",
  chipOfflineBorder: "#5a4037",
  switchTrack: "#39464b",
  switchKnob: "#eef5f4"
};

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

const EMPTY_INTERNET_PROBE: InternetProbeState = {
  status: "idle",
  pingMs: null,
  jitterMs: null,
  downloadMbps: null,
  uploadMbps: null,
  speedStatus: "idle",
  speedSampleCount: 0,
  lastSpeedTestAtMs: null,
  speedError: null,
  sampleCount: 0,
  lastCheckedAtMs: null,
  error: null
};

export default function MonitoringDashboard() {
  const brokerUrl = useMemo(resolveBrokerUrl, []);
  const internetProbeUrl = useMemo(resolveInternetProbeUrl, []);
  const latestShared = useSharedValue<LiveNetworkSample | null>(null);
  const { width } = useWindowDimensions();
  const [darkMode, setDarkMode] = useState(false);
  const [accessMode, setAccessMode] = useState<AccessMode>(loadLegacyAccessMode);
  const [monitoringEnabled, setMonitoringEnabled] = useState(true);
  const [activeTab, setActiveTab] = useState<DashboardTab>("live");
  const [historyRecords, setHistoryRecords] = useState<HistoryRecord[]>(loadLegacyWebHistoryRecords);
  const [errorRecords, setErrorRecords] = useState<ErrorRecord[]>(loadLegacyWebErrorRecords);
  const [historyIntervalSeconds, setHistoryIntervalSeconds] = useState<HistoryIntervalSeconds>(loadLegacyHistoryIntervalSeconds);
  const [historyViewMode, setHistoryViewMode] = useState<HistoryViewMode>("all");
  const [internetProbe, setInternetProbe] = useState<InternetProbeState>(EMPTY_INTERNET_PROBE);
  const [thresholds, setThresholds] = useState<ThresholdSettings>(loadLegacyThresholdSettings);
  const [notifications, setNotifications] = useState<NotificationMessage[]>([]);
  const [recordingStartedAtMs, setRecordingStartedAtMs] = useState(loadLegacyRecordingStartedAtMs);
  const [nowMs, setNowMs] = useState(Date.now);
  const isAdmin = accessMode === "admin";
  const theme = darkMode ? DARK_THEME : LIGHT_THEME;

  const socketRef = useRef<WebSocket | null>(null);
  const agentsRef = useRef<AgentSummary[]>([]);
  const samplesRef = useRef<NetworkChartPoint[]>([]);
  const historyRecordsRef = useRef<HistoryRecord[]>(historyRecords);
  const errorRecordsRef = useRef<ErrorRecord[]>(errorRecords);
  const thresholdsRef = useRef<ThresholdSettings>(thresholds);
  const historyIntervalSecondsRef = useRef<HistoryIntervalSeconds>(historyIntervalSeconds);
  const lastHistoryRecordAtRef = useRef<Map<string, number>>(toLatestHistoryRecordTimes(historyRecords));
  const activeErrorKeysRef = useRef<Set<string>>(new Set());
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

  useEffect(() => {
    historyRecordsRef.current = historyRecords;
    lastHistoryRecordAtRef.current = toLatestHistoryRecordTimes(historyRecords);
  }, [historyRecords]);

  useEffect(() => {
    errorRecordsRef.current = errorRecords;
  }, [errorRecords]);

  useEffect(() => {
    thresholdsRef.current = thresholds;
  }, [thresholds]);

  useEffect(() => {
    historyIntervalSecondsRef.current = historyIntervalSeconds;
  }, [historyIntervalSeconds]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!monitoringEnabled) {
      setInternetProbe((current) => ({
        ...current,
        status: "paused"
      }));
      return;
    }

    let disposed = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    let previousPingMs: number | null = null;
    let jitterWindow: number[] = [];

    const measureInternetProbe = async () => {
      if (disposed) {
        return;
      }

      const startedAtMs = Date.now();
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timeout = controller
        ? setTimeout(() => controller.abort(), INTERNET_PROBE_TIMEOUT_MS)
        : null;

      setInternetProbe((current) => ({
        ...current,
        status: "checking",
        error: null
      }));

      try {
        const requestInit: RequestInit = {
          cache: "no-store",
          method: "GET"
        };

        if (Platform.OS === "web") {
          requestInit.mode = "no-cors";
        }

        if (controller) {
          requestInit.signal = controller.signal;
        }

        await fetch(withCacheBuster(internetProbeUrl), requestInit);

        if (disposed) {
          return;
        }

        const nextPingMs = Math.max(0, Date.now() - startedAtMs);
        if (previousPingMs !== null) {
          jitterWindow = [...jitterWindow, Math.abs(nextPingMs - previousPingMs)].slice(-8);
        }
        previousPingMs = nextPingMs;

        const nextJitterMs =
          jitterWindow.length === 0
            ? 0
            : Math.round(jitterWindow.reduce((sum, value) => sum + value, 0) / jitterWindow.length);

        setInternetProbe((current) => ({
          ...current,
          status: "ok",
          pingMs: Math.round(nextPingMs),
          jitterMs: nextJitterMs,
          sampleCount: current.sampleCount + 1,
          lastCheckedAtMs: Date.now(),
          error: null
        }));
      } catch {
        if (!disposed) {
          setInternetProbe((current) => ({
            ...current,
            status: "error",
            lastCheckedAtMs: Date.now(),
            error: "internet ölçümü alınamadı"
          }));
        }
      } finally {
        if (timeout) {
          clearTimeout(timeout);
        }
      }
    };

    measureInternetProbe();
    timer = setInterval(measureInternetProbe, INTERNET_PROBE_INTERVAL_MS);

    return () => {
      disposed = true;
      if (timer) {
        clearInterval(timer);
      }
    };
  }, [internetProbeUrl, monitoringEnabled]);

  useEffect(() => {
    if (!monitoringEnabled) {
      setInternetProbe((current) => ({
        ...current,
        speedStatus: "paused"
      }));
      return;
    }

    let disposed = false;
    let timer: ReturnType<typeof setInterval> | null = null;

    const measureInternetSpeed = async () => {
      if (disposed) {
        return;
      }

      setInternetProbe((current) => ({
        ...current,
        speedStatus: "checking",
        speedError: null
      }));

      try {
        const [downloadMbps, uploadMbps] = await runInternetSpeedTest();
        if (disposed) {
          return;
        }

        setInternetProbe((current) => ({
          ...current,
          downloadMbps,
          uploadMbps,
          speedStatus: "ok",
          speedSampleCount: current.speedSampleCount + 1,
          lastSpeedTestAtMs: Date.now(),
          speedError: null
        }));
      } catch {
        if (!disposed) {
          setInternetProbe((current) => ({
            ...current,
            speedStatus: "error",
            lastSpeedTestAtMs: Date.now(),
            speedError: "hız ölçümü alınamadı"
          }));
        }
      }
    };

    measureInternetSpeed();
    timer = setInterval(measureInternetSpeed, INTERNET_SPEED_INTERVAL_MS);

    return () => {
      disposed = true;
      if (timer) {
        clearInterval(timer);
      }
    };
  }, [monitoringEnabled]);

  useEffect(() => {
    let disposed = false;

    const hydrateHistory = async () => {
      const storedRecords = await loadPersistedHistoryRecords();
      if (disposed) {
        return;
      }

      setHistoryRecords((currentRecords) => {
        const nextRecords = mergeHistoryRecords(currentRecords, storedRecords);
        historyRecordsRef.current = nextRecords;
        persistHistoryRecords(nextRecords);
        return nextRecords;
      });
    };

    hydrateHistory();

    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    let disposed = false;

    const hydrateThresholds = async () => {
      const storedThresholds = await loadPersistedThresholdSettings();
      if (disposed) {
        return;
      }

      thresholdsRef.current = storedThresholds;
      setThresholds(storedThresholds);
      persistThresholdSettings(storedThresholds);
    };

    hydrateThresholds();

    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    let disposed = false;

    const hydrateAccessMode = async () => {
      const storedMode = await loadPersistedAccessMode();
      if (disposed) {
        return;
      }

      setAccessMode(storedMode);
      persistAccessMode(storedMode);
    };

    hydrateAccessMode();

    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    let disposed = false;

    const hydrateErrorHistory = async () => {
      const storedRecords = await loadPersistedErrorRecords();
      if (disposed) {
        return;
      }

      setErrorRecords((currentRecords) => {
        const nextRecords = mergeErrorRecords(currentRecords, storedRecords);
        errorRecordsRef.current = nextRecords;
        persistErrorRecords(nextRecords);
        return nextRecords;
      });
    };

    hydrateErrorHistory();

    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    let disposed = false;

    const hydrateHistoryInterval = async () => {
      const storedInterval = await loadPersistedHistoryIntervalSeconds();
      if (disposed) {
        return;
      }

      historyIntervalSecondsRef.current = storedInterval;
      setHistoryIntervalSeconds(storedInterval);
      persistHistoryIntervalSeconds(storedInterval);
    };

    hydrateHistoryInterval();

    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    let disposed = false;

    const hydrateRecordingStartedAt = async () => {
      const storedStartedAtMs = await loadPersistedRecordingStartedAtMs();
      if (disposed) {
        return;
      }

      const nextStartedAtMs = storedStartedAtMs ?? recordingStartedAtMs;
      setRecordingStartedAtMs(nextStartedAtMs);
      persistRecordingStartedAtMs(nextStartedAtMs);
    };

    hydrateRecordingStartedAt();

    return () => {
      disposed = true;
    };
  }, []);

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

  const recordHistorySample = (sample: LiveNetworkSample) => {
    const intervalMs = historyIntervalSecondsRef.current * 1000;
    const previousRecordAt = lastHistoryRecordAtRef.current.get(sample.agentId) ?? 0;
    if (previousRecordAt > 0 && sample.timestampMs - previousRecordAt < intervalMs) {
      return;
    }

    const record: HistoryRecord = {
      id: `${sample.agentId}:${sample.timestampMs}:${sample.rxMbps}:${sample.txMbps}`,
      agentId: sample.agentId,
      timestampMs: sample.timestampMs,
      rxMbps: sample.rxMbps,
      txMbps: sample.txMbps,
      cpuPercent: sample.cpuPercent,
      memoryPercent: sample.memoryPercent,
      online: sample.online
    };

    if (historyRecordsRef.current.some((item) => item.id === record.id)) {
      return;
    }

    const nextRecords = mergeHistoryRecords([record], historyRecordsRef.current);
    historyRecordsRef.current = nextRecords;
    lastHistoryRecordAtRef.current.set(sample.agentId, sample.timestampMs);
    setHistoryRecords(nextRecords);
    persistHistoryRecords(nextRecords);
  };

  const recordErrorEvents = (events: ErrorRecord[]) => {
    if (events.length === 0) {
      return;
    }

    const nextRecords = mergeErrorRecords(events, errorRecordsRef.current);
    errorRecordsRef.current = nextRecords;
    setErrorRecords(nextRecords);
    persistErrorRecords(nextRecords);
    pushNotifications(events);
  };

  const updateMetricErrors = (sample: LiveNetworkSample) => {
    const events = metricSampleToErrorRecords(sample, thresholdsRef.current);
    const currentKeys = new Set(events.map((event) => event.alertKey));
    const agentPrefix = `${sample.agentId}:`;
    const nextEvents: ErrorRecord[] = [];

    for (const event of events) {
      if (!activeErrorKeysRef.current.has(event.alertKey)) {
        nextEvents.push(event);
      }
      activeErrorKeysRef.current.add(event.alertKey);
    }

    for (const activeKey of [...activeErrorKeysRef.current]) {
      if (activeKey.startsWith(agentPrefix) && !currentKeys.has(activeKey)) {
        activeErrorKeysRef.current.delete(activeKey);
      }
    }

    recordErrorEvents(nextEvents);
  };

  const updateBrokerLatencyError = (pingMs: number | null) => {
    const event = brokerLatencyToErrorRecord(pingMs, thresholdsRef.current);
    const alertKey = "broker:latency";

    if (!event) {
      activeErrorKeysRef.current.delete(alertKey);
      return;
    }

    if (activeErrorKeysRef.current.has(alertKey)) {
      return;
    }

    activeErrorKeysRef.current.add(alertKey);
    recordErrorEvents([event]);
  };

  const updateInternetProbeErrors = (probe: InternetProbeState) => {
    const events = internetProbeToErrorRecords(probe, thresholdsRef.current);
    const currentKeys = new Set(events.map((event) => event.alertKey));
    const internetKeys = ["internet:download", "internet:upload", "internet:ping", "internet:jitter"];
    const nextEvents: ErrorRecord[] = [];

    for (const event of events) {
      if (!activeErrorKeysRef.current.has(event.alertKey)) {
        nextEvents.push(event);
      }
      activeErrorKeysRef.current.add(event.alertKey);
    }

    for (const key of internetKeys) {
      if (!currentKeys.has(key)) {
        activeErrorKeysRef.current.delete(key);
      }
    }

    recordErrorEvents(nextEvents);
  };

  const pushNotifications = (events: ErrorRecord[]) => {
    const nextNotifications = events.map((event) => ({
      id: `${event.id}:notification`,
      message: event.message,
      timestampMs: Date.now()
    }));

    setNotifications((current) => [...nextNotifications, ...current].slice(0, 4));

    for (const notification of nextNotifications) {
      setTimeout(() => {
        setNotifications((current) => current.filter((item) => item.id !== notification.id));
      }, 6500);
    }
  };

  useEffect(() => {
    updateInternetProbeErrors(internetProbe);
  }, [internetProbe, thresholds]);

  const clearHistoryRecords = () => {
    if (!isAdmin) {
      return;
    }

    historyRecordsRef.current = [];
    errorRecordsRef.current = [];
    lastHistoryRecordAtRef.current = new Map();
    activeErrorKeysRef.current = new Set();
    const nextStartedAtMs = Date.now();
    setHistoryRecords([]);
    setErrorRecords([]);
    setRecordingStartedAtMs(nextStartedAtMs);
    persistHistoryRecords([]);
    persistErrorRecords([]);
    persistRecordingStartedAtMs(nextStartedAtMs);
  };

  const selectHistoryInterval = (value: HistoryIntervalSeconds) => {
    if (!isAdmin) {
      return;
    }

    historyIntervalSecondsRef.current = value;
    setHistoryIntervalSeconds(value);
    persistHistoryIntervalSeconds(value);
  };

  const toggleMonitoring = () => {
    if (!isAdmin) {
      return;
    }

    setMonitoringEnabled((current) => !current);
  };

  const selectAccessMode = (mode: AccessMode) => {
    setAccessMode(mode);
    persistAccessMode(mode);
  };

  const updateThreshold = (key: keyof ThresholdSettings, delta: number) => {
    if (!isAdmin) {
      return;
    }

    setThresholds((current) => {
      const next = normalizeThresholdSettings({
        ...current,
        [key]: current[key] + delta
      });
      thresholdsRef.current = next;
      persistThresholdSettings(next);
      return next;
    });
  };

  const exportHistoryReport = async () => {
    if (!isAdmin) {
      return;
    }

    const reportText = buildHistoryReport({
      brokerUrl: dashboard.brokerUrl,
      errorRecords,
      generatedAtMs: Date.now(),
      historyIntervalSeconds,
      internetProbe,
      latest: dashboard.latest,
      records: historyRecords,
      recordingStartedAtMs,
      selectedAgentId: dashboard.selectedAgentId
    });
    const filename = `zero-db-monitoring-report-${formatFileTimestamp(Date.now())}.txt`;

    if (downloadTextFile(filename, reportText)) {
      return;
    }

    await Share.share({
      title: "Zero DB Monitoring raporu",
      message: reportText
    });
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
    if (!monitoringEnabled) {
      if (socketRef.current) {
        socketRef.current.close();
        socketRef.current = null;
      }

      setDashboard((current) => ({
        ...current,
        status: "paused",
        lastError: null
      }));
      return;
    }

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
      recordHistorySample(liveSample);
      updateMetricErrors(liveSample);
    };

    const applyPong = (pong: BrokerPong) => {
      const startedAtMs = safePositiveNumber(pong.clientTimestampMs);
      if (!startedAtMs) {
        return;
      }

      pingMsRef.current = Math.max(0, Math.round(Date.now() - startedAtMs));
      updateBrokerLatencyError(pingMsRef.current);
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
  }, [brokerUrl, latestShared, monitoringEnabled]);

  const latest = dashboard.latest;
  const statusLabel = statusText(dashboard.status);
  const chartAgent = displayAgentName(dashboard.selectedAgentId);
  const surfaceLabel = Platform.OS === "web" ? "Web panel" : "Mobil uygulama";
  const chartHeight = width >= 760 ? 320 : 260;
  const pingError = isBrokerLatencyError(dashboard.pingMs, thresholds);
  const cpuError = isPercentError(latest?.cpuPercent, thresholds.cpuPercent);
  const memoryError = isPercentError(latest?.memoryPercent, thresholds.memoryPercent);
  const downloadError = isLowSpeedError(internetProbe.downloadMbps, thresholds.downloadMbps);
  const uploadError = isLowSpeedError(internetProbe.uploadMbps, thresholds.uploadMbps);
  const internetPingError = isLatencyError(internetProbe.pingMs, thresholds.internetPingMs);
  const jitterError = isLatencyError(internetProbe.jitterMs, thresholds.jitterMs);
  const healthAlerts = getHealthAlerts({
    internetProbe,
    latest,
    pingMs: dashboard.pingMs,
    thresholds
  });

  return (
    <View style={[styles.appShell, { backgroundColor: theme.page }]}>
      <ScrollView
        style={styles.page}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
      <View style={styles.header}>
        <View style={styles.headingBlock}>
          <Text style={[styles.heading, { color: theme.text }]}>Gerçek Zamanlı Ağ ve Sistem İzleme</Text>
          <Text style={[styles.brandText, { color: theme.muted }]}>ZERO DB / {surfaceLabel}</Text>
        </View>
        <ThemeSwitch
          darkMode={darkMode}
          onToggle={() => setDarkMode((current) => !current)}
          theme={theme}
        />
      </View>

      <NotificationStack notifications={notifications} theme={theme} />

      {healthAlerts.length > 0 ? (
        <HealthAlertBanner alerts={healthAlerts} theme={theme} />
      ) : null}

      <View style={styles.metricsGrid}>
        <MetricTile
          label="Broker (Merkez sunucu)"
          value={statusLabel}
          detail={compactUrl(dashboard.brokerUrl)}
          accent="#007a6a"
          theme={theme}
        />
        <MetricTile
          label="Broker gecikmesi"
          value={formatPing(dashboard.pingMs)}
          detail={`Panel -> Broker -> Panel`}
          accent={pingError ? "#b15d4a" : "#4b67a1"}
          theme={theme}
        />
        <MetricTile
          label="Download"
          value={formatMbps(internetProbe.downloadMbps)}
          detail={`${formatInternetSpeedStatus(internetProbe)} / min ${thresholds.downloadMbps} Mbps`}
          accent={downloadError ? "#b15d4a" : "#007a6a"}
          theme={theme}
        />
        <MetricTile
          label="Upload"
          value={formatMbps(internetProbe.uploadMbps)}
          detail={`${formatInternetSpeedStatus(internetProbe)} / min ${thresholds.uploadMbps} Mbps`}
          accent={uploadError ? "#b15d4a" : "#b33682"}
          theme={theme}
        />
        <MetricTile
          label="İnternet pingi (HTTP)"
          value={formatPing(internetProbe.pingMs)}
          detail={`${formatInternetProbeStatus(internetProbe)} / max ${thresholds.internetPingMs}ms`}
          accent={internetProbe.status === "error" || internetPingError ? "#b15d4a" : "#4b67a1"}
          theme={theme}
        />
        <MetricTile
          label="Jitter"
          value={formatPing(internetProbe.jitterMs)}
          detail={`${internetProbe.sampleCount} HTTP ölçüm / max ${thresholds.jitterMs}ms`}
          accent={jitterError ? "#b15d4a" : "#946200"}
          theme={theme}
        />
        <MetricTile
          label="Agent"
          value={`${dashboard.onlineAgentCount}/${dashboard.agentCount}`}
          detail={chartAgent}
          accent="#b33682"
          theme={theme}
        />
        <MetricTile
          label="CPU"
          value={formatPercent(latest?.cpuPercent ?? 0)}
          detail={`${thresholds.cpuPercent}% üstü hata`}
          accent={cpuError ? "#b15d4a" : "#946200"}
          theme={theme}
        />
        <MetricTile
          label="RAM"
          value={formatPercent(latest?.memoryPercent ?? 0)}
          detail={`${thresholds.memoryPercent}% üstü hata`}
          accent={memoryError ? "#b15d4a" : "#4b67a1"}
          theme={theme}
        />
        <MetricTile
          label="Geçmiş"
          value={String(historyRecords.length)}
          detail={`${errorRecords.length} hata / ${historyIntervalSeconds}s aralık`}
          accent="#6f5fb5"
          theme={theme}
        />
      </View>

      <ActionToolbar
        editable={isAdmin}
        historyCount={historyRecords.length}
        historyIntervalSeconds={historyIntervalSeconds}
        monitoringEnabled={monitoringEnabled}
        onAutoSelect={() => selectDashboardAgent(null)}
        onClearHistory={clearHistoryRecords}
        onHistoryIntervalChange={selectHistoryInterval}
        onRefresh={requestSnapshot}
        onToggleMonitoring={toggleMonitoring}
        theme={theme}
        thresholds={thresholds}
        onThresholdChange={updateThreshold}
      />

      <DashboardTabs
        activeTab={activeTab}
        errorCount={errorRecords.length}
        historyCount={historyRecords.length}
        onChange={setActiveTab}
        sampleCount={dashboard.samples.length}
        theme={theme}
      />

      {activeTab === "live" ? (
        <>
          <AgentSelector
            agents={dashboard.agents}
            manualAgentId={dashboard.manualAgentId}
            selectedAgentId={dashboard.selectedAgentId}
            onSelect={selectDashboardAgent}
            theme={theme}
          />

          <View style={[styles.chartPanel, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <NetworkChart
              data={dashboard.samples}
              latest={latestShared}
              statusLabel={statusLabel}
              agentLabel={chartAgent}
              title="Network RX/TX"
              height={chartHeight}
              colorMode={darkMode ? "dark" : "light"}
            />
          </View>
        </>
      ) : null}

      {activeTab === "history" ? (
        <HistoryPanel
          editable={isAdmin}
          errorRecords={errorRecords}
          mode={historyViewMode}
          nowMs={nowMs}
          onChangeMode={setHistoryViewMode}
          records={historyRecords}
          recordingStartedAtMs={recordingStartedAtMs}
          selectedAgentId={dashboard.selectedAgentId}
          onClear={clearHistoryRecords}
          onExportReport={exportHistoryReport}
          theme={theme}
        />
      ) : null}

      {activeTab === "system" ? (
        <SystemPanel
          dashboard={dashboard}
          healthAlerts={healthAlerts}
          statusLabel={statusLabel}
          theme={theme}
          thresholds={thresholds}
        />
      ) : null}

      <View style={styles.bottomStatusRow}>
        <View style={[styles.statusPill, statusPillStyle(dashboard.status, darkMode)]}>
          <Text style={[styles.statusPillText, { color: darkMode ? theme.text : "#26343a" }]}>
            {statusLabel}
          </Text>
        </View>
      </View>
      </ScrollView>
      <AccessModeSwitch
        mode={accessMode}
        onChange={selectAccessMode}
        theme={theme}
      />
    </View>
  );
}

function HealthAlertBanner({
  alerts,
  theme
}: {
  alerts: string[];
  theme: ThemePalette;
}) {
  return (
    <View style={[styles.alertBanner, { backgroundColor: theme.chipOffline, borderColor: theme.chipOfflineBorder }]}>
      <Text style={styles.alertBannerTitle} numberOfLines={1}>
        Hata
      </Text>
      <Text style={[styles.alertBannerText, { color: theme.text }]} numberOfLines={3}>
        {alerts.join(" / ")}
      </Text>
    </View>
  );
}

function AccessModeSwitch({
  mode,
  onChange,
  theme
}: {
  mode: AccessMode;
  onChange: (mode: AccessMode) => void;
  theme: ThemePalette;
}) {
  const options: Array<{ id: AccessMode; label: string }> = [
    { id: "admin", label: "Admin" },
    { id: "user", label: "User" }
  ];

  return (
    <View style={[styles.accessModeSwitch, { backgroundColor: theme.surface, borderColor: theme.border }]}>
      {options.map((option) => {
        const active = option.id === mode;
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            key={option.id}
            onPress={() => onChange(option.id)}
            style={({ pressed }) => [
              styles.accessModeButton,
              { backgroundColor: theme.chip, borderColor: theme.border },
              active && { backgroundColor: theme.chipActive, borderColor: "#007a6a" },
              pressed && styles.toolbarButtonPressed
            ]}
          >
            <Text style={[styles.accessModeText, { color: theme.text }]} numberOfLines={1}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function NotificationStack({
  notifications,
  theme
}: {
  notifications: NotificationMessage[];
  theme: ThemePalette;
}) {
  if (notifications.length === 0) {
    return null;
  }

  return (
    <View style={styles.notificationStack} pointerEvents="none">
      {notifications.map((notification) => (
        <View
          key={notification.id}
          style={[styles.notificationToast, { backgroundColor: theme.chipOffline, borderColor: theme.chipOfflineBorder }]}
        >
          <Text style={styles.notificationTitle} numberOfLines={1}>
            Hata bildirimi
          </Text>
          <Text style={[styles.notificationText, { color: theme.text }]} numberOfLines={2}>
            {notification.message}
          </Text>
          <Text style={[styles.notificationTime, { color: theme.muted }]} numberOfLines={1}>
            {formatClock(notification.timestampMs)}
          </Text>
        </View>
      ))}
    </View>
  );
}

function ActionToolbar({
  editable,
  historyCount,
  historyIntervalSeconds,
  monitoringEnabled,
  onAutoSelect,
  onClearHistory,
  onHistoryIntervalChange,
  onRefresh,
  onThresholdChange,
  onToggleMonitoring,
  theme,
  thresholds
}: {
  editable: boolean;
  historyCount: number;
  historyIntervalSeconds: HistoryIntervalSeconds;
  monitoringEnabled: boolean;
  onAutoSelect: () => void;
  onClearHistory: () => void;
  onHistoryIntervalChange: (value: HistoryIntervalSeconds) => void;
  onRefresh: () => void;
  onThresholdChange: (key: keyof ThresholdSettings, delta: number) => void;
  onToggleMonitoring: () => void;
  theme: ThemePalette;
  thresholds: ThresholdSettings;
}) {
  return (
    <View style={[styles.toolbarPanel, { backgroundColor: theme.surface, borderColor: theme.border }]}>
      <View style={styles.toolbarTitleBlock}>
        <Text style={[styles.toolbarLabel, { color: theme.faint }]}>Kontroller</Text>
        <Text style={[styles.toolbarValue, { color: theme.text }]} numberOfLines={1}>
          Canlı veri akışı
        </Text>
      </View>
      <View style={styles.toolbarActions}>
        <ToolbarButton
          disabled={!editable}
          label={monitoringEnabled ? "Durdur" : "Başlat"}
          onPress={onToggleMonitoring}
          theme={theme}
          tone={monitoringEnabled ? "danger" : "default"}
        />
        <ToolbarButton disabled={!editable || !monitoringEnabled} label="Yenile" onPress={onRefresh} theme={theme} />
        <ToolbarButton disabled={!editable} label="Otomatik" onPress={onAutoSelect} theme={theme} />
        <ToolbarButton
          disabled={!editable || historyCount === 0}
          label="Temizle"
          onPress={onClearHistory}
          theme={theme}
          tone="danger"
        />
      </View>
      {editable ? (
        <>
          <HistoryIntervalSelector
            onChange={onHistoryIntervalChange}
            theme={theme}
            value={historyIntervalSeconds}
          />
          <ThresholdSettingsPanel
            onChange={onThresholdChange}
            theme={theme}
            thresholds={thresholds}
          />
        </>
      ) : (
        <View style={[styles.lockedNotice, { borderColor: theme.border }]}>
          <Text style={[styles.lockedNoticeText, { color: theme.muted }]}>
            User modu: ayarlar kilitli, sadece izleme açık.
          </Text>
        </View>
      )}
    </View>
  );
}

function HistoryIntervalSelector({
  onChange,
  theme,
  value
}: {
  onChange: (value: HistoryIntervalSeconds) => void;
  theme: ThemePalette;
  value: HistoryIntervalSeconds;
}) {
  return (
    <View style={[styles.intervalSelector, { borderColor: theme.border }]}>
      <View style={styles.intervalSelectorHeader}>
        <Text style={[styles.intervalLabel, { color: theme.faint }]}>Kayıt aralığı</Text>
        <Text style={[styles.intervalValue, { color: theme.text }]}>{value}s</Text>
      </View>
      <View style={styles.intervalOptions}>
        {HISTORY_INTERVAL_OPTIONS.map((option) => {
          const active = option === value;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              key={option}
              onPress={() => onChange(option)}
              style={({ pressed }) => [
                styles.intervalOption,
                { backgroundColor: theme.chip, borderColor: theme.border },
                active && { backgroundColor: theme.chipActive, borderColor: "#007a6a" },
                pressed && styles.intervalOptionPressed
              ]}
            >
              <Text style={[styles.intervalOptionText, { color: theme.text }]} numberOfLines={1}>
                {option}s
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function ThresholdSettingsPanel({
  onChange,
  theme,
  thresholds
}: {
  onChange: (key: keyof ThresholdSettings, delta: number) => void;
  theme: ThemePalette;
  thresholds: ThresholdSettings;
}) {
  const rows: Array<{
    key: keyof ThresholdSettings;
    label: string;
    value: string;
    step: number;
  }> = [
    { key: "brokerLatencyMs", label: "Broker max", value: `${thresholds.brokerLatencyMs}ms`, step: 5 },
    { key: "cpuPercent", label: "CPU max", value: `${thresholds.cpuPercent}%`, step: 5 },
    { key: "memoryPercent", label: "RAM max", value: `${thresholds.memoryPercent}%`, step: 5 },
    { key: "downloadMbps", label: "Download min", value: `${thresholds.downloadMbps} Mbps`, step: 1 },
    { key: "uploadMbps", label: "Upload min", value: `${thresholds.uploadMbps} Mbps`, step: 1 },
    { key: "internetPingMs", label: "İnternet ping max", value: `${thresholds.internetPingMs}ms`, step: 25 },
    { key: "jitterMs", label: "Jitter max", value: `${thresholds.jitterMs}ms`, step: 5 }
  ];

  return (
    <View style={[styles.thresholdPanel, { borderColor: theme.border }]}>
      <View style={styles.intervalSelectorHeader}>
        <Text style={[styles.intervalLabel, { color: theme.faint }]}>Hata sınırları</Text>
        <Text style={[styles.intervalValue, { color: theme.text }]}>Admin</Text>
      </View>
      <View style={styles.thresholdRows}>
        {rows.map((row) => (
          <View key={row.key} style={[styles.thresholdRow, { borderColor: theme.border }]}>
            <Text style={[styles.thresholdLabel, { color: theme.text }]} numberOfLines={1}>
              {row.label}
            </Text>
            <View style={styles.thresholdStepper}>
              <StepperButton label="-" onPress={() => onChange(row.key, -row.step)} theme={theme} />
              <Text style={[styles.thresholdValue, { color: theme.text }]} numberOfLines={1}>
                {row.value}
              </Text>
              <StepperButton label="+" onPress={() => onChange(row.key, row.step)} theme={theme} />
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}

function StepperButton({
  label,
  onPress,
  theme
}: {
  label: string;
  onPress: () => void;
  theme: ThemePalette;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.stepperButton,
        { backgroundColor: theme.chip, borderColor: theme.border },
        pressed && styles.toolbarButtonPressed
      ]}
    >
      <Text style={[styles.stepperButtonText, { color: theme.text }]}>{label}</Text>
    </Pressable>
  );
}

function ToolbarButton({
  disabled = false,
  label,
  onPress,
  theme,
  tone = "default"
}: {
  disabled?: boolean;
  label: string;
  onPress: () => void | Promise<void>;
  theme: ThemePalette;
  tone?: "default" | "danger";
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.toolbarButton,
        {
          backgroundColor: tone === "danger" ? theme.chipOffline : theme.chip,
          borderColor: tone === "danger" ? theme.chipOfflineBorder : theme.border
        },
        pressed && !disabled && styles.toolbarButtonPressed,
        disabled && styles.toolbarButtonDisabled
      ]}
    >
      <Text
        style={[
          styles.toolbarButtonText,
          { color: tone === "danger" ? "#b15d4a" : theme.text },
          disabled && { color: theme.faint }
        ]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function DashboardTabs({
  activeTab,
  errorCount,
  historyCount,
  onChange,
  sampleCount,
  theme
}: {
  activeTab: DashboardTab;
  errorCount: number;
  historyCount: number;
  onChange: (tab: DashboardTab) => void;
  sampleCount: number;
  theme: ThemePalette;
}) {
  const tabs: Array<{ id: DashboardTab; label: string; detail: string }> = [
    { id: "live", label: "Canlı", detail: `${sampleCount} örnek` },
    { id: "history", label: "Geçmiş", detail: `${historyCount} kayıt / ${errorCount} hata` },
    { id: "system", label: "Sistem", detail: "broker" }
  ];

  return (
    <View style={[styles.tabPanel, { backgroundColor: theme.surface, borderColor: theme.border }]}>
      {tabs.map((tab) => {
        const active = activeTab === tab.id;
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            key={tab.id}
            onPress={() => onChange(tab.id)}
            style={({ pressed }) => [
              styles.tabButton,
              { backgroundColor: theme.chip, borderColor: theme.border },
              active && { backgroundColor: theme.chipActive, borderColor: "#007a6a" },
              pressed && styles.tabButtonPressed
            ]}
          >
            <Text style={[styles.tabLabel, { color: theme.text }]} numberOfLines={1}>
              {tab.label}
            </Text>
            <Text style={[styles.tabDetail, { color: theme.muted }]} numberOfLines={1}>
              {tab.detail}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function HistoryPanel({
  editable,
  errorRecords,
  mode,
  nowMs,
  onChangeMode,
  onClear,
  onExportReport,
  records,
  recordingStartedAtMs,
  selectedAgentId,
  theme
}: {
  editable: boolean;
  errorRecords: ErrorRecord[];
  mode: HistoryViewMode;
  nowMs: number;
  onChangeMode: (mode: HistoryViewMode) => void;
  onClear: () => void;
  onExportReport: () => void | Promise<void>;
  records: HistoryRecord[];
  recordingStartedAtMs: number;
  selectedAgentId: string | null;
  theme: ThemePalette;
}) {
  const latestRecords = records.slice(0, 60);
  const latestErrorRecords = errorRecords.slice(0, 60);
  const showingErrors = mode === "errors";
  const visibleCount = showingErrors ? latestErrorRecords.length : latestRecords.length;

  return (
    <View style={[styles.historyPanel, { backgroundColor: theme.surface, borderColor: theme.border }]}>
      <View style={styles.panelHeader}>
        <View style={styles.panelTitleBlock}>
          <Text style={[styles.panelLabel, { color: theme.faint }]}>Kayıt Akışı</Text>
          <Text style={[styles.panelTitle, { color: theme.text }]} numberOfLines={1}>
            {showingErrors ? "Hata geçmişi" : displayAgentName(selectedAgentId)}
          </Text>
        </View>
        <View style={styles.panelActions}>
          <ToolbarButton
            disabled={!editable || (records.length === 0 && errorRecords.length === 0)}
            label="Rapor al"
            onPress={onExportReport}
            theme={theme}
          />
          <ToolbarButton
            disabled={!editable || (records.length === 0 && errorRecords.length === 0)}
            label="Temizle"
            onPress={onClear}
            theme={theme}
            tone="danger"
          />
        </View>
      </View>

      <View style={styles.historySummaryGrid}>
        <HistorySummaryItem
          label="Temizlemeden beri"
          value={formatDurationMs(Math.max(0, nowMs - recordingStartedAtMs))}
          detail={formatDateTime(recordingStartedAtMs)}
          theme={theme}
        />
        <HistorySummaryItem
          label="Hata kaydı"
          value={String(errorRecords.length)}
          detail={errorRecords[0] ? formatDateTime(errorRecords[0].timestampMs) : "hata yok"}
          theme={theme}
        />
      </View>

      <HistoryModeSelector
        errorCount={errorRecords.length}
        mode={mode}
        onChange={onChangeMode}
        recordCount={records.length}
        theme={theme}
      />

      {visibleCount === 0 ? (
        <View style={styles.emptyState}>
          <Text style={[styles.emptyStateTitle, { color: theme.text }]}>
            {showingErrors ? "Hata kaydı yok" : "Kayıt bekleniyor"}
          </Text>
          <Text style={[styles.emptyStateText, { color: theme.muted }]}>
            {showingErrors ? "Eşik aşılırsa saatiyle burada listelenecek." : "Agent ölçümü geldiğinde burada listelenecek."}
          </Text>
        </View>
      ) : showingErrors ? (
        <View style={styles.historyList}>
          {latestErrorRecords.map((record) => (
            <ErrorHistoryRow key={record.id} record={record} theme={theme} />
          ))}
        </View>
      ) : (
        <View style={styles.historyList}>
          {latestRecords.map((record) => (
            <HistoryRow key={record.id} record={record} theme={theme} />
          ))}
        </View>
      )}
    </View>
  );
}

function HistorySummaryItem({
  detail,
  label,
  theme,
  value
}: {
  detail: string;
  label: string;
  theme: ThemePalette;
  value: string;
}) {
  return (
    <View style={[styles.historySummaryItem, { borderColor: theme.border }]}>
      <Text style={[styles.historySummaryLabel, { color: theme.faint }]} numberOfLines={1}>
        {label}
      </Text>
      <Text style={[styles.historySummaryValue, { color: theme.text }]} numberOfLines={1}>
        {value}
      </Text>
      <Text style={[styles.historySummaryDetail, { color: theme.muted }]} numberOfLines={1}>
        {detail}
      </Text>
    </View>
  );
}

function HistoryModeSelector({
  errorCount,
  mode,
  onChange,
  recordCount,
  theme
}: {
  errorCount: number;
  mode: HistoryViewMode;
  onChange: (mode: HistoryViewMode) => void;
  recordCount: number;
  theme: ThemePalette;
}) {
  const options: Array<{ id: HistoryViewMode; label: string; detail: string }> = [
    { id: "all", label: "Tüm kayıtlar", detail: `${recordCount} ölçüm` },
    { id: "errors", label: "Sadece hatalar", detail: `${errorCount} hata` }
  ];

  return (
    <View style={styles.historyModePanel}>
      {options.map((option) => {
        const active = option.id === mode;
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            key={option.id}
            onPress={() => onChange(option.id)}
            style={({ pressed }) => [
              styles.historyModeButton,
              { backgroundColor: theme.chip, borderColor: theme.border },
              active && { backgroundColor: theme.chipActive, borderColor: "#007a6a" },
              option.id === "errors" && errorCount > 0 && !active && { borderColor: theme.chipOfflineBorder },
              pressed && styles.historyModeButtonPressed
            ]}
          >
            <Text style={[styles.historyModeLabel, { color: theme.text }]} numberOfLines={1}>
              {option.label}
            </Text>
            <Text style={[styles.historyModeDetail, { color: theme.muted }]} numberOfLines={1}>
              {option.detail}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function HistoryRow({
  record,
  theme
}: {
  record: HistoryRecord;
  theme: ThemePalette;
}) {
  return (
    <View style={[styles.historyRow, { borderColor: theme.border }]}>
      <View style={styles.historyMain}>
        <View style={styles.historyAgentLine}>
          <View style={[styles.agentStatusDot, !record.online && styles.agentStatusDotOffline]} />
          <Text style={[styles.historyAgent, { color: theme.text }]} numberOfLines={1}>
            {displayAgentName(record.agentId)}
          </Text>
        </View>
        <Text style={[styles.historyTime, { color: theme.muted }]} numberOfLines={1}>
          {formatDateTime(record.timestampMs)}
        </Text>
      </View>

      <View style={styles.historyValues}>
        <HistoryValue label="RX" value={formatMbps(record.rxMbps)} theme={theme} />
        <HistoryValue label="TX" value={formatMbps(record.txMbps)} theme={theme} />
        <HistoryValue label="CPU" value={formatPercent(record.cpuPercent)} theme={theme} />
        <HistoryValue label="RAM" value={formatPercent(record.memoryPercent)} theme={theme} />
      </View>
    </View>
  );
}

function ErrorHistoryRow({
  record,
  theme
}: {
  record: ErrorRecord;
  theme: ThemePalette;
}) {
  return (
    <View style={[styles.historyRow, { borderColor: theme.border }]}>
      <View style={styles.historyMain}>
        <View style={styles.historyAgentLine}>
          <View style={styles.errorStatusDot} />
          <Text style={[styles.historyAgent, { color: theme.text }]} numberOfLines={1}>
            {record.message}
          </Text>
        </View>
        <Text style={[styles.historyTime, { color: theme.muted }]} numberOfLines={1}>
          {formatDateTime(record.timestampMs)}
        </Text>
      </View>

      <View style={styles.historyValues}>
        <HistoryValue label="Tür" value={record.label} theme={theme} />
        <HistoryValue label="Kaynak" value={record.detail} theme={theme} />
      </View>
    </View>
  );
}

function HistoryValue({
  label,
  theme,
  value
}: {
  label: string;
  theme: ThemePalette;
  value: string;
}) {
  return (
    <View style={styles.historyValue}>
      <Text style={[styles.historyValueLabel, { color: theme.faint }]} numberOfLines={1}>
        {label}
      </Text>
      <Text style={[styles.historyValueText, { color: theme.text }]} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

function SystemPanel({
  dashboard,
  healthAlerts,
  statusLabel,
  theme,
  thresholds
}: {
  dashboard: DashboardState;
  healthAlerts: string[];
  statusLabel: string;
  theme: ThemePalette;
  thresholds: ThresholdSettings;
}) {
  const hasHealthError = healthAlerts.length > 0;

  return (
    <View style={styles.systemStack}>
      <View style={styles.footerGrid}>
        <MetricTile
          label="Mesaj"
          value={String(dashboard.stats.totalAgentMessages)}
          detail={`${dashboard.samples.length} örnek`}
          accent="#007a6a"
          theme={theme}
        />
        <MetricTile
          label="Yayın"
          value={String(dashboard.stats.totalBroadcasts)}
          detail={`${dashboard.stats.uiClients} UI client`}
          accent="#b33682"
          theme={theme}
        />
        <MetricTile
          label="Uptime"
          value={formatDuration(dashboard.stats.uptimeSeconds)}
          detail="broker"
          accent="#4b67a1"
          theme={theme}
        />
        <MetricTile
          label="Hata"
          value={hasHealthError ? "Hata" : String(dashboard.stats.totalInvalidMessages)}
          detail={hasHealthError ? healthAlerts.join(" / ") : dashboard.lastError ?? "akış normal"}
          accent={hasHealthError ? "#b15d4a" : "#946200"}
          theme={theme}
        />
      </View>

      <View style={[styles.systemPanel, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <View style={styles.panelHeader}>
          <View style={styles.panelTitleBlock}>
            <Text style={[styles.panelLabel, { color: theme.faint }]}>Broker</Text>
            <Text style={[styles.panelTitle, { color: theme.text }]} numberOfLines={1}>
              {statusLabel}
            </Text>
          </View>
          <View style={[styles.statusPill, statusPillStyle(dashboard.status)]}>
            <Text style={styles.statusPillText} numberOfLines={1}>
              {formatPing(dashboard.pingMs)}
            </Text>
          </View>
        </View>

        <View style={styles.systemRows}>
          <SystemDetail label="URL" value={compactUrl(dashboard.brokerUrl)} theme={theme} />
          <SystemDetail label="Gecikme rotası" value="Panel -> Broker -> Panel" theme={theme} />
          <SystemDetail label="Hata eşikleri" value={`Broker > ${thresholds.brokerLatencyMs}ms, CPU > ${thresholds.cpuPercent}%, RAM > ${thresholds.memoryPercent}%, Down < ${thresholds.downloadMbps} Mbps, Up < ${thresholds.uploadMbps} Mbps, Ping > ${thresholds.internetPingMs}ms, Jitter > ${thresholds.jitterMs}ms`} theme={theme} />
          <SystemDetail label="Agent socket" value={String(dashboard.stats.agentSockets)} theme={theme} />
          <SystemDetail label="UI client" value={String(dashboard.stats.uiClients)} theme={theme} />
          <SystemDetail label="Düşen yayın" value={String(dashboard.stats.totalDroppedBroadcasts)} theme={theme} />
          <SystemDetail label="Geçersiz mesaj" value={String(dashboard.stats.totalInvalidMessages)} theme={theme} />
          <SystemDetail label="Son hata" value={dashboard.lastError ?? "yok"} theme={theme} />
        </View>
      </View>
    </View>
  );
}

function SystemDetail({
  label,
  theme,
  value
}: {
  label: string;
  theme: ThemePalette;
  value: string;
}) {
  return (
    <View style={[styles.systemDetail, { borderColor: theme.border }]}>
      <Text style={[styles.systemDetailLabel, { color: theme.faint }]} numberOfLines={1}>
        {label}
      </Text>
      <Text style={[styles.systemDetailValue, { color: theme.text }]} numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
}

function AgentSelector({
  agents,
  manualAgentId,
  selectedAgentId,
  onSelect,
  theme
}: {
  agents: AgentSummary[];
  manualAgentId: string | null;
  selectedAgentId: string | null;
  onSelect: (agentId: string | null) => void;
  theme: ThemePalette;
}) {
  const onlineCount = agents.filter((agent) => agent.online && !agent.stale).length;

  return (
    <View style={[styles.selectorPanel, { backgroundColor: theme.surface, borderColor: theme.border }]}>
      <View style={styles.selectorHeader}>
        <View style={styles.selectorTitleBlock}>
          <Text style={[styles.selectorLabel, { color: theme.faint }]}>Sunucular</Text>
          <Text style={[styles.selectorValue, { color: theme.text }]}>
            {onlineCount}/{agents.length} canlı
          </Text>
        </View>
        <Text style={[styles.selectorHint, { color: theme.muted }]} numberOfLines={1}>
          {displayAgentName(selectedAgentId)}
        </Text>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.agentRail}
      >
        {agents.map((agent) => (
          <AgentChip
            key={agent.agentId}
            active={manualAgentId === agent.agentId || (manualAgentId === null && selectedAgentId === agent.agentId)}
            detail={formatAgentSignal(agent)}
            label={displayAgentName(agent.agentId)}
            offline={!agent.online || agent.stale}
            onPress={() => onSelect(agent.agentId)}
            theme={theme}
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
  onPress,
  theme
}: {
  active: boolean;
  detail: string;
  label: string;
  offline?: boolean;
  onPress: () => void;
  theme: ThemePalette;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.agentChip,
        { backgroundColor: theme.chip, borderColor: theme.border },
        active && styles.agentChipActive,
        active && { backgroundColor: theme.chipActive },
        offline && { backgroundColor: theme.chipOffline, borderColor: theme.chipOfflineBorder },
        pressed && styles.agentChipPressed
      ]}
    >
      <View style={styles.agentChipTopline}>
        <View style={[styles.agentStatusDot, offline && styles.agentStatusDotOffline]} />
        <Text style={[styles.agentChipLabel, { color: theme.text }]} numberOfLines={1}>
          {label}
        </Text>
      </View>
      <Text style={[styles.agentChipDetail, { color: theme.muted }]} numberOfLines={1}>
        {detail}
      </Text>
    </Pressable>
  );
}

function ThemeSwitch({
  darkMode,
  onToggle,
  theme
}: {
  darkMode: boolean;
  onToggle: () => void;
  theme: ThemePalette;
}) {
  return (
    <View style={styles.modeControl}>
      <Text style={[styles.modeLabel, { color: theme.muted }]}>
        {darkMode ? "Karanlık" : "Aydınlık"}
      </Text>
      <Pressable
        accessibilityRole="switch"
        accessibilityState={{ checked: darkMode }}
        onPress={onToggle}
        style={[styles.modeSwitch, { backgroundColor: theme.switchTrack, borderColor: theme.border }]}
      >
        <View
          style={[
            styles.modeKnob,
            { backgroundColor: theme.switchKnob },
            darkMode && styles.modeKnobDark
          ]}
        />
      </Pressable>
    </View>
  );
}

function MetricTile({
  label,
  value,
  detail,
  accent,
  theme
}: {
  label: string;
  value: string;
  detail: string;
  accent: string;
  theme: ThemePalette;
}) {
  return (
    <View style={[styles.metricTile, { backgroundColor: theme.surface, borderColor: theme.border }]}>
      <View style={[styles.metricAccent, { backgroundColor: accent }]} />
      <Text style={[styles.metricLabel, { color: theme.faint }]} numberOfLines={2}>{label}</Text>
      <Text style={[styles.metricValue, { color: theme.text }]} numberOfLines={1}>
        {value}
      </Text>
      <Text style={[styles.metricDetail, { color: theme.muted }]} numberOfLines={1}>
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

function resolveInternetProbeUrl() {
  const envUrl =
    typeof process !== "undefined" ? process.env?.EXPO_PUBLIC_INTERNET_PROBE_URL : undefined;
  return envUrl || DEFAULT_INTERNET_PROBE_URL;
}

function withCacheBuster(url: string) {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}t=${Date.now()}`;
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

type WebStorageLike = {
  getItem: (key: string) => string | null;
  removeItem: (key: string) => void;
  setItem: (key: string, value: string) => void;
};

function getWebStorage(): WebStorageLike | null {
  if (Platform.OS !== "web") {
    return null;
  }

  try {
    const runtime = globalThis as unknown as { localStorage?: WebStorageLike };
    return runtime.localStorage ?? null;
  } catch {
    return null;
  }
}

function loadLegacyWebHistoryRecords(): HistoryRecord[] {
  const storage = getWebStorage();
  if (!storage) {
    return [];
  }

  try {
    const raw = storage.getItem(HISTORY_STORAGE_KEY);
    return parseHistoryRecords(raw);
  } catch {
    return [];
  }
}

function loadLegacyWebErrorRecords(): ErrorRecord[] {
  const storage = getWebStorage();
  if (!storage) {
    return [];
  }

  try {
    const raw = storage.getItem(ERROR_HISTORY_STORAGE_KEY);
    return parseErrorRecords(raw);
  } catch {
    return [];
  }
}

function loadLegacyHistoryIntervalSeconds(): HistoryIntervalSeconds {
  const storage = getWebStorage();
  if (!storage) {
    return DEFAULT_HISTORY_INTERVAL_SECONDS;
  }

  try {
    return normalizeHistoryIntervalSeconds(storage.getItem(HISTORY_INTERVAL_STORAGE_KEY));
  } catch {
    return DEFAULT_HISTORY_INTERVAL_SECONDS;
  }
}

function loadLegacyRecordingStartedAtMs() {
  const storage = getWebStorage();
  if (!storage) {
    return Date.now();
  }

  try {
    return safeTimestampMs(storage.getItem(HISTORY_STARTED_AT_STORAGE_KEY)) ?? Date.now();
  } catch {
    return Date.now();
  }
}

function loadLegacyThresholdSettings(): ThresholdSettings {
  const storage = getWebStorage();
  if (!storage) {
    return DEFAULT_THRESHOLDS;
  }

  try {
    return normalizeThresholdSettings(JSON.parse(storage.getItem(THRESHOLD_SETTINGS_STORAGE_KEY) ?? "{}"));
  } catch {
    return DEFAULT_THRESHOLDS;
  }
}

function loadLegacyAccessMode(): AccessMode {
  const storage = getWebStorage();
  if (!storage) {
    return "admin";
  }

  try {
    return normalizeAccessMode(storage.getItem(ACCESS_MODE_STORAGE_KEY));
  } catch {
    return "admin";
  }
}

async function loadPersistedHistoryRecords(): Promise<HistoryRecord[]> {
  const legacyRecords = loadLegacyWebHistoryRecords();

  try {
    const raw = await AsyncStorage.getItem(HISTORY_STORAGE_KEY);
    const asyncRecords = parseHistoryRecords(raw);
    return mergeHistoryRecords(asyncRecords, legacyRecords);
  } catch {
    return legacyRecords;
  }
}

async function loadPersistedErrorRecords(): Promise<ErrorRecord[]> {
  const legacyRecords = loadLegacyWebErrorRecords();

  try {
    const raw = await AsyncStorage.getItem(ERROR_HISTORY_STORAGE_KEY);
    const asyncRecords = parseErrorRecords(raw);
    return mergeErrorRecords(asyncRecords, legacyRecords);
  } catch {
    return legacyRecords;
  }
}

async function loadPersistedHistoryIntervalSeconds(): Promise<HistoryIntervalSeconds> {
  const legacyInterval = loadLegacyHistoryIntervalSeconds();

  try {
    const raw = await AsyncStorage.getItem(HISTORY_INTERVAL_STORAGE_KEY);
    if (raw === null) {
      return legacyInterval;
    }

    return normalizeHistoryIntervalSeconds(raw);
  } catch {
    return legacyInterval;
  }
}

async function loadPersistedRecordingStartedAtMs(): Promise<number | null> {
  const legacyStartedAtMs = loadLegacyRecordingStartedAtMs();

  try {
    const raw = await AsyncStorage.getItem(HISTORY_STARTED_AT_STORAGE_KEY);
    return safeTimestampMs(raw) ?? legacyStartedAtMs;
  } catch {
    return legacyStartedAtMs;
  }
}

async function loadPersistedThresholdSettings(): Promise<ThresholdSettings> {
  const legacySettings = loadLegacyThresholdSettings();

  try {
    const raw = await AsyncStorage.getItem(THRESHOLD_SETTINGS_STORAGE_KEY);
    return raw === null ? legacySettings : normalizeThresholdSettings(JSON.parse(raw));
  } catch {
    return legacySettings;
  }
}

async function loadPersistedAccessMode(): Promise<AccessMode> {
  const legacyMode = loadLegacyAccessMode();

  try {
    const raw = await AsyncStorage.getItem(ACCESS_MODE_STORAGE_KEY);
    return raw === null ? legacyMode : normalizeAccessMode(raw);
  } catch {
    return legacyMode;
  }
}

function persistHistoryRecords(records: HistoryRecord[]) {
  const normalizedRecords = records.slice(0, MAX_HISTORY_RECORDS);
  void persistHistoryRecordsAsync(normalizedRecords);
}

function persistErrorRecords(records: ErrorRecord[]) {
  const normalizedRecords = records.slice(0, MAX_ERROR_RECORDS);
  void persistErrorRecordsAsync(normalizedRecords);
}

function persistHistoryIntervalSeconds(value: HistoryIntervalSeconds) {
  void persistHistoryIntervalSecondsAsync(value);
}

function persistRecordingStartedAtMs(value: number) {
  void persistRecordingStartedAtMsAsync(value);
}

function persistThresholdSettings(value: ThresholdSettings) {
  void persistThresholdSettingsAsync(value);
}

function persistAccessMode(value: AccessMode) {
  void persistAccessModeAsync(value);
}

async function persistHistoryRecordsAsync(records: HistoryRecord[]) {
  try {
    if (records.length === 0) {
      await AsyncStorage.removeItem(HISTORY_STORAGE_KEY);
    } else {
      await AsyncStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(records));
    }
  } catch {
    // AsyncStorage can be unavailable in restricted native/web runtimes.
  }

  const storage = getWebStorage();
  if (!storage) {
    return;
  }

  try {
    if (records.length === 0) {
      storage.removeItem(HISTORY_STORAGE_KEY);
      return;
    }

    storage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(records.slice(0, MAX_HISTORY_RECORDS)));
  } catch {
    // Storage can be unavailable in private windows or restricted webviews.
  }
}

async function persistErrorRecordsAsync(records: ErrorRecord[]) {
  try {
    if (records.length === 0) {
      await AsyncStorage.removeItem(ERROR_HISTORY_STORAGE_KEY);
    } else {
      await AsyncStorage.setItem(ERROR_HISTORY_STORAGE_KEY, JSON.stringify(records));
    }
  } catch {
    // AsyncStorage can be unavailable in restricted native/web runtimes.
  }

  const storage = getWebStorage();
  if (!storage) {
    return;
  }

  try {
    if (records.length === 0) {
      storage.removeItem(ERROR_HISTORY_STORAGE_KEY);
      return;
    }

    storage.setItem(ERROR_HISTORY_STORAGE_KEY, JSON.stringify(records.slice(0, MAX_ERROR_RECORDS)));
  } catch {
    // Storage can be unavailable in private windows or restricted webviews.
  }
}

async function persistHistoryIntervalSecondsAsync(value: HistoryIntervalSeconds) {
  const stringValue = String(value);

  try {
    await AsyncStorage.setItem(HISTORY_INTERVAL_STORAGE_KEY, stringValue);
  } catch {
    // AsyncStorage can be unavailable in restricted native/web runtimes.
  }

  const storage = getWebStorage();
  if (!storage) {
    return;
  }

  try {
    storage.setItem(HISTORY_INTERVAL_STORAGE_KEY, stringValue);
  } catch {
    // Storage can be unavailable in private windows or restricted webviews.
  }
}

async function persistRecordingStartedAtMsAsync(value: number) {
  const stringValue = String(value);

  try {
    await AsyncStorage.setItem(HISTORY_STARTED_AT_STORAGE_KEY, stringValue);
  } catch {
    // AsyncStorage can be unavailable in restricted native/web runtimes.
  }

  const storage = getWebStorage();
  if (!storage) {
    return;
  }

  try {
    storage.setItem(HISTORY_STARTED_AT_STORAGE_KEY, stringValue);
  } catch {
    // Storage can be unavailable in private windows or restricted webviews.
  }
}

async function persistThresholdSettingsAsync(value: ThresholdSettings) {
  const stringValue = JSON.stringify(value);

  try {
    await AsyncStorage.setItem(THRESHOLD_SETTINGS_STORAGE_KEY, stringValue);
  } catch {
    // AsyncStorage can be unavailable in restricted native/web runtimes.
  }

  const storage = getWebStorage();
  if (!storage) {
    return;
  }

  try {
    storage.setItem(THRESHOLD_SETTINGS_STORAGE_KEY, stringValue);
  } catch {
    // Storage can be unavailable in private windows or restricted webviews.
  }
}

async function persistAccessModeAsync(value: AccessMode) {
  try {
    await AsyncStorage.setItem(ACCESS_MODE_STORAGE_KEY, value);
  } catch {
    // AsyncStorage can be unavailable in restricted native/web runtimes.
  }

  const storage = getWebStorage();
  if (!storage) {
    return;
  }

  try {
    storage.setItem(ACCESS_MODE_STORAGE_KEY, value);
  } catch {
    // Storage can be unavailable in private windows or restricted webviews.
  }
}

function parseHistoryRecords(raw: string | null): HistoryRecord[] {
  if (!raw) {
    return [];
  }

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .map(normalizeHistoryRecord)
      .filter((record): record is HistoryRecord => record !== null)
      .slice(0, MAX_HISTORY_RECORDS);
  } catch {
    return [];
  }
}

function parseErrorRecords(raw: string | null): ErrorRecord[] {
  if (!raw) {
    return [];
  }

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .map(normalizeErrorRecord)
      .filter((record): record is ErrorRecord => record !== null)
      .slice(0, MAX_ERROR_RECORDS);
  } catch {
    return [];
  }
}

function normalizeHistoryIntervalSeconds(value: unknown): HistoryIntervalSeconds {
  const number = Number(value);
  const interval = HISTORY_INTERVAL_OPTIONS.find((option) => option === number);
  return interval ?? DEFAULT_HISTORY_INTERVAL_SECONDS;
}

function normalizeAccessMode(value: unknown): AccessMode {
  return value === "user" ? "user" : "admin";
}

function normalizeThresholdSettings(value: unknown): ThresholdSettings {
  const source = typeof value === "object" && value !== null ? value as Partial<ThresholdSettings> : {};

  return {
    brokerLatencyMs: clampSetting(source.brokerLatencyMs, DEFAULT_THRESHOLDS.brokerLatencyMs, 1, 1000),
    cpuPercent: clampSetting(source.cpuPercent, DEFAULT_THRESHOLDS.cpuPercent, 1, 100),
    memoryPercent: clampSetting(source.memoryPercent, DEFAULT_THRESHOLDS.memoryPercent, 1, 100),
    downloadMbps: clampSetting(source.downloadMbps, DEFAULT_THRESHOLDS.downloadMbps, 1, 10000),
    uploadMbps: clampSetting(source.uploadMbps, DEFAULT_THRESHOLDS.uploadMbps, 1, 10000),
    internetPingMs: clampSetting(source.internetPingMs, DEFAULT_THRESHOLDS.internetPingMs, 1, 5000),
    jitterMs: clampSetting(source.jitterMs, DEFAULT_THRESHOLDS.jitterMs, 1, 2000)
  };
}

function clampSetting(value: unknown, fallback: number, min: number, max: number) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) {
    return fallback;
  }

  return Math.min(max, Math.max(min, number));
}

function mergeHistoryRecords(...recordGroups: HistoryRecord[][]): HistoryRecord[] {
  const byId = new Map<string, HistoryRecord>();

  for (const records of recordGroups) {
    for (const record of records) {
      byId.set(record.id, record);
    }
  }

  return [...byId.values()]
    .sort((first, second) => second.timestampMs - first.timestampMs)
    .slice(0, MAX_HISTORY_RECORDS);
}

function mergeErrorRecords(...recordGroups: ErrorRecord[][]): ErrorRecord[] {
  const byId = new Map<string, ErrorRecord>();

  for (const records of recordGroups) {
    for (const record of records) {
      byId.set(record.id, record);
    }
  }

  return [...byId.values()]
    .sort((first, second) => second.timestampMs - first.timestampMs)
    .slice(0, MAX_ERROR_RECORDS);
}

function toLatestHistoryRecordTimes(records: HistoryRecord[]) {
  const times = new Map<string, number>();

  for (const record of records) {
    const latest = times.get(record.agentId) ?? 0;
    if (record.timestampMs > latest) {
      times.set(record.agentId, record.timestampMs);
    }
  }

  return times;
}

function safeTimestampMs(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function normalizeHistoryRecord(value: unknown): HistoryRecord | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }

  const record = value as Partial<HistoryRecord>;
  const agentId = typeof record.agentId === "string" ? record.agentId.trim() : "";
  const timestampMs = safePositiveNumber(record.timestampMs);
  if (!agentId || !timestampMs) {
    return null;
  }

  const rxMbps = roundMbps(safeNumber(record.rxMbps));
  const txMbps = roundMbps(safeNumber(record.txMbps));

  return {
    id: typeof record.id === "string" ? record.id : `${agentId}:${timestampMs}:${rxMbps}:${txMbps}`,
    agentId,
    timestampMs,
    rxMbps,
    txMbps,
    cpuPercent: clampPercent(record.cpuPercent),
    memoryPercent: clampPercent(record.memoryPercent),
    online: record.online !== false
  };
}

function normalizeErrorRecord(value: unknown): ErrorRecord | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }

  const record = value as Partial<ErrorRecord>;
  const timestampMs = safeTimestampMs(record.timestampMs);
  const kind = normalizeErrorRecordKind(record.kind);
  const message = typeof record.message === "string" ? record.message.trim() : "";
  if (!timestampMs || !kind || !message) {
    return null;
  }

  const alertKey =
    typeof record.alertKey === "string" && record.alertKey.trim()
      ? record.alertKey.trim()
      : `${record.agentId ?? "system"}:${kind}`;

  return {
    id: typeof record.id === "string" && record.id.trim() ? record.id : `${alertKey}:${timestampMs}`,
    alertKey,
    agentId: typeof record.agentId === "string" ? record.agentId : null,
    timestampMs,
    kind,
    label: typeof record.label === "string" && record.label.trim() ? record.label.trim() : errorKindLabel(kind),
    message,
    detail: typeof record.detail === "string" && record.detail.trim() ? record.detail.trim() : "kaynak yok"
  };
}

function normalizeErrorRecordKind(value: unknown): ErrorRecordKind | null {
  return (
    value === "broker" ||
    value === "cpu" ||
    value === "memory" ||
    value === "download" ||
    value === "upload" ||
    value === "internetPing" ||
    value === "jitter"
      ? value
      : null
  );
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

function formatDurationMs(milliseconds: number) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }

  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }

  return `${seconds}s`;
}

function formatPing(value: number | null) {
  if (value === null) {
    return "--";
  }

  return `${Math.round(Math.max(0, value))}ms`;
}

function formatInternetProbeStatus(probe: InternetProbeState) {
  if (probe.status === "paused") {
    return "izleme durdu";
  }

  if (probe.status === "checking") {
    return "ölçülüyor";
  }

  if (probe.status === "error") {
    return probe.error ?? "ölçüm yok";
  }

  if (probe.lastCheckedAtMs) {
    return `HTTP / ${formatClock(probe.lastCheckedAtMs)}`;
  }

  return "HTTP dış uç";
}

function formatInternetSpeedStatus(probe: InternetProbeState) {
  if (probe.speedStatus === "paused") {
    return "izleme durdu";
  }

  if (probe.speedStatus === "checking") {
    return "hız ölçülüyor";
  }

  if (probe.speedStatus === "error") {
    return probe.speedError ?? "hız ölçümü yok";
  }

  if (probe.lastSpeedTestAtMs) {
    return `internet / ${formatClock(probe.lastSpeedTestAtMs)}`;
  }

  return "internet hız testi";
}

function formatMbps(value: number | null | undefined) {
  if (value === null || value === undefined) {
    return "--";
  }

  const number = Math.max(0, safeNumber(value));
  if (number >= 100) {
    return `${number.toFixed(0)} Mbps`;
  }

  if (number >= 10) {
    return `${number.toFixed(1)} Mbps`;
  }

  return `${number.toFixed(2)} Mbps`;
}

function formatClock(value: number) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return "--:--:--";
  }

  const hours = `${date.getHours()}`.padStart(2, "0");
  const minutes = `${date.getMinutes()}`.padStart(2, "0");
  const seconds = `${date.getSeconds()}`.padStart(2, "0");
  return `${hours}:${minutes}:${seconds}`;
}

function formatDateTime(value: number) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return "--";
  }

  const day = `${date.getDate()}`.padStart(2, "0");
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  return `${day}.${month} ${formatClock(value)}`;
}

function isBrokerLatencyError(value: number | null, thresholds: ThresholdSettings) {
  return isLatencyError(value, thresholds.brokerLatencyMs);
}

function isLatencyError(value: number | null | undefined, threshold: number) {
  return typeof value === "number" && Number.isFinite(value) && value > threshold;
}

function isPercentError(value: number | null | undefined, threshold: number) {
  return typeof value === "number" && Number.isFinite(value) && value > threshold;
}

function isLowSpeedError(value: number | null | undefined, threshold: number) {
  return typeof value === "number" && Number.isFinite(value) && value < threshold;
}

function getHealthAlerts({
  internetProbe,
  latest,
  pingMs,
  thresholds
}: {
  internetProbe: InternetProbeState;
  latest: LiveNetworkSample | null;
  pingMs: number | null;
  thresholds: ThresholdSettings;
}) {
  const alerts: string[] = [];

  if (isBrokerLatencyError(pingMs, thresholds)) {
    alerts.push(`Broker gecikmesi ${formatPing(pingMs)} > ${thresholds.brokerLatencyMs}ms`);
  }

  if (isPercentError(latest?.cpuPercent, thresholds.cpuPercent)) {
    alerts.push(`CPU ${formatPercent(latest?.cpuPercent ?? 0)} > ${thresholds.cpuPercent}%`);
  }

  if (isPercentError(latest?.memoryPercent, thresholds.memoryPercent)) {
    alerts.push(`RAM ${formatPercent(latest?.memoryPercent ?? 0)} > ${thresholds.memoryPercent}%`);
  }

  if (isLowSpeedError(internetProbe.downloadMbps, thresholds.downloadMbps)) {
    alerts.push(`Download ${formatMbps(internetProbe.downloadMbps)} < ${thresholds.downloadMbps} Mbps`);
  }

  if (isLowSpeedError(internetProbe.uploadMbps, thresholds.uploadMbps)) {
    alerts.push(`Upload ${formatMbps(internetProbe.uploadMbps)} < ${thresholds.uploadMbps} Mbps`);
  }

  if (isLatencyError(internetProbe.pingMs, thresholds.internetPingMs)) {
    alerts.push(`İnternet ping ${formatPing(internetProbe.pingMs)} > ${thresholds.internetPingMs}ms`);
  }

  if (isLatencyError(internetProbe.jitterMs, thresholds.jitterMs)) {
    alerts.push(`Jitter ${formatPing(internetProbe.jitterMs)} > ${thresholds.jitterMs}ms`);
  }

  return alerts;
}

function metricSampleToErrorRecords(sample: LiveNetworkSample, thresholds: ThresholdSettings): ErrorRecord[] {
  const records: ErrorRecord[] = [];

  if (isPercentError(sample.cpuPercent, thresholds.cpuPercent)) {
    records.push(createErrorRecord({
      agentId: sample.agentId,
      alertKey: `${sample.agentId}:cpu`,
      detail: displayAgentName(sample.agentId),
      kind: "cpu",
      message: `CPU ${formatPercent(sample.cpuPercent)} > ${thresholds.cpuPercent}%`,
      timestampMs: sample.timestampMs
    }));
  }

  if (isPercentError(sample.memoryPercent, thresholds.memoryPercent)) {
    records.push(createErrorRecord({
      agentId: sample.agentId,
      alertKey: `${sample.agentId}:memory`,
      detail: displayAgentName(sample.agentId),
      kind: "memory",
      message: `RAM ${formatPercent(sample.memoryPercent)} > ${thresholds.memoryPercent}%`,
      timestampMs: sample.timestampMs
    }));
  }

  return records;
}

function brokerLatencyToErrorRecord(pingMs: number | null, thresholds: ThresholdSettings): ErrorRecord | null {
  if (!isBrokerLatencyError(pingMs, thresholds)) {
    return null;
  }

  return createErrorRecord({
    agentId: null,
    alertKey: "broker:latency",
    detail: "Panel -> Broker -> Panel",
    kind: "broker",
    message: `Broker gecikmesi ${formatPing(pingMs)} > ${thresholds.brokerLatencyMs}ms`,
    timestampMs: Date.now()
  });
}

function internetProbeToErrorRecords(probe: InternetProbeState, thresholds: ThresholdSettings): ErrorRecord[] {
  const timestampMs = Date.now();
  const records: ErrorRecord[] = [];

  if (isLowSpeedError(probe.downloadMbps, thresholds.downloadMbps)) {
    records.push(createErrorRecord({
      agentId: null,
      alertKey: "internet:download",
      detail: "Cloudflare speed test",
      kind: "download",
      message: `Download ${formatMbps(probe.downloadMbps)} < ${thresholds.downloadMbps} Mbps`,
      timestampMs
    }));
  }

  if (isLowSpeedError(probe.uploadMbps, thresholds.uploadMbps)) {
    records.push(createErrorRecord({
      agentId: null,
      alertKey: "internet:upload",
      detail: "Cloudflare speed test",
      kind: "upload",
      message: `Upload ${formatMbps(probe.uploadMbps)} < ${thresholds.uploadMbps} Mbps`,
      timestampMs
    }));
  }

  if (isLatencyError(probe.pingMs, thresholds.internetPingMs)) {
    records.push(createErrorRecord({
      agentId: null,
      alertKey: "internet:ping",
      detail: "HTTP dış uç",
      kind: "internetPing",
      message: `İnternet ping ${formatPing(probe.pingMs)} > ${thresholds.internetPingMs}ms`,
      timestampMs
    }));
  }

  if (isLatencyError(probe.jitterMs, thresholds.jitterMs)) {
    records.push(createErrorRecord({
      agentId: null,
      alertKey: "internet:jitter",
      detail: "HTTP dış uç",
      kind: "jitter",
      message: `Jitter ${formatPing(probe.jitterMs)} > ${thresholds.jitterMs}ms`,
      timestampMs
    }));
  }

  return records;
}

async function runInternetSpeedTest(): Promise<[number, number]> {
  const downloadMbps = await measureDownloadMbps();
  const uploadMbps = await measureUploadMbps();
  return [downloadMbps, uploadMbps];
}

async function measureDownloadMbps() {
  const url = withCacheBuster(`${INTERNET_SPEED_TEST_BASE_URL}/__down?bytes=${DOWNLOAD_TEST_BYTES}`);
  const startedAtMs = Date.now();
  const response = await fetchWithTimeout(url, {
    cache: "no-store",
    method: "GET"
  }, INTERNET_SPEED_TIMEOUT_MS);

  await response.arrayBuffer();
  return roundMbps(bytesToMbps(DOWNLOAD_TEST_BYTES, Date.now() - startedAtMs));
}

async function measureUploadMbps() {
  const payload = createUploadPayload(UPLOAD_TEST_BYTES);
  const url = withCacheBuster(`${INTERNET_SPEED_TEST_BASE_URL}/__up`);
  const startedAtMs = Date.now();

  await fetchWithTimeout(url, {
    body: payload,
    cache: "no-store",
    headers: {
      "content-type": "text/plain;charset=UTF-8"
    },
    method: "POST"
  }, INTERNET_SPEED_TIMEOUT_MS);

  return roundMbps(bytesToMbps(UPLOAD_TEST_BYTES, Date.now() - startedAtMs));
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeout = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    return await fetch(url, {
      ...init,
      signal: controller?.signal ?? init.signal
    });
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

function createUploadPayload(bytes: number) {
  return "0".repeat(Math.max(0, bytes));
}

function bytesToMbps(bytes: number, durationMs: number) {
  const seconds = Math.max(0.001, durationMs / 1000);
  return (bytes * 8) / seconds / 1_000_000;
}

function createErrorRecord({
  agentId,
  alertKey,
  detail,
  kind,
  message,
  timestampMs
}: {
  agentId: string | null;
  alertKey: string;
  detail: string;
  kind: ErrorRecordKind;
  message: string;
  timestampMs: number;
}): ErrorRecord {
  return {
    id: `${alertKey}:${timestampMs}`,
    alertKey,
    agentId,
    timestampMs,
    kind,
    label: errorKindLabel(kind),
    message,
    detail
  };
}

function errorKindLabel(kind: ErrorRecordKind) {
  switch (kind) {
    case "broker":
      return "Broker";
    case "cpu":
      return "CPU";
    case "memory":
      return "RAM";
    case "download":
      return "Download";
    case "upload":
      return "Upload";
    case "internetPing":
      return "İnternet ping";
    case "jitter":
      return "Jitter";
    default:
      return "Hata";
  }
}

function buildHistoryReport({
  brokerUrl,
  errorRecords,
  generatedAtMs,
  historyIntervalSeconds,
  internetProbe,
  latest,
  records,
  recordingStartedAtMs,
  selectedAgentId
}: {
  brokerUrl: string;
  errorRecords: ErrorRecord[];
  generatedAtMs: number;
  historyIntervalSeconds: HistoryIntervalSeconds;
  internetProbe: InternetProbeState;
  latest: LiveNetworkSample | null;
  records: HistoryRecord[];
  recordingStartedAtMs: number;
  selectedAgentId: string | null;
}) {
  const sortedRecords = [...records].sort((first, second) => first.timestampMs - second.timestampMs);
  const sortedErrors = [...errorRecords].sort((first, second) => first.timestampMs - second.timestampMs);
  const lines = [
    "ZERO DB Monitoring Raporu",
    `Olusturma zamani: ${formatDateTime(generatedAtMs)}`,
    `Kayit baslangici: ${formatDateTime(recordingStartedAtMs)}`,
    `Kayit suresi: ${formatDurationMs(generatedAtMs - recordingStartedAtMs)}`,
    `Broker: ${compactUrl(brokerUrl)}`,
    `Secili agent: ${displayAgentName(selectedAgentId)}`,
    `Kayit araligi: ${historyIntervalSeconds}s`,
    `Internet download: ${formatMbps(internetProbe.downloadMbps)}`,
    `Internet upload: ${formatMbps(internetProbe.uploadMbps)}`,
    `Internet pingi HTTP: ${formatPing(internetProbe.pingMs)}`,
    `Jitter: ${formatPing(internetProbe.jitterMs)}`,
    "",
    "Hata Gecmisi",
    "zaman;tur;mesaj;kaynak"
  ];

  if (sortedErrors.length === 0) {
    lines.push("kayit yok");
  } else {
    for (const record of sortedErrors) {
      lines.push([
        formatDateTime(record.timestampMs),
        record.label,
        record.message,
        record.detail
      ].map(reportField).join(";"));
    }
  }

  lines.push("", "Olcum Gecmisi", "zaman;agent;rx_mbps;tx_mbps;cpu_percent;ram_percent;online");

  if (sortedRecords.length === 0) {
    lines.push("kayit yok");
  } else {
    for (const record of sortedRecords) {
      lines.push([
        formatDateTime(record.timestampMs),
        displayAgentName(record.agentId),
        String(record.rxMbps),
        String(record.txMbps),
        String(Math.round(record.cpuPercent)),
        String(Math.round(record.memoryPercent)),
        record.online ? "evet" : "hayir"
      ].map(reportField).join(";"));
    }
  }

  return `${lines.join("\n")}\n`;
}

function reportField(value: string) {
  return value.replace(/[\r\n;]+/g, " ").trim();
}

function formatFileTimestamp(value: number) {
  const date = new Date(value);
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  const hours = `${date.getHours()}`.padStart(2, "0");
  const minutes = `${date.getMinutes()}`.padStart(2, "0");
  const seconds = `${date.getSeconds()}`.padStart(2, "0");
  return `${year}${month}${day}-${hours}${minutes}${seconds}`;
}

function downloadTextFile(filename: string, content: string) {
  if (Platform.OS !== "web") {
    return false;
  }

  const runtime = globalThis as unknown as {
    Blob?: typeof Blob;
    URL?: typeof URL;
    document?: {
      body?: {
        appendChild: (node: HTMLAnchorElement) => void;
        removeChild: (node: HTMLAnchorElement) => void;
      };
      createElement: (tagName: "a") => HTMLAnchorElement;
    };
  };

  if (!runtime.Blob || !runtime.URL || !runtime.document?.body) {
    return false;
  }

  const blob = new runtime.Blob([content], { type: "text/plain;charset=utf-8" });
  const url = runtime.URL.createObjectURL(blob);
  const anchor = runtime.document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  runtime.document.body.appendChild(anchor);
  anchor.click();
  runtime.document.body.removeChild(anchor);
  runtime.URL.revokeObjectURL(url);
  return true;
}

function compactUrl(value: string) {
  return value
    .replace(/^wss?:\/\//, "")
    .replace(/([?&]token=)[^&#]+/g, "$1redacted");
}

function displayAgentName(agentId: string | null) {
  if (!agentId) {
    return "Agent bekleniyor";
  }

  if (agentId.toLowerCase() === "egemen-x64") {
    return "Chaser x 64";
  }

  return agentId;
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
    case "paused":
      return "Durduruldu";
    case "reconnecting":
      return "Yeniden bağlanıyor";
    case "offline":
      return "Çevrimdışı";
    default:
      return "Bağlanıyor";
  }
}

function statusPillStyle(status: ConnectionStatus, darkMode = false) {
  if (darkMode) {
    if (status === "connected") {
      return {
        backgroundColor: "#17362f",
        borderColor: "#2f8a70"
      };
    }

    if (status === "offline") {
      return {
        backgroundColor: "#3a2421",
        borderColor: "#7f4b40"
      };
    }

    if (status === "paused") {
      return {
        backgroundColor: "#20282d",
        borderColor: "#52636b"
      };
    }

    return {
      backgroundColor: "#3b3218",
      borderColor: "#8a7333"
    };
  }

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

  if (status === "paused") {
    return {
      backgroundColor: "#eef3f1",
      borderColor: "#bfcbd0"
    };
  }

  return {
    backgroundColor: "#fff4d7",
    borderColor: "#e1c46d"
  };
}

const styles = StyleSheet.create({
  appShell: {
    flex: 1
  },
  page: {
    flex: 1
  },
  content: {
    gap: 18,
    padding: 18,
    paddingBottom: 96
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
  heading: {
    color: "#142026",
    fontSize: 24,
    fontWeight: "900",
    letterSpacing: 0,
    lineHeight: 30
  },
  brandText: {
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 0,
    lineHeight: 18,
    marginTop: 2
  },
  modeControl: {
    alignItems: "center",
    flexShrink: 0,
    gap: 6
  },
  modeLabel: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0
  },
  modeSwitch: {
    borderRadius: 999,
    borderWidth: 1,
    height: 34,
    justifyContent: "center",
    paddingHorizontal: 3,
    width: 68
  },
  modeKnob: {
    borderRadius: 14,
    height: 28,
    width: 28
  },
  modeKnobDark: {
    transform: [{ translateX: 34 }]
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
  bottomStatusRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "flex-end"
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
  },
  alertBanner: {
    borderRadius: 8,
    borderWidth: 1,
    gap: 4,
    minHeight: 70,
    paddingHorizontal: 14,
    paddingVertical: 12
  },
  alertBannerTitle: {
    color: "#b15d4a",
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 0,
    textTransform: "uppercase"
  },
  alertBannerText: {
    color: "#142026",
    fontSize: 15,
    fontWeight: "900",
    letterSpacing: 0,
    lineHeight: 21
  },
  notificationStack: {
    alignSelf: "flex-start",
    gap: 8,
    maxWidth: 420,
    width: "100%"
  },
  notificationToast: {
    borderRadius: 8,
    borderWidth: 1,
    gap: 3,
    paddingHorizontal: 12,
    paddingVertical: 10
  },
  notificationTitle: {
    color: "#b15d4a",
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 0,
    textTransform: "uppercase"
  },
  notificationText: {
    color: "#142026",
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 0,
    lineHeight: 18
  },
  notificationTime: {
    color: "#5f6e75",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0
  },
  accessModeSwitch: {
    borderRadius: 8,
    borderWidth: 1,
    bottom: 16,
    flexDirection: "row",
    gap: 6,
    left: 16,
    padding: 6,
    position: "absolute",
    zIndex: 30
  },
  accessModeButton: {
    borderRadius: 8,
    borderWidth: 1,
    minHeight: 36,
    minWidth: 74,
    paddingHorizontal: 10,
    justifyContent: "center",
    alignItems: "center"
  },
  accessModeText: {
    color: "#142026",
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 0
  },
  toolbarPanel: {
    alignItems: "center",
    backgroundColor: "#ffffff",
    borderColor: "#d9e1e4",
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    justifyContent: "space-between",
    padding: 12
  },
  toolbarTitleBlock: {
    flex: 1,
    minWidth: 150
  },
  toolbarLabel: {
    color: "#627078",
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0,
    textTransform: "uppercase"
  },
  toolbarValue: {
    color: "#142026",
    fontSize: 16,
    fontWeight: "900",
    letterSpacing: 0,
    lineHeight: 22
  },
  toolbarActions: {
    flexDirection: "row",
    flexShrink: 1,
    flexWrap: "wrap",
    gap: 8,
    justifyContent: "flex-end"
  },
  toolbarButton: {
    alignItems: "center",
    backgroundColor: "#f8fafb",
    borderColor: "#d9e1e4",
    borderRadius: 8,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 38,
    minWidth: 88,
    paddingHorizontal: 12
  },
  toolbarButtonPressed: {
    opacity: 0.72
  },
  toolbarButtonDisabled: {
    opacity: 0.55
  },
  toolbarButtonText: {
    color: "#142026",
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 0
  },
  lockedNotice: {
    borderTopWidth: 1,
    flexBasis: "100%",
    paddingTop: 12
  },
  lockedNoticeText: {
    color: "#5f6e75",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0
  },
  intervalSelector: {
    borderTopWidth: 1,
    flexBasis: "100%",
    gap: 10,
    paddingTop: 12
  },
  intervalSelectorHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between"
  },
  intervalLabel: {
    color: "#627078",
    flex: 1,
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0,
    textTransform: "uppercase"
  },
  intervalValue: {
    color: "#142026",
    flexShrink: 0,
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: 0
  },
  intervalOptions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8
  },
  intervalOption: {
    alignItems: "center",
    backgroundColor: "#f8fafb",
    borderColor: "#d9e1e4",
    borderRadius: 8,
    borderWidth: 1,
    flexBasis: 56,
    flexGrow: 1,
    justifyContent: "center",
    minHeight: 36,
    minWidth: 52,
    paddingHorizontal: 10
  },
  intervalOptionPressed: {
    opacity: 0.76
  },
  intervalOptionText: {
    color: "#142026",
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 0
  },
  thresholdPanel: {
    borderTopWidth: 1,
    flexBasis: "100%",
    gap: 10,
    paddingTop: 12
  },
  thresholdRows: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8
  },
  thresholdRow: {
    alignItems: "center",
    borderColor: "#d9e1e4",
    borderRadius: 8,
    borderWidth: 1,
    flexBasis: 220,
    flexDirection: "row",
    flexGrow: 1,
    gap: 8,
    justifyContent: "space-between",
    minHeight: 44,
    minWidth: 0,
    paddingHorizontal: 10,
    paddingVertical: 6
  },
  thresholdLabel: {
    color: "#142026",
    flex: 1,
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 0
  },
  thresholdStepper: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6
  },
  thresholdValue: {
    color: "#142026",
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 0,
    minWidth: 68,
    textAlign: "center"
  },
  stepperButton: {
    alignItems: "center",
    borderRadius: 8,
    borderWidth: 1,
    height: 30,
    justifyContent: "center",
    width: 30
  },
  stepperButtonText: {
    color: "#142026",
    fontSize: 16,
    fontWeight: "900",
    letterSpacing: 0,
    lineHeight: 18
  },
  tabPanel: {
    backgroundColor: "#ffffff",
    borderColor: "#d9e1e4",
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    padding: 6
  },
  tabButton: {
    backgroundColor: "#f8fafb",
    borderColor: "#d9e1e4",
    borderRadius: 8,
    borderWidth: 1,
    flexBasis: 120,
    flexGrow: 1,
    gap: 2,
    minHeight: 52,
    minWidth: 0,
    paddingHorizontal: 12,
    paddingVertical: 8
  },
  tabButtonPressed: {
    opacity: 0.76
  },
  tabLabel: {
    color: "#142026",
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: 0
  },
  tabDetail: {
    color: "#5f6e75",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0
  },
  historyPanel: {
    backgroundColor: "#ffffff",
    borderColor: "#d9e1e4",
    borderRadius: 8,
    borderWidth: 1,
    gap: 12,
    padding: 14
  },
  panelHeader: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    justifyContent: "space-between"
  },
  panelTitleBlock: {
    flex: 1,
    minWidth: 160
  },
  panelActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    justifyContent: "flex-end"
  },
  panelLabel: {
    color: "#627078",
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0,
    textTransform: "uppercase"
  },
  panelTitle: {
    color: "#142026",
    fontSize: 18,
    fontWeight: "900",
    letterSpacing: 0,
    lineHeight: 24
  },
  historySummaryGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10
  },
  historySummaryItem: {
    borderColor: "#d9e1e4",
    borderRadius: 8,
    borderWidth: 1,
    flexBasis: 190,
    flexGrow: 1,
    gap: 3,
    minHeight: 76,
    minWidth: 0,
    padding: 12
  },
  historySummaryLabel: {
    color: "#627078",
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 0,
    textTransform: "uppercase"
  },
  historySummaryValue: {
    color: "#142026",
    fontSize: 20,
    fontWeight: "900",
    letterSpacing: 0,
    lineHeight: 25
  },
  historySummaryDetail: {
    color: "#5f6e75",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0
  },
  historyModePanel: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8
  },
  historyModeButton: {
    borderColor: "#d9e1e4",
    borderRadius: 8,
    borderWidth: 1,
    flexBasis: 150,
    flexGrow: 1,
    gap: 2,
    minHeight: 50,
    minWidth: 0,
    paddingHorizontal: 12,
    paddingVertical: 8
  },
  historyModeButtonPressed: {
    opacity: 0.76
  },
  historyModeLabel: {
    color: "#142026",
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 0
  },
  historyModeDetail: {
    color: "#5f6e75",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0
  },
  emptyState: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 140,
    padding: 16
  },
  emptyStateTitle: {
    color: "#142026",
    fontSize: 17,
    fontWeight: "900",
    letterSpacing: 0,
    textAlign: "center"
  },
  emptyStateText: {
    color: "#5f6e75",
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0,
    marginTop: 4,
    textAlign: "center"
  },
  historyList: {
    gap: 0
  },
  historyRow: {
    borderBottomWidth: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    justifyContent: "space-between",
    paddingVertical: 12
  },
  historyMain: {
    flexBasis: 180,
    flexGrow: 1,
    gap: 4,
    minWidth: 0
  },
  historyAgentLine: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    minWidth: 0
  },
  errorStatusDot: {
    backgroundColor: "#b15d4a",
    borderRadius: 5,
    height: 10,
    width: 10
  },
  historyAgent: {
    color: "#142026",
    flex: 1,
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: 0
  },
  historyTime: {
    color: "#5f6e75",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0
  },
  historyValues: {
    flexBasis: 340,
    flexDirection: "row",
    flexGrow: 2,
    flexWrap: "wrap",
    gap: 8,
    justifyContent: "flex-end",
    minWidth: 0
  },
  historyValue: {
    flexBasis: 72,
    flexGrow: 1,
    maxWidth: 130,
    minWidth: 68
  },
  historyValueLabel: {
    color: "#627078",
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0,
    textTransform: "uppercase"
  },
  historyValueText: {
    color: "#142026",
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 0,
    lineHeight: 18
  },
  systemStack: {
    gap: 12
  },
  systemPanel: {
    backgroundColor: "#ffffff",
    borderColor: "#d9e1e4",
    borderRadius: 8,
    borderWidth: 1,
    gap: 10,
    padding: 14
  },
  systemRows: {
    gap: 0
  },
  systemDetail: {
    borderBottomWidth: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    justifyContent: "space-between",
    paddingVertical: 10
  },
  systemDetailLabel: {
    color: "#627078",
    flexBasis: 120,
    flexGrow: 1,
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0,
    textTransform: "uppercase"
  },
  systemDetailValue: {
    color: "#142026",
    flexBasis: 220,
    flexGrow: 2,
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0,
    lineHeight: 18,
    textAlign: "right"
  }
});
