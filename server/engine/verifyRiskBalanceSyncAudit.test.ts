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
  insertTrade,
  listTrades,
  saveBotConfig,
} from '../db/database.ts';
import { IQOptionClient } from '../iqoption/IQOptionClient.ts';
import { UserBotRuntime } from './BotManager.ts';
import {
  computeUnifiedSessionMetrics,
  evaluateCapitalEntryGuard,
} from './CapitalGaleManager.ts';

class MockBullexRuntimeClient extends EventEmitter implements BrokerClient {
  readonly brokerId: BrokerId = 'BULLEX';
  readonly brokerLabel = 'Bullex (Teste Audit)';

  private connectionStatus: ConnectionStatus = 'CONNECTED';
  private accountMode: AccountMode = 'PRACTICE';
  private serverTimestampSec: number;
  private balances: BrokerBalance[];
  private assets: AssetMarketInfo[] = [];
  private candlesByAsset = new Map<string, Candle[]>();
  private openPositions = new Map<string, BrokerOptionPositionRecord>();
  private closedPositions: BrokerOptionPositionRecord[] = [];
  private orderSeq = 0;
  buyCalls: Array<{ asset: string; amount: number; direction: TradeDirection; durationMinutes: number }> = [];

  constructor(initialBalance = 139.24) {
    super();
    this.serverTimestampSec = Math.floor(Date.now() / 1000);
    this.balances = [
      { id: 9001, type: 4, mode: 'PRACTICE', amount: initialBalance, currency: 'USD' },
    ];
  }

  getServerTimestampSec(): number {
    return this.serverTimestampSec;
  }
  getServerTimestampMs(): number {
    return this.serverTimestampSec * 1000;
  }
  setConnectionStatus(status: ConnectionStatus): void {
    this.connectionStatus = status;
    this.emit('status', status);
    if (status === 'CONNECTED') {
      this.emit('reconnected');
    }
  }
  setAssets(assets: AssetMarketInfo[]): void {
    this.assets = assets;
    this.emit('assetsUpdated', assets);
  }
  setCandles(asset: string, candles: Candle[]): void {
    this.candlesByAsset.set(asset, candles);
  }
  setBalance(amount: number): void {
    this.balances[0].amount = Number(amount.toFixed(2));
    this.emit('balancesUpdated', this.getBalancesList());
  }
  setClosedPositions(records: BrokerOptionPositionRecord[]): void {
    this.closedPositions = records;
  }
  getConnectionStatus(): ConnectionStatus {
    return this.connectionStatus;
  }
  getBalancesList(): BrokerBalance[] {
    return this.balances.map((b) => ({ ...b }));
  }
  getActiveBalance(): BrokerBalance | null {
    return this.balances[0] ?? null;
  }
  getAccountMode(): AccountMode {
    return this.accountMode;
  }
  getUserInfo(): { email: string; name: string } {
    return { email: 'audit@guany.bot', name: 'Audit Tester' };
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
    return this.balances[0];
  }
  async refreshBalances(): Promise<BrokerBalance[]> {
    return this.getBalancesList();
  }
  async resetPracticeBalance(): Promise<void> {}
  async refreshInitializationData(): Promise<AssetMarketInfo[]> {
    return this.getCachedAssets();
  }
  async verifyAssetAvailability(asset: string): Promise<AssetAvailabilityCheck> {
    const found = this.assets.find((a) => a.name === asset);
    return {
      asset,
      available: Boolean(found?.isOpen),
      status: found?.isOpen ? 'AVAILABLE' : 'UNAVAILABLE',
      reason: found?.isOpen ? 'Disponível' : 'Fechado',
      optionType: found?.optionType ?? 'binary',
      payoutPercent: found?.payoutPercent ?? 87,
      checkedAt: Date.now(),
      activeId: found?.id ?? 1,
      minAmount: 1,
      maxAmount: 5000,
      supportedExpirations: [1, 5],
      assetInfo: found,
    };
  }
  markAssetUnavailable(_asset: string, _reason: string, _dur?: number, _cat?: RejectionCategory): void {}
  async verifyCfdAvailability(asset: string): Promise<CfdAvailabilityCheck> {
    return {
      asset,
      available: false,
      status: 'UNAVAILABLE',
      reason: 'N/A',
      availableLeverages: [],
      minAmount: null,
      checkedAt: Date.now(),
    };
  }
  async getCandles(asset: string): Promise<Candle[]> {
    return this.candlesByAsset.get(asset) ?? [];
  }
  subscribeCandles(): void {}
  async buyBinaryOption(params: {
    asset: string;
    amount: number;
    direction: TradeDirection;
    durationMinutes: number;
  }): Promise<BinaryOrderResult> {
    this.orderSeq += 1;
    const orderId = `bullex-ord-${this.orderSeq}`;
    this.buyCalls.push({ ...params });
    this.balances[0].amount = Number((this.balances[0].amount - params.amount).toFixed(2));
    const openedAtMs = this.serverTimestampSec * 1000;
    const expSec = this.serverTimestampSec + params.durationMinutes * 60;
    const pos: BrokerOptionPositionRecord = {
      positionId: orderId,
      orderId,
      linkedIds: [orderId],
      asset: params.asset,
      modality: 'binary',
      direction: params.direction,
      amount: params.amount,
      durationMinutes: params.durationMinutes,
      status: 'OPEN',
      openPrice: 1.085,
      openedAtMs,
      expirationAtMs: expSec * 1000,
    };
    this.openPositions.set(orderId, pos);
    return {
      success: true,
      orderId,
      brokerPositionId: orderId,
      expirationTimestamp: expSec,
      openedAtSec: this.serverTimestampSec,
      modality: 'binary',
      activeIdUsed: 1,
    };
  }
  async openForexCfdOrder(): Promise<ForexOrderResult> {
    return { success: false, rejectionReason: 'N/A' };
  }
  async closeForexCfdPosition(): Promise<{ success: boolean }> {
    return { success: false };
  }
  async refreshForexPositions(): Promise<[]> {
    return [];
  }
  async queryOpenOptionPositions(): Promise<BrokerOptionPositionRecord[]> {
    return Array.from(this.openPositions.values());
  }
  async queryClosedOptionPositions(): Promise<BrokerOptionPositionRecord[]> {
    return [...this.closedPositions];
  }
  async queryOptionById(orderId: string): Promise<BrokerOptionPositionRecord | null> {
    return (
      this.openPositions.get(orderId) ??
      this.closedPositions.find((p) => p.orderId === orderId || p.positionId === orderId) ??
      null
    );
  }
  async queryBetInfo(): Promise<OrderSettlement | null> {
    return null;
  }
}

