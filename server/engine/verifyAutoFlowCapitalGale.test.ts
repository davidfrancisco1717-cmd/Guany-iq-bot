import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type {
  AccountMode,
  AssetMarketInfo,
  BotConfig,
  BrokerBalance,
  BrokerId,
  Candle,
  ConnectionStatus,
  RejectionCategory,
  TradeDirection,
} from '../../shared/types.ts';
import type {
  AssetAvailabilityCheck,
  BinaryOrderResult,
  BrokerClient,
  BrokerOptionPositionRecord,
  CfdAvailabilityCheck,
  ForexOrderResult,
  OrderSettlement,
} from '../broker/BrokerClient.ts';
import {
  clearUserEngineDataForTest,
  getCatalogSummary,
  listBlockedOperations,
  listCatalogEntries,
  listTrades,
} from '../db/database.ts';
import { UserBotRuntime } from './BotManager.ts';
import { calculateGaleSchedule } from './CapitalGaleManager.ts';
import { CentralMultiStrategyManager } from './CentralMultiStrategyManager.ts';
import { analyzeMarketCandles } from './TechnicalAnalysis.ts';

// ============================================================================
// MOCK BROKER CLIENT (Fiel ao contrato BrokerClient, zero simulação de ativo fechado)
// ============================================================================
class MockBrokerClient extends EventEmitter implements BrokerClient {
  readonly brokerId: BrokerId = 'IQ_OPTION';
  readonly brokerLabel = 'IQ Option (Teste)';

  private connectionStatus: ConnectionStatus = 'CONNECTED';
  private accountMode: AccountMode = 'PRACTICE';
  private serverTimestampSec: number;
  private balances: BrokerBalance[];
  private assets: AssetMarketInfo[] = [];
  private candlesByAsset = new Map<string, Candle[]>();
  private openPositions = new Map<string, BrokerOptionPositionRecord>();
  private closedPositions: BrokerOptionPositionRecord[] = [];
  private orderSeq = 0;

  buyCalls: Array<{
    asset: string;
    amount: number;
    direction: TradeDirection;
    durationMinutes: number;
    orderId: string;
  }> = [];

  constructor(params?: {
    initialBalance?: number;
    currency?: string;
    serverTimestampSec?: number;
  }) {
    super();
    this.serverTimestampSec = params?.serverTimestampSec ?? 1_750_000_030;
    this.balances = [
      {
        id: 1001,
        type: 4,
        mode: 'PRACTICE',
        amount: params?.initialBalance ?? 200,
        currency: params?.currency ?? 'USD',
      },
    ];
  }

  setServerTimestampSec(sec: number): void {
    this.serverTimestampSec = sec;
  }

  advanceServerTimestampSec(deltaSec: number): void {
    this.serverTimestampSec += deltaSec;
  }

  setBalanceAmount(amount: number): void {
    this.balances[0].amount = Number(amount.toFixed(2));
  }

  setAssets(assets: AssetMarketInfo[]): void {
    this.assets = assets;
  }

  setCandles(asset: string, candles: Candle[]): void {
    this.candlesByAsset.set(asset, candles);
  }

  getConnectionStatus(): ConnectionStatus {
    return this.connectionStatus;
  }

  getServerTimestampSec(): number {
    return this.serverTimestampSec;
  }

  getServerTimestampMs(): number {
    return this.serverTimestampSec * 1000;
  }

  getBalancesList(): BrokerBalance[] {
    return this.balances.map((b) => ({ ...b }));
  }

  getActiveBalance(): BrokerBalance | null {
    return this.balances.find((b) => b.mode === this.accountMode) ?? this.balances[0] ?? null;
  }

  getAccountMode(): AccountMode {
    return this.accountMode;
  }

  getUserInfo(): { email: string; name: string } {
    return { email: 'tester@guany.bot', name: 'Teste Automatizado' };
  }

  getCachedAssets(): AssetMarketInfo[] {
    return this.assets.map((a) => ({ ...a }));
  }

  async connect(): Promise<{ balances: BrokerBalance[]; email: string; name: string }> {
    this.connectionStatus = 'CONNECTED';
    return {
      balances: this.getBalancesList(),
      email: 'tester@guany.bot',
      name: 'Teste Automatizado',
    };
  }

  disconnect(): void {
    this.connectionStatus = 'DISCONNECTED';
  }

  switchAccountMode(mode: AccountMode): BrokerBalance {
    this.accountMode = mode;
    return this.getActiveBalance()!;
  }

  async refreshBalances(): Promise<BrokerBalance[]> {
    return this.getBalancesList();
  }

  async resetPracticeBalance(): Promise<void> {
    this.setBalanceAmount(200);
  }

  async refreshInitializationData(): Promise<AssetMarketInfo[]> {
    return this.getCachedAssets();
  }

  async verifyAssetAvailability(
    asset: string,
    durationMinutes: number,
  ): Promise<AssetAvailabilityCheck> {
    const found = this.assets.find((a) => a.name === asset);
    const now = Date.now();
    if (!found || !found.isOpen || found.availabilityStatus !== 'AVAILABLE') {
      return {
        asset,
        available: false,
        status: found?.availabilityStatus ?? 'UNAVAILABLE',
        reason: found?.availabilityReason || `Ativo ${asset} fechado ou indisponível na corretora.`,
        rejectionCategory: 'ASSET_CLOSED',
        optionType: 'closed',
        payoutPercent: null,
        checkedAt: now,
        assetInfo: found,
      };
    }

    const supported = found.supportedExpirations ?? found.turboSupportedExpirations ?? [1, 5, 15];
    if (supported.length > 0 && !supported.includes(durationMinutes)) {
      return {
        asset,
        available: false,
        status: 'UNAVAILABLE',
        reason: `Expiração de ${durationMinutes}m não suportada em ${asset}.`,
        rejectionCategory: 'UNSUPPORTED_EXPIRATION',
        optionType: found.optionType,
        payoutPercent: found.payoutPercent,
        checkedAt: now,
        supportedExpirations: supported,
        assetInfo: found,
      };
    }

    return {
      asset,
      available: true,
      status: 'AVAILABLE',
      reason: 'Disponível na corretora',
      optionType: found.optionType,
      payoutPercent: found.payoutPercent ?? 88,
      checkedAt: now,
      activeId: found.id,
      minAmount: found.minAmount ?? 1,
      maxAmount: found.maxAmount ?? 5000,
      supportedExpirations: supported,
      assetInfo: found,
    };
  }

  markAssetUnavailable(
    asset: string,
    reason: string,
    _durationMinutes?: number,
    _category?: RejectionCategory,
  ): void {
    const target = this.assets.find((a) => a.name === asset);
    if (target) {
      target.isOpen = false;
      target.availabilityStatus = 'UNAVAILABLE';
      target.availabilityReason = reason;
    }
  }

  async verifyCfdAvailability(asset: string): Promise<CfdAvailabilityCheck> {
    return {
      asset,
      available: false,
      status: 'UNAVAILABLE',
      reason: 'CFD desativado neste teste.',
      availableLeverages: [],
      minAmount: null,
      checkedAt: Date.now(),
    };
  }

  subscribeCandles(_activeName: string, _sizeSeconds: number): void {
    // No-op in deterministic test mock
  }

  async getCandles(activeName: string, _intervalSeconds: number, _count?: number): Promise<Candle[]> {
    return [...(this.candlesByAsset.get(activeName) ?? [])];
  }

