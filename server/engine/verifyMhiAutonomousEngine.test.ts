import assert from 'node:assert/strict';
import type { Candle } from '../../shared/types.ts';
import { evaluateMhiStrategy, formatQuadrantLabel } from './MhiStrategy.ts';
import { evaluateMhiEngine, type IndependentStrategyContext } from './IndependentStrategyEngines.ts';
import { normalizeMhiGaleConfig, calculateGaleSchedule, resolveNextGaleLevel } from './CapitalGaleManager.ts';
import {
  recordMhiOpportunity,
  markMhiTradeExecution,
  updateMhiOutcomeByTradeId,
  getMhiStats,
  clearUserEngineDataForTest,
} from '../db/database.ts';

function buildM1Candle(
  fromSec: number,
  type: 'VERDE' | 'VERMELHA' | 'NEUTRA',
  basePrice = 1.1000,
): Candle {
  let open = basePrice;
  let close = basePrice;
  let max = basePrice + 0.0010;
  let min = basePrice - 0.0010;

  if (type === 'VERDE') {
    open = basePrice;
    close = basePrice + 0.0005;
    max = close + 0.0002;
    min = open - 0.0002;
  } else if (type === 'VERMELHA') {
    open = basePrice + 0.0005;
    close = basePrice;
    max = open + 0.0002;
    min = close - 0.0002;
  } else {
    // NEUTRA (Doji)
    open = basePrice;
    close = basePrice;
    max = basePrice + 0.0004;
    min = basePrice - 0.0004;
  }

  return {
    id: fromSec,
    from: fromSec,
    to: fromSec + 60,
    open,
    close,
    max,
    min,
    volume: 100,
  };
}

/**
 * Constrói as 5 velas M1 para um quadrante de 5 minutos alinhado (startSec divisível por 300).
 * C1 (:00), C2 (:01), C3 (:02), C4 (:03), C5 (:04)
 */
function buildQuadrantCandles(
  quadrantStartSec: number,
  c3Type: 'VERDE' | 'VERMELHA' | 'NEUTRA',
  c4Type: 'VERDE' | 'VERMELHA' | 'NEUTRA',
  c5Type: 'VERDE' | 'VERMELHA' | 'NEUTRA',
): Candle[] {
  return [
    buildM1Candle(quadrantStartSec, 'VERDE'),
    buildM1Candle(quadrantStartSec + 60, 'VERMELHA'),
    buildM1Candle(quadrantStartSec + 120, c3Type),
    buildM1Candle(quadrantStartSec + 180, c4Type),
    buildM1Candle(quadrantStartSec + 240, c5Type),
  ];
}

console.log('--- TEST SUITE: MHI — MOTOR TOTALMENTE INDEPENDENTE ---');

// Base timestamp: 1700000100 (aligned to 5 min block)
// 1700000100 is not divisible by 300. Let's make it divisible:
const quadrantStart = 1700000100 - (1700000100 % 300); // exactly divisible by 300 (e.g. 1700000100)
const nextQuadrantStart = quadrantStart + 300;
// Current broker time is 10s into next quadrant (first candle :00 - :48s window)
const brokerTimeSec = nextQuadrantStart + 10;

// =========================================================================
// TESTE 1: 3 VERMELHAS -> MINORIA VERDE -> CALL (SCORE 95)
// =========================================================================
console.log('Teste 1: 3 vermelhas -> minoria VERDE -> CALL (score 95)');
{
  const candles = buildQuadrantCandles(quadrantStart, 'VERMELHA', 'VERMELHA', 'VERMELHA');
  const result = evaluateMhiStrategy({
    closedCandles: candles,
    timeframeSeconds: 60,
    serverTimestampSec: brokerTimeSec,
    dataFresh: true,
  });

  assert.strictEqual(result.minorityColor, 'VERDE', 'A minoria deve ser VERDE');
  assert.strictEqual(result.direction, 'CALL', 'A direção deve ser CALL');
  assert.strictEqual(result.confidenceScore, 95, 'Score deve ser 95 para 3x0');
  assert.strictEqual(result.greenCount, 0, 'greenCount deve ser 0');
  assert.strictEqual(result.redCount, 3, 'redCount deve ser 3');
  assert.strictEqual(result.neutralCount, 0, 'neutralCount deve ser 0');
  assert.strictEqual(result.valid, true, 'Deve ser oportunidade válida');
  assert.strictEqual(result.entryWindowOpen, true, 'Janela de entrada deve estar aberta');
  console.log('✓ Teste 1 passou com sucesso.');
}

