import crypto from 'node:crypto';
import type {
  AssetMarketInfo,
  CentralManagerDecision,
  ConcreteStrategyId,
  IndependentStrategyAnalysis,
  StrategyPerformanceMetric,
  TradeDirection,
} from '../../shared/types.ts';
import { getStrategyDisplayName } from '../db/database.ts';

export interface CentralRiskConfig {
  maxSimultaneousTrades: number;
  minScore: number; // Must be > 85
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

export class CentralMultiStrategyManager {
  private executedSignalsMap = new Map<string, number>(); // key: `${asset}-${candleTime}` -> timestamp
  private auditLog: StrategyExecutionAudit[] = [];
  private strategyStats = new Map<
    ConcreteStrategyId,
    {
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
  >();

  constructor() {
    this.cleanExpiredExecutionKeys();
  }

  private cleanExpiredExecutionKeys() {
    const now = Date.now();
    for (const [key, ts] of this.executedSignalsMap.entries()) {
      if (now - ts > 300000) { // 5 minutes retention
        this.executedSignalsMap.delete(key);
      }
    }
  }

  /**
   * Evaluates a batch of independent strategy signals for a single asset & candle
   * Performs strictly central risk, conflict, and duplicate management without global technical bias.
   */
  public evaluateSignalsForExecution(params: {
    signals: IndependentStrategyAnalysis[];
    riskConfig: CentralRiskConfig;
    assetInfo?: AssetMarketInfo | null;
    userKey: string;
  }): CentralManagerDecision {
    const { signals, riskConfig, assetInfo, userKey } = params;
    this.cleanExpiredExecutionKeys();

    // 1. Record all incoming signals into memory and performance tracking
    for (const sig of signals) {
      this.recordIncomingSignal(sig, userKey);
    }

    // 2. Filter for signals that are individually authorized (score > 85 and direction != HOLD)
    const validCandidates = signals.filter(
      (s) => s.authorized && s.score > (riskConfig.minScore || 85) && (s.direction === 'CALL' || s.direction === 'PUT'),
    );

    if (validCandidates.length === 0) {
      return {
        action: 'AGUARDAR',
        selectedSignal: null,
        conflictingSignals: [],
        allSignals: signals,
        reason: 'Nenhuma estratégia independente atingiu pontuação superior a 85 com sinal autorizado.',
        timestamp: Date.now(),
      };
    }

    // Group by direction
    const callSignals = validCandidates.filter((s) => s.direction === 'CALL');
    const putSignals = validCandidates.filter((s) => s.direction === 'PUT');

    // 3. CONFLICT MANAGEMENT
    // If two strategies produce opposing directions (CALL vs PUT) on the same asset and candle:
    if (callSignals.length > 0 && putSignals.length > 0) {
      const topCall = callSignals.reduce((max, s) => (s.score > max.score ? s : max), callSignals[0]);
      const topPut = putSignals.reduce((max, s) => (s.score > max.score ? s : max), putSignals[0]);
      const scoreDiff = Math.abs(topCall.score - topPut.score);

      // Record conflict in audit for both
      for (const sig of validCandidates) {
        this.logAudit({
          signalId: crypto.randomUUID(),
          strategyId: sig.strategyId,
          strategyName: sig.strategyName,
          asset: sig.asset,
          direction: sig.direction as TradeDirection,
          score: sig.score,
          candleTime: sig.closedCandleTime,
          executionDecision: 'BLOQUEAR_CONFLITO',
          reason: `Conflito de estratégias no ativo ${sig.asset}: ${topCall.strategyName} (CALL ${topCall.score}) vs ${topPut.strategyName} (PUT ${topPut.score}). Operação bloqueada para proteção de capital.`,
          timestamp: Date.now(),
        });
      }

      // If scores are too close, strictly block both to preserve account capital
      if (scoreDiff < 8) {
        return {
          action: 'BLOQUEAR_CONFLITO',
          selectedSignal: null,
          conflictingSignals: [topCall, topPut],
          allSignals: signals,
          reason: `Conflito direto entre estratégias independentes (${topCall.strategyName} [CALL ${topCall.score}] vs ${topPut.strategyName} [PUT ${topPut.score}] · delta ${scoreDiff} < 8 pts). Exposição cancelada para proteger o saldo.`,
          timestamp: Date.now(),
        };
      }

      // If one strategy overwhelmingly dominates (delta >= 8 pts)
      const dominant = topCall.score > topPut.score ? topCall : topPut;
      const suppressed = topCall.score > topPut.score ? topPut : topCall;

      return this.verifyRiskAndSelect({
        selected: dominant,
        suppressed,
        riskConfig,
        assetInfo,
        allSignals: signals,
        userKey,
      });
    }

    // Single direction candidate(s): pick the one with highest independent score
    const bestCandidate = validCandidates.reduce((max, s) => (s.score > max.score ? s : max), validCandidates[0]);
    return this.verifyRiskAndSelect({
      selected: bestCandidate,
      suppressed: null,
      riskConfig,
      assetInfo,
      allSignals: signals,
      userKey,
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
  }): CentralManagerDecision {
    const { selected, suppressed, riskConfig, assetInfo, allSignals } = params;
    const candleKey = `${selected.asset}-${selected.closedCandleTime}-${selected.durationMinutes}`;

    // A. DUPLICATE CHECK
    if (this.executedSignalsMap.has(candleKey)) {
      this.logAudit({
        signalId: crypto.randomUUID(),
        strategyId: selected.strategyId,
        strategyName: selected.strategyName,
        asset: selected.asset,
        direction: selected.direction as TradeDirection,
        score: selected.score,
        candleTime: selected.closedCandleTime,
        executionDecision: 'BLOQUEAR_DUPLICADO',
        reason: `Ordem duplicada bloqueada: já existe execução para ${selected.asset} na vela ${selected.closedCandleTime}.`,
        timestamp: Date.now(),
      });

      return {
        action: 'BLOQUEAR_DUPLICADO',
        selectedSignal: selected,
        conflictingSignals: suppressed ? [suppressed] : [],
        allSignals,
        reason: `Ordem duplicada prevenida: vela ${selected.closedCandleTime} já operada no ativo ${selected.asset}.`,
        timestamp: Date.now(),
      };
    }

    // B. ACCOUNT RISK LIMITS CHECK
    // Stop Loss Check
    if (riskConfig.stopLossUsd > 0 && riskConfig.sessionProfitUsd <= -Math.abs(riskConfig.stopLossUsd)) {
      this.logAudit({
        signalId: crypto.randomUUID(),
        strategyId: selected.strategyId,
        strategyName: selected.strategyName,
        asset: selected.asset,
        direction: selected.direction as TradeDirection,
        score: selected.score,
        candleTime: selected.closedCandleTime,
        executionDecision: 'BLOQUEAR_RISCO',
        reason: `Stop Loss da sessão atingido (${riskConfig.sessionProfitUsd.toFixed(2)} USD <= -${riskConfig.stopLossUsd} USD).`,
        timestamp: Date.now(),
      });

      return {
        action: 'BLOQUEAR_RISCO',
        selectedSignal: selected,
        conflictingSignals: suppressed ? [suppressed] : [],
        allSignals,
        reason: `Limite de Stop Loss atingido (-${riskConfig.stopLossUsd} USD). Entrada bloqueada pelo Gestor Central.`,
        timestamp: Date.now(),
      };
    }

    // Take Profit / Meta Check
    if (riskConfig.takeProfitUsd > 0 && riskConfig.sessionProfitUsd >= riskConfig.takeProfitUsd) {
      return {
        action: 'BLOQUEAR_RISCO',
        selectedSignal: selected,
        conflictingSignals: suppressed ? [suppressed] : [],
        allSignals,
        reason: `Meta da sessão alcançada (+${riskConfig.takeProfitUsd} USD). Operações pausadas pelo Gestor Central.`,
        timestamp: Date.now(),
      };
    }

    // Simultaneous operations check
    const assetOpenTrades = riskConfig.openPositionsPerAsset[selected.asset] || 0;
    if (assetOpenTrades >= 1) {
      return {
        action: 'BLOQUEAR_RISCO',
        selectedSignal: selected,
        conflictingSignals: suppressed ? [suppressed] : [],
        allSignals,
        reason: `Operações simultâneas no mesmo ativo bloqueadas: já existe ${assetOpenTrades} trade aberto em ${selected.asset}.`,
        timestamp: Date.now(),
      };
    }

    if (riskConfig.openTradesCount >= (riskConfig.maxSimultaneousTrades || 3)) {
      return {
        action: 'BLOQUEAR_RISCO',
        selectedSignal: selected,
        conflictingSignals: suppressed ? [suppressed] : [],
        allSignals,
        reason: `Limite global de operações simultâneas atingido (${riskConfig.openTradesCount}/${riskConfig.maxSimultaneousTrades}).`,
        timestamp: Date.now(),
      };
    }

    // C. ASSET AVAILABILITY & PAYOUT CHECK
    if (assetInfo) {
      if (!assetInfo.isOpen) {
        return {
          action: 'BLOQUEAR_INDISPONIVEL',
          selectedSignal: selected,
          conflictingSignals: suppressed ? [suppressed] : [],
          allSignals,
          reason: `Ativo ${selected.asset} está fechado na corretora.`,
          timestamp: Date.now(),
        };
      }
      const payout = assetInfo.payoutPercent ?? assetInfo.turboPayoutPercent ?? 0;
      if (payout < (riskConfig.minPayoutPercent || 70)) {
        return {
          action: 'BLOQUEAR_INDISPONIVEL',
          selectedSignal: selected,
          conflictingSignals: suppressed ? [suppressed] : [],
          allSignals,
          reason: `Payout do ativo ${selected.asset} (${payout}%) inferior ao mínimo configurado (${riskConfig.minPayoutPercent}%).`,
          timestamp: Date.now(),
        };
      }
    }

    // D. AUTHORIZED FOR DISPATCH!
    this.executedSignalsMap.set(candleKey, Date.now());
    this.logAudit({
      signalId: crypto.randomUUID(),
      strategyId: selected.strategyId,
      strategyName: selected.strategyName,
      asset: selected.asset,
      direction: selected.direction as TradeDirection,
      score: selected.score,
      candleTime: selected.closedCandleTime,
      executionDecision: 'EXECUTAR',
      reason: `Sinal da estratégia ${selected.strategyName} aprovado com pontuação ${selected.score}/100.`,
      timestamp: Date.now(),
    });

    const stat = this.getOrCreateStat(selected.strategyId);
    stat.executedTrades += 1;

    return {
      action: 'EXECUTAR',
      selectedSignal: selected,
      conflictingSignals: suppressed ? [suppressed] : [],
      allSignals,
      reason: `Sinal aprovado da estratégia independente ${selected.strategyName} (${selected.direction} · Pontuação ${selected.score}/100).`,
      timestamp: Date.now(),
    };
  }

  /**
   * Records broker outcome (settlement) for an executed trade back to its originating strategy
   */
  public recordTradeSettlement(params: {
    strategyId: ConcreteStrategyId;
    outcome: 'WIN' | 'LOSS' | 'EQUAL';
    profit: number;
  }) {
    const { strategyId, outcome, profit } = params;
    const stat = this.getOrCreateStat(strategyId);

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

  /**
   * Tracks incoming strategy evaluations into in-memory counters (avoiding SQLite flooding on idle scans)
   */
  private recordIncomingSignal(sig: IndependentStrategyAnalysis, _userKey: string) {
    const stat = this.getOrCreateStat(sig.strategyId);
    stat.totalSignals += 1;
    stat.scoreSum += sig.score;
    if (sig.authorized) {
      stat.authorizedSignals += 1;
    } else {
      stat.rejected += 1;
    }
  }

  private getOrCreateStat(strategyId: ConcreteStrategyId) {
    let stat = this.strategyStats.get(strategyId);
    if (!stat) {
      stat = {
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
      this.strategyStats.set(strategyId, stat);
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
   * Return individual performance metrics for each strategy
   */
  public getIndividualStrategyMetrics(): StrategyPerformanceMetric[] {
    const result: StrategyPerformanceMetric[] = [];

    for (const [strategyId, stat] of this.strategyStats.entries()) {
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

  public getAuditLog(limit = 50): StrategyExecutionAudit[] {
    return this.auditLog.slice(0, limit);
  }
}

// Global singleton instance for the central manager
export const globalCentralMultiStrategyManager = new CentralMultiStrategyManager();
