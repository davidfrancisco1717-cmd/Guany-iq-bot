import crypto from 'node:crypto';
import type {
  BacktestBucketMetric,
  BacktestConfidenceInterval,
  BacktestModelSummary,
  BacktestReport,
  BacktestSensitivityEntry,
  Candle,
  CommandCandleThresholds,
  MultiIndicatorConfig,
  StrategyId,
  SwrBacktestMetrics,
  SwrBreakoutClass,
  SwrMovementClass,
  TradeDirection,
  WalkForwardFoldMetric,
} from '../../shared/types.ts';
import { AntiLossFlowWindowStore } from './AntiLossFlowEngine.ts';
import {
  DEFAULT_MULTI_INDICATOR_CONFIG,
  evaluateMultiIndicatorEngine,
} from './MultiIndicatorEngine.ts';
import { StrengthWeaknessWindowStore } from './StrengthWeaknessReversalEngine.ts';
import { analyzeMarketCandles, type BinaryEngineVariant } from './TechnicalAnalysis.ts';

const MIN_VALIDATION_TRADES_CONCLUSIVE = 300;

interface SimulatedBacktestTrade {
  barIndex: number;
  isOutOfSample: boolean;
  strategyLabel: string;
  contextLabel: string;
  expirationLabel: string;
  swrBreakoutClass?: SwrBreakoutClass;
  swrMovementClass?: SwrMovementClass;
  outcome: 'WIN' | 'LOSS' | 'EQUAL';
  profit: number;
}

export function computeWilsonConfidenceInterval(
  wins: number,
  totalDecided: number,
  z = 1.96,
): BacktestConfidenceInterval {
  if (totalDecided <= 0) {
    return { lowPercent: 0, highPercent: 0, confidenceLevelPercent: 95 };
  }
  const p = wins / totalDecided;
  const z2 = z * z;
  const denom = 1 + z2 / totalDecided;
  const center = p + z2 / (2 * totalDecided);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * totalDecided)) / totalDecided);
  const low = Math.max(0, (center - margin) / denom);
  const high = Math.min(1, (center + margin) / denom);
  return {
    lowPercent: Number((low * 100).toFixed(1)),
    highPercent: Number((high * 100).toFixed(1)),
    confidenceLevelPercent: 95,
  };
}

function summarizeTrades(
  trades: SimulatedBacktestTrade[],
  initialEquity = 100,
): {
  trades: number;
  wins: number;
  losses: number;
  draws: number;
  winRatePercent: number;
  confidenceInterval95: BacktestConfidenceInterval;
  netProfit: number;
  maxDrawdownPercent: number;
  maxConsecutiveLosses: number;
  profitFactor: number;
} {
  let wins = 0;
  let losses = 0;
  let draws = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let equity = initialEquity;
  let peak = initialEquity;
  let maxDd = 0;
  let curLossStreak = 0;
  let maxConsecutiveLosses = 0;

  for (const t of trades) {
    if (t.outcome === 'WIN') {
      wins += 1;
      grossProfit += Math.max(0, t.profit);
      curLossStreak = 0;
    } else if (t.outcome === 'LOSS') {
      losses += 1;
      grossLoss += Math.abs(Math.min(0, t.profit));
      curLossStreak += 1;
      if (curLossStreak > maxConsecutiveLosses) {
        maxConsecutiveLosses = curLossStreak;
      }
    } else {
      draws += 1;
    }
    equity += t.profit;
    if (equity > peak) peak = equity;
    const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
  }

  const decided = wins + losses;
  const winRatePercent = decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : 0;
  const netProfit = Number((equity - initialEquity).toFixed(2));
  const profitFactor =
    grossLoss > 0
      ? Number((grossProfit / grossLoss).toFixed(2))
      : grossProfit > 0
        ? 99
        : 0;

  return {
    trades: trades.length,
    wins,
    losses,
    draws,
    winRatePercent,
    confidenceInterval95: computeWilsonConfidenceInterval(wins, decided),
    netProfit,
    maxDrawdownPercent: Number(maxDd.toFixed(2)),
    maxConsecutiveLosses,
    profitFactor,
  };
}

