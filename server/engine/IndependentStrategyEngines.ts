import type {
  Candle,
  ConcreteStrategyId,
  IndependentStrategyAnalysis,
  IndicatorSnapshot,
} from '../../shared/types.ts';
import { analyzePriceAction } from './PriceAction.ts';
import { evaluateMhiStrategy } from './MhiStrategy.ts';
import { evaluateCommandCandleModule } from './CommandCandle.ts';
import { analyzeThirdCandleLotConnection } from './ThirdCandleLotEngine.ts';
import { analyzeChartContextWickTrap } from './ChartContextWickTrapEngine.ts';
import { analyzeLotForceDefenseSpace } from './LotForceDefenseSpaceEngine.ts';
import { evaluateIndependentModuleVotes, evaluateInternalBinaryValidation } from './AntiLossFlowEngine.ts';
import { evaluateLogicaDoPreco } from './ConfluenceDecision.ts';

export interface IndependentStrategyContext {
  candles: Candle[];
  asset: string;
  timeframeSeconds: number;
  durationMinutes: number;
  indicators: IndicatorSnapshot;
  serverTimestampSec?: number;
}

function clampScore(val: number): number {
  return Math.max(0, Math.min(100, Math.round(val)));
}

/**
 * Helper to compute wick & body metrics of a candle
 */
function getCandleMetrics(c: Candle) {
  const range = Math.max(1e-9, c.max - c.min);
  const body = Math.abs(c.close - c.open);
  const upperWick = Math.max(0, c.max - Math.max(c.open, c.close));
  const lowerWick = Math.max(0, Math.min(c.open, c.close) - c.min);
  const isGreen = c.close > c.open;
  const isRed = c.close < c.open;
  return {
    range,
    body,
    upperWick,
    lowerWick,
    bodyRatio: body / range,
    upperWickRatio: upperWick / range,
    lowerWickRatio: lowerWick / range,
    isGreen,
    isRed,
    isDoji: body / range < 0.1,
  };
}

function runPaHelper(ctx: IndependentStrategyContext) {
  const { candles, asset, timeframeSeconds, durationMinutes, indicators, serverTimestampSec } = ctx;
  return analyzePriceAction({
    asset,
    candles,
    atr: indicators.atr14,
    timeframeSeconds,
    durationMinutes,
    auxEma9: indicators.ema9,
    auxEma21: indicators.ema21,
    auxRsi14: indicators.rsi14,
    auxMacdHist: indicators.macdHistogram,
    volatilityState: indicators.volatilityState,
    dataFresh: true,
    minConfidence: 85,
    serverTimestampSec,
  });
}

// ============================================================================
// 1. PRICE ACTION (Support, Resistance, Reversals, Chart Formations)
// ============================================================================
export function evaluatePriceActionEngine(ctx: IndependentStrategyContext): IndependentStrategyAnalysis {
  const { candles, asset, timeframeSeconds, durationMinutes } = ctx;
  const last = candles[candles.length - 1];
  const paRes = runPaHelper(ctx);
  const pa = paRes.priceAction;

  const direction = paRes.direction === 'AGUARDAR' ? 'HOLD' : paRes.direction;
  // Calculate dynamic score purely based on Price Action criteria (0 - 100)
  const checksPassed = pa.decisionChecks.filter((c) => c.passed).length;
  const baseScore = Math.round((checksPassed / Math.max(1, pa.decisionChecks.length)) * 75);
  const patternBonus = pa.candleReading && pa.candleReading.name !== 'Nenhum' ? 12 : 0;
  const trendBonus = pa.marketState.includes('TENDÊNCIA') ? 10 : 5;
  const score = clampScore(baseScore + patternBonus + trendBonus);
  const authorized = score > 85 && direction !== 'HOLD';

  return {
    strategyId: 'PRICE_ACTION',
    strategyName: 'Price Action',
    asset,
    timeframeSeconds,
    durationMinutes,
    direction,
    score,
    authorized,
    rejectionReason: authorized ? undefined : pa.explanation.decisionSummary || 'Pontuação Price Action insuficiente (<= 85) ou sem padrão validado.',
    rationale: pa.explanation.decisionSummary,
    details: { pattern: pa.candleReading?.name, checksPassed, totalChecks: pa.decisionChecks.length },
    timestamp: Date.now(),
    closedCandleTime: last.from,
  };
}

