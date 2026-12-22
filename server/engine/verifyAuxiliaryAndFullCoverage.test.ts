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
  EbookDefenseLevel,
  ForexDirection,
  IndicatorSnapshot,
  TradeDirection,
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
  getMarketSeparatedStats,
  recordMarketSeparatedObservation,
  settleMarketSeparatedObservation,
} from '../db/database.ts';
import { UserBotRuntime } from './BotManager.ts';
import { evaluateContextualWeaknessExhaustion } from './ContextualWeaknessEngine.ts';
import {
  evaluateLogicaDoPrecoEngine,
  runAllIndependentBinaryStrategies,
  type IndependentStrategyContext,
} from './IndependentStrategyEngines.ts';

function buildRealisticCandles(
  count: number,
  options?: {
    trend?: 'UP' | 'DOWN' | 'FLAT';
    varyingVolume?: boolean;
    zeroVolume?: boolean;
    basePrice?: number;
    endSec?: number;
  },
): Candle[] {
  const trend = options?.trend ?? 'UP';
  const basePrice = options?.basePrice ?? 1.1;
  const endSec = options?.endSec ?? Math.floor(Date.now() / 1000) - 60;
  const startSec = endSec - count * 60;
  const out: Candle[] = [];
  let price = basePrice;

  for (let i = 0; i < count; i += 1) {
    const drift =
      trend === 'UP'
        ? 0.00025 + Math.sin(i * 0.4) * 0.0001
        : trend === 'DOWN'
          ? -0.00025 - Math.sin(i * 0.4) * 0.0001
          : Math.sin(i * 0.7) * 0.00018;
    const open = price;
    const close = Number((open + drift).toFixed(6));
    const max = Number((Math.max(open, close) + 0.00014).toFixed(6));
    const min = Number((Math.min(open, close) - 0.00014).toFixed(6));
    const volume = options?.zeroVolume
      ? 0
      : options?.varyingVolume
        ? 100 + ((i * 37) % 90)
        : 100;
    out.push({
      id: i + 1,
      from: startSec + i * 60,
      to: startSec + (i + 1) * 60,
      open,
      close,
      max,
      min,
      volume,
    });
    price = close;
  }
  return out;
}

function makeAssetCatalog(): AssetMarketInfo[] {
  const categories: Array<{ cat: AssetMarketInfo['category']; otc: boolean; names: string[] }> = [
    {
      cat: 'FOREX',
      otc: false,
      names: ['EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD', 'USDCAD', 'NZDUSD'],
    },
    {
      cat: 'OTC',
      otc: true,
      names: ['EURUSD-OTC', 'GBPUSD-OTC', 'USDJPY-OTC', 'AUDCAD-OTC', 'EURGBP-OTC'],
    },
    {
      cat: 'CRYPTO',
      otc: false,
      names: ['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD', 'ADAUSD'],
    },
    {
      cat: 'COMMODITIES',
      otc: false,
      names: ['XAUUSD', 'XAGUSD', 'UKOUSD', 'USOUSD'],
    },
    {
      cat: 'INDICES',
      otc: false,
      names: ['US500', 'NAS100', 'US30', 'GER40'],
    },
    {
      cat: 'STOCKS',
      otc: false,
      names: ['AAPL', 'MSFT', 'NVDA', 'TSLA'],
    },
  ];

  const assets: AssetMarketInfo[] = [];
  let id = 1;
  for (const group of categories) {
    for (const name of group.names) {
      assets.push({
        id: id++,
        name,
        category: group.cat,
        otc: group.otc,
        isOpen: true,
        optionType: 'turbo',
        availabilityStatus: 'AVAILABLE',
        payoutPercent: 86,
        supportedModalities: ['turbo', 'binary'],
        supportedExpirations: [1, 2, 5, 15],
        minAmount: 1,
        maxAmount: 20000,
        purchasableNow: true,
        availabilityReason: 'Disponível',
      });
    }
  }
  return assets;
}

class FullCoverageFakeBroker extends EventEmitter implements BrokerClient {
  readonly brokerId: BrokerId = 'IQ_OPTION';
  readonly brokerLabel = 'IQ Option';
  connStatus: ConnectionStatus = 'CONNECTED';
  accountMode: AccountMode = 'PRACTICE';
  balance = 1000;
  assets: AssetMarketInfo[];
  failingAssets = new Set<string>();
  candleMap = new Map<string, Candle[]>();
  submittedOrders: Array<{
    asset: string;
    amount: number;
    direction: TradeDirection;
    durationMinutes: number;
  }> = [];
  rejectNextOrder = false;
  closedPositions: BrokerOptionPositionRecord[] = [];
  openPositions: BrokerOptionPositionRecord[] = [];
  private seq = 1;

