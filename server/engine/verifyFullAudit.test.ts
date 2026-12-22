import assert from 'node:assert/strict';
import type { AssetMarketInfo, Candle, IndependentStrategyAnalysis } from '../../shared/types.ts';
import { CentralMultiStrategyManager } from './CentralMultiStrategyManager.ts';
import { GuanyAiEngine } from './GuanyAiEngine.ts';
import {
  evaluateFreeSpaceStrategy,
  evaluateThirdCandleStrategy,
  runAllIndependentBinaryStrategies,
} from './IndependentStrategyEngines.ts';
import { getAiPersistedCandlesCount, upsertAiCombination } from '../db/aiDatabase.ts';
import { db } from '../db/database.ts';

function makeCandles(count: number, baseTime: number, startPrice = 1.1, step = 0.0002): Candle[] {
  const out: Candle[] = [];
  let price = startPrice;
  for (let i = 0; i < count; i += 1) {
    const from = baseTime + i * 60;
    const isUp = i % 3 !== 2;
    const open = price;
    const close = Number((open + (isUp ? step : -step * 0.7)).toFixed(6));
    const max = Number((Math.max(open, close) + step * 0.4).toFixed(6));
    const min = Number((Math.min(open, close) - step * 0.4).toFixed(6));
    out.push({ from, to: from + 60, open, close, max, min, volume: 100 + i });
    price = close;
  }
  return out;
}

const dummyIndicators = {
  ema9: 1.105,
  ema21: 1.102,
  rsi14: 58,
  macdLine: 0.0002,
  macdSignal: 0.0001,
  macdHistogram: 0.0001,
  bbUpper: 1.11,
  bbMiddle: 1.103,
  bbLower: 1.096,
  bbBandwidthPercent: 1.2,
  atr14: 0.0005,
  supportLevel: 1.098,
  resistanceLevel: 1.109,
  trend: 'ALTA' as const,
  structure: 'TOPOS E FUNDOS ASCENDENTES',
  volatilityState: 'IDEAL' as const,
};

function makeSignal(overrides: Partial<IndependentStrategyAnalysis>): IndependentStrategyAnalysis {
  return {
    strategyId: 'LOGICA_DO_PRECO',
    strategyName: 'A Lógica do Preço',
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
    direction: 'CALL',
    score: 90,
    authorized: true,
    rationale: 'Test signal',
    details: {},
    timestamp: Date.now(),
    closedCandleTime: 1700000400,
    ...overrides,
  };
}

function makeAsset(overrides: Partial<AssetMarketInfo> = {}): AssetMarketInfo {
  return {
    name: 'EURUSD',
    activeId: 1,
    isOpen: true,
    isOtc: false,
    payoutPercent: 85,
    turboPayoutPercent: 85,
    binaryPayoutPercent: 85,
    digitalPayoutPercent: 85,
    turboOpen: true,
    binaryOpen: true,
    digitalOpen: true,
    minBet: 1,
    maxBet: 1000,
    ...overrides,
  } as AssetMarketInfo;
}