// =========================================================================
// TESTE 2: 3 VERDES -> MINORIA VERMELHA -> PUT (SCORE 95)
// =========================================================================
console.log('Teste 2: 3 verdes -> minoria VERMELHA -> PUT (score 95)');
{
  const candles = buildQuadrantCandles(quadrantStart, 'VERDE', 'VERDE', 'VERDE');
  const result = evaluateMhiStrategy({
    closedCandles: candles,
    timeframeSeconds: 60,
    serverTimestampSec: brokerTimeSec,
    dataFresh: true,
  });

  assert.strictEqual(result.minorityColor, 'VERMELHA', 'A minoria deve ser VERMELHA');
  assert.strictEqual(result.direction, 'PUT', 'A direção deve ser PUT');
  assert.strictEqual(result.confidenceScore, 95, 'Score deve ser 95 para 3x0');
  assert.strictEqual(result.greenCount, 3, 'greenCount deve ser 3');
  assert.strictEqual(result.redCount, 0, 'redCount deve ser 0');
  assert.strictEqual(result.neutralCount, 0, 'neutralCount deve ser 0');
  assert.strictEqual(result.valid, true, 'Deve ser oportunidade válida');
  console.log('✓ Teste 2 passou com sucesso.');
}

// =========================================================================
// TESTE 3: 2 VERMELHAS E 1 VERDE -> MINORIA VERDE -> CALL (SCORE 90)
// =========================================================================
console.log('Teste 3: 2 vermelhas e 1 verde -> minoria VERDE -> CALL (score 90)');
{
  const candles = buildQuadrantCandles(quadrantStart, 'VERMELHA', 'VERDE', 'VERMELHA');
  const result = evaluateMhiStrategy({
    closedCandles: candles,
    timeframeSeconds: 60,
    serverTimestampSec: brokerTimeSec,
    dataFresh: true,
  });

  assert.strictEqual(result.minorityColor, 'VERDE', 'A minoria deve ser VERDE');
  assert.strictEqual(result.direction, 'CALL', 'A direção deve ser CALL');
  assert.strictEqual(result.confidenceScore, 90, 'Score deve ser 90 para 2x1');
  assert.strictEqual(result.greenCount, 1, 'greenCount deve ser 1');
  assert.strictEqual(result.redCount, 2, 'redCount deve ser 2');
  assert.strictEqual(result.valid, true, 'Deve ser oportunidade válida');
  console.log('✓ Teste 3 passou com sucesso.');
}

// =========================================================================
// TESTE 4: 2 VERDES E 1 VERMELHA -> MINORIA VERMELHA -> PUT (SCORE 90)
// =========================================================================
console.log('Teste 4: 2 verdes e 1 vermelha -> minoria VERMELHA -> PUT (score 90)');
{
  const candles = buildQuadrantCandles(quadrantStart, 'VERDE', 'VERMELHA', 'VERDE');
  const result = evaluateMhiStrategy({
    closedCandles: candles,
    timeframeSeconds: 60,
    serverTimestampSec: brokerTimeSec,
    dataFresh: true,
  });

  assert.strictEqual(result.minorityColor, 'VERMELHA', 'A minoria deve ser VERMELHA');
  assert.strictEqual(result.direction, 'PUT', 'A direção deve ser PUT');
  assert.strictEqual(result.confidenceScore, 90, 'Score deve ser 90 para 2x1');
  assert.strictEqual(result.greenCount, 2, 'greenCount deve ser 2');
  assert.strictEqual(result.redCount, 1, 'redCount deve ser 1');
  assert.strictEqual(result.valid, true, 'Deve ser oportunidade válida');
  console.log('✓ Teste 4 passou com sucesso.');
}

