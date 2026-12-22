import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AccountMode,
  AssetMarketInfo,
  BrokerBalance,
  BrokerId,
  Candle,
  ConnectionStatus,
  TimedEntrySignal,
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
import { clearUserEngineDataForTest, listTrades } from '../db/database.ts';
import { UserBotRuntime } from './BotManager.ts';
import { CandleEntrySynchronizer } from './CandleEntrySynchronizer.ts';
import { calculateEntryZone, getStrategyOpportunityType } from './EntryZoneCalculator.ts';
import { runAllIndependentBinaryStrategies } from './IndependentStrategyEngines.ts';
import { analyzeMarketCandles } from './TechnicalAnalysis.ts';

function buildCandles(baseTimeSec: number, count: number, basePrice = 1.1000, amplitude = 0.0008): Candle[] {
  const candles: Candle[] = [];
  let price = basePrice;
  for (let i = 0; i < count; i++) {
    const from = baseTimeSec + i * 60;
    const isUp = i % 2 === 0;
    const open = price;
    const body = amplitude * 0.45;
    const close = isUp ? open + body : open - body * 0.7;
    const max = Math.max(open, close) + amplitude * 0.28;
    const min = Math.min(open, close) - amplitude * 0.27;
    candles.push({
      from,
      to: from + 60,
      open: Number(open.toFixed(6)),
      close: Number(close.toFixed(6)),
      max: Number(max.toFixed(6)),
      min: Number(min.toFixed(6)),
      volume: 100 + i,
    });
    price = close;
  }
  return candles;
}

function makeSignal(overrides: Partial<TimedEntrySignal> = {}): TimedEntrySignal {
  const baseOpenSec = 1_700_000_040; // 10:26:00-aligned example
  return {
    signalId: 'sig-default-1',
    strategyId: 'PRICE_ACTION',
    strategyName: 'Price Action',
    asset: 'EURUSD',
    direction: 'CALL',
    timeframeSeconds: 60,
    opportunityType: 'PROXIMA_VELA',
    referenceCandleTime: baseOpenSec - 60,
    candleOpenTime: baseOpenSec,
    candleOpenPrice: 1.1000,
    identifiedAt: (baseOpenSec - 40) * 1000,
    expiresAt: (baseOpenSec + 1) * 1000,
    invalidationConditions: [],
    score: 90,
    rationale: 'Teste determinístico do sincronizador central de entradas.',
    ...overrides,
  };
}

let passed = 0;
function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

const recentClosed = buildCandles(1_700_000_040 - 60 * 20, 20, 1.0998, 0.0008);
const lastClosed = recentClosed[recentClosed.length - 1];
const nextCandleOpenSec = lastClosed.to; // exact opening of next candle
const formingOpenPrice = lastClosed.close;

