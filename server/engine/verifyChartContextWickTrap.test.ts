import assert from 'node:assert/strict';
import type { Candle } from '../../shared/types.ts';
import { analyzeChartContextWickTrap } from './ChartContextWickTrapEngine.ts';
import { analyzeMarketCandles } from './TechnicalAnalysis.ts';

function createCandleSeries(
  count: number,
  generator: (idx: number, prev: Candle | null) => { open: number; close: number; high: number; low: number },
): Candle[] {
  const candles: Candle[] = [];
  let prev: Candle | null = null;
  const startSec = 1700000000;

  for (let i = 0; i < count; i++) {
    const ohlc = generator(i, prev);
    const c: Candle = {
      id: i + 1,
      from: startSec + i * 60,
      to: startSec + (i + 1) * 60,
      open: ohlc.open,
      close: ohlc.close,
      max: ohlc.high,
      min: ohlc.low,
      volume: 100,
    };
    candles.push(c);
    prev = c;
  }
  return candles;
}

console.log('=== GUANY IQ BOT · Testes do Módulo de Contexto Geral e Travamento de Pavio ===');

// CENÁRIO 1: Topos mais baixos e travamento superior (Expect PUT / CONTEXTO CONFIRMADO ou TRAVAMENTO SUPERIOR)
{
  const candles = createCandleSeries(25, (i, prev) => {
    const base = 1.1000 - i * 0.0004;
    // Lower highs trend, and on candle 24 it tests the high of candle 23 (wick trap) and closes red
    if (i === 23) {
      return { open: base, close: base + 0.0002, high: base + 0.0006, low: base - 0.0001 };
    }
    if (i === 24) {
      return { open: base + 0.0003, close: base - 0.0002, high: base + 0.0006, low: base - 0.0003 };
    }
    return { open: base, close: base - 0.0003, high: base + 0.0001, low: base - 0.0004 };
  });

  const res = analyzeChartContextWickTrap({ candles, atr: 0.0008, serverTimestampSec: candles[candles.length - 1].to });
  assert(
    res.state === 'TRAVAMENTO SUPERIOR IDENTIFICADO' ||
    res.state === 'CONTEXTO CONFIRMADO' ||
    res.wickTrap === 'SUPERIOR' ||
    res.decision === 'PUT',
    `Cenário 1 falhou: ${JSON.stringify(res)}`,
  );
  console.log(`[PASS] Cenário 1: Topos mais baixos e travamento superior -> State: ${res.state}, Decision: ${res.decision}`);
}

// CENÁRIO 2: Fundos mais altos e travamento inferior (Expect CALL / CONTEXTO CONFIRMADO ou TRAVAMENTO INFERIOR)
{
  const candles = createCandleSeries(25, (i, prev) => {
    const base = 1.1000 + i * 0.0004;
    if (i === 23) {
      return { open: base, close: base - 0.0002, high: base + 0.0002, low: base - 0.0006 };
    }
    if (i === 24) {
      return { open: base - 0.0003, close: base + 0.0003, high: base + 0.0004, low: base - 0.0006 };
    }
    return { open: base, close: base + 0.0003, high: base + 0.0004, low: base - 0.0001 };
  });

  const res = analyzeChartContextWickTrap({ candles, atr: 0.0008, serverTimestampSec: candles[candles.length - 1].to });
  assert(
    res.state === 'TRAVAMENTO INFERIOR IDENTIFICADO' ||
    res.state === 'CONTEXTO CONFIRMADO' ||
    res.wickTrap === 'INFERIOR' ||
    res.decision === 'CALL',
    `Cenário 2 falhou: ${JSON.stringify(res)}`,
  );
  console.log(`[PASS] Cenário 2: Fundos mais altos e travamento inferior -> State: ${res.state}, Decision: ${res.decision}`);
}

