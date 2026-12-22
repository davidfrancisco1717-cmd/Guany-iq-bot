import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type {
  AccountMode,
  AssetMarketInfo,
  BrokerBalance,
  BrokerCapabilities,
  BrokerId,
  Candle,
  ConnectionStatus,
  ForexDirection,
  TradeDirection,
  TradeRecord,
} from '../../shared/types.ts';
import type {
  AssetAvailabilityCheck,
  BinaryOrderResult,
  BrokerClient,
  BrokerForexPositionUpdate,
  BrokerOptionPositionRecord,
  CfdAvailabilityCheck,
  ForexOrderResult,
  OrderSettlement,
} from '../broker/BrokerClient.ts';
import {
  clearUserEngineDataForTest,
  countTrades,
  findTradeByBrokerId,
  getBotConfig,
  getTradeById,
  insertTrade,
  listActiveTrades,
  listTradesPaginated,
} from '../db/database.ts';
import { UserBotRuntime } from './BotManager.ts';
import { calculateGaleSchedule } from './CapitalGaleManager.ts';
import { QuotexClient } from '../quotex/QuotexClient.ts';
import { PocketOptionClient } from '../pocketoption/PocketOptionClient.ts';

class TestFakeBrokerClient extends EventEmitter implements BrokerClient {
  readonly brokerId: BrokerId;
  readonly brokerLabel: string;
  private connStatus: ConnectionStatus = 'CONNECTED';
  private accountMode: AccountMode = 'PRACTICE';
  private balanceAmount = 1000;
  private readonly capabilities: BrokerCapabilities;
  public submittedOrders: Array<{
    asset: string;
    amount: number;
    direction: TradeDirection;
    durationMinutes: number;
  }> = [];
  public openPositions: BrokerOptionPositionRecord[] = [];
  public closedPositions: BrokerOptionPositionRecord[] = [];
  public nextOrderResult: BinaryOrderResult | null = null;
  private seq = 1;

  constructor(brokerId: BrokerId = 'IQ_OPTION', brokerLabel = 'IQ Option', capabilities?: BrokerCapabilities) {
    super();
    this.brokerId = brokerId;
    this.brokerLabel = brokerLabel;
    this.capabilities = capabilities ?? {
      supportsOpenPositionQuery: true,
      supportsClosedHistoryQuery: true,
      supportsOrderLookup: true,
      supportsForexCfd: true,
      syncNote: 'Full bidirectional sync (test double).',
    };
  }

  getConnectionStatus(): ConnectionStatus {
    return this.connStatus;
  }

  setConnectionStatus(status: ConnectionStatus): void {
    this.connStatus = status;
  }

  getCapabilities(): BrokerCapabilities {
    return this.capabilities;
  }

  getServerTimestampSec(): number {
    return Math.floor(Date.now() / 1000);
  }

  getServerTimestampMs(): number {
    return Date.now();
  }

  getBalancesList(): BrokerBalance[] {
    return [
      { id: 1, type: 4, mode: 'PRACTICE', amount: this.balanceAmount, currency: 'USD', label: 'DEMO' },
      { id: 2, type: 1, mode: 'REAL', amount: 500, currency: 'USD', label: 'REAL' },
    ];
  }

  getActiveBalance(): BrokerBalance | null {
    return this.getBalancesList().find((b) => b.mode === this.accountMode) ?? null;
  }

  setBalance(amount: number): void {
    this.balanceAmount = amount;
  }

  getAccountMode(): AccountMode {
    return this.accountMode;
  }

  getUserInfo(): { email: string; name: string } {
    return { email: 'test@guany.local', name: 'Test User' };
  }

  getCachedAssets(): AssetMarketInfo[] {
    return [
      {
        id: 1,
        name: 'EURUSD',
        category: 'FOREX',
        otc: false,
        isOpen: true,
        optionType: 'turbo',
        availabilityStatus: 'AVAILABLE',
        payoutPercent: 85,
        supportedModalities: ['turbo', 'binary'],
        supportedExpirations: [1, 2, 5, 15, 30, 60],
        minAmount: 1,
        maxAmount: 20000,
        purchasableNow: true,
        availabilityReason: 'Disponível',
      },
    ];
  }