function groupBucket(
  trades: SimulatedBacktestTrade[],
  keyFn: (t: SimulatedBacktestTrade) => string,
): BacktestBucketMetric[] {
  const map = new Map<string, SimulatedBacktestTrade[]>();
  for (const t of trades) {
    const key = keyFn(t);
    const list = map.get(key) ?? [];
    list.push(t);
    map.set(key, list);
  }
  return Array.from(map.entries())
    .map(([label, list]) => {
      const s = summarizeTrades(list);
      return {
        label,
        trades: s.trades,
        wins: s.wins,
        losses: s.losses,
        winRatePercent: s.winRatePercent,
        netProfit: s.netProfit,
        profitFactor: s.profitFactor,
      };
    })
    .sort((a, b) => b.trades - a.trades || b.winRatePercent - a.winRatePercent);
}

function settleSimulatedOutcome(
  direction: TradeDirection,
  entry: number,
  close: number,
  stakeAmount: number,
  payoutPercent: number,
  executionCostPerTrade: number,
): { outcome: SimulatedBacktestTrade['outcome']; profit: number } {
  const outcome: SimulatedBacktestTrade['outcome'] =
    direction === 'CALL'
      ? close > entry
        ? 'WIN'
        : close < entry
          ? 'LOSS'
          : 'EQUAL'
      : close < entry
        ? 'WIN'
        : close > entry
          ? 'LOSS'
          : 'EQUAL';

  const rawProfit =
    outcome === 'WIN'
      ? stakeAmount * (payoutPercent / 100)
      : outcome === 'LOSS'
        ? -stakeAmount
        : 0;
  return {
    outcome,
    profit: Number((rawProfit - executionCostPerTrade).toFixed(2)),
  };
}

