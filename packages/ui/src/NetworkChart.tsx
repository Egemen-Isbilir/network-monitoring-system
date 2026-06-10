import React, { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useDerivedValue
} from "react-native-reanimated";
import { CartesianChart, Line } from "victory-native";

export type NetworkChartPoint = {
  timestampMs: number;
  rxMbps: number;
  txMbps: number;
};

export type LiveNetworkSample = {
  agentId: string;
  online: boolean;
  timestampMs: number;
  rxMbps: number;
  txMbps: number;
  cpuPercent: number;
  memoryPercent: number;
};

export type NetworkChartProps = {
  data: NetworkChartPoint[];
  latest: SharedValue<LiveNetworkSample | null>;
  title?: string;
  statusLabel?: string;
  agentLabel?: string;
  height?: number;
  colorMode?: "light" | "dark";
};

type ChartDatum = {
  x: number;
  rx: number;
  tx: number;
};

const RX_COLOR = "#007a6a";
const TX_COLOR = "#b33682";
const CHART_THEMES = {
  light: {
    muted: "#627078",
    text: "#142026",
    badgeBackground: "#eef3f1",
    badgeBorder: "#cfdbd6",
    badgeText: "#2d3a40",
    shellBackground: "#fbfdfc",
    shellBorder: "#d5dee2",
    grid: "#d9e2e5",
    frame: "#bfcbd0",
    axisLabel: "#4d5960",
    readoutText: "#26343a",
    barTrack: "#e8eef0"
  },
  dark: {
    muted: "#9aabb2",
    text: "#eef5f4",
    badgeBackground: "#20282d",
    badgeBorder: "#344148",
    badgeText: "#d8e4e2",
    shellBackground: "#11181c",
    shellBorder: "#344148",
    grid: "#344148",
    frame: "#52636b",
    axisLabel: "#b7c4c8",
    readoutText: "#e5efed",
    barTrack: "#2b363b"
  }
} as const;

export function NetworkChart({
  data,
  latest,
  title = "Network Throughput",
  statusLabel = "Broker",
  agentLabel = "No agent",
  height = 280,
  colorMode = "light"
}: NetworkChartProps) {
  const theme = CHART_THEMES[colorMode];
  const chartData = useMemo(() => toChartData(data), [data]);
  const yMax = useMemo(() => toYAxisMax(chartData), [chartData]);
  const latestPoint = data.length > 0 ? data[data.length - 1] : null;

  const livePeak = useDerivedValue(() => {
    const sample = latest.value;
    return Math.max(0.01, sample?.rxMbps ?? 0, sample?.txMbps ?? 0);
  });

  const rxBarStyle = useAnimatedStyle(() => {
    const value = latest.value?.rxMbps ?? 0;
    return {
      width: `${toPercent(value, livePeak.value)}%`
    };
  });

  const txBarStyle = useAnimatedStyle(() => {
    const value = latest.value?.txMbps ?? 0;
    return {
      width: `${toPercent(value, livePeak.value)}%`
    };
  });

  const liveDotStyle = useAnimatedStyle(() => {
    const online = latest.value?.online === true;
    return {
      opacity: online ? 1 : 0.3,
      transform: [{ scale: online ? 1 : 0.82 }]
    };
  });

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View style={styles.titleBlock}>
          <Text style={[styles.kicker, { color: theme.muted }]}>{statusLabel}</Text>
          <Text style={[styles.title, { color: theme.text }]} numberOfLines={1}>
            {title}
          </Text>
        </View>

        <View style={[
          styles.agentBadge,
          {
            backgroundColor: theme.badgeBackground,
            borderColor: theme.badgeBorder
          }
        ]}>
          <Animated.View style={[styles.liveDot, liveDotStyle]} />
          <Text style={[styles.agentText, { color: theme.badgeText }]} numberOfLines={1}>
            {agentLabel}
          </Text>
        </View>
      </View>

      <View style={[
        styles.chartShell,
        {
          backgroundColor: theme.shellBackground,
          borderColor: theme.shellBorder,
          height
        }
      ]}>
        <CartesianChart
          data={chartData}
          xKey="x"
          yKeys={["rx", "tx"]}
          domain={{ y: [0, yMax] }}
          padding={{ left: 10, right: 10, top: 18, bottom: 22 }}
          domainPadding={{ left: 4, right: 4, top: 6 }}
          xAxis={{
            tickCount: 4,
            lineColor: theme.grid,
            lineWidth: 1,
            formatXLabel: (value) => formatTime(Number(value))
          }}
          yAxis={[
            {
              tickCount: 4,
              lineColor: theme.grid,
              lineWidth: 1,
              labelColor: theme.axisLabel,
              formatYLabel: (value) => formatMbps(Number(value))
            }
          ]}
          frame={{
            lineColor: theme.frame,
            lineWidth: 1
          }}
        >
          {({ points }) => (
            <>
              <Line
                points={points.rx}
                color={RX_COLOR}
                strokeWidth={3}
                curveType="natural"
                animate={{ type: "timing", duration: 110 }}
                connectMissingData
              />
              <Line
                points={points.tx}
                color={TX_COLOR}
                strokeWidth={3}
                curveType="natural"
                animate={{ type: "timing", duration: 110 }}
                connectMissingData
              />
            </>
          )}
        </CartesianChart>
      </View>

      <View style={styles.readoutGrid}>
        <ThroughputReadout
          color={RX_COLOR}
          label="RX (alınan veri)"
          value={latestPoint?.rxMbps ?? 0}
          animatedStyle={rxBarStyle}
          theme={theme}
        />
        <ThroughputReadout
          color={TX_COLOR}
          label="TX (gönderilen veri)"
          value={latestPoint?.txMbps ?? 0}
          animatedStyle={txBarStyle}
          theme={theme}
        />
      </View>
    </View>
  );
}

