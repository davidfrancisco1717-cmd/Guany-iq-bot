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
  assert.equal(results.length, 16, 'Devem existir exatamente 16 motores independentes.');

  console.log(`[PASS] 16 Motores Autónomos executados em paralelo.`);
  for (const r of results) {
    assert(typeof r.score === 'number' && r.score >= 0 && r.score <= 100, `Pontuação da estratégia ${r.strategyName} deve ser entre 0 e 100`);
    assert(r.direction === 'CALL' || r.direction === 'PUT' || r.direction === 'HOLD', `Direção deve ser CALL, PUT ou HOLD`);
    if (r.authorized) {
      assert(r.score > 85, `Estratégia autorizada (${r.strategyName}) deve ter score > 85, obteve ${r.score}`);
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
      strategyId: 'VELA_DE_COMANDO' as const,
      strategyName: 'Vela de Comando',
      asset: 'EURUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'CALL' as const,
      score: 92,
      authorized: true,
      rationale: 'Vela de Comando Modelo A validada',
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

  // Case A: Close scores (CALL 88 vs PUT 87) -> Must BLOCK both to protect capital
  const conflictingClose = [
    {
      strategyId: 'MHI' as const,
      strategyName: 'MHI',
      asset: 'USDJPY',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'CALL' as const,
      score: 88,
      authorized: true,
      rationale: 'Minoria verde',
      timestamp: Date.now(),
      closedCandleTime: 1700000120,
    },
    {
      strategyId: 'TRAVAMENTO_PAVIO' as const,
      strategyName: 'Travamento de Pavio',
      asset: 'USDJPY',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'PUT' as const,
      score: 87,
      authorized: true,
      rationale: 'Travamento superior',
      timestamp: Date.now(),
      closedCandleTime: 1700000120,
    },
  ];

  const decConflict = manager.evaluateSignalsForExecution({
    signals: conflictingClose,
    riskConfig,
    userKey: 'test-user',
  });
  assert.equal(decConflict.action, 'BLOQUEAR_CONFLITO');
  console.log(`[PASS] Teste 4.1: Conflito próximo bloqueado para proteção de capital: ${decConflict.reason}`);

  // Case B: Dominant score (CALL 96 vs PUT 86, delta >= 8 pts) -> Executes dominant
  const conflictingDominant = [
    {
      strategyId: 'VELA_DE_COMANDO' as const,
      strategyName: 'Vela de Comando',
      asset: 'AUDUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'CALL' as const,
      score: 96,
      authorized: true,
      rationale: 'Vela de comando institucional dominante',
      timestamp: Date.now(),
      closedCandleTime: 1700000180,
    },
    {
      strategyId: 'ANTI_LOSS_FLOW' as const,
      strategyName: 'Anti Loss Flow',
      asset: 'AUDUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'PUT' as const,
      score: 86,
      authorized: true,
      rationale: 'Micro absorção',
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
  assert.equal(decDominant.selectedSignal?.strategyId, 'VELA_DE_COMANDO');
  console.log(`[PASS] Teste 4.2: Conflito com sinal dominante aprovado com segurança: ${decDominant.reason}`);
}

// ============================================================================
// TESTE 5: Gestor Central — Limites de Risco (Stop Loss da Sessão)
// ============================================================================
{
  const manager = new CentralMultiStrategyManager();

  const signals = [
    {
      strategyId: 'PRICE_ACTION' as const,
      strategyName: 'Price Action',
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

  // Record trade settlement for MHI (WIN +1.80)
  manager.recordTradeSettlement({
    strategyId: 'MHI',
    outcome: 'WIN',
    profit: 1.80,
  });

  // Record trade settlement for VELA_DE_COMANDO (LOSS -2.00)
  manager.recordTradeSettlement({
    strategyId: 'VELA_DE_COMANDO',
    outcome: 'LOSS',
    profit: -2.00,
  });

  const metrics = manager.getIndividualStrategyMetrics();
  assert(metrics.length >= 2, 'Devem existir métricas para pelo menos as 2 estratégias operadas');

  const mhiMetric = metrics.find((m) => m.strategyId === 'MHI');
  const cmdMetric = metrics.find((m) => m.strategyId === 'VELA_DE_COMANDO');

  assert(mhiMetric && mhiMetric.wins === 1 && mhiMetric.winRatePercent === 100);
  assert(cmdMetric && cmdMetric.losses === 1 && cmdMetric.winRatePercent === 0);

  console.log(`[PASS] Teste 6: Histórico Individual separado com assertividade e rentabilidade própria:`);
  console.log(`  - MHI: Wins=${mhiMetric.wins}, WinRate=${mhiMetric.winRatePercent}%, Lucro=+${mhiMetric.netProfit}`);
  console.log(`  - Vela de Comando: Losses=${cmdMetric.losses}, WinRate=${cmdMetric.winRatePercent}%, Lucro=${cmdMetric.netProfit}`);
}

console.log('=== TODOS OS TESTES DE MOTORES INDEPENDENTES PASSARAM COM SUCESSO! ===');