function makeTrade(params: {
  id?: string;
  brokerOrderId: string;
  status: TradeRecord['status'];
  amount: number;
  profit: number;
  openedAt: number;
  closedAt?: number | null;
  executionState?: TradeRecord['executionState'];
}): TradeRecord {
  return {
    id: params.id ?? crypto.randomUUID(),
    broker: 'BULLEX',
    brokerOrderId: params.brokerOrderId,
    brokerPositionId: params.brokerOrderId,
    clientOrderKey: null,
    modality: 'binary',
    executionState:
      params.executionState ??
      (params.status === 'WIN' || params.status === 'LOSS' || params.status === 'EQUAL'
        ? 'FINALIZADA'
        : 'OPERACAO_EM_ANDAMENTO'),
    asset: 'EURUSD',
    direction: 'CALL',
    amount: params.amount,
    durationMinutes: 1,
    accountMode: 'PRACTICE',
    entryPrice: 1.085,
    closePrice: params.status === 'WIN' ? 1.086 : params.status === 'LOSS' ? 1.084 : null,
    status: params.status,
    profit: params.profit,
    payoutAmount:
      params.status === 'WIN' ? Number((params.amount + params.profit).toFixed(2)) : 0,
    payoutPercent: 87,
    confidenceScore: 90,
    confirmedIndicators: ['Audit'],
    rejectionReason: null,
    rejectionCategory: null,
    openedAt: params.openedAt,
    closedAt:
      params.closedAt !== undefined
        ? params.closedAt
        : params.status === 'WIN' || params.status === 'LOSS' || params.status === 'EQUAL'
          ? params.openedAt + 60_000
          : null,
  };
}