// CENÁRIO 3: Compradores sem força numa resistência (Expect loss of strength COMPRADORA & HOLD or PUT)
{
  const candles = createCandleSeries(25, (i) => {
    const base = 1.1000 + Math.min(i, 20) * 0.0005;
    // Approaching resistance at 1.1100, candles shrink drastically
    if (i >= 22) {
      return { open: base, close: base + 0.00005, high: base + 0.0005, low: base - 0.00005 };
    }
    return { open: base, close: base + 0.0004, high: base + 0.0005, low: base - 0.0001 };
  });

  const res = analyzeChartContextWickTrap({ candles, atr: 0.0008, serverTimestampSec: candles[candles.length - 1].to });
  assert(
    res.lossOfStrength === 'COMPRADORA' || res.state === 'PERDA DE FORÇA COMPRADORA' || res.decision !== 'CALL',
    `Cenário 3 falhou: ${JSON.stringify(res)}`,
  );
  console.log(`[PASS] Cenário 3: Compradores sem força na resistência -> Loss of strength: ${res.lossOfStrength}`);
}

// CENÁRIO 4: Vendedores sem força num suporte (Expect loss of strength VENDEDORA & HOLD or CALL)
{
  const candles = createCandleSeries(25, (i) => {
    const base = 1.1100 - Math.min(i, 20) * 0.0005;
    // Approaching support at 1.1000, red candles lose body and leave lower wicks
    if (i >= 22) {
      return { open: base, close: base - 0.00005, high: base + 0.0001, low: base - 0.0005 };
    }
    return { open: base, close: base - 0.0004, high: base + 0.0001, low: base - 0.0005 };
  });

  const res = analyzeChartContextWickTrap({ candles, atr: 0.0008, serverTimestampSec: candles[candles.length - 1].to });
  assert(
    res.lossOfStrength === 'VENDEDORA' || res.state === 'PERDA DE FORÇA VENDEDORA' || res.decision !== 'PUT',
    `Cenário 4 falhou: ${JSON.stringify(res)}`,
  );
  console.log(`[PASS] Cenário 4: Vendedores sem força no suporte -> Loss of strength: ${res.lossOfStrength}`);
}

// CENÁRIO 5: Lateralização sem direção (Expect LATERALIZACAO & MERCADO INDEFINIDO & HOLD)
{
  const candles = createCandleSeries(30, (i) => {
    const isOdd = i % 2 === 1;
    const base = 1.1000;
    return isOdd
      ? { open: base, close: base + 0.0002, high: base + 0.0003, low: base - 0.0001 }
      : { open: base + 0.0002, close: base, high: base + 0.0003, low: base - 0.0001 };
  });

  const res = analyzeChartContextWickTrap({ candles, atr: 0.0008, serverTimestampSec: candles[candles.length - 1].to });
  assert(
    res.marketStructure === 'LATERALIZACAO' || res.state === 'MERCADO INDEFINIDO' || res.decision === 'HOLD',
    `Cenário 5 falhou: ${JSON.stringify(res)}`,
  );
  assert(!res.authorized, 'Lateralização sem direção não deve autorizar entrada');
  console.log(`[PASS] Cenário 5: Lateralização sem direção -> Structure: ${res.marketStructure}, Decision: ${res.decision}, Authorized: ${res.authorized}`);
}

// CENÁRIO 6: Rompimento falso (Fakeout) -> Bloqueio de entrada / HOLD
{
  const candles = createCandleSeries(25, (i) => {
    if (i === 23) {
      // Fakeout candle: spiked above resistance, but wick got trapped
      return { open: 1.1020, close: 1.1022, high: 1.1060, low: 1.1018 };
    }
    if (i === 24) {
      // Closed back down inside
      return { open: 1.1022, close: 1.1005, high: 1.1025, low: 1.1000 };
    }
    return { open: 1.1010, close: 1.1015, high: 1.1025, low: 1.1005 };
  });

  const res = analyzeChartContextWickTrap({ candles, atr: 0.0008, serverTimestampSec: candles[candles.length - 1].to });
  assert(res.decision !== 'CALL', 'Falso rompimento para cima nunca pode autorizar CALL');
  console.log(`[PASS] Cenário 6: Rompimento falso -> Decision: ${res.decision}, State: ${res.state}`);
}

