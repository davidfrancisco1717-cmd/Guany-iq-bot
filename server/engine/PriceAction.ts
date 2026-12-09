import type {
  Candle,
  CandlePatternInfo,
  DecisionCheckItem,
  FairValueGapZone,
  LiquidityPool,
  OrderBlockZone,
  PriceActionSnapshot,
  PriceZone,
  TradeDirection,
} from '../../shared/types.ts';

interface SwingPoint {
  index: number;
  time: number;
  price: number;
  kind: 'HIGH' | 'LOW';
}

function findSwings(candles: Candle[]): SwingPoint[] {
  const swings: SwingPoint[] = [];
  for (let i = 2; i < candles.length - 2; i++) {
    const c = candles[i];
    if (
      c.max >= candles[i - 1].max &&
      c.max >= candles[i - 2].max &&
      c.max > candles[i + 1].max &&
      c.max >= candles[i + 2].max
    ) {
      swings.push({ index: i, time: c.from, price: c.max, kind: 'HIGH' });
    }
    if (
      c.min <= candles[i - 1].min &&
      c.min <= candles[i - 2].min &&
      c.min < candles[i + 1].min &&
      c.min <= candles[i + 2].min
    ) {
      swings.push({ index: i, time: c.from, price: c.min, kind: 'LOW' });
    }
  }
  return swings;
}

function detectCandleReading(candles: Candle[]): CandlePatternInfo {
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2] ?? last;
  const prev2 = candles[candles.length - 3] ?? prev;

  const span = Math.max(1e-9, last.max - last.min);
  const body = Math.abs(last.close - last.open);
  const upperWick = last.max - Math.max(last.open, last.close);
  const lowerWick = Math.min(last.open, last.close) - last.min;

  const bodyPercent = (body / span) * 100;
  const upperWickPercent = (upperWick / span) * 100;
  const lowerWickPercent = (lowerWick / span) * 100;

  const isBull = last.close > last.open;
  const isBear = last.close < last.open;
  const prevBull = prev.close > prev.open;
  const prevBear = prev.close < prev.open;

  let name = isBull ? 'Vela Compradora' : isBear ? 'Vela Vendedora' : 'Vela Neutra';
  let bias: CandlePatternInfo['bias'] = isBull ? 'ALTA' : isBear ? 'BAIXA' : 'NEUTRO';

  if (bodyPercent <= 12) {
    name = 'Doji (Indecisão)';
    bias = 'NEUTRO';
  } else if (
    isBull &&
    prevBear &&
    last.close >= prev.open &&
    last.open <= prev.close &&
    body > Math.abs(prev.close - prev.open)
  ) {
    name = 'Engolfo de Alta';
    bias = 'ALTA';
  } else if (
    isBear &&
    prevBull &&
    last.close <= prev.open &&
    last.open >= prev.close &&
    body > Math.abs(prev.close - prev.open)
  ) {
    name = 'Engolfo de Baixa';
    bias = 'BAIXA';
  } else if (lowerWickPercent >= 55 && bodyPercent <= 32 && upperWickPercent <= 20) {
    name = isBull ? 'Martelo / Pin Bar de Alta' : 'Pin Bar de Rejeição Inferior';
    bias = 'ALTA';
  } else if (upperWickPercent >= 55 && bodyPercent <= 32 && lowerWickPercent <= 20) {
    name = isBear ? 'Martelo Invertido / Pin Bar de Baixa' : 'Pin Bar de Rejeição Superior';
    bias = 'BAIXA';
  } else if (bodyPercent >= 68) {
    name = isBull ? 'Vela de Impulso de Alta' : 'Vela de Impulso de Baixa';
    bias = isBull ? 'ALTA' : 'BAIXA';
  } else if (lowerWickPercent >= 40 && upperWickPercent < 25) {
    name = 'Vela de Rejeição Compradora';
    bias = 'ALTA';
  } else if (upperWickPercent >= 40 && lowerWickPercent < 25) {
    name = 'Vela de Rejeição Vendedora';
    bias = 'BAIXA';
  }

  // Sequential momentum loss check across last 3 candles
  const b1 = Math.abs(prev2.close - prev2.open);
  const b2 = Math.abs(prev.close - prev.open);
  const b3 = body;
  let momentumNote = 'Força estável nas últimas velas';
  if (b3 < b2 * 0.65 && b2 < b1 * 0.8) {
    momentumNote = 'Sequência mostra perda progressiva de força (exaustão)';
  } else if (b3 > b2 * 1.35 && bodyPercent >= 55) {
    momentumNote = 'Expansão clara de corpo e pressão direcional';
  }

  return {
    name,
    bias,
    bodyPercent: Number(bodyPercent.toFixed(1)),
    upperWickPercent: Number(upperWickPercent.toFixed(1)),
    lowerWickPercent: Number(lowerWickPercent.toFixed(1)),
    momentumNote,
  };
}

