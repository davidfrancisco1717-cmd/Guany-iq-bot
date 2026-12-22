import type {
  Candle,
  IndependentStrategyAnalysis,
  MajorityDirection,
  MarketCategory,
  SupportResistanceChewedStats,
  SupportResistanceConfirmationState,
  SupportResistanceMarketCondition,
  SupportResistanceOpportunityType,
  SupportResistanceScoreBreakdown,
  SupportResistanceSnapshot,
  SupportResistanceTimeframeSource,
  SupportResistanceTouchEvent,
  SupportResistanceTouchReaction,
  SupportResistanceTouchStage,
  SupportResistanceZoneSnapshot,
  SupportResistanceZoneType,
} from '../../shared/types.ts';
import { medianCandleRange } from './PriceRangeHelper.ts';
import {
  analyzeOtcCycles,
  buildChecklist3Questions,
  classifyMarketContext6,
  classifyZoneHealthState,
  detectOtcPatterns,
  evaluateIntracandleRetraction,
  evaluatePressureInfo,
  evaluateRejectionTrigger,
  inferMarketCategory,
  resolveDecisionClassification,
  resolveTradingSession,
} from './SupportResistanceEnhancements.ts';

/**
 * Autonomous Support & Resistance Strategy Engine (Pure OHLC Price Knowledge).
 *
 * ZERO technical indicators: no EMA, SMA, RSI, MACD, ADX, ATR, Stochastic,
 * CCI, Bollinger Bands, or VWAP.
 *
 * Core lesson rules implemented faithfully:
 * 1. Market Condition (3 states): LATERALIZADO, TENDENCIA_ALTA, TENDENCIA_BAIXA.
 *    Third-touch entries execute EXCLUSIVELY in LATERALIZADO markets.
 * 2. Zones identified directly from prior highs, lows, reactions, wick extremes,
 *    and candle bodies (never single exact lines). Optional ZigZag swing points
 *    are exposed solely as a non-mandatory visual/reference aid.
 * 3. Distinct touch counting per zone:
 *    - 1st touch: identify & register region (HOLD).
 *    - 2nd touch: verify reaction on second visit (HOLD).
 *    - 3rd touch: valid entry opportunity if market remains LATERALIZADO and
 *      region is intact (CALL on support, PUT on resistance).
 *    - 4th touch+: DO NOT enter; flag elevated breakout risk for separate study.
 *    - Adjacent candles touching the same zone without meaningful price departure
 *      count as a SINGLE touch event.
 * 4. Expiration: always prepared for the NEXT candle (PROXIMA_VELA), strictly
 *    respecting the user's configured timeframe and expiration.
 * 5. Candle patterns: recorded strictly as complementary OHLC description
 *    (no fabricated list of 7 video patterns; never blocks a valid 3rd touch).
 * 6. Invalidation & protection: blocks when non-ranging, region broken by body,
 *    3rd touch expired, touch count uncertain, 4th+ touch, post-breakout loss
 *    cooldown, or high-impact news active.
 */

export interface SupportResistanceContext {
  candles: Candle[];
  asset: string;
  timeframeSeconds: number;
  durationMinutes: number;
  serverTimestampSec?: number;
  marketCategory?: MarketCategory;
  otcObservationWindowMinutes?: number;
  candlesM15?: Candle[];
  candlesH1?: Candle[];
  formingCandle?: Candle | null;
  blockedZoneKeys?: Set<string> | string[];
  highImpactNewsActive?: boolean;
}

interface PivotExt {
  index: number;
  time: number;
  price: number;
  wickExtreme: number;
  bodyBoundary: number;
}

interface RawZoneCluster {
  zoneType: SupportResistanceZoneType;
  timeframeSource: SupportResistanceTimeframeSource;
  regionLow: number;
  regionHigh: number;
  centerPrice: number;
  pivots: PivotExt[];
  lastPivotTime: number;
  zigzagConfirmed: boolean;
}

interface ZigZagSwing {
  index: number;
  time: number;
  price: number;
  kind: 'HIGH' | 'LOW';
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function roundScore(val: number): number {
  return Math.max(0, Math.min(100, Math.round(val)));
}

function buildZoneKey(
  asset: string,
  zoneType: SupportResistanceZoneType,
  centerPrice: number,
  scale: number,
): string {
  const bucket =
    scale > 0
      ? Math.max(scale * 0.5, centerPrice * 0.00015)
      : Math.max(1e-5, centerPrice * 0.0002);
  const rounded = Math.round(centerPrice / bucket) * bucket;
  return `${asset}:${zoneType}:${rounded.toFixed(6)}`;
}

function getCandleMetrics(c: Candle) {
  const range = Math.max(1e-9, c.max - c.min);
  const bodyTop = Math.max(c.open, c.close);
  const bodyBottom = Math.min(c.open, c.close);
  const body = bodyTop - bodyBottom;
  const upperWick = Math.max(0, c.max - bodyTop);
  const lowerWick = Math.max(0, bodyBottom - c.min);
  return {
    range,
    body,
    bodyTop,
    bodyBottom,
    upperWick,
    lowerWick,
    bodyRatio: body / range,
    upperWickRatio: upperWick / range,
    lowerWickRatio: lowerWick / range,
    isBull: c.close > c.open,
    isBear: c.close < c.open,
    isDoji: body / range < 0.08,
  };
}

/**
 * Pure OHLC resampling of operational candles into higher-timeframe bars (M15 / H1).
 */
export function aggregateCandlesToTimeframe(candles: Candle[], targetSeconds: number): Candle[] {
  if (!candles || candles.length === 0 || targetSeconds <= 0) return [];
  const buckets = new Map<number, Candle>();
  for (const c of candles) {
    if (!Number.isFinite(c.from) || !Number.isFinite(c.close)) continue;
    const bucketFrom = Math.floor(c.from / targetSeconds) * targetSeconds;
    const existing = buckets.get(bucketFrom);
    if (!existing) {
      buckets.set(bucketFrom, {
        from: bucketFrom,
        to: bucketFrom + targetSeconds,
        open: c.open,
        close: c.close,
        min: c.min,
        max: c.max,
        volume: c.volume ?? 0,
      });
    } else {
      existing.max = Math.max(existing.max, c.max);
      existing.min = Math.min(existing.min, c.min);
      existing.close = c.close;
      existing.to = Math.max(
        existing.to ?? bucketFrom + targetSeconds,
        c.to ?? bucketFrom + targetSeconds,
      );
      existing.volume = (existing.volume ?? 0) + (c.volume ?? 0);
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.from - b.from);
}

/**
 * Optional ZigZag swing reference computed purely from OHLC price reversals.
 * Never mandatory and never replaces direct wick/body zone reading.
 */
function computeOptionalZigZagSwings(candles: Candle[], minSwingSize: number): ZigZagSwing[] {
  if (candles.length < 5 || minSwingSize <= 0) return [];
  const swings: ZigZagSwing[] = [];
  let dir: 'UP' | 'DOWN' | null = null;
  let extPrice = candles[0].close;
  let extIdx = 0;
  let extTime = candles[0].from;

  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    if (dir === null) {
      if (c.max - extPrice >= minSwingSize) {
        swings.push({ index: extIdx, time: extTime, price: candles[extIdx].min, kind: 'LOW' });
        dir = 'UP';
        extPrice = c.max;
        extIdx = i;
        extTime = c.from;
      } else if (extPrice - c.min >= minSwingSize) {
        swings.push({ index: extIdx, time: extTime, price: candles[extIdx].max, kind: 'HIGH' });
        dir = 'DOWN';
        extPrice = c.min;
        extIdx = i;
        extTime = c.from;
      }
      continue;
    }

    if (dir === 'UP') {
      if (c.max >= extPrice) {
        extPrice = c.max;
        extIdx = i;
        extTime = c.from;
      } else if (extPrice - c.min >= minSwingSize) {
        swings.push({ index: extIdx, time: extTime, price: extPrice, kind: 'HIGH' });
        dir = 'DOWN';
        extPrice = c.min;
        extIdx = i;
        extTime = c.from;
      }
    } else {
      if (c.min <= extPrice) {
        extPrice = c.min;
        extIdx = i;
        extTime = c.from;
      } else if (c.max - extPrice >= minSwingSize) {
        swings.push({ index: extIdx, time: extTime, price: extPrice, kind: 'LOW' });
        dir = 'UP';
        extPrice = c.max;
        extIdx = i;
        extTime = c.from;
      }
    }
  }
  return swings;
}

/**
 * Causal swing high / swing low detection from OHLC extremes and bodies.
 */
function findConfirmedPivots(
  candles: Candle[],
  lookback = 2,
): { highs: PivotExt[]; lows: PivotExt[] } {
  const highs: PivotExt[] = [];
  const lows: PivotExt[] = [];
  if (candles.length < lookback * 2 + 1) return { highs, lows };

  for (let i = lookback; i < candles.length - lookback; i++) {
    const cur = candles[i];

    let isHigh = true;
    let isLow = true;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      if (j < i) {
        if (candles[j].max >= cur.max) isHigh = false;
        if (candles[j].min <= cur.min) isLow = false;
      } else {
        if (candles[j].max > cur.max) isHigh = false;
        if (candles[j].min < cur.min) isLow = false;
      }
      if (!isHigh && !isLow) break;
    }

    if (isHigh) {
      highs.push({
        index: i,
        time: cur.from,
        price: cur.max,
        wickExtreme: cur.max,
        bodyBoundary: Math.max(cur.open, cur.close),
      });
    }
    if (isLow) {
      lows.push({
        index: i,
        time: cur.from,
        price: cur.min,
        wickExtreme: cur.min,
        bodyBoundary: Math.min(cur.open, cur.close),
      });
    }
  }
  return { highs, lows };
}