  async buyBinaryOption(params: {
    asset: string;
    amount: number;
    direction: TradeDirection;
    durationMinutes: number;
    allowDigitalFallback?: boolean;
  }): Promise<BinaryOrderResult> {
    const found = this.assets.find((a) => a.name === params.asset);
    if (!found || !found.isOpen || found.availabilityStatus !== 'AVAILABLE') {
      return {
        success: false,
        rejectionReason: `Ativo ${params.asset} indisponível na corretora.`,
        rejectionCategory: 'ASSET_CLOSED',
      };
    }

    const bal = this.getActiveBalance();
    if (!bal || bal.amount < params.amount) {
      return {
        success: false,
        rejectionReason: 'Saldo insuficiente na corretora.',
        rejectionCategory: 'INSUFFICIENT_BALANCE',
      };
    }

    this.orderSeq += 1;
    const orderId = `ORD-${this.orderSeq}-${crypto.randomUUID().slice(0, 6)}`;
    const positionId = `POS-${this.orderSeq}`;
    this.setBalanceAmount(bal.amount - params.amount);

    const nowMs = Date.now();
    const expiresAtMs = nowMs + params.durationMinutes * 60_000;
    const openPos: BrokerOptionPositionRecord = {
      positionId,
      orderId,
      linkedIds: [orderId, positionId],
      asset: params.asset,
      modality: 'turbo',
      direction: params.direction,
      amount: params.amount,
      durationMinutes: params.durationMinutes,
      status: 'OPEN',
      openPrice: 1.105,
      openedAtMs: nowMs,
      expirationAtMs: expiresAtMs,
    };
    this.openPositions.set(orderId, openPos);
    this.buyCalls.push({
      asset: params.asset,
      amount: params.amount,
      direction: params.direction,
      durationMinutes: params.durationMinutes,
      orderId,
    });

    return {
      success: true,
      orderId,
      brokerPositionId: positionId,
      openedAtSec: Math.floor(nowMs / 1000),
      expirationTimestamp: expiresAtMs,
      activeIdUsed: found.id,
      modality: 'turbo',
    };
  }

  async settleOrder(
    orderId: string,
    outcome: 'WIN' | 'LOSS' | 'EQUAL',
    payoutPercent?: number,
  ): Promise<OrderSettlement> {
    const pos = this.openPositions.get(orderId);
    if (!pos) {
      throw new Error(`Ordem aberta não encontrada no mock: ${orderId}`);
    }
    this.openPositions.delete(orderId);
    const amount = pos.amount ?? 2;
    const assetMeta = this.assets.find((a) => a.name === pos.asset);
    const pct = payoutPercent ?? assetMeta?.payoutPercent ?? 90;

    let profit = 0;
    let payoutAmount = 0;
    if (outcome === 'WIN') {
      profit = Number((amount * (pct / 100)).toFixed(2));
      payoutAmount = Number((amount + profit).toFixed(2));
      this.setBalanceAmount((this.getActiveBalance()?.amount ?? 0) + payoutAmount);
    } else if (outcome === 'EQUAL') {
      profit = 0;
      payoutAmount = amount;
      this.setBalanceAmount((this.getActiveBalance()?.amount ?? 0) + payoutAmount);
    } else {
      profit = -amount;
      payoutAmount = 0;
    }

    const closePrice = outcome === 'EQUAL' ? 1.105 : outcome === 'WIN' ? 1.1062 : 1.1038;
    const settledPos: BrokerOptionPositionRecord = {
      ...pos,
      status: outcome,
      profit,
      payoutAmount,
      closePrice,
      closedAtMs: Date.now(),
    };
    this.closedPositions.unshift(settledPos);

    const settlement: OrderSettlement = {
      orderId,
      positionId: pos.positionId,
      linkedIds: [orderId, pos.positionId],
      asset: pos.asset,
      direction: pos.direction,
      amount,
      status: outcome,
      profit,
      payoutAmount,
      openPrice: pos.openPrice ?? 1.105,
      closePrice,
      closedAtMs: Date.now(),
    };

    this.emit('orderSettled', settlement);
    await new Promise((r) => setTimeout(r, 40));
    return settlement;
  }

  async openForexCfdOrder(): Promise<ForexOrderResult> {
    return { success: false, rejectionReason: 'Forex não utilizado neste teste.' };
  }

  async closeForexCfdPosition(): Promise<{ success: boolean }> {
    return { success: false };
  }

  async refreshForexPositions() {
    return [];
  }

  async queryBetInfo(orderId: string): Promise<OrderSettlement | null> {
    const found = this.closedPositions.find((p) => p.orderId === orderId);
    if (!found || (found.status !== 'WIN' && found.status !== 'LOSS' && found.status !== 'EQUAL')) {
      return null;
    }
    return {
      orderId,
      positionId: found.positionId,
      linkedIds: found.linkedIds,
      asset: found.asset,
      direction: found.direction,
      amount: found.amount,
      status: found.status,
      profit: found.profit ?? 0,
      payoutAmount: found.payoutAmount ?? 0,
      openPrice: found.openPrice ?? null,
      closePrice: found.closePrice ?? null,
      closedAtMs: found.closedAtMs ?? null,
    };
  }

  async queryOptionById(orderId: string): Promise<BrokerOptionPositionRecord | null> {
    return (
      this.openPositions.get(orderId) ??
      this.closedPositions.find((p) => p.orderId === orderId) ??
      null
    );
  }

  async queryOpenOptionPositions(): Promise<BrokerOptionPositionRecord[]> {
    return Array.from(this.openPositions.values());
  }

  async queryClosedOptionPositions(limit = 30): Promise<BrokerOptionPositionRecord[]> {
    return this.closedPositions.slice(0, limit);
  }
}

// ============================================================================
// GERADORES DETERMINÍSTICOS DE VELAS OHLC
// ============================================================================
function makeOpenAsset(name: string, opts?: { otc?: boolean; isOpen?: boolean; payout?: number }): AssetMarketInfo {
  const isOtc = opts?.otc ?? name.endsWith('-OTC');
  const isOpen = opts?.isOpen ?? true;
  const payout = opts?.payout ?? 90;
  return {
    id: Math.abs(name.split('').reduce((a, c) => a * 31 + c.charCodeAt(0), 7)) % 9000 + 1,
    name,
    category: isOtc ? 'OTC' : 'FOREX',
    otc: isOtc,
    isOpen,
    payoutPercent: payout,
    optionType: isOpen ? 'turbo' : 'closed',
    turboOpen: isOpen,
    turboPayoutPercent: payout,
    turboSupportedExpirations: [1, 5],
    binaryOpen: false,
    digitalOpen: false,
    supportedExpirations: [1, 5],
    availabilityStatus: isOpen ? 'AVAILABLE' : 'UNAVAILABLE',
    availabilityReason: isOpen ? 'Disponível para negociação' : 'Mercado fechado',
  };
}

/**
 * Gera 45 velas onde as 44 fechadas terminam em padrão nítido de Final de Taxa (CALL score 93 > 85)
 * sem sinais opostos conflitantes, e a 45ª vela está em formação.
 */
function buildStrongAuthorizedCandles(serverNowSec: number): Candle[] {
  const tf = 60;
  const currentBarFrom = Math.floor(serverNowSec / tf) * tf;
  const candles: Candle[] = [];
  const totalClosed = 44;
  let base = 1.0950;

  for (let i = 0; i < totalClosed; i++) {
    const from = currentBarFrom - (totalClosed - i) * tf;
    const to = from + tf;
    let open = base;
    let close = base + 0.00025;
    let high = close + 0.0001;
    let low = open - 0.00008;

    if (i < 42) {
      // Tendência de alta limpa (HH/HL) com respiros curtos
      if (i % 5 === 3) {
        open = base;
        close = base - 0.00012;
        high = open + 0.00006;
        low = close - 0.00006;
      } else {
        open = base;
        close = base + 0.00028;
        high = close + 0.00008;
        low = open - 0.00005;
      }
      base = close;
    } else if (i === 42) {
      // Pullback de vela vermelha com corpo forte e zero pavio inferior (Final de Taxa na mínima)
      open = base;
      close = base - 0.00045;
      low = close; // lowerWickRatio = 0
      high = open + 0.00003;
      base = close;
    } else if (i === 43) {
      // Última vela fechada: retomada compradora com pavio inferior de rejeição >= 0.3 * ATR
      open = base + 0.00003;
      close = open + 0.00055;
      low = open - 0.00035;
      high = close + 0.00004;
      base = close;
    }

    candles.push({
      id: i + 1,
      from,
      to,
      open: Number(open.toFixed(5)),
      close: Number(close.toFixed(5)),
      max: Number(high.toFixed(5)),
      min: Number(low.toFixed(5)),
      volume: 150,
    });
  }

  // 45ª vela em formação (excluída automaticamente pelo motor de velas fechadas)
  candles.push({
    id: totalClosed + 1,
    from: currentBarFrom,
    to: currentBarFrom + tf,
    open: Number(base.toFixed(5)),
    close: Number((base + 0.00005).toFixed(5)),
    max: Number((base + 0.0001).toFixed(5)),
    min: Number((base - 0.00005).toFixed(5)),
    volume: 40,
  });

  return candles;
}

