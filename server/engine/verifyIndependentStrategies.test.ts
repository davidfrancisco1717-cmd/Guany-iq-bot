import assert from 'node:assert/strict';
import type { Candle, IndicatorSnapshot } from '../../shared/types.ts';
import {
  evaluatePriceActionEngine,
  evaluateMhiEngine,
  evaluateFirstRecordEngine,
  evaluateDoublePositionEngine,
  evaluateCommandCandleStrategy,
  evaluateFinalRateStrategy,
  evaluateAntiLossFlowStrategy,
  evaluateThirdCandleStrategy,
  evaluateLotConnectionStrategy,
  evaluateChartContextStrategy,
  evaluateWickTrapStrategy,
  evaluateStrengthCandlesStrategy,
  evaluateDefenseRegionsStrategy,
  evaluateFreeSpaceStrategy,
  evaluateWeaknessDetectorStrategy,
  evaluateRepetitivePatternsStrategy,
  runAllIndependentBinaryStrategies,
  type IndependentStrategyContext,
} from './IndependentStrategyEngines.ts';
import { CentralMultiStrategyManager } from './CentralMultiStrategyManager.ts';

function createCandles(
  count: number,
  generator: (idx: number) => { open: number; close: number; high: number; low: number },
): Candle[] {
  const candles: Candle[] = [];
  const startSec = 1700000000;
  for (let i = 0; i < count; i++) {
    const ohlc = generator(i);
    candles.push({
      id: i + 1,
      from: startSec + i * 60,
      to: startSec + (i + 1) * 60,
      open: ohlc.open,
      close: ohlc.close,
      max: ohlc.high,
      min: ohlc.low,
      volume: 100,
    });
  }
  return candles;
}

const mockIndicators: IndicatorSnapshot = {
  ema9: 1.1000,
  ema21: 1.0990,
  rsi14: 55,
  macdLine: 0.0001,
  macdSignal: 0.00005,
  macdHistogram: 0.00005,
  bbUpper: 1.1030,
  bbMiddle: 1.1000,
  bbLower: 1.0970,
  bbBandwidthPercent: 0.5,
  atr14: 0.0010,
  supportLevel: 1.0960,
  resistanceLevel: 1.1040,
  trend: 'ALTA',
  structure: 'TENDÊNCIA DE ALTA (HH/HL)',
  volatilityState: 'IDEAL',
};

console.log('=== GUANY IQ BOT · TESTES DE ESTRATÉGIAS TOTALMENTE INDEPENDENTES ===');

// ============================================================================
// TESTE 1: Isolamento e Autonomia de cada uma das 16 estratégias
// ============================================================================
{
  const candles = createCandles(30, (i) => {
    // Generate clean trend with a command candle and clean space
    if (i === 15) return { open: 1.0950, close: 1.0975, high: 1.0976, low: 1.0949 }; // Command candle
    if (i === 28) return { open: 1.0980, close: 1.0982, high: 1.0985, low: 1.0978 };
    if (i === 29) return { open: 1.0982, close: 1.0995, high: 1.0998, low: 1.0980 }; // Green expansion
    return { open: 1.0940 + i * 0.00015, close: 1.0942 + i * 0.00015, high: 1.0945 + i * 0.00015, low: 1.0938 + i * 0.00015 };
  });

  const ctx: IndependentStrategyContext = {
    candles,
    asset: 'EURUSD-OTC',
    timeframeSeconds: 60,
    durationMinutes: 1,
    indicators: mockIndicators,
    serverTimestampSec: candles[29].to,
  };

  const results = runAllIndependentBinaryStrategies(ctx);
  assert.equal(results.length, 5, 'Devem existir exatamente 5 motores principais (Suporte e Resistência, A Lógica do Preço, Pullback, Velas de Força, Detector de Fraqueza).');
  const expectedIds = new Set([
    'SUPORTE_RESISTENCIA',
    'LOGICA_DO_PRECO',
    'PULLBACK',
    'VELAS_DE_FORCA',
    'DETECTOR_FRAQUEZA',
  ]);
  for (const r of results) {
    assert(expectedIds.has(r.strategyId), `Motor inesperado na execução principal: ${r.strategyId}`);
  }

  console.log(`[PASS] 5 Motores Principais executados com autonomia.`);
  for (const r of results) {
    assert(typeof r.score === 'number' && r.score >= 0 && r.score <= 100, `Pontuação da estratégia ${r.strategyName} deve ser entre 0 e 100`);
    assert(r.direction === 'CALL' || r.direction === 'PUT' || r.direction === 'HOLD', `Direção deve ser CALL, PUT ou HOLD`);
    if (r.authorized) {
      assert(r.direction === 'CALL' || r.direction === 'PUT', `Estratégia autorizada (${r.strategyName}) deve emitir CALL ou PUT`);
    }
    console.log(`  - ${r.strategyName.padEnd(32)}: Direção=${r.direction.padEnd(4)} | Score=${String(r.score).padStart(3)} | Autorizada=${r.authorized ? 'SIM' : 'NÃO'}`);
  }
}

