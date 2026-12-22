import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Candle } from '../../shared/types.ts';
import {
  aggregateCandlesToTimeframe,
  evaluateSupportResistanceAnalysis,
} from './SupportResistanceEngine.ts';
import {
  clearUserEngineDataForTest,
  getSupportResistanceLearningStats,
  listSupportResistanceCooldownZoneKeys,
  recordSupportResistanceFourthTouchObservation,
  recordSupportResistanceTradeLink,
  updateSupportResistanceOutcomeByTradeId,
  upsertSupportResistanceZone,
} from '../db/database.ts';

function makeBar(from: number, open: number, max: number, min: number, close: number): Candle {
  return { from, to: from + 60, open, max, min, close, volume: 100 };
}

/**
 * Generates clean ranging bars visiting Support (~1.1000-1.1006) and Resistance (~1.1044-1.1050)
 * with explicit real departure waves between touches.
 */
function buildRangingWaves(cycles: number, baseFrom = 1_700_000_000, endAt: 'MID' | 'SUPPORT' | 'RESISTANCE' = 'MID'): Candle[] {
  const bars: Candle[] = [];
  let t = baseFrom;
  // Starting neutral base candles so we have >= 30 bars for 3-touch tests
  const lead = [
    [1.1025, 1.1028, 1.1022, 1.1026],
    [1.1026, 1.1029, 1.1023, 1.1024],
    [1.1024, 1.1027, 1.1021, 1.1025],
    [1.1025, 1.1028, 1.1022, 1.1027],
    [1.1027, 1.1030, 1.1024, 1.1025],
    [1.1025, 1.1028, 1.1022, 1.1026],
  ];
  for (const [o, h, l, c] of lead) {
    bars.push(makeBar(t, o, h, l, c));
    t += 60;
  }

  for (let i = 0; i < cycles; i++) {
    // Small variation per touch price to verify exact price equality is NOT required
    const rHigh = 1.1048 + (i % 2 === 0 ? 0.0001 : -0.0001);
    const sLow = 1.1001 + (i % 2 === 0 ? 0.0001 : -0.0001);

    const waveUpAndTouchR = [
      [1.1026, 1.1034, 1.1024, 1.1033],
      [1.1033, 1.1041, 1.1031, 1.1040],
      [1.1040, rHigh, 1.1039, 1.1042], // Resistance touch
    ];
    for (const [o, h, l, c] of waveUpAndTouchR) {
      bars.push(makeBar(t, o, h, l, c));
      t += 60;
    }

    if (endAt === 'RESISTANCE' && i === cycles - 1) {
      break;
    }

    const waveDownAndTouchS = [
      [1.1042, 1.1043, 1.1032, 1.1033],
      [1.1033, 1.1034, 1.1022, 1.1023],
      [1.1023, 1.1024, 1.1013, 1.1014],
      [1.1014, 1.1015, sLow, 1.1008], // Support touch
    ];
    for (const [o, h, l, c] of waveDownAndTouchS) {
      bars.push(makeBar(t, o, h, l, c));
      t += 60;
    }

    if (endAt === 'SUPPORT' && i === cycles - 1) {
      break;
    }

    const bounceBackMid = [
      [1.1008, 1.1018, 1.1007, 1.1017],
      [1.1017, 1.1027, 1.1016, 1.1026],
    ];
    for (const [o, h, l, c] of bounceBackMid) {
      bars.push(makeBar(t, o, h, l, c));
      t += 60;
    }
  }
  return bars;
}

/**
 * Generates a clear ascending trend (HH/HL).
 */
function buildUptrend(baseFrom = 1_700_000_000): Candle[] {
  const bars: Candle[] = [];
  let t = baseFrom;
  let price = 1.1000;
  for (let i = 0; i < 40; i++) {
    const isPullback = i % 6 === 3;
    const delta = isPullback ? -0.0005 : 0.0007;
    const open = price;
    const close = price + delta;
    const max = Math.max(open, close) + 0.0002;
    const min = Math.min(open, close) - 0.0002;
    bars.push(makeBar(t, open, max, min, close));
    price = close;
    t += 60;
  }
  return bars;
}

/**
 * Generates a clear descending trend (LH/LL).
 */
function buildDowntrend(baseFrom = 1_700_000_000): Candle[] {
  const bars: Candle[] = [];
  let t = baseFrom;
  let price = 1.1200;
  for (let i = 0; i < 40; i++) {
    const isPullback = i % 6 === 3;
    const delta = isPullback ? 0.0005 : -0.0007;
    const open = price;
    const close = price + delta;
    const max = Math.max(open, close) + 0.0002;
    const min = Math.min(open, close) - 0.0002;
    bars.push(makeBar(t, open, max, min, close));
    price = close;
    t += 60;
  }
  return bars;
}

