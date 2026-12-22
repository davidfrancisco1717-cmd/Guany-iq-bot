import type {
  Candle,
  CommandCandleAnalysis,
  CommandCandleThresholds,
  ConcreteStrategyId,
  ConfidenceBreakdownItem,
  ConfluenceAutoEntryState,
  EmpiricalValidityStats,
  IndicatorSnapshot,
  LogicaDoPrecoSnapshot,
  MarketCategory,
  MultiIndicatorConfig,
  PriceActionSnapshot,
  StrategyId,
  TradeDirection,
  TradeSignalAnalysis,
} from '../../shared/types.ts';
import { DEFAULT_COMMAND_CANDLE_THRESHOLDS, evaluateCommandCandleModule } from './CommandCandle.ts';
import {
  AntiLossFlowWindowStore,
  evaluateIndependentModuleVotes,
  evaluateInternalBinaryValidation,
} from './AntiLossFlowEngine.ts';
import { evaluateLogicaDoPreco } from './ConfluenceDecision.ts';
import { evaluateMhiStrategy } from './MhiStrategy.ts';
import { classifyCandleRangeVolatility, medianCandleRange } from './PriceRangeHelper.ts';
import { analyzePriceAction } from './PriceAction.ts';
import { evaluateAllStrategies } from './StrategyOrchestrator.ts';
import {
  evaluateStrengthWeaknessReversal,
  StrengthWeaknessWindowStore,
} from './StrengthWeaknessReversalEngine.ts';
import {
  buildCalculatingScoreEvaluation,
  computeBinaryTechnicalScore,
  computeEmpiricalValidityStats,
} from './TechnicalScoringEngine.ts';
import { analyzeThirdCandleLotConnection } from './ThirdCandleLotEngine.ts';
import { analyzeChartContextWickTrap } from './ChartContextWickTrapEngine.ts';
import { analyzeLotForceDefenseSpace } from './LotForceDefenseSpaceEngine.ts';
import { runAllIndependentBinaryStrategies } from './IndependentStrategyEngines.ts';
import { getStrategyOpportunityType } from './EntryZoneCalculator.ts';
import { evaluatePurePriceReading } from './PurePriceReadingEngine.ts';

export type BinaryEngineVariant = 'ORIGINAL' | 'MULTI_INDICADORES' | 'COMPLETO';

function emptyPriceAction(price: number): PriceActionSnapshot {
  return {
    marketState: 'CONSOLIDAÇÃO',
    structureTag: 'LATERAL',
    bosDirection: 'NENHUM',
    chochDirection: 'NENHUM',
    legNature: 'EQUILÍBRIO',
    buyerSellerBalance: 'Histórico de velas insuficiente',
    premiumDiscountZone: 'EQUILÍBRIO',
    rangePositionPercent: 50,
    trendlineState: 'SEM LINHA CLARA',
    liquiditySweepDetected: 'NENHUM',
    fakeoutDetected: false,
    retestDetected: false,
    nearestBSL: price,
    nearestSSL: price,
    orderBlocks: [],
    fairValueGaps: [],
    liquidityPools: [],
    keyZones: [],
    candleReading: {
      name: 'Sem dados suficientes',
      bias: 'NEUTRO',
      bodyPercent: 0,
      upperWickPercent: 0,
      lowerWickPercent: 0,
      momentumNote: 'Aguardar mínimo de 40 velas reais',
    },
    decisionChecks: [],
    explanation: {
      whatPriceIsDoing: 'A aguardar histórico mínimo de 40 velas reais da IQ Option.',
      currentStructure: 'Indefinida',
      liquidityLocation: 'Indefinida',
      testedZone: 'Nenhuma',
      identifiedConfirmation: 'Nenhuma',
      decisionSummary: 'NÃO ENTRAR: dados de mercado insuficientes.',
    },
  };
}

function emptyCommandCandle(lastCandle?: Candle): CommandCandleAnalysis {
  return {
    currentCandleState: 'A aguardar histórico mínimo de velas',
    identifiedDirection: 'NEUTRO',
    commandCandleDetected: false,
    commandCandleIndexOffset: -1,
    metrics: {
      candleTime: lastCandle?.from ?? 0,
      direction: 'NEUTRO',
      bodySize: 0,
      totalRange: 0,
      bodyPercent: 0,
      upperWickSize: 0,
      upperWickPercent: 0,
      lowerWickSize: 0,
      lowerWickPercent: 0,
      closePositionPercent: 50,
      avgBodyLookback: 0,
      bodyVsLookbackRatio: 0,
      volumeAvailable: false,
      volume: 0,
      volumeRatio: null,
      strengthClass: 'VELA_FRACA',
      strengthLabel: 'Vela fraca',
    },
    marketContextSummary: 'Histórico insuficiente para avaliar contexto',
    operationModel: 'NENHUM',
    operationModelLabel: 'Nenhum modelo ativo',
    presentConfirmations: [],
    missingConfirmations: ['Histórico mínimo de 40 velas reais ainda não disponível'],
    timeframeAssessment: 'A aguardar velas',
    expirationCompatible: false,
    decision: 'AGUARDAR',
    confidenceContribution: 0,
    explanation: 'AGUARDAR: histórico insuficiente de velas reais.',
  };
}