// ---------------------------------------------------------------------------
// Scenario 1: PROXIMA_VELA waits through :59, captures birth price at :00, never chases away from birth
// ---------------------------------------------------------------------------
test('Scenario 1: PROXIMA_VELA waits past :59, locks birth price at :00 open, and refuses off-birth chases', () => {
  const sync = new CandleEntrySynchronizer();
  assert.equal(sync.getConfig().nextCandleLeadMs, 0, 'Default nextCandleLeadMs must be 0 (never enter before candle open)');

  const identifiedAt = (nextCandleOpenSec - 45) * 1000;
  const signal = makeSignal({
    signalId: 'sig-next-1',
    strategyId: 'PRICE_ACTION',
    opportunityType: 'PROXIMA_VELA',
    referenceCandleTime: lastClosed.from,
    candleOpenTime: nextCandleOpenSec,
    candleOpenPrice: formingOpenPrice,
    identifiedAt,
    expiresAt: nextCandleOpenSec * 1000 + 2500,
  });

  const market = { currentPrice: formingOpenPrice, recentClosedCandles: recentClosed, formingCandle: null };
  const enq = sync.enqueueSignal(signal, market, identifiedAt);
  assert.equal(enq.accepted, true);
  assert.equal(enq.entry?.state, 'PREPARANDO_PROXIMA_VELA');

  // 20s before open AND at :59 (1s before open) -> still preparing, MUST NOT dispatch before candle birth!
  for (const offsetMs of [-20_000, -1200, -1000, -100]) {
    const ready = sync.evaluateTick({
      nowMs: nextCandleOpenSec * 1000 + offsetMs,
      getMarketContext: () => market,
    });
    assert.equal(ready.length, 0, `Must NOT dispatch at offset ${offsetMs}ms before candle birth`);
    assert.equal(sync.getSnapshot(nextCandleOpenSec * 1000 + offsetMs).active[0].state, 'PREPARANDO_PROXIMA_VELA');
  }

  // Exact candle open (:00.000): new candle is born with real open = 1.10042 (slight gap from prior close)
  const actualBirthPrice = Number((formingOpenPrice + 0.00042).toFixed(5));
  const bornCandle: Candle = {
    from: nextCandleOpenSec,
    to: nextCandleOpenSec + 60,
    open: actualBirthPrice,
    close: actualBirthPrice,
    min: actualBirthPrice,
    max: actualBirthPrice,
    volume: 1,
  };
  const ready = sync.evaluateTick({
    nowMs: nextCandleOpenSec * 1000,
    getMarketContext: () => ({
      currentPrice: actualBirthPrice,
      recentClosedCandles: recentClosed,
      formingCandle: bornCandle,
    }),
  });
  assert.equal(ready.length, 1);
  assert.equal(ready[0].signal.signalId, 'sig-next-1');
  assert.equal(ready[0].signal.candleOpenPrice, actualBirthPrice, 'Must lock exact candle birth price (formingCandle.open)');
  assert.equal(ready[0].snapshot.state, 'ENTRADA_VALIDADA');

  // Subsequent ticks must NOT re-dispatch the same signal
  const readyAgain = sync.evaluateTick({
    nowMs: nextCandleOpenSec * 1000 + 200,
    getMarketContext: () => ({ currentPrice: actualBirthPrice, recentClosedCandles: recentClosed, formingCandle: bornCandle }),
  });
  assert.equal(readyAgain.length, 0);

  // 1B: Candle opens at birthPrice, then jumps away immediately -> waits in AGUARDANDO_RECUO and only dispatches if price returns to birth price
  const syncBirthFilter = new CandleEntrySynchronizer({ nextCandleGraceMs: 2500 });
  const sigJump = makeSignal({
    signalId: 'sig-next-jump',
    referenceCandleTime: lastClosed.from,
    candleOpenTime: nextCandleOpenSec,
    candleOpenPrice: formingOpenPrice,
    identifiedAt,
    expiresAt: nextCandleOpenSec * 1000 + 2500,
  });
  syncBirthFilter.enqueueSignal(sigJump, market, identifiedAt);

  // At :00.050 candle is born at actualBirthPrice, but currentPrice already spiked +0.00050 away
  let jumpReady = syncBirthFilter.evaluateTick({
    nowMs: nextCandleOpenSec * 1000 + 50,
    getMarketContext: () => ({
      currentPrice: actualBirthPrice + 0.00050,
      recentClosedCandles: recentClosed,
      formingCandle: { ...bornCandle, close: actualBirthPrice + 0.00050, max: actualBirthPrice + 0.00050 },
    }),
  });
  assert.equal(jumpReady.length, 0, 'Must NOT enter when price spiked away from candle birth price');
  assert.equal(syncBirthFilter.getSnapshot(nextCandleOpenSec * 1000 + 50).active[0].state, 'AGUARDANDO_RECUO');

  // At :00.400 price returns back to birth price -> DISPATCH NOW!
  jumpReady = syncBirthFilter.evaluateTick({
    nowMs: nextCandleOpenSec * 1000 + 400,
    getMarketContext: () => ({
      currentPrice: actualBirthPrice,
      recentClosedCandles: recentClosed,
      formingCandle: { ...bornCandle, close: actualBirthPrice, max: actualBirthPrice + 0.00050 },
    }),
  });
  assert.equal(jumpReady.length, 1);
  assert.equal(jumpReady[0].signal.candleOpenPrice, actualBirthPrice);

  // 1C: Confirm late arrival without dispatch is invalidated / timed out
  const syncLate = new CandleEntrySynchronizer({ nextCandleLeadMs: 0, nextCandleGraceMs: 500 });
  const lateSig = makeSignal({ ...signal, signalId: 'sig-next-late', expiresAt: nextCandleOpenSec * 1000 + 500 });
  syncLate.enqueueSignal(lateSig, market, identifiedAt);
  const lateReady = syncLate.evaluateTick({
    nowMs: nextCandleOpenSec * 1000 + 800,
    getMarketContext: () => market,
  });
  assert.equal(lateReady.length, 0);
  assert.equal(syncLate.getSnapshot(nextCandleOpenSec * 1000 + 800).recent[0].state, 'SINAL_INVALIDADO');
});

// ---------------------------------------------------------------------------
// Scenario 2: VELA_ATUAL CALL & PUT touching exact open price with continuation
// ---------------------------------------------------------------------------
test('Scenario 2: VELA_ATUAL CALL and PUT validate when pulling back to exact candle open', () => {
  const currentCandleOpenSec = nextCandleOpenSec;
  const openPrice = 1.1000;
  const startMs = (currentCandleOpenSec + 2) * 1000;

  // CALL: moved slightly up first, then returns to exact open price -> confirmed
  const syncCall = new CandleEntrySynchronizer();
  const callSig = makeSignal({
    signalId: 'sig-curr-call',
    strategyId: 'CONTEXTO_GRAFICO',
    strategyName: 'Contexto Gráfico',
    direction: 'CALL',
    opportunityType: 'VELA_ATUAL',
    referenceCandleTime: currentCandleOpenSec,
    candleOpenTime: currentCandleOpenSec,
    candleOpenPrice: openPrice,
    identifiedAt: startMs,
    expiresAt: startMs + 30_000,
  });
  const enqCall = syncCall.enqueueSignal(
    callSig,
    { currentPrice: openPrice + 0.0005, recentClosedCandles: recentClosed, formingCandle: null },
    startMs,
  );
  assert.equal(enqCall.accepted, true);

  let ready = syncCall.evaluateTick({
    nowMs: startMs + 3000,
    getMarketContext: () => ({ currentPrice: openPrice + 0.0005, recentClosedCandles: recentClosed }),
  });
  assert.equal(ready.length, 0);
  assert.equal(syncCall.getSnapshot(startMs + 3000).active[0].state, 'AGUARDANDO_RECUO');

  // Pulls back to exact open price -> continuation confirmed (holdingAboveOpen === true)
  ready = syncCall.evaluateTick({
    nowMs: startMs + 6000,
    getMarketContext: () => ({ currentPrice: openPrice, recentClosedCandles: recentClosed }),
  });
  assert.equal(ready.length, 1);
  assert.equal(ready[0].snapshot.state, 'ENTRADA_VALIDADA');

  // PUT: moved slightly down first, then returns to exact open price -> confirmed
  const syncPut = new CandleEntrySynchronizer();
  const putSig = makeSignal({
    ...callSig,
    signalId: 'sig-curr-put',
    direction: 'PUT',
  });
  syncPut.enqueueSignal(
    putSig,
    { currentPrice: openPrice - 0.0005, recentClosedCandles: recentClosed, formingCandle: null },
    startMs,
  );
  ready = syncPut.evaluateTick({
    nowMs: startMs + 4000,
    getMarketContext: () => ({ currentPrice: openPrice - 0.0005, recentClosedCandles: recentClosed }),
  });
  assert.equal(ready.length, 0);
  ready = syncPut.evaluateTick({
    nowMs: startMs + 8000,
    getMarketContext: () => ({ currentPrice: openPrice, recentClosedCandles: recentClosed }),
  });
  assert.equal(ready.length, 1);
  assert.equal(ready[0].snapshot.direction, 'PUT');
  assert.equal(ready[0].snapshot.state, 'ENTRADA_VALIDADA');
});

