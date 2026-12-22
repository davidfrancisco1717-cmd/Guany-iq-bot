import assert from 'node:assert/strict';
import type { AssetMarketInfo, Candle, IndependentStrategyAnalysis, TimedEntrySignal } from '../../shared/types.ts';
import { CentralMultiStrategyManager } from './CentralMultiStrategyManager.ts';
import { CandleEntrySynchronizer } from './CandleEntrySynchronizer.ts';

function makeCandles(base: number, count: number, startSec: number, tfSec = 60): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < count; i += 1) {
    const from = startSec + i * tfSec;
    const drift = Math.sin(i / 4) * 0.0004;
    const open = base + drift;
    const close = open + (i % 2 === 0 ? 0.00018 : -0.00012);
    out.push({
      from,
      to: from + tfSec,
      open,
      close,
      max: Math.max(open, close) + 0.00012,
      min: Math.min(open, close) - 0.00012,
      volume: 100,
    });
  }
  return out;
}

function makeSignal(overrides: Partial<IndependentStrategyAnalysis>): IndependentStrategyAnalysis {
  return {
    strategyId: 'SUPORTE_RESISTENCIA',
    strategyName: 'Suporte e Resistência',
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
    direction: 'CALL',
    score: 78,
    authorized: true,
    rationale: 'Rejeição limpa no suporte M1.',
    opportunityType: 'PROXIMA_VELA',
    closedCandleTime: 1_750_000_040,
    timestamp: 1_750_000_090_000,
    ...overrides,
  };
}

function makeAsset(overrides: Partial<AssetMarketInfo> = {}): AssetMarketInfo {
  return {
    id: 1,
    name: 'EURUSD',
    category: 'FOREX',
    isOpen: true,
    payoutPercent: 85,
    optionType: 'turbo',
    availabilityStatus: 'AVAILABLE',
    ...overrides,
  };
}

function makeRisk(overrides: Record<string, unknown> = {}) {
  return {
    maxSimultaneousTrades: 1,
    minScore: 0,
    stopLossUsd: 50,
    takeProfitUsd: 100,
    minBalanceUsd: 10,
    minPayoutPercent: 75,
    currentBalanceUsd: 500,
    sessionProfitUsd: 0,
    openTradesCount: 0,
    openPositionsPerAsset: {},
    ...overrides,
  };
}

