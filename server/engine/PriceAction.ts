import type {
  Candle,
  CandlePatternInfo,
  DecisionCheckItem,
  FairValueGapZone,
  LiquidityPool,
  OrderBlockZone,
  PriceActionCandleAnalysis,
  PriceActionCandleClassification,
  PriceActionModuleReport,
  PriceActionScoreBreakdown,
  PriceActionSignal,
  PriceActionSnapshot,
  PriceActionTriggerGroup,
  PriceActionZoneSummary,
  PriceZone,
  TradeDirection,
} from '../../shared/types.ts';

interface SwingPoint {
  index: number;
  time: number;
  price: number;
  kind: 'HIGH' | 'LOW';
}

interface TimeframeProfile {
  label: string;
  zoneAtrMult: number;
  minRoomAtr: number;
  swingLookbackBars: number;
  minBarsBetweenTests: number;
  compatibleExpirations: number[];
}

function getTimeframeProfile(timeframeSeconds: number): TimeframeProfile {
  switch (timeframeSeconds) {
    case 60:
      return {
        label: 'M1',
        zoneAtrMult: 0.42,
        minRoomAtr: 0.75,
        swingLookbackBars: 2,
        minBarsBetweenTests: 3,
        compatibleExpirations: [1, 2, 5, 15],
      };
    case 300:
      return {
        label: 'M5',
        zoneAtrMult: 0.45,
        minRoomAtr: 0.8,
        swingLookbackBars: 2,
        minBarsBetweenTests: 3,
        compatibleExpirations: [1, 2, 5, 15, 30],
      };
    case 900:
      return {
        label: 'M15',
        zoneAtrMult: 0.48,
        minRoomAtr: 0.85,
        swingLookbackBars: 2,
        minBarsBetweenTests: 3,
        compatibleExpirations: [5, 15, 30, 60],
      };
    case 1800:
      return {
        label: 'M30',
        zoneAtrMult: 0.5,
        minRoomAtr: 0.9,
        swingLookbackBars: 2,
        minBarsBetweenTests: 3,
        compatibleExpirations: [5, 15, 30, 60],
      };
    case 3600:
      return {
        label: 'H1',
        zoneAtrMult: 0.55,
        minRoomAtr: 0.95,
        swingLookbackBars: 2,
        minBarsBetweenTests: 3,
        compatibleExpirations: [5, 15, 30, 60],
      };
    case 14400:
      return {
        label: 'H4',
        zoneAtrMult: 0.6,
        minRoomAtr: 1.0,
        swingLookbackBars: 2,
        minBarsBetweenTests: 3,
        compatibleExpirations: [15, 30, 60],
      };
    default: {
      const mins = Math.max(1, Math.round(timeframeSeconds / 60));
      return {
        label: timeframeSeconds >= 3600 ? `H${Math.round(timeframeSeconds / 3600)}` : `M${mins}`,
        zoneAtrMult: 0.48,
        minRoomAtr: 0.85,
        swingLookbackBars: 2,
        minBarsBetweenTests: 3,
        compatibleExpirations: [1, 2, 5, 15, 30, 60],
      };
    }
  }
}

function detectInstrumentPrecision(candles: Candle[], asset?: string): {
  decimalPrecision: number;
  tickSize: number;
} {
  const upperAsset = (asset || '').toUpperCase();
  const samplePrices = candles
    .slice(-25)
    .flatMap((c) => [c.open, c.close, c.max, c.min])
    .filter((v) => Number.isFinite(v) && v > 0);

  let maxObservedDecimals = 0;
  for (const p of samplePrices) {
    const str = p.toFixed(6).replace(/0+$/, '');
    const dot = str.indexOf('.');
    if (dot >= 0) {
      maxObservedDecimals = Math.max(maxObservedDecimals, str.length - dot - 1);
    }
  }

  const refPrice = samplePrices[samplePrices.length - 1] ?? 1;
  let decimalPrecision: number;
  if (upperAsset.includes('JPY') || (refPrice >= 50 && refPrice < 400 && maxObservedDecimals <= 3)) {
    decimalPrecision = Math.max(3, Math.min(4, maxObservedDecimals || 3));
  } else if (refPrice >= 400) {
    decimalPrecision = 2;
  } else if (refPrice < 10) {
    decimalPrecision = Math.max(4, Math.min(5, maxObservedDecimals || 5));
  } else {
    decimalPrecision = Math.max(2, Math.min(4, maxObservedDecimals || 2));
  }

  const tickSize = Number((10 ** -decimalPrecision).toFixed(decimalPrecision));
  return { decimalPrecision, tickSize };
}

function formatAdaptivePrice(value: number | null | undefined, precision: number): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/D';
  return value.toFixed(precision);
}

function validateOhlcCandles(candles: Candle[]): {
  valid: boolean;
  reason: string | null;
} {
  if (!Array.isArray(candles) || candles.length === 0) {
    return { valid: false, reason: 'Conjunto de velas OHLC vazio.' };
  }
  const inspect = candles.slice(-45);
  for (let i = 0; i < inspect.length; i++) {
    const c = inspect[i];
    if (
      !c ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.close) ||
      !Number.isFinite(c.max) ||
      !Number.isFinite(c.min) ||
      !Number.isFinite(c.from) ||
      !Number.isFinite(c.to)
    ) {
      return { valid: false, reason: 'Dados OHLC incompletos ou com valores não numéricos (NaN/Inf).' };
    }
    if (c.open <= 0 || c.close <= 0 || c.max <= 0 || c.min <= 0) {
      return { valid: false, reason: 'Dados OHLC inválidos com preços nulos ou negativos.' };
    }
    const eps = Math.max(1e-9, Math.abs(c.close) * 1e-7);
    if (c.max + eps < Math.max(c.open, c.close) || c.min - eps > Math.min(c.open, c.close) || c.max < c.min) {
      return { valid: false, reason: 'Inconsistência estrutural OHLC (máxima/mínima incompatível com abertura/fecho).' };
    }
  }
  return { valid: true, reason: null };
}

function findSwings(candles: Candle[], lookback = 2): SwingPoint[] {
  const swings: SwingPoint[] = [];
  for (let i = lookback; i < candles.length - lookback; i++) {
    const c = candles[i];
    let isHigh = true;
    let isLow = true;
    for (let k = 1; k <= lookback; k++) {
      if (c.max < candles[i - k].max || c.max <= candles[i + k].max) isHigh = false;
      if (c.min > candles[i - k].min || c.min >= candles[i + k].min) isLow = false;
    }
    if (isHigh) swings.push({ index: i, time: c.from, price: c.max, kind: 'HIGH' });
    if (isLow) swings.push({ index: i, time: c.from, price: c.min, kind: 'LOW' });
  }
  return swings;
}

