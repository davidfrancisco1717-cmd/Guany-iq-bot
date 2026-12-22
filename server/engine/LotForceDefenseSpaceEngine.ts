import type {
  Candle,
  FreeSpaceClassification,
  LotForceDefenseAnalysis,
  LotForceDefenseState,
  LotItem,
  NextDefenseInfo,
  StrengthCandleRegion,
} from '../../shared/types.ts';
import { resolveClosedCandles } from './LogicaDoPrecoEngine.ts';

interface CandleMetrics {
  range: number;
  body: number;
  upperWick: number;
  lowerWick: number;
  bodyRatio: number;
  upperWickRatio: number;
  lowerWickRatio: number;
  direction: 'VERDE' | 'VERMELHA' | 'DOJI';
}

function getMetrics(c: Candle, dojiTol: number): CandleMetrics {
  const range = Math.max(1e-9, c.max - c.min);
  const diff = c.close - c.open;
  const body = Math.abs(diff);
  const upperWick = Math.max(0, c.max - Math.max(c.open, c.close));
  const lowerWick = Math.max(0, Math.min(c.open, c.close) - c.min);
  const direction: CandleMetrics['direction'] =
    Math.abs(diff) <= dojiTol ? 'DOJI' : diff > 0 ? 'VERDE' : 'VERMELHA';

  return {
    range,
    body,
    upperWick,
    lowerWick,
    bodyRatio: body / range,
    upperWickRatio: upperWick / range,
    lowerWickRatio: lowerWick / range,
    direction,
  };
}

function classifyFreeSpace(distanceAtr: number): FreeSpaceClassification {
  if (distanceAtr >= 1.8) return 'ESPAÇO AMPLO';
  if (distanceAtr >= 1.1) return 'ESPAÇO MODERADO';
  if (distanceAtr >= 0.5) return 'ESPAÇO REDUZIDO';
  return 'SEM ESPAÇO LIVRE';
}

function detectLots(closedCandles: Candle[], atr: number, dojiTol: number): LotItem[] {
  const lots: LotItem[] = [];
  const startIdx = Math.max(0, closedCandles.length - 45);
  let i = startIdx;

  while (i < closedCandles.length - 1) {
    const first = closedCandles[i];
    const mFirst = getMetrics(first, dojiTol);
    if (mFirst.direction === 'DOJI') {
      i += 1;
      continue;
    }

    const dir = mFirst.direction;
    let j = i + 1;
    let upperLevel = Math.max(first.open, first.close, first.max);
    let lowerLevel = Math.min(first.open, first.close, first.min);
    let bodySum = mFirst.body;

    while (j < closedCandles.length - 1) {
      const next = closedCandles[j];
      const mNext = getMetrics(next, dojiTol);
      if (mNext.direction !== dir) break;
      upperLevel = Math.max(upperLevel, next.max);
      lowerLevel = Math.min(lowerLevel, next.min);
      bodySum += mNext.body;
      j += 1;
    }

    const runLen = j - i;
    const isStrongLot = runLen >= 2 && bodySum >= atr * 0.7;

    if (isStrongLot) {
      const lotDirection: 'COMPRA' | 'VENDA' = dir === 'VERDE' ? 'COMPRA' : 'VENDA';
      let testCount = 0;
      let breakoutsObserved = 0;
      let rejectionsObserved = 0;
      const touchTol = Math.max(atr * 0.12, 1e-6);

      for (let k = j; k < closedCandles.length; k += 1) {
        const c = closedCandles[k];
        const m = getMetrics(c, dojiTol);
        const touchedZone = c.min <= upperLevel + touchTol && c.max >= lowerLevel - touchTol;

        if (touchedZone) {
          testCount += 1;
          if (lotDirection === 'COMPRA') {
            if (c.close < lowerLevel - touchTol * 0.5) {
              breakoutsObserved += 1;
            } else if (m.lowerWickRatio >= 0.3 || c.close > c.open) {
              rejectionsObserved += 1;
            }
          } else {
            if (c.close > upperLevel + touchTol * 0.5) {
              breakoutsObserved += 1;
            } else if (m.upperWickRatio >= 0.3 || c.close < c.open) {
              rejectionsObserved += 1;
            }
          }
        }
      }

      let status: LotItem['status'] = 'VALIDO';
      if (breakoutsObserved >= 2) {
        status = 'INVALIDADO';
      } else if (breakoutsObserved === 1) {
        status = 'ROMPIDO';
      } else if (testCount >= 4) {
        status = 'ENFRAQUECIDO';
      }

      lots.push({
        id: `LOT_${lotDirection}_${first.from}`,
        upperLevel: Number(upperLevel.toFixed(6)),
        lowerLevel: Number(lowerLevel.toFixed(6)),
        direction: lotDirection,
        originTime: first.from,
        originRegion:
          lotDirection === 'COMPRA'
            ? `Lote Comprador (${runLen} velas) [${lowerLevel.toFixed(5)} – ${upperLevel.toFixed(5)}]`
            : `Lote Vendedor (${runLen} velas) [${lowerLevel.toFixed(5)} – ${upperLevel.toFixed(5)}]`,
        testCount,
        breakoutsObserved,
        rejectionsObserved,
        status,
      });
    }

    i = j;
  }

  return lots;
}