function emptyLogicaDoPreco(lastCandle?: Candle): LogicaDoPrecoSnapshot {
  const price = lastCandle?.close ?? 0;
  return {
    analyzedClosedCandlesCount: 0,
    lastClosedCandleTime: lastCandle?.from ?? 0,
    formingCandleExcluded: false,
    marketCycle: 'CONSOLIDADO',
    marketCycleLabel: 'Histórico insuficiente (< 40 velas)',
    candleReading: {
      candleTime: lastCandle?.from ?? 0,
      isClosed: false,
      open: price,
      close: price,
      max: lastCandle?.max ?? price,
      min: lastCandle?.min ?? price,
      bodySize: 0,
      totalRange: 0,
      upperWickSize: 0,
      lowerWickSize: 0,
      upperWickPercent: 0,
      lowerWickPercent: 0,
      bodyPercent: 0,
      direction: 'DOJI',
      upperWickMeaning: 'A aguardar velas fechadas',
      lowerWickMeaning: 'A aguardar velas fechadas',
      contextRelation: 'Sem lotes ou defesas suficientes',
    },
    commandCandleEbook: {
      detected: false,
      direction: 'NENHUM',
      candleTime: null,
      domainOpen: null,
      domainHigh: null,
      domainLow: null,
      dividedLot: false,
      priceBehavior: 'NENHUM',
      breakoutCount: 0,
      expired: false,
      note: 'Sem dados suficientes.',
    },
    finalRateCandle: {
      detected: false,
      side: 'NENHUM',
      candleTime: null,
      openLevel: null,
      relevantWickTip: null,
      closedInsideDomain: 'NENHUM',
      nextCandleIsNewPosition: false,
      blockedOppositePressureOrDefense: false,
      note: 'Sem dados suficientes.',
    },
    novaAltaBaixa: {
      classification: 'NENHUM',
      firstRecordOpen: null,
      newExtremeWick: null,
      connectedWithDomain: false,
      trappedInDefense: false,
      insideOppositeCandleDomain: false,
      note: 'Sem dados suficientes.',
    },
    peranteLote: {
      classification: 'NENHUM',
      markedLevel: null,
      brokenWithBody: false,
      hasRequiredOppositeWick: false,
      closedBeyondMarked: false,
      strengthLabel: 'Sem dados',
      note: 'Sem dados suficientes.',
    },
    activeLots: [],
    microlots: [],
    buyerDefenses: [],
    sellerDefenses: [],
    newPosition: {
      detected: false,
      trigger: 'NENHUM',
      openLevel: null,
      highLevel: null,
      lowLevel: null,
      closedOutsideLot: false,
      note: 'Sem dados suficientes.',
    },
    doublePosition: {
      detected: false,
      classification: 'Nenhuma',
      secondWickHigh: null,
      secondWickLow: null,
      brokeDefense: false,
      connectedWithLot: false,
      pendingLiquidityAligned: false,
      note: 'Sem dados suficientes.',
    },
    doublePositionDetail: {
      identified: false,
      type: 'NENHUM',
      state: 'NAO_CONFIRMADO',
      scenario: 'NENHUM',
      firstCandle: null,
      secondCandle: null,
      secondCandleClosedInFirstWick: 'NENHUM',
      upperWickReading: 'A aguardar histórico mínimo de 40 velas fechadas.',
      lowerWickReading: 'A aguardar histórico mínimo de 40 velas fechadas.',
      upperWickExceededFirst: false,
      lowerWickExceededFirst: false,
      brokeDefense: 'NENHUM',
      trappedInDefense: 'NENHUM',
      buyerInterest: false,
      sellerInterest: false,
      defenseIdentified: 'Sem dados suficientes.',
      relevantLiquidity: 'Sem dados suficientes.',
      confluencesFound: [],
      contradictions: ['Histórico mínimo de 40 velas reais necessário para identificar Dupla Posição.'],
      nextCandleReading: 'AGUARDAR',
      decision: 'AGUARDAR',
      explanation: 'Ausência de dados suficientes (mínimo 40 velas fechadas). Decisão: AGUARDAR.',
    },
    triplePosition: {
      detected: false,
      classification: 'Nenhuma',
      secondWickHigh: null,
      secondWickLow: null,
      brokeDefense: false,
      connectedWithLot: false,
      pendingLiquidityAligned: false,
      note: 'Sem dados suficientes.',
    },
    pressures: {
      altaDetected: false,
      baixaDetected: false,
      novaAltaDetected: false,
      novaBaixaDetected: false,
      indecisionByConflictOrTrap: false,
      brokeDomainOrDefense: false,
      trappedOnPreviousPosition: false,
      summary: 'A aguardar histórico mínimo.',
    },
    strengthCandle: {
      detected: false,
      kind: 'NENHUM',
      closedBeyondRelevantPosition: false,
      continuationConfirmed: false,
      nearOppositeStrengthTrap: false,
      note: 'Sem dados suficientes.',
    },
    deinstallTransfer: {
      deinstallationDetected: false,
      deinstallationLocation: 'NENHUM',
      deinstallationBias: 'NENHUM',
      deinstallationNote: 'Sem dados suficientes.',
      transferDetected: false,
      transferDirection: 'NENHUM',
      transferConfluences: [],
      transferNote: 'Sem dados suficientes.',
    },
    pendingWickLiquidity: [],
    firstRecord: {
      identified: false,
      statusLabel: 'Primeiro Registo não confirmado',
      activeRecord: null,
      historicalRecords: [],
      returnAnalysis: {
        movedAway: false,
        returnedToRegion: false,
        returnMoveDirection: 'NENHUM',
        trappedInRegion: false,
        defenseDetected: false,
        brokenRegion: false,
        recoveryOrContinuation: false,
        oppositeStrengthLost: false,
        simpleTouchOnly: false,
        distanceToRegionPrice: 0,
        distanceToRegionAtr: 0,
        summary: 'Dados insuficientes para acompanhar o Primeiro Registo.',
      },
      directionalPressure: 'Nenhuma',
      confluencesFound: [],
      contradictions: ['Histórico mínimo de 40 velas reais necessário para identificar o Primeiro Registo.'],
      decision: 'AGUARDAR',
      decisionLabel: 'AGUARDAR',
      decisionReason: 'Ausência de dados suficientes (mínimo 40 velas fechadas). Decisão: AGUARDAR.',
    },
    confluencesBull: [],
    confluencesBear: [],
    conflicts: ['Histórico mínimo de 40 velas reais necessário para ativar A Lógica do Preço.'],
    decisionStage: 'AUSENCIA_OPORTUNIDADE',
    decision: 'AGUARDAR',
    confidenceScore: 0,
    expirationCompatible: false,
    timingNote: 'A aguardar dados da corretora.',
    explanation: 'A aguardar mínimo de 40 velas fechadas. Decisão: AGUARDAR.',
  };
}