function detectMultiReactionZones(
  candles: Candle[],
  swings: SwingPoint[],
  atr: number,
): PriceZone[] {
  const tolerance = Math.max(atr * 0.45, 1e-6);
  const zones: PriceZone[] = [];

  for (const s of swings) {
    const kind: PriceZone['kind'] = s.kind === 'LOW' ? 'SUPPORT' : 'RESISTANCE';
    const match = zones.find(
      (z) =>
        (z.kind === kind ||
          (kind === 'SUPPORT' && z.kind === 'DEMAND') ||
          (kind === 'RESISTANCE' && z.kind === 'SUPPLY')) &&
        Math.abs(z.midpoint - s.price) <= tolerance,
    );

    if (match) {
      match.low = Math.min(match.low, s.price - tolerance * 0.3);
      match.high = Math.max(match.high, s.price + tolerance * 0.3);
      match.midpoint = (match.low + match.high) / 2;
      match.touches += 1;
      match.lastReactionTime = Math.max(match.lastReactionTime, s.time);
      if (match.touches >= 2) {
        match.kind = kind === 'SUPPORT' ? 'DEMAND' : 'SUPPLY';
      }
    } else {
      zones.push({
        kind,
        low: s.price - tolerance * 0.35,
        high: s.price + tolerance * 0.35,
        midpoint: s.price,
        touches: 1,
        lastReactionTime: s.time,
      });
    }
  }

  // Also count extra wick rejections against formed zones across last 40 candles
  const recent = candles.slice(-40);
  for (const z of zones) {
    let extraReactions = 0;
    for (const c of recent) {
      if ((z.kind === 'SUPPORT' || z.kind === 'DEMAND') && c.min <= z.high && c.close > z.midpoint) {
        extraReactions += 1;
      } else if (
        (z.kind === 'RESISTANCE' || z.kind === 'SUPPLY') &&
        c.max >= z.low &&
        c.close < z.midpoint
      ) {
        extraReactions += 1;
      }
    }
    z.touches = Math.max(z.touches, Math.min(8, extraReactions));
  }

  // Prioritize multi-reaction zones
  return zones
    .sort((a, b) => b.touches - a.touches || b.lastReactionTime - a.lastReactionTime)
    .slice(0, 8);
}

function detectLiquidityPools(
  candles: Candle[],
  swings: SwingPoint[],
  atr: number,
): {
  pools: LiquidityPool[];
  sweepDetected: PriceActionSnapshot['liquiditySweepDetected'];
  fakeoutDetected: boolean;
} {
  const eqTol = Math.max(atr * 0.25, 1e-6);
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

  // Check last 4 candles for sweep & rejection (stop hunt / false breakout)
  const checkWindow = candles.slice(-4);
  const last = candles[candles.length - 1];
  let sweepDetected: PriceActionSnapshot['liquiditySweepDetected'] = 'NENHUM';
  let fakeoutDetected = false;

  for (const pool of pools) {
    for (const c of checkWindow) {
      if (pool.type === 'BSL' || pool.type === 'EQH') {
        if (c.max > pool.price && c.close < pool.price) {
          pool.swept = true;
          const rejection = last.close <= pool.price && last.close < last.open;
          pool.rejectedAfterSweep = rejection;
          sweepDetected = 'BSL_SWEEP';
          fakeoutDetected = true;
        }
      } else {
        if (c.min < pool.price && c.close > pool.price) {
          pool.swept = true;
          const rejection = last.close >= pool.price && last.close > last.open;
          pool.rejectedAfterSweep = rejection;
          sweepDetected = 'SSL_SWEEP';
          fakeoutDetected = true;
        }
      }
    }
  }

  return { pools, sweepDetected, fakeoutDetected };
}