/**
 * Cluster pivots into price REGIONS delimited by wick extremes and candle bodies.
 */
function clusterPivotsIntoRegions(params: {
  pivots: PivotExt[];
  zoneType: SupportResistanceZoneType;
  timeframeSource: SupportResistanceTimeframeSource;
  tolerance: number;
  maxRegionWidth: number;
  zigzagSwings: ZigZagSwing[];
}): RawZoneCluster[] {
  const { pivots, zoneType, timeframeSource, tolerance, maxRegionWidth, zigzagSwings } = params;
  const sorted = [...pivots].sort((a, b) => a.time - b.time);
  const clusters: RawZoneCluster[] = [];

  for (const p of sorted) {
    let best: RawZoneCluster | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const c of clusters) {
      const dist = Math.abs(p.price - c.centerPrice);
      if (dist <= tolerance && dist < bestDist) {
        best = c;
        bestDist = dist;
      }
    }
    const zzKind = zoneType === 'RESISTENCIA' ? 'HIGH' : 'LOW';
    const matchesZigZag = zigzagSwings.some(
      (z) => z.kind === zzKind && Math.abs(z.price - p.price) <= tolerance * 0.8,
    );

    if (!best) {
      const halfPad = Math.min(
        maxRegionWidth * 0.4,
        Math.max(tolerance * 0.28, Math.abs(p.wickExtreme - p.bodyBoundary)),
      );
      const low =
        zoneType === 'RESISTENCIA'
          ? Math.min(p.bodyBoundary, p.wickExtreme - halfPad * 0.6)
          : p.wickExtreme;
      const high =
        zoneType === 'RESISTENCIA'
          ? p.wickExtreme
          : Math.max(p.bodyBoundary, p.wickExtreme + halfPad * 0.6);
      clusters.push({
        zoneType,
        timeframeSource,
        regionLow: low,
        regionHigh: high,
        centerPrice: (low + high) / 2,
        pivots: [p],
        lastPivotTime: p.time,
        zigzagConfirmed: matchesZigZag,
      });
    } else {
      best.pivots.push(p);
      best.lastPivotTime = Math.max(best.lastPivotTime, p.time);
      best.zigzagConfirmed = best.zigzagConfirmed || matchesZigZag;
      const nextLow = Math.min(
        best.regionLow,
        zoneType === 'SUPORTE' ? p.wickExtreme : Math.min(p.bodyBoundary, p.wickExtreme),
      );
      const nextHigh = Math.max(
        best.regionHigh,
        zoneType === 'RESISTENCIA' ? p.wickExtreme : Math.max(p.bodyBoundary, p.wickExtreme),
      );
      if (nextHigh - nextLow <= maxRegionWidth) {
        best.regionLow = nextLow;
        best.regionHigh = nextHigh;
      } else {
        const mid = best.pivots.reduce((s, x) => s + x.price, 0) / best.pivots.length;
        best.regionLow =
          zoneType === 'SUPORTE'
            ? Math.max(nextLow, mid - maxRegionWidth * 0.6)
            : mid - maxRegionWidth * 0.4;
        best.regionHigh =
          zoneType === 'RESISTENCIA'
            ? Math.min(nextHigh, mid + maxRegionWidth * 0.6)
            : mid + maxRegionWidth * 0.4;
      }
      best.centerPrice = (best.regionLow + best.regionHigh) / 2;
    }
  }

  return clusters;
}

/**
 * Classifies market condition strictly into the 3 required states:
 * LATERALIZADO, TENDENCIA_ALTA, TENDENCIA_BAIXA.
 * Pure OHLC reading — zero technical indicators.
 */
function classifyMarketCondition(
  candles: Candle[],
  medianRange: number,
): {
  condition: SupportResistanceMarketCondition;
  label: string;
} {
  const win = candles.slice(-36);
  if (win.length < 18) {
    return {
      condition: 'LATERALIZADO',
      label: 'Mercado em faixa inicial (poucas velas para tendência definida)',
    };
  }

  const { highs, lows } = findConfirmedPivots(win, 2);
  const lastH = highs[highs.length - 1];
  const prevH = highs[highs.length - 2];
  const lastL = lows[lows.length - 1];
  const prevL = lows[lows.length - 2];

  const recent14 = win.slice(-14);
  const bullCount = recent14.filter((c) => c.close > c.open).length;
  const bearCount = recent14.filter((c) => c.close < c.open).length;
  const netMove = recent14[recent14.length - 1].close - recent14[0].open;
  const normMove = medianRange > 0 ? netMove / medianRange : 0;

  // Overall span ratio: trending markets drift well beyond the swing range
  const windowFirstMid = (win[0].open + win[0].close) / 2;
  const windowLastMid = (win[win.length - 1].open + win[win.length - 1].close) / 2;
  const totalDrift = medianRange > 0 ? (windowLastMid - windowFirstMid) / medianRange : 0;

  const hhhl =
    Boolean(lastH && prevH && lastL && prevL) &&
    lastH.price > prevH.price + medianRange * 0.25 &&
    lastL.price > prevL.price + medianRange * 0.25;
  const lhll =
    Boolean(lastH && prevH && lastL && prevL) &&
    lastH.price < prevH.price - medianRange * 0.25 &&
    lastL.price < prevL.price - medianRange * 0.25;

  // Check whether recent price stays strictly inside the prior established horizontal range
  const priorWin = win.slice(0, Math.max(10, win.length - 6));
  const priorHigh = Math.max(...priorWin.map((c) => c.max));
  const priorLow = Math.min(...priorWin.map((c) => c.min));
  const latestClose = win[win.length - 1].close;
  const breaksAbovePriorRange = latestClose > priorHigh + medianRange * 0.25;
  const breaksBelowPriorRange = latestClose < priorLow - medianRange * 0.25;

  // Horizontal range check: equal highs and equal lows across multiple confirmed swings
  const horizontalCeiling =
    highs.length >= 2 &&
    Math.abs(lastH.price - prevH.price) <= medianRange * 0.7;
  const horizontalFloor =
    lows.length >= 2 &&
    Math.abs(lastL.price - prevL.price) <= medianRange * 0.7;
  const insideHorizontalRange =
    !breaksAbovePriorRange && !breaksBelowPriorRange && (horizontalCeiling || horizontalFloor);

  // Also detect clean stair-step breakout push (4+ consecutive directional closes escaping range)
  let tailBull = 0;
  let tailBear = 0;
  for (let i = win.length - 1; i >= Math.max(0, win.length - 6); i--) {
    if (win[i].close > win[i].open) {
      if (tailBear > 0) break;
      tailBull++;
    } else if (win[i].close < win[i].open) {
      if (tailBull > 0) break;
      tailBear++;
    } else {
      break;
    }
  }

  if (
    !insideHorizontalRange &&
    ((hhhl && normMove >= 1.2) ||
      (totalDrift >= 3.8 && normMove >= 1.8) ||
      (tailBull >= 4 && breaksAbovePriorRange) ||
      (bullCount >= 10 && normMove >= 2.6 && breaksAbovePriorRange))
  ) {
    return {
      condition: 'TENDENCIA_ALTA',
      label: 'Tendência de alta (topos/fundos ascendentes)',
    };
  }

  if (
    !insideHorizontalRange &&
    ((lhll && normMove <= -1.2) ||
      (totalDrift <= -3.8 && normMove <= -1.8) ||
      (tailBear >= 4 && breaksBelowPriorRange) ||
      (bearCount >= 10 && normMove <= -2.6 && breaksBelowPriorRange))
  ) {
    return {
      condition: 'TENDENCIA_BAIXA',
      label: 'Tendência de baixa (topos/fundos descendentes)',
    };
  }

  return {
    condition: 'LATERALIZADO',
    label: 'Mercado lateralizado (preço respeitando faixa)',
  };
}

function getTouchStage(distinctTouches: number): SupportResistanceTouchStage {
  if (distinctTouches <= 0) return 'SEM_TOQUE';
  if (distinctTouches === 1) return 'PRIMEIRO_TOQUE';
  if (distinctTouches === 2) return 'SEGUNDO_TOQUE';
  if (distinctTouches === 3) return 'TERCEIRO_TOQUE';
  return 'QUARTO_TOQUE_OU_MAIS';
}