function analyzeCandleDetail(
  candles: Candle[],
  atr: number,
  tickSize: number,
  formingCandleExcluded: boolean,
  ohlcValid: boolean,
  isClosed: boolean,
): {
  reading: CandlePatternInfo;
  detail: PriceActionCandleAnalysis;
} {
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2] ?? last;
  const prev2 = candles[candles.length - 3] ?? prev;
  const baseline = candles.slice(-21, -1);
  const avgBody =
    baseline.length > 0
      ? baseline.reduce((s, c) => s + Math.abs(c.close - c.open), 0) / baseline.length
      : Math.abs(prev.close - prev.open);
  const avgSpan =
    baseline.length > 0
      ? baseline.reduce((s, c) => s + Math.max(tickSize, c.max - c.min), 0) / baseline.length
      : Math.max(tickSize, prev.max - prev.min);

  const totalRange = Math.max(tickSize, last.max - last.min);
  const bodySize = Math.abs(last.close - last.open);
  const upperWickSize = Math.max(0, last.max - Math.max(last.open, last.close));
  const lowerWickSize = Math.max(0, Math.min(last.open, last.close) - last.min);

  const bodyToRangeRatio = Math.min(1, bodySize / totalRange);
  const bodyPercent = bodyToRangeRatio * 100;
  const upperWickPercent = (upperWickSize / totalRange) * 100;
  const lowerWickPercent = (lowerWickSize / totalRange) * 100;

  const isBull = last.close > last.open;
  const isBear = last.close < last.open;
  const direction: PriceActionCandleAnalysis['direction'] = isBull ? 'ALTA' : isBear ? 'BAIXA' : 'NEUTRO';
  const prevBull = prev.close > prev.open;
  const prevBear = prev.close < prev.open;
  const prevBody = Math.abs(prev.close - prev.open);
  const prev2Body = Math.abs(prev2.close - prev2.open);

  const isDoji = bodyPercent <= 14 || (bodySize <= tickSize * 1.5 && totalRange > tickSize * 3);
  const isGiantCandle =
    (atr > 0 && totalRange > atr * 2.55) ||
    (avgBody > tickSize && bodySize > avgBody * 2.85 && totalRange > Math.max(atr * 2.0, avgSpan * 2.2));

  const isCommandCandle =
    !isDoji &&
    !isGiantCandle &&
    bodyPercent >= 66 &&
    ((isBull && upperWickPercent <= 20 && lowerWickPercent <= 24) ||
      (isBear && lowerWickPercent <= 20 && upperWickPercent <= 24)) &&
    (avgBody <= 0 || bodySize >= avgBody * 1.15);

  const isRejectionCandle =
    !isGiantCandle &&
    ((lowerWickPercent >= 42 && upperWickPercent <= 24 && (isBull || bodyPercent <= 38)) ||
      (upperWickPercent >= 42 && lowerWickPercent <= 24 && (isBear || bodyPercent <= 38)));

  const isStrengthCandle =
    !isDoji &&
    !isGiantCandle &&
    bodyPercent >= 56 &&
    ((isBull && upperWickPercent <= 26) || (isBear && lowerWickPercent <= 26));

  // Count consecutive candles in the same direction
  let consecutiveSame = 0;
  for (let i = candles.length - 1; i >= 0; i--) {
    const c = candles[i];
    if (isBull && c.close > c.open) consecutiveSame += 1;
    else if (isBear && c.close < c.open) consecutiveSame += 1;
    else break;
  }

  const shrinkingMomentum = bodySize < prevBody * 0.65 && prevBody < prev2Body * 0.85;
  const isExhaustionCandle =
    isGiantCandle ||
    (consecutiveSame >= 5 && (shrinkingMomentum || bodyPercent < 42)) ||
    (consecutiveSame >= 4 && shrinkingMomentum && totalRange < avgSpan * 0.85);

  const bullishEngulfing =
    isBull &&
    prevBear &&
    last.close >= prev.open &&
    last.open <= prev.close &&
    bodySize > prevBody * 1.05;
  const bearishEngulfing =
    isBear &&
    prevBull &&
    last.close <= prev.open &&
    last.open >= prev.close &&
    bodySize > prevBody * 1.05;

  let name = isBull ? 'Vela Compradora' : isBear ? 'Vela Vendedora' : 'Vela Neutra';
  let bias: CandlePatternInfo['bias'] = direction;
  let classification: PriceActionCandleClassification = isBull ? 'ALTA' : isBear ? 'BAIXA' : 'NEUTRO';
  let sequencePattern = 'Vela isolada';

  if (isDoji) {
    name = 'Doji (Indecisão)';
    bias = 'NEUTRO';
    classification = 'DOJI';
    sequencePattern = 'Indecisão / equilíbrio entre compra e venda';
  } else if (isGiantCandle) {
    name = isBull ? 'Vela Gigante de Alta (Exaustão/Anomalia)' : 'Vela Gigante de Baixa (Exaustão/Anomalia)';
    bias = 'NEUTRO';
    classification = 'EXAUSTAO';
    sequencePattern = 'Expansão anómala (risco de correção/exaustão)';
  } else if (bullishEngulfing) {
    name = 'Engolfo de Alta';
    bias = 'ALTA';
    classification = isCommandCandle ? 'COMANDO' : 'FORCA';
    sequencePattern = 'Reversão compradora (Engolfo de Alta)';
  } else if (bearishEngulfing) {
    name = 'Engolfo de Baixa';
    bias = 'BAIXA';
    classification = isCommandCandle ? 'COMANDO' : 'FORCA';
    sequencePattern = 'Reversão vendedora (Engolfo de Baixa)';
  } else if (isRejectionCandle && lowerWickPercent >= upperWickPercent) {
    name = isBull ? 'Martelo / Rejeição Compradora' : 'Pin Bar de Rejeição Inferior';
    bias = 'ALTA';
    classification = 'REJEICAO';
    sequencePattern = 'Rejeição em pavio inferior';
  } else if (isRejectionCandle && upperWickPercent > lowerWickPercent) {
    name = isBear ? 'Estrela Cadente / Rejeição Vendedora' : 'Pin Bar de Rejeição Superior';
    bias = 'BAIXA';
    classification = 'REJEICAO';
    sequencePattern = 'Rejeição em pavio superior';
  } else if (isCommandCandle) {
    name = isBull ? 'Vela de Comando de Alta' : 'Vela de Comando de Baixa';
    bias = direction;
    classification = 'COMANDO';
    sequencePattern = consecutiveSame >= 2 ? 'Continuidade com Vela de Comando' : 'Vela de Comando dominante';
  } else if (isStrengthCandle) {
    name = isBull ? 'Vela de Força de Alta' : 'Vela de Força de Baixa';
    bias = direction;
    classification = 'FORCA';
    sequencePattern = consecutiveSame >= 2 ? 'Continuidade direcional' : 'Impulso comprador/vendedor';
  } else if (isExhaustionCandle) {
    name = 'Vela de Exaustão';
    bias = 'NEUTRO';
    classification = 'EXAUSTAO';
    sequencePattern = `Sequência prolongada (${consecutiveSame} velas) com perda de momentum`;
  }

  let momentumNote = 'Força estável nas últimas velas fechadas';
  if (isGiantCandle) {
    momentumNote = 'Vela gigante anómala (>2.5x ATR) — risco elevado de exaustão imediata';
  } else if (isExhaustionCandle || shrinkingMomentum) {
    momentumNote = 'Sequência mostra perda progressiva de força (exaustão)';
  } else if (isCommandCandle) {
    momentumNote = 'Corpo dominante com mínima sombra contrária (Vela de Comando)';
  } else if (bodySize > prevBody * 1.3 && bodyPercent >= 52) {
    momentumNote = 'Expansão clara de corpo e pressão direcional';
  }

  return {
    reading: {
      name,
      bias,
      bodyPercent: Number(bodyPercent.toFixed(1)),
      upperWickPercent: Number(upperWickPercent.toFixed(1)),
      lowerWickPercent: Number(lowerWickPercent.toFixed(1)),
      momentumNote,
    },
    detail: {
      candleTime: last.from,
      isClosed,
      formingCandleExcluded,
      ohlcValid,
      direction,
      classification,
      bodySize,
      totalRange,
      upperWickSize,
      lowerWickSize,
      bodyToRangeRatio: Number(bodyToRangeRatio.toFixed(3)),
      upperWickPercent: Number(upperWickPercent.toFixed(1)),
      lowerWickPercent: Number(lowerWickPercent.toFixed(1)),
      isDoji,
      isCommandCandle,
      isRejectionCandle,
      isStrengthCandle,
      isExhaustionCandle,
      isGiantCandle,
      sequencePattern,
    },
  };
}