let passed = 0;
let failed = 0;
function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    failed++;
  }
}

runTest('1. SupportResistanceEngine contains ZERO technical indicator calculations', () => {
  const src = fs.readFileSync(path.resolve('server/engine/SupportResistanceEngine.ts'), 'utf8');
  const codeOnly = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(
    codeOnly,
    /\b(calcEMA|calcSMA|calcRSI|calcMACD|calcADX|calcATR|calcBollinger|Bollinger|Stochastic|VWAP|CCI|ema9|ema21|ema50|ema100|ema200|sma20|rsi14|macd|adx14)\b/i,
  );
});

runTest('2. Market condition classifies LATERALIZADO, TENDENCIA_ALTA, and TENDENCIA_BAIXA and blocks trends', () => {
  const ranging = evaluateSupportResistanceAnalysis({
    candles: buildRangingWaves(4),
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
  }).snapshot;
  assert.equal(ranging.marketCondition, 'LATERALIZADO');
  assert.equal(ranging.protectionFilters.nonRangingMarketBlocked, false);

  const up = evaluateSupportResistanceAnalysis({
    candles: buildUptrend(),
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
  }).snapshot;
  assert.equal(up.marketCondition, 'TENDENCIA_ALTA');
  assert.equal(up.authorized, false);
  assert.equal(up.direction, 'HOLD');
  if (up.activeZone) {
    assert.equal(up.protectionFilters.nonRangingMarketBlocked, true);
  }

  const down = evaluateSupportResistanceAnalysis({
    candles: buildDowntrend(),
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
  }).snapshot;
  assert.equal(down.marketCondition, 'TENDENCIA_BAIXA');
  assert.equal(down.authorized, false);
  assert.equal(down.direction, 'HOLD');
  if (down.activeZone) {
    assert.equal(down.protectionFilters.nonRangingMarketBlocked, true);
  }
});

runTest('3. Adjacent candles touching same zone without real departure count as ONE single touch', () => {
  const padBars: Candle[] = [];
  let pt = 1_699_999_280;
  for (let i = 0; i < 12; i++) {
    padBars.push(makeBar(pt, 1.1025, 1.1028, 1.1022, 1.1025));
    pt += 60;
  }
  const bars = [...padBars, ...buildRangingWaves(2, 1_700_000_000, 'RESISTANCE')];
  let t = bars[bars.length - 1].from + 60;
  // Add 3 extra adjacent bars hovering right at the resistance without departing
  bars.push(makeBar(t, 1.1043, 1.1049, 1.1041, 1.1044)); t += 60;
  bars.push(makeBar(t, 1.1044, 1.1048, 1.1040, 1.1042)); t += 60;
  bars.push(makeBar(t, 1.1042, 1.1049, 1.1041, 1.1043));

  const m15 = aggregateCandlesToTimeframe(bars, 900);
  assert.ok(m15.length >= 1);

  const { snapshot } = evaluateSupportResistanceAnalysis({
    candles: bars,
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
  });

  const resistZone = snapshot.zones.find(
    (z) => z.zoneType === 'RESISTENCIA' && z.regionHigh >= 1.1046,
  );
  assert.ok(resistZone, 'Must identify resistance zone near 1.1048');
  assert.equal(
    resistZone!.distinctTouches,
    2,
    `Adjacent candles without departure must stay grouped as 2 distinct touches, got ${resistZone!.distinctTouches}`,
  );
  assert.equal(snapshot.authorized, false, 'Must NOT trigger 3rd touch from adjacent candles');
});