// ============================================================================
// 2. MHI — MÉTODO DA HORA DE INÍCIO (Minority in 3-candle blocks M1/M5)
// ============================================================================
export function evaluateMhiEngine(ctx: IndependentStrategyContext): IndependentStrategyAnalysis {
  const { candles, asset, timeframeSeconds, durationMinutes, serverTimestampSec } = ctx;
  const last = candles[candles.length - 1];
  const mhi = evaluateMhiStrategy({
    closedCandles: candles,
    timeframeSeconds,
    durationMinutes,
    serverTimestampSec,
    dataFresh: true,
  });

  const direction: 'CALL' | 'PUT' | 'HOLD' =
    mhi.valid && (mhi.direction === 'CALL' || mhi.direction === 'PUT')
      ? mhi.direction
      : 'HOLD';
  const score = clampScore(mhi.confidenceScore);
  const authorized = score > 85 && direction !== 'HOLD';

  return {
    strategyId: 'MHI',
    strategyName: 'MHI — Método da Hora de Início',
    asset,
    timeframeSeconds,
    durationMinutes,
    direction,
    score,
    authorized,
    rejectionReason: authorized
      ? undefined
      : `MHI inválido ou pontuação insuficiente (${score}/100): ${mhi.validationResult}`,
    rationale: mhi.valid
      ? `${mhi.quadrantLabel ?? mhi.cycleLabel} · Sequência ${mhi.sequenceLabel} (${mhi.alternationLabel}) · Direção ${mhi.direction}`
      : `${mhi.quadrantLabel ?? mhi.cycleLabel} · ${mhi.reason}`,
    details: {
      cycleStartSec: mhi.concludedQuadrantStartSec ?? mhi.cycleStartSec,
      quadrantLabel: mhi.quadrantLabel,
      alternationType: mhi.alternationType,
      sequenceTag: mhi.sequenceTag,
      greenCount: mhi.greenCount,
      redCount: mhi.redCount,
      neutralCount: mhi.neutralCount,
      minorityColor: mhi.minorityColor,
      referenceCandles: mhi.referenceCandles,
    },
    timestamp: Date.now(),
    closedCandleTime: last.from,
  };
}

// ============================================================================
// 3. PRIMEIRO REGISTO (Breakout of first wave extreme with body)
// ============================================================================
export function evaluateFirstRecordEngine(ctx: IndependentStrategyContext): IndependentStrategyAnalysis {
  const { candles, asset, timeframeSeconds, durationMinutes, indicators, serverTimestampSec } = ctx;
  const last = candles[candles.length - 1];
  const paRes = runPaHelper(ctx);
  const logica = evaluateLogicaDoPreco({
    candles,
    atr: indicators.atr14 || 0.001,
    timeframeSeconds,
    durationMinutes,
    marketState: paRes.priceAction.marketState,
    dataFresh: true,
    volatilityState: indicators.volatilityState,
    minConfidence: 85,
    serverTimestampSec,
  });
  const fr = logica.firstRecord;

  const direction = fr.decision === 'AGUARDAR' ? 'HOLD' : fr.decision;
  let score = 40;
  if (fr.decision !== 'AGUARDAR') {
    score = 72;
    if (fr.activeRecord?.confirmed) score += 10;
    if (fr.returnAnalysis.defenseDetected) score += 6;
    if (!fr.returnAnalysis.brokenRegion) score += 4;
  }
  score = clampScore(score);
  const authorized = score > 85 && direction !== 'HOLD';

  return {
    strategyId: 'PRIMEIRO_REGISTO',
    strategyName: 'Primeiro Registo',
    asset,
    timeframeSeconds,
    durationMinutes,
    direction,
    score,
    authorized,
    rejectionReason: authorized ? undefined : `Primeiro Registo sem confirmação válida (${score}/100): ${fr.statusLabel}`,
    rationale: `Primeiro Registo: ${fr.statusLabel} · Nível: ${fr.activeRecord?.openPrice?.toFixed(5) ?? 'N/A'} · ${fr.decisionLabel}`,
    details: { level: fr.activeRecord?.openPrice ?? null, side: fr.activeRecord?.direction ?? null, confirmed: fr.activeRecord?.confirmed ?? false },
    timestamp: Date.now(),
    closedCandleTime: last.from,
  };
}

