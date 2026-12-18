import type { Bar } from '../shared/contracts.js';
type Candle = Bar & { open: number; volume?: number };

// Anchor each candle to its time bucket, even when the first input bar drops out.
export function groupBars(bars: Candle[] = [], count: number): Candle[] {
  if (count <= 1) return bars;
  const duration = count * 300000;
  const result: Candle[] = [];
  for (const bar of bars) {
    const ts = Math.floor(bar.ts / duration) * duration;
    const prev = result.at(-1);
    if (prev?.ts !== ts) result.push({ ...bar, ts });
    else {
      prev.high = Math.max(prev.high, bar.high);
      prev.low = Math.min(prev.low, bar.low);
      prev.close = bar.close;
      prev.volume = (prev.volume || 0) + (bar.volume || 0);
    }
  }
  return result;
}

export function candleAt(bars: Bar[], time: number | null, duration: number) {
  if (time == null || !Number.isFinite(time)) return null;
  const i = bars.findIndex((b) => b.ts <= time && time < b.ts + duration);
  return i < 0 ? null : i;
}
