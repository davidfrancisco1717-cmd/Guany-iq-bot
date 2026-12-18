import type {
  Candle,
  IndicatorFamilyVote,
  MarketRegimeType,
  MultiIndicatorConfig,
  MultiIndicatorSnapshot,
  PriceActionSnapshot,
} from '../../shared/types.ts';

export const DEFAULT_MULTI_INDICATOR_CONFIG: MultiIndicatorConfig = {
  adxWeakMax: 20,
  adxStrongMin: 25,
  atrAbnormalMultiplier: 2.0,
  bbSqueezeRatioThreshold: 0.72,
  minRequiredClosedCandles: 500,
  minIndependentFamilies: 3,
};

/**
 * Standard SMA-seeded Exponential Moving Average.
 * Index 0..period-2 use cumulative mean until period-1 where SMA(period) seeds exact EMA.
 */
export function computeEMASeries(values: number[], period: number): number[] {
  const n = values.length;
  if (n === 0) return [];
  if (period <= 1) return [...values];

  const out = new Array<number>(n).fill(values[0]);
  const k = 2 / (period + 1);

  if (n < period) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += values[i];
      out[i] = sum / (i + 1);
    }
    return out;
  }

  let seedSum = 0;
  for (let i = 0; i < period; i++) {
    seedSum += values[i];
    out[i] = seedSum / (i + 1);
  }
  let ema = seedSum / period;
  out[period - 1] = ema;

  for (let i = period; i < n; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

/**
 * Standard Wilder's RSI(14).
 */
export function computeRSISeries(closes: number[], period = 14): number[] {
  const n = closes.length;
  if (n === 0) return [];
  const out = new Array<number>(n).fill(50);
  if (n <= period) return out;

  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < n; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function computeSMASeries(values: number[], period: number): number[] {
  const n = values.length;
  if (n === 0) return [];
  const out = new Array<number>(n).fill(values[0]);
  let rolling = 0;
  for (let i = 0; i < n; i++) {
    rolling += values[i];
    if (i >= period) rolling -= values[i - period];
    const denom = Math.min(period, i + 1);
    out[i] = rolling / denom;
  }
  return out;
}

/**
 * Standard Stochastic Oscillator (14, 3, 3):
 * raw %K = 100 * (Close - LowestLow(14)) / (HighestHigh(14) - LowestLow(14))
 * smoothed %K = SMA(raw %K, 3)
 * %D = SMA(smoothed %K, 3)
 */
export function computeStochasticSeries(
  candles: Candle[],
  kPeriod = 14,
  smoothK = 3,
  smoothD = 3,
): { k: number[]; d: number[] } {
  const n = candles.length;
  if (n === 0) return { k: [], d: [] };
  const rawK = new Array<number>(n).fill(50);

  for (let i = 0; i < n; i++) {
    const start = Math.max(0, i - kPeriod + 1);
    let highest = -Infinity;
    let lowest = Infinity;
    for (let j = start; j <= i; j++) {
      if (candles[j].max > highest) highest = candles[j].max;
      if (candles[j].min < lowest) lowest = candles[j].min;
    }
    const span = highest - lowest;
    rawK[i] = span > 1e-12 ? ((candles[i].close - lowest) / span) * 100 : 50;
  }

  const k = computeSMASeries(rawK, smoothK);
  const d = computeSMASeries(k, smoothD);
  return { k, d };
}

/**
 * Standard MACD (12, 26, 9) using SMA-seeded EMAs.
 */
export function computeMACDSeries(
  closes: number[],
  fast = 12,
  slow = 26,
  signal = 9,
): {
  macdLine: number[];
  signalLine: number[];
  histogram: number[];
} {
  const n = closes.length;
  if (n === 0) return { macdLine: [], signalLine: [], histogram: [] };
  if (n < slow) {
    return {
      macdLine: new Array<number>(n).fill(0),
      signalLine: new Array<number>(n).fill(0),
      histogram: new Array<number>(n).fill(0),
    };
  }

  const emaFast = computeEMASeries(closes, fast);
  const emaSlow = computeEMASeries(closes, slow);
  const macdLine = new Array<number>(n).fill(0);
  for (let i = slow - 1; i < n; i++) {
    macdLine[i] = emaFast[i] - emaSlow[i];
  }

  const validMacd = macdLine.slice(slow - 1);
  const validSignal = computeEMASeries(validMacd, signal);
  const signalLine = new Array<number>(n).fill(0);
  const histogram = new Array<number>(n).fill(0);

  for (let i = slow - 1; i < n; i++) {
    signalLine[i] = validSignal[i - (slow - 1)];
    histogram[i] = macdLine[i] - signalLine[i];
  }

  return { macdLine, signalLine, histogram };
}

/**
 * Standard Wilder's ATR(14).
 */
export function computeATRSeries(candles: Candle[], period = 14): number[] {
  const n = candles.length;
  if (n === 0) return [];
  const tr = new Array<number>(n).fill(0);
  tr[0] = Math.max(0, candles[0].max - candles[0].min);
  for (let i = 1; i < n; i++) {
    const prevClose = candles[i - 1].close;
    tr[i] = Math.max(
      candles[i].max - candles[i].min,
      Math.abs(candles[i].max - prevClose),
      Math.abs(candles[i].min - prevClose),
    );
  }

  const atr = new Array<number>(n).fill(0);
  if (n <= period) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += tr[i];
      atr[i] = sum / (i + 1);
    }
    return atr;
  }

  let initialSum = 0;
  for (let i = 1; i <= period; i++) {
    initialSum += tr[i];
    atr[i] = initialSum / i;
  }
  let curAtr = initialSum / period;
  atr[period] = curAtr;

  for (let i = period + 1; i < n; i++) {
    curAtr = (curAtr * (period - 1) + tr[i]) / period;
    atr[i] = curAtr;
  }
  return atr;
}

