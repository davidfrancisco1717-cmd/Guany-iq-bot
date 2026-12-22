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
  ConcreteStrategyId,
  ConnectionStatus,
  IndependentStrategyAnalysis,
  RejectionCategory,
  TradeDirection,
  TradeRecord,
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
  DEFAULT_BOT_CONFIG,
  getBotConfig,
  insertTrade,
  listTrades,
  saveBotConfig,
} from '../db/database.ts';
import { UserBotRuntime } from './BotManager.ts';
import {
  calculateGaleSchedule,
  evaluateCapitalEntryGuard,
} from './CapitalGaleManager.ts';
import { CentralMultiStrategyManager } from './CentralMultiStrategyManager.ts';
import { calculateForexPositionVolume } from './ForexCfdEngine.ts';
import { IQOptionClient } from '../iqoption/IQOptionClient.ts';
import { QuotexClient } from '../quotex/QuotexClient.ts';

class MockPracticeBrokerClient extends EventEmitter implements BrokerClient {
  readonly brokerId: BrokerId = 'IQ_OPTION';
  readonly brokerLabel = 'IQ Option (Teste PRACTICE)';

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

  constructor(params?: { initialBalance?: number; currency?: string; serverTimestampSec?: number }) {
    super();
    this.serverTimestampSec = params?.serverTimestampSec ?? 1_750_200_030;
    this.balances = [
      {
        id: 2001,
        type: 4,
        mode: 'PRACTICE',
        amount: params?.initialBalance ?? 500,
        currency: params?.currency ?? 'USD',
      },
    ];
  }

  advanceServerTimestampSec(deltaSec: number): void {
    this.serverTimestampSec += deltaSec;
  }

  getServerTimestampSec(): number {
    return this.serverTimestampSec;
  }

  getServerTimestampMs(): number {
    return this.serverTimestampSec * 1000;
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
    return { email: 'practice@guany.bot', name: 'Practice Tester' };
  }

  getCachedAssets(): AssetMarketInfo[] {
    return this.assets.map((a) => ({ ...a }));
  }

  async connect(): Promise<{ balances: BrokerBalance[]; email: string; name: string }> {
    this.connectionStatus = 'CONNECTED';
    return { balances: this.getBalancesList(), ...this.getUserInfo() };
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
    this.balances[0].amount = 500;
  }

  async refreshInitializationData(): Promise<AssetMarketInfo[]> {
    return this.getCachedAssets();
  }

  async verifyAssetAvailability(asset: string, durationMinutes: number): Promise<AssetAvailabilityCheck> {
    const found = this.assets.find((a) => a.name === asset);
    const now = Date.now();
    if (!found || !found.isOpen || found.availabilityStatus !== 'AVAILABLE') {
      return {
        asset,
        available: false,
        status: 'UNAVAILABLE',
        reason: `Ativo ${asset} fechado.`,
        rejectionCategory: 'ASSET_CLOSED',
        optionType: 'closed',
        payoutPercent: null,
        checkedAt: now,
      };
    }
    return {
      asset,
      available: true,
      status: 'AVAILABLE',
      reason: 'Disponível',
      optionType: found.optionType,
      payoutPercent: found.payoutPercent ?? 90,
      checkedAt: now,
      activeId: found.id,
      minAmount: found.minAmount ?? 1,
      maxAmount: found.maxAmount ?? 5000,
      supportedExpirations: found.supportedExpirations ?? [1, 5],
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
      reason: 'CFD desativado.',
      availableLeverages: [],
      minAmount: null,
      checkedAt: Date.now(),
    };
  }

  subscribeCandles(): void {}

  async getCandles(activeName: string): Promise<Candle[]> {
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
    if (!found || !found.isOpen) {
      return { success: false, rejectionReason: 'Ativo indisponível', rejectionCategory: 'ASSET_CLOSED' };
    }
    const bal = this.getActiveBalance();
    if (!bal || bal.amount < params.amount) {
      return { success: false, rejectionReason: 'Saldo insuficiente', rejectionCategory: 'INSUFFICIENT_BALANCE' };
    }
    this.orderSeq += 1;
    const orderId = `STRICT-ORD-${this.orderSeq}-${crypto.randomUUID().slice(0, 6)}`;
    const positionId = `STRICT-POS-${this.orderSeq}`;
    bal.amount = Number((bal.amount - params.amount).toFixed(2));
    const nowMs = Date.now();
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
      expirationAtMs: nowMs + params.durationMinutes * 60_000,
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
      expirationTimestamp: openPos.expirationAtMs ?? undefined,
      activeIdUsed: found.id,
      modality: 'turbo',
    };
  }

  async settleOrder(orderId: string, outcome: 'WIN' | 'LOSS' | 'EQUAL', payoutPercent = 90): Promise<OrderSettlement> {
    const pos = this.openPositions.get(orderId);
    if (!pos) throw new Error(`Ordem não encontrada: ${orderId}`);
    this.openPositions.delete(orderId);
    const amount = pos.amount ?? 10;
    const profit = outcome === 'WIN' ? Number((amount * (payoutPercent / 100)).toFixed(2)) : outcome === 'LOSS' ? -amount : 0;
    const payoutAmount = outcome === 'WIN' ? Number((amount + profit).toFixed(2)) : outcome === 'EQUAL' ? amount : 0;
    if (payoutAmount > 0) {
      this.balances[0].amount = Number((this.balances[0].amount + payoutAmount).toFixed(2));
    }
    const settledPos: BrokerOptionPositionRecord = {
      ...pos,
      status: outcome,
      profit,
      payoutAmount,
      closePrice: outcome === 'WIN' ? 1.106 : 1.104,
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
      openPrice: 1.105,
      closePrice: settledPos.closePrice ?? null,
      closedAtMs: Date.now(),
    };
    this.emit('orderSettled', settlement);
    await new Promise((r) => setTimeout(r, 40));
    return settlement;
  }

  async openForexCfdOrder(): Promise<ForexOrderResult> {
    return { success: false, rejectionReason: 'Forex não usado' };
  }
  async closeForexCfdPosition(): Promise<{ success: boolean }> {
    return { success: false };
  }
  async refreshForexPositions() {
    return [];
  }
  async queryBetInfo(orderId: string): Promise<OrderSettlement | null> {
    const found = this.closedPositions.find((p) => p.orderId === orderId);
    if (!found || (found.status !== 'WIN' && found.status !== 'LOSS' && found.status !== 'EQUAL')) return null;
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
    return this.openPositions.get(orderId) ?? this.closedPositions.find((p) => p.orderId === orderId) ?? null;
  }
  async queryOpenOptionPositions(): Promise<BrokerOptionPositionRecord[]> {
    return Array.from(this.openPositions.values());
  }
  async queryClosedOptionPositions(limit = 30): Promise<BrokerOptionPositionRecord[]> {
    return this.closedPositions.slice(0, limit);
  }
}