// CENÁRIO 7: Rompimento verdadeiro com continuidade
{
  const candles = createCandleSeries(25, (i) => {
    if (i >= 22) {
      const step = (i - 22) * 0.0008;
      return { open: 1.1030 + step, close: 1.1037 + step, high: 1.1040 + step, low: 1.1028 + step };
    }
    return { open: 1.1000 + i * 0.0001, close: 1.1001 + i * 0.0001, high: 1.1005 + i * 0.0001, low: 1.0995 + i * 0.0001 };
  });

  const res = analyzeChartContextWickTrap({ candles, atr: 0.0008, serverTimestampSec: candles[candles.length - 1].to });
  assert(res.marketStructure === 'TOPOS_E_FUNDOS_ASCENDENTES' || res.decision === 'CALL', `Cenário 7 falhou: ${JSON.stringify(res)}`);
  console.log(`[PASS] Cenário 7: Rompimento verdadeiro com continuidade -> Structure: ${res.marketStructure}`);
}

// CENÁRIO 8: Sinal isolado contra o contexto geral (ex: candle verde isolado num canal de baixa) -> HOLD
{
  const candles = createCandleSeries(25, (i) => {
    const base = 1.1100 - i * 0.0005;
    // Strong downtrend, but candle 24 is a single small green candle
    if (i === 24) {
      return { open: base, close: base + 0.0001, high: base + 0.0002, low: base - 0.0001 };
    }
    return { open: base, close: base - 0.0004, high: base + 0.0001, low: base - 0.0005 };
  });

  const res = analyzeChartContextWickTrap({ candles, atr: 0.0008, serverTimestampSec: candles[candles.length - 1].to });
  assert(res.decision !== 'CALL', 'Sinal isolado contra tendência de baixa nunca autoriza CALL');
  console.log(`[PASS] Cenário 8: Sinal isolado contra contexto geral -> Decision: ${res.decision}`);
}

// CENÁRIO 9: Movimento já esgotado -> HOLD
{
  const candles = createCandleSeries(25, (i) => {
    const base = 1.1000 + i * 0.0005;
    if (i === 24) {
      // Doji / tiny exhaustion body after 24 consecutive bars
      return { open: base, close: base + 0.00002, high: base + 0.0004, low: base - 0.0004 };
    }
    return { open: base, close: base + 0.0004, high: base + 0.0005, low: base - 0.0001 };
  });

  const res = analyzeChartContextWickTrap({ candles, atr: 0.0008, serverTimestampSec: candles[candles.length - 1].to });
  assert(!res.authorized || res.decision === 'HOLD', 'Movimento esgotado com doji de exaustão não autoriza entrada');
  console.log(`[PASS] Cenário 9: Movimento já esgotado -> Authorized: ${res.authorized}, Decision: ${res.decision}`);
}

// CENÁRIO 10: Dados insuficientes -> Retorno seguro com HOLD e zero autorização
{
  const fewCandles: Candle[] = [
    { id: 1, from: 1000, to: 1060, open: 1.1, close: 1.101, min: 1.099, max: 1.102, volume: 10 },
    { id: 2, from: 1060, to: 1120, open: 1.101, close: 1.102, min: 1.1, max: 1.103, volume: 10 },
  ];
  const res = analyzeChartContextWickTrap({ candles: fewCandles, atr: 0.001, serverTimestampSec: 1120 });
  assert(res.state === 'A ANALISAR CONTEXTO GERAL', 'Dados insuficientes devem manter estado inicial');
  assert(res.decision === 'HOLD', 'Dados insuficientes devem retornar HOLD');
  assert(!res.authorized, 'Dados insuficientes não autorizam entrada');
  console.log(`[PASS] Cenário 10: Dados insuficientes -> State: ${res.state}, Decision: ${res.decision}, Authorized: ${res.authorized}`);
}

console.log('=== TODOS OS 10 CENÁRIOS DO MÓDULO PASSARAM COM SUCESSO ===');
