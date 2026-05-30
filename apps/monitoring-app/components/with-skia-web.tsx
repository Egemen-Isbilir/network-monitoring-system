import { WithSkiaWeb } from "@shopify/react-native-skia/lib/module/web";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";

export function MonitoringDashboardEntry() {
  return (
    <WithSkiaWeb
      getComponent={() => import("../screens/MonitoringDashboard")}
      fallback={<SkiaFallback />}
    />
  );
}

function SkiaFallback() {
  return (
    <View style={styles.fallback}>
      <ActivityIndicator color="#007a6a" />
      <Text style={styles.fallbackText}>Skia yükleniyor</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fallback: {
    alignItems: "center",
    backgroundColor: "#f5f7f8",
    flex: 1,
    gap: 10,
    justifyContent: "center"
  },
  fallbackText: {
    color: "#26343a",
    fontSize: 14,
    fontWeight: "700",
    letterSpacing: 0
  }
});
