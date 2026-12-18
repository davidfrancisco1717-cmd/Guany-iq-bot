import type {
  Candle,
  ConfluenceAutoEntryState,
  EmpiricalValidityStats,
  ForexCfdConfig,
  ForexDirection,
  ForexIntelligenceAnalysis,
} from '../../shared/types.ts';
import { analyzeSmcStructure, evaluateWyckoffForForex } from './SmcWyckoffEngine.ts';
import {
  evaluateStrengthWeaknessReversal,
  StrengthWeaknessWindowStore,
} from './StrengthWeaknessReversalEngine.ts';
import {
  buildCalculatingScoreEvaluation,
  computeEmpiricalValidityStats,
  computeForexTechnicalScore,
} from './TechnicalScoringEngine.ts';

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

function calcRSI(values: number[], period = 14): number {
  if (values.length <= period) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function roundPrice(price: number, reference: number): number {
  const decimals = reference < 5 ? 5 : reference < 200 ? 3 : 2;
  return Number(price.toFixed(decimals));
}

function inferTickSize(candles: Candle[]): number {
  const sample = candles[candles.length - 1]?.close ?? 1;
  if (sample < 5) return 0.00001;
  if (sample < 200) return 0.001;
  return 0.01;
}

/**
 * MOTOR 2 — FOREX CFD
 * Engine institucional dedicado exclusivamente a Forex CFD:
 *  - Smart Money Concepts (SMC): Estrutura HH/HL e LH/LL, BOS, CHoCH, Order Blocks, Fair Value Gaps, Premium/Discount
 *  - Wyckoff: Fases de Acumulação, Distribuição, Markup, Markdown + Eventos Spring, Upthrust, SOS, SOW, Test
 *  - Liquidez institucional: Liquidity Pools (BSL/SSL/EQH/EQL) e Liquidity Sweep
 *  - Tendência & Volatilidade: EMAs 9/21/50 + ATR14 + gestão de SL/TP e R:R
 * ZERO mistura com MHI, Vela de Comando, Primeiro Registo, Dupla Posição, Final de Taxa ou A Lógica do Preço.
 */
export function analyzeForexCfdMarket(params: {
  asset: string;
  candles: Candle[];
  timeframeSeconds: number;
  forexConfig: ForexCfdConfig;
  serverTimestampSec: number;
  strengthWindowStore?: StrengthWeaknessWindowStore;
  empiricalStats?: EmpiricalValidityStats;
}): ForexIntelligenceAnalysis {
  const {
    asset,
    candles,
    timeframeSeconds,
    forexConfig,
    serverTimestampSec,
    strengthWindowStore,
    empiricalStats: providedEmpiricalStats,
  } = params;
  const resolvedEmpiricalStats: EmpiricalValidityStats =
    providedEmpiricalStats ??
    computeEmpiricalValidityStats({
      market: 'FOREX',
      asset,
      timeframeSeconds,
      durationMinutes: null,
      strategyLabel: 'SMC & Wyckoff',
      wins: 0,
      losses: 0,
      draws: 0,
    });
  const nowMs = Date.now();
  const sorted = [...candles].sort((a, b) => a.from - b.from);

  if (sorted.length < 30) {
    const fallbackPrice = sorted[sorted.length - 1]?.close ?? 0;
    const earlyMsg = 'Histórico de velas insuficiente para análise Forex CFD (mínimo 30 velas).';
    const earlyScoreEval = buildCalculatingScoreEvaluation({
      market: 'FOREX',
      reason: earlyMsg,
      closedCandleTime: sorted[sorted.length - 1]?.from ?? null,
      closedBarsCount: sorted.length,
      requiredBarsCount: 30,
    });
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
      bosDirection: 'NENHUM',
      chochDirection: 'NENHUM',
      liquiditySweep: 'NENHUM',
      premiumDiscountZone: 'EQUILÍBRIO',
      wyckoffPhase: 'INDEFINIDO',
      wyckoffPhaseLabel: 'Indefinido',
      wyckoffEvent: 'NENHUM',
      wyckoffEventLabel: 'Sem evento Wyckoff claro',
      activeOrderBlocksCount: 0,
      activeFvgCount: 0,
      orderBlocks: [],
      fairValueGaps: [],
      liquidityPools: [],
      liquidityZoneSummary: 'Histórico insuficiente para mapear liquidez institucional',
      volatilityState: 'BAIXA',
      atr14: 0,
      direction: 'AGUARDAR',
      confidenceScore: 0,
      technicalScore: undefined,
      scoreEvaluation: earlyScoreEval,
      empiricalStats: resolvedEmpiricalStats,
      autoEntryStatus: 'A ANALISAR',
      confirmedModules: [],
      conflictingModules: [],
      entryBlockReason: earlyMsg,
      suggestedStopLoss: null,
      suggestedTakeProfit: null,
      riskRewardRatio: null,
      internalModulesUsed: [
        'Smart Money Concepts (SMC)',
        'Wyckoff',
        'Estrutura & Liquidez Institucional',
      ],
      confirmations: [],
      rejectionReasons: [earlyMsg],
      summary: 'A aguardar histórico mínimo de velas reais para leitura Forex CFD (SMC & Wyckoff).',
    };
  }

  // Exclude forming candle for structural & institutional confirmation
  const rawLast = sorted[sorted.length - 1];
  const lastIsForming =
    rawLast.to > 0
      ? serverTimestampSec < rawLast.to - 1
      : serverTimestampSec - rawLast.from < timeframeSeconds - 1;
  const closedCandles = lastIsForming && sorted.length > 31 ? sorted.slice(0, -1) : sorted;

  const latestClosed = closedCandles[closedCandles.length - 1];
  const prevClosed = closedCandles[closedCandles.length - 2];
  const currentPrice = rawLast.close;
  const candleAgeSec = Math.max(0, serverTimestampSec - (rawLast.to || rawLast.from + timeframeSeconds));
  const dataFresh = candleAgeSec <= timeframeSeconds * 3;
  const tickSize = inferTickSize(closedCandles);

  // 1. Trend & Volatility Analysis (EMAs 9/21/50 + ATR14)
  const closes = closedCandles.map((c) => c.close);
  const ema9 = calcEMA(closes, 9);
  const ema21 = calcEMA(closes, 21);
  const ema50 = calcEMA(closes, 50);
  const rsi14 = calcRSI(closes, 14);
  const lastIdx = closes.length - 1;

  const e9 = ema9[lastIdx];
  const e21 = ema21[lastIdx];
  const e50 = ema50[lastIdx];
  const e21Prev = ema21[Math.max(0, lastIdx - 3)];

  const atr14 = Math.max(calcATR(closedCandles, 14), tickSize * 4);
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

  let trend: ForexIntelligenceAnalysis['trend'] = 'LATERAL';
  if (e9 > e21 && e21 >= e50 * 0.9998 && e21 > e21Prev && latestClosed.close > e21) {
    trend = 'ALTA';
  } else if (e9 < e21 && e21 <= e50 * 1.0002 && e21 < e21Prev && latestClosed.close < e21) {
    trend = 'BAIXA';
  }

  // 2. Smart Money Concepts (SMC): Swings, BOS, CHoCH, Liquidity Pools/Sweeps, Order Blocks, FVGs, Premium/Discount
  const smc = analyzeSmcStructure({
    candles: closedCandles,
    atr: atr14,
    tickSize,
    lookbackSwings: 3,
  });

  // 3. Wyckoff Institutional Cycle & Events (Acumulação, Distribuição, Spring, Upthrust, SOS, SOW, Test)
  const wyckoff = evaluateWyckoffForForex({
    candles: closedCandles,
    smc,
    trend,
    atr: atr14,
  });

  // 4. Motor de Força, Fraqueza & Reversão (Estruturas causais, força real de vela, falsas quebras — zero MHI)
  const strengthWeakness = evaluateStrengthWeaknessReversal({
    asset,
    candles: closedCandles,
    timeframeSeconds,
    atr14,
    dataFresh,
    windowStore: strengthWindowStore,
    windowKeyPrefix: 'FOREX',
  });

  const supportLevel = roundPrice(smc.nearestSSL, currentPrice);
  const resistanceLevel = roundPrice(smc.nearestBSL, currentPrice);

  // Structural / Liquidity State
  let breakoutState: ForexIntelligenceAnalysis['breakoutState'] = 'NENHUM';
  const tol = Math.max(atr14 * 0.25, currentPrice * 0.0001);
  if (smc.liquiditySweep === 'SSL_SWEEP' || wyckoff.event === 'SPRING') {
    breakoutState = 'FALSO_ROMPIMENTO_BAIXA';
  } else if (smc.liquiditySweep === 'BSL_SWEEP' || wyckoff.event === 'UPTHRUST') {
    breakoutState = 'FALSO_ROMPIMENTO_ALTA';
  } else if (smc.bosDirection === 'ALTA' || wyckoff.event === 'SOS') {
    breakoutState = 'ROMPIMENTO_ALTA';
  } else if (smc.bosDirection === 'BAIXA' || wyckoff.event === 'SOW') {
    breakoutState = 'ROMPIMENTO_BAIXA';
  } else if (
    (smc.nearBullOB || smc.nearBullFVG || Math.abs(latestClosed.min - supportLevel) <= tol * 1.8) &&
    latestClosed.close > latestClosed.open
  ) {
    breakoutState = 'RETESTE_SUPORTE';
  } else if (
    (smc.nearBearOB || smc.nearBearFVG || Math.abs(latestClosed.max - resistanceLevel) <= tol * 1.8) &&
    latestClosed.close < latestClosed.open
  ) {
    breakoutState = 'RETESTE_RESISTENCIA';
  }

  const retestDetected =
    breakoutState === 'RETESTE_SUPORTE' ||
    breakoutState === 'RETESTE_RESISTENCIA' ||
    Boolean(smc.nearBullOB || smc.nearBearOB || smc.nearBullFVG || smc.nearBearFVG);

  const body = Math.abs(latestClosed.close - latestClosed.open);
  const candleSpan = Math.max(tickSize, latestClosed.max - latestClosed.min);
  const bullCloseConfirm = latestClosed.close > latestClosed.open && body / candleSpan >= 0.35;
  const bearCloseConfirm = latestClosed.close < latestClosed.open && body / candleSpan >= 0.35;

  // 4. Institutional BUY vs SELL Confluence (SMC + Wyckoff + Trend + Liquidity)
  const bullConfirmations: string[] = [];
  const bearConfirmations: string[] = [];
  const rejectionReasons: string[] = [];

  if (trend === 'ALTA') {
    bullConfirmations.push('Tendência compradora alinhada (EMAs 9/21/50)');
  }
  if (trend === 'BAIXA') {
    bearConfirmations.push('Tendência vendedora alinhada (EMAs 9/21/50)');
  }

  if (smc.structure === 'HH/HL' || smc.bosDirection === 'ALTA' || smc.chochDirection === 'ALTA') {
    bullConfirmations.push(
      `SMC Alta (${smc.structure}${smc.bosDirection === 'ALTA' ? ' · BOS Alta' : ''}${smc.chochDirection === 'ALTA' ? ' · CHoCH Alta' : ''})`,
    );
  }
  if (smc.structure === 'LH/LL' || smc.bosDirection === 'BAIXA' || smc.chochDirection === 'BAIXA') {
    bearConfirmations.push(
      `SMC Baixa (${smc.structure}${smc.bosDirection === 'BAIXA' ? ' · BOS Baixa' : ''}${smc.chochDirection === 'BAIXA' ? ' · CHoCH Baixa' : ''})`,
    );
  }

  if (smc.liquiditySweep === 'SSL_SWEEP') {
    bullConfirmations.push('Liquidity Sweep SSL (varrimento de liquidez inferior com rejeição)');
  }
  if (smc.liquiditySweep === 'BSL_SWEEP') {
    bearConfirmations.push('Liquidity Sweep BSL (varrimento de liquidez superior com rejeição)');
  }

  if (smc.nearBullOB || smc.nearBullFVG) {
    const parts: string[] = [];
    if (smc.nearBullOB) parts.push('Order Block Alta');
    if (smc.nearBullFVG) parts.push('Fair Value Gap Alta');
    bullConfirmations.push(`Mitigação institucional (${parts.join(' + ')})`);
  }
  if (smc.nearBearOB || smc.nearBearFVG) {
    const parts: string[] = [];
    if (smc.nearBearOB) parts.push('Order Block Baixa');
    if (smc.nearBearFVG) parts.push('Fair Value Gap Baixa');
    bearConfirmations.push(`Mitigação institucional (${parts.join(' + ')})`);
  }

  if (smc.premiumDiscountZone === 'DISCOUNT' && (smc.structure === 'HH/HL' || smc.chochDirection === 'ALTA' || wyckoff.bias === 'ALTA')) {
    bullConfirmations.push(`Preço em zona Discount (${smc.rangePositionPercent}% do range)`);
  }
  if (smc.premiumDiscountZone === 'PREMIUM' && (smc.structure === 'LH/LL' || smc.chochDirection === 'BAIXA' || wyckoff.bias === 'BAIXA')) {
    bearConfirmations.push(`Preço em zona Premium (${smc.rangePositionPercent}% do range)`);
  }

  if (wyckoff.bias === 'ALTA' && (wyckoff.event === 'SPRING' || wyckoff.event === 'SOS' || wyckoff.event === 'TEST')) {
    bullConfirmations.push(
      `Wyckoff ${wyckoff.phase === 'ACUMULACAO' ? 'Acumulação' : 'Markup'}: ${wyckoff.event}`,
    );
  }
  if (wyckoff.bias === 'BAIXA' && (wyckoff.event === 'UPTHRUST' || wyckoff.event === 'SOW' || wyckoff.event === 'TEST')) {
    bearConfirmations.push(
      `Wyckoff ${wyckoff.phase === 'DISTRIBUICAO' ? 'Distribuição' : 'Markdown'}: ${wyckoff.event}`,
    );
  }

  if (bullCloseConfirm && prevClosed.close <= latestClosed.close) {
    bullConfirmations.push('Fecho institucional comprador confirmado');
  }
  if (bearCloseConfirm && prevClosed.close >= latestClosed.close) {
    bearConfirmations.push('Fecho institucional vendedor confirmado');
  }

  if (
    strengthWeakness.decision === 'CALL' &&
    (strengthWeakness.breakoutClass === 'ROMPIMENTO CONFIRMADO' ||
      strengthWeakness.movementClass === 'CONTINUAÇÃO' ||
      strengthWeakness.movementClass === 'REVERSÃO')
  ) {
    bullConfirmations.push(
      `Força & Estrutura Real Alta (${strengthWeakness.movementClass} · ${strengthWeakness.candleStrength.classification})`,
    );
  }
  if (
    strengthWeakness.decision === 'PUT' &&
    (strengthWeakness.breakoutClass === 'ROMPIMENTO CONFIRMADO' ||
      strengthWeakness.movementClass === 'CONTINUAÇÃO' ||
      strengthWeakness.movementClass === 'REVERSÃO')
  ) {
    bearConfirmations.push(
      `Força & Estrutura Real Baixa (${strengthWeakness.movementClass} · ${strengthWeakness.candleStrength.classification})`,
    );
  }

  const bullScore = Math.min(
    100,
    bullConfirmations.length * 16 +
      (trend === 'ALTA' ? 12 : 0) +
      (smc.nearBullOB || smc.nearBullFVG ? 8 : 0) +
      (wyckoff.bias === 'ALTA' ? 8 : 0) +
      (volatilityState === 'IDEAL' ? 8 : 0),
  );
  const bearScore = Math.min(
    100,
    bearConfirmations.length * 16 +
      (trend === 'BAIXA' ? 12 : 0) +
      (smc.nearBearOB || smc.nearBearFVG ? 8 : 0) +
      (wyckoff.bias === 'BAIXA' ? 8 : 0) +
      (volatilityState === 'IDEAL' ? 8 : 0),
  );

  let candidateDirection: ForexDirection | 'AGUARDAR' = 'AGUARDAR';
  let activeConfirmations: string[] = [];

  const hasInstitutionalBullTrigger =
    smc.bosDirection === 'ALTA' ||
    smc.chochDirection === 'ALTA' ||
    smc.liquiditySweep === 'SSL_SWEEP' ||
    Boolean(smc.nearBullOB) ||
    Boolean(smc.nearBullFVG) ||
    wyckoff.bias === 'ALTA';

  const hasInstitutionalBearTrigger =
    smc.bosDirection === 'BAIXA' ||
    smc.chochDirection === 'BAIXA' ||
    smc.liquiditySweep === 'BSL_SWEEP' ||
    Boolean(smc.nearBearOB) ||
    Boolean(smc.nearBearFVG) ||
    wyckoff.bias === 'BAIXA';

  if (bullConfirmations.length >= 3 && hasInstitutionalBullTrigger && bullScore >= bearScore + 16) {
    candidateDirection = 'BUY';
    activeConfirmations = bullConfirmations;
  } else if (bearConfirmations.length >= 3 && hasInstitutionalBearTrigger && bearScore >= bullScore + 16) {
    candidateDirection = 'SELL';
    activeConfirmations = bearConfirmations;
  } else {
    rejectionReasons.push(
      'Sem confluência institucional SMC + Wyckoff suficiente (mínimo 3 confirmações direcionais convergentes).',
    );
  }

  if (smc.whipsawStructure) {
    rejectionReasons.push('Estrutura em whipsaw (quebra simultânea de topo e fundo recente).');
  }
  if (!dataFresh) {
    rejectionReasons.push('Dados de mercado desatualizados para abertura segura de posição CFD.');
  }
  if (volatilityState === 'BAIXA') {
    rejectionReasons.push('Volatilidade demasiado baixa (mercado sem deslocamento institucional).');
  } else if (volatilityState === 'EXTREMA') {
    rejectionReasons.push('Volatilidade extrema / anomalia detetada (proteção contra slippage).');
  }

  // Room-to-target check against opposing liquidity pool (BSL / SSL)
  const minAtrRoom = Math.max(atr14 * 1.1, currentPrice * 0.0002);
  if (
    candidateDirection === 'BUY' &&
    smc.bosDirection !== 'ALTA' &&
    wyckoff.event !== 'SOS' &&
    resistanceLevel > currentPrice &&
    resistanceLevel - currentPrice < minAtrRoom
  ) {
    rejectionReasons.push('Liquidez BSL / resistência imediata demasiado próxima para BUY com Risco/Retorno seguro.');
  }
  if (
    candidateDirection === 'SELL' &&
    smc.bosDirection !== 'BAIXA' &&
    wyckoff.event !== 'SOW' &&
    supportLevel < currentPrice &&
    currentPrice - supportLevel < minAtrRoom
  ) {
    rejectionReasons.push('Liquidez SSL / suporte imediato demasiado próximo para SELL com Risco/Retorno seguro.');
  }

  // Regras do Motor de Força, Fraqueza & Reversão aplicadas ao Forex CFD
  if (
    candidateDirection !== 'AGUARDAR' &&
    strengthWeakness.falseBreakoutDetected &&
    !(smc.liquiditySweep === 'SSL_SWEEP' && candidateDirection === 'BUY' && strengthWeakness.breakoutDirection === 'BAIXA') &&
    !(smc.liquiditySweep === 'BSL_SWEEP' && candidateDirection === 'SELL' && strengthWeakness.breakoutDirection === 'ALTA')
  ) {
    rejectionReasons.push(
      `[ROMPIMENTO] ${strengthWeakness.falseBreakoutReason || 'Falsa quebra estrutural detetada — entrada bloqueada.'}`,
    );
  }
  if (
    candidateDirection !== 'AGUARDAR' &&
    (strengthWeakness.windowState === 'AGUARDANDO_CONFIRMACAO' ||
      strengthWeakness.windowState === 'INVALIDADO')
  ) {
    rejectionReasons.push(`[CONFIRMAÇÃO] ${strengthWeakness.primaryReason}`);
  }
  if (
    candidateDirection === 'BUY' &&
    strengthWeakness.structure === 'TENDÊNCIA DE BAIXA' &&
    strengthWeakness.movementClass === 'CORREÇÃO' &&
    smc.chochDirection !== 'ALTA'
  ) {
    rejectionReasons.push(
      '[REJEIÇÃO] Movimento comprador classificado como correção em tendência de baixa sem confirmação estrutural de reversão.',
    );
  }
  if (
    candidateDirection === 'SELL' &&
    strengthWeakness.structure === 'TENDÊNCIA DE ALTA' &&
    strengthWeakness.movementClass === 'CORREÇÃO' &&
    smc.chochDirection !== 'BAIXA'
  ) {
    rejectionReasons.push(
      '[REJEIÇÃO] Movimento vendedor classificado como correção em tendência de alta sem confirmação estrutural de reversão.',
    );
  }

  const confirmedModules: string[] = [];
  const conflictingModules: string[] = [];

  if (candidateDirection === 'BUY') {
    if (trend === 'ALTA' || smc.structure === 'HH/HL') confirmedModules.push('Market Structure (Alta)');
    else if (trend === 'BAIXA') conflictingModules.push('Market Structure (Tendência de Baixa)');

    if (smc.bosDirection === 'ALTA' || smc.chochDirection === 'ALTA') confirmedModules.push('BOS / CHoCH (Quebra de Alta)');
    else if (smc.bosDirection === 'BAIXA') conflictingModules.push('BOS (Quebra de Baixa)');

    if (smc.nearBullOB) confirmedModules.push('Order Blocks (Mitigação OB Alta)');
    else if (smc.nearBearOB) conflictingModules.push('Order Blocks (Barreira OB Baixa)');

    if (smc.nearBullFVG) confirmedModules.push('Fair Value Gaps (FVG Alta)');
    if (smc.liquiditySweep === 'SSL_SWEEP') confirmedModules.push('Liquidity Sweep (SSL Sweep)');
    else if (smc.liquiditySweep === 'BSL_SWEEP') conflictingModules.push('Liquidity Sweep (BSL Sweep oposto)');

    if (wyckoff.bias === 'ALTA') confirmedModules.push('Wyckoff (Acumulação / Markup)');
    else if (wyckoff.bias === 'BAIXA') conflictingModules.push('Wyckoff (Distribuição)');

    if (strengthWeakness.decision === 'CALL') confirmedModules.push('Força, Fraqueza & Reversão (Força Compradora)');
    else if (strengthWeakness.decision === 'PUT') conflictingModules.push('Força, Fraqueza & Reversão (Força Vendedora)');

    if (trend === 'ALTA' && rsi14 > 45 && rsi14 < 72) confirmedModules.push('Indicadores Técnicos (Momentum Alta)');
    else if (rsi14 < 40) conflictingModules.push('Indicadores Técnicos (RSI Fraco)');

    if (smc.premiumDiscountZone === 'DISCOUNT') confirmedModules.push('SMC (Zona Discount)');
  } else if (candidateDirection === 'SELL') {
    if (trend === 'BAIXA' || smc.structure === 'LH/LL') confirmedModules.push('Market Structure (Baixa)');
    else if (trend === 'ALTA') conflictingModules.push('Market Structure (Tendência de Alta)');

    if (smc.bosDirection === 'BAIXA' || smc.chochDirection === 'BAIXA') confirmedModules.push('BOS / CHoCH (Quebra de Baixa)');
    else if (smc.bosDirection === 'ALTA') conflictingModules.push('BOS (Quebra de Alta)');

    if (smc.nearBearOB) confirmedModules.push('Order Blocks (Mitigação OB Baixa)');
    else if (smc.nearBullOB) conflictingModules.push('Order Blocks (Suporte OB Alta)');

    if (smc.nearBearFVG) confirmedModules.push('Fair Value Gaps (FVG Baixa)');
    if (smc.liquiditySweep === 'BSL_SWEEP') confirmedModules.push('Liquidity Sweep (BSL Sweep)');
    else if (smc.liquiditySweep === 'SSL_SWEEP') conflictingModules.push('Liquidity Sweep (SSL Sweep oposto)');

    if (wyckoff.bias === 'BAIXA') confirmedModules.push('Wyckoff (Distribuição / Markdown)');
    else if (wyckoff.bias === 'ALTA') conflictingModules.push('Wyckoff (Acumulação)');

    if (strengthWeakness.decision === 'PUT') confirmedModules.push('Força, Fraqueza & Reversão (Força Vendedora)');
    else if (strengthWeakness.decision === 'CALL') conflictingModules.push('Força, Fraqueza & Reversão (Força Compradora)');

    if (trend === 'BAIXA' && rsi14 < 55 && rsi14 > 28) confirmedModules.push('Indicadores Técnicos (Momentum Baixa)');
    else if (rsi14 > 60) conflictingModules.push('Indicadores Técnicos (RSI Comprado)');

    if (smc.premiumDiscountZone === 'PREMIUM') confirmedModules.push('SMC (Zona Premium)');
  }

  // Pontuação técnica REAL e DINÂMICA 0-100 para Forex CFD (11 famílias SMC & Wyckoff, ZERO teto fixo em 75)
  const freshIssueMessage = !dataFresh
    ? `Velas Forex CFD desatualizadas há ${Math.round(candleAgeSec)}s (limite ${Math.round(timeframeSeconds * 3)}s).`
    : null;

  const scoreEvaluation = computeForexTechnicalScore({
    closedCandlesCount: closedCandles.length,
    requiredCandlesCount: 30,
    dataFresh,
    freshIssueMessage,
    closedCandleTime: latestClosed.from,
    candidateDirection: dataFresh ? candidateDirection : 'AGUARDAR',
    trend,
    ema9: e9,
    ema21: e21,
    ema50: e50,
    rsi14,
    atr14,
    currentPrice,
    volatilityState,
    bullCloseConfirm,
    bearCloseConfirm,
    smc: {
      structure: smc.structure,
      bosDirection: smc.bosDirection,
      chochDirection: smc.chochDirection,
      liquiditySweep: smc.liquiditySweep,
      premiumDiscountZone: smc.premiumDiscountZone,
      rangePositionPercent: smc.rangePositionPercent,
      nearBullOB: Boolean(smc.nearBullOB),
      nearBearOB: Boolean(smc.nearBearOB),
      nearBullFVG: Boolean(smc.nearBullFVG),
      nearBearFVG: Boolean(smc.nearBearFVG),
      whipsawStructure: smc.whipsawStructure,
    },
    wyckoff: {
      phase: wyckoff.phase,
      phaseLabel: wyckoff.phaseLabel,
      event: wyckoff.event,
      eventLabel: wyckoff.eventLabel,
      bias: wyckoff.bias,
    },
    strengthWeakness,
    blockingReasons: rejectionReasons,
  });

  const technicalScore = scoreEvaluation.score ?? 0;
  const confidenceScore = technicalScore;

  if (confidenceScore < forexConfig.minConfidence && candidateDirection !== 'AGUARDAR') {
    rejectionReasons.push(
      `Confluência Forex (${confidenceScore}/100) abaixo do mínimo configurado (${forexConfig.minConfidence}/100).`,
    );
  }
  if (technicalScore <= 85 && candidateDirection !== 'AGUARDAR') {
    rejectionReasons.push(
      `Pontuação técnica Forex (${technicalScore}/100) inferior ou igual a 85 pontos — entrada não autorizada.`,
    );
  }

  const approved =
    dataFresh &&
    scoreEvaluation.entryAuthorized &&
    rejectionReasons.length === 0 &&
    technicalScore > 85 &&
    (candidateDirection === 'BUY' || candidateDirection === 'SELL');
  const finalDirection: ForexDirection | 'AGUARDAR' = approved ? candidateDirection : 'AGUARDAR';

  const evalConfirmedModules = scoreEvaluation.familyBreakdown
    .filter((f) => f.status === 'CONFIRMED')
    .map((f) => f.familyName);
  const evalConflictingModules = scoreEvaluation.familyBreakdown
    .filter((f) => f.status === 'CONFLICT')
    .map((f) => f.reason);

  const mergedConfirmedModules =
    confirmedModules.length > 0 ? confirmedModules : evalConfirmedModules;
  const mergedConflictingModules =
    conflictingModules.length > 0 ? conflictingModules : evalConflictingModules;

  let autoEntryStatus: ConfluenceAutoEntryState = 'A ANALISAR';
  let entryBlockReason: string | null = null;
  if (!dataFresh) {
    autoEntryStatus = 'ENTRADA BLOQUEADA';
    entryBlockReason = freshIssueMessage || 'Dados Forex CFD desatualizados.';
  } else if (smc.whipsawStructure || strengthWeakness.falseBreakoutDetected) {
    autoEntryStatus = 'ENTRADA BLOQUEADA';
    entryBlockReason = rejectionReasons[0] || 'Manipulação / whipsaw detetada.';
  } else if (technicalScore <= 85) {
    autoEntryStatus = 'A ANALISAR';
    entryBlockReason = `Pontuação técnica (${technicalScore}/100) inferior ou igual a 85 pontos — entrada não autorizada.`;
  } else if (rejectionReasons.length > 0) {
    autoEntryStatus = 'ENTRADA BLOQUEADA';
    entryBlockReason = rejectionReasons[0];
  } else if (finalDirection === 'BUY' || finalDirection === 'SELL') {
    autoEntryStatus = 'SINAL APROVADO';
  }

  // Automatic SL & TP calculation anchored on SMC/Wyckoff structural bounds
  const slMultiplier = Math.max(0.8, Math.min(4, forexConfig.stopLossAtrMultiplier || 1.5));
  const rrRatio = Math.max(1.2, Math.min(5, forexConfig.takeProfitRiskReward || 2.0));
  const baseSlDistance = Math.max(atr14 * slMultiplier, currentPrice * 0.0005);

  let suggestedStopLoss: number | null = null;
  let suggestedTakeProfit: number | null = null;

  if (candidateDirection === 'BUY') {
    const obLow = smc.nearBullOB?.low ?? supportLevel;
    const structLow = Math.min(latestClosed.min, obLow);
    const structDist = currentPrice - structLow;
    const slDist =
      structDist > atr14 * 0.8 && structDist < atr14 * 2.8 ? structDist + atr14 * 0.25 : baseSlDistance;
    suggestedStopLoss = roundPrice(currentPrice - slDist, currentPrice);
    suggestedTakeProfit = roundPrice(currentPrice + slDist * rrRatio, currentPrice);
  } else if (candidateDirection === 'SELL') {
    const obHigh = smc.nearBearOB?.high ?? resistanceLevel;
    const structHigh = Math.max(latestClosed.max, obHigh);
    const structDist = structHigh - currentPrice;
    const slDist =
      structDist > atr14 * 0.8 && structDist < atr14 * 2.8 ? structDist + atr14 * 0.25 : baseSlDistance;
    suggestedStopLoss = roundPrice(currentPrice + slDist, currentPrice);
    suggestedTakeProfit = roundPrice(currentPrice - slDist * rrRatio, currentPrice);
  }

  const internalModulesUsed = [
    'Smart Money Concepts (SMC)',
    `Wyckoff (${wyckoff.phase === 'ACUMULACAO' ? 'Acumulação' : wyckoff.phase === 'DISTRIBUICAO' ? 'Distribuição' : wyckoff.phase === 'TENDENCIA_MARKUP' ? 'Markup' : wyckoff.phase === 'TENDENCIA_MARKDOWN' ? 'Markdown' : 'Ciclo'})`,
    ...(smc.bosDirection !== 'NENHUM' || smc.chochDirection !== 'NENHUM' ? ['BOS & CHoCH'] : []),
    ...(smc.liquiditySweep !== 'NENHUM' || wyckoff.event === 'SPRING' || wyckoff.event === 'UPTHRUST'
      ? ['Liquidity Sweep']
      : []),
    ...(smc.orderBlocks.length > 0 ? [`Order Blocks (${smc.orderBlocks.length})`] : []),
    ...(smc.fairValueGaps.length > 0 ? [`Fair Value Gaps (${smc.fairValueGaps.length})`] : []),
    'Força, Fraqueza & Reversão',
    'Tendência & Liquidez',
  ];

  const liquidityZoneSummary =
    smc.liquiditySweep !== 'NENHUM'
      ? `Sweep ${smc.liquiditySweep} · BSL ${resistanceLevel} / SSL ${supportLevel} · ${smc.premiumDiscountZone}`
      : `BSL ${resistanceLevel} / SSL ${supportLevel} · ${smc.premiumDiscountZone}`;

  const summary = approved
    ? `${finalDirection} em ${asset}: ${activeConfirmations.slice(0, 3).join(' · ')}.`
    : rejectionReasons[0] || 'A aguardar convergência SMC & Wyckoff para entrada Forex CFD.';

  return {
    asset,
    timeframeSeconds,
    timestamp: nowMs,
    dataFresh,
    currentPrice: roundPrice(currentPrice, currentPrice),
    trend,
    structure: smc.structure,
    supportLevel,
    resistanceLevel,
    breakoutState,
    retestDetected,
    bosDirection: smc.bosDirection,
    chochDirection: smc.chochDirection,
    liquiditySweep: smc.liquiditySweep,
    premiumDiscountZone: smc.premiumDiscountZone,
    wyckoffPhase: wyckoff.phase,
    wyckoffPhaseLabel: wyckoff.phaseLabel,
    wyckoffEvent: wyckoff.event,
    wyckoffEventLabel: wyckoff.eventLabel,
    activeOrderBlocksCount: smc.orderBlocks.length,
    activeFvgCount: smc.fairValueGaps.length,
    orderBlocks: smc.orderBlocks,
    fairValueGaps: smc.fairValueGaps,
    liquidityPools: smc.liquidityPools,
    liquidityZoneSummary,
    volatilityState,
    atr14,
    direction: finalDirection,
    confidenceScore,
    technicalScore,
    scoreEvaluation,
    empiricalStats: resolvedEmpiricalStats,
    autoEntryStatus,
    confirmedModules: mergedConfirmedModules,
    conflictingModules: mergedConflictingModules,
    entryBlockReason,
    suggestedStopLoss,
    suggestedTakeProfit,
    riskRewardRatio: approved ? rrRatio : null,
    internalModulesUsed,
    confirmations: activeConfirmations,
    rejectionReasons,
    summary,
    strengthWeakness,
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