// ============================================================================
// 4. DUPLA POSIÇÃO (Consecutive paired candles reaction)
// ============================================================================
export function evaluateDoublePositionEngine(ctx: IndependentStrategyContext): IndependentStrategyAnalysis {
  const { candles, asset, timeframeSeconds, durationMinutes, indicators, serverTimestampSec } = ctx;
  const last = candles[candles.length - 1];
  const paRes = runPaHelper(ctx);
  const logica = evaluateLogicaDoPreco({
    candles,
    atr: indicators.atr14 || 0.001,
    timeframeSeconds,
    durationMinutes,
    marketState: paRes.priceAction.marketState,
    dataFresh: true,
    volatilityState: indicators.volatilityState,
    minConfidence: 85,
    serverTimestampSec,
  });
  const dp = logica.doublePositionDetail;

  const direction = dp.decision === 'AGUARDAR' ? 'HOLD' : dp.decision;
  let score = 45;
  if (dp.identified && dp.decision !== 'AGUARDAR') {
    score = 74;
    if (dp.state === 'CONFIRMADO') score += 8;
    if (dp.nextCandleReading.includes('Rejeição') || dp.nextCandleReading.includes('Defesa') || dp.brokeDefense !== 'NENHUM') score += 8;
  }
  score = clampScore(score);
  const authorized = score > 85 && direction !== 'HOLD';

  return {
    strategyId: 'DUPLA_POSICAO',
    strategyName: 'Dupla Posição',
    asset,
    timeframeSeconds,
    durationMinutes,
    direction,
    score,
    authorized,
    rejectionReason: authorized ? undefined : `Dupla Posição não ativada ou pontuação insuficiente (${score}/100).`,
    rationale: `Dupla Posição: ${dp.type} · ${dp.nextCandleReading}`,
    details: { identified: dp.identified, type: dp.type, reading: dp.nextCandleReading },
    timestamp: Date.now(),
    closedCandleTime: last.from,
  };
}

// ============================================================================
// 5. VELA DE COMANDO (Command Candle Models A, B, C)
// ============================================================================
export function evaluateCommandCandleStrategy(ctx: IndependentStrategyContext): IndependentStrategyAnalysis {
  const { candles, asset, timeframeSeconds, durationMinutes, indicators } = ctx;
  const last = candles[candles.length - 1];
  const paRes = runPaHelper(ctx);
  const cmd = evaluateCommandCandleModule({
    candles,
    atr: indicators.atr14 || 0.001,
    timeframeSeconds,
    durationMinutes,
    volatilityState: indicators.volatilityState,
    dataFresh: true,
    priceAction: paRes.priceAction,
  });

  const direction = cmd.decision === 'AGUARDAR' ? 'HOLD' : cmd.decision;
  let score = 50;
  if (cmd.decision !== 'AGUARDAR') {
    score = 70;
    if (cmd.metrics.bodyPercent >= 75) score += 10;
    if (cmd.metrics.bodyVsLookbackRatio >= 1.2) score += 8;
    if (cmd.operationModelLabel.includes('Modelo A') || cmd.operationModelLabel.includes('Modelo B')) score += 5;
  }
  score = clampScore(score);
  const authorized = score > 85 && direction !== 'HOLD';

  return {
    strategyId: 'VELA_DE_COMANDO',
    strategyName: 'Vela de Comando',
    asset,
    timeframeSeconds,
    durationMinutes,
    direction,
    score,
    authorized,
    rejectionReason: authorized ? undefined : `Vela de Comando sem rompimento/defesa validada (${score}/100): ${cmd.metrics.strengthLabel}`,
    rationale: `Vela de Comando: ${cmd.operationModelLabel} · Força: ${cmd.metrics.strengthLabel} (Corpo: ${cmd.metrics.bodyPercent}%, Expansão: ${cmd.metrics.bodyVsLookbackRatio.toFixed(1)}x)`,
    details: { model: cmd.operationModelLabel, bodyPercent: cmd.metrics.bodyPercent, bodyRatio: cmd.metrics.bodyVsLookbackRatio },
    timestamp: Date.now(),
    closedCandleTime: last.from,
  };
}