function detectStrengthRegion(
  closedCandles: Candle[],
  atr: number,
  dojiTol: number,
): StrengthCandleRegion | null {
  const startIdx = Math.max(3, closedCandles.length - 25);
  let best: StrengthCandleRegion | null = null;

  for (let i = startIdx; i < closedCandles.length; i += 1) {
    const c = closedCandles[i];
    const m = getMetrics(c, dojiTol);
    if (m.direction === 'DOJI') continue;

    const prevSlice = closedCandles.slice(Math.max(0, i - 3), i);
    const prevHigh = Math.max(...prevSlice.map((p) => p.max));
    const prevLow = Math.min(...prevSlice.map((p) => p.min));

    const brokeHigh = m.direction === 'VERDE' && c.close > prevHigh;
    const brokeLow = m.direction === 'VERMELHA' && c.close < prevLow;
    const displaced = m.range >= atr * 1.1 && m.bodyRatio >= 0.62;

    if (!displaced || (!brokeHigh && !brokeLow)) continue;

    let testCount = 0;
    let broken = false;
    const tol = Math.max(atr * 0.08, 1e-6);

    for (let k = i + 1; k < closedCandles.length; k += 1) {
      const f = closedCandles[k];
      if (f.min <= c.max + tol && f.max >= c.min - tol) {
        testCount += 1;
        if (m.direction === 'VERDE' && f.close < c.min - tol) broken = true;
        if (m.direction === 'VERMELHA' && f.close > c.max + tol) broken = true;
      }
    }

    const status: StrengthCandleRegion['status'] = broken
      ? 'ROMPIDA'
      : testCount > 0
        ? 'TESTADA'
        : 'VALIDA';

    best = {
      id: `STR_${m.direction}_${c.from}`,
      candleTime: c.from,
      direction: m.direction === 'VERDE' ? 'ALTA' : 'BAIXA',
      high: Number(c.max.toFixed(6)),
      low: Number(c.min.toFixed(6)),
      open: Number(c.open.toFixed(6)),
      close: Number(c.close.toFixed(6)),
      bodyRatio: Number(m.bodyRatio.toFixed(3)),
      testCount,
      status,
    };
  }

  return best;
}