// =========================================================================
// TESTE 5: PRESENÇA DE VELA NEUTRA (DOJI) -> HOLD
// =========================================================================
console.log('Teste 5: Presença de vela neutra (Doji) -> HOLD');
{
  const candles = buildQuadrantCandles(quadrantStart, 'VERMELHA', 'NEUTRA', 'VERMELHA');
  const result = evaluateMhiStrategy({
    closedCandles: candles,
    timeframeSeconds: 60,
    serverTimestampSec: brokerTimeSec,
    dataFresh: true,
  });

  assert.strictEqual(result.direction, 'AGUARDAR', 'Direção deve ser AGUARDAR');
  assert.strictEqual(result.minorityColor, 'NEUTRA', 'Minoria deve ser indicada como NEUTRA');
  assert.strictEqual(result.valid, false, 'Não deve ser oportunidade válida');
  assert.strictEqual(result.confidenceScore, 40, 'Score deve ser 40');
  assert.strictEqual(result.neutralCount, 1, 'Deve detetar 1 vela neutra');
  console.log('✓ Teste 5 passou com sucesso.');
}

// =========================================================================
// TESTE 6: EMPATE / 1 VERDE, 1 VERMELHA, 1 NEUTRA -> HOLD
// =========================================================================
console.log('Teste 6: 1 verde, 1 vermelha, 1 neutra -> HOLD');
{
  const candles = buildQuadrantCandles(quadrantStart, 'VERDE', 'VERMELHA', 'NEUTRA');
  const result = evaluateMhiStrategy({
    closedCandles: candles,
    timeframeSeconds: 60,
    serverTimestampSec: brokerTimeSec,
    dataFresh: true,
  });

  assert.strictEqual(result.direction, 'AGUARDAR', 'Direção deve ser AGUARDAR');
  assert.strictEqual(result.valid, false, 'Não deve ser oportunidade válida');
  assert.strictEqual(result.confidenceScore, 40, 'Score deve ser 40');
  console.log('✓ Teste 6 passou com sucesso.');
}

// =========================================================================
// TESTE 7: MUDANÇA DE QUADRANTE E JANELA DE ENTRADA
// =========================================================================
console.log('Teste 7: Mudança de quadrante e janela de entrada (:00 a :48s)');
{
  const candles = buildQuadrantCandles(quadrantStart, 'VERMELHA', 'VERMELHA', 'VERMELHA');

  // Dentro dos primeiros 48s do novo quadrante -> Aberta
  const earlyResult = evaluateMhiStrategy({
    closedCandles: candles,
    timeframeSeconds: 60,
    serverTimestampSec: nextQuadrantStart + 30, // 30s
    dataFresh: true,
  });
  assert.strictEqual(earlyResult.entryWindowOpen, true, 'Janela aos 30s deve estar aberta');
  assert.strictEqual(earlyResult.valid, true, 'Entrada válida aos 30s');

  // Aos 49s (após 48s da 1ª vela) -> Janela expirada
  const lateResult = evaluateMhiStrategy({
    closedCandles: candles,
    timeframeSeconds: 60,
    serverTimestampSec: nextQuadrantStart + 49, // 49s
    dataFresh: true,
  });
  assert.strictEqual(lateResult.entryWindowOpen, false, 'Janela aos 49s deve estar fechada');
  assert.strictEqual(lateResult.valid, false, 'Entrada aos 49s deve ser bloqueada');
  assert.strictEqual(lateResult.state, 'BLOQUEADO', 'Estado deve ser BLOQUEADO por janela expirada');

  // No meio do novo quadrante (minuto :02) -> ANALISANDO / AGUARDAR
  const midQuadrantTime = nextQuadrantStart + 130; // minuto :02
  const midResult = evaluateMhiStrategy({
    closedCandles: candles,
    timeframeSeconds: 60,
    serverTimestampSec: midQuadrantTime,
    dataFresh: true,
  });
  assert.strictEqual(midResult.direction, 'AGUARDAR', 'No meio do quadrante deve ser AGUARDAR');
  assert.strictEqual(midResult.state, 'ANALISANDO', 'Estado deve ser ANALISANDO');
  console.log('✓ Teste 7 passou com sucesso.');
}

