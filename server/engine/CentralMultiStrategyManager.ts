import crypto from 'node:crypto';
import {
  isPrimaryStrategyId,
  type AccountMode,
  type AssetMarketInfo,
  type CentralManagerDecision,
  type ConcreteStrategyId,
  type IndependentStrategyAnalysis,
  type StrategyPerformanceMetric,
  type TradeDirection,
} from '../../shared/types.ts';
import { getStrategyDisplayName } from '../db/database.ts';

export interface CentralRiskConfig {
  maxSimultaneousTrades: number;
  minScore?: number; // Informativo apenas — não bloqueia estratégias válidas
  stopLossUsd: number;
  takeProfitUsd: number;
  minBalanceUsd: number;
  minPayoutPercent: number;
  currentBalanceUsd: number;
  sessionProfitUsd: number;
  openTradesCount: number;
  openPositionsPerAsset: Record<string, number>;
}

export interface StrategyExecutionAudit {
  signalId: string;
  userKey?: string;
  accountMode?: AccountMode;
  strategyId: ConcreteStrategyId;
  strategyName: string;
  asset: string;
  direction: TradeDirection;
  score: number;
  candleTime: number;
  executionDecision: 'EXECUTAR' | 'BLOQUEAR_RISCO' | 'BLOQUEAR_CONFLITO' | 'BLOQUEAR_DUPLICADO' | 'BLOQUEAR_INDISPONIVEL' | 'REJEITADO_PONTUACAO';
  reason: string;
  timestamp: number;
}

interface InternalStrategyStat {
  strategyId: ConcreteStrategyId;
  totalSignals: number;
  authorizedSignals: number;
  executedTrades: number;
  wins: number;
  losses: number;
  draws: number;
  rejected: number;
  netProfit: number;
  grossProfit: number;
  grossLoss: number;
  scoreSum: number;
}

export class CentralMultiStrategyManager {
  private executedSignalsMap = new Map<string, number>(); // key: `${userKey}:${accountMode}:${asset}:${candleTime}:${duration}` -> timestamp
  private auditLog: StrategyExecutionAudit[] = [];
  private strategyStats = new Map<string, InternalStrategyStat>(); // key: `${userKey}:${accountMode}:${strategyId}`

  constructor() {
    this.cleanExpiredExecutionKeys();
  }

  private buildExecutionKey(
    userKey: string,
    accountMode: AccountMode,
    asset: string,
    candleTime: number,
    durationMinutes: number,
  ): string {
    return `${userKey}:${accountMode}:${asset}:${candleTime}:${durationMinutes}`;
  }

  private buildStatKey(userKey: string, accountMode: AccountMode, strategyId: ConcreteStrategyId): string {
    return `${userKey}:${accountMode}:${strategyId}`;
  }

  private cleanExpiredExecutionKeys() {
    const now = Date.now();
    for (const [key, ts] of this.executedSignalsMap.entries()) {
      if (now - ts > 300_000) { // 5 minutes retention
        this.executedSignalsMap.delete(key);
      }
    }
  }

  /**
   * Releases a previously reserved execution key when pre-order validation or the broker rejects an order,
   * so valid retries on the same candle are not falsely blocked for 5 minutes.
   */
  public releaseExecutionKey(params: {
    userKey: string;
    accountMode: AccountMode;
    asset: string;
    closedCandleTime: number;
    durationMinutes: number;
  }): void {
    const key = this.buildExecutionKey(
      params.userKey,
      params.accountMode,
      params.asset,
      params.closedCandleTime,
      params.durationMinutes,
    );
    this.executedSignalsMap.delete(key);
  }

