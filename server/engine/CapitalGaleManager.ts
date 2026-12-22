import type {
  BotConfig,
  GaleConfig,
  GaleLevelPreview,
  GaleScheduleSummary,
  TradeRecord,
} from '../../shared/types.ts';

export const DEFAULT_GALE_CONFIG: GaleConfig = {
  enabled: false,
  maxLevels: 2,
  multiplier: 2,
};

export function normalizeGaleConfig(input?: Partial<GaleConfig> | null): GaleConfig {
  const enabled = Boolean(input?.enabled);
  const rawMaxLevels = Number(input?.maxLevels);
  const maxLevels = Number.isFinite(rawMaxLevels)
    ? Math.max(1, Math.min(5, Math.round(rawMaxLevels)))
    : DEFAULT_GALE_CONFIG.maxLevels;
  const rawMultiplier = Number(input?.multiplier);
  const multiplier = Number.isFinite(rawMultiplier)
    ? Math.max(1.1, Math.min(5, Number(rawMultiplier.toFixed(2))))
    : DEFAULT_GALE_CONFIG.multiplier;
  return {
    enabled,
    maxLevels,
    multiplier,
  };
}

export function normalizeMhiGaleConfig(input?: Partial<GaleConfig> | null): GaleConfig {
  const norm = normalizeGaleConfig(input);
  return {
    ...norm,
    maxLevels: Math.min(2, Math.max(1, norm.maxLevels)),
  };
}

export function calculateGaleSchedule(
  baseStake: number,
  galeInput?: Partial<GaleConfig> | null,
  currentLevel = 0,
  capReason?: string | null,
): GaleScheduleSummary {
  const safeBase = Number.isFinite(baseStake) && baseStake > 0 ? Number(baseStake.toFixed(2)) : 1;
  const config = normalizeGaleConfig(galeInput);

  if (!config.enabled) {
    return {
      enabled: false,
      maxLevels: config.maxLevels,
      multiplier: config.multiplier,
      currentLevel: 0,
      nextStake: safeBase,
      baseStake: safeBase,
      maxSequenceExposure: safeBase,
      levels: [{ level: 0, stake: safeBase, cumulativeExposure: safeBase }],
      capReason: capReason ?? null,
    };
  }

  const levels: GaleLevelPreview[] = [];
  let cumulative = 0;
  for (let level = 0; level <= config.maxLevels; level += 1) {
    const rawStake = safeBase * Math.pow(config.multiplier, level);
    const stake = Number(rawStake.toFixed(2));
    cumulative = Number((cumulative + stake).toFixed(2));
    levels.push({
      level,
      stake,
      cumulativeExposure: cumulative,
    });
  }

  const boundedLevel = Math.max(0, Math.min(config.maxLevels, Math.round(currentLevel)));
  const nextStake = levels[boundedLevel]?.stake ?? safeBase;

  return {
    enabled: true,
    maxLevels: config.maxLevels,
    multiplier: config.multiplier,
    currentLevel: boundedLevel,
    nextStake,
    baseStake: safeBase,
    maxSequenceExposure: cumulative,
    levels,
    capReason: capReason ?? null,
  };
}

export function resolveCurrentGaleLevelFromTrades(
  trades: TradeRecord[],
  galeInput?: Partial<GaleConfig> | null,
  sessionStartedAt?: number | null,
): number {
  const config = normalizeGaleConfig(galeInput);
  if (!config.enabled) {
    return 0;
  }

  const settled = trades
    .filter((t) => {
      if (t.status !== 'WIN' && t.status !== 'LOSS' && t.status !== 'EQUAL') {
        return false;
      }
      if (sessionStartedAt && t.openedAt < sessionStartedAt) {
        return false;
      }
      return true;
    })
    .sort((a, b) => (a.closedAt ?? a.openedAt) - (b.closedAt ?? b.openedAt));

  let level = 0;
  for (const t of settled) {
    if (t.status === 'WIN') {
      level = 0;
    } else if (t.status === 'LOSS') {
      const recordedLevel = Number.isFinite(Number(t.galeLevel)) ? Number(t.galeLevel) : level;
      if (recordedLevel >= config.maxLevels || level >= config.maxLevels) {
        level = 0;
      } else {
        level = recordedLevel + 1;
      }
    }
  }
  return level;
}