function findNextDefense(
  currentPrice: number,
  evalSide: 'COMPRA' | 'VENDA',
  lots: LotItem[],
  strengthRegion: StrengthCandleRegion | null,
  closedCandles: Candle[],
  atr: number,
): NextDefenseInfo | null {
  const candidates: NextDefenseInfo[] = [];

  if (evalSide === 'COMPRA') {
    for (const lot of lots) {
      if (lot.direction === 'VENDA' && lot.status !== 'INVALIDADO' && lot.lowerLevel > currentPrice) {
        const distPoints = lot.lowerLevel - currentPrice;
        candidates.push({
          side: 'DEFESA_VENDEDORA',
          price: lot.lowerLevel,
          distancePoints: Number(distPoints.toFixed(6)),
          distanceAtr: Number((distPoints / atr).toFixed(2)),
          defenseType: 'LOTE',
          isValid: lot.status === 'VALIDO',
        });
      }
    }
    if (
      strengthRegion &&
      strengthRegion.direction === 'BAIXA' &&
      strengthRegion.status !== 'ROMPIDA' &&
      strengthRegion.low > currentPrice
    ) {
      const distPoints = strengthRegion.low - currentPrice;
      candidates.push({
        side: 'DEFESA_VENDEDORA',
        price: strengthRegion.low,
        distancePoints: Number(distPoints.toFixed(6)),
        distanceAtr: Number((distPoints / atr).toFixed(2)),
        defenseType: 'VELA_DE_FORCA',
        isValid: strengthRegion.status === 'VALIDA',
      });
    }
    const recentSlice = closedCandles.slice(-25, -1);
    if (recentSlice.length > 0) {
      const high = Math.max(...recentSlice.map((c) => c.max));
      if (high > currentPrice) {
        const distPoints = high - currentPrice;
        candidates.push({
          side: 'DEFESA_VENDEDORA',
          price: high,
          distancePoints: Number(distPoints.toFixed(6)),
          distanceAtr: Number((distPoints / atr).toFixed(2)),
          defenseType: 'TOPO_RELEVANTE',
          isValid: true,
        });
      }
    }
  } else {
    for (const lot of lots) {
      if (lot.direction === 'COMPRA' && lot.status !== 'INVALIDADO' && lot.upperLevel < currentPrice) {
        const distPoints = currentPrice - lot.upperLevel;
        candidates.push({
          side: 'DEFESA_COMPRADORA',
          price: lot.upperLevel,
          distancePoints: Number(distPoints.toFixed(6)),
          distanceAtr: Number((distPoints / atr).toFixed(2)),
          defenseType: 'LOTE',
          isValid: lot.status === 'VALIDO',
        });
      }
    }
    if (
      strengthRegion &&
      strengthRegion.direction === 'ALTA' &&
      strengthRegion.status !== 'ROMPIDA' &&
      strengthRegion.high < currentPrice
    ) {
      const distPoints = currentPrice - strengthRegion.high;
      candidates.push({
        side: 'DEFESA_COMPRADORA',
        price: strengthRegion.high,
        distancePoints: Number(distPoints.toFixed(6)),
        distanceAtr: Number((distPoints / atr).toFixed(2)),
        defenseType: 'VELA_DE_FORCA',
        isValid: strengthRegion.status === 'VALIDA',
      });
    }
    const recentSlice = closedCandles.slice(-25, -1);
    if (recentSlice.length > 0) {
      const low = Math.min(...recentSlice.map((c) => c.min));
      if (low < currentPrice) {
        const distPoints = currentPrice - low;
        candidates.push({
          side: 'DEFESA_COMPRADORA',
          price: low,
          distancePoints: Number(distPoints.toFixed(6)),
          distanceAtr: Number((distPoints / atr).toFixed(2)),
          defenseType: 'FUNDO_RELEVANTE',
          isValid: true,
        });
      }
    }
  }

  candidates.sort((a, b) => a.distancePoints - b.distancePoints);
  return candidates[0] ?? null;
}

function detectMovementWeakness(
  closedCandles: Candle[],
  atr: number,
  dojiTol: number,
): LotForceDefenseAnalysis['movementWeakness'] {
  if (closedCandles.length < 3) return 'NENHUMA';
  const c0 = closedCandles[closedCandles.length - 1];
  const c1 = closedCandles[closedCandles.length - 2];
  const c2 = closedCandles[closedCandles.length - 3];

  const m0 = getMetrics(c0, dojiTol);
  const m1 = getMetrics(c1, dojiTol);
  const m2 = getMetrics(c2, dojiTol);

  const bullShrinking =
    m0.direction === 'VERDE' &&
    m1.direction === 'VERDE' &&
    m2.direction === 'VERDE' &&
    m0.body < m1.body * 0.8 &&
    m1.body < m2.body * 0.9;
  const bullExhaustionWick =
    m0.direction === 'VERDE' && m0.upperWick >= atr * 0.4 && m0.upperWickRatio >= 0.42;

  const bearShrinking =
    m0.direction === 'VERMELHA' &&
    m1.direction === 'VERMELHA' &&
    m2.direction === 'VERMELHA' &&
    m0.body < m1.body * 0.8 &&
    m1.body < m2.body * 0.9;
  const bearExhaustionWick =
    m0.direction === 'VERMELHA' && m0.lowerWick >= atr * 0.4 && m0.lowerWickRatio >= 0.42;

  if (bullShrinking || bullExhaustionWick) return 'COMPRADORA';
  if (bearShrinking || bearExhaustionWick) return 'VENDEDORA';
  return 'NENHUMA';
}