// ============================================================================
// 6. FINAL DE TAXA (End of quote exhaustion & round level rejection)
// ============================================================================
export function evaluateFinalRateStrategy(ctx: IndependentStrategyContext): IndependentStrategyAnalysis {
  const { candles, asset, timeframeSeconds, durationMinutes, indicators } = ctx;
  const last = candles[candles.length - 1];
  const atr = Math.max(indicators.atr14 || 0.001, 1e-6);

  if (candles.length < 5) {
    return {
      strategyId: 'FINAL_DE_TAXA',
      strategyName: 'Final de Taxa',
      asset,
      timeframeSeconds,
      durationMinutes,
      direction: 'HOLD',
      score: 30,
      authorized: false,
      rejectionReason: 'Velas insuficientes para análise de Final de Taxa.',
      rationale: 'Aguardando histórico mínimo.',
      timestamp: Date.now(),
      closedCandleTime: last.from,
    };
  }

  const prev = candles[candles.length - 2];
  const mCur = getCandleMetrics(last);
  const mPrev = getCandleMetrics(prev);

  // Final de Taxa definition: candle with zero wick on closing extreme (flat end) at key level
  let direction: 'CALL' | 'PUT' | 'HOLD' = 'HOLD';
  let score = 40;

  // Bullish exhaustion into round number / flat top (Put setup)
  if (mPrev.isGreen && mPrev.upperWickRatio <= 0.03 && mPrev.bodyRatio >= 0.7 && (mCur.isRed || mCur.upperWickRatio >= 0.3)) {
    direction = 'PUT';
    score = 75;
    if (mCur.isRed) score += 12;
    if (mCur.upperWick >= atr * 0.3) score += 6;
  }
  // Bearish exhaustion into flat bottom (Call setup)
  else if (mPrev.isRed && mPrev.lowerWickRatio <= 0.03 && mPrev.bodyRatio >= 0.7 && (mCur.isGreen || mCur.lowerWickRatio >= 0.3)) {
    direction = 'CALL';
    score = 75;
    if (mCur.isGreen) score += 12;
    if (mCur.lowerWick >= atr * 0.3) score += 6;
  }

  score = clampScore(score);
  const authorized = score > 85 && direction !== 'HOLD';

  return {
    strategyId: 'FINAL_DE_TAXA',
    strategyName: 'Final de Taxa',
    asset,
    timeframeSeconds,
    durationMinutes,
    direction,
    score,
    authorized,
    rejectionReason: authorized ? undefined : `Sem configuração de Final de Taxa com rejeição confirmada (${score}/100).`,
    rationale: `Final de Taxa: ${direction !== 'HOLD' ? `Exaustão com rejeição confirmada para ${direction}` : 'Sem exaustão de taxa ativa.'}`,
    details: { prevWickRatio: mPrev.isGreen ? mPrev.upperWickRatio : mPrev.lowerWickRatio, curDir: mCur.isGreen ? 'VERDE' : 'VERMELHA' },
    timestamp: Date.now(),
    closedCandleTime: last.from,
  };
}

// ============================================================================
// 7. ANTI LOSS FLOW (Institutional order flow & retail micro-absorption)
// ============================================================================
export function evaluateAntiLossFlowStrategy(ctx: IndependentStrategyContext): IndependentStrategyAnalysis {
  const { candles, asset, timeframeSeconds, durationMinutes, indicators, serverTimestampSec } = ctx;
  const last = candles[candles.length - 1];
  const paRes = runPaHelper(ctx);
  const logica = evaluateLogicaDoPreco({
    candles,
    atr: indicators.atr14 || 0.001,
    timeframeSeconds,
    durationMinutes,
    marketState: paRes.priceAction.marketState,
    dataFresh: true,
    volatilityState: indicators.volatilityState,
    minConfidence: 85,
    serverTimestampSec,
  });

  // Evaluate direct flow & institutional absorption directly from closed candles and Anti Loss Flow engine
  const flowCandles = candles.slice(-6);
  let bullFlow = 0;
  let bearFlow = 0;
  for (const fc of flowCandles) {
    if (fc.close > fc.open) bullFlow += fc.close - fc.open;
    else bearFlow += fc.open - fc.close;
  }
  const flowCandidate: 'CALL' | 'PUT' | 'AGUARDAR' =
    bullFlow > bearFlow * 1.25 ? 'CALL' : bearFlow > bullFlow * 1.25 ? 'PUT' : 'AGUARDAR';

  const antiFlow = evaluateInternalBinaryValidation({
    asset,
    closedCandles: candles,
    timeframeSeconds,
    durationMinutes,
    minConfidence: 85,
    dataFresh: true,
    serverTimestampSec,
    proposedDirection: flowCandidate,
    confidenceScore: flowCandidate === 'AGUARDAR' ? 45 : 88,
    indicators,
    priceAction: paRes.priceAction,
    logicaDoPreco: logica,
  });

  const direction = antiFlow.approved && antiFlow.decision !== 'HOLD' ? antiFlow.decision : 'HOLD';

  let score = 45;
  if (antiFlow.manipulationDetected) {
    score = 25;
  } else if (antiFlow.flow !== 'NEUTRO') {
    score = Math.round(55 + antiFlow.flowStrength * 0.32 + (antiFlow.approved ? 12 : 0));
  }
  score = clampScore(score);
  const authorized = score > 85 && direction !== 'HOLD';

  return {
    strategyId: 'ANTI_LOSS_FLOW',
    strategyName: 'Anti Loss Flow',
    asset,
    timeframeSeconds,
    durationMinutes,
    direction,
    score,
    authorized,
    rejectionReason: authorized ? undefined : antiFlow.reason || `Fluxo institucional neutro ou contra-manipulação (${score}/100).`,
    rationale: antiFlow.reason || `Fluxo ${antiFlow.flow} (${antiFlow.flowStrength}%)`,
    details: { flow: antiFlow.flow, flowStrength: antiFlow.flowStrength, manipulationDetected: antiFlow.manipulationDetected },
    timestamp: Date.now(),
    closedCandleTime: last.from,
  };
}