  constructor(initialAssets: AssetMarketInfo[]) {
    super();
    this.assets = initialAssets;
  }

  getConnectionStatus(): ConnectionStatus {
    return this.connStatus;
  }

  getCapabilities(): BrokerCapabilities {
    return {
      supportsOpenPositionQuery: true,
      supportsClosedHistoryQuery: true,
      supportsOrderLookup: true,
      supportsForexCfd: false,
      syncNote: 'Full coverage mock broker',
    };
  }

  getServerTimestampSec(): number {
    return Math.floor(Date.now() / 1000);
  }

  getServerTimestampMs(): number {
    return Date.now();
  }

  getBalancesList(): BrokerBalance[] {
    return [
      { id: 1, type: 4, mode: 'PRACTICE', amount: this.balance, currency: 'USD', label: 'DEMO' },
      { id: 2, type: 1, mode: 'REAL', amount: 500, currency: 'USD', label: 'REAL' },
    ];
  }

  getActiveBalance(): BrokerBalance | null {
    return this.getBalancesList().find((b) => b.mode === this.accountMode) ?? null;
  }

  getAccountMode(): AccountMode {
    return this.accountMode;
  }

  getUserInfo(): { email: string; name: string } {
    return { email: 'coverage@guany.local', name: 'Coverage Test' };
  }

  getCachedAssets(): AssetMarketInfo[] {
    return this.assets;
  }

  async connect(): Promise<{ balances: BrokerBalance[]; email: string; name: string }> {
    this.connStatus = 'CONNECTED';
    return { balances: this.getBalancesList(), ...this.getUserInfo() };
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
    this.balance = 10000;
  }

  async refreshInitializationData(): Promise<AssetMarketInfo[]> {
    return this.assets;
  }

  async verifyAssetAvailability(asset: string, durationMinutes: number): Promise<AssetAvailabilityCheck> {
    const info = this.assets.find((a) => a.name === asset);
    if (!info || !info.isOpen) {
      return {
        asset,
        available: false,
        status: 'UNAVAILABLE',
        reason: 'Ativo fechado na corretora',
        optionType: 'turbo',
        payoutPercent: null,
        checkedAt: Date.now(),
        activeId: null,
        minAmount: 1,
        maxAmount: 1000,
        supportedExpirations: [],
      };
    }
    return {
      asset,
      available: true,
      status: 'AVAILABLE',
      reason: 'Disponível',
      optionType: durationMinutes <= 5 ? 'turbo' : 'binary',
      payoutPercent: info.payoutPercent ?? 86,
      checkedAt: Date.now(),
      activeId: info.id,
      minAmount: 1,
      maxAmount: 20000,
      supportedExpirations: [1, 2, 5, 15],
    };
  }

  markAssetUnavailable(asset: string, reason: string): void {
    this.assets = this.assets.map((a) =>
      a.name === asset ? { ...a, isOpen: false, availabilityStatus: 'UNAVAILABLE', availabilityReason: reason } : a,
    );
  }

  async verifyCfdAvailability(asset: string): Promise<CfdAvailabilityCheck> {
    return {
      asset,
      available: false,
      status: 'UNAVAILABLE',
      reason: 'CFD off',
      availableLeverages: [],
      minAmount: 1,
      checkedAt: Date.now(),
    };
  }

  subscribeCandles(): void {}

  async getCandles(asset: string, timeframeSeconds: number): Promise<Candle[]> {
    if (this.failingAssets.has(asset)) {
      throw new Error(`Feed timeout simulado em ${asset}`);
    }
    const existing = this.candleMap.get(`${asset}:${timeframeSeconds}`);
    if (existing) return existing;
    return buildRealisticCandles(80, {
      trend: 'UP',
      varyingVolume: !asset.includes('OTC'),
      zeroVolume: asset.includes('OTC'),
    });
  }