function detectOrderBlocks(candles: Candle[], atr: number): OrderBlockZone[] {
  const obs: OrderBlockZone[] = [];
  const minDisplacement = Math.max(atr * 1.45, 1e-6);

  // Scan recent 60 candles for genuine displacement from an opposite candle
  const start = Math.max(1, candles.length - 60);
  for (let i = start; i < candles.length - 3; i++) {
    const base = candles[i];
    const c1 = candles[i + 1];
    const c2 = candles[i + 2];

    // Bullish OB: bearish candle followed by strong bullish displacement
    if (base.close < base.open) {
      const impulseUp = Math.max(c1.close, c2.close) - base.open;
      const bodyRatio1 = Math.abs(c1.close - c1.open) / Math.max(1e-9, c1.max - c1.min);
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
            displacementAtr: Number((impulseUp / Math.max(atr, 1e-9)).toFixed(2)),
          });
        }
      }
    }

    // Bearish OB: bullish candle followed by strong bearish displacement
    if (base.close > base.open) {
      const impulseDown = base.open - Math.min(c1.close, c2.close);
      const bodyRatio1 = Math.abs(c1.close - c1.open) / Math.max(1e-9, c1.max - c1.min);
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
            displacementAtr: Number((impulseDown / Math.max(atr, 1e-9)).toFixed(2)),
          });
        }
      }
    }
  }

  return obs.slice(-6);
}