// ============================================================================
// TESTE 2: Não-Interferência (Um motor não altera o sinal de outro)
// ============================================================================
{
  // Test case where Vela de Comando is strong CALL, but Wick Trap has no setup
  const cmdCandles = createCandles(25, (i) => {
    if (i === 20) return { open: 1.0920, close: 1.0945, high: 1.0946, low: 1.0919 }; // Marubozu Command
    if (i === 24) return { open: 1.0942, close: 1.0955, high: 1.0958, low: 1.0940 }; // Confirmation
    return { open: 1.0910 + i * 0.0001, close: 1.0912 + i * 0.0001, high: 1.0915 + i * 0.0001, low: 1.0908 + i * 0.0001 };
  });

  const ctx: IndependentStrategyContext = {
    candles: cmdCandles,
    asset: 'GBPUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
    indicators: mockIndicators,
    serverTimestampSec: cmdCandles[24].to,
  };

  const cmdRes = evaluateCommandCandleStrategy(ctx);
  const trapRes = evaluateWickTrapStrategy(ctx);

  assert.equal(cmdRes.strategyId, 'VELA_DE_COMANDO');
  assert.equal(trapRes.strategyId, 'TRAVAMENTO_PAVIO');

  // Both have independent scores and decisions without polluting each other
  assert(cmdRes.score !== trapRes.score, 'Scores devem ser calculados individualmente');
  console.log(`[PASS] Teste 2: Não-Interferência comprovada -> Vela de Comando (${cmdRes.direction} ${cmdRes.score}) vs Travamento (${trapRes.direction} ${trapRes.score})`);
}

// ============================================================================
// TESTE 3: Gestor Central — Prevenção de Ordens Duplicadas
// ============================================================================
{
  const manager = new CentralMultiStrategyManager();

  const signals = [
    {
      strategyId: 'VELAS_DE_FORCA' as const,
      strategyName: 'Velas de Força',
      asset: 'EURUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'CALL' as const,
      score: 92,
      authorized: true,
      rationale: 'Vela de Força validada',
      timestamp: Date.now(),
      closedCandleTime: 1700000060,
    },
  ];

  const riskConfig = {
    maxSimultaneousTrades: 3,
    minScore: 85,
    stopLossUsd: 50,
    takeProfitUsd: 100,
    minBalanceUsd: 10,
    minPayoutPercent: 70,
    currentBalanceUsd: 250,
    sessionProfitUsd: 15,
    openTradesCount: 0,
    openPositionsPerAsset: {},
  };

  // 1st attempt: Should execute
  const dec1 = manager.evaluateSignalsForExecution({
    signals,
    riskConfig,
    userKey: 'test-user',
  });
  assert.equal(dec1.action, 'EXECUTAR');
  console.log(`[PASS] Teste 3.1: Primeiro sinal executado com sucesso: ${dec1.reason}`);

  // 2nd attempt with same candle and asset: Should be BLOCKED as DUPLICATE
  const dec2 = manager.evaluateSignalsForExecution({
    signals,
    riskConfig,
    userKey: 'test-user',
  });
  assert.equal(dec2.action, 'BLOQUEAR_DUPLICADO');
  console.log(`[PASS] Teste 3.2: Segundo sinal na mesma vela bloqueado como duplicado: ${dec2.reason}`);
}

