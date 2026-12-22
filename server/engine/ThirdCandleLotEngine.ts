import type { Candle, ThirdCandleLotAnalysis, ThirdCandleLotState, EbookLotSegment, EbookDefenseLevel } from '../../shared/types.ts';
import { resolveClosedCandles, detectLotsAndDefenses } from './LogicaDoPrecoEngine.ts';

function candleDir(c: Candle, dojiTol: number): 'VERDE' | 'VERMELHA' | 'DOJI' {
  const diff = c.close - c.open;
  if (Math.abs(diff) <= dojiTol) return 'DOJI';
  return diff > 0 ? 'VERDE' : 'VERMELHA';
}

function wickMetrics(c: Candle) {
  const totalRange = Math.max(1e-9, c.max - c.min);
  const bodySize = Math.abs(c.close - c.open);
  const upperWickSize = Math.max(0, c.max - Math.max(c.open, c.close));
  const lowerWickSize = Math.max(0, Math.min(c.open, c.close) - c.min);
  return {
    totalRange,
    bodySize,
    upperWickSize,
    lowerWickSize,
    bodyPercent: Number(((bodySize / totalRange) * 100).toFixed(1)),
    upperWickPercent: Number(((upperWickSize / totalRange) * 100).toFixed(1)),
    lowerWickPercent: Number(((lowerWickSize / totalRange) * 100).toFixed(1)),
  };
}

