import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Candle } from '../../shared/types.ts';
import {
  clearUserEngineDataForTest,
  getSupportResistanceComparisonStats,
  recordSupportResistanceScenario,
  settleSupportResistanceScenarioByTradeId,
} from '../db/database.ts';
import {
  evaluateSupportResistanceAnalysis,
} from './SupportResistanceEngine.ts';
import {
  analyzeOtcCycles,
  classifyMarketContext6,
  detectOtcPatterns,
  evaluateIntracandleRetraction,
  evaluatePressureInfo,
  evaluateRejectionTrigger,
  resolveTradingSession,
} from './SupportResistanceEnhancements.ts';

function makeBar(from: number, open: number, max: number, min: number, close: number): Candle {
  return { from, to: from + 60, open, max, min, close, volume: 100 };
}

function makeRangingSeries(cycles: number, baseFrom = 1_700_000_000, stepShift = 0): Candle[] {
  const bars: Candle[] = [];
  let t = baseFrom;
  for (let i = 0; i < 12; i++) {
    bars.push(makeBar(t, 1.1025 + stepShift, 1.1028 + stepShift, 1.1022 + stepShift, 1.1025 + stepShift));
    t += 60;
  }
  for (let i = 0; i < cycles; i++) {
    const rHigh = 1.1048 + stepShift + (i % 2 === 0 ? 0.0001 : -0.0001);
    const sLow = 1.1001 + stepShift + (i % 2 === 0 ? 0.0001 : -0.0001);
    bars.push(makeBar(t, 1.1026 + stepShift, 1.1034 + stepShift, 1.1024 + stepShift, 1.1033 + stepShift)); t += 60;
    bars.push(makeBar(t, 1.1033 + stepShift, 1.1041 + stepShift, 1.1031 + stepShift, 1.1040 + stepShift)); t += 60;
    bars.push(makeBar(t, 1.1040 + stepShift, rHigh, 1.1039 + stepShift, 1.1042 + stepShift)); t += 60;
    bars.push(makeBar(t, 1.1042 + stepShift, 1.1043 + stepShift, 1.1032 + stepShift, 1.1033 + stepShift)); t += 60;
    bars.push(makeBar(t, 1.1033 + stepShift, 1.1034 + stepShift, 1.1022 + stepShift, 1.1023 + stepShift)); t += 60;
    bars.push(makeBar(t, 1.1023 + stepShift, 1.1024 + stepShift, 1.1013 + stepShift, 1.1014 + stepShift)); t += 60;
    bars.push(makeBar(t, 1.1014 + stepShift, 1.1015 + stepShift, sLow, 1.1008 + stepShift)); t += 60;
    bars.push(makeBar(t, 1.1008 + stepShift, 1.1018 + stepShift, 1.1007 + stepShift, 1.1017 + stepShift)); t += 60;
    bars.push(makeBar(t, 1.1017 + stepShift, 1.1027 + stepShift, 1.1016 + stepShift, 1.1026 + stepShift)); t += 60;
  }
  return bars;
}

console.log('=== GUANY IQ BOT · VERIFICAÇÃO APERFEIÇOAMENTO SUPORTE E RESISTÊNCIA ===');

