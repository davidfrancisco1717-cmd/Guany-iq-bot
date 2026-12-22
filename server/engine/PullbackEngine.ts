import type {
  Candle,
  IndependentStrategyAnalysis,
  IndicatorSnapshot,
} from '../../shared/types.ts';

export interface PullbackEngineContext {
  candles: Candle[];
  asset: string;
  timeframeSeconds: number;
  durationMinutes: number;
  indicators?: IndicatorSnapshot;
  serverTimestampSec?: number;
}

function clampScore(val: number): number {
  return Math.max(0, Math.min(100, Math.round(val)));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

interface SwingPoint {
  index: number;
  price: number;
}

function findSwingHighs(candles: Candle[], lookback = 2): SwingPoint[] {
  const highs: SwingPoint[] = [];
  for (let i = lookback; i < candles.length - lookback; i++) {
    let ok = true;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j < i && candles[j].max >= candles[i].max) {
        ok = false;
        break;
      }
      if (j > i && candles[j].max > candles[i].max) {
        ok = false;
        break;
      }
    }
    if (ok) highs.push({ index: i, price: candles[i].max });
  }
  return highs;
}

function findSwingLows(candles: Candle[], lookback = 2): SwingPoint[] {
  const lows: SwingPoint[] = [];
  for (let i = lookback; i < candles.length - lookback; i++) {
    let ok = true;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j < i && candles[j].min <= candles[i].min) {
        ok = false;
        break;
      }
      if (j > i && candles[j].min < candles[i].min) {
        ok = false;
        break;
      }
    }
    if (ok) lows.push({ index: i, price: candles[i].min });
  }
  return lows;
}

/**
 * Pure OHLC Pullback Engine (Trend Continuation).
 *
 * ZERO technical indicators: no EMA, SMA, RSI, MACD, ADX, ATR, Stochastic,
 * CCI, or Bollinger Bands. Uses strictly raw candle OHLC structure:
 *  - Swing highs / lows (HH/HL for uptrend, LH/LL for downtrend)
 *  - Impulse leg & temporary retracement into prior swing/structure zone
 *  - Rejection wick & continuation candle close confirming trend resumption
 */
