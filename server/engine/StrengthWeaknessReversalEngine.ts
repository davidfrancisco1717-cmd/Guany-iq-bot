import type {
  Candle,
  DoublePositionDetailSnapshot,
  StrengthWeaknessReversalSnapshot,
  SwrBreakoutClass,
  SwrCandleStrengthClass,
  SwrCandleStrengthMetrics,
  SwrDoublePositionContext,
  SwrMovementClass,
  SwrPivotPoint,
  SwrSidePressureAssessment,
  SwrStructureLevel,
  SwrStructureTrend,
  SwrTerminalMessage,
  SwrWindowState,
} from '../../shared/types.ts';

interface PendingSwrCandidate {
  direction: 'CALL' | 'PUT';
  kind: 'CONTINUAÇÃO' | 'REVERSÃO';
  triggerCandleTime: number;
  brokenLevel: number;
  barsElapsed: number;
  lastSeenCandleTime: number;
}

/**
 * Armazena a janela de confirmação causal (até 2 velas fechadas seguintes)
 * por chave `${market}:${asset}:${timeframeSeconds}`.
 */
export class StrengthWeaknessWindowStore {
  private readonly windows = new Map<string, PendingSwrCandidate>();
  private readonly maxBars: number;

  constructor(maxBars = 2) {
    this.maxBars = Math.max(1, Math.min(3, maxBars));
  }

  getMaxBars(): number {
    return this.maxBars;
  }

  get(key: string): PendingSwrCandidate | undefined {
    return this.windows.get(key);
  }

  set(key: string, candidate: PendingSwrCandidate): void {
    this.windows.set(key, candidate);
  }