export function resolveNextGaleLevel(
  currentLevel: number,
  outcome: 'WIN' | 'LOSS' | 'EQUAL',
  galeInput?: Partial<GaleConfig> | null,
): number {
  const config = normalizeGaleConfig(galeInput);
  if (!config.enabled) {
    return 0;
  }
  if (outcome === 'WIN') {
    return 0;
  }
  if (outcome === 'LOSS') {
    return currentLevel >= config.maxLevels ? 0 : currentLevel + 1;
  }
  return Math.max(0, Math.min(config.maxLevels, currentLevel));
}

export function deduplicateTradesByBrokerId(trades: TradeRecord[]): TradeRecord[] {
  const byKey = new Map<string, TradeRecord>();
  const rank = (t: TradeRecord): number => {
    if (t.status === 'WIN' || t.status === 'LOSS' || t.status === 'EQUAL') return 4;
    if (t.status === 'REJECTED') return 3;
    if (t.status === 'OPEN') return 2;
    return 1;
  };
  for (const t of trades) {
    const rawKey = t.brokerOrderId || t.brokerPositionId || t.id;
    const key = String(rawKey).trim().replace(/^#/, '') || t.id;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, t);
      continue;
    }
    const rNew = rank(t);
    const rOld = rank(existing);
    if (
      rNew > rOld ||
      (rNew === rOld && (t.closedAt ?? t.openedAt) > (existing.closedAt ?? existing.openedAt))
    ) {
      byKey.set(key, t);
    }
  }
  return Array.from(byKey.values());
}

export function validateTradeFinancialIntegrity(t: TradeRecord): {
  valid: boolean;
  reason: string | null;
} {
  if (!Number.isFinite(t.amount) || t.amount <= 0 || t.amount >= 500_000) {
    return {
      valid: false,
      reason: `Valor investido inválido na operação #${t.brokerOrderId || t.id.slice(0, 8)} (${String(t.amount)}).`,
    };
  }
  if (t.status === 'WIN' || t.status === 'LOSS' || t.status === 'EQUAL') {
    if (!Number.isFinite(t.profit) || Math.abs(t.profit) >= 9_000_000 || Math.abs(t.profit) >= 500_000) {
      return {
        valid: false,
        reason: `Valor financeiro inválido ou sentinela detetado na operação #${t.brokerOrderId || t.id.slice(0, 8)} (${String(t.profit)}).`,
      };
    }
    if (t.status === 'WIN' && t.profit <= 0) {
      return {
        valid: false,
        reason: `Inconsistência financeira: operação #${t.brokerOrderId || t.id.slice(0, 8)} marcada como WIN com lucro ${t.profit.toFixed(2)}.`,
      };
    }
    if (t.status === 'LOSS' && t.profit < -(t.amount + 0.05)) {
      return {
        valid: false,
        reason: `Inconsistência financeira: prejuízo (${t.profit.toFixed(2)}) excede o valor investido (${t.amount.toFixed(2)}) em #${t.brokerOrderId || t.id.slice(0, 8)}.`,
      };
    }
    if (t.status === 'EQUAL' && Math.abs(t.profit) > 0.05) {
      return {
        valid: false,
        reason: `Inconsistência financeira: empate com resultado ${t.profit.toFixed(2)} em #${t.brokerOrderId || t.id.slice(0, 8)}.`,
      };
    }
  }
  return { valid: true, reason: null };
}

export interface UnifiedSessionMetrics {
  dedupedTrades: TradeRecord[];
  sessionTrades: TradeRecord[];
  settledSession: TradeRecord[];
  openSession: TradeRecord[];
  rejectedSessionCount: number;
  investedSession: number;
  grossProfit: number;
  grossLoss: number;
  sessionProfitLoss: number;
  applicableCosts: number;
  sessionNetProfit: number;
  openExposureAmount: number;
  consecutiveLosses: number;
  financialDataInvalid: boolean;
  financialDataInvalidReason: string | null;
}