// ============================================================================
// 8. CONTINUAÇÃO NA TERCEIRA VELA (3rd Candle Continuation)
// ============================================================================
export function evaluateThirdCandleStrategy(ctx: IndependentStrategyContext): IndependentStrategyAnalysis {
  const { candles, asset, timeframeSeconds, durationMinutes, indicators, serverTimestampSec } = ctx;
  const last = candles[candles.length - 1];
  const tc = analyzeThirdCandleLotConnection(candles, indicators.atr14 || 0.001, serverTimestampSec ?? last.from);

  const isBuy = last.close >= last.open;
  const direction: 'CALL' | 'PUT' | 'HOLD' = tc.authorized ? (isBuy ? 'CALL' : 'PUT') : 'HOLD';
  const rawScore = tc.authorized ? 74 + tc.scoreContribution : 40 + tc.scoreContribution;
  const score = clampScore(rawScore);
  const authorized = score > 85 && direction !== 'HOLD' && tc.authorized;

  return {
    strategyId: 'TERCEIRA_VELA',
    strategyName: 'Continuação na Terceira Vela',
    asset,
    timeframeSeconds,
    durationMinutes,
    direction,
    score,
    authorized,
    rejectionReason: authorized ? undefined : `Configuração de 3ª Vela incompleta ou rejeitada (${score}/100): ${tc.state}`,
    rationale: `Continuação 3ª Vela: ${tc.state} · ${tc.reason} (${score}/100)`,
    details: { state: tc.state, lotZone: tc.lotZoneDescription, firstRecordTime: tc.firstRecordCandleTime },
    timestamp: Date.now(),
    closedCandleTime: last.from,
  };
}

// ============================================================================
// 9. CONEXÃO DE LOTES (Pullback & connection into buyer/seller lot)
// ============================================================================
export function evaluateLotConnectionStrategy(ctx: IndependentStrategyContext): IndependentStrategyAnalysis {
  const { candles, asset, timeframeSeconds, durationMinutes, indicators, serverTimestampSec } = ctx;
  const last = candles[candles.length - 1];
  const lotRes = analyzeLotForceDefenseSpace({
    candles,
    atr: indicators.atr14 || 0.001,
    serverTimestampSec,
  });

  const direction = lotRes.lotConnectionConfirmed && lotRes.decision !== 'HOLD' ? lotRes.decision : 'HOLD';
  let score = 45;
  if (lotRes.lotConnectionConfirmed && lotRes.decision !== 'HOLD') {
    score = 75;
    if (lotRes.freeSpace === 'ESPAÇO AMPLO') score += 12;
    if (lotRes.activeLot && lotRes.activeLot.status === 'VALIDO') score += 5;
  }
  score = clampScore(score);
  const authorized = score > 85 && direction !== 'HOLD';

  return {
    strategyId: 'CONEXAO_LOTES',
    strategyName: 'Conexão de Lotes',
    asset,
    timeframeSeconds,
    durationMinutes,
    direction,
    score,
    authorized,
    rejectionReason: authorized ? undefined : `Sem conexão de lote confirmada com rejeição ativa (${score}/100): ${lotRes.state}`,
    rationale: `Conexão de Lotes: ${lotRes.activeLot?.originRegion ?? 'Sem lote ativo'} · Confirmado: ${lotRes.lotConnectionConfirmed ? 'SIM' : 'NÃO'}`,
    details: { activeLot: lotRes.activeLot, confirmed: lotRes.lotConnectionConfirmed },
    timestamp: Date.now(),
    closedCandleTime: last.from,
  };
}

