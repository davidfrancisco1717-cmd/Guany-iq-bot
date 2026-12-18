import type {
  Candle,
  FairValueGapZone,
  LiquidityPool,
  OrderBlockZone,
  WyckoffEvent,
  WyckoffPhase,
  WyckoffSnapshot,
} from '../../shared/types.ts';

export interface SmcSwingPoint {
  index: number;
  time: number;
  price: number;
  kind: 'HIGH' | 'LOW';
}

export interface SmcStructureAnalysis {
  structure: 'HH/HL' | 'LH/LL' | 'LATERAL' | 'TRANSIÇÃO';
  bosDirection: 'ALTA' | 'BAIXA' | 'NENHUM';
  chochDirection: 'ALTA' | 'BAIXA' | 'NENHUM';
  whipsawStructure: boolean;
  premiumDiscountZone: 'PREMIUM' | 'DISCOUNT' | 'EQUILÍBRIO';
  rangePositionPercent: number;
  rangeHigh: number;
  rangeLow: number;
  nearestBSL: number;
  nearestSSL: number;
  liquidityPools: LiquidityPool[];
  liquiditySweep: 'BSL_SWEEP' | 'SSL_SWEEP' | 'NENHUM';
  orderBlocks: OrderBlockZone[];
  fairValueGaps: FairValueGapZone[];
  nearBullOB: OrderBlockZone | undefined;
  nearBearOB: OrderBlockZone | undefined;
  nearBullFVG: FairValueGapZone | undefined;
  nearBearFVG: FairValueGapZone | undefined;
  swings: SmcSwingPoint[];
}

export function detectSmcSwings(candles: Candle[], lookback = 3): SmcSwingPoint[] {
  const swings: SmcSwingPoint[] = [];
  if (candles.length < lookback * 2 + 1) return swings;

  for (let i = lookback; i < candles.length - lookback; i++) {
    const cur = candles[i];
    let isHigh = true;
    let isLow = true;
    for (let j = 1; j <= lookback; j++) {
      if (candles[i - j].max >= cur.max || candles[i + j].max > cur.max) isHigh = false;
      if (candles[i - j].min <= cur.min || candles[i + j].min < cur.min) isLow = false;
    }
    if (isHigh) {
      swings.push({ index: i, time: cur.from, price: cur.max, kind: 'HIGH' });
    }
    if (isLow) {
      swings.push({ index: i, time: cur.from, price: cur.min, kind: 'LOW' });
    }
  }
  return swings;
}

export function detectSmcLiquidityPools(
  candles: Candle[],
  swings: SmcSwingPoint[],
  atr: number,
  tickSize: number,
): {
  pools: LiquidityPool[];
  sweepDetected: 'BSL_SWEEP' | 'SSL_SWEEP' | 'NENHUM';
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
  let sweepDetected: 'BSL_SWEEP' | 'SSL_SWEEP' | 'NENHUM' = 'NENHUM';

  for (const pool of pools) {
    for (const c of checkWindow) {
      if (pool.type === 'BSL' || pool.type === 'EQH') {
        if (c.max > pool.price + tickSize && c.close < pool.price) {
          pool.swept = true;
          pool.rejectedAfterSweep = last.close <= pool.price && last.close <= last.open;
          sweepDetected = 'BSL_SWEEP';
        }
      } else {
        if (c.min < pool.price - tickSize && c.close > pool.price) {
          pool.swept = true;
          pool.rejectedAfterSweep = last.close >= pool.price && last.close >= last.open;
          sweepDetected = 'SSL_SWEEP';
        }
      }
    }
  }

  return { pools, sweepDetected };
}