/**
 * Counts DISTINCT visits (touches) to a zone with mandatory real departure
 * before a subsequent visit increments the counter.
 *
 * Rules:
 * - Two or more adjacent candles touching the same zone without real price
 *   departure count as ONE single touch.
 * - Counter increments only after >= minDepartureBars candles away AND price
 *   moving away by at least minDeparturePrice.
 * - Does not require exact identical touch prices (uses region range + pad).
 */
function evaluateZoneInteractions(params: {
  cluster: RawZoneCluster;
  operationalCandles: Candle[];
  scale: number;
  nowSec: number;
  asset: string;
  blockedKeys: Set<string>;
}): SupportResistanceZoneSnapshot {
  const { cluster, operationalCandles, scale, nowSec, asset, blockedKeys } = params;
  const { regionLow, regionHigh, zoneType } = cluster;
  const zoneWidth = Math.max(1e-9, regionHigh - regionLow);
  const zoneKey = buildZoneKey(asset, zoneType, cluster.centerPrice, scale);
  const pad = Math.max(scale * 0.12, zoneWidth * 0.12);
  const minBreakClearance = Math.max(scale * 0.22, zoneWidth * 0.22);

  // Real departure thresholds before a return counts as a NEW distinct touch
  const minDepartureBars = 2;
  const minDeparturePrice = Math.max(scale * 1.0, zoneWidth * 1.1);

  const touchEvents: SupportResistanceTouchEvent[] = [];
  let inCluster = false;
  let barsOutsideSinceLastTouch = 0;
  let maxDepartureDist = 0;
  let hasDepartedCleanly = true; // first visit always opens Touch #1

  let breakouts = 0;
  let pullbacks = 0;
  let lastBreakoutTime: number | null = null;
  let brokenDirection: 'ACIMA' | 'ABAIXO' | null = null;
  let fourthTouchBreakoutObserved = false;

  for (let i = 0; i < operationalCandles.length; i++) {
    const c = operationalCandles[i];
    const m = getCandleMetrics(c);
    const touchedZone = c.max >= regionLow - pad && c.min <= regionHigh + pad;

    // Check real body breakout clearly outside the zone (wick-only does NOT break)
    const bodyBreakAbove =
      c.close > regionHigh + minBreakClearance &&
      m.bodyTop > regionHigh + minBreakClearance &&
      m.bodyRatio >= 0.45;
    const bodyBreakBelow =
      c.close < regionLow - minBreakClearance &&
      m.bodyBottom < regionLow - minBreakClearance &&
      m.bodyRatio >= 0.45;

    if (touchedZone) {
      if (touchEvents.length === 0 || (!inCluster && hasDepartedCleanly)) {
        const prev = touchEvents[touchEvents.length - 1];
        const distBars = prev ? i - prev.endCandleIndex : null;
        const touchPrice = zoneType === 'SUPORTE' ? c.min : c.max;
        const invasionDepthRatio = Number(
          (zoneType === 'SUPORTE'
            ? Math.max(0, regionHigh - c.min) / Math.max(1e-9, zoneWidth)
            : Math.max(0, c.max - regionLow) / Math.max(1e-9, zoneWidth)
          ).toFixed(2),
        );
        const closedInsideZone = c.close >= regionLow && c.close <= regionHigh;
        const wickIntensity =
          zoneType === 'SUPORTE'
            ? Math.round(m.lowerWickRatio * 100)
            : Math.round(m.upperWickRatio * 100);
        touchEvents.push({
          touchNumber: touchEvents.length + 1,
          startCandleIndex: i,
          endCandleIndex: i,
          startTime: c.from,
          endTime: c.from,
          candleCountInCluster: 1,
          distanceFromPreviousBars: distBars,
          departureDistanceRatio: prev ? Number((maxDepartureDist / Math.max(1e-9, scale)).toFixed(2)) : undefined,
          invasionDepthRatio,
          reactionIntensity: wickIntensity,
          closedInsideZone,
          touchPrice,
          reaction: 'PENDENTE',
          brokeOutByBody: false,
        });
      } else {
        // Adjacent / non-departed candle remains part of the SAME touch event
        const curEvent = touchEvents[touchEvents.length - 1];
        curEvent.endCandleIndex = i;
        curEvent.endTime = c.from;
        curEvent.candleCountInCluster += 1;
        curEvent.touchPrice =
          zoneType === 'SUPORTE'
            ? Math.min(curEvent.touchPrice, c.min)
            : Math.max(curEvent.touchPrice, c.max);
      }

      inCluster = true;
      barsOutsideSinceLastTouch = 0;
      maxDepartureDist = 0;
      hasDepartedCleanly = false;

      const curEvent = touchEvents[touchEvents.length - 1];

      if (zoneType === 'RESISTENCIA' && bodyBreakAbove && brokenDirection !== 'ACIMA') {
        breakouts++;
        brokenDirection = 'ACIMA';
        lastBreakoutTime = c.from;
        curEvent.reaction = 'ROMPIMENTO';
        curEvent.brokeOutByBody = true;
        if (curEvent.touchNumber >= 4) {
          fourthTouchBreakoutObserved = true;
        }
      } else if (zoneType === 'SUPORTE' && bodyBreakBelow && brokenDirection !== 'ABAIXO') {
        breakouts++;
        brokenDirection = 'ABAIXO';
        lastBreakoutTime = c.from;
        curEvent.reaction = 'ROMPIMENTO';
        curEvent.brokeOutByBody = true;
        if (curEvent.touchNumber >= 4) {
          fourthTouchBreakoutObserved = true;
        }
      } else if (curEvent.reaction !== 'ROMPIMENTO') {
        const supportReaction =
          zoneType === 'SUPORTE' &&
          c.close >= regionLow - pad * 0.25 &&
          (m.lowerWickRatio >= 0.22 || m.isBull);
        const resistReaction =
          zoneType === 'RESISTENCIA' &&
          c.close <= regionHigh + pad * 0.25 &&
          (m.upperWickRatio >= 0.22 || m.isBear);
        if (supportReaction || resistReaction) {
          curEvent.reaction = 'REJEICAO';
        } else if (curEvent.reaction === 'PENDENTE') {
          curEvent.reaction = 'NEUTRA';
        }
      }
    } else {
      // Candle did not touch the zone — check directional breakout or meaningful departure
      if (zoneType === 'RESISTENCIA' && bodyBreakAbove && brokenDirection !== 'ACIMA') {
        breakouts++;
        brokenDirection = 'ACIMA';
        lastBreakoutTime = c.from;
        if (touchEvents.length >= 4 && i - touchEvents[touchEvents.length - 1].endCandleIndex <= 3) {
          fourthTouchBreakoutObserved = true;
        }
      } else if (zoneType === 'SUPORTE' && bodyBreakBelow && brokenDirection !== 'ABAIXO') {
        breakouts++;
        brokenDirection = 'ABAIXO';
        lastBreakoutTime = c.from;
        if (touchEvents.length >= 4 && i - touchEvents[touchEvents.length - 1].endCandleIndex <= 3) {
          fourthTouchBreakoutObserved = true;
        }
      }

      if (touchEvents.length > 0) {
        inCluster = false;
        barsOutsideSinceLastTouch += 1;
        const distAway =
          c.close > regionHigh
            ? c.max - regionHigh
            : c.close < regionLow
              ? regionLow - c.min
              : 0;
        if (distAway > maxDepartureDist) maxDepartureDist = distAway;

        // If the previous touch ended calmly and price actually left away, mark reaction if still neutral
        const lastEv = touchEvents[touchEvents.length - 1];
        if (barsOutsideSinceLastTouch === 1 && lastEv.reaction === 'NEUTRA') {
          const bouncedBack =
            zoneType === 'SUPORTE' ? c.close > regionHigh : c.close < regionLow;
          if (bouncedBack) lastEv.reaction = 'REJEICAO';
        }

        if (barsOutsideSinceLastTouch >= minDepartureBars && maxDepartureDist >= minDeparturePrice) {
          hasDepartedCleanly = true;
        }
      }
    }
  }

  const distinctTouches = touchEvents.length;
  const rejections = touchEvents.filter((e) => e.reaction === 'REJEICAO').length;
  const lastEv = touchEvents[touchEvents.length - 1];
  const lastTouchTime = lastEv ? lastEv.endTime : cluster.lastPivotTime;
  const lastTouchCandleIndex = lastEv?.endCandleIndex;
  const recencyHours = Math.max(0, (nowSec - lastTouchTime) / 3600);
  const activeTouchInProgress =
    lastEv !== undefined && lastEv.endCandleIndex === operationalCandles.length - 1;

  // Uncertainty guard: too few bars or overly bloated zone width
  const touchCountUncertain =
    operationalCandles.length < 30 ||
    distinctTouches === 0 ||
    zoneWidth > Math.max(scale * 2.6, cluster.centerPrice * 0.0025);

  const touchDistancesBars = touchEvents
    .map((e) => e.distanceFromPreviousBars)
    .filter((d): d is number => d !== null);
  const touchReactions: SupportResistanceTouchReaction[] = touchEvents.map((e) => e.reaction);
  const touchStage = getTouchStage(distinctTouches);

  const departureDistances = touchEvents
    .map((e) => e.departureDistanceRatio)
    .filter((d): d is number => typeof d === 'number' && Number.isFinite(d));
  const invasionDepths = touchEvents
    .map((e) => e.invasionDepthRatio)
    .filter((d): d is number => typeof d === 'number' && Number.isFinite(d));
  const closesInsideCount = touchEvents.filter((e) => e.closedInsideZone === true).length;
  const closesOutsideCount = touchEvents.filter((e) => e.closedInsideZone === false).length;
  const avgReactionIntensity =
    touchEvents.length > 0
      ? roundScore(
          touchEvents.reduce((s, e) => s + (e.reactionIntensity ?? 0), 0) / touchEvents.length,
        )
      : 0;
  let reactionTrend: SupportResistanceChewedStats['reactionTrend'] = 'ESTAVEL';
  if (touchEvents.length >= 2) {
    const firstHalf = touchEvents[0].reactionIntensity ?? 0;
    const lastHalf = touchEvents[touchEvents.length - 1].reactionIntensity ?? 0;
    if (lastHalf >= firstHalf + 10) reactionTrend = 'AUMENTANDO';
    else if (lastHalf <= firstHalf - 10) reactionTrend = 'DIMINUINDO';
  }
  const shortAvgInterval =
    touchDistancesBars.length > 0
      ? touchDistancesBars.reduce((s, d) => s + d, 0) / touchDistancesBars.length
      : 99;
  const smallAvgDeparture =
    departureDistances.length > 0
      ? departureDistances.reduce((s, d) => s + d, 0) / departureDistances.length
      : 99;
  const isChewed =
    distinctTouches >= 4 ||
    (distinctTouches >= 3 && shortAvgInterval <= 4 && smallAvgDeparture < 1.6) ||
    (touchEvents.some((e) => e.candleCountInCluster >= 4) && closesInsideCount >= 2);
  const chewedStats: SupportResistanceChewedStats = {
    visits: distinctTouches,
    intervalsBars: touchDistancesBars,
    departureDistances,
    invasionDepths,
    reactionTrend,
    closesInsideCount,
    closesOutsideCount,
    isChewed,
  };
  const zoneHealthState = classifyZoneHealthState({
    distinctTouches,
    brokenDirection,
    chewedStats,
    rejections,
  });
  const formedAt =
    cluster.pivots.length > 0
      ? Math.min(...cluster.pivots.map((p) => p.time))
      : lastTouchTime;
  const timeframeSources =
    cluster.timeframeSource === 'M15+H1'
      ? ['M15', 'H1']
      : [cluster.timeframeSource];

  // Zone quality score (0..100) based purely on OHLC structure, reactions & recency
  let quality = 40;
  if (cluster.timeframeSource === 'M15+H1') quality += 22;
  else if (cluster.timeframeSource === 'H1') quality += 20;
  else if (cluster.timeframeSource === 'M15') quality += 16;
  else quality += 10;

  if (distinctTouches === 3) quality += 24;
  else if (distinctTouches === 2) quality += 16;
  else if (distinctTouches === 1) quality += 4;
  else if (distinctTouches >= 4) quality -= 20;

  if (rejections >= 2) quality += 12;
  else if (rejections === 1) quality += 6;

  if (recencyHours <= 3) quality += 10;
  else if (recencyHours <= 8) quality += 6;
  else if (recencyHours > 24) quality -= 8;

  if (brokenDirection !== null) quality -= 28;
  if (cluster.zigzagConfirmed) quality += 4;
  if (isChewed) quality -= 8;

  return {
    zoneKey,
    zoneType,
    timeframeSource: cluster.timeframeSource,
    timeframeSources,
    regionLow,
    regionHigh,
    upperBound: regionHigh,
    lowerBound: regionLow,
    zoneWidth: Number(zoneWidth.toFixed(6)),
    formedAt,
    centerPrice: cluster.centerPrice,
    touches: distinctTouches,
    distinctTouches,
    consecutiveTouches: distinctTouches,
    rejections,
    breakouts,
    pullbacks,
    recencyHours: Number(recencyHours.toFixed(2)),
    qualityScore: roundScore(quality),
    reactionIntensity: avgReactionIntensity,
    zoneHealthState,
    chewedStats,
    lastTouchTime,
    lastTouchCandleIndex,
    lastBreakoutTime,
    brokenDirection,
    coolingDownAfterBreakoutLoss: blockedKeys.has(zoneKey),
    touchDistancesBars,
    touchReactions,
    touchEvents,
    touchStage,
    touchCountUncertain,
    activeTouchInProgress,
    fourthTouchBreakoutObserved,
    zigzagConfirmed: cluster.zigzagConfirmed,
  };
}