export function evaluatePullbackEngine(ctx: PullbackEngineContext): IndependentStrategyAnalysis {
  const { candles, asset, timeframeSeconds, durationMinutes } = ctx;
  const last = candles[candles.length - 1];

  if (!candles || candles.length < 25) {
    return {
      strategyId: 'PULLBACK',
      strategyName: 'Pullback (Estrutura de Preço)',
      asset,
      timeframeSeconds,
      durationMinutes,
      direction: 'HOLD',
      score: 30,
      authorized: false,
      opportunityType: 'PROXIMA_VELA',
      rejectionReason: 'Histórico insuficiente de velas OHLC para Pullback (mínimo 25 velas).',
      rationale: 'Aguardando histórico mínimo de velas fechadas.',
      timestamp: Date.now(),
      closedCandleTime: last?.from ?? Date.now(),
    };
  }

  const prev = candles[candles.length - 2];
  const recentWindow = candles.slice(-30);
  const medianRange = Math.max(1e-9, median(recentWindow.slice(-15).map((c) => Math.max(0, c.max - c.min))));

  const swingHighs = findSwingHighs(recentWindow, 2);
  const swingLows = findSwingLows(recentWindow, 2);
  const lastHigh = swingHighs[swingHighs.length - 1];
  const prevHigh = swingHighs[swingHighs.length - 2];
  const lastLow = swingLows[swingLows.length - 1];
  const prevLow = swingLows[swingLows.length - 2];

  // 1. Trend Identification purely from OHLC swing structure
  const isUptrend = Boolean(
    lastHigh &&
      prevHigh &&
      lastLow &&
      prevLow &&
      lastHigh.price > prevHigh.price &&
      lastLow.price > prevLow.price &&
      last.close > lastLow.price,
  );
  const isDowntrend = Boolean(
    lastHigh &&
      prevHigh &&
      lastLow &&
      prevLow &&
      lastHigh.price < prevHigh.price &&
      lastLow.price < prevLow.price &&
      last.close < lastHigh.price,
  );

  if (!isUptrend && !isDowntrend) {
    return {
      strategyId: 'PULLBACK',
      strategyName: 'Pullback (Estrutura de Preço)',
      asset,
      timeframeSeconds,
      durationMinutes,
      direction: 'HOLD',
      score: 40,
      authorized: false,
      opportunityType: 'PROXIMA_VELA',
      rejectionReason: 'Mercado lateral ou sem sequência clara de topos/fundos (HH/HL ou LH/LL).',
      rationale: 'Pullback HOLD: estrutura OHLC sem tendência definida.',
      details: { structure: 'LATERAL' },
      timestamp: Date.now(),
      closedCandleTime: last.from,
    };
  }

  // 2. Pullback Zone purely from prior structural swing reference
  // Uptrend pullback zone: around prior broken high / midpoint between last high and last low
  // Downtrend pullback zone: around prior broken low / midpoint between last high and last low
  const zoneAnchor = isUptrend
    ? prevHigh && prevHigh.price > (lastLow?.price ?? 0) && prevHigh.price < (lastHigh?.price ?? Infinity)
      ? prevHigh.price
      : (lastHigh!.price + lastLow!.price) / 2
    : prevLow && prevLow.price < (lastHigh?.price ?? Infinity) && prevLow.price > (lastLow?.price ?? -Infinity)
      ? prevLow.price
      : (lastHigh!.price + lastLow!.price) / 2;

  const zoneTolerance = medianRange * 0.85;
  const zoneUpper = zoneAnchor + zoneTolerance;
  const zoneLower = zoneAnchor - zoneTolerance;

  const inPullbackZone = isUptrend
    ? last.min <= zoneUpper && last.close >= lastLow!.price
    : last.max >= zoneLower && last.close <= lastHigh!.price;

  let touchedZoneRecent = false;
  let hadRetraceCandle = false;
  for (let i = Math.max(0, candles.length - 5); i < candles.length - 1; i++) {
    const c = candles[i];
    if (isUptrend) {
      if (c.min <= zoneUpper && c.max >= zoneLower) touchedZoneRecent = true;
      if (c.close < c.open) hadRetraceCandle = true;
    } else {
      if (c.max >= zoneLower && c.min <= zoneUpper) touchedZoneRecent = true;
      if (c.close > c.open) hadRetraceCandle = true;
    }
  }

  // 3. Rejection & Continuation Confirmation Candle (strictly OHLC)
  const isGreen = last.close > last.open;
  const isRed = last.close < last.open;
  const lowerWick = Math.min(last.open, last.close) - last.min;
  const upperWick = last.max - Math.max(last.open, last.close);
  const body = Math.abs(last.close - last.open);
  const range = Math.max(1e-9, last.max - last.min);

  let rejectionConfirmed = false;
  let continuationConfirmed = false;
  let direction: 'CALL' | 'PUT' | 'HOLD' = 'HOLD';

  if (isUptrend) {
    rejectionConfirmed = lowerWick >= range * 0.25 || (prev.close < prev.open && last.close > prev.open);
    continuationConfirmed = isGreen && body >= range * 0.38 && last.close >= prev.close;
    if ((inPullbackZone || touchedZoneRecent) && hadRetraceCandle && rejectionConfirmed && continuationConfirmed) {
      direction = 'CALL';
    }
  } else {
    rejectionConfirmed = upperWick >= range * 0.25 || (prev.close > prev.open && last.close < prev.open);
    continuationConfirmed = isRed && body >= range * 0.38 && last.close <= prev.close;
    if ((inPullbackZone || touchedZoneRecent) && hadRetraceCandle && rejectionConfirmed && continuationConfirmed) {
      direction = 'PUT';
    }
  }

  // 4. Evidence-based Scoring (0 to 100 — ZERO indicators)
  let structureScore = 26;
  let pullbackZoneScore = inPullbackZone || touchedZoneRecent ? 22 : 6;
  let retraceScore = hadRetraceCandle ? 12 : 4;
  let rejectionScore = rejectionConfirmed ? 20 : 5;
  let confirmationScore = continuationConfirmed ? 20 : 5;

  const freeRoom = isUptrend
    ? (lastHigh!.price - last.close) / medianRange
    : (last.close - lastLow!.price) / medianRange;
  const roomAdjustment = freeRoom >= 0.4 ? 0 : -6;

  const score = clampScore(
    structureScore + pullbackZoneScore + retraceScore + rejectionScore + confirmationScore + roomAdjustment,
  );
  const authorized = direction !== 'HOLD' && rejectionConfirmed && continuationConfirmed;

  return {
    strategyId: 'PULLBACK',
    strategyName: 'Pullback (Estrutura de Preço)',
    asset,
    timeframeSeconds,
    durationMinutes,
    direction: authorized ? direction : 'HOLD',
    score,
    authorized,
    opportunityType: 'PROXIMA_VELA',
    rejectionReason: authorized
      ? undefined
      : `Pullback OHLC aguardando confirmação (${score}/100) [Estrutura: ${isUptrend ? 'HH/HL' : 'LH/LL'}, Zona: ${inPullbackZone || touchedZoneRecent ? 'SIM' : 'NÃO'}, Recuo: ${hadRetraceCandle ? 'SIM' : 'NÃO'}, Rejeição: ${rejectionConfirmed ? 'SIM' : 'NÃO'}, Retoma: ${continuationConfirmed ? 'SIM' : 'NÃO'}]`,
    rationale: `Pullback (${isUptrend ? 'HH/HL → CALL' : 'LH/LL → PUT'}): Zona ${zoneAnchor.toFixed(5)} ${inPullbackZone || touchedZoneRecent ? 'tocada' : 'aguardando'} · Rejeição: ${rejectionConfirmed ? 'OK' : 'Pendente'} · Retoma: ${continuationConfirmed ? 'OK' : 'Pendente'} (${score}/100)`,
    details: {
      isUptrend,
      isDowntrend,
      zoneAnchor,
      inPullbackZone,
      touchedZoneRecent,
      hadRetraceCandle,
      rejectionConfirmed,
      continuationConfirmed,
      structure: isUptrend ? 'HH/HL' : 'LH/LL',
    },
    timestamp: Date.now(),
    closedCandleTime: last.from,
  };
}