// ============================================================================
// 10. CONTEXTO GERAL DO GRÁFICO (Chart Structure, Swing Highs/Lows)
// ============================================================================
export function evaluateChartContextStrategy(ctx: IndependentStrategyContext): IndependentStrategyAnalysis {
  const { candles, asset, timeframeSeconds, durationMinutes, indicators, serverTimestampSec } = ctx;
  const last = candles[candles.length - 1];
  const cc = analyzeChartContextWickTrap({
    candles,
    atr: indicators.atr14 || 0.001,
    serverTimestampSec,
  });

  const direction = cc.authorized && cc.decision !== 'HOLD' ? cc.decision : 'HOLD';
  let score = 45;
  if (cc.authorized && cc.decision !== 'HOLD') {
    score = 76 + cc.scoreContribution;
    if (cc.dominantForce !== 'INDEFINICAO') score += 6;
    if (cc.marketStructure !== 'LATERALIZACAO') score += 4;
  }
  score = clampScore(score);
  const authorized = score > 85 && direction !== 'HOLD';

  return {
    strategyId: 'CONTEXTO_GRAFICO',
    strategyName: 'Contexto Geral do Gráfico',
    asset,
    timeframeSeconds,
    durationMinutes,
    direction,
    score,
    authorized,
    rejectionReason: authorized ? undefined : `Estrutura de contexto indefinida ou consolidação (${score}/100): ${cc.marketStructure}`,
    rationale: `Contexto do Gráfico: ${cc.marketStructure} · Força Dominante: ${cc.dominantForce}`,
    details: { marketStructure: cc.marketStructure, dominantForce: cc.dominantForce, state: cc.state },
    timestamp: Date.now(),
    closedCandleTime: last.from,
  };
}

// ============================================================================
// 11. TRAVAMENTO DE PAVIO (Precise Wick Locks)
// ============================================================================
export function evaluateWickTrapStrategy(ctx: IndependentStrategyContext): IndependentStrategyAnalysis {
  const { candles, asset, timeframeSeconds, durationMinutes, indicators, serverTimestampSec } = ctx;
  const last = candles[candles.length - 1];
  const cc = analyzeChartContextWickTrap({
    candles,
    atr: indicators.atr14 || 0.001,
    serverTimestampSec,
  });

  let direction: 'CALL' | 'PUT' | 'HOLD' = 'HOLD';
  let score = 40;

  if (cc.wickTrap === 'SUPERIOR') {
    direction = 'PUT';
    score = 86;
  } else if (cc.wickTrap === 'INFERIOR') {
    direction = 'CALL';
    score = 86;
  }

  score = clampScore(score);
  const authorized = score > 85 && direction !== 'HOLD';

  return {
    strategyId: 'TRAVAMENTO_PAVIO',
    strategyName: 'Travamento de Pavio',
    asset,
    timeframeSeconds,
    durationMinutes,
    direction,
    score,
    authorized,
    rejectionReason: authorized ? undefined : `Sem travamento de pavio preciso nos níveis de referência (${score}/100).`,
    rationale: `Travamento de Pavio: ${cc.wickTrap !== 'NENHUM' ? `Travamento ${cc.wickTrap} com rejeição` : 'Sem travamento ativo.'}`,
    details: { wickTrap: cc.wickTrap, state: cc.state },
    timestamp: Date.now(),
    closedCandleTime: last.from,
  };
}

// ============================================================================
// 12. VELAS DE FORÇA (Power candles & defense levels)
// ============================================================================
export function evaluateStrengthCandlesStrategy(ctx: IndependentStrategyContext): IndependentStrategyAnalysis {
  const { candles, asset, timeframeSeconds, durationMinutes, indicators, serverTimestampSec } = ctx;
  const last = candles[candles.length - 1];
  const lotRes = analyzeLotForceDefenseSpace({
    candles,
    atr: indicators.atr14 || 0.001,
    serverTimestampSec,
  });

  const str = lotRes.strengthRegion;
  let direction: 'CALL' | 'PUT' | 'HOLD' = 'HOLD';
  let score = 45;

  if (str && (str.status === 'VALIDA' || str.status === 'TESTADA')) {
    direction = str.direction === 'ALTA' ? 'CALL' : 'PUT';
    score = 75;
    if (str.bodyRatio >= 0.75) score += 10;
    if (lotRes.freeSpace === 'ESPAÇO AMPLO') score += 5;
  }

  score = clampScore(score);
  const authorized = score > 85 && direction !== 'HOLD';

  return {
    strategyId: 'VELAS_DE_FORCA',
    strategyName: 'Velas de Força',
    asset,
    timeframeSeconds,
    durationMinutes,
    direction,
    score,
    authorized,
    rejectionReason: authorized ? undefined : `Sem vela de força institucional defendida ativa (${score}/100).`,
    rationale: str ? `Vela de Força: ${str.direction} · Status: ${str.status} (Corpo: ${(str.bodyRatio * 100).toFixed(0)}%)` : 'Sem vela de força ativa.',
    details: { strengthRegion: str },
    timestamp: Date.now(),
    closedCandleTime: last.from,
  };
}

