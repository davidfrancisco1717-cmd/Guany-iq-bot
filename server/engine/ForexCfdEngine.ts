import type {
  Candle,
  CommandCandleThresholds,
  ForexCfdConfig,
  ForexDirection,
  ForexIntelligenceAnalysis,
} from '../../shared/types.ts';
import { DEFAULT_COMMAND_CANDLE_THRESHOLDS, evaluateCommandCandleModule } from './CommandCandle.ts';
import { analyzePriceAction } from './PriceAction.ts';

function calcEMA(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = new Array(values.length).fill(values[0]);
  let ema = values[0];
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function calcATR(candles: Candle[], period = 14): number {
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
  return slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
}

function roundPrice(price: number, reference: number): number {
  const decimals = reference < 5 ? 5 : reference < 200 ? 3 : 2;
  return Number(price.toFixed(decimals));
}

export function analyzeForexCfdMarket(params: {
  asset: string;
  candles: Candle[];
  timeframeSeconds: number;
  forexConfig: ForexCfdConfig;
  serverTimestampSec: number;
  commandCandleThresholds?: CommandCandleThresholds;
}): ForexIntelligenceAnalysis {
  const { asset, candles, timeframeSeconds, forexConfig, serverTimestampSec } = params;
  const nowMs = Date.now();

  if (candles.length < 30) {
    const fallbackPrice = candles[candles.length - 1]?.close ?? 0;
    return {
      asset,
      timeframeSeconds,
      timestamp: nowMs,
      dataFresh: false,
      currentPrice: fallbackPrice,
      trend: 'LATERAL',
      structure: 'LATERAL',
      supportLevel: fallbackPrice,
      resistanceLevel: fallbackPrice,
      breakoutState: 'NENHUM',
      retestDetected: false,
      commandCandleDirection: 'NEUTRO',
      commandCandleStrength: 'VELA_FRACA',
      liquidityZoneSummary: 'Histórico insuficiente para mapear liquidez',
      volatilityState: 'BAIXA',
      atr14: 0,
      direction: 'AGUARDAR',
      confidenceScore: 0,
      suggestedStopLoss: null,
      suggestedTakeProfit: null,
      riskRewardRatio: null,
      confirmations: [],
      rejectionReasons: ['Histórico de velas insuficiente para análise Forex CFD (mínimo 30 velas).'],
      summary: 'A aguardar histórico mínimo de velas reais para leitura Forex CFD.',
    };
  }

  // Exclude live forming candle from structural confirmation if still open
  const rawLast = candles[candles.length - 1];
  const lastIsForming =
    rawLast.to > 0
      ? serverTimestampSec < rawLast.to - 1
      : serverTimestampSec - rawLast.from < timeframeSeconds - 1;
  const closedCandles = lastIsForming && candles.length > 31 ? candles.slice(0, -1) : candles;

  const latestClosed = closedCandles[closedCandles.length - 1];
  const prevClosed = closedCandles[closedCandles.length - 2];
  const currentPrice = rawLast.close;
  const candleAgeSec = Math.max(0, serverTimestampSec - (rawLast.to || rawLast.from + timeframeSeconds));
  const dataFresh = candleAgeSec <= timeframeSeconds * 3;

  const closes = closedCandles.map((c) => c.close);
  const ema9 = calcEMA(closes, 9);
  const ema21 = calcEMA(closes, 21);
  const ema50 = calcEMA(closes, 50);
  const lastIdx = closes.length - 1;

  const e9 = ema9[lastIdx];
  const e21 = ema21[lastIdx];
  const e50 = ema50[lastIdx];
  const e21Prev = ema21[Math.max(0, lastIdx - 3)];

  const atr14 = calcATR(closedCandles, 14);
  const avgCandleRange =
    closedCandles.slice(-20).reduce((acc, c) => acc + Math.max(0, c.max - c.min), 0) /
    Math.max(1, Math.min(20, closedCandles.length));
  const lastRange = Math.max(0, latestClosed.max - latestClosed.min);
  const atrPct = currentPrice > 0 ? (atr14 / currentPrice) * 100 : 0;

  let volatilityState: ForexIntelligenceAnalysis['volatilityState'] = 'IDEAL';
  if (atr14 <= 0 || atrPct < 0.006 || avgCandleRange <= 0) {
    volatilityState = 'BAIXA';
  } else if (lastRange > atr14 * 3.1 || atrPct > 0.9) {
    volatilityState = 'EXTREMA';
  }

  // Trend alignment
  let trend: ForexIntelligenceAnalysis['trend'] = 'LATERAL';
  if (e9 > e21 && e21 >= e50 * 0.9998 && e21 > e21Prev && latestClosed.close > e21) {
    trend = 'ALTA';
  } else if (e9 < e21 && e21 <= e50 * 1.0002 && e21 < e21Prev && latestClosed.close < e21) {
    trend = 'BAIXA';
  }

  // Price action structure, S/R, liquidity, fakeouts, retests
  const paRes = analyzePriceAction({
    candles: closedCandles,
    atr: atr14,
    timeframeSeconds,
    durationMinutes: Math.max(1, Math.round(timeframeSeconds / 60)),
    auxEma9: e9,
    auxEma21: e21,
    auxRsi14: 50,
    auxMacdHist: 0,
    volatilityState,
    dataFresh,
    minConfidence: forexConfig.minConfidence,
  });
  const pa = paRes.priceAction;
  const lookbackForSr = closedCandles.slice(-26, -1);
  const swingLow = Math.min(...lookbackForSr.map((c) => c.min));
  const swingHigh = Math.max(...lookbackForSr.map((c) => c.max));
  const supportLevel = roundPrice(
    pa.keyZones.find((z) => z.kind === 'SUPPORT' || z.kind === 'DEMAND')?.midpoint ?? swingLow,
    currentPrice,
  );
  const resistanceLevel = roundPrice(
    pa.keyZones.find((z) => z.kind === 'RESISTANCE' || z.kind === 'SUPPLY')?.midpoint ?? swingHigh,
    currentPrice,
  );

  // Command candle analysis
  const commandCandle = evaluateCommandCandleModule({
    candles: closedCandles,
    atr: atr14,
    timeframeSeconds,
    durationMinutes: Math.max(1, Math.round(timeframeSeconds / 60)),
    volatilityState,
    dataFresh,
    priceAction: pa,
    thresholds: params.commandCandleThresholds ?? DEFAULT_COMMAND_CANDLE_THRESHOLDS,
  });

  // Breakouts, fakeouts, and retests
  let breakoutState: ForexIntelligenceAnalysis['breakoutState'] = 'NENHUM';
  const tol = Math.max(atr14 * 0.25, currentPrice * 0.0001);

  if (pa.fakeoutDetected && pa.liquiditySweepDetected === 'SSL_SWEEP') {
    breakoutState = 'FALSO_ROMPIMENTO_BAIXA';
  } else if (pa.fakeoutDetected && pa.liquiditySweepDetected === 'BSL_SWEEP') {
    breakoutState = 'FALSO_ROMPIMENTO_ALTA';
  } else if (
    latestClosed.close > resistanceLevel + tol &&
    prevClosed.close <= resistanceLevel + tol &&
    latestClosed.close > latestClosed.open
  ) {
    breakoutState = 'ROMPIMENTO_ALTA';
  } else if (
    latestClosed.close < supportLevel - tol &&
    prevClosed.close >= supportLevel - tol &&
    latestClosed.close < latestClosed.open
  ) {
    breakoutState = 'ROMPIMENTO_BAIXA';
  } else if (
    pa.retestDetected ||
    (Math.abs(latestClosed.min - supportLevel) <= atr14 * 0.45 && latestClosed.close > latestClosed.open)
  ) {
    breakoutState = 'RETESTE_SUPORTE';
  } else if (
    Math.abs(latestClosed.max - resistanceLevel) <= atr14 * 0.45 &&
    latestClosed.close < latestClosed.open
  ) {
    breakoutState = 'RETESTE_RESISTENCIA';
  }

  const retestDetected =
    pa.retestDetected ||
    breakoutState === 'RETESTE_SUPORTE' ||
    breakoutState === 'RETESTE_RESISTENCIA';

  // Build weighted BUY vs SELL evidence (never operate from isolated signals)
  const bullConfirmations: string[] = [];
  const bearConfirmations: string[] = [];
  const rejectionReasons: string[] = [];

  if (trend === 'ALTA') bullConfirmations.push('Tendência de alta alinhada (EMAs 9/21/50)');
  if (trend === 'BAIXA') bearConfirmations.push('Tendência de baixa alinhada (EMAs 9/21/50)');

  if (pa.structureTag === 'HH/HL' || pa.bosDirection === 'ALTA' || pa.chochDirection === 'ALTA') {
    bullConfirmations.push(
      `Estrutura compradora (${pa.structureTag}${pa.bosDirection === 'ALTA' ? ' · BOS Alta' : pa.chochDirection === 'ALTA' ? ' · CHoCH Alta' : ''})`,
    );
  }
  if (pa.structureTag === 'LH/LL' || pa.bosDirection === 'BAIXA' || pa.chochDirection === 'BAIXA') {
    bearConfirmations.push(
      `Estrutura vendedora (${pa.structureTag}${pa.bosDirection === 'BAIXA' ? ' · BOS Baixa' : pa.chochDirection === 'BAIXA' ? ' · CHoCH Baixa' : ''})`,
    );
  }

  if (breakoutState === 'ROMPIMENTO_ALTA' || breakoutState === 'RETESTE_SUPORTE' || breakoutState === 'FALSO_ROMPIMENTO_BAIXA') {
    bullConfirmations.push(`Gatilho estrutural (${breakoutState.replaceAll('_', ' ')})`);
  }
  if (breakoutState === 'ROMPIMENTO_BAIXA' || breakoutState === 'RETESTE_RESISTENCIA' || breakoutState === 'FALSO_ROMPIMENTO_ALTA') {
    bearConfirmations.push(`Gatilho estrutural (${breakoutState.replaceAll('_', ' ')})`);
  }

  if (commandCandle.commandCandleDetected && commandCandle.identifiedDirection === 'CALL') {
    bullConfirmations.push(`Vela de comando compradora (${commandCandle.metrics.bodyPercent.toFixed(0)}% corpo)`);
  } else if (commandCandle.commandCandleDetected && commandCandle.identifiedDirection === 'PUT') {
    bearConfirmations.push(`Vela de comando vendedora (${commandCandle.metrics.bodyPercent.toFixed(0)}% corpo)`);
  }

  if (pa.liquiditySweepDetected === 'SSL_SWEEP' || pa.premiumDiscountZone === 'DISCOUNT') {
    bullConfirmations.push(
      pa.liquiditySweepDetected === 'SSL_SWEEP'
        ? 'Captura de liquidez SSL abaixo do suporte'
        : 'Preço em zona de Discount favorável a BUY',
    );
  }
  if (pa.liquiditySweepDetected === 'BSL_SWEEP' || pa.premiumDiscountZone === 'PREMIUM') {
    bearConfirmations.push(
      pa.liquiditySweepDetected === 'BSL_SWEEP'
        ? 'Captura de liquidez BSL acima da resistência'
        : 'Preço em zona de Premium favorável a SELL',
    );
  }

  const bullScore = Math.min(100, bullConfirmations.length * 18 + (trend === 'ALTA' ? 12 : 0) + (volatilityState === 'IDEAL' ? 10 : 0));
  const bearScore = Math.min(100, bearConfirmations.length * 18 + (trend === 'BAIXA' ? 12 : 0) + (volatilityState === 'IDEAL' ? 10 : 0));

  let candidateDirection: ForexDirection | 'AGUARDAR' = 'AGUARDAR';
  let activeConfirmations: string[] = [];
  let confidenceScore = Math.max(bullScore, bearScore);

  if (bullConfirmations.length >= 3 && bullScore >= bearScore + 16) {
    candidateDirection = 'BUY';
    activeConfirmations = bullConfirmations;
    confidenceScore = bullScore;
  } else if (bearConfirmations.length >= 3 && bearScore >= bullScore + 16) {
    candidateDirection = 'SELL';
    activeConfirmations = bearConfirmations;
    confidenceScore = bearScore;
  } else {
    rejectionReasons.push('Sem alinhamento multi-fator suficiente (mínimo 3 confirmações direcionais convergentes).');
  }

  if (!dataFresh) {
    rejectionReasons.push('Dados de mercado desatualizados para abertura segura de posição CFD.');
  }
  if (volatilityState === 'BAIXA') {
    rejectionReasons.push('Volatilidade demasiado baixa (mercado sem deslocamento).');
  } else if (volatilityState === 'EXTREMA') {
    rejectionReasons.push('Volatilidade extrema / anomalia detetada (proteção contra slippage).');
  }
  if (confidenceScore < forexConfig.minConfidence && candidateDirection !== 'AGUARDAR') {
    rejectionReasons.push(
      `Confluência Forex (${confidenceScore}/100) abaixo do mínimo configurado (${forexConfig.minConfidence}/100).`,
    );
  }

  // Room-to-target check against immediate S/R barrier
  const minAtrRoom = Math.max(atr14 * 1.1, currentPrice * 0.0002);
  if (
    candidateDirection === 'BUY' &&
    breakoutState !== 'ROMPIMENTO_ALTA' &&
    resistanceLevel > currentPrice &&
    resistanceLevel - currentPrice < minAtrRoom
  ) {
    rejectionReasons.push('Resistência imediata demasiado próxima para BUY com relação Risco/Retorno segura.');
  }
  if (
    candidateDirection === 'SELL' &&
    breakoutState !== 'ROMPIMENTO_BAIXA' &&
    supportLevel < currentPrice &&
    currentPrice - supportLevel < minAtrRoom
  ) {
    rejectionReasons.push('Suporte imediato demasiado próximo para SELL com relação Risco/Retorno segura.');
  }

  const approved = rejectionReasons.length === 0 && (candidateDirection === 'BUY' || candidateDirection === 'SELL');
  const finalDirection: ForexDirection | 'AGUARDAR' = approved ? candidateDirection : 'AGUARDAR';

  // Automatic SL & TP calculation
  const slMultiplier = Math.max(0.8, Math.min(4, forexConfig.stopLossAtrMultiplier || 1.5));
  const rrRatio = Math.max(1.2, Math.min(5, forexConfig.takeProfitRiskReward || 2.0));
  const baseSlDistance = Math.max(atr14 * slMultiplier, currentPrice * 0.0005);

  let suggestedStopLoss: number | null = null;
  let suggestedTakeProfit: number | null = null;

  if (candidateDirection === 'BUY') {
    const structLow = Math.min(latestClosed.min, supportLevel);
    const structDist = currentPrice - structLow;
    const slDist =
      structDist > atr14 * 0.8 && structDist < atr14 * 2.8 ? structDist + atr14 * 0.25 : baseSlDistance;
    suggestedStopLoss = roundPrice(currentPrice - slDist, currentPrice);
    suggestedTakeProfit = roundPrice(currentPrice + slDist * rrRatio, currentPrice);
  } else if (candidateDirection === 'SELL') {
    const structHigh = Math.max(latestClosed.max, resistanceLevel);
    const structDist = structHigh - currentPrice;
    const slDist =
      structDist > atr14 * 0.8 && structDist < atr14 * 2.8 ? structDist + atr14 * 0.25 : baseSlDistance;
    suggestedStopLoss = roundPrice(currentPrice + slDist, currentPrice);
    suggestedTakeProfit = roundPrice(currentPrice - slDist * rrRatio, currentPrice);
  }

  const liquidityZoneSummary =
    pa.liquiditySweepDetected !== 'NENHUM'
      ? `Varrimento ${pa.liquiditySweepDetected} · BSL ${roundPrice(pa.nearestBSL ?? resistanceLevel, currentPrice)} / SSL ${roundPrice(pa.nearestSSL ?? supportLevel, currentPrice)}`
      : `BSL ${roundPrice(pa.nearestBSL ?? resistanceLevel, currentPrice)} / SSL ${roundPrice(pa.nearestSSL ?? supportLevel, currentPrice)}`;

  const summary = approved
    ? `${finalDirection} em ${asset}: ${activeConfirmations.slice(0, 3).join(' · ')}.`
    : rejectionReasons[0] || 'A aguardar convergência completa para entrada Forex CFD.';

  return {
    asset,
    timeframeSeconds,
    timestamp: nowMs,
    dataFresh,
    currentPrice: roundPrice(currentPrice, currentPrice),
    trend,
    structure: pa.structureTag,
    supportLevel,
    resistanceLevel,
    breakoutState,
    retestDetected,
    commandCandleDirection: commandCandle.metrics.direction,
    commandCandleStrength: commandCandle.metrics.strengthClass,
    liquidityZoneSummary,
    volatilityState,
    atr14,
    direction: finalDirection,
    confidenceScore,
    suggestedStopLoss,
    suggestedTakeProfit,
    riskRewardRatio: approved ? rrRatio : null,
    confirmations: activeConfirmations,
    rejectionReasons,
    summary,
  };
}

export function calculateForexPositionVolume(params: {
  balanceAmount: number;
  dailyLossRemaining: number;
  forexConfig: ForexCfdConfig;
  minBrokerAmount?: number | null;
}): { volume: number; allowed: boolean; reason?: string } {
  const { balanceAmount, dailyLossRemaining, forexConfig, minBrokerAmount } = params;
  const minRequired = Math.max(1, minBrokerAmount ?? 1);

  if (!Number.isFinite(balanceAmount) || balanceAmount < minRequired) {
    return {
      volume: 0,
      allowed: false,
      reason: `Saldo insuficiente (${balanceAmount.toFixed(2)}) para margem mínima Forex CFD (${minRequired.toFixed(2)}).`,
    };
  }

  if (dailyLossRemaining <= 0) {
    return {
      volume: 0,
      allowed: false,
      reason: 'Limite de perda diária Forex CFD já atingido.',
    };
  }

  let rawVolume: number;
  if (forexConfig.volumeMode === 'FIXED') {
    rawVolume = Math.max(minRequired, forexConfig.fixedVolumeAmount);
  } else {
    const riskPct = Math.max(0.25, Math.min(10, forexConfig.riskPercentPerTrade));
    rawVolume = (balanceAmount * riskPct) / 100;
  }

  // Cap volume by dailyLossRemaining and 25% of balance per single position (never Martingale)
  const cappedVolume = Math.min(rawVolume, dailyLossRemaining, balanceAmount * 0.25);
  const finalVolume = Number(Math.max(minRequired, cappedVolume).toFixed(2));

  if (finalVolume > balanceAmount || finalVolume > dailyLossRemaining) {
    return {
      volume: 0,
      allowed: false,
      reason: `Volume calculado (${finalVolume.toFixed(2)}) excede o saldo ou risco diário disponível.`,
    };
  }

  return { volume: finalVolume, allowed: true };
}