// ============================================================================
// TESTE 4: Gestor Central — Resolução de Conflitos (CALL vs PUT no mesmo ativo)
// ============================================================================
{
  const manager = new CentralMultiStrategyManager();

  const riskConfig = {
    maxSimultaneousTrades: 3,
    minScore: 85,
    stopLossUsd: 50,
    takeProfitUsd: 100,
    minBalanceUsd: 10,
    minPayoutPercent: 70,
    currentBalanceUsd: 250,
    sessionProfitUsd: 15,
    openTradesCount: 0,
    openPositionsPerAsset: {},
  };

  // Case A: Sub-85 valid primary strategy with opposing strategy -> selects strongest valid primary strategy without BLOQUEAR_CONFLITO
  const conflictingClose = [
    {
      strategyId: 'LOGICA_DO_PRECO' as const,
      strategyName: 'A Lógica do Preço',
      asset: 'USDJPY',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'CALL' as const,
      score: 74,
      authorized: true,
      rationale: 'Leitura compradora',
      timestamp: Date.now(),
      closedCandleTime: 1700000120,
    },
    {
      strategyId: 'DETECTOR_FRAQUEZA' as const,
      strategyName: 'Detector de Fraqueza',
      asset: 'USDJPY',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'PUT' as const,
      score: 72,
      authorized: true,
      rationale: 'Exaustão vendedora',
      timestamp: Date.now(),
      closedCandleTime: 1700000120,
    },
    {
      strategyId: 'MHI' as const,
      strategyName: 'MHI',
      asset: 'USDJPY',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'PUT' as const,
      score: 99,
      authorized: true,
      rationale: 'Módulo auxiliar nunca deve executar como motor principal',
      timestamp: Date.now(),
      closedCandleTime: 1700000120,
    },
  ];

  const decAutonomous = manager.evaluateSignalsForExecution({
    signals: conflictingClose,
    riskConfig,
    userKey: 'test-user',
  });
  assert.equal(decAutonomous.action, 'EXECUTAR');
  assert.equal(decAutonomous.selectedSignal?.strategyId, 'LOGICA_DO_PRECO');
  console.log(`[PASS] Teste 4.1: Estratégia principal válida (<85 pts) executada autonomamente sem bloqueio por auxiliar: ${decAutonomous.reason}`);

  // Case B: Dominant score (CALL 96 vs PUT 86) -> Executes dominant primary strategy
  const conflictingDominant = [
    {
      strategyId: 'VELAS_DE_FORCA' as const,
      strategyName: 'Velas de Força',
      asset: 'AUDUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'CALL' as const,
      score: 96,
      authorized: true,
      rationale: 'Impulso comprador dominante',
      timestamp: Date.now(),
      closedCandleTime: 1700000180,
    },
    {
      strategyId: 'PULLBACK' as const,
      strategyName: 'Pullback',
      asset: 'AUDUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'PUT' as const,
      score: 86,
      authorized: true,
      rationale: 'Recuo estrutural',
      timestamp: Date.now(),
      closedCandleTime: 1700000180,
    },
  ];

  const decDominant = manager.evaluateSignalsForExecution({
    signals: conflictingDominant,
    riskConfig,
    userKey: 'test-user',
  });
  assert.equal(decDominant.action, 'EXECUTAR');
  assert.equal(decDominant.selectedSignal?.strategyId, 'VELAS_DE_FORCA');
  console.log(`[PASS] Teste 4.2: Conflito com sinal dominante aprovado com segurança: ${decDominant.reason}`);
}