  /**
   * Evaluates a batch of independent strategy signals for a single asset & candle.
   * Performs strictly central risk, conflict, and duplicate management without global technical bias.
   */
  public evaluateSignalsForExecution(params: {
    signals: IndependentStrategyAnalysis[];
    riskConfig: CentralRiskConfig;
    assetInfo?: AssetMarketInfo | null;
    userKey: string;
    accountMode?: AccountMode;
    strategyAdaptiveAdjustments?: Partial<Record<ConcreteStrategyId, number>>;
    excludedStrategyReasons?: Partial<Record<ConcreteStrategyId, string>>;
  }): CentralManagerDecision {
    const {
      signals,
      riskConfig,
      assetInfo,
      userKey,
      accountMode = 'PRACTICE',
      strategyAdaptiveAdjustments,
      excludedStrategyReasons,
    } = params;
    this.cleanExpiredExecutionKeys();

    // 1. Enforce strictly the 5 primary strategies as autonomous execution motors
    const primarySignals = signals.filter((sig) => isPrimaryStrategyId(sig.strategyId));

    // Record all incoming primary signals isolated by userKey and accountMode
    for (const sig of primarySignals) {
      this.recordIncomingSignal(sig, userKey, accountMode);
    }

    const refSignal = primarySignals[0] ?? signals[0];
    const resolvedAsset = refSignal?.asset ?? '';

    // Gather critical non-overrideable blockers for transparent reporting
    const criticalBlockers: string[] = [];
    if (assetInfo && !assetInfo.isOpen) {
      criticalBlockers.push(`Ativo ${resolvedAsset} está fechado na corretora.`);
    } else if (assetInfo) {
      const rawPayout =
        assetInfo.payoutPercent ??
        assetInfo.turboPayoutPercent ??
        assetInfo.binaryPayoutPercent ??
        assetInfo.digitalPayoutPercent ??
        null;
      const minPayout = Number.isFinite(riskConfig.minPayoutPercent) ? riskConfig.minPayoutPercent : 0;
      if (rawPayout !== null && rawPayout > 0 && minPayout > 0 && rawPayout < minPayout) {
        criticalBlockers.push(`Payout do ativo ${resolvedAsset} (${rawPayout}%) inferior ao mínimo configurado (${minPayout}%).`);
      }
    }
    if (riskConfig.currentBalanceUsd <= 0 || riskConfig.currentBalanceUsd < riskConfig.minBalanceUsd) {
      criticalBlockers.push(
        `Saldo insuficiente (${riskConfig.currentBalanceUsd.toFixed(2)} < mínimo ${riskConfig.minBalanceUsd.toFixed(2)}).`,
      );
    }
    if (riskConfig.stopLossUsd > 0 && riskConfig.sessionProfitUsd <= -Math.abs(riskConfig.stopLossUsd)) {
      criticalBlockers.push(
        `Limite de Stop Loss atingido (${riskConfig.sessionProfitUsd.toFixed(2)} <= -${Math.abs(riskConfig.stopLossUsd)}).`,
      );
    }
    if (riskConfig.takeProfitUsd > 0 && riskConfig.sessionProfitUsd >= riskConfig.takeProfitUsd) {
      criticalBlockers.push(`Meta da sessão alcançada (+${riskConfig.takeProfitUsd}).`);
    }
    if (
      Number.isFinite(riskConfig.maxSimultaneousTrades) &&
      riskConfig.maxSimultaneousTrades > 0 &&
      riskConfig.openTradesCount >= riskConfig.maxSimultaneousTrades
    ) {
      criticalBlockers.push(
        `Limite global de operações simultâneas atingido (${riskConfig.openTradesCount}/${riskConfig.maxSimultaneousTrades}).`,
      );
    }

    // Autonomous execution path:
    // Any of the 5 primary strategies that validates CALL or PUT under its own rules can execute
    // without waiting for majority votes, unanimity, or an > 85 score barrier.
    const validCandidates = primarySignals.filter(
      (s) => s.authorized && (s.direction === 'CALL' || s.direction === 'PUT'),
    );

    if (validCandidates.length === 0) {
      return {
        action: 'AGUARDAR',
        selectedSignal: null,
        conflictingSignals: [],
        allSignals: primarySignals,
        decisionSource: 'ESTRATEGIA_INDEPENDENTE',
        reason: 'Nenhuma das 5 estratégias principais identificou oportunidade válida segundo as suas próprias regras.',
        timestamp: Date.now(),
      };
    }

    const eligibleCandidates = excludedStrategyReasons
      ? validCandidates.filter((s) => !excludedStrategyReasons[s.strategyId])
      : validCandidates;

    if (eligibleCandidates.length === 0) {
      const firstExcluded = validCandidates[0];
      const shieldReason =
        (firstExcluded && excludedStrategyReasons?.[firstExcluded.strategyId]) ||
        'Contexto bloqueado por histórico estatístico comprovadamente desfavorável.';
      return {
        action: 'BLOQUEAR_RISCO',
        selectedSignal: firstExcluded ?? null,
        conflictingSignals: [],
        allSignals: primarySignals,
        decisionSource: 'ESTRATEGIA_INDEPENDENTE',
        reason: shieldReason,
        timestamp: Date.now(),
      };
    }

    const sortedCandidates = [...eligibleCandidates].sort((a, b) => {
      const adjA = strategyAdaptiveAdjustments?.[a.strategyId] ?? 0;
      const adjB = strategyAdaptiveAdjustments?.[b.strategyId] ?? 0;
      return b.score + adjB - (a.score + adjA);
    });
    const bestCandidate = sortedCandidates[0];
    const oppositeSuppressed =
      sortedCandidates.find((s) => s.direction !== bestCandidate.direction) ?? null;

    return this.verifyRiskAndSelect({
      selected: bestCandidate,
      suppressed: oppositeSuppressed,
      riskConfig,
      assetInfo,
      allSignals: primarySignals,
      userKey,
      accountMode,
      decisionSource: 'ESTRATEGIA_INDEPENDENTE',
    });
  }

