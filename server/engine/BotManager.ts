import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { getMotorForMarket, normalizeMarketType } from '../../shared/market.ts';
import type {
  AccountMode,
  AssetAvailabilityStatus,
  AssetMarketInfo,
  AssetSelectionMode,
  AuthorizedSignalToken,
  BacktestReport,
  BlockedOperationRecord,
  BlockedOperationStage,
  BotConfig,
  BotDiagnostics,
  BotStatus,
  Candle,
  CatalogCategory,
  CatalogEntry,
  CatalogStrategySummary,
  ConcreteStrategyId,
  EventLogItem,
  ExecutionControlNotice,
  ExecutionLifecycleRecord,
  ExecutionStage,
  ForexCfdConfig,
  ForexDirection,
  ForexIntelligenceAnalysis,
  ForexPositionRecord,
  ForexRiskStats,
  InternalEngineStatus,
  MarketCategory,
  MarketModality,
  MarketType,
  MhiSnapshot,
  PairDiagnosticEntry,
  PendingEntryOpportunity,
  RejectionCategory,
  RiskStats,
  SessionSnapshot,
  StrategyId,
  StrengthWeaknessReversalSnapshot,
  SyncStatus,
  TradeDirection,
  TradeExecutionState,
  TradeRecord,
  TradeSignalAnalysis,
  TradingEngineMode,
} from '../../shared/types.ts';
import {
  DEFAULT_FOREX_CONFIG,
  getAssetPerformanceMetrics,
  getBotConfig,
  getCatalogSummary,
  getLatestBacktestReport,
  getMhiStats,
  getPatternPerformanceStats,
  getPriceActionLearningStats,
  getStrategyDisplayName,
  getStrategyPerformanceMetrics,
  getVerifiedEmpiricalStats,
  insertAnalysisHistory,
  insertBlockedOperation,
  insertEventLog,
  insertForexPosition,
  insertOperationalMemory,
  insertTrade,
  listAnalysisHistory,
  listBlockedOperations,
  listCatalogEntries,
  listEventLogs,
  listForexPositions,
  listOperationalMemory,
  listTrades,
  markMhiTradeExecution,
  normalizeAllowedMarketFilter,
  normalizeStoredGaleConfig,
  recordMhiOpportunity,
  saveBacktestReport,
  saveBotConfig,
  updateAnalysisOutcomeByTradeId,
  updateForexPosition,
  updateMhiOutcomeByTradeId,
  updateOperationalMemoryByTradeId,
  upsertCatalogEntries,
  updateSessionFlags,
  updateTradeExecution,
  updateTradeResult,
} from '../db/database.ts';
import type {
  BrokerClient,
  BrokerForexPositionUpdate,
  BrokerOptionPositionRecord,
  OrderSettlement,
} from '../broker/BrokerClient.ts';
import {
  classifyRejectionReason,
  formatRejectionCategory,
  isUnavailableRejectionCategory,
} from '../broker/rejectionClassifier.ts';
import {
  AntiLossFlowWindowStore,
  buildInternalEngineStatusFromAnalysis,
  getInitialInternalEngineStatus,
} from './AntiLossFlowEngine.ts';
import { runCandleBacktest } from './BacktestEngine.ts';
import { ExecutionManager, type ActiveRunContext, type StopOrPauseHooks } from './ExecutionManager.ts';
import { analyzeForexCfdMarket, calculateForexPositionVolume } from './ForexCfdEngine.ts';
import { formatTimeframeLabel } from './MhiStrategy.ts';
import {
  ReconciliationService,
  type BrokerOrderLookupResult,
} from './ReconciliationService.ts';
import { StrengthWeaknessWindowStore } from './StrengthWeaknessReversalEngine.ts';
import { analyzeMarketCandles, validateCandleSeriesHealth } from './TechnicalAnalysis.ts';
import { globalCentralMultiStrategyManager } from './CentralMultiStrategyManager.ts';
import {
  calculateGaleSchedule,
  evaluateCapitalEntryGuard,
  normalizeGaleConfig,
  resolveCurrentGaleLevelFromTrades,
  resolveNextGaleLevel,
  type CapitalGuardEvaluation,
} from './CapitalGaleManager.ts';
import {
  buildCatalogEntriesFromAnalysis,
  classifyMarketCategory,
  isAssetAllowedByMarketFilter,
} from './CatalogManager.ts';

function isUnavailableRejectionMessage(reason: string): boolean {
  const lower = reason.toLowerCase();
  return (
    lower.includes('not available') ||
    lower.includes('unavailable') ||
    lower.includes('indispon') ||
    lower.includes('closed') ||
    lower.includes('fechado') ||
    lower.includes('suspended') ||
    lower.includes('suspenso') ||
    lower.includes('disabled') ||
    lower.includes('cannot purchase')
  );
}

export class UserBotRuntime extends EventEmitter {
  readonly rawToken: string;
  readonly userKey: string;
  readonly userEmail: string;
  readonly userName: string;
  readonly client: BrokerClient;

  readonly executionManager: ExecutionManager;
  private botStopReason: string | null = null;
  private forexStopReason: string | null = null;
  private realAccountConfirmed = false;
  private demoValidated = false;
  private config: BotConfig;
  private currentlyAnalyzingAsset: string | null = null;
  private forexCurrentlyAnalyzingAsset: string | null = null;
  private latestAnalysis: Record<string, TradeSignalAnalysis> = {};
  private latestForexAnalysis: Record<string, ForexIntelligenceAnalysis> = {};
  private chartCandles: Record<string, Candle[]> = {};
  private forexCandles: Record<string, Candle[]> = {};
  private binaryCandleHistoryCache = new Map<string, Candle[]>();
  private loopTimer: NodeJS.Timeout | null = null;
  private forexLoopTimer: NodeJS.Timeout | null = null;
  private settlementTimer: NodeJS.Timeout | null = null;
  private forexPositionsTimer: NodeJS.Timeout | null = null;
  private assetRefreshTimer: NodeJS.Timeout | null = null;
  private cycleBusy = false;
  private forexCycleBusy = false;
  private assetCooldownUntil = new Map<string, { wallUntilMs: number; serverUntilSec: number }>();
  private forexCooldownUntil = new Map<string, number>();
  private lastAvailabilitySignature = new Map<string, string>();
  private lastBlockedRecordAt = new Map<string, number>();
  private lastEventThrottleAt = new Map<string, number>();
  private pairDiagnosticsMap = new Map<string, PairDiagnosticEntry>();
  private recentLifecycle: ExecutionLifecycleRecord[] = [];
  private lastBacktestReport: BacktestReport | null = null;
  private isDuplicateEngineActive?: (engine: MarketType) => boolean;
  private readonly antiLossWindowStore = new AntiLossFlowWindowStore();
  private readonly strengthWindowStore = new StrengthWeaknessWindowStore();
  private sessionStartedAt: number | null = null;
  private sessionGoalReached = false;
  private goalReachedReason: string | null = null;
  private currentGaleLevel = 0;
  private sessionApplicableCosts = 0;
  private consecutiveExecutionFailures = 0;
  private opportunitiesAnalyzedCount = 0;
  private autoSelectedAsset: string | null = null;
  private autoSelectedStrategy: ConcreteStrategyId | null = null;
  private autoSelectedStrategyName: string | null = 'A Lógica do Preço';
  private latestInternalModulesUsed: string[] = [];
  private autoSelectedDirection: TradeDirection | 'AGUARDAR' | null = null;
  private autoSelectedModality: MarketModality | 'unknown' | null = null;
  private autoSelectedDurationMinutes: number | null = null;
  private internalValidationStatus: string | null = null;
  private internalEngineStatus: InternalEngineStatus = getInitialInternalEngineStatus();
  private lastExecutionStatusLabel: string | null = null;
  private latestMhiStatus: MhiSnapshot | null = null;
  private orderExecutionInFlight = false;
  private authorizedSignals = new Map<string, AuthorizedSignalToken>();
  private criticalIntegrityError: string | null = null;
  private pausedByConsecutiveLosses = false;
  private consecutiveLossPauseReason: string | null = null;
  private consecutiveLossStreakCursorMs = 0;
  private appVersion = '2.0.0';
  private pendingOpportunity: PendingEntryOpportunity | null = null;
  private pendingCandidateCache: {
    id: string;
    signalId: string;
    asset: string;
    analysis: TradeSignalAnalysis;
    assetInfo: AssetMarketInfo | undefined;
    modality: MarketModality | 'unknown';
    durationMinutes: number;
    timeframeSeconds: number;
  } | null = null;
  private pendingOpportunityTimer: NodeJS.Timeout | null = null;
  private readonly reconciliation: ReconciliationService;
  private connectedAtMs = Date.now();
  private lastIdleReconcileAt = 0;
  private lifecycleCounters = {
    signalsConfirmed: 0,
    signalsRejected: 0,
    ordersSent: 0,
    ordersAccepted: 0,
    ordersRejected: 0,
  };

  constructor(params: {
    rawToken: string;
    userKey: string;
    userEmail: string;
    userName: string;
    realAccountConfirmed: boolean;
    demoValidated: boolean;
    client: BrokerClient;
    appVersion?: string;
    isDuplicateEngineActive?: (engine: MarketType) => boolean;
  }) {
    super();
    this.rawToken = params.rawToken;
    this.userKey = params.userKey;
    this.userEmail = params.userEmail;
    this.userName = params.userName;
    this.realAccountConfirmed = params.realAccountConfirmed;
    this.demoValidated = params.demoValidated;
    this.client = params.client;
    if (params.appVersion) this.appVersion = params.appVersion;
    this.isDuplicateEngineActive = params.isDuplicateEngineActive;
    this.config = getBotConfig(this.userKey);
    this.lastBacktestReport = getLatestBacktestReport(this.userKey);
    const initialMarket = normalizeMarketType(
      this.config.selectedMarket ?? this.config.tradingMode,
      'BINARY',
    );
    this.config.selectedMarket = initialMarket;
    this.config.tradingMode = initialMarket;
    this.executionManager = new ExecutionManager({
      initialMarket,
      onStateChanged: () => this.emitStateUpdate(),
    });
    this.reconciliation = new ReconciliationService({
      userKey: this.userKey,
      client: this.client,
      getConnectedAtMs: () => this.connectedAtMs,
      onOrderSettled: (settlement) => this.handleOrderSettlement(settlement),
      onOptionPositionUpdated: (pos) => this.handleBrokerOptionPositionUpdate(pos),
      onLogEvent: (level, category, message) => this.logEvent(level, category, message),
      onEmitState: () => this.emitStateUpdate(),
    });

    this.attachClientListeners();
    this.hydrateRuntimeRecoveryState();
    this.startSettlementWatcher();
    this.startForexPositionsWatcher();
    this.startAssetAvailabilityWatcher();

    if (this.client.getConnectionStatus() === 'CONNECTED') {
      this.connectedAtMs = Date.now();
      void this.reconciliation.reconcile({ forceBalanceRefresh: true, forceFullCheck: true });
    }
  }

  private hydrateRuntimeRecoveryState(): void {
    const mode = this.client.getAccountMode();
    const persisted = listTrades(this.userKey, 200).filter((t) => t.accountMode === mode);
    this.currentGaleLevel = resolveCurrentGaleLevelFromTrades(
      persisted,
      this.config.galeConfig,
      this.sessionStartedAt,
    );
    const openTrades = persisted.filter(
      (t) => t.status === 'OPEN' || t.status === 'PENDING' || t.status === 'UNKNOWN',
    );
    if (openTrades.length > 0) {
      this.logEvent(
        'info',
        'broker',
        `Recuperação de sessão: ${openTrades.length} operação(ões) em aberto restauradas da base local para monitorização contínua.`,
      );
    }
  }

  private setAssetCooldown(asset: string, wallCooldownSec: number, minServerAdvanceSec = 0): void {
    const wallUntilMs = wallCooldownSec > 0 ? Date.now() + wallCooldownSec * 1000 : 0;
    const serverUntilSec =
      minServerAdvanceSec > 0 ? this.client.getServerTimestampSec() + minServerAdvanceSec : 0;
    this.assetCooldownUntil.set(asset, { wallUntilMs, serverUntilSec });
  }

  private getAssetCooldownRemainingSec(asset: string): number {
    const entry = this.assetCooldownUntil.get(asset);
    if (!entry) return 0;
    const wallRem = entry.wallUntilMs > 0 ? Math.max(0, Math.ceil((entry.wallUntilMs - Date.now()) / 1000)) : 0;
    const srvRem =
      entry.serverUntilSec > 0
        ? Math.max(0, Math.ceil(entry.serverUntilSec - this.client.getServerTimestampSec()))
        : 0;
    return Math.max(wallRem, srvRem);
  }

  private evaluateCapitalState(): CapitalGuardEvaluation {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const mode = this.client.getAccountMode();
    const modeTrades = listTrades(this.userKey, 300).filter((t) => t.accountMode === mode);
    const activeBal = this.client.getActiveBalance()?.amount ?? null;
    const unconfirmedDebit = modeTrades
      .filter((t) => t.status === 'PENDING' && !t.brokerOrderId)
      .reduce((acc, t) => acc + t.amount, 0);
    const availableBalance = activeBal !== null ? Number(Math.max(0, activeBal - unconfirmedDebit).toFixed(2)) : null;

    return evaluateCapitalEntryGuard({
      config: this.config,
      trades: modeTrades,
      sessionStartedAt: this.sessionStartedAt ?? startOfDay.getTime(),
      availableBalance,
      applicableCosts: this.sessionApplicableCosts,
      currentGaleLevel: this.currentGaleLevel,
    });
  }

  private mergeCandleHistory(existing: Candle[], incoming: Candle[], maxBars = 1200): Candle[] {
    const byTime = new Map<number, Candle>();
    for (const c of existing) {
      if (Number.isFinite(c?.from) && c.from > 0) byTime.set(c.from, c);
    }
    for (const c of incoming) {
      if (Number.isFinite(c?.from) && c.from > 0) byTime.set(c.from, c);
    }
    const merged = Array.from(byTime.values()).sort((a, b) => a.from - b.from);
    return merged.length > maxBars ? merged.slice(merged.length - maxBars) : merged;
  }

  private updateInternalStatusFromAnalysis(analysis: TradeSignalAnalysis): void {
    const nextStatus = buildInternalEngineStatusFromAnalysis(analysis);
    this.internalEngineStatus = this.applyRuntimeEngineFlags(nextStatus);
    const swrTag = nextStatus.strengthWeakness
      ? ` · ${nextStatus.strengthWeakness.structure} · ${nextStatus.strengthWeakness.breakoutClass}`
      : '';
    this.internalValidationStatus = `${nextStatus.validationState} (${nextStatus.decision}) · ${nextStatus.regime} · ADX ${nextStatus.adx14.toFixed(1)} · ${nextStatus.agreedFamiliesCount}/5 · Fluxo ${nextStatus.flow}${swrTag}`;
  }

  private applyRuntimeEngineFlags(base: InternalEngineStatus): InternalEngineStatus {
    const opState = this.executionManager.getOperationalState();
    const isRunning = opState === 'RUNNING' || opState === 'STARTING';
    const isPaused = opState === 'PAUSED' || opState === 'PAUSING';
    const motorStatus: InternalEngineStatus['motorStatus'] = isRunning
      ? 'ATIVO'
      : isPaused
        ? 'PAUSADO'
        : 'INATIVO';
    const counts = this.getOpenOperationsCounts();
    const syncGate = this.reconciliation.canAuthorizeEntry(base.asset, null);

    const technicalScore = base.scoreEvaluation?.status === 'CALCULANDO'
      ? undefined
      : (base.technicalScore ?? base.scoreEvaluation?.score ?? base.confidenceScore ?? 0);
    const numericScore = technicalScore ?? 0;
    const isExecuting =
      this.orderExecutionInFlight ||
      counts.openTradesCount > 0 ||
      counts.openForexPositionsCount > 0;

    let entryBlockReason: string | null = null;
    if (this.criticalIntegrityError) {
      entryBlockReason = this.criticalIntegrityError;
    } else if (this.pausedByConsecutiveLosses) {
      entryBlockReason = this.consecutiveLossPauseReason || 'Pausa automática por perdas consecutivas.';
    } else if (base.scoreEvaluation?.status === 'CALCULANDO') {
      entryBlockReason = base.scoreEvaluation.invalidationReason || 'A aguardar recolha completa das velas para calcular pontuação.';
    } else if (base.scoreEvaluation?.status === 'DADOS_DESATUALIZADOS') {
      entryBlockReason = base.scoreEvaluation.invalidationReason || 'Dados de mercado desatualizados — entrada bloqueada.';
    } else if (!isRunning) {
      entryBlockReason = isPaused
        ? 'Robô em PAUSA: varredura e novas ordens bloqueadas.'
        : 'Robô INATIVO: novas ordens bloqueadas.';
    } else if (!syncGate.ok) {
      entryBlockReason = syncGate.reason;
    } else if (base.manipulationDetected || base.strengthWeakness?.breakoutClass === 'FALSA QUEBRA') {
      entryBlockReason =
        base.entryBlockReason ||
        base.reason ||
        'Manipulação ou falso rompimento detetado — entrada bloqueada.';
    } else if (numericScore <= 85) {
      entryBlockReason =
        base.entryBlockReason ||
        `Pontuação técnica (${numericScore}/100) inferior ou igual a 85 pontos — entrada não autorizada.`;
    } else if (base.decision === 'HOLD' || base.validationState !== 'APROVADA') {
      entryBlockReason = base.entryBlockReason || base.reason;
    } else if (!base.authorizedSignalId) {
      entryBlockReason = 'Sinal sem identificador único autorizado.';
    }

    const entryAuthorized =
      isRunning &&
      syncGate.ok &&
      !this.criticalIntegrityError &&
      !this.pausedByConsecutiveLosses &&
      !this.orderExecutionInFlight &&
      !this.hasBlockingUnconfirmedTrades() &&
      base.scoreEvaluation?.status !== 'CALCULANDO' &&
      base.scoreEvaluation?.status !== 'DADOS_DESATUALIZADOS' &&
      numericScore > 85 &&
      !base.manipulationDetected &&
      base.decision !== 'HOLD' &&
      base.validationState === 'APROVADA' &&
      Boolean(base.authorizedSignalId);

    const autoEntryStatus: InternalEngineStatus['autoEntryStatus'] = isExecuting
      ? 'ENTRADA EXECUTADA'
      : base.scoreEvaluation?.status === 'DADOS_DESATUALIZADOS' ||
          base.manipulationDetected ||
          base.autoEntryStatus === 'ENTRADA BLOQUEADA' ||
          (!syncGate.ok && numericScore > 85) ||
          (numericScore > 85 && !entryAuthorized && isRunning)
        ? 'ENTRADA BLOQUEADA'
        : entryAuthorized
          ? 'SINAL APROVADO'
          : 'A ANALISAR';

    return {
      ...base,
      motorStatus,
      serviceAlive: true,
      technicalScore,
      scoreEvaluation: base.scoreEvaluation
        ? {
            ...base.scoreEvaluation,
            entryAuthorized,
          }
        : undefined,
      analysisActive: isRunning || isPaused,
      scannerActive: isRunning && (this.cycleBusy || this.forexCycleBusy),
      entryAuthorized,
      executingTrade: isExecuting,
      autoEntryStatus,
      entryBlockReason,
    };
  }

  private hasAuthorizedIndependentSignal(analysis: TradeSignalAnalysis): boolean {
    if (analysis.direction !== 'CALL' && analysis.direction !== 'PUT') return false;
    return Boolean(
      analysis.independentSignals?.some(
        (s) =>
          s.strategyId === analysis.strategyUsed &&
          s.authorized &&
          s.score > 85 &&
          s.direction === analysis.direction,
      ),
    );
  }

  private issueAuthorizedSignalToken(
    analysis: TradeSignalAnalysis,
    market: MarketType,
  ): AuthorizedSignalToken | null {
    if (analysis.direction !== 'CALL' && analysis.direction !== 'PUT') {
      return null;
    }
    const score = analysis.technicalScore ?? analysis.confidenceScore ?? 0;
    if (score <= 85) {
      return null;
    }
    if (analysis.autoEntryStatus === 'ENTRADA BLOQUEADA') {
      return null;
    }
    if (!analysis.dataFresh) return null;
    const isIndependentAuthorized = market === 'BINARY' && this.hasAuthorizedIndependentSignal(analysis);
    if (
      market === 'BINARY' &&
      !isIndependentAuthorized &&
      (!analysis.antiLossFlow?.approved ||
        analysis.antiLossFlow.decision !== analysis.direction ||
        (analysis.multiIndicators && !analysis.multiIndicators.approved))
    ) {
      return null;
    }
    const closedCandleTime = analysis.closedCandleTime ?? analysis.antiLossFlow?.lastClosedCandleTime ?? 0;
    if (!closedCandleTime) return null;

    // Invalidate older unused AUTHORIZED tokens for the same market/asset
    for (const tok of this.authorizedSignals.values()) {
      if (tok.status === 'AUTHORIZED' && tok.market === market && tok.asset === analysis.asset) {
        tok.status = 'INVALIDATED';
        tok.invalidationReason = 'Substituído por nova análise fechada do mesmo ativo.';
      }
    }

    const now = Date.now();
    const ttlMs = Math.max(30_000, analysis.timeframeSeconds * 1000);
    const token: AuthorizedSignalToken = {
      signalId: crypto.randomUUID(),
      market,
      asset: analysis.asset,
      direction: analysis.direction,
      timeframeSeconds: analysis.timeframeSeconds,
      durationMinutes: analysis.durationMinutes,
      closedCandleTime,
      confidenceScore: analysis.confidenceScore,
      strategyUsed: analysis.strategyUsed ?? 'LOGICA_DO_PRECO',
      createdAt: now,
      expiresAt: now + ttlMs,
      status: 'AUTHORIZED',
      invalidationReason: null,
      consumedTradeId: null,
    };
    this.authorizedSignals.set(token.signalId, token);
    if (this.authorizedSignals.size > 60) {
      const oldestKey = this.authorizedSignals.keys().next().value;
      if (oldestKey) this.authorizedSignals.delete(oldestKey);
    }
    analysis.signalId = token.signalId;
    return token;
  }

  private invalidateAllAuthorizedSignals(reason: string): void {
    for (const tok of this.authorizedSignals.values()) {
      if (tok.status === 'AUTHORIZED') {
        tok.status = 'INVALIDATED';
        tok.invalidationReason = reason;
      }
    }
  }

  private triggerCriticalIntegrityLock(reason: string): void {
    this.criticalIntegrityError = reason;
    this.invalidateAllAuthorizedSignals(reason);
    this.logEvent('error', 'risk', `[INTEGRIDADE CRÍTICA] ${reason} Novas entradas bloqueadas.`);
    if (this.executionManager.isRunning()) {
      this.executionManager.pause(this.getStopOrPauseHooks(), reason);
    }
    this.emitStateUpdate();
  }

  canAuthorizeNewEntry(
    asset?: string | null,
    timeframeSeconds?: number | null,
  ): { ok: boolean; reason: string | null } {
    if (this.criticalIntegrityError) {
      return { ok: false, reason: this.criticalIntegrityError };
    }
    if (!this.executionManager.isRunning()) {
      return {
        ok: false,
        reason: `Motor em estado ${this.executionManager.getOperationalState()} — entradas bloqueadas.`,
      };
    }
    if (this.executionManager.isEmergencyActive()) {
      return { ok: false, reason: 'Paragem de emergência ativa.' };
    }
    if (this.pausedByConsecutiveLosses) {
      return {
        ok: false,
        reason: this.consecutiveLossPauseReason || 'Pausa automática por perdas consecutivas.',
      };
    }
    const syncGate = this.reconciliation.canAuthorizeEntry(asset, timeframeSeconds);
    if (!syncGate.ok) {
      return { ok: false, reason: syncGate.reason };
    }
    return { ok: true, reason: null };
  }

  private emitSwrTerminalLogs(
    marketLabel: 'BINÁRIAS' | 'FOREX CFD',
    asset: string,
    swr: StrengthWeaknessReversalSnapshot | undefined,
  ): void {
    if (!swr || swr.terminalMessages.length === 0) return;
    const key = `swr:${marketLabel}:${asset}:${swr.lastClosedCandleTime}`;
    const selectedTags = new Set(['ESTRUTURA', 'FORÇA', 'ROMPIMENTO', 'REVERSÃO', 'FRAQUEZA', 'DECISÃO']);
    const compact = swr.terminalMessages
      .filter((m) => selectedTags.has(m.tag))
      .slice(0, 4)
      .map((m) => `[${m.tag}] ${m.message}`)
      .join(' | ');
    const level: 'info' | 'warn' | 'success' = swr.falseBreakoutDetected || swr.doublePositionContext.isReversalBlockedByTrend
      ? 'warn'
      : swr.approved
        ? 'success'
        : 'info';
    this.logEventThrottled(
      key,
      55_000,
      level,
      'analysis',
      `[${marketLabel} · ${asset}] ${compact}`,
    );
  }

  private getStopOrPauseHooks(): StopOrPauseHooks {
    return {
      onDisarmEngine: (market, reason) => this.disarmEngineLoop(market, reason),
    };
  }

  private disarmEngineLoop(market: MarketType, reason: string): void {
    this.stopLoop();
    this.stopForexLoop();
    this.clearPendingOpportunity();
    this.invalidateAllAuthorizedSignals(reason);
    this.currentlyAnalyzingAsset = null;
    this.forexCurrentlyAnalyzingAsset = null;
    if (this.autoSelectedDirection !== 'AGUARDAR') {
      this.autoSelectedDirection = 'AGUARDAR';
    }
    if (market === 'FOREX') {
      this.forexStopReason = reason;
    } else {
      this.botStopReason = reason;
    }
  }

  private getOpenOperationsCounts(): {
    openTradesCount: number;
    openForexPositionsCount: number;
  } {
    const mode = this.client.getAccountMode();
    const openTradesCount = listTrades(this.userKey, 100).filter(
      (t) =>
        t.accountMode === mode &&
        (t.status === 'OPEN' || t.status === 'PENDING' || t.status === 'UNKNOWN'),
    ).length;
    const openForexPositionsCount = listForexPositions(this.userKey, 80).filter(
      (p) => p.accountMode === mode && p.status === 'OPEN',
    ).length;
    return { openTradesCount, openForexPositionsCount };
  }

  isEngineRunning(engine?: MarketType): boolean {
    if (this.executionManager.isRunning(engine)) return true;
    if (engine === 'FOREX') return this.forexLoopTimer !== null;
    if (engine === 'BINARY') return this.loopTimer !== null;
    return this.loopTimer !== null || this.forexLoopTimer !== null;
  }