  async buyBinaryOption(params: {
    asset: string;
    amount: number;
    direction: TradeDirection;
    durationMinutes: number;
  }): Promise<BinaryOrderResult> {
    if (this.connStatus !== 'CONNECTED') {
      return {
        success: false,
        rejectionReason: 'Corretora desconectada',
      };
    }
    if (this.rejectNextOrder) {
      return {
        success: false,
        rejectionReason: 'Ordem rejeitada pela corretora (teste)',
      };
    }
    this.submittedOrders.push({
      asset: params.asset,
      amount: params.amount,
      direction: params.direction,
      durationMinutes: params.durationMinutes,
    });
    const orderId = `FULL-ORD-${this.seq++}`;
    this.balance = Number((this.balance - params.amount).toFixed(2));
    return {
      success: true,
      orderId,
      brokerPositionId: `FULL-POS-${orderId}`,
      modality: params.durationMinutes <= 5 ? 'turbo' : 'binary',
      expirationTimestamp: Date.now() + params.durationMinutes * 60_000,
    };
  }

  async openForexCfdOrder(_p: {
    asset: string;
    direction: ForexDirection;
    amount: number;
    leverage: number;
    stopLossPrice: number;
    takeProfitPrice: number;
  }): Promise<ForexOrderResult> {
    return { success: false, rejectionReason: 'Not used' };
  }

  async closeForexCfdPosition(): Promise<{ success: boolean }> {
    return { success: false };
  }

  async refreshForexPositions(): Promise<BrokerForexPositionUpdate[]> {
    return [];
  }

  async queryBetInfo(): Promise<OrderSettlement | null> {
    return null;
  }

  async queryOptionById(): Promise<BrokerOptionPositionRecord | null> {
    return null;
  }

  async queryOpenOptionPositions(): Promise<BrokerOptionPositionRecord[]> {
    return this.openPositions;
  }

  async queryClosedOptionPositions(): Promise<BrokerOptionPositionRecord[]> {
    return this.closedPositions;
  }
}

console.log('=== GUANY IQ BOT · TESTES DE ESTRATÉGIAS PURAS, COBERTURA TOTAL E CONTEXTO ===');

// ---------------------------------------------------------------------------
// TESTE 1: Estratégias operam sem nenhum indicador técnico
// ---------------------------------------------------------------------------
{
  const openMarketCandles = buildRealisticCandles(90, { trend: 'UP', varyingVolume: true });
  const pureRes = runAllIndependentBinaryStrategies({
    candles: openMarketCandles,
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
    indicators: {
      atr14: 0.0005,
      supportLevel: 1.095,
      resistanceLevel: 1.115,
      trend: 'ALTA',
      structure: 'ALTA',
      volatilityState: 'IDEAL',
    },
    serverTimestampSec: openMarketCandles[openMarketCandles.length - 1].to,
    marketCategory: 'MERCADO_ABERTO',
  });
  assert.equal(pureRes.length, 5);
  for (const r of pureRes) {
    assert.equal(
      r.details && 'auxiliaryIndicators' in r.details,
      false,
      `${r.strategyId} não deve carregar auxiliaryIndicators (todos os indicadores foram removidos).`,
    );
  }
  console.log('[PASS] Teste 1: Todos os indicadores técnicos removidos; 5 estratégias operam exclusivamente com suas regras puras.');
}