/**
 * Gera 45 velas com corpo de consolidação minúsculo / dojis (todas as estratégias ficam HOLD / <= 85).
 */
function buildWeakHoldCandles(serverNowSec: number): Candle[] {
  const tf = 60;
  const currentBarFrom = Math.floor(serverNowSec / tf) * tf;
  const candles: Candle[] = [];
  const totalClosed = 44;
  const anchor = 1.2000;

  for (let i = 0; i <= totalClosed; i++) {
    const from = currentBarFrom - (totalClosed - i) * tf;
    const to = from + tf;
    // Alternância lateral equilibrada; últimas velas fechadas neutras (doji curto) para garantir 16/16 HOLD
    const isNeutralTail = i >= totalClosed - 1;
    const dir = i % 2 === 0 ? 1 : -1;
    const open = isNeutralTail ? anchor : anchor - dir * 0.00007;
    const close = isNeutralTail ? anchor : anchor + dir * 0.00007;
    const high = Math.max(open, close) + 0.00005;
    const low = Math.min(open, close) - 0.00005;
    candles.push({
      id: i + 1,
      from,
      to,
      open: Number(open.toFixed(5)),
      close: Number(close.toFixed(5)),
      max: Number(high.toFixed(5)),
      min: Number(low.toFixed(5)),
      volume: 20,
    });
  }
  return candles;
}