/**
 * Standard Wilder's ADX(14), +DI(14), -DI(14).
 */
export function computeADXSeries(
  candles: Candle[],
  period = 14,
): {
  adx: number[];
  plusDi: number[];
  minusDi: number[];
} {
  const n = candles.length;
  const adx = new Array<number>(n).fill(0);
  const plusDi = new Array<number>(n).fill(0);
  const minusDi = new Array<number>(n).fill(0);

  if (n <= period * 2) {
    return { adx, plusDi, minusDi };
  }

  const tr = new Array<number>(n).fill(0);
  const plusDm = new Array<number>(n).fill(0);
  const minusDm = new Array<number>(n).fill(0);

  for (let i = 1; i < n; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    tr[i] = Math.max(
      cur.max - cur.min,
      Math.abs(cur.max - prev.close),
      Math.abs(cur.min - prev.close),
    );
    const upMove = cur.max - prev.max;
    const downMove = prev.min - cur.min;
    plusDm[i] = upMove > downMove && upMove > 0 ? upMove : 0;
    minusDm[i] = downMove > upMove && downMove > 0 ? downMove : 0;
  }

  let smoothTr = 0;
  let smoothPlusDm = 0;
  let smoothMinusDm = 0;
  for (let i = 1; i <= period; i++) {
    smoothTr += tr[i];
    smoothPlusDm += plusDm[i];
    smoothMinusDm += minusDm[i];
  }

  const dx = new Array<number>(n).fill(0);
  for (let i = period; i < n; i++) {
    if (i > period) {
      smoothTr = smoothTr - smoothTr / period + tr[i];
      smoothPlusDm = smoothPlusDm - smoothPlusDm / period + plusDm[i];
      smoothMinusDm = smoothMinusDm - smoothMinusDm / period + minusDm[i];
    }
    const pDi = smoothTr > 1e-12 ? (smoothPlusDm / smoothTr) * 100 : 0;
    const mDi = smoothTr > 1e-12 ? (smoothMinusDm / smoothTr) * 100 : 0;
    plusDi[i] = pDi;
    minusDi[i] = mDi;
    const diSum = pDi + mDi;
    dx[i] = diSum > 1e-12 ? (Math.abs(pDi - mDi) / diSum) * 100 : 0;
  }

  const adxStart = period * 2 - 1;
  let dxSum = 0;
  for (let i = period; i <= adxStart; i++) {
    dxSum += dx[i];
  }
  let curAdx = dxSum / period;
  adx[adxStart] = curAdx;

  for (let i = adxStart + 1; i < n; i++) {
    curAdx = (curAdx * (period - 1) + dx[i]) / period;
    adx[i] = curAdx;
  }

  return { adx, plusDi, minusDi };
}