  private async runPostReconnectConsistencySync(): Promise<void> {
    this.reconciliation.setSyncing('RECONCILIATION');
    this.emitStateUpdate();
    try {
      await this.client.refreshBalances().catch(() => []);
      await this.refreshAndTrackAssets(true).catch(() => []);
      await Promise.allSettled([
        this.primeChartCandles(),
        this.primeForexCandles(),
        this.client.refreshForexPositions(),
      ]);
      await this.reconcileAndSettleTrades(true, true);
      if (this.client.getConnectionStatus() === 'CONNECTED') {
        this.executionManager.handleBrokerReconnected(
          `Reconexão e sincronização com a ${this.client.brokerLabel} concluídas. Mercado preservado: ${this.executionManager.getSelectedMarket()}.`,
        );
        this.logEvent(
          'success',
          'broker',
          `Reconexão com a ${this.client.brokerLabel} concluída: saldo, ativos, velas e operações sincronizados.`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.reconciliation.recordError('Reconexão', 'RECONNECT_SYNC_FAILED', msg);
      this.logEvent('error', 'broker', `Erro na sincronização pós-reconexão: ${msg}`);
    } finally {
      this.emitStateUpdate();
    }
  }

  private attachClientListeners(): void {
    this.client.on('status', (status) => {
      if (status === 'CONNECTING') {
        this.reconciliation.setConnecting();
      } else if (status === 'RECONNECTING') {
        this.reconciliation.setReconnecting(
          `Ligação à ${this.client.brokerLabel} interrompida — a tentar reconexão automática e preservar operações pendentes.`,
        );
        this.logEvent('warn', 'broker', `Ligação à ${this.client.brokerLabel} instável. A tentar reconexão segura...`);
      } else if (status === 'CONNECTED') {
        this.connectedAtMs = Date.now();
        this.reconciliation.clearConnectionAlerts();
        this.reconciliation.evaluateBalanceSync(this.client.getActiveBalance(), this.client.getAccountMode());
        this.logEvent('success', 'broker', `Sessão WebSocket ${this.client.brokerLabel} ativa.`);
        void this.reconcileAndSettleTrades(true, true);
      } else if (status === 'DISCONNECTED' || status === 'ERROR') {
        this.reconciliation.setDisconnected(
          `Ligação com a ${this.client.brokerLabel} interrompida. Operações pendentes preservadas para reconciliação automática.`,
        );
        this.executionManager.handleBrokerDisconnected(
          this.getStopOrPauseHooks(),
          'Ligação com a corretora interrompida.',
        );
      }
      this.emitStateUpdate();
    });

    this.client.on('reconnected', () => {
      this.connectedAtMs = Date.now();
      this.reconciliation.clearConnectionAlerts();
      this.logEvent('info', 'broker', `Reconexão WebSocket estabelecida com a ${this.client.brokerLabel}. A validar saldo, ativos, velas e operações...`);
      void this.runPostReconnectConsistencySync();
    });

    this.client.on('brokerError', (msg: string) => {
      this.reconciliation.recordError('Corretora', 'BROKER_ERROR', msg);
      this.logEvent('error', 'broker', `Erro da corretora: ${msg}`);
      this.emitStateUpdate();
    });

    this.client.on('balancesUpdated', () => {
      this.reconciliation.evaluateBalanceSync(this.client.getActiveBalance(), this.client.getAccountMode());
      this.emitStateUpdate();
    });

    this.client.on('assetsUpdated', (assets: AssetMarketInfo[]) => {
      this.detectAndLogAssetChanges(assets);
      this.emitStateUpdate();
    });

    this.client.on('candleTick', ({ asset, size, candle }: { asset: string; size: number; candle: Candle }) => {
      if (size === this.config.timeframeSeconds) {
        const list = this.chartCandles[asset] || [];
        if (list.length > 0) {
          const last = list[list.length - 1];
          const gapDelta = candle.from - last.from;
          if (gapDelta > size * 1.5 && gapDelta < 7200) {
            void this.primeChartCandles(asset);
          }
          if (last.from === candle.from) {
            list[list.length - 1] = candle;
          } else if (candle.from > last.from) {
            list.push(candle);
            if (list.length > 1200) list.shift();
          }
          this.chartCandles[asset] = list;
          this.binaryCandleHistoryCache.set(`${asset}:${size}`, list);

          const displayedBinaryAsset = this.autoSelectedAsset || this.config.activeChartAsset;
          if (asset === this.config.activeChartAsset || asset === displayedBinaryAsset) {
            const cHealth = validateCandleSeriesHealth(
              list,
              this.config.timeframeSeconds,
              this.client.getServerTimestampSec(),
              40,
            );
            this.reconciliation.recordCandleHealth({
              asset,
              timeframeSeconds: this.config.timeframeSeconds,
              status: cHealth.recentGapDetected
                ? 'GAPS'
                : cHealth.isStale
                  ? 'STALE'
                  : cHealth.closedCandles.length < 40
                    ? 'INSUFFICIENT'
                    : 'OK',
              totalBars: cHealth.dedupedSorted.length,
              closedBars: cHealth.closedCandles.length,
              formingExcluded: cHealth.formingExcluded,
              gapCount: cHealth.gapCount,
              lastClosedFrom: cHealth.closedCandles[cHealth.closedCandles.length - 1]?.from ?? null,
              lastTickAt: Date.now(),
              message: cHealth.issueMessage,
            });

            const analysis = analyzeMarketCandles({
              asset,
              candles: list,
              timeframeSeconds: this.config.timeframeSeconds,
              durationMinutes: this.config.durationMinutes,
              minConfidence: this.config.minConfidence,
              serverTimestampSec: this.client.getServerTimestampSec(),
              commandCandleThresholds: this.config.commandCandleThresholds,
              preferredStrategy: 'AUTO',
              strategyMemoryBonus: this.computeStrategyMemoryBonus(),
              mhiSequenceBonus: this.computeMhiSequenceBonus(),
              validatedSampleStats: this.computeValidatedSampleStats(
                asset,
                this.config.timeframeSeconds,
                this.config.durationMinutes,
              ),
              empiricalStats: getVerifiedEmpiricalStats({
                userKey: this.userKey,
                market: 'BINARY',
                asset,
                timeframeSeconds: this.config.timeframeSeconds,
                durationMinutes: this.config.durationMinutes,
                strategyLabel: 'A Lógica do Preço',
              }),
              antiLossWindowStore: this.antiLossWindowStore,
              strengthWindowStore: this.strengthWindowStore,
            });
            this.latestAnalysis[asset] = analysis;
            if (asset === displayedBinaryAsset || !this.executionManager.isRunning('BINARY')) {
              this.updateInternalStatusFromAnalysis(analysis);
              if (
                this.autoSelectedAsset === asset &&
                this.executionManager.isRunning('BINARY') &&
                !this.orderExecutionInFlight
              ) {
                this.autoSelectedDirection = analysis.direction;
              }
            }
            if (analysis.internalModulesUsed && analysis.internalModulesUsed.length > 0) {
              this.latestInternalModulesUsed = analysis.internalModulesUsed;
            }
            if (analysis.mhi) {
              this.latestMhiStatus = analysis.mhi;
            }
            this.emit('candleUpdate', {
              asset,
              market: 'BINARY',
              candle,
              analysis,
              internalEngineStatus: this.applyRuntimeEngineFlags(this.internalEngineStatus),
              serverTimestampMs: this.client.getServerTimestampMs
                ? this.client.getServerTimestampMs()
                : Date.now(),
            });
          }
        }
      }

      const fxCfg = this.config.forexConfig ?? DEFAULT_FOREX_CONFIG;
      if (size === fxCfg.timeframeSeconds) {
        const fxList = this.forexCandles[asset] || [];
        if (fxList.length > 0) {
          const last = fxList[fxList.length - 1];
          if (last.from === candle.from) {
            fxList[fxList.length - 1] = candle;
          } else if (candle.from > last.from) {
            fxList.push(candle);
            if (fxList.length > 140) fxList.shift();
          }
          this.forexCandles[asset] = fxList;

          if (asset === fxCfg.activeForexAsset) {
            const fxAnalysis = analyzeForexCfdMarket({
              asset,
              candles: fxList,
              timeframeSeconds: fxCfg.timeframeSeconds,
              forexConfig: fxCfg,
              serverTimestampSec: this.client.getServerTimestampSec(),
              strengthWindowStore: this.strengthWindowStore,
              empiricalStats: getVerifiedEmpiricalStats({
                userKey: this.userKey,
                market: 'FOREX',
                asset,
                timeframeSeconds: fxCfg.timeframeSeconds,
                strategyLabel: 'SMC & Wyckoff',
              }),
            });
            this.latestForexAnalysis[asset] = fxAnalysis;
            this.emit('candleUpdate', {
              asset,
              market: 'FOREX',
              candle,
              forexAnalysis: fxAnalysis,
              serverTimestampMs: this.client.getServerTimestampMs
                ? this.client.getServerTimestampMs()
                : Date.now(),
            });
            this.emitStateUpdate();
          }
        }
      }
    });

    this.client.on('orderSettled', (settlement: OrderSettlement) => {
      void this.handleOrderSettlement(settlement);
    });

    this.client.on('optionPositionUpdated', (pos: BrokerOptionPositionRecord) => {
      this.handleBrokerOptionPositionUpdate(pos);
    });

    this.client.on('forexPositionUpdated', (update: BrokerForexPositionUpdate) => {
      this.handleBrokerForexPositionUpdate(update);
    });
  }

  private startSettlementWatcher(): void {
    // Adaptive real-time reconciliation: 2s when open/pending/pending-result trades exist, 15s when idle
    this.settlementTimer = setInterval(() => {
      if (this.client.getConnectionStatus() !== 'CONNECTED') return;
      const mode = this.client.getAccountMode();
      const trades = listTrades(this.userKey, 40).filter((t) => t.accountMode === mode);
      const hasActive = trades.some(
        (t) =>
          t.status === 'OPEN' ||
          t.status === 'PENDING' ||
          t.status === 'UNKNOWN' ||
          t.executionState === 'RESULTADO_PENDENTE' ||
          t.executionState === 'ACEITE_PELA_CORRETORA',
      );
      const now = Date.now();
      if (hasActive) {
        void this.reconcileAndSettleTrades(false, false);
      } else if (now - this.lastIdleReconcileAt >= 15_000) {
        this.lastIdleReconcileAt = now;
        void this.reconcileAndSettleTrades(false, true);
      }
    }, 2_000);
  }

  private startForexPositionsWatcher(): void {
    this.forexPositionsTimer = setInterval(async () => {
      if (this.client.getConnectionStatus() !== 'CONNECTED') return;
      const openPositions = listForexPositions(this.userKey, 40).filter(
        (p) => p.status === 'OPEN' && p.accountMode === this.client.getAccountMode(),
      );
      if (openPositions.length === 0) return;

      await this.client.refreshForexPositions();
      await this.monitorOpenForexPositions();
    }, 8_000);
  }

  private startAssetAvailabilityWatcher(): void {
    // Automatic background refresh of broker asset availability every 20s
    this.assetRefreshTimer = setInterval(() => {
      if (this.client.getConnectionStatus() !== 'CONNECTED') return;
      void this.refreshAndTrackAssets(true);
    }, 20_000);
  }

  private async refreshAndTrackAssets(force = true): Promise<AssetMarketInfo[]> {
    const assets = await this.client.refreshInitializationData(force);
    this.detectAndLogAssetChanges(assets);
    return assets;
  }

  private detectAndLogAssetChanges(assets: AssetMarketInfo[]): void {
    this.reconciliation.updateAssetCounts(assets);
    const watched = new Set([this.config.activeChartAsset, ...this.config.selectedAssets]);
    let changed = false;

    for (const asset of assets) {
      const sig = `${asset.availabilityStatus}:${asset.isOpen}:${asset.optionType}:${asset.turboStatus ?? ''}:${asset.binaryStatus ?? ''}:${asset.digitalStatus ?? ''}`;
      const prev = this.lastAvailabilitySignature.get(asset.name);
      this.lastAvailabilitySignature.set(asset.name, sig);

      if (asset.availabilityStatus === 'AVAILABLE' && asset.isOpen) {
        for (const key of this.lastBlockedRecordAt.keys()) {
          if (key.startsWith(`${asset.name}:PRE_ANALYSIS:`)) {
            this.lastBlockedRecordAt.delete(key);
          }
        }
      }

      if (prev && prev !== sig && watched.has(asset.name)) {
        changed = true;
        const wasUnavailable = prev.startsWith('UNAVAILABLE:') || prev.startsWith('UNKNOWN:');
        if (wasUnavailable && asset.availabilityStatus === 'AVAILABLE' && asset.isOpen) {
          this.logEvent(
            'success',
            'broker',
            `Ativo ${asset.name} reativado automaticamente pela ${this.client.brokerLabel}: disponibilidade confirmada.`,
          );
        } else {
          const statusPt =
            asset.availabilityStatus === 'AVAILABLE'
              ? 'DISPONÍVEL'
              : asset.availabilityStatus === 'UNAVAILABLE'
                ? 'INDISPONÍVEL'
                : 'DESCONHECIDO';
          this.logEvent(
            asset.availabilityStatus === 'AVAILABLE' ? 'info' : 'warn',
            'broker',
            `Disponibilidade atualizada em ${asset.name}: ${statusPt}${asset.availabilityReason ? ` (${asset.availabilityReason})` : ''}.`,
          );
        }
      }
    }

    if (changed) {
      this.emitStateUpdate();
    }
  }

  private recordBlockedOperation(params: {
    asset: string;
    direction: TradeDirection | 'AGUARDAR' | null;
    stage: BlockedOperationStage;
    availabilityStatus: AssetAvailabilityStatus;
    reason: string;
    rejectionCategory?: RejectionCategory | null;
    rawBrokerResponse?: string | null;
    throttleMs?: number;
  }): boolean {
    const now = Date.now();
    const throttleMs = params.throttleMs ?? 0;
    const key = `${params.asset}:${params.stage}:${params.availabilityStatus}:${params.reason}`;

    if (throttleMs > 0) {
      const last = this.lastBlockedRecordAt.get(key) ?? 0;
      if (now - last < throttleMs) {
        return false;
      }
    }

    this.lastBlockedRecordAt.set(key, now);
    const record: BlockedOperationRecord = {
      id: crypto.randomUUID(),
      asset: params.asset,
      direction: params.direction,
      amount: this.config.stakeAmount,
      durationMinutes: this.config.durationMinutes,
      accountMode: this.client.getAccountMode(),
      stage: params.stage,
      availabilityStatus: params.availabilityStatus,
      reason: params.reason,
      rejectionCategory: params.rejectionCategory ?? classifyRejectionReason(params.reason),
      rawBrokerResponse: params.rawBrokerResponse ?? null,
      createdAt: now,
    };
    insertBlockedOperation(this.userKey, record);
    return true;
  }

  private hasBlockingUnconfirmedTrades(): TradeRecord | undefined {
    const mode = this.client.getAccountMode();
    return listTrades(this.userKey, 40).find(
      (t) =>
        t.accountMode === mode &&
        (t.status === 'PENDING' ||
          t.status === 'UNKNOWN' ||
          t.executionState === 'AGUARDANDO_ENVIO' ||
          t.executionState === 'ORDEM_ENVIADA' ||
          t.executionState === 'AGUARDANDO_CONFIRMACAO' ||
          t.executionState === 'ESTADO_DESCONHECIDO'),
    );
  }

  private findMatchingTrade(
    trades: TradeRecord[],
    criteria: {
      orderId?: string | null;
      positionId?: string | null;
      linkedIds?: string[];
      asset?: string;
      direction?: TradeDirection | null;
      amount?: number | null;
      openedAtMs?: number | null;
      includeSettled?: boolean;
    },
  ): TradeRecord | undefined {
    const pool = criteria.includeSettled
      ? trades
      : trades.filter(
          (t) => t.status === 'OPEN' || t.status === 'PENDING' || t.status === 'UNKNOWN',
        );

    const idSet = new Set(
      [criteria.orderId, criteria.positionId, ...(criteria.linkedIds ?? [])]
        .map((id) => (id ? String(id).trim() : ''))
        .filter(Boolean),
    );

    if (idSet.size > 0) {
      const byId = pool.find(
        (t) =>
          (t.brokerOrderId && idSet.has(String(t.brokerOrderId))) ||
          (t.brokerPositionId && idSet.has(String(t.brokerPositionId))),
      );
      if (byId) return byId;
    }

    // Heuristic recovery match strictly for unlinked PENDING/UNKNOWN orders without broker IDs yet
    if (criteria.asset) {
      const mode = this.client.getAccountMode();
      return pool.find((t) => {
        if (t.accountMode !== mode) return false;
        if (t.status !== 'PENDING' && t.status !== 'UNKNOWN') return false;
        if (t.brokerOrderId || t.brokerPositionId) return false;
        if (t.asset !== criteria.asset) return false;
        if (criteria.direction && t.direction !== criteria.direction) return false;
        if (
          criteria.amount !== undefined &&
          criteria.amount !== null &&
          Math.abs(t.amount - criteria.amount) > 0.05
        ) {
          return false;
        }
        if (criteria.openedAtMs && Math.abs(t.openedAt - criteria.openedAtMs) > 60_000) {
          return false;
        }
        return true;
      });
    }

    return undefined;
  }

  private findMatchingBrokerPosition(
    trade: TradeRecord,
    positions: BrokerOptionPositionRecord[],
  ): BrokerOptionPositionRecord | undefined {
    const tradeIds = new Set(
      [trade.brokerOrderId, trade.brokerPositionId]
        .map((id) => (id ? String(id).trim() : ''))
        .filter(Boolean),
    );

    if (tradeIds.size > 0) {
      const exact = positions.find((p) => {
        const posIds = [p.positionId, p.orderId, ...p.linkedIds].filter(Boolean);
        return posIds.some((id) => tradeIds.has(String(id)));
      });
      if (exact) return exact;
    }

    if (trade.status === 'PENDING' || trade.status === 'UNKNOWN') {
      return positions.find((p) => {
        if (p.asset && p.asset !== trade.asset) return false;
        if (p.direction && p.direction !== trade.direction) return false;
        if (p.amount !== undefined && p.amount !== null && Math.abs(p.amount - trade.amount) > 0.05) {
          return false;
        }
        if (p.openedAtMs && Math.abs(p.openedAtMs - trade.openedAt) > 60_000) {
          return false;
        }
        return Boolean(p.asset);
      });
    }

    return undefined;
  }

  private handleBrokerOptionPositionUpdate(pos: BrokerOptionPositionRecord): void {
    const trades = listTrades(this.userKey, 80);
    const matching = this.findMatchingTrade(trades, {
      orderId: pos.orderId,
      positionId: pos.positionId,
      linkedIds: pos.linkedIds,
      asset: pos.asset,
      direction: pos.direction,
      amount: pos.amount,
      openedAtMs: pos.openedAtMs,
    });
    if (!matching) return;

    if (pos.resultPending) {
      if (matching.executionState !== 'RESULTADO_PENDENTE') {
        updateTradeExecution(matching.id, {
          brokerOrderId: matching.brokerOrderId ?? pos.orderId ?? pos.positionId,
          brokerPositionId: pos.positionId || matching.brokerPositionId || null,
          executionState: 'RESULTADO_PENDENTE',
          rawBrokerResponse: pos.rawBrokerResponse ?? undefined,
          reconciliationNote:
            'Operação expirada — a aguardar apuração oficial do resultado pela corretora.',
        });
        this.emitStateUpdate();
      }
      void this.reconcileAndSettleTrades(false, false);
      return;
    }

    if (
      (pos.status === 'WIN' || pos.status === 'LOSS' || pos.status === 'EQUAL') &&
      pos.profit !== null
    ) {
      void this.handleOrderSettlement({
        orderId: pos.orderId || matching.brokerOrderId || pos.positionId,
        positionId: pos.positionId,
        linkedIds: [pos.positionId, pos.orderId, ...pos.linkedIds].filter(
          (v): v is string => Boolean(v),
        ),
        asset: pos.asset,
        direction: pos.direction,
        amount: pos.amount ?? null,
        payoutAmount: pos.payoutAmount ?? null,
        status: pos.status,
        profit: Number(pos.profit),
        openPrice: pos.openPrice ?? null,
        closePrice: pos.closePrice ?? null,
        closedAtMs: pos.closedAtMs ?? Date.now(),
        rawBrokerResponse: pos.rawBrokerResponse,
      });
      return;
    }

    if (pos.status === 'REJECTED') {
      void this.reconcileAndSettleTrades(true);
      return;
    }

    const wasUnconfirmed = matching.status === 'PENDING' || matching.status === 'UNKNOWN';
    const nextOrderId = matching.brokerOrderId ?? pos.orderId ?? pos.positionId;
    const nextPositionId = pos.positionId || matching.brokerPositionId || null;
    const nextModality =
      pos.modality && pos.modality !== 'unknown' ? pos.modality : matching.modality ?? null;

    updateTradeExecution(matching.id, {
      brokerOrderId: nextOrderId,
      brokerPositionId: nextPositionId,
      modality: nextModality,
      status: 'OPEN',
      executionState: 'OPERACAO_EM_ANDAMENTO',
      entryPrice: pos.openPrice && pos.openPrice > 0 ? pos.openPrice : undefined,
      expectedExpiresAt: pos.expirationAtMs ?? matching.expectedExpiresAt ?? undefined,
      rawBrokerResponse: pos.rawBrokerResponse ?? undefined,
      reconciliationNote: wasUnconfirmed
        ? `Posição reconciliada e confirmada em andamento na corretora (ID ${nextPositionId || nextOrderId}).`
        : 'Posição ativa confirmada pela corretora.',
    });

    if (wasUnconfirmed || matching.executionState !== 'OPERACAO_EM_ANDAMENTO') {
      if (wasUnconfirmed) {
        updateAnalysisOutcomeByTradeId(matching.id, 'PENDING');
        updateOperationalMemoryByTradeId(matching.id, {
          outcome: 'PENDING',
          profit: 0,
          executionStage: 'OPERACAO_EM_ANDAMENTO',
        });
        this.logEvent(
          'success',
          'trade',
          `Posição em ${matching.asset} confirmada na ${this.client.brokerLabel} (#${nextPositionId || nextOrderId}).`,
        );
      }
      this.pushLifecycleEvent({
        asset: matching.asset,
        stage: 'OPERACAO_EM_ANDAMENTO',
        modality: nextModality ?? 'unknown',
        strategyId: this.latestAnalysis[matching.asset]?.strategyUsed ?? null,
        direction: matching.direction,
        orderId: nextOrderId,
        message: `Operação #${nextPositionId || nextOrderId} em andamento em ${matching.asset}.`,
      });
      this.lastExecutionStatusLabel = `Em andamento: ${matching.asset} ${matching.direction} (#${nextPositionId || nextOrderId})`;
      void this.client.refreshBalances();
    }

    this.emitStateUpdate();
  }

  private async syncPostSettlementBalance(tradeId: string): Promise<void> {
    try {
      await this.client.refreshBalances();
      const active = this.client.getActiveBalance();
      if (active) {
        updateTradeExecution(tradeId, { balanceAfter: active.amount });
        this.emitStateUpdate();
      }
    } catch {
      // Non-fatal
    }
  }

  async reconcileAndSettleTrades(
    forceBalanceRefresh = false,
    forceFullCheck = false,
  ): Promise<SyncStatus> {
    return this.reconciliation.reconcile({ forceBalanceRefresh, forceFullCheck });
  }

  async syncReconciliationNow(): Promise<SyncStatus> {
    return this.reconciliation.reconcile({ forceBalanceRefresh: true, forceFullCheck: true });
  }

  async lookupBrokerOrder(orderId: string): Promise<BrokerOrderLookupResult> {
    return this.reconciliation.lookupAndReconcileOrder(orderId);
  }

  dismissSyncAlert(alertId: string): void {
    this.reconciliation.dismissAlert(alertId);
  }

  private async handleOrderSettlement(settlement: OrderSettlement): Promise<void> {
    const trades = listTrades(this.userKey, 120);
    const matching = this.findMatchingTrade(trades, {
      orderId: settlement.orderId,
      positionId: settlement.positionId,
      linkedIds: settlement.linkedIds,
      asset: settlement.asset,
      direction: settlement.direction,
      amount: settlement.amount,
    });
    if (!matching) return;

    const alreadySettledSame =
      matching.status === settlement.status &&
      Math.abs(matching.profit - settlement.profit) <= 0.02 &&
      matching.executionState === 'FINALIZADA' &&
      (settlement.payoutAmount === undefined ||
        settlement.payoutAmount === null ||
        (matching.payoutAmount !== null &&
          matching.payoutAmount !== undefined &&
          Math.abs(matching.payoutAmount - settlement.payoutAmount) <= 0.02));
    if (alreadySettledSame) {
      return;
    }

    const wasUnknownOrPending =
      matching.status === 'UNKNOWN' ||
      matching.status === 'PENDING' ||
      matching.executionState === 'RESULTADO_PENDENTE';
    const nextOrderId = matching.brokerOrderId ?? settlement.orderId ?? null;
    const nextPositionId = settlement.positionId ?? matching.brokerPositionId ?? null;

    // Authoritative balance refresh BEFORE persisting balanceAfter or running risk-limit/streak evaluation
    await this.client.refreshBalances().catch(() => []);
    const currentBal = this.client.getActiveBalance()?.amount ?? null;
    const resolvedPayoutAmount =
      settlement.payoutAmount !== undefined && settlement.payoutAmount !== null
        ? Number(settlement.payoutAmount.toFixed(2))
        : settlement.status === 'EQUAL'
          ? Number(matching.amount.toFixed(2))
          : settlement.status === 'LOSS'
            ? Number(Math.max(0, matching.amount + settlement.profit).toFixed(2))
            : Number((matching.amount + settlement.profit).toFixed(2));
    const resolvedClosedAt = settlement.closedAtMs ?? Date.now();
    const sanitizedClosePrice =
      settlement.closePrice !== null &&
      settlement.closePrice !== undefined &&
      Number.isFinite(settlement.closePrice) &&
      (settlement.status === 'EQUAL' ||
        Math.abs(settlement.closePrice - matching.entryPrice) > 1e-10)
        ? settlement.closePrice
        : null;

    updateTradeResult(matching.id, {
      status: settlement.status,
      profit: settlement.profit,
      payoutAmount: resolvedPayoutAmount,
      closePrice: sanitizedClosePrice,
      closedAt: resolvedClosedAt,
      executionState: 'FINALIZADA',
      brokerOrderId: nextOrderId,
      brokerPositionId: nextPositionId,
      balanceAfter: currentBal,
      rawBrokerResponse: settlement.rawBrokerResponse ?? matching.rawBrokerResponse ?? null,
      reconciliationNote: wasUnknownOrPending
        ? 'Operação reconciliada e liquidada com resultado oficial da corretora.'
        : 'Liquidação oficial confirmada pela corretora.',
    });
    updateAnalysisOutcomeByTradeId(matching.id, settlement.status, settlement.profit);
    updateMhiOutcomeByTradeId(
      matching.id,
      settlement.status === 'WIN' || settlement.status === 'LOSS' || settlement.status === 'EQUAL'
        ? settlement.status
        : 'REJECTED',
      settlement.profit,
    );
    updateOperationalMemoryByTradeId(matching.id, {
      outcome: settlement.status,
      profit: settlement.profit,
      executionStage: 'OPERACAO_EXECUTADA',
    });
    const resolvedStrat = (matching.strategyId as ConcreteStrategyId) || this.latestAnalysis[matching.asset]?.strategyUsed;
    if (resolvedStrat) {
      globalCentralMultiStrategyManager.recordTradeSettlement({
        strategyId: resolvedStrat,
        outcome: settlement.status === 'WIN' ? 'WIN' : settlement.status === 'LOSS' ? 'LOSS' : 'EQUAL',
        profit: settlement.profit,
      });
    }
    this.pushLifecycleEvent({
      asset: matching.asset,
      stage: 'OPERACAO_EXECUTADA',
      modality: matching.modality ?? 'unknown',
      strategyId: this.latestAnalysis[matching.asset]?.strategyUsed ?? null,
      direction: matching.direction,
      orderId: nextOrderId || nextPositionId,
      rawBrokerResponse: settlement.rawBrokerResponse ?? null,
      message: `Operação #${nextOrderId || nextPositionId} liquidada (${settlement.status}: ${settlement.profit >= 0 ? '+' : ''}${settlement.profit.toFixed(2)} · Pagamento ${resolvedPayoutAmount.toFixed(2)}).`,
    });

    if (matching.accountMode === 'PRACTICE' && !this.demoValidated) {
      this.demoValidated = true;
      updateSessionFlags(this.rawToken, { demoValidated: true });
      this.logEvent(
        'success',
        'risk',
        'Operação concluída em conta DEMO. Fluxo validado para futura habilitação da conta REAL.',
      );
    }

    const label =
      settlement.status === 'WIN'
        ? `VITÓRIA (+${settlement.profit.toFixed(2)} · Pago ${resolvedPayoutAmount.toFixed(2)})`
        : settlement.status === 'EQUAL'
          ? `EMPATE (0.00 · Devolvido ${resolvedPayoutAmount.toFixed(2)})`
          : `DERROTA (${settlement.profit.toFixed(2)})`;

    this.lastExecutionStatusLabel = `${matching.asset}: ${
      settlement.status === 'WIN'
        ? `Vitória (+${settlement.profit.toFixed(2)})`
        : settlement.status === 'EQUAL'
          ? 'Empate (0.00)'
          : `Derrota (${settlement.profit.toFixed(2)})`
    }`;

    this.logEvent(
      settlement.status === 'WIN' ? 'success' : settlement.status === 'EQUAL' ? 'info' : 'warn',
      'trade',
      `Operação #${nextOrderId || nextPositionId} em ${matching.asset} encerrada: ${label}.`,
    );

    if (settlement.status === 'WIN') {
      this.pausedByConsecutiveLosses = false;
      this.consecutiveLossPauseReason = null;
    }

    const galeOutcome =
      settlement.status === 'WIN' ? 'WIN' : settlement.status === 'LOSS' ? 'LOSS' : 'EQUAL';
    this.currentGaleLevel = resolveNextGaleLevel(
      this.currentGaleLevel,
      galeOutcome,
      this.config.galeConfig,
    );

    this.reconciliation.evaluateBalanceSync(this.client.getActiveBalance(), matching.accountMode);
    this.evaluateRiskLimitsAfterSettlement();
    this.emitStateUpdate();
    if (currentBal === null) {
      await this.syncPostSettlementBalance(matching.id);
    }
  }

  private evaluateRiskLimitsAfterSettlement(): void {
    const cap = this.evaluateCapitalState();
    const hooks = this.getStopOrPauseHooks();
    const openCounts = this.getOpenOperationsCounts();
    const openOpsTotal = openCounts.openTradesCount + openCounts.openForexPositionsCount;

    if (cap.goalReached) {
      this.sessionGoalReached = true;
      this.goalReachedReason =
        cap.stopReason ??
        `META ATINGIDA · Lucro líquido da sessão (${cap.sessionNetProfit.toFixed(2)}) atingiu a meta de ${this.config.dailyProfitTarget.toFixed(2)}.`;
      this.logEvent('success', 'risk', this.goalReachedReason);
      if (this.executionManager.isRunning('BINARY')) {
        this.executionManager.stop(hooks, this.goalReachedReason, {
          openOperationsCount: openOpsTotal,
          asAutoStop: true,
        });
      } else {
        this.botStopReason = this.goalReachedReason;
      }
      return;
    }

    if (cap.consecutiveLossReached) {
      const reason =
        cap.stopReason || `Pausa automática após ${cap.consecutiveLosses} perdas consecutivas.`;
      if (!this.pausedByConsecutiveLosses) {
        this.pausedByConsecutiveLosses = true;
        this.consecutiveLossPauseReason = reason;
        this.logEvent('warn', 'risk', reason);
      }
      if (this.executionManager.isRunning('BINARY')) {
        this.executionManager.pause(hooks, reason);
      }
      return;
    }

    if (!this.executionManager.isRunning('BINARY')) return;

    if (cap.lossLimitReached) {
      const reason =
        cap.stopReason ||
        `Stop Loss da sessão atingido (${cap.sessionNetProfit.toFixed(2)} / -${this.config.dailyLossLimit.toFixed(2)}).`;
      this.logEvent('error', 'risk', reason);
      this.executionManager.stop(hooks, reason, {
        openOperationsCount: openOpsTotal,
        asAutoStop: true,
      });
      return;
    }

    if (cap.maxDailyTradesReached) {
      const reason =
        cap.stopReason || `Número máximo de operações da sessão (${this.config.maxDailyTrades}) atingido.`;
      this.logEvent('warn', 'risk', reason);
      this.executionManager.stop(hooks, reason, {
        openOperationsCount: openOpsTotal,
        asAutoStop: true,
      });
      return;
    }
  }

  async primeChartCandles(assetOverride?: string): Promise<void> {
    if (this.client.getConnectionStatus() !== 'CONNECTED') return;
    const targetAsset = assetOverride || this.config.activeChartAsset;
    try {
      const fetched = await this.client.getCandles(targetAsset, this.config.timeframeSeconds, 600);
      const cacheKey = `${targetAsset}:${this.config.timeframeSeconds}`;
      const candles = this.mergeCandleHistory(
        this.binaryCandleHistoryCache.get(cacheKey) ?? this.chartCandles[targetAsset] ?? [],
        fetched,
        1200,
      );
      this.chartCandles[targetAsset] = candles;
      this.binaryCandleHistoryCache.set(cacheKey, candles);
      this.client.subscribeCandles(targetAsset, this.config.timeframeSeconds);
      const cHealth = validateCandleSeriesHealth(
        candles,
        this.config.timeframeSeconds,
        this.client.getServerTimestampSec(),
        40,
      );
      this.reconciliation.recordCandleHealth({
        asset: targetAsset,
        timeframeSeconds: this.config.timeframeSeconds,
        status: cHealth.recentGapDetected
          ? 'GAPS'
          : cHealth.isStale
            ? 'STALE'
            : cHealth.closedCandles.length < 40
              ? 'INSUFFICIENT'
              : 'OK',
        totalBars: cHealth.dedupedSorted.length,
        closedBars: cHealth.closedCandles.length,
        formingExcluded: cHealth.formingExcluded,
        gapCount: cHealth.gapCount,
        lastClosedFrom: cHealth.closedCandles[cHealth.closedCandles.length - 1]?.from ?? null,
        lastTickAt: Date.now(),
        message: cHealth.issueMessage,
      });
      const analysis = analyzeMarketCandles({
        asset: targetAsset,
        candles,
        timeframeSeconds: this.config.timeframeSeconds,
        durationMinutes: this.config.durationMinutes,
        minConfidence: this.config.minConfidence,
        serverTimestampSec: this.client.getServerTimestampSec(),
        commandCandleThresholds: this.config.commandCandleThresholds,
        preferredStrategy: 'AUTO',
        strategyMemoryBonus: this.computeStrategyMemoryBonus(),
        mhiSequenceBonus: this.computeMhiSequenceBonus(),
        validatedSampleStats: this.computeValidatedSampleStats(
          targetAsset,
          this.config.timeframeSeconds,
          this.config.durationMinutes,
        ),
        empiricalStats: getVerifiedEmpiricalStats({
          userKey: this.userKey,
          market: 'BINARY',
          asset: targetAsset,
          timeframeSeconds: this.config.timeframeSeconds,
          durationMinutes: this.config.durationMinutes,
          strategyLabel: 'A Lógica do Preço',
        }),
        antiLossWindowStore: this.antiLossWindowStore,
        strengthWindowStore: this.strengthWindowStore,
      });
      this.latestAnalysis[targetAsset] = analysis;
      const trackedAsset = this.autoSelectedAsset || this.config.activeChartAsset;
      if (!this.executionManager.isRunning('BINARY') || targetAsset === trackedAsset) {
        this.updateInternalStatusFromAnalysis(analysis);
        if (!this.executionManager.isRunning('BINARY')) {
          this.autoSelectedAsset = targetAsset;
          this.autoSelectedDirection = analysis.direction;
        }
      }
      this.emitSwrTerminalLogs('BINÁRIAS', targetAsset, analysis.strengthWeakness);
      if (analysis.internalModulesUsed && analysis.internalModulesUsed.length > 0) {
        this.latestInternalModulesUsed = analysis.internalModulesUsed;
      }
      if (analysis.mhi) {
        this.latestMhiStatus = analysis.mhi;
      }
      const assetMeta = this.client.getCachedAssets().find((a) => a.name === targetAsset);
      this.upsertPairDiagnostic(targetAsset, assetMeta, analysis);
      const cachedAssetInfo = this.client.getCachedAssets().find((a) => a.name === targetAsset);
      const historyMeta = this.extractLogicHistoryMeta(analysis);
      insertAnalysisHistory(this.userKey, {
        id: crypto.randomUUID(),
        asset: targetAsset,
        timeframeSeconds: this.config.timeframeSeconds,
        durationMinutes: this.config.durationMinutes,
        direction: analysis.direction,
        confidenceScore: analysis.confidenceScore,
        marketState: analysis.priceAction.marketState,
        commandModel: analysis.commandCandle.operationModel,
        candleStrength: analysis.commandCandle.metrics.strengthClass,
        payoutPercent: cachedAssetInfo?.payoutPercent ?? null,
        ...historyMeta,
        explanationSummary: analysis.priceAction.explanation.decisionSummary,
        tradeId: null,
        outcome: 'NOT_EXECUTED',
        createdAt: Date.now(),
      });
      this.emitStateUpdate();
    } catch (err) {
      this.logEvent(
        'warn',
        'analysis',
        `Não foi possível carregar velas de ${targetAsset}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async primeForexCandles(assetOverride?: string): Promise<void> {
    if (this.client.getConnectionStatus() !== 'CONNECTED') return;
    const fxCfg = this.config.forexConfig ?? DEFAULT_FOREX_CONFIG;
    const targetAsset = assetOverride || fxCfg.activeForexAsset;
    try {
      const candles = await this.client.getCandles(targetAsset, fxCfg.timeframeSeconds, 120);
      this.forexCandles[targetAsset] = candles;
      this.client.subscribeCandles(targetAsset, fxCfg.timeframeSeconds);
      const fxAnalysis = analyzeForexCfdMarket({
        asset: targetAsset,
        candles,
        timeframeSeconds: fxCfg.timeframeSeconds,
        forexConfig: fxCfg,
        serverTimestampSec: this.client.getServerTimestampSec(),
        strengthWindowStore: this.strengthWindowStore,
        empiricalStats: getVerifiedEmpiricalStats({
          userKey: this.userKey,
          market: 'FOREX',
          asset: targetAsset,
          timeframeSeconds: fxCfg.timeframeSeconds,
          strategyLabel: 'SMC & Wyckoff',
        }),
      });
      this.latestForexAnalysis[targetAsset] = fxAnalysis;
      this.emitSwrTerminalLogs('FOREX CFD', targetAsset, fxAnalysis.strengthWeakness);
      this.emitStateUpdate();
    } catch (err) {
      this.logEvent(
        'warn',
        'analysis',
        `Não foi possível carregar velas Forex CFD de ${targetAsset}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  updateConfig(partial: Partial<BotConfig>): BotConfig {
    if (this.executionManager.isConfigLocked()) {
      throw new Error('Pare o robô antes de alterar as configurações.');
    }
    const baseThresholds = this.config.commandCandleThresholds;
    const rawThresholds = partial.commandCandleThresholds;
    const nextThresholds = {
      lookbackCandles: Math.max(
        10,
        Math.min(20, Math.round(Number(rawThresholds?.lookbackCandles ?? baseThresholds.lookbackCandles))),
      ),
      minBodyPercentCommand: Math.max(
        50,
        Math.min(90, Number(rawThresholds?.minBodyPercentCommand ?? baseThresholds.minBodyPercentCommand)),
      ),
      maxOpposingWickPercent: Math.max(
        5,
        Math.min(35, Number(rawThresholds?.maxOpposingWickPercent ?? baseThresholds.maxOpposingWickPercent)),
      ),
      minClosePositionCallPercent: Math.max(
        65,
        Math.min(98, Number(rawThresholds?.minClosePositionCallPercent ?? baseThresholds.minClosePositionCallPercent)),
      ),
      maxClosePositionPutPercent: Math.max(
        2,
        Math.min(35, Number(rawThresholds?.maxClosePositionPutPercent ?? baseThresholds.maxClosePositionPutPercent)),
      ),
      minBodyExpansionMultiplier: Math.max(
        1.05,
        Math.min(2.5, Number(rawThresholds?.minBodyExpansionMultiplier ?? baseThresholds.minBodyExpansionMultiplier)),
      ),
      maxAnomalyMultiplier: Math.max(
        2.0,
        Math.min(5.0, Number(rawThresholds?.maxAnomalyMultiplier ?? baseThresholds.maxAnomalyMultiplier)),
      ),
    };

    const baseFx: ForexCfdConfig = this.config.forexConfig ?? DEFAULT_FOREX_CONFIG;
    const rawFx = partial.forexConfig;
    const nextFx: ForexCfdConfig = {
      activeForexAsset:
        typeof rawFx?.activeForexAsset === 'string' && rawFx.activeForexAsset.trim()
          ? rawFx.activeForexAsset.trim()
          : baseFx.activeForexAsset,
      selectedForexAssets:
        Array.isArray(rawFx?.selectedForexAssets) && rawFx.selectedForexAssets.length > 0
          ? rawFx.selectedForexAssets
          : baseFx.selectedForexAssets,
      timeframeSeconds: [60, 300, 900, 3600].includes(Number(rawFx?.timeframeSeconds ?? baseFx.timeframeSeconds))
        ? Number(rawFx?.timeframeSeconds ?? baseFx.timeframeSeconds)
        : 300,
      volumeMode: rawFx?.volumeMode === 'FIXED' ? 'FIXED' : rawFx?.volumeMode === 'AUTO' ? 'AUTO' : baseFx.volumeMode,
      fixedVolumeAmount: Math.max(1, Number(rawFx?.fixedVolumeAmount ?? baseFx.fixedVolumeAmount)),
      riskPercentPerTrade: Math.max(0.25, Math.min(10, Number(rawFx?.riskPercentPerTrade ?? baseFx.riskPercentPerTrade))),
      leverage: Math.max(1, Math.min(500, Math.round(Number(rawFx?.leverage ?? baseFx.leverage)))),
      stopLossAtrMultiplier: Math.max(0.8, Math.min(5, Number(rawFx?.stopLossAtrMultiplier ?? baseFx.stopLossAtrMultiplier))),
      takeProfitRiskReward: Math.max(1.0, Math.min(6, Number(rawFx?.takeProfitRiskReward ?? baseFx.takeProfitRiskReward))),
      maxConcurrentPositions: Math.max(1, Math.min(10, Math.round(Number(rawFx?.maxConcurrentPositions ?? baseFx.maxConcurrentPositions)))),
      dailyLossLimit: Math.max(1, Number(rawFx?.dailyLossLimit ?? baseFx.dailyLossLimit)),
      dailyProfitTarget: Math.max(1, Number(rawFx?.dailyProfitTarget ?? baseFx.dailyProfitTarget)),
      maxDailyTrades: Math.max(1, Math.min(200, Math.round(Number(rawFx?.maxDailyTrades ?? baseFx.maxDailyTrades)))),
      minConfidence: Math.max(55, Math.min(95, Math.round(Number(rawFx?.minConfidence ?? baseFx.minConfidence)))),
      cooldownSeconds: Math.max(0, Math.min(3600, Math.round(Number(rawFx?.cooldownSeconds ?? baseFx.cooldownSeconds)))),
    };

    if (!nextFx.selectedForexAssets.includes(nextFx.activeForexAsset)) {
      nextFx.selectedForexAssets = [nextFx.activeForexAsset, ...nextFx.selectedForexAssets];
    }

    const rawRequestedMarket =
      partial.selectedMarket !== undefined ? partial.selectedMarket : partial.tradingMode;
    let nextTradingMode: MarketType = this.executionManager.getSelectedMarket();
    if (rawRequestedMarket !== undefined) {
      const normalized = normalizeMarketType(rawRequestedMarket, nextTradingMode);
      if (normalized !== nextTradingMode) {
        this.executionManager.selectMarket(normalized, true);
      }
      nextTradingMode = normalized;
    }

    const ALLOWED_FIXED_DURATIONS = [1, 5, 15, 30, 60];
    let nextDurationMinutes = ALLOWED_FIXED_DURATIONS.includes(this.config.durationMinutes)
      ? this.config.durationMinutes
      : 1;
    let durationChanged = false;

    if (partial.durationMinutes !== undefined) {
      const requestedDuration = Number(partial.durationMinutes);
      if (!ALLOWED_FIXED_DURATIONS.includes(requestedDuration)) {
        throw new Error('Tempo de expiração inválido. Escolha 1 minuto, 5 minutos, 15 minutos, 30 minutos ou 1 hora.');
      }
      if (requestedDuration !== this.config.durationMinutes) {
        nextDurationMinutes = requestedDuration;
        durationChanged = true;
      }
    }

    if (partial.preferredStrategy && partial.preferredStrategy !== 'AUTO') {
      this.logEvent(
        'info',
        'risk',
        'Seleção manual de estratégia ignorada: todas as estratégias operam exclusivamente dentro do motor A Lógica do Preço.',
      );
    }

    const nextSelectionMode: AssetSelectionMode =
      partial.assetSelectionMode === 'MANUAL' ? 'MANUAL' : 'AUTO';
    const nextAllowedMarket = normalizeAllowedMarketFilter(
      partial.allowedMarketCategories ?? this.config.allowedMarketCategories,
    );
    const nextGaleConfig = normalizeStoredGaleConfig(
      partial.galeConfig !== undefined
        ? { ...(this.config.galeConfig ?? {}), ...partial.galeConfig }
        : this.config.galeConfig,
    );
    const rawRefBal =
      partial.referenceBalance !== undefined ? partial.referenceBalance : this.config.referenceBalance;
    const nextRefBal =
      rawRefBal !== null && rawRefBal !== undefined && Number.isFinite(Number(rawRefBal)) && Number(rawRefBal) > 0
        ? Number(Number(rawRefBal).toFixed(2))
        : null;

    const next: BotConfig = {
      ...this.config,
      ...partial,
      selectedMarket: nextTradingMode,
      tradingMode: nextTradingMode,
      assetSelectionMode: nextSelectionMode,
      preferredStrategy: 'AUTO',
      allowedMarketCategories: nextAllowedMarket,
      referenceBalance: nextRefBal,
      minPayoutPercent: Math.max(
        50,
        Math.min(99, Math.round(Number(partial.minPayoutPercent ?? this.config.minPayoutPercent ?? 75))),
      ),
      allowDigitalFallback:
        partial.allowDigitalFallback !== undefined
          ? Boolean(partial.allowDigitalFallback)
          : (this.config.allowDigitalFallback ?? true),
      stakeAmount: Math.max(1, Number(partial.stakeAmount ?? this.config.stakeAmount)),
      maxConcurrentTrades: Math.max(1, Math.min(10, Number(partial.maxConcurrentTrades ?? this.config.maxConcurrentTrades))),
      dailyLossLimit: Math.max(1, Number(partial.dailyLossLimit ?? this.config.dailyLossLimit)),
      dailyProfitTarget: Math.max(1, Number(partial.dailyProfitTarget ?? this.config.dailyProfitTarget)),
      maxDailyTrades: Math.max(1, Number(partial.maxDailyTrades ?? this.config.maxDailyTrades)),
      maxConsecutiveLosses: Math.max(1, Number(partial.maxConsecutiveLosses ?? this.config.maxConsecutiveLosses)),
      minConfidence: Math.max(55, Math.min(95, Number(partial.minConfidence ?? this.config.minConfidence))),
      durationMinutes: nextDurationMinutes,
      timeframeSeconds: [60, 300, 900, 1800, 3600, 14400].includes(Number(partial.timeframeSeconds ?? this.config.timeframeSeconds))
        ? Number(partial.timeframeSeconds ?? this.config.timeframeSeconds)
        : 60,
      cooldownSeconds: Math.max(0, Math.min(3600, Math.round(Number(partial.cooldownSeconds ?? this.config.cooldownSeconds ?? 60)))),
      maxExposureAmount: Math.max(
        1,
        Number(partial.maxExposureAmount ?? this.config.maxExposureAmount ?? 10),
      ),
      requireEntryConfirmation:
        partial.requireEntryConfirmation !== undefined
          ? Boolean(partial.requireEntryConfirmation)
          : Boolean(this.config.requireEntryConfirmation),
      galeConfig: nextGaleConfig,
      commandCandleThresholds: nextThresholds,
      forexConfig: nextFx,
    };

    if (!Array.isArray(next.selectedAssets) || next.selectedAssets.length === 0) {
      next.selectedAssets = [next.activeChartAsset];
    }

    const chartChanged =
      next.activeChartAsset !== this.config.activeChartAsset ||
      next.timeframeSeconds !== this.config.timeframeSeconds ||
      durationChanged;
    const forexChanged =
      nextFx.activeForexAsset !== baseFx.activeForexAsset ||
      nextFx.timeframeSeconds !== baseFx.timeframeSeconds;

    this.config = next;
    if (!nextGaleConfig.enabled) {
      this.currentGaleLevel = 0;
    } else if (this.currentGaleLevel > nextGaleConfig.maxLevels) {
      this.currentGaleLevel = 0;
    }
    saveBotConfig(this.userKey, next);

    if (durationChanged) {
      this.autoSelectedAsset = null;
      this.autoSelectedStrategy = null;
      this.autoSelectedStrategyName = 'A Lógica do Preço';
      this.latestInternalModulesUsed = [];
      this.autoSelectedDirection = null;
      this.autoSelectedModality = null;
      this.autoSelectedDurationMinutes = next.durationMinutes;
      this.latestAnalysis = {};
      this.pairDiagnosticsMap.clear();
      const durLabel = next.durationMinutes === 60 ? '1 hora' : `${next.durationMinutes} min`;
      this.logEvent('success', 'risk', `Expiração fixa da sessão alterada pelo utilizador para ${durLabel}.`);
    } else {
      this.logEvent('info', 'risk', 'Configurações do robô e gestão de risco atualizadas.');
    }

    if (chartChanged) {
      void this.primeChartCandles(next.activeChartAsset);
    }
    if (forexChanged || nextTradingMode === 'FOREX') {
      void this.primeForexCandles(nextFx.activeForexAsset);
    }
    this.emitStateUpdate();
    return next;
  }

  selectMarket(rawMarket: unknown): ExecutionControlNotice {
    const notice = this.executionManager.selectMarket(rawMarket, true);
    const nextMarket = notice.market;
    this.config.selectedMarket = nextMarket;
    this.config.tradingMode = nextMarket;
    saveBotConfig(this.userKey, this.config);
    this.logEvent(
      'info',
      'risk',
      `Mercado alterado explicitamente pelo utilizador para ${nextMarket} (${getMotorForMarket(nextMarket)}).`,
    );
    if (nextMarket === 'FOREX') {
      const fxAsset = this.config.forexConfig?.activeForexAsset ?? 'EURUSD';
      void this.primeForexCandles(fxAsset);
    } else {
      void this.primeChartCandles(this.config.activeChartAsset);
    }
    this.emitStateUpdate();
    return notice;
  }

  switchAccount(mode: AccountMode, confirmRealPhrase?: string, balanceId?: number): void {
    if (this.executionManager.isConfigLocked()) {
      throw new Error('Pare o robô ativo antes de alternar o modo de conta.');
    }
    this.clearPendingOpportunity();

    if (mode === 'REAL') {
      if (!this.demoValidated) {
        throw new Error(
          'A conta REAL permanece bloqueada até concluir pelo menos uma operação ou verificação em conta DEMO (PRACTICE).',
        );
      }
      if (!this.realAccountConfirmed) {
        if (confirmRealPhrase?.trim().toUpperCase() !== 'CONFIRMAR REAL') {
          throw new Error('Confirmação explícita necessária para ativar a conta REAL.');
        }
        this.realAccountConfirmed = true;
        updateSessionFlags(this.rawToken, { realConfirmed: true });
      }
    }

    const selected = this.client.switchAccountMode(mode, balanceId);
    updateSessionFlags(this.rawToken, { accountMode: mode });
    this.reconciliation.evaluateBalanceSync(selected, mode);
    this.sessionStartedAt = null;
    this.sessionGoalReached = false;
    this.consecutiveExecutionFailures = 0;
    this.pausedByConsecutiveLosses = false;
    this.consecutiveLossPauseReason = null;
    this.consecutiveLossStreakCursorMs = Date.now();
    this.criticalIntegrityError = null;
    this.invalidateAllAuthorizedSignals('ALTERACAO_CONTA');
    this.autoSelectedAsset = null;
    this.autoSelectedStrategy = null;
    this.autoSelectedStrategyName = 'A Lógica do Preço';
    this.latestInternalModulesUsed = [];
    this.autoSelectedDirection = null;
    this.autoSelectedModality = null;
    this.autoSelectedDurationMinutes = null;
    this.lastExecutionStatusLabel = null;
    this.latestMhiStatus = null;
    const accountDesc =
      mode === 'REAL'
        ? 'CONTA REAL'
        : mode === 'TOURNAMENT'
          ? `CONTA TORNEIO (${selected.tournamentName || `#${selected.id}`} · ${selected.amount.toFixed(2)} ${selected.currency})`
          : 'CONTA DEMO (PRACTICE)';
    this.logEvent(
      mode === 'REAL' ? 'warn' : 'info',
      'auth',
      `Conta alterada para ${accountDesc}.`,
    );
    this.emitStateUpdate();
  }

  validateDemoExplicitly(): void {
    this.demoValidated = true;
    updateSessionFlags(this.rawToken, { demoValidated: true });
    this.logEvent('info', 'risk', 'Verificação de fluxo DEMO confirmada pelo utilizador.');
    this.emitStateUpdate();
  }

  async controlExecution(
    action: 'start' | 'pause' | 'stop' | 'emergency_stop',
    requestedMarket?: MarketType | null,
  ): Promise<ExecutionControlNotice> {
    const hooks = this.getStopOrPauseHooks();
    if (action === 'emergency_stop') {
      return this.emergencyStop();
    }
    if (action === 'pause') {
      const notice = this.executionManager.pause(hooks);
      this.logEvent('warn', 'risk', notice.message);
      this.emitStateUpdate();
      return notice;
    }
    if (action === 'stop') {
      const counts = this.getOpenOperationsCounts();
      const openCount = counts.openTradesCount + counts.openForexPositionsCount;
      const notice = this.executionManager.stop(hooks, 'Parado manualmente pelo utilizador.', {
        openOperationsCount: openCount,
      });
      this.logEvent('info', 'risk', notice.message);
      this.emitStateUpdate();
      return notice;
    }

    // action === 'start'
    const notice = await this.executionManager.requestStart(
      {
        onBeforeStart: async (ctx) => {
          if (this.client.getConnectionStatus() !== 'CONNECTED') {
            return {
              ok: false,
              reason: `Aguarde a ligação WebSocket ativa com a ${this.client.brokerLabel} antes de iniciar o robô.`,
            };
          }
          if (this.client.getAccountMode() === 'REAL') {
            if (!this.demoValidated || !this.realAccountConfirmed) {
              return {
                ok: false,
                reason: 'Conta REAL bloqueada: exige validação prévia em DEMO e confirmação explícita.',
              };
            }
          }

          if (ctx.market === 'FOREX') {
            if (this.client.brokerId === 'QUOTEX') {
              return {
                ok: false,
                reason:
                  'A Quotex opera apenas Opções Binárias. Forex não é suportado pela integração atual (sem simulação).',
              };
            }
            if (this.client.getAccountMode() === 'TOURNAMENT') {
              return {
                ok: false,
                reason:
                  'As contas de torneio operam exclusivamente em Opções Binárias. Alterne para DEMO ou REAL para operar Forex.',
              };
            }

            let assetsMeta = this.client.getCachedAssets();
            if (assetsMeta.length === 0) {
              assetsMeta = await this.refreshAndTrackAssets(false).catch(() => []);
            }
            if (!this.executionManager.isRunCurrent(ctx)) {
              return { ok: false, reason: 'Inicialização interrompida.' };
            }
            const cfdAssets = assetsMeta.filter(
              (a) =>
                a.availabilityStatus === 'AVAILABLE' &&
                (Boolean(a.cfdSupported) ||
                  a.cfdAvailabilityStatus === 'AVAILABLE' ||
                  Boolean(a.supportedModalities?.includes('forex'))),
            );
            if (assetsMeta.length > 0 && cfdAssets.length === 0) {
              return {
                ok: false,
                reason: `Motor Forex indisponível na ${this.client.brokerLabel}: nenhum ativo Forex CFD confirmado neste momento.`,
              };
            }

            const fxCfg = this.config.forexConfig ?? DEFAULT_FOREX_CONFIG;
            const stats = this.computeForexRiskStats();
            if (stats.dailyProfitLoss <= -fxCfg.dailyLossLimit) {
              return { ok: false, reason: 'Limite de perda diária Forex já atingido hoje.' };
            }
            if (stats.dailyProfitLoss >= fxCfg.dailyProfitTarget) {
              return { ok: false, reason: 'Meta de ganho diário Forex já atingida hoje.' };
            }
            if (stats.totalTradesToday >= fxCfg.maxDailyTrades) {
              return { ok: false, reason: 'Limite máximo de operações Forex diárias atingido.' };
            }

            const activeBal = this.client.getActiveBalance();
            const volCheck = calculateForexPositionVolume({
              balanceAmount: activeBal?.amount ?? 0,
              dailyLossRemaining: stats.dailyLossRemaining,
              forexConfig: fxCfg,
            });
            if (!activeBal || !volCheck.allowed || activeBal.amount < volCheck.volume) {
              return {
                ok: false,
                reason:
                  volCheck.reason ||
                  'Saldo insuficiente para operar Forex com os parâmetros definidos.',
              };
            }
            return { ok: true };
          }

          // BINARY validation
          if (this.criticalIntegrityError) {
            return { ok: false, reason: this.criticalIntegrityError };
          }
          if (this.reconciliation.isReconnectSyncPending()) {
            await this.reconcileAndSettleTrades(true, true);
            const postSyncGate = this.reconciliation.canAuthorizeEntry(null, null);
            if (!postSyncGate.ok) {
              return {
                ok: false,
                reason: postSyncGate.reason || 'Sincronização pós-reconexão ainda pendente.',
              };
            }
          }

          if (this.pausedByConsecutiveLosses) {
            this.pausedByConsecutiveLosses = false;
            this.consecutiveLossPauseReason = null;
            this.consecutiveLossStreakCursorMs = Date.now();
            this.logEvent(
              'info',
              'risk',
              'Retoma manual confirmada após pausa por perdas consecutivas: sequência de perdas reiniciada.',
            );
          }

          const cap = this.evaluateCapitalState();
          if (cap.consecutiveLossReached) {
            const reason = `Pausa automática ativa após ${cap.consecutiveLosses} perdas consecutivas.`;
            this.pausedByConsecutiveLosses = true;
            this.consecutiveLossPauseReason = reason;
            return { ok: false, reason };
          }
          if (cap.lossLimitReached) {
            return {
              ok: false,
              reason:
                cap.stopReason ||
                'Limite de perda já atingido. Ajuste o limite ou aguarde o próximo ciclo.',
            };
          }
          if (cap.goalReached && !this.botStopReason?.includes('Parado manualmente')) {
            return { ok: false, reason: cap.stopReason || 'META ATINGIDA na sessão atual.' };
          }
          if (cap.maxDailyTradesReached) {
            return { ok: false, reason: 'Limite máximo de operações da sessão atingido.' };
          }

          const activeBal = this.client.getActiveBalance();
          if (
            this.client.getAccountMode() === 'TOURNAMENT' &&
            (!activeBal || activeBal.mode !== 'TOURNAMENT')
          ) {
            return {
              ok: false,
              reason: 'Nenhuma conta de torneio inscrita selecionada na corretora.',
            };
          }
          if (!activeBal || activeBal.amount < cap.nextStake) {
            return {
              ok: false,
              reason:
                this.client.getAccountMode() === 'TOURNAMENT'
                  ? 'Saldo insuficiente no torneio selecionado para o valor por operação configurado.'
                  : `Saldo insuficiente (${activeBal?.amount?.toFixed(2) ?? '0.00'}) para a entrada configurada (${cap.nextStake.toFixed(2)}).`,
            };
          }
          return { ok: true };
        },
        onArmEngine: async (ctx) => {
          if (!this.executionManager.isRunCurrent(ctx)) {
            return { ok: false, reason: 'Inicialização cancelada antes de armar o motor.' };
          }
          this.stopLoop();
          this.stopForexLoop();

          if (ctx.market === 'FOREX') {
            this.forexStopReason = null;
            this.forexLoopTimer = setInterval(() => {
              if (this.executionManager.isRunCurrent(ctx)) {
                void this.runForexAnalysisCycle(ctx);
              }
            }, 12_000);
            if (!this.forexLoopTimer) {
              return { ok: false, reason: 'Falha interna ao iniciar o temporizador Forex.' };
            }
            const fxCfg = this.config.forexConfig ?? DEFAULT_FOREX_CONFIG;
            const activeBal = this.client.getActiveBalance();
            this.logEvent(
              'success',
              'risk',
              `Motor Forex (${ctx.motor}) iniciado [${ctx.executionId.slice(0, 8)}] em ${this.client.getAccountMode()} (alavancagem ${fxCfg.leverage}x · meta +${fxCfg.dailyProfitTarget} ${activeBal?.currency ?? 'USD'}).`,
            );
            return { ok: true };
          }

          const isResumingPaused =
            this.sessionStartedAt !== null && !this.sessionGoalReached && this.botStopReason?.includes('Pausa');
          if (!isResumingPaused) {
            this.sessionStartedAt = Date.now();
            this.sessionGoalReached = false;
            this.goalReachedReason = null;
            this.currentGaleLevel = normalizeGaleConfig(this.config.galeConfig).enabled
              ? resolveCurrentGaleLevelFromTrades(
                  listTrades(this.userKey, 200).filter((t) => t.accountMode === this.client.getAccountMode()),
                  this.config.galeConfig,
                  this.sessionStartedAt,
                )
              : 0;
            this.opportunitiesAnalyzedCount = 0;
            this.autoSelectedAsset = null;
            this.autoSelectedStrategy = null;
            this.autoSelectedStrategyName = 'A Lógica do Preço';
            this.latestInternalModulesUsed = [];
            this.autoSelectedDirection = null;
            this.autoSelectedModality = null;
            this.autoSelectedDurationMinutes = this.config.durationMinutes;
            this.lastExecutionStatusLabel = null;
            this.latestMhiStatus = null;
            this.antiLossWindowStore.clear();
          }
          this.consecutiveExecutionFailures = 0;
          this.botStopReason = null;

          this.loopTimer = setInterval(() => {
            if (this.executionManager.isRunCurrent(ctx)) {
              void this.runAnalysisCycle(ctx);
            }
          }, 12_000);
          if (!this.loopTimer) {
            return { ok: false, reason: 'Falha interna ao iniciar o temporizador Binárias.' };
          }

          const activeBal = this.client.getActiveBalance();
          const tfLabel = formatTimeframeLabel(this.config.timeframeSeconds);
          this.logEvent(
            'success',
            'risk',
            `GUANY IQ BOT (${ctx.motor}) iniciado [${ctx.executionId.slice(0, 8)}] em ${this.client.getAccountMode()} (TF ${tfLabel} · entrada ${this.config.stakeAmount} ${activeBal?.currency ?? 'USD'} · meta +${this.config.dailyProfitTarget}).`,
          );
          return { ok: true };
        },
        onTriggerFirstCycle: (ctx) => {
          if (!this.executionManager.isRunCurrent(ctx)) return;
          if (ctx.market === 'FOREX') {
            void this.runForexAnalysisCycle(ctx);
          } else {
            void this.runAnalysisCycle(ctx);
          }
        },
      },
      requestedMarket ?? null,
      (m) => this.isDuplicateEngineActive?.(m) ?? false,
    );

    if (notice.outcome === 'ERROR') {
      this.logEvent('error', 'risk', notice.message);
    } else if (notice.idempotent) {
      this.logEventThrottled(
        `duplicate_start:${notice.market}`,
        10_000,
        'info',
        'risk',
        notice.message,
      );
    }
    this.emitStateUpdate();
    return notice;
  }

  async startBot(): Promise<ExecutionControlNotice> {
    if (this.executionManager.getSelectedMarket() !== 'BINARY') {
      this.selectMarket('BINARY');
    }
    return this.controlExecution('start', 'BINARY');
  }

  pauseBot(): ExecutionControlNotice {
    const notice = this.executionManager.pause(this.getStopOrPauseHooks());
    this.logEvent('warn', 'risk', notice.message);
    this.emitStateUpdate();
    return notice;
  }

  stopBot(): ExecutionControlNotice {
    const counts = this.getOpenOperationsCounts();
    const notice = this.executionManager.stop(
      this.getStopOrPauseHooks(),
      'Robô parado manualmente pelo utilizador.',
      { openOperationsCount: counts.openTradesCount + counts.openForexPositionsCount },
    );
    this.logEvent('info', 'risk', notice.message);
    this.emitStateUpdate();
    return notice;
  }

  async startForexBot(): Promise<ExecutionControlNotice> {
    if (this.executionManager.getSelectedMarket() !== 'FOREX') {
      this.selectMarket('FOREX');
    }
    return this.controlExecution('start', 'FOREX');
  }

  pauseForexBot(): ExecutionControlNotice {
    const notice = this.executionManager.pause(this.getStopOrPauseHooks());
    this.logEvent('warn', 'risk', notice.message);
    this.emitStateUpdate();
    return notice;
  }

  stopForexBot(): ExecutionControlNotice {
    const counts = this.getOpenOperationsCounts();
    const notice = this.executionManager.stop(
      this.getStopOrPauseHooks(),
      'Motor Forex parado manualmente pelo utilizador.',
      { openOperationsCount: counts.openTradesCount + counts.openForexPositionsCount },
    );
    this.logEvent('info', 'risk', notice.message);
    this.emitStateUpdate();
    return notice;
  }

  emergencyStop(): ExecutionControlNotice {
    const hadPending = Boolean(this.pendingOpportunity);
    const counts = this.getOpenOperationsCounts();
    const openCount = counts.openTradesCount + counts.openForexPositionsCount;
    const cancelSummary = hadPending
      ? 'oportunidade pendente cancelada; contratos já abertos seguem na corretora'
      : 'contratos já abertos seguem acompanhados na corretora';
    const notice = this.executionManager.emergencyStop(
      this.getStopOrPauseHooks(),
      openCount,
      cancelSummary,
    );
    this.botStopReason = notice.message;
    this.forexStopReason = notice.message;
    this.logEvent('error', 'risk', notice.message);
    this.emitStateUpdate();
    return notice;
  }

  private clearPendingOpportunity(cooldownMs?: number): void {
    if (this.pendingOpportunityTimer) {
      clearTimeout(this.pendingOpportunityTimer);
      this.pendingOpportunityTimer = null;
    }
    if (cooldownMs && cooldownMs > 0 && this.pendingOpportunity?.asset) {
      this.setAssetCooldown(this.pendingOpportunity.asset, cooldownMs / 1000, 0);
    }
    this.pendingOpportunity = null;
    this.pendingCandidateCache = null;
  }

  async confirmPendingOpportunity(opportunityId: string): Promise<SessionSnapshot> {
    if (!this.executionManager.isRunning('BINARY') || this.executionManager.isEmergencyActive()) {
      throw new Error('O robô precisa estar em execução para confirmar a entrada.');
    }
    if (!this.pendingOpportunity || !this.pendingCandidateCache || this.pendingOpportunity.id !== opportunityId) {
      throw new Error('Nenhuma oportunidade pendente correspondente para confirmação.');
    }
    if (Date.now() > this.pendingOpportunity.expiresAt) {
      const expiredAsset = this.pendingOpportunity.asset;
      this.clearPendingOpportunity(30_000);
      this.lastExecutionStatusLabel = `Oportunidade expirada (${expiredAsset})`;
      this.emitStateUpdate();
      throw new Error('A janela de confirmação desta oportunidade expirou.');
    }

    const cached = this.pendingCandidateCache;
    this.clearPendingOpportunity();
    this.lastExecutionStatusLabel = `A enviar entrada confirmada em ${cached.asset}...`;
    this.logEvent(
      'info',
      'trade',
      `Entrada confirmada manualmente pelo utilizador em ${cached.asset} (${cached.analysis.direction}). A enviar ordem à ${this.client.brokerLabel}...`,
    );
    this.emitStateUpdate();

    const outcome = await this.executeValidatedBinaryCandidate(cached);
    if (outcome === 'EXECUTED' && this.config.activeChartAsset !== cached.asset) {
      this.config.activeChartAsset = cached.asset;
      saveBotConfig(this.userKey, this.config);
    }
    this.emitStateUpdate();
    return this.getSnapshot();
  }

  rejectPendingOpportunity(opportunityId: string): SessionSnapshot {
    if (!this.pendingOpportunity || this.pendingOpportunity.id !== opportunityId) {
      throw new Error('Nenhuma oportunidade pendente correspondente para rejeição.');
    }
    const asset = this.pendingOpportunity.asset;
    const direction = this.pendingOpportunity.direction;
    const cooldownMs = Math.max(30_000, (this.config.cooldownSeconds ?? 60) * 1000);
    this.clearPendingOpportunity(cooldownMs);
    this.lastExecutionStatusLabel = `Entrada rejeitada manualmente (${asset})`;
    this.logEvent(
      'info',
      'trade',
      `Entrada rejeitada manualmente pelo utilizador em ${asset} (${direction}). A retomar varredura.`,
    );
    this.emitStateUpdate();
    return this.getSnapshot();
  }

  private stopLoop(): void {
    if (this.loopTimer) {
      clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
  }

  private stopForexLoop(): void {
    if (this.forexLoopTimer) {
      clearInterval(this.forexLoopTimer);
      this.forexLoopTimer = null;
    }
  }

  private computeStrategyMemoryBonus(): Partial<Record<ConcreteStrategyId, number>> {
    const bonus: Partial<Record<ConcreteStrategyId, number>> = {};
    const metrics = getStrategyPerformanceMetrics(this.userKey);
    for (const m of metrics) {
      const decided = m.wins + m.losses;
      if (decided < 5 || m.winRatePercent === null) continue;
      // Bounded empirical tilt (-6 to +6 pts) strictly without bypassing minConfidence or risk controls
      const delta = ((m.winRatePercent - 55) / 45) * 6;
      bonus[m.strategyId] = Math.round(Math.max(-6, Math.min(6, delta)));
    }
    return bonus;
  }

  private computeMhiSequenceBonus(): Record<string, number> {
    const bonus: Record<string, number> = {};
    const stats = getMhiStats(this.userKey);
    for (const bucket of stats.bySequence) {
      const decided = bucket.wins + bucket.losses;
      if (decided < 5 || bucket.winRatePercent === null) continue;
      const delta = ((bucket.winRatePercent - 55) / 45) * 6;
      bonus[bucket.key] = Math.round(Math.max(-5, Math.min(6, delta)));
    }
    return bonus;
  }

  private pushLifecycleEvent(params: {
    asset: string;
    stage: ExecutionStage;
    modality: MarketModality | 'unknown';
    strategyId: ConcreteStrategyId | null;
    direction: TradeDirection | ForexDirection | null;
    message: string;
    orderId?: string | null;
    rejectionCategory?: RejectionCategory | null;
    rawBrokerResponse?: string | null;
  }): void {
    if (params.stage === 'SINAL_IDENTIFICADO') this.lifecycleCounters.signalsConfirmed += 1;
    else if (params.stage === 'ORDEM_ENVIADA') this.lifecycleCounters.ordersSent += 1;
    else if (params.stage === 'ORDEM_ACEITE') this.lifecycleCounters.ordersAccepted += 1;
    else if (params.stage === 'ORDEM_REJEITADA') this.lifecycleCounters.ordersRejected += 1;

    this.recentLifecycle.unshift({
      id: crypto.randomUUID(),
      asset: params.asset,
      stage: params.stage,
      modality: params.modality,
      strategyId: params.strategyId,
      direction: params.direction,
      message: params.message,
      orderId: params.orderId ?? null,
      rejectionCategory: params.rejectionCategory ?? null,
      rawBrokerResponse: params.rawBrokerResponse ?? null,
      timestamp: Date.now(),
    });
    if (this.recentLifecycle.length > 60) {
      this.recentLifecycle.length = 60;
    }
  }

  private upsertPairDiagnostic(
    assetName: string,
    meta: AssetMarketInfo | undefined,
    analysis: TradeSignalAnalysis | null,
    overrideRejection?: string,
  ): void {
    const modalitiesOpen: MarketModality[] = [];
    if (meta?.turboOpen) modalitiesOpen.push('turbo');
    if (meta?.binaryOpen) modalitiesOpen.push('binary');
    if (meta?.digitalOpen) modalitiesOpen.push('digital');
    if (meta?.cfdSupported) modalitiesOpen.push('forex');

    const payout = meta?.payoutPercent ?? null;
    const checksPassed = analysis?.decisionChecks11
      ? analysis.decisionChecks11.filter((c) => c.passed).length
      : analysis?.priceAction.decisionChecks.filter((c) => c.passed).length ?? 0;

    const qualityScore = Math.round(
      (meta?.isOpen ? 20 : 0) +
      (payout ? Math.min(20, payout / 5) : 0) +
      ((analysis?.confidenceScore ?? 0) * 0.6),
    );

    const rejectionReasons = overrideRejection
      ? [overrideRejection]
      : (analysis?.rejectionReasons ?? []);

    this.pairDiagnosticsMap.set(assetName, {
      asset: assetName,
      category: meta?.category ?? (assetName.endsWith('-OTC') ? 'OTC' : 'FOREX'),
      otc: meta?.otc ?? assetName.endsWith('-OTC'),
      isOpen: Boolean(meta?.isOpen),
      modalitiesOpen,
      payoutPercent: payout,
      qualityScore,
      opportunityFound: Boolean(
        analysis && (analysis.direction !== 'AGUARDAR' || analysis.confidenceScore >= 65),
      ),
      signalConfirmed: Boolean(analysis && analysis.direction !== 'AGUARDAR'),
      direction: analysis?.direction ?? 'AGUARDAR',
      confidenceScore: analysis?.confidenceScore ?? 0,
      selectedStrategy: analysis?.strategyUsed ?? null,
      decisionChecksPassed: checksPassed,
      rejectionReasons,
      lastAnalyzedAt: Date.now(),
    });
  }

  private resolveCompatibleAssetProfile(asset: AssetMarketInfo): {
    durationMinutes: number;
    modality: MarketModality;
    payoutPercent: number | null;
  } | null {
    const nextStake = calculateGaleSchedule(
      this.config.stakeAmount,
      this.config.galeConfig,
      this.currentGaleLevel,
    ).nextStake;

    if (!asset.isOpen || asset.availabilityStatus !== 'AVAILABLE') return null;
    if (asset.optionType === 'closed' || asset.optionType === 'unknown') return null;
    if (asset.minAmount && nextStake < asset.minAmount) return null;
    if (asset.maxAmount && nextStake > asset.maxAmount) return null;

    const allowDigital = this.config.allowDigitalFallback ?? true;
    const fixedDuration = this.config.durationMinutes;

    if (this.client.brokerId === 'QUOTEX') {
      if (!asset.binaryOpen) return null;
      const exps = asset.supportedExpirations;
      if (!exps || exps.length === 0 || exps.includes(fixedDuration)) {
        return {
          durationMinutes: fixedDuration,
          modality: 'binary',
          payoutPercent: asset.payoutPercent ?? asset.binaryPayoutPercent ?? null,
        };
      }
      return null;
    }

    const turboExps =
      asset.turboSupportedExpirations !== undefined
        ? asset.turboSupportedExpirations
        : [1, 2, 3, 4, 5];
    const binaryExps =
      asset.binarySupportedExpirations && asset.binarySupportedExpirations.length > 0
        ? asset.binarySupportedExpirations
        : [15, 30, 45, 60];
    const digitalExps =
      asset.digitalSupportedExpirations && asset.digitalSupportedExpirations.length > 0
        ? asset.digitalSupportedExpirations
        : [1, 5, 15];

    const turboDeadtimeOk =
      asset.turboDeadtimeSeconds === undefined ||
      asset.turboDeadtimeSeconds === null ||
      asset.turboDeadtimeSeconds < fixedDuration * 60;
    const turboAmountOk =
      (!asset.turboMinAmount || nextStake >= asset.turboMinAmount) &&
      (!asset.turboMaxAmount || nextStake <= asset.turboMaxAmount);
    const binaryAmountOk =
      (!asset.binaryMinAmount || nextStake >= asset.binaryMinAmount) &&
      (!asset.binaryMaxAmount || nextStake <= asset.binaryMaxAmount);

    if (
      fixedDuration <= 5 &&
      asset.turboOpen === true &&
      turboDeadtimeOk &&
      turboAmountOk &&
      turboExps.includes(fixedDuration)
    ) {
      return {
        durationMinutes: fixedDuration,
        modality: 'turbo',
        payoutPercent: asset.turboPayoutPercent ?? asset.payoutPercent ?? null,
      };
    }
    if (
      allowDigital &&
      [1, 5, 15].includes(fixedDuration) &&
      asset.digitalOpen === true &&
      digitalExps.includes(fixedDuration)
    ) {
      return {
        durationMinutes: fixedDuration,
        modality: 'digital',
        payoutPercent: asset.digitalPayoutPercent ?? asset.payoutPercent ?? null,
      };
    }
    if (
      fixedDuration > 5 &&
      asset.binaryOpen === true &&
      binaryAmountOk &&
      binaryExps.includes(fixedDuration)
    ) {
      return {
        durationMinutes: fixedDuration,
        modality: 'binary',
        payoutPercent: asset.binaryPayoutPercent ?? asset.payoutPercent ?? null,
      };
    }

    if (
      asset.turboOpen === undefined &&
      asset.binaryOpen === undefined &&
      asset.digitalOpen === undefined
    ) {
      if (asset.supportedExpirations && asset.supportedExpirations.length > 0) {
        if (asset.supportedExpirations.includes(fixedDuration)) {
          return {
            durationMinutes: fixedDuration,
            modality: fixedDuration <= 5 ? 'turbo' : 'binary',
            payoutPercent: asset.payoutPercent ?? null,
          };
        }
      } else {
        const matchesType =
          fixedDuration <= 5 ? asset.optionType === 'turbo' : asset.optionType === 'binary';
        if (matchesType) {
          return {
            durationMinutes: fixedDuration,
            modality: fixedDuration <= 5 ? 'turbo' : 'binary',
            payoutPercent: asset.payoutPercent ?? null,
          };
        }
      }
    }

    return null;
  }

  private selectAutonomousTargetsForCycle(assetsMeta: AssetMarketInfo[]): Array<{
    asset: string;
    durationMinutes: number;
    timeframeSeconds: number;
    modality: MarketModality;
    assetInfo: AssetMarketInfo;
  }> {
    const isAuto = (this.config.assetSelectionMode ?? 'AUTO') === 'AUTO';
    const configuredTimeframe = this.config.timeframeSeconds;
    const fixedDuration = this.config.durationMinutes;
    const allowedMarketFilter = normalizeAllowedMarketFilter(this.config.allowedMarketCategories);
    const nextStake = calculateGaleSchedule(
      this.config.stakeAmount,
      this.config.galeConfig,
      this.currentGaleLevel,
    ).nextStake;
    const now = Date.now();
    const activeBal = this.client.getActiveBalance();

    if (!isAuto) {
      return this.config.selectedAssets
        .filter((name) => {
          const meta = assetsMeta.find((a) => a.name === name);
          return isAssetAllowedByMarketFilter(classifyMarketCategory(name, meta), allowedMarketFilter);
        })
        .map((name) => {
          const meta = assetsMeta.find((a) => a.name === name);
          return {
            asset: name,
            durationMinutes: fixedDuration,
            timeframeSeconds: configuredTimeframe,
            modality:
              meta?.optionType === 'digital'
                ? 'digital'
                : meta?.optionType === 'binary'
                  ? 'binary'
                  : 'turbo',
            assetInfo: meta ?? {
              id: 0,
              name,
              category: name.endsWith('-OTC') ? 'OTC' : 'FOREX',
              isOpen: false,
              payoutPercent: null,
              optionType: 'unknown',
              availabilityStatus: 'UNKNOWN',
            },
          };
        });
    }

    const minPayout = this.config.minPayoutPercent ?? 70;
    const assetPerf = new Map(
      getAssetPerformanceMetrics(this.userKey).map((m) => [m.asset, m]),
    );

    const compatible: Array<{
      asset: string;
      durationMinutes: number;
      timeframeSeconds: number;
      modality: MarketModality;
      assetInfo: AssetMarketInfo;
      preScore: number;
    }> = [];

    for (const a of assetsMeta) {
      if (!isAssetAllowedByMarketFilter(classifyMarketCategory(a.name, a), allowedMarketFilter)) {
        continue;
      }
      if (!a.isOpen || a.availabilityStatus !== 'AVAILABLE') continue;
      if (this.getAssetCooldownRemainingSec(a.name) > 0) continue;
      if (activeBal && Number.isFinite(activeBal.amount) && activeBal.amount < nextStake) {
        continue;
      }
      const profile = this.resolveCompatibleAssetProfile(a);
      if (!profile) {
        this.upsertPairDiagnostic(
          a.name,
          a,
          this.latestAnalysis[a.name] ?? null,
          `Expiração fixa ${fixedDuration}m não suportada por ${a.name}.`,
        );
        continue;
      }

      const perf = assetPerf.get(a.name);
      let perfBoost = 0;
      if (perf && perf.settledTrades >= 3 && perf.winRatePercent !== null) {
        perfBoost = ((perf.winRatePercent - 55) / 45) * 10;
      }
      if (perf && perf.rejected >= 3 && perf.settledTrades === 0) {
        perfBoost -= 8;
      }

      const payoutVal = profile.payoutPercent ?? a.payoutPercent ?? 70;
      compatible.push({
        asset: a.name,
        durationMinutes: fixedDuration,
        timeframeSeconds: configuredTimeframe,
        modality: profile.modality,
        assetInfo: a,
        preScore: payoutVal + perfBoost,
      });
    }

    const preferredPool = compatible.filter(
      (c) => (c.assetInfo.payoutPercent ?? 0) >= minPayout,
    );
    const pool = preferredPool.length > 0 ? preferredPool : compatible;
    pool.sort((a, b) => b.preScore - a.preScore);

    // Ensure broad market category coverage (FOREX, OTC, CRYPTO, COMMODITIES)
    const picked: typeof compatible = [];
    const pickedNames = new Set<string>();
    const categories: Array<AssetMarketInfo['category']> = ['FOREX', 'OTC', 'CRYPTO', 'COMMODITIES'];
    for (const cat of categories) {
      const catMatches = pool.filter((item) => item.assetInfo.category === cat).slice(0, 3);
      for (const item of catMatches) {
        if (!pickedNames.has(item.asset)) {
          picked.push(item);
          pickedNames.add(item.asset);
        }
      }
    }
    for (const item of pool) {
      if (picked.length >= 14) break;
      if (!pickedNames.has(item.asset)) {
        picked.push(item);
        pickedNames.add(item.asset);
      }
    }

    if (picked.length === 0) {
      this.autoSelectedDurationMinutes = fixedDuration;
      this.autoSelectedDirection = 'AGUARDAR';
      const durLabel = fixedDuration === 60 ? '1 hora' : `${fixedDuration}m`;
      this.logEventThrottled(
        'auto:no_compatible_assets',
        60_000,
        'warn',
        'risk',
        `[A Lógica do Preço] Nenhum ativo disponível na ${this.client.brokerLabel} suporta a expiração fixa de ${durLabel}. A manter varredura sem alterar a expiração.`,
      );
      return [];
    }

    return picked.map(({ asset, durationMinutes, timeframeSeconds, modality, assetInfo }) => ({
      asset,
      durationMinutes,
      timeframeSeconds,
      modality,
      assetInfo,
    }));
  }

  private async runAnalysisCycle(runCtx?: ActiveRunContext): Promise<void> {
    const ctx = runCtx ?? this.executionManager.getCurrentRunContext();
    if (this.cycleBusy || !this.executionManager.isRunCurrent(ctx)) return;
    if (this.client.getConnectionStatus() !== 'CONNECTED') return;

    this.cycleBusy = true;
    try {
      await this.reconcileAndSettleTrades(false);
      if (!this.executionManager.isRunCurrent(ctx)) return;

      const entryGate = this.canAuthorizeNewEntry(null, null);
      if (!entryGate.ok) {
        this.logEventThrottled(
          'sync:cycle_blocked',
          15_000,
          'warn',
          'risk',
          `[Gate Operacional] ${entryGate.reason}`,
        );
        return;
      }

      if (this.pendingOpportunity) {
        if (Date.now() >= this.pendingOpportunity.expiresAt) {
          const expiredAsset = this.pendingOpportunity.asset;
          this.clearPendingOpportunity(30_000);
          this.lastExecutionStatusLabel = `Oportunidade expirada (${expiredAsset})`;
          this.logEvent('info', 'trade', `Oportunidade em ${expiredAsset} expirou sem confirmação manual.`);
          this.emitStateUpdate();
        } else {
          return;
        }
      }

      const blockingTrade = this.hasBlockingUnconfirmedTrades();
      if (this.orderExecutionInFlight || blockingTrade) {
        this.logEventThrottled(
          'idempotency:cycle_blocked',
          15_000,
          'warn',
          'risk',
          blockingTrade
            ? `Idempotência ativa: operação em ${blockingTrade.asset} ainda por confirmar/reconciliar (${blockingTrade.executionState || blockingTrade.status}). Novas entradas suspensas.`
            : 'Idempotência ativa: execução de ordem já em curso.',
        );
        return;
      }

      const preCycleCap = this.evaluateCapitalState();
      const hooks = this.getStopOrPauseHooks();
      const openCounts = this.getOpenOperationsCounts();
      const openOpsTotal = openCounts.openTradesCount + openCounts.openForexPositionsCount;

      if (preCycleCap.goalReached) {
        this.sessionGoalReached = true;
        this.goalReachedReason =
          preCycleCap.stopReason ??
          `META ATINGIDA · Lucro líquido (${preCycleCap.sessionNetProfit.toFixed(2)}) atingiu a meta de ${this.config.dailyProfitTarget.toFixed(2)}.`;
        this.logEvent('success', 'risk', this.goalReachedReason);
        this.executionManager.stop(hooks, this.goalReachedReason, {
          openOperationsCount: openOpsTotal,
          asAutoStop: true,
        });
        return;
      }
      if (preCycleCap.consecutiveLossReached) {
        const reason = `Pausa automática após ${preCycleCap.consecutiveLosses} perdas consecutivas.`;
        this.pausedByConsecutiveLosses = true;
        this.consecutiveLossPauseReason = reason;
        this.logEvent('warn', 'risk', reason);
        this.executionManager.pause(hooks, reason);
        return;
      }
      if (preCycleCap.lossLimitReached || preCycleCap.maxDailyTradesReached) {
        const reason =
          preCycleCap.stopReason ||
          `Stop Loss da sessão atingido (${preCycleCap.sessionNetProfit.toFixed(2)} / -${this.config.dailyLossLimit.toFixed(2)}).`;
        this.logEvent('error', 'risk', reason);
        this.executionManager.stop(hooks, reason, {
          openOperationsCount: openOpsTotal,
          asAutoStop: true,
        });
        return;
      }
      if (!preCycleCap.allowed && preCycleCap.blockReason) {
        this.logEventThrottled('precycle-cap', 20_000, 'warn', 'risk', preCycleCap.blockReason);
        if (preCycleCap.galeRiskCapReached || preCycleCap.insufficientBalance) {
          this.executionManager.pause(hooks, preCycleCap.blockReason);
        }
        return;
      }

      const assetsMeta = await this.refreshAndTrackAssets(true);
      if (!this.executionManager.isRunCurrent(ctx)) return;
      const allowDigital = this.config.allowDigitalFallback ?? true;
      const isAutoSelection = (this.config.assetSelectionMode ?? 'AUTO') === 'AUTO';
      const scanTargets = this.selectAutonomousTargetsForCycle(assetsMeta);
      const memoryBonus = this.computeStrategyMemoryBonus();
      const mhiSeqBonus = this.computeMhiSequenceBonus();
      const mhiStatsSnapshot = getMhiStats(this.userKey);
      const mhiAssetPerfMap = new Map(mhiStatsSnapshot.byAsset.map((b) => [b.key, b]));
      const mhiTfPerfMap = new Map(mhiStatsSnapshot.byTimeframe.map((b) => [b.key, b]));
      const assetPerfMap = new Map(
        getAssetPerformanceMetrics(this.userKey).map((m) => [m.asset, m]),
      );

      const validAutoCandidates: Array<{
        asset: string;
        durationMinutes: number;
        timeframeSeconds: number;
        candles: Candle[];
        analysis: TradeSignalAnalysis;
        assetInfo: AssetMarketInfo | undefined;
        modality: MarketModality | 'unknown';
        rankScore: number;
        assetWinRatePercent: number | null;
        assetSettledTrades: number;
      }> = [];

      for (const target of scanTargets) {
        if (!this.executionManager.isRunCurrent(ctx)) break;
        const { asset, durationMinutes, timeframeSeconds } = target;

        const assetInfoFromMeta = assetsMeta.find((a) => a.name === asset) ?? target.assetInfo;
        const remSec = this.getAssetCooldownRemainingSec(asset);
        if (remSec > 0) {
          const deadtimeReason = `DEADTIME ATIVO em ${asset}: proteção contra entradas repetidas (${remSec}s restantes).`;
          this.upsertPairDiagnostic(asset, assetInfoFromMeta, this.latestAnalysis[asset] ?? null, deadtimeReason);
          if (!isAutoSelection) {
            const recorded = this.recordBlockedOperation({
              asset,
              direction: null,
              stage: 'PRE_ANALYSIS',
              availabilityStatus: assetInfoFromMeta?.availabilityStatus ?? 'AVAILABLE',
              reason: deadtimeReason,
              rejectionCategory: 'DEADTIME_ACTIVE',
              throttleMs: 60_000,
            });
            if (recorded) {
              this.logEvent(
                'info',
                'risk',
                `Operação bloqueada em ${asset} [${formatRejectionCategory('DEADTIME_ACTIVE')}]: ${deadtimeReason}`,
              );
            }
          }
          continue;
        }

        this.currentlyAnalyzingAsset = asset;
        this.emitStateUpdate();

        // Fail-closed availability + parameters check BEFORE analyzing/operating asset
        const effectivePreStake = calculateGaleSchedule(
          this.config.stakeAmount,
          this.config.galeConfig,
          this.currentGaleLevel,
        ).nextStake;
        const preCheck = await this.client.verifyAssetAvailability(
          asset,
          durationMinutes,
          { allowDigitalFallback: allowDigital, amount: effectivePreStake },
        );
        if (!this.executionManager.isRunCurrent(ctx)) break;
        const assetInfo = assetInfoFromMeta ?? preCheck.assetInfo;

        if (!preCheck.available) {
          this.upsertPairDiagnostic(asset, assetInfo, this.latestAnalysis[asset] ?? null, preCheck.reason);
          const recorded = this.recordBlockedOperation({
            asset,
            direction: null,
            stage: 'PRE_ANALYSIS',
            availabilityStatus: preCheck.status,
            reason: preCheck.reason,
            rejectionCategory: preCheck.rejectionCategory ?? null,
            throttleMs: 180_000,
          });
          if (recorded && !isAutoSelection) {
            this.logEvent(
              'warn',
              'risk',
              `Operação bloqueada em ${asset} [${formatRejectionCategory(preCheck.rejectionCategory)}]: ${preCheck.reason}`,
            );
          }
          continue;
        }

        let candles: Candle[];
        const cacheKey = `${asset}:${timeframeSeconds}`;
        try {
          const cachedSeries = this.binaryCandleHistoryCache.get(cacheKey) ?? [];
          const fetchCount = cachedSeries.length >= 520 ? 80 : 600;
          const fetched = await this.client.getCandles(asset, timeframeSeconds, fetchCount);
          if (!this.executionManager.isRunCurrent(ctx)) break;
          candles = this.mergeCandleHistory(
            cachedSeries.length > 0
              ? cachedSeries
              : (timeframeSeconds === this.config.timeframeSeconds ? (this.chartCandles[asset] ?? []) : []),
            fetched,
            1200,
          );
          this.binaryCandleHistoryCache.set(cacheKey, candles);
          if (timeframeSeconds === this.config.timeframeSeconds) {
            this.chartCandles[asset] = candles;
          }
          this.client.subscribeCandles(asset, timeframeSeconds);
        } catch (err) {
          const msg = `Falha ao obter velas reais de ${asset}: ${err instanceof Error ? err.message : String(err)}`;
          this.upsertPairDiagnostic(asset, assetInfo, null, msg);
          this.logEvent('warn', 'analysis', msg);
          continue;
        }

        this.opportunitiesAnalyzedCount += 1;

        const analysis = analyzeMarketCandles({
          asset,
          candles,
          timeframeSeconds,
          durationMinutes: this.config.durationMinutes,
          minConfidence: this.config.minConfidence,
          serverTimestampSec: this.client.getServerTimestampSec(),
          commandCandleThresholds: this.config.commandCandleThresholds,
          preferredStrategy: 'AUTO',
          strategyMemoryBonus: memoryBonus,
          mhiSequenceBonus: mhiSeqBonus,
          validatedSampleStats: this.computeValidatedSampleStats(
            asset,
            timeframeSeconds,
            this.config.durationMinutes,
          ),
          empiricalStats: getVerifiedEmpiricalStats({
            userKey: this.userKey,
            market: 'BINARY',
            asset,
            timeframeSeconds,
            durationMinutes: this.config.durationMinutes,
            strategyLabel: 'A Lógica do Preço',
          }),
          antiLossWindowStore: this.antiLossWindowStore,
          strengthWindowStore: this.strengthWindowStore,
        });
        const cHealth = validateCandleSeriesHealth(
          candles,
          timeframeSeconds,
          this.client.getServerTimestampSec(),
          40,
        );
        this.reconciliation.recordCandleHealth({
          asset,
          timeframeSeconds,
          status: cHealth.recentGapDetected
            ? 'GAPS'
            : cHealth.isStale
              ? 'STALE'
              : cHealth.closedCandles.length < 40
                ? 'INSUFFICIENT'
                : 'OK',
          totalBars: cHealth.dedupedSorted.length,
          closedBars: cHealth.closedCandles.length,
          formingExcluded: cHealth.formingExcluded,
          gapCount: cHealth.gapCount,
          lastClosedFrom: cHealth.closedCandles[cHealth.closedCandles.length - 1]?.from ?? null,
          lastTickAt: Date.now(),
          message: cHealth.issueMessage,
        });
        this.latestAnalysis[asset] = analysis;
        if (!isAutoSelection) {
          this.updateInternalStatusFromAnalysis(analysis);
        }
        this.emitSwrTerminalLogs('BINÁRIAS', asset, analysis.strengthWeakness);
        if (analysis.internalModulesUsed && analysis.internalModulesUsed.length > 0) {
          this.latestInternalModulesUsed = analysis.internalModulesUsed;
        }
        if (analysis.mhi) {
          if (
            asset === this.config.activeChartAsset ||
            !this.latestMhiStatus ||
            analysis.mhi.valid ||
            analysis.strategyUsed === 'MHI'
          ) {
            this.latestMhiStatus = analysis.mhi;
          }
          if (
            analysis.mhi.valid &&
            analysis.mhi.sequenceTag &&
            (analysis.mhi.direction === 'CALL' || analysis.mhi.direction === 'PUT')
          ) {
            recordMhiOpportunity(this.userKey, {
              asset,
              timeframeSeconds,
              cycleStartSec: analysis.mhi.concludedQuadrantStartSec ?? analysis.mhi.cycleStartSec,
              sequenceTag: analysis.mhi.sequenceTag,
              direction: analysis.mhi.direction,
              confidenceScore: analysis.mhi.confidenceScore,
              marketCategory: classifyMarketCategory(asset, assetInfo),
              durationMinutes: this.config.durationMinutes,
              quadrantLabel: analysis.mhi.quadrantLabel,
              referenceCandles: analysis.mhi.referenceCandles,
              greenCount: analysis.mhi.greenCount,
              redCount: analysis.mhi.redCount,
              neutralCount: analysis.mhi.neutralCount,
              minorityColor: analysis.mhi.minorityColor,
            });
          }
        }
        this.upsertPairDiagnostic(asset, assetInfo, analysis);

        if (!analysis.dataFresh) {
          this.logEventThrottled(
            `stale:${asset}`,
            60_000,
            'warn',
            'analysis',
            `${asset}: ${cHealth.issueMessage || 'Velas desatualizadas ou incompletas — entrada bloqueada por segurança.'}`,
          );
          continue;
        }

        // Evaluate all independent strategy signals through the Central Multi-Strategy Manager
        const activeModeForCentral = this.client.getAccountMode();
        const capForCentral = this.evaluateCapitalState();
        const openTradesForCentral = listTrades(this.userKey, 100).filter(
          (t) =>
            t.accountMode === activeModeForCentral &&
            (t.status === 'OPEN' || t.status === 'PENDING' || t.status === 'UNKNOWN'),
        );
        const openPositionsPerAsset: Record<string, number> = {};
        for (const t of openTradesForCentral) {
          openPositionsPerAsset[t.asset] = (openPositionsPerAsset[t.asset] ?? 0) + 1;
        }
        const centralDecision = globalCentralMultiStrategyManager.evaluateSignalsForExecution({
          signals: analysis.independentSignals || [],
          riskConfig: {
            maxSimultaneousTrades: this.config.maxConcurrentTrades || 3,
            minScore: 85,
            stopLossUsd: this.config.dailyLossLimit,
            takeProfitUsd: this.config.dailyProfitTarget,
            minBalanceUsd: capForCentral.nextStake,
            minPayoutPercent: this.config.minPayoutPercent || 70,
            currentBalanceUsd: this.client.getActiveBalance()?.amount ?? 0,
            sessionProfitUsd: capForCentral.sessionNetProfit,
            openTradesCount: openTradesForCentral.length,
            openPositionsPerAsset,
          },
          assetInfo,
          userKey: this.userKey,
        });

        try {
          const catalogEntries = buildCatalogEntriesFromAnalysis({
            asset,
            assetInfo,
            analysis,
            candles,
            config: this.config,
            centralDecision,
          });
          upsertCatalogEntries(this.userKey, catalogEntries);
        } catch (catalogErr) {
          this.logEventThrottled(
            `catalog-err:${asset}`,
            60_000,
            'warn',
            'analysis',
            `Aviso ao gravar catalogação de ${asset}: ${catalogErr instanceof Error ? catalogErr.message : String(catalogErr)}`,
          );
        }

        // Apply Central Manager decision: independent strategies operate autonomously
        if (centralDecision.action === 'EXECUTAR' && centralDecision.selectedSignal) {
          const sel = centralDecision.selectedSignal;
          analysis.direction = sel.direction === 'HOLD' ? 'AGUARDAR' : sel.direction;
          analysis.confidenceScore = sel.score;
          analysis.technicalScore = sel.score;
          analysis.strategyUsed = sel.strategyId;
          analysis.strategyName = sel.strategyName;
          analysis.autoEntryStatus = 'SINAL APROVADO';
          analysis.entryBlockReason = null;
          analysis.rejectionReasons = [];
        } else if (centralDecision.action.startsWith('BLOQUEAR')) {
          analysis.direction = 'AGUARDAR';
          analysis.rejectionReasons = [centralDecision.reason];
          analysis.autoEntryStatus = 'ENTRADA BLOQUEADA';
          analysis.entryBlockReason = centralDecision.reason;
        } else {
          analysis.direction = 'AGUARDAR';
          analysis.rejectionReasons = [centralDecision.reason];
          analysis.autoEntryStatus = 'A ANALISAR';
          analysis.entryBlockReason = centralDecision.reason;
        }

        if (analysis.direction === 'AGUARDAR') {
          this.lifecycleCounters.signalsRejected += 1;
          const historyMeta = this.extractLogicHistoryMeta(analysis);
          insertAnalysisHistory(this.userKey, {
            id: crypto.randomUUID(),
            asset,
            timeframeSeconds,
            durationMinutes,
            direction: 'AGUARDAR',
            confidenceScore: analysis.confidenceScore,
            marketState: analysis.priceAction.marketState,
            commandModel: analysis.commandCandle.operationModel,
            candleStrength: analysis.commandCandle.metrics.strengthClass,
            payoutPercent: preCheck.payoutPercent ?? assetInfo?.payoutPercent ?? null,
            ...historyMeta,
            explanationSummary: analysis.priceAction.explanation.decisionSummary,
            tradeId: null,
            outcome: 'NOT_EXECUTED',
            createdAt: Date.now(),
          });
          if (!isAutoSelection) {
            this.autoSelectedAsset = asset;
            this.autoSelectedStrategy = analysis.strategyUsed ?? null;
            this.autoSelectedStrategyName = analysis.strategyName || 'A Lógica do Preço';
            this.autoSelectedDirection = 'AGUARDAR';
            this.autoSelectedModality = target.modality;
            this.autoSelectedDurationMinutes = durationMinutes;
            this.logEvent(
              'info',
              'analysis',
              `${asset} [${analysis.strategyName || 'A Lógica do Preço'}]: HOLD (${analysis.confidenceScore}/100) — ${analysis.rejectionReasons[0] || 'Critérios sem confirmação.'}`,
            );
          }
          continue;
        }

        const modality: MarketModality | 'unknown' =
          preCheck.optionType === 'turbo' ||
          preCheck.optionType === 'binary' ||
          preCheck.optionType === 'digital'
            ? preCheck.optionType
            : target.modality;

        this.pushLifecycleEvent({
          asset,
          stage: 'SINAL_IDENTIFICADO',
          modality,
          strategyId: analysis.strategyUsed ?? null,
          direction: analysis.direction,
          message: `Sinal ${analysis.direction} (${analysis.confidenceScore}/100) via A Lógica do Preço em ${modality.toUpperCase()} (${durationMinutes}m).`,
        });

        if (isAutoSelection) {
          const payoutBonus = ((preCheck.payoutPercent ?? assetInfo?.payoutPercent ?? 75) - 70) * 0.25;
          const memBonus = analysis.strategyUsed ? (memoryBonus[analysis.strategyUsed] ?? 0) : 0;
          const perf = assetPerfMap.get(asset);
          const assetBonus =
            perf && perf.settledTrades >= 3 && perf.winRatePercent !== null
              ? Math.max(-6, Math.min(6, ((perf.winRatePercent - 55) / 45) * 6))
              : 0;
          let mhiContextBonus = 0;
          if (analysis.strategyUsed === 'MHI') {
            const mhiAssetBucket = mhiAssetPerfMap.get(asset);
            if (mhiAssetBucket && mhiAssetBucket.wins + mhiAssetBucket.losses >= 5 && mhiAssetBucket.winRatePercent !== null) {
              mhiContextBonus += Math.max(-4, Math.min(4, ((mhiAssetBucket.winRatePercent - 55) / 45) * 4));
            }
            const mhiTfBucket = mhiTfPerfMap.get(formatTimeframeLabel(timeframeSeconds));
            if (mhiTfBucket && mhiTfBucket.wins + mhiTfBucket.losses >= 5 && mhiTfBucket.winRatePercent !== null) {
              mhiContextBonus += Math.max(-3, Math.min(3, ((mhiTfBucket.winRatePercent - 55) / 45) * 3));
            }
          }
          const checksPassed = analysis.decisionChecks11?.filter((c) => c.passed).length ?? 0;

          validAutoCandidates.push({
            asset,
            durationMinutes: this.config.durationMinutes,
            timeframeSeconds,
            candles,
            analysis,
            assetInfo,
            modality,
            rankScore: analysis.confidenceScore + payoutBonus + memBonus + assetBonus + mhiContextBonus + checksPassed * 0.4,
            assetWinRatePercent: perf?.winRatePercent ?? null,
            assetSettledTrades: perf?.settledTrades ?? 0,
          });
          continue;
        }

        const score = analysis.technicalScore ?? analysis.confidenceScore;
        if (score <= 85) {
          this.updateInternalStatusFromAnalysis(analysis);
          this.logEventThrottled(
            `score85:${asset}`,
            30_000,
            'info',
            'analysis',
            `[Confluência ${score}/100] ${asset} (${analysis.direction}) mantido em análise: pontuação <= 85 pontos.`,
          );
          continue;
        }

        if (!analysis.antiLossFlow?.approved && !this.hasAuthorizedIndependentSignal(analysis)) {
          this.updateInternalStatusFromAnalysis(analysis);
          this.logEvent(
            'info',
            'analysis',
            `[Motor Interno · Anti Loss Flow] ${asset} (${analysis.direction}) bloqueado: ${analysis.antiLossFlow?.reason || 'Validação interna rejeitada.'}`,
          );
          continue;
        }

        const issuedToken = this.issueAuthorizedSignalToken(analysis, 'BINARY');
        if (!issuedToken) {
          this.updateInternalStatusFromAnalysis(analysis);
          continue;
        }

        this.updateInternalStatusFromAnalysis(analysis);
        this.autoSelectedAsset = asset;
        this.autoSelectedStrategy = analysis.strategyUsed ?? null;
        this.autoSelectedStrategyName = analysis.strategyName || 'A Lógica do Preço';
        this.latestInternalModulesUsed = analysis.internalModulesUsed ?? [];
        this.autoSelectedDirection = analysis.direction;
        this.autoSelectedModality = modality;
        this.autoSelectedDurationMinutes = this.config.durationMinutes;

        const execOutcome = await this.dispatchOrQueueCandidate({
          asset,
          analysis,
          assetInfo,
          modality,
          durationMinutes: this.config.durationMinutes,
          timeframeSeconds,
          runCtx: ctx,
        });
        if (execOutcome === 'STOP' || execOutcome === 'QUEUED_FOR_CONFIRMATION') break;
      }

      if (isAutoSelection && validAutoCandidates.length === 0 && scanTargets.length > 0 && this.executionManager.isRunCurrent(ctx)) {
        const bestHold = scanTargets
          .map((t) => ({ t, a: this.latestAnalysis[t.asset] }))
          .filter((item): item is { t: (typeof scanTargets)[number]; a: TradeSignalAnalysis } => Boolean(item.a))
          .sort((x, y) => y.a.confidenceScore - x.a.confidenceScore)[0];
        if (bestHold) {
          this.updateInternalStatusFromAnalysis(bestHold.a);
          this.autoSelectedAsset = bestHold.t.asset;
          this.autoSelectedStrategy = bestHold.a.strategyUsed ?? null;
          this.autoSelectedStrategyName = bestHold.a.strategyName || 'A Lógica do Preço';
          this.latestInternalModulesUsed = bestHold.a.internalModulesUsed ?? [];
          this.autoSelectedDirection = bestHold.a.direction;
          this.autoSelectedModality = bestHold.t.modality;
          this.autoSelectedDurationMinutes = this.config.durationMinutes;
        }
      }

      if (isAutoSelection && validAutoCandidates.length > 0 && this.executionManager.isRunCurrent(ctx)) {
        validAutoCandidates.sort((a, b) => b.rankScore - a.rankScore);
        for (const candidate of validAutoCandidates) {
          if (!this.executionManager.isRunCurrent(ctx)) break;

          const candidateScore = candidate.analysis.technicalScore ?? candidate.analysis.confidenceScore;
          if (candidateScore <= 85) {
            this.updateInternalStatusFromAnalysis(candidate.analysis);
            continue;
          }

          if (!candidate.analysis.antiLossFlow?.approved && !this.hasAuthorizedIndependentSignal(candidate.analysis)) {
            this.updateInternalStatusFromAnalysis(candidate.analysis);
            this.logEvent(
              'info',
              'analysis',
              `[Anti Loss Flow] Oportunidade em ${candidate.asset} (${candidate.analysis.direction}) retida: ${candidate.analysis.antiLossFlow?.reason || 'Critérios internos não satisfeitos.'}`,
            );
            continue;
          }

          const issuedToken = this.issueAuthorizedSignalToken(candidate.analysis, 'BINARY');
          if (!issuedToken) {
            this.updateInternalStatusFromAnalysis(candidate.analysis);
            continue;
          }

          this.updateInternalStatusFromAnalysis(candidate.analysis);
          this.autoSelectedAsset = candidate.asset;
          this.autoSelectedStrategy = candidate.analysis.strategyUsed ?? null;
          this.autoSelectedStrategyName = candidate.analysis.strategyName || 'A Lógica do Preço';
          this.latestInternalModulesUsed = candidate.analysis.internalModulesUsed ?? [];
          this.autoSelectedDirection = candidate.analysis.direction;
          this.autoSelectedModality = candidate.modality;
          this.autoSelectedDurationMinutes = this.config.durationMinutes;
          if (candidate.analysis.mhi) {
            this.latestMhiStatus = candidate.analysis.mhi;
          }

          const execOutcome = await this.dispatchOrQueueCandidate({
            asset: candidate.asset,
            analysis: candidate.analysis,
            assetInfo: candidate.assetInfo,
            modality: candidate.modality,
            durationMinutes: this.config.durationMinutes,
            timeframeSeconds: candidate.timeframeSeconds,
            runCtx: ctx,
          });
          if (execOutcome === 'STOP' || execOutcome === 'QUEUED_FOR_CONFIRMATION') break;
          if (execOutcome === 'EXECUTED') {
            if (this.config.activeChartAsset !== candidate.asset) {
              this.config.activeChartAsset = candidate.asset;
              saveBotConfig(this.userKey, this.config);
              this.logEvent(
                'info',
                'analysis',
                `[A Lógica do Preço + Anti Loss Flow] Ativo selecionado: ${candidate.asset} (${candidate.modality.toUpperCase()} ${this.config.durationMinutes}m · ${candidate.analysis.internalModulesUsed?.join(' + ') || 'Módulos internos'} · ${candidate.analysis.confidenceScore}/100 · Payout ${candidate.assetInfo?.payoutPercent ?? '—'}%).`,
              );
            }
            break;
          }
        }
      }
    } finally {
      this.currentlyAnalyzingAsset = null;
      this.cycleBusy = false;
      this.emitStateUpdate();
    }
  }

  private async dispatchOrQueueCandidate(params: {
    asset: string;
    analysis: TradeSignalAnalysis;
    assetInfo: AssetMarketInfo | undefined;
    modality: MarketModality | 'unknown';
    durationMinutes?: number;
    timeframeSeconds?: number;
    runCtx?: ActiveRunContext | null;
  }): Promise<'EXECUTED' | 'QUEUED_FOR_CONFIRMATION' | 'PRE_ORDER_BLOCKED' | 'BROKER_REJECTED' | 'RISK_SKIPPED' | 'STOP'> {
    const activeCtx = params.runCtx ?? this.executionManager.getCurrentRunContext();
    if (!this.executionManager.isRunCurrent(activeCtx)) return 'STOP';

    if (!this.config.requireEntryConfirmation) {
      return this.executeValidatedBinaryCandidate(params);
    }

    const { asset, analysis, assetInfo } = params;
    if (analysis.direction !== 'CALL' && analysis.direction !== 'PUT') return 'RISK_SKIPPED';
    if ((analysis.technicalScore ?? analysis.confidenceScore) <= 85) return 'RISK_SKIPPED';
    if (this.pendingOpportunity) return 'QUEUED_FOR_CONFIRMATION';
    if (this.orderExecutionInFlight || this.hasBlockingUnconfirmedTrades()) return 'RISK_SKIPPED';

    const cap = this.evaluateCapitalState();
    const hooks = this.getStopOrPauseHooks();
    const openCounts = this.getOpenOperationsCounts();
    const openOpsTotal = openCounts.openTradesCount + openCounts.openForexPositionsCount;

    if (cap.consecutiveLossReached) {
      const reason = cap.stopReason || `Pausa automática após ${cap.consecutiveLosses} perdas consecutivas.`;
      this.pausedByConsecutiveLosses = true;
      this.consecutiveLossPauseReason = reason;
      this.invalidateAllAuthorizedSignals('MAX_CONSECUTIVE_LOSSES');
      this.executionManager.pause(hooks, reason);
      return 'STOP';
    }
    if (cap.goalReached) {
      this.sessionGoalReached = true;
      this.goalReachedReason =
        cap.stopReason ??
        `META ATINGIDA · Lucro líquido (${cap.sessionNetProfit.toFixed(2)}) atingiu a meta de ${this.config.dailyProfitTarget.toFixed(2)}.`;
      this.logEvent('success', 'risk', this.goalReachedReason);
      this.executionManager.stop(hooks, this.goalReachedReason, {
        openOperationsCount: openOpsTotal,
        asAutoStop: true,
      });
      return 'STOP';
    }
    if (cap.lossLimitReached || cap.maxDailyTradesReached) {
      const reason = cap.stopReason || 'Limite de risco da sessão atingido.';
      this.logEvent('error', 'risk', reason);
      this.executionManager.stop(hooks, reason, {
        openOperationsCount: openOpsTotal,
        asAutoStop: true,
      });
      return 'STOP';
    }
    if (!cap.allowed) {
      if (cap.insufficientBalance || cap.galeRiskCapReached) {
        this.executionManager.pause(hooks, cap.blockReason || 'Bloqueio de risco ou saldo insuficiente.');
      }
      return 'STOP';
    }

    const entryGate = this.canAuthorizeNewEntry(
      asset,
      params.timeframeSeconds ?? this.config.timeframeSeconds,
    );
    if (!entryGate.ok) {
      this.logEventThrottled(
        `queue-gate:${asset}`,
        15_000,
        'warn',
        'risk',
        `Oportunidade em ${asset} não enfileirada: ${entryGate.reason}`,
      );
      return 'PRE_ORDER_BLOCKED';
    }

    const stake = cap.nextStake;
    const preCheck = await this.client.verifyAssetAvailability(asset, this.config.durationMinutes, {
      forceRefresh: true,
      allowDigitalFallback: this.config.allowDigitalFallback ?? true,
      amount: stake,
    });
    if (!this.executionManager.isRunCurrent(activeCtx)) return 'STOP';
    if (!preCheck.available) {
      return 'PRE_ORDER_BLOCKED';
    }

    const resolvedModality: MarketModality | 'unknown' =
      preCheck.optionType === 'turbo' || preCheck.optionType === 'binary' || preCheck.optionType === 'digital'
        ? preCheck.optionType
        : params.modality;

    const qualityScore = Math.round(
      analysis.priceAction.moduleReport?.technicalQualityScore ?? analysis.confidenceScore,
    );
    const technicalReason =
      analysis.priceAction.moduleReport?.technicalReason ||
      analysis.priceAction.explanation.decisionSummary ||
      analysis.confirmedIndicators.slice(0, 3).join(' · ') ||
      'Confluência técnica validada pelo motor A Lógica do Preço.';

    const id = crypto.randomUUID();
    const now = Date.now();
    const windowMs = 45_000;
    const token =
      analysis.signalId && this.authorizedSignals.get(analysis.signalId)?.status === 'AUTHORIZED'
        ? this.authorizedSignals.get(analysis.signalId)!
        : this.issueAuthorizedSignalToken(analysis, 'BINARY');
    if (!token) return 'PRE_ORDER_BLOCKED';
    const opportunity: PendingEntryOpportunity = {
      id,
      signalId: token.signalId,
      asset,
      direction: analysis.direction,
      amount: stake,
      durationMinutes: this.config.durationMinutes,
      modality: resolvedModality,
      timeframeSeconds: params.timeframeSeconds ?? this.config.timeframeSeconds,
      payoutPercent: preCheck.payoutPercent ?? assetInfo?.payoutPercent ?? null,
      qualityScore,
      technicalReason,
      strategyName: analysis.strategyName || 'A Lógica do Preço',
      internalModulesUsed: analysis.internalModulesUsed ?? [],
      createdAt: now,
      expiresAt: now + windowMs,
    };

    this.pendingOpportunity = opportunity;
    this.pendingCandidateCache = {
      id,
      signalId: token.signalId,
      asset,
      analysis,
      assetInfo,
      modality: resolvedModality,
      durationMinutes: this.config.durationMinutes,
      timeframeSeconds: params.timeframeSeconds ?? this.config.timeframeSeconds,
    };
    this.lastExecutionStatusLabel = `Aguardando confirmação: ${asset} (${analysis.direction})`;
    this.pendingOpportunityTimer = setTimeout(() => {
      if (this.pendingOpportunity?.id === id) {
        this.clearPendingOpportunity(30_000);
        this.lastExecutionStatusLabel = `Oportunidade expirada (${asset})`;
        this.logEvent('info', 'trade', `Oportunidade em ${asset} expirou sem confirmação manual.`);
        this.emitStateUpdate();
      }
    }, windowMs);

    this.logEvent(
      'info',
      'analysis',
      `Oportunidade em ${asset} (${analysis.direction} · ${qualityScore}/100) pronta para confirmação manual.`,
    );
    this.emitStateUpdate();
    return 'QUEUED_FOR_CONFIRMATION';
  }

  private async executeValidatedBinaryCandidate(params: {
    asset: string;
    analysis: TradeSignalAnalysis;
    assetInfo: AssetMarketInfo | undefined;
    modality: MarketModality | 'unknown';
    durationMinutes?: number;
    timeframeSeconds?: number;
    runCtx?: ActiveRunContext | null;
  }): Promise<'EXECUTED' | 'PRE_ORDER_BLOCKED' | 'BROKER_REJECTED' | 'RISK_SKIPPED' | 'STOP'> {
    const activeCtx = params.runCtx ?? this.executionManager.getCurrentRunContext();
    if (!this.executionManager.isRunCurrent(activeCtx)) return 'STOP';

    let { analysis } = params;
    const { asset, assetInfo } = params;
    const configuredDuration = this.config.durationMinutes;
    const requestedDuration = params.durationMinutes ?? configuredDuration;
    const tradeTimeframe = params.timeframeSeconds ?? this.config.timeframeSeconds;

    // Invariant 1: HOLD can NEVER generate an order; CALL/PUT require score > 85 and valid single-use AuthorizedSignalToken
    if (analysis.direction !== 'CALL' && analysis.direction !== 'PUT') {
      this.triggerCriticalIntegrityLock(
        `Tentativa bloqueada de executar ordem em ${asset} com decisão ${analysis.direction}. HOLD nunca pode gerar ordem.`,
      );
      return 'PRE_ORDER_BLOCKED';
    }
    const entryScore = analysis.technicalScore ?? analysis.confidenceScore ?? 0;
    if (entryScore <= 85) {
      this.logEvent(
        'warn',
        'risk',
        `Entrada automática bloqueada em ${asset}: pontuação técnica ${entryScore}/100 <= 85.`,
      );
      return 'PRE_ORDER_BLOCKED';
    }

    const tokenId = analysis.signalId;
    const signalToken = tokenId ? this.authorizedSignals.get(tokenId) : undefined;
    if (
      !tokenId ||
      !signalToken ||
      signalToken.status !== 'AUTHORIZED' ||
      Date.now() > signalToken.expiresAt ||
      signalToken.asset !== asset ||
      signalToken.direction !== analysis.direction ||
      signalToken.durationMinutes !== configuredDuration ||
      signalToken.timeframeSeconds !== tradeTimeframe
    ) {
      const reason = !tokenId || !signalToken
        ? `Tentativa de envio em ${asset} (${analysis.direction}) sem token de decisão autorizado (signalId ausente).`
        : signalToken.status !== 'AUTHORIZED'
          ? `Decisão ${tokenId.slice(0, 8)} já ${signalToken.status} (${signalToken.invalidationReason || 'invalidada'}).`
          : Date.now() > signalToken.expiresAt
            ? `Sinal ${tokenId.slice(0, 8)} expirado antes do envio.`
            : `Divergência entre sinal autorizado (${signalToken.asset}/${signalToken.direction}/${signalToken.durationMinutes}m) e ordem (${asset}/${analysis.direction}/${configuredDuration}m).`;
      if (!tokenId || !signalToken) {
        this.triggerCriticalIntegrityLock(reason);
      } else {
        signalToken.status = Date.now() > signalToken.expiresAt ? 'EXPIRED' : 'INVALIDATED';
        signalToken.invalidationReason = reason;
        this.logEvent('warn', 'risk', reason);
      }
      return 'PRE_ORDER_BLOCKED';
    }
    const authorizedDirection: TradeDirection = signalToken.direction;

    // Re-check central fixed-expiration tamper guard
    const tamperedCandidate = analysis.strategyCandidates?.find(
      (c) =>
        c.valid &&
        c.suggestedDurationMinutes !== undefined &&
        c.suggestedDurationMinutes !== configuredDuration,
    );
    const tamperReason =
      requestedDuration !== configuredDuration
        ? `Bloqueio de integridade: tentativa de envio com expiração ${requestedDuration}m diferente da expiração fixa do utilizador (${configuredDuration}m).`
        : analysis.durationMinutes !== configuredDuration
          ? `Bloqueio de integridade: análise gerada para ${analysis.durationMinutes}m difere da expiração fixa (${configuredDuration}m).`
          : tamperedCandidate
            ? `Bloqueio de integridade: módulo interno ${tamperedCandidate.strategyName} tentou alterar a expiração para ${tamperedCandidate.suggestedDurationMinutes}m (fixa: ${configuredDuration}m).`
            : null;

    if (tamperReason) {
      signalToken.status = 'INVALIDATED';
      signalToken.invalidationReason = tamperReason;
      this.lastExecutionStatusLabel = `Bloqueada pré-ordem (${asset}): ${tamperReason}`;
      this.recordBlockedOperation({
        asset,
        direction: analysis.direction,
        stage: 'PRE_ORDER',
        availabilityStatus: assetInfo?.availabilityStatus ?? 'AVAILABLE',
        reason: tamperReason,
        rejectionCategory: 'UNSUPPORTED_EXPIRATION',
        throttleMs: 0,
      });
      this.pushLifecycleEvent({
        asset,
        stage: 'ORDEM_REJEITADA',
        modality: params.modality,
        strategyId: analysis.strategyUsed ?? null,
        direction: analysis.direction,
        rejectionCategory: 'UNSUPPORTED_EXPIRATION',
        message: `[Expiração fixa protegida] ${tamperReason}`,
      });
      this.logEvent('error', 'trade', `BLOQUEIO CENTRAL DE EXPIRAÇÃO em ${asset}: ${tamperReason}`);
      this.emitStateUpdate();
      return 'PRE_ORDER_BLOCKED';
    }

    const blockingTrade = this.hasBlockingUnconfirmedTrades();
    if (this.orderExecutionInFlight || blockingTrade) {
      signalToken.status = 'INVALIDATED';
      signalToken.invalidationReason = 'Execução simultânea ou operação pendente de reconciliação.';
      this.logEventThrottled(
        'idempotency:exec_blocked',
        10_000,
        'warn',
        'risk',
        blockingTrade
          ? `Idempotência: nova entrada em ${asset} bloqueada até reconciliar operação pendente em ${blockingTrade.asset}.`
          : `Idempotência: envio de ordem já em curso; entrada em ${asset} bloqueada.`,
      );
      void this.reconcileAndSettleTrades(true);
      return 'RISK_SKIPPED';
    }

    // Gate on complete broker synchronization (connection, balance, assets, candles, zero pending divergence)
    const syncGatePre = this.canAuthorizeNewEntry(asset, tradeTimeframe);
    if (!syncGatePre.ok) {
      signalToken.status = 'INVALIDATED';
      signalToken.invalidationReason = syncGatePre.reason;
      this.logEvent('warn', 'risk', `[Pré-Ordem · Sincronização] Entrada em ${asset} bloqueada: ${syncGatePre.reason}`);
      this.emitStateUpdate();
      return 'PRE_ORDER_BLOCKED';
    }

    this.orderExecutionInFlight = true;
    try {
      const tradeDuration = configuredDuration;
      const allowDigital = this.config.allowDigitalFallback ?? true;

      // Fresh closed-candle verification right before sending order (prevents stale signals after multi-asset scan)
      const cacheKey = `${asset}:${tradeTimeframe}`;
      try {
        const latestFetched = await this.client.getCandles(asset, tradeTimeframe, 80);
        if (!this.executionManager.isRunCurrent(activeCtx)) {
          signalToken.status = 'INVALIDATED';
          signalToken.invalidationReason = 'Execução interrompida antes do envio.';
          return 'STOP';
        }
        const mergedFresh = this.mergeCandleHistory(
          this.binaryCandleHistoryCache.get(cacheKey) ?? [],
          latestFetched,
          1200,
        );
        this.binaryCandleHistoryCache.set(cacheKey, mergedFresh);
        if (tradeTimeframe === this.config.timeframeSeconds) {
          this.chartCandles[asset] = mergedFresh;
        }
        const freshHealth = validateCandleSeriesHealth(
          mergedFresh,
          tradeTimeframe,
          this.client.getServerTimestampSec(),
          40,
        );
        const latestClosedFrom = freshHealth.closedCandles[freshHealth.closedCandles.length - 1]?.from ?? 0;
        const candleAdvanced =
          signalToken.closedCandleTime > 0 && latestClosedFrom > signalToken.closedCandleTime;
        const elapsedSinceSignalMs = Date.now() - signalToken.createdAt;
        if (candleAdvanced || elapsedSinceSignalMs > 10_000) {
          const reAnalysis = analyzeMarketCandles({
            asset,
            candles: mergedFresh,
            timeframeSeconds: tradeTimeframe,
            durationMinutes: tradeDuration,
            minConfidence: this.config.minConfidence,
            serverTimestampSec: this.client.getServerTimestampSec(),
            commandCandleThresholds: this.config.commandCandleThresholds,
            preferredStrategy: 'AUTO',
            strategyMemoryBonus: this.computeStrategyMemoryBonus(),
            mhiSequenceBonus: this.computeMhiSequenceBonus(),
            validatedSampleStats: this.computeValidatedSampleStats(asset, tradeTimeframe, tradeDuration),
            empiricalStats: getVerifiedEmpiricalStats({
              userKey: this.userKey,
              market: 'BINARY',
              asset,
              timeframeSeconds: tradeTimeframe,
              durationMinutes: tradeDuration,
              strategyLabel: 'A Lógica do Preço',
            }),
            antiLossWindowStore: this.antiLossWindowStore,
            strengthWindowStore: this.strengthWindowStore,
          });
          this.latestAnalysis[asset] = reAnalysis;
          const reScore = reAnalysis.technicalScore ?? reAnalysis.confidenceScore ?? 0;
          if (
            !reAnalysis.dataFresh ||
            reAnalysis.direction !== signalToken.direction ||
            reScore <= 85 ||
            !reAnalysis.antiLossFlow?.approved
          ) {
            signalToken.status = 'INVALIDATED';
            signalToken.invalidationReason =
              reScore <= 85
                ? `Revalidação pré-ordem baixou pontuação para ${reScore}/100 (exige > 85).`
                : `Revalidação pré-ordem alterou decisão de ${signalToken.direction} para ${reAnalysis.direction} (${reAnalysis.rejectionReasons[0] || 'vela fechada mudou'}).`;
            this.updateInternalStatusFromAnalysis(reAnalysis);
            this.autoSelectedDirection = reAnalysis.direction;
            this.logEvent(
              'warn',
              'analysis',
              `[Pré-Ordem] Sinal ${signalToken.direction} em ${asset} invalidado antes do envio: ${signalToken.invalidationReason}`,
            );
            this.emitStateUpdate();
            return 'PRE_ORDER_BLOCKED';
          }
          reAnalysis.signalId = signalToken.signalId;
          signalToken.closedCandleTime = reAnalysis.closedCandleTime ?? signalToken.closedCandleTime;
          analysis = reAnalysis;
        }
      } catch {
        // If live refresh fails right before order, block safely if signal is > 25s old
        if (Date.now() - signalToken.createdAt > 25_000) {
          signalToken.status = 'EXPIRED';
          signalToken.invalidationReason = 'Sinal expirou sem confirmação de vela atualizada.';
          return 'PRE_ORDER_BLOCKED';
        }
      }

      // Refresh broker balances immediately before order so balanceBefore is authoritative
      await this.client.refreshBalances().catch(() => []);
      if (!this.executionManager.isRunCurrent(activeCtx)) return 'STOP';

      // Verify risk limits, Gale limits & session net profit target immediately before placing real order
      const cap = this.evaluateCapitalState();
      const hooks = this.getStopOrPauseHooks();
      const openCounts = this.getOpenOperationsCounts();
      const openOpsTotal = openCounts.openTradesCount + openCounts.openForexPositionsCount;

      if (cap.consecutiveLossReached) {
        const reason = cap.stopReason || `Pausa automática após ${cap.consecutiveLosses} perdas consecutivas.`;
        signalToken.status = 'INVALIDATED';
        signalToken.invalidationReason = reason;
        this.pausedByConsecutiveLosses = true;
        this.consecutiveLossPauseReason = reason;
        this.logEvent('warn', 'risk', reason);
        this.executionManager.pause(hooks, reason);
        return 'STOP';
      }
      if (cap.goalReached) {
        this.sessionGoalReached = true;
        this.goalReachedReason =
          cap.stopReason ??
          `META ATINGIDA · Lucro líquido da sessão (${cap.sessionNetProfit.toFixed(2)}) atingiu a meta de ${this.config.dailyProfitTarget.toFixed(2)}.`;
        signalToken.status = 'INVALIDATED';
        signalToken.invalidationReason = this.goalReachedReason;
        this.logEvent('success', 'risk', this.goalReachedReason);
        this.executionManager.stop(hooks, this.goalReachedReason, {
          openOperationsCount: openOpsTotal,
          asAutoStop: true,
        });
        return 'STOP';
      }
      if (cap.maxConcurrentReached) {
        this.logEvent(
          'warn',
          'risk',
          `Sinal ${analysis.direction} em ${asset} ignorado: limite de ${this.config.maxConcurrentTrades} operações simultâneas atingido.`,
        );
        return 'STOP';
      }
      if (cap.exposureLimitReached) {
        this.logEvent(
          'warn',
          'risk',
          cap.blockReason ||
            `Sinal ${analysis.direction} em ${asset} ignorado: exposição aberta excede o limite configurado.`,
        );
        return 'STOP';
      }
      if (cap.maxDailyTradesReached || cap.lossLimitReached) {
        const reason = cap.stopReason || 'Limite de risco da sessão atingido.';
        signalToken.status = 'INVALIDATED';
        signalToken.invalidationReason = reason;
        this.logEvent(cap.lossLimitReached ? 'error' : 'warn', 'risk', reason);
        this.executionManager.stop(hooks, reason, {
          openOperationsCount: openOpsTotal,
          asAutoStop: true,
        });
        return 'STOP';
      }

      const stake = cap.nextStake;
      const activeBalance = this.client.getActiveBalance();
      if (!activeBalance || activeBalance.amount < stake || cap.insufficientBalance || cap.galeRiskCapReached) {
        const reason = cap.blockReason || 'Saldo insuficiente para abrir nova operação.';
        signalToken.status = 'INVALIDATED';
        signalToken.invalidationReason = reason;
        this.logEvent('error', 'risk', reason);
        this.executionManager.pause(hooks, reason);
        return 'STOP';
      }

      // Immediate fresh broker availability & parameter re-validation right before sending the order
      const preOrderCheck = await this.client.verifyAssetAvailability(
        asset,
        tradeDuration,
        {
          forceRefresh: true,
          allowDigitalFallback: allowDigital,
          amount: stake,
        },
      );
      if (!this.executionManager.isRunCurrent(activeCtx)) return 'STOP';
      if (!preOrderCheck.available) {
        const category =
          preOrderCheck.rejectionCategory ?? classifyRejectionReason(preOrderCheck.reason);
        this.lastExecutionStatusLabel = `Bloqueada pré-ordem (${asset}): ${preOrderCheck.reason}`;
        this.recordBlockedOperation({
          asset,
          direction: authorizedDirection,
          stage: 'PRE_ORDER',
          availabilityStatus: preOrderCheck.status,
          reason: preOrderCheck.reason,
          rejectionCategory: category,
          throttleMs: 0,
        });
        this.pushLifecycleEvent({
          asset,
          stage: 'ORDEM_REJEITADA',
          modality: params.modality,
          strategyId: analysis.strategyUsed ?? null,
          direction: authorizedDirection,
          rejectionCategory: category,
          message: `[${formatRejectionCategory(category)}] ${preOrderCheck.reason}`,
        });
        this.logEvent(
          'warn',
          'trade',
          `Compra ${authorizedDirection} em ${asset} bloqueada pré-ordem [${formatRejectionCategory(category)}]: ${preOrderCheck.reason}`,
        );
        this.setAssetCooldown(asset, this.config.cooldownSeconds ?? 0, tradeTimeframe);
        this.emitStateUpdate();
        return 'PRE_ORDER_BLOCKED';
      }

      const resolvedModality: MarketModality | 'unknown' =
        preOrderCheck.optionType === 'turbo' ||
        preOrderCheck.optionType === 'binary' ||
        preOrderCheck.optionType === 'digital'
          ? preOrderCheck.optionType
          : params.modality;

      // Consume signal token atomically right before creating pre-send trade intent
      const tradeId = crypto.randomUUID();
      signalToken.status = 'CONSUMED';
      signalToken.consumedTradeId = tradeId;

      const balanceBefore = activeBalance.amount;
      const clientOrderKey = crypto.randomUUID();
      const openedAt = Date.now();
      const expectedExpiresAt = openedAt + tradeDuration * 60_000;
      const payoutPct = preOrderCheck.payoutPercent ?? assetInfo?.payoutPercent ?? null;
      const marketCategory: MarketCategory = classifyMarketCategory(asset, assetInfo);

      // Persist pre-send local intent BEFORE sending to broker so balance debits or disconnects never lose the order record
      const pendingTrade: TradeRecord = {
        id: tradeId,
        signalId: signalToken.signalId,
        brokerOrderId: null,
        brokerPositionId: null,
        clientOrderKey,
        modality: resolvedModality,
        marketCategory,
        galeLevel: cap.currentGaleLevel,
        executionState: 'AGUARDANDO_ENVIO',
        asset,
        direction: authorizedDirection,
        amount: stake,
        durationMinutes: tradeDuration,
        accountMode: this.client.getAccountMode(),
        entryPrice: analysis.entryPrice,
        closePrice: null,
        status: 'PENDING',
        profit: 0,
        payoutPercent: payoutPct,
        confidenceScore: analysis.confidenceScore,
        confirmedIndicators: analysis.confirmedIndicators,
        rejectionReason: null,
        rejectionCategory: null,
        rawBrokerResponse: null,
        balanceBefore,
        balanceAfter: null,
        expectedExpiresAt,
        reconciliationNote: `Intenção de ordem registada localmente antes do envio à corretora (Sinal ${signalToken.signalId.slice(0, 8)} · Gale Nível ${cap.currentGaleLevel}).`,
        timeframeSeconds: tradeTimeframe,
        strategyId: analysis.strategyUsed ?? null,
        strategyName: analysis.strategyName ?? null,
        openedAt,
        closedAt: null,
      };
      insertTrade(this.userKey, pendingTrade);
      this.reconciliation.evaluateBalanceSync(activeBalance, this.client.getAccountMode());

      this.lastExecutionStatusLabel = `A aguardar envio: ${authorizedDirection} em ${asset} (${tradeDuration}m)`;
      this.pushLifecycleEvent({
        asset,
        stage: 'AGUARDANDO_ENVIO',
        modality: resolvedModality,
        strategyId: analysis.strategyUsed ?? null,
        direction: authorizedDirection,
        message: `Ordem ${authorizedDirection} (${stake} ${activeBalance.currency}, ${tradeDuration}m, ${resolvedModality.toUpperCase()}) registada em fila de envio.`,
      });
      this.emitStateUpdate();

      updateTradeExecution(tradeId, { executionState: 'ORDEM_ENVIADA' });
      this.lastExecutionStatusLabel = `A enviar: ${authorizedDirection} em ${asset} (${tradeDuration}m)`;
      this.pushLifecycleEvent({
        asset,
        stage: 'ORDEM_ENVIADA',
        modality: resolvedModality,
        strategyId: analysis.strategyUsed ?? null,
        direction: authorizedDirection,
        message: `A enviar ${authorizedDirection} em ${asset} [${resolvedModality.toUpperCase()}${preOrderCheck.activeId ? ` · ID ${preOrderCheck.activeId}` : ''}] à ${this.client.brokerLabel}.`,
      });
      this.logEvent(
        'info',
        'trade',
        `A executar ${authorizedDirection} em ${asset} [${resolvedModality.toUpperCase()}${preOrderCheck.activeId ? ` · ID ${preOrderCheck.activeId}` : ''}] (${stake} ${activeBalance.currency}, ${tradeDuration}m, ${analysis.strategyName || 'Motor'} ${analysis.confidenceScore}/100 · Sinal ${signalToken.signalId.slice(0, 8)})...`,
      );
      this.emitStateUpdate();

      const orderRes = await this.client.buyBinaryOption({
        asset,
        amount: stake,
        direction: authorizedDirection,
        durationMinutes: tradeDuration,
        allowDigitalFallback: allowDigital,
      });

      // Cooldown per asset to prevent repeated entries on same candle
      this.setAssetCooldown(asset, this.config.cooldownSeconds ?? 0, tradeTimeframe);

      // Immediately refresh balances after broker response to reconcile any debit
      await this.client.refreshBalances().catch(() => []);
      const balanceAfter = this.client.getActiveBalance()?.amount ?? null;
      const balanceDelta =
        balanceAfter !== null ? Number((balanceAfter - balanceBefore).toFixed(2)) : null;
      const debitDetected = balanceDelta !== null && balanceDelta <= -(stake * 0.5);

      if (orderRes.success && orderRes.orderId) {
        this.consecutiveExecutionFailures = 0;
        const confirmedModality = orderRes.modality ?? resolvedModality;
        const resolvedExpiresAt = orderRes.expirationTimestamp
          ? orderRes.expirationTimestamp > 1e12
            ? orderRes.expirationTimestamp
            : orderRes.expirationTimestamp * 1000
          : expectedExpiresAt;
        const debitNote = debitDetected
          ? `Débito confirmado na corretora (${balanceBefore.toFixed(2)} → ${balanceAfter?.toFixed(2)} ${activeBalance.currency}).`
          : 'Ordem aceite pela corretora; a confirmar posição aberta.';

        updateTradeExecution(tradeId, {
          brokerOrderId: orderRes.orderId,
          brokerPositionId: orderRes.brokerPositionId ?? null,
          modality: confirmedModality,
          status: 'OPEN',
          executionState: 'ACEITE_PELA_CORRETORA',
          balanceAfter,
          expectedExpiresAt: resolvedExpiresAt,
          rawBrokerResponse: orderRes.rawBrokerResponse ?? null,
          reconciliationNote: debitNote,
        });

        const openMeta = this.extractLogicHistoryMeta(analysis);
        insertAnalysisHistory(this.userKey, {
          id: crypto.randomUUID(),
          signalId: signalToken.signalId,
          asset,
          timeframeSeconds: tradeTimeframe,
          durationMinutes: tradeDuration,
          direction: authorizedDirection,
          confidenceScore: analysis.confidenceScore,
          marketState: analysis.priceAction.marketState,
          commandModel: analysis.commandCandle.operationModel,
          candleStrength: analysis.commandCandle.metrics.strengthClass,
          payoutPercent: payoutPct,
          ...openMeta,
          explanationSummary: analysis.priceAction.explanation.decisionSummary,
          tradeId,
          outcome: 'PENDING',
          createdAt: Date.now(),
        });
        insertOperationalMemory(this.userKey, {
          id: crypto.randomUUID(),
          tradeId,
          asset,
          timeframeSeconds: tradeTimeframe,
          strategyId: analysis.strategyUsed ?? 'LOGICA_DO_PRECO',
          marketContext: `${analysis.priceAction.marketState} (${analysis.logicaDoPreco.marketCycle})`,
          entryConditions: analysis.confirmedIndicators.slice(0, 4),
          confidenceScore: analysis.confidenceScore,
          outcome: 'PENDING',
          profit: 0,
          executionStage: 'ORDEM_ACEITE',
          errorMessage: null,
          createdAt: Date.now(),
        });
        this.pushLifecycleEvent({
          asset,
          stage: 'ORDEM_ACEITE',
          modality: confirmedModality,
          strategyId: analysis.strategyUsed ?? null,
          direction: authorizedDirection,
          orderId: orderRes.orderId,
          message: `Ordem #${orderRes.orderId} aceite em ${asset} [${confirmedModality.toUpperCase()} · ${tradeDuration}m]. ${debitNote}`,
        });
        this.lastExecutionStatusLabel = `Aceite (#${orderRes.orderId}): ${asset} ${authorizedDirection} (${tradeDuration}m)`;
        if (analysis.strategyUsed === 'MHI' && analysis.mhi?.sequenceTag) {
          markMhiTradeExecution(this.userKey, {
            tradeId,
            asset,
            timeframeSeconds: tradeTimeframe,
            cycleStartSec: analysis.mhi.concludedQuadrantStartSec ?? analysis.mhi.cycleStartSec,
            sequenceTag: analysis.mhi.sequenceTag,
            direction: authorizedDirection,
            confidenceScore: analysis.confidenceScore,
            outcome: 'PENDING',
            marketCategory: classifyMarketCategory(asset, assetInfo),
            durationMinutes: tradeDuration,
            quadrantLabel: analysis.mhi.quadrantLabel,
          });
        }
        this.logEvent(
          'success',
          'trade',
          `Ordem #${orderRes.orderId} aceite em ${asset} [${confirmedModality.toUpperCase()} · ${tradeDuration}m] (${authorizedDirection} · ${stake} ${activeBalance.currency}). ${debitNote}`,
        );
        this.emitStateUpdate();
        // Immediately reconcile with broker open positions to bind positionId & promote to OPERACAO_EM_ANDAMENTO
        void this.reconcileAndSettleTrades(false);
        return 'EXECUTED';
      }

      // Ambiguous outcome OR real balance debit detected without order confirmation
      if (orderRes.ambiguous || debitDetected) {
        const reason =
          orderRes.rejectionReason ||
          (debitDetected
            ? `Débito de saldo detetado (${balanceBefore.toFixed(2)} → ${balanceAfter?.toFixed(2)}) sem confirmação da ordem pela corretora.`
            : 'Sem confirmação definitiva da corretora após envio da ordem.');
        const unknownNote = debitDetected
          ? `Saldo debitado (${balanceBefore.toFixed(2)} → ${balanceAfter?.toFixed(2)} ${activeBalance.currency}) sem confirmação imediata da corretora — a reconciliar posição.`
          : 'Timeout/interrupção durante envio da ordem — a reconciliar com a corretora.';

        updateTradeExecution(tradeId, {
          status: 'UNKNOWN',
          executionState: 'ESTADO_DESCONHECIDO',
          balanceAfter,
          rejectionReason: reason,
          rejectionCategory: orderRes.rejectionCategory ?? 'COMMUNICATION_ERROR',
          rawBrokerResponse: orderRes.rawBrokerResponse ?? null,
          reconciliationNote: unknownNote,
        });

        const unkMeta = this.extractLogicHistoryMeta(analysis);
        insertAnalysisHistory(this.userKey, {
          id: crypto.randomUUID(),
          signalId: signalToken.signalId,
          asset,
          timeframeSeconds: tradeTimeframe,
          durationMinutes: tradeDuration,
          direction: authorizedDirection,
          confidenceScore: analysis.confidenceScore,
          marketState: analysis.priceAction.marketState,
          commandModel: analysis.commandCandle.operationModel,
          candleStrength: analysis.commandCandle.metrics.strengthClass,
          payoutPercent: payoutPct,
          ...unkMeta,
          explanationSummary: analysis.priceAction.explanation.decisionSummary,
          tradeId,
          outcome: 'UNKNOWN',
          createdAt: Date.now(),
        });
        insertOperationalMemory(this.userKey, {
          id: crypto.randomUUID(),
          tradeId,
          asset,
          timeframeSeconds: tradeTimeframe,
          strategyId: analysis.strategyUsed ?? 'LOGICA_DO_PRECO',
          marketContext: `${analysis.priceAction.marketState} (${analysis.logicaDoPreco.marketCycle})`,
          entryConditions: analysis.confirmedIndicators.slice(0, 4),
          confidenceScore: analysis.confidenceScore,
          outcome: 'UNKNOWN',
          profit: 0,
          executionStage: 'ESTADO_DESCONHECIDO',
          errorMessage: reason,
          rejectionCategory: orderRes.rejectionCategory ?? 'COMMUNICATION_ERROR',
          rawBrokerResponse: orderRes.rawBrokerResponse ?? null,
          createdAt: Date.now(),
        });
        this.pushLifecycleEvent({
          asset,
          stage: 'ESTADO_DESCONHECIDO',
          modality: orderRes.modality ?? resolvedModality,
          strategyId: analysis.strategyUsed ?? null,
          direction: authorizedDirection,
          rejectionCategory: orderRes.rejectionCategory ?? 'COMMUNICATION_ERROR',
          rawBrokerResponse: orderRes.rawBrokerResponse ?? null,
          message: `ESTADO DESCONHECIDO — A CONFIRMAR em ${asset}: ${unknownNote}`,
        });
        this.lastExecutionStatusLabel = `ESTADO DESCONHECIDO — A CONFIRMAR (${asset})`;
        this.logEvent(
          'warn',
          'trade',
          `Estado desconhecido em ${asset}: ${unknownNote} Novas entradas bloqueadas até reconciliação.`,
        );
        this.emitStateUpdate();

        // Immediately query broker open & closed positions to recover position if it went through
        await this.reconcileAndSettleTrades(true);
        const reconciled = listTrades(this.userKey, 20).find((t) => t.id === tradeId);
        if (reconciled && reconciled.status !== 'UNKNOWN' && reconciled.status !== 'REJECTED') {
          this.consecutiveExecutionFailures = 0;
          return 'EXECUTED';
        }
        return 'BROKER_REJECTED';
      }

      // Explicit rejection from broker AND no balance debit
      const reason = orderRes.rejectionReason || 'Ordem rejeitada pela corretora.';
      const rejectionCategory =
        orderRes.rejectionCategory ?? classifyRejectionReason(reason);
      const rawBrokerResponse = orderRes.rawBrokerResponse ?? null;

      updateTradeExecution(tradeId, {
        status: 'REJECTED',
        executionState: 'REJEITADA',
        closedAt: Date.now(),
        balanceAfter,
        rejectionReason: reason,
        rejectionCategory,
        rawBrokerResponse,
        reconciliationNote: 'Ordem explicitamente rejeitada pela corretora sem débito de saldo.',
      });

      const rejectedMeta = this.extractLogicHistoryMeta(analysis);
      insertAnalysisHistory(this.userKey, {
        id: crypto.randomUUID(),
        signalId: signalToken.signalId,
        asset,
        timeframeSeconds: tradeTimeframe,
        durationMinutes: tradeDuration,
        direction: authorizedDirection,
        confidenceScore: analysis.confidenceScore,
        marketState: analysis.priceAction.marketState,
        commandModel: analysis.commandCandle.operationModel,
        candleStrength: analysis.commandCandle.metrics.strengthClass,
        payoutPercent: payoutPct,
        ...rejectedMeta,
        explanationSummary: analysis.priceAction.explanation.decisionSummary,
        tradeId,
        outcome: 'REJECTED',
        createdAt: Date.now(),
      });
      insertOperationalMemory(this.userKey, {
        id: crypto.randomUUID(),
        tradeId,
        asset,
        timeframeSeconds: tradeTimeframe,
        strategyId: analysis.strategyUsed ?? 'LOGICA_DO_PRECO',
        marketContext: `${analysis.priceAction.marketState} (${analysis.logicaDoPreco.marketCycle})`,
        entryConditions: analysis.confirmedIndicators.slice(0, 4),
        confidenceScore: analysis.confidenceScore,
        outcome: 'REJECTED',
        profit: 0,
        executionStage: 'ORDEM_REJEITADA',
        errorMessage: reason,
        rejectionCategory,
        rawBrokerResponse,
        createdAt: Date.now(),
      });
      this.pushLifecycleEvent({
        asset,
        stage: 'ORDEM_REJEITADA',
        modality: orderRes.modality ?? resolvedModality,
        strategyId: analysis.strategyUsed ?? null,
        direction: authorizedDirection,
        rejectionCategory,
        rawBrokerResponse,
        message: `[${formatRejectionCategory(rejectionCategory)}] ${reason}`,
      });

      if (isUnavailableRejectionCategory(rejectionCategory) || isUnavailableRejectionMessage(reason)) {
        this.client.markAssetUnavailable(asset, reason, tradeDuration, rejectionCategory);
        void this.refreshAndTrackAssets(true);
      }
      this.reconciliation.evaluateBalanceSync(this.client.getActiveBalance(), this.client.getAccountMode());

      this.recordBlockedOperation({
        asset,
        direction: authorizedDirection,
        stage: 'BROKER_REJECTED',
        availabilityStatus: isUnavailableRejectionCategory(rejectionCategory)
          ? 'UNAVAILABLE'
          : preOrderCheck.status,
        reason,
        rejectionCategory,
        rawBrokerResponse,
        throttleMs: 0,
      });

      this.lastExecutionStatusLabel = `Ordem rejeitada (${asset}): ${reason}`;
      if (analysis.strategyUsed === 'MHI' && analysis.mhi?.sequenceTag) {
        markMhiTradeExecution(this.userKey, {
          tradeId,
          asset,
          timeframeSeconds: tradeTimeframe,
          cycleStartSec: analysis.mhi.concludedQuadrantStartSec ?? analysis.mhi.cycleStartSec,
          sequenceTag: analysis.mhi.sequenceTag,
          direction: authorizedDirection,
          confidenceScore: analysis.confidenceScore,
          outcome: 'REJECTED',
          marketCategory: classifyMarketCategory(asset, assetInfo),
          durationMinutes: tradeDuration,
          quadrantLabel: analysis.mhi.quadrantLabel,
        });
      }
      this.logEvent(
        'error',
        'trade',
        `Ordem em ${asset} rejeitada pela ${this.client.brokerLabel} [${formatRejectionCategory(rejectionCategory)}]: ${reason}${rawBrokerResponse ? ` | Resp: ${rawBrokerResponse}` : ''}`,
      );
      // Put asset on 2-minute cooldown after broker rejection and NEVER retry automatically
      this.setAssetCooldown(asset, 120, 0);

      this.consecutiveExecutionFailures += 1;
      if (this.consecutiveExecutionFailures >= 3) {
        const failReason = `Pausa automática após ${this.consecutiveExecutionFailures} falhas consecutivas de execução na corretora.`;
        this.logEvent('error', 'risk', failReason);
        this.executionManager.pause(this.getStopOrPauseHooks(), failReason);
        return 'STOP';
      }

      this.emitStateUpdate();
      return 'BROKER_REJECTED';
    } finally {
      this.orderExecutionInFlight = false;
    }
  }

  computeRiskStats(): RiskStats {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const startMs = startOfDay.getTime();

    const mode = this.client.getAccountMode();
    const allModeTrades = listTrades(this.userKey, 300).filter(
      (t) => t.accountMode === mode,
    );
    const recentTrades = allModeTrades.filter(
      (t) => t.status !== 'REJECTED',
    );
    const allTrades = recentTrades.filter((t) => t.openedAt >= startMs);

    const winsToday = allTrades.filter((t) => t.status === 'WIN').length;
    const lossesToday = allTrades.filter((t) => t.status === 'LOSS').length;
    const drawsToday = allTrades.filter((t) => t.status === 'EQUAL').length;
    const openTradesCount = recentTrades.filter((t) => t.status === 'OPEN').length;
    const dailyProfitLoss = allTrades.reduce((acc, t) => acc + t.profit, 0);

    const sessionStart = this.sessionStartedAt;
    const sessionAllTrades = sessionStart
      ? allModeTrades.filter((t) => t.openedAt >= sessionStart)
      : [];
    const sessionTrades = sessionAllTrades.filter((t) => t.status !== 'REJECTED');
    const sessionSettledTrades = sessionTrades.filter(
      (t) => t.status === 'WIN' || t.status === 'LOSS' || t.status === 'EQUAL',
    );
    const sessionProfitLoss = sessionSettledTrades.reduce((acc, t) => acc + t.profit, 0);
    const investedSession = sessionTrades.reduce((acc, t) => acc + t.amount, 0);
    const sessionGrossProfit = sessionSettledTrades.reduce(
      (acc, t) => (t.profit > 0 ? acc + t.profit : acc),
      0,
    );
    const sessionGrossLoss = sessionSettledTrades.reduce(
      (acc, t) => (t.profit < 0 ? acc + Math.abs(t.profit) : acc),
      0,
    );
    const openExposureAmount = recentTrades
      .filter((t) => t.status === 'OPEN' || t.status === 'PENDING' || t.status === 'UNKNOWN')
      .reduce((acc, t) => acc + t.amount, 0);
    const pendingOrUnknownCount = recentTrades.filter(
      (t) => t.status === 'PENDING' || t.status === 'UNKNOWN' || t.executionState === 'RESULTADO_PENDENTE',
    ).length;
    const rejectedTradesSession = sessionAllTrades.filter((t) => t.status === 'REJECTED').length;

    const allSettled = recentTrades.filter(
      (t) => t.status === 'WIN' || t.status === 'LOSS' || t.status === 'EQUAL',
    );
    const completedTradesTotal = allSettled.length;
    const totalWinsAll = allSettled.filter((t) => t.status === 'WIN').length;
    const totalLossesAll = allSettled.filter((t) => t.status === 'LOSS').length;
    const totalDrawsAll = allSettled.filter((t) => t.status === 'EQUAL').length;
    const cumulativeProfitLoss = allSettled.reduce((acc, t) => acc + t.profit, 0);

    const closedCount = winsToday + lossesToday;
    const winRatePercent = closedCount > 0 ? (winsToday / closedCount) * 100 : 0;
    const overallWinRatePercent =
      totalWinsAll + totalLossesAll > 0
        ? (totalWinsAll / (totalWinsAll + totalLossesAll)) * 100
        : 0;

    const activeBalAmount = this.client.getActiveBalance()?.amount ?? 0;
    const unconfirmedPendingDebit = recentTrades
      .filter((t) => t.status === 'PENDING' && !t.brokerOrderId)
      .reduce((acc, t) => acc + t.amount, 0);
    const availableBalance = Number(Math.max(0, activeBalAmount - unconfirmedPendingDebit).toFixed(2));
    const lastTrade =
      recentTrades.find((t) => t.status === 'WIN' || t.status === 'LOSS' || t.status === 'EQUAL') ??
      recentTrades.find((t) => t.status === 'OPEN' || t.status === 'PENDING' || t.status === 'UNKNOWN') ??
      null;

    let consecutiveLosses = 0;
    for (const t of allTrades) {
      if (t.status === 'OPEN' || t.status === 'PENDING' || t.status === 'UNKNOWN' || t.status === 'EQUAL') {
        continue;
      }
      const settledAt = t.closedAt ?? t.openedAt;
      if (this.consecutiveLossStreakCursorMs > 0 && settledAt < this.consecutiveLossStreakCursorMs) {
        break;
      }
      if (t.status === 'LOSS') consecutiveLosses += 1;
      else if (t.status === 'WIN') break;
    }

    const cap = this.evaluateCapitalState();
    const activeBalanceObj = this.client.getActiveBalance();
    const goalReached = this.sessionGoalReached || cap.goalReached;

    return {
      dailyProfitLoss: Number(dailyProfitLoss.toFixed(2)),
      sessionProfitLoss: Number(sessionProfitLoss.toFixed(2)),
      sessionNetProfit: cap.sessionNetProfit,
      applicableCosts: cap.applicableCosts,
      sessionStartedAt: sessionStart,
      sessionGoalReached: goalReached,
      goalReachedLabel: goalReached ? 'META ATINGIDA' : null,
      goalReachedReason: goalReached ? (this.goalReachedReason ?? cap.stopReason) : null,
      completedTradesSession: sessionSettledTrades.length,
      completedTradesTotal,
      totalTradesToday: allTrades.length,
      winsToday,
      lossesToday,
      drawsToday,
      winRatePercent: Number(winRatePercent.toFixed(1)),
      consecutiveLosses,
      pausedByConsecutiveLosses: this.pausedByConsecutiveLosses,
      consecutiveLossPauseReason: this.consecutiveLossPauseReason,
      criticalIntegrityError: this.criticalIntegrityError,
      openTradesCount: cap.openTradesCount || openTradesCount,
      dailyLossRemaining: cap.dailyLossRemaining,
      dailyProfitRemaining: cap.dailyProfitRemaining,
      investedSession: Number(investedSession.toFixed(2)),
      sessionGrossProfit: Number(sessionGrossProfit.toFixed(2)),
      sessionGrossLoss: Number(sessionGrossLoss.toFixed(2)),
      openExposureAmount: Number(openExposureAmount.toFixed(2)),
      pendingOrUnknownCount,
      rejectedTradesSession,
      availableBalance,
      referenceBalance: this.config.referenceBalance ?? null,
      currency: activeBalanceObj?.currency ?? 'USD',
      galeState: cap.galeState,
      cumulativeProfitLoss: Number(cumulativeProfitLoss.toFixed(2)),
      totalWinsAll,
      totalLossesAll,
      totalDrawsAll,
      overallWinRatePercent: Number(overallWinRatePercent.toFixed(1)),
      lastTrade,
    };
  }

  private handleBrokerForexPositionUpdate(update: BrokerForexPositionUpdate): void {
    const positions = listForexPositions(this.userKey, 80);
    const matching = positions.find(
      (p) =>
        p.brokerPositionId === update.positionId ||
        (update.orderId && p.brokerOrderId === update.orderId),
    );
    if (!matching) return;

    const wasOpen = matching.status === 'OPEN';
    const isClosed =
      update.status === 'CLOSED_TP' ||
      update.status === 'CLOSED_SL' ||
      update.status === 'CLOSED_MANUAL' ||
      update.status === 'CLOSED_AUTO';
    const nextClosedAt =
      isClosed || update.status === 'REJECTED'
        ? (matching.closedAt ?? Date.now())
        : null;

    updateForexPosition(matching.id, {
      brokerPositionId: update.positionId || matching.brokerPositionId,
      status: update.status,
      currentPrice: update.currentPrice ?? matching.currentPrice,
      closePrice: update.closePrice ?? matching.closePrice,
      unrealizedPnl:
        update.status === 'OPEN'
          ? (update.unrealizedPnl ?? matching.unrealizedPnl)
          : 0,
      realizedPnl: isClosed
        ? (update.realizedPnl ?? matching.realizedPnl)
        : matching.realizedPnl,
      closedAt: nextClosedAt,
    });

    if (wasOpen && isClosed) {
      const pnl = update.realizedPnl ?? matching.realizedPnl;
      if (matching.accountMode === 'PRACTICE' && !this.demoValidated) {
        this.demoValidated = true;
        updateSessionFlags(this.rawToken, { demoValidated: true });
      }
      this.logEvent(
        pnl >= 0 ? 'success' : 'warn',
        'trade',
        `Posição Forex CFD #${update.positionId} (${matching.asset} ${matching.direction}) encerrada: ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}.`,
      );
      void this.client.refreshBalances();
      this.evaluateForexRiskLimitsAfterClose();
    }

    this.emitStateUpdate();
  }

  private evaluateForexRiskLimitsAfterClose(): void {
    if (!this.executionManager.isRunning('FOREX')) return;
    const fxCfg = this.config.forexConfig ?? DEFAULT_FOREX_CONFIG;
    const stats = this.computeForexRiskStats();
    const hooks = this.getStopOrPauseHooks();
    const openCounts = this.getOpenOperationsCounts();

    if (stats.dailyProfitLoss <= -fxCfg.dailyLossLimit) {
      const reason = `Limite de perda diária Forex atingido (${stats.dailyProfitLoss.toFixed(2)}).`;
      this.logEvent('error', 'risk', reason);
      this.executionManager.stop(hooks, reason, {
        openOperationsCount: openCounts.openTradesCount + openCounts.openForexPositionsCount,
        asAutoStop: true,
      });
      return;
    }

    if (stats.dailyProfitLoss >= fxCfg.dailyProfitTarget) {
      const reason = `Meta de ganho diário Forex atingida (+${stats.dailyProfitLoss.toFixed(2)}).`;
      this.logEvent('success', 'risk', reason);
      this.executionManager.stop(hooks, reason, {
        openOperationsCount: openCounts.openTradesCount + openCounts.openForexPositionsCount,
        asAutoStop: true,
      });
      return;
    }

    if (stats.totalTradesToday >= fxCfg.maxDailyTrades) {
      const reason = `Limite máximo diário de operações Forex (${fxCfg.maxDailyTrades}) atingido.`;
      this.logEvent('warn', 'risk', reason);
      this.executionManager.stop(hooks, reason, {
        openOperationsCount: openCounts.openTradesCount + openCounts.openForexPositionsCount,
        asAutoStop: true,
      });
    }
  }

  private async monitorOpenForexPositions(): Promise<void> {
    const mode = this.client.getAccountMode();
    const openPositions = listForexPositions(this.userKey, 50).filter(
      (p) => p.status === 'OPEN' && p.accountMode === mode,
    );
    if (openPositions.length === 0) return;

    const fxCfg = this.config.forexConfig ?? DEFAULT_FOREX_CONFIG;

    for (const pos of openPositions) {
      let candles = this.forexCandles[pos.asset];
      if (!candles || candles.length < 30) {
        try {
          candles = await this.client.getCandles(pos.asset, fxCfg.timeframeSeconds, 120);
          this.forexCandles[pos.asset] = candles;
          this.client.subscribeCandles(pos.asset, fxCfg.timeframeSeconds);
        } catch {
          continue;
        }
      }
      if (candles.length === 0) continue;
      const latestCandle = candles[candles.length - 1];
      const livePrice = latestCandle.close;

      if (livePrice > 0 && pos.entryPrice > 0) {
        const moveRatio =
          pos.direction === 'BUY'
            ? (livePrice - pos.entryPrice) / pos.entryPrice
            : (pos.entryPrice - livePrice) / pos.entryPrice;
        const estimatedPnl = Number((moveRatio * pos.volume * pos.leverage).toFixed(2));
        updateForexPosition(pos.id, {
          currentPrice: livePrice,
          unrealizedPnl: estimatedPnl,
        });
      }

      const hitSl =
        pos.direction === 'BUY' ? livePrice <= pos.stopLoss : livePrice >= pos.stopLoss;
      const hitTp =
        pos.direction === 'BUY' ? livePrice >= pos.takeProfit : livePrice <= pos.takeProfit;

      let closeReason: string | null = null;
      let closeKind: 'CLOSED_TP' | 'CLOSED_SL' | 'CLOSED_AUTO' = 'CLOSED_AUTO';
      if (hitTp) {
        closeReason = 'Take Profit atingido no acompanhamento em tempo real';
        closeKind = 'CLOSED_TP';
      } else if (hitSl) {
        closeReason = 'Stop Loss atingido no acompanhamento em tempo real';
        closeKind = 'CLOSED_SL';
      } else {
        const liveAnalysis = analyzeForexCfdMarket({
          asset: pos.asset,
          candles,
          timeframeSeconds: fxCfg.timeframeSeconds,
          forexConfig: fxCfg,
          serverTimestampSec: this.client.getServerTimestampSec(),
          strengthWindowStore: this.strengthWindowStore,
        });
        this.latestForexAnalysis[pos.asset] = liveAnalysis;
        if (
          liveAnalysis.dataFresh &&
          liveAnalysis.direction !== 'AGUARDAR' &&
          liveAnalysis.direction !== pos.direction &&
          liveAnalysis.confidenceScore >= fxCfg.minConfidence + 5
        ) {
          closeReason = `Reversão estrutural confirmada (${liveAnalysis.direction} · ${liveAnalysis.confidenceScore}/100)`;
          closeKind = 'CLOSED_AUTO';
        }
      }

      if (closeReason && (pos.brokerPositionId || pos.brokerOrderId)) {
        try {
          await this.closeForexPosition(pos.id, closeReason, closeKind);
        } catch (err) {
          this.logEvent(
            'warn',
            'trade',
            `Falha ao fechar automaticamente ${pos.asset} (${closeReason}): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  }

  async closeForexPosition(
    positionId: string,
    reason = 'Fecho manual pelo utilizador',
    closeKind: 'CLOSED_MANUAL' | 'CLOSED_AUTO' | 'CLOSED_TP' | 'CLOSED_SL' = 'CLOSED_MANUAL',
  ): Promise<void> {
    if (this.client.getConnectionStatus() !== 'CONNECTED') {
      throw new Error(`Sem ligação ativa com a ${this.client.brokerLabel} para fechar a posição.`);
    }
    const pos = listForexPositions(this.userKey, 80).find((p) => p.id === positionId);
    if (!pos) {
      throw new Error('Posição Forex CFD não encontrada.');
    }
    if (pos.status !== 'OPEN') {
      throw new Error('Esta posição Forex CFD já se encontra encerrada.');
    }
    const brokerTargetId = pos.brokerPositionId || pos.brokerOrderId;
    if (!brokerTargetId) {
      throw new Error('A corretora não forneceu identificador de posição válido para fecho.');
    }

    const res = await this.client.closeForexCfdPosition(brokerTargetId);
    if (!res.success) {
      throw new Error(res.reason || `A ${this.client.brokerLabel} não confirmou o fecho da posição.`);
    }

    const closePrice = res.closePrice ?? pos.currentPrice ?? pos.entryPrice;
    let realizedPnl = res.realizedPnl ?? null;
    if (realizedPnl === null && closePrice !== null && pos.entryPrice > 0) {
      const ratio =
        pos.direction === 'BUY'
          ? (closePrice - pos.entryPrice) / pos.entryPrice
          : (pos.entryPrice - closePrice) / pos.entryPrice;
      realizedPnl = Number((ratio * pos.volume * pos.leverage).toFixed(2));
    }

    updateForexPosition(pos.id, {
      status: closeKind,
      closePrice,
      currentPrice: closePrice,
      unrealizedPnl: 0,
      realizedPnl: realizedPnl ?? 0,
      closedAt: Date.now(),
    });

    this.logEvent(
      (realizedPnl ?? 0) >= 0 ? 'success' : 'warn',
      'trade',
      `Posição Forex CFD #${brokerTargetId} (${pos.asset}) fechada (${reason}): ${(realizedPnl ?? 0) >= 0 ? '+' : ''}${(realizedPnl ?? 0).toFixed(2)}.`,
    );

    if (pos.accountMode === 'PRACTICE' && !this.demoValidated) {
      this.demoValidated = true;
      updateSessionFlags(this.rawToken, { demoValidated: true });
    }

    void this.client.refreshBalances();
    this.evaluateForexRiskLimitsAfterClose();
    this.emitStateUpdate();
  }

  private async runForexAnalysisCycle(runCtx?: ActiveRunContext): Promise<void> {
    const ctx = runCtx ?? this.executionManager.getCurrentRunContext();
    if (this.forexCycleBusy || !this.executionManager.isRunCurrent(ctx)) return;
    if (this.client.getConnectionStatus() !== 'CONNECTED') return;
    if (this.criticalIntegrityError) return;
    const syncPreGate = this.reconciliation.canAuthorizeEntry(null, null);
    if (!syncPreGate.ok) {
      this.logEventThrottled(
        'fx-sync-gate',
        15_000,
        'warn',
        'risk',
        `[Forex CFD] Ciclo bloqueado por sincronização: ${syncPreGate.reason}`,
      );
      return;
    }
    const hooks = this.getStopOrPauseHooks();
    if (this.client.brokerId === 'QUOTEX') {
      const reason = 'A Quotex suporta apenas Opções Binárias — Forex indisponível sem simulação.';
      this.logEvent('warn', 'risk', reason);
      this.executionManager.transitionToError(reason, hooks);
      return;
    }

    this.forexCycleBusy = true;
    try {
      await this.refreshAndTrackAssets(true);
      if (!this.executionManager.isRunCurrent(ctx)) return;
      await this.client.refreshForexPositions();
      if (!this.executionManager.isRunCurrent(ctx)) return;
      await this.monitorOpenForexPositions();
      if (!this.executionManager.isRunCurrent(ctx)) return;

      const fxCfg = this.config.forexConfig ?? DEFAULT_FOREX_CONFIG;
      const assetsToScan = Array.from(
        new Set([fxCfg.activeForexAsset, ...(fxCfg.selectedForexAssets || [])].filter(Boolean)),
      );
      let cfdAvailableCount = 0;
      let explicitUnavailableCount = 0;

      for (const asset of assetsToScan) {
        if (!this.executionManager.isRunCurrent(ctx)) break;

        this.forexCurrentlyAnalyzingAsset = asset;
        this.emitStateUpdate();

        const preCfdCheck = await this.client.verifyCfdAvailability(asset);
        if (!this.executionManager.isRunCurrent(ctx)) break;
        if (!preCfdCheck.available) {
          if (preCfdCheck.status === 'UNAVAILABLE') {
            explicitUnavailableCount += 1;
          }
          const recorded = this.recordBlockedOperation({
            asset,
            direction: null,
            stage: 'PRE_ANALYSIS',
            availabilityStatus: preCfdCheck.status,
            reason: `[FOREX CFD] ${preCfdCheck.reason}`,
            throttleMs: 180_000,
          });
          if (recorded) {
            this.logEvent(
              'warn',
              'risk',
              `Forex CFD bloqueado em ${asset}: ${preCfdCheck.reason}`,
            );
          }
          continue;
        }
        cfdAvailableCount += 1;

        const cooldownUntil = this.forexCooldownUntil.get(asset) ?? 0;
        if (Date.now() < cooldownUntil) continue;

        let candles: Candle[];
        try {
          candles = await this.client.getCandles(asset, fxCfg.timeframeSeconds, 120);
          if (!this.executionManager.isRunCurrent(ctx)) break;
          this.forexCandles[asset] = candles;
          this.client.subscribeCandles(asset, fxCfg.timeframeSeconds);
        } catch (err) {
          this.logEvent(
            'warn',
            'analysis',
            `Falha ao obter velas Forex CFD de ${asset}: ${err instanceof Error ? err.message : String(err)}`,
          );
          continue;
        }

        const analysis = analyzeForexCfdMarket({
          asset,
          candles,
          timeframeSeconds: fxCfg.timeframeSeconds,
          forexConfig: fxCfg,
          serverTimestampSec: this.client.getServerTimestampSec(),
          strengthWindowStore: this.strengthWindowStore,
          empiricalStats: getVerifiedEmpiricalStats({
            userKey: this.userKey,
            market: 'FOREX',
            asset,
            timeframeSeconds: fxCfg.timeframeSeconds,
            strategyLabel: 'SMC & Wyckoff',
          }),
        });
        this.latestForexAnalysis[asset] = analysis;
        this.emitSwrTerminalLogs('FOREX CFD', asset, analysis.strengthWeakness);

        const fxScore = analysis.technicalScore ?? analysis.confidenceScore ?? 0;
        if (
          !analysis.dataFresh ||
          analysis.direction === 'AGUARDAR' ||
          fxScore <= 85 ||
          !analysis.suggestedStopLoss ||
          !analysis.suggestedTakeProfit
        ) {
          this.logEventThrottled(
            `fx-hold:${asset}:${analysis.strengthWeakness?.lastClosedCandleTime ?? 0}`,
            50_000,
            'info',
            'analysis',
            `[Forex CFD] ${asset}: AGUARDAR (${fxScore}/100) — ${analysis.entryBlockReason || analysis.rejectionReasons[0] || analysis.summary}`,
          );
          continue;
        }

        const mode = this.client.getAccountMode();
        const existingOpen = listForexPositions(this.userKey, 60).filter(
          (p) => p.status === 'OPEN' && p.accountMode === mode,
        );
        if (existingOpen.some((p) => p.asset === asset && p.direction === analysis.direction)) {
          this.logEvent(
            'info',
            'risk',
            `[Forex CFD] Sinal ${analysis.direction} em ${asset} ignorado: já existe posição aberta na mesma direção.`,
          );
          continue;
        }

        const stats = this.computeForexRiskStats();
        const openCounts = this.getOpenOperationsCounts();
        if (stats.openPositionsCount >= fxCfg.maxConcurrentPositions) {
          this.logEvent(
            'warn',
            'risk',
            `[Forex CFD] Limite de ${fxCfg.maxConcurrentPositions} posições simultâneas atingido.`,
          );
          continue;
        }
        if (stats.totalTradesToday >= fxCfg.maxDailyTrades) {
          const reason = 'Limite máximo diário de operações Forex atingido.';
          this.logEvent('warn', 'risk', reason);
          this.executionManager.stop(hooks, reason, {
            openOperationsCount: openCounts.openTradesCount + openCounts.openForexPositionsCount,
            asAutoStop: true,
          });
          break;
        }
        if (stats.dailyProfitLoss <= -fxCfg.dailyLossLimit) {
          const reason = 'Limite de perda diária Forex atingido.';
          this.logEvent('error', 'risk', reason);
          this.executionManager.stop(hooks, reason, {
            openOperationsCount: openCounts.openTradesCount + openCounts.openForexPositionsCount,
            asAutoStop: true,
          });
          break;
        }
        if (stats.dailyProfitLoss >= fxCfg.dailyProfitTarget) {
          const reason = 'Meta diária Forex atingida.';
          this.logEvent('success', 'risk', reason);
          this.executionManager.stop(hooks, reason, {
            openOperationsCount: openCounts.openTradesCount + openCounts.openForexPositionsCount,
            asAutoStop: true,
          });
          break;
        }

        const activeBalance = this.client.getActiveBalance();
        const vol = calculateForexPositionVolume({
          balanceAmount: activeBalance?.amount ?? 0,
          dailyLossRemaining: stats.dailyLossRemaining,
          forexConfig: fxCfg,
          minBrokerAmount: preCfdCheck.minAmount,
        });
        if (!activeBalance || !vol.allowed || activeBalance.amount < vol.volume) {
          const reason = vol.reason || 'Saldo insuficiente para posição Forex.';
          this.logEvent('error', 'risk', reason);
          this.executionManager.pause(hooks, reason);
          break;
        }

        const preOrderCfd = await this.client.verifyCfdAvailability(asset, { forceRefresh: true });
        if (!this.executionManager.isRunCurrent(ctx)) break;
        if (!preOrderCfd.available) {
          this.recordBlockedOperation({
            asset,
            direction: analysis.direction === 'BUY' ? 'CALL' : 'PUT',
            stage: 'PRE_ORDER',
            availabilityStatus: preOrderCfd.status,
            reason: `[FOREX CFD] ${preOrderCfd.reason}`,
            throttleMs: 0,
          });
          this.logEvent(
            'warn',
            'trade',
            `[Forex CFD] Ordem ${analysis.direction} em ${asset} bloqueada na validação imediata: ${preOrderCfd.reason}`,
          );
          this.forexCooldownUntil.set(asset, Date.now() + Math.max(fxCfg.timeframeSeconds, fxCfg.cooldownSeconds) * 1000);
          continue;
        }

        const chosenLeverage =
          preOrderCfd.availableLeverages.length > 0 && !preOrderCfd.availableLeverages.includes(fxCfg.leverage)
            ? preOrderCfd.availableLeverages[0]
            : fxCfg.leverage;

        this.logEvent(
          'info',
          'trade',
          `[Forex CFD] A enviar ${analysis.direction} em ${asset} (Vol: ${vol.volume.toFixed(2)} ${activeBalance.currency}, Alav. ${chosenLeverage}x, SL: ${analysis.suggestedStopLoss}, TP: ${analysis.suggestedTakeProfit})...`,
        );

        const orderRes = await this.client.openForexCfdOrder({
          asset,
          direction: analysis.direction,
          amount: vol.volume,
          leverage: chosenLeverage,
          stopLossPrice: analysis.suggestedStopLoss,
          takeProfitPrice: analysis.suggestedTakeProfit,
        });

        this.forexCooldownUntil.set(
          asset,
          Date.now() + Math.max(fxCfg.timeframeSeconds, fxCfg.cooldownSeconds) * 1000,
        );

        if (!orderRes.success || (!orderRes.orderId && !orderRes.positionId)) {
          const reason = orderRes.rejectionReason || 'Ordem Forex CFD rejeitada pela corretora.';
          const rejectionCategory =
            orderRes.rejectionCategory ?? classifyRejectionReason(reason);
          const rawBrokerResponse = orderRes.rawBrokerResponse ?? null;
          insertForexPosition(this.userKey, {
            id: crypto.randomUUID(),
            brokerOrderId: null,
            brokerPositionId: null,
            asset,
            direction: analysis.direction,
            volume: vol.volume,
            leverage: chosenLeverage,
            accountMode: mode,
            entryPrice: analysis.currentPrice,
            currentPrice: analysis.currentPrice,
            stopLoss: analysis.suggestedStopLoss,
            takeProfit: analysis.suggestedTakeProfit,
            closePrice: null,
            status: 'REJECTED',
            unrealizedPnl: 0,
            realizedPnl: 0,
            confidenceScore: analysis.confidenceScore,
            confirmations: analysis.confirmations,
            rejectionReason: reason,
            rejectionCategory,
            rawBrokerResponse,
            openedAt: Date.now(),
            closedAt: Date.now(),
          });
          this.recordBlockedOperation({
            asset,
            direction: analysis.direction === 'BUY' ? 'CALL' : 'PUT',
            stage: 'BROKER_REJECTED',
            availabilityStatus: isUnavailableRejectionCategory(rejectionCategory)
              ? 'UNAVAILABLE'
              : preOrderCfd.status,
            reason: `[FOREX CFD] ${reason}`,
            rejectionCategory,
            rawBrokerResponse,
            throttleMs: 0,
          });
          this.logEvent(
            'error',
            'trade',
            `[Forex CFD] Ordem em ${asset} rejeitada [${formatRejectionCategory(rejectionCategory)}]: ${reason}`,
          );
          this.forexCooldownUntil.set(asset, Date.now() + 120_000);
          this.emitStateUpdate();
          continue;
        }

        const entryPrice = orderRes.entryPrice ?? analysis.currentPrice;
        const fxPos: ForexPositionRecord = {
          id: crypto.randomUUID(),
          brokerOrderId: orderRes.orderId ?? null,
          brokerPositionId: orderRes.positionId ?? null,
          asset,
          direction: analysis.direction,
          volume: vol.volume,
          leverage: chosenLeverage,
          accountMode: mode,
          entryPrice,
          currentPrice: entryPrice,
          stopLoss: analysis.suggestedStopLoss,
          takeProfit: analysis.suggestedTakeProfit,
          closePrice: null,
          status: 'OPEN',
          unrealizedPnl: 0,
          realizedPnl: 0,
          confidenceScore: analysis.confidenceScore,
          confirmations: analysis.confirmations,
          rejectionReason: null,
          openedAt: Date.now(),
          closedAt: null,
        };
        insertForexPosition(this.userKey, fxPos);
        this.logEvent(
          'success',
          'trade',
          `[Forex CFD] Posição aberta em ${asset} (${analysis.direction} · ${vol.volume.toFixed(2)} ${activeBalance.currency} · SL ${analysis.suggestedStopLoss} · TP ${analysis.suggestedTakeProfit}).`,
        );
        void this.client.refreshBalances();
        this.emitStateUpdate();
      }
      if (
        this.executionManager.isRunCurrent(ctx) &&
        assetsToScan.length > 0 &&
        cfdAvailableCount === 0 &&
        explicitUnavailableCount === assetsToScan.length
      ) {
        const reason =
          'A corretora não confirmou disponibilidade real de CFDs para os ativos configurados (simulação desativada).';
        this.logEvent('error', 'risk', reason);
        this.executionManager.transitionToError(reason, hooks);
      }
    } finally {
      this.forexCurrentlyAnalyzingAsset = null;
      this.forexCycleBusy = false;
      this.emitStateUpdate();
    }
  }

  computeForexRiskStats(): ForexRiskStats {
    const fxCfg = this.config.forexConfig ?? DEFAULT_FOREX_CONFIG;
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const startMs = startOfDay.getTime();
    const mode = this.client.getAccountMode();

    const allToday = listForexPositions(this.userKey, 200).filter(
      (p) => p.openedAt >= startMs && p.accountMode === mode && p.status !== 'REJECTED',
    );
    const openPositions = listForexPositions(this.userKey, 100).filter(
      (p) => p.status === 'OPEN' && p.accountMode === mode,
    );

    const closedToday = allToday.filter(
      (p) =>
        p.status === 'CLOSED_TP' ||
        p.status === 'CLOSED_SL' ||
        p.status === 'CLOSED_MANUAL' ||
        p.status === 'CLOSED_AUTO',
    );

    const winsToday = closedToday.filter((p) => p.realizedPnl > 0).length;
    const lossesToday = closedToday.filter((p) => p.realizedPnl < 0).length;
    const realizedToday = closedToday.reduce((acc, p) => acc + p.realizedPnl, 0);

    return {
      dailyProfitLoss: Number(realizedToday.toFixed(2)),
      totalTradesToday: allToday.length,
      winsToday,
      lossesToday,
      openPositionsCount: openPositions.length,
      dailyLossRemaining: Number(Math.max(0, fxCfg.dailyLossLimit + realizedToday).toFixed(2)),
      dailyProfitRemaining: Number(Math.max(0, fxCfg.dailyProfitTarget - realizedToday).toFixed(2)),
    };
  }

  private logEventThrottled(
    key: string,
    throttleMs: number,
    level: EventLogItem['level'],
    category: EventLogItem['category'],
    message: string,
  ): void {
    const now = Date.now();
    const last = this.lastEventThrottleAt.get(key) ?? 0;
    if (now - last < throttleMs) return;
    this.lastEventThrottleAt.set(key, now);
    this.logEvent(level, category, message);
  }

  logEvent(
    level: EventLogItem['level'],
    category: EventLogItem['category'],
    message: string,
  ): void {
    insertEventLog(this.userKey, {
      id: crypto.randomUUID(),
      level,
      category,
      message,
      createdAt: Date.now(),
    });
  }

  private computeValidatedSampleStats(
    asset: string,
    timeframeSeconds: number,
    durationMinutes: number,
  ): { sampleSize: number; winRatePercent: number | null } | undefined {
    const learning = getPriceActionLearningStats(this.userKey).filter(
      (s) =>
        s.asset === asset &&
        s.timeframeSeconds === timeframeSeconds &&
        s.durationMinutes === durationMinutes,
    );
    const totalDecided = learning.reduce((acc, s) => acc + s.wins + s.losses, 0);
    if (totalDecided < 30) return undefined;
    const totalWins = learning.reduce((acc, s) => acc + s.wins, 0);
    return {
      sampleSize: totalDecided,
      winRatePercent: Number(((totalWins / totalDecided) * 100).toFixed(1)),
    };
  }

  private extractLogicHistoryMeta(analysis: TradeSignalAnalysis): {
    patternsIdentified: string[];
    patternType: string;
    zoneType: string;
    lotsDefensesSummary: string;
    confluencesSummary: string;
  } {
    const lp = analysis.logicaDoPreco;
    const paReport = analysis.priceAction.moduleReport;
    const patternsIdentified: string[] = [];
    if (paReport?.triggerGroup && paReport.triggerGroup !== 'NENHUM') {
      patternsIdentified.push(`PA_${paReport.triggerGroup}`);
    }
    if (lp.commandCandleEbook.detected) patternsIdentified.push(`COMANDO_${lp.commandCandleEbook.direction}`);
    if (lp.finalRateCandle.detected) patternsIdentified.push(`FINAL_TAXA_${lp.finalRateCandle.side}`);
    if (lp.novaAltaBaixa.classification !== 'NENHUM') patternsIdentified.push(lp.novaAltaBaixa.classification);
    if (lp.peranteLote.classification !== 'NENHUM') patternsIdentified.push(lp.peranteLote.classification);
    if (lp.doublePositionDetail?.identified) {
      patternsIdentified.push(`DUPLA_POSICAO_${lp.doublePositionDetail.type}`);
      if (lp.doublePositionDetail.scenario.startsWith('REVERSAO')) {
        patternsIdentified.push('DUPLA_POSICAO_REVERSAO');
      }
      if (lp.doublePositionDetail.decision !== 'AGUARDAR') {
        patternsIdentified.push(`DUPLA_POSICAO_${lp.doublePositionDetail.decision}`);
      }
    } else if (lp.doublePosition.detected) {
      patternsIdentified.push('DUPLA_POSICAO');
    }
    if (lp.triplePosition.detected) patternsIdentified.push('TRIPLA_POSICAO');
    if (lp.pressures.altaDetected) patternsIdentified.push('PRESSAO_ALTA');
    if (lp.pressures.baixaDetected) patternsIdentified.push('PRESSAO_BAIXA');
    if (lp.pressures.novaAltaDetected) patternsIdentified.push('PRESSAO_NOVA_ALTA');
    if (lp.pressures.novaBaixaDetected) patternsIdentified.push('PRESSAO_NOVA_BAIXA');
    if (lp.strengthCandle.detected) patternsIdentified.push(lp.strengthCandle.kind);
    if (lp.deinstallTransfer.deinstallationDetected) patternsIdentified.push('DESINSTALACAO');
    if (lp.deinstallTransfer.transferDetected) patternsIdentified.push('TRANSFERENCIA');
    if (lp.firstRecord?.identified && lp.firstRecord.activeRecord) {
      patternsIdentified.push(`PRIMEIRO_REGISTO_${lp.firstRecord.activeRecord.direction}`);
      if (lp.firstRecord.decision !== 'AGUARDAR') {
        patternsIdentified.push(`PRIMEIRO_REGISTO_${lp.firstRecord.decision}`);
      }
    }
    if (analysis.commandCandle.operationModel !== 'NENHUM') {
      patternsIdentified.push(analysis.commandCandle.operationModel);
    }

    const patternType =
      paReport?.triggerGroup && paReport.triggerGroup !== 'NENHUM'
        ? `${paReport.triggerGroup}: ${paReport.patternIdentified}`
        : analysis.strategyUsed || analysis.priceAction.candleReading.name || 'GERAL';
    const zoneType =
      paReport?.analyzedZoneDetail?.kind ||
      analysis.priceAction.premiumDiscountZone ||
      'GERAL';

    const activeB = lp.buyerDefenses.filter((d) => !d.expired).length;
    const activeS = lp.sellerDefenses.filter((d) => !d.expired).length;
    const lotsDefensesSummary = `${lp.activeLots.length} lotes (${lp.microlots.length} micro) · Def. C:${activeB} / V:${activeS}`;

    const confluencesList =
      analysis.direction === 'CALL'
        ? lp.confluencesBull
        : analysis.direction === 'PUT'
        ? lp.confluencesBear
        : [...lp.confluencesBull.slice(0, 1), ...lp.confluencesBear.slice(0, 1), ...lp.conflicts.slice(0, 1)];
    const confluencesSummary = confluencesList.slice(0, 3).join(' | ');

    return { patternsIdentified, patternType, zoneType, lotsDefensesSummary, confluencesSummary };
  }

  async runBacktest(params?: {
    asset?: string;
    timeframeSeconds?: number;
    durationMinutes?: number;
    strategyFilter?: StrategyId;
    candles?: Candle[];
  }): Promise<BacktestReport> {
    const asset = params?.asset || this.config.activeChartAsset;
    const timeframeSeconds = params?.timeframeSeconds || this.config.timeframeSeconds;
    const durationMinutes = params?.durationMinutes || this.config.durationMinutes;
    const strategyFilter: StrategyId = 'AUTO';

    let candles = params?.candles;
    const cacheKey = `${asset}:${timeframeSeconds}`;
    if (!candles || candles.length === 0) {
      try {
        const fetched = await this.client.getCandles(asset, timeframeSeconds, 1000);
        candles = this.mergeCandleHistory(
          this.binaryCandleHistoryCache.get(cacheKey) ?? this.chartCandles[asset] ?? [],
          fetched,
          2000,
        );
        this.binaryCandleHistoryCache.set(cacheKey, candles);
        if (candles.length > 0 && timeframeSeconds === this.config.timeframeSeconds) {
          this.chartCandles[asset] = candles;
        }
      } catch {
        candles = this.binaryCandleHistoryCache.get(cacheKey) ?? this.chartCandles[asset] ?? [];
      }
    }

    if (!candles || candles.length < 60) {
      throw new Error(
        `Histórico insuficiente de velas reais em ${asset} para backtest (${candles?.length ?? 0}/60 mín.).`,
      );
    }

    const assetMeta = this.client.getCachedAssets().find((a) => a.name === asset);
    const report = runCandleBacktest({
      asset,
      candles,
      timeframeSeconds,
      durationMinutes,
      minConfidence: this.config.minConfidence,
      payoutPercent: assetMeta?.payoutPercent ?? 85,
      stakeAmount: this.config.stakeAmount,
      strategyFilter,
      commandCandleThresholds: this.config.commandCandleThresholds,
    });

    this.lastBacktestReport = report;
    try {
      saveBacktestReport(this.userKey, report);
    } catch (err) {
      this.logEvent(
        'warn',
        'analysis',
        `Backtest executado, mas houve aviso ao gravar em SQLite: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    this.logEvent(
      'info',
      'analysis',
      `Backtest concluído em ${asset} (${report.candlesTotal} velas): ${report.totalTrades} ops · Win Rate Geral ${report.overallWinRatePercent}% · OOS ${report.outOfSampleMetrics.winRatePercent}% (${report.outOfSampleMetrics.trades} ops).`,
    );
    this.emitStateUpdate();
    return report;
  }

  computeBotDiagnostics(assets = this.client.getCachedAssets()): BotDiagnostics {
    const openMarkets = assets.filter((a) => a.isOpen || a.cfdSupported);
    const turboOpenCount = assets.filter((a) => a.turboOpen === true).length;
    const binaryOpenCount = assets.filter((a) => a.binaryOpen === true).length;
    const digitalOpenCount = assets.filter((a) => a.digitalOpen === true).length;
    const forexCfdOpenCount = assets.filter((a) => a.cfdSupported === true).length;
    const otcOpenCount = assets.filter((a) => (a.otc || a.category === 'OTC') && a.isOpen).length;
    const tradableAssetsCount = assets.filter(
      (a) => a.isOpen && a.availabilityStatus === 'AVAILABLE',
    ).length;

    const analysesList = Object.values(this.latestAnalysis);
    const opportunitiesFoundCount = analysesList.filter(
      (a) => a.direction !== 'AGUARDAR' || a.confidenceScore >= 65,
    ).length;

    const pairDiagnostics = Array.from(this.pairDiagnosticsMap.values()).sort(
      (a, b) =>
        Number(b.signalConfirmed) - Number(a.signalConfirmed) ||
        b.qualityScore - a.qualityScore ||
        b.lastAnalyzedAt - a.lastAnalyzedAt,
    );

    const activeRefAsset =
      this.autoSelectedAsset || this.currentlyAnalyzingAsset || this.config.activeChartAsset;
    const activeModules =
      this.latestInternalModulesUsed.length > 0
        ? this.latestInternalModulesUsed
        : (this.latestAnalysis[activeRefAsset]?.internalModulesUsed ?? []);

    return {
      updatedAt: Date.now(),
      connectionStatus: this.client.getConnectionStatus(),
      brokerLabel: this.client.brokerLabel,
      assetSelectionMode: this.config.assetSelectionMode ?? 'AUTO',
      activeSelectedAsset: this.currentlyAnalyzingAsset || this.autoSelectedAsset || this.config.activeChartAsset || null,
      activeStrategy: 'AUTO',
      engineLabel: 'A Lógica do Preço',
      internalModulesUsed: activeModules,
      autoSelectedAsset: this.autoSelectedAsset,
      autoSelectedStrategy: this.autoSelectedStrategy,
      autoSelectedStrategyName: 'A Lógica do Preço',
      autoSelectedDirection: this.autoSelectedDirection,
      autoSelectedModality: this.autoSelectedModality,
      autoSelectedDurationMinutes: this.autoSelectedDurationMinutes ?? this.config.durationMinutes,
      marketsDetectedTotal: assets.length,
      marketsOpenTotal: openMarkets.length,
      turboOpenCount,
      binaryOpenCount,
      digitalOpenCount,
      forexCfdOpenCount,
      otcOpenCount,
      tradableAssetsCount,
      pairsAnalyzedCount: analysesList.length,
      opportunitiesAnalyzedCount: this.opportunitiesAnalyzedCount,
      opportunitiesFoundCount,
      signalsConfirmedCount: this.lifecycleCounters.signalsConfirmed,
      signalsRejectedCount: this.lifecycleCounters.signalsRejected,
      ordersSentCount: this.lifecycleCounters.ordersSent,
      ordersAcceptedCount: this.lifecycleCounters.ordersAccepted,
      ordersRejectedCount: this.lifecycleCounters.ordersRejected,
      consecutiveExecutionFailures: this.consecutiveExecutionFailures,
      internalValidationStatus: this.internalValidationStatus,
      executionStatusLabel: this.lastExecutionStatusLabel,
      mhiStatus:
        this.latestMhiStatus ??
        this.latestAnalysis[activeRefAsset]?.mhi ??
        null,
      pairDiagnostics,
      recentLifecycle: this.recentLifecycle,
    };
  }

  getSnapshot(): SessionSnapshot {
    const userInfo = this.client.getUserInfo();
    const cachedAssets = this.client.getCachedAssets();
    const selectedMarket = this.executionManager.getSelectedMarket();
    const counts = this.getOpenOperationsCounts();
    const executionStateSnapshot = this.executionManager.getSnapshot({
      openTradesCount: counts.openTradesCount,
      openForexPositionsCount: counts.openForexPositionsCount,
      brokerConnectionStatus: this.client.getConnectionStatus(),
    });
    const syncedConfig: BotConfig = {
      ...this.config,
      selectedMarket,
      tradingMode: selectedMarket,
    };
    const binaryLegacy = this.executionManager.getLegacyBotStatusForMarket('BINARY');
    const forexLegacy = this.executionManager.getLegacyBotStatusForMarket('FOREX');

    return {
      authenticated: true,
      broker: this.client.brokerId,
      userEmail: this.userEmail || userInfo.email,
      userName: this.userName || userInfo.name,
      connectionStatus: this.client.getConnectionStatus(),
      connectionError: null,
      accountMode: this.client.getAccountMode(),
      balances: this.client.getBalancesList(),
      activeBalance: this.client.getActiveBalance(),
      realAccountConfirmed: this.realAccountConfirmed,
      demoValidated: this.demoValidated,
      botStatus: binaryLegacy,
      botStopReason:
        executionStateSnapshot.lastError ?? this.botStopReason,
      forexBotStatus: forexLegacy,
      forexStopReason:
        executionStateSnapshot.lastError ?? this.forexStopReason,
      currentlyAnalyzingAsset: this.currentlyAnalyzingAsset,
      forexCurrentlyAnalyzingAsset: this.forexCurrentlyAnalyzingAsset,
      selectedMarket,
      executionStateSnapshot,
      stateVersion: executionStateSnapshot.stateVersion,
      config: syncedConfig,
      riskStats: this.computeRiskStats(),
      forexRiskStats: this.computeForexRiskStats(),
      availableAssets: cachedAssets,
      latestAnalysis: this.latestAnalysis,
      latestForexAnalysis: this.latestForexAnalysis,
      chartCandles: {
        [this.config.activeChartAsset]: (this.chartCandles[this.config.activeChartAsset] || []).slice(-120),
        ...(this.config.forexConfig?.activeForexAsset
          ? { [this.config.forexConfig.activeForexAsset]: (this.forexCandles[this.config.forexConfig.activeForexAsset] || []).slice(-120) }
          : {}),
      },
      trades: listTrades(this.userKey, 100),
      forexPositions: listForexPositions(this.userKey, 80),
      blockedOperations: listBlockedOperations(this.userKey, 80),
      analysisHistory: listAnalysisHistory(this.userKey, 80),
      events: listEventLogs(this.userKey, 80),
      patternStats: getPatternPerformanceStats(this.userKey),
      priceActionLearningStats: getPriceActionLearningStats(this.userKey),
      diagnostics: this.computeBotDiagnostics(cachedAssets),
      operationalMemory: listOperationalMemory(this.userKey, 60),
      strategyMetrics: getStrategyPerformanceMetrics(this.userKey),
      catalogEntries: listCatalogEntries(this.userKey, { limit: 80 }),
      catalogSummary: getCatalogSummary(this.userKey),
      mhiStats: getMhiStats(this.userKey),
      mhiSnapshot: this.latestMhiStatus ?? null,
      lastBacktestReport: this.lastBacktestReport,
      pendingOpportunity: this.pendingOpportunity,
      internalEngineStatus: this.applyRuntimeEngineFlags(this.internalEngineStatus),
      appVersion: this.appVersion,
      syncStatus: (() => {
        const s = this.reconciliation.getStatus();
        return s;
      })(),
      ...(() => {
        const s = this.reconciliation.getStatus();
        return {
          syncSeq: s.seq,
          syncSessionId: s.sessionId,
          syncEventId: s.eventId,
          syncSource: s.source,
          syncUpdatedAt: s.updatedAt,
        };
      })(),
      serverTimestamp: this.client.getServerTimestampSec(),
      serverTimestampMs: this.client.getServerTimestampMs
        ? this.client.getServerTimestampMs()
        : this.client.getServerTimestampSec() * 1000,
    };
  }

  getCatalogData(filters?: {
    strategyId?: string;
    asset?: string;
    marketCategory?: MarketCategory;
    timeframeSeconds?: number;
    category?: CatalogCategory;
    limit?: number;
  }): { entries: CatalogEntry[]; summary: CatalogStrategySummary[] } {
    return {
      entries: listCatalogEntries(this.userKey, filters),
      summary: getCatalogSummary(this.userKey, {
        marketCategory: filters?.marketCategory,
        timeframeSeconds: filters?.timeframeSeconds,
      }),
    };
  }

  async executeAutoFlowCycleForTest(): Promise<void> {
    const ctx = this.executionManager.getCurrentRunContext();
    if (ctx) {
      await this.runAnalysisCycle(ctx);
    }
  }

  private emitStateUpdate(): void {
    this.executionManager.bumpVersion();
    this.emit('stateUpdate', this.getSnapshot());
  }

  destroy(): void {
    this.clearPendingOpportunity();
    this.stopLoop();
    this.stopForexLoop();
    if (this.settlementTimer) {
      clearInterval(this.settlementTimer);
      this.settlementTimer = null;
    }
    if (this.forexPositionsTimer) {
      clearInterval(this.forexPositionsTimer);
      this.forexPositionsTimer = null;
    }
    if (this.assetRefreshTimer) {
      clearInterval(this.assetRefreshTimer);
      this.assetRefreshTimer = null;
    }
    this.client.disconnect();
    this.removeAllListeners();
  }
}

export class BotManager {
  private runtimes = new Map<string, UserBotRuntime>();

  getRuntime(rawToken: string): UserBotRuntime | undefined {
    return this.runtimes.get(rawToken);
  }

  hasActiveEngineForUser(
    userKey: string,
    engine?: MarketType,
    excludeToken?: string,
  ): boolean {
    for (const runtime of this.runtimes.values()) {
      if (excludeToken && runtime.rawToken === excludeToken) continue;
      if (runtime.userKey !== userKey) continue;
      if (runtime.isEngineRunning(engine)) return true;
    }
    return false;
  }

  registerRuntime(runtime: UserBotRuntime): void {
    const existing = this.runtimes.get(runtime.rawToken);
    if (existing) {
      existing.destroy();
    }
    this.runtimes.set(runtime.rawToken, runtime);
  }

  removeRuntime(rawToken: string): void {
    const existing = this.runtimes.get(rawToken);
    if (existing) {
      existing.destroy();
      this.runtimes.delete(rawToken);
    }
  }
}