// ============================================================================
// 13. REGIÕES DE DEFESA (Key horizontal defense zones & bounce setups)
// ============================================================================
export function evaluateDefenseRegionsStrategy(ctx: IndependentStrategyContext): IndependentStrategyAnalysis {
  const { candles, asset, timeframeSeconds, durationMinutes, indicators, serverTimestampSec } = ctx;
  const last = candles[candles.length - 1];
  const lotRes = analyzeLotForceDefenseSpace({
    candles,
    atr: indicators.atr14 || 0.001,
    serverTimestampSec,
  });

  const nextDef = lotRes.nextDefense;
  let direction: 'CALL' | 'PUT' | 'HOLD' = 'HOLD';
  let score = 40;

  // If price bounced cleanly off a validated defense
  if (lotRes.activeLot && lotRes.activeLot.rejectionsObserved >= 1) {
    direction = lotRes.activeLot.direction === 'COMPRA' ? 'CALL' : 'PUT';
    score = 75;
    if (lotRes.activeLot.status === 'VALIDO') score += 10;
    if (lotRes.freeSpaceAtr >= 1.2) score += 5;
  }

  score = clampScore(score);
  const authorized = score > 85 && direction !== 'HOLD';

  return {
    strategyId: 'REGIOES_DEFESA',
    strategyName: 'Regiões de Defesa',
    asset,
    timeframeSeconds,
    durationMinutes,
    direction,
    score,
    authorized,
    rejectionReason: authorized ? undefined : `Região de defesa sem rejeição confirmada (${score}/100).`,
    rationale: `Região de Defesa: ${lotRes.activeLot?.originRegion ?? 'Sem defesa ativa'} · Próxima: ${nextDef?.side ?? 'Aberta'} (${lotRes.freeSpaceAtr} ATR)`,
    details: { nextDefense: nextDef, activeLot: lotRes.activeLot },
    timestamp: Date.now(),
    closedCandleTime: last.from,
  };
}

// ============================================================================
// 14. ESPAÇO LIVRE (Free Space run before nearest obstacle)
// ============================================================================
export function evaluateFreeSpaceStrategy(ctx: IndependentStrategyContext): IndependentStrategyAnalysis {
  const { candles, asset, timeframeSeconds, durationMinutes, indicators, serverTimestampSec } = ctx;
  const last = candles[candles.length - 1];
  const lotRes = analyzeLotForceDefenseSpace({
    candles,
    atr: indicators.atr14 || 0.001,
    serverTimestampSec,
  });

  const mCur = getCandleMetrics(last);
  const direction = mCur.isGreen ? 'CALL' : mCur.isRed ? 'PUT' : 'HOLD';
  let score = 30;

  if (lotRes.freeSpace === 'ESPAÇO AMPLO' && lotRes.freeSpaceAtr >= 1.4) {
    score = 76;
    if (lotRes.freeSpaceAtr >= 2.0) score += 12;
    if (mCur.bodyRatio >= 0.6) score += 5;
  } else if (lotRes.freeSpace === 'ESPAÇO MODERADO') {
    score = 65;
  } else {
    score = 25; // Blocked or reduced space
  }

  score = clampScore(score);
  const authorized = score > 85 && direction !== 'HOLD' && lotRes.freeSpaceAtr >= 1.4;

  return {
    strategyId: 'ESPACO_LIVRE',
    strategyName: 'Espaço Livre',
    asset,
    timeframeSeconds,
    durationMinutes,
    direction: authorized ? direction : 'HOLD',
    score,
    authorized,
    rejectionReason: authorized ? undefined : `Espaço livre insuficiente até à próxima barreira (${lotRes.freeSpaceAtr.toFixed(2)} ATR < 1.40 ATR).`,
    rationale: `Medidor de Espaço Livre: ${lotRes.freeSpace} (${lotRes.freeSpaceAtr.toFixed(2)} ATR até barreira)`,
    details: { freeSpace: lotRes.freeSpace, freeSpaceAtr: lotRes.freeSpaceAtr, nextDefense: lotRes.nextDefense },
    timestamp: Date.now(),
    closedCandleTime: last.from,
  };
}