/**
 * Standard Bollinger Bands (20, 2) using population standard deviation.
 */
export function computeBollingerSeries(
  closes: number[],
  period = 20,
  mult = 2,
): {
  upper: number[];
  middle: number[];
  lower: number[];
  bandwidthPercent: number[];
} {
  const n = closes.length;
  const upper = new Array<number>(n).fill(0);
  const middle = new Array<number>(n).fill(0);
  const lower = new Array<number>(n).fill(0);
  const bandwidthPercent = new Array<number>(n).fill(0);

  for (let i = 0; i < n; i++) {
    const start = Math.max(0, i - period + 1);
    const len = i - start + 1;
    let sum = 0;
    for (let j = start; j <= i; j++) sum += closes[j];
    const mean = sum / len;
    let varSum = 0;
    for (let j = start; j <= i; j++) {
      const diff = closes[j] - mean;
      varSum += diff * diff;
    }
    const std = Math.sqrt(varSum / len);
    const up = mean + mult * std;
    const lo = mean - mult * std;
    middle[i] = mean;
    upper[i] = up;
    lower[i] = lo;
    bandwidthPercent[i] = mean > 0 ? ((up - lo) / mean) * 100 : 0;
  }

  return { upper, middle, lower, bandwidthPercent };
}

function getTimeframeQualityNote(timeframeSeconds: number): string {
  if (timeframeSeconds < 60) {
    return `Resolução ultrarrápida (${timeframeSeconds}s): ruído microestrutural elevado; filtros restritivos ativos.`;
  }
  if (timeframeSeconds === 60) {
    return 'Timeframe M1: exige alinhamento estrito sem compressão nem picos anormais de ATR.';
  }
  if (timeframeSeconds === 300) {
    return 'Timeframe M5: resolução equilibrada para leitura de estrutura e tendência.';
  }
  return `Timeframe ${Math.round(timeframeSeconds / 60)}m: leitura estrutural em velas fechadas.`;
}

function checkResolutionAndOhlcQuality(
  closedCandles: Candle[],
  timeframeSeconds: number,
): { valid: boolean; reason: string | null } {
  if (closedCandles.length === 0) {
    return { valid: false, reason: 'Nenhuma vela fechada disponível.' };
  }

  const inspect = closedCandles.slice(-60);
  let largeGaps = 0;
  for (let i = 0; i < inspect.length; i++) {
    const c = inspect[i];
    if (
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.close) ||
      !Number.isFinite(c.max) ||
      !Number.isFinite(c.min) ||
      c.open <= 0 ||
      c.close <= 0 ||
      c.max < c.min
    ) {
      return { valid: false, reason: 'Dados OHLC inválidos ou incompletos nas velas fechadas.' };
    }
    if (i > 0) {
      const diff = c.from - inspect[i - 1].from;
      if (diff <= 0) {
        return { valid: false, reason: 'Ordem temporal inconsistente nas velas fechadas.' };
      }
      if (diff > timeframeSeconds * 3) {
        largeGaps += 1;
      }
    }
  }
  if (largeGaps > 5) {
    return {
      valid: false,
      reason: `Resolução de dados fragmentada (${largeGaps} lacunas temporais nas últimas 60 velas).`,
    };
  }
  return { valid: true, reason: null };
}