  /**
   * Verifies central risk limits, duplicate order prevention, and asset availability
   */
  private verifyRiskAndSelect(params: {
    selected: IndependentStrategyAnalysis;
    suppressed: IndependentStrategyAnalysis | null;
    riskConfig: CentralRiskConfig;
    assetInfo?: AssetMarketInfo | null;
    allSignals: IndependentStrategyAnalysis[];
    userKey: string;
    accountMode: AccountMode;
    decisionSource?: 'ESTRATEGIA_INDEPENDENTE';
  }): CentralManagerDecision {
    const {
      selected,
      suppressed,
      riskConfig,
      assetInfo,
      allSignals,
      userKey,
      accountMode,
      decisionSource = 'ESTRATEGIA_INDEPENDENTE',
    } = params;
    const candleKey = this.buildExecutionKey(
      userKey,
      accountMode,
      selected.asset,
      selected.closedCandleTime,
      selected.durationMinutes,
    );

    const recordAndReturn = (
      action: 'BLOQUEAR_DUPLICADO' | 'BLOQUEAR_RISCO' | 'BLOQUEAR_INDISPONIVEL',
      reason: string,
    ): CentralManagerDecision => {
      this.logAudit({
        signalId: crypto.randomUUID(),
        userKey,
        accountMode,
        strategyId: selected.strategyId,
        strategyName: selected.strategyName,
        asset: selected.asset,
        direction: selected.direction as TradeDirection,
        score: selected.score,
        candleTime: selected.closedCandleTime,
        executionDecision: action,
        reason,
        timestamp: Date.now(),
      });
      return {
        action,
        selectedSignal: selected,
        conflictingSignals: suppressed ? [suppressed] : [],
        allSignals,
        decisionSource,
        reason,
        timestamp: Date.now(),
      };
    };

    // A. DUPLICATE CHECK (scoped by userKey + accountMode + asset + candleTime + duration)
    if (this.executedSignalsMap.has(candleKey)) {
      return recordAndReturn(
        'BLOQUEAR_DUPLICADO',
        `Ordem duplicada prevenida (${accountMode}): vela ${selected.closedCandleTime} já reservada/operada em ${selected.asset}.`,
      );
    }

    // B. ACCOUNT RISK LIMITS CHECK
    if (riskConfig.currentBalanceUsd <= 0 || riskConfig.currentBalanceUsd < riskConfig.minBalanceUsd) {
      return recordAndReturn(
        'BLOQUEAR_RISCO',
        `Saldo insuficiente (${riskConfig.currentBalanceUsd.toFixed(2)} < mínimo ${riskConfig.minBalanceUsd.toFixed(2)}). Entrada bloqueada pelo Gestor Central.`,
      );
    }

    if (riskConfig.stopLossUsd > 0 && riskConfig.sessionProfitUsd <= -Math.abs(riskConfig.stopLossUsd)) {
      return recordAndReturn(
        'BLOQUEAR_RISCO',
        `Limite de Stop Loss atingido (${riskConfig.sessionProfitUsd.toFixed(2)} <= -${Math.abs(riskConfig.stopLossUsd)}). Entrada bloqueada pelo Gestor Central.`,
      );
    }

    if (riskConfig.takeProfitUsd > 0 && riskConfig.sessionProfitUsd >= riskConfig.takeProfitUsd) {
      return recordAndReturn(
        'BLOQUEAR_RISCO',
        `Meta da sessão alcançada (+${riskConfig.takeProfitUsd}). Operações pausadas pelo Gestor Central.`,
      );
    }

    if (
      Number.isFinite(riskConfig.maxSimultaneousTrades) &&
      riskConfig.maxSimultaneousTrades > 0 &&
      riskConfig.openTradesCount >= riskConfig.maxSimultaneousTrades
    ) {
      return recordAndReturn(
        'BLOQUEAR_RISCO',
        `Limite global de operações simultâneas atingido (${riskConfig.openTradesCount}/${riskConfig.maxSimultaneousTrades}).`,
      );
    }

    // C. ASSET AVAILABILITY & PAYOUT CHECK
    if (assetInfo) {
      if (!assetInfo.isOpen) {
        return recordAndReturn(
          'BLOQUEAR_INDISPONIVEL',
          `Ativo ${selected.asset} está fechado na corretora.`,
        );
      }
      const rawPayout =
        assetInfo.payoutPercent ??
        assetInfo.turboPayoutPercent ??
        assetInfo.binaryPayoutPercent ??
        assetInfo.digitalPayoutPercent ??
        null;
      const minPayout = Number.isFinite(riskConfig.minPayoutPercent) ? riskConfig.minPayoutPercent : 0;
      if (rawPayout !== null && rawPayout > 0 && minPayout > 0 && rawPayout < minPayout) {
        return recordAndReturn(
          'BLOQUEAR_INDISPONIVEL',
          `Payout do ativo ${selected.asset} (${rawPayout}%) inferior ao mínimo configurado (${minPayout}%).`,
        );
      }
    }

    // D. AUTHORIZED FOR DISPATCH!
    this.executedSignalsMap.set(candleKey, Date.now());
    this.logAudit({
      signalId: crypto.randomUUID(),
      userKey,
      accountMode,
      strategyId: selected.strategyId,
      strategyName: selected.strategyName,
      asset: selected.asset,
      direction: selected.direction as TradeDirection,
      score: selected.score,
      candleTime: selected.closedCandleTime,
      executionDecision: 'EXECUTAR',
      reason: `Sinal da estratégia ${selected.strategyName} aprovado com pontuação ${selected.score}/100 (${accountMode}).`,
      timestamp: Date.now(),
    });

    const stat = this.getOrCreateStat(userKey, accountMode, selected.strategyId);
    stat.executedTrades += 1;

    return {
      action: 'EXECUTAR',
      selectedSignal: selected,
      conflictingSignals: suppressed ? [suppressed] : [],
      allSignals,
      decisionSource,
      reason: `Sinal aprovado da estratégia ${selected.strategyName} (${selected.direction} · ${selected.score}/100).`,
      timestamp: Date.now(),
    };
  }