function simulateVariant(params: {
  asset: string;
  sorted: Candle[];
  timeframeSeconds: number;
  durationMinutes: number;
  minConfidence: number;
  payoutPercent: number;
  stakeAmount: number;
  executionCostPerTrade: number;
  splitIndex: number;
  variant: BinaryEngineVariant;
  commandCandleThresholds?: CommandCandleThresholds;
  multiIndicatorConfig?: Partial<MultiIndicatorConfig>;
  startBar?: number;
  endBar?: number;
  collectSwrCounterfactuals?: boolean;
}): {
  trades: SimulatedBacktestTrade[];
  falseBreakoutsDetected: number;
  falseBreakoutsBlocked: number;
  falseBreakoutCounterfactualTrades: SimulatedBacktestTrade[];
  swrSignalsEvaluated: number;
} {
  const {
    asset,
    sorted,
    timeframeSeconds,
    durationMinutes,
    minConfidence,
    payoutPercent,
    stakeAmount,
    executionCostPerTrade,
    splitIndex,
    variant,
    commandCandleThresholds,
    multiIndicatorConfig,
    startBar,
    endBar,
    collectSwrCounterfactuals = false,
  } = params;

  const expBars = Math.max(1, Math.round((durationMinutes * 60) / Math.max(60, timeframeSeconds)));
  const minLookback =
    variant === 'ORIGINAL'
      ? 50
      : Math.min(
          sorted.length - expBars - 1,
          Math.max(
            50,
            multiIndicatorConfig?.minRequiredClosedCandles ??
              DEFAULT_MULTI_INDICATOR_CONFIG.minRequiredClosedCandles,
          ),
        );

  const loopStart = Math.max(50, startBar ?? minLookback);
  const loopEnd = Math.min(sorted.length - expBars, endBar ?? sorted.length - expBars);
  const simulated: SimulatedBacktestTrade[] = [];
  const falseBreakoutCounterfactualTrades: SimulatedBacktestTrade[] = [];
  let falseBreakoutsDetected = 0;
  let falseBreakoutsBlocked = 0;
  let swrSignalsEvaluated = 0;
  const windowStore = variant === 'COMPLETO' ? new AntiLossFlowWindowStore() : undefined;
  const strengthStore = variant === 'COMPLETO' ? new StrengthWeaknessWindowStore() : undefined;
  const expirationLabel = `${durationMinutes}m`;
  let nextAllowedBar = loopStart;

  for (let i = loopStart; i < loopEnd; i++) {
    if (i < nextAllowedBar) continue;
    // Strictly causal window up to index i (zero future lookahead, >= 600 bars when available)
    const windowStart = Math.max(0, i - 620);
    const windowCandles = sorted.slice(windowStart, i + 1);
    const triggerCandle = windowCandles[windowCandles.length - 1];
    const settlementCandle = sorted[i + expBars];
    if (!triggerCandle || !settlementCandle) continue;

    let dir: TradeDirection | 'AGUARDAR' = 'AGUARDAR';
    let strategyLabel = 'Multi-Indicadores';
    let contextLabel = 'MERCADO INDEFINIDO';
    let swrBreakoutClass: SwrBreakoutClass | undefined;
    let swrMovementClass: SwrMovementClass | undefined;

    if (variant === 'MULTI_INDICADORES') {
      const mi = evaluateMultiIndicatorEngine({
        closedCandles: windowCandles,
        timeframeSeconds,
        dataFresh: true,
        config: multiIndicatorConfig,
      });
      if (mi.approved && (mi.decision === 'CALL' || mi.decision === 'PUT')) {
        dir = mi.decision;
      }
      strategyLabel = `Multi-Indicadores (${mi.agreedFamiliesCount}/5)`;
      contextLabel = mi.regime;
    } else {
      const signal = analyzeMarketCandles({
        asset,
        candles: windowCandles,
        timeframeSeconds,
        durationMinutes,
        minConfidence,
        serverTimestampSec: triggerCandle.from + timeframeSeconds + 2,
        commandCandleThresholds,
        preferredStrategy: 'AUTO',
        antiLossWindowStore: windowStore,
        strengthWindowStore: strengthStore,
        engineVariant: variant,
        multiIndicatorConfig,
      });
      dir = signal.direction;
      strategyLabel =
        signal.internalModulesUsed?.[0] || signal.strategyUsed || 'A Lógica do Preço';
      contextLabel =
        signal.multiIndicators?.regime ||
        `${signal.priceAction.marketState} (${signal.logicaDoPreco.marketCycle})`;
      swrBreakoutClass = signal.strengthWeakness?.breakoutClass;
      swrMovementClass = signal.strengthWeakness?.movementClass;

      if (collectSwrCounterfactuals && signal.strengthWeakness) {
        swrSignalsEvaluated += 1;
        if (signal.strengthWeakness.falseBreakoutDetected) {
          falseBreakoutsDetected += 1;
          if (dir === 'AGUARDAR') {
            falseBreakoutsBlocked += 1;
          }
          const fakeDir: TradeDirection | null =
            signal.strengthWeakness.breakoutDirection === 'ALTA'
              ? 'CALL'
              : signal.strengthWeakness.breakoutDirection === 'BAIXA'
                ? 'PUT'
                : null;
          if (fakeDir) {
            const cfSettled = settleSimulatedOutcome(
              fakeDir,
              triggerCandle.close,
              settlementCandle.close,
              stakeAmount,
              payoutPercent,
              executionCostPerTrade,
            );
            falseBreakoutCounterfactualTrades.push({
              barIndex: i,
              isOutOfSample: i >= splitIndex,
              strategyLabel: 'FALSA_QUEBRA_COUNTERFACTUAL',
              contextLabel,
              expirationLabel,
              swrBreakoutClass: 'FALSA QUEBRA',
              swrMovementClass,
              outcome: cfSettled.outcome,
              profit: cfSettled.profit,
            });
          }
        }
      }
    }

    if (dir !== 'CALL' && dir !== 'PUT') continue;

    const settled = settleSimulatedOutcome(
      dir,
      triggerCandle.close,
      settlementCandle.close,
      stakeAmount,
      payoutPercent,
      executionCostPerTrade,
    );

    simulated.push({
      barIndex: i,
      isOutOfSample: i >= splitIndex,
      strategyLabel,
      contextLabel,
      expirationLabel,
      swrBreakoutClass,
      swrMovementClass,
      outcome: settled.outcome,
      profit: settled.profit,
    });

    nextAllowedBar = i + expBars;
  }

  return {
    trades: simulated,
    falseBreakoutsDetected,
    falseBreakoutsBlocked,
    falseBreakoutCounterfactualTrades,
    swrSignalsEvaluated,
  };
}