function detectFairValueGaps(candles: Candle[], atr: number): FairValueGapZone[] {
  const fvgs: FairValueGapZone[] = [];
  const minGap = Math.max(atr * 0.12, 1e-6);
  const start = Math.max(2, candles.length - 50);

  for (let i = start; i < candles.length; i++) {
    const c0 = candles[i - 2];
    const c2 = candles[i];

    // Bullish FVG: c0.max < c2.min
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

    // Bearish FVG: c0.min > c2.max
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
}): {
  priceAction: PriceActionSnapshot;
  direction: TradeDirection | 'AGUARDAR';
  confidenceScore: number;
  confirmedReasons: string[];
  rejectionReasons: string[];
} {
  const {
    candles,
    atr,
    timeframeSeconds,
    durationMinutes,
    auxEma9,
    auxEma21,
    auxRsi14,
    auxMacdHist,
    volatilityState,
    dataFresh,
    minConfidence,
  } = params;

  const last = candles[candles.length - 1];
  const price = last.close;
  const swings = findSwings(candles);
  const swingHighs = swings.filter((s) => s.kind === 'HIGH');
  const swingLows = swings.filter((s) => s.kind === 'LOW');

  // Market Structure (HH/HL vs LH/LL vs Consolidation vs Transition)
  const h1 = swingHighs[swingHighs.length - 2]?.price;
  const h2 = swingHighs[swingHighs.length - 1]?.price;
  const l1 = swingLows[swingLows.length - 2]?.price;
  const l2 = swingLows[swingLows.length - 1]?.price;

  let structureTag: PriceActionSnapshot['structureTag'] = 'LATERAL';
  let marketState: PriceActionSnapshot['marketState'] = 'CONSOLIDAÇÃO';

  if (h1 !== undefined && h2 !== undefined && l1 !== undefined && l2 !== undefined) {
    if (h2 > h1 && l2 > l1) {
      structureTag = 'HH/HL';
      marketState = 'TENDÊNCIA DE ALTA';
    } else if (h2 < h1 && l2 < l1) {
      structureTag = 'LH/LL';
      marketState = 'TENDÊNCIA DE BAIXA';
    } else if ((h2 > h1 && l2 < l1) || (h2 < h1 && l2 > l1)) {
      structureTag = 'TRANSIÇÃO';
      marketState = 'REVERSÃO PROVÁVEL';
    }
  }

  // BOS & CHOCH detection on last 3 closes
  const recentCloses = candles.slice(-3).map((c) => c.close);
  let bosDirection: PriceActionSnapshot['bosDirection'] = 'NENHUM';
  let chochDirection: PriceActionSnapshot['chochDirection'] = 'NENHUM';

  if (h2 !== undefined && recentCloses.some((c) => c > h2)) {
    if (structureTag === 'LH/LL') {
      chochDirection = 'ALTA';
      marketState = 'REVERSÃO PROVÁVEL';
    } else {
      bosDirection = 'ALTA';
    }
  }
  if (l2 !== undefined && recentCloses.some((c) => c < l2)) {
    if (structureTag === 'HH/HL') {
      chochDirection = 'BAIXA';
      marketState = 'REVERSÃO PROVÁVEL';
    } else {
      bosDirection = 'BAIXA';
    }
  }

  // Impulsive vs Corrective leg & buyer/seller strength
  const last5 = candles.slice(-5);
  const avgBody = last5.reduce((s, c) => s + Math.abs(c.close - c.open), 0) / Math.max(1, last5.length);
  const avgSpan = last5.reduce((s, c) => s + Math.max(1e-9, c.max - c.min), 0) / Math.max(1, last5.length);
  const bullBodies = last5.filter((c) => c.close > c.open).reduce((s, c) => s + (c.close - c.open), 0);
  const bearBodies = last5.filter((c) => c.close < c.open).reduce((s, c) => s + (c.open - c.close), 0);

  let legNature: PriceActionSnapshot['legNature'] = 'EQUILÍBRIO';
  if (avgBody >= atr * 0.65 && avgBody / avgSpan >= 0.52) {
    legNature = 'IMPULSIVO';
  } else if (avgBody <= atr * 0.4) {
    legNature = 'CORRETIVO';
  }

  const buyerSellerBalance =
    bullBodies > bearBodies * 1.25
      ? 'Compradores dominantes nas últimas 5 velas'
      : bearBodies > bullBodies * 1.25
      ? 'Vendedores dominantes nas últimas 5 velas'
      : 'Força equilibrada entre compradores e vendedores';

  // Trendline state
  let trendlineState: PriceActionSnapshot['trendlineState'] = 'SEM LINHA CLARA';
  if (l1 !== undefined && l2 !== undefined && l2 > l1 && price >= l2) {
    trendlineState = 'LTA ATIVA';
  } else if (h1 !== undefined && h2 !== undefined && h2 < h1 && price <= h2) {
    trendlineState = 'LTB ATIVA';
  }

  // Premium / Discount dealing range
  const rangeWindow = candles.slice(-45);
  const rangeHigh = Math.max(...rangeWindow.map((c) => c.max));
  const rangeLow = Math.min(...rangeWindow.map((c) => c.min));
  const rangeSpan = Math.max(1e-9, rangeHigh - rangeLow);
  const rangePositionPercent = Number((((price - rangeLow) / rangeSpan) * 100).toFixed(1));
  const premiumDiscountZone: PriceActionSnapshot['premiumDiscountZone'] =
    rangePositionPercent >= 56
      ? 'PREMIUM'
      : rangePositionPercent <= 44
      ? 'DISCOUNT'
      : 'EQUILÍBRIO';

  // Zones, Liquidity, SMC & Candle Reading
  const keyZones = detectMultiReactionZones(candles, swings, atr);
  const { pools: liquidityPools, sweepDetected, fakeoutDetected } = detectLiquidityPools(candles, swings, atr);
  const orderBlocks = detectOrderBlocks(candles, atr);
  const fairValueGaps = detectFairValueGaps(candles, atr);
  const candleReading = detectCandleReading(candles);

  const bslCandidates = liquidityPools.filter((p) => (p.type === 'BSL' || p.type === 'EQH') && p.price > price);
  const sslCandidates = liquidityPools.filter((p) => (p.type === 'SSL' || p.type === 'EQL') && p.price < price);
  const nearestBSL = bslCandidates.length > 0 ? Math.min(...bslCandidates.map((p) => p.price)) : rangeHigh;
  const nearestSSL = sslCandidates.length > 0 ? Math.max(...sslCandidates.map((p) => p.price)) : rangeLow;

  // Check if price is testing a POI (Order Block, FVG, or multi-reaction Supply/Demand/S&R)
  const zoneProximity = Math.max(atr * 0.6, 1e-6);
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
  const nearDemandOrSupport = keyZones.find(
    (z) =>
      (z.kind === 'DEMAND' || z.kind === 'SUPPORT') &&
      z.touches >= 2 &&
      price <= z.high + zoneProximity &&
      price >= z.low - zoneProximity * 0.5,
  );
  const nearSupplyOrResistance = keyZones.find(
    (z) =>
      (z.kind === 'SUPPLY' || z.kind === 'RESISTANCE') &&
      z.touches >= 2 &&
      price >= z.low - zoneProximity &&
      price <= z.high + zoneProximity * 0.5,
  );

  // Breakout + Retest detection
  const retestDetected = Boolean(
    (bosDirection === 'ALTA' && nearDemandOrSupport && last.close > last.open) ||
    (bosDirection === 'BAIXA' && nearSupplyOrResistance && last.close < last.open),
  );

  // Score CALL vs PUT strictly from Price Action logic first, indicators as minor auxiliary
  const evaluateSetup = (dir: TradeDirection) => {
    const checks: DecisionCheckItem[] = [];
    const confirmed: string[] = [];
    const rejections: string[] = [];
    let score = 0;

    if (dir === 'CALL') {
      // 1. Direção da estrutura
      const structBull =
        marketState === 'TENDÊNCIA DE ALTA' ||
        chochDirection === 'ALTA' ||
        bosDirection === 'ALTA' ||
        (marketState === 'CONSOLIDAÇÃO' && nearDemandOrSupport !== undefined);
      if (structBull) score += 18;
      checks.push({
        step: 1,
        question: 'Direção da estrutura do mercado?',
        answer: `${marketState} (${structureTag})`,
        passed: structBull,
      });

      // 2. Liquidez mais próxima
      const roomUp = nearestBSL !== null ? nearestBSL - price : atr * 2;
      const liqOk = roomUp >= atr * 0.7;
      if (liqOk) score += 10;
      checks.push({
        step: 2,
        question: 'Onde está a liquidez mais próxima?',
        answer: `BSL alvo em ${nearestBSL?.toFixed(5) ?? 'N/D'} · SSL abaixo em ${nearestSSL?.toFixed(5) ?? 'N/D'}`,
        passed: liqOk,
      });

      // 3. Zona importante (POI / OB / FVG / Demand / Discount)
      const inBullPoi = Boolean(
        nearBullOB || nearBullFVG || nearDemandOrSupport || premiumDiscountZone === 'DISCOUNT',
      );
      if (inBullPoi) score += 18;
      const poiLabels = [
        nearBullOB ? 'Bullish OB' : null,
        nearBullFVG ? 'Bullish FVG' : null,
        nearDemandOrSupport ? `${nearDemandOrSupport.kind} (${nearDemandOrSupport.touches}x)` : null,
        premiumDiscountZone === 'DISCOUNT' ? 'Zona Discount' : null,
      ].filter(Boolean);
      checks.push({
        step: 3,
        question: 'O preço está numa zona importante (POI)?',
        answer: poiLabels.length > 0 ? poiLabels.join(' + ') : 'Sem POI comprador claro próximo',
        passed: inBullPoi,
      });

      // 4. Varrimento de liquidez / falso rompimento
      const sslSweep = sweepDetected === 'SSL_SWEEP';
      if (sslSweep) score += 12;
      checks.push({
        step: 4,
        question: 'Houve varrimento de liquidez?',
        answer: sslSweep ? 'Sim: Liquidity Sweep em SSL com rejeição compradora' : 'Sem varrimento SSL recente',
        passed: sslSweep,
      });

      // 5. BOS ou CHOCH
      const bosOrChoch = bosDirection === 'ALTA' || chochDirection === 'ALTA' || retestDetected;
      if (bosOrChoch) score += 12;
      checks.push({
        step: 5,
        question: 'Existe BOS ou CHOCH?',
        answer:
          chochDirection === 'ALTA'
            ? 'CHOCH de Alta detetado'
            : bosDirection === 'ALTA'
            ? 'BOS de Alta confirmado'
            : 'Sem BOS/CHOCH altista recente',
        passed: bosOrChoch,
      });

      // 6. Confirmação das velas
      const candleBull = candleReading.bias === 'ALTA';
      if (candleBull) score += 14;
      checks.push({
        step: 6,
        question: 'Existe confirmação através das velas?',
        answer: `${candleReading.name} (Corpo ${candleReading.bodyPercent}%, Pavio Inf. ${candleReading.lowerWickPercent}%)`,
        passed: candleBull,
      });

      // 7. Força suficiente (+ indicadores auxiliares)
      const auxAgree = auxEma9 >= auxEma21 && auxRsi14 >= 45 && auxRsi14 <= 70 && auxMacdHist >= 0;
      const hasStrength =
        (legNature !== 'CORRETIVO' || sslSweep) &&
        !candleReading.momentumNote.includes('exaustão') &&
        (auxAgree || candleReading.bodyPercent >= 50);
      if (hasStrength) score += 8;
      checks.push({
        step: 7,
        question: 'O movimento tem força suficiente?',
        answer: `${candleReading.momentumNote} · Auxiliares: ${auxAgree ? 'EMA/RSI/MACD favoráveis' : 'Auxiliares neutros'}`,
        passed: hasStrength,
      });

      // 8. Espaço para desenvolver o movimento (opções binárias)
      const isBullBreakout = bosDirection === 'ALTA' || chochDirection === 'ALTA';
      const roomClear =
        (isBullBreakout || (!nearSupplyOrResistance && !nearBearOB)) &&
        (roomUp >= atr * 0.55 || isBullBreakout);
      if (roomClear) score += 8;
      checks.push({
        step: 8,
        question: 'Existe espaço livre até à próxima zona contrária?',
        answer: roomClear
          ? `Sim (${(roomUp / Math.max(atr, 1e-9)).toFixed(1)}x ATR até próxima liquidez/resistência)`
          : 'Resistência ou Bearish OB muito próximo acima',
        passed: roomClear,
      });

      // 9. Não entrar demasiado tarde
      const lastSpanAtr = (last.max - last.min) / Math.max(atr, 1e-9);
      const isPullbackBullEntry = Boolean(nearBullOB || nearBullFVG || nearDemandOrSupport || retestDetected || sslSweep);
      const isTrendBreakoutBull = marketState === 'TENDÊNCIA DE ALTA' && (bosDirection === 'ALTA' || trendlineState === 'LTA ATIVA');
      const notTooLate =
        lastSpanAtr <= 2.5 &&
        (premiumDiscountZone !== 'PREMIUM' || isTrendBreakoutBull || retestDetected);
      checks.push({
        step: 9,
        question: 'A entrada não acontece demasiado tarde?',
        answer: notTooLate
          ? isTrendBreakoutBull
            ? 'Timing válido de continuação estrutural em tendência de alta'
            : 'Timing adequado junto à zona de reação'
          : 'Movimento já esticado / zona Premium desfavorável para CALL',
        passed: notTooLate,
      });

      // 10. Expiração compatível com timeframe & volatilidade
      const expCompatible =
        volatilityState === 'IDEAL' &&
        durationMinutes * 60 >= timeframeSeconds &&
        durationMinutes * 60 <= timeframeSeconds * 5;
      checks.push({
        step: 10,
        question: 'Expiração compatível com vela e volatilidade?',
        answer: expCompatible
          ? `Sim: expiração ${durationMinutes}m para velas de ${timeframeSeconds / 60}m (volatilidade IDEAL)`
          : `Incompatível: volatilidade ${volatilityState} ou expiração fora da janela ideal`,
        passed: expCompatible,
      });

      for (const c of checks) {
        if (c.passed) confirmed.push(`${c.step}. ${c.question.replace('?', '')}: ${c.answer}`);
        else rejections.push(`${c.question} ${c.answer}`);
      }

      const setupValidated =
        (isPullbackBullEntry && (bosOrChoch || sslSweep || retestDetected || hasStrength)) ||
        (isTrendBreakoutBull && hasStrength);

      const criticalPassed =
        structBull &&
        candleBull &&
        roomClear &&
        notTooLate &&
        expCompatible &&
        setupValidated;

      return { dir, score: Math.min(100, score), checks, confirmed, rejections, criticalPassed };
    } else {
      // PUT Evaluation
      const structBear =
        marketState === 'TENDÊNCIA DE BAIXA' ||
        chochDirection === 'BAIXA' ||
        bosDirection === 'BAIXA' ||
        (marketState === 'CONSOLIDAÇÃO' && nearSupplyOrResistance !== undefined);
      if (structBear) score += 18;
      checks.push({
        step: 1,
        question: 'Direção da estrutura do mercado?',
        answer: `${marketState} (${structureTag})`,
        passed: structBear,
      });

      const roomDown = nearestSSL !== null ? price - nearestSSL : atr * 2;
      const liqOk = roomDown >= atr * 0.55 || bosDirection === 'BAIXA';
      if (liqOk) score += 10;
      checks.push({
        step: 2,
        question: 'Onde está a liquidez mais próxima?',
        answer: `SSL alvo em ${nearestSSL?.toFixed(5) ?? 'N/D'} · BSL acima em ${nearestBSL?.toFixed(5) ?? 'N/D'}`,
        passed: liqOk,
      });

      const inBearPoi = Boolean(
        nearBearOB || nearBearFVG || nearSupplyOrResistance || premiumDiscountZone === 'PREMIUM' || retestDetected,
      );
      if (inBearPoi) score += 18;
      const poiLabels = [
        nearBearOB ? 'Bearish OB' : null,
        nearBearFVG ? 'Bearish FVG' : null,
        nearSupplyOrResistance ? `${nearSupplyOrResistance.kind} (${nearSupplyOrResistance.touches}x)` : null,
        premiumDiscountZone === 'PREMIUM' ? 'Zona Premium' : null,
      ].filter(Boolean);
      checks.push({
        step: 3,
        question: 'O preço está numa zona importante (POI)?',
        answer: poiLabels.length > 0 ? poiLabels.join(' + ') : 'Sem POI vendedor claro próximo',
        passed: inBearPoi,
      });

      const bslSweep = sweepDetected === 'BSL_SWEEP';
      if (bslSweep) score += 12;
      checks.push({
        step: 4,
        question: 'Houve varrimento de liquidez?',
        answer: bslSweep ? 'Sim: Liquidity Sweep em BSL com rejeição vendedora' : 'Sem varrimento BSL recente',
        passed: bslSweep,
      });

      const bosOrChoch = bosDirection === 'BAIXA' || chochDirection === 'BAIXA' || retestDetected;
      if (bosOrChoch) score += 12;
      checks.push({
        step: 5,
        question: 'Existe BOS ou CHOCH?',
        answer:
          chochDirection === 'BAIXA'
            ? 'CHOCH de Baixa detetado'
            : bosDirection === 'BAIXA'
            ? 'BOS de Baixa confirmado'
            : 'Sem BOS/CHOCH baixista recente',
        passed: bosOrChoch,
      });

      const candleBear = candleReading.bias === 'BAIXA';
      if (candleBear) score += 14;
      checks.push({
        step: 6,
        question: 'Existe confirmação através das velas?',
        answer: `${candleReading.name} (Corpo ${candleReading.bodyPercent}%, Pavio Sup. ${candleReading.upperWickPercent}%)`,
        passed: candleBear,
      });

      const auxAgree = auxEma9 <= auxEma21 && auxRsi14 <= 55 && auxRsi14 >= 28 && auxMacdHist <= 0;
      const hasStrength =
        (legNature !== 'CORRETIVO' || bslSweep || retestDetected) &&
        !candleReading.momentumNote.includes('exaustão') &&
        (auxAgree || candleReading.bodyPercent >= 48);
      if (hasStrength) score += 8;
      checks.push({
        step: 7,
        question: 'O movimento tem força suficiente?',
        answer: `${candleReading.momentumNote} · Auxiliares: ${auxAgree ? 'EMA/RSI/MACD favoráveis' : 'Auxiliares neutros'}`,
        passed: hasStrength,
      });

      const isBearBreakout = bosDirection === 'BAIXA' || chochDirection === 'BAIXA';
      const roomClear =
        (isBearBreakout || (!nearDemandOrSupport && !nearBullOB)) &&
        (roomDown >= atr * 0.55 || isBearBreakout);
      if (roomClear) score += 8;
      checks.push({
        step: 8,
        question: 'Existe espaço livre até à próxima zona contrária?',
        answer: roomClear
          ? `Sim (${(roomDown / Math.max(atr, 1e-9)).toFixed(1)}x ATR até próxima liquidez/suporte)`
          : 'Suporte ou Bullish OB muito próximo abaixo',
        passed: roomClear,
      });

      const lastSpanAtr = (last.max - last.min) / Math.max(atr, 1e-9);
      const isPullbackBearEntry = Boolean(nearBearOB || nearBearFVG || nearSupplyOrResistance || retestDetected || bslSweep);
      const isTrendBreakoutBear = marketState === 'TENDÊNCIA DE BAIXA' && (bosDirection === 'BAIXA' || trendlineState === 'LTB ATIVA');
      const notTooLate =
        lastSpanAtr <= 2.5 &&
        (premiumDiscountZone !== 'DISCOUNT' || isTrendBreakoutBear || retestDetected);
      checks.push({
        step: 9,
        question: 'A entrada não acontece demasiado tarde?',
        answer: notTooLate
          ? isTrendBreakoutBear
            ? 'Timing válido de continuação estrutural em tendência de baixa'
            : 'Timing adequado junto à zona de rejeição'
          : 'Movimento já esticado / zona Discount desfavorável para PUT',
        passed: notTooLate,
      });

      const expCompatible =
        volatilityState === 'IDEAL' &&
        durationMinutes * 60 >= timeframeSeconds &&
        durationMinutes * 60 <= timeframeSeconds * 5;
      checks.push({
        step: 10,
        question: 'Expiração compatível com vela e volatilidade?',
        answer: expCompatible
          ? `Sim: expiração ${durationMinutes}m para velas de ${timeframeSeconds / 60}m (volatilidade IDEAL)`
          : `Incompatível: volatilidade ${volatilityState} ou expiração fora da janela ideal`,
        passed: expCompatible,
      });

      for (const c of checks) {
        if (c.passed) confirmed.push(`${c.step}. ${c.question.replace('?', '')}: ${c.answer}`);
        else rejections.push(`${c.question} ${c.answer}`);
      }

      const setupValidated =
        (isPullbackBearEntry && (bosOrChoch || bslSweep || retestDetected || hasStrength)) ||
        (isTrendBreakoutBear && hasStrength);

      const criticalPassed =
        structBear &&
        candleBear &&
        roomClear &&
        notTooLate &&
        expCompatible &&
        setupValidated;

      return { dir, score: Math.min(100, score), checks, confirmed, rejections, criticalPassed };
    }
  };

  const callEval = evaluateSetup('CALL');
  const putEval = evaluateSetup('PUT');
  const best = callEval.score >= putEval.score ? callEval : putEval;

  // Conflict detection: only block when BOTH directions are genuinely strong and nearly tied
  const conflictingSignals =
    Math.abs(callEval.score - putEval.score) < 10 &&
    Math.min(callEval.score, putEval.score) >= 56;

  const canEnter =
    dataFresh &&
    volatilityState === 'IDEAL' &&
    !conflictingSignals &&
    best.criticalPassed &&
    best.score >= minConfidence;

  const rejectionReasons = [...best.rejections];
  if (!dataFresh) {
    rejectionReasons.unshift('Velas desatualizadas ou incompletas — entradas bloqueadas por segurança.');
  } else if (conflictingSignals) {
    rejectionReasons.unshift('Sinais contraditórios equilibrados entre compra e venda — NÃO ENTRAR.');
  } else if (best.score < minConfidence) {
    rejectionReasons.push(
      `Pontuação de confluência (${best.score}/100) abaixo do mínimo (${minConfidence}/100).`,
    );
  }

  const finalDirection: TradeDirection | 'AGUARDAR' = canEnter ? best.dir : 'AGUARDAR';

  const testedZoneParts = [
    nearBullOB ? `Bullish OB (${nearBullOB.low.toFixed(5)}–${nearBullOB.high.toFixed(5)})` : null,
    nearBearOB ? `Bearish OB (${nearBearOB.low.toFixed(5)}–${nearBearOB.high.toFixed(5)})` : null,
    nearBullFVG ? `Bullish FVG` : null,
    nearBearFVG ? `Bearish FVG` : null,
    nearDemandOrSupport ? `Zona ${nearDemandOrSupport.kind} (${nearDemandOrSupport.touches} reações)` : null,
    nearSupplyOrResistance ? `Zona ${nearSupplyOrResistance.kind} (${nearSupplyOrResistance.touches} reações)` : null,
  ].filter(Boolean);

  const testedZone =
    testedZoneParts.length > 0
      ? testedZoneParts.join(' · ')
      : `Região ${premiumDiscountZone} (${rangePositionPercent}% do range)`;

  const explanation: PriceActionSnapshot['explanation'] = {
    whatPriceIsDoing: `Preço em ${price.toFixed(price < 5 ? 5 : 2)} num movimento ${legNature.toLowerCase()} (${buyerSellerBalance}).`,
    currentStructure: `${marketState} (${structureTag}) · BOS: ${bosDirection} · CHOCH: ${chochDirection} · ${trendlineState}.`,
    liquidityLocation: `BSL próxima em ${nearestBSL?.toFixed(5) ?? 'N/D'} e SSL em ${nearestSSL?.toFixed(5) ?? 'N/D'}${sweepDetected !== 'NENHUM' ? ` · Varrimento detetado (${sweepDetected})` : ''}.`,
    testedZone,
    identifiedConfirmation: `${candleReading.name} — ${candleReading.momentumNote}.`,
    decisionSummary: canEnter
      ? `Oportunidade ${finalDirection} validada (${best.score}/100): estrutura, zona de interesse e confirmação das velas alinhadas com espaço para expiração de ${durationMinutes}m.`
      : `NÃO ENTRAR (${best.score}/100): ${rejectionReasons[0] || 'Aguardar confirmação clara da lógica do preço.'}`,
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
    },
    direction: finalDirection,
    confidenceScore: best.score,
    confirmedReasons: best.confirmed,
    rejectionReasons: canEnter ? [] : rejectionReasons,
  };
}
