import type {
  Candle,
  ChartContextWickTrapAnalysis,
  ChartContextWickTrapState,
  TradeDirection,
} from '../../shared/types.ts';
import { resolveClosedCandles } from './LogicaDoPrecoEngine.ts';

interface SwingPoint {
  index: number;
  time: number;
  type: 'HIGH' | 'LOW';
  price: number;
  candle: Candle;
}

interface KeyRegion {
  type: 'RESISTENCIA' | 'SUPORTE' | 'PAVIO_RELEVANTE';
  price: number;
  strength: number; // 1 to 5 based on touches
  candleTime: number;
}

function candleDir(c: Candle, dojiTol: number): 'VERDE' | 'VERMELHA' | 'DOJI' {
  const diff = c.close - c.open;
  if (Math.abs(diff) <= dojiTol) return 'DOJI';
  return diff > 0 ? 'VERDE' : 'VERMELHA';
}

function wickMetrics(c: Candle) {
  const totalRange = Math.max(1e-9, c.max - c.min);
  const bodySize = Math.abs(c.close - c.open);
  const upperWick = Math.max(0, c.max - Math.max(c.open, c.close));
  const lowerWick = Math.max(0, Math.min(c.open, c.close) - c.min);
  return {
    totalRange,
    bodySize,
    upperWick,
    lowerWick,
    bodyRatio: bodySize / totalRange,
    upperWickRatio: upperWick / totalRange,
    lowerWickRatio: lowerWick / totalRange,
  };
}

/**
 * Detect swing highs and swing lows over closed candle series
 */
function findSwingPoints(candles: Candle[], windowSize = 2): SwingPoint[] {
  const points: SwingPoint[] = [];
  if (candles.length < windowSize * 2 + 1) return points;

  for (let i = windowSize; i < candles.length - windowSize; i++) {
    const cur = candles[i];
    let isHigh = true;
    let isLow = true;

    for (let j = 1; j <= windowSize; j++) {
      if (candles[i - j].max >= cur.max || candles[i + j].max > cur.max) {
        isHigh = false;
      }
      if (candles[i - j].min <= cur.min || candles[i + j].min < cur.min) {
        isLow = false;
      }
    }

    if (isHigh) {
      points.push({ index: i, time: cur.from, type: 'HIGH', price: cur.max, candle: cur });
    }
    if (isLow) {
      points.push({ index: i, time: cur.from, type: 'LOW', price: cur.min, candle: cur });
    }
  }

  return points;
}

/**
 * Identify important price regions with multi-touch clustering
 */
function identifyKeyRegions(candles: Candle[], swings: SwingPoint[], atr: number): KeyRegion[] {
  const regions: KeyRegion[] = [];
  const clusterTol = Math.max(atr * 0.25, 1e-5);

  // Group swings by proximity
  for (const sw of swings) {
    const existing = regions.find((r) => Math.abs(r.price - sw.price) <= clusterTol);
    if (existing) {
      existing.strength = Math.min(5, existing.strength + 1);
      existing.price = (existing.price * (existing.strength - 1) + sw.price) / existing.strength;
    } else {
      regions.push({
        type: sw.type === 'HIGH' ? 'RESISTENCIA' : 'SUPORTE',
        price: sw.price,
        strength: 1,
        candleTime: sw.time,
      });
    }
  }

  // Also include prominent long wicks from the last 15 candles
  const recent = candles.slice(-15);
  for (const c of recent) {
    const m = wickMetrics(c);
    if (m.upperWick >= atr * 0.4 && m.upperWickRatio >= 0.35) {
      const existing = regions.find((r) => Math.abs(r.price - c.max) <= clusterTol);
      if (existing) {
        existing.strength = Math.min(5, existing.strength + 1);
      } else {
        regions.push({
          type: 'PAVIO_RELEVANTE',
          price: c.max,
          strength: 2,
          candleTime: c.from,
        });
      }
    }
    if (m.lowerWick >= atr * 0.4 && m.lowerWickRatio >= 0.35) {
      const existing = regions.find((r) => Math.abs(r.price - c.min) <= clusterTol);
      if (existing) {
        existing.strength = Math.min(5, existing.strength + 1);
      } else {
        regions.push({
          type: 'PAVIO_RELEVANTE',
          price: c.min,
          strength: 2,
          candleTime: c.from,
        });
      }
    }
  }

  return regions;
}

/**
 * Core Analyzer: Contexto Geral do Gráfico & Travamento de Pavio
 */