function buildModelSummary(
  modelId: BacktestModelSummary['modelId'],
  modelName: string,
  trades: SimulatedBacktestTrade[],
): BacktestModelSummary {
  const allSum = summarizeTrades(trades);
  const valTrades = trades.filter((t) => t.isOutOfSample);
  const valSum = summarizeTrades(valTrades);
  return {
    modelId,
    modelName,
    totalTrades: allSum.trades,
    wins: allSum.wins,
    losses: allSum.losses,
    draws: allSum.draws,
    winRatePercent: allSum.winRatePercent,
    confidenceInterval95: allSum.confidenceInterval95,
    netProfit: allSum.netProfit,
    maxDrawdownPercent: allSum.maxDrawdownPercent,
    maxConsecutiveLosses: allSum.maxConsecutiveLosses,
    profitFactor: allSum.profitFactor,
    validationTrades: valSum.trades,
    validationWinRatePercent: valSum.winRatePercent,
    validationConfidenceInterval95: valSum.confidenceInterval95,
    validationNetProfit: valSum.netProfit,
    validationMaxDrawdownPercent: valSum.maxDrawdownPercent,
    validationMaxConsecutiveLosses: valSum.maxConsecutiveLosses,
    validationProfitFactor: valSum.profitFactor,
  };
}

function buildWalkForwardFolds(params: {
  sortedLength: number;
  trades: SimulatedBacktestTrade[];
  foldsCount?: number;
}): WalkForwardFoldMetric[] {
  const { sortedLength, trades, foldsCount = 4 } = params;
  if (sortedLength < 100) return [];
  const startOffset = Math.min(sortedLength - 1, 50);
  const usableSpan = Math.max(1, sortedLength - startOffset);
  const foldSize = Math.max(1, Math.floor(usableSpan / foldsCount));

  const folds: WalkForwardFoldMetric[] = [];
  for (let f = 0; f < foldsCount; f++) {
    const fStart = startOffset + f * foldSize;
    const fEnd = f === foldsCount - 1 ? sortedLength : fStart + foldSize;
    const foldTrades = trades.filter((t) => t.barIndex >= fStart && t.barIndex < fEnd);
    const sum = summarizeTrades(foldTrades);
    folds.push({
      foldIndex: f + 1,
      candlesCount: Math.max(0, fEnd - fStart),
      trades: sum.trades,
      wins: sum.wins,
      losses: sum.losses,
      winRatePercent: sum.winRatePercent,
      netProfit: sum.netProfit,
      profitFactor: sum.profitFactor,
      maxDrawdownPercent: sum.maxDrawdownPercent,
    });
  }
  return folds;
}

