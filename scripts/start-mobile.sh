#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

detect_host_ip() {
  local route_ip
  route_ip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{
    for (i = 1; i <= NF; i += 1) {
      if ($i == "src") {
        print $(i + 1)
        exit
      }
    }
  }')"

  if [[ -n "${route_ip}" ]]; then
    printf '%s\n' "${route_ip}"
    return
  fi

  hostname -I | awk '{print $1}'
}

HOST_IP="${MOBILE_HOST_IP:-$(detect_host_ip)}"

if [[ -z "${HOST_IP}" ]]; then
  printf 'Mobil ağ IP adresi bulunamadı. MOBILE_HOST_IP değişkeniyle elle ver.\n' >&2
  exit 1
fi

export REACT_NATIVE_PACKAGER_HOSTNAME="${REACT_NATIVE_PACKAGER_HOSTNAME:-${HOST_IP}}"
export EXPO_PUBLIC_BROKER_WS_URL="${EXPO_PUBLIC_BROKER_WS_URL:-ws://${HOST_IP}:8080/clients}"
export EXPO_PUBLIC_BROKER_AUTH_TOKEN="${EXPO_PUBLIC_BROKER_AUTH_TOKEN:-${BROKER_AUTH_TOKEN:-}}"

printf 'Expo mobile host: %s\n' "${REACT_NATIVE_PACKAGER_HOSTNAME}"
printf 'Broker WebSocket: %s\n' "${EXPO_PUBLIC_BROKER_WS_URL}"
if [[ -n "${EXPO_PUBLIC_BROKER_AUTH_TOKEN}" ]]; then
  printf 'Broker auth: enabled\n'
else
  printf 'Broker auth: disabled\n'
fi

HOST_ARGS=(--lan)
RUNTIME_ARGS=(--go)
PASSTHROUGH_ARGS=()

for argument in "$@"; do
  case "${argument}" in
    --tunnel)
      HOST_ARGS=(--tunnel)
      ;;
    --dev-client)
      RUNTIME_ARGS=(--dev-client)
      ;;
    *)
      PASSTHROUGH_ARGS+=("${argument}")
      ;;
  esac
done

if [[ "${RUNTIME_ARGS[0]}" == "--go" ]]; then
  printf 'Çalışma modu: Expo Go. Telefonda QR kodu okut.\n'
else
  printf 'Çalışma modu: development client.\n'
fi

cd "${ROOT_DIR}"
exec pnpm --filter ./apps/monitoring-app exec expo start \
  "${HOST_ARGS[@]}" \
  "${RUNTIME_ARGS[@]}" \
  "${PASSTHROUGH_ARGS[@]}"