function buildStrongCandlesForTest(serverNowSec: number): Candle[] {
  const tf = 60;
  const currentBarFrom = Math.floor(serverNowSec / tf) * tf;
  const candles: Candle[] = [];
  const totalClosed = 44;
  let base = 1.095;
  for (let i = 0; i < totalClosed; i++) {
    const from = currentBarFrom - (totalClosed - i) * tf;
    const to = from + tf;
    let open = base;
    let close = base + 0.00025;
    let high = close + 0.0001;
    let low = open - 0.00008;
    if (i < 42) {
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
      open = base;
      close = base - 0.00045;
      low = close;
      high = open + 0.00003;
      base = close;
    } else {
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

function buildWeakCandlesForTest(serverNowSec: number): Candle[] {
  const tf = 60;
  const currentBarFrom = Math.floor(serverNowSec / tf) * tf;
  const candles: Candle[] = [];
  const totalClosed = 44;
  const anchor = 1.2;
  for (let i = 0; i <= totalClosed; i++) {
    const from = currentBarFrom - (totalClosed - i) * tf;
    const to = from + tf;
    const isNeutralTail = i >= totalClosed - 1;
    const dir = i % 2 === 0 ? 1 : -1;
    const open = isNeutralTail ? anchor : anchor - dir * 0.00007;
    const close = isNeutralTail ? anchor : anchor + dir * 0.00007;
    candles.push({
      id: i + 1,
      from,
      to,
      open: Number(open.toFixed(5)),
      close: Number(close.toFixed(5)),
      max: Number((Math.max(open, close) + 0.00005).toFixed(5)),
      min: Number((Math.min(open, close) - 0.00005).toFixed(5)),
      volume: 20,
    });
  }
  return candles;
}

async function waitForRuntimeIdle(runtime: UserBotRuntime, maxMs = 1500): Promise<void> {
  const deadline = Date.now() + maxMs;
  await new Promise((r) => setTimeout(r, 30));
  while (Date.now() < deadline) {
    const snap = runtime.getSnapshot();
    if (!snap.internalEngineStatus?.scannerActive && !snap.currentlyAnalyzingAsset) return;
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function createPracticeRuntime(
  userKey: string,
  client: MockPracticeBrokerClient,
  overrides: Partial<BotConfig>,
): Promise<UserBotRuntime> {
  clearUserEngineDataForTest(userKey);
  const runtime = new UserBotRuntime({
    rawToken: `tok-${userKey}`,
    userKey,
    userEmail: `${userKey}@guany.bot`,
    userName: 'Practice Tester',
    realAccountConfirmed: true,
    demoValidated: true,
    client,
  });
  runtime.updateConfig({
    tradingMode: 'BINARY',
    selectedMarket: 'BINARY',
    assetSelectionMode: 'MANUAL',
    selectedAssets: ['EURUSD'],
    activeChartAsset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
    stakeAmount: 10,
    dailyProfitTarget: 40,
    dailyLossLimit: 20,
    maxDailyTrades: 20,
    maxConcurrentTrades: 1,
    maxConsecutiveLosses: 3,
    maxExposureAmount: 0,
    cooldownSeconds: 0,
    minPayoutPercent: 70,
    requireEntryConfirmation: false,
    allowedMarketCategories: 'BOTH',
    galeConfig: { enabled: false, maxLevels: 2, multiplier: 2 },
    ...overrides,
  });
  client.emit('assetsUpdated', client.getCachedAssets());
  await runtime.syncReconciliationNow();
  return runtime;
}

const NOW = Date.now();
const SESSION_START = NOW - 60_000;

function makeTrade(overrides: Partial<TradeRecord> & { id?: string }): TradeRecord {
  const id = overrides.id ?? crypto.randomUUID();
  return {
    id,
    broker: 'IQ_OPTION',
    brokerOrderId: `ord-${id.slice(0, 8)}`,
    brokerPositionId: `pos-${id.slice(0, 8)}`,
    asset: 'EURUSD',
    direction: 'CALL',
    amount: 10,
    durationMinutes: 1,
    accountMode: 'PRACTICE',
    entryPrice: 1.1,
    closePrice: 1.101,
    status: 'WIN',
    profit: 8.5,
    payoutPercent: 85,
    confidenceScore: 90,
    confirmedIndicators: ['MHI'],
    rejectionReason: null,
    openedAt: SESSION_START + 1_000,
    closedAt: SESSION_START + 61_000,
    ...overrides,
  };
}

function makeConfig(overrides: Partial<BotConfig>): BotConfig {
  return {
    ...DEFAULT_BOT_CONFIG,
    galeConfig: { enabled: false, maxLevels: 2, multiplier: 2 },
    commandCandleThresholds: { ...DEFAULT_BOT_CONFIG.commandCandleThresholds },
    ...overrides,
  };
}

function makeAsset(name = 'EURUSD', payoutPercent = 85): AssetMarketInfo {
  return {
    id: 1,
    name,
    category: name.endsWith('-OTC') ? 'OTC' : 'FOREX',
    isOpen: true,
    payoutPercent,
    optionType: 'turbo',
    availabilityStatus: 'AVAILABLE',
    minAmount: 1,
    maxAmount: 1000,
    supportedExpirations: [1, 2, 5],
  };
}

function makeSignal(
  strategyId: ConcreteStrategyId,
  asset: string,
  direction: 'CALL' | 'PUT',
  score: number,
  candleTime: number,
): IndependentStrategyAnalysis {
  return {
    strategyId,
    strategyName: strategyId,
    asset,
    timeframeSeconds: 60,
    durationMinutes: 1,
    direction,
    score,
    authorized: score > 85,
    rationale: 'Teste determinístico',
    timestamp: NOW,
    closedCandleTime: candleTime,
  };
}

async function runTests() {
  console.log('=== Verificação de Obediência Absoluta às Configurações ===');

  // 1. Default config must NOT have hidden maxExposureAmount cap of 10
  assert.equal(
    DEFAULT_BOT_CONFIG.maxExposureAmount ?? 0,
    0,
    'DEFAULT_BOT_CONFIG.maxExposureAmount deve ser 0 (sem teto oculto de 10 USD)',
  );
  console.log('[PASS] 1. DEFAULT_BOT_CONFIG sem teto oculto maxExposureAmount: 10');

  // 2. Exact stakes: 2, 5, 10, 20 USD (never replaced with 4 USD or reduced)
  for (const stake of [2, 5, 10, 20]) {
    const cfg = makeConfig({
      stakeAmount: stake,
      dailyProfitTarget: 100,
      dailyLossLimit: 100,
      maxConcurrentTrades: 3,
      galeConfig: { enabled: false, maxLevels: 2, multiplier: 2 },
    });
    const guard = evaluateCapitalEntryGuard({
      config: cfg,
      trades: [],
      sessionStartedAt: SESSION_START,
      availableBalance: 500,
    });
    assert.equal(guard.allowed, true, `Entrada ${stake} USD deve ser permitida`);
    assert.equal(guard.nextStake, stake, `nextStake deve ser exatamente ${stake} USD`);
    assert.equal(guard.currentGaleLevel, 0);
  }
  console.log('[PASS] 2. Entradas exatas 2, 5, 10 e 20 USD respeitadas sem alteração silenciosa');

  // 3. Gale OFF: after 1, 2, 3 losses, stake stays EXACTLY 10 USD
  {
    const cfg = makeConfig({
      stakeAmount: 10,
      dailyLossLimit: 100,
      dailyProfitTarget: 100,
      maxConsecutiveLosses: 10,
      galeConfig: { enabled: false, maxLevels: 3, multiplier: 2 },
    });
    const losses = [
      makeTrade({ amount: 10, status: 'LOSS', profit: -10, openedAt: SESSION_START + 1000, closedAt: SESSION_START + 2000 }),
      makeTrade({ amount: 10, status: 'LOSS', profit: -10, openedAt: SESSION_START + 3000, closedAt: SESSION_START + 4000 }),
      makeTrade({ amount: 10, status: 'LOSS', profit: -10, openedAt: SESSION_START + 5000, closedAt: SESSION_START + 6000 }),
    ];
    const guard = evaluateCapitalEntryGuard({
      config: cfg,
      trades: losses,
      sessionStartedAt: SESSION_START,
      availableBalance: 500,
    });
    assert.equal(guard.allowed, true);
    assert.equal(guard.nextStake, 10, 'Com Gale OFF, stake nunca pode aumentar após perdas');
    assert.equal(guard.currentGaleLevel, 0);
    assert.equal(calculateGaleSchedule(10, { enabled: false, maxLevels: 3, multiplier: 2 }, 2).nextStake, 10);
  }
  console.log('[PASS] 3. Gale desligado mantém entrada estritamente em 10 USD após perdas');

  // 4. Take Profit 20 USD -> stops exactly at 20 USD
  {
    const cfg = makeConfig({ stakeAmount: 10, dailyProfitTarget: 20, dailyLossLimit: 50 });
    const trades = [
      makeTrade({ amount: 10, status: 'WIN', profit: 10, openedAt: SESSION_START + 1000, closedAt: SESSION_START + 2000 }),
      makeTrade({ amount: 10, status: 'WIN', profit: 10, openedAt: SESSION_START + 3000, closedAt: SESSION_START + 4000 }),
    ];
    const guard = evaluateCapitalEntryGuard({
      config: cfg,
      trades,
      sessionStartedAt: SESSION_START,
      availableBalance: 500,
    });
    assert.equal(guard.goalReached, true);
    assert.equal(guard.shouldAutoStop, true);
    assert.equal(guard.allowed, false);
    assert.equal(guard.sessionNetProfit, 20);
  }
  console.log('[PASS] 4. Take Profit 20 USD para exatamente ao atingir 20 USD');

  // 5. Stop Loss 10 USD -> stops exactly at -10 USD
  {
    const cfg = makeConfig({ stakeAmount: 10, dailyProfitTarget: 50, dailyLossLimit: 10, maxConsecutiveLosses: 10 });
    const trades = [
      makeTrade({ amount: 10, status: 'LOSS', profit: -10, openedAt: SESSION_START + 1000, closedAt: SESSION_START + 2000 }),
    ];
    const guard = evaluateCapitalEntryGuard({
      config: cfg,
      trades,
      sessionStartedAt: SESSION_START,
      availableBalance: 500,
    });
    assert.equal(guard.lossLimitReached, true);
    assert.equal(guard.shouldAutoStop, true);
    assert.equal(guard.allowed, false);
    assert.equal(guard.sessionNetProfit, -10);
  }
  console.log('[PASS] 5. Stop Loss 10 USD para exatamente ao atingir -10 USD');

  // 6. Consecutive losses: 3 stops on 3rd; 5 stops on 5th; resume cursor clears old streak
  {
    const cfg3 = makeConfig({
      stakeAmount: 5,
      dailyProfitTarget: 100,
      dailyLossLimit: 100,
      maxConsecutiveLosses: 3,
    });
    const twoLosses = [
      makeTrade({ amount: 5, status: 'LOSS', profit: -5, openedAt: SESSION_START + 1000, closedAt: SESSION_START + 2000 }),
      makeTrade({ amount: 5, status: 'LOSS', profit: -5, openedAt: SESSION_START + 3000, closedAt: SESSION_START + 4000 }),
    ];
    const g2 = evaluateCapitalEntryGuard({
      config: cfg3,
      trades: twoLosses,
      sessionStartedAt: SESSION_START,
      availableBalance: 500,
    });
    assert.equal(g2.consecutiveLossReached, false);
    assert.equal(g2.allowed, true);

    const threeLosses = [
      ...twoLosses,
      makeTrade({ amount: 5, status: 'LOSS', profit: -5, openedAt: SESSION_START + 5000, closedAt: SESSION_START + 6000 }),
    ];
    const g3 = evaluateCapitalEntryGuard({
      config: cfg3,
      trades: threeLosses,
      sessionStartedAt: SESSION_START,
      availableBalance: 500,
    });
    assert.equal(g3.consecutiveLossReached, true);
    assert.equal(g3.shouldAutoStop, true);
    assert.equal(g3.allowed, false);

    // Resume cursor clears prior streak cleanly
    const gResumed = evaluateCapitalEntryGuard({
      config: cfg3,
      trades: threeLosses,
      sessionStartedAt: SESSION_START,
      availableBalance: 500,
      consecutiveLossStreakCursorMs: SESSION_START + 10_000,
    });
    assert.equal(gResumed.consecutiveLosses, 0);
    assert.equal(gResumed.consecutiveLossReached, false);
    assert.equal(gResumed.allowed, true);

    // Config 5 consecutive losses: 3 losses must NOT stop yet
    const cfg5 = makeConfig({
      stakeAmount: 5,
      dailyProfitTarget: 100,
      dailyLossLimit: 100,
      maxConsecutiveLosses: 5,
    });
    const g5at3 = evaluateCapitalEntryGuard({
      config: cfg5,
      trades: threeLosses,
      sessionStartedAt: SESSION_START,
      availableBalance: 500,
    });
    assert.equal(g5at3.consecutiveLossReached, false);
    assert.equal(g5at3.allowed, true);
  }
  console.log('[PASS] 6. Perdas consecutivas (3 e 5) e cursor de retoma manual validados');

  // 7. Simultaneous trades: 3 allowed (even on same asset in CentralMultiStrategyManager!); 1 blocks 2nd
  {
    const cfg3 = makeConfig({ stakeAmount: 10, maxConcurrentTrades: 3, dailyLossLimit: 100, dailyProfitTarget: 100 });
    const twoOpen = [
      makeTrade({ asset: 'EURUSD', amount: 10, status: 'OPEN', profit: 0, closedAt: null }),
      makeTrade({ asset: 'GBPUSD', amount: 10, status: 'OPEN', profit: 0, closedAt: null }),
    ];
    const gAllow3rd = evaluateCapitalEntryGuard({
      config: cfg3,
      trades: twoOpen,
      sessionStartedAt: SESSION_START,
      availableBalance: 500,
    });
    assert.equal(gAllow3rd.allowed, true, 'Com maxConcurrentTrades=3 e 2 abertas de 10 USD, 3ª deve ser permitida');
    assert.equal(gAllow3rd.maxConcurrentReached, false);
    assert.equal(gAllow3rd.nextStake, 10);

    const threeOpen = [
      ...twoOpen,
      makeTrade({ asset: 'EURJPY', amount: 10, status: 'OPEN', profit: 0, closedAt: null }),
    ];
    const gBlock4th = evaluateCapitalEntryGuard({
      config: cfg3,
      trades: threeOpen,
      sessionStartedAt: SESSION_START,
      availableBalance: 500,
    });
    assert.equal(gBlock4th.allowed, false);
    assert.equal(gBlock4th.maxConcurrentReached, true);

    // CentralMultiStrategyManager allows concurrent trade on same asset when maxSimultaneousTrades=3 (different candle)
    const cm = new CentralMultiStrategyManager();
    const dec = cm.evaluateSignalsForExecution({
      signals: [makeSignal('MHI', 'EURUSD', 'CALL', 92, 1700000060)],
      riskConfig: {
        maxSimultaneousTrades: 3,
        minScore: 85,
        stopLossUsd: 100,
        takeProfitUsd: 100,
        minBalanceUsd: 10,
        minPayoutPercent: 75,
        currentBalanceUsd: 500,
        sessionProfitUsd: 0,
        openTradesCount: 2,
        openPositionsPerAsset: { EURUSD: 2 },
      },
      assetInfo: makeAsset('EURUSD', 85),
      userKey: 'u-conc',
      accountMode: 'PRACTICE',
    });
    assert.equal(dec.action, 'EXECUTAR', 'Gestor Central deve permitir até maxSimultaneousTrades=3 mesmo no mesmo ativo');

    // maxConcurrentTrades=1 blocks 2nd
    const cfg1 = makeConfig({ stakeAmount: 10, maxConcurrentTrades: 1, dailyLossLimit: 100, dailyProfitTarget: 100 });
    const gBlock2nd = evaluateCapitalEntryGuard({
      config: cfg1,
      trades: [makeTrade({ asset: 'EURUSD', amount: 10, status: 'OPEN', profit: 0, closedAt: null })],
      sessionStartedAt: SESSION_START,
      availableBalance: 500,
    });
    assert.equal(gBlock2nd.allowed, false);
    assert.equal(gBlock2nd.maxConcurrentReached, true);
  }
  console.log('[PASS] 7. Operações simultâneas (3 permite até 3, 1 bloqueia 2ª) validadas');

  // 8. Gale ON: exact progression, never silently shrinks when exceeding remaining SL
  {
    const cfg = makeConfig({
      stakeAmount: 10,
      dailyLossLimit: 20,
      dailyProfitTarget: 100,
      maxConsecutiveLosses: 10,
      galeConfig: { enabled: true, maxLevels: 2, multiplier: 2 },
    });
    const oneLoss = [
      makeTrade({ amount: 10, status: 'LOSS', profit: -10, galeLevel: 0, openedAt: SESSION_START + 1000, closedAt: SESSION_START + 2000 }),
    ];
    const guard = evaluateCapitalEntryGuard({
      config: cfg,
      trades: oneLoss,
      sessionStartedAt: SESSION_START,
      availableBalance: 500,
    });
    assert.equal(guard.nextStake, 20, 'Gale N1 deve permanecer exatamente 20 (nunca reduzido silenciosamente para 10)');
    assert.equal(guard.galeRiskCapReached, true, 'Deve bloquear pois 20 > dailyLossRemaining (10)');
    assert.equal(guard.allowed, false);
  }
  console.log('[PASS] 8. Gale ON calcula valor exato e bloqueia sem reduzir quando excede Stop Loss restante');

  // 9. Forex FIXED volume obeys exact configured amount (no silent 25% cap or min raise)
  {
    const fxBase = {
      activeForexAsset: 'EURUSD',
      selectedForexAssets: ['EURUSD'],
      timeframeSeconds: 300,
      riskPercentPerTrade: 1,
      volumeMode: 'FIXED' as const,
      fixedVolumeAmount: 10,
      leverage: 50,
      stopLossAtrMultiplier: 1.5,
      takeProfitRiskReward: 2,
      maxConcurrentPositions: 2,
      dailyLossLimit: 50,
      dailyProfitTarget: 100,
      maxDailyTrades: 15,
      minConfidence: 72,
      cooldownSeconds: 60,
    };
    const exact = calculateForexPositionVolume({
      balanceAmount: 30, // 25% would be 7.50 — MUST send 10.00!
      dailyLossRemaining: 50,
      forexConfig: fxBase,
      minBrokerAmount: 1,
    });
    assert.equal(exact.allowed, true);
    assert.equal(exact.volume, 10, 'Forex FIXED deve enviar 10.00 exato (não cortar para 25% = 7.50)');

    const belowMin = calculateForexPositionVolume({
      balanceAmount: 100,
      dailyLossRemaining: 50,
      forexConfig: { ...fxBase, fixedVolumeAmount: 0.5 },
      minBrokerAmount: 1,
    });
    assert.equal(belowMin.allowed, false);
    assert.equal(belowMin.volume, 0, 'Abaixo do mínimo da corretora deve bloquear, nunca aumentar silenciosamente');

    const overSl = calculateForexPositionVolume({
      balanceAmount: 100,
      dailyLossRemaining: 8,
      forexConfig: { ...fxBase, fixedVolumeAmount: 10 },
      minBrokerAmount: 1,
    });
    assert.equal(overSl.allowed, false);
    assert.equal(overSl.volume, 0, 'Acima do SL restante deve bloquear, nunca reduzir silenciosamente');
  }
  console.log('[PASS] 9. Forex FIXED obedece volume exato sem corte de 25% nem ajuste silencioso');

  // 10. Broker rules (IQ Option & Quotex): reject invalid min/max/precision with clear message
  {
    const iq = new IQOptionClient();
    const iqInternal = iq as unknown as {
      status: string;
      ws: { readyState: number };
      initAssetsCache: Map<string, AssetMarketInfo>;
      initDataFetchedAt: number;
      digitalFetchedAt: number;
      balances: Array<{ id: number; type: number; amount: number; currency: string; mode: 'PRACTICE' | 'REAL' }>;
      activeBalanceId: number;
    };
    iqInternal.status = 'CONNECTED';
    iqInternal.ws = { readyState: 1 };
    iqInternal.initDataFetchedAt = Date.now();
    iqInternal.digitalFetchedAt = Date.now();
    iqInternal.initAssetsCache.set('EURUSD', {
      ...makeAsset('EURUSD', 85),
      turboOpen: true,
      turboActiveId: 1,
      turboPayoutPercent: 85,
      turboDeadtimeSeconds: 10,
      turboSupportedExpirations: [1, 2, 5],
      turboMinAmount: 2,
      turboMaxAmount: 500,
      minAmount: 2,
      maxAmount: 500,
    });
    iqInternal.balances = [{ id: 1, type: 4, amount: 1000, currency: 'USD', mode: 'PRACTICE' }];
    iqInternal.activeBalanceId = 1;

    const rLow = await iq.verifyAssetAvailability('EURUSD', 1, { amount: 1 });
    assert.equal(rLow.available, false);
    assert.equal(rLow.rejectionCategory, 'INVALID_AMOUNT');
    assert.match(rLow.reason, /mínimo|2\.00/i);
    assert.match(rLow.reason, /não foi alterado automaticamente/i);

    const rHigh = await iq.verifyAssetAvailability('EURUSD', 1, { amount: 600 });
    assert.equal(rHigh.available, false);
    assert.equal(rHigh.rejectionCategory, 'INVALID_AMOUNT');
    assert.match(rHigh.reason, /máximo|500\.00/i);

    const rPrec = await iq.verifyAssetAvailability('EURUSD', 1, { amount: 10.123 });
    assert.equal(rPrec.available, false);
    assert.equal(rPrec.rejectionCategory, 'INVALID_AMOUNT');
    assert.match(rPrec.reason, /precisão|0\.01/i);

    const rOk10 = await iq.verifyAssetAvailability('EURUSD', 1, { amount: 10 });
    assert.equal(rOk10.available, true);

    const qx = new QuotexClient();
    const qxInternal = qx as unknown as {
      status: string;
      ws: { readyState: number };
      sessionToken: string;
      initDataFetchedAt: number;
      assetsCache: Map<string, AssetMarketInfo>;
      balances: Array<{ id: number; amount: number; currency: string; mode: 'PRACTICE' | 'REAL' }>;
      accountMode: 'PRACTICE' | 'REAL';
    };
    qxInternal.status = 'CONNECTED';
    qxInternal.ws = { readyState: 1 };
    qxInternal.sessionToken = 'test-token';
    qxInternal.initDataFetchedAt = Date.now();
    qxInternal.assetsCache.set('EURUSD', {
      ...makeAsset('EURUSD', 85),
      minAmount: 1,
      maxAmount: 300,
    });
    qxInternal.balances = [{ id: 1, amount: 1000, currency: 'USD', mode: 'PRACTICE' }];
    qxInternal.accountMode = 'PRACTICE';

    const qLow = await qx.verifyAssetAvailability('EURUSD', 1, { amount: 0.5 });
    assert.equal(qLow.available, false);
    assert.equal(qLow.rejectionCategory, 'INVALID_AMOUNT');
    assert.match(qLow.reason, /não foi alterado automaticamente/i);

    const qPrec = await qx.verifyAssetAvailability('EURUSD', 1, { amount: 5.555 });
    assert.equal(qPrec.available, false);
    assert.equal(qPrec.rejectionCategory, 'INVALID_AMOUNT');
  }
  console.log('[PASS] 10. IQ Option e Quotex rejeitam min/max/precisão inválida sem arredondar/alterar');

  // 11. Persistence round-trip & snapshot preserves exact config values
  {
    const userKey = `strict-cfg-${crypto.randomUUID().slice(0, 8)}`;
    const saved = makeConfig({
      stakeAmount: 10,
      dailyProfitTarget: 20,
      dailyLossLimit: 10,
      maxConsecutiveLosses: 3,
      maxConcurrentTrades: 3,
      maxDailyTrades: 15,
      maxExposureAmount: 0,
      galeConfig: { enabled: false, maxLevels: 2, multiplier: 2 },
    });
    saveBotConfig(userKey, saved);
    const loaded = getBotConfig(userKey);
    assert.equal(loaded.stakeAmount, 10);
    assert.equal(loaded.dailyProfitTarget, 20);
    assert.equal(loaded.dailyLossLimit, 10);
    assert.equal(loaded.maxConsecutiveLosses, 3);
    assert.equal(loaded.maxConcurrentTrades, 3);
    assert.equal(loaded.maxDailyTrades, 15);
    assert.equal(loaded.maxExposureAmount, 0);
    assert.equal(loaded.galeConfig?.enabled, false);

    insertTrade(userKey, makeTrade({
      asset: 'EURUSD',
      amount: 10,
      configSnapshot: {
        broker: 'IQ_OPTION',
        accountMode: 'PRACTICE',
        market: 'BINARY',
        assetSelectionMode: 'AUTO',
        selectedAssets: ['EURUSD'],
        allowedMarketCategories: 'BOTH',
        preferredStrategy: 'AUTO',
        enabledStrategies: ['MHI'],
        stakeAmount: 10,
        stakeApplied: 10,
        timeframeSeconds: 60,
        durationMinutes: 1,
        dailyProfitTarget: 20,
        dailyLossLimit: 10,
        maxConcurrentTrades: 3,
        maxDailyTrades: 15,
        maxConsecutiveLosses: 3,
        galeEnabled: false,
        galeMaxLevels: 2,
        galeMultiplier: 2,
        galeLevelApplied: 0,
        capturedAt: NOW,
      },
    }));
    const rows = listTrades(userKey, 5);
    assert.equal(rows[0].amount, 10);
    assert.equal(rows[0].configSnapshot?.stakeAmount, 10);
    assert.equal(rows[0].configSnapshot?.stakeApplied, 10);
  }
  console.log('[PASS] 11. Persistência oficial de configuração e snapshot (stakeAmount + stakeApplied) OK');

  // 12. End-to-end PRACTICE: Entrada 10 USD + simultâneas 1 + maxExposure 0 (sem teto oculto de 4 USD!)
  {
    const userKey = `strict-e2e-10-${crypto.randomUUID().slice(0, 6)}`;
    const nowSec = Math.floor(1_750_210_030 / 60) * 60 + 60;
    const client = new MockPracticeBrokerClient({ serverTimestampSec: nowSec, initialBalance: 500 });
    client.setAssets([{ ...makeAsset('EURUSD', 90), turboOpen: true, turboPayoutPercent: 90 }]);
    client.setCandles('EURUSD', buildStrongCandlesForTest(nowSec));
    const runtime = await createPracticeRuntime(userKey, client, {
      stakeAmount: 10,
      maxConcurrentTrades: 1,
      maxExposureAmount: 0,
      dailyProfitTarget: 40,
      dailyLossLimit: 20,
    });
    try {
      const startNotice = await runtime.startBot();
      assert.equal(startNotice.outcome, 'STARTED', `Esperava STARTED, recebeu ${startNotice.outcome}: ${startNotice.message}`);
      await waitForRuntimeIdle(runtime);

      const snap = runtime.getSnapshot();
      assert.equal(client.buyCalls.length, 1, 'Deve enviar 1 ordem exata de 10 USD sem bloqueio falso de 4.00');
      assert.equal(client.buyCalls[0].amount, 10, 'Corretora deve receber exatamente 10 USD');
      assert.equal(snap.riskStats.openExposureAmount, 10);
      assert.equal(snap.config.maxExposureAmount, 0);
      assert(
        snap.events.some((e) => e.message.includes('entrada 10.00 USD') && e.message.includes('simultâneas 1') && e.message.includes('exposição máx Sem teto adicional')),
        'Log de arranque deve exibir o resumo completo dos parâmetros efetivos',
      );
      assert.equal(
        snap.events.some((e) => e.message.includes('excede o teto (4.00)')),
        false,
        'Nunca pode emitir falso erro de teto de 4.00 USD',
      );
    } finally {
      runtime.destroy();
      clearUserEngineDataForTest(userKey);
    }
  }
  console.log('[PASS] 12. PRACTICE E2E: Entrada 10 USD + simultâneas 1 envia 10 USD exatos sem teto oculto de 4.00');

  // 13 & 14. End-to-end PRACTICE: Entrada 5 USD e Entrada 4 USD exatas
  for (const exactStake of [5, 4]) {
    const userKey = `strict-e2e-${exactStake}-${crypto.randomUUID().slice(0, 6)}`;
    const nowSec = Math.floor(1_750_220_030 / 60) * 60 + 60;
    const client = new MockPracticeBrokerClient({ serverTimestampSec: nowSec, initialBalance: 500 });
    client.setAssets([{ ...makeAsset('EURUSD', 90), turboOpen: true, turboPayoutPercent: 90 }]);
    client.setCandles('EURUSD', buildStrongCandlesForTest(nowSec));
    const runtime = await createPracticeRuntime(userKey, client, {
      stakeAmount: exactStake,
      maxConcurrentTrades: 1,
      maxExposureAmount: 0,
    });
    try {
      const notice = await runtime.startBot();
      assert.equal(notice.outcome, 'STARTED');
      await waitForRuntimeIdle(runtime);
      assert.equal(client.buyCalls.length, 1);
      assert.equal(client.buyCalls[0].amount, exactStake, `Corretora deve receber exatamente ${exactStake} USD`);
    } finally {
      runtime.destroy();
      clearUserEngineDataForTest(userKey);
    }
  }
  console.log('[PASS] 13 & 14. PRACTICE E2E: Entradas exatas de 5 USD e 4 USD enviadas sem alteração');

  // 15. End-to-end PRACTICE: Entrada 10 USD + exposição máxima 8 USD -> bloqueia claramente e NÃO altera 10 para 8
  {
    const userKey = `strict-e2e-10vs8-${crypto.randomUUID().slice(0, 6)}`;
    const nowSec = Math.floor(1_750_230_030 / 60) * 60 + 60;
    const client = new MockPracticeBrokerClient({ serverTimestampSec: nowSec, initialBalance: 500 });
    client.setAssets([{ ...makeAsset('EURUSD', 90), turboOpen: true, turboPayoutPercent: 90 }]);
    client.setCandles('EURUSD', buildStrongCandlesForTest(nowSec));
    const runtime = await createPracticeRuntime(userKey, client, {
      stakeAmount: 10,
      maxConcurrentTrades: 1,
      maxExposureAmount: 8,
    });
    try {
      const guard = evaluateCapitalEntryGuard({
        config: runtime.getSnapshot().config,
        trades: [],
        sessionStartedAt: Date.now() - 1000,
        availableBalance: 500,
      });
      assert.equal(guard.allowed, false);
      assert.equal(guard.exposureLimitReached, true);
      assert.match(guard.blockReason ?? '', /10\.00.*8\.00|incompatibilidade/i);

      const startNotice = await runtime.startBot();
      assert.equal(startNotice.outcome, 'ERROR', 'Arranque deve bloquear claramente quando entrada 10 > exposição máx 8');
      assert.match(startNotice.message, /10\.00.*8\.00/);
      assert.equal(client.buyCalls.length, 0, 'Nenhuma ordem pode ser enviada na incompatibilidade 10 > 8');
      assert.equal(runtime.getSnapshot().config.stakeAmount, 10, 'stakeAmount DEVE continuar exatamente 10 (nunca alterado para 8)');
      assert.equal(runtime.getSnapshot().config.maxExposureAmount, 8, 'maxExposureAmount explícito 8 deve permanecer 8');
    } finally {
      runtime.destroy();
      clearUserEngineDataForTest(userKey);
    }
  }
  console.log('[PASS] 15. PRACTICE E2E: Entrada 10 + Exposição Máx 8 bloqueia e informa incompatibilidade sem alterar 10 para 8');

  // 16. End-to-end PRACTICE: Entrada 10 USD + exposição máxima 10 USD -> permitida e envia 10 USD
  {
    const userKey = `strict-e2e-10vs10-${crypto.randomUUID().slice(0, 6)}`;
    const nowSec = Math.floor(1_750_240_030 / 60) * 60 + 60;
    const client = new MockPracticeBrokerClient({ serverTimestampSec: nowSec, initialBalance: 500 });
    client.setAssets([{ ...makeAsset('EURUSD', 90), turboOpen: true, turboPayoutPercent: 90 }]);
    client.setCandles('EURUSD', buildStrongCandlesForTest(nowSec));
    const runtime = await createPracticeRuntime(userKey, client, {
      stakeAmount: 10,
      maxConcurrentTrades: 1,
      maxExposureAmount: 10,
    });
    try {
      const startNotice = await runtime.startBot();
      assert.equal(startNotice.outcome, 'STARTED', `Esperava STARTED com 10 <= 10, recebeu ${startNotice.message}`);
      await waitForRuntimeIdle(runtime);
      assert.equal(client.buyCalls.length, 1);
      assert.equal(client.buyCalls[0].amount, 10);
    } finally {
      runtime.destroy();
      clearUserEngineDataForTest(userKey);
    }
  }
  console.log('[PASS] 16. PRACTICE E2E: Entrada 10 + Exposição Máx 10 permite e envia 10 USD');

  // 17. End-to-end PRACTICE: 2 operações simultâneas calculam exposição aberta total com precisão (20 USD) e bloqueiam 3ª
  {
    const userKey = `strict-e2e-2sim-${crypto.randomUUID().slice(0, 6)}`;
    const nowSec = Math.floor(1_750_250_030 / 60) * 60 + 60;
    const client = new MockPracticeBrokerClient({ serverTimestampSec: nowSec, initialBalance: 500 });
    client.setAssets([
      { ...makeAsset('EURUSD', 90), turboOpen: true, turboPayoutPercent: 90 },
      { ...makeAsset('GBPUSD', 90), turboOpen: true, turboPayoutPercent: 90 },
      { ...makeAsset('EURJPY', 90), turboOpen: true, turboPayoutPercent: 90 },
    ]);
    client.setCandles('EURUSD', buildStrongCandlesForTest(nowSec));
    client.setCandles('GBPUSD', buildWeakCandlesForTest(nowSec));
    client.setCandles('EURJPY', buildWeakCandlesForTest(nowSec));
    const runtime = await createPracticeRuntime(userKey, client, {
      assetSelectionMode: 'AUTO',
      selectedAssets: ['EURUSD', 'GBPUSD', 'EURJPY'],
      activeChartAsset: 'EURUSD',
      stakeAmount: 10,
      maxConcurrentTrades: 2,
      maxExposureAmount: 0,
      dailyProfitTarget: 80,
      dailyLossLimit: 50,
    });
    try {
      await runtime.startBot();
      await waitForRuntimeIdle(runtime);
      assert.equal(client.buyCalls.length, 1);
      assert.equal(runtime.getSnapshot().riskStats.openExposureAmount, 10);

      client.advanceServerTimestampSec(300);
      client.setCandles('EURUSD', buildWeakCandlesForTest(client.getServerTimestampSec()));
      client.setCandles('GBPUSD', buildStrongCandlesForTest(client.getServerTimestampSec()));
      client.setCandles('EURJPY', buildWeakCandlesForTest(client.getServerTimestampSec()));
      await runtime.executeAutoFlowCycleForTest();

      assert.equal(client.buyCalls.length, 2, '2ª operação simultânea deve abrir');
      assert.equal(client.buyCalls[0].amount, 10);
      assert.equal(client.buyCalls[1].amount, 10);
      assert.equal(runtime.getSnapshot().riskStats.openTradesCount, 2);
      assert.equal(
        runtime.getSnapshot().riskStats.openExposureAmount,
        20,
        'Exposição aberta total com 2 operações simultâneas de 10 USD deve ser exatamente 20.00',
      );

      // 3ª tentativa com limite simultâneo = 2 deve bloquear
      client.advanceServerTimestampSec(300);
      client.setCandles('EURUSD', buildWeakCandlesForTest(client.getServerTimestampSec()));
      client.setCandles('GBPUSD', buildWeakCandlesForTest(client.getServerTimestampSec()));
      client.setCandles('EURJPY', buildStrongCandlesForTest(client.getServerTimestampSec()));
      await runtime.executeAutoFlowCycleForTest();
      assert.equal(client.buyCalls.length, 2, '3ª operação simultânea acima do limite 2 deve ser bloqueada');
    } finally {
      runtime.destroy();
      clearUserEngineDataForTest(userKey);
    }
  }
  console.log('[PASS] 17. PRACTICE E2E: 2 operações simultâneas calculam exposição aberta = 20.00 USD e bloqueiam 3ª');

  // 18. End-to-end PRACTICE: Stop Loss atingido bloqueia novas entradas e para o robô
  {
    const userKey = `strict-e2e-sl-${crypto.randomUUID().slice(0, 6)}`;
    const nowSec = Math.floor(1_750_260_030 / 60) * 60 + 60;
    const client = new MockPracticeBrokerClient({ serverTimestampSec: nowSec, initialBalance: 500 });
    client.setAssets([{ ...makeAsset('EURUSD', 90), turboOpen: true, turboPayoutPercent: 90 }]);
    client.setCandles('EURUSD', buildStrongCandlesForTest(nowSec));
    const runtime = await createPracticeRuntime(userKey, client, {
      stakeAmount: 10,
      dailyLossLimit: 10,
      dailyProfitTarget: 50,
      maxConcurrentTrades: 1,
      maxConsecutiveLosses: 5,
    });
    try {
      await runtime.startBot();
      await waitForRuntimeIdle(runtime);
      assert.equal(client.buyCalls.length, 1);
      await client.settleOrder(client.buyCalls[0].orderId, 'LOSS');
      await waitForRuntimeIdle(runtime);

      assert.equal(runtime.isEngineRunning('BINARY'), false, 'Stop Loss atingido (-10 <= -10) deve parar o robô');
      assert.equal(runtime.getSnapshot().riskStats.sessionNetProfit, -10);

      client.advanceServerTimestampSec(300);
      client.setCandles('EURUSD', buildStrongCandlesForTest(client.getServerTimestampSec()));
      await runtime.executeAutoFlowCycleForTest();
      assert.equal(client.buyCalls.length, 1, 'Após Stop Loss atingido, nenhuma nova entrada pode ocorrer');
    } finally {
      runtime.destroy();
      clearUserEngineDataForTest(userKey);
    }
  }
  console.log('[PASS] 18. PRACTICE E2E: Stop Loss atingido bloqueia novas entradas e para o robô');

  // 19. End-to-end PRACTICE: Take Profit atingido bloqueia novas entradas e para o robô
  {
    const userKey = `strict-e2e-tp-${crypto.randomUUID().slice(0, 6)}`;
    const nowSec = Math.floor(1_750_270_030 / 60) * 60 + 60;
    const client = new MockPracticeBrokerClient({ serverTimestampSec: nowSec, initialBalance: 500 });
    client.setAssets([{ ...makeAsset('EURUSD', 90), turboOpen: true, turboPayoutPercent: 90 }]);
    client.setCandles('EURUSD', buildStrongCandlesForTest(nowSec));
    const runtime = await createPracticeRuntime(userKey, client, {
      stakeAmount: 10,
      dailyProfitTarget: 15, // 2 WINs de +9.00 = +18.00 >= 15.00
      dailyLossLimit: 30,
      maxConcurrentTrades: 1,
    });
    try {
      await runtime.startBot();
      await waitForRuntimeIdle(runtime);
      assert.equal(client.buyCalls.length, 1);
      await client.settleOrder(client.buyCalls[0].orderId, 'WIN', 90);
      assert.equal(runtime.isEngineRunning('BINARY'), true, 'Com +9.00 (< 15.00), deve continuar');

      client.advanceServerTimestampSec(300);
      client.setCandles('EURUSD', buildStrongCandlesForTest(client.getServerTimestampSec()));
      await runtime.executeAutoFlowCycleForTest();
      assert.equal(client.buyCalls.length, 2);
      await client.settleOrder(client.buyCalls[1].orderId, 'WIN', 90);
      await waitForRuntimeIdle(runtime);

      assert.equal(runtime.isEngineRunning('BINARY'), false, 'Take Profit atingido (+18 >= +15) deve parar o robô');
      assert.equal(runtime.getSnapshot().riskStats.goalReachedLabel, 'META ATINGIDA');

      client.advanceServerTimestampSec(300);
      client.setCandles('EURUSD', buildStrongCandlesForTest(client.getServerTimestampSec()));
      await runtime.executeAutoFlowCycleForTest();
      assert.equal(client.buyCalls.length, 2, 'Após Take Profit atingido, nenhuma nova entrada pode ocorrer');
    } finally {
      runtime.destroy();
      clearUserEngineDataForTest(userKey);
    }
  }
  console.log('[PASS] 19. PRACTICE E2E: Take Profit atingido bloqueia novas entradas e para o robô');

  console.log('=== TODOS OS 19 TESTES DE OBEDIÊNCIA ESTRITA E EXPOSIÇÃO PASSARAM ===');
}

runTests().catch((err) => {
  console.error('FALHA:', err);
  process.exit(1);
});