function runDevSensitivityChecks(params: {
  asset: string;
  devCandles: Candle[];
  timeframeSeconds: number;
  durationMinutes: number;
  minConfidence: number;
  payoutPercent: number;
  stakeAmount: number;
  executionCostPerTrade: number;
  commandCandleThresholds?: CommandCandleThresholds;
}): BacktestSensitivityEntry[] {
  const {
    asset,
    devCandles,
    timeframeSeconds,
    durationMinutes,
    minConfidence,
    payoutPercent,
    stakeAmount,
    executionCostPerTrade,
    commandCandleThresholds,
  } = params;

  const variants: Array<{ label: string; cfg: Partial<MultiIndicatorConfig> }> = [
    {
      label: 'Padrão Investigação (ADX >= 20 · ATR <= 2.0x · 3 Famílias)',
      cfg: { adxWeakMax: 20, atrAbnormalMultiplier: 2.0, minIndependentFamilies: 3 },
    },
    {
      label: 'Filtro ADX Mais Restritivo (ADX >= 23 · ATR <= 1.8x)',
      cfg: { adxWeakMax: 23, atrAbnormalMultiplier: 1.8, minIndependentFamilies: 3 },
    },
    {
      label: 'Confluência Estreita (4 Famílias · ADX >= 20)',
      cfg: { adxWeakMax: 20, atrAbnormalMultiplier: 2.0, minIndependentFamilies: 4 },
    },
  ];

  return variants.map((v) => {
    const sim = simulateVariant({
      asset,
      sorted: devCandles,
      timeframeSeconds,
      durationMinutes,
      minConfidence,
      payoutPercent,
      stakeAmount,
      executionCostPerTrade,
      splitIndex: devCandles.length,
      variant: 'MULTI_INDICADORES',
      commandCandleThresholds,
      multiIndicatorConfig: v.cfg,
    });
    const sum = summarizeTrades(sim.trades);
    return {
      label: v.label,
      timeframeSeconds,
      trades: sum.trades,
      winRatePercent: sum.winRatePercent,
      netProfit: sum.netProfit,
      profitFactor: sum.profitFactor,
      maxDrawdownPercent: sum.maxDrawdownPercent,
    };
  });
}

/**
 * Legacy naive baseline signal used strictly as a comparison benchmark without lookahead.
 */
function legacyBaselineDirection(windowCandles: Candle[]): TradeDirection | 'AGUARDAR' {
  if (windowCandles.length < 20) return 'AGUARDAR';
  const last = windowCandles[windowCandles.length - 1];
  const prior = windowCandles.slice(-20, -1);
  const simpleHigh = Math.max(...prior.map((c) => c.max));
  const simpleLow = Math.min(...prior.map((c) => c.min));
  const span = Math.max(1e-9, simpleHigh - simpleLow);
  if (last.min <= simpleLow + span * 0.12 && last.close > last.open) return 'CALL';
  if (last.max >= simpleHigh - span * 0.12 && last.close < last.open) return 'PUT';
  return 'AGUARDAR';
}