// =========================================================================
// TESTE 8: REINICIALIZAÇÃO DURANTE MUDANÇA DE QUADRANTE
// =========================================================================
console.log('Teste 8: Reinicialização durante mudança de quadrante');
{
  const candles = buildQuadrantCandles(quadrantStart, 'VERMELHA', 'VERMELHA', 'VERMELHA');
  // Simular restart: fresh instance call with broker timestamp
  const postRestartTime = nextQuadrantStart + 5;
  const restartResult = evaluateMhiStrategy({
    closedCandles: candles,
    timeframeSeconds: 60,
    serverTimestampSec: postRestartTime,
    dataFresh: true,
  });

  assert.strictEqual(restartResult.valid, true, 'Após restart na janela :05s deve validar imediatamente');
  assert.strictEqual(restartResult.direction, 'CALL', 'Direção correta após restart');
  assert.strictEqual(
    restartResult.concludedQuadrantStartSec,
    quadrantStart,
    'Alinhamento do quadrante concluído correto após restart',
  );
  console.log('✓ Teste 8 passou com sucesso.');
}

// =========================================================================
// TESTE 9: DADOS ATRASADOS / STALE CANDLES -> BLOQUEADO / HOLD
// =========================================================================
console.log('Teste 9: Dados atrasados / stale candles -> BLOQUEADO / HOLD');
{
  const candles = buildQuadrantCandles(quadrantStart, 'VERMELHA', 'VERMELHA', 'VERMELHA');
  const staleResult = evaluateMhiStrategy({
    closedCandles: candles,
    timeframeSeconds: 60,
    serverTimestampSec: brokerTimeSec,
    dataFresh: false, // STALE!
  });

  assert.strictEqual(staleResult.valid, false, 'Stale data não deve ser válido');
  assert.strictEqual(staleResult.state, 'BLOQUEADO', 'Stale data deve retornar estado BLOQUEADO');
  assert.strictEqual(staleResult.direction, 'AGUARDAR', 'Direção deve ser AGUARDAR');
  console.log('✓ Teste 9 passou com sucesso.');
}

// =========================================================================
// TESTE 10: ATIVO OTC VS MERCADO ABERTO CATALOGAÇÃO ISOLADA
// =========================================================================
console.log('Teste 10: Ativo OTC vs Mercado Aberto catalogação isolada');
{
  const testUser = 'user_mhi_test_' + Date.now();
  try {
    // Gravar oportunidade Mercado Aberto
    recordMhiOpportunity(testUser, {
      asset: 'EURUSD',
      marketCategory: 'MERCADO_ABERTO',
      durationMinutes: 1,
      timeframeSeconds: 60,
      cycleStartSec: quadrantStart,
      quadrantLabel: formatQuadrantLabel(quadrantStart),
      sequenceTag: 'VVV',
      minorityColor: 'VERMELHA',
      greenCount: 3,
      redCount: 0,
      neutralCount: 0,
      direction: 'PUT',
      confidenceScore: 95,
    });

    // Gravar oportunidade OTC
    recordMhiOpportunity(testUser, {
      asset: 'EURUSD-OTC',
      marketCategory: 'OTC',
      durationMinutes: 1,
      timeframeSeconds: 60,
      cycleStartSec: quadrantStart,
      quadrantLabel: formatQuadrantLabel(quadrantStart),
      sequenceTag: 'BBB',
      minorityColor: 'VERDE',
      greenCount: 0,
      redCount: 3,
      neutralCount: 0,
      direction: 'CALL',
      confidenceScore: 95,
    });

    // Marcar execução WIN em Mercado Aberto
    const openTradeId = 'mhi_open_' + Date.now();
    markMhiTradeExecution(testUser, {
      tradeId: openTradeId,
      asset: 'EURUSD',
      timeframeSeconds: 60,
      cycleStartSec: quadrantStart,
      sequenceTag: 'VVV',
      direction: 'PUT',
      confidenceScore: 95,
      outcome: 'PENDING',
      marketCategory: 'MERCADO_ABERTO',
      durationMinutes: 1,
      quadrantLabel: formatQuadrantLabel(quadrantStart),
    });
    updateMhiOutcomeByTradeId(openTradeId, 'WIN', 1.70);

    // Marcar execução LOSS em OTC
    const otcTradeId = 'mhi_otc_' + Date.now();
    markMhiTradeExecution(testUser, {
      tradeId: otcTradeId,
      asset: 'EURUSD-OTC',
      timeframeSeconds: 60,
      cycleStartSec: quadrantStart,
      sequenceTag: 'BBB',
      direction: 'CALL',
      confidenceScore: 95,
      outcome: 'PENDING',
      marketCategory: 'OTC',
      durationMinutes: 1,
      quadrantLabel: formatQuadrantLabel(quadrantStart),
    });
    updateMhiOutcomeByTradeId(otcTradeId, 'LOSS', -2.00);

    const stats = getMhiStats(testUser);

    // Verificar isolamento de Mercado Aberto vs OTC
    assert.ok(stats.byMarketCategory, 'Deve conter breakdown por categoria de mercado');
    const openBucket = stats.byMarketCategory.find((b) => b.key === 'MERCADO_ABERTO');
    const otcBucket = stats.byMarketCategory.find((b) => b.key === 'OTC');
    assert.ok(openBucket, 'Deve conter bucket MERCADO_ABERTO');
    assert.ok(otcBucket, 'Deve conter bucket OTC');

    assert.strictEqual(openBucket.wins, 1, 'Mercado Aberto deve ter 1 WIN');
    assert.strictEqual(openBucket.losses, 0, 'Mercado Aberto deve ter 0 LOSS');
    assert.strictEqual(openBucket.winRatePercent, 100, 'Mercado Aberto deve ter 100%');

    assert.strictEqual(otcBucket.wins, 0, 'OTC deve ter 0 WIN');
    assert.strictEqual(otcBucket.losses, 1, 'OTC deve ter 1 LOSS');
    assert.strictEqual(otcBucket.winRatePercent, 0, 'OTC deve ter 0%');

    // Breakdown por expiração
    assert.ok(stats.byExpiration, 'Deve conter breakdown por expiração');
    const exp1m = stats.byExpiration.find((b) => b.key === '1m');
    assert.ok(exp1m, 'Deve conter expiração 1m');
    assert.strictEqual(exp1m.executedTrades, 2, 'Total de 2 trades na expiração 1m');
    console.log('✓ Teste 10 passou com sucesso.');
  } finally {
    clearUserEngineDataForTest(testUser);
  }
}