/**
 * Merge M15/H1/operational zones that overlap into a single priority region.
 */
function mergeMultiTimeframeClusters(
  clusters: RawZoneCluster[],
  tolerance: number,
): RawZoneCluster[] {
  const sorted = [...clusters].sort((a, b) => {
    const rank = (s: SupportResistanceTimeframeSource) =>
      s === 'H1' ? 3 : s === 'M15' ? 2 : 1;
    return rank(b.timeframeSource) - rank(a.timeframeSource);
  });

  const merged: RawZoneCluster[] = [];
  for (const c of sorted) {
    const match = merged.find(
      (m) =>
        m.zoneType === c.zoneType &&
        (Math.abs(m.centerPrice - c.centerPrice) <= tolerance ||
          (c.regionLow <= m.regionHigh + tolerance * 0.25 &&
            c.regionHigh >= m.regionLow - tolerance * 0.25)),
    );
    if (!match) {
      merged.push({ ...c, pivots: [...c.pivots] });
    } else {
      const hasH1 =
        match.timeframeSource === 'H1' ||
        c.timeframeSource === 'H1' ||
        match.timeframeSource === 'M15+H1';
      const hasM15 =
        match.timeframeSource === 'M15' ||
        c.timeframeSource === 'M15' ||
        match.timeframeSource === 'M15+H1';
      match.timeframeSource =
        hasH1 && hasM15 ? 'M15+H1' : hasH1 ? 'H1' : hasM15 ? 'M15' : 'OPERACIONAL';
      match.regionLow = Math.min(match.regionLow, c.regionLow);
      match.regionHigh = Math.max(match.regionHigh, c.regionHigh);
      match.centerPrice = (match.regionLow + match.regionHigh) / 2;
      match.pivots.push(...c.pivots);
      match.lastPivotTime = Math.max(match.lastPivotTime, c.lastPivotTime);
      match.zigzagConfirmed = match.zigzagConfirmed || c.zigzagConfirmed;
    }
  }
  return merged;
}

/**
 * Pure descriptive OHLC note about the candle touching the region.
 * Never fabricates a list of 7 video patterns and never acts as a mandatory gate.
 */
function describeComplementaryCandle(
  candle: Candle,
  zoneType: SupportResistanceZoneType,
): string {
  const m = getCandleMetrics(candle);
  const color = m.isBull ? 'alta' : m.isBear ? 'baixa' : 'neutra (doji)';
  const wickPct =
    zoneType === 'SUPORTE'
      ? Math.round(m.lowerWickRatio * 100)
      : Math.round(m.upperWickRatio * 100);
  const bodyPct = Math.round(m.bodyRatio * 100);
  const wickSide = zoneType === 'SUPORTE' ? 'inferior' : 'superior';
  return `Vela de ${color}: corpo ${bodyPct}%, pavio ${wickSide} ${wickPct}% (observação complementar, não obrigatória).`;
}

/**
 * Assess approach momentum into the zone using pure OHLC candle bodies & wicks.
 */
function evaluateApproachStrength(
  candles: Candle[],
  direction: 'CALL' | 'PUT',
  medianRange: number,
): { score: number; fadingMomentum: boolean; label: string } {
  const win = candles.slice(-4);
  if (win.length < 3) {
    return { score: 6, fadingMomentum: false, label: 'Poucas velas para ler aproximação' };
  }
  const cPrev2 = getCandleMetrics(win[win.length - 3]);
  const cPrev1 = getCandleMetrics(win[win.length - 2]);
  const cLast = getCandleMetrics(win[win.length - 1]);

  const approachingDown = direction === 'CALL';
  const shrinkingBodies = cLast.body <= cPrev1.body * 0.9 || cPrev1.body <= cPrev2.body * 0.95;
  const opposingWick = approachingDown ? cLast.lowerWickRatio : cLast.upperWickRatio;

  if (shrinkingBodies && opposingWick >= 0.3) {
    return { score: 10, fadingMomentum: true, label: 'Desaceleração e rejeição na chegada à zona' };
  }
  if (shrinkingBodies || opposingWick >= 0.25) {
    return { score: 8, fadingMomentum: true, label: 'Aproximação moderada com perda de força' };
  }
  if (
    cLast.bodyRatio >= 0.78 &&
    cLast.range >= medianRange * 1.6 &&
    (approachingDown ? cLast.isBear : cLast.isBull)
  ) {
    return { score: 3, fadingMomentum: false, label: 'Aproximação acelerada — atenção ao rompimento' };
  }
  return { score: 6, fadingMomentum: false, label: 'Aproximação normal' };
}