export interface CandleSeriesValidationResult {
  dedupedSorted: Candle[];
  closedCandles: Candle[];
  formingExcluded: boolean;
  gapCount: number;
  recentGapDetected: boolean;
  lastAgeSec: number;
  isStale: boolean;
  dataFresh: boolean;
  issueMessage: string | null;
}

export function validateCandleSeriesHealth(
  candles: Candle[],
  timeframeSeconds: number,
  serverTimestampSec?: number,
  minRequiredBars = 40,
): CandleSeriesValidationResult {
  const dedup = new Map<number, Candle>();
  for (const c of candles) {
    if (
      !c ||
      !Number.isFinite(c.from) ||
      c.from <= 0 ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.close) ||
      !Number.isFinite(c.min) ||
      !Number.isFinite(c.max) ||
      c.min > c.max
    ) {
      continue;
    }
    dedup.set(c.from, c);
  }
  const dedupedSorted = Array.from(dedup.values()).sort((a, b) => a.from - b.from);
  const lastCandle = dedupedSorted[dedupedSorted.length - 1];
  const refNowSec = serverTimestampSec ?? Math.floor(Date.now() / 1000);
  const lastAgeSec = lastCandle ? Math.abs(refNowSec - lastCandle.from) : Infinity;

  const lastIsForming =
    Boolean(lastCandle) &&
    dedupedSorted.length >= minRequiredBars + 1 &&
    (lastCandle.to > refNowSec + 1 || refNowSec - lastCandle.from < timeframeSeconds - 2);
  const closedCandles = lastIsForming ? dedupedSorted.slice(0, -1) : dedupedSorted;

  // Detect unexpected intra-session missing-candle gaps in the recent 25 closed bars
  // Ignore >= 2h jumps which correspond to normal market/weekend closes rather than dropped WS bars
  let gapCount = 0;
  let gapInLast5 = false;
  const checkStart = Math.max(1, closedCandles.length - 25);
  for (let i = checkStart; i < closedCandles.length; i++) {
    const delta = closedCandles[i].from - closedCandles[i - 1].from;
    if (delta > timeframeSeconds * 1.5 && delta < 7200) {
      gapCount += 1;
      if (i >= closedCandles.length - 5) {
        gapInLast5 = true;
      }
    }
  }

  const isStale = !lastCandle || lastAgeSec > timeframeSeconds * 3.5;
  const recentGapDetected = gapInLast5 || gapCount >= 2;
  const sufficient = closedCandles.length >= minRequiredBars;
  const dataFresh = Boolean(lastCandle) && sufficient && !isStale && !recentGapDetected;

  let issueMessage: string | null = null;
  if (!lastCandle || !sufficient) {
    issueMessage = `Histórico insuficiente de velas reais (${closedCandles.length}/${minRequiredBars} velas fechadas).`;
  } else if (isStale) {
    issueMessage = `Velas desatualizadas há ${Math.round(lastAgeSec)}s (limite ${Math.round(timeframeSeconds * 3.5)}s).`;
  } else if (recentGapDetected) {
    issueMessage = `Lacuna detetada na série de velas reais (${gapCount} falhas de continuidade recentes).`;
  }

  return {
    dedupedSorted,
    closedCandles,
    formingExcluded: lastIsForming,
    gapCount,
    recentGapDetected,
    lastAgeSec,
    isStale,
    dataFresh,
    issueMessage,
  };
}

