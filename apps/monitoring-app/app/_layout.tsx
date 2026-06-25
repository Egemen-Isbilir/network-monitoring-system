import "react-native-gesture-handler";

import { Slot } from "expo-router";
import { LogBox, Platform } from "react-native";

LogBox.ignoreLogs([
  "WebSocket connection to",
  "WebSocket bağlantı hatası",
  "WebSocket is closed before the connection is established"
]);

if (Platform.OS === "web") {
  LogBox.ignoreAllLogs();
}

export default function Layout() {
  return <Slot />;
}