// =========================================================================
// TESTE 11: MHI CAPITAL MANAGEMENT & GALE LIMITADO A ATÉ 2 NÍVEIS
// =========================================================================
console.log('Teste 11: MHI Capital Management & Gale limitado a até 2 níveis (desligado por padrão)');
{
  // 1. Gale OFF por padrão
  const defaultMhiGale = normalizeMhiGaleConfig(undefined);
  assert.strictEqual(defaultMhiGale.enabled, false, 'Gale deve vir DESLIGADO por padrão');
  assert.strictEqual(defaultMhiGale.maxLevels, 2, 'maxLevels default é 2');

  // Com Gale desligado, a entrada seguinte é SEMPRE a stake inicial (nunca aumenta)
  const scheduleOff = calculateGaleSchedule(2.0, defaultMhiGale, 1);
  assert.strictEqual(scheduleOff.nextStake, 2.0, 'Com Gale OFF, nunca deve aumentar a stake');

  // 2. Quando o utilizador liga Gale para MHI com 2 níveis
  const activeMhiGale = normalizeMhiGaleConfig({
    enabled: true,
    multiplier: 2.0,
    maxLevels: 2,
  });
  assert.strictEqual(activeMhiGale.enabled, true, 'Gale deve estar ligado');
  assert.strictEqual(activeMhiGale.maxLevels, 2, 'maxLevels deve ser 2');

  // Se o utilizador tentar configurar 3 ou 5 níveis para MHI, deve ser grampeado em 2!
  const clampedGale = normalizeMhiGaleConfig({
    enabled: true,
    multiplier: 2.0,
    maxLevels: 5,
  });
  assert.strictEqual(clampedGale.maxLevels, 2, 'MHI deve limitar Gale estritamente a 2 níveis máximos');

  // Sequência de stake: Nível 0 (2.0) -> Loss -> Nível 1 (4.0) -> Loss -> Nível 2 (8.0)
  const scheduleL0 = calculateGaleSchedule(2.0, activeMhiGale, 0);
  assert.strictEqual(scheduleL0.nextStake, 2.0, 'Nível 0 deve ser 2.0');

  const nextLevelAfterLoss0 = resolveNextGaleLevel(0, 'LOSS', activeMhiGale);
  assert.strictEqual(nextLevelAfterLoss0, 1, 'Após LOSS no nível 0 vai para nível 1');

  const scheduleL1 = calculateGaleSchedule(2.0, activeMhiGale, 1);
  assert.strictEqual(scheduleL1.nextStake, 4.0, 'Nível 1 deve ser 4.0 (2.0 * 2)');

  const nextLevelAfterLoss1 = resolveNextGaleLevel(1, 'LOSS', activeMhiGale);
  assert.strictEqual(nextLevelAfterLoss1, 2, 'Após LOSS no nível 1 vai para nível 2');

  const scheduleL2 = calculateGaleSchedule(2.0, activeMhiGale, 2);
  assert.strictEqual(scheduleL2.nextStake, 8.0, 'Nível 2 deve ser 8.0 (4.0 * 2)');

  // Após Nível 2 (teto máximo), reseta para nível 0!
  const nextLevelAfterLoss2 = resolveNextGaleLevel(2, 'LOSS', activeMhiGale);
  assert.strictEqual(nextLevelAfterLoss2, 0, 'Após nível 2, deve resetar para o nível 0');

  // Em WIN, reseta imediatamente para nível 0!
  const nextLevelAfterWin = resolveNextGaleLevel(1, 'WIN', activeMhiGale);
  assert.strictEqual(nextLevelAfterWin, 0, 'Em WIN, deve resetar imediatamente para nível 0');

  // Preview total de exposição: Nível 0 ($2) + Nível 1 ($4) + Nível 2 ($8) = $14
  assert.strictEqual(scheduleL0.maxSequenceExposure, 14.0, 'Exposição total da sequência com 2 níveis de Gale deve ser $14.00');
  console.log('✓ Teste 11 passou com sucesso.');
}