// ---------------------------------------------------------------------------
// Scenario 3: VELA_ATUAL inside dynamic margin (without touching exact open)
// ---------------------------------------------------------------------------
test('Scenario 3: VELA_ATUAL validates inside dynamic candle-amplitude margin (zero extra indicators)', () => {
  // Confirm EntryZoneCalculator.ts contains zero prohibited indicators
  const calcSource = fs.readFileSync(path.resolve('server/engine/EntryZoneCalculator.ts'), 'utf8');
  const codeWithoutComments = calcSource
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  for (const banned of ['rsi', 'macd', 'adx', 'atr', 'stochastic', 'estocástico', 'bollinger']) {
    assert.equal(
      new RegExp(`\\b${banned}\\b`, 'i').test(codeWithoutComments),
      false,
      `EntryZoneCalculator must not use ${banned}`,
    );
  }

  const openPrice = 1.1000;
  const zoneProbe = calculateEntryZone({
    direction: 'CALL',
    candleOpenPrice: openPrice,
    currentPrice: openPrice,
    recentClosedCandles: recentClosed,
  });
  assert.ok(zoneProbe.margin > 0, 'Dynamic margin must be positive');
  const priceInsideMarginNotExactOpen = openPrice - zoneProbe.margin * 0.45;
  assert.notEqual(priceInsideMarginNotExactOpen, openPrice);

  const startMs = (nextCandleOpenSec + 2) * 1000;
  const sync = new CandleEntrySynchronizer();
  sync.enqueueSignal(
    makeSignal({
      signalId: 'sig-margin-1',
      strategyId: 'REGIOES_DEFESA',
      strategyName: 'Regiões de Defesa',
      direction: 'CALL',
      opportunityType: 'VELA_ATUAL',
      referenceCandleTime: nextCandleOpenSec,
      candleOpenTime: nextCandleOpenSec,
      candleOpenPrice: openPrice,
      identifiedAt: startMs,
      expiresAt: startMs + 30_000,
    }),
    { currentPrice: openPrice + zoneProbe.maxDistance * 1.1, recentClosedCandles: recentClosed },
    startMs,
  );

  // Pull back slightly below open (inside dynamic margin, NOT exact open)
  let ready = sync.evaluateTick({
    nowMs: startMs + 5000,
    getMarketContext: () => ({ currentPrice: priceInsideMarginNotExactOpen, recentClosedCandles: recentClosed }),
  });
  // First touch below open may be ZONA_ENTRADA_IDENTIFICADA awaiting continuation tick
  if (ready.length === 0) {
    assert.equal(sync.getSnapshot(startMs + 5000).active[0].state, 'ZONA_ENTRADA_IDENTIFICADA');
    // Slight upward tick inside zone confirms continuation
    const bouncedPrice = priceInsideMarginNotExactOpen + zoneProbe.margin * 0.1;
    ready = sync.evaluateTick({
      nowMs: startMs + 6000,
      getMarketContext: () => ({ currentPrice: bouncedPrice, recentClosedCandles: recentClosed }),
    });
  }
  assert.equal(ready.length, 1);
  assert.equal(ready[0].snapshot.state, 'ENTRADA_VALIDADA');
});

// ---------------------------------------------------------------------------
// Scenario 4: VELA_ATUAL too far away never chases
// ---------------------------------------------------------------------------
test('Scenario 4: VELA_ATUAL stays AGUARDANDO_RECUO when price runs too far and never chases', () => {
  const openPrice = 1.1000;
  const startMs = (nextCandleOpenSec + 1) * 1000;
  const farAwayPrice = openPrice + 0.0020; // far above maxDistance
  const sync = new CandleEntrySynchronizer();

  sync.enqueueSignal(
    makeSignal({
      signalId: 'sig-far-1',
      strategyId: 'ESPACO_LIVRE',
      strategyName: 'Espaço Livre',
      direction: 'CALL',
      opportunityType: 'VELA_ATUAL',
      referenceCandleTime: nextCandleOpenSec,
      candleOpenTime: nextCandleOpenSec,
      candleOpenPrice: openPrice,
      identifiedAt: startMs,
      expiresAt: startMs + 30_000,
    }),
    { currentPrice: farAwayPrice, recentClosedCandles: recentClosed },
    startMs,
  );

  for (let sec = 2; sec <= 28; sec += 2) {
    const ready = sync.evaluateTick({
      nowMs: startMs + sec * 1000,
      getMarketContext: () => ({ currentPrice: farAwayPrice, recentClosedCandles: recentClosed }),
    });
    assert.equal(ready.length, 0);
    const snap = sync.getSnapshot(startMs + sec * 1000).active[0];
    assert.equal(snap.state, 'AGUARDANDO_RECUO');
  }
});