export function detectSmcOrderBlocks(
  candles: Candle[],
  atr: number,
  tickSize: number,
): OrderBlockZone[] {
  const obs: OrderBlockZone[] = [];
  const minDisplacement = Math.max(atr * 1.35, tickSize * 6);
  const start = Math.max(1, candles.length - 60);

  for (let i = start; i < candles.length - 3; i++) {
    const base = candles[i];
    const c1 = candles[i + 1];
    const c2 = candles[i + 2];

    if (base.close < base.open) {
      const impulseUp = Math.max(c1.close, c2.close) - base.open;
      const bodyRatio1 = Math.abs(c1.close - c1.open) / Math.max(tickSize, c1.max - c1.min);
      if (c1.close > c1.open && impulseUp >= minDisplacement && bodyRatio1 >= 0.48) {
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
      if (c1.close < c1.open && impulseDown >= minDisplacement && bodyRatio1 >= 0.48) {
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

export function detectSmcFairValueGaps(
  candles: Candle[],
  atr: number,
  tickSize: number,
): FairValueGapZone[] {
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

export function analyzeSmcStructure(params: {
  candles: Candle[];
  atr: number;
  tickSize: number;
  lookbackSwings?: number;
}): SmcStructureAnalysis {
  const { candles, atr, tickSize, lookbackSwings = 3 } = params;
  const last = candles[candles.length - 1];
  const price = last.close;
  const swings = detectSmcSwings(candles, lookbackSwings);
  const swingHighs = swings.filter((s) => s.kind === 'HIGH');
  const swingLows = swings.filter((s) => s.kind === 'LOW');

  const h1 = swingHighs[swingHighs.length - 2]?.price;
  const h2 = swingHighs[swingHighs.length - 1]?.price;
  const l1 = swingLows[swingLows.length - 2]?.price;
  const l2 = swingLows[swingLows.length - 1]?.price;

  let structure: SmcStructureAnalysis['structure'] = 'LATERAL';
  if (h1 !== undefined && h2 !== undefined && l1 !== undefined && l2 !== undefined) {
    if (h2 > h1 + tickSize && l2 > l1 + tickSize) {
      structure = 'HH/HL';
    } else if (h2 < h1 - tickSize && l2 < l1 - tickSize) {
      structure = 'LH/LL';
    } else if ((h2 > h1 && l2 < l1) || (h2 < h1 && l2 > l1)) {
      structure = 'TRANSIÇÃO';
    }
  }

  const recentCloses = candles.slice(-3).map((c) => c.close);
  const last4Bars = candles.slice(-4);
  const brokeHighRecently = h2 !== undefined && last4Bars.some((c) => c.close > h2 + atr * 0.08);
  const brokeLowRecently = l2 !== undefined && last4Bars.some((c) => c.close < l2 - atr * 0.08);
  const whipsawStructure = brokeHighRecently && brokeLowRecently;

  let bosDirection: 'ALTA' | 'BAIXA' | 'NENHUM' = 'NENHUM';
  let chochDirection: 'ALTA' | 'BAIXA' | 'NENHUM' = 'NENHUM';

  if (!whipsawStructure) {
    if (h2 !== undefined && recentCloses.some((c) => c > h2 + tickSize)) {
      if (structure === 'LH/LL') {
        chochDirection = 'ALTA';
        structure = 'TRANSIÇÃO';
      } else {
        bosDirection = 'ALTA';
      }
    }
    if (l2 !== undefined && recentCloses.some((c) => c < l2 - tickSize)) {
      if (structure === 'HH/HL') {
        chochDirection = 'BAIXA';
        structure = 'TRANSIÇÃO';
      } else {
        bosDirection = 'BAIXA';
      }
    }
  }

  const rangeWindow = candles.slice(-45);
  const rangeHigh = Math.max(...rangeWindow.map((c) => c.max));
  const rangeLow = Math.min(...rangeWindow.map((c) => c.min));
  const rangeSpan = Math.max(tickSize, rangeHigh - rangeLow);
  const rangePositionPercent = Number((((price - rangeLow) / rangeSpan) * 100).toFixed(1));
  const premiumDiscountZone: SmcStructureAnalysis['premiumDiscountZone'] =
    rangePositionPercent >= 56
      ? 'PREMIUM'
      : rangePositionPercent <= 44
        ? 'DISCOUNT'
        : 'EQUILÍBRIO';

  const { pools: liquidityPools, sweepDetected } = detectSmcLiquidityPools(
    candles,
    swings,
    atr,
    tickSize,
  );
  const orderBlocks = detectSmcOrderBlocks(candles, atr, tickSize);
  const fairValueGaps = detectSmcFairValueGaps(candles, atr, tickSize);

  const bslCandidates = liquidityPools.filter((p) => (p.type === 'BSL' || p.type === 'EQH') && p.price > price);
  const sslCandidates = liquidityPools.filter((p) => (p.type === 'SSL' || p.type === 'EQL') && p.price < price);
  const nearestBSL = bslCandidates.length > 0 ? Math.min(...bslCandidates.map((p) => p.price)) : rangeHigh;
  const nearestSSL = sslCandidates.length > 0 ? Math.max(...sslCandidates.map((p) => p.price)) : rangeLow;

  const zoneProximity = Math.max(atr * 0.55, tickSize * 6);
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

  return {
    structure,
    bosDirection,
    chochDirection,
    whipsawStructure,
    premiumDiscountZone,
    rangePositionPercent,
    rangeHigh,
    rangeLow,
    nearestBSL,
    nearestSSL,
    liquidityPools,
    liquiditySweep: sweepDetected,
    orderBlocks,
    fairValueGaps,
    nearBullOB,
    nearBearOB,
    nearBullFVG,
    nearBearFVG,
    swings,
  };
}

export function evaluateWyckoffForForex(params: {
  candles: Candle[];
  smc: SmcStructureAnalysis;
  trend: 'ALTA' | 'BAIXA' | 'LATERAL';
  atr: number;
}): WyckoffSnapshot {
  const { candles, smc, trend, atr } = params;
  if (candles.length < 25) {
    return {
      phase: 'INDEFINIDO',
      phaseLabel: 'Indefinido',
      event: 'NENHUM',
      eventLabel: 'Sem evento Wyckoff claro',
      rangeHigh: null,
      rangeLow: null,
      bias: 'NEUTRO',
      volumeConfirmed: false,
      summary: 'Velas insuficientes para classificação de fases Wyckoff.',
    };
  }

  const recent = candles.slice(-24);
  const prior = candles.slice(-45, -18);
  const last = recent[recent.length - 1];
  const prev = recent[recent.length - 2];

  const baseWindow = recent.slice(0, -3);
  const rangeHigh = Math.max(...baseWindow.map((c) => c.max));
  const rangeLow = Math.min(...baseWindow.map((c) => c.min));
  const rangeSpan = Math.max(rangeHigh - rangeLow, atr * 0.5, 1e-9);

  const priorMean =
    prior.length > 0 ? prior.reduce((s, c) => s + c.close, 0) / prior.length : rangeLow;
  const recentMean = baseWindow.reduce((s, c) => s + c.close, 0) / Math.max(1, baseWindow.length);
  const cameFromDowntrend = priorMean > recentMean + atr * 0.4;
  const cameFromUptrend = priorMean < recentMean - atr * 0.4;

  const avgVol =
    recent.slice(0, -1).reduce((s, c) => s + (c.volume > 0 ? c.volume : 0), 0) /
    Math.max(1, recent.length - 1);
  const volumeConfirmed = avgVol > 0 && last.volume >= avgVol * 1.15;

  const body = Math.abs(last.close - last.open);
  const candleSpan = Math.max(last.max - last.min, 1e-9);
  const bullCandle = last.close > last.open && body / candleSpan >= 0.42;
  const bearCandle = last.close < last.open && body / candleSpan >= 0.42;

  let phase: WyckoffPhase = 'INDEFINIDO';
  if (trend === 'ALTA' || smc.structure === 'HH/HL') {
    phase = 'TENDENCIA_MARKUP';
  } else if (trend === 'BAIXA' || smc.structure === 'LH/LL') {
    phase = 'TENDENCIA_MARKDOWN';
  } else if (cameFromDowntrend) {
    phase = 'ACUMULACAO';
  } else if (cameFromUptrend) {
    phase = 'DISTRIBUICAO';
  } else {
    phase = smc.rangePositionPercent <= 50 ? 'ACUMULACAO' : 'DISTRIBUICAO';
  }

  let event: WyckoffEvent = 'NENHUM';
  let bias: WyckoffSnapshot['bias'] = 'NEUTRO';

  // Spring: wick sweeps below rangeLow & closes back inside/above
  if (
    (last.min < rangeLow - atr * 0.05 || prev.min < rangeLow - atr * 0.05) &&
    last.close > rangeLow &&
    bullCandle
  ) {
    event = 'SPRING';
    bias = 'ALTA';
    if (phase !== 'TENDENCIA_MARKUP') phase = 'ACUMULACAO';
  } else if (
    // Upthrust: wick sweeps above rangeHigh & closes back inside/below
    (last.max > rangeHigh + atr * 0.05 || prev.max > rangeHigh + atr * 0.05) &&
    last.close < rangeHigh &&
    bearCandle
  ) {
    event = 'UPTHRUST';
    bias = 'BAIXA';
    if (phase !== 'TENDENCIA_MARKDOWN') phase = 'DISTRIBUICAO';
  } else if (
    // Sign of Strength (SOS): clean close above rangeHigh
    last.close > rangeHigh &&
    bullCandle &&
    body >= atr * 0.5
  ) {
    event = 'SOS';
    bias = 'ALTA';
    phase = 'TENDENCIA_MARKUP';
  } else if (
    // Sign of Weakness (SOW): clean close below rangeLow
    last.close < rangeLow &&
    bearCandle &&
    body >= atr * 0.5
  ) {
    event = 'SOW';
    bias = 'BAIXA';
    phase = 'TENDENCIA_MARKDOWN';
  } else if (
    // Secondary Test near range extreme
    Math.abs(last.min - rangeLow) <= rangeSpan * 0.18 &&
    bullCandle &&
    phase === 'ACUMULACAO'
  ) {
    event = 'TEST';
    bias = 'ALTA';
  } else if (
    Math.abs(last.max - rangeHigh) <= rangeSpan * 0.18 &&
    bearCandle &&
    phase === 'DISTRIBUICAO'
  ) {
    event = 'TEST';
    bias = 'BAIXA';
  }

  const phaseLabels: Record<WyckoffPhase, string> = {
    ACUMULACAO: 'Fase de Acumulação (Wyckoff)',
    DISTRIBUICAO: 'Fase de Distribuição (Wyckoff)',
    TENDENCIA_MARKUP: 'Fase de Alta / Markup (Wyckoff)',
    TENDENCIA_MARKDOWN: 'Fase de Baixa / Markdown (Wyckoff)',
    INDEFINIDO: 'Transição / Sem fase Wyckoff definida',
  };

  const eventLabels: Record<WyckoffEvent, string> = {
    SPRING: 'Spring (captura de liquidez inferior e rejeição)',
    UPTHRUST: 'Upthrust (captura de liquidez superior e rejeição)',
    SOS: 'SOS — Sign of Strength (rompimento comprador)',
    SOW: 'SOW — Sign of Weakness (rompimento vendedor)',
    TEST: 'Teste secundário na extremidade da estrutura',
    NENHUM: 'Sem evento de gatilho Wyckoff no fecho atual',
  };

  return {
    phase,
    phaseLabel: phaseLabels[phase],
    event,
    eventLabel: eventLabels[event],
    rangeHigh,
    rangeLow,
    bias,
    volumeConfirmed,
    summary: `${phaseLabels[phase]} · ${eventLabels[event]}${volumeConfirmed ? ' · Volume confirmado' : ''}`,
  };
}
