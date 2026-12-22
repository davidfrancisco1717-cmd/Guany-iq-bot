import type { Candle } from '../../shared/types.ts';

/**
 * Raw OHLC candle scale helpers.
 *
 * ZERO technical indicators: no EMA, SMA, RSI, MACD, ADX, ATR, Stochastic,
 * CCI, Bollinger Bands, or VWAP. Measures strictly raw candle high-minus-low
 * span so geometric zone tolerances and spike guards adapt to each asset's
 * price precision without any indicator calculation.
 */
export function medianCandleRange(candles: Candle[], lookback = 14): number {
  const slice = candles.slice(-Math.max(1, lookback));
  const ranges = slice
    .map((c) => Math.max(0, c.max - c.min))
    .filter((r) => Number.isFinite(r) && r > 0)
    .sort((a, b) => a - b);
  if (ranges.length === 0) return 0;
  const mid = Math.floor(ranges.length / 2);
  return ranges.length % 2 === 0 ? (ranges[mid - 1] + ranges[mid]) / 2 : ranges[mid];
}

export function meanCandleRange(candles: Candle[], lookback = 14): number {
  const slice = candles.slice(-Math.max(1, lookback));
  if (slice.length === 0) return 0;
  let sum = 0;
  let count = 0;
  for (const c of slice) {
    const r = Math.max(0, c.max - c.min);
    if (Number.isFinite(r) && r > 0) {
      sum += r;
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

export function classifyCandleRangeVolatility(
  candles: Candle[],
): 'BAIXA' | 'IDEAL' | 'EXTREMA' {
  if (candles.length < 2) return 'BAIXA';
  const last = candles[candles.length - 1];
  const medianRange = medianCandleRange(candles, 14);
  if (medianRange <= 0 || last.close <= 0) return 'BAIXA';
  const rangePct = (medianRange / last.close) * 100;
  const lastRange = Math.max(0, last.max - last.min);
  if (rangePct < 0.0018) return 'BAIXA';
  if (lastRange > medianRange * 3.1) return 'EXTREMA';
  return 'IDEAL';
}