  /**
   * Records broker outcome (settlement) for an executed trade back to its originating strategy,
   * strictly isolated by userKey and accountMode.
   */
  public recordTradeSettlement(params: {
    strategyId: ConcreteStrategyId;
    outcome: 'WIN' | 'LOSS' | 'EQUAL';
    profit: number;
    userKey?: string;
    accountMode?: AccountMode;
  }) {
    const { strategyId, outcome, profit, userKey = 'default', accountMode = 'PRACTICE' } = params;
    const stat = this.getOrCreateStat(userKey, accountMode, strategyId);

    if (outcome === 'WIN') {
      stat.wins += 1;
      stat.grossProfit += Math.max(0, profit);
      stat.netProfit += profit;
    } else if (outcome === 'LOSS') {
      stat.losses += 1;
      stat.grossLoss += Math.abs(Math.min(0, profit));
      stat.netProfit += profit;
    } else {
      stat.draws += 1;
    }
  }

  private recordIncomingSignal(sig: IndependentStrategyAnalysis, userKey: string, accountMode: AccountMode) {
    const stat = this.getOrCreateStat(userKey, accountMode, sig.strategyId);
    stat.totalSignals += 1;
    stat.scoreSum += sig.score;
    if (sig.authorized) {
      stat.authorizedSignals += 1;
    } else {
      stat.rejected += 1;
    }
  }