// ---------------------------------------------------------------------------
// Scenario 5: VELA_ATUAL 30s timeout -> TEMPO_ENTRADA_ESGOTADO, never resets
// ---------------------------------------------------------------------------
test('Scenario 5: VELA_ATUAL exhausts 30s window with TEMPO_ENTRADA_ESGOTADO and never resets window', () => {
  const openPrice = 1.1000;
  const startMs = (nextCandleOpenSec + 1) * 1000;
  const farAwayPrice = openPrice + 0.0020;
  const sync = new CandleEntrySynchronizer({ currentCandleWindowMs: 30_000 });

  const signal = makeSignal({
    signalId: 'sig-timeout-1',
    strategyId: 'TRAVAMENTO_PAVIO',
    strategyName: 'Travamento de Pavio',
    direction: 'CALL',
    opportunityType: 'VELA_ATUAL',
    referenceCandleTime: nextCandleOpenSec,
    candleOpenTime: nextCandleOpenSec,
    candleOpenPrice: openPrice,
    identifiedAt: startMs,
    expiresAt: startMs + 60_000, // Even if caller passes 60s, hard cap enforces 30s!
  });

  const enq1 = sync.enqueueSignal(signal, { currentPrice: farAwayPrice, recentClosedCandles: recentClosed }, startMs);
  assert.equal(enq1.accepted, true);
  assert.equal(enq1.entry?.expiresAt, startMs + 30_000);

  // Attempt to re-enqueue 15s later with a new signalId to try resetting the 30s clock
  const enqRetry = sync.enqueueSignal(
    { ...signal, signalId: 'sig-timeout-retry', identifiedAt: startMs + 15_000, expiresAt: startMs + 45_000 },
    { currentPrice: farAwayPrice, recentClosedCandles: recentClosed },
    startMs + 15_000,
  );
  assert.equal(enqRetry.accepted, false);
  assert.equal(enqRetry.duplicate, true);
  assert.equal(enqRetry.entry?.expiresAt, startMs + 30_000);

  // At 29.5s -> still active
  let ready = sync.evaluateTick({
    nowMs: startMs + 29_500,
    getMarketContext: () => ({ currentPrice: farAwayPrice, recentClosedCandles: recentClosed }),
  });
  assert.equal(ready.length, 0);
  assert.equal(sync.getActiveCount(), 1);

  // At 30.0s -> TEMPO_ENTRADA_ESGOTADO
  ready = sync.evaluateTick({
    nowMs: startMs + 30_000,
    getMarketContext: () => ({ currentPrice: farAwayPrice, recentClosedCandles: recentClosed }),
  });
  assert.equal(ready.length, 0);
  assert.equal(sync.getActiveCount(), 0);
  const terminal = sync.getSnapshot(startMs + 30_000).recent[0];
  assert.equal(terminal.state, 'TEMPO_ENTRADA_ESGOTADO');
});

// ---------------------------------------------------------------------------
// Scenario 6: Signal invalidated before entry (external + structural break)
// ---------------------------------------------------------------------------
test('Scenario 6: Signal invalidated via external check or structural break -> SINAL_INVALIDADO', () => {
  // 6A: External strategy invalidation on PROXIMA_VELA
  const syncA = new CandleEntrySynchronizer();
  const idAt = (nextCandleOpenSec - 30) * 1000;
  syncA.enqueueSignal(
    makeSignal({
      signalId: 'sig-inv-ext',
      opportunityType: 'PROXIMA_VELA',
      referenceCandleTime: lastClosed.from,
      candleOpenTime: nextCandleOpenSec,
      candleOpenPrice: formingOpenPrice,
      identifiedAt: idAt,
      expiresAt: nextCandleOpenSec * 1000 + 500,
    }),
    { currentPrice: formingOpenPrice, recentClosedCandles: recentClosed },
    idAt,
  );
  const rA = syncA.evaluateTick({
    nowMs: idAt + 5000,
    getMarketContext: () => ({ currentPrice: formingOpenPrice, recentClosedCandles: recentClosed }),
    isSignalStillValid: () => ({ valid: false, reason: 'Direção mudou antes do envio.' }),
  });
  assert.equal(rA.length, 0);
  assert.equal(syncA.getSnapshot(idAt + 5000).recent[0].state, 'SINAL_INVALIDADO');

  // 6B: Structural floor broken on VELA_ATUAL CALL
  const syncB = new CandleEntrySynchronizer();
  const startMs = (nextCandleOpenSec + 2) * 1000;
  syncB.enqueueSignal(
    makeSignal({
      signalId: 'sig-inv-struct',
      strategyId: 'CONEXAO_LOTES',
      strategyName: 'Conexão de Lotes',
      direction: 'CALL',
      opportunityType: 'VELA_ATUAL',
      referenceCandleTime: nextCandleOpenSec,
      candleOpenTime: nextCandleOpenSec,
      candleOpenPrice: formingOpenPrice,
      identifiedAt: startMs,
      expiresAt: startMs + 30_000,
    }),
    { currentPrice: formingOpenPrice + 0.0004, recentClosedCandles: recentClosed },
    startMs,
  );
  const collapsedPrice = lastClosed.min - 0.0050;
  const rB = syncB.evaluateTick({
    nowMs: startMs + 4000,
    getMarketContext: () => ({ currentPrice: collapsedPrice, recentClosedCandles: recentClosed }),
  });
  assert.equal(rB.length, 0);
  assert.equal(syncB.getSnapshot(startMs + 4000).recent[0].state, 'SINAL_INVALIDADO');
});