export function computeUnifiedSessionMetrics(params: {
  trades: TradeRecord[];
  sessionStartedAt: number;
  applicableCosts?: number;
  consecutiveLossStreakCursorMs?: number;
}): UnifiedSessionMetrics {
  const dedupedTrades = deduplicateTradesByBrokerId(params.trades);
  const applicableCosts = Number.isFinite(Number(params.applicableCosts))
    ? Math.max(0, Number(params.applicableCosts))
    : 0;

  const sessionAll = dedupedTrades.filter((t) => t.openedAt >= params.sessionStartedAt);
  const rejectedSessionCount = sessionAll.filter((t) => t.status === 'REJECTED').length;
  const sessionTrades = sessionAll.filter((t) => t.status !== 'REJECTED');
  const settledSession = sessionTrades
    .filter((t) => t.status === 'WIN' || t.status === 'LOSS' || t.status === 'EQUAL')
    .sort((a, b) => (a.closedAt ?? a.openedAt) - (b.closedAt ?? b.openedAt));
  const openSession = dedupedTrades.filter(
    (t) => t.status === 'OPEN' || t.status === 'PENDING' || t.status === 'UNKNOWN',
  );

  let grossProfit = 0;
  let grossLoss = 0;
  let investedSession = 0;
  let consecutiveLosses = 0;
  let financialDataInvalid = false;
  let financialDataInvalidReason: string | null = null;

  for (const t of sessionTrades) {
    if (Number.isFinite(t.amount) && t.amount > 0 && t.amount < 500_000) {
      investedSession += t.amount;
    }
  }

  const streakCursorMs = Number(params.consecutiveLossStreakCursorMs ?? 0);
  for (const t of settledSession) {
    const check = validateTradeFinancialIntegrity(t);
    if (!check.valid) {
      financialDataInvalid = true;
      financialDataInvalidReason = financialDataInvalidReason ?? check.reason;
      continue;
    }

    if (t.profit > 0) {
      grossProfit += t.profit;
    } else if (t.profit < 0) {
      grossLoss += Math.abs(t.profit);
    }

    const settledAt = t.closedAt ?? t.openedAt;
    if (streakCursorMs > 0 && settledAt < streakCursorMs) {
      continue;
    }
    if (t.status === 'LOSS') {
      consecutiveLosses += 1;
    } else if (t.status === 'WIN') {
      consecutiveLosses = 0;
    }
  }

  const openExposureAmount = Number(
    openSession
      .reduce(
        (sum, t) =>
          sum + (Number.isFinite(t.amount) && t.amount > 0 && t.amount < 500_000 ? t.amount : 0),
        0,
      )
      .toFixed(2),
  );

  const cleanGrossProfit = Number(grossProfit.toFixed(2));
  const cleanGrossLoss = Number(grossLoss.toFixed(2));
  const sessionProfitLoss = Number((cleanGrossProfit - cleanGrossLoss).toFixed(2));
  const sessionNetProfit = Number((sessionProfitLoss - applicableCosts).toFixed(2));

  return {
    dedupedTrades,
    sessionTrades,
    settledSession,
    openSession,
    rejectedSessionCount,
    investedSession: Number(investedSession.toFixed(2)),
    grossProfit: cleanGrossProfit,
    grossLoss: cleanGrossLoss,
    sessionProfitLoss,
    applicableCosts,
    sessionNetProfit,
    openExposureAmount,
    consecutiveLosses,
    financialDataInvalid,
    financialDataInvalidReason,
  };
}

export interface CapitalGuardEvaluation {
  allowed: boolean;
  shouldAutoStop: boolean;
  financialDataInvalid: boolean;
  financialDataInvalidReason: string | null;
  goalReached: boolean;
  goalReachedLabel: 'META ATINGIDA' | null;
  lossLimitReached: boolean;
  consecutiveLossReached: boolean;
  maxDailyTradesReached: boolean;
  maxConcurrentReached: boolean;
  insufficientBalance: boolean;
  exposureLimitReached: boolean;
  galeRiskCapReached: boolean;
  stopReason: string | null;
  blockReason: string | null;
  nextStake: number;
  currentGaleLevel: number;
  galeState: GaleScheduleSummary;
  sessionGrossProfit: number;
  sessionGrossLoss: number;
  sessionProfitLoss: number;
  applicableCosts: number;
  sessionNetProfit: number;
  dailyProfitRemaining: number;
  dailyLossRemaining: number;
  consecutiveLosses: number;
  openTradesCount: number;
  openExposureAmount: number;
  sessionTradesCount: number;
}