function buildClusteredSrZones(
  candles: Candle[],
  swings: SwingPoint[],
  zoneTolerance: number,
  minBarsBetweenTests: number,
  precision: number,
): PriceZone[] {
  interface InternalZone extends PriceZone {
    lastCountedBarIndex: number;
    rejectionsCount: number;
    confirmedBreakoutsCount: number;
    falseBreakoutsCount: number;
    strengthScore: number;
  }

  const zones: InternalZone[] = [];
  const zoneHalfBand = zoneTolerance * 0.42;

  for (const s of swings) {
    const kind: PriceZone['kind'] = s.kind === 'LOW' ? 'SUPPORT' : 'RESISTANCE';
    const match = zones.find(
      (z) =>
        (z.kind === kind ||
          (kind === 'SUPPORT' && z.kind === 'DEMAND') ||
          (kind === 'RESISTANCE' && z.kind === 'SUPPLY')) &&
        Math.abs(z.midpoint - s.price) <= zoneTolerance,
    );

    if (match) {
      if (s.index - match.lastCountedBarIndex >= minBarsBetweenTests) {
        match.touches += 1;
        match.lastCountedBarIndex = s.index;
      }
      match.low = Math.min(match.low, s.price - zoneHalfBand * 0.6);
      match.high = Math.max(match.high, s.price + zoneHalfBand * 0.6);
      match.midpoint = (match.low + match.high) / 2;
      match.lastReactionTime = Math.max(match.lastReactionTime, s.time);
      if (match.touches >= 2) {
        match.kind = kind === 'SUPPORT' ? 'DEMAND' : 'SUPPLY';
      }
    } else {
      zones.push({
        kind,
        low: s.price - zoneHalfBand,
        high: s.price + zoneHalfBand,
        midpoint: s.price,
        touches: 1,
        lastReactionTime: s.time,
        lastCountedBarIndex: s.index,
        rejectionsCount: 1,
        confirmedBreakoutsCount: 0,
        falseBreakoutsCount: 0,
        minBarsBetweenTests,
        strengthScore: 40,
      });
    }
  }

  // Evaluate historical interactions per zone across last 60 candles (spaced by minBarsBetweenTests)
  const scanStart = Math.max(0, candles.length - 60);
  const lastCandleTime = candles[candles.length - 1]?.from ?? 0;

  for (const z of zones) {
    let rejections = 0;
    let confirmedBreakouts = 0;
    let falseBreakouts = 0;
    let distinctTests = 0;
    let lastTestIdx = -999;

    const isSupportSide = z.kind === 'SUPPORT' || z.kind === 'DEMAND';
    for (let i = scanStart; i < candles.length; i++) {
      const c = candles[i];
      const cSpan = Math.max(1e-9, c.max - c.min);
      const cBodyRatio = Math.abs(c.close - c.open) / cSpan;
      const touchesBand = isSupportSide
        ? c.min <= z.high && c.max >= z.low - zoneTolerance * 0.6
        : c.max >= z.low && c.min <= z.high + zoneTolerance * 0.6;

      if (!touchesBand) continue;
      if (i - lastTestIdx < minBarsBetweenTests) continue;

      if (isSupportSide) {
        if (c.close < z.low - zoneTolerance * 0.18 && cBodyRatio >= 0.45) {
          confirmedBreakouts += 1;
          lastTestIdx = i;
        } else if (c.min < z.low && c.close >= z.low) {
          falseBreakouts += 1;
          rejections += 1;
          distinctTests += 1;
          lastTestIdx = i;
        } else if (c.min <= z.high && c.close > z.midpoint) {
          rejections += 1;
          distinctTests += 1;
          lastTestIdx = i;
        }
      } else {
        if (c.close > z.high + zoneTolerance * 0.18 && cBodyRatio >= 0.45) {
          confirmedBreakouts += 1;
          lastTestIdx = i;
        } else if (c.max > z.high && c.close <= z.high) {
          falseBreakouts += 1;
          rejections += 1;
          distinctTests += 1;
          lastTestIdx = i;
        } else if (c.max >= z.low && c.close < z.midpoint) {
          rejections += 1;
          distinctTests += 1;
          lastTestIdx = i;
        }
      }
    }

    z.touches = Math.max(z.touches, distinctTests);
    z.rejectionsCount = rejections;
    z.confirmedBreakoutsCount = confirmedBreakouts;
    z.falseBreakoutsCount = falseBreakouts;
    if (z.touches >= 2 && rejections >= 1) {
      z.kind = isSupportSide ? 'DEMAND' : 'SUPPLY';
    }

    const recencyWeight =
      lastCandleTime > 0 && z.lastReactionTime >= candles[Math.max(0, candles.length - 18)].from ? 14 : 6;
    const rawStrength =
      22 +
      Math.min(36, z.touches * 11) +
      Math.min(24, rejections * 8) +
      Math.min(12, falseBreakouts * 6) +
      recencyWeight -
      Math.min(28, confirmedBreakouts * 12);
    z.strengthScore = Math.max(15, Math.min(100, Math.round(rawStrength)));
  }

  return zones
    .map((z) => ({
      kind: z.kind,
      high: Number(z.high.toFixed(precision)),
      low: Number(z.low.toFixed(precision)),
      midpoint: Number(z.midpoint.toFixed(precision)),
      touches: z.touches,
      lastReactionTime: z.lastReactionTime,
      rejectionsCount: z.rejectionsCount,
      confirmedBreakoutsCount: z.confirmedBreakoutsCount,
      falseBreakoutsCount: z.falseBreakoutsCount,
      minBarsBetweenTests: z.minBarsBetweenTests,
      strengthScore: z.strengthScore,
    }))
    .sort((a, b) => (b.strengthScore ?? 0) - (a.strengthScore ?? 0) || b.touches - a.touches)
    .slice(0, 10);
}

function detectLiquidityPools(
  candles: Candle[],
  swings: SwingPoint[],
  atr: number,
  tickSize: number,
): {
  pools: LiquidityPool[];
  sweepDetected: PriceActionSnapshot['liquiditySweepDetected'];
  fakeoutDetected: boolean;
} {
  const eqTol = Math.max(atr * 0.28, tickSize * 4);
  const pools: LiquidityPool[] = [];
  const highs = swings.filter((s) => s.kind === 'HIGH').slice(-8);
  const lows = swings.filter((s) => s.kind === 'LOW').slice(-8);

  for (const h of highs) {
    const existing = pools.find(
      (p) => (p.type === 'BSL' || p.type === 'EQH') && Math.abs(p.price - h.price) <= eqTol,
    );
    if (existing) {
      existing.touches += 1;
      existing.type = 'EQH';
      existing.price = (existing.price + h.price) / 2;
    } else {
      pools.push({ type: 'BSL', price: h.price, touches: 1, swept: false, rejectedAfterSweep: false });
    }
  }

  for (const l of lows) {
    const existing = pools.find(
      (p) => (p.type === 'SSL' || p.type === 'EQL') && Math.abs(p.price - l.price) <= eqTol,
    );
    if (existing) {
      existing.touches += 1;
      existing.type = 'EQL';
      existing.price = (existing.price + l.price) / 2;
    } else {
      pools.push({ type: 'SSL', price: l.price, touches: 1, swept: false, rejectedAfterSweep: false });
    }
  }

  const checkWindow = candles.slice(-3);
  const last = candles[candles.length - 1];
  let sweepDetected: PriceActionSnapshot['liquiditySweepDetected'] = 'NENHUM';
  let fakeoutDetected = false;

  for (const pool of pools) {
    for (const c of checkWindow) {
      if (pool.type === 'BSL' || pool.type === 'EQH') {
        if (c.max > pool.price + tickSize && c.close < pool.price) {
          pool.swept = true;
          const rejection = last.close <= pool.price && last.close <= last.open;
          pool.rejectedAfterSweep = rejection;
          sweepDetected = 'BSL_SWEEP';
          fakeoutDetected = true;
        }
      } else {
        if (c.min < pool.price - tickSize && c.close > pool.price) {
          pool.swept = true;
          const rejection = last.close >= pool.price && last.close >= last.open;
          pool.rejectedAfterSweep = rejection;
          sweepDetected = 'SSL_SWEEP';
          fakeoutDetected = true;
        }
      }
    }
  }

  return { pools, sweepDetected, fakeoutDetected };
}

function detectOrderBlocks(candles: Candle[], atr: number, tickSize: number): OrderBlockZone[] {
  const obs: OrderBlockZone[] = [];
  const minDisplacement = Math.max(atr * 1.4, tickSize * 6);
  const start = Math.max(1, candles.length - 60);

  for (let i = start; i < candles.length - 3; i++) {
    const base = candles[i];
    const c1 = candles[i + 1];
    const c2 = candles[i + 2];

    if (base.close < base.open) {
      const impulseUp = Math.max(c1.close, c2.close) - base.open;
      const bodyRatio1 = Math.abs(c1.close - c1.open) / Math.max(tickSize, c1.max - c1.min);
      if (c1.close > c1.open && impulseUp >= minDisplacement && bodyRatio1 >= 0.5) {
        let mitigated = false;
        let invalidated = false;
        for (let j = i + 3; j < candles.length; j++) {
          if (candles[j].close < base.min) {
            invalidated = true;
            break;
          }
          if (candles[j].min <= base.max && candles[j].close >= base.min) {
            mitigated = true;
          }
        }
        if (!invalidated) {
          obs.push({
            type: 'BULLISH_OB',
            high: Math.max(base.open, base.close),
            low: base.min,
            candleTime: base.from,
            mitigated,
            displacementAtr: Number((impulseUp / Math.max(atr, tickSize)).toFixed(2)),
          });
        }
      }
    }

    if (base.close > base.open) {
      const impulseDown = base.open - Math.min(c1.close, c2.close);
      const bodyRatio1 = Math.abs(c1.close - c1.open) / Math.max(tickSize, c1.max - c1.min);
      if (c1.close < c1.open && impulseDown >= minDisplacement && bodyRatio1 >= 0.5) {
        let mitigated = false;
        let invalidated = false;
        for (let j = i + 3; j < candles.length; j++) {
          if (candles[j].close > base.max) {
            invalidated = true;
            break;
          }
          if (candles[j].max >= base.min && candles[j].close <= base.max) {
            mitigated = true;
          }
        }
        if (!invalidated) {
          obs.push({
            type: 'BEARISH_OB',
            high: base.max,
            low: Math.min(base.open, base.close),
            candleTime: base.from,
            mitigated,
            displacementAtr: Number((impulseDown / Math.max(atr, tickSize)).toFixed(2)),
          });
        }
      }
    }
  }

  return obs.slice(-6);
}

function detectFairValueGaps(candles: Candle[], atr: number, tickSize: number): FairValueGapZone[] {
  const fvgs: FairValueGapZone[] = [];
  const minGap = Math.max(atr * 0.14, tickSize * 2);
  const start = Math.max(2, candles.length - 50);

  for (let i = start; i < candles.length; i++) {
    const c0 = candles[i - 2];
    const c2 = candles[i];

    if (c2.min - c0.max >= minGap) {
      let mitigated = false;
      for (let j = i + 1; j < candles.length; j++) {
        if (candles[j].min <= c0.max) {
          mitigated = true;
          break;
        }
      }
      if (!mitigated) {
        fvgs.push({
          type: 'BULLISH_FVG',
          top: c2.min,
          bottom: c0.max,
          candleTime: candles[i - 1].from,
          mitigated: false,
        });
      }
    }

    if (c0.min - c2.max >= minGap) {
      let mitigated = false;
      for (let j = i + 1; j < candles.length; j++) {
        if (candles[j].max >= c0.min) {
          mitigated = true;
          break;
        }
      }
      if (!mitigated) {
        fvgs.push({
          type: 'BEARISH_FVG',
          top: c0.min,
          bottom: c2.max,
          candleTime: candles[i - 1].from,
          mitigated: false,
        });
      }
    }
  }

  return fvgs.slice(-6);
}