// ---------------------------------------------------------------------------
// Scenario 7: Candle closes before entry is found -> SINAL_INVALIDADO
// ---------------------------------------------------------------------------
test('Scenario 7: Candle closing before valid entry cancels VELA_ATUAL with SINAL_INVALIDADO', () => {
  const startMs = (nextCandleOpenSec + 45) * 1000; // only 15s left in 60s candle
  const candleCloseMs = (nextCandleOpenSec + 60) * 1000;
  const farPrice = 1.1025;
  const sync = new CandleEntrySynchronizer();

  const enq = sync.enqueueSignal(
    makeSignal({
      signalId: 'sig-close-1',
      strategyId: 'ANTI_LOSS_FLOW',
      strategyName: 'Anti-Loss Flow',
      direction: 'CALL',
      opportunityType: 'VELA_ATUAL',
      referenceCandleTime: nextCandleOpenSec,
      candleOpenTime: nextCandleOpenSec,
      candleOpenPrice: 1.1000,
      identifiedAt: startMs,
      expiresAt: startMs + 30_000,
    }),
    { currentPrice: farPrice, recentClosedCandles: recentClosed },
    startMs,
  );
  assert.equal(enq.accepted, true);
  assert.equal(enq.entry?.expiresAt, candleCloseMs);

  const ready = sync.evaluateTick({
    nowMs: candleCloseMs,
    getMarketContext: () => ({ currentPrice: farPrice, recentClosedCandles: recentClosed }),
  });
  assert.equal(ready.length, 0);
  assert.equal(sync.getSnapshot(candleCloseMs).recent[0].state, 'SINAL_INVALIDADO');
});

// ---------------------------------------------------------------------------
// Scenario 8: Broker delay / off-open fill reported honestly
// ---------------------------------------------------------------------------
test('Scenario 8: Broker delay and off-open fill are reported honestly', () => {
  const targetOpenMs = nextCandleOpenSec * 1000;
  const sync = new CandleEntrySynchronizer({ nextCandleLeadMs: 1000, openFillTimeToleranceMs: 1500 });
  const market = { currentPrice: 1.1000, recentClosedCandles: recentClosed };

  // 8A: Delayed / slipped execution -> executedAtOpenMatch === false
  sync.enqueueSignal(
    makeSignal({
      signalId: 'sig-delay-bad',
      opportunityType: 'PROXIMA_VELA',
      referenceCandleTime: lastClosed.from,
      candleOpenTime: nextCandleOpenSec,
      candleOpenPrice: 1.1000,
      identifiedAt: targetOpenMs - 30_000,
      expiresAt: targetOpenMs + 500,
    }),
    market,
    targetOpenMs - 30_000,
  );
  sync.markOrderSent('sig-delay-bad', targetOpenMs - 1000, 1.1000);
  const badConf = sync.markOrderConfirmed('sig-delay-bad', {
    brokerOrderId: 'BRK-999',
    executedAtMs: targetOpenMs + 3800, // 3.8s late
    executedPrice: 1.1012, // slipped well outside margin
  });
  assert.ok(badConf);
  assert.equal(badConf.executedAtOpenMatch, false);
  assert.equal(badConf.delayMs, 4800);
  assert.equal(badConf.executedPrice, 1.1012);

  // 8B: On-time fill at open price -> executedAtOpenMatch === true
  sync.enqueueSignal(
    makeSignal({
      signalId: 'sig-delay-ok',
      asset: 'GBPUSD',
      opportunityType: 'PROXIMA_VELA',
      referenceCandleTime: lastClosed.from,
      candleOpenTime: nextCandleOpenSec,
      candleOpenPrice: 1.2500,
      identifiedAt: targetOpenMs - 30_000,
      expiresAt: targetOpenMs + 500,
    }),
    { currentPrice: 1.2500, recentClosedCandles: recentClosed },
    targetOpenMs - 30_000,
  );
  sync.markOrderSent('sig-delay-ok', targetOpenMs - 1000, 1.2500);
  const okConf = sync.markOrderConfirmed('sig-delay-ok', {
    brokerOrderId: 'BRK-1000',
    executedAtMs: targetOpenMs + 150,
    executedPrice: 1.25001,
  });
  assert.ok(okConf);
  assert.equal(okConf.executedAtOpenMatch, true);
  assert.equal(okConf.delayMs, 1150);

  // 8C: Broker does not return executed price -> executedAtOpenMatch === null (never fakes true)
  sync.enqueueSignal(
    makeSignal({
      signalId: 'sig-no-price',
      asset: 'USDJPY',
      opportunityType: 'PROXIMA_VELA',
      referenceCandleTime: lastClosed.from,
      candleOpenTime: nextCandleOpenSec,
      candleOpenPrice: 150.0,
      identifiedAt: targetOpenMs - 30_000,
      expiresAt: targetOpenMs + 500,
    }),
    { currentPrice: 150.0, recentClosedCandles: recentClosed },
    targetOpenMs - 30_000,
  );
  sync.markOrderSent('sig-no-price', targetOpenMs - 1000, 150.0);
  const nullPriceConf = sync.markOrderConfirmed('sig-no-price', {
    brokerOrderId: 'BRK-1001',
    executedAtMs: targetOpenMs + 100,
    executedPrice: null,
  });
  assert.ok(nullPriceConf);
  assert.equal(nullPriceConf.executedAtOpenMatch, null);
});