async function waitForIdle(runtime: UserBotRuntime, maxMs = 1500): Promise<void> {
  const deadline = Date.now() + maxMs;
  await new Promise((r) => setTimeout(r, 30));
  while (Date.now() < deadline) {
    const snap = runtime.getSnapshot();
    if (!snap.internalEngineStatus?.scannerActive && !snap.currentlyAnalyzingAsset) {
      return;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function createAndSyncRuntime(params: {
  userKey: string;
  client: MockBrokerClient;
  configOverrides?: Partial<BotConfig>;
}): Promise<UserBotRuntime> {
  clearUserEngineDataForTest(params.userKey);
  const runtime = new UserBotRuntime({
    rawToken: `tok-${params.userKey}-${crypto.randomUUID().slice(0, 6)}`,
    userKey: params.userKey,
    userEmail: `${params.userKey}@guany.bot`,
    userName: 'Guany AutoTest',
    realAccountConfirmed: true,
    demoValidated: true,
    client: params.client,
  });

  runtime.updateConfig({
    tradingMode: 'BINARY',
    selectedMarket: 'BINARY',
    assetSelectionMode: 'MANUAL',
    selectedAssets: ['EURUSD'],
    activeChartAsset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
    stakeAmount: 2,
    dailyProfitTarget: 40,
    dailyLossLimit: 20,
    maxDailyTrades: 20,
    maxConcurrentTrades: 3,
    maxConsecutiveLosses: 5,
    maxExposureAmount: 100,
    cooldownSeconds: 0,
    minPayoutPercent: 70,
    requireEntryConfirmation: false,
    allowedMarketCategories: 'BOTH',
    galeConfig: { enabled: false, maxLevels: 2, multiplier: 2 },
    ...(params.configOverrides ?? {}),
  });

  params.client.emit('assetsUpdated', params.client.getCachedAssets());
  await runtime.syncReconciliationNow();
  return runtime;
}

// Pré-validação dos geradores de velas (forte autoriza >85; fraco rejeita todas <=85/HOLD)
{
  const nowSec = 1_750_000_030;
  const candles = buildStrongAuthorizedCandles(nowSec);
  const probe = analyzeMarketCandles({
    asset: 'PROBE',
    candles,
    timeframeSeconds: 60,
    durationMinutes: 1,
    minConfidence: 70,
    serverTimestampSec: nowSec,
  });
  const central = new CentralMultiStrategyManager();
  const dec = central.evaluateSignalsForExecution({
    signals: probe.independentSignals ?? [],
    riskConfig: {
      maxSimultaneousTrades: 3,
      minScore: 85,
      stopLossUsd: 20,
      takeProfitUsd: 40,
      minBalanceUsd: 2,
      minPayoutPercent: 70,
      currentBalanceUsd: 200,
      sessionProfitUsd: 0,
      openTradesCount: 0,
      openPositionsPerAsset: {},
    },
    assetInfo: makeOpenAsset('PROBE'),
    userKey: 'probe',
  });
  assert.equal(probe.dataFresh, true, 'Velas de teste devem estar frescas');
  assert.equal(dec.action, 'EXECUTAR', `Velas fortes de teste devem acionar EXECUTAR (obteve ${dec.action}: ${dec.reason})`);

  const weakCandles = buildWeakHoldCandles(nowSec);
  const weakProbe = analyzeMarketCandles({
    asset: 'PROBE_WEAK',
    candles: weakCandles,
    timeframeSeconds: 60,
    durationMinutes: 1,
    minConfidence: 70,
    serverTimestampSec: nowSec,
  });
  const weakAuth = (weakProbe.independentSignals ?? []).filter((s) => s.authorized);
  assert.equal(
    weakAuth.length,
    0,
    `Velas fracas de teste não podem ter sinais autorizados (teve: ${weakAuth.map((s) => `${s.strategyId}:${s.direction}@${s.score}`).join(', ')})`,
  );
  console.log(`[PRE-CHECK] Padrão forte validado (${dec.selectedSignal?.strategyId} ${dec.selectedSignal?.direction} ${dec.selectedSignal?.score}/100) e padrão fraco validado (0 sinais autorizados).`);
}

console.log('=== GUANY IQ BOT · TESTES AUTOMATIZADOS (FLUXO, CATALOGAÇÃO, CAPITAL & GALE) ===');

// ============================================================================
// TESTE 1: Mercado aberto disponível
// ============================================================================
{
  const userKey = 'test-01-open-market';
  const nowSec = Math.floor(1_750_010_030 / 60) * 60 + 60;
  const client = new MockBrokerClient({ serverTimestampSec: nowSec, initialBalance: 200 });
  client.setAssets([makeOpenAsset('EURUSD', { otc: false, isOpen: true, payout: 88 })]);
  client.setCandles('EURUSD', buildStrongAuthorizedCandles(nowSec));

  const runtime = await createAndSyncRuntime({
    userKey,
    client,
    configOverrides: {
      allowedMarketCategories: 'OPEN_ONLY',
      assetSelectionMode: 'MANUAL',
      selectedAssets: ['EURUSD'],
      activeChartAsset: 'EURUSD',
    },
  });

  try {
    await runtime.startBot();
    await waitForIdle(runtime);

    const diagSnap = runtime.getSnapshot();
    assert.equal(
      client.buyCalls.length,
      1,
      `Deve enviar 1 ordem em mercado aberto disponível. Sync=${diagSnap.syncStatus?.entrySyncReady}(${diagSnap.syncStatus?.entryBlockReason}) Stop=${diagSnap.botStopReason} Events=${diagSnap.events.slice(0, 5).map((e) => e.message).join(' | ')}`,
    );
    const trades = listTrades(userKey, 20);
    assert.equal(trades.length, 1);
    assert.equal(trades[0].marketCategory, 'MERCADO_ABERTO');

    const catalogOpen = listCatalogEntries(userKey, { marketCategory: 'MERCADO_ABERTO' });
    const catalogOtc = listCatalogEntries(userKey, { marketCategory: 'OTC' });
    assert(
      catalogOpen.length > 0,
      `Deve catalogar entradas em MERCADO_ABERTO. AllCatalog=${listCatalogEntries(userKey).length} Events=${runtime.getSnapshot().events.slice(0, 6).map((e) => e.message).join(' | ')}`,
    );
    assert.equal(catalogOtc.length, 0, 'Não deve misturar registos em OTC quando só operou Mercado Aberto');
    console.log('[PASS] Teste 1: Mercado aberto disponível operado e catalogado isoladamente.');
  } finally {
    runtime.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

// ============================================================================
// TESTE 2: Ativo OTC disponível (e separação estrita Mercado Aberto vs OTC)
// ============================================================================
{
  const userKey = 'test-02-otc-market';
  const nowSec = Math.floor(1_750_020_030 / 60) * 60 + 60;
  const client = new MockBrokerClient({ serverTimestampSec: nowSec, initialBalance: 200 });
  client.setAssets([
    makeOpenAsset('GBPUSD', { otc: false, isOpen: true, payout: 88 }),
    makeOpenAsset('GBPUSD-OTC', { otc: true, isOpen: true, payout: 91 }),
  ]);
  client.setCandles('GBPUSD', buildStrongAuthorizedCandles(nowSec));
  client.setCandles('GBPUSD-OTC', buildStrongAuthorizedCandles(nowSec));

  const runtime = await createAndSyncRuntime({
    userKey,
    client,
    configOverrides: {
      allowedMarketCategories: 'OTC_ONLY',
      assetSelectionMode: 'AUTO',
      selectedAssets: ['GBPUSD', 'GBPUSD-OTC'],
      activeChartAsset: 'GBPUSD-OTC',
    },
  });

  try {
    await runtime.startBot();
    await waitForIdle(runtime);

    assert.equal(client.buyCalls.length, 1, 'Deve executar apenas no ativo OTC filtrado');
    assert.equal(client.buyCalls[0].asset, 'GBPUSD-OTC');

    await client.settleOrder(client.buyCalls[0].orderId, 'WIN', 91);

    const openSummary = getCatalogSummary(userKey, { marketCategory: 'MERCADO_ABERTO' });
    const otcSummary = getCatalogSummary(userKey, { marketCategory: 'OTC' });
    assert.equal(openSummary.length, 0, 'Resumo de Mercado Aberto deve permanecer vazio');
    assert(otcSummary.some((s) => s.marketCategory === 'OTC' && s.wins === 1), 'Resumo OTC deve contabilizar WIN isoladamente');
    console.log('[PASS] Teste 2: Ativo OTC disponível operado e separado estritamente de Mercado Aberto.');
  } finally {
    runtime.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

// ============================================================================
// TESTE 3: Ativo indisponível (sem simulação, bloqueio real pré-análise/ordem)
// ============================================================================
{
  const userKey = 'test-03-unavailable-asset';
  const nowSec = Math.floor(1_750_030_030 / 60) * 60 + 60;
  const client = new MockBrokerClient({ serverTimestampSec: nowSec, initialBalance: 200 });
  client.setAssets([makeOpenAsset('AUDCAD', { otc: false, isOpen: false, payout: 0 })]);
  client.setCandles('AUDCAD', buildStrongAuthorizedCandles(nowSec));

  const runtime = await createAndSyncRuntime({
    userKey,
    client,
    configOverrides: {
      assetSelectionMode: 'MANUAL',
      selectedAssets: ['AUDCAD'],
      activeChartAsset: 'AUDCAD',
    },
  });

  try {
    await runtime.startBot();
    await waitForIdle(runtime);

    assert.equal(client.buyCalls.length, 0, 'Nunca deve enviar ordem nem simular ativo indisponível');
    assert.equal(listTrades(userKey, 20).length, 0, 'Nenhum trade pode ser criado para ativo indisponível');
    const blocked = listBlockedOperations(userKey, 20);
    assert(blocked.some((b) => b.asset === 'AUDCAD' && b.availabilityStatus === 'UNAVAILABLE'), 'Bloqueio de indisponibilidade deve ficar registado');
    console.log('[PASS] Teste 3: Ativo indisponível bloqueado sem simulação.');
  } finally {
    runtime.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

// ============================================================================
// TESTE 4: Entrada automática autorizada (com estratégia identificadora e saldo real)
// ============================================================================
{
  const userKey = 'test-04-auto-entry';
  const nowSec = Math.floor(1_750_040_030 / 60) * 60 + 60;
  const client = new MockBrokerClient({ serverTimestampSec: nowSec, initialBalance: 150, currency: 'EUR' });
  client.setAssets([makeOpenAsset('EURJPY', { otc: false, isOpen: true, payout: 89 })]);
  client.setCandles('EURJPY', buildStrongAuthorizedCandles(nowSec));

  const runtime = await createAndSyncRuntime({
    userKey,
    client,
    configOverrides: {
      assetSelectionMode: 'MANUAL',
      selectedAssets: ['EURJPY'],
      activeChartAsset: 'EURJPY',
      stakeAmount: 5,
      requireEntryConfirmation: false,
    },
  });

  try {
    await runtime.startBot();
    await waitForIdle(runtime);

    assert.equal(client.buyCalls.length, 1);
    assert.equal(client.buyCalls[0].amount, 5);
    const snap = runtime.getSnapshot();
    assert.equal(snap.riskStats.currency, 'EUR', 'Moeda deve refletir dinamicamente a conta ativa (EUR)');
    const trades = listTrades(userKey, 20);
    assert.equal(trades.length, 1);
    assert(trades[0].strategyId && trades[0].strategyId.length > 0, 'Operação deve identificar a estratégia de origem');
    assert.equal(trades[0].galeLevel, 0);
    console.log(`[PASS] Teste 4: Entrada automática autorizada e registada pela estratégia ${trades[0].strategyId}.`);
  } finally {
    runtime.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

// ============================================================================
// TESTE 5: Sinal rejeitado (sem entrada e catalogado como rejeitado)
// ============================================================================
{
  const userKey = 'test-05-rejected-signal';
  const nowSec = Math.floor(1_750_050_030 / 60) * 60 + 60;
  const client = new MockBrokerClient({ serverTimestampSec: nowSec, initialBalance: 200 });
  client.setAssets([makeOpenAsset('USDCAD', { otc: false, isOpen: true, payout: 85 })]);
  client.setCandles('USDCAD', buildWeakHoldCandles(nowSec));

  const runtime = await createAndSyncRuntime({
    userKey,
    client,
    configOverrides: {
      assetSelectionMode: 'MANUAL',
      selectedAssets: ['USDCAD'],
      activeChartAsset: 'USDCAD',
    },
  });

  try {
    await runtime.startBot();
    await waitForIdle(runtime);

    const weakTrades = listTrades(userKey, 5);
    assert.equal(
      client.buyCalls.length,
      0,
      `Sinal fraco/HOLD nunca deve gerar ordem: ${weakTrades.map((t) => `${t.strategyId}:${t.direction}@${t.confidenceScore}`).join(', ')}`,
    );
    const catalog = listCatalogEntries(userKey, { asset: 'USDCAD' });
    assert(catalog.length >= 16, 'Todas as 16 estratégias devem ficar catalogadas no histórico de análise');
    assert(catalog.every((c) => c.accepted === false), 'Nenhuma oportunidade fraca deve ser catalogada como aceite');
    console.log('[PASS] Teste 5: Sinal rejeitado bloqueado e catalogado corretamente.');
  } finally {
    runtime.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

// ============================================================================
// TESTE 6: Meta atingida (META ATINGIDA, paragem automática e acompanhamento de aberta)
// ============================================================================
{
  const userKey = 'test-06-meta-atingida';
  const nowSec = Math.floor(1_750_060_030 / 60) * 60 + 60;
  const client = new MockBrokerClient({ serverTimestampSec: nowSec, initialBalance: 200 });
  client.setAssets([
    makeOpenAsset('NZDUSD', { otc: false, isOpen: true, payout: 90 }),
    makeOpenAsset('USDCHF', { otc: false, isOpen: true, payout: 90 }),
  ]);
  client.setCandles('NZDUSD', buildStrongAuthorizedCandles(nowSec));
  client.setCandles('USDCHF', buildStrongAuthorizedCandles(nowSec));

  const runtime = await createAndSyncRuntime({
    userKey,
    client,
    configOverrides: {
      assetSelectionMode: 'AUTO',
      selectedAssets: ['NZDUSD', 'USDCHF'],
      activeChartAsset: 'NZDUSD',
      stakeAmount: 2,
      dailyProfitTarget: 3.5, // 2 WINs de +1.80 = +3.60 >= 3.50
      maxConcurrentTrades: 3,
      cooldownSeconds: 0,
    },
  });

  try {
    await runtime.startBot();
    await waitForIdle(runtime);
    assert.equal(client.buyCalls.length, 1, 'Operação 1 deve abrir');
    const ord1 = client.buyCalls[0].orderId;

    // Abre uma 2ª operação em outro ativo ainda aberta antes de bater a meta na 1ª
    client.advanceServerTimestampSec(300);
    const firstOpenedAsset = client.buyCalls[0].asset;
    const secondAsset = firstOpenedAsset === 'NZDUSD' ? 'USDCHF' : 'NZDUSD';
    client.setCandles(firstOpenedAsset, buildWeakHoldCandles(client.getServerTimestampSec()));
    client.setCandles(secondAsset, buildStrongAuthorizedCandles(client.getServerTimestampSec()));
    await runtime.executeAutoFlowCycleForTest();
    const diagEvents = runtime.getSnapshot().events.slice(0, 6).map((e) => e.message).join(' | ');
    assert.equal(client.buyCalls.length, 2, `Operação 2 concorrente deve abrir (${diagEvents})`);
    const ord2 = client.buyCalls[1].orderId;

    // Liquida ambas como WIN -> lucro líquido = 1.80 + 1.80 = +3.60 >= 3.50
    await client.settleOrder(ord1, 'WIN', 90);
    // Enquanto só a 1ª fechou (+1.80), meta ainda não bateu
    assert.equal(runtime.isEngineRunning('BINARY'), true, 'Com +1.80 (< 3.50), robô continua ativo');

    await client.settleOrder(ord2, 'WIN', 90);
    await waitForIdle(runtime);

    const snap = runtime.getSnapshot();
    assert.equal(runtime.isEngineRunning('BINARY'), false, 'Ao atingir meta líquida (+3.60 >= 3.50), robô deve parar automaticamente');
    assert.equal(snap.executionStateSnapshot.operationalState, 'STOPPED');
    assert.equal(snap.riskStats.goalReachedLabel, 'META ATINGIDA');
    assert((snap.riskStats.sessionNetProfit ?? 0) >= 3.5);

    // Nova tentativa de ciclo não deve abrir nenhuma ordem
    client.advanceServerTimestampSec(300);
    client.setCandles('NZDUSD', buildStrongAuthorizedCandles(client.getServerTimestampSec()));
    await runtime.executeAutoFlowCycleForTest();
    assert.equal(client.buyCalls.length, 2, 'Após META ATINGIDA, nenhuma nova entrada pode ser enviada');

    console.log(`[PASS] Teste 6: META ATINGIDA detetada (+${snap.riskStats.sessionNetProfit}) com paragem automática e bloqueio.`);
  } finally {
    runtime.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

// ============================================================================
// TESTE 7: Limite de perda atingido (Stop Loss da sessão)
// ============================================================================
{
  const userKey = 'test-07-loss-limit';
  const nowSec = Math.floor(1_750_070_030 / 60) * 60 + 60;
  const client = new MockBrokerClient({ serverTimestampSec: nowSec, initialBalance: 200 });
  client.setAssets([makeOpenAsset('EURGBP', { otc: false, isOpen: true, payout: 88 })]);
  client.setCandles('EURGBP', buildStrongAuthorizedCandles(nowSec));

  const runtime = await createAndSyncRuntime({
    userKey,
    client,
    configOverrides: {
      assetSelectionMode: 'MANUAL',
      selectedAssets: ['EURGBP'],
      activeChartAsset: 'EURGBP',
      stakeAmount: 2,
      dailyLossLimit: 3.5, // 2 LOSS de -2.00 = -4.00 <= -3.50
      maxConsecutiveLosses: 10,
      galeConfig: { enabled: false, maxLevels: 2, multiplier: 2 },
      cooldownSeconds: 0,
    },
  });

  try {
    await runtime.startBot();
    await waitForIdle(runtime);
    assert.equal(client.buyCalls.length, 1);
    await client.settleOrder(client.buyCalls[0].orderId, 'LOSS');
    assert.equal(runtime.isEngineRunning('BINARY'), true, 'Após 1ª perda (-2.00 > -3.50), robô continua ativo');

    // Avança para nova vela fechada
    client.advanceServerTimestampSec(300);
    client.setCandles('EURGBP', buildStrongAuthorizedCandles(client.getServerTimestampSec()));
    await runtime.executeAutoFlowCycleForTest();
    const diag7 = runtime.getSnapshot().events.slice(0, 6).map((e) => e.message).join(' | ');
    assert.equal(client.buyCalls.length, 2, `2ª operação abre dentro do limite (${diag7})`);
    await client.settleOrder(client.buyCalls[1].orderId, 'LOSS');
    await waitForIdle(runtime);

    assert.equal(runtime.isEngineRunning('BINARY'), false, 'Ao atingir limite de perda (-4.00 <= -3.50), robô deve parar automaticamente');
    const snap = runtime.getSnapshot();
    assert.equal(snap.riskStats.sessionNetProfit, -4);
    assert.equal(snap.executionStateSnapshot.operationalState, 'STOPPED');
    console.log('[PASS] Teste 7: Limite de perda atingido com paragem automática e proteção do saldo.');
  } finally {
    runtime.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

// ============================================================================
// TESTE 8: Gale desligado (valor fixo por padrão, mesmo após perdas)
// ============================================================================
{
  const userKey = 'test-08-gale-off';
  const nowSec = Math.floor(1_750_080_030 / 60) * 60 + 60;
  const client = new MockBrokerClient({ serverTimestampSec: nowSec, initialBalance: 200 });
  client.setAssets([makeOpenAsset('EURUSD-OTC', { otc: true, isOpen: true, payout: 90 })]);
  client.setCandles('EURUSD-OTC', buildStrongAuthorizedCandles(nowSec));

  const runtime = await createAndSyncRuntime({
    userKey,
    client,
    configOverrides: {
      assetSelectionMode: 'MANUAL',
      selectedAssets: ['EURUSD-OTC'],
      activeChartAsset: 'EURUSD-OTC',
      stakeAmount: 3,
      dailyLossLimit: 50,
      maxConsecutiveLosses: 10,
      galeConfig: { enabled: false, maxLevels: 3, multiplier: 2 },
      cooldownSeconds: 0,
    },
  });

  try {
    await runtime.startBot();
    await waitForIdle(runtime);
    assert.equal(client.buyCalls.length, 1);
    assert.equal(client.buyCalls[0].amount, 3);
    await client.settleOrder(client.buyCalls[0].orderId, 'LOSS');

    client.advanceServerTimestampSec(300);
    client.setCandles('EURUSD-OTC', buildStrongAuthorizedCandles(client.getServerTimestampSec()));
    await runtime.executeAutoFlowCycleForTest();

    assert.equal(client.buyCalls.length, 2);
    assert.equal(client.buyCalls[1].amount, 3, 'Com Gale DESLIGADO, entrada após perda deve permanecer estritamente fixa (3)');
    const snap = runtime.getSnapshot();
    assert.equal(snap.riskStats.galeState?.enabled, false);
    assert.equal(snap.riskStats.galeState?.currentLevel, 0);
    console.log('[PASS] Teste 8: Gale desligado mantém valor estritamente fixo após perda.');
  } finally {
    runtime.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

// ============================================================================
// TESTE 9: Gale ligado com limite de níveis (escalonamento, reset em WIN/teto e proteção)
// ============================================================================
{
  const userKey = 'test-09-gale-on-bounded';
  const nowSec = Math.floor(1_750_090_030 / 60) * 60 + 60;
  const client = new MockBrokerClient({ serverTimestampSec: nowSec, initialBalance: 300 });
  client.setAssets([makeOpenAsset('AUDUSD', { otc: false, isOpen: true, payout: 90 })]);
  client.setCandles('AUDUSD', buildStrongAuthorizedCandles(nowSec));

  const schedulePreview = calculateGaleSchedule(2, { enabled: true, maxLevels: 2, multiplier: 2 });
  assert.equal(schedulePreview.maxSequenceExposure, 14, 'Exposição máxima da sequência 2 + 4 + 8 = 14');

  const runtime = await createAndSyncRuntime({
    userKey,
    client,
    configOverrides: {
      assetSelectionMode: 'MANUAL',
      selectedAssets: ['AUDUSD'],
      activeChartAsset: 'AUDUSD',
      stakeAmount: 2,
      dailyLossLimit: 100,
      dailyProfitTarget: 100,
      maxConsecutiveLosses: 10,
      maxExposureAmount: 100,
      galeConfig: { enabled: true, maxLevels: 2, multiplier: 2 },
      cooldownSeconds: 0,
    },
  });

  try {
    await runtime.startBot();
    await waitForIdle(runtime);

    // Nível 0 -> 2 USD -> LOSS
    assert.equal(client.buyCalls[0].amount, 2);
    await client.settleOrder(client.buyCalls[0].orderId, 'LOSS');
    assert.equal(runtime.getSnapshot().riskStats.galeState?.currentLevel, 1);

    // Nível 1 -> 4 USD -> LOSS
    client.advanceServerTimestampSec(300);
    client.setCandles('AUDUSD', buildStrongAuthorizedCandles(client.getServerTimestampSec()));
    await runtime.executeAutoFlowCycleForTest();
    assert.equal(client.buyCalls[1].amount, 4, 'Gale Nível 1 deve multiplicar para 4');
    await client.settleOrder(client.buyCalls[1].orderId, 'LOSS');
    assert.equal(runtime.getSnapshot().riskStats.galeState?.currentLevel, 2);

    // Nível 2 (limite máximo) -> 8 USD -> LOSS -> volta para Nível 0 (nunca infinito!)
    client.advanceServerTimestampSec(300);
    client.setCandles('AUDUSD', buildStrongAuthorizedCandles(client.getServerTimestampSec()));
    await runtime.executeAutoFlowCycleForTest();
    assert.equal(client.buyCalls[2].amount, 8, 'Gale Nível 2 deve multiplicar para 8');
    await client.settleOrder(client.buyCalls[2].orderId, 'LOSS');
    assert.equal(runtime.getSnapshot().riskStats.galeState?.currentLevel, 0, 'Após atingir nível máximo (2), deve reiniciar para Nível 0');

    // Reiniciado no Nível 0 -> 2 USD -> LOSS -> vai para Nível 1 -> WIN -> volta para Nível 0
    client.advanceServerTimestampSec(300);
    client.setCandles('AUDUSD', buildStrongAuthorizedCandles(client.getServerTimestampSec()));
    await runtime.executeAutoFlowCycleForTest();
    assert.equal(client.buyCalls[3].amount, 2);
    await client.settleOrder(client.buyCalls[3].orderId, 'LOSS');
    assert.equal(runtime.getSnapshot().riskStats.galeState?.currentLevel, 1);

    client.advanceServerTimestampSec(300);
    client.setCandles('AUDUSD', buildStrongAuthorizedCandles(client.getServerTimestampSec()));
    await runtime.executeAutoFlowCycleForTest();
    assert.equal(client.buyCalls[4].amount, 4);
    await client.settleOrder(client.buyCalls[4].orderId, 'WIN', 90);
    assert.equal(runtime.getSnapshot().riskStats.galeState?.currentLevel, 0, 'Após WIN em qualquer nível Gale, deve reiniciar imediatamente para Nível 0');

    console.log('[PASS] Teste 9: Gale ligado respeitou níveis máximos (2 -> 4 -> 8 -> reset) e reset em WIN.');
  } finally {
    runtime.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

// ============================================================================
// TESTE 10: Perda seguida de nova operação
// ============================================================================
{
  const userKey = 'test-10-loss-then-next';
  const nowSec = Math.floor(1_750_100_030 / 60) * 60 + 60;
  const client = new MockBrokerClient({ serverTimestampSec: nowSec, initialBalance: 200 });
  client.setAssets([makeOpenAsset('USDCAD-OTC', { otc: true, isOpen: true, payout: 89 })]);
  client.setCandles('USDCAD-OTC', buildStrongAuthorizedCandles(nowSec));

  const runtime = await createAndSyncRuntime({
    userKey,
    client,
    configOverrides: {
      assetSelectionMode: 'MANUAL',
      selectedAssets: ['USDCAD-OTC'],
      activeChartAsset: 'USDCAD-OTC',
      stakeAmount: 2,
      dailyLossLimit: 20,
      maxConsecutiveLosses: 3,
      cooldownSeconds: 0,
    },
  });

  try {
    await runtime.startBot();
    await waitForIdle(runtime);
    assert.equal(client.buyCalls.length, 1);
    await client.settleOrder(client.buyCalls[0].orderId, 'LOSS');

    assert.equal(runtime.isEngineRunning('BINARY'), true, 'Robô deve continuar em operação após 1 perda dentro dos limites');

    client.advanceServerTimestampSec(300);
    client.setCandles('USDCAD-OTC', buildStrongAuthorizedCandles(client.getServerTimestampSec()));
    await runtime.executeAutoFlowCycleForTest();
    assert.equal(client.buyCalls.length, 2, 'Robô deve executar normalmente nova operação após perda');
    await client.settleOrder(client.buyCalls[1].orderId, 'WIN', 89);

    const trades = listTrades(userKey, 10);
    assert.equal(trades.filter((t) => t.status === 'LOSS').length, 1);
    assert.equal(trades.filter((t) => t.status === 'WIN').length, 1);
    console.log('[PASS] Teste 10: Perda seguida de nova operação executada normalmente.');
  } finally {
    runtime.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

// ============================================================================
// TESTE 11: Estratégias diferentes a produzir sinais simultâneos
// ============================================================================
{
  const userKey = 'test-11-simultaneous-strategies';
  const nowSec = Math.floor(1_750_110_030 / 60) * 60 + 60;
  const client = new MockBrokerClient({ serverTimestampSec: nowSec, initialBalance: 200 });

  // Parte A: Mesmo ativo — múltiplos sinais simultâneos no Gestor Central (autonomia sem veto global)
  const central = new CentralMultiStrategyManager();
  const baseRisk = {
    maxSimultaneousTrades: 3,
    minScore: 85,
    stopLossUsd: 20,
    takeProfitUsd: 40,
    minBalanceUsd: 2,
    minPayoutPercent: 70,
    currentBalanceUsd: 200,
    sessionProfitUsd: 0,
    openTradesCount: 0,
    openPositionsPerAsset: {},
  };

  // Mesmo ativo, 2 estratégias concordam na direção enquanto outras 14 ficam em HOLD -> executa maior score
  const multiAgreeDecision = central.evaluateSignalsForExecution({
    signals: [
      {
        strategyId: 'VELA_DE_COMANDO',
        strategyName: 'Vela de Comando',
        asset: 'EURUSD',
        timeframeSeconds: 60,
        durationMinutes: 1,
        direction: 'CALL',
        score: 94,
        authorized: true,
        rationale: 'Modelo A validado',
        timestamp: Date.now(),
        closedCandleTime: 1_750_110_000,
      },
      {
        strategyId: 'TERCEIRA_VELA',
        strategyName: 'Continuação na Terceira Vela',
        asset: 'EURUSD',
        timeframeSeconds: 60,
        durationMinutes: 1,
        direction: 'CALL',
        score: 89,
        authorized: true,
        rationale: 'Continuação 3ª vela confirmada',
        timestamp: Date.now(),
        closedCandleTime: 1_750_110_000,
      },
    ],
    riskConfig: baseRisk,
    assetInfo: makeOpenAsset('EURUSD'),
    userKey,
  });
  assert.equal(multiAgreeDecision.action, 'EXECUTAR');
  assert.equal(multiAgreeDecision.selectedSignal?.strategyId, 'VELA_DE_COMANDO');

  // Mesmo ativo, sinais simultâneos opostos -> seleciona a estratégia válida de maior pontuação sem BLOQUEAR_CONFLITO
  const conflictClose = central.evaluateSignalsForExecution({
    signals: [
      {
        strategyId: 'FINAL_DE_TAXA',
        strategyName: 'Final de Taxa',
        asset: 'GBPUSD',
        timeframeSeconds: 60,
        durationMinutes: 1,
        direction: 'CALL',
        score: 90,
        authorized: true,
        rationale: 'Final de taxa inferior',
        timestamp: Date.now(),
        closedCandleTime: 1_750_110_000,
      },
      {
        strategyId: 'TRAVAMENTO_PAVIO',
        strategyName: 'Travamento de Pavio',
        asset: 'GBPUSD',
        timeframeSeconds: 60,
        durationMinutes: 1,
        direction: 'PUT',
        score: 87,
        authorized: true,
        rationale: 'Travamento superior',
        timestamp: Date.now(),
        closedCandleTime: 1_750_110_000,
      },
    ],
    riskConfig: baseRisk,
    assetInfo: makeOpenAsset('GBPUSD'),
    userKey,
  });
  assert.equal(conflictClose.action, 'EXECUTAR');
  assert.equal(conflictClose.selectedSignal?.strategyId, 'FINAL_DE_TAXA');

  // Parte B: Ativos distintos com operações simultâneas em aberto no runtime real
  client.setAssets([
    makeOpenAsset('EURCHF', { otc: false, isOpen: true, payout: 90 }),
    makeOpenAsset('GBPJPY', { otc: false, isOpen: true, payout: 90 }),
  ]);
  client.setCandles('EURCHF', buildStrongAuthorizedCandles(nowSec));
  client.setCandles('GBPJPY', buildStrongAuthorizedCandles(nowSec));

  const runtime = await createAndSyncRuntime({
    userKey,
    client,
    configOverrides: {
      assetSelectionMode: 'AUTO',
      selectedAssets: ['EURCHF', 'GBPJPY'],
      activeChartAsset: 'EURCHF',
      stakeAmount: 2,
      maxConcurrentTrades: 2,
      maxExposureAmount: 10,
      cooldownSeconds: 0,
    },
  });

  try {
    await runtime.startBot();
    await waitForIdle(runtime);
    assert.equal(client.buyCalls.length, 1, '1ª entrada simultânea aberta');

    client.advanceServerTimestampSec(300);
    // Muda o primeiro ativo para HOLD para garantir que o segundo ativo abra em simultâneo
    const firstAsset = client.buyCalls[0].asset;
    const secondAsset = firstAsset === 'EURCHF' ? 'GBPJPY' : 'EURCHF';
    client.setCandles(firstAsset, buildWeakHoldCandles(client.getServerTimestampSec()));
    client.setCandles(secondAsset, buildStrongAuthorizedCandles(client.getServerTimestampSec()));

    await runtime.executeAutoFlowCycleForTest();
    assert.equal(client.buyCalls.length, 2, '2ª entrada simultânea deve abrir noutro ativo enquanto a 1ª permanece aberta');
    assert.notEqual(client.buyCalls[0].asset, client.buyCalls[1].asset);
    assert.equal(listTrades(userKey, 20).filter((t) => t.status === 'OPEN').length, 2);
    console.log('[PASS] Teste 11: Sinais simultâneos e confluência/conflito resolvidos com autonomia das estratégias.');
  } finally {
    runtime.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

// ============================================================================
// TESTE 12: Reinicialização do robô com operações ainda abertas
// ============================================================================
{
  const userKey = 'test-12-restart-open-trades';
  const nowSec = Math.floor(1_750_120_030 / 60) * 60 + 60;
  const client1 = new MockBrokerClient({ serverTimestampSec: nowSec, initialBalance: 200 });
  client1.setAssets([
    makeOpenAsset('CADJPY', { otc: false, isOpen: true, payout: 90 }),
    makeOpenAsset('CHFJPY', { otc: false, isOpen: true, payout: 90 }),
  ]);
  client1.setCandles('CADJPY', buildStrongAuthorizedCandles(nowSec));
  client1.setCandles('CHFJPY', buildWeakHoldCandles(nowSec));

  const runtime1 = await createAndSyncRuntime({
    userKey,
    client: client1,
    configOverrides: {
      assetSelectionMode: 'AUTO',
      selectedAssets: ['CADJPY', 'CHFJPY'],
      activeChartAsset: 'CADJPY',
      stakeAmount: 4,
      maxConcurrentTrades: 1, // Apenas 1 operação simultânea permitida
      maxExposureAmount: 10,
      galeConfig: { enabled: true, maxLevels: 2, multiplier: 2 },
      cooldownSeconds: 0,
    },
  });

  let openOrderId = '';
  let openTradeId = '';
  let openPosId = '';

  try {
    await runtime1.startBot();
    await waitForIdle(runtime1);

    assert.equal(client1.buyCalls.length, 1);
    openOrderId = client1.buyCalls[0].orderId;
    const savedBeforeRestart = listTrades(userKey, 10);
    assert.equal(savedBeforeRestart.length, 1);
    assert.equal(savedBeforeRestart[0].status, 'OPEN');
    openTradeId = savedBeforeRestart[0].id;
    openPosId = savedBeforeRestart[0].brokerPositionId ?? '';
  } finally {
    // Simula reinicialização destruindo a instância em memória sem apagar o SQLite
    runtime1.destroy();
  }

  // Nova instância do cliente/runtime após reinício (mantendo posição aberta na corretora)
  const client2 = new MockBrokerClient({ serverTimestampSec: nowSec + 10, initialBalance: 196 });
  client2.setAssets([
    makeOpenAsset('CADJPY', { otc: false, isOpen: true, payout: 90 }),
    makeOpenAsset('CHFJPY', { otc: false, isOpen: true, payout: 90 }),
  ]);
  client2.setCandles('CADJPY', buildStrongAuthorizedCandles(nowSec + 10));
  client2.setCandles('CHFJPY', buildStrongAuthorizedCandles(nowSec + 10));

  const runtime2 = new UserBotRuntime({
    rawToken: `tok-${userKey}-restarted`,
    userKey,
    userEmail: `${userKey}@guany.bot`,
    userName: 'Guany AutoTest Restarted',
    realAccountConfirmed: true,
    demoValidated: true,
    client: client2,
  });
  client2.emit('assetsUpdated', client2.getCachedAssets());
  await runtime2.syncReconciliationNow();

  try {
    const restoredSnap = runtime2.getSnapshot();
    const restoredOpen = restoredSnap.trades.filter((t) => t.status === 'OPEN');
    assert.equal(restoredOpen.length, 1, 'Runtime reiniciado deve restaurar a operação OPEN do SQLite');
    assert.equal(restoredOpen[0].id, openTradeId);
    assert.equal(restoredSnap.riskStats.openExposureAmount, 4, 'Exposição aberta deve refletir a operação restaurada (4.00)');

    // Ao reiniciar e tentar operar enquanto maxConcurrentTrades=1 está ocupado pela operação restaurada, não deve abrir duplicada/exceder
    await runtime2.startBot();
    await waitForIdle(runtime2);
    assert.equal(client2.buyCalls.length, 0, 'Não deve abrir nova operação enquanto operação restaurada ocupa maxConcurrentTrades=1');

    // Quando a corretora liquida a operação que estava aberta antes do reinício, o runtime2 deve liquidá-la normalmente
    client2.setBalanceAmount(196 + 7.6);
    client2.emit('orderSettled', {
      orderId: openOrderId,
      positionId: openPosId || undefined,
      linkedIds: [openOrderId, openPosId].filter(Boolean),
      asset: 'CADJPY',
      direction: 'CALL',
      amount: 4,
      status: 'WIN',
      profit: 3.6,
      payoutAmount: 7.6,
      openPrice: 1.105,
      closePrice: 1.1062,
      closedAtMs: Date.now(),
    });
    await new Promise((r) => setTimeout(r, 60));

    const postSettle = listTrades(userKey, 10);
    assert.equal(postSettle[0].status, 'WIN', 'Operação aberta antes do reinício deve liquidar para WIN no runtime restaurado');
    assert.equal(postSettle[0].profit, 3.6);
    console.log('[PASS] Teste 12: Reinicialização com operação aberta recuperada e liquidada com integridade.');
  } finally {
    runtime2.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

// ============================================================================
// TESTE 13: Sinal PROXIMA_VELA detetado a meio da vela NÃO entra em :59 e executa em :00 no preço onde a vela nasce
// ============================================================================
{
  const userKey = 'test-13-midcandle-proxima-vela-survival';
  const baseCandleStart = Math.floor(1_750_130_000 / 60) * 60;
  const client = new MockBrokerClient({ serverTimestampSec: baseCandleStart + 20, initialBalance: 200 });
  client.setAssets([makeOpenAsset('EURUSD', { otc: false, isOpen: true, payout: 90 })]);
  const initialCandles = buildStrongAuthorizedCandles(baseCandleStart + 20);
  client.setCandles('EURUSD', initialCandles);

  const runtime = await createAndSyncRuntime({
    userKey,
    client,
    configOverrides: {
      assetSelectionMode: 'MANUAL',
      selectedAssets: ['EURUSD'],
      activeChartAsset: 'EURUSD',
      stakeAmount: 5,
      maxConcurrentTrades: 1,
      cooldownSeconds: 0,
      requireEntryConfirmation: false,
    },
  });

  try {
    await runtime.startBot();
    await waitForIdle(runtime);

    // Aos :20 da vela atual, PROXIMA_VELA deve estar em PREPARANDO_PROXIMA_VELA e NÃO disparar antes de :00
    assert.equal(client.buyCalls.length, 0, 'Não deve enviar ordem PROXIMA_VELA aos :20');
    const snap20 = runtime.getSnapshot();
    assert.ok(snap20.entryTiming, 'Snapshot deve incluir estado entryTiming');
    assert.equal(snap20.entryTiming.active.length, 1, 'Sinal PROXIMA_VELA deve estar ativo no sincronizador');
    assert.equal(snap20.entryTiming.active[0].state, 'PREPARANDO_PROXIMA_VELA');
    assert.equal(snap20.entryTiming.active[0].candleOpenTime, baseCandleStart + 60);

    // Novos ciclos aos :35, :48 e :59 NÃO podem invalidar o sinal nem antecipar a entrada antes de a vela nascer!
    client.setServerTimestampSec(baseCandleStart + 35);
    await runtime.executeAutoFlowCycleForTest();
    client.setServerTimestampSec(baseCandleStart + 48);
    await runtime.executeAutoFlowCycleForTest();
    client.setServerTimestampSec(baseCandleStart + 59);
    const formingBar = initialCandles[initialCandles.length - 1];
    client.emit('candleTick', { asset: 'EURUSD', size: 60, candle: { ...formingBar, close: formingBar.close + 0.00001 } });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(client.buyCalls.length, 0, 'NUNCA deve disparar em :59 antes da abertura oficial da vela (:00)');
    assert.equal(
      runtime.getSnapshot().entryTiming?.active.length,
      1,
      'Sinal em preparação deve aguardar a abertura oficial (:00) sem ser invalidado',
    );

    // Aos :00 exatos, nasce a nova vela com preço de abertura específico (bornOpenPrice) -> captura e executa no preço onde nasce!
    const bornOpenPrice = Number((formingBar.close + 0.00035).toFixed(5));
    const bornCandle: Candle = {
      id: formingBar.id ? formingBar.id + 1 : 999,
      from: baseCandleStart + 60,
      to: baseCandleStart + 120,
      open: bornOpenPrice,
      close: bornOpenPrice,
      min: bornOpenPrice,
      max: bornOpenPrice,
      volume: 1,
    };
    client.setServerTimestampSec(baseCandleStart + 60);
    client.emit('candleTick', { asset: 'EURUSD', size: 60, candle: bornCandle });

    const deadline = Date.now() + 2000;
    while (client.buyCalls.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    await waitForIdle(runtime);

    assert.equal(client.buyCalls.length, 1, 'Ordem PROXIMA_VELA deve ser executada na abertura exata da vela (:00)');
    assert.equal(client.buyCalls[0].asset, 'EURUSD');
    assert.equal(client.buyCalls[0].amount, 5);
    const executedTrade = listTrades(userKey, 5)[0];
    assert.equal(executedTrade.targetCandleOpenPrice, bornOpenPrice, 'Preço alvo deve corresponder ao preço exato onde a vela nasceu');
    assert.equal(executedTrade.entryPrice, bornOpenPrice, 'entryPrice registado deve corresponder ao preço de nascimento da vela');
    console.log('[PASS] Teste 13: Sinal PROXIMA_VELA aguardou até :00 (sem antecipar :59) e executou na abertura no preço de nascimento.');
  } finally {
    runtime.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

// ============================================================================
// TESTE 14: Bloqueio pré-ordem liberta chave de execução e aciona fallback AUTO
// ============================================================================
{
  const userKey = 'test-14-preorder-fail-releases-key-and-fallback';
  const baseCandleStart = Math.floor(1_750_140_000 / 60) * 60;
  const nowSec = baseCandleStart + 60;

  class FlakyPreOrderMockClient extends MockBrokerClient {
    failForceRefreshForAsset: string | null = 'EURUSD';
    override async verifyAssetAvailability(
      asset: string,
      durationMinutes: number,
      options?: { forceRefresh?: boolean; allowDigitalFallback?: boolean; amount?: number },
    ): Promise<AssetAvailabilityCheck> {
      if (options?.forceRefresh && asset === this.failForceRefreshForAsset) {
        return {
          asset,
          available: false,
          status: 'UNAVAILABLE',
          reason: `Ativo ${asset} suspenso momentaneamente no pré-ordem.`,
          rejectionCategory: 'ASSET_CLOSED',
          optionType: 'closed',
          payoutPercent: null,
          checkedAt: Date.now(),
        };
      }
      return super.verifyAssetAvailability(asset, durationMinutes);
    }
  }

  const client = new FlakyPreOrderMockClient({ serverTimestampSec: nowSec, initialBalance: 200 });
  client.setAssets([
    makeOpenAsset('EURUSD', { otc: false, isOpen: true, payout: 95 }),
    makeOpenAsset('GBPUSD', { otc: false, isOpen: true, payout: 88 }),
  ]);
  client.setCandles('EURUSD', buildStrongAuthorizedCandles(nowSec));
  client.setCandles('GBPUSD', buildStrongAuthorizedCandles(nowSec));

  const runtime = await createAndSyncRuntime({
    userKey,
    client,
    configOverrides: {
      assetSelectionMode: 'AUTO',
      selectedAssets: ['EURUSD', 'GBPUSD'],
      activeChartAsset: 'EURUSD',
      stakeAmount: 4,
      maxConcurrentTrades: 2,
      maxExposureAmount: 20,
      cooldownSeconds: 0,
      requireEntryConfirmation: false,
    },
  });

  try {
    await runtime.startBot();
    await waitForIdle(runtime);

    // EURUSD tem maior payout (95%), falha no pré-ordem (forceRefresh) -> deve tentar GBPUSD no mesmo ciclo!
    assert.equal(client.buyCalls.length, 1, 'Modo AUTO deve executar o 2º candidato (GBPUSD) após falha pré-ordem do 1º');
    assert.equal(client.buyCalls[0].asset, 'GBPUSD');

    // Quando EURUSD volta a ficar disponível NA MESMA VELA, a chave libertada permite executar EURUSD sem bloqueio de 5m!
    client.failForceRefreshForAsset = null;
    await runtime.executeAutoFlowCycleForTest();
    assert.equal(client.buyCalls.length, 2, 'Chave libertada após bloqueio pré-ordem deve permitir operar EURUSD quando reabrir');
    assert.equal(client.buyCalls[1].asset, 'EURUSD');

    console.log('[PASS] Teste 14: Bloqueio pré-ordem libertou chave de execução e executou fallback AUTO + reentrada.');
  } finally {
    runtime.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

console.log('=== TODOS OS 14 TESTES DE FLUXO AUTOMÁTICO, CATALOGAÇÃO, CAPITAL & GALE PASSARAM! ===');
