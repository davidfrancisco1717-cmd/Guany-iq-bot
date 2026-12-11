import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type {
  AccountMode,
  AssetAvailabilityStatus,
  AssetMarketInfo,
  AssetSelectionMode,
  BacktestReport,
  BlockedOperationRecord,
  BlockedOperationStage,
  BotConfig,
  BotDiagnostics,
  BotStatus,
  Candle,
  ConcreteStrategyId,
  EventLogItem,
  ExecutionLifecycleRecord,
  ExecutionStage,
  ForexCfdConfig,
  ForexDirection,
  ForexIntelligenceAnalysis,
  ForexPositionRecord,
  ForexRiskStats,
  MarketModality,
  PairDiagnosticEntry,
  RejectionCategory,
  RiskStats,
  SessionSnapshot,
  StrategyId,
  TradeDirection,
  TradeRecord,
  TradeSignalAnalysis,
  TradingEngineMode,
} from '../../shared/types.ts';
import {
  DEFAULT_FOREX_CONFIG,
  getBotConfig,
  getPatternPerformanceStats,
  getStrategyPerformanceMetrics,
  insertAnalysisHistory,
  insertBlockedOperation,
  insertEventLog,
  insertForexPosition,
  insertOperationalMemory,
  insertTrade,
  listAnalysisHistory,
  listBlockedOperations,
  listEventLogs,
  listForexPositions,
  listOperationalMemory,
  listTrades,
  saveBotConfig,
  updateAnalysisOutcomeByTradeId,
  updateForexPosition,
  updateOperationalMemoryByTradeId,
  updateSessionFlags,
  updateTradeResult,
} from '../db/database.ts';
import type { BrokerClient, BrokerForexPositionUpdate, OrderSettlement } from '../broker/BrokerClient.ts';
import {
  classifyRejectionReason,
  formatRejectionCategory,
  isUnavailableRejectionCategory,
} from '../broker/rejectionClassifier.ts';
import { runCandleBacktest } from './BacktestEngine.ts';
import { analyzeForexCfdMarket, calculateForexPositionVolume } from './ForexCfdEngine.ts';
import { analyzeMarketCandles } from './TechnicalAnalysis.ts';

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

  private botStatus: BotStatus = 'STOPPED';
  private botStopReason: string | null = null;
  private forexBotStatus: BotStatus = 'STOPPED';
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
  private loopTimer: NodeJS.Timeout | null = null;
  private forexLoopTimer: NodeJS.Timeout | null = null;
  private settlementTimer: NodeJS.Timeout | null = null;
  private forexPositionsTimer: NodeJS.Timeout | null = null;
  private assetRefreshTimer: NodeJS.Timeout | null = null;
  private cycleBusy = false;
  private forexCycleBusy = false;
  private startLock = false;
  private forexStartLock = false;
  private assetCooldownUntil = new Map<string, number>();
  private forexCooldownUntil = new Map<string, number>();
  private lastAvailabilitySignature = new Map<string, string>();
  private lastBlockedRecordAt = new Map<string, number>();
  private lastEventThrottleAt = new Map<string, number>();
  private pairDiagnosticsMap = new Map<string, PairDiagnosticEntry>();
  private recentLifecycle: ExecutionLifecycleRecord[] = [];
  private lastBacktestReport: BacktestReport | null = null;
  private isDuplicateEngineActive?: (engine: TradingEngineMode) => boolean;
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
    isDuplicateEngineActive?: (engine: TradingEngineMode) => boolean;
  }) {
    super();
    this.rawToken = params.rawToken;
    this.userKey = params.userKey;
    this.userEmail = params.userEmail;
    this.userName = params.userName;
    this.realAccountConfirmed = params.realAccountConfirmed;
    this.demoValidated = params.demoValidated;
    this.client = params.client;
    this.isDuplicateEngineActive = params.isDuplicateEngineActive;
    this.config = getBotConfig(this.userKey);

    this.attachClientListeners();
    this.startSettlementWatcher();
    this.startForexPositionsWatcher();
    this.startAssetAvailabilityWatcher();
  }

  isEngineRunning(engine: TradingEngineMode): boolean {
    return engine === 'FOREX_CFD'
      ? this.forexBotStatus === 'RUNNING' || this.forexLoopTimer !== null
      : this.botStatus === 'RUNNING' || this.loopTimer !== null;
  }

  private attachClientListeners(): void {
    this.client.on('status', (status) => {
      if (status === 'RECONNECTING') {
        this.logEvent('warn', 'broker', `Ligação à ${this.client.brokerLabel} instável. A tentar reconexão segura...`);
      } else if (status === 'CONNECTED') {
        this.logEvent('success', 'broker', `Sessão WebSocket ${this.client.brokerLabel} ativa e sincronizada.`);
      } else if (status === 'DISCONNECTED') {
        if (this.botStatus === 'RUNNING') {
          this.botStatus = 'PAUSED';
          this.botStopReason = 'Ligação com a corretora interrompida.';
          this.stopLoop();
        }
        if (this.forexBotStatus === 'RUNNING') {
          this.forexBotStatus = 'PAUSED';
          this.forexStopReason = 'Ligação com a corretora interrompida.';
          this.stopForexLoop();
        }
      }
      this.emitStateUpdate();
    });

    this.client.on('reconnected', () => {
      this.logEvent('success', 'broker', `Reconexão com a ${this.client.brokerLabel} restabelecida.`);
      void this.refreshAndTrackAssets(true);
      void this.primeChartCandles();
      void this.primeForexCandles();
      void this.client.refreshForexPositions();
      this.emitStateUpdate();
    });

    this.client.on('brokerError', (msg: string) => {
      this.logEvent('error', 'broker', `Erro da corretora: ${msg}`);
      this.emitStateUpdate();
    });

    this.client.on('balancesUpdated', () => {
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
          if (last.from === candle.from) {
            list[list.length - 1] = candle;
          } else if (candle.from > last.from) {
            list.push(candle);
            if (list.length > 140) list.shift();
          }
          this.chartCandles[asset] = list;

          if (asset === this.config.activeChartAsset) {
            this.latestAnalysis[asset] = analyzeMarketCandles({
              asset,
              candles: list,
              timeframeSeconds: this.config.timeframeSeconds,
              durationMinutes: this.config.durationMinutes,
              minConfidence: this.config.minConfidence,
              serverTimestampSec: this.client.getServerTimestampSec(),
              commandCandleThresholds: this.config.commandCandleThresholds,
            });
            this.emit('candleUpdate', {
              asset,
              candle,
              analysis: this.latestAnalysis[asset],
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
            this.latestForexAnalysis[asset] = analyzeForexCfdMarket({
              asset,
              candles: fxList,
              timeframeSeconds: fxCfg.timeframeSeconds,
              forexConfig: fxCfg,
              serverTimestampSec: this.client.getServerTimestampSec(),
              commandCandleThresholds: this.config.commandCandleThresholds,
            });
            this.emitStateUpdate();
          }
        }
      }
    });

    this.client.on('orderSettled', (settlement: OrderSettlement) => {
      this.handleOrderSettlement(settlement);
    });

    this.client.on('forexPositionUpdated', (update: BrokerForexPositionUpdate) => {
      this.handleBrokerForexPositionUpdate(update);
    });
  }

  private startSettlementWatcher(): void {
    // Fallback active polling via api_game_betinfo for any OPEN trade past its expiration
    this.settlementTimer = setInterval(async () => {
      if (this.client.getConnectionStatus() !== 'CONNECTED') return;
      const trades = listTrades(this.userKey, 40);
      const now = Date.now();
      const openExpired = trades.filter(
        (t) =>
          t.status === 'OPEN' &&
          t.brokerOrderId &&
          now >= t.openedAt + t.durationMinutes * 60_000 + 4_000,
      );

      for (const trade of openExpired) {
        if (!trade.brokerOrderId) continue;
        const settled = await this.client.queryBetInfo(trade.brokerOrderId);
        if (settled) {
          this.handleOrderSettlement(settled);
        }
      }
    }, 5000);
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

  private handleOrderSettlement(settlement: OrderSettlement): void {
    const trades = listTrades(this.userKey, 80);
    const matching = trades.find(
      (t) => t.brokerOrderId === settlement.orderId && t.status === 'OPEN',
    );
    if (!matching) return;

    updateTradeResult(matching.id, {
      status: settlement.status,
      profit: settlement.profit,
      closePrice: settlement.closePrice,
      closedAt: Date.now(),
    });
    updateAnalysisOutcomeByTradeId(matching.id, settlement.status);
    updateOperationalMemoryByTradeId(matching.id, {
      outcome: settlement.status,
      profit: settlement.profit,
      executionStage: 'OPERACAO_EXECUTADA',
    });
    this.pushLifecycleEvent({
      asset: matching.asset,
      stage: 'OPERACAO_EXECUTADA',
      modality: 'unknown',
      strategyId: this.latestAnalysis[matching.asset]?.strategyUsed ?? null,
      direction: matching.direction,
      orderId: matching.brokerOrderId,
      message: `Operação #${matching.brokerOrderId} liquidada (${settlement.status}: ${settlement.profit >= 0 ? '+' : ''}${settlement.profit.toFixed(2)}).`,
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
        ? `GANHO (+${settlement.profit.toFixed(2)})`
        : settlement.status === 'EQUAL'
        ? 'EMPATE (0.00)'
        : `PERDA (${settlement.profit.toFixed(2)})`;

    this.logEvent(
      settlement.status === 'WIN' ? 'success' : settlement.status === 'EQUAL' ? 'info' : 'warn',
      'trade',
      `Operação #${matching.brokerOrderId} em ${matching.asset} encerrada: ${label}.`,
    );

    void this.client.refreshBalances();
    this.evaluateRiskLimitsAfterSettlement();
    this.emitStateUpdate();
  }

  private evaluateRiskLimitsAfterSettlement(): void {
    if (this.botStatus !== 'RUNNING') return;
    const stats = this.computeRiskStats();

    if (stats.dailyProfitLoss <= -this.config.dailyLossLimit) {
      this.botStatus = 'STOPPED';
      this.botStopReason = `Limite de perda diária atingido (${stats.dailyProfitLoss.toFixed(2)}).`;
      this.stopLoop();
      this.logEvent('error', 'risk', this.botStopReason);
      return;
    }

    if (stats.dailyProfitLoss >= this.config.dailyProfitTarget) {
      this.botStatus = 'STOPPED';
      this.botStopReason = `Meta de ganho diário atingida (+${stats.dailyProfitLoss.toFixed(2)}).`;
      this.stopLoop();
      this.logEvent('success', 'risk', this.botStopReason);
      return;
    }

    if (stats.totalTradesToday >= this.config.maxDailyTrades) {
      this.botStatus = 'STOPPED';
      this.botStopReason = `Número máximo de operações diárias (${this.config.maxDailyTrades}) atingido.`;
      this.stopLoop();
      this.logEvent('warn', 'risk', this.botStopReason);
      return;
    }

    if (stats.consecutiveLosses >= this.config.maxConsecutiveLosses) {
      this.botStatus = 'PAUSED';
      this.botStopReason = `Pausa automática após ${stats.consecutiveLosses} perdas consecutivas.`;
      this.stopLoop();
      this.logEvent('warn', 'risk', this.botStopReason);
    }
  }

  async primeChartCandles(assetOverride?: string): Promise<void> {
    if (this.client.getConnectionStatus() !== 'CONNECTED') return;
    const targetAsset = assetOverride || this.config.activeChartAsset;
    try {
      const candles = await this.client.getCandles(targetAsset, this.config.timeframeSeconds, 120);
      this.chartCandles[targetAsset] = candles;
      this.client.subscribeCandles(targetAsset, this.config.timeframeSeconds);
      const analysis = analyzeMarketCandles({
        asset: targetAsset,
        candles,
        timeframeSeconds: this.config.timeframeSeconds,
        durationMinutes: this.config.durationMinutes,
        minConfidence: this.config.minConfidence,
        serverTimestampSec: this.client.getServerTimestampSec(),
        commandCandleThresholds: this.config.commandCandleThresholds,
        preferredStrategy: this.config.preferredStrategy ?? 'AUTO',
        strategyMemoryBonus: this.computeStrategyMemoryBonus(),
      });
      this.latestAnalysis[targetAsset] = analysis;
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
      this.latestForexAnalysis[targetAsset] = analyzeForexCfdMarket({
        asset: targetAsset,
        candles,
        timeframeSeconds: fxCfg.timeframeSeconds,
        forexConfig: fxCfg,
        serverTimestampSec: this.client.getServerTimestampSec(),
        commandCandleThresholds: this.config.commandCandleThresholds,
      });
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

    const nextTradingMode: TradingEngineMode =
      partial.tradingMode === 'FOREX_CFD'
        ? 'FOREX_CFD'
        : partial.tradingMode === 'BINARY'
          ? 'BINARY'
          : (this.config.tradingMode ?? 'BINARY');

    const nextSelectionMode: AssetSelectionMode =
      partial.assetSelectionMode === 'AUTO'
        ? 'AUTO'
        : partial.assetSelectionMode === 'MANUAL'
          ? 'MANUAL'
          : (this.config.assetSelectionMode ?? 'MANUAL');

    const validStrategies: StrategyId[] = [
      'AUTO',
      'LOGICA_DO_PRECO',
      'PRIMEIRO_REGISTO',
      'DUPLA_POSICAO',
      'VELA_DE_COMANDO',
      'SMC_ESTRUTURA_LIQUIDEZ',
      'ROMPIMENTO_RETESTE',
      'TENDENCIA_CONFIRMACAO',
      'WYCKOFF',
    ];
    const nextPreferredStrategy: StrategyId = validStrategies.includes(
      partial.preferredStrategy as StrategyId,
    )
      ? (partial.preferredStrategy as StrategyId)
      : (this.config.preferredStrategy ?? 'AUTO');

    const next: BotConfig = {
      ...this.config,
      ...partial,
      tradingMode: nextTradingMode,
      assetSelectionMode: nextSelectionMode,
      preferredStrategy: nextPreferredStrategy,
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
      durationMinutes: [1, 2, 5, 15].includes(Number(partial.durationMinutes ?? this.config.durationMinutes))
        ? Number(partial.durationMinutes ?? this.config.durationMinutes)
        : 1,
      timeframeSeconds: [60, 120, 300].includes(Number(partial.timeframeSeconds ?? this.config.timeframeSeconds))
        ? Number(partial.timeframeSeconds ?? this.config.timeframeSeconds)
        : 60,
      cooldownSeconds: Math.max(0, Math.min(3600, Math.round(Number(partial.cooldownSeconds ?? this.config.cooldownSeconds ?? 60)))),
      maxExposureAmount: Math.max(
        1,
        Number(partial.maxExposureAmount ?? this.config.maxExposureAmount ?? 10),
      ),
      commandCandleThresholds: nextThresholds,
      forexConfig: nextFx,
    };

    if (!Array.isArray(next.selectedAssets) || next.selectedAssets.length === 0) {
      next.selectedAssets = [next.activeChartAsset];
    }

    const chartChanged =
      next.activeChartAsset !== this.config.activeChartAsset ||
      next.timeframeSeconds !== this.config.timeframeSeconds;
    const forexChanged =
      nextFx.activeForexAsset !== baseFx.activeForexAsset ||
      nextFx.timeframeSeconds !== baseFx.timeframeSeconds;

    this.config = next;
    saveBotConfig(this.userKey, next);
    this.logEvent('info', 'risk', 'Configurações do robô e gestão de risco atualizadas.');

    if (chartChanged) {
      void this.primeChartCandles(next.activeChartAsset);
    }
    if (forexChanged || nextTradingMode === 'FOREX_CFD') {
      void this.primeForexCandles(nextFx.activeForexAsset);
    }
    this.emitStateUpdate();
    return next;
  }

  switchAccount(mode: AccountMode, confirmRealPhrase?: string, balanceId?: number): void {
    if (this.botStatus === 'RUNNING' || this.forexBotStatus === 'RUNNING') {
      throw new Error('Pare o robô ativo antes de alternar o modo de conta.');
    }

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

  startBot(): void {
    if (
      this.startLock ||
      this.botStatus === 'RUNNING' ||
      this.loopTimer !== null ||
      this.isDuplicateEngineActive?.('BINARY')
    ) {
      this.logEventThrottled(
        'duplicate_start:BINARY',
        10_000,
        'warn',
        'risk',
        'MOTOR JÁ EM EXECUÇÃO: pedido duplicado para iniciar o Robô Binárias ignorado (instância única ativa).',
      );
      throw new Error(
        'MOTOR JÁ EM EXECUÇÃO: já existe uma instância ativa do Robô Binárias para este utilizador.',
      );
    }

    this.startLock = true;
    try {
      if (this.client.getConnectionStatus() !== 'CONNECTED') {
        throw new Error(`Aguarde a ligação WebSocket ativa com a ${this.client.brokerLabel} antes de iniciar o robô.`);
      }

      if (this.client.getAccountMode() === 'REAL') {
        if (!this.demoValidated || !this.realAccountConfirmed) {
          throw new Error('Conta REAL bloqueada: exige validação prévia em DEMO e confirmação explícita.');
        }
      }

      const stats = this.computeRiskStats();
      if (stats.dailyProfitLoss <= -this.config.dailyLossLimit) {
        throw new Error('Limite de perda diária já atingido hoje. Ajuste o limite ou aguarde o próximo dia.');
      }
      if (stats.dailyProfitLoss >= this.config.dailyProfitTarget) {
        throw new Error('Meta de ganho diário já atingida hoje.');
      }
      if (stats.totalTradesToday >= this.config.maxDailyTrades) {
        throw new Error('Limite máximo de operações diárias atingido.');
      }

      const activeBal = this.client.getActiveBalance();
      if (this.client.getAccountMode() === 'TOURNAMENT' && (!activeBal || activeBal.mode !== 'TOURNAMENT')) {
        throw new Error('Nenhuma conta de torneio inscrita selecionada na corretora.');
      }
      if (!activeBal || activeBal.amount < this.config.stakeAmount) {
        throw new Error(
          this.client.getAccountMode() === 'TOURNAMENT'
            ? 'Saldo insuficiente no torneio selecionado para o valor por operação configurado.'
            : 'Saldo insuficiente na conta selecionada para o valor por operação configurado.',
        );
      }

      this.botStatus = 'RUNNING';
      this.botStopReason = null;
      this.logEvent(
        'success',
        'risk',
        `Robô Binárias iniciado em modo ${this.client.getAccountMode()} (entrada fixa: ${this.config.stakeAmount} ${activeBal.currency}, duração: ${this.config.durationMinutes}m).`,
      );

      this.stopLoop();
      void this.runAnalysisCycle();
      this.loopTimer = setInterval(() => {
        void this.runAnalysisCycle();
      }, 12_000);
      this.emitStateUpdate();
    } finally {
      this.startLock = false;
    }
  }

  pauseBot(): void {
    this.botStatus = 'PAUSED';
    this.botStopReason = 'Pausado manualmente pelo utilizador.';
    this.stopLoop();
    this.logEvent('warn', 'risk', 'Robô Binárias pausado. Nenhuma nova operação será aberta.');
    this.emitStateUpdate();
  }

  stopBot(): void {
    this.botStatus = 'STOPPED';
    this.botStopReason = 'Parado manualmente pelo utilizador.';
    this.currentlyAnalyzingAsset = null;
    this.stopLoop();
    this.logEvent('info', 'risk', 'Robô Binárias parado. Abertura de novas operações interrompida imediatamente.');
    this.emitStateUpdate();
  }

  startForexBot(): void {
    if (
      this.forexStartLock ||
      this.forexBotStatus === 'RUNNING' ||
      this.forexLoopTimer !== null ||
      this.isDuplicateEngineActive?.('FOREX_CFD')
    ) {
      this.logEventThrottled(
        'duplicate_start:FOREX_CFD',
        10_000,
        'warn',
        'risk',
        'MOTOR JÁ EM EXECUÇÃO: pedido duplicado para iniciar o Motor Forex CFD ignorado (instância única ativa).',
      );
      throw new Error(
        'MOTOR JÁ EM EXECUÇÃO: já existe uma instância ativa do Motor Forex CFD para este utilizador.',
      );
    }

    this.forexStartLock = true;
    try {
      if (this.client.getConnectionStatus() !== 'CONNECTED') {
        throw new Error(`Aguarde a ligação WebSocket ativa com a ${this.client.brokerLabel} antes de iniciar o motor Forex CFD.`);
      }

      if (this.client.getAccountMode() === 'TOURNAMENT') {
        throw new Error(
          'As contas de torneio operam exclusivamente em Opções Binárias. Alterne para DEMO ou REAL para operar Forex CFD.',
        );
      }

      if (this.client.getAccountMode() === 'REAL') {
        if (!this.demoValidated || !this.realAccountConfirmed) {
          throw new Error('Conta REAL bloqueada: exige validação prévia em DEMO e confirmação explícita.');
        }
      }

      const fxCfg = this.config.forexConfig ?? DEFAULT_FOREX_CONFIG;
      const stats = this.computeForexRiskStats();
      if (stats.dailyProfitLoss <= -fxCfg.dailyLossLimit) {
        throw new Error('Limite de perda diária Forex CFD já atingido hoje.');
      }
      if (stats.dailyProfitLoss >= fxCfg.dailyProfitTarget) {
        throw new Error('Meta de ganho diário Forex CFD já atingida hoje.');
      }
      if (stats.totalTradesToday >= fxCfg.maxDailyTrades) {
        throw new Error('Limite máximo de operações Forex CFD diárias atingido.');
      }

      const activeBal = this.client.getActiveBalance();
      const volCheck = calculateForexPositionVolume({
        balanceAmount: activeBal?.amount ?? 0,
        dailyLossRemaining: stats.dailyLossRemaining,
        forexConfig: fxCfg,
      });
      if (!activeBal || !volCheck.allowed || activeBal.amount < volCheck.volume) {
        throw new Error(volCheck.reason || 'Saldo insuficiente para operar Forex CFD com os parâmetros definidos.');
      }

      this.forexBotStatus = 'RUNNING';
      this.forexStopReason = null;
      this.logEvent(
        'success',
        'risk',
        `Motor Forex CFD iniciado em modo ${this.client.getAccountMode()} (volume base: ${volCheck.volume.toFixed(2)} ${activeBal.currency}, alavancagem ${fxCfg.leverage}x).`,
      );

      this.stopForexLoop();
      void this.runForexAnalysisCycle();
      this.forexLoopTimer = setInterval(() => {
        void this.runForexAnalysisCycle();
      }, 12_000);
      this.emitStateUpdate();
    } finally {
      this.forexStartLock = false;
    }
  }

  pauseForexBot(): void {
    this.forexBotStatus = 'PAUSED';
    this.forexStopReason = 'Motor Forex CFD pausado manualmente pelo utilizador.';
    this.stopForexLoop();
    this.logEvent('warn', 'risk', 'Motor Forex CFD pausado. Posições abertas continuam monitorizadas.');
    this.emitStateUpdate();
  }

  stopForexBot(): void {
    this.forexBotStatus = 'STOPPED';
    this.forexStopReason = 'Motor Forex CFD parado manualmente pelo utilizador.';
    this.forexCurrentlyAnalyzingAsset = null;
    this.stopForexLoop();
    this.logEvent('info', 'risk', 'Motor Forex CFD parado.');
    this.emitStateUpdate();
  }

  emergencyStop(): void {
    this.botStatus = 'EMERGENCY_STOP';
    this.botStopReason = 'Paragem de emergência acionada.';
    this.currentlyAnalyzingAsset = null;
    this.stopLoop();

    this.forexBotStatus = 'EMERGENCY_STOP';
    this.forexStopReason = 'Paragem de emergência acionada.';
    this.forexCurrentlyAnalyzingAsset = null;
    this.stopForexLoop();

    this.logEvent('error', 'risk', 'PARAGEM DE EMERGÊNCIA acionada! Motores Binárias e Forex CFD bloqueados.');
    this.emitStateUpdate();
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

  private selectCandidateAssetsForCycle(assetsMeta: AssetMarketInfo[]): string[] {
    const minPayout = this.config.minPayoutPercent ?? 75;
    const allowDigital = this.config.allowDigitalFallback ?? true;
    const dur = this.config.durationMinutes;
    const now = Date.now();
    const activeBal = this.client.getActiveBalance();

    if (this.config.assetSelectionMode !== 'AUTO') {
      return this.config.selectedAssets;
    }

    const openAssets = assetsMeta.filter((a) => {
      if (!a.isOpen || a.availabilityStatus !== 'AVAILABLE') return false;
      const cooldownUntil = this.assetCooldownUntil.get(a.name) ?? 0;
      if (now < cooldownUntil) return false;

      const turboExps =
        a.turboSupportedExpirations !== undefined
          ? a.turboSupportedExpirations
          : [1, 2, 3, 4, 5];
      const binaryExps =
        a.binarySupportedExpirations && a.binarySupportedExpirations.length > 0
          ? a.binarySupportedExpirations
          : [15, 30, 45, 60];
      const digitalExps =
        a.digitalSupportedExpirations && a.digitalSupportedExpirations.length > 0
          ? a.digitalSupportedExpirations
          : [1, 5, 15];

      const turboDeadtimeOk =
        a.turboDeadtimeSeconds === undefined ||
        a.turboDeadtimeSeconds === null ||
        a.turboDeadtimeSeconds < dur * 60;

      const matchesDuration =
        this.client.brokerId === 'QUOTEX'
          ? a.binaryOpen === true &&
            (a.supportedExpirations && a.supportedExpirations.length > 0
              ? a.supportedExpirations.includes(dur)
              : true)
          : (dur <= 5 && a.turboOpen === true && turboDeadtimeOk && turboExps.includes(dur)) ||
            (dur > 5 && a.binaryOpen === true && binaryExps.includes(dur)) ||
            (allowDigital && [1, 5, 15].includes(dur) && a.digitalOpen === true && digitalExps.includes(dur));

      if (!matchesDuration) return false;
      if (a.minAmount && this.config.stakeAmount < a.minAmount) return false;
      if (a.maxAmount && this.config.stakeAmount > a.maxAmount) return false;
      if (activeBal && Number.isFinite(activeBal.amount) && activeBal.amount < this.config.stakeAmount) {
        return false;
      }
      return true;
    });

    // Record closed/suspended/unsupported selected assets cleanly in diagnostics so operator sees why they were skipped
    for (const sel of this.config.selectedAssets) {
      const m = assetsMeta.find((a) => a.name === sel);
      if (m && (!m.isOpen || m.availabilityStatus !== 'AVAILABLE')) {
        this.upsertPairDiagnostic(sel, m, this.latestAnalysis[sel] ?? null, m.availabilityReason || 'Ativo fechado');
      } else if (m && !openAssets.some((o) => o.name === sel)) {
        const cooldownUntil = this.assetCooldownUntil.get(sel) ?? 0;
        if (now < cooldownUntil) {
          const remSec = Math.max(1, Math.ceil((cooldownUntil - now) / 1000));
          this.upsertPairDiagnostic(
            sel,
            m,
            this.latestAnalysis[sel] ?? null,
            `DEADTIME ATIVO (${remSec}s restantes)`,
          );
        } else {
          this.upsertPairDiagnostic(
            sel,
            m,
            this.latestAnalysis[sel] ?? null,
            `EXPIRAÇÃO NÃO SUPORTADA: ${dur}m indisponível em ${sel}.`,
          );
        }
      }
    }

    const preferredPool = openAssets.filter((a) => (a.payoutPercent ?? 0) >= minPayout);
    const pool = preferredPool.length > 0 ? preferredPool : openAssets;

    const sorted = [...pool].sort((a, b) => {
      const payoutDiff = (b.payoutPercent ?? 0) - (a.payoutPercent ?? 0);
      if (Math.abs(payoutDiff) >= 5) return payoutDiff;
      const aSelected = this.config.selectedAssets.includes(a.name) ? 1 : 0;
      const bSelected = this.config.selectedAssets.includes(b.name) ? 1 : 0;
      return bSelected - aSelected;
    });

    const selectedList = sorted.slice(0, 10).map((a) => a.name);
    if (selectedList.length === 0) {
      this.logEventThrottled(
        'auto:no_compatible_assets',
        60_000,
        'warn',
        'risk',
        `[Modo Automático] Nenhum ativo aberto e compatível com expiração ${dur}m (e sem deadtime ativo) disponível na ${this.client.brokerLabel} neste momento.`,
      );
      return [];
    }
    return selectedList;
  }

  private async runAnalysisCycle(): Promise<void> {
    if (this.cycleBusy || this.botStatus !== 'RUNNING') return;
    if (this.client.getConnectionStatus() !== 'CONNECTED') return;

    this.cycleBusy = true;
    try {
      const assetsMeta = await this.refreshAndTrackAssets(true);
      const allowDigital = this.config.allowDigitalFallback ?? true;
      const isAutoSelection = this.config.assetSelectionMode === 'AUTO';
      const scanList = this.selectCandidateAssetsForCycle(assetsMeta);
      const memoryBonus = this.computeStrategyMemoryBonus();

      const validAutoCandidates: Array<{
        asset: string;
        analysis: TradeSignalAnalysis;
        assetInfo: AssetMarketInfo | undefined;
        modality: MarketModality | 'unknown';
        rankScore: number;
      }> = [];

      for (const asset of scanList) {
        if (this.botStatus !== 'RUNNING') break;

        const assetInfoFromMeta = assetsMeta.find((a) => a.name === asset);
        const cooldownUntil = this.assetCooldownUntil.get(asset) ?? 0;
        if (Date.now() < cooldownUntil) {
          const remSec = Math.max(1, Math.ceil((cooldownUntil - Date.now()) / 1000));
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
        const preCheck = await this.client.verifyAssetAvailability(
          asset,
          this.config.durationMinutes,
          { allowDigitalFallback: allowDigital, amount: this.config.stakeAmount },
        );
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
        try {
          candles = await this.client.getCandles(asset, this.config.timeframeSeconds, 120);
          this.chartCandles[asset] = candles;
          this.client.subscribeCandles(asset, this.config.timeframeSeconds);
        } catch (err) {
          const msg = `Falha ao obter velas reais de ${asset}: ${err instanceof Error ? err.message : String(err)}`;
          this.upsertPairDiagnostic(asset, assetInfo, null, msg);
          this.logEvent('warn', 'analysis', msg);
          continue;
        }

        const analysis = analyzeMarketCandles({
          asset,
          candles,
          timeframeSeconds: this.config.timeframeSeconds,
          durationMinutes: this.config.durationMinutes,
          minConfidence: this.config.minConfidence,
          serverTimestampSec: this.client.getServerTimestampSec(),
          commandCandleThresholds: this.config.commandCandleThresholds,
          preferredStrategy: this.config.preferredStrategy ?? 'AUTO',
          strategyMemoryBonus: memoryBonus,
        });
        this.latestAnalysis[asset] = analysis;
        this.upsertPairDiagnostic(asset, assetInfo, analysis);

        if (!analysis.dataFresh) {
          this.logEvent(
            'warn',
            'analysis',
            `${asset}: Velas desatualizadas ou incompletas — entrada bloqueada por segurança.`,
          );
          continue;
        }

        if (analysis.direction === 'AGUARDAR') {
          this.lifecycleCounters.signalsRejected += 1;
          const historyMeta = this.extractLogicHistoryMeta(analysis);
          insertAnalysisHistory(this.userKey, {
            id: crypto.randomUUID(),
            asset,
            timeframeSeconds: this.config.timeframeSeconds,
            durationMinutes: this.config.durationMinutes,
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
            this.logEvent(
              'info',
              'analysis',
              `${asset} [${analysis.strategyName || 'Motor'}]: NÃO ENTRAR (${analysis.confidenceScore}/100) — ${analysis.rejectionReasons[0] || 'Critérios sem confirmação.'}`,
            );
          }
          continue;
        }

        const modality: MarketModality | 'unknown' =
          preCheck.optionType === 'turbo' ||
          preCheck.optionType === 'binary' ||
          preCheck.optionType === 'digital'
            ? preCheck.optionType
            : 'unknown';

        this.pushLifecycleEvent({
          asset,
          stage: 'SINAL_IDENTIFICADO',
          modality,
          strategyId: analysis.strategyUsed ?? null,
          direction: analysis.direction,
          message: `Sinal ${analysis.direction} (${analysis.confidenceScore}/100) via ${analysis.strategyName || analysis.strategyUsed} em ${modality.toUpperCase()}.`,
        });

        if (isAutoSelection) {
          const payoutBonus = ((preCheck.payoutPercent ?? assetInfo?.payoutPercent ?? 75) - 70) * 0.25;
          const memBonus = analysis.strategyUsed ? (memoryBonus[analysis.strategyUsed] ?? 0) : 0;
          validAutoCandidates.push({
            asset,
            analysis,
            assetInfo,
            modality,
            rankScore: analysis.confidenceScore + payoutBonus + memBonus,
          });
          continue;
        }

        const execOutcome = await this.executeValidatedBinaryCandidate({
          asset,
          analysis,
          assetInfo,
          modality,
        });
        if (execOutcome === 'STOP') break;
      }

      if (isAutoSelection && validAutoCandidates.length > 0 && this.botStatus === 'RUNNING') {
        validAutoCandidates.sort((a, b) => b.rankScore - a.rankScore);
        for (const candidate of validAutoCandidates) {
          if (this.botStatus !== 'RUNNING') break;
          const execOutcome = await this.executeValidatedBinaryCandidate({
            asset: candidate.asset,
            analysis: candidate.analysis,
            assetInfo: candidate.assetInfo,
            modality: candidate.modality,
          });
          if (execOutcome === 'STOP') break;
          if (execOutcome === 'EXECUTED') {
            if (this.config.activeChartAsset !== candidate.asset) {
              this.config.activeChartAsset = candidate.asset;
              saveBotConfig(this.userKey, this.config);
              this.logEvent(
                'info',
                'analysis',
                `[Modo Automático] Par selecionado automaticamente: ${candidate.asset} (${candidate.analysis.strategyName} · ${candidate.analysis.confidenceScore}/100 · Payout ${candidate.assetInfo?.payoutPercent ?? '—'}%).`,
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

  private async executeValidatedBinaryCandidate(params: {
    asset: string;
    analysis: TradeSignalAnalysis;
    assetInfo: AssetMarketInfo | undefined;
    modality: MarketModality | 'unknown';
  }): Promise<'EXECUTED' | 'PRE_ORDER_BLOCKED' | 'BROKER_REJECTED' | 'RISK_SKIPPED' | 'STOP'> {
    const { asset, analysis, assetInfo } = params;
    if (analysis.direction !== 'CALL' && analysis.direction !== 'PUT') return 'RISK_SKIPPED';
    const allowDigital = this.config.allowDigitalFallback ?? true;

    // Verify risk limits immediately before placing real order
    const stats = this.computeRiskStats();
    const openExposure = listTrades(this.userKey, 40)
      .filter((t) => t.status === 'OPEN' && t.accountMode === this.client.getAccountMode())
      .reduce((acc, t) => acc + t.amount, 0);
    const maxExposure =
      this.config.maxExposureAmount ??
      Math.max(this.config.stakeAmount * this.config.maxConcurrentTrades, 10);

    if (stats.openTradesCount >= this.config.maxConcurrentTrades) {
      this.logEvent(
        'warn',
        'risk',
        `Sinal ${analysis.direction} em ${asset} ignorado: limite de ${this.config.maxConcurrentTrades} operações simultâneas atingido.`,
      );
      return 'STOP';
    }
    if (openExposure + this.config.stakeAmount > maxExposure) {
      this.logEvent(
        'warn',
        'risk',
        `Sinal ${analysis.direction} em ${asset} ignorado: exposição aberta (${openExposure.toFixed(2)}) + entrada excede o limite de exposição (${maxExposure.toFixed(2)}).`,
      );
      return 'STOP';
    }
    if (stats.totalTradesToday >= this.config.maxDailyTrades) {
      this.botStatus = 'STOPPED';
      this.botStopReason = 'Número máximo de operações diárias atingido.';
      this.stopLoop();
      this.logEvent('warn', 'risk', this.botStopReason);
      return 'STOP';
    }
    if (stats.dailyProfitLoss <= -this.config.dailyLossLimit) {
      this.botStatus = 'STOPPED';
      this.botStopReason = 'Limite de perda diária atingido.';
      this.stopLoop();
      this.logEvent('error', 'risk', this.botStopReason);
      return 'STOP';
    }

    const activeBalance = this.client.getActiveBalance();
    if (!activeBalance || activeBalance.amount < this.config.stakeAmount) {
      this.botStatus = 'PAUSED';
      this.botStopReason = 'Saldo insuficiente para abrir nova operação.';
      this.stopLoop();
      this.logEvent('error', 'risk', this.botStopReason);
      return 'STOP';
    }

    // Immediate fresh broker availability & parameter re-validation right before sending the order
    const preOrderCheck = await this.client.verifyAssetAvailability(
      asset,
      this.config.durationMinutes,
      {
        forceRefresh: true,
        allowDigitalFallback: allowDigital,
        amount: this.config.stakeAmount,
      },
    );
    if (!preOrderCheck.available) {
      const category =
        preOrderCheck.rejectionCategory ?? classifyRejectionReason(preOrderCheck.reason);
      this.recordBlockedOperation({
        asset,
        direction: analysis.direction,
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
        direction: analysis.direction,
        rejectionCategory: category,
        message: `[${formatRejectionCategory(category)}] ${preOrderCheck.reason}`,
      });
      this.logEvent(
        'warn',
        'trade',
        `Compra ${analysis.direction} em ${asset} bloqueada pré-ordem [${formatRejectionCategory(category)}]: ${preOrderCheck.reason}`,
      );
      const blockCooldownMs = Math.max(this.config.timeframeSeconds, this.config.cooldownSeconds ?? 0) * 1000;
      this.assetCooldownUntil.set(asset, Date.now() + blockCooldownMs);
      this.emitStateUpdate();
      return 'PRE_ORDER_BLOCKED';
    }

    const resolvedModality: MarketModality | 'unknown' =
      preOrderCheck.optionType === 'turbo' ||
      preOrderCheck.optionType === 'binary' ||
      preOrderCheck.optionType === 'digital'
        ? preOrderCheck.optionType
        : params.modality;

    // Fixed stake (NO Martingale ever)
    const stake = this.config.stakeAmount;
    this.pushLifecycleEvent({
      asset,
      stage: 'ORDEM_ENVIADA',
      modality: resolvedModality,
      strategyId: analysis.strategyUsed ?? null,
      direction: analysis.direction,
      message: `Ordem ${analysis.direction} (${stake} ${activeBalance.currency}, ${this.config.durationMinutes}m, ${resolvedModality.toUpperCase()}${preOrderCheck.activeId ? ` · ID ${preOrderCheck.activeId}` : ''}) enviada à corretora.`,
    });
    this.logEvent(
      'info',
      'trade',
      `A executar ${analysis.direction} em ${asset} [${resolvedModality.toUpperCase()}${preOrderCheck.activeId ? ` · ID ${preOrderCheck.activeId}` : ''}] (${stake} ${activeBalance.currency}, ${this.config.durationMinutes}m, ${analysis.strategyName || 'Motor'} ${analysis.confidenceScore}/100)...`,
    );

    const orderRes = await this.client.buyBinaryOption({
      asset,
      amount: stake,
      direction: analysis.direction,
      durationMinutes: this.config.durationMinutes,
      allowDigitalFallback: allowDigital,
    });

    // Cooldown per asset to prevent repeated entries on same candle
    const cooldownMs = Math.max(this.config.timeframeSeconds, this.config.cooldownSeconds ?? 0) * 1000;
    this.assetCooldownUntil.set(asset, Date.now() + cooldownMs);

    if (!orderRes.success || !orderRes.orderId) {
      const reason = orderRes.rejectionReason || 'Ordem rejeitada pela corretora.';
      const rejectionCategory =
        orderRes.rejectionCategory ?? classifyRejectionReason(reason);
      const rawBrokerResponse = orderRes.rawBrokerResponse ?? null;
      const rejectedId = crypto.randomUUID();
      insertTrade(this.userKey, {
        id: rejectedId,
        brokerOrderId: null,
        asset,
        direction: analysis.direction,
        amount: stake,
        durationMinutes: this.config.durationMinutes,
        accountMode: this.client.getAccountMode(),
        entryPrice: analysis.entryPrice,
        closePrice: null,
        status: 'REJECTED',
        profit: 0,
        payoutPercent: preOrderCheck.payoutPercent ?? assetInfo?.payoutPercent ?? null,
        confidenceScore: analysis.confidenceScore,
        confirmedIndicators: analysis.confirmedIndicators,
        rejectionReason: reason,
        rejectionCategory,
        rawBrokerResponse,
        openedAt: Date.now(),
        closedAt: Date.now(),
      });
      const rejectedMeta = this.extractLogicHistoryMeta(analysis);
      insertAnalysisHistory(this.userKey, {
        id: crypto.randomUUID(),
        asset,
        timeframeSeconds: this.config.timeframeSeconds,
        durationMinutes: this.config.durationMinutes,
        direction: analysis.direction,
        confidenceScore: analysis.confidenceScore,
        marketState: analysis.priceAction.marketState,
        commandModel: analysis.commandCandle.operationModel,
        candleStrength: analysis.commandCandle.metrics.strengthClass,
        payoutPercent: preOrderCheck.payoutPercent ?? assetInfo?.payoutPercent ?? null,
        ...rejectedMeta,
        explanationSummary: analysis.priceAction.explanation.decisionSummary,
        tradeId: rejectedId,
        outcome: 'REJECTED',
        createdAt: Date.now(),
      });
      insertOperationalMemory(this.userKey, {
        id: crypto.randomUUID(),
        tradeId: rejectedId,
        asset,
        timeframeSeconds: this.config.timeframeSeconds,
        strategyId: analysis.strategyUsed ?? 'LOGICA_DO_PRECO',
        marketContext: `${analysis.priceAction.marketState}${analysis.wyckoff ? ` / ${analysis.wyckoff.phase}` : ''}`,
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
        direction: analysis.direction,
        rejectionCategory,
        rawBrokerResponse,
        message: `[${formatRejectionCategory(rejectionCategory)}] ${reason}`,
      });

      if (isUnavailableRejectionCategory(rejectionCategory) || isUnavailableRejectionMessage(reason)) {
        this.client.markAssetUnavailable(asset, reason, this.config.durationMinutes, rejectionCategory);
      }

      this.recordBlockedOperation({
        asset,
        direction: analysis.direction,
        stage: 'BROKER_REJECTED',
        availabilityStatus: isUnavailableRejectionCategory(rejectionCategory)
          ? 'UNAVAILABLE'
          : preOrderCheck.status,
        reason,
        rejectionCategory,
        rawBrokerResponse,
        throttleMs: 0,
      });

      this.logEvent(
        'error',
        'trade',
        `Ordem em ${asset} rejeitada pela ${this.client.brokerLabel} [${formatRejectionCategory(rejectionCategory)}]: ${reason}${rawBrokerResponse ? ` | Resp: ${rawBrokerResponse}` : ''}`,
      );
      // Put asset on 2-minute cooldown after broker rejection and NEVER retry automatically
      this.assetCooldownUntil.set(asset, Date.now() + 120_000);
      this.emitStateUpdate();
      return 'BROKER_REJECTED';
    }

    const tradeId = crypto.randomUUID();
    const trade: TradeRecord = {
      id: tradeId,
      brokerOrderId: orderRes.orderId,
      asset,
      direction: analysis.direction,
      amount: stake,
      durationMinutes: this.config.durationMinutes,
      accountMode: this.client.getAccountMode(),
      entryPrice: analysis.entryPrice,
      closePrice: null,
      status: 'OPEN',
      profit: 0,
      payoutPercent: preOrderCheck.payoutPercent ?? assetInfo?.payoutPercent ?? null,
      confidenceScore: analysis.confidenceScore,
      confirmedIndicators: analysis.confirmedIndicators,
      rejectionReason: null,
      openedAt: Date.now(),
      closedAt: null,
    };
    insertTrade(this.userKey, trade);
    const openMeta = this.extractLogicHistoryMeta(analysis);
    insertAnalysisHistory(this.userKey, {
      id: crypto.randomUUID(),
      asset,
      timeframeSeconds: this.config.timeframeSeconds,
      durationMinutes: this.config.durationMinutes,
      direction: analysis.direction,
      confidenceScore: analysis.confidenceScore,
      marketState: analysis.priceAction.marketState,
      commandModel: analysis.commandCandle.operationModel,
      candleStrength: analysis.commandCandle.metrics.strengthClass,
      payoutPercent: preOrderCheck.payoutPercent ?? assetInfo?.payoutPercent ?? null,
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
      timeframeSeconds: this.config.timeframeSeconds,
      strategyId: analysis.strategyUsed ?? 'LOGICA_DO_PRECO',
      marketContext: `${analysis.priceAction.marketState}${analysis.wyckoff ? ` / ${analysis.wyckoff.phase}` : ''}`,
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
      modality: resolvedModality,
      strategyId: analysis.strategyUsed ?? null,
      direction: analysis.direction,
      orderId: orderRes.orderId,
      message: `Ordem #${orderRes.orderId} aceite em ${asset} [${resolvedModality.toUpperCase()}].`,
    });
    this.logEvent(
      'success',
      'trade',
      `Ordem #${orderRes.orderId} aberta em ${asset} [${resolvedModality.toUpperCase()}] (${analysis.direction} · ${stake} ${activeBalance.currency}).`,
    );
    void this.client.refreshBalances();
    this.emitStateUpdate();
    return 'EXECUTED';
  }

  computeRiskStats(): RiskStats {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const startMs = startOfDay.getTime();

    const mode = this.client.getAccountMode();
    const allTrades = listTrades(this.userKey, 200).filter(
      (t) => t.openedAt >= startMs && t.accountMode === mode && t.status !== 'REJECTED',
    );

    const winsToday = allTrades.filter((t) => t.status === 'WIN').length;
    const lossesToday = allTrades.filter((t) => t.status === 'LOSS').length;
    const drawsToday = allTrades.filter((t) => t.status === 'EQUAL').length;
    const openTradesCount = allTrades.filter((t) => t.status === 'OPEN').length;
    const dailyProfitLoss = allTrades.reduce((acc, t) => acc + t.profit, 0);

    const closedCount = winsToday + lossesToday;
    const winRatePercent = closedCount > 0 ? (winsToday / closedCount) * 100 : 0;

    let consecutiveLosses = 0;
    for (const t of allTrades) {
      if (t.status === 'OPEN') continue;
      if (t.status === 'LOSS') consecutiveLosses += 1;
      else if (t.status === 'WIN') break;
    }

    return {
      dailyProfitLoss: Number(dailyProfitLoss.toFixed(2)),
      totalTradesToday: allTrades.length,
      winsToday,
      lossesToday,
      drawsToday,
      winRatePercent: Number(winRatePercent.toFixed(1)),
      consecutiveLosses,
      openTradesCount,
      dailyLossRemaining: Number(Math.max(0, this.config.dailyLossLimit + dailyProfitLoss).toFixed(2)),
      dailyProfitRemaining: Number(Math.max(0, this.config.dailyProfitTarget - dailyProfitLoss).toFixed(2)),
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
    if (this.forexBotStatus !== 'RUNNING') return;
    const fxCfg = this.config.forexConfig ?? DEFAULT_FOREX_CONFIG;
    const stats = this.computeForexRiskStats();

    if (stats.dailyProfitLoss <= -fxCfg.dailyLossLimit) {
      this.forexBotStatus = 'STOPPED';
      this.forexStopReason = `Limite de perda diária Forex CFD atingido (${stats.dailyProfitLoss.toFixed(2)}).`;
      this.stopForexLoop();
      this.logEvent('error', 'risk', this.forexStopReason);
      return;
    }

    if (stats.dailyProfitLoss >= fxCfg.dailyProfitTarget) {
      this.forexBotStatus = 'STOPPED';
      this.forexStopReason = `Meta de ganho diário Forex CFD atingida (+${stats.dailyProfitLoss.toFixed(2)}).`;
      this.stopForexLoop();
      this.logEvent('success', 'risk', this.forexStopReason);
      return;
    }

    if (stats.totalTradesToday >= fxCfg.maxDailyTrades) {
      this.forexBotStatus = 'STOPPED';
      this.forexStopReason = `Limite máximo diário de operações Forex CFD (${fxCfg.maxDailyTrades}) atingido.`;
      this.stopForexLoop();
      this.logEvent('warn', 'risk', this.forexStopReason);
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
          commandCandleThresholds: this.config.commandCandleThresholds,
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

  private async runForexAnalysisCycle(): Promise<void> {
    if (this.forexCycleBusy || this.forexBotStatus !== 'RUNNING') return;
    if (this.client.getConnectionStatus() !== 'CONNECTED') return;

    this.forexCycleBusy = true;
    try {
      await this.refreshAndTrackAssets(true);
      await this.client.refreshForexPositions();
      await this.monitorOpenForexPositions();

      const fxCfg = this.config.forexConfig ?? DEFAULT_FOREX_CONFIG;
      const assetsToScan = Array.from(
        new Set([fxCfg.activeForexAsset, ...(fxCfg.selectedForexAssets || [])].filter(Boolean)),
      );

      for (const asset of assetsToScan) {
        if (this.forexBotStatus !== 'RUNNING') break;

        this.forexCurrentlyAnalyzingAsset = asset;
        this.emitStateUpdate();

        const preCfdCheck = await this.client.verifyCfdAvailability(asset);
        if (!preCfdCheck.available) {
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

        const cooldownUntil = this.forexCooldownUntil.get(asset) ?? 0;
        if (Date.now() < cooldownUntil) continue;

        let candles: Candle[];
        try {
          candles = await this.client.getCandles(asset, fxCfg.timeframeSeconds, 120);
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
          commandCandleThresholds: this.config.commandCandleThresholds,
        });
        this.latestForexAnalysis[asset] = analysis;

        if (!analysis.dataFresh || analysis.direction === 'AGUARDAR' || !analysis.suggestedStopLoss || !analysis.suggestedTakeProfit) {
          this.logEvent(
            'info',
            'analysis',
            `[Forex CFD] ${asset}: AGUARDAR (${analysis.confidenceScore}/100) — ${analysis.rejectionReasons[0] || analysis.summary}`,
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
        if (stats.openPositionsCount >= fxCfg.maxConcurrentPositions) {
          this.logEvent(
            'warn',
            'risk',
            `[Forex CFD] Limite de ${fxCfg.maxConcurrentPositions} posições simultâneas atingido.`,
          );
          continue;
        }
        if (stats.totalTradesToday >= fxCfg.maxDailyTrades) {
          this.forexBotStatus = 'STOPPED';
          this.forexStopReason = 'Limite máximo diário de operações Forex CFD atingido.';
          this.stopForexLoop();
          this.logEvent('warn', 'risk', this.forexStopReason);
          break;
        }
        if (stats.dailyProfitLoss <= -fxCfg.dailyLossLimit) {
          this.forexBotStatus = 'STOPPED';
          this.forexStopReason = 'Limite de perda diária Forex CFD atingido.';
          this.stopForexLoop();
          this.logEvent('error', 'risk', this.forexStopReason);
          break;
        }
        if (stats.dailyProfitLoss >= fxCfg.dailyProfitTarget) {
          this.forexBotStatus = 'STOPPED';
          this.forexStopReason = 'Meta diária Forex CFD atingida.';
          this.stopForexLoop();
          this.logEvent('success', 'risk', this.forexStopReason);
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
          this.forexBotStatus = 'PAUSED';
          this.forexStopReason = vol.reason || 'Saldo insuficiente para posição Forex CFD.';
          this.stopForexLoop();
          this.logEvent('error', 'risk', this.forexStopReason);
          break;
        }

        const preOrderCfd = await this.client.verifyCfdAvailability(asset, { forceRefresh: true });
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

  private extractLogicHistoryMeta(analysis: TradeSignalAnalysis): {
    patternsIdentified: string[];
    lotsDefensesSummary: string;
    confluencesSummary: string;
  } {
    const lp = analysis.logicaDoPreco;
    const patternsIdentified: string[] = [];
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

    return { patternsIdentified, lotsDefensesSummary, confluencesSummary };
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
    const strategyFilter = params?.strategyFilter || this.config.preferredStrategy || 'AUTO';

    let candles = params?.candles;
    if (!candles || candles.length === 0) {
      try {
        candles = await this.client.getCandles(asset, timeframeSeconds, 250);
        if (candles.length > 0 && timeframeSeconds === this.config.timeframeSeconds) {
          this.chartCandles[asset] = candles;
        }
      } catch {
        candles = this.chartCandles[asset] || [];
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

    return {
      updatedAt: Date.now(),
      connectionStatus: this.client.getConnectionStatus(),
      brokerLabel: this.client.brokerLabel,
      assetSelectionMode: this.config.assetSelectionMode ?? 'MANUAL',
      activeSelectedAsset: this.currentlyAnalyzingAsset || this.config.activeChartAsset || null,
      activeStrategy: this.config.preferredStrategy ?? 'AUTO',
      marketsDetectedTotal: assets.length,
      marketsOpenTotal: openMarkets.length,
      turboOpenCount,
      binaryOpenCount,
      digitalOpenCount,
      forexCfdOpenCount,
      otcOpenCount,
      tradableAssetsCount,
      pairsAnalyzedCount: analysesList.length,
      opportunitiesFoundCount,
      signalsConfirmedCount: this.lifecycleCounters.signalsConfirmed,
      signalsRejectedCount: this.lifecycleCounters.signalsRejected,
      ordersSentCount: this.lifecycleCounters.ordersSent,
      ordersAcceptedCount: this.lifecycleCounters.ordersAccepted,
      ordersRejectedCount: this.lifecycleCounters.ordersRejected,
      pairDiagnostics,
      recentLifecycle: this.recentLifecycle,
    };
  }

  getSnapshot(): SessionSnapshot {
    const userInfo = this.client.getUserInfo();
    const cachedAssets = this.client.getCachedAssets();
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
      botStatus: this.botStatus,
      botStopReason: this.botStopReason,
      forexBotStatus: this.forexBotStatus,
      forexStopReason: this.forexStopReason,
      currentlyAnalyzingAsset: this.currentlyAnalyzingAsset,
      forexCurrentlyAnalyzingAsset: this.forexCurrentlyAnalyzingAsset,
      config: this.config,
      riskStats: this.computeRiskStats(),
      forexRiskStats: this.computeForexRiskStats(),
      availableAssets: cachedAssets,
      latestAnalysis: this.latestAnalysis,
      latestForexAnalysis: this.latestForexAnalysis,
      chartCandles: {
        [this.config.activeChartAsset]: this.chartCandles[this.config.activeChartAsset] || [],
      },
      trades: listTrades(this.userKey, 80),
      forexPositions: listForexPositions(this.userKey, 80),
      blockedOperations: listBlockedOperations(this.userKey, 80),
      analysisHistory: listAnalysisHistory(this.userKey, 80),
      events: listEventLogs(this.userKey, 80),
      patternStats: getPatternPerformanceStats(this.userKey),
      diagnostics: this.computeBotDiagnostics(cachedAssets),
      operationalMemory: listOperationalMemory(this.userKey, 60),
      strategyMetrics: getStrategyPerformanceMetrics(this.userKey),
      lastBacktestReport: this.lastBacktestReport,
      serverTimestamp: this.client.getServerTimestampSec(),
    };
  }

  private emitStateUpdate(): void {
    this.emit('stateUpdate', this.getSnapshot());
  }

  destroy(): void {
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
    engine: TradingEngineMode,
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
