import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type {
  AccountMode,
  BotConfig,
  BotStatus,
  Candle,
  EventLogItem,
  RiskStats,
  SessionSnapshot,
  TradeRecord,
  TradeSignalAnalysis,
} from '../../shared/types.ts';
import {
  getBotConfig,
  getPatternPerformanceStats,
  insertAnalysisHistory,
  insertEventLog,
  insertTrade,
  listAnalysisHistory,
  listEventLogs,
  listTrades,
  saveBotConfig,
  updateAnalysisOutcomeByTradeId,
  updateSessionFlags,
  updateTradeResult,
} from '../db/database.ts';
import type { BrokerClient, OrderSettlement } from '../broker/BrokerClient.ts';
import { analyzeMarketCandles } from './TechnicalAnalysis.ts';

export class UserBotRuntime extends EventEmitter {
  readonly rawToken: string;
  readonly userKey: string;
  readonly userEmail: string;
  readonly userName: string;
  readonly client: BrokerClient;

  private botStatus: BotStatus = 'STOPPED';
  private botStopReason: string | null = null;
  private realAccountConfirmed = false;
  private demoValidated = false;
  private config: BotConfig;
  private currentlyAnalyzingAsset: string | null = null;
  private latestAnalysis: Record<string, TradeSignalAnalysis> = {};
  private chartCandles: Record<string, Candle[]> = {};
  private loopTimer: NodeJS.Timeout | null = null;
  private settlementTimer: NodeJS.Timeout | null = null;
  private cycleBusy = false;
  private assetCooldownUntil = new Map<string, number>();