runTest('4. Valid 3rd touch in LATERALIZADO market triggers SUPPORT->CALL and RESISTANCE->PUT for PROXIMA_VELA', () => {
  const supBars = buildRangingWaves(3, 1_700_000_000, 'SUPPORT');
  // Pad earlier calm candles so total >= 35
  const padBars: Candle[] = [];
  let pt = 1_699_999_400;
  for (let i = 0; i < 10; i++) {
    padBars.push(makeBar(pt, 1.1025, 1.1028, 1.1022, 1.1025));
    pt += 60;
  }
  const supSnap = evaluateSupportResistanceAnalysis({
    candles: [...padBars, ...supBars],
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
  }).snapshot;

  assert.equal(supSnap.marketCondition, 'LATERALIZADO');
  assert.equal(supSnap.opportunityType, 'TERCEIRO_TOQUE');
  assert.equal(supSnap.entryMode, 'PROXIMA_VELA');
  assert.equal(supSnap.confirmation, 'CONFIRMADA');
  assert.equal(supSnap.zoneType, 'SUPORTE');
  assert.equal(supSnap.direction, 'CALL');
  assert.equal(supSnap.authorized, true);
  assert.ok(supSnap.complementaryCandleNote, 'Must record complementary OHLC candle note');
  assert.doesNotMatch(
    supSnap.complementaryCandleNote ?? '',
    /7 padrões|sete padrões/i,
    'Must not fabricate 7 video patterns',
  );

  const resBars = buildRangingWaves(3, 1_700_000_000, 'RESISTANCE');
  const resSnap = evaluateSupportResistanceAnalysis({
    candles: [...padBars, ...resBars],
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
  }).snapshot;

  assert.equal(resSnap.marketCondition, 'LATERALIZADO');
  assert.equal(resSnap.opportunityType, 'TERCEIRO_TOQUE');
  assert.equal(resSnap.entryMode, 'PROXIMA_VELA');
  assert.equal(resSnap.confirmation, 'CONFIRMADA');
  assert.equal(resSnap.zoneType, 'RESISTENCIA');
  assert.equal(resSnap.direction, 'PUT');
  assert.equal(resSnap.authorized, true);
});

runTest('5. 4th touch is BLOCKED and flags elevated breakout risk', () => {
  const padBars: Candle[] = [];
  let pt = 1_699_999_400;
  for (let i = 0; i < 10; i++) {
    padBars.push(makeBar(pt, 1.1025, 1.1028, 1.1022, 1.1025));
    pt += 60;
  }
  const bars = [...padBars, ...buildRangingWaves(4, 1_700_000_000, 'SUPPORT')];
  const { snapshot } = evaluateSupportResistanceAnalysis({
    candles: bars,
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
  });

  const supZone = snapshot.zones.find((z) => z.zoneType === 'SUPORTE');
  assert.ok(supZone && supZone.distinctTouches >= 4, 'Support zone must reach >= 4 distinct touches');
  assert.equal(snapshot.authorized, false);
  assert.equal(snapshot.direction, 'HOLD');
  assert.equal(snapshot.protectionFilters.fourthTouchBlocked, true);
});

runTest('6. Body breakout invalidates zone & expired 3rd touch is blocked', () => {
  const padBars: Candle[] = [];
  let pt = 1_699_999_400;
  for (let i = 0; i < 10; i++) {
    padBars.push(makeBar(pt, 1.1025, 1.1028, 1.1022, 1.1025));
    pt += 60;
  }

  // Confirmed body breakout below support
  const brokenBars = [...padBars, ...buildRangingWaves(3, 1_700_000_000, 'SUPPORT')];
  const bt = brokenBars[brokenBars.length - 1].from + 60;
  brokenBars.push(makeBar(bt, 1.1005, 1.1006, 1.0982, 1.0984));
  const brokenSnap = evaluateSupportResistanceAnalysis({
    candles: brokenBars,
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
  }).snapshot;
  assert.equal(brokenSnap.authorized, false);
  assert.equal(brokenSnap.direction, 'HOLD');

  // Expired 3rd touch (price left support 2 bars ago)
  const expiredBars = [...padBars, ...buildRangingWaves(3, 1_700_000_000, 'SUPPORT')];
  let et = expiredBars[expiredBars.length - 1].from + 60;
  expiredBars.push(makeBar(et, 1.1012, 1.1024, 1.1011, 1.1022)); et += 60;
  expiredBars.push(makeBar(et, 1.1022, 1.1030, 1.1020, 1.1028));
  const expiredSnap = evaluateSupportResistanceAnalysis({
    candles: expiredBars,
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
  }).snapshot;
  assert.equal(expiredSnap.authorized, false);
  assert.equal(expiredSnap.direction, 'HOLD');
});