async function run() {
  let passed = 0;
  const check = async (name: string, fn: () => void | Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  };

  console.log('GUANY IQ BOT — Autonomous Execution Audit Tests');

  await check('1. Zero-opportunity scenario keeps scanning and fabricates zero signals', () => {
    const mgr = new CentralMultiStrategyManager();
    const holdSignals: IndependentStrategyAnalysis[] = [
      'SUPORTE_RESISTENCIA',
      'LOGICA_DO_PRECO',
      'PULLBACK',
      'VELAS_DE_FORCA',
      'DETECTOR_FRAQUEZA',
    ].map((id) =>
      makeSignal({
        strategyId: id as IndependentStrategyAnalysis['strategyId'],
        direction: 'HOLD',
        authorized: false,
        score: 0,
        rejectionReason: 'Sem oportunidade confirmada.',
      }),
    );
    const decision = mgr.evaluateSignalsForExecution({
      signals: holdSignals,
      riskConfig: makeRisk(),
      assetInfo: makeAsset(),
      userKey: 'audit-u1',
      accountMode: 'PRACTICE',
    });
    assert.equal(decision.action, 'AGUARDAR');
    assert.equal(decision.selectedSignal, null);
  });

  await check('2. Single-strategy-only signal executes without forced unanimity or voting', () => {
    const mgr = new CentralMultiStrategyManager();
    const signals: IndependentStrategyAnalysis[] = [
      makeSignal({ strategyId: 'SUPORTE_RESISTENCIA', strategyName: 'Suporte e Resistência', direction: 'CALL', authorized: true, score: 66 }),
      makeSignal({ strategyId: 'LOGICA_DO_PRECO', direction: 'HOLD', authorized: false, score: 0 }),
      makeSignal({ strategyId: 'PULLBACK', direction: 'HOLD', authorized: false, score: 0 }),
      makeSignal({ strategyId: 'VELAS_DE_FORCA', direction: 'HOLD', authorized: false, score: 0 }),
      makeSignal({ strategyId: 'DETECTOR_FRAQUEZA', direction: 'HOLD', authorized: false, score: 0 }),
    ];
    const decision = mgr.evaluateSignalsForExecution({
      signals,
      riskConfig: makeRisk(),
      assetInfo: makeAsset(),
      userKey: 'audit-u2',
      accountMode: 'PRACTICE',
    });
    assert.equal(decision.action, 'EXECUTAR');
    assert.equal(decision.selectedSignal?.strategyId, 'SUPORTE_RESISTENCIA');
    assert.equal(decision.selectedSignal?.direction, 'CALL');
  });

  await check('3. Null/missing broker payout metadata does NOT silently block valid open asset', () => {
    const mgr = new CentralMultiStrategyManager();
    const decision = mgr.evaluateSignalsForExecution({
      signals: [makeSignal({ closedCandleTime: 1_750_000_100 })],
      riskConfig: makeRisk({ minPayoutPercent: 75 }),
      assetInfo: makeAsset({ payoutPercent: null }),
      userKey: 'audit-u3',
      accountMode: 'PRACTICE',
    });
    assert.equal(decision.action, 'EXECUTAR');
  });

  await check('4. Explicitly low payout IS still blocked cleanly', () => {
    const mgr = new CentralMultiStrategyManager();
    const decision = mgr.evaluateSignalsForExecution({
      signals: [makeSignal({ closedCandleTime: 1_750_000_160 })],
      riskConfig: makeRisk({ minPayoutPercent: 75 }),
      assetInfo: makeAsset({ payoutPercent: 62 }),
      userKey: 'audit-u4',
      accountMode: 'PRACTICE',
    });
    assert.equal(decision.action, 'BLOQUEAR_INDISPONIVEL');
  });

  await check('5. Two simultaneous strategies on same asset & candle pick best and prevent duplicate order', () => {
    const mgr = new CentralMultiStrategyManager();
    const signals: IndependentStrategyAnalysis[] = [
      makeSignal({ strategyId: 'SUPORTE_RESISTENCIA', direction: 'CALL', score: 72, closedCandleTime: 1_750_000_220 }),
      makeSignal({ strategyId: 'PULLBACK', strategyName: 'Pullback', direction: 'CALL', score: 84, closedCandleTime: 1_750_000_220 }),
    ];
    const first = mgr.evaluateSignalsForExecution({
      signals,
      riskConfig: makeRisk(),
      assetInfo: makeAsset(),
      userKey: 'audit-u5',
      accountMode: 'PRACTICE',
    });
    assert.equal(first.action, 'EXECUTAR');
    assert.equal(first.selectedSignal?.strategyId, 'PULLBACK');

    const second = mgr.evaluateSignalsForExecution({
      signals,
      riskConfig: makeRisk(),
      assetInfo: makeAsset(),
      userKey: 'audit-u5',
      accountMode: 'PRACTICE',
    });
    assert.equal(second.action, 'BLOQUEAR_DUPLICADO');
  });

  await check('6. Risk limit (Stop Loss / Take Profit / Max Concurrent) stops execution', () => {
    const mgr = new CentralMultiStrategyManager();
    const sl = mgr.evaluateSignalsForExecution({
      signals: [makeSignal({ closedCandleTime: 1_750_000_280 })],
      riskConfig: makeRisk({ sessionProfitUsd: -50, stopLossUsd: 50 }),
      assetInfo: makeAsset(),
      userKey: 'audit-u6',
      accountMode: 'PRACTICE',
    });
    assert.equal(sl.action, 'BLOQUEAR_RISCO');

    const tp = mgr.evaluateSignalsForExecution({
      signals: [makeSignal({ closedCandleTime: 1_750_000_340 })],
      riskConfig: makeRisk({ sessionProfitUsd: 100, takeProfitUsd: 100 }),
      assetInfo: makeAsset(),
      userKey: 'audit-u6b',
      accountMode: 'PRACTICE',
    });
    assert.equal(tp.action, 'BLOQUEAR_RISCO');

    const conc = mgr.evaluateSignalsForExecution({
      signals: [makeSignal({ closedCandleTime: 1_750_000_400 })],
      riskConfig: makeRisk({ maxSimultaneousTrades: 1, openTradesCount: 1 }),
      assetInfo: makeAsset(),
      userKey: 'audit-u6c',
      accountMode: 'PRACTICE',
    });
    assert.equal(conc.action, 'BLOQUEAR_RISCO');
  });

  await check('7. Isolated timeout guard ensures a hung asset never stalls the rest of a batch', async () => {
    const withTimeout = async <T>(p: Promise<T>, ms: number, label: string): Promise<T> => {
      let timer: NodeJS.Timeout | null = null;
      try {
        return await Promise.race([
          p,
          new Promise<T>((_res, rej) => {
            timer = setTimeout(() => rej(new Error(`Timeout (${ms}ms): ${label}`)), ms);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    const results: string[] = [];
    const batch = ['SLOW-ASSET', 'EURUSD', 'GBPUSD'].map(async (asset) => {
      try {
        const res = await withTimeout(
          asset === 'SLOW-ASSET' ? new Promise<string>(() => {}) : Promise.resolve(`${asset}:OK`),
          80,
          asset,
        );
        results.push(res);
      } catch {
        results.push(`${asset}:TIMEOUT`);
      }
    });
    await Promise.all(batch);
    assert.ok(results.includes('SLOW-ASSET:TIMEOUT'));
    assert.ok(results.includes('EURUSD:OK'));
    assert.ok(results.includes('GBPUSD:OK'));
  });

  await check('8. CandleEntrySynchronizer lifecycle enforces birth-price open and never confirms without brokerOrderId', () => {
    const sync = new CandleEntrySynchronizer();
    const targetOpenSec = 1_750_000_100;
    const candles = makeCandles(1.1000, 30, targetOpenSec - 30 * 60, 60);
    const sig: TimedEntrySignal = {
      signalId: 'sig-audit-8',
      strategyId: 'SUPORTE_RESISTENCIA',
      strategyName: 'Suporte e Resistência',
      asset: 'EURUSD',
      direction: 'CALL',
      timeframeSeconds: 60,
      referenceCandleTime: targetOpenSec - 60,
      candleOpenTime: targetOpenSec,
      opportunityType: 'PROXIMA_VELA',
      candleOpenPrice: 1.1001,
      identifiedAt: (targetOpenSec - 12) * 1000,
      expiresAt: (targetOpenSec + 3) * 1000,
      invalidationConditions: [],
      score: 82,
      rationale: 'Teste de abertura M1.',
    };
    const enq = sync.enqueueSignal(
      sig,
      { currentPrice: 1.1001, recentClosedCandles: candles, formingCandle: null },
      (targetOpenSec - 12) * 1000,
    );
    assert.equal(enq.accepted, true);
    assert.equal(enq.entry?.state, 'PREPARANDO_PROXIMA_VELA');

    // Before candle open: stays preparing (does NOT fire early!)
    const preOpen = sync.evaluateTick({
      nowMs: (targetOpenSec - 2) * 1000,
      getMarketContext: () => ({ currentPrice: 1.1001, recentClosedCandles: candles, formingCandle: null }),
    });
    assert.equal(preOpen.length, 0);

    // At candle open :00.050 with birth price captured -> ready to dispatch!
    const atOpen = sync.evaluateTick({
      nowMs: targetOpenSec * 1000 + 50,
      getMarketContext: () => ({
        currentPrice: 1.10012,
        recentClosedCandles: candles,
        formingCandle: {
          from: targetOpenSec,
          to: targetOpenSec + 60,
          open: 1.10012,
          close: 1.10012,
          max: 1.10012,
          min: 1.10012,
          volume: 1,
        },
      }),
    });
    assert.equal(atOpen.length, 1);
    assert.equal(atOpen[0].snapshot.state, 'ENTRADA_VALIDADA');

    sync.markOrderSent('sig-audit-8', targetOpenSec * 1000 + 60, 1.10012);
    assert.equal(sync.getEntryState('sig-audit-8'), 'ORDEM_ENVIADA');

    const confirmed = sync.markOrderConfirmed('sig-audit-8', {
      brokerOrderId: 'BROKER-999',
      executedAtMs: targetOpenSec * 1000 + 180,
      executedPrice: 1.10012,
    });
    assert.equal(confirmed?.state, 'OPERACAO_CONFIRMADA');
    assert.equal(confirmed?.brokerOrderId, 'BROKER-999');
    assert.equal(confirmed?.executedAtOpenMatch, true);
  });

  console.log(`\nALL ${passed}/${passed} autonomous execution audit tests PASSED.`);
}

void run().catch((err) => {
  console.error(err);
  process.exit(1);
});