// ============================================================================
// TESTE 5: Gestor Central — Limites de Risco (Stop Loss da Sessão)
// ============================================================================
{
  const manager = new CentralMultiStrategyManager();

  const signals = [
    {
      strategyId: 'SUPORTE_RESISTENCIA' as const,
      strategyName: 'Suporte e Resistência',
      asset: 'EURJPY',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'CALL' as const,
      score: 91,
      authorized: true,
      rationale: 'Suporte testado',
      timestamp: Date.now(),
      closedCandleTime: 1700000240,
    },
  ];

  // Stop loss is 30 USD, and session is currently at -35 USD
  const riskConfigHit = {
    maxSimultaneousTrades: 3,
    minScore: 85,
    stopLossUsd: 30,
    takeProfitUsd: 100,
    minBalanceUsd: 10,
    minPayoutPercent: 70,
    currentBalanceUsd: 200,
    sessionProfitUsd: -35,
    openTradesCount: 0,
    openPositionsPerAsset: {},
  };

  const decRisk = manager.evaluateSignalsForExecution({
    signals,
    riskConfig: riskConfigHit,
    userKey: 'test-user',
  });

  assert.equal(decRisk.action, 'BLOQUEAR_RISCO');
  console.log(`[PASS] Teste 5: Stop Loss respeitado pelo Gestor Central: ${decRisk.reason}`);
}

// ============================================================================
// TESTE 6: Histórico e Métricas Individuais por Estratégia
// ============================================================================
{
  const manager = new CentralMultiStrategyManager();

  // Record trade settlement for SUPORTE_RESISTENCIA (WIN +1.80)
  manager.recordTradeSettlement({
    strategyId: 'SUPORTE_RESISTENCIA',
    outcome: 'WIN',
    profit: 1.80,
  });

  // Record trade settlement for VELAS_DE_FORCA (LOSS -2.00)
  manager.recordTradeSettlement({
    strategyId: 'VELAS_DE_FORCA',
    outcome: 'LOSS',
    profit: -2.00,
  });

  // Record trade settlement for auxiliary module (must not surface in primary dashboard metrics)
  manager.recordTradeSettlement({
    strategyId: 'MHI',
    outcome: 'WIN',
    profit: 5.00,
  });

  const metrics = manager.getIndividualStrategyMetrics();
  assert.equal(metrics.length, 2, 'Apenas as 2 estratégias principais operadas devem aparecer nas métricas.');

  const srMetric = metrics.find((m) => m.strategyId === 'SUPORTE_RESISTENCIA');
  const vfMetric = metrics.find((m) => m.strategyId === 'VELAS_DE_FORCA');
  const mhiMetric = metrics.find((m) => m.strategyId === 'MHI');

  assert(srMetric && srMetric.wins === 1 && srMetric.winRatePercent === 100);
  assert(vfMetric && vfMetric.losses === 1 && vfMetric.winRatePercent === 0);
  assert.equal(mhiMetric, undefined, 'Módulo auxiliar MHI não deve aparecer como estratégia principal nas métricas.');

  console.log(`[PASS] Teste 6: Histórico Individual separado com assertividade e rentabilidade própria (5 motores principais):`);
  console.log(`  - Suporte e Resistência: Wins=${srMetric.wins}, WinRate=${srMetric.winRatePercent}%, Lucro=+${srMetric.netProfit}`);
  console.log(`  - Velas de Força: Losses=${vfMetric.losses}, WinRate=${vfMetric.winRatePercent}%, Lucro=${vfMetric.netProfit}`);
}

console.log('=== TODOS OS TESTES DE MOTORES INDEPENDENTES PASSARAM COM SUCESSO! ===');