export function runCandleBacktest(params: {
  asset: string;
  candles: Candle[];
  timeframeSeconds: number;
  durationMinutes: number;
  minConfidence: number;
  payoutPercent?: number;
  stakeAmount?: number;
  executionCostPerTrade?: number;
  strategyFilter?: StrategyId;
  commandCandleThresholds?: CommandCandleThresholds;
  multiIndicatorConfig?: Partial<MultiIndicatorConfig>;
}): BacktestReport {
  const {
    asset,
    candles,
    timeframeSeconds,
    durationMinutes,
    minConfidence,
    payoutPercent = 85,
    stakeAmount = 2,
    executionCostPerTrade = 0.04,
    commandCandleThresholds,
    multiIndicatorConfig,
  } = params;

  const sorted = [...candles].sort((a, b) => a.from - b.from);
  const expBars = Math.max(1, Math.round((durationMinutes * 60) / Math.max(60, timeframeSeconds)));
  const splitIndex = Math.floor(sorted.length * 0.7);
  const requiredCandles =
    multiIndicatorConfig?.minRequiredClosedCandles ??
    DEFAULT_MULTI_INDICATOR_CONFIG.minRequiredClosedCandles;

  // Executar os 3 modelos cronologicamente sobre os mesmos dados reais sem lookahead:
  // Modelo A (Original), Modelo B (Multi-Indicadores), Modelo C (Completo + Força/Fraqueza/Reversão)
  const simA = simulateVariant({
    asset,
    sorted,
    timeframeSeconds,
    durationMinutes,
    minConfidence,
    payoutPercent,
    stakeAmount,
    executionCostPerTrade,
    splitIndex,
    variant: 'ORIGINAL',
    commandCandleThresholds,
  });

  const simB = simulateVariant({
    asset,
    sorted,
    timeframeSeconds,
    durationMinutes,
    minConfidence,
    payoutPercent,
    stakeAmount,
    executionCostPerTrade,
    splitIndex,
    variant: 'MULTI_INDICADORES',
    commandCandleThresholds,
    multiIndicatorConfig,
  });

  const simC = simulateVariant({
    asset,
    sorted,
    timeframeSeconds,
    durationMinutes,
    minConfidence,
    payoutPercent,
    stakeAmount,
    executionCostPerTrade,
    splitIndex,
    variant: 'COMPLETO',
    commandCandleThresholds,
    multiIndicatorConfig,
    collectSwrCounterfactuals: true,
  });

  const tradesA = simA.trades;
  const tradesB = simB.trades;
  const tradesC = simC.trades;

  const modelA = buildModelSummary('MODELO_A_ORIGINAL', 'Modelo A — Motor Original', tradesA);
  const modelB = buildModelSummary('MODELO_B_MULTI_INDICADORES', 'Modelo B — Multi-Indicadores', tradesB);
  const modelC = buildModelSummary('MODELO_C_COMPLETO', 'Modelo C — Completo (Multi-Indicadores + Força/Reversão + Anti Loss Flow + Lógica)', tradesC);

  const devTradesC = tradesC.filter((t) => !t.isOutOfSample);
  const valTradesC = tradesC.filter((t) => t.isOutOfSample);

  const overall = summarizeTrades(tradesC);
  const inSampleSummary = summarizeTrades(devTradesC);
  const outSampleSummary = summarizeTrades(valTradesC);

  // Métricas específicas do Motor de Força, Fraqueza & Reversão
  const confirmedBreakoutTrades = tradesC.filter((t) => t.swrBreakoutClass === 'ROMPIMENTO CONFIRMADO');
  const confirmedBreakoutSum = summarizeTrades(confirmedBreakoutTrades);
  const continuationTrades = tradesC.filter((t) => t.swrMovementClass === 'CONTINUAÇÃO');
  const continuationSum = summarizeTrades(continuationTrades);
  const reversalTrades = tradesC.filter((t) => t.swrMovementClass === 'REVERSÃO');
  const reversalSum = summarizeTrades(reversalTrades);
  const fakeCfSum = summarizeTrades(simC.falseBreakoutCounterfactualTrades);

  const strengthWeaknessMetrics: SwrBacktestMetrics = {
    totalSignalsEvaluated: simC.swrSignalsEvaluated,
    confirmedBreakouts: {
      trades: confirmedBreakoutSum.trades,
      wins: confirmedBreakoutSum.wins,
      losses: confirmedBreakoutSum.losses,
      winRatePercent: confirmedBreakoutSum.winRatePercent,
      netProfit: confirmedBreakoutSum.netProfit,
    },
    falseBreakouts: {
      detectedCount: simC.falseBreakoutsDetected,
      blockedCount: simC.falseBreakoutsBlocked,
      counterfactualTrades: fakeCfSum.trades,
      counterfactualWins: fakeCfSum.wins,
      counterfactualLosses: fakeCfSum.losses,
      counterfactualWinRatePercent: fakeCfSum.winRatePercent,
      counterfactualNetProfit: fakeCfSum.netProfit,
    },
    continuations: {
      trades: continuationSum.trades,
      wins: continuationSum.wins,
      losses: continuationSum.losses,
      winRatePercent: continuationSum.winRatePercent,
      netProfit: continuationSum.netProfit,
    },
    reversals: {
      trades: reversalSum.trades,
      wins: reversalSum.wins,
      losses: reversalSum.losses,
      winRatePercent: reversalSum.winRatePercent,
      netProfit: reversalSum.netProfit,
    },
    byExpiration: groupBucket(tradesC, (t) => t.expirationLabel),
    trainVsValidationNote: `Treino 70% (${inSampleSummary.trades} ops · WR ${inSampleSummary.winRatePercent}%) vs Validação OOS 30% (${outSampleSummary.trades} ops · WR ${outSampleSummary.winRatePercent}%).`,
  };

  // Walk-forward cronológico em janelas sucessivas
  const walkForwardFolds = buildWalkForwardFolds({
    sortedLength: sorted.length,
    trades: tradesC,
    foldsCount: 4,
  });

  // Testes de sensibilidade executados EXCLUSIVAMENTE nos dados de desenvolvimento (70%) — nunca otimizar na validação (30%)
  const devCandles = sorted.slice(0, splitIndex);
  const sensitivityChecks =
    devCandles.length > requiredCandles + expBars + 5
      ? runDevSensitivityChecks({
          asset,
          devCandles,
          timeframeSeconds,
          durationMinutes,
          minConfidence,
          payoutPercent,
          stakeAmount,
          executionCostPerTrade,
          commandCandleThresholds,
        })
      : [];

  const conclusive = outSampleSummary.trades >= MIN_VALIDATION_TRADES_CONCLUSIVE;
  const highPrecisionValidated =
    conclusive &&
    outSampleSummary.winRatePercent >= 56 &&
    outSampleSummary.profitFactor >= 1.15;

  let validationNote = '';
  if (sorted.length < requiredCandles + expBars + 5) {
    validationNote = `Resultados ainda NÃO são conclusivos: histórico com ${sorted.length} velas é inferior ao mínimo de ${requiredCandles} velas fechadas exigido para estabilizar EMA 50 e ADX 14 (validação OOS: ${outSampleSummary.trades}/${MIN_VALIDATION_TRADES_CONCLUSIVE} operações).`;
  } else if (!conclusive) {
    validationNote = `Resultados ainda NÃO são conclusivos: amostra de validação Out-of-Sample (30%) possui ${outSampleSummary.trades}/${MIN_VALIDATION_TRADES_CONCLUSIVE} operações mínimas exigidas (Win Rate ${outSampleSummary.winRatePercent}% · IC 95% [${outSampleSummary.confidenceInterval95.lowPercent}%–${outSampleSummary.confidenceInterval95.highPercent}%] · PF ${outSampleSummary.profitFactor}).`;
  } else {
    validationNote = `Validação conclusiva (${outSampleSummary.trades} operações OOS >= ${MIN_VALIDATION_TRADES_CONCLUSIVE}): Win Rate ${outSampleSummary.winRatePercent}% (IC 95% [${outSampleSummary.confidenceInterval95.lowPercent}%–${outSampleSummary.confidenceInterval95.highPercent}%]) · Profit Factor ${outSampleSummary.profitFactor} · Drawdown máx ${outSampleSummary.maxDrawdownPercent}%.`;
  }

  return {
    id: crypto.randomUUID(),
    asset,
    timeframeSeconds,
    durationMinutes,
    strategyFilter: 'AUTO',
    candlesTotal: sorted.length,
    inSampleCandles: Math.max(0, splitIndex),
    outOfSampleCandles: Math.max(0, sorted.length - splitIndex),
    overallWinRatePercent: overall.winRatePercent,
    totalTrades: overall.trades,
    wins: overall.wins,
    losses: overall.losses,
    draws: overall.draws,
    netProfit: overall.netProfit,
    maxDrawdownPercent: overall.maxDrawdownPercent,
    maxConsecutiveLosses: overall.maxConsecutiveLosses,
    profitFactor: overall.profitFactor,
    avgRiskReward: Number((payoutPercent / 100).toFixed(2)),
    inSampleMetrics: {
      trades: inSampleSummary.trades,
      winRatePercent: inSampleSummary.winRatePercent,
      netProfit: inSampleSummary.netProfit,
      profitFactor: inSampleSummary.profitFactor,
    },
    outOfSampleMetrics: {
      trades: outSampleSummary.trades,
      winRatePercent: outSampleSummary.winRatePercent,
      netProfit: outSampleSummary.netProfit,
      profitFactor: outSampleSummary.profitFactor,
      maxDrawdownPercent: outSampleSummary.maxDrawdownPercent,
      confidenceInterval95: outSampleSummary.confidenceInterval95,
      maxConsecutiveLosses: outSampleSummary.maxConsecutiveLosses,
    },
    byStrategy: groupBucket(tradesC, (t) => t.strategyLabel),
    byContext: groupBucket(tradesC, (t) => t.contextLabel),
    modelComparison: {
      modeloA: modelA,
      modeloB: modelB,
      modeloC: modelC,
    },
    walkForwardFolds,
    sensitivityChecks,
    minValidationTradesRequired: MIN_VALIDATION_TRADES_CONCLUSIVE,
    conclusive,
    highPrecisionValidated,
    validationNote,
    strengthWeaknessMetrics,
    generatedAt: Date.now(),
  };
}

