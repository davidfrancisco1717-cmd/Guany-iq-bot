import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { getMotorForMarket, normalizeMarketType } from '../../shared/market.ts';
import { isPrimaryStrategyId, resolvePrimaryStrategyId } from '../../shared/types.ts';
import type {
  AccountMode,
  AiDashboardSnapshot,
  AiEnvironment,
  AiEvaluationResult,
  AiPatternStatus,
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
  LiveSignalCard,
  MarketCategory,
  MarketModality,
  MarketType,
  MhiSnapshot,
  PairDiagnosticEntry,
  PendingEntryOpportunity,
  RejectionCategory,
  RiskStats,
  ScannerAssetRecord,
  ScannerTelemetrySnapshot,
  SessionSnapshot,
  SignalCardState,
  StrategyId,
  StrengthWeaknessReversalSnapshot,
  SyncStatus,
  TradeConfigSnapshot,
  TradeDirection,
  TradeExecutionState,
  TradeRecord,
  TradeSignalAnalysis,
  TradingEngineMode,
  TimedEntrySignal,
} from '../../shared/types.ts';
import {
  DEFAULT_FOREX_CONFIG,
  countTrades,
  getAssetPerformanceMetrics,
  getBotConfig,
  getCatalogSummary,
  getCumulativeTradeStats,
  getLatestBacktestReport,
  getMarketSeparatedStats,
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
  linkTradeToMarketSeparatedKnowledge,
  listActiveTrades,
  listAnalysisHistory,
  listBlockedOperations,
  listCatalogEntries,
  listEventLogs,
  listForexPositions,
  listOperationalMemory,
  listSupportResistanceCooldownZoneKeys,
  listTrades,
  listTradingKnowledgeEntries,
  markMhiTradeExecution,
  normalizeAllowedMarketFilter,
  normalizeStoredGaleConfig,
  recordMarketSeparatedObservation,
  recordMhiOpportunity,
  recordSupportResistanceFourthTouchObservation,
  recordSupportResistanceScenario,
  recordSupportResistanceTradeLink,
  saveBacktestReport,
  saveBotConfig,
  saveTradingKnowledgeEntry,
  settleMarketSeparatedObservation,
  updateAnalysisOutcomeByTradeId,
  updateForexPosition,
  updateMhiOutcomeByTradeId,
  updateOperationalMemoryByTradeId,
  updateSupportResistanceOutcomeByTradeId,
  upsertCatalogEntries,
  upsertSupportResistanceZone,
  updateSessionFlags,
  updateTradeExecution,
  updateTradeResult,
} from '../db/database.ts';
import type {
  AssetAvailabilityCheck,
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
import { globalGuanyAiEngine } from './GuanyAiEngine.ts';
import { markAiObservationDecisionRejected } from '../db/aiDatabase.ts';
import {
  calculateGaleSchedule,
  computeUnifiedSessionMetrics,
  deduplicateTradesByBrokerId,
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
import { CandleEntrySynchronizer } from './CandleEntrySynchronizer.ts';
import { calculateBirthPriceZone, getStrategyOpportunityType } from './EntryZoneCalculator.ts';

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
  private entryTimingTimer: NodeJS.Timeout | null = null;
  private entryTimingEvalBusy = false;
  private entryTimingEvalPromise: Promise<void> | null = null;
  private readonly entrySynchronizer = new CandleEntrySynchronizer();
  private lastSyncDispatchOutcomes = new Map<
    string,
    'EXECUTED' | 'PRE_ORDER_BLOCKED' | 'BROKER_REJECTED' | 'RISK_SKIPPED' | 'STOP'
  >();
  private latestTickPrices = new Map<string, number>();
  private latestTickTimestamps = new Map<string, number>();
  private lastCandleFetchWallMs = new Map<string, number>();
  private lastBalanceRefreshWallMs = 0;
  private preWarmedAvailability = new Map<
    string,
    {
      asset: string;
      durationMinutes: number;
      amount: number;
      checkedAtMs: number;
      result: AssetAvailabilityCheck;
    }
  >();
  private preWarmedSignals = new Set<string>();
  private srHtfCandleCache = new Map<string, { candles: Candle[]; fetchedAtMs: number }>();
  private lastSrZonePersistAt = new Map<string, number>();
  private lastContextObsCandleByAsset = new Map<string, number>();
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
  private pendingAiEvalByAsset = new Map<
    string,
    {
      evaluation: AiEvaluationResult;
      strategies: ConcreteStrategyId[];
      marketContext: string;
      candleTime: number;
      imaginedScenarioIds: string[];
      entryConditions: string[];
      invalidationConditions: string[];
      entryPrice?: number;
    }
  >();
  private lastOpenTradeTrackAt = new Map<string, number>();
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
  private settlementQueueByTrade: Map<string, Promise<void>> = new Map();
  private lifecycleCounters = {
    signalsConfirmed: 0,
    signalsRejected: 0,
    ordersSent: 0,
    ordersAccepted: 0,
    ordersRejected: 0,
  };
  private lastAssetCatalogUpdatedAt: number | null = Date.now();
  private lastScanCycleFinishedAt: number | null = null;
  private lastScanDurationMs: number | null = null;
  private currentlyAnalyzingBatch: string[] = [];
  private scannerRecords = new Map<string, ScannerAssetRecord>();
  private stateEmitTimer: NodeJS.Timeout | null = null;
  private lastStateEmitAtMs = 0;
  private static readonly STATE_EMIT_MIN_INTERVAL_MS = 350;
  private static readonly SNAPSHOT_SLOW_CACHE_TTL_MS = 2_500;
  private snapshotSlowCache: {
    cachedAtMs: number;
    accountMode: AccountMode;
    totalTradesCount: number;
    forexPositions: ReturnType<typeof listForexPositions>;
    blockedOperations: ReturnType<typeof listBlockedOperations>;
    analysisHistory: ReturnType<typeof listAnalysisHistory>;
    events: ReturnType<typeof listEventLogs>;
    patternStats: ReturnType<typeof getPatternPerformanceStats>;
    priceActionLearningStats: ReturnType<typeof getPriceActionLearningStats>;
    operationalMemory: ReturnType<typeof listOperationalMemory>;
    strategyMetrics: ReturnType<typeof getStrategyPerformanceMetrics>;
    catalogEntries: ReturnType<typeof listCatalogEntries>;
    catalogSummary: ReturnType<typeof getCatalogSummary>;
    mhiStats: ReturnType<typeof getMhiStats>;
    tradingKnowledge: ReturnType<typeof listTradingKnowledgeEntries>;
    marketSeparatedStats: ReturnType<typeof getMarketSeparatedStats>;
  } | null = null;

  getLastBalanceRefreshWallMs(): number {
    return this.lastBalanceRefreshWallMs;
  }

  invalidateSnapshotCache(): void {
    this.snapshotSlowCache = null;
  }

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
      onStateChanged: () => this.emitStateUpdate('IMMEDIATE'),
    });
    this.reconciliation = new ReconciliationService({
      userKey: this.userKey,
      client: this.client,
      getConnectedAtMs: () => this.connectedAtMs,
      onOrderSettled: (settlement, fromReconciliation) =>
        this.handleOrderSettlement(settlement, fromReconciliation),
      onOptionPositionUpdated: (pos) => this.handleBrokerOptionPositionUpdate(pos),
      onLogEvent: (level, category, message) => this.logEvent(level, category, message),
      onEmitState: () => this.emitStateUpdate('THROTTLED'),
    });

    this.reconciliation.updateAssetCounts(this.client.getCachedAssets());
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

  private setCandleAlignedAssetCooldown(asset: string, configuredCooldownSec: number, timeframeSeconds: number): void {
    const tf = Math.max(60, Math.round(timeframeSeconds || 60));
    const srvNow = this.client.getServerTimestampSec();
    const candleEndSec = (Math.floor(srvNow / tf) + 1) * tf;
    if (configuredCooldownSec <= tf) {
      const remSec = Math.max(1, candleEndSec - srvNow);
      this.assetCooldownUntil.set(asset, {
        wallUntilMs: Date.now() + remSec * 1000,
        serverUntilSec: candleEndSec,
      });
      return;
    }
    this.setAssetCooldown(asset, configuredCooldownSec, tf);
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
    const recentModeTrades = listTrades(this.userKey, 300).filter((t) => t.accountMode === mode);
    const activeModeTrades = listActiveTrades(this.userKey, mode);
    const tradeMap = new Map<string, TradeRecord>();
    for (const t of [...activeModeTrades, ...recentModeTrades]) tradeMap.set(t.id, t);
    const modeTrades = Array.from(tradeMap.values());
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
      consecutiveLossStreakCursorMs: this.consecutiveLossStreakCursorMs,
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
    this.internalValidationStatus = `${nextStatus.validationState} (${nextStatus.decision}) · ${nextStatus.regime} · Fluxo ${nextStatus.flow}${swrTag}`;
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
      !base.manipulationDetected &&
      base.decision !== 'HOLD' &&
      base.validationState === 'APROVADA' &&
      Boolean(base.authorizedSignalId);

    const autoEntryStatus: InternalEngineStatus['autoEntryStatus'] = isExecuting
      ? 'ENTRADA EXECUTADA'
      : base.scoreEvaluation?.status === 'DADOS_DESATUALIZADOS' ||
          base.manipulationDetected ||
          base.autoEntryStatus === 'ENTRADA BLOQUEADA' ||
          (!syncGate.ok && base.decision !== 'HOLD') ||
          (!entryAuthorized && base.decision !== 'HOLD' && isRunning)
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
    if (analysis.autoEntryStatus === 'ENTRADA BLOQUEADA') {
      return null;
    }
    if (!analysis.dataFresh) return null;
    const closedCandleTime = analysis.closedCandleTime ?? analysis.antiLossFlow?.lastClosedCandleTime ?? 0;
    if (!closedCandleTime) return null;

    // Invalidate older unused AUTHORIZED tokens for the same market/asset,
    // EXCEPT tokens actively queued inside CandleEntrySynchronizer.
    for (const tok of this.authorizedSignals.values()) {
      if (
        tok.status === 'AUTHORIZED' &&
        tok.market === market &&
        tok.asset === analysis.asset &&
        !this.entrySynchronizer.hasActiveSignal(tok.signalId)
      ) {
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

  private releaseTokenExecutionKey(
    asset: string,
    closedCandleTime: number | null | undefined,
    durationMinutes: number,
  ): void {
    globalCentralMultiStrategyManager.releaseExecutionKey({
      userKey: this.userKey,
      accountMode: this.client.getAccountMode(),
      asset,
      closedCandleTime: closedCandleTime ?? 0,
      durationMinutes,
    });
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
    const openTradesCount = listActiveTrades(this.userKey, mode).length;
    const openForexPositionsCount = listForexPositions(this.userKey, 80).filter(
      (p) => p.accountMode === mode && p.status === 'OPEN',
    ).length;
    return { openTradesCount, openForexPositionsCount };
  }

  private buildTradeConfigSnapshot(
    galeLevelApplied: number,
    timeframeSeconds: number,
    durationMinutes: number,
    stakeApplied: number,
  ): TradeConfigSnapshot {
    const gale = this.config.galeConfig ?? { enabled: false, maxLevels: 2, multiplier: 2 };
    return {
      broker: this.client.brokerId,
      accountMode: this.client.getAccountMode(),
      market: this.executionManager.getSelectedMarket(),
      assetSelectionMode: this.config.assetSelectionMode ?? 'AUTO',
      selectedAssets: [...(this.config.selectedAssets ?? [])],
      allowedMarketCategories: this.config.allowedMarketCategories ?? 'BOTH',
      preferredStrategy: this.config.preferredStrategy ?? 'AUTO',
      enabledStrategies: [...(this.config.enabledStrategies ?? [])],
      stakeAmount: this.config.stakeAmount,
      stakeApplied,
      timeframeSeconds,
      durationMinutes,
      dailyProfitTarget: this.config.dailyProfitTarget,
      dailyLossLimit: this.config.dailyLossLimit,
      maxConcurrentTrades: this.config.maxConcurrentTrades,
      maxDailyTrades: this.config.maxDailyTrades,
      maxConsecutiveLosses: this.config.maxConsecutiveLosses,
      maxExposureAmount: this.config.maxExposureAmount ?? 0,
      galeEnabled: Boolean(gale.enabled),
      galeMaxLevels: gale.maxLevels,
      galeMultiplier: gale.multiplier,
      galeLevelApplied: gale.enabled ? galeLevelApplied : 0,
      capturedAt: Date.now(),
    };
  }

  private validateBotConfigStrict(config: BotConfig, market: MarketType): { ok: true } | { ok: false; reason: string } {
    if (market === 'FOREX') {
      const caps = this.client.getCapabilities?.();
      if (
        (caps && !caps.supportsForexCfd) ||
        this.client.brokerId === 'QUOTEX' ||
        this.client.brokerId === 'POCKET_OPTION' ||
        this.client.brokerId === 'DERIV'
      ) {
        return {
          ok: false,
          reason: `A corretora ${this.client.brokerLabel} não suporta Forex CFD (apenas Opções Binárias).`,
        };
      }
      const fx = config.forexConfig ?? DEFAULT_FOREX_CONFIG;
      if (![60, 300, 900, 3600].includes(Number(fx.timeframeSeconds))) {
        return { ok: false, reason: 'Timeframe Forex inválido. Selecione M1, M5, M15 ou H1.' };
      }
      if (fx.volumeMode === 'FIXED' && (!Number.isFinite(Number(fx.fixedVolumeAmount)) || Number(fx.fixedVolumeAmount) < 1)) {
        return { ok: false, reason: 'Volume fixo Forex inválido. Informe um valor igual ou superior a 1.' };
      }
      if (!Number.isFinite(Number(fx.riskPercentPerTrade)) || Number(fx.riskPercentPerTrade) < 0.25 || Number(fx.riskPercentPerTrade) > 10) {
        return { ok: false, reason: 'Percentagem de risco Forex inválida (0.25% a 10%).' };
      }
      if (!Number.isFinite(Number(fx.dailyLossLimit)) || Number(fx.dailyLossLimit) < 1) {
        return { ok: false, reason: 'Stop Loss diário Forex inválido (mínimo 1).' };
      }
      if (!Number.isFinite(Number(fx.dailyProfitTarget)) || Number(fx.dailyProfitTarget) < 1) {
        return { ok: false, reason: 'Meta diária Forex inválida (mínimo 1).' };
      }
      if (!Number.isFinite(Number(fx.maxDailyTrades)) || Number(fx.maxDailyTrades) < 1) {
        return { ok: false, reason: 'Máximo de operações diárias Forex inválido (mínimo 1).' };
      }
      if (!Array.isArray(fx.selectedForexAssets) || fx.selectedForexAssets.length === 0) {
        return { ok: false, reason: 'Nenhum ativo Forex selecionado.' };
      }
      return { ok: true };
    }

    if (!Number.isFinite(Number(config.stakeAmount)) || Number(config.stakeAmount) < 1) {
      return { ok: false, reason: 'Valor de entrada inválido. Configure um valor igual ou superior a 1.' };
    }
    if (![60, 300, 900, 1800, 3600, 14400].includes(Number(config.timeframeSeconds))) {
      return { ok: false, reason: 'Timeframe inválido. Escolha M1, M5, M15, M30, H1 ou H4.' };
    }
    if (![1, 2, 5, 15, 30, 60].includes(Number(config.durationMinutes))) {
      return { ok: false, reason: 'Tempo de expiração inválido. Escolha 1m, 2m, 5m, 15m, 30m ou 60m.' };
    }
    if (
      (config.assetSelectionMode ?? 'AUTO') === 'MANUAL' &&
      (!Array.isArray(config.selectedAssets) || config.selectedAssets.filter((a) => typeof a === 'string' && a.trim().length > 0).length === 0)
    ) {
      return { ok: false, reason: 'Modo MANUAL selecionado sem ativos escolhidos. Selecione pelo menos um ativo.' };
    }
    if (!Number.isFinite(Number(config.dailyProfitTarget)) || Number(config.dailyProfitTarget) < 1) {
      return { ok: false, reason: 'Meta de lucro inválida. Configure um valor igual ou superior a 1.' };
    }
    if (!Number.isFinite(Number(config.dailyLossLimit)) || Number(config.dailyLossLimit) < 1) {
      return { ok: false, reason: 'Stop Loss inválido. Configure um valor igual ou superior a 1.' };
    }
    if (
      !Number.isInteger(Number(config.maxConcurrentTrades)) ||
      Number(config.maxConcurrentTrades) < 1 ||
      Number(config.maxConcurrentTrades) > 10
    ) {
      return { ok: false, reason: 'Limite de operações simultâneas inválido (1 a 10).' };
    }
    if (!Number.isFinite(Number(config.maxDailyTrades)) || Number(config.maxDailyTrades) < 1) {
      return { ok: false, reason: 'Limite máximo de operações diárias inválido (mínimo 1).' };
    }
    if (!Number.isFinite(Number(config.maxConsecutiveLosses)) || Number(config.maxConsecutiveLosses) < 1) {
      return { ok: false, reason: 'Limite de perdas consecutivas inválido (mínimo 1).' };
    }
    if (
      config.minPayoutPercent !== undefined &&
      (!Number.isFinite(Number(config.minPayoutPercent)) || Number(config.minPayoutPercent) < 50 || Number(config.minPayoutPercent) > 99)
    ) {
      return { ok: false, reason: 'Payout mínimo inválido (50% a 99%).' };
    }
    if (config.galeConfig?.enabled) {
      const levels = Number(config.galeConfig.maxLevels);
      const mult = Number(config.galeConfig.multiplier);
      if (!Number.isInteger(levels) || levels < 1 || levels > 5) {
        return { ok: false, reason: 'Níveis de Gale inválidos (1 a 5).' };
      }
      if (!Number.isFinite(mult) || mult < 1.1 || mult > 5) {
        return { ok: false, reason: 'Multiplicador de Gale inválido (1.1x a 5.0x).' };
      }
    }
    if (Array.isArray(config.enabledStrategies) && config.enabledStrategies.length === 0) {
      return { ok: false, reason: 'Nenhuma estratégia ativa. Ative pelo menos uma estratégia antes de iniciar.' };
    }
    return { ok: true };
  }

  isEngineRunning(engine?: MarketType): boolean {
    const isRunningState = this.executionManager.isRunning(engine);
    if (!isRunningState) return false;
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
      const nowTickWall = Date.now();
      if (Number.isFinite(candle.close) && candle.close > 0) {
        this.latestTickPrices.set(asset, candle.close);
        this.latestTickTimestamps.set(asset, nowTickWall);
        const nowTick = nowTickWall;
        const prevTrackAt = this.lastOpenTradeTrackAt.get(asset) ?? 0;
        if (nowTick - prevTrackAt >= 2000) {
          this.lastOpenTradeTrackAt.set(asset, nowTick);
          try {
            const openAssetTrades = listTrades(this.userKey, 15).filter(
              (t) => t.status === 'OPEN' && t.asset === asset,
            );
            for (const ot of openAssetTrades) {
              globalGuanyAiEngine.trackOpenTradeProgress({
                userKey: this.userKey,
                tradeId: ot.id,
                currentPrice: candle.close,
                entryPrice: ot.targetCandleOpenPrice ?? undefined,
                nowMs: nowTick,
              });
            }
          } catch {
            // Non-fatal live trade progress monitor
          }
        }
      }
      if (size === this.config.timeframeSeconds) {
        const cacheKey = `${asset}:${size}`;
        const list = this.binaryCandleHistoryCache.get(cacheKey) ?? this.chartCandles[asset] ?? [];
        let openedNewCandle = false;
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
            openedNewCandle = true;
            if (list.length > 1200) list.shift();
          }
          this.chartCandles[asset] = list;
          this.binaryCandleHistoryCache.set(cacheKey, list);
          this.lastCandleFetchWallMs.set(cacheKey, nowTickWall);

          if (this.entrySynchronizer.hasActiveForAsset(asset)) {
            void this.evaluateEntryTimingSynchronizer();
          }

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
        if (this.entrySynchronizer.hasActiveForAsset(asset)) {
          void this.evaluateEntryTimingSynchronizer();
        }
        if (openedNewCandle && this.executionManager.isRunning('BINARY') && !this.cycleBusy) {
          void this.runAnalysisCycle();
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
    // Adaptive real-time reconciliation: 2s when open/pending/pending-result trades exist, 15s background when idle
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
        void this.reconcileAndSettleTrades(false, false, true);
      } else if (now - this.lastIdleReconcileAt >= 15_000) {
        this.lastIdleReconcileAt = now;
        void this.reconcileAndSettleTrades(false, true, true);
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

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
    let timer: NodeJS.Timeout | null = null;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`Timeout (${timeoutMs}ms): ${label}`)), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async refreshAndTrackAssets(force = true): Promise<AssetMarketInfo[]> {
    try {
      const assets = await this.withTimeout(
        this.client.refreshInitializationData(force),
        8_000,
        'catálogo de ativos da corretora',
      );
      this.detectAndLogAssetChanges(assets);
      return assets;
    } catch (err) {
      const cached = this.client.getCachedAssets();
      this.logEventThrottled(
        'asset-refresh-timeout',
        30_000,
        'warn',
        'broker',
        `Atualização do catálogo atrasou (${err instanceof Error ? err.message : String(err)}). A usar ${cached.length} ativos em cache.`,
      );
      return cached;
    }
  }

  private detectAndLogAssetChanges(assets: AssetMarketInfo[]): void {
    this.reconciliation.updateAssetCounts(assets);
    this.lastAssetCatalogUpdatedAt = Date.now();
    const currentNames = new Set(assets.map((a) => a.name));
    for (const existingKey of Array.from(this.scannerRecords.keys())) {
      if (!currentNames.has(existingKey)) {
        this.scannerRecords.delete(existingKey);
      }
    }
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
      broker: matching.broker ?? this.client.brokerId,
      brokerOrderId: nextOrderId,
      brokerPositionId: nextPositionId,
      modality: nextModality,
      status: 'OPEN',
      executionState: 'OPERACAO_EM_ANDAMENTO',
      entryPrice: pos.openPrice && pos.openPrice > 0 ? pos.openPrice : undefined,
      expectedExpiresAt: pos.expirationAtMs ?? matching.expectedExpiresAt ?? undefined,
      rawBrokerResponse: pos.rawBrokerResponse ?? undefined,
      reconciliationStatus: 'CONFIRMED',
      reconciliationNote: wasUnconfirmed
        ? `Posição reconciliada e confirmada em andamento na corretora (ID ${nextPositionId || nextOrderId}).`
        : 'Posição ativa confirmada pela corretora.',
      ...(wasUnconfirmed || matching.executionState !== 'OPERACAO_EM_ANDAMENTO'
        ? {
            syncEvent: {
              timestamp: Date.now(),
              source: 'RECONCILIATION' as const,
              fromStatus: matching.status,
              toStatus: 'OPEN' as const,
              executionState: 'OPERACAO_EM_ANDAMENTO' as const,
              brokerOrderId: nextOrderId,
              brokerPositionId: nextPositionId,
              note: wasUnconfirmed
                ? `Posição confirmada em andamento pela ${this.client.brokerLabel}.`
                : 'Estado atualizado para em andamento.',
            },
          }
        : {}),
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
    background = false,
  ): Promise<SyncStatus> {
    return this.reconciliation.reconcile({ forceBalanceRefresh, forceFullCheck, background });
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

  private async handleOrderSettlement(
    settlement: OrderSettlement,
    fromReconciliation = false,
  ): Promise<void> {
    const lockKey = String(
      settlement.orderId ||
        settlement.positionId ||
        settlement.linkedIds?.[0] ||
        'settlement',
    )
      .trim()
      .replace(/^#/, '') || 'settlement';

    const previous = this.settlementQueueByTrade.get(lockKey) ?? Promise.resolve();
    const nextTask = previous
      .catch(() => {})
      .then(() => this.applyOrderSettlementSerialized(settlement, fromReconciliation));
    this.settlementQueueByTrade.set(lockKey, nextTask);
    try {
      await nextTask;
    } finally {
      if (this.settlementQueueByTrade.get(lockKey) === nextTask) {
        this.settlementQueueByTrade.delete(lockKey);
      }
    }
  }

  private async applyOrderSettlementSerialized(
    settlement: OrderSettlement,
    fromReconciliation = false,
  ): Promise<void> {
    const activeTrades = listActiveTrades(this.userKey);
    const recentTrades = listTrades(this.userKey, 120);
    const tradeMap = new Map<string, TradeRecord>();
    for (const t of [...activeTrades, ...recentTrades]) tradeMap.set(t.id, t);
    const trades = Array.from(tradeMap.values());
    const matching = this.findMatchingTrade(trades, {
      orderId: settlement.orderId,
      positionId: settlement.positionId,
      linkedIds: settlement.linkedIds,
      asset: settlement.asset,
      direction: settlement.direction,
      amount: settlement.amount,
    });
    if (!matching) return;

    // Validate financial integrity BEFORE updating DB or evaluating risk limits (reject sentinel/micro-unit leaks like -9999981.40)
    const invalidProfit =
      !Number.isFinite(settlement.profit) ||
      Math.abs(settlement.profit) >= 9_000_000 ||
      Math.abs(settlement.profit) >= 500_000;
    const invalidStake =
      settlement.amount !== null &&
      settlement.amount !== undefined &&
      (!Number.isFinite(settlement.amount) ||
        settlement.amount <= 0 ||
        settlement.amount >= 500_000 ||
        (matching.amount > 0 && settlement.amount > matching.amount * 50));
    const invalidOutcomeCoherence =
      (settlement.status === 'WIN' && settlement.profit <= 0) ||
      (settlement.status === 'LOSS' && settlement.profit < -(matching.amount + 0.05)) ||
      (settlement.status === 'EQUAL' && Math.abs(settlement.profit) > 0.05);

    if (invalidProfit || invalidStake || invalidOutcomeCoherence) {
      this.logEvent(
        'warn',
        'risk',
        `[INTEGRIDADE] Liquidação ignorada para #${settlement.orderId || matching.brokerOrderId || matching.id.slice(0, 8)} (${matching.asset}): dados financeiros inválidos/inconsistentes (${settlement.status} ${settlement.profit}, stake ${settlement.amount ?? matching.amount}). A solicitar reconciliação oficial.`,
      );
      if (!fromReconciliation) {
        void this.reconcileAndSettleTrades(true, true);
      }
      return;
    }

    // Never allow a late stale non-reconciliation WS frame to overwrite an already FINALIZADA trade with different PnL
    if (
      !fromReconciliation &&
      matching.executionState === 'FINALIZADA' &&
      (matching.status === 'WIN' || matching.status === 'LOSS' || matching.status === 'EQUAL')
    ) {
      const sameOutcome =
        matching.status === settlement.status && Math.abs(matching.profit - settlement.profit) <= 0.02;
      if (!sameOutcome) {
        this.logEventThrottled(
          `dup-settlement-ignore:${matching.id}`,
          10_000,
          'warn',
          'trade',
          `Liquidação WS divergente ignorada em #${matching.brokerOrderId || matching.id.slice(0, 8)} já finalizada (${matching.status} ${matching.profit.toFixed(2)} vs ${settlement.status} ${settlement.profit.toFixed(2)}).`,
        );
      }
      return;
    }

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
      broker: matching.broker ?? this.client.brokerId,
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
      reconciliationStatus: 'CONFIRMED',
      reconciliationNote: wasUnknownOrPending
        ? 'Operação reconciliada e liquidada com resultado oficial da corretora.'
        : 'Liquidação oficial confirmada pela corretora.',
      syncEvent: {
        timestamp: Date.now(),
        source:
          this.client.brokerId === 'DERIV'
            ? 'DERIV_WS'
            : this.client.brokerId === 'QUOTEX' || this.client.brokerId === 'POCKET_OPTION'
              ? 'QUOTEX_WS'
              : 'IQ_OPTION_WS',
        fromStatus: matching.status,
        toStatus: settlement.status,
        executionState: 'FINALIZADA',
        brokerOrderId: nextOrderId,
        brokerPositionId: nextPositionId,
        note: `Liquidação confirmada pela ${this.client.brokerLabel}: ${settlement.status} (${settlement.profit >= 0 ? '+' : ''}${settlement.profit.toFixed(2)}).`,
      },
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
    try {
      updateSupportResistanceOutcomeByTradeId(matching.id, settlement.status, settlement.profit);
    } catch {
      // Non-fatal S&R learning update error
    }
    try {
      settleMarketSeparatedObservation(this.userKey, {
        tradeId: matching.id,
        marketCategory: matching.marketCategory ?? classifyMarketCategory(matching.asset),
        asset: matching.asset,
        timeframeSeconds: matching.timeframeSeconds ?? this.config.timeframeSeconds,
        strategyId: matching.strategyId ?? 'GERAL',
        outcome:
          settlement.status === 'WIN' || settlement.status === 'LOSS' || settlement.status === 'EQUAL'
            ? settlement.status
            : 'EQUAL',
        profit: settlement.profit,
      });
    } catch {
      // Non-fatal separated stats update error
    }
    if (settlement.status === 'WIN' || settlement.status === 'LOSS') {
      try {
        saveTradingKnowledgeEntry(this.userKey, {
          category: settlement.status === 'WIN' ? 'OPERACAO_VENCEDORA' : 'OPERACAO_PERDEDORA',
          strategyId: (matching.strategyId as ConcreteStrategyId) || 'GERAL',
          asset: matching.asset,
          timeframeSeconds: matching.timeframeSeconds ?? 60,
          context: `${matching.accountMode} · ${matching.direction}`,
          title: `${settlement.status} ${matching.asset} (${matching.strategyName || matching.strategyId || 'GERAL'})`,
          content: `Resultado real confirmado pela corretora: ${settlement.status} (${settlement.profit >= 0 ? '+' : ''}${settlement.profit.toFixed(2)}). Direção ${matching.direction}, score ${matching.confidenceScore}/100.`,
          direction: matching.direction,
          outcome: settlement.status,
          tradeId: matching.id,
          source: 'SYSTEM_CONFIRMED',
        });
      } catch {
        // Non-fatal persistence safeguard
      }
    }
    const resolvedStrat = (matching.strategyId as ConcreteStrategyId) || this.latestAnalysis[matching.asset]?.strategyUsed;
    if (resolvedStrat) {
      globalCentralMultiStrategyManager.recordTradeSettlement({
        strategyId: resolvedStrat,
        outcome: settlement.status === 'WIN' ? 'WIN' : settlement.status === 'LOSS' ? 'LOSS' : 'EQUAL',
        profit: settlement.profit,
        userKey: this.userKey,
        accountMode: matching.accountMode,
      });
    }
    try {
      const aiOutcome =
        settlement.status === 'WIN' ? 'WIN' : settlement.status === 'LOSS' ? 'LOSS' : 'EQUAL';
      globalGuanyAiEngine.learnFromSettledTrade({
        userKey: this.userKey,
        tradeId: matching.id,
        outcome: aiOutcome,
        profit: settlement.profit,
        settledAtMs: resolvedClosedAt,
      });
    } catch (aiErr) {
      this.logEventThrottled(
        `ai-learn-err:${matching.asset}`,
        60_000,
        'warn',
        'analysis',
        `Aviso ao atualizar aprendizagem GUANY AI: ${aiErr instanceof Error ? aiErr.message : String(aiErr)}`,
      );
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
    this.emitStateUpdate('IMMEDIATE');
    if (currentBal === null) {
      await this.syncPostSettlementBalance(matching.id);
    }
  }

  private evaluateRiskLimitsAfterSettlement(): void {
    const cap = this.evaluateCapitalState();
    const hooks = this.getStopOrPauseHooks();
    const openCounts = this.getOpenOperationsCounts();
    const openOpsTotal = openCounts.openTradesCount + openCounts.openForexPositionsCount;

    if (cap.financialDataInvalid) {
      const reason =
        cap.blockReason ||
        `ESTADO FINANCEIRO INDISPONÍVEL: ${cap.financialDataInvalidReason || 'dados financeiros inválidos'}`;
      this.triggerCriticalIntegrityLock(reason);
      return;
    }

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
          stopCause: 'TAKE_PROFIT',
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
        this.executionManager.pause(hooks, reason, 'CONSECUTIVE_LOSSES');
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
        stopCause: 'STOP_LOSS',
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
        stopCause: 'MAX_TRADES',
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

  getConfig(): BotConfig {
    return {
      ...this.config,
      galeConfig: {
        enabled: Boolean(this.config.galeConfig?.enabled),
        maxLevels: this.config.galeConfig?.maxLevels ?? 2,
        multiplier: this.config.galeConfig?.multiplier ?? 2,
      },
      commandCandleThresholds: { ...this.config.commandCandleThresholds },
      forexConfig: { ...(this.config.forexConfig ?? DEFAULT_FOREX_CONFIG) },
    };
  }

  isConfigLocked(): boolean {
    return this.executionManager.isConfigLocked();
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
    if (rawFx) {
      if (rawFx.timeframeSeconds !== undefined && ![60, 300, 900, 3600].includes(Number(rawFx.timeframeSeconds))) {
        throw new Error('Timeframe Forex inválido. Escolha M1 (60s), M5 (300s), M15 (900s) ou H1 (3600s).');
      }
      if (rawFx.fixedVolumeAmount !== undefined) {
        const vol = Number(rawFx.fixedVolumeAmount);
        if (!Number.isFinite(vol) || vol < 1) {
          throw new Error('Volume fixo Forex inválido. Informe um valor igual ou superior a 1.');
        }
      }
      if (rawFx.riskPercentPerTrade !== undefined) {
        const r = Number(rawFx.riskPercentPerTrade);
        if (!Number.isFinite(r) || r < 0.25 || r > 10) {
          throw new Error('Risco por operação Forex inválido (entre 0.25% e 10%).');
        }
      }
      if (rawFx.leverage !== undefined) {
        const lev = Number(rawFx.leverage);
        if (!Number.isFinite(lev) || lev < 1 || lev > 500) {
          throw new Error('Alavancagem Forex inválida (entre 1x e 500x).');
        }
      }
      if (rawFx.stopLossAtrMultiplier !== undefined) {
        const slAtr = Number(rawFx.stopLossAtrMultiplier);
        if (!Number.isFinite(slAtr) || slAtr < 0.8 || slAtr > 5) {
          throw new Error('Multiplicador Stop Loss por Amplitude inválido (entre 0.8 e 5.0).');
        }
      }
      if (rawFx.takeProfitRiskReward !== undefined) {
        const rr = Number(rawFx.takeProfitRiskReward);
        if (!Number.isFinite(rr) || rr < 1 || rr > 6) {
          throw new Error('Rácio Risk/Reward Forex inválido (entre 1.0 e 6.0).');
        }
      }
      if (rawFx.maxConcurrentPositions !== undefined) {
        const mc = Number(rawFx.maxConcurrentPositions);
        if (!Number.isInteger(mc) || mc < 1 || mc > 10) {
          throw new Error('Posições simultâneas Forex inválidas (inteiro entre 1 e 10).');
        }
      }
      if (rawFx.dailyLossLimit !== undefined) {
        const dl = Number(rawFx.dailyLossLimit);
        if (!Number.isFinite(dl) || dl < 1) {
          throw new Error('Stop Loss diário Forex inválido (igual ou superior a 1).');
        }
      }
      if (rawFx.dailyProfitTarget !== undefined) {
        const dp = Number(rawFx.dailyProfitTarget);
        if (!Number.isFinite(dp) || dp < 1) {
          throw new Error('Meta diária Forex inválida (igual ou superior a 1).');
        }
      }
      if (rawFx.maxDailyTrades !== undefined) {
        const mt = Number(rawFx.maxDailyTrades);
        if (!Number.isInteger(mt) || mt < 1 || mt > 200) {
          throw new Error('Limite diário de operações Forex inválido (inteiro entre 1 e 200).');
        }
      }
      if (rawFx.minConfidence !== undefined) {
        const conf = Number(rawFx.minConfidence);
        if (!Number.isFinite(conf) || conf < 55 || conf > 95) {
          throw new Error('Confiança mínima Forex inválida (entre 55% e 95%).');
        }
      }
    }
    const nextFx: ForexCfdConfig = {
      activeForexAsset:
        typeof rawFx?.activeForexAsset === 'string' && rawFx.activeForexAsset.trim()
          ? rawFx.activeForexAsset.trim()
          : baseFx.activeForexAsset,
      selectedForexAssets:
        Array.isArray(rawFx?.selectedForexAssets) && rawFx.selectedForexAssets.length > 0
          ? rawFx.selectedForexAssets
          : baseFx.selectedForexAssets,
      timeframeSeconds: Number(rawFx?.timeframeSeconds ?? baseFx.timeframeSeconds),
      volumeMode: rawFx?.volumeMode === 'FIXED' ? 'FIXED' : rawFx?.volumeMode === 'AUTO' ? 'AUTO' : baseFx.volumeMode,
      fixedVolumeAmount: Number(rawFx?.fixedVolumeAmount ?? baseFx.fixedVolumeAmount),
      riskPercentPerTrade: Number(rawFx?.riskPercentPerTrade ?? baseFx.riskPercentPerTrade),
      leverage: Math.round(Number(rawFx?.leverage ?? baseFx.leverage)),
      stopLossAtrMultiplier: Number(rawFx?.stopLossAtrMultiplier ?? baseFx.stopLossAtrMultiplier),
      takeProfitRiskReward: Number(rawFx?.takeProfitRiskReward ?? baseFx.takeProfitRiskReward),
      maxConcurrentPositions: Math.round(Number(rawFx?.maxConcurrentPositions ?? baseFx.maxConcurrentPositions)),
      dailyLossLimit: Number(rawFx?.dailyLossLimit ?? baseFx.dailyLossLimit),
      dailyProfitTarget: Number(rawFx?.dailyProfitTarget ?? baseFx.dailyProfitTarget),
      maxDailyTrades: Math.round(Number(rawFx?.maxDailyTrades ?? baseFx.maxDailyTrades)),
      minConfidence: Math.round(Number(rawFx?.minConfidence ?? baseFx.minConfidence)),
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

    const ALLOWED_FIXED_DURATIONS = [1, 2, 5, 15, 30, 60];
    let nextDurationMinutes = ALLOWED_FIXED_DURATIONS.includes(Number(this.config.durationMinutes))
      ? Number(this.config.durationMinutes)
      : 1;
    let durationChanged = false;

    if (partial.durationMinutes !== undefined) {
      const requestedDuration = Number(partial.durationMinutes);
      if (!ALLOWED_FIXED_DURATIONS.includes(requestedDuration)) {
        throw new Error('Tempo de expiração inválido. Escolha 1, 2, 5, 15, 30 ou 60 minutos.');
      }
      if (requestedDuration !== this.config.durationMinutes) {
        nextDurationMinutes = requestedDuration;
        durationChanged = true;
      }
    }

    if (partial.timeframeSeconds !== undefined) {
      const reqTf = Number(partial.timeframeSeconds);
      if (![60, 300, 900, 1800, 3600, 14400].includes(reqTf)) {
        throw new Error('Timeframe inválido. Escolha M1 (60s), M5 (300s), M15 (900s), M30 (1800s), H1 (3600s) ou H4 (14400s).');
      }
    }
    if (partial.stakeAmount !== undefined) {
      const reqStake = Number(partial.stakeAmount);
      if (!Number.isFinite(reqStake) || reqStake < 1) {
        throw new Error('Valor de entrada inválido. Informe um número igual ou superior a 1.');
      }
    }
    if (partial.dailyProfitTarget !== undefined) {
      const reqTarget = Number(partial.dailyProfitTarget);
      if (!Number.isFinite(reqTarget) || reqTarget < 1) {
        throw new Error('Meta de lucro inválida. Informe um número igual ou superior a 1.');
      }
    }
    if (partial.dailyLossLimit !== undefined) {
      const reqLoss = Number(partial.dailyLossLimit);
      if (!Number.isFinite(reqLoss) || reqLoss < 1) {
        throw new Error('Stop Loss inválido. Informe um número igual ou superior a 1.');
      }
    }
    if (partial.maxConcurrentTrades !== undefined) {
      const reqMaxConc = Number(partial.maxConcurrentTrades);
      if (!Number.isInteger(reqMaxConc) || reqMaxConc < 1 || reqMaxConc > 10) {
        throw new Error('Limite de operações simultâneas inválido (inteiro entre 1 e 10).');
      }
    }
    if (partial.maxDailyTrades !== undefined) {
      const reqMaxDaily = Number(partial.maxDailyTrades);
      if (!Number.isInteger(reqMaxDaily) || reqMaxDaily < 1) {
        throw new Error('Limite máximo de operações diárias inválido (inteiro >= 1).');
      }
    }
    if (partial.maxConsecutiveLosses !== undefined) {
      const reqMaxConsec = Number(partial.maxConsecutiveLosses);
      if (!Number.isInteger(reqMaxConsec) || reqMaxConsec < 1) {
        throw new Error('Limite de perdas consecutivas inválido (inteiro >= 1).');
      }
    }
    if (partial.maxExposureAmount !== undefined) {
      const reqMaxExp = Number(partial.maxExposureAmount);
      if (!Number.isFinite(reqMaxExp) || reqMaxExp < 0) {
        throw new Error('Exposição máxima inválida. Informe 0 (sem teto adicional) ou um valor positivo.');
      }
    }
    if (partial.minPayoutPercent !== undefined) {
      const reqPayout = Number(partial.minPayoutPercent);
      if (!Number.isFinite(reqPayout) || reqPayout < 50 || reqPayout > 99) {
        throw new Error('Payout mínimo inválido (entre 50% e 99%).');
      }
    }
    if (partial.galeConfig !== undefined) {
      const nextEnabled =
        partial.galeConfig.enabled !== undefined
          ? Boolean(partial.galeConfig.enabled)
          : Boolean(this.config.galeConfig?.enabled);
      if (nextEnabled) {
        const reqLevels = Number(partial.galeConfig.maxLevels ?? this.config.galeConfig?.maxLevels ?? 2);
        const reqMult = Number(partial.galeConfig.multiplier ?? this.config.galeConfig?.multiplier ?? 2);
        if (!Number.isInteger(reqLevels) || reqLevels < 1 || reqLevels > 5) {
          throw new Error('Níveis de Gale inválidos (inteiro entre 1 e 5).');
        }
        if (!Number.isFinite(reqMult) || reqMult < 1.1 || reqMult > 5) {
          throw new Error('Multiplicador de Gale inválido (entre 1.1x e 5.0x).');
        }
      }
    }
    if (partial.enabledStrategies !== undefined) {
      if (!Array.isArray(partial.enabledStrategies) || partial.enabledStrategies.length === 0) {
        throw new Error('Pelo menos uma estratégia deve permanecer ativa.');
      }
    }

    const nextSelectionMode: AssetSelectionMode =
      partial.assetSelectionMode === 'MANUAL' || partial.assetSelectionMode === 'AUTO'
        ? partial.assetSelectionMode
        : (this.config.assetSelectionMode ?? 'AUTO');
    const nextPreferredStrategy: StrategyId =
      typeof partial.preferredStrategy === 'string' && partial.preferredStrategy.trim()
        ? (partial.preferredStrategy.trim() as StrategyId)
        : (this.config.preferredStrategy ?? 'AUTO');
    const nextEnabledStrategies: ConcreteStrategyId[] | undefined =
      partial.enabledStrategies !== undefined
        ? Array.from(
            new Set(
              partial.enabledStrategies.filter(
                (s): s is ConcreteStrategyId => typeof s === 'string' && s.trim().length > 0,
              ),
            ),
          )
        : this.config.enabledStrategies;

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

    const nextSelectedAssets =
      partial.selectedAssets !== undefined
        ? partial.selectedAssets.filter((a) => typeof a === 'string' && a.trim().length > 0)
        : [...(this.config.selectedAssets ?? [])];
    if (nextSelectionMode === 'MANUAL' && nextSelectedAssets.length === 0) {
      throw new Error('No modo MANUAL de ativos, selecione pelo menos um ativo.');
    }

    const next: BotConfig = {
      ...this.config,
      ...partial,
      selectedMarket: nextTradingMode,
      tradingMode: nextTradingMode,
      assetSelectionMode: nextSelectionMode,
      preferredStrategy: nextPreferredStrategy,
      ...(nextEnabledStrategies !== undefined ? { enabledStrategies: nextEnabledStrategies } : {}),
      allowedMarketCategories: nextAllowedMarket,
      referenceBalance: nextRefBal,
      selectedAssets:
        nextSelectedAssets.length > 0
          ? nextSelectedAssets
          : [partial.activeChartAsset ?? this.config.activeChartAsset],
      minPayoutPercent:
        partial.minPayoutPercent !== undefined
          ? Number(partial.minPayoutPercent)
          : (this.config.minPayoutPercent ?? 75),
      allowDigitalFallback:
        partial.allowDigitalFallback !== undefined
          ? Boolean(partial.allowDigitalFallback)
          : (this.config.allowDigitalFallback ?? true),
      stakeAmount:
        partial.stakeAmount !== undefined
          ? Number(partial.stakeAmount)
          : this.config.stakeAmount,
      maxConcurrentTrades:
        partial.maxConcurrentTrades !== undefined
          ? Number(partial.maxConcurrentTrades)
          : this.config.maxConcurrentTrades,
      dailyLossLimit:
        partial.dailyLossLimit !== undefined
          ? Number(partial.dailyLossLimit)
          : this.config.dailyLossLimit,
      dailyProfitTarget:
        partial.dailyProfitTarget !== undefined
          ? Number(partial.dailyProfitTarget)
          : this.config.dailyProfitTarget,
      maxDailyTrades:
        partial.maxDailyTrades !== undefined
          ? Number(partial.maxDailyTrades)
          : this.config.maxDailyTrades,
      maxConsecutiveLosses:
        partial.maxConsecutiveLosses !== undefined
          ? Number(partial.maxConsecutiveLosses)
          : this.config.maxConsecutiveLosses,
      minConfidence:
        partial.minConfidence !== undefined
          ? Number(partial.minConfidence)
          : this.config.minConfidence,
      durationMinutes: nextDurationMinutes,
      timeframeSeconds:
        partial.timeframeSeconds !== undefined
          ? Number(partial.timeframeSeconds)
          : this.config.timeframeSeconds,
      cooldownSeconds:
        partial.cooldownSeconds !== undefined
          ? Math.max(0, Math.min(3600, Math.round(Number(partial.cooldownSeconds))))
          : (this.config.cooldownSeconds ?? 60),
      maxExposureAmount:
        partial.maxExposureAmount !== undefined
          ? Number(Number(partial.maxExposureAmount).toFixed(2))
          : (this.config.maxExposureAmount ?? 0),
      requireEntryConfirmation:
        partial.requireEntryConfirmation !== undefined
          ? Boolean(partial.requireEntryConfirmation)
          : Boolean(this.config.requireEntryConfirmation),
      galeConfig: nextGaleConfig,
      commandCandleThresholds: nextThresholds,
      forexConfig: nextFx,
    };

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
    const persisted = getBotConfig(this.userKey);
    this.config = persisted;

    if (durationChanged) {
      this.autoSelectedAsset = null;
      this.autoSelectedStrategy = null;
      this.autoSelectedStrategyName = 'A Lógica do Preço';
      this.latestInternalModulesUsed = [];
      this.autoSelectedDirection = null;
      this.autoSelectedModality = null;
      this.autoSelectedDurationMinutes = persisted.durationMinutes;
      this.latestAnalysis = {};
      this.pairDiagnosticsMap.clear();
      const durLabel = persisted.durationMinutes === 60 ? '1 hora' : `${persisted.durationMinutes} min`;
      this.logEvent('success', 'risk', `Expiração fixa da sessão alterada pelo utilizador para ${durLabel}.`);
    } else {
      this.logEvent('info', 'risk', 'Configurações do robô e gestão de risco guardadas e confirmadas.');
    }

    if (chartChanged) {
      void this.primeChartCandles(persisted.activeChartAsset);
    }
    if (forexChanged || nextTradingMode === 'FOREX') {
      void this.primeForexCandles(nextFx.activeForexAsset);
    }
    this.emitStateUpdate();
    return persisted;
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

          // Reload persisted configuration and validate strictly before starting
          this.config = getBotConfig(this.userKey);
          const cfgCheck = this.validateBotConfigStrict(this.config, ctx.market);
          if (!cfgCheck.ok) {
            return { ok: false, reason: cfgCheck.reason };
          }
          const brokerCaps = this.client.getCapabilities?.();
          if (brokerCaps && (!brokerCaps.supportsOpenPositionQuery || !brokerCaps.supportsClosedHistoryQuery)) {
            this.logEvent('warn', 'broker', brokerCaps.syncNote);
          }

          if (ctx.market === 'FOREX') {
            if (this.client.brokerId === 'QUOTEX' || this.client.brokerId === 'DERIV') {
              return {
                ok: false,
                reason: `A ${this.client.brokerLabel} opera apenas Opções Binárias nesta integração. Forex CFD não é suportado (sem simulação).`,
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
          if (cap.financialDataInvalid) {
            return {
              ok: false,
              reason:
                cap.blockReason ||
                'ESTADO FINANCEIRO INDISPONÍVEL: dados financeiros inválidos ou em reconciliação.',
            };
          }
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
          if (cap.exposureLimitReached && cap.openExposureAmount === 0) {
            return {
              ok: false,
              reason:
                cap.blockReason ||
                `Incompatibilidade de risco: entrada configurada (${cap.nextStake.toFixed(2)}) excede a exposição máxima configurada (${(this.config.maxExposureAmount ?? 0).toFixed(2)}).`,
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
            }, 6_000);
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
          }, 2_500);
          if (this.entryTimingTimer) {
            clearInterval(this.entryTimingTimer);
          }
          this.entryTimingTimer = setInterval(() => {
            if (this.executionManager.isRunCurrent(ctx) && this.entrySynchronizer.getActiveCount() > 0) {
              void this.evaluateEntryTimingSynchronizer();
            }
          }, 50);
          if (!this.loopTimer) {
            return { ok: false, reason: 'Falha interna ao iniciar o temporizador Binárias.' };
          }

          const activeBal = this.client.getActiveBalance();
          const currency = activeBal?.currency ?? 'USD';
          const tfLabel = formatTimeframeLabel(this.config.timeframeSeconds);
          const galeCfg = normalizeGaleConfig(this.config.galeConfig);
          const exposureCfg = Number(this.config.maxExposureAmount ?? 0);
          const exposureLabel = exposureCfg > 0 ? `${exposureCfg.toFixed(2)} ${currency}` : 'Sem teto adicional';
          const galeLabel = galeCfg.enabled ? `ON (máx ${galeCfg.maxLevels}x · ${galeCfg.multiplier}x)` : 'OFF';
          this.logEvent(
            'success',
            'risk',
            `GUANY IQ BOT (${ctx.motor}) iniciado [${ctx.executionId.slice(0, 8)}] em ${this.client.getAccountMode()} (TF ${tfLabel} · exp ${this.config.durationMinutes}m · entrada ${this.config.stakeAmount.toFixed(2)} ${currency} · meta +${this.config.dailyProfitTarget.toFixed(2)} · SL -${this.config.dailyLossLimit.toFixed(2)} · simultâneas ${this.config.maxConcurrentTrades} · exposição máx ${exposureLabel} · perdas seg. ${this.config.maxConsecutiveLosses} · Gale ${galeLabel}).`,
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
    if (this.entryTimingTimer) {
      clearInterval(this.entryTimingTimer);
      this.entryTimingTimer = null;
    }
    if (this.entrySynchronizer.getActiveCount() > 0) {
      this.entrySynchronizer.cancelAll('Motor parado ou pausado pelo sistema/utilizador.', this.getBrokerClockMs());
    }
  }

  private getBrokerClockMs(): number {
    return typeof this.client.getServerTimestampMs === 'function'
      ? this.client.getServerTimestampMs()
      : this.client.getServerTimestampSec() * 1000;
  }

  private buildMarketPriceContext(asset: string, timeframeSeconds: number): {
    currentPrice: number;
    recentClosedCandles: Candle[];
    formingCandle: Candle | null;
  } | null {
    const cacheKey = `${asset}:${timeframeSeconds}`;
    const candles = this.binaryCandleHistoryCache.get(cacheKey) ?? this.chartCandles[asset] ?? [];
    const nowSec = Math.floor(this.getBrokerClockMs() / 1000);
    const lastCandle = candles[candles.length - 1] ?? null;
    const isForming =
      Boolean(lastCandle) &&
      (lastCandle.to > nowSec + 1 || nowSec - lastCandle.from < timeframeSeconds - 2);
    const formingCandle = isForming ? lastCandle : null;
    const recentClosedCandles = isForming ? candles.slice(0, -1) : candles;
    const currentPrice = this.latestTickPrices.get(asset) ?? lastCandle?.close ?? 0;
    if (!Number.isFinite(currentPrice) || currentPrice <= 0) return null;
    return {
      currentPrice,
      recentClosedCandles,
      formingCandle,
    };
  }

  private preWarmSynchronizedSignals(nowMs: number): void {
    const snap = this.entrySynchronizer.getSnapshot(nowMs);
    const allowDigital = this.config.allowDigitalFallback ?? true;
    for (const item of snap.active) {
      if (item.opportunityType !== 'PROXIMA_VELA' || item.state !== 'PREPARANDO_PROXIMA_VELA') continue;
      const msUntilOpen = item.candleOpenTime * 1000 - nowMs;
      if (msUntilOpen > 8_000 || msUntilOpen <= 120) continue;
      if (this.preWarmedSignals.has(item.signalId)) continue;
      this.preWarmedSignals.add(item.signalId);
      if (this.preWarmedSignals.size > 100) {
        const oldest = this.preWarmedSignals.values().next().value;
        if (oldest) this.preWarmedSignals.delete(oldest);
      }
      const cap = this.evaluateCapitalState();
      const stake = cap.nextStake;
      const dur = this.config.durationMinutes;
      void this.client
        .refreshBalances()
        .then(() => {
          this.lastBalanceRefreshWallMs = Date.now();
        })
        .catch(() => undefined);
      void this.client
        .verifyAssetAvailability(item.asset, dur, {
          forceRefresh: true,
          allowDigitalFallback: allowDigital,
          amount: stake,
        })
        .then((res) => {
          this.preWarmedAvailability.set(item.asset, {
            asset: item.asset,
            durationMinutes: dur,
            amount: stake,
            checkedAtMs: Date.now(),
            result: res,
          });
        })
        .catch(() => undefined);
    }
  }

  private async evaluateEntryTimingSynchronizer(): Promise<void> {
    if (this.entryTimingEvalPromise) {
      await this.entryTimingEvalPromise;
    }
    if (this.entryTimingEvalBusy) return;
    if (!this.executionManager.isRunning('BINARY')) return;
    if (this.entrySynchronizer.getActiveCount() === 0) return;

    this.entryTimingEvalBusy = true;
    const evalPromise = (async () => {
      try {
        const nowMs = this.getBrokerClockMs();
        this.preWarmSynchronizedSignals(nowMs);
        let finalizedAny = false;
        const readyEntries = this.entrySynchronizer.evaluateTick({
          nowMs,
          getMarketContext: (sig) => this.buildMarketPriceContext(sig.asset, sig.timeframeSeconds),
          isSignalStillValid: (sig) => {
            const tok = this.authorizedSignals.get(sig.signalId);
            if (!tok || tok.status !== 'AUTHORIZED') {
              return { valid: false, reason: `Token do sinal ${sig.signalId.slice(0, 8)} não está mais autorizado.` };
            }
            if (!this.executionManager.isRunning('BINARY')) {
              return { valid: false, reason: 'Motor binário deixou de estar ativo.' };
            }
            const latest = this.latestAnalysis[sig.asset];
            if (latest && latest.dataFresh === false) {
              return { valid: false, reason: 'Dados de mercado ficaram desatualizados antes do envio.' };
            }
            return { valid: true };
          },
          onEntryFinalized: (snapshot, entry) => {
            finalizedAny = true;
            const p = entry.payload as { durationMinutes?: number } | undefined;
            const dur = p?.durationMinutes ?? this.config.durationMinutes;
            this.releaseTokenExecutionKey(entry.signal.asset, entry.signal.referenceCandleTime, dur);
            const tok = this.authorizedSignals.get(entry.signal.signalId);
            if (tok && tok.status === 'AUTHORIZED') {
              tok.status = snapshot.state === 'TEMPO_ENTRADA_ESGOTADO' ? 'EXPIRED' : 'INVALIDATED';
              tok.invalidationReason = snapshot.detail;
            }
            this.logEvent(
              'info',
              'analysis',
              `[Sincronizador · ${snapshot.opportunityType}] ${snapshot.asset} (${snapshot.state}): ${snapshot.detail}`,
            );
          },
        });

        if (readyEntries.length > 0 || finalizedAny) {
          this.emitStateUpdate();
        }

        for (const ready of readyEntries) {
          const payload = ready.payload as {
            asset: string;
            analysis: TradeSignalAnalysis;
            assetInfo: AssetMarketInfo | undefined;
            modality: MarketModality | 'unknown';
            durationMinutes?: number;
            timeframeSeconds?: number;
            runCtx?: ActiveRunContext | null;
          } | undefined;
          if (!payload) {
            this.entrySynchronizer.markInvalidated(
              ready.signal.signalId,
              'Payload de execução ausente no sincronizador central.',
              this.getBrokerClockMs(),
            );
            this.releaseTokenExecutionKey(
              ready.signal.asset,
              ready.signal.referenceCandleTime,
              this.config.durationMinutes,
            );
            this.lastSyncDispatchOutcomes.set(ready.signal.signalId, 'PRE_ORDER_BLOCKED');
            continue;
          }
          if (!this.executionManager.isRunCurrent(payload.runCtx ?? null)) {
            this.entrySynchronizer.markInvalidated(
              ready.signal.signalId,
              'Execução deixou de estar ativa no momento do disparo.',
              this.getBrokerClockMs(),
            );
            this.releaseTokenExecutionKey(
              ready.signal.asset,
              ready.signal.referenceCandleTime,
              payload.durationMinutes ?? this.config.durationMinutes,
            );
            this.lastSyncDispatchOutcomes.set(ready.signal.signalId, 'STOP');
            continue;
          }
          let execResult: 'EXECUTED' | 'PRE_ORDER_BLOCKED' | 'BROKER_REJECTED' | 'RISK_SKIPPED' | 'STOP' =
            'PRE_ORDER_BLOCKED';
          try {
            execResult = await this.executeValidatedBinaryCandidate({
              ...payload,
              fromSynchronizer: true,
              timedSignal: ready.signal,
            });
          } catch (err) {
            this.logEvent(
              'error',
              'trade',
              `Erro inesperado ao executar ordem sincronizada em ${payload.asset}: ${err instanceof Error ? err.message : String(err)}`,
            );
            execResult = 'PRE_ORDER_BLOCKED';
          }
          this.lastSyncDispatchOutcomes.set(ready.signal.signalId, execResult);
          if (this.lastSyncDispatchOutcomes.size > 60) {
            const oldestKey = this.lastSyncDispatchOutcomes.keys().next().value;
            if (oldestKey) this.lastSyncDispatchOutcomes.delete(oldestKey);
          }
          if (execResult !== 'EXECUTED') {
            this.entrySynchronizer.markInvalidated(
              ready.signal.signalId,
              `Execução não confirmada (${execResult}). Verifique filtros pré-ordem ou resposta da corretora.`,
              this.getBrokerClockMs(),
            );
            if (!this.hasBlockingUnconfirmedTrades()) {
              this.releaseTokenExecutionKey(
                payload.asset,
                ready.signal.referenceCandleTime,
                payload.durationMinutes ?? this.config.durationMinutes,
              );
            }
            this.emitStateUpdate();
          }
        }
      } finally {
        this.entryTimingEvalBusy = false;
        this.entryTimingEvalPromise = null;
      }
    })();
    this.entryTimingEvalPromise = evalPromise;
    await evalPromise;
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

    if (this.client.brokerId === 'QUOTEX' || this.client.brokerId === 'DERIV') {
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

    // Full dynamic coverage across ALL broker categories (FOREX, OTC, CRYPTO, COMMODITIES, INDICES, STOCKS)
    // Round-robin by category for the first pass so every open market category gets analyzed promptly, then include ALL remaining compatible assets without artificial numeric caps.
    const picked: typeof compatible = [];
    const pickedNames = new Set<string>();
    const categories: Array<AssetMarketInfo['category']> = [
      'FOREX',
      'OTC',
      'CRYPTO',
      'COMMODITIES',
      'INDICES',
      'STOCKS',
    ];
    const buckets = new Map<AssetMarketInfo['category'], typeof compatible>();
    for (const cat of categories) {
      buckets.set(
        cat,
        pool.filter((item) => item.assetInfo.category === cat),
      );
    }
    let idx = 0;
    let added = true;
    while (added) {
      added = false;
      for (const cat of categories) {
        const list = buckets.get(cat);
        if (list && idx < list.length) {
          const item = list[idx];
          if (!pickedNames.has(item.asset)) {
            picked.push(item);
            pickedNames.add(item.asset);
          }
          added = true;
        }
      }
      idx += 1;
    }
    for (const item of pool) {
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
        if (blockingTrade) {
          void this.reconcileAndSettleTrades(true).catch(() => undefined);
        }
        return;
      }

      const preCycleCap = this.evaluateCapitalState();
      const hooks = this.getStopOrPauseHooks();
      const openCounts = this.getOpenOperationsCounts();
      const openOpsTotal = openCounts.openTradesCount + openCounts.openForexPositionsCount;

      if (preCycleCap.financialDataInvalid) {
        this.triggerCriticalIntegrityLock(
          preCycleCap.blockReason || 'ESTADO FINANCEIRO INDISPONÍVEL.',
        );
        return;
      }

      if (preCycleCap.goalReached) {
        this.sessionGoalReached = true;
        this.goalReachedReason =
          preCycleCap.stopReason ??
          `META ATINGIDA · Lucro líquido (${preCycleCap.sessionNetProfit.toFixed(2)}) atingiu a meta de ${this.config.dailyProfitTarget.toFixed(2)}.`;
        this.logEvent('success', 'risk', this.goalReachedReason);
        this.executionManager.stop(hooks, this.goalReachedReason, {
          openOperationsCount: openOpsTotal,
          asAutoStop: true,
          stopCause: 'TAKE_PROFIT',
        });
        return;
      }
      if (preCycleCap.consecutiveLossReached) {
        const reason = `Pausa automática após ${preCycleCap.consecutiveLosses} perdas consecutivas.`;
        this.pausedByConsecutiveLosses = true;
        this.consecutiveLossPauseReason = reason;
        this.logEvent('warn', 'risk', reason);
        this.executionManager.pause(hooks, reason, 'CONSECUTIVE_LOSSES');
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
          stopCause: preCycleCap.lossLimitReached ? 'STOP_LOSS' : 'MAX_TRADES',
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
      if (
        this.entrySynchronizer.getActiveCount() > 0 &&
        openCounts.openTradesCount + this.entrySynchronizer.getActiveCount() >=
          this.config.maxConcurrentTrades
      ) {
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

      const scanCycleStartMs = Date.now();
      const targetNamesSet = new Set(scanTargets.map((t) => t.asset));
      for (const meta of assetsMeta) {
        const mCat = classifyMarketCategory(meta.name, meta);
        if (!meta.isOpen || meta.availabilityStatus !== 'AVAILABLE') {
          this.scannerRecords.set(meta.name, {
            asset: meta.name,
            category: meta.category,
            marketCategory: mCat,
            isOpen: meta.isOpen,
            payoutPercent: meta.payoutPercent ?? null,
            status: meta.isOpen ? 'INDISPONIVEL_TEMP' : 'FECHADO',
            reason: meta.availabilityReason || (meta.isOpen ? 'Indisponível temporariamente.' : 'Mercado fechado na corretora.'),
            responsibleStrategy: null,
            direction: null,
            lastAnalyzedAt: this.scannerRecords.get(meta.name)?.lastAnalyzedAt ?? null,
            auxiliarySummary: null,
            contextualLabel: this.latestAnalysis[meta.name]?.logicaDoPreco?.contextWeaknessExhaustion?.classificationLabel ?? null,
          });
        } else if (!targetNamesSet.has(meta.name) && isAutoSelection) {
          const cd = this.getAssetCooldownRemainingSec(meta.name);
          if (cd > 0) {
            this.scannerRecords.set(meta.name, {
              asset: meta.name,
              category: meta.category,
              marketCategory: mCat,
              isOpen: meta.isOpen,
              payoutPercent: meta.payoutPercent ?? null,
              status: 'COOLDOWN',
              reason: `Cooldown ativo (${cd}s)`,
              responsibleStrategy: null,
              direction: null,
              lastAnalyzedAt: this.scannerRecords.get(meta.name)?.lastAnalyzedAt ?? null,
              auxiliarySummary: null,
              contextualLabel: null,
            });
          }
        }
      }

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

      const SCAN_BATCH_SIZE = 8;
      let shouldStopManualDispatch = false;

      const processTarget = async (target: (typeof scanTargets)[number], targetIndex: number): Promise<void> => {
        if (!this.executionManager.isRunCurrent(ctx) || shouldStopManualDispatch) return;
        const { asset, durationMinutes, timeframeSeconds } = target;
        const assetInfoFromMeta = assetsMeta.find((a) => a.name === asset) ?? target.assetInfo;
        const mCat = classifyMarketCategory(asset, assetInfoFromMeta);

        if (this.entrySynchronizer.hasActiveForAsset(asset)) {
          return;
        }

        const remSec = this.getAssetCooldownRemainingSec(asset);
        if (remSec > 0) {
          const deadtimeReason = `DEADTIME ATIVO em ${asset}: proteção contra entradas repetidas (${remSec}s restantes).`;
          this.upsertPairDiagnostic(asset, assetInfoFromMeta, this.latestAnalysis[asset] ?? null, deadtimeReason);
          this.scannerRecords.set(asset, {
            asset,
            category: assetInfoFromMeta.category,
            marketCategory: mCat,
            isOpen: assetInfoFromMeta.isOpen,
            payoutPercent: assetInfoFromMeta.payoutPercent ?? null,
            status: 'COOLDOWN',
            reason: deadtimeReason,
            responsibleStrategy: null,
            direction: null,
            lastAnalyzedAt: Date.now(),
            auxiliarySummary: null,
            contextualLabel: null,
          });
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
          return;
        }

        this.currentlyAnalyzingAsset = asset;

        // Fail-closed availability + parameters check BEFORE analyzing/operating asset
        const effectivePreStake = calculateGaleSchedule(
          this.config.stakeAmount,
          this.config.galeConfig,
          this.currentGaleLevel,
        ).nextStake;
        let preCheck: Awaited<ReturnType<BrokerClient['verifyAssetAvailability']>>;
        try {
          preCheck = await this.withTimeout(
            this.client.verifyAssetAvailability(
              asset,
              durationMinutes,
              { allowDigitalFallback: allowDigital, amount: effectivePreStake },
            ),
            5_000,
            `disponibilidade de ${asset}`,
          );
        } catch (availErr) {
          const msg = `Erro ao verificar disponibilidade de ${asset}: ${availErr instanceof Error ? availErr.message : String(availErr)}`;
          this.upsertPairDiagnostic(asset, assetInfoFromMeta, null, msg);
          this.scannerRecords.set(asset, {
            asset,
            category: assetInfoFromMeta.category,
            marketCategory: mCat,
            isOpen: false,
            payoutPercent: assetInfoFromMeta.payoutPercent ?? null,
            status: 'INDISPONIVEL_TEMP',
            reason: msg,
            responsibleStrategy: null,
            direction: null,
            lastAnalyzedAt: Date.now(),
            auxiliarySummary: null,
            contextualLabel: null,
          });
          return;
        }
        if (!this.executionManager.isRunCurrent(ctx)) return;
        const baseAssetInfo = assetInfoFromMeta ?? preCheck.assetInfo;
        const assetInfo: AssetMarketInfo | undefined = baseAssetInfo
          ? {
              ...baseAssetInfo,
              payoutPercent: preCheck.payoutPercent ?? baseAssetInfo.payoutPercent ?? null,
            }
          : preCheck.assetInfo;

        if (!preCheck.available) {
          this.upsertPairDiagnostic(asset, assetInfo, this.latestAnalysis[asset] ?? null, preCheck.reason);
          this.scannerRecords.set(asset, {
            asset,
            category: assetInfo?.category ?? assetInfoFromMeta.category,
            marketCategory: mCat,
            isOpen: Boolean(assetInfo?.isOpen),
            payoutPercent: assetInfo?.payoutPercent ?? null,
            status: 'INDISPONIVEL_TEMP',
            reason: preCheck.reason,
            responsibleStrategy: null,
            direction: null,
            lastAnalyzedAt: Date.now(),
            auxiliarySummary: null,
            contextualLabel: null,
          });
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
          return;
        }

        let candles: Candle[];
        const cacheKey = `${asset}:${timeframeSeconds}`;
        try {
          const cachedSeries = this.binaryCandleHistoryCache.get(cacheKey) ?? [];
          const fetchCount = cachedSeries.length >= 520 ? 80 : 600;
          const fetched = await this.withTimeout(
            this.client.getCandles(asset, timeframeSeconds, fetchCount),
            6_000,
            `velas ${timeframeSeconds}s de ${asset}`,
          );
          if (!this.executionManager.isRunCurrent(ctx)) return;
          candles = this.mergeCandleHistory(
            cachedSeries.length > 0
              ? cachedSeries
              : (timeframeSeconds === this.config.timeframeSeconds ? (this.chartCandles[asset] ?? []) : []),
            fetched,
            1200,
          );
          this.binaryCandleHistoryCache.set(cacheKey, candles);
          this.lastCandleFetchWallMs.set(cacheKey, Date.now());
          if (timeframeSeconds === this.config.timeframeSeconds) {
            this.chartCandles[asset] = candles;
          }
          this.client.subscribeCandles(asset, timeframeSeconds);
        } catch (err) {
          const msg = `Falha ao obter velas reais de ${asset}: ${err instanceof Error ? err.message : String(err)}`;
          this.upsertPairDiagnostic(asset, assetInfo, null, msg);
          this.scannerRecords.set(asset, {
            asset,
            category: assetInfo?.category ?? assetInfoFromMeta.category,
            marketCategory: mCat,
            isOpen: Boolean(assetInfo?.isOpen),
            payoutPercent: assetInfo?.payoutPercent ?? null,
            status: 'INDISPONIVEL_TEMP',
            reason: msg,
            responsibleStrategy: null,
            direction: null,
            lastAnalyzedAt: Date.now(),
            auxiliarySummary: null,
            contextualLabel: null,
          });
          this.logEventThrottled(`candle-err:${asset}`, 45_000, 'warn', 'analysis', msg);
          return;
        }

        this.opportunitiesAnalyzedCount += 1;

        // Fetch throttled M15 / H1 candles (prioritize active fetch for first 12 assets or manual mode; SupportResistanceEngine cleanly aggregates M1/M5 fallback for larger catalogs)
        const nowWallMs = Date.now();
        let candlesM15: Candle[] | undefined;
        let candlesH1: Candle[] | undefined;
        try {
          const m15Key = `${asset}:900`;
          const m15Cached = this.srHtfCandleCache.get(m15Key);
          const allowHtfNetwork = !isAutoSelection || targetIndex < 12 || asset === this.config.activeChartAsset;
          if (allowHtfNetwork && (!m15Cached || nowWallMs - m15Cached.fetchedAtMs > 180_000)) {
            const fetchedM15 = await this.withTimeout(
              this.client.getCandles(asset, 900, 120),
              4_000,
              `velas M15 de ${asset}`,
            );
            if (fetchedM15.length > 0) {
              this.srHtfCandleCache.set(m15Key, { candles: fetchedM15, fetchedAtMs: nowWallMs });
            }
          }
          candlesM15 = this.srHtfCandleCache.get(m15Key)?.candles;

          const h1Key = `${asset}:3600`;
          const h1Cached = this.srHtfCandleCache.get(h1Key);
          if (allowHtfNetwork && (!h1Cached || nowWallMs - h1Cached.fetchedAtMs > 600_000)) {
            const fetchedH1 = await this.withTimeout(
              this.client.getCandles(asset, 3600, 100),
              4_000,
              `velas H1 de ${asset}`,
            );
            if (fetchedH1.length > 0) {
              this.srHtfCandleCache.set(h1Key, { candles: fetchedH1, fetchedAtMs: nowWallMs });
            }
          }
          candlesH1 = this.srHtfCandleCache.get(h1Key)?.candles;
        } catch {
          // Graceful fallback: SupportResistanceEngine aggregates operational candles into M15/H1
        }
        const srBlockedZoneKeys = listSupportResistanceCooldownZoneKeys(
          this.userKey,
          asset,
          timeframeSeconds,
        );

        let analysis: TradeSignalAnalysis;
        try {
          analysis = analyzeMarketCandles({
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
            candlesM15,
            candlesH1,
            srBlockedZoneKeys,
          });
        } catch (analyzeErr) {
          const msg = `Erro isolado ao analisar ${asset}: ${analyzeErr instanceof Error ? analyzeErr.message : String(analyzeErr)}`;
          this.upsertPairDiagnostic(asset, assetInfo, null, msg);
          this.scannerRecords.set(asset, {
            asset,
            category: assetInfo?.category ?? assetInfoFromMeta.category,
            marketCategory: mCat,
            isOpen: Boolean(assetInfo?.isOpen),
            payoutPercent: assetInfo?.payoutPercent ?? null,
            status: 'INDISPONIVEL_TEMP',
            reason: msg,
            responsibleStrategy: null,
            direction: null,
            lastAnalyzedAt: Date.now(),
            auxiliarySummary: null,
            contextualLabel: null,
          });
          return;
        }

        // Persist active validated S&R zones cleanly for real-outcome learning (throttled every 60s per zone)
        if (analysis.supportResistance && analysis.supportResistance.zones.length > 0) {
          const srSnap = analysis.supportResistance;
          for (const z of srSnap.zones.slice(0, 6)) {
            const lastSaved = this.lastSrZonePersistAt.get(z.zoneKey) ?? 0;
            if (nowWallMs - lastSaved >= 60_000) {
              this.lastSrZonePersistAt.set(z.zoneKey, nowWallMs);
              try {
                upsertSupportResistanceZone(this.userKey, {
                  zoneKey: z.zoneKey,
                  asset,
                  timeframeSeconds,
                  timeframeSource: z.timeframeSource,
                  zoneType: z.zoneType,
                  regionLow: z.regionLow,
                  regionHigh: z.regionHigh,
                  centerPrice: z.centerPrice,
                  touches: z.distinctTouches,
                  rejections: z.rejections,
                  breakouts: z.breakouts,
                  pullbacks: z.pullbacks,
                  opportunityType:
                    srSnap.activeZone?.zoneKey === z.zoneKey
                      ? srSnap.opportunityType
                      : null,
                  entryMode:
                    srSnap.activeZone?.zoneKey === z.zoneKey
                      ? srSnap.entryMode
                      : null,
                  marketCondition: srSnap.marketCondition,
                  touchDistancesBars: z.touchDistancesBars,
                  touchReactions: z.touchReactions,
                });
              } catch {
                // Non-fatal persistence error
              }
            }
            if (z.distinctTouches >= 4 && (z.activeTouchInProgress || z.fourthTouchBreakoutObserved)) {
              try {
                recordSupportResistanceFourthTouchObservation(this.userKey, {
                  zoneKey: z.zoneKey,
                  asset,
                  timeframeSeconds,
                  zoneType: z.zoneType,
                  timeframeSource: z.timeframeSource,
                  regionLow: z.regionLow,
                  regionHigh: z.regionHigh,
                  centerPrice: z.centerPrice,
                  touches: z.distinctTouches,
                  rejections: z.rejections,
                  breakouts: z.breakouts,
                  pullbacks: z.pullbacks,
                  marketCondition: srSnap.marketCondition,
                  brokeOut: z.fourthTouchBreakoutObserved || z.brokenDirection !== null,
                  touchDistancesBars: z.touchDistancesBars,
                  touchReactions: z.touchReactions,
                  candleTime: srSnap.closedCandleTime,
                  candleNote:
                    srSnap.activeZone?.zoneKey === z.zoneKey
                      ? srSnap.complementaryCandleNote
                      : null,
                });
              } catch {
                // Non-fatal 4th-touch observation error
              }
            }
          }
        }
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
              marketCategory: mCat,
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
        if (analysis.dataFresh) {
          const closedKey = `${asset}:${timeframeSeconds}`;
          const lastClosedFrom = cHealth.closedCandles[cHealth.closedCandles.length - 1]?.from ?? 0;
          if (lastClosedFrom > 0 && this.lastContextObsCandleByAsset.get(closedKey) !== lastClosedFrom) {
            this.lastContextObsCandleByAsset.set(closedKey, lastClosedFrom);
            try {
              const cwe = analysis.logicaDoPreco?.contextWeaknessExhaustion;
              if (cwe) {
                recordMarketSeparatedObservation(this.userKey, {
                  marketCategory: mCat,
                  asset,
                  timeframeSeconds,
                  strategyId: 'LOGICA_DO_PRECO',
                  indicatorOrPatternTag: cwe.classification,
                  contextSummary: cwe.summary,
                  validationStatus: 'EXPERIMENTAL',
                });
                if (cwe.doubleExtremity.detected && cwe.doubleExtremity.pattern !== 'NENHUM') {
                  recordMarketSeparatedObservation(this.userKey, {
                    marketCategory: mCat,
                    asset,
                    timeframeSeconds,
                    strategyId: 'LOGICA_DO_PRECO',
                    indicatorOrPatternTag: cwe.doubleExtremity.pattern,
                    contextSummary: cwe.doubleExtremity.note,
                    validationStatus: 'EXPERIMENTAL',
                  });
                }
              }
              if (analysis.supportResistance?.decisionClassification) {
                const srS = analysis.supportResistance;
                const firstPat = srS.otcPatternsDetected?.[0]?.pattern ?? 'SEM_PADRAO';
                recordSupportResistanceScenario(this.userKey, {
                  marketCategory: mCat,
                  asset,
                  timeframeSeconds,
                  zoneKey: srS.activeZone?.zoneKey ?? null,
                  zoneType: srS.zoneType,
                  touchNumber: srS.activeZone?.distinctTouches ?? 0,
                  zoneHealthState: srS.activeZone?.zoneHealthState ?? null,
                  patternTag: srS.pressureInfo?.elephantCandleDetected ? 'VELA_ELEFANTE' : firstPat,
                  decisionClassification: srS.decisionClassification ?? 'AGUARDAR CONFIRMAÇÃO',
                  executed: false,
                  outcome: 'NAO_EXECUTADA',
                  validationStatus: 'EXPERIMENTAL',
                  evidence: srS.decisionEvidence,
                  candleTime: srS.closedCandleTime,
                });
              }
            } catch {
              // Non-fatal experimental observation write
            }
          }
        }

        if (!analysis.dataFresh) {
          this.scannerRecords.set(asset, {
            asset,
            category: assetInfo?.category ?? assetInfoFromMeta.category,
            marketCategory: mCat,
            isOpen: Boolean(assetInfo?.isOpen),
            payoutPercent: assetInfo?.payoutPercent ?? null,
            status: 'INDISPONIVEL_TEMP',
            reason: cHealth.issueMessage || 'Velas desatualizadas ou insuficientes.',
            responsibleStrategy: null,
            direction: 'AGUARDAR',
            lastAnalyzedAt: Date.now(),
            auxiliarySummary: null,
            contextualLabel: analysis.logicaDoPreco?.contextWeaknessExhaustion?.classificationLabel ?? null,
          });
          this.logEventThrottled(
            `stale:${asset}`,
            60_000,
            'warn',
            'analysis',
            `${asset}: ${cHealth.issueMessage || 'Velas desatualizadas ou incompletas — entrada bloqueada por segurança.'}`,
          );
          return;
        }

        // Evaluate active independent strategy signals through the Central Multi-Strategy Manager
        const activeModeForCentral = this.client.getAccountMode();
        const capForCentral = this.evaluateCapitalState();
        const openTradesForCentral = listActiveTrades(this.userKey, activeModeForCentral);
        const openPositionsPerAsset: Record<string, number> = {};
        for (const t of openTradesForCentral) {
          openPositionsPerAsset[t.asset] = (openPositionsPerAsset[t.asset] ?? 0) + 1;
        }
        const enabledSet =
          Array.isArray(this.config.enabledStrategies) && this.config.enabledStrategies.length > 0
            ? new Set(
                this.config.enabledStrategies
                  .map((id) => resolvePrimaryStrategyId(id) ?? id)
                  .filter((id): id is ConcreteStrategyId => isPrimaryStrategyId(id)),
              )
            : null;
        const resolvedPreferred =
          this.config.preferredStrategy && this.config.preferredStrategy !== 'AUTO'
            ? resolvePrimaryStrategyId(this.config.preferredStrategy)
            : null;
        const candidateSignals = (analysis.independentSignals || []).filter((sig) => {
          if (!isPrimaryStrategyId(sig.strategyId)) return false;
          if (enabledSet && enabledSet.size > 0 && !enabledSet.has(sig.strategyId)) return false;
          if (resolvedPreferred && sig.strategyId !== resolvedPreferred) return false;
          return true;
        });
        const aiEnv: AiEnvironment = activeModeForCentral === 'REAL' ? 'REAL' : 'DEMO';
        const strategyAdaptiveAdjustments: Partial<Record<ConcreteStrategyId, number>> = {};
        for (const sig of candidateSignals) {
          if (sig.authorized && (sig.direction === 'CALL' || sig.direction === 'PUT')) {
            if (strategyAdaptiveAdjustments[sig.strategyId] === undefined) {
              try {
                strategyAdaptiveAdjustments[sig.strategyId] = globalGuanyAiEngine.getStrategyAdaptiveScoreAdjustment({
                  userKey: this.userKey,
                  strategyId: sig.strategyId,
                  asset,
                  timeframeSeconds,
                  environment: aiEnv,
                });
              } catch {
                strategyAdaptiveAdjustments[sig.strategyId] = 0;
              }
            }
          }
        }

        const centralRiskConfig = {
          maxSimultaneousTrades: this.config.maxConcurrentTrades,
          minScore: 0,
          stopLossUsd: this.config.dailyLossLimit,
          takeProfitUsd: this.config.dailyProfitTarget,
          minBalanceUsd: capForCentral.nextStake,
          minPayoutPercent: this.config.minPayoutPercent ?? 75,
          currentBalanceUsd: this.client.getActiveBalance()?.amount ?? 0,
          sessionProfitUsd: capForCentral.sessionNetProfit,
          openTradesCount: openTradesForCentral.length,
          openPositionsPerAsset,
        };

        let centralDecision = globalCentralMultiStrategyManager.evaluateSignalsForExecution({
          signals: candidateSignals,
          riskConfig: centralRiskConfig,
          assetInfo,
          userKey: this.userKey,
          accountMode: activeModeForCentral,
          strategyAdaptiveAdjustments,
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

        // GUANY AI — STAGE 1 & 2: Continuous observation & learning on EVERY closed candle (even untraded HOLDs)
        const marketCatForAi = mCat;
        const agreeingStrategiesForAi: ConcreteStrategyId[] =
          centralDecision.action === 'EXECUTAR' && centralDecision.selectedSignal
            ? Array.from(
                new Set(
                  candidateSignals
                    .filter((s) => s.direction === centralDecision.selectedSignal!.direction)
                    .map((s) => s.strategyId),
                ),
              )
            : Array.from(
                new Set(
                  candidateSignals
                    .filter((s) => s.direction === 'CALL' || s.direction === 'PUT')
                    .map((s) => s.strategyId),
                ),
              );

        let aiObs: ReturnType<typeof globalGuanyAiEngine.observeAndLearn> = null;
        try {
          aiObs = globalGuanyAiEngine.observeAndLearn({
            userKey: this.userKey,
            environment: aiEnv,
            asset,
            marketCategory: marketCatForAi,
            timeframeSeconds,
            durationMinutes,
            candles,
            analysis,
            participatingStrategies: agreeingStrategiesForAi,
            potentialDirection:
              centralDecision.action === 'EXECUTAR' &&
              centralDecision.selectedSignal &&
              (centralDecision.selectedSignal.direction === 'CALL' ||
                centralDecision.selectedSignal.direction === 'PUT')
                ? centralDecision.selectedSignal.direction
                : undefined,
            decision:
              centralDecision.action === 'EXECUTAR'
                ? 'AUTHORIZED'
                : centralDecision.action.startsWith('BLOQUEAR')
                  ? 'REJECTED'
                  : 'HOLD',
            rejectionReason: centralDecision.action !== 'EXECUTAR' ? centralDecision.reason : null,
          });
        } catch (aiObsErr) {
          this.logEventThrottled(
            `ai-obs-err:${asset}`,
            60_000,
            'warn',
            'analysis',
            `Aviso ao observar vela na GUANY AI (${asset}): ${aiObsErr instanceof Error ? aiObsErr.message : String(aiObsErr)}`,
          );
        }

        // Apply Central Manager decision + GUANY AI proven-failure shield
        if (centralDecision.action === 'EXECUTAR' && centralDecision.selectedSignal) {
          const excludedReasons: Partial<Record<ConcreteStrategyId, string>> = {};
          let shieldedReason: string | null = null;

          for (let attempt = 0; attempt < candidateSignals.length; attempt += 1) {
            if (centralDecision.action !== 'EXECUTAR' || !centralDecision.selectedSignal) break;
            const curSel = centralDecision.selectedSignal;
            const curDir = curSel.direction === 'HOLD' ? null : curSel.direction;
            if (!curDir) break;

            let curEval: AiEvaluationResult | null = null;
            try {
              const curAgreeing = Array.from(
                new Set(
                  candidateSignals
                    .filter((s) => s.authorized && s.direction === curDir)
                    .map((s) => s.strategyId),
                ),
              );
              curEval = globalGuanyAiEngine.evaluateCandidate({
                userKey: this.userKey,
                accountMode: activeModeForCentral,
                environment: aiEnv,
                asset,
                timeframeSeconds,
                durationMinutes,
                direction: curDir,
                technicalScore: curSel.score,
                participatingStrategies: curAgreeing.length > 0 ? curAgreeing : [curSel.strategyId],
                primaryStrategyId: curSel.strategyId,
                isTaughtStrategySignal: true,
                dataFresh: analysis.dataFresh,
                scenario: aiObs?.scenario ?? null,
                combination: aiObs?.combination ?? null,
                observationId: aiObs?.observation.id ?? null,
                similarityScore: aiObs?.observation.similarityScore ?? 0,
              });
            } catch (aiEvalErr) {
              this.logEventThrottled(
                `ai-eval-err:${asset}`,
                60_000,
                'warn',
                'analysis',
                `Aviso ao observar oportunidade na GUANY AI (${asset}): ${aiEvalErr instanceof Error ? aiEvalErr.message : String(aiEvalErr)}`,
              );
            }

            if (curEval && !curEval.allowed) {
              shieldedReason = curEval.reasons[0] || 'Contexto comprovadamente desfavorável.';
              excludedReasons[curSel.strategyId] = shieldedReason;
              globalCentralMultiStrategyManager.releaseExecutionKey({
                userKey: this.userKey,
                accountMode: activeModeForCentral,
                asset,
                closedCandleTime: curSel.closedCandleTime,
                durationMinutes: curSel.durationMinutes,
              });
              centralDecision = globalCentralMultiStrategyManager.evaluateSignalsForExecution({
                signals: candidateSignals,
                riskConfig: centralRiskConfig,
                assetInfo,
                userKey: this.userKey,
                accountMode: activeModeForCentral,
                strategyAdaptiveAdjustments,
                excludedStrategyReasons: excludedReasons,
              });
              continue;
            }

            if (curEval) {
              const imagined = aiObs?.imaginedScenarios ?? [];
              const trackedStrategies = Array.from(
                new Set([
                  curSel.strategyId,
                  ...candidateSignals.filter((s) => s.authorized && s.direction === curDir).map((s) => s.strategyId),
                ]),
              );
              this.pendingAiEvalByAsset.set(asset, {
                evaluation: curEval,
                strategies: trackedStrategies,
                marketContext: aiObs?.observation.marketContext ?? analysis.priceAction.marketState,
                candleTime: aiObs?.observation.candleTime ?? Math.floor(Date.now() / 1000),
                imaginedScenarioIds: imagined.map((im) => im.id),
                entryConditions: curSel.rationale ? [curSel.rationale] : [],
                invalidationConditions: Array.from(
                  new Set(imagined.flatMap((im) => im.invalidations).slice(0, 4)),
                ),
                entryPrice: candles[candles.length - 1]?.close ?? this.latestTickPrices.get(asset) ?? 0,
              });
            }
            break;
          }

          if (centralDecision.action !== 'EXECUTAR' && shieldedReason && aiObs?.observation.id) {
            markAiObservationDecisionRejected(aiObs.observation.id, shieldedReason);
          }
        }

        if (centralDecision.action === 'EXECUTAR' && centralDecision.selectedSignal) {
          const sel = centralDecision.selectedSignal;
          const effectiveScore = sel.score;
          analysis.direction = sel.direction === 'HOLD' ? 'AGUARDAR' : sel.direction;
          analysis.confidenceScore = effectiveScore;
          analysis.technicalScore = effectiveScore;
          analysis.strategyUsed = sel.strategyId;
          analysis.strategyName = sel.strategyName;
          analysis.opportunityType =
            sel.opportunityType ??
            getStrategyOpportunityType(sel.strategyId) ??
            'PROXIMA_VELA';
          analysis.autoEntryStatus = 'SINAL APROVADO';
          analysis.entryBlockReason = null;
          analysis.rejectionReasons = [];
        } else if (centralDecision.action.startsWith('BLOQUEAR')) {
          this.pendingAiEvalByAsset.delete(asset);
          analysis.direction = 'AGUARDAR';
          analysis.rejectionReasons = [centralDecision.reason];
          analysis.autoEntryStatus = 'ENTRADA BLOQUEADA';
          analysis.entryBlockReason = centralDecision.reason;
        } else {
          this.pendingAiEvalByAsset.delete(asset);
          analysis.direction = 'AGUARDAR';
          analysis.rejectionReasons = [centralDecision.reason];
          analysis.autoEntryStatus = 'A ANALISAR';
          analysis.entryBlockReason = centralDecision.reason;
        }

        this.scannerRecords.set(asset, {
          asset,
          category: assetInfo?.category ?? assetInfoFromMeta.category,
          marketCategory: mCat,
          isOpen: Boolean(assetInfo?.isOpen ?? true),
          payoutPercent: preCheck.payoutPercent ?? assetInfo?.payoutPercent ?? null,
          status:
            analysis.direction === 'CALL' || analysis.direction === 'PUT'
              ? 'OPORTUNIDADE'
              : 'ANALISADO',
          reason:
            analysis.direction === 'CALL' || analysis.direction === 'PUT'
              ? `${analysis.strategyName || 'Estratégia'} (${analysis.direction} · ${analysis.confidenceScore}/100)`
              : analysis.rejectionReasons[0] || 'Sem sinal na vela atual.',
          responsibleStrategy:
            analysis.direction === 'CALL' || analysis.direction === 'PUT'
              ? (analysis.strategyName || analysis.strategyUsed || null)
              : null,
          direction: analysis.direction,
          lastAnalyzedAt: Date.now(),
          auxiliarySummary: null,
          contextualLabel: analysis.logicaDoPreco?.contextWeaknessExhaustion?.classificationLabel ?? null,
        });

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
          return;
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
          message: `Sinal ${analysis.direction} (${analysis.confidenceScore}/100) via ${analysis.strategyName || 'A Lógica do Preço'} em ${modality.toUpperCase()} (${durationMinutes}m).`,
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
          const aiAdaptiveBonus = analysis.strategyUsed ? (strategyAdaptiveAdjustments[analysis.strategyUsed] ?? 0) : 0;

          validAutoCandidates.push({
            asset,
            durationMinutes: this.config.durationMinutes,
            timeframeSeconds,
            candles,
            analysis,
            assetInfo,
            modality,
            rankScore: analysis.confidenceScore + payoutBonus + memBonus + assetBonus + mhiContextBonus + aiAdaptiveBonus + checksPassed * 0.4,
            assetWinRatePercent: perf?.winRatePercent ?? null,
            assetSettledTrades: perf?.settledTrades ?? 0,
          });
          return;
        }

        const issuedToken = this.issueAuthorizedSignalToken(analysis, 'BINARY');
        if (!issuedToken) {
          this.updateInternalStatusFromAnalysis(analysis);
          return;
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
        if (
          execOutcome === 'STOP' ||
          (this.config.requireEntryConfirmation && execOutcome === 'QUEUED_FOR_CONFIRMATION') ||
          ((execOutcome === 'EXECUTED' || execOutcome === 'QUEUED_FOR_CONFIRMATION') &&
            this.getOpenOperationsCounts().openTradesCount + this.entrySynchronizer.getActiveCount() >=
              this.config.maxConcurrentTrades)
        ) {
          shouldStopManualDispatch = true;
        }
      };

      const configuredTfMs = Math.max(60, this.config.timeframeSeconds || 60) * 1000;
      const cycleSoftBudgetMs = Math.min(18_000, Math.max(12_000, configuredTfMs * 0.35));
      for (let i = 0; i < scanTargets.length; i += SCAN_BATCH_SIZE) {
        if (!this.executionManager.isRunCurrent(ctx) || shouldStopManualDispatch) break;
        const brokerNowMs = this.getBrokerClockMs();
        const msIntoCandle = ((brokerNowMs % configuredTfMs) + configuredTfMs) % configuredTfMs;
        const msUntilCandleClose = configuredTfMs - msIntoCandle;
        if (
          isAutoSelection &&
          validAutoCandidates.length > 0 &&
          (Date.now() - scanCycleStartMs >= cycleSoftBudgetMs || msUntilCandleClose <= 10_000)
        ) {
          break;
        }
        if (isAutoSelection && validAutoCandidates.length === 0 && i > 0 && msUntilCandleClose <= 4_000) {
          break;
        }
        const batch = scanTargets.slice(i, i + SCAN_BATCH_SIZE);
        this.currentlyAnalyzingBatch = batch.map((b) => b.asset);
        this.currentlyAnalyzingAsset = batch[0]?.asset ?? null;
        this.emitStateUpdate('THROTTLED');
        if (isAutoSelection) {
          await Promise.all(batch.map((t, offset) => processTarget(t, i + offset)));
        } else {
          for (let offset = 0; offset < batch.length; offset += 1) {
            if (shouldStopManualDispatch || !this.executionManager.isRunCurrent(ctx)) break;
            await processTarget(batch[offset], i + offset);
          }
        }
      }
      this.currentlyAnalyzingBatch = [];
      this.lastScanCycleFinishedAt = Date.now();
      this.lastScanDurationMs = this.lastScanCycleFinishedAt - scanCycleStartMs;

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

          const activeSlotsUsed =
            this.getOpenOperationsCounts().openTradesCount + this.entrySynchronizer.getActiveCount();
          if (activeSlotsUsed >= this.config.maxConcurrentTrades) {
            break;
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
          if (
            execOutcome === 'STOP' ||
            (this.config.requireEntryConfirmation && execOutcome === 'QUEUED_FOR_CONFIRMATION')
          ) {
            break;
          }
          if (execOutcome === 'EXECUTED' || execOutcome === 'QUEUED_FOR_CONFIRMATION') {
            if (this.config.activeChartAsset !== candidate.asset) {
              this.config.activeChartAsset = candidate.asset;
              saveBotConfig(this.userKey, this.config);
              this.logEvent(
                'info',
                'analysis',
                `[${candidate.analysis.strategyName || 'A Lógica do Preço'}] Ativo selecionado: ${candidate.asset} (${candidate.modality.toUpperCase()} ${this.config.durationMinutes}m · ${candidate.analysis.confidenceScore}/100 · Payout ${candidate.assetInfo?.payoutPercent ?? '—'}%).`,
              );
            }
            const nowUsed =
              this.getOpenOperationsCounts().openTradesCount + this.entrySynchronizer.getActiveCount();
            if (nowUsed >= this.config.maxConcurrentTrades) {
              break;
            }
          }
        }
      }
    } finally {
      this.currentlyAnalyzingAsset = null;
      this.currentlyAnalyzingBatch = [];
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
      const { asset, analysis } = params;
      if (analysis.direction !== 'CALL' && analysis.direction !== 'PUT') return 'RISK_SKIPPED';
      const timeframeSeconds = params.timeframeSeconds ?? this.config.timeframeSeconds;
      const nowMs = this.getBrokerClockMs();
      const nowSec = Math.floor(nowMs / 1000);
      const strategyId = analysis.strategyUsed ?? 'LOGICA_DO_PRECO';
      const opportunityType =
        analysis.opportunityType ??
        getStrategyOpportunityType(strategyId) ??
        'PROXIMA_VELA';

      const marketCtx = this.buildMarketPriceContext(asset, timeframeSeconds);
      const closedRefTime =
        analysis.closedCandleTime ??
        marketCtx?.recentClosedCandles[marketCtx.recentClosedCandles.length - 1]?.from ??
        Math.floor(nowSec / timeframeSeconds) * timeframeSeconds - timeframeSeconds;
      const currentCandleOpenTime =
        marketCtx?.formingCandle?.from ??
        Math.floor(nowSec / timeframeSeconds) * timeframeSeconds;
      const syncCfg = this.entrySynchronizer.getConfig();
      const currentCandleElapsedMs = Math.max(0, nowMs - currentCandleOpenTime * 1000);
      const justOpenedTargetBar =
        opportunityType === 'PROXIMA_VELA' &&
        closedRefTime + timeframeSeconds === currentCandleOpenTime &&
        currentCandleElapsedMs <= syncCfg.nextCandleGraceMs;
      const targetCandleOpenTime =
        opportunityType === 'PROXIMA_VELA'
          ? justOpenedTargetBar
            ? currentCandleOpenTime
            : Math.max(closedRefTime + timeframeSeconds, currentCandleOpenTime + timeframeSeconds)
          : currentCandleOpenTime;
      const candleOpenPrice =
        (opportunityType === 'VELA_ATUAL' || justOpenedTargetBar) &&
        marketCtx?.formingCandle?.from === targetCandleOpenTime &&
        marketCtx.formingCandle.open > 0
          ? marketCtx.formingCandle.open
          : (marketCtx?.currentPrice ?? analysis.entryPrice);

      const signalId = analysis.signalId ?? crypto.randomUUID();
      const expiresAt =
        opportunityType === 'PROXIMA_VELA'
          ? targetCandleOpenTime * 1000 + syncCfg.nextCandleGraceMs
          : Math.min(nowMs + 30_000, (targetCandleOpenTime + timeframeSeconds) * 1000);

      // Keep the authorized token alive through the timing window (never extend past hard window cap)
      const tok = this.authorizedSignals.get(signalId);
      if (tok && tok.status === 'AUTHORIZED') {
        tok.expiresAt = Math.max(tok.expiresAt, expiresAt + 5_000);
      }

      const timedSignal: TimedEntrySignal = {
        signalId,
        strategyId,
        strategyName: analysis.strategyName || getStrategyDisplayName(strategyId),
        asset,
        direction: analysis.direction,
        timeframeSeconds,
        referenceCandleTime: closedRefTime,
        candleOpenTime: targetCandleOpenTime,
        opportunityType,
        candleOpenPrice,
        identifiedAt: nowMs,
        expiresAt,
        invalidationConditions: [
          opportunityType === 'PROXIMA_VELA'
            ? 'Invalidação se a vela alvo já tiver iniciado além da tolerância ou a estratégia invalidar o sinal.'
            : 'Invalidação se o preço romper a estrutura, a vela fechar ou decorrerem 30s sem retorno à zona válida.',
        ],
        score: analysis.technicalScore ?? analysis.confidenceScore,
        rationale: analysis.priceAction?.explanation?.decisionSummary ?? 'Sinal validado para sincronização.',
      };

      const enqueueRes = this.entrySynchronizer.enqueueSignal(
        timedSignal,
        marketCtx ?? {
          currentPrice: analysis.entryPrice,
          recentClosedCandles: [],
          formingCandle: null,
        },
        nowMs,
        { ...params, runCtx: activeCtx },
      );

      if (!enqueueRes.accepted) {
        if (!enqueueRes.duplicate) {
          this.releaseTokenExecutionKey(
            asset,
            closedRefTime,
            params.durationMinutes ?? this.config.durationMinutes,
          );
          if (tok && tok.status === 'AUTHORIZED') {
            tok.status = 'INVALIDATED';
            tok.invalidationReason = enqueueRes.reason;
          }
          this.logEvent('info', 'analysis', `[Sincronizador] ${asset} rejeitado: ${enqueueRes.reason}`);
        }
        return 'RISK_SKIPPED';
      }

      this.logEvent(
        'info',
        'analysis',
        `[Sincronizador · ${opportunityType}] ${asset} ${analysis.direction} (${timedSignal.strategyName} · ${timedSignal.score}/100) — ${enqueueRes.reason}`,
      );
      this.emitStateUpdate();
      this.lastSyncDispatchOutcomes.delete(signalId);
      await this.evaluateEntryTimingSynchronizer();
      const immediateOutcome = this.lastSyncDispatchOutcomes.get(signalId);
      if (immediateOutcome) {
        return immediateOutcome;
      }
      if (this.entrySynchronizer.hasActiveSignal(signalId)) {
        return 'QUEUED_FOR_CONFIRMATION';
      }
      if (this.entrySynchronizer.getEntryState(signalId) === 'OPERACAO_CONFIRMADA') {
        return 'EXECUTED';
      }
      return 'PRE_ORDER_BLOCKED';
    }

    const { asset, analysis, assetInfo } = params;
    if (analysis.direction !== 'CALL' && analysis.direction !== 'PUT') return 'RISK_SKIPPED';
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
    fromSynchronizer?: boolean;
    timedSignal?: TimedEntrySignal;
  }): Promise<'EXECUTED' | 'PRE_ORDER_BLOCKED' | 'BROKER_REJECTED' | 'RISK_SKIPPED' | 'STOP'> {
    const activeCtx = params.runCtx ?? this.executionManager.getCurrentRunContext();
    if (!this.executionManager.isRunCurrent(activeCtx)) return 'STOP';

    let { analysis } = params;
    const { asset, assetInfo } = params;
    const configuredDuration = this.config.durationMinutes;
    const requestedDuration = params.durationMinutes ?? configuredDuration;
    const tradeTimeframe = params.timeframeSeconds ?? this.config.timeframeSeconds;

    // Invariant 1: HOLD can NEVER generate an order; CALL/PUT require valid single-use AuthorizedSignalToken
    if (analysis.direction !== 'CALL' && analysis.direction !== 'PUT') {
      this.triggerCriticalIntegrityLock(
        `Tentativa bloqueada de executar ordem em ${asset} com decisão ${analysis.direction}. HOLD nunca pode gerar ordem.`,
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
      this.releaseTokenExecutionKey(
        asset,
        signalToken?.closedCandleTime ?? analysis.closedCandleTime ?? 0,
        configuredDuration,
      );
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
      this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, configuredDuration);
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
      this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, configuredDuration);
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
      this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, configuredDuration);
      this.logEvent('warn', 'risk', `[Pré-Ordem · Sincronização] Entrada em ${asset} bloqueada: ${syncGatePre.reason}`);
      this.emitStateUpdate();
      return 'PRE_ORDER_BLOCKED';
    }

    this.orderExecutionInFlight = true;
    try {
      const tradeDuration = configuredDuration;
      const allowDigital = this.config.allowDigitalFallback ?? true;

      // Fresh closed-candle verification right before sending order (uses live WS cache when <5s fresh so open entries fire immediately)
      const cacheKey = `${asset}:${tradeTimeframe}`;
      try {
        const existingSeries = this.binaryCandleHistoryCache.get(cacheKey) ?? [];
        const existingFreshMs = Math.max(
          this.latestTickTimestamps.get(asset) ?? 0,
          this.lastCandleFetchWallMs.get(cacheKey) ?? 0,
        );
        const existingHealth =
          params.fromSynchronizer && existingSeries.length >= 40
            ? validateCandleSeriesHealth(
                existingSeries,
                tradeTimeframe,
                this.client.getServerTimestampSec(),
                40,
              )
            : null;
        const canSkipCandleFetch =
          Boolean(params.fromSynchronizer) &&
          Boolean(existingHealth) &&
          !existingHealth!.isStale &&
          !existingHealth!.recentGapDetected &&
          Date.now() - existingFreshMs <= 5_000;

        let mergedFresh = existingSeries;
        if (!canSkipCandleFetch) {
          const latestFetched = await this.client.getCandles(asset, tradeTimeframe, 80);
          if (!this.executionManager.isRunCurrent(activeCtx)) {
            signalToken.status = 'INVALIDATED';
            signalToken.invalidationReason = 'Execução interrompida antes do envio.';
            this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, tradeDuration);
            return 'STOP';
          }
          mergedFresh = this.mergeCandleHistory(existingSeries, latestFetched, 1200);
          this.binaryCandleHistoryCache.set(cacheKey, mergedFresh);
          this.lastCandleFetchWallMs.set(cacheKey, Date.now());
          if (tradeTimeframe === this.config.timeframeSeconds) {
            this.chartCandles[asset] = mergedFresh;
          }
        }
        const freshHealth =
          canSkipCandleFetch && existingHealth
            ? existingHealth
            : validateCandleSeriesHealth(
                mergedFresh,
                tradeTimeframe,
                this.client.getServerTimestampSec(),
                40,
              );
        const latestClosedFrom = freshHealth.closedCandles[freshHealth.closedCandles.length - 1]?.from ?? 0;

        if (params.fromSynchronizer && params.timedSignal) {
          const brokerClockMs = this.getBrokerClockMs();
          const syncCfg = this.entrySynchronizer.getConfig();
          const timedExpired =
            params.timedSignal.opportunityType === 'PROXIMA_VELA'
              ? freshHealth.isStale ||
                freshHealth.recentGapDetected ||
                latestClosedFrom >= params.timedSignal.candleOpenTime ||
                brokerClockMs > params.timedSignal.candleOpenTime * 1000 + syncCfg.nextCandleGraceMs
              : freshHealth.isStale ||
                freshHealth.recentGapDetected ||
                latestClosedFrom > params.timedSignal.candleOpenTime ||
                brokerClockMs >= (params.timedSignal.candleOpenTime + tradeTimeframe) * 1000;

          if (timedExpired) {
            const staleReason =
              freshHealth.issueMessage ||
              `Janela da vela alvo (${params.timedSignal.opportunityType}) expirou antes do envio.`;
            signalToken.status = 'INVALIDATED';
            signalToken.invalidationReason = staleReason;
            this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, tradeDuration);
            this.logEvent(
              'warn',
              'analysis',
              `[Pré-Ordem · Sincronizador] Sinal ${signalToken.direction} em ${asset} cancelado: ${staleReason}`,
            );
            this.emitStateUpdate();
            return 'PRE_ORDER_BLOCKED';
          }
        } else {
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
              preferredStrategy: this.config.preferredStrategy ?? 'AUTO',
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
            // Re-validate strictly using the ORIGINATING independent strategy (no score >85 or voting override)
            const originatingId = analysis.strategyUsed;
            const matchingIndep = originatingId
              ? (reAnalysis.independentSignals || []).find((s) => s.strategyId === originatingId)
              : null;
            const reValid = matchingIndep
              ? reAnalysis.dataFresh &&
                matchingIndep.authorized &&
                matchingIndep.direction === signalToken.direction
              : reAnalysis.dataFresh && reAnalysis.direction === signalToken.direction;

            if (!reValid) {
              signalToken.status = 'INVALIDATED';
              signalToken.invalidationReason = `Revalidação pré-ordem alterou decisão de ${signalToken.direction} para ${matchingIndep?.direction ?? reAnalysis.direction} (${matchingIndep?.rejectionReason || reAnalysis.rejectionReasons[0] || 'vela fechada mudou'}).`;
              this.updateInternalStatusFromAnalysis(reAnalysis);
              this.autoSelectedDirection =
                matchingIndep?.direction === 'HOLD' ? 'AGUARDAR' : (matchingIndep?.direction ?? reAnalysis.direction);
              // Release execution key since order was invalidated BEFORE reaching broker
              this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, tradeDuration);
              this.logEvent(
                'warn',
                'analysis',
                `[Pré-Ordem] Sinal ${signalToken.direction} em ${asset} invalidado antes do envio: ${signalToken.invalidationReason}`,
              );
              this.emitStateUpdate();
              return 'PRE_ORDER_BLOCKED';
            }
            if (matchingIndep) {
              reAnalysis.direction = matchingIndep.direction === 'HOLD' ? 'AGUARDAR' : matchingIndep.direction;
              reAnalysis.confidenceScore = matchingIndep.score;
              reAnalysis.technicalScore = matchingIndep.score;
              reAnalysis.strategyUsed = matchingIndep.strategyId;
              reAnalysis.strategyName = matchingIndep.strategyName;
            }
            reAnalysis.signalId = signalToken.signalId;
            signalToken.closedCandleTime = reAnalysis.closedCandleTime ?? signalToken.closedCandleTime;
            analysis = reAnalysis;
          }
        }
      } catch {
        // If live refresh fails right before order, block safely if signal is > 25s old
        if (Date.now() - signalToken.createdAt > 25_000) {
          signalToken.status = 'EXPIRED';
          signalToken.invalidationReason = 'Sinal expirou sem confirmação de vela atualizada.';
          this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, tradeDuration);
          return 'PRE_ORDER_BLOCKED';
        }
      }

      // Refresh broker balances immediately before order unless pre-warmed just before candle open
      const balanceFresh =
        Boolean(params.fromSynchronizer) &&
        Boolean(this.client.getActiveBalance()) &&
        Date.now() - this.lastBalanceRefreshWallMs <= 10_000;
      if (!balanceFresh) {
        await this.client.refreshBalances().catch(() => []);
        this.lastBalanceRefreshWallMs = Date.now();
      }
      if (!this.executionManager.isRunCurrent(activeCtx)) {
        this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, tradeDuration);
        return 'STOP';
      }

      // Verify risk limits, Gale limits & session net profit target immediately before placing real order
      const cap = this.evaluateCapitalState();
      const hooks = this.getStopOrPauseHooks();
      const openCounts = this.getOpenOperationsCounts();
      const openOpsTotal = openCounts.openTradesCount + openCounts.openForexPositionsCount;

      if (cap.financialDataInvalid) {
        const reason = cap.blockReason || 'ESTADO FINANCEIRO INDISPONÍVEL.';
        signalToken.status = 'INVALIDATED';
        signalToken.invalidationReason = reason;
        this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, tradeDuration);
        this.triggerCriticalIntegrityLock(reason);
        return 'STOP';
      }
      if (cap.consecutiveLossReached) {
        const reason = cap.stopReason || `Pausa automática após ${cap.consecutiveLosses} perdas consecutivas.`;
        signalToken.status = 'INVALIDATED';
        signalToken.invalidationReason = reason;
        this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, tradeDuration);
        this.pausedByConsecutiveLosses = true;
        this.consecutiveLossPauseReason = reason;
        this.logEvent('warn', 'risk', reason);
        this.executionManager.pause(hooks, reason, 'CONSECUTIVE_LOSSES');
        return 'STOP';
      }
      if (cap.goalReached) {
        this.sessionGoalReached = true;
        this.goalReachedReason =
          cap.stopReason ??
          `META ATINGIDA · Lucro líquido da sessão (${cap.sessionNetProfit.toFixed(2)}) atingiu a meta de ${this.config.dailyProfitTarget.toFixed(2)}.`;
        signalToken.status = 'INVALIDATED';
        signalToken.invalidationReason = this.goalReachedReason;
        this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, tradeDuration);
        this.logEvent('success', 'risk', this.goalReachedReason);
        this.executionManager.stop(hooks, this.goalReachedReason, {
          openOperationsCount: openOpsTotal,
          asAutoStop: true,
          stopCause: 'TAKE_PROFIT',
        });
        return 'STOP';
      }
      if (cap.maxConcurrentReached) {
        this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, tradeDuration);
        this.logEvent(
          'warn',
          'risk',
          `Sinal ${analysis.direction} em ${asset} ignorado: limite de ${this.config.maxConcurrentTrades} operações simultâneas atingido.`,
        );
        return 'STOP';
      }
      if (cap.exposureLimitReached) {
        this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, tradeDuration);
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
        this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, tradeDuration);
        this.logEvent(cap.lossLimitReached ? 'error' : 'warn', 'risk', reason);
        this.executionManager.stop(hooks, reason, {
          openOperationsCount: openOpsTotal,
          asAutoStop: true,
          stopCause: cap.lossLimitReached ? 'STOP_LOSS' : 'MAX_TRADES',
        });
        return 'STOP';
      }

      const stake = cap.nextStake;
      const activeBalance = this.client.getActiveBalance();
      if (!activeBalance || activeBalance.amount < stake || cap.insufficientBalance || cap.galeRiskCapReached) {
        const reason = cap.blockReason || 'Saldo insuficiente para abrir nova operação.';
        signalToken.status = 'INVALIDATED';
        signalToken.invalidationReason = reason;
        this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, tradeDuration);
        this.logEvent('error', 'risk', reason);
        this.executionManager.pause(hooks, reason);
        return 'STOP';
      }

      // Immediate fresh broker availability & parameter re-validation right before sending the order
      // If pre-warmed <5s ago in PREPARANDO_PROXIMA_VELA, avoid extra network roundtrip at exact :00 open
      const preWarmed = params.fromSynchronizer ? this.preWarmedAvailability.get(asset) : undefined;
      const canUsePreWarm =
        Boolean(preWarmed) &&
        Date.now() - preWarmed!.checkedAtMs <= 9_000 &&
        preWarmed!.durationMinutes === tradeDuration &&
        Math.abs(preWarmed!.amount - stake) < 0.001 &&
        preWarmed!.result.available;
      if (preWarmed) {
        this.preWarmedAvailability.delete(asset);
      }
      const preOrderCheck = await this.client.verifyAssetAvailability(
        asset,
        tradeDuration,
        {
          forceRefresh: !canUsePreWarm,
          allowDigitalFallback: allowDigital,
          amount: stake,
        },
      );
      if (!this.executionManager.isRunCurrent(activeCtx)) {
        this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, tradeDuration);
        return 'STOP';
      }
      if (!preOrderCheck.available) {
        const category =
          preOrderCheck.rejectionCategory ?? classifyRejectionReason(preOrderCheck.reason);
        this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, tradeDuration);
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
        this.setAssetCooldown(asset, Math.min(10, this.config.cooldownSeconds ?? 0), 0);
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
        broker: this.client.brokerId,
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
        entryPrice: params.timedSignal?.candleOpenPrice ?? analysis.entryPrice,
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
        reconciliationStatus: 'PENDING',
        entryOpportunityType: params.timedSignal?.opportunityType ?? analysis.opportunityType ?? null,
        targetCandleOpenTime: params.timedSignal?.candleOpenTime ?? null,
        targetCandleOpenPrice: params.timedSignal?.candleOpenPrice ?? null,
        entryTimingState: params.timedSignal ? 'ENTRADA_VALIDADA' : null,
        timeframeSeconds: tradeTimeframe,
        strategyId: analysis.strategyUsed ?? null,
        strategyName: analysis.strategyName ?? null,
        configSnapshot: this.buildTradeConfigSnapshot(
          cap.currentGaleLevel,
          tradeTimeframe,
          tradeDuration,
          stake,
        ),
        syncHistory: [
          {
            timestamp: openedAt,
            source: 'ENGINE_RUNTIME',
            fromStatus: null,
            toStatus: 'PENDING',
            executionState: 'AGUARDANDO_ENVIO',
            note: `Ordem preparada: ${authorizedDirection} ${asset}, stake ${stake.toFixed(2)}, exp ${tradeDuration}m, tf ${tradeTimeframe}s, Gale ${cap.currentGaleLevel}.`,
          },
        ],
        openedAt,
        closedAt: null,
      };
      insertTrade(this.userKey, pendingTrade);
      try {
        const tradeTags: string[] = [];
        const cwe = analysis.logicaDoPreco?.contextWeaknessExhaustion;
        if (cwe) {
          tradeTags.push(cwe.classification);
          if (cwe.doubleExtremity.detected && cwe.doubleExtremity.pattern !== 'NENHUM') {
            tradeTags.push(cwe.doubleExtremity.pattern);
          }
        }
        if (tradeTags.length === 0) tradeTags.push('EXECUCAO_PRINCIPAL');
        linkTradeToMarketSeparatedKnowledge(this.userKey, {
          tradeId,
          marketCategory,
          asset,
          timeframeSeconds: tradeTimeframe,
          strategyId: analysis.strategyUsed ?? 'GERAL',
          tags: tradeTags,
          contextSummary: cwe?.summary ?? null,
        });
      } catch {
        // Non-fatal trade knowledge link
      }
      if (analysis.strategyUsed === 'SUPORTE_RESISTENCIA' && analysis.supportResistance?.activeZone) {
        const srSnap = analysis.supportResistance;
        const srZone = srSnap.activeZone!;
        try {
          upsertSupportResistanceZone(this.userKey, {
            zoneKey: srZone.zoneKey,
            asset,
            timeframeSeconds: tradeTimeframe,
            timeframeSource: srZone.timeframeSource,
            zoneType: srZone.zoneType,
            regionLow: srZone.regionLow,
            regionHigh: srZone.regionHigh,
            centerPrice: srZone.centerPrice,
            touches: srZone.distinctTouches,
            rejections: srZone.rejections,
            breakouts: srZone.breakouts,
            pullbacks: srZone.pullbacks,
            opportunityType: srSnap.opportunityType,
            entryMode: srSnap.entryMode,
            marketCondition: srSnap.marketCondition,
            touchDistancesBars: srZone.touchDistancesBars,
            touchReactions: srZone.touchReactions,
          });
          recordSupportResistanceTradeLink(this.userKey, {
            tradeId,
            zoneKey: srZone.zoneKey,
            asset,
            timeframeSeconds: tradeTimeframe,
            zoneType: srZone.zoneType,
            timeframeSource: srZone.timeframeSource,
            opportunityType: srSnap.opportunityType,
            entryMode: srSnap.entryMode,
            direction: authorizedDirection,
            regionLow: srZone.regionLow,
            regionHigh: srZone.regionHigh,
            touches: srZone.distinctTouches,
            rejections: srZone.rejections,
            breakouts: srZone.breakouts,
            pullbacks: srZone.pullbacks,
            candleTime: analysis.closedCandleTime ?? Math.floor(Date.now() / 1000),
            marketCondition: srSnap.marketCondition,
            touchNumber: srZone.distinctTouches,
            touchDistancesBars: srZone.touchDistancesBars,
            touchReactions: srZone.touchReactions,
            candleNote: srSnap.complementaryCandleNote,
          });
          recordSupportResistanceScenario(this.userKey, {
            marketCategory,
            asset,
            timeframeSeconds: tradeTimeframe,
            zoneKey: srZone.zoneKey,
            zoneType: srZone.zoneType,
            touchNumber: srZone.distinctTouches,
            zoneHealthState: srZone.zoneHealthState ?? null,
            patternTag:
              srSnap.pressureInfo?.elephantCandleDetected
                ? 'VELA_ELEFANTE'
                : (srSnap.otcPatternsDetected?.[0]?.pattern ?? 'SEM_PADRAO'),
            decisionClassification: srSnap.decisionClassification ?? (authorizedDirection === 'CALL' ? 'CALL — REJEIÇÃO NO SUPORTE' : 'PUT — REJEIÇÃO NA RESISTÊNCIA'),
            executed: true,
            tradeId,
            outcome: 'PENDING',
            validationStatus: 'EXPERIMENTAL',
            evidence: srSnap.decisionEvidence,
            candleTime: analysis.closedCandleTime ?? Math.floor(Date.now() / 1000),
          });
        } catch {
          // Non-fatal S&R zone linkage warning
        }
      }
      // Observe 4th+ touch breakout behavior separately without placing a trade
      if (analysis.supportResistance?.activeZone && analysis.supportResistance.activeZone.distinctTouches >= 4) {
        const srSnap = analysis.supportResistance;
        const srZone = srSnap.activeZone!;
        if (srZone.activeTouchInProgress || srZone.fourthTouchBreakoutObserved) {
          try {
            recordSupportResistanceFourthTouchObservation(this.userKey, {
              zoneKey: srZone.zoneKey,
              asset,
              timeframeSeconds: tradeTimeframe,
              zoneType: srZone.zoneType,
              timeframeSource: srZone.timeframeSource,
              regionLow: srZone.regionLow,
              regionHigh: srZone.regionHigh,
              centerPrice: srZone.centerPrice,
              touches: srZone.distinctTouches,
              rejections: srZone.rejections,
              breakouts: srZone.breakouts,
              pullbacks: srZone.pullbacks,
              marketCondition: srSnap.marketCondition,
              brokeOut: srZone.fourthTouchBreakoutObserved || srZone.brokenDirection !== null,
              touchDistancesBars: srZone.touchDistancesBars,
              touchReactions: srZone.touchReactions,
              candleTime: srSnap.closedCandleTime,
              candleNote: srSnap.complementaryCandleNote,
            });
          } catch {
            // Non-fatal 4th-touch observation warning
          }
        }
      }
      const pendingAiEval = this.pendingAiEvalByAsset.get(asset);
      if (pendingAiEval) {
        try {
          globalGuanyAiEngine.bindTradeToEvaluation({
            userKey: this.userKey,
            environment: this.client.getAccountMode() === 'REAL' ? 'REAL' : 'DEMO',
            tradeId,
            asset,
            timeframeSeconds: tradeTimeframe,
            durationMinutes: tradeDuration,
            direction: authorizedDirection,
            marketContext: pendingAiEval.marketContext,
            participatingStrategies: pendingAiEval.strategies,
            evaluation: pendingAiEval.evaluation,
            candleTime: pendingAiEval.candleTime,
            entryPrice:
              pendingTrade.targetCandleOpenPrice ??
              pendingAiEval.entryPrice ??
              this.latestTickPrices.get(asset) ??
              0,
            imaginedScenarioIds: pendingAiEval.imaginedScenarioIds,
            entryConditions: pendingAiEval.entryConditions,
            invalidationConditions: pendingAiEval.invalidationConditions,
          });
        } catch (aiBindErr) {
          this.logEventThrottled(
            `ai-bind-err:${asset}`,
            60_000,
            'warn',
            'analysis',
            `Aviso ao vincular operação à GUANY AI: ${aiBindErr instanceof Error ? aiBindErr.message : String(aiBindErr)}`,
          );
        } finally {
          this.pendingAiEvalByAsset.delete(asset);
        }
      }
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

      updateTradeExecution(tradeId, {
        executionState: 'ORDEM_ENVIADA',
        syncEvent: {
          timestamp: Date.now(),
          source: 'ENGINE_RUNTIME',
          fromStatus: 'PENDING',
          toStatus: 'PENDING',
          executionState: 'ORDEM_ENVIADA',
          note: `A enviar ordem à ${this.client.brokerLabel}.`,
        },
      });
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

      // Hard pre-order strict obedience validation (Section 11)
      const galeCfgCheck = normalizeGaleConfig(this.config.galeConfig);
      const expectedStake = galeCfgCheck.enabled
        ? Number((this.config.stakeAmount * Math.pow(galeCfgCheck.multiplier, cap.currentGaleLevel)).toFixed(2))
        : Number(this.config.stakeAmount.toFixed(2));
      const allowedMarketCheck = normalizeAllowedMarketFilter(this.config.allowedMarketCategories);
      const preOrderAccountMode = this.client.getAccountMode();
      const preOrderViolation: string | null =
        Math.abs(stake - expectedStake) > 0.0001
          ? `Divergência de valor de entrada: preparado ${stake.toFixed(2)} ≠ configurado ${expectedStake.toFixed(2)} (Gale ${galeCfgCheck.enabled ? `ON Nível ${cap.currentGaleLevel}` : 'OFF'}).`
          : Math.abs(stake - Number(stake.toFixed(2))) > 1e-6
            ? `Precisão monetária inválida no valor de entrada (${stake}).`
            : activeBalance.mode !== preOrderAccountMode
              ? `Divergência de conta: saldo ativo ${activeBalance.mode} ≠ sessão ${preOrderAccountMode}.`
              : tradeDuration !== this.config.durationMinutes
                ? `Divergência de expiração: ${tradeDuration}m ≠ configurado ${this.config.durationMinutes}m.`
                : tradeTimeframe !== this.config.timeframeSeconds
                  ? `Divergência de timeframe: ${tradeTimeframe}s ≠ configurado ${this.config.timeframeSeconds}s.`
                  : (this.config.assetSelectionMode ?? 'AUTO') === 'MANUAL' && !this.config.selectedAssets.includes(asset)
                    ? `Ativo ${asset} não consta na lista MANUAL configurada pelo utilizador.`
                    : !isAssetAllowedByMarketFilter(marketCategory, allowedMarketCheck)
                      ? `Categoria de mercado ${marketCategory} de ${asset} bloqueada pelo filtro configurado (${allowedMarketCheck}).`
                      : !this.executionManager.isRunCurrent(activeCtx)
                        ? 'Execução deixou de estar autorizada antes do envio.'
                        : null;

      if (preOrderViolation) {
        updateTradeExecution(tradeId, {
          broker: this.client.brokerId,
          status: 'REJECTED',
          executionState: 'REJEITADA',
          closedAt: Date.now(),
          balanceAfter: activeBalance.amount,
          rejectionReason: preOrderViolation,
          rejectionCategory: 'INVALID_AMOUNT',
          reconciliationNote: 'Bloqueio estrito pré-ordem: divergência face às configurações do utilizador.',
          syncEvent: {
            timestamp: Date.now(),
            source: 'ENGINE_RUNTIME',
            fromStatus: 'PENDING',
            toStatus: 'REJECTED',
            executionState: 'REJEITADA',
            note: preOrderViolation,
          },
        });
        this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, tradeDuration);
        this.logEvent('error', 'risk', `[BLOQUEIO PRÉ-ORDEM] ${preOrderViolation}`);
        this.lastExecutionStatusLabel = `Bloqueada pré-ordem (${asset}): ${preOrderViolation}`;
        this.emitStateUpdate();
        return 'PRE_ORDER_BLOCKED';
      }

      if (params.fromSynchronizer && params.timedSignal?.opportunityType === 'PROXIMA_VELA') {
        const liveTick = this.latestTickPrices.get(asset);
        if (liveTick && liveTick > 0) {
          const mktCtx = this.buildMarketPriceContext(asset, tradeTimeframe);
          const birthCheck = calculateBirthPriceZone({
            candleOpenPrice: params.timedSignal.candleOpenPrice,
            currentPrice: liveTick,
            recentClosedCandles: mktCtx?.recentClosedCandles ?? [],
            formingCandle: mktCtx?.formingCandle ?? null,
          });
          if (!birthCheck.inBirthZone) {
            const driftMsg = `Preço fugiu do nascimento da vela antes do envio (${params.timedSignal.candleOpenPrice.toFixed(5)} → ${liveTick.toFixed(5)}, tol ±${birthCheck.birthTolerance.toFixed(5)}). Ordem cancelada para não entrar fora da abertura.`;
            updateTradeExecution(tradeId, {
              broker: this.client.brokerId,
              status: 'REJECTED',
              executionState: 'REJEITADA',
              closedAt: Date.now(),
              balanceAfter: activeBalance.amount,
              rejectionReason: driftMsg,
              rejectionCategory: 'ENTRY_WINDOW_EXPIRED',
              reconciliationNote: driftMsg,
              syncEvent: {
                timestamp: Date.now(),
                source: 'ENGINE_RUNTIME',
                fromStatus: 'PENDING',
                toStatus: 'REJECTED',
                executionState: 'REJEITADA',
                note: driftMsg,
              },
            });
            this.releaseTokenExecutionKey(asset, signalToken.closedCandleTime, tradeDuration);
            this.logEvent('warn', 'trade', `[Abertura Exata] ${driftMsg}`);
            this.lastExecutionStatusLabel = `Cancelada pré-envio (${asset}): fora do preço de nascimento`;
            this.emitStateUpdate();
            return 'PRE_ORDER_BLOCKED';
          }
        }
      }

      if (params.timedSignal) {
        this.entrySynchronizer.markOrderSent(
          params.timedSignal.signalId,
          this.getBrokerClockMs(),
          this.latestTickPrices.get(asset) ?? params.timedSignal.candleOpenPrice ?? analysis.entryPrice,
        );
      }

      const orderRes = await this.client.buyBinaryOption({
        asset,
        amount: stake,
        direction: authorizedDirection,
        durationMinutes: tradeDuration,
        allowDigitalFallback: allowDigital,
      });

      // Immediately refresh balances after broker response to reconcile any debit
      await this.client.refreshBalances().catch(() => []);
      const balanceAfter = this.client.getActiveBalance()?.amount ?? null;
      const balanceDelta =
        balanceAfter !== null ? Number((balanceAfter - balanceBefore).toFixed(2)) : null;
      const debitDetected = balanceDelta !== null && balanceDelta <= -(stake * 0.5);

      if (orderRes.success && orderRes.orderId) {
        // Align cooldown strictly to the next candle boundary on M1 so bot can operate minute-by-minute without double-entering same candle
        this.setCandleAlignedAssetCooldown(asset, this.config.cooldownSeconds ?? 0, tradeTimeframe);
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

        if (params.timedSignal) {
          let executedPrice: number | null = null;
          if (orderRes.rawBrokerResponse) {
            try {
              const parsed = JSON.parse(orderRes.rawBrokerResponse) as Record<string, unknown>;
              const rawP = Number(parsed.price ?? parsed.open_price ?? parsed.value);
              if (Number.isFinite(rawP) && rawP > 0) executedPrice = rawP;
            } catch {
              executedPrice = null;
            }
          }
          const executedAtMs = orderRes.openedAtSec
            ? orderRes.openedAtSec > 1e12
              ? orderRes.openedAtSec
              : orderRes.openedAtSec * 1000
            : this.getBrokerClockMs();
          this.entrySynchronizer.markOrderConfirmed(params.timedSignal.signalId, {
            brokerOrderId: orderRes.orderId,
            executedAtMs,
            executedPrice,
          });
        }

        updateTradeExecution(tradeId, {
          broker: this.client.brokerId,
          brokerOrderId: orderRes.orderId,
          brokerPositionId: orderRes.brokerPositionId ?? null,
          modality: confirmedModality,
          status: 'OPEN',
          executionState: 'ACEITE_PELA_CORRETORA',
          balanceAfter,
          expectedExpiresAt: resolvedExpiresAt,
          rawBrokerResponse: orderRes.rawBrokerResponse ?? null,
          reconciliationNote: debitNote,
          reconciliationStatus: 'CONFIRMED',
          syncEvent: {
            timestamp: Date.now(),
            source:
              this.client.brokerId === 'DERIV'
                ? 'DERIV_WS'
                : this.client.brokerId === 'QUOTEX' || this.client.brokerId === 'POCKET_OPTION'
                  ? 'QUOTEX_WS'
                  : 'IQ_OPTION_WS',
            fromStatus: 'PENDING',
            toStatus: 'OPEN',
            executionState: 'ACEITE_PELA_CORRETORA',
            brokerOrderId: orderRes.orderId,
            brokerPositionId: orderRes.brokerPositionId ?? null,
            note: debitNote,
          },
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
        this.setCandleAlignedAssetCooldown(asset, this.config.cooldownSeconds ?? 0, tradeTimeframe);
        const reason =
          orderRes.rejectionReason ||
          (debitDetected
            ? `Débito de saldo detetado (${balanceBefore.toFixed(2)} → ${balanceAfter?.toFixed(2)}) sem confirmação da ordem pela corretora.`
            : 'Sem confirmação definitiva da corretora após envio da ordem.');
        const unknownNote = debitDetected
          ? `Saldo debitado (${balanceBefore.toFixed(2)} → ${balanceAfter?.toFixed(2)} ${activeBalance.currency}) sem confirmação imediata da corretora — a reconciliar posição.`
          : 'Timeout/interrupção durante envio da ordem — a reconciliar com a corretora.';

        updateTradeExecution(tradeId, {
          broker: this.client.brokerId,
          status: 'UNKNOWN',
          executionState: 'ESTADO_DESCONHECIDO',
          balanceAfter,
          rejectionReason: reason,
          rejectionCategory: orderRes.rejectionCategory ?? 'COMMUNICATION_ERROR',
          rawBrokerResponse: orderRes.rawBrokerResponse ?? null,
          reconciliationNote: unknownNote,
          reconciliationStatus: 'PENDING',
          syncEvent: {
            timestamp: Date.now(),
            source: 'ENGINE_RUNTIME',
            fromStatus: 'PENDING',
            toStatus: 'UNKNOWN',
            executionState: 'ESTADO_DESCONHECIDO',
            note: unknownNote,
          },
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
        broker: this.client.brokerId,
        status: 'REJECTED',
        executionState: 'REJEITADA',
        closedAt: Date.now(),
        balanceAfter,
        rejectionReason: reason,
        rejectionCategory,
        rawBrokerResponse,
        reconciliationNote: 'Ordem explicitamente rejeitada pela corretora sem débito de saldo.',
        syncEvent: {
          timestamp: Date.now(),
          source:
            this.client.brokerId === 'DERIV'
              ? 'DERIV_WS'
              : this.client.brokerId === 'QUOTEX' || this.client.brokerId === 'POCKET_OPTION'
                ? 'QUOTEX_WS'
                : 'IQ_OPTION_WS',
          fromStatus: 'PENDING',
          toStatus: 'REJECTED',
          executionState: 'REJEITADA',
          note: reason,
        },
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
      // Release execution key on explicit broker rejection (with no debit) and apply 2-min cooldown
      globalCentralMultiStrategyManager.releaseExecutionKey({
        userKey: this.userKey,
        accountMode: this.client.getAccountMode(),
        asset,
        closedCandleTime: signalToken.closedCandleTime ?? 0,
        durationMinutes: tradeDuration,
      });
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
    const recentModeTrades = listTrades(this.userKey, 300).filter(
      (t) => t.accountMode === mode,
    );
    const activeModeTrades = listActiveTrades(this.userKey, mode);
    const modeTradeMap = new Map<string, TradeRecord>();
    for (const t of [...activeModeTrades, ...recentModeTrades]) modeTradeMap.set(t.id, t);
    const allModeTrades = deduplicateTradesByBrokerId(Array.from(modeTradeMap.values()));
    const recentTrades = allModeTrades.filter(
      (t) => t.status !== 'REJECTED',
    );
    const allTrades = recentTrades.filter((t) => t.openedAt >= startMs);

    const winsToday = allTrades.filter((t) => t.status === 'WIN').length;
    const lossesToday = allTrades.filter((t) => t.status === 'LOSS').length;
    const drawsToday = allTrades.filter((t) => t.status === 'EQUAL').length;
    const openTradesCount = recentTrades.filter((t) => t.status === 'OPEN').length;
    const todayMetrics = computeUnifiedSessionMetrics({
      trades: allModeTrades,
      sessionStartedAt: startMs,
      applicableCosts: 0,
      consecutiveLossStreakCursorMs: this.consecutiveLossStreakCursorMs,
    });
    const dailyProfitLoss = todayMetrics.sessionProfitLoss;

    const sessionStart = this.sessionStartedAt;
    const effectiveSessionStart = sessionStart ?? startMs;
    const sessionMetrics = computeUnifiedSessionMetrics({
      trades: allModeTrades,
      sessionStartedAt: effectiveSessionStart,
      applicableCosts: this.sessionApplicableCosts,
      consecutiveLossStreakCursorMs: this.consecutiveLossStreakCursorMs,
    });
    const cap = this.evaluateCapitalState();

    const pendingOrUnknownCount = recentTrades.filter(
      (t) => t.status === 'PENDING' || t.status === 'UNKNOWN' || t.executionState === 'RESULTADO_PENDENTE',
    ).length;

    const cumStats = getCumulativeTradeStats(this.userKey, mode);
    const completedTradesTotal = cumStats.completedTradesTotal;
    const totalWinsAll = cumStats.totalWinsAll;
    const totalLossesAll = cumStats.totalLossesAll;
    const totalDrawsAll = cumStats.totalDrawsAll;
    const cumulativeProfitLoss = cumStats.cumulativeProfitLoss;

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
    const sortedRecent = [...recentTrades].sort((a, b) => b.openedAt - a.openedAt);
    const lastTrade =
      sortedRecent.find((t) => t.status === 'WIN' || t.status === 'LOSS' || t.status === 'EQUAL') ??
      sortedRecent.find((t) => t.status === 'OPEN' || t.status === 'PENDING' || t.status === 'UNKNOWN') ??
      null;

    const activeBalanceObj = this.client.getActiveBalance();
    const goalReached = this.sessionGoalReached || cap.goalReached;

    return {
      dailyProfitLoss,
      sessionProfitLoss: cap.sessionProfitLoss,
      sessionNetProfit: cap.sessionNetProfit,
      applicableCosts: cap.applicableCosts,
      sessionStartedAt: sessionStart,
      sessionGoalReached: goalReached,
      goalReachedLabel: goalReached ? 'META ATINGIDA' : null,
      goalReachedReason: goalReached ? (this.goalReachedReason ?? cap.stopReason) : null,
      completedTradesSession: sessionMetrics.settledSession.length,
      completedTradesTotal,
      totalTradesToday: allTrades.length,
      winsToday,
      lossesToday,
      drawsToday,
      winRatePercent: Number(winRatePercent.toFixed(1)),
      consecutiveLosses: cap.consecutiveLosses,
      pausedByConsecutiveLosses: this.pausedByConsecutiveLosses,
      consecutiveLossPauseReason: this.consecutiveLossPauseReason,
      criticalIntegrityError: this.criticalIntegrityError,
      financialDataInvalid: cap.financialDataInvalid,
      financialDataInvalidReason: cap.financialDataInvalidReason,
      openTradesCount: cap.openTradesCount || openTradesCount,
      dailyLossRemaining: cap.dailyLossRemaining,
      dailyProfitRemaining: cap.dailyProfitRemaining,
      investedSession: sessionMetrics.investedSession,
      sessionGrossProfit: cap.sessionGrossProfit,
      sessionGrossLoss: cap.sessionGrossLoss,
      openExposureAmount: cap.openExposureAmount,
      pendingOrUnknownCount,
      rejectedTradesSession: sessionMetrics.rejectedSessionCount,
      availableBalance,
      referenceBalance: this.config.referenceBalance ?? null,
      currency: activeBalanceObj?.currency ?? 'USD',
      galeState: cap.galeState,
      cumulativeProfitLoss,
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
    if (this.client.brokerId === 'QUOTEX' || this.client.brokerId === 'DERIV') {
      const reason = `A ${this.client.brokerLabel} suporta apenas Opções Binárias nesta integração — Forex indisponível sem simulação.`;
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

        if (preOrderCfd.availableLeverages.length > 0 && !preOrderCfd.availableLeverages.includes(fxCfg.leverage)) {
          const levReason = `[Forex CFD] Alavancagem configurada (${fxCfg.leverage}x) não é suportada pela corretora para ${asset} (suportadas: ${preOrderCfd.availableLeverages.join('x, ')}x). Valor não alterado automaticamente.`;
          this.logEvent('warn', 'risk', levReason);
          this.recordBlockedOperation({
            asset,
            direction: analysis.direction === 'BUY' ? 'CALL' : 'PUT',
            stage: 'PRE_ORDER',
            availabilityStatus: 'UNAVAILABLE',
            reason: levReason,
            throttleMs: 30_000,
          });
          continue;
        }
        const chosenLeverage = fxCfg.leverage;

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

    const scannerTelemetry = this.computeScannerTelemetry(assets);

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
      scannerTelemetry,
    };
  }

  computeScannerTelemetry(assets = this.client.getCachedAssets()): ScannerTelemetrySnapshot {
    const opState = this.executionManager.getOperationalState();
    const scanningState: ScannerTelemetrySnapshot['scanningState'] =
      opState === 'PAUSED' || opState === 'PAUSING'
        ? 'PAUSADO'
        : this.cycleBusy || opState === 'RUNNING' || opState === 'STARTING'
          ? 'VARRENDO'
          : 'OCIOSO';

    const categoryCounts: Record<string, { total: number; open: number }> = {};
    for (const a of assets) {
      const cat = a.category || 'FOREX';
      if (!categoryCounts[cat]) categoryCounts[cat] = { total: 0, open: 0 };
      categoryCounts[cat].total += 1;
      if (a.isOpen && a.availabilityStatus === 'AVAILABLE') {
        categoryCounts[cat].open += 1;
      }
    }

    const records = Array.from(this.scannerRecords.values());
    const opportunities = records
      .filter((r) => r.status === 'OPORTUNIDADE')
      .sort((a, b) => (b.lastAnalyzedAt ?? 0) - (a.lastAnalyzedAt ?? 0));
    const temporarilyUnavailable = records
      .filter((r) => r.status === 'INDISPONIVEL_TEMP')
      .slice(0, 40);
    const analyzedAssets = records
      .filter((r) => r.status === 'ANALISADO' || r.status === 'OPORTUNIDADE')
      .sort((a, b) => (b.lastAnalyzedAt ?? 0) - (a.lastAnalyzedAt ?? 0));

    return {
      scanningState,
      totalAssetsDetected: assets.length,
      openAvailableCount: assets.filter((a) => a.isOpen && a.availabilityStatus === 'AVAILABLE').length,
      currentlyAnalyzingAsset: this.currentlyAnalyzingAsset,
      currentlyAnalyzingBatch: [...this.currentlyAnalyzingBatch],
      scannedAssetsCount: analyzedAssets.length,
      opportunitiesFoundCount: opportunities.length,
      executedTradesCount: countTrades(this.userKey),
      temporarilyUnavailableCount: records.filter((r) => r.status === 'INDISPONIVEL_TEMP').length,
      lastAssetCatalogUpdatedAt: this.lastAssetCatalogUpdatedAt,
      lastScanCycleFinishedAt: this.lastScanCycleFinishedAt,
      lastScanDurationMs: this.lastScanDurationMs,
      categoryCounts,
      opportunities: opportunities.slice(0, 25),
      temporarilyUnavailable,
      analyzedAssets: analyzedAssets.slice(0, 40),
    };
  }

  private getCachedSlowSnapshotData(accountMode: AccountMode) {
    const now = Date.now();
    if (
      this.snapshotSlowCache &&
      this.snapshotSlowCache.accountMode === accountMode &&
      now - this.snapshotSlowCache.cachedAtMs < UserBotRuntime.SNAPSHOT_SLOW_CACHE_TTL_MS
    ) {
      return this.snapshotSlowCache;
    }
    const next = {
      cachedAtMs: now,
      accountMode,
      totalTradesCount: countTrades(this.userKey),
      forexPositions: listForexPositions(this.userKey, 80),
      blockedOperations: listBlockedOperations(this.userKey, 80),
      analysisHistory: listAnalysisHistory(this.userKey, 80),
      events: listEventLogs(this.userKey, 80),
      patternStats: getPatternPerformanceStats(this.userKey),
      priceActionLearningStats: getPriceActionLearningStats(this.userKey),
      operationalMemory: listOperationalMemory(this.userKey, 60),
      strategyMetrics: getStrategyPerformanceMetrics(this.userKey, accountMode),
      catalogEntries: listCatalogEntries(this.userKey, { limit: 80 }),
      catalogSummary: getCatalogSummary(this.userKey),
      mhiStats: getMhiStats(this.userKey),
      tradingKnowledge: listTradingKnowledgeEntries(this.userKey, { limit: 40 }),
      marketSeparatedStats: getMarketSeparatedStats(this.userKey, { limit: 60 }),
    };
    this.snapshotSlowCache = next;
    return next;
  }

  private getMergedRecentTrades(recentLimit = 100): TradeRecord[] {
    const recent = listTrades(this.userKey, recentLimit);
    const active = listActiveTrades(this.userKey);
    const merged = new Map<string, TradeRecord>();
    for (const t of [...active, ...recent]) merged.set(t.id, t);
    return Array.from(merged.values()).sort((a, b) => b.openedAt - a.openedAt);
  }

  private getCandleClockMeta() {
    const brokerMs = this.getBrokerClockMs();
    const tfMs = Math.max(60, this.config.timeframeSeconds || 60) * 1000;
    const msIntoCandle = ((brokerMs % tfMs) + tfMs) % tfMs;
    const candleRemainingSec = Math.max(0, Math.ceil((tfMs - msIntoCandle) / 1000));
    return {
      candleRemainingSec,
      brokerClockSynced: this.client.getConnectionStatus() === 'CONNECTED' && brokerMs > 0,
    };
  }

  getLightState(): Partial<SessionSnapshot> {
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
    const trades = this.getMergedRecentTrades(60);
    const syncSnap = this.reconciliation.getStatus();
    const clockMeta = this.getCandleClockMeta();
    return {
      authenticated: true,
      broker: this.client.brokerId,
      connectionStatus: this.client.getConnectionStatus(),
      accountMode: this.client.getAccountMode(),
      balances: this.client.getBalancesList(),
      activeBalance: this.client.getActiveBalance(),
      realAccountConfirmed: this.realAccountConfirmed,
      demoValidated: this.demoValidated,
      botStatus: this.executionManager.getLegacyBotStatusForMarket('BINARY'),
      botStopReason: executionStateSnapshot.lastError ?? this.botStopReason,
      forexBotStatus: this.executionManager.getLegacyBotStatusForMarket('FOREX'),
      forexStopReason: executionStateSnapshot.lastError ?? this.forexStopReason,
      currentlyAnalyzingAsset: this.currentlyAnalyzingAsset,
      forexCurrentlyAnalyzingAsset: this.forexCurrentlyAnalyzingAsset,
      selectedMarket,
      executionStateSnapshot,
      stateVersion: executionStateSnapshot.stateVersion,
      config: syncedConfig,
      riskStats: this.computeRiskStats(),
      forexRiskStats: this.computeForexRiskStats(),
      trades,
      pendingOpportunity: this.pendingOpportunity,
      candleRemainingSec: clockMeta.candleRemainingSec,
      brokerClockSynced: clockMeta.brokerClockSynced,
      syncSeq: syncSnap.seq,
      syncSessionId: syncSnap.sessionId,
      syncEventId: syncSnap.eventId,
      syncSource: syncSnap.source,
      syncUpdatedAt: syncSnap.updatedAt,
      serverTimestamp: this.client.getServerTimestampSec(),
      serverTimestampMs: this.client.getServerTimestampMs
        ? this.client.getServerTimestampMs()
        : this.client.getServerTimestampSec() * 1000,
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
    const accountMode = this.client.getAccountMode();
    const slow = this.getCachedSlowSnapshotData(accountMode);
    const trades = this.getMergedRecentTrades(100);
    const diagnostics = this.computeBotDiagnostics(cachedAssets);
    const syncSnap = this.reconciliation.getStatus();
    const clockMeta = this.getCandleClockMeta();

    return {
      authenticated: true,
      broker: this.client.brokerId,
      userEmail: this.userEmail || userInfo.email,
      userName: this.userName || userInfo.name,
      connectionStatus: this.client.getConnectionStatus(),
      connectionError: null,
      accountMode,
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
      trades,
      totalTradesCount: slow.totalTradesCount,
      forexPositions: slow.forexPositions,
      blockedOperations: slow.blockedOperations,
      analysisHistory: slow.analysisHistory,
      events: slow.events,
      patternStats: slow.patternStats,
      priceActionLearningStats: slow.priceActionLearningStats,
      diagnostics,
      operationalMemory: slow.operationalMemory,
      strategyMetrics: slow.strategyMetrics,
      catalogEntries: slow.catalogEntries,
      catalogSummary: slow.catalogSummary,
      mhiStats: slow.mhiStats,
      mhiSnapshot: this.latestMhiStatus ?? null,
      lastBacktestReport: this.lastBacktestReport,
      pendingOpportunity: this.pendingOpportunity,
      internalEngineStatus: this.applyRuntimeEngineFlags(this.internalEngineStatus),
      appVersion: this.appVersion,
      syncStatus: syncSnap,
      brokerCapabilities: syncSnap.brokerCapabilities,
      entryTiming: this.entrySynchronizer.getSnapshot(this.getBrokerClockMs()),
      tradingKnowledge: slow.tradingKnowledge,
      scannerTelemetry: diagnostics.scannerTelemetry ?? this.computeScannerTelemetry(cachedAssets),
      marketSeparatedStats: slow.marketSeparatedStats,
      activeSignalCards: this.buildActiveSignalCards(trades),
      candleRemainingSec: clockMeta.candleRemainingSec,
      brokerClockSynced: clockMeta.brokerClockSynced,
      syncSeq: syncSnap.seq,
      syncSessionId: syncSnap.sessionId,
      syncEventId: syncSnap.eventId,
      syncSource: syncSnap.source,
      syncUpdatedAt: syncSnap.updatedAt,
      serverTimestamp: this.client.getServerTimestampSec(),
      serverTimestampMs: this.client.getServerTimestampMs
        ? this.client.getServerTimestampMs()
        : this.client.getServerTimestampSec() * 1000,
    };
  }

  private buildActiveSignalCards(recentTradesOverride?: TradeRecord[]): LiveSignalCard[] {
    const brokerMs = this.getBrokerClockMs();
    const syncSnap = this.entrySynchronizer.getSnapshot(brokerMs);
    const cards: LiveSignalCard[] = [];
    const seen = new Set<string>();

    const mapSyncState = (state: string): { state: SignalCardState; label: string } => {
      switch (state) {
        case 'PREPARANDO_PROXIMA_VELA':
          return { state: 'ENTRADA_PREPARADA', label: 'ENTRADA PREPARADA' };
        case 'AGUARDANDO_RECUO':
          return { state: 'A_VALIDAR', label: 'A VALIDAR' };
        case 'ZONA_ENTRADA_IDENTIFICADA':
          return { state: 'OPORTUNIDADE_IDENTIFICADA', label: 'OPORTUNIDADE IDENTIFICADA' };
        case 'ENTRADA_VALIDADA':
          return { state: 'SINAL_CONFIRMADO', label: 'SINAL CONFIRMADO' };
        case 'ORDEM_ENVIADA':
          return { state: 'EXECUTANDO', label: 'EXECUTANDO' };
        case 'OPERACAO_CONFIRMADA':
          return { state: 'OPERACAO_CONFIRMADA', label: 'OPERAÇÃO CONFIRMADA' };
        case 'SINAL_INVALIDADO':
        case 'TEMPO_ENTRADA_ESGOTADO':
          return { state: 'SINAL_CANCELADO', label: 'SINAL CANCELADO' };
        default:
          return { state: 'ANALISANDO', label: 'ANALISANDO' };
      }
    };

    for (const item of [...syncSnap.active, ...syncSnap.recent.slice(0, 8)]) {
      if (seen.has(item.signalId)) continue;
      seen.add(item.signalId);
      const mapped = mapSyncState(item.state);
      cards.push({
        signalId: item.signalId,
        asset: item.asset,
        direction: item.direction,
        strategyId: item.strategyId,
        strategyName: item.strategyName,
        engineLabel: item.opportunityType === 'PROXIMA_VELA' ? 'Abertura M1' : 'Vela Atual',
        timeframeSeconds: item.timeframeSeconds,
        durationMinutes: this.config.durationMinutes,
        state: mapped.state,
        stateLabel: mapped.label,
        plannedEntryTimeMs: item.candleOpenTime ? item.candleOpenTime * 1000 : null,
        rationale: item.detail || 'Sincronizado com o relógio da corretora.',
        score: null,
        brokerOrderId: item.brokerOrderId ?? null,
        executedPrice: item.executedPrice ?? null,
        updatedAt: item.updatedAt || brokerMs,
      });
    }

    const recentTrades = recentTradesOverride ? recentTradesOverride.slice(0, 8) : listTrades(this.userKey, 8);
    for (const t of recentTrades) {
      if (t.signalId && seen.has(t.signalId)) {
        const idx = cards.findIndex((c) => c.signalId === t.signalId);
        if (idx >= 0) {
          if (t.status === 'WIN' || t.status === 'LOSS' || t.status === 'EQUAL') {
            cards[idx].state = 'OPERACAO_CONCLUIDA';
            cards[idx].stateLabel = 'OPERAÇÃO CONCLUÍDA';
          } else if (t.status === 'REJECTED') {
            cards[idx].state = 'ERRO_DE_EXECUCAO';
            cards[idx].stateLabel = 'ERRO DE EXECUÇÃO';
          } else if (t.status === 'OPEN' && t.brokerOrderId) {
            cards[idx].state = 'OPERACAO_CONFIRMADA';
            cards[idx].stateLabel = 'OPERAÇÃO CONFIRMADA';
            cards[idx].brokerOrderId = t.brokerOrderId;
          }
        }
        continue;
      }
      const key = t.signalId || `trade:${t.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const isDone = t.status === 'WIN' || t.status === 'LOSS' || t.status === 'EQUAL';
      const isErr = t.status === 'REJECTED';
      const isOpen = t.status === 'OPEN';
      cards.push({
        signalId: key,
        asset: t.asset,
        direction: t.direction,
        strategyId: t.strategyId ?? null,
        strategyName: t.strategyName || 'Motor Autónomo',
        engineLabel: t.modality ? String(t.modality).toUpperCase() : 'BINARY',
        timeframeSeconds: t.timeframeSeconds ?? this.config.timeframeSeconds,
        durationMinutes: t.durationMinutes,
        state: isDone
          ? 'OPERACAO_CONCLUIDA'
          : isErr
            ? 'ERRO_DE_EXECUCAO'
            : isOpen
              ? 'OPERACAO_CONFIRMADA'
              : 'EXECUTANDO',
        stateLabel: isDone
          ? 'OPERAÇÃO CONCLUÍDA'
          : isErr
            ? 'ERRO DE EXECUÇÃO'
            : isOpen
              ? 'OPERAÇÃO CONFIRMADA'
              : 'EXECUTANDO',
        plannedEntryTimeMs: t.targetCandleOpenTime ? t.targetCandleOpenTime * 1000 : t.openedAt,
        rationale: t.rejectionReason || t.reconciliationNote || 'Operação registada no motor central.',
        score: t.confidenceScore ?? null,
        brokerOrderId: t.brokerOrderId ?? null,
        executedPrice: t.entryPrice ?? null,
        updatedAt: t.closedAt ?? t.openedAt,
      });
    }

    if (this.currentlyAnalyzingAsset && this.executionManager.isRunning('BINARY')) {
      const a = this.latestAnalysis[this.currentlyAnalyzingAsset];
      const liveCardId = `live:${this.currentlyAnalyzingAsset}`;
      if (!seen.has(liveCardId)) {
        const isOpp = a && (a.direction === 'CALL' || a.direction === 'PUT');
        cards.unshift({
          signalId: liveCardId,
          asset: this.currentlyAnalyzingAsset,
          direction: a?.direction ?? 'AGUARDAR',
          strategyId: a?.strategyUsed ?? null,
          strategyName: a?.strategyName || 'Análise Multi-Estratégia',
          engineLabel: 'Motor Principal',
          timeframeSeconds: this.config.timeframeSeconds,
          durationMinutes: this.config.durationMinutes,
          state: isOpp ? 'OPORTUNIDADE_IDENTIFICADA' : 'ANALISANDO',
          stateLabel: isOpp ? 'OPORTUNIDADE IDENTIFICADA' : 'ANALISANDO',
          plannedEntryTimeMs: null,
          rationale:
            a?.priceAction?.explanation?.decisionSummary ||
            a?.rejectionReasons?.[0] ||
            'A avaliar leitura pura de velas e estrutura de mercado.',
          score: a?.confidenceScore ?? null,
          brokerOrderId: null,
          executedPrice: null,
          updatedAt: brokerMs,
        });
      }
    }

    return cards.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 12);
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

  private buildAiAuditExtra() {
    const blocked = listBlockedOperations(this.userKey, 50);
    const executionErrors = blocked
      .filter((b) => b.stage === 'BROKER_REJECTED' || b.rejectionCategory)
      .slice(0, 20)
      .map((b) => ({
        timestamp: b.createdAt,
        asset: b.asset,
        message: b.reason,
        category: b.rejectionCategory ?? null,
      }));
    const syncSnap = this.reconciliation.getStatus();
    const syncIssues: Array<{ timestamp: number; asset: string; status: string; message: string }> = [];
    const unresolvedDivergences = Math.max(0, syncSnap.divergencesDetectedCount - syncSnap.divergencesFixedCount);
    if (
      syncSnap.pendingResultCount > 0 ||
      unresolvedDivergences > 0 ||
      syncSnap.activeAlerts.length > 0 ||
      syncSnap.healthState === 'ERROR' ||
      syncSnap.state === 'DISCONNECTED'
    ) {
      syncIssues.push({
        timestamp: syncSnap.lastSyncedAt ?? Date.now(),
        asset: 'CORRETORA',
        status: syncSnap.state,
        message:
          syncSnap.activeAlerts[0]?.message ||
          `${unresolvedDivergences} divergência(s) · ${syncSnap.pendingResultCount} resultado(s) pendente(s).`,
      });
    }
    return { executionErrors, syncIssues };
  }

  getAiDashboard(environmentFilter: AiEnvironment | 'ALL' = 'ALL'): AiDashboardSnapshot {
    return globalGuanyAiEngine.buildAiDashboardSnapshot(
      this.userKey,
      environmentFilter,
      this.buildAiAuditExtra(),
    );
  }

  async trainAiFromHistory(params?: {
    asset?: string;
    timeframeSeconds?: number;
    durationMinutes?: number;
    candleCount?: number;
  }): Promise<{
    result: ReturnType<typeof globalGuanyAiEngine.trainFromHistoricalCandles>;
    dashboard: AiDashboardSnapshot;
  }> {
    const asset = (params?.asset?.trim() || this.config.activeChartAsset || this.config.selectedAssets[0] || '').trim();
    if (!asset) {
      throw new Error('Selecione um ativo válido para treinar com dados históricos reais.');
    }
    const timeframeSeconds = params?.timeframeSeconds ?? this.config.timeframeSeconds;
    const durationMinutes = params?.durationMinutes ?? this.config.durationMinutes;
    const candleCount = Math.min(1000, Math.max(120, params?.candleCount ?? 400));

    const fetched = await this.client.getCandles(asset, timeframeSeconds, candleCount);
    const assetInfo = this.client.getCachedAssets().find((a) => a.name === asset) ?? null;
    const marketCategory = classifyMarketCategory(asset, assetInfo);

    const result = globalGuanyAiEngine.trainFromHistoricalCandles({
      userKey: this.userKey,
      asset,
      marketCategory,
      timeframeSeconds,
      durationMinutes,
      candles: fetched,
    });
    this.logEvent(
      'success',
      'analysis',
      `[GUANY AI · BACKTEST] Treino histórico real em ${asset} (${timeframeSeconds}s): ${result.processedObservations} velas observadas, treino ${result.trainWinRate}% / validação ${result.valWinRate}%, v${result.modelVersion.version}.`,
    );
    return {
      result,
      dashboard: this.getAiDashboard('ALL'),
    };
  }

  rollbackAiModel(version: number): {
    model: ReturnType<typeof globalGuanyAiEngine.rollbackToModelVersion>;
    dashboard: AiDashboardSnapshot;
  } {
    const model = globalGuanyAiEngine.rollbackToModelVersion(this.userKey, version);
    this.logEvent(
      'warn',
      'analysis',
      `[GUANY AI] Reversão manual aplicada para a versão v${version} (nova versão ativa v${model.version}).`,
    );
    return {
      model,
      dashboard: this.getAiDashboard('ALL'),
    };
  }

  setAiScenarioStatus(scenarioId: string, status: AiPatternStatus): {
    ok: boolean;
    dashboard: AiDashboardSnapshot;
  } {
    const ok = globalGuanyAiEngine.setScenarioStatus(this.userKey, scenarioId, status);
    return {
      ok,
      dashboard: this.getAiDashboard('ALL'),
    };
  }

  createAiBackup(): {
    backup: ReturnType<typeof globalGuanyAiEngine.createDatabaseBackup>;
    dashboard: AiDashboardSnapshot;
  } {
    const backup = globalGuanyAiEngine.createDatabaseBackup(this.userKey);
    this.logEvent(
      backup.status === 'OK' ? 'success' : 'error',
      'analysis',
      backup.status === 'OK'
        ? `[GUANY AI] Cópia de segurança da memória gravada (${(backup.sizeBytes / 1024).toFixed(0)} KB).`
        : `[GUANY AI] Falha na cópia de segurança SQLite: ${backup.errorMessage ?? 'erro desconhecido'}.`,
    );
    return {
      backup,
      dashboard: this.getAiDashboard('ALL'),
    };
  }

  async executeAutoFlowCycleForTest(): Promise<void> {
    const ctx = this.executionManager.getCurrentRunContext();
    if (ctx) {
      await this.runAnalysisCycle(ctx);
    }
  }

  private emitStateUpdate(priority: 'IMMEDIATE' | 'THROTTLED' = 'IMMEDIATE'): void {
    const now = Date.now();
    if (priority === 'IMMEDIATE') {
      if (this.stateEmitTimer) {
        clearTimeout(this.stateEmitTimer);
        this.stateEmitTimer = null;
      }
      this.invalidateSnapshotCache();
      this.lastStateEmitAtMs = now;
      this.executionManager.bumpVersion();
      if (this.listenerCount('stateUpdate') > 0) {
        this.emit('stateUpdate', this.getSnapshot());
      }
      return;
    }

    // Coalesced lightweight delta emit for frequent scan/reconcile ticks
    const elapsed = now - this.lastStateEmitAtMs;
    const flushDelta = () => {
      this.stateEmitTimer = null;
      this.lastStateEmitAtMs = Date.now();
      this.executionManager.bumpVersion();
      if (this.listenerCount('stateDelta') > 0) {
        this.emit('stateDelta', this.getLightState());
      } else if (this.listenerCount('stateUpdate') > 0) {
        this.emit('stateUpdate', this.getSnapshot());
      }
    };

    if (elapsed >= UserBotRuntime.STATE_EMIT_MIN_INTERVAL_MS && !this.stateEmitTimer) {
      flushDelta();
    } else if (!this.stateEmitTimer) {
      const waitMs = Math.max(50, UserBotRuntime.STATE_EMIT_MIN_INTERVAL_MS - elapsed);
      this.stateEmitTimer = setTimeout(flushDelta, waitMs);
    }
  }

  destroy(): void {
    if (this.stateEmitTimer) {
      clearTimeout(this.stateEmitTimer);
      this.stateEmitTimer = null;
    }
    this.snapshotSlowCache = null;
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
      if (runtime.client.getConnectionStatus() === 'DISCONNECTED') continue;
      if (runtime.isEngineRunning(engine)) return true;
    }
    return false;
  }

  registerRuntime(runtime: UserBotRuntime): void {
    for (const [token, existing] of this.runtimes.entries()) {
      if (existing.userKey === runtime.userKey) {
        existing.destroy();
        this.runtimes.delete(token);
      }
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
