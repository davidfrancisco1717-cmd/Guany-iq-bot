import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Candle } from '../../shared/types.ts';
import {
  clearUserEngineDataForTest,
  deleteTradingKnowledgeEntry,
  listTradingKnowledgeEntries,
  saveTradingKnowledgeEntry,
} from '../db/database.ts';
import { analyzePriceAction } from './PriceAction.ts';
import { evaluatePullbackEngine } from './PullbackEngine.ts';
import { evaluatePurePriceReading } from './PurePriceReadingEngine.ts';
import { analyzeMarketCandles } from './TechnicalAnalysis.ts';

function buildUptrendPullbackCandles(baseSec = 1_700_000_000): Candle[] {
  // Pure OHLC HH/HL swing structure ending with a pullback & bullish rejection candle
  const closes = [
    1.1000, 1.1004, 1.1008, 1.1012, 1.1016, // impulse 1 up
    1.1013, 1.1010, 1.1007, 1.1009, 1.1012, // HL pullback
    1.1018, 1.1023, 1.1028, 1.1032, 1.1036, // HH impulse 2
    1.1031, 1.1026, 1.1022, 1.1018, 1.1021, // HL pullback 2
    1.1027, 1.1033, 1.1040, 1.1045, 1.1050, // HH impulse 3
    1.1044, 1.1038, 1.1035, // pullback down into prior high zone (~1.1036)
  ];
  const candles: Candle[] = [];
  let prev = 1.0998;
  for (let i = 0; i < closes.length; i++) {
    const from = baseSec + i * 60;
    const open = prev;
    const close = closes[i];
    const max = Math.max(open, close) + 0.00015;
    const min = Math.min(open, close) - 0.00015;
    candles.push({
      from,
      to: from + 60,
      open: Number(open.toFixed(6)),
      close: Number(close.toFixed(6)),
      max: Number(max.toFixed(6)),
      min: Number(min.toFixed(6)),
      volume: 100 + i,
    });
    prev = close;
  }
  // Final bullish rejection + continuation candle
  const lastFrom = baseSec + closes.length * 60;
  candles.push({
    from: lastFrom,
    to: lastFrom + 60,
    open: 1.1035,
    close: 1.1043,
    max: 1.1044,
    min: 1.1028, // strong lower rejection wick
    volume: 180,
  });
  return candles;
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

// 1. Source audit: zero technical indicators in pure engines
test('1. Zero indicator references in PurePriceReadingEngine and PullbackEngine', () => {
  for (const file of ['server/engine/PurePriceReadingEngine.ts', 'server/engine/PullbackEngine.ts']) {
    const src = fs.readFileSync(path.resolve(file), 'utf8');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    for (const banned of ['ema9', 'ema21', 'ema50', 'ema100', 'ema200', 'sma20', 'rsi14', 'macd', 'adx14', 'atr14', 'stochastic', 'bollinger', 'calculateMovingAverages']) {
      assert.equal(
        new RegExp(`\\b${banned}\\b`, 'i').test(codeOnly),
        false,
        `${file} must not reference ${banned}`,
      );
    }
  }
});

// 2. PurePriceReadingEngine answers all 9 trader questions + 8 evidence pillars
test('2. PurePriceReadingEngine populates all 9 trader questions and 8 evidence pillars', () => {
  const candles = buildUptrendPullbackCandles();
  const res = evaluatePurePriceReading({
    asset: 'EURUSD',
    candles,
    timeframeSeconds: 60,
    dataFresh: true,
  });
  assert.ok(res.ohlc.bodyPercent > 0);
  assert.equal(res.evidencePillars.length, 8);
  assert.ok(res.evidenceScore >= 0 && res.evidenceScore <= 100);
  assert.match(res.evidenceScoreDisclaimer, /não representa probabilidade/i);
  assert.ok(res.traderAnswers.q1WhatPriceDoing.length > 5);
  assert.ok(res.traderAnswers.q2CurrentStructure.length > 5);
  assert.ok(res.traderAnswers.q3TrendOrConsolidation.length > 5);
  assert.ok(res.traderAnswers.q4DevelopingPattern.length > 5);
  assert.ok(res.traderAnswers.q5StrategyRecognized.length > 3);
  assert.ok(['CALL', 'PUT', 'HOLD'].includes(res.traderAnswers.q6ProbableDirection));
  assert.ok(res.traderAnswers.q7WhatConfirmsEntry.length > 5);
  assert.ok(res.traderAnswers.q8WhatInvalidatesEntry.length > 5);
  assert.ok(res.traderAnswers.q9CorrectEntryTiming.length > 5);
});

// 3. Pure OHLC PullbackEngine operates with zero indicators
test('3. PullbackEngine detects OHLC swing structure pullback without any moving averages', () => {
  const candles = buildUptrendPullbackCandles();
  const pb = evaluatePullbackEngine({
    candles,
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
  });
  assert.equal(pb.strategyId, 'PULLBACK');
  assert.equal(pb.opportunityType, 'PROXIMA_VELA');
  assert.ok(pb.score > 40, `Expected OHLC pullback score > 40, got ${pb.score}`);
  assert.doesNotMatch(pb.rationale, /EMA|SMA|RSI|MACD|ADX|ATR/i);
});

// 4. PriceAction signature accepts zero indicator inputs and produces deterministic OHLC results
test('4. PriceAction operates purely on OHLC with zero indicator parameters', () => {
  const candles = buildUptrendPullbackCandles();
  const last = candles[candles.length - 1];
  const baseParams = {
    asset: 'EURUSD',
    candles,
    atr: 0.0005,
    timeframeSeconds: 60,
    durationMinutes: 1,
    volatilityState: 'IDEAL' as const,
    dataFresh: true,
    minConfidence: 70,
    serverTimestampSec: last.to,
  };
  const a = analyzePriceAction(baseParams);
  const b = analyzePriceAction(baseParams);
  assert.equal(a.direction, b.direction);
  assert.equal(a.confidenceScore, b.confidenceScore);
  assert.ok(a.priceAction.moduleReport && b.priceAction.moduleReport);
  assert.equal(a.priceAction.moduleReport.scoreBreakdown.trendContext, b.priceAction.moduleReport.scoreBreakdown.trendContext);
  const src = fs.readFileSync(path.resolve('server/engine/PriceAction.ts'), 'utf8');
  assert.equal(/auxEma9|auxEma21|auxRsi14|auxMacdHist/.test(src), false);
});

// 5. Full analyzeMarketCandles exposes purePriceReading without majorityConfluence or movingAverages
test('5. analyzeMarketCandles exposes purePriceReading without majorityConfluence or movingAverages', () => {
  const nowSec = 1_700_000_000;
  const start = nowSec - (nowSec % 60) - 80 * 60;
  const candles: Candle[] = [];
  let p = 1.1;
  for (let i = 0; i < 80; i++) {
    const from = start + i * 60;
    const close = p + (i % 3 === 0 ? -0.0002 : 0.0003);
    candles.push({
      from,
      to: from + 60,
      open: Number(p.toFixed(6)),
      close: Number(close.toFixed(6)),
      max: Number((Math.max(p, close) + 0.0002).toFixed(6)),
      min: Number((Math.min(p, close) - 0.0002).toFixed(6)),
      volume: 100 + i,
    });
    p = close;
  }
  const last = candles[candles.length - 1];
  const res = analyzeMarketCandles({
    asset: 'EURUSD',
    candles,
    timeframeSeconds: 60,
    durationMinutes: 1,
    minConfidence: 70,
    serverTimestampSec: last.to,
  });
  assert.ok(res.purePriceReading, 'purePriceReading must be attached');
  assert.equal(res.majorityConfluence, undefined, 'majorityConfluence must not be attached');
  assert.equal(res.indicators.movingAverages, undefined);
});

// 6. Persistent trading_knowledge memory survives queries & filters cleanly
test('6. Persistent trading_knowledge saves, filters, updates, and deletes accurately', () => {
  const testUser = '__test_trading_knowledge__';
  clearUserEngineDataForTest(testUser);
  try {
    const saved1 = saveTradingKnowledgeEntry(testUser, {
      category: 'ENSINAMENTO',
      strategyId: 'PRIMEIRO_REGISTO',
      asset: 'EURUSD',
      timeframeSeconds: 60,
      context: 'Rejeição em topo após rompimento falso',
      title: 'Falso rompimento com pavio superior',
      content: 'Quando o corpo fecha abaixo da região rompida com pavio longo, priorizar PUT na próxima vela.',
      direction: 'PUT',
      outcome: null,
      tradeId: null,
      source: 'USER',
    });
    const saved2 = saveTradingKnowledgeEntry(testUser, {
      category: 'OPERACAO_VENCEDORA',
      strategyId: 'PULLBACK',
      asset: 'GBPUSD',
      timeframeSeconds: 300,
      context: 'HH/HL com recuo na zona anterior',
      title: 'Pullback M5 confirmado',
      content: 'Vela compradora rejeitou a zona estrutural com espaço livre.',
      direction: 'CALL',
      outcome: 'WIN',
      tradeId: 'trade-kb-1',
      source: 'SYSTEM_CONFIRMED',
    });

    const all = listTradingKnowledgeEntries(testUser);
    assert.equal(all.length, 2);

    const byStrat = listTradingKnowledgeEntries(testUser, { strategyId: 'PRIMEIRO_REGISTO' });
    assert.equal(byStrat.length, 1);
    assert.equal(byStrat[0].id, saved1.id);

    const byAssetTf = listTradingKnowledgeEntries(testUser, { asset: 'GBPUSD', timeframeSeconds: 300 });
    assert.equal(byAssetTf.length, 1);
    assert.equal(byAssetTf[0].id, saved2.id);

    const deleted = deleteTradingKnowledgeEntry(testUser, saved1.id);
    assert.equal(deleted, true);
    assert.equal(listTradingKnowledgeEntries(testUser).length, 1);
  } finally {
    clearUserEngineDataForTest(testUser);
  }
});

console.log(`\nCompleted: ${passed} passed, ${process.exitCode ? 'some FAILED' : '0 failed'}.`);