export function compareBaselineVsImprovedBacktest(params: {
  asset: string;
  candles: Candle[];
  timeframeSeconds: number;
  durationMinutes: number;
  minConfidence: number;
  payoutPercent?: number;
  stakeAmount?: number;
  executionCostPerTrade?: number;
}): {
  baseline: {
    trades: number;
    wins: number;
    losses: number;
    winRatePercent: number;
    netProfit: number;
    profitFactor: number;
  };
  improved: BacktestReport;
} {
  const {
    asset,
    candles,
    timeframeSeconds,
    durationMinutes,
    minConfidence,
    payoutPercent = 85,
    stakeAmount = 2,
    executionCostPerTrade = 0.04,
  } = params;

  const sorted = [...candles].sort((a, b) => a.from - b.from);
  const minLookback = 50;
  const expBars = Math.max(1, Math.round((durationMinutes * 60) / Math.max(60, timeframeSeconds)));
  const baselineTrades: SimulatedBacktestTrade[] = [];
  let nextAllowed = minLookback;

  for (let i = minLookback; i < sorted.length - expBars; i++) {
    if (i < nextAllowed) continue;
    const windowCandles = sorted.slice(Math.max(0, i - 110), i + 1);
    const dir = legacyBaselineDirection(windowCandles);
    if (dir === 'AGUARDAR') continue;

    const settled = settleSimulatedOutcome(
      dir,
      sorted[i].close,
      sorted[i + expBars].close,
      stakeAmount,
      payoutPercent,
      executionCostPerTrade,
    );

    baselineTrades.push({
      barIndex: i,
      isOutOfSample: false,
      strategyLabel: 'BASELINE_ANTERIOR',
      contextLabel: 'BASELINE',
      expirationLabel: `${durationMinutes}m`,
      outcome: settled.outcome,
      profit: settled.profit,
    });
    nextAllowed = i + expBars;
  }

  const baseSum = summarizeTrades(baselineTrades);
  const improved = runCandleBacktest({
    asset,
    candles: sorted,
    timeframeSeconds,
    durationMinutes,
    minConfidence,
    payoutPercent,
    stakeAmount,
    executionCostPerTrade,
  });

  return {
    baseline: {
      trades: baseSum.trades,
      wins: baseSum.wins,
      losses: baseSum.losses,
      winRatePercent: baseSum.winRatePercent,
      netProfit: baseSum.netProfit,
      profitFactor: baseSum.profitFactor,
    },
    improved,
  };
}

export function runMultiExpirationBacktestComparison(params: {
  asset: string;
  candles: Candle[];
  timeframeSeconds: number;
  expirationsMinutes: number[];
  minConfidence: number;
  payoutPercent?: number;
  stakeAmount?: number;
  executionCostPerTrade?: number;
}): Array<{
  durationMinutes: number;
  report: BacktestReport;
}> {
  const {
    asset,
    candles,
    timeframeSeconds,
    expirationsMinutes,
    minConfidence,
    payoutPercent,
    stakeAmount,
    executionCostPerTrade,
  } = params;

  return expirationsMinutes.map((durationMinutes) => ({
    durationMinutes,
    report: runCandleBacktest({
      asset,
      candles,
      timeframeSeconds,
      durationMinutes,
      minConfidence,
      payoutPercent,
      stakeAmount,
      executionCostPerTrade,
    }),
  }));
}