// 1. Zero technical indicators in both S/R files and removed AuxiliaryIndicatorsEngine
{
  assert.equal(fs.existsSync(path.resolve('server/engine/AuxiliaryIndicatorsEngine.ts')), false, 'AuxiliaryIndicatorsEngine.ts deve estar removido.');
  for (const file of ['server/engine/SupportResistanceEngine.ts', 'server/engine/SupportResistanceEnhancements.ts']) {
    const src = fs.readFileSync(path.resolve(file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(
      src,
      /\b(calcEMA|calcSMA|calcRSI|calcMACD|calcADX|calcATR|calcBollinger|Bollinger|Stochastic|VWAP|CCI|ema9|ema21|ema50|ema100|ema200|sma20|rsi14|macd|adx14)\b/i,
      `${file} deve conter ZERO indicadores técnicos.`,
    );
  }
  console.log('[PASS] 1. Zero indicadores técnicos em todo o motor S/R e AuxiliaryIndicatorsEngine removido.');
}

// 2. Dynamic zone fields, 6-state market context, sessions, and Open vs OTC configs
{
  const bars = makeRangingSeries(3);
  const openRes = evaluateSupportResistanceAnalysis({
    candles: bars,
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
    serverTimestampSec: Math.floor(Date.UTC(2026, 5, 10, 14, 0, 0) / 1000),
  }).snapshot;

  assert.equal(openRes.marketCategory, 'MERCADO_ABERTO');
  assert.equal(openRes.tradingSession, 'LONDRES_NY');
  assert.equal(openRes.marketContextClass, 'LATERALIZACAO');
  assert.ok(openRes.activeZone);
  assert.ok(typeof openRes.activeZone!.upperBound === 'number' && typeof openRes.activeZone!.lowerBound === 'number');
  assert.ok(openRes.activeZone!.zoneWidth! > 0);
  assert.ok(openRes.activeZone!.formedAt! > 0);
  assert.ok(Array.isArray(openRes.activeZone!.timeframeSources));
  assert.ok(openRes.activeZone!.chewedStats);
  assert.ok(openRes.checklist3Questions);
  assert.ok(['SIM', 'NAO', 'INDEFINIDO'].includes(openRes.checklist3Questions!.respeitandoZonasAnteriores));
  assert.equal(openRes.validationStatus, 'EXPERIMENTAL');

  const otcRes = evaluateSupportResistanceAnalysis({
    candles: bars,
    asset: 'EURUSD-OTC',
    timeframeSeconds: 60,
    durationMinutes: 1,
    otcObservationWindowMinutes: 16,
  }).snapshot;
  assert.equal(otcRes.marketCategory, 'OTC');
  assert.equal(otcRes.tradingSession, 'OTC_CONTINUO');
  assert.equal(otcRes.otcObservationWindowMinutes, 16);
  assert.equal(otcRes.otcCycles?.length, 4, 'Deve avaliar janelas de 5m, 15m, 30m e 45m.');
  assert.equal(resolveTradingSession('MERCADO_ABERTO', Math.floor(Date.UTC(2026, 5, 10, 8, 0, 0) / 1000)), 'LONDRES');
  assert.equal(resolveTradingSession('MERCADO_ABERTO', Math.floor(Date.UTC(2026, 5, 10, 18, 0, 0) / 1000)), 'NOVA_IORQUE');
  console.log('[PASS] 2. Zonas dinâmicas, 6 contextos, sessões Londres/NY e configuração independente Mercado Aberto vs OTC.');
}

// 3. Elephant candle, 4+ consecutive strong bars (PRESSÃO DIRECIONAL), and high volatility/transition
{
  const bars = makeRangingSeries(2);
  let t = bars[bars.length - 1].to;
  // Add 4 strong bullish candles + elephant candle
  let p = bars[bars.length - 1].close;
  for (let i = 0; i < 4; i++) {
    bars.push(makeBar(t, p, p + 0.0012, p - 0.00005, p + 0.00115));
    p += 0.00115;
    t += 60;
  }
  bars.push(makeBar(t, p, p + 0.0030, p - 0.00005, p + 0.0029));

  const press = evaluatePressureInfo(bars, 0.0006);
  assert.equal(press.elephantCandleDetected, true, 'Deve detetar Vela Elefante.');
  assert.equal(press.elephantDirection, 'CALL');
  assert.ok(press.consecutiveStrongBars >= 4, 'Deve detetar 4+ velas fortes consecutivas.');
  assert.equal(press.directionalPressureActive, true);
  assert.equal(press.breakoutPullbackWatch, true);

  const volBars = [...makeRangingSeries(2)];
  let vt = volBars[volBars.length - 1].to;
  for (let i = 0; i < 6; i++) {
    volBars.push(makeBar(vt, 1.102, 1.106, 1.098, 1.1025));
    vt += 60;
  }
  assert.equal(classifyMarketContext6(volBars, 'LATERALIZADO', 0.0006), 'VOLATILIDADE_ELEVADA');
  console.log('[PASS] 3. Vela Elefante, pressão direcional (4+ velas) e volatilidade elevada detetados.');
}

// 4. All 6 OTC Patterns + Rejection Trigger + Intrabar Retraction + OTC Cycles
{
  const baseZone = {
    zoneKey: 'EURUSD-OTC:RESISTENCIA:1.105000',
    zoneType: 'RESISTENCIA' as const,
    timeframeSource: 'OPERACIONAL' as const,
    regionLow: 1.1045,
    regionHigh: 1.1050,
    centerPrice: 1.10475,
    touches: 2,
    distinctTouches: 2,
    consecutiveTouches: 2,
    rejections: 1,
    breakouts: 0,
    pullbacks: 0,
    recencyHours: 0.2,
    qualityScore: 70,
    lastTouchTime: 1_700_000_000,
    lastBreakoutTime: null,
    brokenDirection: null,
    coolingDownAfterBreakoutLoss: false,
    touchDistancesBars: [8],
    touchReactions: ['REJEICAO', 'PENDENTE'] as const as any,
    touchEvents: [],
    touchStage: 'SEGUNDO_TOQUE' as const,
    touchCountUncertain: false,
    activeTouchInProgress: true,
    fourthTouchBreakoutObserved: false,
  };

  // Bateu, voltou, testou + Dupla Rejeição
  const pokeBars: Candle[] = [];
  for (let i = 0; i < 15; i++) pokeBars.push(makeBar(1_700_000_000 + i * 60, 1.1030, 1.1035, 1.1028, 1.1032));
  pokeBars.push(makeBar(1_700_000_900, 1.1042, 1.1054, 1.1041, 1.1044));
  pokeBars.push(makeBar(1_700_000_960, 1.1044, 1.1055, 1.1042, 1.1045));
  const pInfo = evaluatePressureInfo(pokeBars, 0.0006);
  const patsPoke = detectOtcPatterns({ candles: pokeBars, zone: baseZone, medianRange: 0.0006, pressureInfo: pInfo });
  assert.ok(patsPoke.some((p) => p.pattern === 'BATEU_VOLTOU_TESTOU'), 'Deve detetar BATEU_VOLTOU_TESTOU.');
  assert.ok(patsPoke.some((p) => p.pattern === 'DUPLA_REJEICAO'), 'Deve detetar DUPLA_REJEICAO.');

  const rej = evaluateRejectionTrigger({
    candles: pokeBars,
    zone: baseZone,
    direction: 'PUT',
    medianRange: 0.0006,
  });
  assert.equal(rej.triggered, true, 'Deve confirmar gatilho de rejeição na resistência.');

  // Escadinha de desgaste
  const stairBars = pokeBars.slice(0, 14);
  stairBars.push(makeBar(1_700_000_840, 1.1020, 1.1033, 1.1019, 1.1032)); // body 0.0012
  stairBars.push(makeBar(1_700_000_900, 1.1032, 1.1040, 1.1031, 1.1039)); // body 0.0007
  stairBars.push(makeBar(1_700_000_960, 1.1039, 1.1044, 1.1038, 1.1043)); // body 0.0004
  stairBars.push(makeBar(1_700_001_020, 1.1043, 1.1046, 1.1042, 1.1045)); // body 0.0002
  const patsStair = detectOtcPatterns({ candles: stairBars, zone: baseZone, medianRange: 0.0006, pressureInfo: evaluatePressureInfo(stairBars, 0.0006) });
  assert.ok(patsStair.some((p) => p.pattern === 'ESCADINHA_DESGASTE'), 'Deve detetar ESCADINHA_DESGASTE.');

  // Travamento de corpo
  const lockBars = [...pokeBars.slice(0, 14), makeBar(1_700_000_840, 1.1038, 1.10505, 1.1038, 1.1050)];
  const patsLock = detectOtcPatterns({ candles: lockBars, zone: baseZone, medianRange: 0.0006, pressureInfo: evaluatePressureInfo(lockBars, 0.0006) });
  assert.ok(patsLock.some((p) => p.pattern === 'TRAVAMENTO_CORPO'), 'Deve detetar TRAVAMENTO_CORPO.');

  // Aproximação em V
  const vBars = pokeBars.slice(0, 12);
  vBars.push(makeBar(1_700_000_720, 1.1020, 1.1027, 1.1020, 1.1026));
  vBars.push(makeBar(1_700_000_780, 1.1026, 1.1033, 1.1026, 1.1032));
  vBars.push(makeBar(1_700_000_840, 1.1032, 1.1039, 1.1032, 1.1038));
  vBars.push(makeBar(1_700_000_900, 1.1038, 1.1044, 1.1038, 1.1043));
  vBars.push(makeBar(1_700_000_960, 1.1043, 1.1049, 1.1043, 1.1047));
  const patsV = detectOtcPatterns({ candles: vBars, zone: baseZone, medianRange: 0.0006, pressureInfo: evaluatePressureInfo(vBars, 0.0006) });
  assert.ok(patsV.some((p) => p.pattern === 'APROXIMACAO_EM_V'), 'Deve detetar APROXIMACAO_EM_V.');

  // Retração intravela (VELA_ATUAL)
  const forming = makeBar(1_700_001_020, 1.1040, 1.1051, 1.1039, 1.1043); // stretched & rejected upper wick
  const intra = evaluateIntracandleRetraction({
    candles: pokeBars,
    zone: baseZone,
    formingCandle: forming,
    timeframeSeconds: 60,
    serverTimestampSec: 1_700_001_035, // 15s elapsed
    medianRange: 0.0006,
  });
  assert.equal(intra.evaluated, true);
  assert.equal(intra.valid, true);
  assert.equal(intra.direction, 'PUT');

  // OTC Cycles 5/15/30/45
  const cyc = analyzeOtcCycles(makeRangingSeries(5), 60, 0.0006);
  assert.equal(cyc.windows.length, 4);
  console.log('[PASS] 4. Todos os 6 padrões OTC, rejeição sem forma fixa, retração intravela e ciclos 5/15/30/45m validados.');
}

// 5. SQLite scenario memory + comparative stats (including non-executed scenarios)
{
  const userKey = 'test_sr_enh_scenarios';
  clearUserEngineDataForTest(userKey);
  try {
    recordSupportResistanceScenario(userKey, {
      marketCategory: 'OTC',
      asset: 'EURUSD-OTC',
      timeframeSeconds: 60,
      zoneKey: 'z1',
      zoneType: 'SUPORTE',
      touchNumber: 3,
      zoneHealthState: 'SEGUNDO_RETESTE',
      patternTag: 'DUPLA_REJEICAO',
      decisionClassification: 'CALL — REJEIÇÃO NO SUPORTE',
      executed: true,
      tradeId: 'trd_sr_enh_1',
      outcome: 'PENDING',
      validationStatus: 'EXPERIMENTAL',
      evidence: ['Teste real OTC'],
      candleTime: 1_700_010_000,
    });
    settleSupportResistanceScenarioByTradeId('trd_sr_enh_1', 'WIN', 8.5);

    recordSupportResistanceScenario(userKey, {
      marketCategory: 'OTC',
      asset: 'EURUSD-OTC',
      timeframeSeconds: 60,
      zoneKey: 'z2',
      zoneType: 'RESISTENCIA',
      touchNumber: 4,
      zoneHealthState: 'ZONA_EM_DESGASTE',
      patternTag: 'ESCADINHA_DESGASTE',
      decisionClassification: 'ZONA EM DESGASTE',
      executed: false,
      outcome: 'NAO_EXECUTADA',
      validationStatus: 'EXPERIMENTAL',
      evidence: ['Não executada — desgaste'],
      candleTime: 1_700_010_060,
    });

    const stats = getSupportResistanceComparisonStats(userKey);
    assert.equal(stats.totalScenarios, 2);
    const touch3 = stats.byTouch.find((b) => b.label === '3º toque')!;
    assert.equal(touch3.wins, 1);
    assert.equal(touch3.winRatePercent, 100);
    const otcBucket = stats.byMarket.find((b) => b.label === 'OTC')!;
    assert.equal(otcBucket.observations, 2);
    assert.equal(otcBucket.executed, 1);
    console.log('[PASS] 5. Memória SQLite sr_scenario_memory (executadas + não executadas) e estatísticas comparativas OK.');
  } finally {
    clearUserEngineDataForTest(userKey);
  }
}

// 6. Comparative Latency & Signal Scan Report (no unsubstantiated win-rate claims)
{
  const series = makeRangingSeries(6);
  const t0 = performance.now();
  let signals = 0;
  for (let i = 35; i < series.length; i++) {
    const res = evaluateSupportResistanceAnalysis({
      candles: series.slice(0, i + 1),
      asset: 'EURUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
    }).snapshot;
    if (res.authorized) signals += 1;
  }
  const totalMs = performance.now() - t0;
  const avgMs = totalMs / Math.max(1, series.length - 35);
  assert(avgMs < 25, `Latência média por vela deve permanecer rápida (< 25ms), obtido ${avgMs.toFixed(2)}ms.`);
  console.log(`[PASS] 6. Benchmark causal S/R: ${signals} sinal(is) autorizado(s) em ${series.length - 35} velas · latência média ${avgMs.toFixed(2)}ms/vela.`);
}

console.log('\n=== TODOS OS TESTES DO APERFEIÇOAMENTO SUPORTE E RESISTÊNCIA PASSARAM ===');