function cleanupTestUser(userKey: string) {
  db.prepare('DELETE FROM ai_observations WHERE user_key = ?').run(userKey);
  db.prepare('DELETE FROM ai_scenarios WHERE user_key = ?').run(userKey);
  db.prepare('DELETE FROM ai_combinations WHERE user_key = ?').run(userKey);
  db.prepare('DELETE FROM ai_decisions WHERE user_key = ?').run(userKey);
  db.prepare('DELETE FROM ai_model_versions WHERE user_key = ?').run(userKey);
  db.prepare('DELETE FROM ai_trade_links WHERE user_key = ?').run(userKey);
  db.prepare('DELETE FROM ai_candles WHERE user_key = ?').run(userKey);
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS [${passed}]: ${name}`);
}

const TEST_USER = `audit_test_${Date.now()}`;
const baseRisk = {
  maxSimultaneousTrades: 3,
  minScore: 85,
  stopLossUsd: 20,
  takeProfitUsd: 50,
  minBalanceUsd: 1,
  minPayoutPercent: 75,
  currentBalanceUsd: 100,
  sessionProfitUsd: 0,
  openTradesCount: 0,
  openPositionsPerAsset: {},
};

try {
  // 1. All 5 primary strategies run cleanly + doji neutrality + low conviction free space guard
  test('5 primary strategies execute cleanly with doji/conviction guards', () => {
    const baseTime = 1700000400;
    const candles = makeCandles(50, baseTime);
    const all = runAllIndependentBinaryStrategies({
      candles,
      asset: 'EURUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      indicators: dummyIndicators,
      serverTimestampSec: candles[candles.length - 1].to,
    });
    assert.equal(all.length, 5, 'Expected 5 primary strategies');

    // Doji last candle -> TERCEIRA_VELA must return HOLD (never bias >= to CALL)
    const dojiCandles = [...candles];
    const last = dojiCandles[dojiCandles.length - 1];
    dojiCandles[dojiCandles.length - 1] = {
      ...last,
      open: 1.105,
      close: 1.105,
      max: 1.1055,
      min: 1.1045,
    };
    const tc = evaluateThirdCandleStrategy({
      candles: dojiCandles,
      asset: 'EURUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      indicators: dummyIndicators,
      serverTimestampSec: last.to,
    });
    assert.equal(tc.direction, 'HOLD', 'Doji candle must produce HOLD in TERCEIRA_VELA');
    assert.equal(tc.authorized, false);

    // Doji / low-body last candle -> ESPACO_LIVRE must not authorize
    const fs = evaluateFreeSpaceStrategy({
      candles: dojiCandles,
      asset: 'EURUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      indicators: dummyIndicators,
      serverTimestampSec: last.to,
    });
    assert.equal(fs.authorized, false, 'Low-conviction doji must not authorize ESPACO_LIVRE');
  });

  // 2. CentralMultiStrategyManager duplicate isolation across users & DEMO vs REAL
  test('CentralManager isolates duplicate keys across users and DEMO vs REAL', () => {
    const cm = new CentralMultiStrategyManager();
    const sig = makeSignal({ closedCandleTime: 1700001000 });
    const d1 = cm.evaluateSignalsForExecution({
      signals: [sig],
      riskConfig: baseRisk,
      assetInfo: makeAsset(),
      userKey: 'userA',
      accountMode: 'PRACTICE',
    });
    assert.equal(d1.action, 'EXECUTAR');

    // Same user + same mode + same candle -> blocked
    const dDup = cm.evaluateSignalsForExecution({
      signals: [sig],
      riskConfig: baseRisk,
      assetInfo: makeAsset(),
      userKey: 'userA',
      accountMode: 'PRACTICE',
    });
    assert.equal(dDup.action, 'BLOQUEAR_DUPLICADO');

    // Different user on same candle -> ALLOWED
    const dOtherUser = cm.evaluateSignalsForExecution({
      signals: [sig],
      riskConfig: baseRisk,
      assetInfo: makeAsset(),
      userKey: 'userB',
      accountMode: 'PRACTICE',
    });
    assert.equal(dOtherUser.action, 'EXECUTAR');

    // Same user, REAL mode on same candle -> ALLOWED
    const dReal = cm.evaluateSignalsForExecution({
      signals: [sig],
      riskConfig: baseRisk,
      assetInfo: makeAsset(),
      userKey: 'userA',
      accountMode: 'REAL',
    });
    assert.equal(dReal.action, 'EXECUTAR');
  });

  // 3. releaseExecutionKey allows retry after pre-order or broker rejection
  test('CentralManager releaseExecutionKey frees candle slot on rejection', () => {
    const cm = new CentralMultiStrategyManager();
    const sig = makeSignal({ closedCandleTime: 1700002000 });
    const d1 = cm.evaluateSignalsForExecution({
      signals: [sig],
      riskConfig: baseRisk,
      assetInfo: makeAsset(),
      userKey: 'userR',
      accountMode: 'PRACTICE',
    });
    assert.equal(d1.action, 'EXECUTAR');
    cm.releaseExecutionKey({
      userKey: 'userR',
      accountMode: 'PRACTICE',
      asset: 'EURUSD',
      closedCandleTime: 1700002000,
      durationMinutes: 1,
    });
    const dRetry = cm.evaluateSignalsForExecution({
      signals: [sig],
      riskConfig: baseRisk,
      assetInfo: makeAsset(),
      userKey: 'userR',
      accountMode: 'PRACTICE',
    });
    assert.equal(dRetry.action, 'EXECUTAR');
  });

  // 4. Risk limits + payout fallback + audit log completeness
  test('CentralManager logs all risk blocks and supports binary/digital payout fallback', () => {
    const cm = new CentralMultiStrategyManager();
    const sig = makeSignal({ closedCandleTime: 1700003000 });

    // Take profit block must appear in auditLog
    const dTp = cm.evaluateSignalsForExecution({
      signals: [sig],
      riskConfig: { ...baseRisk, sessionProfitUsd: 60 },
      assetInfo: makeAsset(),
      userKey: 'userAudit',
      accountMode: 'PRACTICE',
    });
    assert.equal(dTp.action, 'BLOQUEAR_RISCO');
    assert.ok(cm.getAuditLog(10, 'userAudit', 'PRACTICE').some((e) => e.executionDecision === 'BLOQUEAR_RISCO'));

    // Payout fallback from binaryPayoutPercent when payoutPercent & turboPayoutPercent are null/undefined
    const dFallback = cm.evaluateSignalsForExecution({
      signals: [sig],
      riskConfig: baseRisk,
      assetInfo: makeAsset({
        payoutPercent: undefined,
        turboPayoutPercent: undefined,
        binaryPayoutPercent: 88,
      }),
      userKey: 'userAudit',
      accountMode: 'PRACTICE',
    });
    assert.equal(dFallback.action, 'EXECUTAR');

    // Strategy stats isolation DEMO vs REAL
    cm.recordTradeSettlement({ strategyId: 'LOGICA_DO_PRECO', outcome: 'WIN', profit: 8.5, userKey: 'userAudit', accountMode: 'PRACTICE' });
    cm.recordTradeSettlement({ strategyId: 'LOGICA_DO_PRECO', outcome: 'LOSS', profit: -10, userKey: 'userAudit', accountMode: 'REAL' });
    const demoStats = cm.getIndividualStrategyMetrics('userAudit', 'PRACTICE');
    const realStats = cm.getIndividualStrategyMetrics('userAudit', 'REAL');
    assert.equal(demoStats[0].wins, 1);
    assert.equal(demoStats[0].losses, 0);
    assert.equal(realStats[0].wins, 0);
    assert.equal(realStats[0].losses, 1);
  });

  // 5. Environment isolation BACKTEST vs DEMO vs REAL + persistent ai_candles
  test('GuanyAiEngine strictly isolates BACKTEST, DEMO, and REAL statistics and persists candles', () => {
    const ai = new GuanyAiEngine();
    const candles = makeCandles(80, 1700010000);

    // Walk-forward historical training -> BACKTEST only
    const bt = ai.trainFromHistoricalCandles({
      userKey: TEST_USER,
      asset: 'EURUSD',
      marketCategory: 'MERCADO_ABERTO',
      timeframeSeconds: 60,
      durationMinutes: 1,
      candles,
    });
    assert.ok(bt.processedObservations > 20);

    // Live DEMO observation
    const demoObs = ai.observeAndLearn({
      userKey: TEST_USER,
      environment: 'DEMO',
      asset: 'EURUSD',
      marketCategory: 'MERCADO_ABERTO',
      timeframeSeconds: 60,
      durationMinutes: 1,
      candles: candles.slice(0, 45),
      potentialDirection: 'CALL',
      decision: 'AUTHORIZED',
    });
    assert.ok(demoObs);

    // REAL observation
    const realObs = ai.observeAndLearn({
      userKey: TEST_USER,
      environment: 'REAL',
      asset: 'EURUSD',
      marketCategory: 'MERCADO_ABERTO',
      timeframeSeconds: 60,
      durationMinutes: 1,
      candles: candles.slice(0, 45),
      potentialDirection: 'CALL',
      decision: 'HOLD',
    });
    assert.ok(realObs);

    const dashBacktest = ai.buildAiDashboardSnapshot(TEST_USER, 'BACKTEST');
    const dashDemo = ai.buildAiDashboardSnapshot(TEST_USER, 'DEMO');
    const dashReal = ai.buildAiDashboardSnapshot(TEST_USER, 'REAL');

    assert.equal(dashDemo.learning.totalObservations, 1, 'DEMO must only see 1 observation');
    assert.equal(dashReal.learning.totalObservations, 1, 'REAL must only see 1 observation');
    assert.ok(dashBacktest.learning.totalObservations > 20, 'BACKTEST must keep its own observations');
    assert.ok(getAiPersistedCandlesCount(TEST_USER) >= 40, 'Closed candles must persist in ai_candles');
  });

  // 6. Standalone multi-strategy combination opportunity + correlated-family guard
  test('GuanyAiEngine promotes validated cross-family combination while blocking correlated-only pairs', () => {
    const ai = new GuanyAiEngine();

    // Correlated same-family pair must be rejected
    const corrRes = ai.evaluateCombinationOpportunity({
      userKey: TEST_USER,
      accountMode: 'PRACTICE',
      environment: 'DEMO',
      asset: 'EURUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      agreeingSignals: [
        { strategyId: 'VELA_DE_COMANDO', direction: 'CALL', score: 82 },
        { strategyId: 'VELAS_DE_FORCA', direction: 'CALL', score: 81 },
      ],
      dataFresh: true,
    });
    assert.equal(corrRes.eligible, false);
    assert.match(corrRes.reason, /correlacionada/i);

    // Seed a validated cross-family combination in DEMO (MHI + PRICE_ACTION)
    upsertAiCombination(TEST_USER, {
      id: `cmb_test_${Date.now()}`,
      environment: 'DEMO',
      strategyKey: 'MHI+PRICE_ACTION',
      strategyIds: ['MHI', 'PRICE_ACTION'],
      strategyNames: ['MHI', 'Price Action'],
      direction: 'CALL',
      asset: 'EURUSD',
      timeframeSeconds: 60,
      occurrences: 25,
      executedTrades: 18,
      wins: 13,
      losses: 5,
      draws: 0,
      observedWins: 14,
      observedLosses: 6,
      winRatePercent: 72.2,
      baselineMaxIndividualWinRate: 60,
      synergyDelta: 12.2,
      correlationWarning: false,
      correlationNote: null,
      cumulativeProfit: 65,
      statisticalConfidence: 52.4,
      status: 'VALIDATED',
      lastSeenAt: Date.now(),
    });

    // Neither individual strategy crossed >85 alone (80 & 78), yet validated combo qualifies on its own!
    const comboRes = ai.evaluateCombinationOpportunity({
      userKey: TEST_USER,
      accountMode: 'PRACTICE',
      environment: 'DEMO',
      asset: 'EURUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      agreeingSignals: [
        { strategyId: 'MHI', direction: 'CALL', score: 80 },
        { strategyId: 'PRICE_ACTION', direction: 'CALL', score: 78 },
      ],
      dataFresh: true,
    });
    assert.equal(comboRes.eligible, true, `Expected validated combo to qualify: ${comboRes.reason}`);
    assert.ok(comboRes.computedScore > 85, `Expected combo score > 85, got ${comboRes.computedScore}`);
    assert.equal(comboRes.direction, 'CALL');

    // Same combo must NOT qualify in REAL because REAL has zero confirmed trades (strict environment isolation!)
    const comboReal = ai.evaluateCombinationOpportunity({
      userKey: TEST_USER,
      accountMode: 'REAL',
      environment: 'REAL',
      asset: 'EURUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      agreeingSignals: [
        { strategyId: 'MHI', direction: 'CALL', score: 80 },
        { strategyId: 'PRICE_ACTION', direction: 'CALL', score: 78 },
      ],
      dataFresh: true,
    });
    assert.equal(comboReal.eligible, false, 'DEMO validated combo must NOT leak into REAL');
  });

  // 7. Audit snapshot counts & extra errors/sync issues
  test('GuanyAiEngine audit snapshot exposes counts, rejection reasons, execution errors, and sync issues', () => {
    const ai = new GuanyAiEngine();
    const dash = ai.buildAiDashboardSnapshot(TEST_USER, 'ALL', {
      executionErrors: [{ timestamp: Date.now(), asset: 'EURUSD', message: 'Asset suspended', category: 'ASSET_UNAVAILABLE' }],
      syncIssues: [{ timestamp: Date.now(), asset: 'CORRETORA', status: 'RECOVERING', message: 'WebSocket reconnect' }],
    });
    assert.ok(dash.audit.authorizedCount >= 1);
    assert.equal(dash.audit.executionErrors.length, 1);
    assert.equal(dash.audit.syncIssues.length, 1);
    assert.ok(dash.audit.persistedCandlesCount >= 40);
    assert.ok(dash.environmentBreakdown.BACKTEST.observations > 20);
    assert.ok(dash.environmentBreakdown.DEMO.observations >= 1);
    assert.ok(dash.environmentBreakdown.REAL.observations >= 1);
  });

  console.log(`\nALL ${passed}/${passed} FULL AUDIT TESTS PASSED.`);
} finally {
  cleanupTestUser(TEST_USER);
}