  clear(key: string): void {
    this.windows.delete(key);
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function calcAtrInternal(candles: Candle[], period = 14): number {
  if (candles.length < 2) return 0;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prevClose = candles[i - 1].close;
    trs.push(
      Math.max(
        cur.max - cur.min,
        Math.abs(cur.max - prevClose),
        Math.abs(cur.min - prevClose),
      ),
    );
  }
  const slice = trs.slice(-period);
  return slice.reduce((acc, v) => acc + v, 0) / Math.max(1, slice.length);
}

/**
 * DETECTOR CAUSAL DE PIVÔS CONFIRMADOS (Zero Future Lookahead)
 * Um pivô na barra `idx` só é considerado confirmado quando `idx + lookback <= candles.length - 1`.
 */
function detectConfirmedPivots(candles: Candle[], lookback = 2): {
  pivots: SwrPivotPoint[];
  highs: SwrPivotPoint[];
  lows: SwrPivotPoint[];
} {
  const maxIdx = candles.length - 1;
  const rawHighs: Array<{ index: number; time: number; price: number; confirmedAtIndex: number }> = [];
  const rawLows: Array<{ index: number; time: number; price: number; confirmedAtIndex: number }> = [];

  for (let i = lookback; i <= maxIdx - lookback; i++) {
    const c = candles[i];
    let isHigh = true;
    let isLow = true;

    for (let k = 1; k <= lookback; k++) {
      if (candles[i - k].max >= c.max || candles[i + k].max > c.max) {
        isHigh = false;
      }
      if (candles[i - k].min <= c.min || candles[i + k].min < c.min) {
        isLow = false;
      }
      if (!isHigh && !isLow) break;
    }

    if (isHigh) {
      rawHighs.push({
        index: i,
        time: c.from,
        price: c.max,
        confirmedAtIndex: i + lookback,
      });
    }
    if (isLow) {
      rawLows.push({
        index: i,
        time: c.from,
        price: c.min,
        confirmedAtIndex: i + lookback,
      });
    }
  }

  const highs: SwrPivotPoint[] = rawHighs.map((h, idx) => {
    const prev = idx > 0 ? rawHighs[idx - 1] : null;
    const label: SwrPivotPoint['label'] = !prev
      ? 'BASE'
      : h.price > prev.price
        ? 'HH'
        : 'LH';
    return { ...h, type: 'HIGH', label };
  });

  const lows: SwrPivotPoint[] = rawLows.map((l, idx) => {
    const prev = idx > 0 ? rawLows[idx - 1] : null;
    const label: SwrPivotPoint['label'] = !prev
      ? 'BASE'
      : l.price > prev.price
        ? 'HL'
        : 'LL';
    return { ...l, type: 'LOW', label };
  });

  const pivots = [...highs, ...lows].sort((a, b) => a.index - b.index);
  return { pivots, highs, lows };
}

function buildStructureLevels(params: {
  candles: Candle[];
  highs: SwrPivotPoint[];
  lows: SwrPivotPoint[];
  atr: number;
}): {
  levels: SwrStructureLevel[];
  activeSupport: number;
  activeResistance: number;
} {
  const { candles, highs, lows, atr } = params;
  const recent = candles.slice(-60);
  const lastClose = recent[recent.length - 1]?.close ?? 0;
  const zoneRadius = Math.max(atr * 0.35, lastClose * 0.00018);

  const clusters: SwrStructureLevel[] = [];

  const upsertLevel = (
    kind: SwrStructureLevel['kind'],
    price: number,
    time: number,
  ) => {
    const existing = clusters.find(
      (c) => Math.abs(c.price - price) <= zoneRadius * 1.35 && c.kind === kind,
    );
    if (existing) {
      const total = existing.touches + 1;
      existing.price = (existing.price * existing.touches + price) / total;
      existing.lower = existing.price - zoneRadius;
      existing.upper = existing.price + zoneRadius;
      existing.touches = total;
      existing.lastTouchedTime = Math.max(existing.lastTouchedTime, time);
    } else {
      clusters.push({
        kind,
        price,
        lower: price - zoneRadius,
        upper: price + zoneRadius,
        touches: 1,
        rejections: 0,
        brokenCount: 0,
        lastTouchedTime: time,
      });
    }
  };

  for (const h of highs.slice(-6)) {
    upsertLevel('RESISTANCE', h.price, h.time);
  }
  for (const l of lows.slice(-6)) {
    upsertLevel('SUPPORT', l.price, l.time);
  }

  // Enrich with touches, wick rejections, and confirmed breaks across recent closed candles
  for (const lvl of clusters) {
    for (let i = 1; i < recent.length; i++) {
      const c = recent[i];
      const prev = recent[i - 1];
      if (lvl.kind === 'RESISTANCE') {
        if (c.max >= lvl.lower && c.close <= lvl.upper) {
          const range = Math.max(1e-9, c.max - c.min);
          const upperWick = c.max - Math.max(c.open, c.close);
          if (c.max > lvl.price && c.close <= lvl.price) {
            lvl.rejections += 1;
          } else if (upperWick / range >= 0.35 && c.max >= lvl.lower) {
            lvl.rejections += 1;
          }
        }
        if (prev.close <= lvl.price && c.close > lvl.upper) {
          lvl.brokenCount += 1;
        }
      } else if (lvl.kind === 'SUPPORT') {
        if (c.min <= lvl.upper && c.close >= lvl.lower) {
          const range = Math.max(1e-9, c.max - c.min);
          const lowerWick = Math.min(c.open, c.close) - c.min;
          if (c.min < lvl.price && c.close >= lvl.price) {
            lvl.rejections += 1;
          } else if (lowerWick / range >= 0.35 && c.min <= lvl.upper) {
            lvl.rejections += 1;
          }
        }
        if (prev.close >= lvl.price && c.close < lvl.lower) {
          lvl.brokenCount += 1;
        }
      }
    }
  }

  // Fallback S&R bounds from recent range prior to the last 2 bars if confirmed pivots are sparse
  const lookbackBounds = recent.length > 4 ? recent.slice(-24, -2) : recent.slice(-24, -1);
  const fallbackRes =
    lookbackBounds.length > 0
      ? Math.max(...lookbackBounds.map((c) => c.max))
      : recent[recent.length - 1]?.max ?? lastClose;
  const fallbackSup =
    lookbackBounds.length > 0
      ? Math.min(...lookbackBounds.map((c) => c.min))
      : recent[recent.length - 1]?.min ?? lastClose;

  const resCandidates = clusters
    .filter((l) => l.kind === 'RESISTANCE')
    .sort((a, b) => b.lastTouchedTime - a.lastTouchedTime);
  const supCandidates = clusters
    .filter((l) => l.kind === 'SUPPORT')
    .sort((a, b) => b.lastTouchedTime - a.lastTouchedTime);

  const refClose =
    recent.length >= 2 ? recent[recent.length - 2].close : lastClose;
  const aboveRes = resCandidates.filter((l) => l.price >= refClose - zoneRadius * 0.5);
  const belowSup = supCandidates.filter((l) => l.price <= refClose + zoneRadius * 0.5);

  const activeResistance =
    aboveRes.sort((a, b) => a.price - b.price)[0]?.price ??
    highs[highs.length - 1]?.price ??
    fallbackRes;
  const activeSupport =
    belowSup.sort((a, b) => b.price - a.price)[0]?.price ??
    lows[lows.length - 1]?.price ??
    fallbackSup;

  // Add explicit breakout & rejection summary zones for inspection
  const sortedLevels = [...clusters].sort((a, b) => b.lastTouchedTime - a.lastTouchedTime).slice(0, 8);
  return {
    levels: sortedLevels,
    activeSupport: Math.min(activeSupport, activeResistance),
    activeResistance: Math.max(activeSupport, activeResistance),
  };
}

function classifyMarketStructure(params: {
  candles: Candle[];
  highs: SwrPivotPoint[];
  lows: SwrPivotPoint[];
  activeSupport: number;
  activeResistance: number;
  atr: number;
}): {
  structure: SwrStructureTrend;
  structureBias: 'ALTA' | 'BAIXA' | 'NEUTRO';
  priorTrendBroken: boolean;
  trendWeakening: boolean;
  reason: string;
} {
  const { candles, highs, lows, activeSupport, activeResistance, atr } = params;
  const lastClose = candles[candles.length - 1]?.close ?? 0;
  const lastHigh = highs[highs.length - 1] ?? null;
  const prevHigh = highs[highs.length - 2] ?? null;
  const lastLow = lows[lows.length - 1] ?? null;
  const prevLow = lows[lows.length - 2] ?? null;

  const rangeSpan = Math.max(1e-9, activeResistance - activeSupport);
  const compressedRange = atr > 0 && rangeSpan <= atr * 3.4;

  const isUptrendSequence =
    lastHigh?.label === 'HH' && (lastLow?.label === 'HL' || (lastLow && prevLow && lastLow.price > prevLow.price));
  const isDowntrendSequence =
    lastLow?.label === 'LL' && (lastHigh?.label === 'LH' || (lastHigh && prevHigh && lastHigh.price < prevHigh.price));

  const brokeLastLowByClose = Boolean(lastLow && lastClose < lastLow.price - atr * 0.08);
  const brokeLastHighByClose = Boolean(lastHigh && lastClose > lastHigh.price + atr * 0.08);

  if (isUptrendSequence && brokeLastLowByClose) {
    return {
      structure: 'TRANSIÇÃO DE TENDÊNCIA',
      structureBias: 'NEUTRO',
      priorTrendBroken: true,
      trendWeakening: true,
      reason: 'Sequência HH/HL anterior sofreu perda do último fundo confirmado (transição).',
    };
  }

  if (isDowntrendSequence && brokeLastHighByClose) {
    return {
      structure: 'TRANSIÇÃO DE TENDÊNCIA',
      structureBias: 'NEUTRO',
      priorTrendBroken: true,
      trendWeakening: true,
      reason: 'Sequência LH/LL anterior rompeu o último topo confirmado (transição).',
    };
  }

  if (lastHigh?.label === 'LH' && lastLow?.label === 'HL') {
    return {
      structure: 'CONSOLIDAÇÃO',
      structureBias: 'NEUTRO',
      priorTrendBroken: false,
      trendWeakening: false,
      reason: 'Alternância de topo descendente (LH) com fundo ascendente (HL) — consolidação.',
    };
  }

  if (isUptrendSequence || (lastHigh?.label === 'HH' && lastClose > activeSupport)) {
    const weakening = Boolean(lastHigh && prevHigh && lastHigh.price <= prevHigh.price * 1.0001);
    return {
      structure: 'TENDÊNCIA DE ALTA',
      structureBias: 'ALTA',
      priorTrendBroken: false,
      trendWeakening: weakening,
      reason: 'Topos e fundos ascendentes confirmados (HH/HL) com suporte preservado.',
    };
  }

  if (isDowntrendSequence || (lastLow?.label === 'LL' && lastClose < activeResistance)) {
    const weakening = Boolean(lastLow && prevLow && lastLow.price >= prevLow.price * 0.9999);
    return {
      structure: 'TENDÊNCIA DE BAIXA',
      structureBias: 'BAIXA',
      priorTrendBroken: false,
      trendWeakening: weakening,
      reason: 'Topos e fundos descendentes confirmados (LH/LL) com resistência preservada.',
    };
  }

  if (compressedRange) {
    return {
      structure: 'CONSOLIDAÇÃO',
      structureBias: 'NEUTRO',
      priorTrendBroken: false,
      trendWeakening: false,
      reason: 'Preço comprimido entre suporte e resistência recentes sem expansão estrutural.',
    };
  }

  // Fallback check via recent half-window swing slope (strictly closed candles)
  const slice = candles.slice(-24);
  if (slice.length >= 12) {
    const half = Math.floor(slice.length / 2);
    const firstMid = slice.slice(0, half).reduce((a, c) => a + c.close, 0) / half;
    const secondMid = slice.slice(half).reduce((a, c) => a + c.close, 0) / (slice.length - half);
    if (secondMid - firstMid > atr * 0.9 && lastClose > firstMid) {
      return {
        structure: 'TENDÊNCIA DE ALTA',
        structureBias: 'ALTA',
        priorTrendBroken: false,
        trendWeakening: false,
        reason: 'Deslocamento estrutural ascendente sustentado em velas fechadas.',
      };
    }
    if (firstMid - secondMid > atr * 0.9 && lastClose < firstMid) {
      return {
        structure: 'TENDÊNCIA DE BAIXA',
        structureBias: 'BAIXA',
        priorTrendBroken: false,
        trendWeakening: false,
        reason: 'Deslocamento estrutural descendente sustentado em velas fechadas.',
      };
    }
  }

  return {
    structure: 'CONSOLIDAÇÃO',
    structureBias: 'NEUTRO',
    priorTrendBroken: false,
    trendWeakening: false,
    reason: 'Estrutura mista sem predominância direcional clara.',
  };
}

function evaluateStrongCandle(params: {
  candles: Candle[];
  activeSupport: number;
  activeResistance: number;
  pivots: SwrPivotPoint[];
  atr: number;
}): SwrCandleStrengthMetrics {
  const { candles, activeSupport, activeResistance, pivots, atr } = params;
  const last = candles[candles.length - 1];
  const prev1 = candles[candles.length - 2];
  const prev2 = candles[candles.length - 3];

  const totalRange = Math.max(1e-9, last.max - last.min);
  const bodySize = Math.abs(last.close - last.open);
  const bodyRatio = bodySize / totalRange;
  const upperWick = Math.max(0, last.max - Math.max(last.open, last.close));
  const lowerWick = Math.max(0, Math.min(last.open, last.close) - last.min);
  const upperWickRatio = upperWick / totalRange;
  const lowerWickRatio = lowerWick / totalRange;
  const closePositionRatio = (last.close - last.min) / totalRange;
  const safeAtr = Math.max(atr, totalRange * 0.5, 1e-9);
  const atrRatio = totalRange / safeAtr;

  // Volume check: use ONLY when reliable (> 0 in >= 60% of recent 20 bars)
  const volSlice = candles.slice(-21, -1);
  const validVols = volSlice.filter((c) => typeof c.volume === 'number' && c.volume > 0);
  const volumeReliable =
    volSlice.length >= 10 &&
    validVols.length >= Math.ceil(volSlice.length * 0.6) &&
    typeof last.volume === 'number' &&
    last.volume > 0;
  const avgVol = volumeReliable
    ? validVols.reduce((acc, c) => acc + c.volume, 0) / validVols.length
    : 0;
  const volumeRatio = volumeReliable && avgVol > 0 ? Number((last.volume / avgVol).toFixed(2)) : null;

  const isBull = last.close > last.open;
  const isBear = last.close < last.open;

  // Count how many confirmed structural levels / pivots were crossed & closed beyond on this candle
  const recentHighLevels = Array.from(
    new Set([activeResistance, ...pivots.filter((p) => p.type === 'HIGH').slice(-3).map((p) => p.price)]),
  );
  const recentLowLevels = Array.from(
    new Set([activeSupport, ...pivots.filter((p) => p.type === 'LOW').slice(-3).map((p) => p.price)]),
  );

  const clearance = safeAtr * 0.08;
  let brokenBullCount = 0;
  let brokenBearCount = 0;
  for (const lvl of recentHighLevels) {
    if (prev1.close <= lvl + clearance && last.close > lvl + clearance) {
      brokenBullCount += 1;
    }
  }
  for (const lvl of recentLowLevels) {
    if (prev1.close >= lvl - clearance && last.close < lvl - clearance) {
      brokenBearCount += 1;
    }
  }

  const brokenStructuresCount = isBull ? brokenBullCount : isBear ? brokenBearCount : 0;

  // Breakout distance beyond active S&R in ATR multiples
  let breakoutDistanceAtr = 0;
  if (last.close > activeResistance) {
    breakoutDistanceAtr = (last.close - activeResistance) / safeAtr;
  } else if (last.close < activeSupport) {
    breakoutDistanceAtr = (activeSupport - last.close) / safeAtr;
  }

  // Wick-only pierce: pierced S/R by a meaningful rejection wick and closed back inside
  const piercedResWickOnly =
    upperWickRatio >= 0.2 &&
    last.max > activeResistance + safeAtr * 0.05 &&
    last.close <= activeResistance + safeAtr * 0.04;
  const piercedSupWickOnly =
    lowerWickRatio >= 0.2 &&
    last.min < activeSupport - safeAtr * 0.05 &&
    last.close >= activeSupport - safeAtr * 0.04;
  const isWickOnlyPierce = piercedResWickOnly || piercedSupWickOnly;

  const closedBeyondStructure =
    !isWickOnlyPierce &&
    ((isBull && last.close > activeResistance + clearance) ||
      (isBear && last.close < activeSupport - clearance) ||
      brokenStructuresCount > 0);

  // Follow-through continuity: current candle extends direction of prior impulse OR breaks level cleanly
  const followThroughConfirmed = isBull
    ? (prev1.close > prev1.open && last.close > prev1.close && last.close > prev1.max - (prev1.max - prev1.min) * 0.15) ||
      (prev2 && prev1.close > prev2.close && last.close > prev1.close && bodyRatio >= 0.55)
    : isBear
      ? (prev1.close < prev1.open && last.close < prev1.close && last.close < prev1.min + (prev1.max - prev1.min) * 0.15) ||
        (prev2 && prev1.close < prev2.close && last.close < prev1.close && bodyRatio >= 0.55)
      : false;

  // Never classify solely by color: require body quality, closing dominance, wick discipline, and structural / ATR confirmation
  const volBoost = volumeReliable && volumeRatio !== null && volumeRatio >= 1.15 ? 8 : 0;
  const anomalousExhaustion = atrRatio > 3.2 && (upperWickRatio > 0.35 || lowerWickRatio > 0.35);

  let classification: SwrCandleStrengthClass = 'FORÇA INSUFICIENTE';
  let score = 30;
  let reason = 'Vela fechada sem domínio estrutural ou corpo insuficiente para confirmar força.';

  if (anomalousExhaustion) {
    classification = 'FORÇA INSUFICIENTE';
    score = 22;
    reason = `Vela anómala (${atrRatio.toFixed(2)}x ATR) com pavio de rejeição relevante — risco de exaustão.`;
  } else if (
    isBull &&
    !piercedResWickOnly &&
    bodyRatio >= 0.52 &&
    closePositionRatio >= 0.65 &&
    upperWickRatio <= 0.28 &&
    atrRatio >= 0.68 &&
    (closedBeyondStructure || followThroughConfirmed || lowerWickRatio >= 0.15)
  ) {
    classification = 'FORÇA COMPRADORA';
    score = clamp(
      Math.round(
        52 +
          bodyRatio * 24 +
          (closedBeyondStructure ? 12 : 0) +
          (followThroughConfirmed ? 8 : 0) +
          Math.min(8, brokenStructuresCount * 4) +
          volBoost,
      ),
      55,
      98,
    );
    reason = `Força compradora real: corpo ${(bodyRatio * 100).toFixed(0)}%, fecho ${(closePositionRatio * 100).toFixed(0)}% do range${closedBeyondStructure ? ', fecho acima da estrutura' : ''}${followThroughConfirmed ? ', com continuidade' : ''}.`;
  } else if (
    isBear &&
    !piercedSupWickOnly &&
    bodyRatio >= 0.52 &&
    closePositionRatio <= 0.35 &&
    lowerWickRatio <= 0.28 &&
    atrRatio >= 0.68 &&
    (closedBeyondStructure || followThroughConfirmed || upperWickRatio >= 0.15)
  ) {
    classification = 'FORÇA VENDEDORA';
    score = clamp(
      Math.round(
        52 +
          bodyRatio * 24 +
          (closedBeyondStructure ? 12 : 0) +
          (followThroughConfirmed ? 8 : 0) +
          Math.min(8, brokenStructuresCount * 4) +
          volBoost,
      ),
      55,
      98,
    );
    reason = `Força vendedora real: corpo ${(bodyRatio * 100).toFixed(0)}%, fecho ${(100 - closePositionRatio * 100).toFixed(0)}% inferior${closedBeyondStructure ? ', fecho abaixo da estrutura' : ''}${followThroughConfirmed ? ', com continuidade' : ''}.`;
  } else if (isWickOnlyPierce) {
    classification = 'FORÇA INSUFICIENTE';
    score = 24;
    reason = 'Pavio ultrapassou a região mas a vela fechou de volta dentro da estrutura (sem rompimento confirmado).';
  } else if (bodyRatio < 0.48 || atrRatio < 0.62) {
    classification = 'FORÇA INSUFICIENTE';
    score = 28;
    reason = `Corpo reduzido (${(bodyRatio * 100).toFixed(0)}%) ou amplitude fraca (${atrRatio.toFixed(2)}x ATR) — cor da vela ignorada sem força real.`;
  } else if ((isBull && upperWickRatio > 0.32) || (isBear && lowerWickRatio > 0.32)) {
    classification = 'FORÇA INSUFICIENTE';
    score = 32;
    reason = 'Pavio contrário elevado revela absorção/rejeição na região atual.';
  }

  return {
    bodySize: Number(bodySize.toFixed(6)),
    totalRange: Number(totalRange.toFixed(6)),
    bodyRatio: Number(bodyRatio.toFixed(3)),
    upperWickRatio: Number(upperWickRatio.toFixed(3)),
    lowerWickRatio: Number(lowerWickRatio.toFixed(3)),
    closePositionRatio: Number(closePositionRatio.toFixed(3)),
    breakoutDistanceAtr: Number(breakoutDistanceAtr.toFixed(2)),
    closedBeyondStructure,
    brokenStructuresCount,
    followThroughConfirmed,
    volumeRatio,
    volumeReliable,
    atrRatio: Number(atrRatio.toFixed(2)),
    isWickOnlyPierce,
    classification,
    score,
    reason,
  };
}

// Helper extensions avoided on Candle runtime objects; use pure functions instead:
function highOrOpenFallback(c: Candle): number {
  return Math.max(c.open, c.close);
}

function lowOrOpenFallback(c: Candle): number {
  return Math.min(c.open, c.close);
}

function evaluateSidePressureClean(params: {
  side: 'COMPRA' | 'VENDA';
  candles: Candle[];
  activeSupport: number;
  activeResistance: number;
  candleStrength: SwrCandleStrengthMetrics;
  pivots: SwrPivotPoint[];
  atr: number;
}): SwrSidePressureAssessment {
  const { side, candles, activeSupport, activeResistance, candleStrength, pivots, atr } = params;
  const last = candles[candles.length - 1];
  const prev1 = candles[candles.length - 2];
  const prev2 = candles[candles.length - 3];
  const safeAtr = Math.max(atr, candleStrength.totalRange * 0.5, 1e-9);
  const tol = safeAtr * 0.65;

  const isBuy = side === 'COMPRA';
  const targetZone = isBuy ? activeSupport : activeResistance;
  const nearTargetZone = isBuy
    ? Math.min(last.min, prev1.min) <= targetZone + tol && last.close >= targetZone - safeAtr * 0.25
    : Math.max(last.max, prev1.max) >= targetZone - tol && last.close <= targetZone + safeAtr * 0.25;

  const immediateReaction = isBuy
    ? nearTargetZone &&
      last.close > last.open &&
      last.close > prev1.close &&
      candleStrength.upperWickRatio <= 0.3
    : nearTargetZone &&
      last.close < last.open &&
      last.close < prev1.close &&
      candleStrength.lowerWickRatio <= 0.3;

  const rejectionConfirmed = isBuy
    ? nearTargetZone &&
      ((candleStrength.lowerWickRatio >= 0.28 && last.close > last.open) ||
        (prev1.min <= targetZone + tol &&
          (Math.min(prev1.open, prev1.close) - prev1.min) / Math.max(1e-9, prev1.max - prev1.min) >= 0.32 &&
          last.close > prev1.max))
    : nearTargetZone &&
      ((candleStrength.upperWickRatio >= 0.28 && last.close < last.open) ||
        (prev1.max >= targetZone - tol &&
          (prev1.max - Math.max(prev1.open, prev1.close)) / Math.max(1e-9, prev1.max - prev1.min) >= 0.32 &&
          last.close < prev1.min));

  const priorMoveFailure = isBuy
    ? prev1.close < prev1.open &&
      Boolean(prev2) &&
      Math.abs(prev1.close - prev1.open) < Math.abs(prev2.close - prev2.open) * 0.85 &&
      last.close > highOrOpenFallback(prev1)
    : prev1.close > prev1.open &&
      Boolean(prev2) &&
      Math.abs(prev1.close - prev1.open) < Math.abs(prev2.close - prev2.open) * 0.85 &&
      last.close < lowOrOpenFallback(prev1);

  const opposingPivots = pivots.filter((p) => (isBuy ? p.type === 'HIGH' : p.type === 'LOW')).slice(-2);
  const brokeOpposingStructure = isBuy
    ? (last.close > activeResistance + safeAtr * 0.08 && candleStrength.closedBeyondStructure) ||
      opposingPivots.some((p) => prev1.close <= p.price && last.close > p.price + safeAtr * 0.08)
    : (last.close < activeSupport - safeAtr * 0.08 && candleStrength.closedBeyondStructure) ||
      opposingPivots.some((p) => prev1.close >= p.price && last.close < p.price - safeAtr * 0.08);

  const continuityConfirmed = isBuy
    ? candleStrength.classification === 'FORÇA COMPRADORA' && candleStrength.followThroughConfirmed
    : candleStrength.classification === 'FORÇA VENDEDORA' && candleStrength.followThroughConfirmed;

  const reasons: string[] = [];
  if (immediateReaction) reasons.push(`Reação ativa em ${isBuy ? 'suporte' : 'resistência'}`);
  if (rejectionConfirmed) reasons.push(`Rejeição de ${isBuy ? 'mínima' : 'máxima'} confirmada pelo fecho`);
  if (priorMoveFailure) reasons.push(`Falha de continuidade do movimento ${isBuy ? 'vendedor' : 'comprador'} anterior`);
  if (brokeOpposingStructure) reasons.push(`Rompimento fechado de estrutura ${isBuy ? 'vendedora' : 'compradora'}`);
  if (continuityConfirmed) reasons.push('Continuidade confirmada na vela fechada');

  let score = 20;
  if (candleStrength.classification === (isBuy ? 'FORÇA COMPRADORA' : 'FORÇA VENDEDORA')) score += 28;
  if (immediateReaction) score += 16;
  if (rejectionConfirmed) score += 16;
  if (priorMoveFailure) score += 10;
  if (brokeOpposingStructure) score += 18;
  if (continuityConfirmed) score += 12;
  score = clamp(score, 0, 100);

  const alignedStrength =
    candleStrength.classification === (isBuy ? 'FORÇA COMPRADORA' : 'FORÇA VENDEDORA');
  const strong =
    alignedStrength &&
    score >= 66 &&
    (brokeOpposingStructure || (immediateReaction && (rejectionConfirmed || continuityConfirmed)));

  return {
    side,
    strong,
    label: strong ? (isBuy ? 'COMPRA FORTE' : 'VENDA FORTE') : 'NEUTRO',
    score,
    activeZoneReaction: immediateReaction,
    priorMoveFailure,
    rejectionConfirmed,
    brokeOpposingStructure,
    continuityConfirmed,
    reasons: reasons.length > 0 ? reasons : [`Sem confirmação de ${isBuy ? 'compra' : 'venda'} forte na reação atual.`],
  };
}

function detectBreakoutAndFalseBreakout(params: {
  candles: Candle[];
  activeSupport: number;
  activeResistance: number;
  candleStrength: SwrCandleStrengthMetrics;
  lastHigh: SwrPivotPoint | null;
  lastLow: SwrPivotPoint | null;
  atr: number;
}): {
  breakoutClass: SwrBreakoutClass;
  breakoutDirection: 'ALTA' | 'BAIXA' | 'NENHUM';
  falseBreakoutDetected: boolean;
  falseBreakoutReason: string | null;
  brokenLevel: number | null;
  repeatedFailureDetected: boolean;
} {
  const { candles, activeSupport, activeResistance, candleStrength, lastHigh, lastLow, atr } = params;
  const last = candles[candles.length - 1];
  const prev1 = candles[candles.length - 2];
  const prev2 = candles.length >= 3 ? candles[candles.length - 3] : null;
  const safeAtr = Math.max(atr, candleStrength.totalRange * 0.5, 1e-9);
  const clearance = safeAtr * 0.08;

  // 1. Wick-only pierce at active S/R or pivot high/low
  const resTestHigh = Math.max(activeResistance, lastHigh?.price ?? activeResistance);
  const supTestLow = Math.min(activeSupport, lastLow?.price ?? activeSupport);

  const wickBullFakeout =
    candleStrength.upperWickRatio >= 0.2 &&
    last.max > activeResistance + clearance &&
    last.close <= activeResistance + safeAtr * 0.04;
  const wickBearFakeout =
    candleStrength.lowerWickRatio >= 0.2 &&
    last.min < activeSupport - clearance &&
    last.close >= activeSupport - safeAtr * 0.04;

  // 2. Immediate bull/bear trap: previous closed candle broke out above resistance/pivot, current closed candle returned back inside
  const trapResRef = Math.min(activeResistance, lastHigh?.price ?? activeResistance);
  const trapSupRef = Math.max(activeSupport, lastLow?.price ?? activeSupport);
  const bullTrapReturn =
    prev1.close > trapResRef + clearance &&
    last.close <= trapResRef &&
    last.close < last.open;
  const bearTrapReturn =
    prev1.close < trapSupRef - clearance &&
    last.close >= trapSupRef &&
    last.close > last.open;

  // 3. Repeated failed attempts near resistance/support without net closing breakout
  const recent8 = candles.slice(-8);
  let failedResTouches = 0;
  let failedSupTouches = 0;
  for (const c of recent8) {
    if (c.max >= activeResistance - safeAtr * 0.12 && c.close <= activeResistance) {
      failedResTouches += 1;
    }
    if (c.min <= activeSupport + safeAtr * 0.12 && c.close >= activeSupport) {
      failedSupTouches += 1;
    }
  }
  const repeatedFailureDetected = failedResTouches >= 3 || failedSupTouches >= 3;

  if (wickBullFakeout || bullTrapReturn) {
    return {
      breakoutClass: 'FALSA QUEBRA',
      breakoutDirection: 'ALTA',
      falseBreakoutDetected: true,
      falseBreakoutReason: bullTrapReturn
        ? 'Rompimento de resistência devolvido imediatamente pela vela seguinte — falsa quebra compradora.'
        : 'Pavio rompeu resistência sem fecho acima da estrutura — falsa quebra.',
      brokenLevel: activeResistance,
      repeatedFailureDetected,
    };
  }

  if (wickBearFakeout || bearTrapReturn) {
    return {
      breakoutClass: 'FALSA QUEBRA',
      breakoutDirection: 'BAIXA',
      falseBreakoutDetected: true,
      falseBreakoutReason: bearTrapReturn
        ? 'Rompimento de suporte devolvido imediatamente pela vela seguinte — falsa quebra vendedora.'
        : 'Pavio rompeu suporte sem fecho abaixo da estrutura — falsa quebra.',
      brokenLevel: activeSupport,
      repeatedFailureDetected,
    };
  }

  // Confirmed Bullish Breakout (direct break OR follow-through bar continuing immediately after pivot break)
  const bullCloseAboveRes = last.close > activeResistance + clearance;
  const bullCloseAbovePivot = Boolean(
    lastHigh &&
      ((last.close > lastHigh.price + clearance && prev1.close <= lastHigh.price + clearance) ||
        (prev2 &&
          prev2.close <= lastHigh.price + clearance &&
          prev1.close > lastHigh.price + clearance &&
          last.close > prev1.close)),
  );
  if (bullCloseAboveRes || bullCloseAbovePivot) {
    const level = bullCloseAbovePivot && lastHigh ? lastHigh.price : activeResistance;
    if (candleStrength.classification === 'FORÇA COMPRADORA' && candleStrength.upperWickRatio <= 0.26) {
      const hasFollowThroughOrClearMargin =
        candleStrength.followThroughConfirmed || candleStrength.breakoutDistanceAtr >= 0.25;
      return {
        breakoutClass: hasFollowThroughOrClearMargin ? 'ROMPIMENTO CONFIRMADO' : 'AGUARDAR CONFIRMAÇÃO',
        breakoutDirection: 'ALTA',
        falseBreakoutDetected: false,
        falseBreakoutReason: null,
        brokenLevel: level,
        repeatedFailureDetected,
      };
    }
    return {
      breakoutClass: 'ROMPIMENTO NÃO CONFIRMADO',
      breakoutDirection: 'ALTA',
      falseBreakoutDetected: false,
      falseBreakoutReason: 'Fecho acima da estrutura sem força compradora suficiente ou com rejeição superior.',
      brokenLevel: level,
      repeatedFailureDetected,
    };
  }

  // Confirmed Bearish Breakout (direct break OR follow-through bar continuing immediately after pivot break)
  const bearCloseBelowSup = last.close < activeSupport - clearance;
  const bearCloseBelowPivot = Boolean(
    lastLow &&
      ((last.close < lastLow.price - clearance && prev1.close >= lastLow.price - clearance) ||
        (prev2 &&
          prev2.close >= lastLow.price - clearance &&
          prev1.close < lastLow.price - clearance &&
          last.close < prev1.close)),
  );
  if (bearCloseBelowSup || bearCloseBelowPivot) {
    const level = bearCloseBelowPivot && lastLow ? lastLow.price : activeSupport;
    if (candleStrength.classification === 'FORÇA VENDEDORA' && candleStrength.lowerWickRatio <= 0.26) {
      const hasFollowThroughOrClearMargin =
        candleStrength.followThroughConfirmed || candleStrength.breakoutDistanceAtr >= 0.25;
      return {
        breakoutClass: hasFollowThroughOrClearMargin ? 'ROMPIMENTO CONFIRMADO' : 'AGUARDAR CONFIRMAÇÃO',
        breakoutDirection: 'BAIXA',
        falseBreakoutDetected: false,
        falseBreakoutReason: null,
        brokenLevel: level,
        repeatedFailureDetected,
      };
    }
    return {
      breakoutClass: 'ROMPIMENTO NÃO CONFIRMADO',
      breakoutDirection: 'BAIXA',
      falseBreakoutDetected: false,
      falseBreakoutReason: 'Fecho abaixo da estrutura sem força vendedora suficiente ou com rejeição inferior.',
      brokenLevel: level,
      repeatedFailureDetected,
    };
  }

  // Testing boundary with repeated failures and no break
  if (
    (last.max >= resTestHigh - safeAtr * 0.15 && failedResTouches >= 2 && last.close < last.open) ||
    (last.min <= supTestLow + safeAtr * 0.15 && failedSupTouches >= 2 && last.close > last.open)
  ) {
    return {
      breakoutClass: 'ROMPIMENTO NÃO CONFIRMADO',
      breakoutDirection: 'NENHUM',
      falseBreakoutDetected: false,
      falseBreakoutReason: null,
      brokenLevel: null,
      repeatedFailureDetected: true,
    };
  }

  return {
    breakoutClass: 'ROMPIMENTO NÃO CONFIRMADO',
    breakoutDirection: 'NENHUM',
    falseBreakoutDetected: false,
    falseBreakoutReason: null,
    brokenLevel: null,
    repeatedFailureDetected,
  };
}

function classifyMovement(params: {
  candles: Candle[];
  structure: SwrStructureTrend;
  structureBias: 'ALTA' | 'BAIXA' | 'NEUTRO';
  trendWeakening: boolean;
  priorTrendBroken: boolean;
  candleStrength: SwrCandleStrengthMetrics;
  breakoutClass: SwrBreakoutClass;
  breakoutDirection: 'ALTA' | 'BAIXA' | 'NENHUM';
  buyAssessment: SwrSidePressureAssessment;
  sellAssessment: SwrSidePressureAssessment;
  lastHigh: SwrPivotPoint | null;
  lastLow: SwrPivotPoint | null;
  activeSupport: number;
  activeResistance: number;
  atr: number;
}): {
  movementClass: SwrMovementClass;
  preferredDirection: 'CALL' | 'PUT' | 'HOLD';
  reason: string;
} {
  const {
    candles,
    structure,
    structureBias,
    trendWeakening,
    priorTrendBroken,
    candleStrength,
    breakoutClass,
    breakoutDirection,
    buyAssessment,
    sellAssessment,
    lastHigh,
    lastLow,
    activeSupport,
    activeResistance,
    atr,
  } = params;

  const last = candles[candles.length - 1];
  const safeAtr = Math.max(atr, candleStrength.totalRange * 0.5, 1e-9);

  // REVERSÃO: Requires weakening prior structure/trend + structural pivot break confirmed by close + strong candle/follow-through + no invalidating opposing wick
  const bullReversalPivotBroken =
    (lastHigh && last.close > lastHigh.price + safeAtr * 0.08) ||
    (breakoutDirection === 'ALTA' && breakoutClass === 'ROMPIMENTO CONFIRMADO');
  const bearReversalPivotBroken =
    (lastLow && last.close < lastLow.price - safeAtr * 0.08) ||
    (breakoutDirection === 'BAIXA' && breakoutClass === 'ROMPIMENTO CONFIRMADO');

  if (
    (structure === 'TENDÊNCIA DE BAIXA' || (structure === 'TRANSIÇÃO DE TENDÊNCIA' && !bearReversalPivotBroken)) &&
    (priorTrendBroken || trendWeakening || buyAssessment.priorMoveFailure) &&
    bullReversalPivotBroken &&
    candleStrength.classification === 'FORÇA COMPRADORA' &&
    candleStrength.upperWickRatio <= 0.25 &&
    (candleStrength.followThroughConfirmed || breakoutClass === 'ROMPIMENTO CONFIRMADO')
  ) {
    return {
      movementClass: 'REVERSÃO',
      preferredDirection: 'CALL',
      reason: 'Reversão compradora confirmada: fraqueza da queda anterior + quebra fechada de topo estrutural com força.',
    };
  }

  if (
    (structure === 'TENDÊNCIA DE ALTA' || (structure === 'TRANSIÇÃO DE TENDÊNCIA' && !bullReversalPivotBroken)) &&
    (priorTrendBroken || trendWeakening || sellAssessment.priorMoveFailure) &&
    bearReversalPivotBroken &&
    candleStrength.classification === 'FORÇA VENDEDORA' &&
    candleStrength.lowerWickRatio <= 0.25 &&
    (candleStrength.followThroughConfirmed || breakoutClass === 'ROMPIMENTO CONFIRMADO')
  ) {
    return {
      movementClass: 'REVERSÃO',
      preferredDirection: 'PUT',
      reason: 'Reversão vendedora confirmada: fraqueza da alta anterior + quebra fechada de fundo estrutural com força.',
    };
  }

  // CONTINUAÇÃO: Confirmed breakout or strong reaction aligned with active trend
  if (
    breakoutClass === 'ROMPIMENTO CONFIRMADO' &&
    ((breakoutDirection === 'ALTA' && structureBias === 'ALTA' && candleStrength.classification === 'FORÇA COMPRADORA') ||
      (breakoutDirection === 'BAIXA' && structureBias === 'BAIXA' && candleStrength.classification === 'FORÇA VENDEDORA'))
  ) {
    return {
      movementClass: 'CONTINUAÇÃO',
      preferredDirection: breakoutDirection === 'ALTA' ? 'CALL' : 'PUT',
      reason: `Continuação confirmada na direção da tendência (${structure}): rompimento com fecho e força real.`,
    };
  }

  if (
    structure === 'TENDÊNCIA DE ALTA' &&
    buyAssessment.strong &&
    candleStrength.classification === 'FORÇA COMPRADORA' &&
    last.close < activeResistance - safeAtr * 0.25
  ) {
    return {
      movementClass: 'CONTINUAÇÃO',
      preferredDirection: 'CALL',
      reason: 'Continuação compradora em tendência de alta após reação em suporte/fundo ascendente.',
    };
  }

  if (
    structure === 'TENDÊNCIA DE BAIXA' &&
    sellAssessment.strong &&
    candleStrength.classification === 'FORÇA VENDEDORA' &&
    last.close > activeSupport + safeAtr * 0.25
  ) {
    return {
      movementClass: 'CONTINUAÇÃO',
      preferredDirection: 'PUT',
      reason: 'Continuação vendedora em tendência de baixa após reação em resistência/topo descendente.',
    };
  }

  // CORREÇÃO: Counter-move inside intact trend WITHOUT breaking structural pivot (keeps trend bias, blocks counter-trend trade)
  if (
    structure === 'TENDÊNCIA DE ALTA' &&
    (last.close < last.open || candleStrength.classification === 'FORÇA VENDEDORA') &&
    (!lastLow || last.close >= lastLow.price - safeAtr * 0.05)
  ) {
    return {
      movementClass: 'CORREÇÃO',
      preferredDirection: 'HOLD',
      reason: 'Recuo vendedor em tendência de alta sem quebra do fundo estrutural (correção — não reverter contra a tendência).',
    };
  }

  if (
    structure === 'TENDÊNCIA DE BAIXA' &&
    (last.close > last.open || candleStrength.classification === 'FORÇA COMPRADORA') &&
    (!lastHigh || last.close <= lastHigh.price + safeAtr * 0.05)
  ) {
    return {
      movementClass: 'CORREÇÃO',
      preferredDirection: 'HOLD',
      reason: 'Subida compradora em tendência de baixa sem quebra do topo estrutural (correção — viés vendedor preservado).',
    };
  }

  // Consolidation breakout confirmed with strong directional close
  if (
    structure === 'CONSOLIDAÇÃO' &&
    breakoutClass === 'ROMPIMENTO CONFIRMADO' &&
    (breakoutDirection === 'ALTA' || breakoutDirection === 'BAIXA')
  ) {
    return {
      movementClass: 'CONTINUAÇÃO',
      preferredDirection: breakoutDirection === 'ALTA' ? 'CALL' : 'PUT',
      reason: `Expansão de consolidação com rompimento confirmado (${breakoutDirection}).`,
    };
  }

  return {
    movementClass: 'INDEFINIDO',
    preferredDirection: 'HOLD',
    reason: 'Sem estrutura de continuação ou reversão confirmada na vela fechada.',
  };
}

function evaluateDoublePositionContext(params: {
  doublePositionDetail?: DoublePositionDetailSnapshot;
  structure: SwrStructureTrend;
  candleStrength: SwrCandleStrengthMetrics;
  activeSupport: number;
  activeResistance: number;
  lastClosed: Candle;
  movementClass: SwrMovementClass;
  breakoutClass: SwrBreakoutClass;
  atr: number;
}): SwrDoublePositionContext {
  const {
    doublePositionDetail,
    structure,
    candleStrength,
    activeSupport,
    activeResistance,
    lastClosed,
    movementClass,
    breakoutClass,
    atr,
  } = params;

  if (!doublePositionDetail) {
    return {
      evaluated: false,
      identified: false,
      type: 'NONE',
      nearOpposingZone: false,
      isWeaknessSignal: false,
      isReversalBlockedByTrend: false,
      contextualNote: 'Módulo de Dupla Posição não aplicável neste mercado.',
    };
  }

  if (!doublePositionDetail.identified || doublePositionDetail.type === 'NENHUM') {
    return {
      evaluated: true,
      identified: false,
      type: 'NONE',
      nearOpposingZone: false,
      isWeaknessSignal: false,
      isReversalBlockedByTrend: false,
      contextualNote: 'Sem Dupla Posição identificada no fecho atual.',
    };
  }
  const dpType: 'COMPRA' | 'VENDA' = doublePositionDetail.type;

  const safeAtr = Math.max(atr, candleStrength.totalRange * 0.5, 1e-9);
  const nearResistance =
    doublePositionDetail.type === 'COMPRA' &&
    lastClosed.close <= activeResistance + safeAtr * 0.2 &&
    activeResistance - lastClosed.close <= safeAtr * 0.75;
  const nearSupport =
    doublePositionDetail.type === 'VENDA' &&
    lastClosed.close >= activeSupport - safeAtr * 0.2 &&
    lastClosed.close - activeSupport <= safeAtr * 0.75;
  const nearOpposingZone = nearResistance || nearSupport;

  // Near opposing zone with insufficient force or opposing rejection wick => buyer/seller weakness
  const isWeaknessSignal =
    nearOpposingZone &&
    (candleStrength.classification === 'FORÇA INSUFICIENTE' ||
      (doublePositionDetail.type === 'COMPRA' && candleStrength.upperWickRatio >= 0.25) ||
      (doublePositionDetail.type === 'VENDA' && candleStrength.lowerWickRatio >= 0.25));

  // Counter-trend DP reversal inside strong trend cannot fire automatically without structural break + confirmation
  const suggestsBullReversal =
    doublePositionDetail.scenario === 'REVERSAO_PARA_CALL' ||
    (doublePositionDetail.type === 'COMPRA' && doublePositionDetail.decision === 'CALL');
  const suggestsBearReversal =
    doublePositionDetail.scenario === 'REVERSAO_PARA_PUT' ||
    (doublePositionDetail.type === 'VENDA' && doublePositionDetail.decision === 'PUT');

  const counterTrendAttempt =
    (structure === 'TENDÊNCIA DE BAIXA' && suggestsBullReversal) ||
    (structure === 'TENDÊNCIA DE ALTA' && suggestsBearReversal);

  const hasConfirmedStructuralReversal =
    movementClass === 'REVERSÃO' || breakoutClass === 'ROMPIMENTO CONFIRMADO';

  const isReversalBlockedByTrend = counterTrendAttempt && !hasConfirmedStructuralReversal;

  let contextualNote = `Dupla Posição ${doublePositionDetail.type} alinhada ao contexto.`;
  if (isReversalBlockedByTrend) {
    contextualNote = `Dupla Posição ${doublePositionDetail.type} contra ${structure} bloqueada: exige quebra estrutural e confirmação na vela seguinte.`;
  } else if (isWeaknessSignal) {
    contextualNote =
      doublePositionDetail.type === 'COMPRA'
        ? 'Dupla Posição compradora junto à resistência com perda de força — sinal de fraqueza compradora.'
        : 'Dupla Posição vendedora junto ao suporte com perda de força — sinal de fraqueza vendedora.';
  }

  return {
    evaluated: true,
    identified: true,
    type: dpType,
    nearOpposingZone,
    isWeaknessSignal,
    isReversalBlockedByTrend,
    contextualNote,
  };
}

/**
 * MOTOR DE FORÇA, FRAQUEZA E REVERSÃO DO PREÇO (100% Causal / Local)
 * Participa ativamente tanto em Opções Binárias (sem SMC/Wyckoff) quanto em Forex CFD (sem MHI/Lógica do Preço).
 */
export function evaluateStrengthWeaknessReversal(params: {
  asset: string;
  candles: Candle[];
  timeframeSeconds: number;
  atr14?: number;
  dataFresh: boolean;
  doublePositionDetail?: DoublePositionDetailSnapshot;
  windowStore?: StrengthWeaknessWindowStore;
  windowKeyPrefix?: string;
}): StrengthWeaknessReversalSnapshot {
  const {
    asset,
    candles,
    timeframeSeconds,
    atr14,
    dataFresh,
    doublePositionDetail,
    windowStore,
    windowKeyPrefix = 'DEFAULT',
  } = params;

  const sorted = [...candles].sort((a, b) => a.from - b.from);
  const lastClosed = sorted[sorted.length - 1];
  const windowMaxBars = windowStore?.getMaxBars() ?? 2;

  if (sorted.length < 20 || !lastClosed) {
    const fallbackPrice = lastClosed?.close ?? 0;
    const msg = `Histórico insuficiente para leitura estrutural em ${asset} (${sorted.length}/20 velas fechadas).`;
    return {
      structure: 'CONSOLIDAÇÃO',
      structureBias: 'NEUTRO',
      activeSupport: fallbackPrice,
      activeResistance: fallbackPrice,
      lastConfirmedHigh: null,
      lastConfirmedLow: null,
      recentPivots: [],
      keyLevels: [],
      candleStrength: {
        bodySize: 0,
        totalRange: 0,
        bodyRatio: 0,
        upperWickRatio: 0,
        lowerWickRatio: 0,
        closePositionRatio: 0.5,
        breakoutDistanceAtr: 0,
        closedBeyondStructure: false,
        brokenStructuresCount: 0,
        followThroughConfirmed: false,
        volumeRatio: null,
        volumeReliable: false,
        atrRatio: 0,
        isWickOnlyPierce: false,
        classification: 'FORÇA INSUFICIENTE',
        score: 0,
        reason: msg,
      },
      buyAssessment: {
        side: 'COMPRA',
        strong: false,
        label: 'NEUTRO',
        score: 0,
        activeZoneReaction: false,
        priorMoveFailure: false,
        rejectionConfirmed: false,
        brokeOpposingStructure: false,
        continuityConfirmed: false,
        reasons: [msg],
      },
      sellAssessment: {
        side: 'VENDA',
        strong: false,
        label: 'NEUTRO',
        score: 0,
        activeZoneReaction: false,
        priorMoveFailure: false,
        rejectionConfirmed: false,
        brokeOpposingStructure: false,
        continuityConfirmed: false,
        reasons: [msg],
      },
      breakoutClass: 'ROMPIMENTO NÃO CONFIRMADO',
      breakoutDirection: 'NENHUM',
      movementClass: 'INDEFINIDO',
      falseBreakoutDetected: false,
      falseBreakoutReason: null,
      doublePositionContext: {
        evaluated: Boolean(doublePositionDetail),
        identified: false,
        type: 'NONE',
        nearOpposingZone: false,
        isWeaknessSignal: false,
        isReversalBlockedByTrend: false,
        contextualNote: msg,
      },
      windowState: 'INATIVO',
      windowBarsElapsed: 0,
      windowMaxBars,
      decision: 'HOLD',
      approved: false,
      qualityScore: 0,
      primaryReason: msg,
      terminalMessages: [
        { tag: 'ESTRUTURA', message: msg, level: 'warn' },
        { tag: 'DECISÃO', message: `HOLD — ${msg}`, level: 'warn' },
      ],
      lastClosedCandleTime: lastClosed?.from ?? 0,
    };
  }

  const atr = atr14 && atr14 > 0 ? atr14 : Math.max(calcAtrInternal(sorted, 14), 1e-6);
  const { pivots, highs, lows } = detectConfirmedPivots(sorted, 2);
  const lastConfirmedHigh = highs[highs.length - 1] ?? null;
  const lastConfirmedLow = lows[lows.length - 1] ?? null;

  const { levels, activeSupport, activeResistance } = buildStructureLevels({
    candles: sorted,
    highs,
    lows,
    atr,
  });

  const structResult = classifyMarketStructure({
    candles: sorted,
    highs,
    lows,
    activeSupport,
    activeResistance,
    atr,
  });

  const candleStrength = evaluateStrongCandle({
    candles: sorted,
    activeSupport,
    activeResistance,
    pivots,
    atr,
  });

  const buyAssessment = evaluateSidePressureClean({
    side: 'COMPRA',
    candles: sorted,
    activeSupport,
    activeResistance,
    candleStrength,
    pivots,
    atr,
  });

  const sellAssessment = evaluateSidePressureClean({
    side: 'VENDA',
    candles: sorted,
    activeSupport,
    activeResistance,
    candleStrength,
    pivots,
    atr,
  });

  const breakoutInfo = detectBreakoutAndFalseBreakout({
    candles: sorted,
    activeSupport,
    activeResistance,
    candleStrength,
    lastHigh: lastConfirmedHigh,
    lastLow: lastConfirmedLow,
    atr,
  });

  const movementResult = classifyMovement({
    candles: sorted,
    structure: structResult.structure,
    structureBias: structResult.structureBias,
    trendWeakening: structResult.trendWeakening,
    priorTrendBroken: structResult.priorTrendBroken,
    candleStrength,
    breakoutClass: breakoutInfo.breakoutClass,
    breakoutDirection: breakoutInfo.breakoutDirection,
    buyAssessment,
    sellAssessment,
    lastHigh: lastConfirmedHigh,
    lastLow: lastConfirmedLow,
    activeSupport,
    activeResistance,
    atr,
  });

  const doublePositionContext = evaluateDoublePositionContext({
    doublePositionDetail,
    structure: structResult.structure,
    candleStrength,
    activeSupport,
    activeResistance,
    lastClosed,
    movementClass: movementResult.movementClass,
    breakoutClass: breakoutInfo.breakoutClass,
    atr,
  });

  // Confirmation Window Tracking (strictly closed candles)
  const storeKey = `${windowKeyPrefix}:${asset}:${timeframeSeconds}`;
  let windowState: SwrWindowState = 'INATIVO';
  let windowBarsElapsed = 0;

  let candidateDir: 'CALL' | 'PUT' | 'HOLD' = movementResult.preferredDirection;
  let primaryReason = movementResult.reason;

  if (!dataFresh) {
    candidateDir = 'HOLD';
    primaryReason = 'Dados de mercado desatualizados — leitura estrutural bloqueada.';
    windowStore?.clear(storeKey);
  } else if (breakoutInfo.falseBreakoutDetected) {
    candidateDir = 'HOLD';
    primaryReason = breakoutInfo.falseBreakoutReason || 'Falsa quebra estrutural detetada — entrada bloqueada.';
    windowStore?.clear(storeKey);
    windowState = 'INVALIDADO';
  } else if (doublePositionContext.isReversalBlockedByTrend) {
    candidateDir = 'HOLD';
    primaryReason = doublePositionContext.contextualNote;
    windowStore?.clear(storeKey);
    windowState = 'INVALIDADO';
  } else if (doublePositionContext.isWeaknessSignal) {
    candidateDir = 'HOLD';
    primaryReason = doublePositionContext.contextualNote;
    windowStore?.clear(storeKey);
    windowState = 'INVALIDADO';
  } else if (breakoutInfo.breakoutClass === 'AGUARDAR CONFIRMAÇÃO' && (breakoutInfo.breakoutDirection === 'ALTA' || breakoutInfo.breakoutDirection === 'BAIXA')) {
    const waitDir: 'CALL' | 'PUT' = breakoutInfo.breakoutDirection === 'ALTA' ? 'CALL' : 'PUT';
    if (windowStore) {
      const existing = windowStore.get(storeKey);
      if (!existing || existing.direction !== waitDir) {
        windowStore.set(storeKey, {
          direction: waitDir,
          kind: movementResult.movementClass === 'REVERSÃO' ? 'REVERSÃO' : 'CONTINUAÇÃO',
          triggerCandleTime: lastClosed.from,
          brokenLevel: breakoutInfo.brokenLevel ?? (waitDir === 'CALL' ? activeResistance : activeSupport),
          barsElapsed: 0,
          lastSeenCandleTime: lastClosed.from,
        });
        windowState = 'AGUARDANDO_CONFIRMACAO';
        windowBarsElapsed = 0;
        candidateDir = 'HOLD';
        primaryReason = 'Rompimento inicial fechou além da estrutura — a aguardar vela seguinte de confirmação.';
      } else {
        if (lastClosed.from > existing.lastSeenCandleTime) {
          existing.barsElapsed += 1;
          existing.lastSeenCandleTime = lastClosed.from;
        }
        windowBarsElapsed = existing.barsElapsed;
        const heldBeyond =
          waitDir === 'CALL'
            ? lastClosed.close > existing.brokenLevel && candleStrength.classification === 'FORÇA COMPRADORA'
            : lastClosed.close < existing.brokenLevel && candleStrength.classification === 'FORÇA VENDEDORA';
        const returnedInside =
          waitDir === 'CALL'
            ? lastClosed.close <= existing.brokenLevel
            : lastClosed.close >= existing.brokenLevel;

        if (returnedInside) {
          windowStore.clear(storeKey);
          windowState = 'INVALIDADO';
          candidateDir = 'HOLD';
          primaryReason = 'Preço retornou para dentro da estrutura durante a janela de confirmação — setup invalidado.';
        } else if (existing.barsElapsed > windowMaxBars) {
          windowStore.clear(storeKey);
          windowState = 'EXPIRADO';
          candidateDir = 'HOLD';
          primaryReason = 'Janela de confirmação expirou sem continuidade suficiente.';
        } else if (heldBeyond && existing.barsElapsed >= 1) {
          windowStore.clear(storeKey);
          windowState = 'CONFIRMADO';
          candidateDir = waitDir;
          primaryReason = `Janela de confirmação concluída (${existing.barsElapsed}/${windowMaxBars}): continuidade confirmada após rompimento.`;
        } else {
          windowState = 'AGUARDANDO_CONFIRMACAO';
          candidateDir = 'HOLD';
          primaryReason = `A aguardar confirmação estrutural (${existing.barsElapsed}/${windowMaxBars} velas fechadas).`;
        }
      }
    } else {
      windowState = 'AGUARDANDO_CONFIRMACAO';
      candidateDir = 'HOLD';
      primaryReason = 'Rompimento sem follow-through completo — a aguardar vela seguinte de confirmação.';
    }
  } else if (windowStore) {
    const existing = windowStore.get(storeKey);
    if (existing) {
      if (lastClosed.from > existing.lastSeenCandleTime) {
        existing.barsElapsed += 1;
        existing.lastSeenCandleTime = lastClosed.from;
      }
      windowBarsElapsed = existing.barsElapsed;
      const returnedInside =
        existing.direction === 'CALL'
          ? lastClosed.close <= existing.brokenLevel
          : lastClosed.close >= existing.brokenLevel;
      const confirmedRetestHold =
        existing.direction === 'CALL'
          ? lastClosed.close > existing.brokenLevel &&
            (candleStrength.classification === 'FORÇA COMPRADORA' || buyAssessment.strong)
          : lastClosed.close < existing.brokenLevel &&
            (candleStrength.classification === 'FORÇA VENDEDORA' || sellAssessment.strong);

      if (returnedInside) {
        windowStore.clear(storeKey);
        windowState = 'INVALIDADO';
        candidateDir = 'HOLD';
        primaryReason = 'Retorno inconsistente para dentro da estrutura — confirmação invalidada.';
      } else if (existing.barsElapsed > windowMaxBars) {
        windowStore.clear(storeKey);
        windowState = 'EXPIRADO';
      } else if (confirmedRetestHold && existing.barsElapsed >= 1) {
        windowStore.clear(storeKey);
        windowState = 'CONFIRMADO';
        candidateDir = existing.direction;
        primaryReason = `Reteste/continuidade confirmado na janela (${existing.barsElapsed}/${windowMaxBars}) acima/abaixo do nível rompido.`;
      } else {
        windowState = 'AGUARDANDO_CONFIRMACAO';
        candidateDir = 'HOLD';
        primaryReason = `Em janela de confirmação estrutural (${existing.barsElapsed}/${windowMaxBars}).`;
      }
    } else if (candidateDir === 'CALL' || candidateDir === 'PUT') {
      windowState = 'CONFIRMADO';
    }
  } else if (candidateDir === 'CALL' || candidateDir === 'PUT') {
    windowState = 'CONFIRMADO';
  }

  // Never generate entry from single isolated candle without alignment, room, or during transition chaos
  if (candidateDir !== 'HOLD') {
    const alignedPressure = candidateDir === 'CALL' ? buyAssessment : sellAssessment;
    const opposingWickTrap =
      candidateDir === 'CALL'
        ? candleStrength.upperWickRatio > 0.24
        : candleStrength.lowerWickRatio > 0.24;
    const blockedAgainstStructure =
      candidateDir === 'CALL'
        ? activeResistance > lastClosed.close &&
          activeResistance - lastClosed.close < atr * 0.45 &&
          breakoutInfo.breakoutClass !== 'ROMPIMENTO CONFIRMADO'
        : activeSupport < lastClosed.close &&
          lastClosed.close - activeSupport < atr * 0.45 &&
          breakoutInfo.breakoutClass !== 'ROMPIMENTO CONFIRMADO';
    const unconfirmedTransition =
      structResult.structure === 'TRANSIÇÃO DE TENDÊNCIA' &&
      breakoutInfo.breakoutClass !== 'ROMPIMENTO CONFIRMADO';

    if (
      candleStrength.classification === 'FORÇA INSUFICIENTE' ||
      (candidateDir === 'CALL' && candleStrength.classification !== 'FORÇA COMPRADORA') ||
      (candidateDir === 'PUT' && candleStrength.classification !== 'FORÇA VENDEDORA') ||
      (!alignedPressure.strong && breakoutInfo.breakoutClass !== 'ROMPIMENTO CONFIRMADO') ||
      opposingWickTrap ||
      blockedAgainstStructure ||
      unconfirmedTransition
    ) {
      candidateDir = 'HOLD';
      windowState = windowState === 'CONFIRMADO' ? 'INATIVO' : windowState;
      primaryReason = opposingWickTrap
        ? 'Pavio de rejeição contrário à entrada detetado — mantido HOLD.'
        : blockedAgainstStructure
          ? 'Estrutura contrária imediata sem rompimento confirmado — mantido HOLD.'
          : unconfirmedTransition
            ? 'Transição estrutural sem rompimento confirmado — mantido HOLD.'
            : 'Vela isolada ou sem confluência de força real suficiente — mantido HOLD.';
    }
  }

  const approved = candidateDir === 'CALL' || candidateDir === 'PUT';

  // Technical quality score (0..100, NOT guaranteed win probability)
  let qualityScore = Math.round(candleStrength.score * 0.42 + Math.max(buyAssessment.score, sellAssessment.score) * 0.38);
  if (breakoutInfo.breakoutClass === 'ROMPIMENTO CONFIRMADO') qualityScore += 14;
  if (movementResult.movementClass === 'CONTINUAÇÃO' || movementResult.movementClass === 'REVERSÃO') qualityScore += 8;
  if (breakoutInfo.falseBreakoutDetected || doublePositionContext.isWeaknessSignal || doublePositionContext.isReversalBlockedByTrend) {
    qualityScore -= 28;
  }
  if (!dataFresh) qualityScore = 0;
  qualityScore = clamp(qualityScore, 0, 100);

  // Build structured terminal messages
  const terminalMessages: SwrTerminalMessage[] = [];
  terminalMessages.push({
    tag: 'ESTRUTURA',
    message: `${structResult.structure} | Sup ${activeSupport.toFixed(5)} / Res ${activeResistance.toFixed(5)} — ${structResult.reason}`,
    level: structResult.structure === 'TRANSIÇÃO DE TENDÊNCIA' ? 'warn' : 'info',
  });
  terminalMessages.push({
    tag: 'FORÇA',
    message: `${candleStrength.classification} (${candleStrength.score}/100) — ${candleStrength.reason}`,
    level: candleStrength.classification === 'FORÇA INSUFICIENTE' ? 'warn' : 'success',
  });
  terminalMessages.push({
    tag: 'ROMPIMENTO',
    message: breakoutInfo.falseBreakoutReason
      ? `${breakoutInfo.breakoutClass}: ${breakoutInfo.falseBreakoutReason}`
      : `${breakoutInfo.breakoutClass}${breakoutInfo.breakoutDirection !== 'NENHUM' ? ` (${breakoutInfo.breakoutDirection})` : ''}`,
    level: breakoutInfo.falseBreakoutDetected
      ? 'warn'
      : breakoutInfo.breakoutClass === 'ROMPIMENTO CONFIRMADO'
        ? 'success'
        : 'info',
  });

  if (windowState !== 'INATIVO') {
    terminalMessages.push({
      tag: 'CONFIRMAÇÃO',
      message: `Janela ${windowState} (${windowBarsElapsed}/${windowMaxBars} velas fechadas)`,
      level: windowState === 'CONFIRMADO' ? 'success' : windowState === 'INVALIDADO' ? 'warn' : 'info',
    });
  }

  if (movementResult.movementClass === 'CONTINUAÇÃO') {
    terminalMessages.push({
      tag: 'CONTINUIDADE',
      message: movementResult.reason,
      level: 'success',
    });
  } else if (movementResult.movementClass === 'REVERSÃO') {
    terminalMessages.push({
      tag: 'REVERSÃO',
      message: movementResult.reason,
      level: 'success',
    });
  } else if (movementResult.movementClass === 'CORREÇÃO') {
    terminalMessages.push({
      tag: 'REJEIÇÃO',
      message: movementResult.reason,
      level: 'info',
    });
  }

  if (candleStrength.isWickOnlyPierce || breakoutInfo.repeatedFailureDetected) {
    terminalMessages.push({
      tag: 'REJEIÇÃO',
      message: candleStrength.isWickOnlyPierce
        ? 'Pavio rejeitado de volta para dentro da estrutura — falso rompimento travado.'
        : 'Tentativas repetidas sem avanço estrutural na extremidade.',
      level: 'warn',
    });
  }

  if (doublePositionContext.isWeaknessSignal || doublePositionContext.isReversalBlockedByTrend) {
    terminalMessages.push({
      tag: 'FRAQUEZA',
      message: doublePositionContext.contextualNote,
      level: 'warn',
    });
  }

  terminalMessages.push({
    tag: 'DECISÃO',
    message: `${candidateDir} (${qualityScore}/100) — ${primaryReason}`,
    level: approved ? 'success' : 'info',
  });

  return {
    structure: structResult.structure,
    structureBias: structResult.structureBias,
    activeSupport,
    activeResistance,
    lastConfirmedHigh,
    lastConfirmedLow,
    recentPivots: pivots.slice(-8),
    keyLevels: levels,
    candleStrength,
    buyAssessment,
    sellAssessment,
    breakoutClass: breakoutInfo.breakoutClass,
    breakoutDirection: breakoutInfo.breakoutDirection,
    movementClass: movementResult.movementClass,
    falseBreakoutDetected: breakoutInfo.falseBreakoutDetected,
    falseBreakoutReason: breakoutInfo.falseBreakoutReason,
    doublePositionContext,
    windowState,
    windowBarsElapsed,
    windowMaxBars,
    decision: candidateDir,
    approved,
    qualityScore,
    primaryReason,
    terminalMessages,
    lastClosedCandleTime: lastClosed.from,
  };
}
