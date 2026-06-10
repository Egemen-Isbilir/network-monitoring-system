#!/usr/bin/env python3
"""
Zero DB Monitoring Platform - Supervisor & Logger

Broker ve agent süreçlerini başlatır, stdout/stderr çıktılarını
timestamp'li log dosyalarına yazar, healthcheck poll eder,
metrikleri JSON olarak kaydeder.
"""

import argparse
import json
import os
import signal
import subprocess
import sys
import time
import urllib.request
import urllib.error
from datetime import datetime, timezone
from pathlib import Path
from threading import Thread, Event

PROJECT_ROOT = Path(__file__).resolve().parent.parent
LOG_DIR = PROJECT_ROOT / "logs"
LOG_DIR.mkdir(exist_ok=True)

BROKER_HOST = os.environ.get("BROKER_HOST", "127.0.0.1")
BROKER_PORT = int(os.environ.get("BROKER_PORT", "8080"))
HEALTH_URL = f"http://{BROKER_HOST}:{BROKER_PORT}/healthz"
AGENTS_URL = f"http://{BROKER_HOST}:{BROKER_PORT}/agents"
BROKER_AUTH_TOKEN = os.environ.get("BROKER_AUTH_TOKEN", "")

BROKER_SCRIPT = PROJECT_ROOT / "apps" / "broker" / "src" / "index.js"
AGENT_SCRIPT = PROJECT_ROOT / "apps" / "agent" / "src" / "index.js"

stop_event = Event()
processes: dict[str, subprocess.Popen] = {}


def request_headers() -> dict[str, str]:
    if not BROKER_AUTH_TOKEN:
        return {}
    return {"Authorization": f"Bearer {BROKER_AUTH_TOKEN}"}


def open_json(url: str, timeout: float = 3):
    req = urllib.request.Request(url, method="GET", headers=request_headers())
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read())


def timestamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def log_file_path(name: str) -> Path:
    """Her gün için ayrı log dosyası: logs/broker-2026-05-30.log"""
    date_str = datetime.now().strftime("%Y-%m-%d")
    return LOG_DIR / f"{name}-{date_str}.log"


def write_log(name: str, line: str):
    """Timestamp ekleyip log dosyasına yaz."""
    path = log_file_path(name)
    entry = f"[{timestamp()}] {line.strip()}"
    with open(path, "a") as f:
        f.write(entry + "\n")
    # Aynı anda stdout'a da bas (takip için)
    print(f"[{name}] {line.strip()}", flush=True)


def stream_reader(proc: subprocess.Popen, name: str, stream_name: str):
    """Bir process'in stdout/stderr akışını okuyup logla."""
    stream = proc.stdout if stream_name == "stdout" else proc.stderr
    if stream is None:
        return

    for line in iter(stream.readline, ""):
        if stop_event.is_set():
            break
        if not line:
            break

        # Agent JSON loglarını parse et, metrikleri ayrı kaydet
        if name == "agent" and stream_name == "stdout":
            try:
                data = json.loads(line)
                if data.get("type") == "agent.metrics":
                    metrics_path = LOG_DIR / "metrics.jsonl"
                    with open(metrics_path, "a") as f:
                        f.write(line.strip() + "\n")
            except (json.JSONDecodeError, TypeError):
                pass

        write_log(f"{name}.{stream_name}", line.rstrip("\n"))


def healthcheck_poller(interval: float = 5.0):
    """Broker healthcheck endpoint'ini poll et, durum değişikliklerini logla."""
    last_ok = None

    while not stop_event.is_set():
        try:
            data = open_json(HEALTH_URL, timeout=3)
            stats = data.get("stats") or {}

            if not last_ok:
                write_log("health", f"BROKER_UP | uptime={stats.get('uptimeSeconds')}s "
                           f"agents={stats.get('onlineAgents')}/{stats.get('knownAgents')} "
                           f"clients={stats.get('uiClients')} "
                           f"msgs={stats.get('totalAgentMessages')} "
                           f"broadcasts={stats.get('totalBroadcasts')}")

            last_ok = True

        except (urllib.error.URLError, ConnectionRefusedError, OSError) as e:
            if last_ok is not False:
                write_log("health", f"BROKER_DOWN | error={e}")
            last_ok = False

        except Exception as e:
            write_log("health", f"HEALTH_ERROR | {type(e).__name__}: {e}")

        stop_event.wait(interval)


def metrics_collector(interval: float = 10.0):
    """Agent metriklerini /agents endpoint'inden topla, özet logla."""
    while not stop_event.is_set():
        try:
            data = open_json(AGENTS_URL, timeout=3)
            agents = data.get("agents", [])

            for agent in agents:
                latest = agent.get("latest")
                if latest and latest.get("type") == "agent.metrics":
                    cpu = latest.get("cpu", {})
                    mem = latest.get("memory", {})
                    net = latest.get("network", {}).get("totals", {})

                    summary = (
                        f"AGENT={agent['agentId']} "
                        f"cpu={cpu.get('currentLoad')}% "
                        f"ram={mem.get('usedPercent')}% "
                        f"rx={net.get('rxBytesPerSecond', 0)}B/s "
                        f"tx={net.get('txBytesPerSecond', 0)}B/s "
                        f"online={agent['online']} "
                        f"msgs={agent['receivedMessages']}"
                    )
                    write_log("metrics", summary)

        except Exception as e:
            write_log("metrics", f"COLLECT_ERROR | {type(e).__name__}: {e}")

        stop_event.wait(interval)