// =========================================================================
// TESTE 12: AUTONOMIA ABSOLUTA DA ESTRATÉGIA MHI NO MOTOR INDEPENDENTE
// =========================================================================
console.log('Teste 12: Autonomia absoluta da MHI em evaluateMhiEngine (sem confluência)');
{
  const candles = buildQuadrantCandles(quadrantStart, 'VERDE', 'VERDE', 'VERDE');

  // Contexto mock com indicadores desfavoráveis e sem Price Action
  const ctx: IndependentStrategyContext = {
    asset: 'EURUSD',
    candles,
    durationMinutes: 1,
    indicators: {
      ema9: 1.1000,
      ema21: 1.0990,
      rsi14: 90, // RSI extremo
      macdLine: 0,
      macdSignal: 0,
      macdHistogram: 0,
      bbUpper: 1.1020,
      bbMiddle: 1.1000,
      bbLower: 1.0980,
      bbBandwidthPercent: 0.4,
      atr14: 0.0010,
      supportLevel: 1.0950,
      resistanceLevel: 1.1050,
      trend: 'LATERAL',
      structure: 'LATERAL',
      volatilityState: 'IDEAL',
    },
    timeframeSeconds: 60,
    serverTimestampSec: brokerTimeSec,
  };

  const mhiEngineResult = evaluateMhiEngine(ctx);

  // MHI deve emitir PUT autônomo (3 verdes -> minoria vermelha -> PUT)
  assert.strictEqual(mhiEngineResult.direction, 'PUT', 'MHI engine deve decidir PUT independentemente');
  assert.strictEqual(mhiEngineResult.authorized, true, 'Entrada deve ser autorizada');
  assert.strictEqual(mhiEngineResult.score, 95, 'Score deve ser 95');
  assert.ok(mhiEngineResult.rationale.includes('3 verdes e 0 vermelhas'), 'Racional deve registrar a contagem real');
  assert.strictEqual(mhiEngineResult.details?.greenCount, 3, 'Detalhes devem registrar 3 verdes');
  assert.strictEqual(mhiEngineResult.details?.redCount, 0, 'Detalhes devem registrar 0 vermelhas');
  console.log('✓ Teste 12 passou com sucesso.');
}

console.log('===========================================================');
console.log('TODOS OS 12 TESTES DA MHI FORAM EXECUTADOS E APROVADOS! 🚀');
console.log('===========================================================');