function ThroughputReadout({
  color,
  label,
  value,
  animatedStyle,
  theme
}: {
  color: string;
  label: string;
  value: number;
  animatedStyle: ReturnType<typeof useAnimatedStyle>;
  theme: typeof CHART_THEMES.light | typeof CHART_THEMES.dark;
}) {
  return (
    <View style={styles.readout}>
      <View style={styles.readoutHeader}>
        <View style={[styles.legendSwatch, { backgroundColor: color }]} />
        <Text style={[styles.readoutLabel, { color: theme.readoutText }]}>{label}</Text>
        <Text style={[styles.readoutValue, { color: theme.readoutText }]}>{formatMbps(value)}</Text>
      </View>
      <View style={[styles.barTrack, { backgroundColor: theme.barTrack }]}>
        <Animated.View
          style={[
            styles.barFill,
            {
              backgroundColor: color
            },
            animatedStyle
          ]}
        />
      </View>
    </View>
  );
}

function toChartData(data: NetworkChartPoint[]): ChartDatum[] {
  const source =
    data.length >= 2
      ? data
      : [
          { timestampMs: 0, rxMbps: 0, txMbps: 0 },
          { timestampMs: 1, rxMbps: 0, txMbps: 0 }
        ];

  return source.map((point, index) => ({
    x: Number.isFinite(point.timestampMs) ? point.timestampMs : index,
    rx: finiteNumber(point.rxMbps),
    tx: finiteNumber(point.txMbps)
  }));
}

function toYAxisMax(data: ChartDatum[]) {
  const peak = data.reduce(
    (max, point) => Math.max(max, point.rx, point.tx),
    0
  );

  if (peak <= 1) {
    return 1;
  }

  return Math.ceil(peak * 1.25 * 10) / 10;
}

function toPercent(value: number, peak: number) {
  "worklet";
  const ratio = peak <= 0 ? 0 : value / peak;
  return Math.min(100, Math.max(2, ratio * 100));
}

function finiteNumber(value: number) {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function formatMbps(value: number) {
  const number = finiteNumber(value);
  if (number >= 100) {
    return `${number.toFixed(0)} Mbps`;
  }

  if (number >= 10) {
    return `${number.toFixed(1)} Mbps`;
  }

  return `${number.toFixed(2)} Mbps`;
}

function formatTime(value: number) {
  if (!Number.isFinite(value) || value <= 1) {
    return "";
  }

  const date = new Date(value);
  const hours = `${date.getHours()}`.padStart(2, "0");
  const minutes = `${date.getMinutes()}`.padStart(2, "0");
  const seconds = `${date.getSeconds()}`.padStart(2, "0");
  return `${hours}:${minutes}:${seconds}`;
}

const styles = StyleSheet.create({
  container: {
    gap: 14
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between"
  },
  titleBlock: {
    flex: 1,
    minWidth: 0
  },
  kicker: {
    color: "#627078",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0,
    textTransform: "uppercase"
  },
  title: {
    color: "#142026",
    fontSize: 20,
    fontWeight: "800",
    letterSpacing: 0,
    lineHeight: 25
  },
  agentBadge: {
    alignItems: "center",
    backgroundColor: "#eef3f1",
    borderColor: "#cfdbd6",
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: "row",
    gap: 8,
    maxWidth: 220,
    minHeight: 34,
    paddingHorizontal: 10
  },
  liveDot: {
    backgroundColor: "#19a974",
    borderRadius: 5,
    height: 10,
    width: 10
  },
  agentText: {
    color: "#2d3a40",
    flexShrink: 1,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0
  },
  chartShell: {
    backgroundColor: "#fbfdfc",
    borderColor: "#d5dee2",
    borderRadius: 8,
    borderWidth: 1,
    overflow: "hidden",
    padding: 8
  },
  readoutGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12
  },
  readout: {
    flexBasis: 220,
    flexGrow: 1,
    gap: 8,
    minWidth: 0
  },
  readoutHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8
  },
  legendSwatch: {
    borderRadius: 4,
    height: 10,
    width: 10
  },
  readoutLabel: {
    color: "#26343a",
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0,
    width: 132
  },
  readoutValue: {
    color: "#26343a",
    flex: 1,
    fontSize: 13,
    fontWeight: "700",
    letterSpacing: 0,
    textAlign: "right"
  },
  barTrack: {
    backgroundColor: "#e8eef0",
    borderRadius: 999,
    height: 8,
    overflow: "hidden"
  },
  barFill: {
    borderRadius: 999,
    height: 8,
    minWidth: 6
  }
});