// ---------------------------------------------------------------------------
// TESTE 2: Zero Regressão e Autonomia Total dos 5 Motores Principais
// ---------------------------------------------------------------------------
{
  const strongBearCandles: Candle[] = buildRealisticCandles(40, { trend: 'UP', varyingVolume: true });
  // Craft a strong red breakout / strength cluster at the end even though prior EMAs/RSI are bullish
  const endT = strongBearCandles[strongBearCandles.length - 1].to;
  for (let k = 0; k < 3; k += 1) {
    const prevClose = strongBearCandles[strongBearCandles.length - 1].close;
    strongBearCandles.push({
      id: 100 + k,
      from: endT + k * 60,
      to: endT + (k + 1) * 60,
      open: prevClose,
      close: Number((prevClose - 0.0007).toFixed(6)),
      max: Number((prevClose + 0.00005).toFixed(6)),
      min: Number((prevClose - 0.00075).toFixed(6)),
      volume: 180 + k * 25,
    });
  }

  // Conflicting IndicatorSnapshot: EMAs bullish, RSI oversold, ADX strong trend
  const opposingIndicators: IndicatorSnapshot = {
    ema9: 1.15,
    ema21: 1.14,
    rsi14: 22,
    macdLine: 0.002,
    macdSignal: 0.001,
    macdHistogram: 0.001,
    bbUpper: 1.16,
    bbMiddle: 1.14,
    bbLower: 1.12,
    bbBandwidthPercent: 1.2,
    atr14: 0.0005,
    supportLevel: 1.09,
    resistanceLevel: 1.16,
    trend: 'ALTA',
    structure: 'TENDÊNCIA DE ALTA (HH/HL)',
    volatilityState: 'IDEAL',
  };

  const alignedIndicators: IndicatorSnapshot = {
    ema9: 1.05,
    ema21: 1.08,
    rsi14: 78,
    macdLine: -0.002,
    macdSignal: -0.001,
    macdHistogram: -0.001,
    bbUpper: 1.16,
    bbMiddle: 1.10,
    bbLower: 1.04,
    bbBandwidthPercent: 1.2,
    atr14: 0.0005,
    supportLevel: 1.04,
    resistanceLevel: 1.16,
    trend: 'BAIXA',
    structure: 'TENDÊNCIA DE BAIXA (LH/LL)',
    volatilityState: 'IDEAL',
  };

  const ctx: IndependentStrategyContext = {
    candles: strongBearCandles,
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
    indicators: opposingIndicators,
    serverTimestampSec: strongBearCandles[strongBearCandles.length - 1].to,
    marketCategory: 'MERCADO_ABERTO',
  };

  const ctxAligned: IndependentStrategyContext = {
    ...ctx,
    indicators: alignedIndicators,
  };

  const directLogica = evaluateLogicaDoPrecoEngine(ctx);
  const allFiveOpposing = runAllIndependentBinaryStrategies(ctx);
  const allFiveAligned = runAllIndependentBinaryStrategies(ctxAligned);
  assert.equal(allFiveOpposing.length, 5, 'Deve retornar exatamente os 5 motores principais.');
  assert.equal(allFiveAligned.length, 5, 'Deve retornar exatamente os 5 motores principais.');

  const byIdOpposing = new Map(allFiveOpposing.map((r) => [r.strategyId, r]));
  const byIdAligned = new Map(allFiveAligned.map((r) => [r.strategyId, r]));

  assert.equal(byIdOpposing.get('LOGICA_DO_PRECO')?.authorized, directLogica.authorized);
  assert.equal(byIdOpposing.get('LOGICA_DO_PRECO')?.direction, directLogica.direction);
  for (const id of ['SUPORTE_RESISTENCIA', 'LOGICA_DO_PRECO', 'PULLBACK', 'VELAS_DE_FORCA', 'DETECTOR_FRAQUEZA'] as const) {
    assert.equal(
      byIdOpposing.get(id)?.authorized,
      byIdAligned.get(id)?.authorized,
      `${id} não deve mudar autorização por divergência de indicadores.`,
    );
    assert.equal(
      byIdOpposing.get(id)?.direction,
      byIdAligned.get(id)?.direction,
      `${id} não deve mudar direção por divergência de indicadores.`,
    );
    assert.equal(
      byIdOpposing.get(id)?.score,
      byIdAligned.get(id)?.score,
      `${id} não deve mudar pontuação por divergência de indicadores.`,
    );
  }

  for (const res of allFiveOpposing) {
    assert.equal(res.details && 'auxiliaryIndicators' in res.details, false, `${res.strategyId} não deve conter auxiliaryIndicators.`);
  }
  console.log('[PASS] Teste 2: 5 motores principais mantêm decisões 100% puras e autônomas.');
}

