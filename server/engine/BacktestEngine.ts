import crypto from 'node:crypto';
import type {
  BacktestBucketMetric,
  BacktestReport,
  Candle,
  CommandCandleThresholds,
  StrategyId,
  TradeDirection,
} from '../../shared/types.ts';
import { analyzeMarketCandles } from './TechnicalAnalysis.ts';

interface SimulatedBacktestTrade {
  barIndex: number;
  isOutOfSample: boolean;
  strategyLabel: string;
  contextLabel: string;
  outcome: 'WIN' | 'LOSS' | 'EQUAL';
  profit: number;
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
  netProfit: number;
  maxDrawdownPercent: number;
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

  for (const t of trades) {
    if (t.outcome === 'WIN') {
      wins += 1;
      grossProfit += Math.max(0, t.profit);
    } else if (t.outcome === 'LOSS') {
      losses += 1;
      grossLoss += Math.abs(Math.min(0, t.profit));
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
    netProfit,
    maxDrawdownPercent: Number(maxDd.toFixed(2)),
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

/**
 * Legacy naive baseline signal (pre-upgrade Price Action heuristic: simple high/low band touch + single candle color)
 * used strictly as a comparison benchmark on identical datasets without lookahead.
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
  } = params;

  const sorted = [...candles].sort((a, b) => a.from - b.from);
  const minLookback = 50;
  const expBars = Math.max(1, Math.round((durationMinutes * 60) / Math.max(60, timeframeSeconds)));
  const splitIndex = Math.floor(sorted.length * 0.7);

  const simulated: SimulatedBacktestTrade[] = [];
  let nextAllowedBar = minLookback;

  for (let i = minLookback; i < sorted.length - expBars; i++) {
    if (i < nextAllowedBar) continue;
    // Strictly causal slice [..i] (zero future lookahead)
    const windowCandles = sorted.slice(Math.max(0, i - 110), i + 1);
    const triggerCandle = windowCandles[windowCandles.length - 1];
    const settlementCandle = sorted[i + expBars];

    const signal = analyzeMarketCandles({
      asset,
      candles: windowCandles,
      timeframeSeconds,
      durationMinutes,
      minConfidence,
      serverTimestampSec: triggerCandle.from + timeframeSeconds + 2,
      commandCandleThresholds,
      preferredStrategy: 'AUTO',
    });

    if (signal.direction !== 'CALL' && signal.direction !== 'PUT') {
      continue;
    }

    const entry = triggerCandle.close;
    const close = settlementCandle.close;
    let outcome: SimulatedBacktestTrade['outcome'] = 'EQUAL';
    if (signal.direction === 'CALL') {
      outcome = close > entry ? 'WIN' : close < entry ? 'LOSS' : 'EQUAL';
    } else {
      outcome = close < entry ? 'WIN' : close > entry ? 'LOSS' : 'EQUAL';
    }

    const rawProfit =
      outcome === 'WIN'
        ? stakeAmount * (payoutPercent / 100)
        : outcome === 'LOSS'
          ? -stakeAmount
          : 0;
    const profit = Number((rawProfit - executionCostPerTrade).toFixed(2));

    simulated.push({
      barIndex: i,
      isOutOfSample: i >= splitIndex,
      strategyLabel: signal.internalModulesUsed?.[0] || signal.strategyUsed || 'A Lógica do Preço',
      contextLabel: signal.wyckoff?.phaseLabel
        ? `${signal.priceAction.marketState} (${signal.wyckoff.phase})`
        : signal.priceAction.marketState,
      outcome,
      profit,
    });

    // Avoid overlapping entries inside the same expiration window
    nextAllowedBar = i + expBars;
  }

  const inSampleTrades = simulated.filter((t) => !t.isOutOfSample);
  const outOfSampleTrades = simulated.filter((t) => t.isOutOfSample);

  const overall = summarizeTrades(simulated);
  const inSampleSummary = summarizeTrades(inSampleTrades);
  const outSampleSummary = summarizeTrades(outOfSampleTrades);

  const highPrecisionValidated =
    outSampleSummary.trades >= 30 && outSampleSummary.winRatePercent >= 97;

  let validationNote = '';
  if (sorted.length < minLookback + expBars + 5) {
    validationNote = `Histórico curto (${sorted.length} velas): mínimo recomendado de 80+ velas para validação estatística.`;
  } else if (outSampleSummary.trades < 30) {
    validationNote = `Amostra Out-of-Sample atual (${outSampleSummary.trades} operações, Win Rate ${outSampleSummary.winRatePercent}%) inferior ao mínimo estatístico de 30 operações.`;
  } else if (!highPrecisionValidated) {
    validationNote = `Win Rate Out-of-Sample empírico de ${outSampleSummary.winRatePercent}% em ${outSampleSummary.trades} operações (Profit Factor ${outSampleSummary.profitFactor}).`;
  } else {
    validationNote = `Validado estatisticamente fora da amostra: ${outSampleSummary.winRatePercent}% em ${outSampleSummary.trades} operações (Profit Factor ${outSampleSummary.profitFactor}).`;
  }

  return {
    id: crypto.randomUUID(),
    asset,
    timeframeSeconds,
    durationMinutes,
    strategyFilter: 'AUTO',
    candlesTotal: sorted.length,
    inSampleCandles: Math.max(0, splitIndex - minLookback),
    outOfSampleCandles: Math.max(0, sorted.length - splitIndex),
    overallWinRatePercent: overall.winRatePercent,
    totalTrades: overall.trades,
    wins: overall.wins,
    losses: overall.losses,
    draws: overall.draws,
    netProfit: overall.netProfit,
    maxDrawdownPercent: overall.maxDrawdownPercent,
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
    },
    byStrategy: groupBucket(simulated, (t) => t.strategyLabel),
    byContext: groupBucket(simulated, (t) => t.contextLabel),
    highPrecisionValidated,
    validationNote,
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

    const entry = sorted[i].close;
    const close = sorted[i + expBars].close;
    const outcome: SimulatedBacktestTrade['outcome'] =
      dir === 'CALL'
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
    baselineTrades.push({
      barIndex: i,
      isOutOfSample: false,
      strategyLabel: 'BASELINE_ANTERIOR',
      contextLabel: 'BASELINE',
      outcome,
      profit: Number((rawProfit - executionCostPerTrade).toFixed(2)),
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