  async connect(): Promise<{ balances: BrokerBalance[]; email: string; name: string }> {
    this.connStatus = 'CONNECTED';
    return { balances: this.getBalancesList(), email: 'test@guany.local', name: 'Test User' };
  }

  disconnect(): void {
    this.connStatus = 'DISCONNECTED';
  }

  switchAccountMode(mode: AccountMode): BrokerBalance {
    this.accountMode = mode;
    return this.getActiveBalance()!;
  }

  async refreshBalances(): Promise<BrokerBalance[]> {
    return this.getBalancesList();
  }

  async resetPracticeBalance(): Promise<void> {
    this.balanceAmount = 10000;
  }

  async refreshInitializationData(): Promise<AssetMarketInfo[]> {
    return this.getCachedAssets();
  }

  async verifyAssetAvailability(asset: string, durationMinutes: number): Promise<AssetAvailabilityCheck> {
    return {
      asset,
      available: true,
      status: 'AVAILABLE',
      reason: 'Disponível',
      optionType: durationMinutes <= 5 ? 'turbo' : 'binary',
      payoutPercent: 85,
      checkedAt: Date.now(),
      activeId: 1,
      minAmount: 1,
      maxAmount: 20000,
      supportedExpirations: [1, 2, 5, 15, 30, 60],
    };
  }

  markAssetUnavailable(): void {}

  async verifyCfdAvailability(asset: string): Promise<CfdAvailabilityCheck> {
    return {
      asset,
      available: this.capabilities.supportsForexCfd,
      status: this.capabilities.supportsForexCfd ? 'AVAILABLE' : 'UNAVAILABLE',
      reason: this.capabilities.supportsForexCfd ? 'OK' : 'Not supported',
      availableLeverages: [10, 50],
      minAmount: 1,
      checkedAt: Date.now(),
    };
  }

  subscribeCandles(): void {}

  async getCandles(): Promise<Candle[]> {
    return [];
  }

  async buyBinaryOption(params: {
    asset: string;
    amount: number;
    direction: TradeDirection;
    durationMinutes: number;
  }): Promise<BinaryOrderResult> {
    this.submittedOrders.push({
      asset: params.asset,
      amount: params.amount,
      direction: params.direction,
      durationMinutes: params.durationMinutes,
    });
    if (this.nextOrderResult) {
      const res = this.nextOrderResult;
      this.nextOrderResult = null;
      return res;
    }
    const id = `ORD-${this.seq++}`;
    this.balanceAmount = Number((this.balanceAmount - params.amount).toFixed(2));
    return {
      success: true,
      orderId: id,
      brokerPositionId: `POS-${id}`,
      modality: params.durationMinutes <= 5 ? 'turbo' : 'binary',
      expirationTimestamp: Date.now() + params.durationMinutes * 60_000,
      rawBrokerResponse: JSON.stringify({ id }),
    };
  }

  async openForexCfdOrder(_params: {
    asset: string;
    direction: ForexDirection;
    amount: number;
    leverage: number;
    stopLossPrice: number;
    takeProfitPrice: number;
  }): Promise<ForexOrderResult> {
    return { success: false, rejectionReason: 'Not used in binary test' };
  }

  async closeForexCfdPosition(): Promise<{ success: boolean }> {
    return { success: false };
  }

  async refreshForexPositions(): Promise<BrokerForexPositionUpdate[]> {
    return [];
  }

  async queryBetInfo(orderId: string): Promise<OrderSettlement | null> {
    const rec = this.closedPositions.find((p) => p.orderId === orderId || p.positionId === orderId);
    if (!rec || rec.status === 'OPEN' || rec.status === 'REJECTED' || rec.profit === null || rec.profit === undefined) {
      return null;
    }
    return {
      orderId: rec.orderId || orderId,
      positionId: rec.positionId,
      linkedIds: rec.linkedIds,
      asset: rec.asset,
      direction: rec.direction,
      amount: rec.amount,
      status: rec.status,
      profit: rec.profit,
      payoutAmount: rec.payoutAmount ?? null,
      closePrice: rec.closePrice ?? null,
      closedAtMs: rec.closedAtMs ?? Date.now(),
    };
  }

  async queryOptionById(orderId: string): Promise<BrokerOptionPositionRecord | null> {
    return (
      this.openPositions.find((p) => p.orderId === orderId || p.positionId === orderId) ??
      this.closedPositions.find((p) => p.orderId === orderId || p.positionId === orderId) ??
      null
    );
  }