export function evaluateCapitalEntryGuard(params: {
  config: BotConfig;
  trades: TradeRecord[];
  sessionStartedAt: number;
  availableBalance: number | null;
  applicableCosts?: number;
  currentGaleLevel?: number;
  consecutiveLossStreakCursorMs?: number;
}): CapitalGuardEvaluation {
  const { config, trades, sessionStartedAt, availableBalance } = params;
  const galeConfig = normalizeGaleConfig(config.galeConfig);

  const metrics = computeUnifiedSessionMetrics({
    trades,
    sessionStartedAt,
    applicableCosts: params.applicableCosts,
    consecutiveLossStreakCursorMs: params.consecutiveLossStreakCursorMs,
  });

  let financialDataInvalid = metrics.financialDataInvalid;
  let financialDataInvalidReason = metrics.financialDataInvalidReason;

  if (
    availableBalance !== null &&
    (!Number.isFinite(availableBalance) || availableBalance < -0.01 || availableBalance >= 1_000_000_000)
  ) {
    financialDataInvalid = true;
    financialDataInvalidReason = `Saldo disponível inválido reportado (${String(availableBalance)}).`;
  }

  const profitTarget = Number.isFinite(config.dailyProfitTarget) ? config.dailyProfitTarget : 0;
  const lossLimit = Number.isFinite(config.dailyLossLimit) ? config.dailyLossLimit : 0;

  const derivedLevel =
    params.currentGaleLevel !== undefined
      ? galeConfig.enabled
        ? Math.max(0, Math.min(galeConfig.maxLevels, params.currentGaleLevel))
        : 0
      : resolveCurrentGaleLevelFromTrades(metrics.dedupedTrades, galeConfig, sessionStartedAt);

  let galeSchedule = calculateGaleSchedule(config.stakeAmount, galeConfig, derivedLevel);
  const nextStake = galeSchedule.nextStake;

  if (financialDataInvalid) {
    const unavailableReason = `ESTADO FINANCEIRO INDISPONÍVEL: ${financialDataInvalidReason || 'dados financeiros inválidos ou inconsistentes detetados'}`;
    return {
      allowed: false,
      shouldAutoStop: false,
      financialDataInvalid: true,
      financialDataInvalidReason: financialDataInvalidReason || 'Dados financeiros inválidos ou inconsistentes.',
      goalReached: false,
      goalReachedLabel: null,
      lossLimitReached: false,
      consecutiveLossReached: false,
      maxDailyTradesReached: false,
      maxConcurrentReached: false,
      insufficientBalance: false,
      exposureLimitReached: false,
      galeRiskCapReached: false,
      stopReason: null,
      blockReason: unavailableReason,
      nextStake,
      currentGaleLevel: derivedLevel,
      galeState: galeSchedule,
      sessionGrossProfit: metrics.grossProfit,
      sessionGrossLoss: metrics.grossLoss,
      sessionProfitLoss: metrics.sessionProfitLoss,
      applicableCosts: metrics.applicableCosts,
      sessionNetProfit: metrics.sessionNetProfit,
      dailyProfitRemaining: profitTarget,
      dailyLossRemaining: lossLimit,
      consecutiveLosses: metrics.consecutiveLosses,
      openTradesCount: metrics.openSession.length,
      openExposureAmount: metrics.openExposureAmount,
      sessionTradesCount: metrics.sessionTrades.length,
    };
  }

  const {
    grossProfit,
    grossLoss,
    sessionProfitLoss,
    applicableCosts,
    sessionNetProfit,
    openSession,
    openExposureAmount,
    consecutiveLosses,
    sessionTrades,
  } = metrics;

  const dailyProfitRemaining = profitTarget > 0 ? Math.max(0, Number((profitTarget - sessionNetProfit).toFixed(2))) : 0;
  const dailyLossRemaining =
    lossLimit > 0 ? Math.max(0, Number((lossLimit - Math.max(0, -sessionNetProfit)).toFixed(2))) : 0;

  const sessionActiveCount = sessionTrades.length;

  const goalReached = profitTarget > 0 && sessionNetProfit >= profitTarget;
  const lossLimitReached = lossLimit > 0 && sessionNetProfit <= -lossLimit;
  const maxDailyTradesReached = config.maxDailyTrades > 0 && sessionActiveCount >= config.maxDailyTrades;
  const consecutiveLossReached =
    config.maxConsecutiveLosses > 0 && consecutiveLosses >= config.maxConsecutiveLosses;
  const maxConcurrentReached =
    config.maxConcurrentTrades > 0 && openSession.length >= config.maxConcurrentTrades;
  const insufficientBalance = availableBalance !== null && nextStake > availableBalance + 0.0001;
  const maxExposure = Number(config.maxExposureAmount ?? 0);
  const exposureLimitReached =
    Number.isFinite(maxExposure) && maxExposure > 0 && openExposureAmount + nextStake > maxExposure + 0.0001;
  const galeRiskCapReached =
    galeConfig.enabled &&
    derivedLevel > 0 &&
    lossLimit > 0 &&
    nextStake > dailyLossRemaining + 0.0001;

  let stopReason: string | null = null;
  let blockReason: string | null = null;
  let shouldAutoStop = false;

  if (goalReached) {
    shouldAutoStop = true;
    stopReason = `META ATINGIDA · Lucro líquido da sessão (${sessionNetProfit.toFixed(2)}) atingiu a meta de ${profitTarget.toFixed(2)}.`;
    blockReason = stopReason;
  } else if (lossLimitReached) {
    shouldAutoStop = true;
    stopReason = `Limite de perda da sessão atingido (${sessionNetProfit.toFixed(2)} / -${lossLimit.toFixed(2)}).`;
    blockReason = stopReason;
  } else if (maxDailyTradesReached) {
    shouldAutoStop = true;
    stopReason = `Limite máximo de operações da sessão atingido (${sessionActiveCount}/${config.maxDailyTrades}).`;
    blockReason = stopReason;
  } else if (consecutiveLossReached) {
    shouldAutoStop = true;
    stopReason = `Limite de perdas consecutivas atingido (${consecutiveLosses}/${config.maxConsecutiveLosses}).`;
    blockReason = stopReason;
  } else if (galeRiskCapReached) {
    blockReason = `Gale Nível ${derivedLevel} (${nextStake.toFixed(2)}) excede o limite de perda restante (${dailyLossRemaining.toFixed(2)}).`;
    galeSchedule = { ...galeSchedule, capReason: blockReason };
  } else if (insufficientBalance) {
    blockReason = `Saldo disponível (${availableBalance?.toFixed(2)}) insuficiente para entrada (${nextStake.toFixed(2)}).`;
    galeSchedule = { ...galeSchedule, capReason: blockReason };
  } else if (maxConcurrentReached) {
    blockReason = `Limite de operações simultâneas atingido (${openSession.length}/${config.maxConcurrentTrades}).`;
  } else if (exposureLimitReached) {
    blockReason =
      openExposureAmount > 0
        ? `Exposição aberta (${openExposureAmount.toFixed(2)} + entrada ${nextStake.toFixed(2)} = ${(openExposureAmount + nextStake).toFixed(2)}) excede a exposição máxima configurada (${maxExposure.toFixed(2)}).`
        : `Incompatibilidade de risco: entrada configurada (${nextStake.toFixed(2)}) excede a exposição máxima configurada (${maxExposure.toFixed(2)}). O valor de entrada não foi alterado.`;
  }

  return {
    allowed: !blockReason,
    shouldAutoStop,
    financialDataInvalid: false,
    financialDataInvalidReason: null,
    goalReached,
    goalReachedLabel: goalReached ? 'META ATINGIDA' : null,
    lossLimitReached,
    consecutiveLossReached,
    maxDailyTradesReached,
    maxConcurrentReached,
    insufficientBalance,
    exposureLimitReached,
    galeRiskCapReached,
    stopReason,
    blockReason,
    nextStake,
    currentGaleLevel: derivedLevel,
    galeState: galeSchedule,
    sessionGrossProfit: grossProfit,
    sessionGrossLoss: grossLoss,
    sessionProfitLoss,
    applicableCosts,
    sessionNetProfit,
    dailyProfitRemaining,
    dailyLossRemaining,
    consecutiveLosses,
    openTradesCount: openSession.length,
    openExposureAmount,
    sessionTradesCount: sessionActiveCount,
  };
}