def start_process(name: str, args: list[str], env: dict[str, str] | None = None) -> subprocess.Popen:
    """Bir süreci başlat, log thread'lerini bağla."""
    merged_env = os.environ.copy()
    if env:
        merged_env.update(env)

    proc = subprocess.Popen(
        args,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
        env=merged_env,
        cwd=str(PROJECT_ROOT),
    )

    Thread(target=stream_reader, args=(proc, name, "stdout"), daemon=True).start()
    Thread(target=stream_reader, args=(proc, name, "stderr"), daemon=True).start()

    write_log("supervisor", f"STARTED {name} | pid={proc.pid} | cmd={' '.join(args)}")
    return proc


def monitor_process(name: str, proc: subprocess.Popen):
    """Sürecin çıkışını bekle, crash durumunda logla."""
    exit_code = proc.wait()
    if not stop_event.is_set():
        write_log("supervisor", f"CRASHED {name} | exit_code={exit_code} | pid={proc.pid}")


def shutdown(signum=None, frame=None):
    """Tüm süreçleri düzgünce durdur."""
    sig_name = signal.Signals(signum).name if signum else "MANUAL"
    write_log("supervisor", f"SHUTDOWN | signal={sig_name}")
    stop_event.set()

    for name, proc in processes.items():
        if proc.poll() is None:
            write_log("supervisor", f"STOPPING {name} | pid={proc.pid}")
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                write_log("supervisor", f"KILLING {name} (timeout) | pid={proc.pid}")
                proc.kill()
                proc.wait()

    write_log("supervisor", "ALL_STOPPED")
    sys.exit(0)


def main():
    parser = argparse.ArgumentParser(
        description="Zero DB Monitoring Supervisor & Logger"
    )
    parser.add_argument(
        "--agent-id", default=None,
        help="Agent ID (default: hostname-arch)"
    )
    parser.add_argument(
        "--no-broker", action="store_true",
        help="Broker başlatma (zaten çalışıyorsa)"
    )
    parser.add_argument(
        "--no-agent", action="store_true",
        help="Agent başlatma"
    )
    parser.add_argument(
        "--health-interval", type=float, default=5.0,
        help="Healthcheck poll aralığı (saniye)"
    )
    parser.add_argument(
        "--metrics-interval", type=float, default=10.0,
        help="Metrik toplama aralığı (saniye)"
    )
    parser.add_argument(
        "--once", action="store_true",
        help="Agent'ı --once modunda çalıştır (tek örnek al, çık)"
    )
    args = parser.parse_args()

    signal.signal(signal.SIGINT, shutdown)
    signal.signal(signal.SIGTERM, shutdown)

    write_log("supervisor", "=" * 50)
    write_log("supervisor", f"STARTING | pid={os.getpid()} | log_dir={LOG_DIR}")

    # Broker başlat
    if not args.no_broker:
        proc = start_process("broker", ["node", str(BROKER_SCRIPT)])
        processes["broker"] = proc
        Thread(target=monitor_process, args=("broker", proc), daemon=True).start()

        # Broker'ın kalkmasını bekle
        write_log("supervisor", "WAITING for broker...")
        for _ in range(30):
            try:
                open_json(f"http://{BROKER_HOST}:{BROKER_PORT}/healthz", timeout=1)
                write_log("supervisor", "BROKER_READY")
                break
            except Exception:
                if stop_event.is_set():
                    shutdown()
                time.sleep(0.5)
        else:
            write_log("supervisor", "BROKER_TIMEOUT | broker didn't start in 15s")

    # Agent başlat
    if not args.no_agent:
        agent_env = {}
        if args.agent_id:
            agent_env["AGENT_ID"] = args.agent_id
        agent_env["AGENT_VERBOSE"] = "1"

        agent_args = ["node", str(AGENT_SCRIPT)]
        if args.once:
            agent_args.append("--once")

        proc = start_process("agent", agent_args, env=agent_env)
        processes["agent"] = proc

        if not args.once:
            Thread(target=monitor_process, args=("agent", proc), daemon=True).start()
        else:
            # --once modunda agent'ın bitmesini bekle, sonra kapat
            exit_code = proc.wait()
            write_log("supervisor", f"AGENT_ONCE_DONE | exit_code={exit_code}")
            stop_event.set()

    # Healthcheck poller
    Thread(target=healthcheck_poller, args=(args.health_interval,), daemon=True).start()

    # Metrics collector
    Thread(target=metrics_collector, args=(args.metrics_interval,), daemon=True).start()

    # Ana döngü — süreçleri izle
    try:
        while not stop_event.is_set():
            time.sleep(1)
    except KeyboardInterrupt:
        shutdown(signal.SIGINT)


if __name__ == "__main__":
    main()