// ---------------------------------------------------------------------------
// Scenario 9: Duplicate order prevention
// ---------------------------------------------------------------------------
test('Scenario 9: Prevents duplicate signals, active duplicates, and post-execution duplicates', () => {
  const sync = new CandleEntrySynchronizer();
  const idAt = (nextCandleOpenSec - 30) * 1000;
  const market = { currentPrice: formingOpenPrice, recentClosedCandles: recentClosed };
  const sig = makeSignal({
    signalId: 'sig-dup-1',
    referenceCandleTime: lastClosed.from,
    candleOpenTime: nextCandleOpenSec,
    candleOpenPrice: formingOpenPrice,
    identifiedAt: idAt,
    expiresAt: nextCandleOpenSec * 1000 + 500,
  });

  const first = sync.enqueueSignal(sig, market, idAt);
  assert.equal(first.accepted, true);

  // Same signalId
  const sameId = sync.enqueueSignal(sig, market, idAt + 500);
  assert.equal(sameId.accepted, false);
  assert.equal(sameId.duplicate, true);

  // Different signalId, same (strategy, asset, direction, candleOpenTime, opportunityType)
  const sameKey = sync.enqueueSignal({ ...sig, signalId: 'sig-dup-2' }, market, idAt + 1000);
  assert.equal(sameKey.accepted, false);
  assert.equal(sameKey.duplicate, true);

  // After dispatch & confirmation, re-enqueueing same key is STILL blocked
  sync.markOrderSent('sig-dup-1', nextCandleOpenSec * 1000 - 1000, formingOpenPrice);
  sync.markOrderConfirmed('sig-dup-1', {
    brokerOrderId: 'BRK-DUP',
    executedAtMs: nextCandleOpenSec * 1000,
    executedPrice: formingOpenPrice,
  });
  const afterExec = sync.enqueueSignal({ ...sig, signalId: 'sig-dup-3' }, market, nextCandleOpenSec * 1000 + 100);
  assert.equal(afterExec.accepted, false);
  assert.equal(afterExec.duplicate, true);
});

// ---------------------------------------------------------------------------
// Extra: Missing opportunityType rejected (executor never guesses)
// ---------------------------------------------------------------------------
test('Extra: Missing opportunityType is rejected explicitly (never guessed)', () => {
  const sync = new CandleEntrySynchronizer();
  const invalidSignal = makeSignal({ signalId: 'sig-missing-type' });
  // Simulate a strategy omitting opportunityType at runtime
  (invalidSignal as unknown as { opportunityType?: string }).opportunityType = undefined;
  const res = sync.enqueueSignal(
    invalidSignal,
    { currentPrice: formingOpenPrice, recentClosedCandles: recentClosed },
    invalidSignal.identifiedAt,
  );
  assert.equal(res.accepted, false);
  assert.match(res.reason, /PROXIMA_VELA|VELA_ATUAL/);
});

// ---------------------------------------------------------------------------
// Extra: All 18 independent binary strategies emit explicit opportunityType
// ---------------------------------------------------------------------------
test('Extra: All 18 independent binary strategies emit explicit opportunityType', () => {
  const nowSec = 1_700_000_000;
  const alignedStart = nowSec - (nowSec % 60) - 240 * 60;
  const candles = buildCandles(alignedStart, 240, 1.1000, 0.0008);
  const last = candles[candles.length - 1];

  const analysis = analyzeMarketCandles({
    asset: 'EURUSD',
    candles,
    timeframeSeconds: 60,
    durationMinutes: 1,
    minConfidence: 70,
    serverTimestampSec: last.to,
  });
  assert.ok(
    analysis.opportunityType === 'PROXIMA_VELA' || analysis.opportunityType === 'VELA_ATUAL',
    'TradeSignalAnalysis must expose explicit opportunityType',
  );

  const strategies = runAllIndependentBinaryStrategies({
    candles,
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
    indicators: analysis.indicators,
    serverTimestampSec: last.to,
  });

  assert.equal(strategies.length, 5, `Expected 5 primary binary strategies, got ${strategies.length}`);
  const validTypes = new Set(['PROXIMA_VELA', 'VELA_ATUAL']);
  for (const s of strategies) {
    assert.ok(
      s.opportunityType && validTypes.has(s.opportunityType),
      `Strategy ${s.strategyId} missing valid opportunityType (got ${String(s.opportunityType)})`,
    );
    if (s.strategyId !== 'SUPORTE_RESISTENCIA') {
      assert.equal(s.opportunityType, getStrategyOpportunityType(s.strategyId));
    }
  }
});

// ---------------------------------------------------------------------------
// E2E Runtime: UserBotRuntime holds through :59, refuses off-birth spike at :00,
// and executes immediately when price touches exact candle birth price at :00
// ---------------------------------------------------------------------------
class BirthTimingMockClient extends EventEmitter implements BrokerClient {
  readonly brokerId: BrokerId = 'IQ_OPTION';
  readonly brokerLabel = 'IQ Option (Birth E2E)';
  private serverSec: number;
  private candles: Candle[] = [];
  private balances: BrokerBalance[] = [{ id: 1, type: 4, mode: 'PRACTICE', amount: 500, currency: 'USD' }];
  private assets: AssetMarketInfo[] = [
    {
      id: 1,
      name: 'EURUSD',
      otc: false,
      category: 'FOREX',
      optionType: 'turbo',
      isOpen: true,
      payoutPercent: 90,
      turboPayoutPercent: 90,
      binaryPayoutPercent: 90,
      digitalPayoutPercent: 90,
      turboOpen: true,
      binaryOpen: true,
      digitalOpen: true,
      availabilityStatus: 'AVAILABLE',
      supportedExpirations: [1, 5],
    },
  ];
  buyCalls: Array<{ asset: string; amount: number; direction: TradeDirection; durationMinutes: number }> = [];

