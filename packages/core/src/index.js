export const SAMPLE_INTERVAL_MS = 500;
export const BROKER_BROADCAST_HZ = 10;
export const BROKER_BROADCAST_INTERVAL_MS = 100;
export const AGENT_BUFFER_SIZE = 3600;

export function bytesToMegabytes(value) {
  return Number((value / 1024 / 1024).toFixed(2));
}

export function bytesPerSecond(currentBytes, previousBytes, elapsedMs) {
  if (!Number.isFinite(currentBytes) || !Number.isFinite(previousBytes) || elapsedMs <= 0) {
    return 0;
  }

  return Math.max(0, Math.round(((currentBytes - previousBytes) * 1000) / elapsedMs));
}
