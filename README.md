# Zero DB Monitoring

Gerçek zamanlı server izleme sistemi. Agent süreçleri sunucudan CPU, RAM ve ağ metriklerini toplar; broker bu metrikleri WebSocket üzerinden dashboard client'larına yayınlar; Expo dashboard aynı kod tabanıyla web, Android ve iOS'ta çalışır.

## Mimari

- `apps/agent`: Sunucuda çalışan metrik toplayıcı.
- `apps/broker`: Agent ve dashboard WebSocket bağlantılarını yöneten broker.
- `apps/monitoring-app`: Expo dashboard. Web ve mobil aynı dashboard çekirdeğini kullanır.
- `packages/ui`: Ortak grafik bileşenleri.
- `packages/core`: Ortak sabitler ve yardımcı fonksiyonlar.

Veri akışı:

```text
server agent -> ws://broker:8080/agents -> broker -> ws://broker:8080/clients -> web/mobile dashboard
```

## Hızlı Başlatma

```bash
pnpm install
pnpm broker
pnpm agent
pnpm web
```

Web dashboard varsayılan olarak `ws://127.0.0.1:8080/clients` adresine bağlanır. Android emulator kullanırken dashboard otomatik olarak `ws://10.0.2.2:8080/clients` adresini seçer.

## Mobil

Aynı Wi-Fi ağındaki telefonla test etmek için:

```bash
pnpm mobile
```

Script LAN IP adresini bulur, `REACT_NATIVE_PACKAGER_HOSTNAME` ve `EXPO_PUBLIC_BROKER_WS_URL` değerlerini ayarlar, sonra Expo Go için QR kodu verir. Otomatik IP yanlışsa:

```bash
MOBILE_HOST_IP=192.168.1.10 pnpm mobile
```

Tunnel gerektiğinde:

```bash
pnpm mobile:tunnel
```

Özel development client build'i kullanıyorsan:

```bash
pnpm mobile:dev-client
```

Android APK almadan önce broker adresini APK içine göm:

```bash
cd apps/monitoring-app
pnpm dlx eas-cli@latest env:create \
  --name EXPO_PUBLIC_BROKER_WS_URL \
  --value ws://192.168.1.10:8080/clients \
  --environment preview \
  --visibility plaintext
cd ../..
pnpm build:android:apk
```

`192.168.1.10` yerine broker'ın telefondan erişebildiği LAN/VPS IP adresini yaz. Yerel ağda deneyeceksen broker'ı dış bağlantıya aç:

```bash
BROKER_HOST=0.0.0.0 pnpm broker
```

## Güvenlik

Geliştirme modunda token zorunlu değildir. Broker internete veya ortak ağa açılacaksa token kullan:

```bash
export BROKER_AUTH_TOKEN="$(openssl rand -hex 32)"
export EXPO_PUBLIC_BROKER_AUTH_TOKEN="$BROKER_AUTH_TOKEN"
pnpm broker
```

Agent:

```bash
BROKER_URL=ws://broker-host:8080/agents BROKER_AUTH_TOKEN="$BROKER_AUTH_TOKEN" pnpm agent
```

Dashboard:

```bash
EXPO_PUBLIC_BROKER_WS_URL=ws://broker-host:8080/clients \
EXPO_PUBLIC_BROKER_AUTH_TOKEN="$BROKER_AUTH_TOKEN" \
pnpm web
```

Not: `EXPO_PUBLIC_*` değerleri web bundle içinde görülebilir. Public internet deployment'ında broker'ı TLS ve gerçek auth sağlayan bir reverse proxy arkasında çalıştırmak daha doğru olur. Broker'ın kendi token kontrolü LAN, VPN ve preview ortamları için temel koruma sağlar.

## Deployment

Broker ve agent için temel production env:

```bash
BROKER_HOST=0.0.0.0
BROKER_PORT=8080
BROKER_AUTH_TOKEN=<long-random-token>
BROKER_STALE_AGENT_MS=15000
SAMPLE_INTERVAL_MS=500
```

Web statik build:

```bash
EXPO_PUBLIC_BROKER_WS_URL=wss://monitor.example.com/clients \
EXPO_PUBLIC_BROKER_AUTH_TOKEN=<token> \
pnpm web:export
```

Android/iOS preview build:

```bash
pnpm build:android:apk
pnpm build:ios:preview
```

TLS için pratik kurulum: broker'ı `127.0.0.1:8080` üzerinde tut, Nginx/Caddy ile dışarıya `wss://.../agents` ve `wss://.../clients` path'lerini proxy et. Agent makineleri `BROKER_URL=wss://monitor.example.com/agents` kullanır.

## Operasyon

Supervisor/logger:

```bash
BROKER_AUTH_TOKEN=<token> python3 scripts/monitor.py
```

Health:

```bash
curl -H "Authorization: Bearer $BROKER_AUTH_TOKEN" http://127.0.0.1:8080/healthz
```

Agent listesi:

```bash
curl -H "Authorization: Bearer $BROKER_AUTH_TOKEN" http://127.0.0.1:8080/agents
```

## Doğrulama

```bash
pnpm typecheck
pnpm broker:smoke
pnpm web:export
pnpm check
```

`pnpm broker:smoke` broker'ı test portunda token ile başlatır, yetkisiz `/agents` isteğinin reddedildiğini kontrol eder, bir agent çalıştırır ve metriklerin broker'a ulaştığını doğrular.