export function analyzePriceAction(params: {
  asset?: string;
  candles: Candle[];
  atr: number;
  timeframeSeconds: number;
  durationMinutes: number;
  auxEma9: number;
  auxEma21: number;
  auxRsi14: number;
  auxMacdHist: number;
  volatilityState: 'IDEAL' | 'BAIXA' | 'EXTREMA';
  dataFresh: boolean;
  minConfidence: number;
  closedCandlesOnly?: boolean;
  formingCandleExcluded?: boolean;
  serverTimestampSec?: number;
  validatedSampleRatePercent?: number | null;
  validatedSampleSize?: number;
}): {
  priceAction: PriceActionSnapshot;
  direction: TradeDirection | 'AGUARDAR';
  confidenceScore: number;
  confirmedReasons: string[];
  rejectionReasons: string[];
} {
  const {
    asset,
    candles: rawCandles,
    atr: rawAtr,
    timeframeSeconds,
    durationMinutes,
    auxEma9,
    auxEma21,
    auxRsi14,
    auxMacdHist,
    volatilityState,
    dataFresh,
    minConfidence,
    closedCandlesOnly = true,
    formingCandleExcluded: preExcluded = false,
    serverTimestampSec,
    validatedSampleRatePercent = null,
    validatedSampleSize = 0,
  } = params;

  const tfProfile = getTimeframeProfile(timeframeSeconds);
  const sortedRaw = [...rawCandles].sort((a, b) => a.from - b.from);
  const ohlcCheck = validateOhlcCandles(sortedRaw);

  // Explicit guard against unclosed forming candles when serverTimestampSec is known
  let formingCandleExcluded = preExcluded;
  let closedCandles = sortedRaw;
  let unclosedOnlyBlocked = false;
  if (sortedRaw.length > 0 && serverTimestampSec !== undefined) {
    const rawLast = sortedRaw[sortedRaw.length - 1];
    const isLastForming =
      rawLast.to > serverTimestampSec + 1 || serverTimestampSec - rawLast.from < timeframeSeconds - 2;
    if (isLastForming) {
      if (sortedRaw.length >= 2) {
        closedCandles = sortedRaw.slice(0, -1);
        formingCandleExcluded = true;
      } else {
        unclosedOnlyBlocked = true;
      }
    }
  }

  const { decimalPrecision, tickSize } = detectInstrumentPrecision(closedCandles.length > 0 ? closedCandles : sortedRaw, asset);
  const effectiveAtr = Math.max(
    Number.isFinite(rawAtr) && rawAtr > 0 ? rawAtr : 0,
    tickSize * 4,
  );
  const zoneTolerance = Math.max(effectiveAtr * tfProfile.zoneAtrMult, tickSize * 6);

  const fallbackCandle: Candle = closedCandles[closedCandles.length - 1] ?? {
    from: 0,
    to: timeframeSeconds,
    open: 1,
    close: 1,
    min: 1,
    max: 1,
    volume: 0,
  };

  const expirationCompatible = tfProfile.compatibleExpirations.includes(durationMinutes);

  // Early hard guard for invalid / insufficient / unclosed data
  if (!ohlcCheck.valid || unclosedOnlyBlocked || !closedCandlesOnly || closedCandles.length < 40) {
    const holdReason = !ohlcCheck.valid
      ? ohlcCheck.reason || 'Dados OHLC incompletos ou inválidos.'
      : unclosedOnlyBlocked || !closedCandlesOnly
        ? 'Vela atual ainda em formação sem fecho confirmado — entrada bloqueada.'
        : `Histórico insuficiente de velas fechadas (${closedCandles.length}/40 mín.).`;

    const emptyDetail = analyzeCandleDetail(
      [fallbackCandle],
      effectiveAtr,
      tickSize,
      formingCandleExcluded,
      ohlcCheck.valid,
      closedCandlesOnly && !unclosedOnlyBlocked,
    );

    const scoreBreakdown: PriceActionScoreBreakdown = {
      zoneQuality: 0,
      candleConfirmation: 0,
      marketStructure: 0,
      trendContext: 0,
      riskAndRoom: 0,
      internalModulesConfluence: 0,
      totalTechnicalQuality: 0,
      isProbabilityEstimate: false,
      validatedWinRateEstimatePercent: null,
      sampleSize: validatedSampleSize,
    };

    const moduleReport: PriceActionModuleReport = {
      decision: 'HOLD',
      approved: false,
      triggerGroup: 'NENHUM',
      patternIdentified: 'Sem padrão (dados inválidos/insuficientes)',
      zoneAnalyzed: 'Nenhuma zona válida',
      analyzedZoneDetail: null,
      proposedDirection: 'HOLD',
      technicalQualityScore: 0,
      scoreBreakdown,
      candleStateLabel: unclosedOnlyBlocked || !closedCandlesOnly ? 'Vela em formação (não confirmada)' : 'Dados insuficientes/incompletos',
      candleAnalysis: emptyDetail.detail,
      timeframeLabel: tfProfile.label,
      timeframeSeconds,
      configuredExpirationMinutes: durationMinutes,
      expirationCompatible,
      marketFilterPassed: false,
      holdReason,
      technicalReason: holdReason,
      otherModulesConfirmations: [],
      analysisDataUsed: {
        candlesAnalyzed: closedCandles.length,
        closedCandlesOnly,
        formingCandleExcluded,
        atr14: effectiveAtr,
        adaptiveZoneTolerance: zoneTolerance,
        decimalPrecision,
        marketCondition: 'INDEFINIDO',
        activeZonesCount: 0,
      },
    };

    const emptySnap: PriceActionSnapshot = {
      marketState: 'CONSOLIDAÇÃO',
      structureTag: 'LATERAL',
      bosDirection: 'NENHUM',
      chochDirection: 'NENHUM',
      legNature: 'EQUILÍBRIO',
      buyerSellerBalance: holdReason,
      premiumDiscountZone: 'EQUILÍBRIO',
      rangePositionPercent: 50,
      trendlineState: 'SEM LINHA CLARA',
      liquiditySweepDetected: 'NENHUM',
      fakeoutDetected: false,
      retestDetected: false,
      nearestBSL: fallbackCandle.max,
      nearestSSL: fallbackCandle.min,
      orderBlocks: [],
      fairValueGaps: [],
      liquidityPools: [],
      keyZones: [],
      candleReading: emptyDetail.reading,
      decisionChecks: [],
      explanation: {
        whatPriceIsDoing: holdReason,
        currentStructure: 'Indefinida',
        liquidityLocation: 'Indefinida',
        testedZone: 'Nenhuma',
        identifiedConfirmation: 'Nenhuma',
        decisionSummary: `HOLD (Qualidade 0/100): ${holdReason}`,
      },
      moduleReport,
    };

    return {
      priceAction: emptySnap,
      direction: 'AGUARDAR',
      confidenceScore: 0,
      confirmedReasons: [],
      rejectionReasons: [holdReason],
    };
  }

  const last = closedCandles[closedCandles.length - 1];
  const prev = closedCandles[closedCandles.length - 2];
  const price = last.close;
  const swings = findSwings(closedCandles, tfProfile.swingLookbackBars);
  const swingHighs = swings.filter((s) => s.kind === 'HIGH');
  const swingLows = swings.filter((s) => s.kind === 'LOW');

  // Structural classification
  const h1 = swingHighs[swingHighs.length - 2]?.price;
  const h2 = swingHighs[swingHighs.length - 1]?.price;
  const l1 = swingLows[swingLows.length - 2]?.price;
  const l2 = swingLows[swingLows.length - 1]?.price;

  let structureTag: PriceActionSnapshot['structureTag'] = 'LATERAL';
  let marketState: PriceActionSnapshot['marketState'] = 'CONSOLIDAÇÃO';

  if (h1 !== undefined && h2 !== undefined && l1 !== undefined && l2 !== undefined) {
    if (h2 > h1 + tickSize && l2 > l1 + tickSize) {
      structureTag = 'HH/HL';
      marketState = 'TENDÊNCIA DE ALTA';
    } else if (h2 < h1 - tickSize && l2 < l1 - tickSize) {
      structureTag = 'LH/LL';
      marketState = 'TENDÊNCIA DE BAIXA';
    } else if ((h2 > h1 && l2 < l1) || (h2 < h1 && l2 > l1)) {
      structureTag = 'TRANSIÇÃO';
      marketState = 'REVERSÃO PROVÁVEL';
    }
  }

  // Sudden structural break / whipsaw detection (expanding broadening chaos in last 5 bars)
  const recentCloses = closedCandles.slice(-3).map((c) => c.close);
  const last4Bars = closedCandles.slice(-4);
  const brokeHighRecently = h2 !== undefined && last4Bars.some((c) => c.close > h2 + zoneTolerance * 0.15);
  const brokeLowRecently = l2 !== undefined && last4Bars.some((c) => c.close < l2 - zoneTolerance * 0.15);
  const whipsawStructure = brokeHighRecently && brokeLowRecently;

  let bosDirection: PriceActionSnapshot['bosDirection'] = 'NENHUM';
  let chochDirection: PriceActionSnapshot['chochDirection'] = 'NENHUM';

  if (!whipsawStructure) {
    if (h2 !== undefined && recentCloses.some((c) => c > h2 + tickSize)) {
      if (structureTag === 'LH/LL') {
        chochDirection = 'ALTA';
        marketState = 'REVERSÃO PROVÁVEL';
      } else {
        bosDirection = 'ALTA';
      }
    }
    if (l2 !== undefined && recentCloses.some((c) => c < l2 - tickSize)) {
      if (structureTag === 'HH/HL') {
        chochDirection = 'BAIXA';
        marketState = 'REVERSÃO PROVÁVEL';
      } else {
        bosDirection = 'BAIXA';
      }
    }
  }

  // Leg nature & buyer/seller balance
  const last5 = closedCandles.slice(-5);
  const avgBody5 = last5.reduce((s, c) => s + Math.abs(c.close - c.open), 0) / last5.length;
  const avgSpan5 = last5.reduce((s, c) => s + Math.max(tickSize, c.max - c.min), 0) / last5.length;
  const bullBodies = last5.filter((c) => c.close > c.open).reduce((s, c) => s + (c.close - c.open), 0);
  const bearBodies = last5.filter((c) => c.close < c.open).reduce((s, c) => s + (c.open - c.close), 0);

  let legNature: PriceActionSnapshot['legNature'] = 'EQUILÍBRIO';
  if (avgBody5 >= effectiveAtr * 0.6 && avgBody5 / Math.max(tickSize, avgSpan5) >= 0.5) {
    legNature = 'IMPULSIVO';
  } else if (avgBody5 <= effectiveAtr * 0.35) {
    legNature = 'CORRETIVO';
  }

  const buyerSellerBalance =
    bullBodies > bearBodies * 1.25
      ? 'Compradores dominantes nas últimas 5 velas'
      : bearBodies > bullBodies * 1.25
        ? 'Vendedores dominantes nas últimas 5 velas'
        : 'Força equilibrada entre compradores e vendedores';

  let trendlineState: PriceActionSnapshot['trendlineState'] = 'SEM LINHA CLARA';
  if (l1 !== undefined && l2 !== undefined && l2 > l1 && price >= l2) {
    trendlineState = 'LTA ATIVA';
  } else if (h1 !== undefined && h2 !== undefined && h2 < h1 && price <= h2) {
    trendlineState = 'LTB ATIVA';
  }

  // Dealing range & compression check
  const rangeWindow = closedCandles.slice(-45);
  const rangeHigh = Math.max(...rangeWindow.map((c) => c.max));
  const rangeLow = Math.min(...rangeWindow.map((c) => c.min));
  const rangeSpan = Math.max(tickSize, rangeHigh - rangeLow);
  const rangePositionPercent = Number((((price - rangeLow) / rangeSpan) * 100).toFixed(1));
  const premiumDiscountZone: PriceActionSnapshot['premiumDiscountZone'] =
    rangePositionPercent >= 56
      ? 'PREMIUM'
      : rangePositionPercent <= 44
        ? 'DISCOUNT'
        : 'EQUILÍBRIO';

  // Lateral compression / sideways chop check on last 14 candles
  const chopWindow = closedCandles.slice(-14);
  const chopHigh = Math.max(...chopWindow.map((c) => c.max));
  const chopLow = Math.min(...chopWindow.map((c) => c.min));
  const chopSpan = chopHigh - chopLow;
  const dojiCountLast6 = closedCandles
    .slice(-6)
    .filter((c) => Math.abs(c.close - c.open) / Math.max(tickSize, c.max - c.min) <= 0.18).length;
  let colorFlips = 0;
  for (let i = 1; i < chopWindow.length; i++) {
    const dirA = Math.sign(chopWindow[i - 1].close - chopWindow[i - 1].open);
    const dirB = Math.sign(chopWindow[i].close - chopWindow[i].open);
    if (dirA !== 0 && dirB !== 0 && dirA !== dirB) colorFlips += 1;
  }
  const tightLateralCompression =
    (chopSpan <= effectiveAtr * 2.15 || (colorFlips >= 8 && structureTag === 'LATERAL')) &&
    bosDirection === 'NENHUM' &&
    chochDirection === 'NENHUM';

  // Component 2: Clustered S&R zones + Liquidity/OB/FVG
  const keyZones = buildClusteredSrZones(
    closedCandles,
    swings,
    zoneTolerance,
    tfProfile.minBarsBetweenTests,
    decimalPrecision,
  );
  const { pools: liquidityPools, sweepDetected, fakeoutDetected } = detectLiquidityPools(
    closedCandles,
    swings,
    effectiveAtr,
    tickSize,
  );
  const orderBlocks = detectOrderBlocks(closedCandles, effectiveAtr, tickSize);
  const fairValueGaps = detectFairValueGaps(closedCandles, effectiveAtr, tickSize);
  const candleAnalysisResult = analyzeCandleDetail(
    closedCandles,
    effectiveAtr,
    tickSize,
    formingCandleExcluded,
    ohlcCheck.valid,
    true,
  );
  const candleReading = candleAnalysisResult.reading;
  const candleDetail = candleAnalysisResult.detail;

  // Liquidity distances
  const bslCandidates = liquidityPools.filter((p) => (p.type === 'BSL' || p.type === 'EQH') && p.price > price);
  const sslCandidates = liquidityPools.filter((p) => (p.type === 'SSL' || p.type === 'EQL') && p.price < price);
  const nearestBSL = bslCandidates.length > 0 ? Math.min(...bslCandidates.map((p) => p.price)) : rangeHigh;
  const nearestSSL = sslCandidates.length > 0 ? Math.max(...sslCandidates.map((p) => p.price)) : rangeLow;

  // Identify closest relevant Support/Demand and Resistance/Supply zones
  const zoneProximity = Math.max(zoneTolerance * 1.15, effectiveAtr * 0.55);
  const supportZones = keyZones.filter((z) => z.kind === 'SUPPORT' || z.kind === 'DEMAND');
  const resistanceZones = keyZones.filter((z) => z.kind === 'RESISTANCE' || z.kind === 'SUPPLY');

  const nearSupportZone =
    supportZones
      .filter((z) => price <= z.high + zoneProximity && price >= z.low - zoneProximity * 0.55 && (last.min <= z.high + zoneTolerance * 0.5 || prev.min <= z.high + zoneTolerance * 0.5))
      .sort((a, b) => (b.strengthScore ?? 0) - (a.strengthScore ?? 0) || Math.abs(price - a.midpoint) - Math.abs(price - b.midpoint))[0] ??
    undefined;

  const nearResistanceZone =
    resistanceZones
      .filter((z) => price >= z.low - zoneProximity && price <= z.high + zoneProximity * 0.55 && (last.max >= z.low - zoneTolerance * 0.5 || prev.max >= z.low - zoneTolerance * 0.5))
      .sort((a, b) => (b.strengthScore ?? 0) - (a.strengthScore ?? 0) || Math.abs(price - a.midpoint) - Math.abs(price - b.midpoint))[0] ??
    undefined;

  const nearBullOB = orderBlocks.find(
    (ob) => ob.type === 'BULLISH_OB' && price <= ob.high + zoneProximity && price >= ob.low - zoneProximity * 0.5,
  );
  const nearBearOB = orderBlocks.find(
    (ob) => ob.type === 'BEARISH_OB' && price >= ob.low - zoneProximity && price <= ob.high + zoneProximity * 0.5,
  );
  const nearBullFVG = fairValueGaps.find(
    (f) => f.type === 'BULLISH_FVG' && price <= f.top + zoneProximity && price >= f.bottom - zoneProximity * 0.4,
  );
  const nearBearFVG = fairValueGaps.find(
    (f) => f.type === 'BEARISH_FVG' && price >= f.bottom - zoneProximity && price <= f.top + zoneProximity * 0.4,
  );

  // Explicit Breakout vs False Breakout vs Rejection distinction on identified zones
  const brokenResistanceZone = resistanceZones.find(
    (z) =>
      last.close > z.high + zoneTolerance * 0.2 &&
      last.open <= z.high + zoneTolerance * 0.65 &&
      last.close > last.open &&
      candleDetail.bodyToRangeRatio >= 0.48,
  );
  const brokenSupportZone = supportZones.find(
    (z) =>
      last.close < z.low - zoneTolerance * 0.2 &&
      last.open >= z.low - zoneTolerance * 0.65 &&
      last.close < last.open &&
      candleDetail.bodyToRangeRatio >= 0.48,
  );

  // False breakout: candle wicked beyond S/R zone (or pool) and closed back inside / rejecting the breakout
  const falseBullBreakout =
    resistanceZones.some((z) => last.max > z.high + zoneTolerance * 0.15 && last.close <= z.high) ||
    sweepDetected === 'BSL_SWEEP';
  const falseBearBreakout =
    supportZones.some((z) => last.min < z.low - zoneTolerance * 0.15 && last.close >= z.low) ||
    sweepDetected === 'SSL_SWEEP';

  // Prior bar broke out, current bar retests and confirms continuity
  const prevBrokeResistance = resistanceZones.find(
    (z) =>
      prev.close > z.high + zoneTolerance * 0.15 &&
      last.min <= z.high + zoneTolerance * 0.65 &&
      last.close > z.high &&
      last.close > last.open &&
      candleDetail.bodyToRangeRatio >= 0.42,
  );
  const prevBrokeSupport = supportZones.find(
    (z) =>
      prev.close < z.low - zoneTolerance * 0.15 &&
      last.max >= z.low - zoneTolerance * 0.65 &&
      last.close < z.low &&
      last.close < last.open &&
      candleDetail.bodyToRangeRatio >= 0.42,
  );
  const retestDetected = Boolean(prevBrokeResistance || prevBrokeSupport);

  // Opposite zone room calculation
  const opposingResistanceAbove = resistanceZones
    .filter((z) => z.low > price)
    .sort((a, b) => a.low - b.low)[0];
  const opposingSupportBelow = supportZones
    .filter((z) => z.high < price)
    .sort((a, b) => b.high - a.high)[0];

  const nearestBslObstacle = bslCandidates.length > 0 ? Math.min(...bslCandidates.map((p) => p.price)) : null;
  const roomUpPrice = Math.min(
    nearestBslObstacle !== null && nearestBslObstacle > price ? nearestBslObstacle - price : Infinity,
    opposingResistanceAbove ? opposingResistanceAbove.low - price : Infinity,
  );
  const effectiveRoomUp = Number.isFinite(roomUpPrice) ? Math.max(0, roomUpPrice) : effectiveAtr * 2.2;

  const nearestSslObstacle = sslCandidates.length > 0 ? Math.max(...sslCandidates.map((p) => p.price)) : null;
  const roomDownPrice = Math.min(
    nearestSslObstacle !== null && nearestSslObstacle < price ? price - nearestSslObstacle : Infinity,
    opposingSupportBelow ? price - opposingSupportBelow.high : Infinity,
  );
  const effectiveRoomDown = Number.isFinite(roomDownPrice) ? Math.max(0, roomDownPrice) : effectiveAtr * 2.2;

  // Component 1: Comprehensive Market Condition Filters -> block cleanly with HOLD
  const recent4AvgSpan =
    closedCandles.slice(-4).reduce((s, c) => s + Math.max(tickSize, c.max - c.min), 0) / 4;
  const abnormallyLowVol =
    volatilityState === 'BAIXA' || recent4AvgSpan < Math.max(tickSize * 2.2, effectiveAtr * 0.25);
  const abnormallyHighVol =
    volatilityState === 'EXTREMA' ||
    (effectiveAtr > tickSize * 2 && recent4AvgSpan > effectiveAtr * 2.45);
  const highIndecisionChop =
    candleDetail.isDoji || (dojiCountLast6 >= 3 && Math.abs(last.close - last.open) < effectiveAtr * 0.35);

  const marketFilterBlockers: string[] = [];
  if (!dataFresh) {
    marketFilterBlockers.push('Dados de mercado desatualizados ou atrasados frente ao relógio da corretora.');
  }
  if (!expirationCompatible) {
    marketFilterBlockers.push(
      `Expiração configurada (${durationMinutes}m) incompatível com o timeframe ${tfProfile.label} — mantendo configuração fixa em HOLD.`,
    );
  }
  if (abnormallyLowVol) {
    marketFilterBlockers.push('Volatilidade extremamente baixa / mercado sem deslocamento útil.');
  }
  if (candleDetail.isGiantCandle) {
    marketFilterBlockers.push('Vela gigante anómala detetada (>2.5x ATR) — risco imediato de correção.');
  }
  if (abnormallyHighVol) {
    marketFilterBlockers.push('Volatilidade anormalmente alta / picos erráticos (risco elevado de ruído).');
  }
  if (whipsawStructure) {
    marketFilterBlockers.push('Mudança brusca de estrutura (rompimento simultâneo de topo e fundo recente / whipsaw).');
  }
  if (candleDetail.isExhaustionCandle) {
    marketFilterBlockers.push('Movimento prolongado com sinais claros de exaustão.');
  }
  if (highIndecisionChop) {
    marketFilterBlockers.push(
      candleDetail.isDoji
        ? 'Vela de fechamento é Doji/indecisão — proibida entrada sem definição direcional.'
        : 'Sequência excessiva de Dojis / indecisão nas últimas velas.',
    );
  }
  if (tightLateralCompression && !nearSupportZone && !nearResistanceZone) {
    marketFilterBlockers.push('Mercado lateral comprimido sem direção clara nem teste limpo de zona extrema.');
  }

  const marketFilterPassed = marketFilterBlockers.length === 0;

  // Component 3: Evaluate the 3 distinct Trigger Groups for CALL and PUT
  const evaluateDirection = (dir: TradeDirection) => {
    const isCall = dir === 'CALL';

    // Trigger Group A: REJEIÇÃO EM ZONA (suporte -> CALL, resistência -> PUT)
    const targetZone = isCall ? nearSupportZone : nearResistanceZone;
    const zoneHasNoConfirmedBreakout = isCall ? !brokenSupportZone : !brokenResistanceZone;
    const rejectionCandleAligned =
      (candleDetail.isRejectionCandle && candleReading.bias === (isCall ? 'ALTA' : 'BAIXA')) ||
      (isCall
        ? last.close > last.open &&
          candleDetail.lowerWickPercent >= 32 &&
          targetZone !== undefined &&
          last.min <= targetZone.high + zoneTolerance * 0.25 &&
          last.close >= targetZone.midpoint
        : last.close < last.open &&
          candleDetail.upperWickPercent >= 32 &&
          targetZone !== undefined &&
          last.max >= targetZone.low - zoneTolerance * 0.25 &&
          last.close <= targetZone.midpoint);
    const sweepRejectionAligned = isCall ? sweepDetected === 'SSL_SWEEP' : sweepDetected === 'BSL_SWEEP';

    const triggerRejectionValid = Boolean(
      targetZone &&
        targetZone.touches >= 1 &&
        zoneHasNoConfirmedBreakout &&
        (rejectionCandleAligned || sweepRejectionAligned) &&
        candleReading.bias === (isCall ? 'ALTA' : 'BAIXA'),
    );

    // Trigger Group B: VELA DE COMANDO (corpo dominante, direção confirmada, estrutura compatível, espaço livre, sem exaustão)
    const structureCompatible = isCall
      ? marketState === 'TENDÊNCIA DE ALTA' || bosDirection === 'ALTA' || chochDirection === 'ALTA'
      : marketState === 'TENDÊNCIA DE BAIXA' || bosDirection === 'BAIXA' || chochDirection === 'BAIXA';

    const roomAtr = (isCall ? effectiveRoomUp : effectiveRoomDown) / effectiveAtr;
    const roomClearForCommand =
      (isCall ? !nearResistanceZone || Boolean(brokenResistanceZone) : !nearSupportZone || Boolean(brokenSupportZone)) &&
      roomAtr >= tfProfile.minRoomAtr;

    const triggerCommandValid = Boolean(
      (candleDetail.isCommandCandle || (candleDetail.isStrengthCandle && candleDetail.bodyToRangeRatio >= 0.62)) &&
        candleDetail.direction === (isCall ? 'ALTA' : 'BAIXA') &&
        !candleDetail.isExhaustionCandle &&
        !candleDetail.isGiantCandle &&
        structureCompatible &&
        roomClearForCommand,
    );

    // Trigger Group C: ROMPIMENTO E CONTINUIDADE (fecho confirmado fora da zona OU reteste + continuidade, bloqueando falso rompimento)
    const breakoutZone = isCall
      ? brokenResistanceZone ?? prevBrokeResistance
      : brokenSupportZone ?? prevBrokeSupport;
    const falseBreakoutConflict = isCall ? falseBullBreakout && !brokenResistanceZone : falseBearBreakout && !brokenSupportZone;
    const triggerBreakoutValid = Boolean(
      breakoutZone &&
        !falseBreakoutConflict &&
        candleDetail.direction === (isCall ? 'ALTA' : 'BAIXA') &&
        !candleDetail.isExhaustionCandle &&
        !candleDetail.isGiantCandle &&
        (isCall ? marketState !== 'TENDÊNCIA DE BAIXA' || chochDirection === 'ALTA' : marketState !== 'TENDÊNCIA DE ALTA' || chochDirection === 'BAIXA') &&
        roomAtr >= tfProfile.minRoomAtr * 0.75,
    );

    // Strictly choose distinct trigger group (never mix rejection with breakout)
    let triggerGroup: PriceActionTriggerGroup = 'NENHUM';
    let patternIdentified = candleReading.name;
    let activeZone: PriceZone | undefined = targetZone ?? breakoutZone;

    if (triggerBreakoutValid) {
      triggerGroup = 'ROMPIMENTO_CONTINUIDADE';
      activeZone = breakoutZone;
      patternIdentified = prevBrokeResistance || prevBrokeSupport
        ? `Reteste e Continuidade (${candleReading.name})`
        : `Rompimento Confirmado (${candleReading.name})`;
    } else if (triggerRejectionValid) {
      triggerGroup = 'REJEICAO';
      activeZone = targetZone;
      patternIdentified = sweepRejectionAligned
        ? `Rejeição após Sweep em ${targetZone?.kind ?? 'Zona'} (${candleReading.name})`
        : `Rejeição em ${targetZone?.kind ?? 'Zona'} (${candleReading.name})`;
    } else if (triggerCommandValid) {
      triggerGroup = 'VELA_DE_COMANDO';
      patternIdentified = `${candleReading.name} (${candleReading.bodyPercent}% corpo)`;
    }

    // Check contradictory signals: e.g. trying to CALL right under strong resistance without breakout, or PUT right above strong support without breakout
    const blockedByOpposingZone =
      triggerGroup === 'NENHUM'
        ? false
        : isCall
          ? Boolean(nearResistanceZone && !brokenResistanceZone && triggerGroup !== 'ROMPIMENTO_CONTINUIDADE')
          : Boolean(nearSupportZone && !brokenSupportZone && triggerGroup !== 'ROMPIMENTO_CONTINUIDADE');

    // Verifiable Technical Quality Score Breakdown (0..90 here + 0..10 internalModulesConfluence in StrategyOrchestrator)
    // 1. Zone quality (0..20)
    const refZoneStrength = activeZone?.strengthScore ?? (nearBullOB || nearBearOB ? 72 : 0);
    const poiBonus = isCall
      ? (nearBullOB ? 4 : 0) + (nearBullFVG ? 3 : 0) + (premiumDiscountZone === 'DISCOUNT' ? 3 : 0)
      : (nearBearOB ? 4 : 0) + (nearBearFVG ? 3 : 0) + (premiumDiscountZone === 'PREMIUM' ? 3 : 0);
    const zoneQuality = activeZone
      ? Math.min(20, Math.round((refZoneStrength / 100) * 16) + Math.min(4, poiBonus))
      : Math.min(14, poiBonus + (structureCompatible ? 4 : 0));

    // 2. Candle confirmation (0..20)
    let candleConfirmation = 0;
    if (candleDetail.direction === (isCall ? 'ALTA' : 'BAIXA') && !candleDetail.isDoji && !candleDetail.isGiantCandle) {
      candleConfirmation += 8;
      if (triggerGroup === 'VELA_DE_COMANDO' || candleDetail.isCommandCandle) candleConfirmation += 10;
      else if (triggerGroup === 'REJEICAO' && candleDetail.isRejectionCandle) candleConfirmation += 10;
      else if (triggerGroup === 'ROMPIMENTO_CONTINUIDADE' && candleDetail.bodyToRangeRatio >= 0.5) candleConfirmation += 9;
      else if (candleDetail.isStrengthCandle) candleConfirmation += 7;
      if (!candleDetail.isExhaustionCandle) candleConfirmation += 2;
    }
    candleConfirmation = Math.min(20, candleConfirmation);

    // 3. Market structure (0..20)
    let marketStructureScore = 0;
    if (structureCompatible) marketStructureScore += 12;
    else if (marketState === 'CONSOLIDAÇÃO' && triggerGroup === 'REJEICAO' && (activeZone?.touches ?? 0) >= 2) {
      marketStructureScore += 10;
    }
    if ((isCall && (bosDirection === 'ALTA' || chochDirection === 'ALTA')) || (!isCall && (bosDirection === 'BAIXA' || chochDirection === 'BAIXA'))) {
      marketStructureScore += 8;
    } else if (!whipsawStructure) {
      marketStructureScore += 4;
    }
    marketStructureScore = Math.min(20, marketStructureScore);

    // 4. Trend & Auxiliary Context (0..15)
    const emaAligned = isCall ? auxEma9 >= auxEma21 : auxEma9 <= auxEma21;
    const rsiHealthy = isCall ? auxRsi14 >= 42 && auxRsi14 <= 70 : auxRsi14 >= 30 && auxRsi14 <= 58;
    const macdAligned = isCall ? auxMacdHist >= 0 : auxMacdHist <= 0;
    const trendContext = Math.min(
      15,
      (emaAligned ? 6 : 0) + (rsiHealthy ? 5 : 0) + (macdAligned ? 4 : 0),
    );

    // 5. Risk & Room to Opposing Target (0..15)
    const riskAndRoom =
      roomAtr >= 1.8 ? 15 : roomAtr >= 1.2 ? 12 : roomAtr >= tfProfile.minRoomAtr ? 9 : 2;

    // 6. Internal modules confluence starts with Price Action internal check (0..10 finalized in StrategyOrchestrator)
    const baseInternalConfluence = triggerGroup !== 'NENHUM' ? 5 : 2;

    const totalScore = Math.min(
      100,
      zoneQuality + candleConfirmation + marketStructureScore + trendContext + riskAndRoom + baseInternalConfluence,
    );

    const scoreBreakdown: PriceActionScoreBreakdown = {
      zoneQuality,
      candleConfirmation,
      marketStructure: marketStructureScore,
      trendContext,
      riskAndRoom,
      internalModulesConfluence: baseInternalConfluence,
      totalTechnicalQuality: totalScore,
      isProbabilityEstimate: false,
      validatedWinRateEstimatePercent:
        validatedSampleSize >= 30 && validatedSampleRatePercent !== null ? validatedSampleRatePercent : null,
      sampleSize: validatedSampleSize,
    };

    // Build 10-step structural checklist for Diagnostics UI compatibility
    const checks: DecisionCheckItem[] = [
      {
        step: 1,
        question: 'Direção da estrutura do mercado?',
        answer: `${marketState} (${structureTag})`,
        passed: structureCompatible || (marketState === 'CONSOLIDAÇÃO' && triggerGroup === 'REJEICAO'),
      },
      {
        step: 2,
        question: 'Onde está a liquidez mais próxima?',
        answer: `BSL ${formatAdaptivePrice(nearestBSL, decimalPrecision)} · SSL ${formatAdaptivePrice(nearestSSL, decimalPrecision)}`,
        passed: roomAtr >= tfProfile.minRoomAtr * 0.75,
      },
      {
        step: 3,
        question: 'O preço está numa zona importante (S&R/POI)?',
        answer: activeZone
          ? `${activeZone.kind} (${formatAdaptivePrice(activeZone.low, decimalPrecision)}–${formatAdaptivePrice(activeZone.high, decimalPrecision)} · ${activeZone.touches}x · Força ${activeZone.strengthScore ?? 0}/100)`
          : nearBullOB || nearBearOB
            ? `Order Block institucional próximo`
            : 'Sem zona de S&R/POI relevante próxima',
        passed: Boolean(activeZone || (isCall ? nearBullOB || nearBullFVG : nearBearOB || nearBearFVG)),
      },
      {
        step: 4,
        question: 'Houve varrimento ou falso rompimento bloqueado?',
        answer: sweepRejectionAligned
          ? `Sweep ${sweepDetected} com rejeição confirmada`
          : falseBreakoutConflict
            ? 'Falso rompimento detetado contra a entrada (BLOQUEADO)'
            : 'Sem armadilha de falso rompimento contrária',
        passed: !falseBreakoutConflict,
      },
      {
        step: 5,
        question: 'Existe BOS, CHOCH ou rompimento confirmado?',
        answer:
          triggerGroup === 'ROMPIMENTO_CONTINUIDADE'
            ? patternIdentified
            : (isCall ? bosDirection === 'ALTA' || chochDirection === 'ALTA' : bosDirection === 'BAIXA' || chochDirection === 'BAIXA')
              ? `${bosDirection !== 'NENHUM' ? `BOS ${bosDirection}` : `CHOCH ${chochDirection}`}`
              : 'Sem quebra estrutural direcional recente',
        passed:
          triggerGroup === 'ROMPIMENTO_CONTINUIDADE' ||
          triggerGroup === 'REJEICAO' ||
          (isCall ? bosDirection === 'ALTA' || chochDirection === 'ALTA' : bosDirection === 'BAIXA' || chochDirection === 'BAIXA'),
      },
      {
        step: 6,
        question: 'Existe confirmação em vela fechada?',
        answer: `${candleReading.name} (Corpo ${candleReading.bodyPercent}% · Sup ${candleReading.upperWickPercent}% · Inf ${candleReading.lowerWickPercent}%)`,
        passed: candleDetail.isClosed && candleReading.bias === (isCall ? 'ALTA' : 'BAIXA') && !candleDetail.isDoji,
      },
      {
        step: 7,
        question: 'O movimento tem força sem exaustão?',
        answer: `${candleReading.momentumNote} · Auxiliares: ${emaAligned && rsiHealthy ? 'favoráveis' : 'neutros'}`,
        passed: !candleDetail.isExhaustionCandle && !candleDetail.isGiantCandle && (emaAligned || rsiHealthy || candleDetail.bodyToRangeRatio >= 0.55),
      },
      {
        step: 8,
        question: 'Existe espaço livre até à próxima zona contrária?',
        answer: roomAtr >= tfProfile.minRoomAtr
          ? `Sim (${roomAtr.toFixed(2)}x ATR livre até próxima zona contrária)`
          : `Espaço insuficiente (${roomAtr.toFixed(2)}x ATR < ${tfProfile.minRoomAtr.toFixed(2)}x ATR)`,
        passed: roomAtr >= tfProfile.minRoomAtr && !blockedByOpposingZone,
      },
      {
        step: 9,
        question: 'Filtros de mercado e timing limpos?',
        answer: marketFilterPassed
          ? `Sem lateralização/anomalia · Gatilho ${triggerGroup}`
          : marketFilterBlockers[0],
        passed: marketFilterPassed && triggerGroup !== 'NENHUM',
      },
      {
        step: 10,
        question: 'Expiração fixa compatível com o timeframe?',
        answer: expirationCompatible
          ? `${tfProfile.label} compatível com expiração fixa de ${durationMinutes}m`
          : `Incompatível: ${tfProfile.label} vs ${durationMinutes}m`,
        passed: expirationCompatible,
      },
    ];

    const confirmed: string[] = [];
    const rejections: string[] = [];
    for (const c of checks) {
      if (c.passed) confirmed.push(`${c.step}. ${c.question.replace('?', '')}: ${c.answer}`);
      else rejections.push(`${c.question} ${c.answer}`);
    }

    const triggerReady =
      marketFilterPassed &&
      triggerGroup !== 'NENHUM' &&
      !blockedByOpposingZone &&
      !falseBreakoutConflict;

    return {
      dir,
      triggerGroup,
      patternIdentified,
      activeZone,
      score: totalScore,
      scoreBreakdown,
      checks,
      confirmed,
      rejections,
      triggerReady,
      blockedByOpposingZone,
      falseBreakoutConflict,
    };
  };

  const callEval = evaluateDirection('CALL');
  const putEval = evaluateDirection('PUT');

  // Choose best candidate prioritizing valid triggerReady first, then technical quality score
  const best =
    callEval.triggerReady && !putEval.triggerReady
      ? callEval
      : putEval.triggerReady && !callEval.triggerReady
        ? putEval
        : callEval.score >= putEval.score
          ? callEval
          : putEval;

  const dualTriggerConflict = callEval.triggerReady && putEval.triggerReady;
  const nearTieConflict =
    Math.abs(callEval.score - putEval.score) < 6 &&
    Math.min(callEval.score, putEval.score) >= 60 &&
    !best.triggerReady;

  const effectiveMinThreshold = Math.min(minConfidence, 70);
  const canEnter =
    marketFilterPassed &&
    best.triggerReady &&
    !dualTriggerConflict &&
    !nearTieConflict &&
    best.score >= effectiveMinThreshold;

  const finalSignal: PriceActionSignal = canEnter ? best.dir : 'HOLD';
  const finalDirection: TradeDirection | 'AGUARDAR' = canEnter ? best.dir : 'AGUARDAR';

  const holdReasons: string[] = [...marketFilterBlockers];
  if (dualTriggerConflict || nearTieConflict) {
    holdReasons.push('Sinais contraditórios equilibrados entre compra e venda — HOLD.');
  } else if (!best.triggerReady) {
    if (best.falseBreakoutConflict) {
      holdReasons.push('Falso rompimento detetado junto à zona de preço — entrada bloqueada.');
    } else if (best.blockedByOpposingZone) {
      holdReasons.push('Zona contrária imediata sem espaço para o movimento.');
    } else if (best.triggerGroup === 'NENHUM') {
      holdReasons.push(
        'Sem gatilho Price Action validado (Rejeição em Zona, Vela de Comando ou Rompimento & Continuidade).',
      );
    }
  }
  if (best.score < effectiveMinThreshold) {
    holdReasons.push(
      `Qualidade técnica (${best.score}/100) abaixo do limiar operacional (${effectiveMinThreshold}/100).`,
    );
  }

  const rejectionReasons = canEnter ? [] : Array.from(new Set([...holdReasons, ...best.rejections]));

  const analyzedZoneDetail: PriceActionZoneSummary | null = best.activeZone
    ? {
        kind: best.activeZone.kind,
        low: best.activeZone.low,
        high: best.activeZone.high,
        midpoint: best.activeZone.midpoint,
        touches: best.activeZone.touches,
        rejectionsCount: best.activeZone.rejectionsCount ?? best.activeZone.touches,
        confirmedBreakoutsCount: best.activeZone.confirmedBreakoutsCount ?? 0,
        falseBreakoutsCount: best.activeZone.falseBreakoutsCount ?? 0,
        historicalStrength: best.activeZone.strengthScore ?? 50,
        distanceFromPriceAtr: Number((Math.abs(price - best.activeZone.midpoint) / effectiveAtr).toFixed(2)),
        label: `${best.activeZone.kind} (${formatAdaptivePrice(best.activeZone.low, decimalPrecision)}–${formatAdaptivePrice(best.activeZone.high, decimalPrecision)} · ${best.activeZone.touches}x · Força ${best.activeZone.strengthScore ?? 50}/100)`,
      }
    : null;

  const zoneAnalyzedText = analyzedZoneDetail
    ? analyzedZoneDetail.label
    : `Região ${premiumDiscountZone} (${rangePositionPercent}% do range)`;

  const candleStateLabel = `${candleDetail.isClosed ? 'Vela fechada confirmada' : 'Vela não confirmada'}${formingCandleExcluded ? ' (vela em formação excluída)' : ''} · ${candleDetail.classification} (Corpo ${candleReading.bodyPercent}%, Sup ${candleReading.upperWickPercent}%, Inf ${candleReading.lowerWickPercent}%)`;

  const technicalReason = canEnter
    ? `Price Action APROVADO [${best.triggerGroup}] em ${finalSignal}: ${best.patternIdentified} em ${zoneAnalyzedText} (Qualidade ${best.score}/100 · ${tfProfile.label} · Exp. ${durationMinutes}m).`
    : `HOLD (${best.score}/100): ${holdReasons[0] || best.rejections[0] || 'Aguardar gatilho limpo de Price Action.'}`;

  const moduleReport: PriceActionModuleReport = {
    decision: finalSignal,
    approved: canEnter,
    triggerGroup: best.triggerGroup,
    patternIdentified: best.patternIdentified,
    zoneAnalyzed: zoneAnalyzedText,
    analyzedZoneDetail,
    proposedDirection: finalSignal,
    technicalQualityScore: best.score,
    scoreBreakdown: best.scoreBreakdown,
    candleStateLabel,
    candleAnalysis: candleDetail,
    timeframeLabel: tfProfile.label,
    timeframeSeconds,
    configuredExpirationMinutes: durationMinutes,
    expirationCompatible,
    marketFilterPassed,
    holdReason: canEnter ? null : holdReasons[0] || best.rejections[0] || 'Critérios de Price Action não satisfeitos.',
    technicalReason,
    otherModulesConfirmations: [],
    analysisDataUsed: {
      candlesAnalyzed: closedCandles.length,
      closedCandlesOnly,
      formingCandleExcluded,
      atr14: Number(effectiveAtr.toFixed(decimalPrecision + 1)),
      adaptiveZoneTolerance: Number(zoneTolerance.toFixed(decimalPrecision + 1)),
      decimalPrecision,
      marketCondition: `${marketState} (${structureTag})`,
      activeZonesCount: keyZones.length,
    },
  };

  const explanation: PriceActionSnapshot['explanation'] = {
    whatPriceIsDoing: `Preço em ${formatAdaptivePrice(price, decimalPrecision)} num movimento ${legNature.toLowerCase()} (${buyerSellerBalance}).`,
    currentStructure: `${marketState} (${structureTag}) · BOS: ${bosDirection} · CHOCH: ${chochDirection} · ${trendlineState}.`,
    liquidityLocation: `BSL ${formatAdaptivePrice(nearestBSL, decimalPrecision)} · SSL ${formatAdaptivePrice(nearestSSL, decimalPrecision)}${sweepDetected !== 'NENHUM' ? ` · Sweep (${sweepDetected})` : ''}.`,
    testedZone: zoneAnalyzedText,
    identifiedConfirmation: `${best.patternIdentified} — ${candleReading.momentumNote}.`,
    decisionSummary: technicalReason,
  };

  return {
    priceAction: {
      marketState,
      structureTag,
      bosDirection,
      chochDirection,
      legNature,
      buyerSellerBalance,
      premiumDiscountZone,
      rangePositionPercent,
      trendlineState,
      liquiditySweepDetected: sweepDetected,
      fakeoutDetected,
      retestDetected,
      nearestBSL,
      nearestSSL,
      orderBlocks,
      fairValueGaps,
      liquidityPools,
      keyZones,
      candleReading,
      decisionChecks: best.checks,
      explanation,
      moduleReport,
    },
    direction: finalDirection,
    confidenceScore: best.score,
    confirmedReasons: best.confirmed,
    rejectionReasons,
  };
}