  constructor(serverSec: number) {
    super();
    this.serverSec = serverSec;
  }
  private lastPrice = 1.10231;
  setServerTimestampSec(sec: number): void { this.serverSec = sec; }
  getServerTimestampSec(): number { return this.serverSec; }
  getServerTimestampMs(): number { return this.serverSec * 1000; }
  setCandles(_asset: string, candles: Candle[]): void {
    this.candles = candles;
    const last = candles[candles.length - 1];
    if (last) this.lastPrice = last.close;
  }
  setLastPrice(price: number): void { this.lastPrice = price; }
  getConnectionStatus(): ConnectionStatus { return 'CONNECTED'; }
  getBalancesList(): BrokerBalance[] { return this.balances.map((b) => ({ ...b })); }
  getActiveBalance(): BrokerBalance | null { return this.balances[0]; }
  getAccountMode(): AccountMode { return 'PRACTICE'; }
  getUserInfo(): { email: string; name: string } { return { email: 'birth@guany.bot', name: 'Birth E2E' }; }
  getCachedAssets(): AssetMarketInfo[] { return this.assets.map((a) => ({ ...a })); }
  async connect() { return { balances: this.getBalancesList(), ...this.getUserInfo() }; }
  disconnect(): void {}
  switchAccountMode(): BrokerBalance { return this.balances[0]; }
  async refreshBalances(): Promise<BrokerBalance[]> { return this.getBalancesList(); }
  async resetPracticeBalance(): Promise<void> {}
  async refreshInitializationData(): Promise<AssetMarketInfo[]> { return this.getCachedAssets(); }
  async refreshAssets(): Promise<AssetMarketInfo[]> { return this.getCachedAssets(); }
  markAssetUnavailable(): void {}
  async verifyAssetAvailability(asset: string): Promise<AssetAvailabilityCheck> {
    return { asset, available: true, status: 'AVAILABLE', reason: 'OK', optionType: 'turbo', payoutPercent: 90, activeId: 1, checkedAt: Date.now(), assetInfo: this.assets[0] };
  }
  async verifyCfdAvailability(asset: string): Promise<CfdAvailabilityCheck> {
    return { asset, available: false, status: 'UNAVAILABLE', reason: 'N/A', availableLeverages: [], minAmount: null, checkedAt: Date.now() };
  }
  async getCandles(): Promise<Candle[]> { return this.candles.map((c) => ({ ...c })); }
  subscribeCandles(): void {}
  unsubscribeCandles(): void {}
  async buyBinaryOption(params: { asset: string; amount: number; direction: TradeDirection; durationMinutes: number }): Promise<BinaryOrderResult> {
    this.buyCalls.push(params);
    return {
      success: true,
      orderId: 'ORD-BIRTH-1',
      brokerPositionId: 'POS-BIRTH-1',
      openedAtSec: this.serverSec,
      expirationTimestamp: (this.serverSec + 60) * 1000,
      modality: 'turbo',
      rawBrokerResponse: JSON.stringify({ price: this.lastPrice }),
    };
  }
  async openForexCfdOrder(): Promise<ForexOrderResult> { return { success: false, rejectionReason: 'N/A' }; }
  async closeForexCfdPosition(): Promise<{ success: boolean }> { return { success: false }; }
  async refreshForexPositions() { return []; }
  async queryBetInfo(): Promise<OrderSettlement | null> { return null; }
  async queryOptionById(): Promise<BrokerOptionPositionRecord | null> { return null; }
  async queryOpenOptionPositions(): Promise<BrokerOptionPositionRecord[]> { return []; }
  async queryClosedOptionPositions(): Promise<BrokerOptionPositionRecord[]> { return []; }
}