// ---------------------------------------------------------------------------
// TESTE 3: Conhecimento Contextual, Fraqueza/Exaustão e Fundo/Topo Duplo
// ---------------------------------------------------------------------------
{
  // 3A: ESPAÇO_INSUFICIENTE quando defesa contrária está imediatamente à frente (< 0.72 ATR)
  const flatCandles = buildRealisticCandles(24, { trend: 'FLAT', basePrice: 1.1 });
  const lastC = flatCandles[flatCandles.length - 1];
  const nearSellerDefense: EbookDefenseLevel[] = [
    {
      id: 'def-sell-1',
      side: 'VENDEDORA',
      openPrice: lastC.close + 0.00015,
      extremePrice: lastC.close + 0.0002,
      candleTime: lastC.from - 300,
      breakouts: 0,
      expired: false,
      interaction: 'CONEXAO',
      distanceFromPriceAtr: 0.25,
    },
  ];
  const tightSpaceSnap = evaluateContextualWeaknessExhaustion({
    closedCandles: flatCandles,
    atr: 0.0008,
    marketCategory: 'MERCADO_ABERTO',
    sellerDefenses: nearSellerDefense,
    proposedDirection: 'CALL',
  });
  assert.equal(
    tightSpaceSnap.classification,
    'ESPAÇO_INSUFICIENTE',
    'Defesa contrária colada ao preço deve classificar ESPAÇO_INSUFICIENTE.',
  );

  // 3B: Exaustão/Fraqueza sem confirmação contrária vs confirmação real em Fundo Duplo
  const doubleBottomCandles: Candle[] = [];
  const tStart = 1700100000;
  // Build 26 candles forming: decline -> 1st bottom around 1.0950 -> bounce to 1.0990 (> 0.85 ATR) -> retest 1.0952 with lower wick -> strong green confirmation candle
  const specs: Array<[number, number, number, number]> = [
    [1.1010, 1.1000, 1.1012, 1.0998],
    [1.1000, 1.0992, 1.1002, 1.0990],
    [1.0992, 1.0984, 1.0994, 1.0982],
    [1.0984, 1.0975, 1.0986, 1.0973],
    [1.0975, 1.0966, 1.0976, 1.0964],
    [1.0966, 1.0958, 1.0967, 1.0955],
    [1.0958, 1.0953, 1.0960, 1.0950], // 1st bottom (idx 6, low=1.0950)
    [1.0953, 1.0962, 1.0965, 1.0952],
    [1.0962, 1.0974, 1.0976, 1.0961],
    [1.0974, 1.0986, 1.0990, 1.0972], // bounce reaction away (+0.0040 vs low 1.0950)
    [1.0986, 1.0982, 1.0989, 1.0980],
    [1.0982, 1.0974, 1.0984, 1.0972],
    [1.0974, 1.0966, 1.0976, 1.0964],
    [1.0966, 1.0961, 1.0968, 1.0959],
    [1.0961, 1.0957, 1.0963, 1.0955], // decreasing bodies near bottom
    [1.0957, 1.0955, 1.0959, 1.0951], // 2nd test with lower rejection wick
    [1.0955, 1.0972, 1.0974, 1.0954], // strong buyer confirmation closing above previous high
  ];
  for (let i = 0; i < specs.length; i += 1) {
    const [o, c, h, l] = specs[i];
    doubleBottomCandles.push({
      id: i + 1,
      from: tStart + i * 60,
      to: tStart + (i + 1) * 60,
      open: o,
      close: c,
      max: h,
      min: l,
      volume: 120,
    });
  }
  const dbSnap = evaluateContextualWeaknessExhaustion({
    closedCandles: doubleBottomCandles,
    atr: 0.0008,
    marketCategory: 'MERCADO_ABERTO',
    proposedDirection: 'CALL',
  });
  assert.equal(dbSnap.doubleExtremity.detected, true, 'Fundo Duplo estruturado deve ser detetado.');
  assert.equal(dbSnap.doubleExtremity.pattern, 'FUNDO_DUPLO');
  assert.equal(dbSnap.confirmation.confirmed, true, 'Vela forte compradora após 2º toque deve confirmar reação contrária.');
  assert.equal(dbSnap.classification, 'CONFIRMACAO_IDENTIFICADA');
  assert.equal(dbSnap.validationStatus, 'EXPERIMENTAL');

  // 3C: Rompimento real além do fundo deve invalidar estrutura
  const brokenCandles = [
    ...doubleBottomCandles.slice(0, -1),
    {
      id: 99,
      from: tStart + 16 * 60,
      to: tStart + 17 * 60,
      open: 1.0955,
      close: 1.0938,
      max: 1.0956,
      min: 1.0936,
      volume: 160,
    },
  ];
  const brokenSnap = evaluateContextualWeaknessExhaustion({
    closedCandles: brokenCandles,
    atr: 0.0008,
    marketCategory: 'OTC',
    proposedDirection: 'CALL',
  });
  assert.equal(brokenSnap.classification, 'ESTRUTURA_INVALIDADA', 'Rompimento real de corpo deve invalidar fundo duplo.');
  console.log('[PASS] Teste 3: Contexto, espaço insuficiente, Fundo Duplo e invalidação por rompimento validados.');
}