// ============================================================================
// 15. DETECTOR DE FRAQUEZA (Exhaustion & shrinking body volume)
// ============================================================================
export function evaluateWeaknessDetectorStrategy(ctx: IndependentStrategyContext): IndependentStrategyAnalysis {
  const { candles, asset, timeframeSeconds, durationMinutes, indicators, serverTimestampSec } = ctx;
  const last = candles[candles.length - 1];
  const lotRes = analyzeLotForceDefenseSpace({
    candles,
    atr: indicators.atr14 || 0.001,
    serverTimestampSec,
  });

  let direction: 'CALL' | 'PUT' | 'HOLD' = 'HOLD';
  let score = 40;

  if (lotRes.movementWeakness === 'COMPRADORA') {
    direction = 'PUT'; // Buyer exhausted -> trade downward
    score = 86;
  } else if (lotRes.movementWeakness === 'VENDEDORA') {
    direction = 'CALL'; // Seller exhausted -> trade upward
    score = 86;
  }

  score = clampScore(score);
  const authorized = score > 85 && direction !== 'HOLD';

  return {
    strategyId: 'DETECTOR_FRAQUEZA',
    strategyName: 'Detector de Fraqueza',
    asset,
    timeframeSeconds,
    durationMinutes,
    direction,
    score,
    authorized,
    rejectionReason: authorized ? undefined : `Sem exaustão direcional ou fraqueza confirmada (${score}/100).`,
    rationale: `Detector de Fraqueza: Fraqueza ${lotRes.movementWeakness} detetada`,
    details: { movementWeakness: lotRes.movementWeakness },
    timestamp: Date.now(),
    closedCandleTime: last.from,
  };
}

// ============================================================================
// 16. PADRÕES REPETITIVOS (Repeated test & bounce setups at established levels)
// ============================================================================
export function evaluateRepetitivePatternsStrategy(ctx: IndependentStrategyContext): IndependentStrategyAnalysis {
  const { candles, asset, timeframeSeconds, durationMinutes, indicators, serverTimestampSec } = ctx;
  const last = candles[candles.length - 1];
  const lotRes = analyzeLotForceDefenseSpace({
    candles,
    atr: indicators.atr14 || 0.001,
    serverTimestampSec,
  });

  let direction: 'CALL' | 'PUT' | 'HOLD' = 'HOLD';
  let score = 40;

  if (lotRes.repetitivePatternDetected && lotRes.activeLot && lotRes.activeLot.status === 'VALIDO') {
    direction = lotRes.activeLot.direction === 'COMPRA' ? 'CALL' : 'PUT';
    score = 75;
    if (lotRes.activeLot.testCount >= 2) score += 12;
    if (lotRes.activeLot.rejectionsObserved >= 1) score += 5;
  }

  score = clampScore(score);
  const authorized = score > 85 && direction !== 'HOLD';

  return {
    strategyId: 'PADROES_REPETITIVOS',
    strategyName: 'Padrões Repetitivos',
    asset,
    timeframeSeconds,
    durationMinutes,
    direction,
    score,
    authorized,
    rejectionReason: authorized ? undefined : `Sem padrão repetitivo ativo e validado (${score}/100).`,
    rationale: lotRes.repetitivePatternNote,
    details: { repetitivePatternDetected: lotRes.repetitivePatternDetected, note: lotRes.repetitivePatternNote },
    timestamp: Date.now(),
    closedCandleTime: last.from,
  };
}

// ============================================================================
// MASTER DISPATCHER: Run All 16 Independent Binary Strategies in Parallel
// ============================================================================
export function runAllIndependentBinaryStrategies(ctx: IndependentStrategyContext): IndependentStrategyAnalysis[] {
  return [
    evaluatePriceActionEngine(ctx),
    evaluateMhiEngine(ctx),
    evaluateFirstRecordEngine(ctx),
    evaluateDoublePositionEngine(ctx),
    evaluateCommandCandleStrategy(ctx),
    evaluateFinalRateStrategy(ctx),
    evaluateAntiLossFlowStrategy(ctx),
    evaluateThirdCandleStrategy(ctx),
    evaluateLotConnectionStrategy(ctx),
    evaluateChartContextStrategy(ctx),
    evaluateWickTrapStrategy(ctx),
    evaluateStrengthCandlesStrategy(ctx),
    evaluateDefenseRegionsStrategy(ctx),
    evaluateFreeSpaceStrategy(ctx),
    evaluateWeaknessDetectorStrategy(ctx),
    evaluateRepetitivePatternsStrategy(ctx),
  ];
}