export function analyzeMarketCandles(params: {
  asset: string;
  candles: Candle[];
  timeframeSeconds: number;
  durationMinutes: number;
  minConfidence: number;
  serverTimestampSec?: number;
  commandCandleThresholds?: CommandCandleThresholds;
  preferredStrategy?: StrategyId;
  strategyMemoryBonus?: Partial<Record<ConcreteStrategyId, number>>;
  mhiSequenceBonus?: Record<string, number>;
  validatedSampleStats?: { sampleSize: number; winRatePercent: number | null };
  empiricalStats?: EmpiricalValidityStats;
  antiLossWindowStore?: AntiLossFlowWindowStore;
  strengthWindowStore?: StrengthWeaknessWindowStore;
  engineVariant?: BinaryEngineVariant;
  multiIndicatorConfig?: Partial<MultiIndicatorConfig>;
  candlesM15?: Candle[];
  candlesH1?: Candle[];
  formingCandle?: Candle | null;
  srBlockedZoneKeys?: Set<string> | string[];
  highImpactNewsActive?: boolean;
}): TradeSignalAnalysis {
  const {
    asset,
    candles,
    timeframeSeconds,
    durationMinutes,
    minConfidence,
    serverTimestampSec,
    commandCandleThresholds = DEFAULT_COMMAND_CANDLE_THRESHOLDS,
    strategyMemoryBonus,
    mhiSequenceBonus,
    validatedSampleStats,
    empiricalStats: providedEmpiricalStats,
    antiLossWindowStore,
    strengthWindowStore,
    engineVariant = 'COMPLETO',
    multiIndicatorConfig,
    candlesM15,
    candlesH1,
    formingCandle,
    srBlockedZoneKeys,
    highImpactNewsActive,
  } = params;
  const resolvedEmpiricalStats: EmpiricalValidityStats =
    providedEmpiricalStats ??
    computeEmpiricalValidityStats({
      market: 'BINARY',
      asset,
      timeframeSeconds,
      durationMinutes,
      strategyLabel: 'A Lógica do Preço',
      wins: 0,
      losses: 0,
      draws: 0,
    });
  const health = validateCandleSeriesHealth(candles, timeframeSeconds, serverTimestampSec, 40);
  const sorted = health.dedupedSorted;
  const lastCandle = sorted[sorted.length - 1];
  const dataFresh = health.dataFresh;
  const closedCandles = health.closedCandles;
  const evalCandle = closedCandles[closedCandles.length - 1];

  if (sorted.length < 40 || !lastCandle || !evalCandle || health.recentGapDetected) {
    const fallbackPrice = lastCandle?.close ?? 0;
    const earlyMsg =
      health.issueMessage ??
      `Histórico insuficiente de velas reais (${closedCandles.length}/40 velas fechadas).`;
    const earlyScoreEval = health.recentGapDetected
      ? {
          ...buildCalculatingScoreEvaluation({
            market: 'BINARY',
            reason: earlyMsg,
            closedCandleTime: evalCandle?.from ?? null,
            closedBarsCount: closedCandles.length,
            requiredBarsCount: 40,
          }),
          status: 'DADOS_DESATUALIZADOS' as const,
          score: 0,
          stageLabel: 'Dados incompletos / lacuna detetada',
        }
      : buildCalculatingScoreEvaluation({
          market: 'BINARY',
          reason: earlyMsg,
          closedCandleTime: evalCandle?.from ?? null,
          closedBarsCount: closedCandles.length,
          requiredBarsCount: 40,
        });
    return {
      closedCandleTime: evalCandle?.from ?? null,
      asset,
      timeframeSeconds,
      durationMinutes,
      timestamp: Date.now(),
      dataFresh: false,
      entryPrice: fallbackPrice,
      direction: 'AGUARDAR',
      confidenceScore: earlyScoreEval.score ?? 0,
      technicalScore: earlyScoreEval.score ?? undefined,
      scoreEvaluation: earlyScoreEval,
      empiricalStats: resolvedEmpiricalStats,
      autoEntryStatus: health.recentGapDetected ? 'ENTRADA BLOQUEADA' : 'A ANALISAR',
      confirmedModules: [],
      conflictingModules: [],
      entryBlockReason: earlyMsg,
      confirmedIndicators: [],
      rejectionReasons: [earlyMsg],
      breakdown: [],
      indicators: {
        atr14: 0,
        supportLevel: lastCandle?.min ?? 0,
        resistanceLevel: lastCandle?.max ?? 0,
        trend: 'LATERAL',
        structure: 'Dados insuficientes',
        volatilityState: 'BAIXA',
      },
      priceAction: emptyPriceAction(fallbackPrice),
      commandCandle: emptyCommandCandle(lastCandle),
      logicaDoPreco: emptyLogicaDoPreco(lastCandle),
      moduleVotes: [
        {
          moduleId: 'ANTI_LOSS_FLOW',
          moduleName: 'Anti Loss Flow',
          vote: 'HOLD',
          applicable: true,
          mandatory: true,
          reason: earlyMsg,
        },
      ],
      antiLossFlow: {
        active: true,
        flow: 'NEUTRO',
        flowStrength: 0,
        manipulationDetected: false,
        manipulationReason: null,
        closedCandlesVerified: false,
        lastClosedCandleTime: evalCandle?.from ?? 0,
        confirmationWindowState: 'INATIVO',
        confirmationCandlesElapsed: 0,
        confirmationWindowMaxCandles: 2,
        decision: 'HOLD',
        approved: false,
        validationState: 'REJEITADA',
        steps: [
          {
            step: 1,
            name: 'Qualidade dos dados',
            passed: false,
            detail: earlyMsg,
          },
        ],
        reason: earlyMsg,
      },
    };
  }

  // Pure OHLC candle scale & range stability — ZERO technical indicators
  const candleScale = medianCandleRange(closedCandles, 14);
  const price = lastCandle.close;
  const volatilityState: IndicatorSnapshot['volatilityState'] =
    classifyCandleRangeVolatility(closedCandles);

  // Primary Brain: Advanced Price Action + S&R Zones + Liquidity + Market Filters
  const paResult = analyzePriceAction({
    asset,
    candles: closedCandles,
    atr: candleScale,
    timeframeSeconds,
    durationMinutes,
    volatilityState,
    dataFresh,
    minConfidence,
    closedCandlesOnly: true,
    formingCandleExcluded: health.formingExcluded,
    serverTimestampSec,
    validatedSampleRatePercent: validatedSampleStats?.winRatePercent ?? null,
    validatedSampleSize: validatedSampleStats?.sampleSize ?? 0,
  });

  const { priceAction } = paResult;

  // Integrated Brain: VELA DE COMANDO (Models A, B, C)
  const commandCandle = evaluateCommandCandleModule({
    candles: closedCandles,
    atr: candleScale,
    timeframeSeconds,
    durationMinutes,
    volatilityState,
    dataFresh,
    priceAction,
    thresholds: commandCandleThresholds,
  });

  const resolvedMarketCategory: MarketCategory = asset.toUpperCase().includes('OTC')
    ? 'OTC'
    : 'MERCADO_ABERTO';

  // Integrated Brain: CÉREBRO — A LÓGICA DO PREÇO (Módulos 1–18, candles fechados)
  const logicaDoPreco = evaluateLogicaDoPreco({
    candles: sorted,
    atr: candleScale,
    timeframeSeconds,
    durationMinutes,
    marketState: priceAction.marketState,
    dataFresh,
    volatilityState,
    minConfidence,
    serverTimestampSec,
    marketCategory: resolvedMarketCategory,
  });

  const supportZone = priceAction.keyZones.find((z) => z.kind === 'DEMAND' || z.kind === 'SUPPORT');
  const resistanceZone = priceAction.keyZones.find((z) => z.kind === 'SUPPLY' || z.kind === 'RESISTANCE');

  const trend: IndicatorSnapshot['trend'] =
    priceAction.marketState === 'TENDÊNCIA DE ALTA'
      ? 'ALTA'
      : priceAction.marketState === 'TENDÊNCIA DE BAIXA'
      ? 'BAIXA'
      : 'LATERAL';

  // Structural S&R summary (zero technical indicators emitted)
  const indicators: IndicatorSnapshot = {
    atr14: candleScale,
    supportLevel: supportZone?.midpoint ?? priceAction.nearestSSL ?? evalCandle.min,
    resistanceLevel: resistanceZone?.midpoint ?? priceAction.nearestBSL ?? evalCandle.max,
    trend,
    structure: `${priceAction.marketState} (${priceAction.structureTag})`,
    volatilityState,
  };

  // Internal Module: Estratégia MHI — Método da Hora de Início (adaptada à expiração fixa escolhida)
  const mhiPre = evaluateMhiStrategy({
    closedCandles,
    timeframeSeconds,
    durationMinutes,
    serverTimestampSec,
    dataFresh,
    indicators,
    priceAction,
    minConfidence,
  });
  const mhi =
    mhiPre.sequenceTag && mhiSequenceBonus && mhiSequenceBonus[mhiPre.sequenceTag]
      ? evaluateMhiStrategy({
          closedCandles,
          timeframeSeconds,
          durationMinutes,
          serverTimestampSec,
          dataFresh,
          indicators,
          priceAction,
          minConfidence,
          sequenceBonus: mhiSequenceBonus[mhiPre.sequenceTag],
        })
      : mhiPre;

  // Motor Central Único: A Lógica do Preço combina internamente todos os módulos compatíveis sem escolha manual
  const orchestrated = evaluateAllStrategies({
    candles: closedCandles,
    priceAction,
    priceActionDirection: paResult.direction,
    priceActionScore: paResult.confidenceScore,
    indicators,
    commandCandle,
    logicaDoPreco,
    mhi,
    dataFresh,
    minConfidence,
    timeframeSeconds,
    durationMinutes,
    preferredStrategy: 'AUTO',
    strategyMemoryBonus,
  });

  // Motor de Força, Fraqueza & Reversão Estrutural (puro OHLC, zero indicadores)
  const strengthWeakness = evaluateStrengthWeaknessReversal({
    asset,
    candles: closedCandles,
    timeframeSeconds,
    atr14: candleScale,
    dataFresh,
    doublePositionDetail: logicaDoPreco.doublePositionDetail,
    windowStore: strengthWindowStore,
    windowKeyPrefix: 'BINARY',
  });

  // Etapa obrigatória: Motor de Análise Interno + Anti Loss Flow (puro OHLC, 100% local)
  const antiLossFlow = evaluateInternalBinaryValidation({
    asset,
    closedCandles,
    timeframeSeconds,
    durationMinutes,
    minConfidence,
    dataFresh,
    serverTimestampSec,
    proposedDirection: orchestrated.finalDirection,
    confidenceScore: orchestrated.finalConfidence,
    indicators,
    priceAction,
    logicaDoPreco,
    mhi,
    strategyCandidates: orchestrated.candidates,
    strategyUsed: orchestrated.selected.strategyName,
    windowStore: antiLossWindowStore,
  });

  // Votação final independente entre os módulos puros de Price Action / Lógica do Preço
  const moduleVoting = evaluateIndependentModuleVotes({
    antiLossFlow,
    strengthWeakness,
    priceAction,
    commandCandle,
    logicaDoPreco,
    mhi,
    selectedStrategyId: orchestrated.selected.strategyId,
    strategyCandidates: orchestrated.candidates,
  });

  const candidateDirection: TradeDirection | 'AGUARDAR' =
    orchestrated.finalDirection === 'CALL' || orchestrated.finalDirection === 'PUT'
      ? orchestrated.finalDirection
      : 'AGUARDAR';

  // Pontuação técnica informativa baseada exclusivamente em leitura OHLC e estratégias (ZERO indicadores)
  const scoreEvaluation = computeBinaryTechnicalScore({
    closedCandlesCount: closedCandles.length,
    requiredCandlesCount: 40,
    dataFresh,
    freshIssueMessage: health.issueMessage,
    closedCandleTime: evalCandle.from,
    candidateDirection: dataFresh ? candidateDirection : 'AGUARDAR',
    priceActionDirection: paResult.direction,
    indicators,
    priceAction,
    commandCandle,
    logicaDoPreco,
    mhi,
    strengthWeakness,
    antiLossFlow,
    moduleVotes: moduleVoting.votes,
    candles,
  });

  const technicalScore = scoreEvaluation.score ?? 0;
  const finalConfidence = technicalScore;

  // Decisão direta: se a estratégia validou CALL/PUT com dados frescos e sem manipulação, autoriza sem exigir > 85 ou concordância coletiva
  const finalDirection: TradeDirection | 'AGUARDAR' =
    scoreEvaluation.entryAuthorized &&
    (candidateDirection === 'CALL' || candidateDirection === 'PUT')
      ? candidateDirection
      : 'AGUARDAR';

  const confirmedModules = scoreEvaluation.familyBreakdown
    .filter((f) => f.status === 'CONFIRMED')
    .map((f) => f.familyName);
  const conflictingModules = scoreEvaluation.familyBreakdown
    .filter((f) => f.status === 'CONFLICT')
    .map((f) => f.reason);

  let autoEntryStatus: ConfluenceAutoEntryState = 'A ANALISAR';
  let entryBlockReason: string | null = null;
  if (!dataFresh) {
    autoEntryStatus = 'ENTRADA BLOQUEADA';
    entryBlockReason = health.issueMessage || 'Dados de mercado desatualizados ou inconsistentes.';
  } else if (antiLossFlow.manipulationDetected || strengthWeakness.falseBreakoutDetected || priceAction.fakeoutDetected) {
    autoEntryStatus = 'ENTRADA BLOQUEADA';
    entryBlockReason =
      antiLossFlow.manipulationReason ||
      strengthWeakness.falseBreakoutReason ||
      'Manipulação ou falso rompimento detetado no mercado.';
  } else if (finalDirection === 'CALL' || finalDirection === 'PUT') {
    autoEntryStatus = 'SINAL APROVADO';
  } else {
    autoEntryStatus = 'A ANALISAR';
    entryBlockReason = orchestrated.rejectionReasons[0] || 'A aguardar oportunidade válida em uma das estratégias.';
  }

  const confirmedIndicators =
    finalDirection !== 'AGUARDAR'
      ? Array.from(
          new Set([
            ...orchestrated.confirmedIndicators,
            `Leitura do Preço Puro (${priceAction.marketState})`,
            `Anti Loss Flow (${antiLossFlow.flow})`,
            `Força & Estrutura (${strengthWeakness.movementClass} · ${strengthWeakness.candleStrength.classification})`,
          ]),
        )
      : orchestrated.confirmedIndicators;

  const rejectionReasons =
    finalDirection !== 'AGUARDAR'
      ? []
      : Array.from(
          new Set(
            [
              strengthWeakness.falseBreakoutDetected ? strengthWeakness.falseBreakoutReason || '' : '',
              ...orchestrated.rejectionReasons,
            ].filter(Boolean),
          ),
        );

  const thirdCandleLot = analyzeThirdCandleLotConnection(
    closedCandles,
    indicators.atr14 || 0.001,
    evalCandle.from,
  );
  const chartContextWickTrap = analyzeChartContextWickTrap({
    candles: closedCandles,
    atr: indicators.atr14 || 0.001,
    serverTimestampSec: evalCandle.from,
  });
  const lotForceDefense = analyzeLotForceDefenseSpace({
    candles: closedCandles,
    atr: indicators.atr14 || 0.001,
    serverTimestampSec: evalCandle.from,
    chartContextTrend:
      chartContextWickTrap.marketStructure.includes('ALTA')
        ? 'ALTA'
        : chartContextWickTrap.marketStructure.includes('BAIXA')
          ? 'BAIXA'
          : 'LATERAL',
  });
  const independentSignals = runAllIndependentBinaryStrategies({
    candles: closedCandles,
    asset,
    timeframeSeconds,
    durationMinutes,
    indicators,
    serverTimestampSec: serverTimestampSec ?? evalCandle.from,
    marketCategory: resolvedMarketCategory,
    candlesM15,
    candlesH1,
    formingCandle: formingCandle ?? (sorted.length > closedCandles.length ? sorted[sorted.length - 1] : null),
    srBlockedZoneKeys,
    highImpactNewsActive,
  });
  const srSignal = independentSignals.find((s) => s.strategyId === 'SUPORTE_RESISTENCIA');
  const supportResistance =
    srSignal?.details && typeof srSignal.details === 'object' && 'supportResistance' in srSignal.details
      ? (srSignal.details.supportResistance as TradeSignalAnalysis['supportResistance'])
      : undefined;
  const purePriceReading = evaluatePurePriceReading({
    asset,
    candles: closedCandles,
    timeframeSeconds,
    dataFresh,
    independentSignals,
    logicaDoPreco,
    validatedHistoryWinRate: resolvedEmpiricalStats.winRatePercent,
    validatedHistorySamples: resolvedEmpiricalStats.totalTrades,
  });

  const internalModulesUsed = Array.from(
    new Set([
      'Leitura do Preço Puro (OHLC)',
      ...orchestrated.internalModulesUsed,
      'Força, Fraqueza & Reversão',
      'Anti Loss Flow',
      'Continuação 3ª Vela & Lotes',
      'Contexto Geral & Travamento',
      'Lotes, Defesas & Espaço Livre',
      'Suporte e Resistência (M15/H1)',
      'Motores Estratégicos Principais (5x)',
    ]),
  );

  if (finalDirection !== 'AGUARDAR') {
    priceAction.explanation.decisionSummary = `[${orchestrated.selected.strategyName} · Leitura do Preço Puro] ${orchestrated.selected.reason}`;
  } else {
    priceAction.explanation.decisionSummary = `HOLD (${priceAction.marketState} · ${strengthWeakness.structure}): ${rejectionReasons[0] || orchestrated.selected.reason}`;
  }

  // Map key weighted breakdown for UI summary from the Price Action checks + Command Candle + Lógica do Preço + MHI + Multi-Indicadores
  const weights = [18, 10, 18, 12, 12, 14, 8, 8, 0, 0];
  const breakdown: ConfidenceBreakdownItem[] = priceAction.decisionChecks.map((chk, idx) => ({
    criterion: `${chk.step}. ${chk.question.replace('?', '')}`,
    weight: weights[idx] ?? 0,
    passed: chk.passed,
    detail: chk.answer,
  }));
  breakdown.push({
    criterion: '11. Módulo Vela de Comando (Modelos A/B/C)',
    weight: 25,
    passed: commandCandle.decision !== 'AGUARDAR',
    detail: `${commandCandle.operationModelLabel} · ${commandCandle.metrics.strengthLabel} (${commandCandle.metrics.bodyPercent}%)`,
  });
  breakdown.push({
    criterion: '12. Cérebro A Lógica do Preço (Pavios, Lotes e Defesas)',
    weight: 30,
    passed: logicaDoPreco.decision !== 'AGUARDAR',
    detail: `${logicaDoPreco.marketCycleLabel} · ${logicaDoPreco.decisionStage} (${logicaDoPreco.confidenceScore}/100)`,
  });
  breakdown.push({
    criterion: '13. Padrão de Primeiro Registo (A Lógica do Preço)',
    weight: 22,
    passed: logicaDoPreco.firstRecord.decision !== 'AGUARDAR',
    detail: `${logicaDoPreco.firstRecord.statusLabel} · ${logicaDoPreco.firstRecord.decisionLabel}`,
  });
  breakdown.push({
    criterion: '14. Motor de Dupla Posição (A Lógica do Preço)',
    weight: 18,
    passed: logicaDoPreco.doublePositionDetail.decision !== 'AGUARDAR',
    detail: `${logicaDoPreco.doublePositionDetail.identified ? `${logicaDoPreco.doublePositionDetail.type} (${logicaDoPreco.doublePositionDetail.nextCandleReading})` : 'Sem Dupla Posição'} · ${logicaDoPreco.doublePositionDetail.decision}`,
  });
  breakdown.push({
    criterion: '15. Estratégia MHI — Método da Hora de Início',
    weight: 25,
    passed: mhi.valid,
    detail: `${mhi.cycleLabel} · ${mhi.sequenceLabel} · ${mhi.validationResult}`,
  });
  breakdown.push({
    criterion: '16. Leitura do Preço Puro (OHLC & 8 Pilares de Evidência)',
    weight: 30,
    passed: purePriceReading.direction !== 'HOLD',
    detail: `${purePriceReading.structureLabel} · Evidências ${purePriceReading.evidenceScore}/100`,
  });
  breakdown.push({
    criterion: '17. Anti Loss Flow (Fluxo & Manipulação)',
    weight: 25,
    passed: !antiLossFlow.manipulationDetected,
    detail: `Fluxo ${antiLossFlow.flow} · Manipulação ${antiLossFlow.manipulationDetected ? 'DETECTADA' : 'NÃO DETECTADA'}`,
  });
  breakdown.push({
    criterion: '18. Motor de Força, Fraqueza & Reversão Estrutural',
    weight: 28,
    passed: strengthWeakness.approved && !strengthWeakness.falseBreakoutDetected,
    detail: `${strengthWeakness.structure} · ${strengthWeakness.candleStrength.classification} · ${strengthWeakness.breakoutClass} · ${strengthWeakness.movementClass} (${strengthWeakness.qualityScore}/100)`,
  });

  const checksPassedCount = orchestrated.decisionChecks11.filter((c) => c.passed).length;
  const diagnosticsSummary = `Preço Puro (${purePriceReading.structureLabel} · ${purePriceReading.evidenceScore}/100) + Força/Estrutura (${strengthWeakness.structure} · ${strengthWeakness.breakoutClass}) + Anti Loss Flow (${antiLossFlow.flow}) · ${checksPassedCount}/11 · ${finalDirection === 'AGUARDAR' ? (rejectionReasons[0] || 'HOLD') : `SINAL ${finalDirection} APROVADO`}`;

  return {
    closedCandleTime: evalCandle.from,
    asset,
    timeframeSeconds,
    durationMinutes,
    timestamp: Date.now(),
    dataFresh,
    entryPrice: price,
    direction: finalDirection,
    confidenceScore: finalConfidence,
    technicalScore,
    scoreEvaluation,
    empiricalStats: resolvedEmpiricalStats,
    autoEntryStatus,
    confirmedModules,
    conflictingModules,
    entryBlockReason,
    confirmedIndicators,
    rejectionReasons: finalDirection === 'AGUARDAR' ? rejectionReasons : [],
    breakdown,
    indicators,
    priceAction,
    commandCandle,
    logicaDoPreco,
    strategyUsed: orchestrated.selected.strategyId,
    strategyName: 'A Lógica do Preço',
    engineLabel: 'Leitura do Preço Puro + Força/Reversão + Anti Loss Flow + A Lógica do Preço',
    internalModulesUsed,
    strategyCandidates: orchestrated.candidates,
    mhi,
    decisionChecks11: orchestrated.decisionChecks11,
    antiLossFlow,
    strengthWeakness,
    moduleVotes: moduleVoting.votes,
    thirdCandleLot,
    chartContextWickTrap,
    lotForceDefense,
    independentSignals,
    purePriceReading,
    supportResistance,
    opportunityType: getStrategyOpportunityType(orchestrated.selected.strategyId) ?? 'PROXIMA_VELA',
    diagnosticsSummary,
  };
}