function makeLiveConfig(): BotConfig {
  return {
    ...DEFAULT_BOT_CONFIG,
    stakeAmount: 10,
    dailyProfitTarget: 40,
    dailyLossLimit: 20,
    maxConcurrentTrades: 2,
    maxExposureAmount: 0,
    maxConsecutiveLosses: 3,
    galeConfig: { enabled: false, maxLevels: 2, multiplier: 2 },
    selectedMarket: 'BINARY',
    tradingMode: 'BINARY',
    durationMinutes: 1,
    timeframeSeconds: 60,
    activeChartAsset: 'EURUSD',
    assetSelectionMode: 'MANUAL',
    selectedAssets: ['EURUSD'],
    requireEntryConfirmation: false,
  };
}

function makeSyntheticCandles(baseSec: number, count = 80): Candle[] {
  const out: Candle[] = [];
  let price = 1.085;
  for (let i = 0; i < count; i += 1) {
    const from = baseSec - (count - 1 - i) * 60;
    const to = from + 60;
    const delta = i % 3 === 0 ? -0.0002 : 0.0004;
    const open = Number(price.toFixed(5));
    const close = Number((price + delta).toFixed(5));
    out.push({
      id: i + 1,
      from,
      to,
      open,
      close,
      min: Number((Math.min(open, close) - 0.0001).toFixed(5)),
      max: Number((Math.max(open, close) + 0.0001).toFixed(5)),
      volume: 100,
    });
    price = close;
  }
  return out;
}

