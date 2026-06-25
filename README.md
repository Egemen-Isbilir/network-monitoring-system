# Zero DB Monitoring

Sunucularını gerçek zamanlı izlemek için ufak ama işlevsel bir sistem. Agent sunucuda çalışıp CPU, RAM, ağ metriklerini toplar; broker bunları alıp dashboard'a iletir; dashboard da hem web'de hem mobilde çalışır. Hepsi aynı kod tabanından.

Ne var ne yok:
- Birden fazla sunucuyu aynı anda izle
- CPU, RAM, network grafikleri — hepsi canlı
- Telefonundan da takip et (Android/iOS)
- APK çıktısı alıp direkt telefona kur

## Nasıl çalışıyor?

```
senin sunucun (agent) → broker → dashboard (web / telefon)
```

Agent metrikleri toplar, broker'a WebSocket'ten yollar. Broker da bağlı olan tüm dashboard'lara dağıtır. Basit.

## Başlatmak

```bash
pnpm install
pnpm broker    # broker'ı başlat
pnpm agent     # agent'ı başlat (başka bir terminalde)
pnpm web       # dashboard'u aç
```

Tarayıcıdan `http://localhost:8081` — hepsi bu. Telefondan bağlanacaksan aşağıdaki mobil kısmına bak.

## Klasör yapısı

- `apps/agent` — Sunucuda çalışan metrik toplayıcı
- `apps/broker` — Ortadaki haberleşme noktası (WebSocket server)
- `apps/monitoring-app` — Expo dashboard (web + mobil)
- `packages/ui` — Ortak grafik bileşenleri
- `packages/core` — Sabitler, yardımcı fonksiyonlar

## Mobilde kullanmak

Telefonunla aynı Wi-Fi'daysan:

```bash
pnpm mobile
```

LAN IP'ni otomatik bulur, broker adresini ayarlar, QR kod basar. Expo Go ile tara, çalışsın.

IP otomatik bulunamazsa elle ver:

```bash
MOBILE_HOST_IP=192.168.1.10 pnpm mobile
```

İnternet üzerinden bağlanman gerekirse tunnel modu:

```bash
pnpm mobile:tunnel
```

### APK derlemek

Telefona direkt kurmak için APK alalım. Önce broker adresini APK'ya göm (telefonun erişebileceği bir IP olmalı):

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

`192.168.1.10` yerine kendi broker IP'ni yaz. Yerel ağdaysan broker'ı dışarı açmayı unutma:

```bash
BROKER_HOST=0.0.0.0 pnpm broker
```

## Güvenlik

Geliştirme yaparken token'a gerek yok, rahat ol. Ama internete açacaksan token şart:

```bash
export BROKER_AUTH_TOKEN="$(openssl rand -hex 32)"
export EXPO_PUBLIC_BROKER_AUTH_TOKEN="$BROKER_AUTH_TOKEN"
pnpm broker
```

Agent için de aynı token'ı ver:

```bash
BROKER_URL=ws://broker-adresin:8080/agents BROKER_AUTH_TOKEN="$BROKER_AUTH_TOKEN" pnpm agent
```

Dashboard:

```bash
EXPO_PUBLIC_BROKER_WS_URL=ws://broker-adresin:8080/clients \
EXPO_PUBLIC_BROKER_AUTH_TOKEN="$BROKER_AUTH_TOKEN" \
pnpm web
```

> `EXPO_PUBLIC_*` ile başlayan değişkenler web bundle'da görünür. Production'da broker'ı TLS'li bir reverse proxy (Nginx/Caddy) arkasında çalıştırmak daha temiz olur.

## Production'a almak

Broker ve agent için temel ayarlar:

```bash
BROKER_HOST=0.0.0.0
BROKER_PORT=8080
BROKER_AUTH_TOKEN=<uzun-bir-random-token>
BROKER_STALE_AGENT_MS=15000
SAMPLE_INTERVAL_MS=500
```

Web dashboard'u statik olarak dışa ver:

```bash
EXPO_PUBLIC_BROKER_WS_URL=wss://monitor.example.com/clients \
EXPO_PUBLIC_BROKER_AUTH_TOKEN=<token> \
pnpm web:export
```

TLS için en kolay yol: broker'ı `127.0.0.1:8080`'de tut, Nginx/Caddy ile dışarıya `wss://...` olarak proxy'le. Agent'lar da `BROKER_URL=wss://monitor.example.com/agents` kullanır.

## İzleme & Kontrol

Supervisor script (log'ları tutar, süreçleri izler):

```bash
BROKER_AUTH_TOKEN=<token> python3 scripts/monitor.py
```

Sağlık kontrolü:

```bash
curl -H "Authorization: Bearer $BROKER_AUTH_TOKEN" http://127.0.0.1:8080/healthz
```

Bağlı agent'ları gör:

```bash
curl -H "Authorization: Bearer $BROKER_AUTH_TOKEN" http://127.0.0.1:8080/agents
```

## Test

```bash
pnpm typecheck       # tip kontrolü
pnpm broker:smoke    # broker + agent uçtan uca test
pnpm web:export      # web build al
pnpm check           # hepsini çalıştır
```