export function analyzeChartContextWickTrap(params: {
  candles: Candle[];
  atr: number;
  serverTimestampSec?: number;
}): ChartContextWickTrapAnalysis {
  const { candles, atr: rawAtr, serverTimestampSec } = params;
  const { closedCandles } = resolveClosedCandles(candles, serverTimestampSec);

  const fallback: ChartContextWickTrapAnalysis = {
    state: 'A ANALISAR CONTEXTO GERAL',
    marketStructure: 'INDEFINIDO',
    dominantForce: 'INDEFINICAO',
    lossOfStrength: 'NENHUMA',
    wickTrap: 'NENHUM',
    trapLevel: null,
    nearestRegionDistanceAtr: 999,
    nearestRegionType: 'NENHUMA',
    decision: 'HOLD',
    scoreContribution: 0,
    authorized: false,
    reason: 'Histórico de velas fechadas insuficiente para análise do contexto geral.',
  };

  if (closedCandles.length < 15) {
    return fallback;
  }

  const atr = Math.max(rawAtr || 0.0001, 1e-6);
  const dojiTol = Math.max(atr * 0.04, 1e-7);
  const trapTol = Math.max(atr * 0.18, 1e-6);

  // 1. SWINGS & MARKET STRUCTURE
  const swings = findSwingPoints(closedCandles, 2);
  const swingHighs = swings.filter((s) => s.type === 'HIGH').slice(-4);
  const swingLows = swings.filter((s) => s.type === 'LOW').slice(-4);

  let marketStructure: ChartContextWickTrapAnalysis['marketStructure'] = 'INDEFINIDO';
  let dominantForce: ChartContextWickTrapAnalysis['dominantForce'] = 'INDEFINICAO';

  if (swingHighs.length >= 2 && swingLows.length >= 2) {
    const lastHigh = swingHighs[swingHighs.length - 1].price;
    const prevHigh = swingHighs[swingHighs.length - 2].price;
    const lastLow = swingLows[swingLows.length - 1].price;
    const prevLow = swingLows[swingLows.length - 2].price;

    if (lastHigh > prevHigh && lastLow >= prevLow) {
      marketStructure = 'TOPOS_E_FUNDOS_ASCENDENTES';
      dominantForce = 'COMPRADORES';
    } else if (lastHigh <= prevHigh && lastLow < prevLow) {
      marketStructure = 'TOPOS_E_FUNDOS_DESCENDENTES';
      dominantForce = 'VENDEDORES';
    } else if (Math.abs(lastHigh - prevHigh) <= atr * 0.4 && Math.abs(lastLow - prevLow) <= atr * 0.4) {
      marketStructure = 'LATERALIZACAO';
      dominantForce = 'INDEFINICAO';
    } else {
      marketStructure = 'INDEFINIDO';
      dominantForce = 'INDEFINICAO';
    }
  } else {
    // Shorter-term slope fallback over last 6 candles
    const recent6 = closedCandles.slice(-6);
    const firstClose = recent6[0].close;
    const lastClose = recent6[recent6.length - 1].close;
    const netChange = lastClose - firstClose;
    if (netChange > atr * 0.8) {
      marketStructure = 'TOPOS_E_FUNDOS_ASCENDENTES';
      dominantForce = 'COMPRADORES';
    } else if (netChange < -atr * 0.8) {
      marketStructure = 'TOPOS_E_FUNDOS_DESCENDENTES';
      dominantForce = 'VENDEDORES';
    } else {
      marketStructure = 'LATERALIZACAO';
      dominantForce = 'INDEFINICAO';
    }
  }

  // 2. IMPORTANT REGIONS & NEAREST BARRIER DISTANCE
  const keyRegions = identifyKeyRegions(closedCandles, swings, atr);
  const currentCandle = closedCandles[closedCandles.length - 1];
  const prevCandle = closedCandles[closedCandles.length - 2];
  const prev2Candle = closedCandles.length >= 3 ? closedCandles[closedCandles.length - 3] : null;

  let nearestRegionDistanceAtr = 999;
  let nearestRegionType: ChartContextWickTrapAnalysis['nearestRegionType'] = 'NENHUMA';

  for (const reg of keyRegions) {
    const dist = Math.abs(currentCandle.close - reg.price) / atr;
    if (dist < nearestRegionDistanceAtr) {
      nearestRegionDistanceAtr = Number(dist.toFixed(2));
      nearestRegionType = reg.type;
    }
  }

  // 3. DETECTOR DE PERDA DE FORÇA (Loss of Momentum / Exhaustion)
  let lossOfStrength: ChartContextWickTrapAnalysis['lossOfStrength'] = 'NENHUMA';
  const recent3 = closedCandles.slice(-3);
  const curM = wickMetrics(currentCandle);
  const prevM = wickMetrics(prevCandle);
  const prev2M = prev2Candle ? wickMetrics(prev2Candle) : null;

  const curDir = candleDir(currentCandle, dojiTol);
  const prevDir = candleDir(prevCandle, dojiTol);

  // Bullish loss of strength:
  // - Amplitude shrinking consecutively on green candles
  // - Repeated rejection wicks at top
  // - Or failure to make higher high despite upward attempts
  const shrinkingBullish =
    curDir === 'VERDE' &&
    prevDir === 'VERDE' &&
    curM.bodySize < prevM.bodySize * 0.75 &&
    (prev2M ? prevM.bodySize <= prev2M.bodySize * 0.9 : true);
  const upperRejectionExhaustion =
    curM.upperWick >= atr * 0.35 && curM.upperWickRatio >= 0.35 && currentCandle.close <= prevCandle.max;
  const failedBullishPush =
    currentCandle.max <= prevCandle.max && curDir === 'VERMELHA' && prevDir === 'VERDE' && prevM.upperWickRatio >= 0.3;

  if (shrinkingBullish || upperRejectionExhaustion || failedBullishPush) {
    lossOfStrength = 'COMPRADORA';
  }

  // Bearish loss of strength:
  // - Amplitude shrinking consecutively on red candles
  // - Repeated rejection wicks at bottom
  // - Or failure to make lower low despite downward attempts
  const shrinkingBearish =
    curDir === 'VERMELHA' &&
    prevDir === 'VERMELHA' &&
    curM.bodySize < prevM.bodySize * 0.75 &&
    (prev2M ? prevM.bodySize <= prev2M.bodySize * 0.9 : true);
  const lowerRejectionExhaustion =
    curM.lowerWick >= atr * 0.35 && curM.lowerWickRatio >= 0.35 && currentCandle.close >= prevCandle.min;
  const failedBearishPush =
    currentCandle.min >= prevCandle.min && curDir === 'VERDE' && prevDir === 'VERMELHA' && prevM.lowerWickRatio >= 0.3;

  if (shrinkingBearish || lowerRejectionExhaustion || failedBearishPush) {
    lossOfStrength = lossOfStrength === 'COMPRADORA' ? 'NENHUMA' : 'VENDEDORA';
  }

  // 4. DETECTOR DE TRAVAMENTO DE PAVIO (Wick Trap)
  // Check if current or previous candle tested an earlier prominent wick within trapTol
  // and got trapped without body breaking through
  let wickTrap: ChartContextWickTrapAnalysis['wickTrap'] = 'NENHUM';
  let trapLevel: number | null = null;

  // Search through prior candles (excluding current) for a wick that trapped price
  const priorCandles = closedCandles.slice(-12, -1);

  // Check Travamento Superior:
  for (let i = priorCandles.length - 1; i >= 0; i--) {
    const candidate = priorCandles[i];
    const candM = wickMetrics(candidate);
    if (candM.upperWick >= atr * 0.25) {
      // Current or prev candle tested this upper wick
      const upperWickTip = candidate.max;
      const tested =
        (Math.abs(currentCandle.max - upperWickTip) <= trapTol || Math.abs(prevCandle.max - upperWickTip) <= trapTol) &&
        currentCandle.close <= upperWickTip + trapTol * 0.2 &&
        prevCandle.close <= upperWickTip + trapTol * 0.2;

      // Trapped without closing above with body
      if (tested) {
        wickTrap = 'SUPERIOR';
        trapLevel = upperWickTip;
        break;
      }
    }
  }

  // Check Travamento Inferior:
  if (wickTrap === 'NENHUM') {
    for (let i = priorCandles.length - 1; i >= 0; i--) {
      const candidate = priorCandles[i];
      const candM = wickMetrics(candidate);
      if (candM.lowerWick >= atr * 0.25) {
        // Current or prev candle tested this lower wick
        const lowerWickTip = candidate.min;
        const tested =
          (Math.abs(currentCandle.min - lowerWickTip) <= trapTol || Math.abs(prevCandle.min - lowerWickTip) <= trapTol) &&
          currentCandle.close >= lowerWickTip - trapTol * 0.2 &&
          prevCandle.close >= lowerWickTip - trapTol * 0.2;

        if (tested) {
          wickTrap = 'INFERIOR';
          trapLevel = lowerWickTip;
          break;
        }
      }
    }
  }

  // 5. DECISION & STATE MACHINE
  let state: ChartContextWickTrapState = 'A ANALISAR CONTEXTO GERAL';
  let decision: 'CALL' | 'PUT' | 'HOLD' = 'HOLD';
  let scoreContribution = 0;
  let authorized = false;
  let reason = '';

  // Determine state progression
  if (marketStructure === 'LATERALIZACAO') {
    state = 'MERCADO INDEFINIDO';
    reason = 'Mercado em lateralização/consolidação sem direcionalidade clara.';
  } else if (dominantForce === 'COMPRADORES') {
    state = 'CONTEXTO COMPRADOR';
  } else if (dominantForce === 'VENDEDORES') {
    state = 'CONTEXTO VENDEDOR';
  }

  if (lossOfStrength === 'COMPRADORA') {
    state = 'PERDA DE FORÇA COMPRADORA';
  } else if (lossOfStrength === 'VENDEDORA') {
    state = 'PERDA DE FORÇA VENDEDORA';
  }

  if (wickTrap === 'SUPERIOR') {
    state = 'TRAVAMENTO SUPERIOR IDENTIFICADO';
  } else if (wickTrap === 'INFERIOR') {
    state = 'TRAVAMENTO INFERIOR IDENTIFICADO';
  }

  // EVALUATE CALL:
  // Contexto comprador + suporte relevante OU perda de força vendedora + travamento inferior confirmado
  const callConfirmed =
    (dominantForce === 'COMPRADORES' && curDir === 'VERDE' && nearestRegionType !== 'RESISTENCIA') ||
    (wickTrap === 'INFERIOR' && (lossOfStrength === 'VENDEDORA' || curDir === 'VERDE') && curDir === 'VERDE');

  // EVALUATE PUT:
  // Contexto vendedor + resistência relevante OU perda de força compradora + travamento superior confirmado
  const putConfirmed =
    (dominantForce === 'VENDEDORES' && curDir === 'VERMELHA' && nearestRegionType !== 'SUPORTE') ||
    (wickTrap === 'SUPERIOR' && (lossOfStrength === 'COMPRADORA' || curDir === 'VERMELHA') && curDir === 'VERMELHA');

  if (callConfirmed && !putConfirmed) {
    state = 'CONTEXTO CONFIRMADO';
    decision = 'CALL';
    authorized = true;
    scoreContribution = wickTrap === 'INFERIOR' ? 10 : 7;
    reason =
      wickTrap === 'INFERIOR'
        ? `Travamento inferior em ${trapLevel?.toFixed(5)} com rejeição e confirmação compradora.`
        : `Contexto comprador estrutural (${marketStructure}) com fluxo a favor.`;
  } else if (putConfirmed && !callConfirmed) {
    state = 'CONTEXTO CONFIRMADO';
    decision = 'PUT';
    authorized = true;
    scoreContribution = wickTrap === 'SUPERIOR' ? 10 : 7;
    reason =
      wickTrap === 'SUPERIOR'
        ? `Travamento superior em ${trapLevel?.toFixed(5)} com rejeição e confirmação vendedora.`
        : `Contexto vendedor estrutural (${marketStructure}) com fluxo a favor.`;
  } else if (wickTrap !== 'NENHUM' && !callConfirmed && !putConfirmed) {
    state = 'A AGUARDAR CONFIRMAÇÃO';
    decision = 'HOLD';
    authorized = false;
    scoreContribution = 2;
    reason = `Travamento de pavio ${wickTrap} detetado em ${trapLevel?.toFixed(5)}; aguarda vela fechada de confirmação.`;
  } else {
    decision = 'HOLD';
    authorized = false;
    scoreContribution = 0;
    if (!reason) {
      reason = 'Contexto neutro ou sem confirmação de travamento/perda de força para entrada.';
    }
  }

  return {
    state,
    marketStructure,
    dominantForce,
    lossOfStrength,
    wickTrap,
    trapLevel,
    nearestRegionDistanceAtr,
    nearestRegionType,
    decision,
    scoreContribution,
    authorized,
    reason,
  };
}