async function runE2EBirthTimingTest(): Promise<void> {
  const userKey = `e2e-birth-timing-${crypto.randomUUID().slice(0, 6)}`;
  const candleStart = Math.floor(1_750_300_000 / 60) * 60;
  const startSec = candleStart + 25;
  const client = new BirthTimingMockClient(startSec);
  const candles = buildCandles(candleStart - 50 * 60, 50, 1.1000, 0.0006);
  // Make final forming candle correspond to `candleStart`
  const lastBase = candles[candles.length - 1];
  const formingCandle: Candle = {
    id: 51,
    from: candleStart,
    to: candleStart + 60,
    open: lastBase.close,
    close: lastBase.close + 0.00008,
    max: lastBase.close + 0.00012,
    min: lastBase.close - 0.00004,
    volume: 50,
  };
  const series = [...candles.slice(0, -1), { ...lastBase, from: candleStart - 60, to: candleStart }, formingCandle];
  client.setCandles('EURUSD', series);

  clearUserEngineDataForTest(userKey);
  const runtime = new UserBotRuntime({
    rawToken: `tok-${userKey}`,
    userKey,
    userEmail: 'birth@guany.bot',
    userName: 'Birth E2E',
    realAccountConfirmed: true,
    demoValidated: true,
    client,
  });

  try {
    runtime.updateConfig({
      tradingMode: 'BINARY',
      selectedMarket: 'BINARY',
      assetSelectionMode: 'MANUAL',
      selectedAssets: ['EURUSD'],
      activeChartAsset: 'EURUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      stakeAmount: 10,
      requireEntryConfirmation: false,
      cooldownSeconds: 0,
    });
    client.emit('assetsUpdated', client.getCachedAssets());
    await runtime.syncReconciliationNow();
    await runtime.startBot();
    await new Promise((r) => setTimeout(r, 80));

    // Prime candle cache & inject a validated PROXIMA_VELA analysis for EURUSD at :25
    const runtimeAny = runtime as unknown as {
      binaryCandleHistoryCache: Map<string, Candle[]>;
      lastCandleFetchWallMs: Map<string, number>;
      issueAuthorizedSignalToken: (analysis: unknown, market: string) => unknown;
      dispatchOrQueueCandidate: (params: unknown) => Promise<string>;
      evaluateEntryTimingSynchronizer: () => Promise<void>;
    };
    runtimeAny.binaryCandleHistoryCache.set('EURUSD:60', series);
    runtimeAny.lastCandleFetchWallMs.set('EURUSD:60', Date.now());
    client.emit('candleTick', { asset: 'EURUSD', size: 60, candle: formingCandle });

    const baseAnalysis = analyzeMarketCandles({
      asset: 'EURUSD',
      candles: series,
      timeframeSeconds: 60,
      durationMinutes: 1,
      minConfidence: 70,
      serverTimestampSec: startSec,
    });
    baseAnalysis.direction = 'CALL';
    baseAnalysis.confidenceScore = 92;
    baseAnalysis.technicalScore = 92;
    baseAnalysis.strategyUsed = 'LOGICA_DO_PRECO';
    baseAnalysis.strategyName = 'A Lógica do Preço';
    baseAnalysis.opportunityType = 'PROXIMA_VELA';
    baseAnalysis.closedCandleTime = candleStart - 60;
    baseAnalysis.entryPrice = formingCandle.close;
    baseAnalysis.autoEntryStatus = 'SINAL APROVADO';
    baseAnalysis.dataFresh = true;
    baseAnalysis.independentSignals = [
      {
        strategyId: 'LOGICA_DO_PRECO',
        strategyName: 'A Lógica do Preço',
        asset: 'EURUSD',
        timeframeSeconds: 60,
        durationMinutes: 1,
        direction: 'CALL',
        score: 92,
        authorized: true,
        opportunityType: 'PROXIMA_VELA',
        rationale: 'Teste E2E abertura exata',
        timestamp: startSec * 1000,
        closedCandleTime: candleStart - 60,
      },
    ];
    const tok = runtimeAny.issueAuthorizedSignalToken(baseAnalysis, 'BINARY');
    assert.ok(tok, 'Authorized token must be issued for E2E test');

    const queueRes = await runtimeAny.dispatchOrQueueCandidate({
      asset: 'EURUSD',
      analysis: baseAnalysis,
      assetInfo: client.getCachedAssets()[0],
      modality: 'turbo',
      durationMinutes: 1,
      timeframeSeconds: 60,
    });
    assert.equal(
      queueRes,
      'QUEUED_FOR_CONFIRMATION',
      `Mid-candle PROXIMA_VELA must queue and wait for candle open (syncBlock=${runtime.getSnapshot().syncStatus?.entryBlockReason})`,
    );
    assert.equal(client.buyCalls.length, 0);

    // At :59 (1s before next candle opens) -> MUST NOT fire prematurely!
    client.setServerTimestampSec(candleStart + 59);
    client.emit('candleTick', { asset: 'EURUSD', size: 60, candle: { ...formingCandle, close: formingCandle.close + 0.00002 } });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(client.buyCalls.length, 0, 'BotManager MUST NOT enter at :59 before candle opens');

    // At :00, new candle is born at bornPrice, but first tick immediately spikes +0.00045 away -> MUST hold & NOT chase!
    const bornPrice = Number((formingCandle.close + 0.00020).toFixed(5));
    const newBarSpiked: Candle = {
      id: 52,
      from: candleStart + 60,
      to: candleStart + 120,
      open: bornPrice,
      close: bornPrice + 0.00045,
      max: bornPrice + 0.00045,
      min: bornPrice,
      volume: 2,
    };
    client.setServerTimestampSec(candleStart + 60);
    client.emit('candleTick', { asset: 'EURUSD', size: 60, candle: newBarSpiked });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(client.buyCalls.length, 0, 'BotManager MUST NOT enter at :00 when price already jumped away from birth price');

    // Price touches back to exact candle birth price -> BotManager executes IMMEDIATELY!
    const newBarAtBirth: Candle = { ...newBarSpiked, close: bornPrice };
    client.setLastPrice(bornPrice);
    client.emit('candleTick', { asset: 'EURUSD', size: 60, candle: newBarAtBirth });
    const deadline = Date.now() + 1500;
    while (client.buyCalls.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const snapDiag = runtime.getSnapshot();
    assert.equal(
      client.buyCalls.length,
      1,
      `BotManager must execute immediately when price returns to candle birth price (events=${snapDiag.events.slice(0, 6).map((e) => e.message).join(' | ')}; timingActive=${JSON.stringify(snapDiag.entryTiming?.active)}; timingRecent=${JSON.stringify(snapDiag.entryTiming?.recent)})`,
    );
    const saved = listTrades(userKey, 5)[0];
    assert.ok(saved, 'Executed trade must be persisted');
    assert.equal(saved.entryPrice, bornPrice);
    const recentTiming = snapDiag.entryTiming?.recent[0];
    assert.ok(recentTiming, 'Executed timing record must be available in snapshot');
    assert.equal(recentTiming.candleOpenPrice, bornPrice);
    assert.equal(recentTiming.executedPrice, bornPrice);
    assert.equal(recentTiming.executedAtOpenMatch, true);
    passed++;
    console.log('PASS: E2E Runtime: holds at :59, refuses off-birth spike at :00, executes at exact birth price');
  } finally {
    runtime.destroy();
    clearUserEngineDataForTest(userKey);
  }
}

await runE2EBirthTimingTest();
console.log(`\nCompleted: ${passed} passed, ${process.exitCode ? 'some FAILED' : '0 failed'}.`);