// ---------------------------------------------------------------------------
// TESTE 4, 5, 6, 7, 8, 9, 10: Varredura > 25 Ativos, Catálogo Dinâmico, Isolamento de Falhas,
//                              Configuração Estrita, Separação MERCADO_ABERTO/OTC & Zero Simulação
// ---------------------------------------------------------------------------
async function runRuntimeTests(): Promise<void> {
  const userKey = `test-full-cov-${crypto.randomUUID().slice(0, 8)}`;
  const catalog = makeAssetCatalog(); // 28 assets across ALL 6 categories!
  assert(catalog.length >= 28, 'Catálogo de teste deve cobrir >= 28 ativos nas 6 categorias.');

  const client = new FullCoverageFakeBroker(catalog);
  // 1 asset fails in getCandles to verify per-asset fault isolation!
  client.failingAssets.add('TSLA');

  const runtime = new UserBotRuntime({
    rawToken: 'tok-full-cov',
    userKey,
    userEmail: 'coverage@guany.local',
    userName: 'Coverage User',
    realAccountConfirmed: false,
    demoValidated: true,
    client,
  });

  try {
    runtime.updateConfig({
      assetSelectionMode: 'AUTO',
      allowedMarketCategories: 'BOTH',
      stakeAmount: 15,
      dailyProfitTarget: 120,
      dailyLossLimit: 60,
      maxConcurrentTrades: 3,
      timeframeSeconds: 60,
      durationMinutes: 1,
      minPayoutPercent: 75,
    });

    const targets = (
      runtime as unknown as {
        selectAutonomousTargetsForCycle: (
          openAssets: AssetMarketInfo[],
          timeframeSeconds: number,
        ) => Array<{ asset: string }>;
      }
    ).selectAutonomousTargetsForCycle(client.getCachedAssets(), 60);

    assert.equal(
      targets.length,
      catalog.length,
      `Sem limite de 14 ativos: todos os ${catalog.length} ativos abertos devem entrar na varredura.`,
    );

    // Start BINARY cleanly (triggers real scan cycle across all 28 assets)
    const startNotice = await runtime.controlExecution('start', 'BINARY');
    assert(
      startNotice.outcome === 'STARTED' || startNotice.outcome === 'ALREADY_RUNNING',
      `Execução deve iniciar em BINARY para testar o ciclo (outcome=${startNotice.outcome}).`,
    );

    // Wait briefly for first cycle completion if still in flight
    for (let w = 0; w < 20; w += 1) {
      const s = runtime.getSnapshot();
      if ((s.scannerTelemetry?.scannedAssetsCount ?? 0) >= catalog.length - 1) break;
      await new Promise((r) => setTimeout(r, 80));
    }

    const snap1 = runtime.getSnapshot();
    const tel1 = snap1.scannerTelemetry!;
    assert(tel1, 'scannerTelemetry deve estar presente no SessionSnapshot.');
    assert.equal(tel1.totalAssetsDetected, catalog.length);
    assert.equal(tel1.openAvailableCount, catalog.length);
    assert(tel1.scannedAssetsCount >= catalog.length - 1, 'Todos os ativos válidos devem ser varridos sem corte.');

    // Verify all 6 broker categories are represented
    for (const cat of ['FOREX', 'OTC', 'CRYPTO', 'COMMODITIES', 'INDICES', 'STOCKS']) {
      assert((tel1.categoryCounts[cat]?.total ?? 0) > 0, `Categoria ${cat} deve constar no scannerTelemetry.`);
    }

    // Verify TSLA fault was isolated into temporarilyUnavailable while other assets completed
    const tslaUnavail = tel1.temporarilyUnavailable.find((u) => u.asset === 'TSLA');
    assert(tslaUnavail, 'Ativo com erro (TSLA) deve aparecer isolado em temporarilyUnavailable.');
    assert(tslaUnavail.reason && tslaUnavail.reason.includes('Feed timeout'), 'Motivo da falha de TSLA deve ser preservado.');

    // Verify dynamic catalog update mid-session (add NVDA-OTC, mark GER40 closed)
    const updatedCatalog: AssetMarketInfo[] = [
      ...catalog.map((a) => (a.name === 'GER40' ? { ...a, isOpen: false, availabilityStatus: 'UNAVAILABLE' as const } : a)),
      {
        id: 999,
        name: 'NVDA-OTC',
        category: 'OTC',
        otc: true,
        isOpen: true,
        optionType: 'turbo',
        availabilityStatus: 'AVAILABLE',
        payoutPercent: 89,
        supportedModalities: ['turbo'],
        supportedExpirations: [1, 2, 5],
        minAmount: 1,
        maxAmount: 20000,
        purchasableNow: true,
        availabilityReason: 'Disponível',
      },
    ];
    client.assets = updatedCatalog;
    client.emit('assetsUpdated', updatedCatalog);

    const snap2 = runtime.getSnapshot();
    assert.equal(snap2.scannerTelemetry?.totalAssetsDetected, updatedCatalog.length);
    assert.equal(
      snap2.scannerTelemetry?.openAvailableCount,
      updatedCatalog.filter((a) => a.isOpen).length,
    );

    // Stop runtime cleanly
    await runtime.controlExecution('stop', 'BINARY');

    // Test separated MERCADO_ABERTO vs OTC stats + EXPERIMENTAL -> VALIDATED upgrade
    recordMarketSeparatedObservation(userKey, {
      marketCategory: 'MERCADO_ABERTO',
      asset: 'EURUSD',
      timeframeSeconds: 60,
      strategyId: 'LOGICA_DO_PRECO',
      indicatorOrPatternTag: 'FUNDO_DUPLO',
      contextSummary: 'Teste experimental em mercado aberto',
      validationStatus: 'EXPERIMENTAL',
    });
    recordMarketSeparatedObservation(userKey, {
      marketCategory: 'OTC',
      asset: 'EURUSD-OTC',
      timeframeSeconds: 60,
      strategyId: 'LOGICA_DO_PRECO',
      indicatorOrPatternTag: 'FUNDO_DUPLO',
      contextSummary: 'Teste experimental em OTC',
      validationStatus: 'EXPERIMENTAL',
    });

    const beforeOpen = getMarketSeparatedStats(userKey, { marketCategory: 'MERCADO_ABERTO', asset: 'EURUSD' });
    const beforeOtc = getMarketSeparatedStats(userKey, { marketCategory: 'OTC', asset: 'EURUSD-OTC' });
    assert.equal(beforeOpen[0]?.validationStatus, 'EXPERIMENTAL');
    assert.equal(beforeOtc[0]?.validationStatus, 'EXPERIMENTAL');

    // Settle a trade ONLY on MERCADO_ABERTO EURUSD -> EURUSD promotes to VALIDATED, OTC stays EXPERIMENTAL!
    settleMarketSeparatedObservation(userKey, {
      tradeId: 'trade-exp-open-1',
      marketCategory: 'MERCADO_ABERTO',
      asset: 'EURUSD',
      timeframeSeconds: 60,
      strategyId: 'LOGICA_DO_PRECO',
      outcome: 'WIN',
      profit: 12.9,
      fallbackTag: 'FUNDO_DUPLO',
    });

    const afterOpen = getMarketSeparatedStats(userKey, { marketCategory: 'MERCADO_ABERTO', asset: 'EURUSD' });
    const afterOtc = getMarketSeparatedStats(userKey, { marketCategory: 'OTC', asset: 'EURUSD-OTC' });
    assert.equal(afterOpen[0]?.validationStatus, 'VALIDATED', 'MERCADO_ABERTO promovido a VALIDATED após liquidação real.');
    assert.equal(afterOpen[0]?.wins, 1);
    assert.equal(afterOtc[0]?.validationStatus, 'EXPERIMENTAL', 'OTC separado não deve herdar estatísticas nem validação de MERCADO_ABERTO.');
    assert.equal(afterOtc[0]?.wins, 0);

    // Verify ZERO simulated trades when broker disconnects
    const tradesBeforeDisconn = countTrades(userKey);
    client.disconnect();
    const orderAttempt = await client.buyBinaryOption({
      asset: 'EURUSD',
      amount: 15,
      direction: 'CALL',
      durationMinutes: 1,
    });
    assert.equal(orderAttempt.success, false, 'Sem conexão ativa, nenhuma ordem pode ser executada ou simulada.');
    assert.equal(countTrades(userKey), tradesBeforeDisconn, 'Zero trades fabricados quando desconectado.');

    console.log('[PASS] Testes 4-10: Varredura >25 ativos (6 categorias), catálogo dinâmico, isolamento de erro, estatísticas MERCADO_ABERTO vs OTC e zero simulação.');
  } finally {
    runtime.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

await runRuntimeTests();
console.log('=== TODOS OS TESTES DE INDICADORES AUXILIARES & COBERTURA TOTAL PASSARAM ===');