  constructor(params: {
    rawToken: string;
    userKey: string;
    userEmail: string;
    userName: string;
    realAccountConfirmed: boolean;
    demoValidated: boolean;
    client: BrokerClient;
  }) {
    super();
    this.rawToken = params.rawToken;
    this.userKey = params.userKey;
    this.userEmail = params.userEmail;
    this.userName = params.userName;
    this.realAccountConfirmed = params.realAccountConfirmed;
    this.demoValidated = params.demoValidated;
    this.client = params.client;
    this.config = getBotConfig(this.userKey);

    this.attachClientListeners();
    this.startSettlementWatcher();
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
        }
      }
      this.emitStateUpdate();
    });

    this.client.on('reconnected', () => {
      this.logEvent('success', 'broker', `Reconexão com a ${this.client.brokerLabel} restabelecida.`);
      void this.primeChartCandles();
      this.emitStateUpdate();
    });

    this.client.on('brokerError', (msg: string) => {
      this.logEvent('error', 'broker', `Erro da corretora: ${msg}`);
      this.emitStateUpdate();
    });

    this.client.on('balancesUpdated', () => {
      this.emitStateUpdate();
    });

    this.client.on('assetsUpdated', () => {
      this.emitStateUpdate();
    });

    this.client.on('candleTick', ({ asset, size, candle }: { asset: string; size: number; candle: Candle }) => {
      if (size !== this.config.timeframeSeconds) return;
      const list = this.chartCandles[asset] || [];
      if (list.length === 0) return;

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
    });

    this.client.on('orderSettled', (settlement: OrderSettlement) => {
      this.handleOrderSettlement(settlement);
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
      });
      this.latestAnalysis[targetAsset] = analysis;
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

    const next: BotConfig = {
      ...this.config,
      ...partial,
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
    };

    if (!Array.isArray(next.selectedAssets) || next.selectedAssets.length === 0) {
      next.selectedAssets = [next.activeChartAsset];
    }

    const chartChanged =
      next.activeChartAsset !== this.config.activeChartAsset ||
      next.timeframeSeconds !== this.config.timeframeSeconds;

    this.config = next;
    saveBotConfig(this.userKey, next);
    this.logEvent('info', 'risk', 'Configurações do robô e gestão de risco atualizadas.');

    if (chartChanged) {
      void this.primeChartCandles(next.activeChartAsset);
    }
    this.emitStateUpdate();
    return next;
  }

  switchAccount(mode: AccountMode, confirmRealPhrase?: string): void {
    if (this.botStatus === 'RUNNING') {
      throw new Error('Pare o robô antes de alternar entre conta DEMO e REAL.');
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

    this.client.switchAccountMode(mode);
    updateSessionFlags(this.rawToken, { accountMode: mode });
    this.logEvent(
      mode === 'REAL' ? 'warn' : 'info',
      'auth',
      `Conta alterada para ${mode === 'REAL' ? 'CONTA REAL' : 'CONTA DEMO (PRACTICE)'}.`,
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
    if (!activeBal || activeBal.amount < this.config.stakeAmount) {
      throw new Error('Saldo insuficiente na conta selecionada para o valor por operação configurado.');
    }

    this.botStatus = 'RUNNING';
    this.botStopReason = null;
    this.logEvent(
      'success',
      'risk',
      `Robô iniciado em modo ${this.client.getAccountMode()} (entrada fixa: ${this.config.stakeAmount} ${activeBal.currency}, duração: ${this.config.durationMinutes}m).`,
    );

    this.stopLoop();
    void this.runAnalysisCycle();
    this.loopTimer = setInterval(() => {
      void this.runAnalysisCycle();
    }, 12_000);
    this.emitStateUpdate();
  }

  pauseBot(): void {
    this.botStatus = 'PAUSED';
    this.botStopReason = 'Pausado manualmente pelo utilizador.';
    this.stopLoop();
    this.logEvent('warn', 'risk', 'Robô pausado. Nenhuma nova operação será aberta.');
    this.emitStateUpdate();
  }

  stopBot(): void {
    this.botStatus = 'STOPPED';
    this.botStopReason = 'Parado manualmente pelo utilizador.';
    this.currentlyAnalyzingAsset = null;
    this.stopLoop();
    this.logEvent('info', 'risk', 'Robô parado. Abertura de novas operações interrompida imediatamente.');
    this.emitStateUpdate();
  }

  emergencyStop(): void {
    this.botStatus = 'EMERGENCY_STOP';
    this.botStopReason = 'Paragem de emergência acionada.';
    this.currentlyAnalyzingAsset = null;
    this.stopLoop();
    this.logEvent('error', 'risk', 'PARAGEM DE EMERGÊNCIA acionada! Execução automática bloqueada.');
    this.emitStateUpdate();
  }

  private stopLoop(): void {
    if (this.loopTimer) {
      clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
  }

  private async runAnalysisCycle(): Promise<void> {
    if (this.cycleBusy || this.botStatus !== 'RUNNING') return;
    if (this.client.getConnectionStatus() !== 'CONNECTED') return;

    this.cycleBusy = true;
    try {
      const assetsMeta = await this.client.refreshInitializationData();
      const openAssetSet = new Set(assetsMeta.filter((a) => a.isOpen).map((a) => a.name));

      for (const asset of this.config.selectedAssets) {
        if (this.botStatus !== 'RUNNING') break;

        this.currentlyAnalyzingAsset = asset;
        this.emitStateUpdate();

        // Check if broker reports asset closed
        if (openAssetSet.size > 0 && !openAssetSet.has(asset)) {
          this.logEvent('info', 'analysis', `${asset} fechado neste momento na ${this.client.brokerLabel} — ativo ignorado.`);
          continue;
        }

        const cooldownUntil = this.assetCooldownUntil.get(asset) ?? 0;
        if (Date.now() < cooldownUntil) {
          continue;
        }

        let candles: Candle[];
        try {
          candles = await this.client.getCandles(asset, this.config.timeframeSeconds, 120);
          this.chartCandles[asset] = candles;
          this.client.subscribeCandles(asset, this.config.timeframeSeconds);
        } catch (err) {
          this.logEvent(
            'warn',
            'analysis',
            `Falha ao obter velas reais de ${asset}: ${err instanceof Error ? err.message : String(err)}`,
          );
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
        });
        this.latestAnalysis[asset] = analysis;
        const assetInfo = assetsMeta.find((a) => a.name === asset);

        if (!analysis.dataFresh) {
          this.logEvent(
            'warn',
            'analysis',
            `${asset}: Velas desatualizadas ou incompletas — entrada bloqueada por segurança.`,
          );
          continue;
        }

        if (analysis.direction === 'AGUARDAR') {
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
            payoutPercent: assetInfo?.payoutPercent ?? null,
            ...historyMeta,
            explanationSummary: analysis.priceAction.explanation.decisionSummary,
            tradeId: null,
            outcome: 'NOT_EXECUTED',
            createdAt: Date.now(),
          });
          this.logEvent(
            'info',
            'analysis',
            `${asset}: NÃO ENTRAR (${analysis.confidenceScore}/100) — ${analysis.rejectionReasons[0] || 'Critérios sem confirmação.'}`,
          );
          continue;
        }

        // Verify risk limits immediately before placing real order
        const stats = this.computeRiskStats();
        const openExposure = listTrades(this.userKey, 40)
          .filter((t) => t.status === 'OPEN' && t.accountMode === this.client.getAccountMode())
          .reduce((acc, t) => acc + t.amount, 0);
        const maxExposure = this.config.maxExposureAmount ?? Math.max(this.config.stakeAmount * this.config.maxConcurrentTrades, 10);

        if (stats.openTradesCount >= this.config.maxConcurrentTrades) {
          this.logEvent(
            'warn',
            'risk',
            `Sinal ${analysis.direction} em ${asset} ignorado: limite de ${this.config.maxConcurrentTrades} operações simultâneas atingido.`,
          );
          continue;
        }
        if (openExposure + this.config.stakeAmount > maxExposure) {
          this.logEvent(
            'warn',
            'risk',
            `Sinal ${analysis.direction} em ${asset} ignorado: exposição aberta (${openExposure.toFixed(2)}) + entrada excede o limite de exposição (${maxExposure.toFixed(2)}).`,
          );
          continue;
        }
        if (stats.totalTradesToday >= this.config.maxDailyTrades) {
          this.botStatus = 'STOPPED';
          this.botStopReason = 'Número máximo de operações diárias atingido.';
          this.stopLoop();
          this.logEvent('warn', 'risk', this.botStopReason);
          break;
        }
        if (stats.dailyProfitLoss <= -this.config.dailyLossLimit) {
          this.botStatus = 'STOPPED';
          this.botStopReason = 'Limite de perda diária atingido.';
          this.stopLoop();
          this.logEvent('error', 'risk', this.botStopReason);
          break;
        }

        const activeBalance = this.client.getActiveBalance();
        if (!activeBalance || activeBalance.amount < this.config.stakeAmount) {
          this.botStatus = 'PAUSED';
          this.botStopReason = 'Saldo insuficiente para abrir nova operação.';
          this.stopLoop();
          this.logEvent('error', 'risk', this.botStopReason);
          break;
        }

        // Fixed stake (NO Martingale ever)
        const stake = this.config.stakeAmount;
        this.logEvent(
          'info',
          'trade',
          `A executar ${analysis.direction} em ${asset} (${stake} ${activeBalance.currency}, ${this.config.durationMinutes}m, Confluência ${analysis.confidenceScore}/100, ${analysis.commandCandle.operationModelLabel})...`,
        );

        const orderRes = await this.client.buyBinaryOption({
          asset,
          amount: stake,
          direction: analysis.direction,
          durationMinutes: this.config.durationMinutes,
        });

        // Cooldown per asset to prevent repeated entries on same candle
        const cooldownMs = Math.max(this.config.timeframeSeconds, this.config.cooldownSeconds ?? 0) * 1000;
        this.assetCooldownUntil.set(asset, Date.now() + cooldownMs);

        if (!orderRes.success || !orderRes.orderId) {
          const reason = orderRes.rejectionReason || 'Ordem rejeitada pela corretora.';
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
            payoutPercent: assetInfo?.payoutPercent ?? null,
            confidenceScore: analysis.confidenceScore,
            confirmedIndicators: analysis.confirmedIndicators,
            rejectionReason: reason,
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
            payoutPercent: assetInfo?.payoutPercent ?? null,
            ...rejectedMeta,
            explanationSummary: analysis.priceAction.explanation.decisionSummary,
            tradeId: rejectedId,
            outcome: 'REJECTED',
            createdAt: Date.now(),
          });
          this.logEvent('error', 'trade', `Ordem em ${asset} rejeitada pela ${this.client.brokerLabel}: ${reason}`);
          // Put asset on 2-minute cooldown after broker rejection so it never retries blindly
          this.assetCooldownUntil.set(asset, Date.now() + 120_000);
          this.emitStateUpdate();
          continue;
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
          payoutPercent: assetInfo?.payoutPercent ?? null,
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
          payoutPercent: assetInfo?.payoutPercent ?? null,
          ...openMeta,
          explanationSummary: analysis.priceAction.explanation.decisionSummary,
          tradeId,
          outcome: 'PENDING',
          createdAt: Date.now(),
        });
        this.logEvent(
          'success',
          'trade',
          `Ordem #${orderRes.orderId} aberta em ${asset} (${analysis.direction} · ${stake} ${activeBalance.currency}).`,
        );
        void this.client.refreshBalances();
        this.emitStateUpdate();
      }
    } finally {
      this.currentlyAnalyzingAsset = null;
      this.cycleBusy = false;
      this.emitStateUpdate();
    }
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

  getSnapshot(): SessionSnapshot {
    const userInfo = this.client.getUserInfo();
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
      currentlyAnalyzingAsset: this.currentlyAnalyzingAsset,
      config: this.config,
      riskStats: this.computeRiskStats(),
      availableAssets: this.client.getCachedAssets(),
      latestAnalysis: this.latestAnalysis,
      chartCandles: {
        [this.config.activeChartAsset]: this.chartCandles[this.config.activeChartAsset] || [],
      },
      trades: listTrades(this.userKey, 80),
      analysisHistory: listAnalysisHistory(this.userKey, 80),
      events: listEventLogs(this.userKey, 80),
      patternStats: getPatternPerformanceStats(this.userKey),
      serverTimestamp: this.client.getServerTimestampSec(),
    };
  }

  private emitStateUpdate(): void {
    this.emit('stateUpdate', this.getSnapshot());
  }

  destroy(): void {
    this.stopLoop();
    if (this.settlementTimer) {
      clearInterval(this.settlementTimer);
      this.settlementTimer = null;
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