export function evaluateMultiIndicatorEngine(params: {
  closedCandles: Candle[];
  timeframeSeconds: number;
  dataFresh: boolean;
  priceAction?: PriceActionSnapshot;
  config?: Partial<MultiIndicatorConfig>;
}): MultiIndicatorSnapshot {
  const cfg: MultiIndicatorConfig = {
    ...DEFAULT_MULTI_INDICATOR_CONFIG,
    ...(params.config ?? {}),
  };

  const { closedCandles, timeframeSeconds, dataFresh, priceAction } = params;
  const closedCount = closedCandles.length;
  const closes = closedCandles.map((c) => c.close);

  const ema9Series = computeEMASeries(closes, 9);
  const ema21Series = computeEMASeries(closes, 21);
  const ema50Series = computeEMASeries(closes, 50);
  const rsiSeries = computeRSISeries(closes, 14);
  const stoch = computeStochasticSeries(closedCandles, 14, 3, 3);
  const macd = computeMACDSeries(closes, 12, 26, 9);
  const adxData = computeADXSeries(closedCandles, 14);
  const bb = computeBollingerSeries(closes, 20, 2);
  const atrSeries = computeATRSeries(closedCandles, 14);

  const idx = Math.max(0, closedCount - 1);
  const prevIdx = Math.max(0, idx - 1);
  const slopeIdx = Math.max(0, idx - 3);
  const lastCandle = closedCandles[idx];

  const ema9 = ema9Series[idx] ?? 0;
  const ema21 = ema21Series[idx] ?? 0;
  const ema50 = ema50Series[idx] ?? 0;
  const ema9Slope = ema9 - (ema9Series[slopeIdx] ?? ema9);
  const ema21Slope = ema21 - (ema21Series[slopeIdx] ?? ema21);
  const ema50Slope = ema50 - (ema50Series[slopeIdx] ?? ema50);

  const rsi14 = rsiSeries[idx] ?? 50;
  const stochK = stoch.k[idx] ?? 50;
  const stochD = stoch.d[idx] ?? 50;

  const macdLine = macd.macdLine[idx] ?? 0;
  const macdSignal = macd.signalLine[idx] ?? 0;
  const macdHistogram = macd.histogram[idx] ?? 0;
  const macdPrevHistogram = macd.histogram[prevIdx] ?? 0;

  const adx14 = adxData.adx[idx] ?? 0;
  const plusDi14 = adxData.plusDi[idx] ?? 0;
  const minusDi14 = adxData.minusDi[idx] ?? 0;

  const bbUpper = bb.upper[idx] ?? 0;
  const bbMiddle = bb.middle[idx] ?? 0;
  const bbLower = bb.lower[idx] ?? 0;
  const bbBandwidthPercent = bb.bandwidthPercent[idx] ?? 0;
  const recentBbSlice = bb.bandwidthPercent.slice(Math.max(0, idx - 29), idx + 1);
  const bbAvgBandwidthPercent =
    recentBbSlice.length > 0
      ? recentBbSlice.reduce((a, b) => a + b, 0) / recentBbSlice.length
      : bbBandwidthPercent;
  const bbWidthRatio =
    bbAvgBandwidthPercent > 1e-9 ? bbBandwidthPercent / bbAvgBandwidthPercent : 1;
  const bbCompressed =
    bbWidthRatio < cfg.bbSqueezeRatioThreshold || bbBandwidthPercent < 0.015;

  const atr14 = atrSeries[idx] ?? 0;
  const recentAtrSlice = atrSeries.slice(Math.max(0, idx - 24), idx);
  const atrRecentAvg =
    recentAtrSlice.length > 0
      ? recentAtrSlice.reduce((a, b) => a + b, 0) / recentAtrSlice.length
      : atr14;
  const atrRatio = atrRecentAvg > 1e-12 ? atr14 / atrRecentAvg : 1;
  const lastRange = lastCandle ? Math.max(0, lastCandle.max - lastCandle.min) : 0;
  const atrAbnormal =
    atrRatio > cfg.atrAbnormalMultiplier ||
    (atr14 > 0 && lastRange > atr14 * 2.55);

  const resCheck = checkResolutionAndOhlcQuality(closedCandles, timeframeSeconds);
  const dataSufficientForFullAnalysis = closedCount >= cfg.minRequiredClosedCandles;
  const timeframeQualityNote = getTimeframeQualityNote(timeframeSeconds);

  const adxClassification: MultiIndicatorSnapshot['strength']['classification'] =
    adx14 < cfg.adxWeakMax
      ? 'FRACA'
      : adx14 <= cfg.adxStrongMin
        ? 'INTERMEDIA'
        : 'FORTE';

  // 1. FAMÍLIA TENDÊNCIA (EMA 9, EMA 21, EMA 50)
  let trendVote: IndicatorFamilyVote = 'NEUTRAL';
  if (lastCandle && ema9 > ema21 && ema21 > ema50 && lastCandle.close > ema9 && ema21Slope > 0) {
    trendVote = 'BULLISH';
  } else if (lastCandle && ema9 < ema21 && ema21 < ema50 && lastCandle.close < ema9 && ema21Slope < 0) {
    trendVote = 'BEARISH';
  }

  // 2. FAMÍLIA MOMENTO (RSI 14 + Estocástico 14,3,3 — um único voto consolidado)
  let momentumVote: IndicatorFamilyVote = 'NEUTRAL';
  const rsiBullHealthy = rsi14 >= 48 && rsi14 <= 74;
  const rsiBearHealthy = rsi14 >= 26 && rsi14 <= 52;
  const stochBull = stochK >= stochD - 1.5 && stochK >= 20 && stochK <= 85;
  const stochBear = stochK <= stochD + 1.5 && stochK >= 15 && stochK <= 80;
  if (rsiBullHealthy && stochBull) {
    momentumVote = 'BULLISH';
  } else if (rsiBearHealthy && stochBear) {
    momentumVote = 'BEARISH';
  }

  // 3. FAMÍLIA IMPULSO (MACD 12,26,9)
  let impulseVote: IndicatorFamilyVote = 'NEUTRAL';
  if (macdLine > macdSignal && macdHistogram > 0 && macdHistogram >= macdPrevHistogram * 0.85) {
    impulseVote = 'BULLISH';
  } else if (macdLine < macdSignal && macdHistogram < 0 && macdHistogram <= macdPrevHistogram * 0.85) {
    impulseVote = 'BEARISH';
  }

  // 4. FAMÍLIA FORÇA (ADX 14 + +DI/-DI)
  let strengthVote: IndicatorFamilyVote = 'NEUTRAL';
  if (adx14 >= cfg.adxWeakMax) {
    if (plusDi14 > minusDi14 + 1.5) strengthVote = 'BULLISH';
    else if (minusDi14 > plusDi14 + 1.5) strengthVote = 'BEARISH';
  }

  // 5. FAMÍLIA VOLATILIDADE (Bollinger 20,2 + ATR 14)
  let volatilityVote: IndicatorFamilyVote = 'NEUTRAL';
  const volatilityAcceptable = !atrAbnormal && !(adx14 < cfg.adxWeakMax && bbCompressed) && bbBandwidthPercent >= 0.012;
  if (volatilityAcceptable && !bbCompressed && lastCandle) {
    if (lastCandle.close > bbMiddle && lastCandle.close < bbUpper) {
      volatilityVote = 'BULLISH';
    } else if (lastCandle.close < bbMiddle && lastCandle.close > bbLower) {
      volatilityVote = 'BEARISH';
    }
  }

  // Regime de Mercado
  let regime: MarketRegimeType = 'MERCADO INDEFINIDO';
  if (!dataSufficientForFullAnalysis || !resCheck.valid) {
    regime = 'MERCADO INDEFINIDO';
  } else if (atrAbnormal) {
    regime = 'VOLATILIDADE ANORMAL';
  } else if (adx14 < cfg.adxWeakMax && (bbCompressed || trendVote === 'NEUTRAL')) {
    regime = 'MERCADO LATERAL';
  } else if (adx14 >= cfg.adxWeakMax && trendVote === 'BULLISH' && plusDi14 > minusDi14) {
    regime = 'TENDÊNCIA DE ALTA';
  } else if (adx14 >= cfg.adxWeakMax && trendVote === 'BEARISH' && minusDi14 > plusDi14) {
    regime = 'TENDÊNCIA DE BAIXA';
  } else if (adx14 < cfg.adxWeakMax) {
    regime = 'MERCADO LATERAL';
  }

  // Contagem de votos por famílias independentes (máx 5 famílias; cada família conta no máximo 1 voto)
  const familyVotes: IndicatorFamilyVote[] = [
    trendVote,
    momentumVote,
    impulseVote,
    strengthVote,
    volatilityVote,
  ];
  const bullishFamiliesCount = familyVotes.filter((v) => v === 'BULLISH').length;
  const bearishFamiliesCount = familyVotes.filter((v) => v === 'BEARISH').length;
  const neutralFamiliesCount = familyVotes.filter((v) => v === 'NEUTRAL').length;

  // Bloqueios obrigatórios de proteção contra sinais falsos (Seção 4 e 7)
  const falseSignalBlockers: string[] = [];
  if (!dataFresh) {
    falseSignalBlockers.push('Dados de mercado desatualizados.');
  }
  if (!resCheck.valid && resCheck.reason) {
    falseSignalBlockers.push(resCheck.reason);
  }
  if (!dataSufficientForFullAnalysis) {
    falseSignalBlockers.push(
      `Histórico insuficiente para estabilizar EMA 50 e ADX 14 (${closedCount}/${cfg.minRequiredClosedCandles} velas fechadas).`,
    );
  }
  if (atrAbnormal) {
    falseSignalBlockers.push(
      `ATR anormalmente elevado (${atrRatio.toFixed(2)}x média recente > ${cfg.atrAbnormalMultiplier.toFixed(1)}x) — novas entradas bloqueadas.`,
    );
  }
  if (adx14 < cfg.adxWeakMax && bbCompressed) {
    falseSignalBlockers.push(
      `ADX abaixo de ${cfg.adxWeakMax} (${adx14.toFixed(1)}) com Bandas de Bollinger comprimidas (${(bbWidthRatio * 100).toFixed(0)}% da média) — mercado lateral bloqueado.`,
    );
  } else if (regime === 'MERCADO LATERAL' || regime === 'MERCADO INDEFINIDO') {
    falseSignalBlockers.push(`Regime de mercado ${regime} sem direção estrutural suficiente.`);
  }

  // Verificar excesso de pavios e proximidade de extremos recentes
  if (lastCandle && atr14 > 0) {
    const span = Math.max(1e-12, lastCandle.max - lastCandle.min);
    const upperWickPct = ((lastCandle.max - Math.max(lastCandle.open, lastCandle.close)) / span) * 100;
    const lowerWickPct = ((Math.min(lastCandle.open, lastCandle.close) - lastCandle.min) / span) * 100;

    const recent30 = closedCandles.slice(-30, -1);
    const recentHigh = recent30.length > 0 ? Math.max(...recent30.map((c) => c.max)) : lastCandle.max;
    const recentLow = recent30.length > 0 ? Math.min(...recent30.map((c) => c.min)) : lastCandle.min;

    if (bullishFamiliesCount > bearishFamiliesCount) {
      if (upperWickPct >= 48) {
        falseSignalBlockers.push(`Pavio superior excessivo (${upperWickPct.toFixed(0)}%) rejeitando continuação de alta.`);
      }
      if (recentHigh > lastCandle.close && recentHigh - lastCandle.close < atr14 * 0.5) {
        falseSignalBlockers.push('Proximidade imediata de topo/resistência recente (<0.50x ATR) — risco de rejeição.');
      }
      const resistanceZones = priceAction?.keyZones.filter((z) => z.kind === 'RESISTANCE' || z.kind === 'SUPPLY') ?? [];
      const hasBrokenResistance = resistanceZones.some(
        (z) => (z.confirmedBreakoutsCount ?? 0) > 0 && lastCandle.close > z.high,
      );
      const hasUnbrokenResistanceOverhead = resistanceZones.some(
        (z) => z.low >= lastCandle.close - atr14 * 0.15 && z.low - lastCandle.close < atr14 * 0.8 && lastCandle.close <= z.high,
      );
      if (
        priceAction &&
        ((priceAction.marketState === 'REVERSÃO PROVÁVEL' && priceAction.chochDirection !== 'ALTA' && !hasBrokenResistance) ||
          (priceAction.premiumDiscountZone === 'PREMIUM' &&
            priceAction.rangePositionPercent >= 84 &&
            (priceAction.marketState !== 'TENDÊNCIA DE ALTA' || hasUnbrokenResistanceOverhead || rsi14 >= 68)))
      ) {
        falseSignalBlockers.push('CALL bloqueado em topo PREMIUM / contexto de REVERSÃO PROVÁVEL.');
      }
    } else if (bearishFamiliesCount > bullishFamiliesCount) {
      if (lowerWickPct >= 48) {
        falseSignalBlockers.push(`Pavio inferior excessivo (${lowerWickPct.toFixed(0)}%) rejeitando continuação de baixa.`);
      }
      if (lastCandle.close > recentLow && lastCandle.close - recentLow < atr14 * 0.5) {
        falseSignalBlockers.push('Proximidade imediata de fundo/suporte recente (<0.50x ATR) — risco de repique.');
      }
      const supportZones = priceAction?.keyZones.filter((z) => z.kind === 'SUPPORT' || z.kind === 'DEMAND') ?? [];
      const hasBrokenSupport = supportZones.some(
        (z) => (z.confirmedBreakoutsCount ?? 0) > 0 && lastCandle.close < z.low,
      );
      const hasUnbrokenSupportBelow = supportZones.some(
        (z) => z.high <= lastCandle.close + atr14 * 0.15 && lastCandle.close - z.high < atr14 * 0.8 && lastCandle.close >= z.low,
      );
      if (
        priceAction &&
        ((priceAction.marketState === 'REVERSÃO PROVÁVEL' && priceAction.chochDirection !== 'BAIXA' && !hasBrokenSupport) ||
          (priceAction.premiumDiscountZone === 'DISCOUNT' &&
            priceAction.rangePositionPercent <= 16 &&
            (priceAction.marketState !== 'TENDÊNCIA DE BAIXA' || hasUnbrokenSupportBelow || rsi14 <= 32)))
      ) {
        falseSignalBlockers.push('PUT bloqueado em fundo DISCOUNT / contexto de REVERSÃO PROVÁVEL.');
      }
    }
  }

  if (priceAction?.fakeoutDetected) {
    falseSignalBlockers.push('Falso rompimento detetado na estrutura recente de velas fechadas.');
  }

  // Motor de Confluência (Seção 3)
  let decision: 'CALL' | 'PUT' | 'HOLD' = 'HOLD';
  let agreedFamiliesCount = 0;

  const callCriteriaMet =
    trendVote === 'BULLISH' &&
    strengthVote === 'BULLISH' &&
    (impulseVote === 'BULLISH' || momentumVote === 'BULLISH') &&
    rsi14 <= 70 &&
    bearishFamiliesCount === 0 &&
    volatilityAcceptable &&
    bullishFamiliesCount >= cfg.minIndependentFamilies;

  const putCriteriaMet =
    trendVote === 'BEARISH' &&
    strengthVote === 'BEARISH' &&
    (impulseVote === 'BEARISH' || momentumVote === 'BEARISH') &&
    rsi14 >= 30 &&
    bullishFamiliesCount === 0 &&
    volatilityAcceptable &&
    bearishFamiliesCount >= cfg.minIndependentFamilies;

  if (falseSignalBlockers.length === 0) {
    if (callCriteriaMet) {
      decision = 'CALL';
      agreedFamiliesCount = bullishFamiliesCount;
    } else if (putCriteriaMet) {
      decision = 'PUT';
      agreedFamiliesCount = bearishFamiliesCount;
    }
  }

  if (decision === 'HOLD' && falseSignalBlockers.length === 0) {
    if (bullishFamiliesCount > 0 && bearishFamiliesCount > 0) {
      falseSignalBlockers.push(
        `Famílias contraditórias (${bullishFamiliesCount} BULLISH vs ${bearishFamiliesCount} BEARISH) — devolvido HOLD.`,
      );
    } else {
      falseSignalBlockers.push(
        `Confluência insuficiente (${Math.max(bullishFamiliesCount, bearishFamiliesCount)}/${cfg.minIndependentFamilies} famílias independentes alinhadas).`,
      );
    }
  }

  const approved = decision !== 'HOLD' && falseSignalBlockers.length === 0;
  const reason = approved
    ? `Confluência Multi-Indicadores aprovada (${decision}): ${agreedFamiliesCount}/5 famílias alinhadas · Regime ${regime} · ADX ${adx14.toFixed(1)}.`
    : falseSignalBlockers[0] || `Regime ${regime} sem concordância mínima de famílias independentes.`;

  return {
    config: cfg,
    closedCandlesCount: closedCount,
    requiredCandlesCount: cfg.minRequiredClosedCandles,
    dataSufficientForFullAnalysis,
    resolutionValid: resCheck.valid,
    timeframeQualityNote,
    regime,
    trend: {
      ema9,
      ema21,
      ema50,
      ema9Slope,
      ema21Slope,
      ema50Slope,
      vote: trendVote,
      detail: `EMA9 ${ema9.toFixed(5)} / EMA21 ${ema21.toFixed(5)} / EMA50 ${ema50.toFixed(5)} (${trendVote})`,
    },
    momentum: {
      rsi14,
      stochK,
      stochD,
      vote: momentumVote,
      detail: `RSI ${rsi14.toFixed(1)} · Estocástico ${stochK.toFixed(1)}/${stochD.toFixed(1)} (${momentumVote})`,
    },
    impulse: {
      macdLine,
      macdSignal,
      macdHistogram,
      macdPrevHistogram,
      vote: impulseVote,
      detail: `MACD Hist ${macdHistogram >= 0 ? '+' : ''}${macdHistogram.toFixed(6)} (${impulseVote})`,
    },
    strength: {
      adx14,
      plusDi14,
      minusDi14,
      classification: adxClassification,
      vote: strengthVote,
      detail: `ADX ${adx14.toFixed(1)} [${adxClassification}] · +DI ${plusDi14.toFixed(1)} / -DI ${minusDi14.toFixed(1)} (${strengthVote})`,
    },
    volatility: {
      bbUpper,
      bbMiddle,
      bbLower,
      bbBandwidthPercent,
      bbAvgBandwidthPercent,
      bbWidthRatio,
      bbCompressed,
      atr14,
      atrRecentAvg,
      atrRatio,
      atrAbnormal,
      acceptable: volatilityAcceptable,
      vote: volatilityVote,
      detail: `BB Largura ${bbBandwidthPercent.toFixed(3)}% (${(bbWidthRatio * 100).toFixed(0)}% média) · ATR Ratio ${atrRatio.toFixed(2)}x`,
    },
    bullishFamiliesCount,
    bearishFamiliesCount,
    neutralFamiliesCount,
    agreedFamiliesCount,
    falseSignalBlockers,
    decision,
    approved,
    reason,
  };
}