export function analyzeThirdCandleLotConnection(
  candles: Candle[],
  atr: number,
  serverTimestampSec?: number,
): ThirdCandleLotAnalysis {
  const { closedCandles } = resolveClosedCandles(candles, serverTimestampSec);
  if (closedCandles.length < 4) {
    return {
      state: 'A AGUARDAR PRIMEIRO REGISTO',
      firstRecordLevel: null,
      firstRecordCandleTime: null,
      secondCandleConfirmed: false,
      lotConnectionValidated: false,
      lotZoneDescription: 'Insuficiência de velas fechadas',
      defenseDistanceAtr: 999,
      spaceToDefenseOk: false,
      rejectionValid: false,
      closedPriceDetected: false,
      doubleOrTriplePosition: false,
      scoreContribution: 0,
      authorized: false,
      reason: 'Histórico de velas fechadas insuficiente para varrimento do módulo.',
    };
  }

  const dojiTol = Math.max(atr * 0.04, 1e-7);
  const { lots, buyerDefenses, sellerDefenses } = detectLotsAndDefenses(closedCandles, atr);

  const c1 = closedCandles[closedCandles.length - 3];
  const c2 = closedCandles[closedCandles.length - 2];
  const c3 = closedCandles[closedCandles.length - 1];

  const d1 = candleDir(c1, dojiTol);
  const d2 = candleDir(c2, dojiTol);
  const d3 = candleDir(c3, dojiTol);

  if (d1 === 'DOJI') {
    return {
      state: 'A AGUARDAR PRIMEIRO REGISTO',
      firstRecordLevel: null,
      firstRecordCandleTime: null,
      secondCandleConfirmed: false,
      lotConnectionValidated: false,
      lotZoneDescription: 'Primeiro registo inconclusivo (Doji)',
      defenseDistanceAtr: 999,
      spaceToDefenseOk: false,
      rejectionValid: false,
      closedPriceDetected: false,
      doubleOrTriplePosition: false,
      scoreContribution: 0,
      authorized: false,
      reason: 'O primeiro registo (vela N-3) é um Doji sem direcionalidade clara.',
    };
  }

  const isBuyMovement = d1 === 'VERDE';
  const firstRecordLevel = isBuyMovement ? c1.max : c1.min;

  const m2 = wickMetrics(c2);
  const secondCandleBreakoutByBody = isBuyMovement
    ? c2.close > firstRecordLevel && c2.close > c2.open && m2.bodyPercent >= 40
    : c2.close < firstRecordLevel && c2.close < c2.open && m2.bodyPercent >= 40;

  if (!secondCandleBreakoutByBody) {
    return {
      state: 'NOVA ALTA/BAIXA CONFIRMADA',
      firstRecordLevel,
      firstRecordCandleTime: c1.from,
      secondCandleConfirmed: false,
      lotConnectionValidated: false,
      lotZoneDescription: 'Segunda vela sem confirmação de corpo além do primeiro registo',
      defenseDistanceAtr: 999,
      spaceToDefenseOk: false,
      rejectionValid: false,
      closedPriceDetected: false,
      doubleOrTriplePosition: false,
      scoreContribution: 2,
      authorized: false,
      reason: 'Primeiro registo identificado, mas a segunda vela não confirmou rompimento por corpo.',
    };
  }

  const relevantLot = lots.find(
    (l) => l.side === (isBuyMovement ? 'COMPRA' : 'VENDA') && l.priceRelation === 'CONEXAO',
  ) ?? lots[lots.length - 1];

  const lotConnectionValidated = Boolean(relevantLot && (relevantLot.priceRelation === 'CONEXAO' || relevantLot.priceRelation === 'TRAVAMENTO'));
  const lotZoneDescription = relevantLot ? `${relevantLot.kind} (${relevantLot.priceRelation})` : 'Zona de lote estimada por preço';

  const activeDefenses = isBuyMovement ? sellerDefenses : buyerDefenses;
  const closestDefense = activeDefenses.find((d) => !d.expired);
  const defenseDistanceAtr = closestDefense ? closestDefense.distanceFromPriceAtr : 9.9;
  const minRequiredAtrSpace = Math.max(0.6, atr * 0.4);
  const spaceToDefenseOk = defenseDistanceAtr >= minRequiredAtrSpace;

  if (!spaceToDefenseOk) {
    return {
      state: 'OPORTUNIDADE REJEITADA',
      firstRecordLevel,
      firstRecordCandleTime: c1.from,
      secondCandleConfirmed: true,
      lotConnectionValidated,
      lotZoneDescription,
      defenseDistanceAtr,
      spaceToDefenseOk: false,
      rejectionValid: false,
      closedPriceDetected: false,
      doubleOrTriplePosition: false,
      scoreContribution: 4,
      authorized: false,
      reason: `Defesa contrária demasiado próxima (${defenseDistanceAtr.toFixed(2)}x range < min ${minRequiredAtrSpace.toFixed(2)}).`,
    };
  }

  const m3 = wickMetrics(c3);
  const rejectionValid = isBuyMovement
    ? m3.lowerWickSize > 0 || c3.close >= c3.open
    : m3.upperWickSize > 0 || c3.close <= c3.open;

  const closedPriceDetected = m3.bodyPercent >= 75 && (isBuyMovement ? m3.upperWickPercent <= 15 : m3.lowerWickPercent <= 15);
  const doubleOrTriplePosition = closedCandles.length >= 5 && candleDir(closedCandles[closedCandles.length - 4], dojiTol) === d1;

  if (!rejectionValid) {
    return {
      state: 'A AGUARDAR REJEIÇÃO',
      firstRecordLevel,
      firstRecordCandleTime: c1.from,
      secondCandleConfirmed: true,
      lotConnectionValidated,
      lotZoneDescription,
      defenseDistanceAtr,
      spaceToDefenseOk: true,
      rejectionValid: false,
      closedPriceDetected,
      doubleOrTriplePosition,
      scoreContribution: 8,
      authorized: false,
      reason: 'Aguardando rejeição favorável ou toque validado na região do lote na terceira vela.',
    };
  }

  const scoreContribution = 12 + (closedPriceDetected ? 2 : 0) + (doubleOrTriplePosition ? 1 : 0);
  const authorized = true;

  return {
    state: 'ENTRADA AUTORIZADA',
    firstRecordLevel,
    firstRecordCandleTime: c1.from,
    secondCandleConfirmed: true,
    lotConnectionValidated: true,
    lotZoneDescription,
    defenseDistanceAtr,
    spaceToDefenseOk: true,
    rejectionValid: true,
    closedPriceDetected,
    doubleOrTriplePosition,
    scoreContribution: Math.min(15, scoreContribution),
    authorized,
    reason: `Módulo Continuação 3ª Vela & Conexão de Lotes aprovado (${isBuyMovement ? 'CALL' : 'PUT'}). Espaço até defesa: ${defenseDistanceAtr.toFixed(2)}x range.`,
  };
}