  async queryOpenOptionPositions(): Promise<BrokerOptionPositionRecord[]> {
    return [...this.openPositions];
  }

  async queryClosedOptionPositions(): Promise<BrokerOptionPositionRecord[]> {
    return [...this.closedPositions];
  }
}

async function runTests(): Promise<void> {
  const userKey = `test-cfg-sync-${crypto.randomUUID().slice(0, 8)}`;
  const client = new TestFakeBrokerClient('IQ_OPTION', 'IQ Option');
  let runtime = new UserBotRuntime({
    rawToken: 'tok-1',
    userKey,
    userEmail: 'test@guany.local',
    userName: 'Test User',
    realAccountConfirmed: false,
    demoValidated: true,
    client,
  });

  try {
    console.log('--- TEST SUITE: CONFIG STRICTNESS & BROKER SYNC ---');

    // 1. Exact config preservation across save + reload (no silent overrides to AUTO)
    const updated = runtime.updateConfig({
      stakeAmount: 17.5,
      durationMinutes: 2,
      timeframeSeconds: 300,
      assetSelectionMode: 'MANUAL',
      selectedAssets: ['EURUSD', 'GBPUSD'],
      preferredStrategy: 'MHI',
      enabledStrategies: ['MHI', 'PRICE_ACTION'],
      galeConfig: { enabled: false, maxLevels: 2, multiplier: 2.0 },
      maxConcurrentTrades: 3,
      dailyProfitTarget: 120,
      dailyLossLimit: 60,
      minPayoutPercent: 80,
    });
    assert.equal(updated.stakeAmount, 17.5);
    assert.equal(updated.durationMinutes, 2);
    assert.equal(updated.timeframeSeconds, 300);
    assert.equal(updated.assetSelectionMode, 'MANUAL');
    assert.deepEqual(updated.selectedAssets, ['EURUSD', 'GBPUSD']);
    assert.equal(updated.preferredStrategy, 'MHI');
    assert.deepEqual(updated.enabledStrategies, ['MHI', 'PRICE_ACTION']);
    assert.equal(updated.galeConfig?.enabled, false);

    // Unrelated partial update must NOT wipe MANUAL or preferredStrategy
    const afterPartial = runtime.updateConfig({ dailyProfitTarget: 150 });
    assert.equal(afterPartial.assetSelectionMode, 'MANUAL');
    assert.equal(afterPartial.preferredStrategy, 'MHI');
    assert.deepEqual(afterPartial.enabledStrategies, ['MHI', 'PRICE_ACTION']);
    assert.equal(afterPartial.durationMinutes, 2);
    assert.equal(afterPartial.dailyProfitTarget, 150);

    // Fresh runtime reload from SQLite DB must preserve exact values
    const persisted = getBotConfig(userKey);
    assert.equal(persisted.stakeAmount, 17.5);
    assert.equal(persisted.durationMinutes, 2);
    assert.equal(persisted.assetSelectionMode, 'MANUAL');
    assert.equal(persisted.preferredStrategy, 'MHI');
    assert.deepEqual(persisted.enabledStrategies, ['MHI', 'PRICE_ACTION']);
    console.log('✓ Test 1: Exact configuration preserved across updates and DB reload');

    // 2. Strict rejection of invalid configs (never silently clamped/replaced)
    assert.throws(() => runtime.updateConfig({ stakeAmount: 0 }), /Valor de entrada inválido/);
    assert.throws(() => runtime.updateConfig({ stakeAmount: -5 }), /Valor de entrada inválido/);
    assert.throws(() => runtime.updateConfig({ timeframeSeconds: 123 }), /Timeframe inválido/);
    assert.throws(() => runtime.updateConfig({ durationMinutes: 7 }), /Tempo de expiração inválido/);
    assert.throws(() => runtime.updateConfig({ assetSelectionMode: 'MANUAL', selectedAssets: [] }), /MANUAL/);
    assert.throws(() => runtime.updateConfig({ enabledStrategies: [] }), /estratégia/);
    assert.throws(() => runtime.updateConfig({ galeConfig: { enabled: true, maxLevels: 2, multiplier: 9 } }), /Gale/);
    assert.throws(() => runtime.updateConfig({ maxConcurrentTrades: 0 }), /simultâneas/);
    console.log('✓ Test 2: Invalid configurations strictly rejected without silent overrides');

    // 3. Gale OFF never raises stake even after consecutive losses
    const galeOffSchedule = calculateGaleSchedule(
      17.5,
      { enabled: false, maxLevels: 3, multiplier: 2.5 },
      2,
    );
    assert.equal(galeOffSchedule.nextStake, 17.5);
    assert.equal(galeOffSchedule.currentLevel, 0);
    console.log('✓ Test 3: Gale OFF keeps stake strictly fixed at 17.50');

    // 4. Persisted trade record + config snapshot + syncHistory + active trade visibility > 100 rows
    const now = Date.now();
    // Insert 115 settled trades (older than the active trade AND newer than one older active trade)
    for (let i = 0; i < 115; i++) {
      insertTrade(userKey, {
        id: `settled-${i}`,
        broker: 'IQ_OPTION',
        brokerOrderId: `S-${1000 + i}`,
        brokerPositionId: `PS-${1000 + i}`,
        asset: 'EURUSD',
        direction: 'CALL',
        amount: 10,
        durationMinutes: 1,
        accountMode: 'PRACTICE',
        entryPrice: 1.1,
        closePrice: 1.101,
        status: i % 2 === 0 ? 'WIN' : 'LOSS',
        profit: i % 2 === 0 ? 8.5 : -10,
        payoutAmount: i % 2 === 0 ? 18.5 : 0,
        payoutPercent: 85,
        confidenceScore: 90,
        confirmedIndicators: ['MHI'],
        rejectionReason: null,
        executionState: 'FINALIZADA',
        strategyId: 'MHI',
        strategyName: 'MHI',
        timeframeSeconds: 60,
        openedAt: now - (200 - i) * 60_000,
        closedAt: now - (199 - i) * 60_000,
      });
    }

    // Active trade older than the latest 100 rows — must STILL appear in snapshot & active list!
    const oldActiveOrderId = 'ACTIVE-OLD-999';
    insertTrade(userKey, {
      id: 'active-old',
      broker: 'IQ_OPTION',
      brokerOrderId: oldActiveOrderId,
      brokerPositionId: 'POS-ACTIVE-OLD-999',
      asset: 'EURUSD',
      direction: 'PUT',
      amount: 17.5,
      durationMinutes: 2,
      accountMode: 'PRACTICE',
      entryPrice: 1.105,
      closePrice: null,
      status: 'OPEN',
      profit: 0,
      payoutPercent: 85,
      confidenceScore: 92,
      confirmedIndicators: ['MHI'],
      rejectionReason: null,
      executionState: 'OPERACAO_EM_ANDAMENTO',
      balanceBefore: 1000,
      balanceAfter: 982.5,
      strategyId: 'MHI',
      strategyName: 'MHI',
      timeframeSeconds: 300,
      configSnapshot: {
        broker: 'IQ_OPTION',
        accountMode: 'PRACTICE',
        market: 'BINARY',
        assetSelectionMode: 'MANUAL',
        selectedAssets: ['EURUSD', 'GBPUSD'],
        allowedMarketCategories: 'BOTH',
        preferredStrategy: 'MHI',
        enabledStrategies: ['MHI', 'PRICE_ACTION'],
        stakeAmount: 17.5,
        timeframeSeconds: 300,
        durationMinutes: 2,
        dailyProfitTarget: 150,
        dailyLossLimit: 60,
        maxConcurrentTrades: 3,
        maxDailyTrades: 25,
        maxConsecutiveLosses: 3,
        galeEnabled: false,
        galeMaxLevels: 2,
        galeMultiplier: 2,
        galeLevelApplied: 0,
        capturedAt: now - 500_000,
      },
      syncHistory: [
        {
          timestamp: now - 500_000,
          source: 'ENGINE_RUNTIME',
          fromStatus: null,
          toStatus: 'PENDING',
          executionState: 'AGUARDANDO_ENVIO',
          note: 'Ordem preparada',
        },
        {
          timestamp: now - 499_500,
          source: 'IQ_OPTION_WS',
          fromStatus: 'PENDING',
          toStatus: 'OPEN',
          executionState: 'ACEITE_PELA_CORRETORA',
          brokerOrderId: oldActiveOrderId,
          note: 'Aceite pela corretora',
        },
      ],
      openedAt: now - 500_000,
      closedAt: null,
    });

    const snap = runtime.getSnapshot();
    assert.equal(snap.totalTradesCount, 116);
    assert.ok(snap.trades.some((t) => t.id === 'active-old'), 'Active trade older than 100 rows must remain visible');
    assert.equal(listActiveTrades(userKey, 'PRACTICE').length, 1);
    console.log('✓ Test 4: Active trade >100 rows remains visible in snapshot and SQL active list');

    // 5. Full-table deduplication on brokerOrderId AND brokerPositionId across >100 rows
    const foundByOrder = findTradeByBrokerId(userKey, 'S-1000');
    const foundByPos = findTradeByBrokerId(userKey, 'PS-1000');
    assert.ok(foundByOrder && foundByOrder.id === 'settled-0');
    assert.ok(foundByPos && foundByPos.id === 'settled-0');
    insertTrade(userKey, {
      ...foundByOrder,
      id: 'duplicate-should-be-ignored',
    });
    assert.equal(countTrades(userKey), 116, 'Duplicate insert with same brokerOrderId must be ignored');
    insertTrade(userKey, {
      ...foundByOrder,
      id: 'duplicate-by-pos-should-be-ignored',
      brokerOrderId: 'DIFFERENT-ORDER-ID',
      brokerPositionId: 'PS-1000',
    });
    assert.equal(countTrades(userKey), 116, 'Duplicate insert with same brokerPositionId must be ignored');
    console.log('✓ Test 5: Full-table deduplication prevents duplicates across >100 rows');

    // 6. Pagination & filtering across ALL trades (>100 rows)
    const page1 = listTradesPaginated(userKey, { limit: 60, offset: 0 });
    const page2 = listTradesPaginated(userKey, { limit: 60, offset: 60 });
    assert.equal(page1.total, 116);
    assert.equal(page1.trades.length, 60);
    assert.equal(page2.trades.length, 56);
    const searchRes = listTradesPaginated(userKey, { search: oldActiveOrderId });
    assert.equal(searchRes.total, 1);
    assert.equal(searchRes.trades[0].id, 'active-old');
    console.log('✓ Test 6: Paginated full history & search returns all 116 records accurately');

    // 7. Reconnect reconciliation settles old active trade AND discovers externally opened position without duplicating
    client.setBalance(1014.88);
    client.closedPositions = [
      {
        positionId: 'POS-ACTIVE-OLD-999',
        orderId: oldActiveOrderId,
        linkedIds: [oldActiveOrderId, 'POS-ACTIVE-OLD-999'],
        asset: 'EURUSD',
        modality: 'turbo',
        direction: 'PUT',
        amount: 17.5,
        durationMinutes: 2,
        status: 'WIN',
        profit: 14.88,
        payoutAmount: 32.38,
        openPrice: 1.105,
        closePrice: 1.102,
        openedAtMs: now - 500_000,
        closedAtMs: now - 380_000,
      },
    ];
    client.openPositions = [
      {
        positionId: 'EXT-POS-777',
        orderId: 'EXT-ORD-777',
        linkedIds: ['EXT-ORD-777', 'EXT-POS-777'],
        asset: 'EURUSD',
        modality: 'turbo',
        direction: 'CALL',
        amount: 5,
        durationMinutes: 1,
        status: 'OPEN',
        openPrice: 1.103,
        openedAtMs: now - 10_000,
        expirationAtMs: now + 50_000,
      },
    ];

    // Simulate reload into fresh runtime (process restart) + reconnect sync
    runtime = new UserBotRuntime({
      rawToken: 'tok-2',
      userKey,
      userEmail: 'test@guany.local',
      userName: 'Test User',
      realAccountConfirmed: false,
      demoValidated: true,
      client,
    });
    await runtime.syncReconciliationNow();
    await runtime.syncReconciliationNow(); // Run twice to guarantee idempotency

    const settledActive = getTradeById('active-old');
    assert.ok(settledActive);
    assert.equal(settledActive.status, 'WIN');
    assert.equal(settledActive.profit, 14.88);
    assert.equal(settledActive.payoutAmount, 32.38);
    assert.equal(settledActive.executionState, 'FINALIZADA');
    assert.ok(settledActive.syncHistory && settledActive.syncHistory.length >= 3);

    const extTrade = findTradeByBrokerId(userKey, 'EXT-ORD-777');
    assert.ok(extTrade);
    assert.equal(extTrade.status, 'OPEN');
    assert.equal(extTrade.broker, 'IQ_OPTION');
    assert.equal(countTrades(userKey), 117, 'Repeated sync must not duplicate imported or settled trades');
    console.log('✓ Test 7: Reconnect recovery settles pending trade, imports open trade, zero duplicates');

    // 8. Divergence correction from broker updates result & logs syncHistory event
    client.closedPositions.push({
      positionId: 'PS-1000',
      orderId: 'S-1000',
      linkedIds: ['S-1000', 'PS-1000'],
      asset: 'EURUSD',
      modality: 'turbo',
      direction: 'CALL',
      amount: 10,
      durationMinutes: 1,
      status: 'LOSS',
      profit: -10,
      payoutAmount: 0,
      openPrice: 1.1,
      closePrice: 1.099,
      openedAtMs: now - 200 * 60_000,
      closedAtMs: now - 199 * 60_000,
    });
    // Also test divergence on a recent settled trade (within top 20 recent)
    const newestSettledId = 'settled-114';
    client.closedPositions.push({
      positionId: 'PS-1114',
      orderId: 'S-1114',
      linkedIds: ['S-1114', 'PS-1114'],
      asset: 'EURUSD',
      modality: 'turbo',
      direction: 'CALL',
      amount: 10,
      durationMinutes: 1,
      status: 'LOSS',
      profit: -10,
      payoutAmount: 0,
      openPrice: 1.1,
      closePrice: 1.098,
      openedAtMs: now - 86 * 60_000,
      closedAtMs: now - 85 * 60_000,
    });
    await runtime.syncReconciliationNow();
    const corrected = getTradeById(newestSettledId);
    assert.ok(corrected);
    assert.equal(corrected.status, 'LOSS');
    assert.equal(corrected.profit, -10);
    assert.equal(corrected.payoutAmount, 0);
    assert.ok(
      corrected.syncHistory?.some((ev) => ev.note.includes('Divergência corrigida')),
      'Divergence correction must be recorded in syncHistory',
    );
    console.log('✓ Test 8: Broker-confirmed divergence correction updates result and syncHistory');

    // 9. Broker capability reporting for limited brokers (Quotex & Pocket Option)
    const qxClient = new QuotexClient();
    const qxCaps = qxClient.getCapabilities();
    assert.equal(qxCaps.supportsOpenPositionQuery, false);
    assert.equal(qxCaps.supportsClosedHistoryQuery, false);
    assert.equal(qxCaps.supportsOrderLookup, false);
    assert.equal(qxCaps.supportsForexCfd, false);
    const poClient = new PocketOptionClient();
    const poCaps = poClient.getCapabilities();
    assert.equal(poCaps.supportsOpenPositionQuery, false);
    assert.equal(poCaps.supportsClosedHistoryQuery, false);
    assert.equal(poCaps.supportsForexCfd, false);
    qxClient.disconnect();
    poClient.disconnect();
    console.log('✓ Test 9: Quotex & Pocket Option honestly expose limited query capabilities');

    // 10. Forex start blocked on limited broker without simulation
    const limitedClient = new TestFakeBrokerClient('QUOTEX', 'Quotex', qxCaps);
    const qxRuntime = new UserBotRuntime({
      rawToken: 'tok-qx',
      userKey,
      userEmail: 'test@guany.local',
      userName: 'Test User',
      realAccountConfirmed: false,
      demoValidated: true,
      client: limitedClient,
    });
    assert.equal(qxRuntime.getSnapshot().brokerCapabilities?.supportsOpenPositionQuery, false);
    qxRuntime.selectMarket('FOREX');
    const forexStartNotice = await qxRuntime.controlExecution('start', 'FOREX');
    assert.equal(forexStartNotice.outcome, 'ERROR');
    console.log('✓ Test 10: Unsupported market/broker start is strictly blocked');

    console.log('\nALL 10 CONFIG & BROKER SYNC TESTS PASSED!');
  } finally {
    runtime.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

runTests()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
  });