export function analyzeLotForceDefenseSpace(params: {
  candles: Candle[];
  atr: number;
  serverTimestampSec?: number;
  chartContextTrend?: 'ALTA' | 'BAIXA' | 'LATERAL';
}): LotForceDefenseAnalysis {
  const { candles, atr: rawAtr, serverTimestampSec, chartContextTrend } = params;
  const { closedCandles } = resolveClosedCandles(candles, serverTimestampSec);

  const fallback: LotForceDefenseAnalysis = {
    state: 'A IDENTIFICAR LOTES',
    activeLot: null,
    lotConnectionConfirmed: false,
    strengthRegion: null,
    nextDefense: null,
    freeSpace: 'SEM ESPAÇO LIVRE',
    freeSpaceAtr: 0,
    movementWeakness: 'NENHUMA',
    repetitivePatternDetected: false,
    repetitivePatternNote: 'Histórico insuficiente para identificar padrões repetitivos.',
    decision: 'HOLD',
    scoreContribution: 0,
    authorized: false,
    reason: 'Histórico de velas fechadas insuficiente para análise de lotes, defesas e espaço livre.',
  };

  if (closedCandles.length < 15) {
    return fallback;
  }

  const atr = Math.max(rawAtr || 0.0001, 1e-6);
  const dojiTol = Math.max(atr * 0.04, 1e-7);
  const touchTol = Math.max(atr * 0.16, 1e-6);

  const currentCandle = closedCandles[closedCandles.length - 1];
  const curM = getMetrics(currentCandle, dojiTol);
  const currentPrice = currentCandle.close;

  const lots = detectLots(closedCandles, atr, dojiTol);
  const strengthRegion = detectStrengthRegion(closedCandles, atr, dojiTol);
  const movementWeakness = detectMovementWeakness(closedCandles, atr, dojiTol);

  // Locate active lot being tested or closest valid lot
  const validLots = lots.filter((l) => l.status !== 'INVALIDADO');
  let activeLot: LotItem | null = null;
  let lotConnectionConfirmed = false;

  for (let i = validLots.length - 1; i >= 0; i -= 1) {
    const lot = validLots[i];
    const inRegion =
      currentCandle.min <= lot.upperLevel + touchTol &&
      currentCandle.max >= lot.lowerLevel - touchTol;

    if (inRegion) {
      activeLot = lot;
      if (lot.direction === 'COMPRA') {
        const rejection =
          (curM.lowerWickRatio >= 0.28 || curM.direction === 'VERDE') &&
          currentCandle.close >= lot.lowerLevel - touchTol * 0.25;
        if (rejection && lot.status !== 'ROMPIDO') {
          lotConnectionConfirmed = true;
        }
      } else {
        const rejection =
          (curM.upperWickRatio >= 0.28 || curM.direction === 'VERMELHA') &&
          currentCandle.close <= lot.upperLevel + touchTol * 0.25;
        if (rejection && lot.status !== 'ROMPIDO') {
          lotConnectionConfirmed = true;
        }
      }
      break;
    }
  }

  if (!activeLot && validLots.length > 0) {
    activeLot = validLots[validLots.length - 1];
  }

  const evalSide: 'COMPRA' | 'VENDA' = activeLot
    ? activeLot.direction
    : curM.direction === 'VERDE'
      ? 'COMPRA'
      : 'VENDA';

  const nextDefense = findNextDefense(
    currentPrice,
    evalSide,
    lots,
    strengthRegion,
    closedCandles,
    atr,
  );
  const freeSpaceAtr = nextDefense ? nextDefense.distanceAtr : 2.5;
  const freeSpace = classifyFreeSpace(freeSpaceAtr);

  const repetitivePatternDetected = Boolean(
    activeLot &&
      activeLot.status === 'VALIDO' &&
      activeLot.testCount >= 2 &&
      activeLot.rejectionsObserved >= 1,
  );
  const repetitivePatternNote = repetitivePatternDetected && activeLot
    ? `Padrão repetitivo ativo em ${activeLot.originRegion} (${activeLot.testCount} testes, ${activeLot.rejectionsObserved} rejeições).`
    : 'Sem padrão repetitivo confirmado no lote atual.';

  let state: LotForceDefenseState = 'A IDENTIFICAR LOTES';
  let decision: 'CALL' | 'PUT' | 'HOLD' = 'HOLD';
  let scoreContribution = 0;
  let authorized = false;
  let reason = '';

  if (activeLot) {
    state =
      activeLot.direction === 'COMPRA'
        ? 'LOTE COMPRADOR IDENTIFICADO'
        : 'LOTE VENDEDOR IDENTIFICADO';
  }

  if (lotConnectionConfirmed && activeLot) {
    state = 'CONEXÃO COM LOTE CONFIRMADA';
  } else if (activeLot && activeLot.status === 'ROMPIDO') {
    state = 'CONEXÃO COM LOTE REJEITADA';
  } else if (strengthRegion && strengthRegion.status === 'VALIDA') {
    state = 'REGIÃO DE FORÇA IDENTIFICADA';
  } else if (movementWeakness !== 'NENHUMA') {
    state = 'FRAQUEZA IDENTIFICADA';
  } else if (repetitivePatternDetected) {
    state = 'PADRÃO REPETITIVO IDENTIFICADO';
  }

  const hasEnoughSpace = freeSpace === 'ESPAÇO AMPLO' || freeSpace === 'ESPAÇO MODERADO';
  const trendAligned =
    !chartContextTrend ||
    chartContextTrend === 'LATERAL' ||
    (chartContextTrend === 'ALTA' && evalSide === 'COMPRA') ||
    (chartContextTrend === 'BAIXA' && evalSide === 'VENDA');

  if (lotConnectionConfirmed && activeLot && hasEnoughSpace) {
    decision = activeLot.direction === 'COMPRA' ? 'CALL' : 'PUT';
    authorized = true;
    state = 'OPORTUNIDADE AUTORIZADA';
    scoreContribution = 6;
    if (freeSpace === 'ESPAÇO AMPLO') scoreContribution += 2;
    if (strengthRegion && strengthRegion.status !== 'ROMPIDA') scoreContribution += 1;
    if (trendAligned) scoreContribution += 1;
    scoreContribution = Math.min(10, scoreContribution);
    reason = `Conexão confirmada com ${activeLot.originRegion} e ${freeSpace} (${freeSpaceAtr.toFixed(2)}x range até próxima defesa).`;
  } else if (lotConnectionConfirmed && activeLot && !hasEnoughSpace) {
    state = freeSpace;
    decision = 'HOLD';
    authorized = false;
    scoreContribution = -4;
    reason = `Conexão com ${activeLot.originRegion} bloqueada por ${freeSpace} (${freeSpaceAtr.toFixed(2)}x range).`;
  } else if (
    strengthRegion &&
    strengthRegion.status === 'VALIDA' &&
    hasEnoughSpace &&
    ((strengthRegion.direction === 'ALTA' && curM.direction === 'VERDE') ||
      (strengthRegion.direction === 'BAIXA' && curM.direction === 'VERMELHA'))
  ) {
    decision = strengthRegion.direction === 'ALTA' ? 'CALL' : 'PUT';
    authorized = freeSpace === 'ESPAÇO AMPLO';
    scoreContribution = authorized ? 6 : 2;
    state = authorized ? 'OPORTUNIDADE AUTORIZADA' : 'REGIÃO DE FORÇA IDENTIFICADA';
    reason = `Vela de força ${strengthRegion.direction} válida (${Math.round(strengthRegion.bodyRatio * 100)}% corpo) com ${freeSpace} (${freeSpaceAtr.toFixed(2)}x range).`;
  } else {
    decision = 'HOLD';
    authorized = false;
    scoreContribution = freeSpace === 'SEM ESPAÇO LIVRE' ? -3 : 0;
    reason = activeLot
      ? `A aguardar confirmação de rejeição em ${activeLot.originRegion} (${freeSpace}, ${freeSpaceAtr.toFixed(2)}x range).`
      : `Sem lote válido em teste (${freeSpace}, ${freeSpaceAtr.toFixed(2)}x range).`;
  }

  return {
    state,
    activeLot,
    lotConnectionConfirmed,
    strengthRegion,
    nextDefense,
    freeSpace,
    freeSpaceAtr,
    movementWeakness,
    repetitivePatternDetected,
    repetitivePatternNote,
    decision,
    scoreContribution,
    authorized,
    reason,
  };
}