async function runTests(): Promise<void> {
  const cfg = makeLiveConfig();
  const baseMs = Date.now() - 3_600_000;

  // TESTE A: 2 vitórias (+8.70 e +8.60) e 1 derrota (-2.00) -> Lucro bruto 17.30, Prejuízo bruto 2.00, Líquido +15.30
  {
    const trades = [
      makeTrade({ brokerOrderId: '14555276445', status: 'LOSS', amount: 2, profit: -2.0, openedAt: baseMs + 10_000 }),
      makeTrade({ brokerOrderId: '14555356469', status: 'WIN', amount: 10, profit: 8.6, openedAt: baseMs + 20_000 }),
      // Duplicate order ID simulation should be deduplicated once
      makeTrade({ brokerOrderId: '14555356469', status: 'WIN', amount: 10, profit: 8.6, openedAt: baseMs + 20_000 }),
      makeTrade({ brokerOrderId: '14555358952', status: 'WIN', amount: 10, profit: 8.7, openedAt: baseMs + 30_000 }),
    ];
    const metrics = computeUnifiedSessionMetrics({
      trades,
      sessionStartedAt: baseMs,
    });
    assert.equal(metrics.grossProfit, 17.3, 'Lucro bruto deve ser exatamente 17.30');
    assert.equal(metrics.grossLoss, 2.0, 'Prejuízo bruto deve ser exatamente 2.00');
    assert.equal(metrics.sessionNetProfit, 15.3, 'Resultado líquido deve ser exatamente +15.30');
    assert.equal(metrics.consecutiveLosses, 0, 'Vitória após derrota deve zerar perdas consecutivas');
    console.log('TESTE A PASSED');
  }

  // TESTE B: Stop Loss de 20 USD com resultado líquido de +15.30 USD -> NÃO pode bloquear por Stop Loss
  {
    const trades = [
      makeTrade({ brokerOrderId: 'b1', status: 'LOSS', amount: 2, profit: -2.0, openedAt: baseMs + 10_000 }),
      makeTrade({ brokerOrderId: 'b2', status: 'WIN', amount: 10, profit: 8.6, openedAt: baseMs + 20_000 }),
      makeTrade({ brokerOrderId: 'b3', status: 'WIN', amount: 10, profit: 8.7, openedAt: baseMs + 30_000 }),
    ];
    const cap = evaluateCapitalEntryGuard({
      config: cfg,
      trades,
      sessionStartedAt: baseMs,
      availableBalance: 139.24,
    });
    assert.equal(cap.sessionNetProfit, 15.3);
    assert.equal(cap.lossLimitReached, false);
    assert.equal(cap.shouldAutoStop, false);
    assert.equal(cap.allowed, true);
    assert.equal(cap.dailyLossRemaining, 20);
    console.log('TESTE B PASSED');
  }

  // TESTE C: Prejuízo líquido -19.00 USD com Stop Loss de 20 USD -> ainda permite operar
  {
    const trades = [
      makeTrade({ brokerOrderId: 'c1', status: 'LOSS', amount: 10, profit: -10.0, openedAt: baseMs + 10_000 }),
      makeTrade({ brokerOrderId: 'c2', status: 'LOSS', amount: 10, profit: -9.0, openedAt: baseMs + 20_000 }),
    ];
    const cap = evaluateCapitalEntryGuard({
      config: cfg,
      trades,
      sessionStartedAt: baseMs,
      availableBalance: 120.24,
    });
    assert.equal(cap.sessionNetProfit, -19.0);
    assert.equal(cap.lossLimitReached, false);
    assert.equal(cap.dailyLossRemaining, 1.0);
    assert.equal(cap.allowed, true);
    console.log('TESTE C PASSED');
  }

  // TESTE D: Prejuízo líquido -20.00 USD com Stop Loss de 20 USD -> bloqueia novas entradas e para com stopCause STOP_LOSS
  {
    const trades = [
      makeTrade({ brokerOrderId: 'd1', status: 'LOSS', amount: 10, profit: -10.0, openedAt: baseMs + 10_000 }),
      makeTrade({ brokerOrderId: 'd2', status: 'LOSS', amount: 10, profit: -10.0, openedAt: baseMs + 20_000 }),
    ];
    const cap = evaluateCapitalEntryGuard({
      config: cfg,
      trades,
      sessionStartedAt: baseMs,
      availableBalance: 119.24,
    });
    assert.equal(cap.sessionNetProfit, -20.0);
    assert.equal(cap.lossLimitReached, true);
    assert.equal(cap.shouldAutoStop, true);
    assert.equal(cap.allowed, false);
    assert.ok(cap.stopReason?.includes('-20.00'));
    console.log('TESTE D PASSED');
  }

  // TESTE E: Entrada 10 USD + 2 simultâneas + Sem teto adicional (0) + saldo 139.24 -> 2 simultâneas de 10 USD permitidas (20 USD), 3ª bloqueada
  {
    const open1 = makeTrade({ brokerOrderId: 'e1', status: 'OPEN', amount: 10, profit: 0, openedAt: baseMs + 10_000 });
    const capAfter1 = evaluateCapitalEntryGuard({
      config: cfg,
      trades: [open1],
      sessionStartedAt: baseMs,
      availableBalance: 129.24,
    });
    assert.equal(capAfter1.allowed, true, '2ª operação simultânea de 10 USD deve ser permitida');
    assert.equal(capAfter1.nextStake, 10, 'Entrada nunca pode ser alterada de 10 para 4');
    assert.equal(capAfter1.openExposureAmount, 10);

    const open2 = makeTrade({ brokerOrderId: 'e2', status: 'OPEN', amount: 10, profit: 0, openedAt: baseMs + 15_000 });
    const capAfter2 = evaluateCapitalEntryGuard({
      config: cfg,
      trades: [open1, open2],
      sessionStartedAt: baseMs,
      availableBalance: 119.24,
    });
    assert.equal(capAfter2.openExposureAmount, 20);
    assert.equal(capAfter2.maxConcurrentReached, true);
    assert.equal(capAfter2.allowed, false, '3ª operação simultânea deve ser bloqueada pelo limite 2/2');
    console.log('TESTE E PASSED');
  }

  // TESTE F & G & H: Ciclo completo no UserBotRuntime + proteção contra -9999981.40 no IQOptionClient e no BotManager + reconexão
  const userKey = `audit-user-${crypto.randomUUID()}`;
  clearUserEngineDataForTest(userKey);
  saveBotConfig(userKey, makeLiveConfig());

  const client = new MockBullexRuntimeClient(139.24);
  client.setAssets([
    {
      id: 1,
      name: 'EURUSD',
      category: 'FOREX',
      isOpen: true,
      otc: false,
      optionType: 'binary',
      binaryActiveId: 1,
      payoutPercent: 87,
      availabilityStatus: 'AVAILABLE',
      purchasableNow: true,
      minAmount: 1,
      maxAmount: 5000,
      supportedExpirations: [1, 5],
    },
  ]);
  client.setCandles('EURUSD', makeSyntheticCandles(client.getServerTimestampSec(), 80));

  const runtime = new UserBotRuntime({
    rawToken: `tok-${userKey}`,
    userKey,
    userEmail: 'audit@guany.bot',
    userName: 'Audit Tester',
    realAccountConfirmed: false,
    demoValidated: true,
    client,
  });

  try {
    await runtime.reconcileAndSettleTrades(true, true);

    // TESTE F: Iniciar motor e confirmar RUNNING sem contradição
    const startNotice = await runtime.startBot();
    assert.equal(startNotice.outcome, 'STARTED');
    const startedSnap = runtime.getSnapshot();
    assert.equal(startedSnap.botStatus, 'RUNNING');
    assert.equal(startedSnap.executionStateSnapshot?.operationalState, 'RUNNING');
    assert.equal(startedSnap.internalEngineStatus?.motorStatus, 'ATIVO');
    assert.equal(startedSnap.syncStatus?.state, 'SYNCHRONIZED');
    assert.equal(startedSnap.connectionStatus, 'CONNECTED');
    console.log('TESTE F PASSED');

    // TESTE G: Parar motor e confirmar STOPPED com stopCause explícita
    const stopNotice = runtime.stopBot();
    assert.equal(stopNotice.outcome, 'STOPPED');
    const stoppedSnap = runtime.getSnapshot();
    assert.equal(stoppedSnap.botStatus, 'STOPPED');
    assert.equal(stoppedSnap.executionStateSnapshot?.operationalState, 'STOPPED');
    assert.equal(stoppedSnap.executionStateSnapshot?.stopCause, 'USER_STOP');
    assert.equal(stoppedSnap.internalEngineStatus?.motorStatus, 'INATIVO');
    console.log('TESTE G PASSED');

    // TESTE H.1: IQOptionClient normaliza micro-unidades (10_000_000 -> 10.00) e nunca emite -9999981.40
    {
      const iq = new IQOptionClient({ wsUrl: 'wss://localhost:0/invalid' });
      const emitted: OrderSettlement[] = [];
      iq.on('orderSettled', (s: OrderSettlement) => emitted.push(s));
      // Simulate raw Bullex option-closed micro-unit frame directly via handleMessage
      (iq as unknown as { handleMessage: (raw: string) => void }).handleMessage(
        JSON.stringify({
          name: 'option-closed',
          msg: {
            option_id: 14555356469,
            active_id: 1,
            direction: 'call',
            win: 'win',
            amount: 10_000_000,
            profit_amount: 18.6,
            close_time: Date.now(),
          },
        }),
      );
      assert.equal(emitted.length, 1);
      assert.equal(emitted[0].amount, 10);
      assert.equal(emitted[0].profit, 8.6);
      assert.equal(emitted[0].status, 'WIN');

      // Simulate corrupted frame where pnl_net is sentinel -9999981.40 on WIN -> MUST NOT emit corrupt orderSettled!
      (iq as unknown as { handleMessage: (raw: string) => void }).handleMessage(
        JSON.stringify({
          name: 'position-changed',
          msg: {
            id: 999888,
            instrument_type: 'binary-option',
            status: 'closed',
            win: 'win',
            amount: 10,
            pnl_net: -9999981.4,
          },
        }),
      );
      assert.equal(emitted.length, 1, 'Frame corrupto com WIN e -9999981.40 nunca pode emitir orderSettled');
    }

    // TESTE H.2: Runtime protegido contra liquidação corrupta (-9999981.40) + duplicada e reconexão Bullex
    const restartNotice = await runtime.startBot();
    assert.equal(restartNotice.outcome, 'STARTED');

    const buyOrder = await client.buyBinaryOption({
      asset: 'EURUSD',
      amount: 10,
      direction: 'CALL',
      durationMinutes: 1,
    });
    assert.equal(buyOrder.success, true);

    const openTrade = makeTrade({
      brokerOrderId: buyOrder.orderId!,
      status: 'OPEN',
      amount: 10,
      profit: 0,
      openedAt: Date.now(),
      closedAt: null,
      executionState: 'OPERACAO_EM_ANDAMENTO',
    });
    insertTrade(userKey, openTrade);

    // Emit valid WIN (+8.60) and immediately emit corrupt -9999981.40 event
    client.setBalance(147.84);
    client.setClosedPositions([
      {
        positionId: buyOrder.orderId!,
        orderId: buyOrder.orderId!,
        linkedIds: [buyOrder.orderId!],
        asset: 'EURUSD',
        modality: 'binary',
        direction: 'CALL',
        amount: 10,
        status: 'WIN',
        profit: 8.6,
        payoutAmount: 18.6,
        closedAtMs: Date.now(),
      },
    ]);

    client.emit('orderSettled', {
      orderId: buyOrder.orderId!,
      positionId: buyOrder.orderId!,
      linkedIds: [buyOrder.orderId!],
      asset: 'EURUSD',
      direction: 'CALL',
      amount: 10,
      payoutAmount: 18.6,
      status: 'WIN',
      profit: 8.6,
      closePrice: 1.086,
      closedAtMs: Date.now(),
    } satisfies OrderSettlement);

    // Immediately fire corrupted -9999981.40 WS frame
    client.emit('orderSettled', {
      orderId: buyOrder.orderId!,
      positionId: buyOrder.orderId!,
      linkedIds: [buyOrder.orderId!],
      asset: 'EURUSD',
      direction: 'CALL',
      amount: 10_000_000,
      payoutAmount: 18.6,
      status: 'WIN',
      profit: -9_999_981.4,
      closePrice: 1.086,
      closedAtMs: Date.now(),
    } satisfies OrderSettlement);

    await new Promise((r) => setTimeout(r, 80));

    const snapAfterCorrupt = runtime.getSnapshot();
    assert.equal(snapAfterCorrupt.botStatus, 'RUNNING', 'Robô NÃO pode parar por Stop Loss falso após -9999981.40');
    assert.equal(snapAfterCorrupt.riskStats.sessionNetProfit, 8.6);
    assert.equal(snapAfterCorrupt.riskStats.sessionGrossLoss, 0);

    // Simulate corrupt persisted DB record directly -> must report ESTADO FINANCEIRO INDISPONÍVEL without false Stop Loss
    const corruptCap = evaluateCapitalEntryGuard({
      config: makeLiveConfig(),
      trades: [
        makeTrade({
          brokerOrderId: 'corrupt-db-1',
          status: 'WIN',
          amount: 10,
          profit: -9_999_981.4,
          openedAt: baseMs + 50_000,
        }),
      ],
      sessionStartedAt: baseMs,
      availableBalance: 139.24,
    });
    assert.equal(corruptCap.financialDataInvalid, true);
    assert.equal(corruptCap.lossLimitReached, false, 'Dado financeiro inválido NUNCA pode acionar Stop Loss');
    assert.equal(corruptCap.allowed, false);
    assert.ok(corruptCap.blockReason?.includes('ESTADO FINANCEIRO INDISPONÍVEL'));

    // Simulate Bullex disconnect + reconnect recovery
    client.setConnectionStatus('RECONNECTING');
    await new Promise((r) => setTimeout(r, 20));
    client.setConnectionStatus('CONNECTED');
    await runtime.reconcileAndSettleTrades(true, true);

    const recoveredSnap = runtime.getSnapshot();
    assert.equal(recoveredSnap.connectionStatus, 'CONNECTED');
    assert.equal(recoveredSnap.syncStatus?.state, 'SYNCHRONIZED');
    assert.equal(listTrades(userKey, 50).length, 1, 'Sem duplicação de operações na reconexão');
    console.log('TESTE H PASSED');
  } finally {
    runtime.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

void runTests().then(() => {
  console.log('ALL RISK, BALANCE, STATE & SYNC AUDIT TESTS PASSED!');
  process.exit(0);
}).catch((err) => {
  console.error('AUDIT TEST FAILED:', err);
  process.exit(1);
});