runTest('7. Persistent SQLite learning tracks 3rd-touch trades and 4th-touch breakouts SEPARATELY', () => {
  const userKey = 'test_sr_user_3rd_4th';
  clearUserEngineDataForTest(userKey);
  try {
    const empty = getSupportResistanceLearningStats(userKey, 'EURUSD', 60);
    assert.equal(empty.winRatePercent, null);
    assert.equal(empty.thirdTouchStats.winRatePercent, null);
    assert.equal(empty.fourthTouchStats.breakoutRatePercent, null);

    const zoneKey = 'EURUSD:SUPORTE:1.100200';
    upsertSupportResistanceZone(userKey, {
      zoneKey,
      asset: 'EURUSD',
      timeframeSeconds: 60,
      timeframeSource: 'M15',
      zoneType: 'SUPORTE',
      regionLow: 1.1000,
      regionHigh: 1.1005,
      centerPrice: 1.10025,
      touches: 3,
      rejections: 2,
      breakouts: 0,
      pullbacks: 0,
      opportunityType: 'TERCEIRO_TOQUE',
      entryMode: 'PROXIMA_VELA',
      marketCondition: 'LATERALIZADO',
      touchDistancesBars: [9, 10],
      touchReactions: ['REJEICAO', 'REJEICAO', 'PENDENTE'],
    });

    recordSupportResistanceTradeLink(userKey, {
      tradeId: 'trd_sr_3rd_win',
      zoneKey,
      asset: 'EURUSD',
      timeframeSeconds: 60,
      zoneType: 'SUPORTE',
      timeframeSource: 'M15',
      opportunityType: 'TERCEIRO_TOQUE',
      entryMode: 'PROXIMA_VELA',
      direction: 'CALL',
      regionLow: 1.1000,
      regionHigh: 1.1005,
      touches: 3,
      rejections: 2,
      breakouts: 0,
      pullbacks: 0,
      candleTime: 1_700_000_600,
      marketCondition: 'LATERALIZADO',
      touchNumber: 3,
      touchDistancesBars: [9, 10],
      touchReactions: ['REJEICAO', 'REJEICAO', 'PENDENTE'],
      candleNote: 'Vela de baixa: corpo 40%, pavio inferior 55%',
    });
    updateSupportResistanceOutcomeByTradeId('trd_sr_3rd_win', 'WIN', 8.5);

    recordSupportResistanceFourthTouchObservation(userKey, {
      zoneKey,
      asset: 'EURUSD',
      timeframeSeconds: 60,
      zoneType: 'SUPORTE',
      timeframeSource: 'M15',
      regionLow: 1.1000,
      regionHigh: 1.1005,
      centerPrice: 1.10025,
      touches: 4,
      rejections: 3,
      breakouts: 1,
      pullbacks: 0,
      marketCondition: 'LATERALIZADO',
      brokeOut: true,
      touchDistancesBars: [9, 10, 9],
      touchReactions: ['REJEICAO', 'REJEICAO', 'REJEICAO', 'ROMPIMENTO'],
      candleTime: 1_700_001_200,
    });

    recordSupportResistanceFourthTouchObservation(userKey, {
      zoneKey,
      asset: 'EURUSD',
      timeframeSeconds: 60,
      zoneType: 'SUPORTE',
      timeframeSource: 'M15',
      regionLow: 1.1000,
      regionHigh: 1.1005,
      centerPrice: 1.10025,
      touches: 4,
      rejections: 3,
      breakouts: 0,
      pullbacks: 0,
      marketCondition: 'LATERALIZADO',
      brokeOut: false,
      touchDistancesBars: [9, 10, 11],
      touchReactions: ['REJEICAO', 'REJEICAO', 'REJEICAO', 'REJEICAO'],
      candleTime: 1_700_002_000,
    });

    const stats = getSupportResistanceLearningStats(userKey, 'EURUSD', 60);
    assert.equal(stats.thirdTouchStats.totalTrades, 1);
    assert.equal(stats.thirdTouchStats.wins, 1);
    assert.equal(stats.thirdTouchStats.winRatePercent, 100);
    assert.equal(stats.fourthTouchStats.totalObservations, 2);
    assert.equal(stats.fourthTouchStats.breakoutsConfirmed, 1);
    assert.equal(stats.fourthTouchStats.heldCount, 1);
    assert.equal(stats.fourthTouchStats.breakoutRatePercent, 50);

    const cooldownCheck = listSupportResistanceCooldownZoneKeys(userKey, 'EURUSD', 60);
    assert.equal(Array.isArray(cooldownCheck), true);
  } finally {
    clearUserEngineDataForTest(userKey);
  }
});

runTest('8. High-impact news flag blocks entries cleanly', () => {
  const padBars: Candle[] = [];
  let pt = 1_699_999_400;
  for (let i = 0; i < 10; i++) {
    padBars.push(makeBar(pt, 1.1025, 1.1028, 1.1022, 1.1025));
    pt += 60;
  }
  const { snapshot } = evaluateSupportResistanceAnalysis({
    candles: [...padBars, ...buildRangingWaves(3, 1_700_000_000, 'SUPPORT')],
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
    highImpactNewsActive: true,
  });
  assert.equal(snapshot.protectionFilters.highImpactNewsStatus, 'BLOQUEADO');
  assert.equal(snapshot.authorized, false);
  assert.equal(snapshot.direction, 'HOLD');
});

console.log(`\nCompleted: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