/**
 * Main autonomous Support & Resistance analysis returning both the full snapshot
 * (for dashboard/DB learning) and the standard `IndependentStrategyAnalysis` contract.
 */
export function evaluateSupportResistanceAnalysis(ctx: SupportResistanceContext): {
  snapshot: SupportResistanceSnapshot;
  signal: IndependentStrategyAnalysis;
} {
  const {
    candles,
    asset,
    timeframeSeconds,
    durationMinutes,
    serverTimestampSec,
    marketCategory: explicitMarketCategory,
    otcObservationWindowMinutes = 18,
    candlesM15,
    candlesH1,
    formingCandle,
    blockedZoneKeys,
    highImpactNewsActive = false,
  } = ctx;

  const marketCategory = inferMarketCategory(asset, explicitMarketCategory);
  const resolvedOtcObsWindow = Math.max(5, Math.min(45, Math.round(otcObservationWindowMinutes)));

  const blockedSet =
    blockedZoneKeys instanceof Set
      ? blockedZoneKeys
      : new Set(Array.isArray(blockedZoneKeys) ? blockedZoneKeys : []);

  const closedCandles = candles ?? [];
  const last = closedCandles[closedCandles.length - 1];
  const nowSec =
    serverTimestampSec ?? (last ? last.from + timeframeSeconds : Math.floor(Date.now() / 1000));
  const tradingSession = resolveTradingSession(marketCategory, nowSec);

  const emptyBreakdown: SupportResistanceScoreBreakdown = {
    zoneQuality: 0,
    priorRejections: 0,
    recency: 0,
    wickQuality: 0,
    approachStrength: 0,
    rejectionConfirmation: 0,
    marketStructure: 0,
    freeSpace: 0,
    trendCompatibility: 0,
  };

  if (closedCandles.length < 30 || !last) {
    const reason =
      'Histórico insuficiente de velas OHLC para mapear regiões e contar toques de Suporte e Resistência (mínimo 30 velas).';
    const snapshot: SupportResistanceSnapshot = {
      strategyId: 'SUPORTE_RESISTENCIA',
      strategyName: 'Suporte e Resistência',
      asset,
      timeframeSeconds,
      durationMinutes,
      marketCondition: 'LATERALIZADO',
      marketConditionLabel: 'A aguardar histórico suficiente',
      zoneType: null,
      activeZone: null,
      zones: [],
      opportunityType: 'NENHUMA',
      entryMode: null,
      confirmation: 'AGUARDANDO',
      direction: 'HOLD',
      score: 15,
      authorized: false,
      reason,
      blockingReasons: [reason],
      complementaryCandleNote: null,
      optionalZigZagPoints: 0,
      protectionFilters: {
        strongCounterTrendBlocked: false,
        nonRangingMarketBlocked: false,
        fourthTouchBlocked: false,
        postBreakoutLossBlocked: false,
        undefinedStructureBlocked: true,
        regionBrokenBlocked: false,
        thirdTouchExpiredBlocked: false,
        uncertainTouchCountBlocked: true,
        highImpactNewsStatus: highImpactNewsActive ? 'BLOQUEADO' : 'SEM_FONTE_CONFIAVEL',
      },
      scoreBreakdown: emptyBreakdown,
      multiTimeframe: {
        h1ZonesCount: 0,
        m15ZonesCount: 0,
        operationalZonesCount: 0,
        h1Loaded: Boolean(candlesH1 && candlesH1.length >= 10),
        m15Loaded: Boolean(candlesM15 && candlesM15.length >= 15),
      },
      closedCandleTime: last?.from ?? nowSec,
      timestamp: Date.now(),
    };
    return { snapshot, signal: buildIndependentSignal(snapshot, last?.from ?? nowSec) };
  }

  const medianRange = Math.max(1e-6, medianCandleRange(closedCandles, 14));
  const currentPrice = formingCandle?.close ?? last.close;
  const opWindow = closedCandles.slice(-220);

  // Market condition classification (strictly 3 states)
  const marketInfo = classifyMarketCondition(closedCandles, medianRange);
  const isRanging = marketInfo.condition === 'LATERALIZADO';

  // Optional ZigZag swing reference (non-mandatory, pure OHLC)
  const zigzagSwings = computeOptionalZigZagSwings(opWindow, medianRange * 1.6);

  // Build M15 / H1 series (prefer broker HTF feed; aggregate cleanly as fallback)
  const resolvedM15 =
    candlesM15 && candlesM15.length >= 15
      ? candlesM15
      : timeframeSeconds < 900
        ? aggregateCandlesToTimeframe(closedCandles, 900)
        : closedCandles;
  const resolvedH1 =
    candlesH1 && candlesH1.length >= 10
      ? candlesH1
      : timeframeSeconds < 3600
        ? aggregateCandlesToTimeframe(closedCandles, 3600)
        : closedCandles;

  const opTolerance = Math.max(medianRange * 0.55, currentPrice * 0.00022);
  const opMaxWidth = Math.max(medianRange * 0.9, currentPrice * 0.00045);

  const m15Range =
    resolvedM15.length >= 8
      ? Math.max(medianRange * 1.4, medianCandleRange(resolvedM15, 10))
      : medianRange * 2.2;
  const h1Range =
    resolvedH1.length >= 6
      ? Math.max(medianRange * 2.2, medianCandleRange(resolvedH1, 8))
      : medianRange * 3.5;

  const m15Pivots = findConfirmedPivots(resolvedM15.slice(-120), 2);
  const h1Pivots = findConfirmedPivots(resolvedH1.slice(-100), 2);
  const opPivots = findConfirmedPivots(opWindow, 2);

  const h1Clusters = [
    ...clusterPivotsIntoRegions({
      pivots: h1Pivots.highs,
      zoneType: 'RESISTENCIA',
      timeframeSource: 'H1',
      tolerance: Math.max(h1Range * 0.45, opTolerance * 1.4),
      maxRegionWidth: Math.max(h1Range * 0.55, opMaxWidth * 1.45),
      zigzagSwings,
    }),
    ...clusterPivotsIntoRegions({
      pivots: h1Pivots.lows,
      zoneType: 'SUPORTE',
      timeframeSource: 'H1',
      tolerance: Math.max(h1Range * 0.45, opTolerance * 1.4),
      maxRegionWidth: Math.max(h1Range * 0.55, opMaxWidth * 1.45),
      zigzagSwings,
    }),
  ];

  const m15Clusters = [
    ...clusterPivotsIntoRegions({
      pivots: m15Pivots.highs,
      zoneType: 'RESISTENCIA',
      timeframeSource: 'M15',
      tolerance: Math.max(m15Range * 0.42, opTolerance * 1.2),
      maxRegionWidth: Math.max(m15Range * 0.52, opMaxWidth * 1.25),
      zigzagSwings,
    }),
    ...clusterPivotsIntoRegions({
      pivots: m15Pivots.lows,
      zoneType: 'SUPORTE',
      timeframeSource: 'M15',
      tolerance: Math.max(m15Range * 0.42, opTolerance * 1.2),
      maxRegionWidth: Math.max(m15Range * 0.52, opMaxWidth * 1.25),
      zigzagSwings,
    }),
  ];

  const opClusters = [
    ...clusterPivotsIntoRegions({
      pivots: opPivots.highs,
      zoneType: 'RESISTENCIA',
      timeframeSource: 'OPERACIONAL',
      tolerance: opTolerance,
      maxRegionWidth: opMaxWidth,
      zigzagSwings,
    }),
    ...clusterPivotsIntoRegions({
      pivots: opPivots.lows,
      zoneType: 'SUPORTE',
      timeframeSource: 'OPERACIONAL',
      tolerance: opTolerance,
      maxRegionWidth: opMaxWidth,
      zigzagSwings,
    }),
  ];

  const mergedClusters = mergeMultiTimeframeClusters(
    [...h1Clusters, ...m15Clusters, ...opClusters],
    opTolerance * 1.15,
  );

  // Keep zones with >= 1 distinct touch so the engine tracks 1st, 2nd, 3rd, and 4th+ visits individually.
  const evaluatedZones = mergedClusters
    .map((cluster) =>
      evaluateZoneInteractions({
        cluster,
        operationalCandles: opWindow,
        scale: medianRange,
        nowSec,
        asset,
        blockedKeys: blockedSet,
      }),
    )
    .filter((z) => z.distinctTouches >= 1)
    .sort((a, b) => {
      const distA = Math.abs(currentPrice - a.centerPrice);
      const distB = Math.abs(currentPrice - b.centerPrice);
      const stageBoost = (z: SupportResistanceZoneSnapshot) =>
        z.activeTouchInProgress && z.distinctTouches === 3 ? 40 : z.distinctTouches === 3 ? 18 : 0;
      const scoreA = a.qualityScore + stageBoost(a) - (distA / medianRange) * 4;
      const scoreB = b.qualityScore + stageBoost(b) - (distB / medianRange) * 4;
      return scoreB - scoreA;
    });

  const activeCandidates = evaluatedZones.slice(0, 12);
  const h1ZonesCount = activeCandidates.filter(
    (z) => z.timeframeSource === 'H1' || z.timeframeSource === 'M15+H1',
  ).length;
  const m15ZonesCount = activeCandidates.filter(
    (z) => z.timeframeSource === 'M15' || z.timeframeSource === 'M15+H1',
  ).length;
  const operationalZonesCount = activeCandidates.filter(
    (z) => z.timeframeSource === 'OPERACIONAL',
  ).length;

  if (activeCandidates.length === 0) {
    const reason =
      'Nenhuma região de Suporte ou Resistência identificada nas velas OHLC atuais.';
    const snapshot: SupportResistanceSnapshot = {
      strategyId: 'SUPORTE_RESISTENCIA',
      strategyName: 'Suporte e Resistência',
      asset,
      timeframeSeconds,
      durationMinutes,
      marketCondition: marketInfo.condition,
      marketConditionLabel: marketInfo.label,
      zoneType: null,
      activeZone: null,
      zones: [],
      opportunityType: 'NENHUMA',
      entryMode: null,
      confirmation: 'AGUARDANDO',
      direction: 'HOLD',
      score: 25,
      authorized: false,
      reason,
      blockingReasons: [reason],
      complementaryCandleNote: null,
      optionalZigZagPoints: zigzagSwings.length,
      protectionFilters: {
        strongCounterTrendBlocked: false,
        nonRangingMarketBlocked: !isRanging,
        fourthTouchBlocked: false,
        postBreakoutLossBlocked: false,
        undefinedStructureBlocked: false,
        regionBrokenBlocked: false,
        thirdTouchExpiredBlocked: false,
        uncertainTouchCountBlocked: false,
        highImpactNewsStatus: highImpactNewsActive ? 'BLOQUEADO' : 'SEM_FONTE_CONFIAVEL',
      },
      scoreBreakdown: emptyBreakdown,
      multiTimeframe: {
        h1ZonesCount,
        m15ZonesCount,
        operationalZonesCount,
        h1Loaded: Boolean(candlesH1 && candlesH1.length >= 10),
        m15Loaded: Boolean(candlesM15 && candlesM15.length >= 15),
      },
      closedCandleTime: last.from,
      timestamp: Date.now(),
    };
    return { snapshot, signal: buildIndependentSignal(snapshot, last.from) };
  }

  const lastIdx = opWindow.length - 1;
  const touchPadBase = Math.max(medianRange * 0.14, currentPrice * 0.00008);
  const lastM = getCandleMetrics(last);

  interface CandidateEval {
    zone: SupportResistanceZoneSnapshot;
    opportunityType: SupportResistanceOpportunityType;
    direction: MajorityDirection;
    confirmation: SupportResistanceConfirmationState;
    score: number;
    scoreBreakdown: SupportResistanceScoreBreakdown;
    blockingReasons: string[];
    reason: string;
    complementaryCandleNote: string | null;
    nonRangingMarketBlocked: boolean;
    strongCounterTrendBlocked: boolean;
    fourthTouchBlocked: boolean;
    postBreakoutLossBlocked: boolean;
    regionBrokenBlocked: boolean;
    thirdTouchExpiredBlocked: boolean;
    uncertainTouchCountBlocked: boolean;
  }

  const evaluations: CandidateEval[] = [];

  for (const zone of activeCandidates) {
    const blockingReasons: string[] = [];
    const zoneWidth = Math.max(1e-9, zone.regionHigh - zone.regionLow);
    const pad = Math.max(touchPadBase, zoneWidth * 0.12);
    const minBreakClearance = Math.max(medianRange * 0.22, zoneWidth * 0.22);

    const lastTouches = last.max >= zone.regionLow - pad && last.min <= zone.regionHigh + pad;
    const formingTouches =
      formingCandle !== null &&
      formingCandle !== undefined &&
      formingCandle.max >= zone.regionLow - pad &&
      formingCandle.min <= zone.regionHigh + pad;

    const lastClosedBrokeAbove =
      last.close > zone.regionHigh + minBreakClearance &&
      lastM.bodyTop > zone.regionHigh + minBreakClearance &&
      lastM.bodyRatio >= 0.45;
    const lastClosedBrokeBelow =
      last.close < zone.regionLow - minBreakClearance &&
      lastM.bodyBottom < zone.regionLow - minBreakClearance &&
      lastM.bodyRatio >= 0.45;

    const regionBrokenBlocked =
      zone.zoneType === 'RESISTENCIA'
        ? zone.brokenDirection === 'ACIMA' || lastClosedBrokeAbove
        : zone.brokenDirection === 'ABAIXO' || lastClosedBrokeBelow;
    const nonRangingMarketBlocked = !isRanging;
    const strongCounterTrendBlocked = nonRangingMarketBlocked;
    const postBreakoutLossBlocked = zone.coolingDownAfterBreakoutLoss;
    const uncertainTouchCountBlocked = zone.touchCountUncertain;

    // Count effective distinct touch if forming candle opens a fresh departed visit right now
    const lastEv = zone.touchEvents[zone.touchEvents.length - 1];
    const barsSinceLastEv = lastEv ? lastIdx - lastEv.endCandleIndex : 999;
    const formingIsNewTouch =
      Boolean(formingCandle) && formingTouches && !zone.activeTouchInProgress && barsSinceLastEv >= 2;
    const effectiveTouchNumber = formingIsNewTouch
      ? zone.distinctTouches + 1
      : zone.distinctTouches;

    const fourthTouchBlocked = effectiveTouchNumber >= 4;

    // Detect if a 3rd touch already happened in the past and has expired
    const thirdTouchExpiredBlocked =
      zone.distinctTouches === 3 && !zone.activeTouchInProgress && !formingTouches;

    let opportunityType: SupportResistanceOpportunityType = 'NENHUMA';
    let direction: MajorityDirection = 'HOLD';
    let confirmation: SupportResistanceConfirmationState = 'AGUARDANDO';
    let rationaleNote = '';
    let complementaryCandleNote: string | null = null;
    let wickQuality = 4;
    let rejectionConfirmation = 4;

    // Check complementary candle note whenever touching (informational, NOT mandatory)
    if (lastTouches) {
      complementaryCandleNote = describeComplementaryCandle(last, zone.zoneType);
    } else if (formingCandle && formingTouches) {
      complementaryCandleNote = describeComplementaryCandle(formingCandle, zone.zoneType);
    }

    const expectedDir: 'CALL' | 'PUT' = zone.zoneType === 'SUPORTE' ? 'CALL' : 'PUT';

    // Check genuine breakout-and-retest pullback in the trend direction (polarity flip)
    const barsSinceBreakout =
      zone.lastBreakoutTime !== null
        ? Math.round((last.from - zone.lastBreakoutTime) / Math.max(1, timeframeSeconds))
        : 0;
    const isBullBreakRetest =
      marketInfo.condition === 'TENDENCIA_ALTA' &&
      zone.zoneType === 'RESISTENCIA' &&
      zone.brokenDirection === 'ACIMA' &&
      barsSinceBreakout >= 2 &&
      barsSinceBreakout <= 25 &&
      last.min <= zone.regionHigh + pad &&
      last.close >= zone.regionHigh - pad * 0.15 &&
      (lastM.lowerWickRatio >= 0.25 || lastM.isBull) &&
      !postBreakoutLossBlocked &&
      !highImpactNewsActive;
    const isBearBreakRetest =
      marketInfo.condition === 'TENDENCIA_BAIXA' &&
      zone.zoneType === 'SUPORTE' &&
      zone.brokenDirection === 'ABAIXO' &&
      barsSinceBreakout >= 2 &&
      barsSinceBreakout <= 25 &&
      last.max >= zone.regionLow - pad &&
      last.close <= zone.regionLow + pad * 0.15 &&
      (lastM.upperWickRatio >= 0.25 || lastM.isBear) &&
      !postBreakoutLossBlocked &&
      !highImpactNewsActive;

    // Strict touch-stage evaluation (plus causal breakout-and-retest pullback)
    if (isBullBreakRetest || isBearBreakRetest) {
      opportunityType = 'PULLBACK';
      confirmation = 'CONFIRMADA';
      direction = isBullBreakRetest ? 'CALL' : 'PUT';
      const favWick = isBullBreakRetest ? lastM.lowerWickRatio : lastM.upperWickRatio;
      wickQuality = favWick >= 0.35 ? 10 : 7;
      rejectionConfirmation = favWick >= 0.25 ? 13 : 10;
      rationaleNote = `Pullback após rompimento confirmado em ${zone.zoneType} (${zone.regionLow.toFixed(5)}–${zone.regionHigh.toFixed(5)}) a favor da tendência → ${direction} (EXPERIMENTAL).`;
    } else if (nonRangingMarketBlocked) {
      opportunityType = 'NENHUMA';
      confirmation = 'INVALIDADA';
      direction = 'HOLD';
      blockingReasons.push(
        `Mercado não está lateralizado (${marketInfo.label}) — regras de 3º toque operam exclusivamente em mercado lateralizado.`,
      );
      rationaleNote = `Bloqueado: ${marketInfo.label}. A estratégia de Suporte e Resistência aguarda mercado lateralizado ou pullback confirmado.`;
    } else if (regionBrokenBlocked) {
      opportunityType = 'NENHUMA';
      confirmation = 'INVALIDADA';
      direction = 'HOLD';
      blockingReasons.push('Região claramente rompida pelo corpo da vela — entrada invalidada.');
      rationaleNote = `Região de ${zone.zoneType} (${zone.regionLow.toFixed(5)}–${zone.regionHigh.toFixed(5)}) rompida pelo corpo (${zone.brokenDirection ?? (lastClosedBrokeAbove ? 'ACIMA' : 'ABAIXO')}).`;
    } else if (fourthTouchBlocked) {
      opportunityType = 'NENHUMA';
      confirmation = 'INVALIDADA';
      direction = 'HOLD';
      blockingReasons.push(
        `Quarto toque ou superior (${effectiveTouchNumber}º toque) — risco elevado de rompimento, entrada bloqueada.`,
      );
      rationaleNote = `Zona de ${zone.zoneType} atingiu ${effectiveTouchNumber}º toque válido. Sem entrada (monitoramento de risco de rompimento).`;
    } else if (effectiveTouchNumber === 1) {
      opportunityType = 'NENHUMA';
      confirmation = 'AGUARDANDO';
      direction = 'HOLD';
      rationaleNote = `1º toque registado na região de ${zone.zoneType} (${zone.regionLow.toFixed(5)}–${zone.regionHigh.toFixed(5)}). Região em formação — aguardando 2º e 3º toques.`;
    } else if (effectiveTouchNumber === 2) {
      opportunityType = 'NENHUMA';
      confirmation = 'AGUARDANDO';
      direction = 'HOLD';
      const secondReaction = zone.touchReactions[1] ?? 'NEUTRA';
      rationaleNote = `2º toque registado na região de ${zone.zoneType} (${secondReaction === 'REJEICAO' ? 'com reação confirmada' : 'observando reação'}). Aguardando afastamento real e 3º toque.`;
    } else if (effectiveTouchNumber === 3) {
      opportunityType = 'TERCEIRO_TOQUE';
      if (thirdTouchExpiredBlocked) {
        confirmation = 'INVALIDADA';
        direction = 'HOLD';
        blockingReasons.push(
          `Terceiro toque já expirou (ocorreu há ${barsSinceLastEv} vela(s) atrás).`,
        );
        rationaleNote = `3º toque na região de ${zone.zoneType} já expirou sem nova entrada válida.`;
      } else if (uncertainTouchCountBlocked) {
        confirmation = 'AGUARDANDO';
        direction = 'HOLD';
        blockingReasons.push('Contagem de toques incerta (histórico curto ou região ambígua).');
        rationaleNote = `3º toque detetado na região de ${zone.zoneType}, mas contagem marcada como incerta.`;
      } else if (postBreakoutLossBlocked) {
        confirmation = 'INVALIDADA';
        direction = 'HOLD';
        blockingReasons.push(
          'Região em quarentena após perda por rompimento anterior.',
        );
        rationaleNote = `3º toque bloqueado por proteção pós-rompimento.`;
      } else if (highImpactNewsActive) {
        confirmation = 'INVALIDADA';
        direction = 'HOLD';
        blockingReasons.push('Notícia económica de alto impacto ativa — entradas pausadas.');
        rationaleNote = `3º toque bloqueado por notícia de alto impacto.`;
      } else {
        // Valid 3rd touch in a ranging market on an intact region!
        // Respect direction strictly: SUPPORT -> CALL, RESISTANCE -> PUT.
        // Always prepared for NEXT candle (PROXIMA_VELA).
        // Complementary candle pattern is informational only (NOT mandatory).
        direction = expectedDir;
        confirmation = 'CONFIRMADA';
        const refCandle = lastTouches ? last : formingCandle ?? last;
        const refM = getCandleMetrics(refCandle);
        const favWick =
          zone.zoneType === 'SUPORTE' ? refM.lowerWickRatio : refM.upperWickRatio;
        wickQuality = favWick >= 0.4 ? 10 : favWick >= 0.25 ? 8 : 6;
        rejectionConfirmation = favWick >= 0.25 ? 14 : 11;
        const distInfo =
          zone.touchDistancesBars.length > 0
            ? ` (distâncias: ${zone.touchDistancesBars.join(' / ')} velas)`
            : '';
        rationaleNote = `3º toque válido em mercado lateralizado no ${zone.zoneType} (${zone.regionLow.toFixed(5)}–${zone.regionHigh.toFixed(5)})${distInfo} → ${expectedDir} na próxima vela.`;
      }
    } else {
      rationaleNote = `Região de ${zone.zoneType} (${zone.regionLow.toFixed(5)}–${zone.regionHigh.toFixed(5)}) monitorada.`;
    }

    const approach = evaluateApproachStrength(closedCandles, expectedDir, medianRange);

    const freeSpacePts = (() => {
      const opposing = activeCandidates.filter(
        (z) =>
          z.zoneKey !== zone.zoneKey &&
          (expectedDir === 'CALL'
            ? z.regionLow > currentPrice
            : z.regionHigh < currentPrice),
      );
      if (opposing.length === 0) return 8;
      const nearest = Math.min(
        ...opposing.map((z) =>
          expectedDir === 'CALL' ? z.regionLow - currentPrice : currentPrice - z.regionHigh,
        ),
      );
      const ratio = nearest / medianRange;
      return ratio >= 2.2 ? 10 : ratio >= 1.4 ? 7 : 4;
    })();

    const scoreBreakdown: SupportResistanceScoreBreakdown = {
      zoneQuality: Math.round(clamp((zone.qualityScore / 100) * 16, 0, 16)),
      priorRejections: zone.rejections >= 2 ? 14 : zone.rejections === 1 ? 10 : 5,
      recency: zone.recencyHours <= 3 ? 10 : zone.recencyHours <= 8 ? 8 : 4,
      wickQuality: clamp(wickQuality, 0, 10),
      approachStrength: direction !== 'HOLD' ? approach.score : Math.min(5, approach.score),
      rejectionConfirmation: clamp(rejectionConfirmation, 0, 14),
      marketStructure: isRanging ? 12 : 0,
      freeSpace: direction !== 'HOLD' ? freeSpacePts : 4,
      trendCompatibility: isRanging ? 12 : 0,
    };

    let rawScore =
      scoreBreakdown.zoneQuality +
      scoreBreakdown.priorRejections +
      scoreBreakdown.recency +
      scoreBreakdown.wickQuality +
      scoreBreakdown.approachStrength +
      scoreBreakdown.rejectionConfirmation +
      scoreBreakdown.marketStructure +
      scoreBreakdown.freeSpace +
      scoreBreakdown.trendCompatibility;

    if (confirmation === 'CONFIRMADA' && direction !== 'HOLD') {
      rawScore = Math.max(76, rawScore);
    } else if (confirmation === 'INVALIDADA') {
      rawScore = Math.min(rawScore, 45);
    } else {
      rawScore = Math.min(rawScore, 64);
    }

    const finalScore = roundScore(rawScore);
    const isConfirmedBreakRetest =
      opportunityType === 'PULLBACK' && confirmation === 'CONFIRMADA' && direction !== 'HOLD';
    const hasFilterBlock = isConfirmedBreakRetest
      ? postBreakoutLossBlocked || highImpactNewsActive
      : nonRangingMarketBlocked ||
        regionBrokenBlocked ||
        fourthTouchBlocked ||
        thirdTouchExpiredBlocked ||
        uncertainTouchCountBlocked ||
        postBreakoutLossBlocked ||
        highImpactNewsActive;

    const finalDir: MajorityDirection =
      hasFilterBlock || confirmation !== 'CONFIRMADA' ? 'HOLD' : direction;
    const finalReason =
      blockingReasons.length > 0 && !rationaleNote.includes('Bloqueado')
        ? `${rationaleNote} · Bloqueio: ${blockingReasons[0]}`
        : rationaleNote;

    evaluations.push({
      zone,
      opportunityType,
      direction: finalDir,
      confirmation,
      score: finalScore,
      scoreBreakdown,
      blockingReasons,
      reason: finalReason,
      complementaryCandleNote,
      nonRangingMarketBlocked,
      strongCounterTrendBlocked,
      fourthTouchBlocked,
      postBreakoutLossBlocked,
      regionBrokenBlocked,
      thirdTouchExpiredBlocked,
      uncertainTouchCountBlocked,
    });
  }

  // Pick the most relevant zone: confirmed 3rd touch > active 4th touch warning > active 2nd/1st > highest score
  evaluations.sort((a, b) => {
    const confRank = (e: CandidateEval) => {
      if (e.confirmation === 'CONFIRMADA' && e.direction !== 'HOLD') return 4;
      if (e.zone.activeTouchInProgress && e.fourthTouchBlocked) return 3;
      if (e.zone.activeTouchInProgress) return 2;
      if (e.confirmation === 'AGUARDANDO') return 1;
      return 0;
    };
    const rDiff = confRank(b) - confRank(a);
    if (rDiff !== 0) return rDiff;
    if (b.score !== a.score) return b.score - a.score;
    return (
      Math.abs(currentPrice - a.zone.centerPrice) - Math.abs(currentPrice - b.zone.centerPrice)
    );
  });

  const best = evaluations[0];
  const authorized =
    best.direction !== 'HOLD' &&
    best.confirmation === 'CONFIRMADA' &&
    best.blockingReasons.length === 0;

  // Enriched pure-OHLC structural analysis (zero technical indicators, non-interfering with other strategies)
  const marketContextClass = classifyMarketContext6(closedCandles, marketInfo.condition, medianRange);
  const pressureInfo = evaluatePressureInfo(closedCandles, medianRange);
  const expectedBestDir: 'CALL' | 'PUT' = best.zone.zoneType === 'SUPORTE' ? 'CALL' : 'PUT';
  const rejectionTrigger = evaluateRejectionTrigger({
    candles: closedCandles,
    zone: best.zone,
    direction: expectedBestDir,
    medianRange,
    formingCandle,
  });
  const intracandleRetraction = evaluateIntracandleRetraction({
    candles: closedCandles,
    zone: best.zone,
    formingCandle,
    timeframeSeconds,
    serverTimestampSec: nowSec,
    medianRange,
  });
  const otcPatternsDetected = detectOtcPatterns({
    candles: closedCandles,
    zone: best.zone,
    medianRange,
    pressureInfo,
  });
  const otcCycleResult = analyzeOtcCycles(closedCandles, timeframeSeconds, medianRange);
  const checklist3Questions = buildChecklist3Questions({
    marketContextClass,
    zone: best.zone,
    rejectionTrigger,
    pressureInfo,
  });
  const zoneHealthState = best.zone.zoneHealthState ?? classifyZoneHealthState(best.zone);
  const decisionClassification = resolveDecisionClassification({
    authorized,
    direction: authorized ? best.direction : 'HOLD',
    opportunityType: best.opportunityType,
    regionBroken: best.regionBrokenBlocked,
    pressureInfo,
    zoneHealthState,
    otcPatterns: otcPatternsDetected,
    confirmation: best.confirmation,
    fourthTouchBlocked: best.fourthTouchBlocked,
  });
  const decisionEvidence: string[] = [
    `Mercado: ${marketCategory} · Sessão: ${tradingSession} · Contexto: ${marketContextClass}.`,
    `Zona ${best.zone.zoneType} (${best.zone.regionLow.toFixed(5)}–${best.zone.regionHigh.toFixed(5)}) · Saúde: ${zoneHealthState} · Toques: ${best.zone.distinctTouches}.`,
    rejectionTrigger.summary,
    pressureInfo.summary,
    checklist3Questions.summary,
    ...otcPatternsDetected.map((p) => `Padrão: ${p.label} — ${p.evidence}`),
  ];
  if (marketCategory === 'OTC') {
    decisionEvidence.push(`Janela inicial OTC configurável: ${resolvedOtcObsWindow} min.`);
  }
  if (otcCycleResult.cycleChangeDetected) {
    decisionEvidence.push('Mudança de comportamento observada entre janelas de 5m e 30m.');
  }

  // Pullback-after-breakout opportunity detection in trending markets (experimental telemetry / signal)
  const effectiveOppType = best.opportunityType;
  const recommendedEntryMode =
    intracandleRetraction.valid && authorized ? 'VELA_ATUAL' : 'PROXIMA_VELA';

  const snapshot: SupportResistanceSnapshot = {
    strategyId: 'SUPORTE_RESISTENCIA',
    strategyName: 'Suporte e Resistência',
    asset,
    marketCategory,
    tradingSession,
    otcObservationWindowMinutes: resolvedOtcObsWindow,
    timeframeSeconds,
    durationMinutes,
    marketCondition: marketInfo.condition,
    marketConditionLabel: marketInfo.label,
    marketContextClass,
    zoneType: best.zone.zoneType,
    activeZone: best.zone,
    zones: activeCandidates,
    opportunityType: effectiveOppType,
    entryMode: 'PROXIMA_VELA',
    recommendedEntryMode,
    confirmation: best.confirmation,
    direction: authorized ? best.direction : 'HOLD',
    decisionClassification,
    decisionEvidence,
    validationStatus: 'EXPERIMENTAL',
    rejectionTrigger,
    intracandleRetraction,
    pressureInfo,
    otcPatternsDetected,
    otcCycles: otcCycleResult.windows,
    otcCycleChangeDetected: otcCycleResult.cycleChangeDetected,
    checklist3Questions,
    score: best.score,
    authorized,
    reason: best.reason,
    blockingReasons: authorized ? [] : best.blockingReasons,
    complementaryCandleNote: best.complementaryCandleNote,
    optionalZigZagPoints: zigzagSwings.length,
    protectionFilters: {
      strongCounterTrendBlocked: best.strongCounterTrendBlocked,
      nonRangingMarketBlocked: best.nonRangingMarketBlocked,
      fourthTouchBlocked: best.fourthTouchBlocked,
      postBreakoutLossBlocked: best.postBreakoutLossBlocked,
      undefinedStructureBlocked: false,
      regionBrokenBlocked: best.regionBrokenBlocked,
      thirdTouchExpiredBlocked: best.thirdTouchExpiredBlocked,
      uncertainTouchCountBlocked: best.uncertainTouchCountBlocked,
      highImpactNewsStatus: highImpactNewsActive ? 'BLOQUEADO' : 'SEM_FONTE_CONFIAVEL',
    },
    scoreBreakdown: best.scoreBreakdown,
    multiTimeframe: {
      h1ZonesCount,
      m15ZonesCount,
      operationalZonesCount,
      h1Loaded: Boolean(candlesH1 && candlesH1.length >= 10),
      m15Loaded: Boolean(candlesM15 && candlesM15.length >= 15),
    },
    closedCandleTime: last.from,
    timestamp: Date.now(),
  };

  return {
    snapshot,
    signal: buildIndependentSignal(snapshot, last.from),
  };
}

