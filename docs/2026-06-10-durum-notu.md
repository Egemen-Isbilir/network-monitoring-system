# 2026-06-10 Durum Notu

Bu not, bugun yapilan degisikliklerin ve siradaki islerin kaybolmamasi icin eklendi.

## Bugun Yapilanlar

- Proje yapisi incelendi: `apps/agent`, `apps/broker`, `apps/monitoring-app`, `packages/core`, `packages/ui`.
- Agent, broker ve dashboard akisi test edildi.
- Dashboard'a coklu agent/sunucu secici eklendi.
- Dashboard web ve mobil yuzeyi ayirt edecek sekilde guncellendi.
- Broker'a opsiyonel token auth eklendi.
- Agent ve dashboard token ile baglanabilecek hale getirildi.
- Mobil baslatma scripti LAN IP ve auth token ile uyumlu hale getirildi.
- Broker'a `client.ping` / `broker.pong` protokolu eklendi.
- Dashboard'a gercek WebSocket round-trip ping sayaci eklendi.
- Ping 10ms ustune cikinca alt sagdaki `Hata` kartinin hata durumuna gecmesi saglandi.
- Dashboard baslik, broker etiketi, agent gorunen adi, CPU/RAM detay metni, RX/TX aciklamalari ve baglanti durumunun yeri guncellendi.
- Dashboard'a sag ustte calisan aydinlik/karanlik mod anahtari eklendi.
- Karanlik modda grafik ekrani ve alt sagdaki baglanti durum rozeti de tema ile uyumlu hale getirildi.
- Web/mobil yuzey etiketi basligin ustunden kaldirilip `ZERO DB / ...` satirina tasindi.
- README ve monitoring app dokumantasyonu proje ozelinde yenilendi.
- `.env.example` eklendi.
- `pnpm typecheck`, `pnpm broker:smoke`, `pnpm web:export`, `pnpm check` scriptleri eklendi.
- Broker smoke testi token auth, agent metrik akisi ve ping/pong protokolunu dogrulayacak sekilde eklendi.
- `scripts/monitor.py` token'li broker health ve agent polling ile uyumlu hale getirildi.

## Dogrulanan Komutlar

```bash
pnpm typecheck
pnpm broker:smoke
pnpm web:export
pnpm check
```

Canli testte broker agent'i online gordu ve WebSocket ping testi yaklasik `8ms` dondu.

## Siradaki Isler

- Web dashboard icin kalici deploy ortamini sec: EAS Hosting, statik hosting veya kendi sunucun.
- Broker'i production'da TLS destekli reverse proxy arkasina al: Caddy veya Nginx.
- `BROKER_AUTH_TOKEN` icin guclu token uret ve agent/dashboard ortam degiskenlerine dagit.
- Coklu agent gorunumunu detaylandir: agent detay sayfasi, interface listesi, CPU core listesi.
- Ping esigini ayarlanabilir hale getir: env veya dashboard ayari.
- Kalici metrik saklama ekle: SQLite, PostgreSQL, InfluxDB veya Prometheus remote write.
- Alarm/uyari kurallari ekle: CPU, RAM, ping, agent offline, network hata sayaci.
- Production process yonetimi ekle: systemd, Docker Compose veya PM2.
- CI ekle: `pnpm check` her push'ta calissin.
- Mobil buildleri tamamla: Android APK, iOS preview ve release profilleri.

## Calistirma Notu

Gelistirme icin:

```bash
pnpm broker
pnpm agent
pnpm web
```

Expo dev server file watcher limitine takilirsa statik export servis edilebilir:

```bash
pnpm web:export
python3 -m http.server 19006 --bind 127.0.0.1 --directory /tmp/zero-db-monitoring-web
```
