# Monitoring App

Expo tabanlı web, Android ve iOS dashboard uygulaması. Ana ekran `screens/MonitoringDashboard.tsx` içindedir; web tarafında Skia WASM yüklemesi için `components/with-skia-web.tsx`, native tarafta doğrudan `components/with-skia-web.native.tsx` kullanılır.

## Çalıştırma

```bash
pnpm --filter ./apps/monitoring-app web
pnpm --filter ./apps/monitoring-app android
pnpm --filter ./apps/monitoring-app ios
```

Mobil LAN akışı için kökten çalıştır:

```bash
pnpm mobile
```

Bu komut Expo Go modunda açılır. Özel development client build'i için `pnpm mobile:dev-client` kullan.

## Broker Bağlantısı

Varsayılanlar:

- Web: bulunduğu host üzerinden `ws://<host>:8080/clients`
- Android emulator: `ws://10.0.2.2:8080/clients`
- Diğer native: `ws://127.0.0.1:8080/clients`

Override:

```bash
EXPO_PUBLIC_BROKER_WS_URL=ws://192.168.1.10:8080/clients pnpm web
```

Token gerekiyorsa:

```bash
EXPO_PUBLIC_BROKER_AUTH_TOKEN=<token> pnpm web
```

Fiziksel Android APK için `EXPO_PUBLIC_BROKER_WS_URL` değerini EAS `preview` environment içine kaydet. Bu değer build sırasında JavaScript bundle'a gömülür:

```bash
pnpm dlx eas-cli@latest env:create \
  --name EXPO_PUBLIC_BROKER_WS_URL \
  --value ws://192.168.1.10:8080/clients \
  --environment preview \
  --visibility plaintext
```

Token kullanıyorsan:

```bash
pnpm dlx eas-cli@latest env:create \
  --name EXPO_PUBLIC_BROKER_AUTH_TOKEN \
  --value <token> \
  --environment preview \
  --visibility sensitive
```

## Build

```bash
pnpm --filter ./apps/monitoring-app exec expo export -p web
pnpm --filter ./apps/monitoring-app build:android:apk
pnpm --filter ./apps/monitoring-app build:ios:preview
```