function buildIndependentSignal(
  snapshot: SupportResistanceSnapshot,
  closedCandleTime: number,
): IndependentStrategyAnalysis {
  return {
    strategyId: 'SUPORTE_RESISTENCIA',
    strategyName: 'Suporte e Resistência',
    asset: snapshot.asset,
    timeframeSeconds: snapshot.timeframeSeconds,
    durationMinutes: snapshot.durationMinutes,
    direction: snapshot.direction,
    score: snapshot.score,
    authorized: snapshot.authorized,
    opportunityType: 'PROXIMA_VELA',
    rejectionReason: snapshot.authorized
      ? undefined
      : snapshot.blockingReasons[0] ??
        'Aguardando 3º toque válido em mercado lateralizado na região de Suporte/Resistência.',
    rationale: snapshot.reason,
    details: {
      supportResistance: snapshot,
      marketCondition: snapshot.marketCondition,
      zoneKey: snapshot.activeZone?.zoneKey ?? null,
      zoneType: snapshot.zoneType,
      regionLow: snapshot.activeZone?.regionLow ?? null,
      regionHigh: snapshot.activeZone?.regionHigh ?? null,
      touches: snapshot.activeZone?.distinctTouches ?? 0,
      touchStage: snapshot.activeZone?.touchStage ?? 'SEM_TOQUE',
      touchDistancesBars: snapshot.activeZone?.touchDistancesBars ?? [],
      touchReactions: snapshot.activeZone?.touchReactions ?? [],
      complementaryCandleNote: snapshot.complementaryCandleNote,
      srOpportunityType: snapshot.opportunityType,
      confirmation: snapshot.confirmation,
    },
    timestamp: snapshot.timestamp,
    closedCandleTime,
  };
}

export function evaluateSupportResistanceEngine(
  ctx: SupportResistanceContext,
): IndependentStrategyAnalysis {
  return evaluateSupportResistanceAnalysis(ctx).signal;
}