  private getOrCreateStat(userKey: string, accountMode: AccountMode, strategyId: ConcreteStrategyId): InternalStrategyStat {
    const key = this.buildStatKey(userKey, accountMode, strategyId);
    let stat = this.strategyStats.get(key);
    if (!stat) {
      stat = {
        strategyId,
        totalSignals: 0,
        authorizedSignals: 0,
        executedTrades: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        rejected: 0,
        netProfit: 0,
        grossProfit: 0,
        grossLoss: 0,
        scoreSum: 0,
      };
      this.strategyStats.set(key, stat);
    }
    return stat;
  }

  private logAudit(entry: StrategyExecutionAudit) {
    this.auditLog.unshift(entry);
    if (this.auditLog.length > 500) {
      this.auditLog.pop();
    }
  }

  /**
   * Return individual performance metrics for each strategy, optionally scoped by userKey and accountMode.
   */
  public getIndividualStrategyMetrics(userKey?: string, accountMode?: AccountMode): StrategyPerformanceMetric[] {
    const agg = new Map<ConcreteStrategyId, InternalStrategyStat>();

    for (const [key, stat] of this.strategyStats.entries()) {
      if (!isPrimaryStrategyId(stat.strategyId)) continue;
      if (userKey && !key.startsWith(`${userKey}:`)) continue;
      if (accountMode && !key.includes(`:${accountMode}:`)) continue;
      const existing = agg.get(stat.strategyId);
      if (!existing) {
        agg.set(stat.strategyId, { ...stat });
      } else {
        existing.totalSignals += stat.totalSignals;
        existing.authorizedSignals += stat.authorizedSignals;
        existing.executedTrades += stat.executedTrades;
        existing.wins += stat.wins;
        existing.losses += stat.losses;
        existing.draws += stat.draws;
        existing.rejected += stat.rejected;
        existing.netProfit += stat.netProfit;
        existing.grossProfit += stat.grossProfit;
        existing.grossLoss += stat.grossLoss;
        existing.scoreSum += stat.scoreSum;
      }
    }

    const result: StrategyPerformanceMetric[] = [];
    for (const [strategyId, stat] of agg.entries()) {
      const decided = stat.wins + stat.losses;
      result.push({
        strategyId,
        strategyName: getStrategyDisplayName(strategyId),
        totalEntries: stat.executedTrades,
        wins: stat.wins,
        losses: stat.losses,
        draws: stat.draws,
        rejected: stat.rejected,
        winRatePercent: decided > 0 ? Number(((stat.wins / decided) * 100).toFixed(1)) : null,
        netProfit: Number(stat.netProfit.toFixed(2)),
        avgConfidence: stat.totalSignals > 0 ? Number((stat.scoreSum / stat.totalSignals).toFixed(1)) : 0,
        profitFactor:
          stat.grossLoss > 0
            ? Number((stat.grossProfit / stat.grossLoss).toFixed(2))
            : stat.grossProfit > 0
              ? 99
              : null,
      });
    }

    return result.sort((a, b) => (b.winRatePercent ?? -1) - (a.winRatePercent ?? -1) || b.wins - a.wins);
  }

  public getAuditLog(limit = 50, userKey?: string, accountMode?: AccountMode): StrategyExecutionAudit[] {
    return this.auditLog
      .filter((e) => {
        if (userKey && e.userKey !== userKey) return false;
        if (accountMode && e.accountMode !== accountMode) return false;
        return true;
      })
      .slice(0, limit);
  }
}

// Global singleton instance for the central manager
export const globalCentralMultiStrategyManager = new CentralMultiStrategyManager();
