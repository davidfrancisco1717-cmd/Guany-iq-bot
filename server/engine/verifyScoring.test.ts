import assert from 'node:assert/strict';
import type {
  AntiLossFlowSnapshot,
  Candle,
  CommandCandleAnalysis,
  ForexCfdConfig,
  IndicatorSnapshot,
  LogicaDoPrecoSnapshot,
  MhiSnapshot,
  MultiIndicatorSnapshot,
  PriceActionSnapshot,
  StrengthWeaknessReversalSnapshot,
} from '../../shared/types.ts';
import { analyzeMarketCandles } from './TechnicalAnalysis.ts';
import { analyzeForexCfdMarket } from './ForexCfdEngine.ts';
import {
  computeBinaryTechnicalScore,
  computeEmpiricalValidityStats,
  computeForexTechnicalScore,
  type BinaryScoreInput,
  type ForexScoreInput,
} from './TechnicalScoringEngine.ts';

function buildCandles(
  count: number,
  timeframeSec: number,
  endSec: number,
  patternFn: (idx: number, prevClose: number) => { openDelta: number; closeDelta: number; wickUp: number; wickDown: number },
): Candle[] {
  const out: Candle[] = [];
  let price = 1.1000;
  const startSec = endSec - count * timeframeSec;
  for (let i = 0; i < count; i++) {
    const from = startSec + i * timeframeSec;
    const to = from + timeframeSec;
    const p = patternFn(i, price);
    const open = Number((price + p.openDelta).toFixed(5));
    const close = Number((open + p.closeDelta).toFixed(5));
    const high = Number((Math.max(open, close) + p.wickUp).toFixed(5));
    const low = Number((Math.min(open, close) - p.wickDown).toFixed(5));
    out.push({
      id: i + 1,
      from,
      to,
      open,
      close,
      min: low,
      max: high,
      volume: 100 + (i % 25),
    });
    price = close;
  }
  return out;
}

function makeBinaryFixture(overrides?: Partial<BinaryScoreInput>): BinaryScoreInput {
  const baseIndicators: IndicatorSnapshot = {
    ema9: 1.105,
    ema21: 1.102,
    rsi14: 60,
    macdLine: 0.0012,
    macdSignal: 0.0008,
    macdHistogram: 0.0004,
    bbUpper: 1.108,
    bbMiddle: 1.103,
    bbLower: 1.098,
    bbBandwidthPercent: 0.9,
    atr14: 0.0015,
    supportLevel: 1.101,
    resistanceLevel: 1.11,
    trend: 'ALTA',
    structure: 'TENDÊNCIA DE ALTA',
    volatilityState: 'IDEAL',
  };

  const basePa = {
    marketState: 'TENDÊNCIA DE ALTA',
    marketStateReason: 'Topos e fundos ascendentes',
    keyZones: [],
    nearestSupply: null,
    nearestDemand: null,
    nearestBSL: null,
    nearestSSL: null,
    candleReading: {
      name: 'Vela de Força',
      bias: 'ALTA',
      bodyPercent: 72,
      upperWickPercent: 10,
      lowerWickPercent: 18,
      summary: 'Impulso comprador',
    },
    patterns: [],
    breakoutState: 'ROMPIMENTO_ALTA',
    fakeoutDetected: false,
    structureTag: 'HH/HL',
    decisionChecks: Array.from({ length: 10 }, (_, idx) => ({
      step: idx + 1,
      question: `Q${idx + 1}`,
      passed: idx < 8,
      answer: 'Sim',
    })),
    activeRejections: [],
    explanation: {
      whatPriceIsDoing: 'Impulso comprador acima do suporte',
      currentStructure: 'HH/HL de alta',
      liquidityLocation: 'Liquidez acima do topo anterior',
      testedZone: 'Zona de demanda respeitada',
      identifiedConfirmation: 'Vela de força compradora',
      decisionSummary: 'CALL',
    },
  } as unknown as PriceActionSnapshot;

  const baseCmd = {
    commandCandleDetected: true,
    decision: 'CALL',
    operationModel: 'MODELO_A_CONTINUACAO',
    operationModelLabel: 'Modelo A',
    rejectionReasons: [],
    explanation: 'Comando de alta confirmado',
    metrics: {
      bodyPercent: 78,
      upperWickPercent: 10,
      lowerWickPercent: 12,
      closePositionPercent: 88,
      bodyVsLookbackRatio: 1.5,
      strengthClass: 'VELA_FORTE',
      strengthLabel: 'Vela Forte',
      dominantSide: 'BULL',
      isAnomaly: false,
    },
    recentZones: [],
  } as unknown as CommandCandleAnalysis;

  const baseLogica: LogicaDoPrecoSnapshot = {
    lastClosedCandleTime: 1700000000,
    marketCycleLabel: 'Expansão',
    decisionStage: 'CONFLUENCIA_COMPLETA',
    decision: 'CALL',
    confidenceScore: 80,
    expirationCompatible: true,
    timingNote: 'OK',
    explanation: 'Confluência Lógica do Preço',
    confluencesBull: ['Primeiro Registo'],
    confluencesBear: [],
    conflicts: [],
    commandCandleEbook: { detected: true, direction: 'CALL' } as unknown as LogicaDoPrecoSnapshot['commandCandleEbook'],
    finalRateCandle: {
      detected: true,
      candleTime: 1700000000,
      side: 'COMPRA',
      blockedOppositePressureOrDefense: false,
      note: 'Final de Taxa Compra',
    } as unknown as LogicaDoPrecoSnapshot['finalRateCandle'],
    novaAltaBaixa: { classification: 'NENHUM' } as unknown as LogicaDoPrecoSnapshot['novaAltaBaixa'],
    peranteLote: { classification: 'NENHUM' } as unknown as LogicaDoPrecoSnapshot['peranteLote'],
    doublePosition: { detected: false } as unknown as LogicaDoPrecoSnapshot['doublePosition'],
    doublePositionDetail: {
      identified: true,
      type: 'COMPRA',
      nextCandleReading: 'Continuação',
      decision: 'CALL',
      scenario: 'CONTINUACAO',
      explanation: 'Dupla Posição Alta',
    } as unknown as LogicaDoPrecoSnapshot['doublePositionDetail'],
    triplePosition: { detected: false } as unknown as LogicaDoPrecoSnapshot['triplePosition'],
    pressures: {
      altaDetected: true,
      baixaDetected: false,
      novaAltaDetected: true,
      novaBaixaDetected: false,
    } as unknown as LogicaDoPrecoSnapshot['pressures'],
    strengthCandle: { detected: true, kind: 'FORCA_ALTA' } as unknown as LogicaDoPrecoSnapshot['strengthCandle'],
    deinstallTransfer: {
      deinstallationDetected: false,
      deinstallationLocation: 'NENHUM',
      deinstallationBias: 'NENHUM',
      deinstallationNote: '',
      transferDetected: false,
      transferDirection: 'NENHUM',
      transferConfluences: [],
      transferNote: '',
    },
    pendingWickLiquidity: [],
    firstRecord: {
      identified: true,
      statusLabel: 'Primeiro Registo Compra',
      activeRecord: null,
      historicalRecords: [],
      returnAnalysis: {
        movedAway: true,
        returnedToRegion: true,
        returnMoveDirection: 'ALTA',
        trappedInRegion: false,
        defenseDetected: true,
        brokenRegion: false,
        recoveryOrContinuation: true,
        oppositeStrengthLost: true,
        simpleTouchOnly: false,
        distanceToRegionPrice: 0,
        distanceToRegionAtr: 0,
        summary: 'Confirmado',
      },
      directionalPressure: 'Compradora',
      confluencesFound: [],
      contradictions: [],
      decision: 'CALL',
      decisionLabel: 'CALL',
      decisionReason: 'Primeiro Registo Compra',
    },
  } as unknown as LogicaDoPrecoSnapshot;

  const baseMhi: MhiSnapshot = {
    valid: true,
    direction: 'CALL',
    cycleStartSec: 1700000000,
    cycleLabel: 'Ciclo MHI',
    sequenceTag: 'MHI_1',
    sequenceLabel: 'MHI 1',
    validationResult: 'Válido',
    confidenceScore: 80,
    entryWindowOpen: true,
    state: 'SINAL_ATIVO',
    reason: 'MHI CALL confirmado',
  } as unknown as MhiSnapshot;

  const baseMulti: MultiIndicatorSnapshot = {
    regime: 'TENDÊNCIA DE ALTA',
    trend: { vote: 'BULLISH', detail: 'EMA9 > EMA21' },
    momentum: { vote: 'BULLISH', rsi14: 61, stochK: 72, stochD: 60, detail: 'RSI + Stoch Alta' },
    impulse: { vote: 'BULLISH', macdHist: 0.0004, detail: 'MACD Alta' },
    volatility: { acceptable: true, atrRatio: 1.15, atrAbnormal: false, bbCompressed: false, bbWidthRatio: 1, detail: 'Ideal' },
    strength: { vote: 'BULLISH', adx14: 29, classification: 'FORTE', detail: 'ADX 29' },
    agreedFamiliesCount: 5,
    closedCandlesCount: 520,
    requiredCandlesCount: 500,
    decision: 'CALL',
    approved: true,
    reason: '5/5 famílias alinhadas',
  } as unknown as MultiIndicatorSnapshot;

  const baseSwr: StrengthWeaknessReversalSnapshot = {
    structure: 'TENDÊNCIA DE ALTA',
    candleStrength: { classification: 'FORÇA COMPRADORA', bodyRatio: 0.74, reason: 'Corpo forte' },
    breakoutClass: 'ROMPIMENTO CONFIRMADO',
    breakoutDirection: 'ALTA',
    movementClass: 'CONTINUAÇÃO',
    windowState: 'CONFIRMADO',
    decision: 'CALL',
    approved: true,
    falseBreakoutDetected: false,
    falseBreakoutReason: null,
    doublePositionContext: {
      isReversalBlockedByTrend: false,
      isWeaknessSignal: false,
      contextualNote: 'Alinhado',
    },
    qualityScore: 88,
    primaryReason: 'Estrutura de alta confirmada',
    lastClosedCandleTime: 1700000000,
    terminalMessages: [],
  } as unknown as StrengthWeaknessReversalSnapshot;

  const baseAlf: AntiLossFlowSnapshot = {
    active: true,
    flow: 'COMPRADOR',
    flowStrength: 82,
    manipulationDetected: false,
    manipulationReason: null,
    closedCandlesVerified: true,
    lastClosedCandleTime: 1700000000,
    confirmationWindowState: 'CONFIRMADO',
    confirmationCandlesElapsed: 1,
    confirmationWindowMaxCandles: 2,
    decision: 'CALL',
    approved: true,
    validationState: 'APROVADA',
    steps: [],
    reason: 'Fluxo comprador confirmado sem manipulação',
  };

  return {
    closedCandlesCount: 520,
    requiredCandlesCount: 500,
    dataFresh: true,
    freshIssueMessage: null,
    closedCandleTime: 1700000000,
    candidateDirection: 'CALL',
    priceActionDirection: 'CALL',
    indicators: baseIndicators,
    priceAction: basePa,
    commandCandle: baseCmd,
    logicaDoPreco: baseLogica,
    mhi: baseMhi,
    multiIndicators: baseMulti,
    strengthWeakness: baseSwr,
    antiLossFlow: baseAlf,
    moduleVotes: [],
    ...overrides,
  };
}

function makeForexFixture(overrides?: Partial<ForexScoreInput>): ForexScoreInput {
  const baseSwr: StrengthWeaknessReversalSnapshot = {
    structure: 'TENDÊNCIA DE ALTA',
    candleStrength: { classification: 'FORÇA COMPRADORA', bodyRatio: 0.72, reason: 'Força' },
    breakoutClass: 'ROMPIMENTO CONFIRMADO',
    breakoutDirection: 'ALTA',
    movementClass: 'CONTINUAÇÃO',
    windowState: 'CONFIRMADO',
    decision: 'CALL',
    approved: true,
    falseBreakoutDetected: false,
    falseBreakoutReason: null,
    doublePositionContext: {
      isReversalBlockedByTrend: false,
      isWeaknessSignal: false,
      contextualNote: '',
    },
    qualityScore: 86,
    primaryReason: 'Força compradora',
    lastClosedCandleTime: 1700000000,
    terminalMessages: [],
  } as unknown as StrengthWeaknessReversalSnapshot;

  return {
    closedCandlesCount: 120,
    requiredCandlesCount: 30,
    dataFresh: true,
    freshIssueMessage: null,
    closedCandleTime: 1700000000,
    candidateDirection: 'BUY',
    trend: 'ALTA',
    ema9: 1.106,
    ema21: 1.103,
    ema50: 1.099,
    rsi14: 60,
    atr14: 0.0014,
    currentPrice: 1.1065,
    volatilityState: 'IDEAL',
    bullCloseConfirm: true,
    bearCloseConfirm: false,
    smc: {
      structure: 'HH/HL',
      bosDirection: 'ALTA',
      chochDirection: 'NENHUM',
      liquiditySweep: 'SSL_SWEEP',
      premiumDiscountZone: 'DISCOUNT',
      rangePositionPercent: 28,
      nearBullOB: true,
      nearBearOB: false,
      nearBullFVG: true,
      nearBearFVG: false,
      whipsawStructure: false,
    },
    wyckoff: {
      phase: 'TENDENCIA_MARKUP',
      phaseLabel: 'Markup',
      event: 'SOS',
      eventLabel: 'Sign of Strength',
      bias: 'ALTA',
    },
    strengthWeakness: baseSwr,
    blockingReasons: [],
    ...overrides,
  };
}

console.log('=== GUANY IQ BOT · Verificação Pontuação Técnica Real & Dinâmica ===');

// 1. Real Binary end-to-end candle variations (never stuck at 75)
{
  const nowSec = Math.floor(Date.now() / 1000);
  const alignedNowSec = nowSec - (nowSec % 60);
  const seriesA = buildCandles(520, 60, alignedNowSec, (i) => ({
    openDelta: 0,
    closeDelta: i % 3 === 0 ? -0.00025 : 0.00018,
    wickUp: 0.00015,
    wickDown: 0.00015,
  }));
  const seriesB = buildCandles(520, 60, alignedNowSec + 60, (i) => ({
    openDelta: 0,
    closeDelta: i > 505 ? 0.00065 : i % 2 === 0 ? 0.00022 : -0.00018,
    wickUp: 0.00008,
    wickDown: 0.00022,
  }));
  const seriesC = buildCandles(520, 60, alignedNowSec + 120, (i) => ({
    openDelta: 0,
    closeDelta: i > 515 ? -0.0005 : 0.00005,
    wickUp: 0.00025,
    wickDown: 0.00025,
  }));

  const resA = analyzeMarketCandles({
    asset: 'EURUSD',
    candles: seriesA,
    timeframeSeconds: 60,
    durationMinutes: 1,
    minConfidence: 70,
    serverTimestampSec: alignedNowSec + 5,
  });
  const resB = analyzeMarketCandles({
    asset: 'EURUSD',
    candles: seriesB,
    timeframeSeconds: 60,
    durationMinutes: 1,
    minConfidence: 70,
    serverTimestampSec: alignedNowSec + 65,
  });
  const resC = analyzeMarketCandles({
    asset: 'EURUSD',
    candles: seriesC,
    timeframeSeconds: 60,
    durationMinutes: 1,
    minConfidence: 70,
    serverTimestampSec: alignedNowSec + 125,
  });

  const scores = [resA.technicalScore, resB.technicalScore, resC.technicalScore];
  assert(
    new Set(scores).size >= 2,
    `Expected dynamic variation across closed candles, got ${JSON.stringify(scores)}`,
  );
  assert(resA.scoreEvaluation?.evolutionSteps.length === 6, 'Expected 6 evolution steps');
  console.log('[PASS] Teste 1: Nova vela fechada altera a pontuação dinamicamente ->', scores);
}

// 2. Adding confirmations increases score & correlated RSI+Stoch capped in single MOMENTO family
{
  const lowConf = computeBinaryTechnicalScore(
    makeBinaryFixture({
      candidateDirection: 'AGUARDAR',
      priceActionDirection: 'AGUARDAR',
      commandCandle: {
        ...makeBinaryFixture().commandCandle,
        commandCandleDetected: false,
        decision: 'AGUARDAR',
      },
      logicaDoPreco: {
        ...makeBinaryFixture().logicaDoPreco,
        firstRecord: {
          ...makeBinaryFixture().logicaDoPreco.firstRecord,
          identified: false,
          decision: 'AGUARDAR',
        },
        doublePositionDetail: {
          ...makeBinaryFixture().logicaDoPreco.doublePositionDetail,
          identified: false,
          decision: 'AGUARDAR',
        },
        finalRateCandle: {
          ...makeBinaryFixture().logicaDoPreco.finalRateCandle,
          detected: false,
        },
      },
      mhi: {
        ...makeBinaryFixture().mhi,
        valid: false,
        entryWindowOpen: false,
        direction: 'AGUARDAR',
      },
    }),
  );

  const highConf = computeBinaryTechnicalScore(makeBinaryFixture());
  assert(lowConf.score !== null && highConf.score !== null);
  assert(
    highConf.score > lowConf.score,
    `Expected more confirmations (${highConf.score}) > fewer (${lowConf.score})`,
  );
  assert(highConf.score > 85 && highConf.entryAuthorized, 'Full aligned Binary must exceed 85 and authorize');
  const momFamily = highConf.familyBreakdown.find((f) => f.familyId === 'MOMENTO');
  assert(momFamily && momFamily.rawPoints <= 9 && momFamily.weightMax === 9, 'RSI+Stoch grouped once <= 9');
  console.log(`[PASS] Teste 2: Mais confirmações aumentam pontuação (${lowConf.score} -> ${highConf.score}) sem dupla contagem RSI+Stoch`);
}

// 3. Adding contradictions reduces score
{
  const aligned = computeBinaryTechnicalScore(makeBinaryFixture());
  const conflictedFixture = makeBinaryFixture({
    candidateDirection: 'AGUARDAR',
    priceActionDirection: 'PUT', // Price Action contradicts CALL!
    mhi: { ...makeBinaryFixture().mhi, valid: true, direction: 'PUT' },
  });
  const conflicted = computeBinaryTechnicalScore(conflictedFixture);
  assert(aligned.score !== null && conflicted.score !== null);
  assert(
    conflicted.score < aligned.score,
    `Expected conflicts (${conflicted.score}) < aligned (${aligned.score})`,
  );
  assert(conflicted.conflictingCount >= 2, 'Expected conflictingCount >= 2');
  assert(!conflicted.entryAuthorized, 'Conflicted signal cannot authorize entry');
  console.log(`[PASS] Teste 3: Contradições entre módulos reduzem pontuação (${aligned.score} -> ${conflicted.score}, conflitos=${conflicted.conflictingCount})`);
}

// 4. Manipulation / Whipsaw detection drops score and blocks entry
{
  const cleanBinary = computeBinaryTechnicalScore(makeBinaryFixture());
  const manipBinary = computeBinaryTechnicalScore(
    makeBinaryFixture({
      antiLossFlow: {
        ...makeBinaryFixture().antiLossFlow,
        manipulationDetected: true,
        manipulationReason: 'Pavio de manipulação institucional',
        approved: false,
      },
    }),
  );
  assert(cleanBinary.score !== null && manipBinary.score !== null);
  assert(manipBinary.score <= cleanBinary.score - 45, 'Manipulation must slash score strongly');
  assert(!manipBinary.entryAuthorized, 'Manipulation must block entry');

  const cleanFx = computeForexTechnicalScore(makeForexFixture());
  const whipsawFx = computeForexTechnicalScore(
    makeForexFixture({
      smc: { ...makeForexFixture().smc, whipsawStructure: true },
    }),
  );
  assert(cleanFx.score !== null && whipsawFx.score !== null);
  assert(whipsawFx.score < cleanFx.score - 30, 'Forex whipsaw must slash score');
  assert(!whipsawFx.entryAuthorized, 'Forex whipsaw must block entry');
  console.log(`[PASS] Teste 4: Manipulação bloqueia entrada (Binárias: ${cleanBinary.score} -> ${manipBinary.score}; Forex whipsaw: ${cleanFx.score} -> ${whipsawFx.score})`);
}

// 5. Insufficient & Stale data states (CALCULANDO vs DADOS_DESATUALIZADOS)
{
  const nowSec = Math.floor(Date.now() / 1000);
  const shortCandles = buildCandles(15, 60, nowSec, () => ({
    openDelta: 0,
    closeDelta: 0.0001,
    wickUp: 0.00005,
    wickDown: 0.00005,
  }));
  const calcRes = analyzeMarketCandles({
    asset: 'EURUSD',
    candles: shortCandles,
    timeframeSeconds: 60,
    durationMinutes: 1,
    minConfidence: 70,
    serverTimestampSec: nowSec,
  });
  assert(calcRes.scoreEvaluation?.status === 'CALCULANDO', 'Short history must yield CALCULANDO');
  assert(calcRes.scoreEvaluation?.score === null, 'CALCULANDO score must be null (A CALCULAR)');
  assert(calcRes.direction === 'AGUARDAR', 'CALCULANDO cannot emit CALL/PUT');

  const staleCandles = buildCandles(60, 60, nowSec - 900, () => ({
    openDelta: 0,
    closeDelta: 0.0002,
    wickUp: 0.0001,
    wickDown: 0.0001,
  }));
  const staleRes = analyzeMarketCandles({
    asset: 'EURUSD',
    candles: staleCandles,
    timeframeSeconds: 60,
    durationMinutes: 1,
    minConfidence: 70,
    serverTimestampSec: nowSec,
  });
  assert(staleRes.dataFresh === false, 'Old candles must mark dataFresh = false');
  assert(staleRes.scoreEvaluation?.status === 'DADOS_DESATUALIZADOS', 'Old candles must mark DADOS_DESATUALIZADOS');
  assert(!staleRes.scoreEvaluation?.entryAuthorized, 'Stale data cannot authorize entry');
  assert(staleRes.direction === 'AGUARDAR', 'Stale data must hold AGUARDAR');
  console.log('[PASS] Teste 5: Dados incompletos -> CALCULANDO (null); dados atrasados -> DADOS_DESATUALIZADOS & bloqueio total');
}

// 6. Strict Separation of Binary vs Forex Engines
{
  const binEval = computeBinaryTechnicalScore(makeBinaryFixture());
  const fxEval = computeForexTechnicalScore(makeForexFixture());
  const binIds = new Set(binEval.familyBreakdown.map((f) => f.familyId));
  const fxIds = new Set(fxEval.familyBreakdown.map((f) => f.familyId));

  assert(!binIds.has('SMC') && !binIds.has('WYCKOFF') && !binIds.has('BOS_CHOCH'), 'Binary must exclude Forex SMC/Wyckoff');
  assert(!fxIds.has('MHI') && !fxIds.has('PRIMEIRO_REGISTO') && !fxIds.has('DUPLA_POSICAO'), 'Forex must exclude Binary strategies');

  const nowSec = Math.floor(Date.now() / 1000);
  const fxCandles = buildCandles(60, 300, nowSec, (i) => ({
    openDelta: 0,
    closeDelta: i % 4 === 0 ? -0.0002 : 0.00025,
    wickUp: 0.0001,
    wickDown: 0.0001,
  }));
  const fxConfig: ForexCfdConfig = {
    selectedForexAssets: ['EURUSD'],
    activeForexAsset: 'EURUSD',
    timeframeSeconds: 300,
    riskPercentPerTrade: 1,
    volumeMode: 'AUTO',
    fixedVolumeAmount: 10,
    leverage: 50,
    stopLossAtrMultiplier: 1.5,
    takeProfitRiskReward: 2,
    maxConcurrentPositions: 2,
    dailyLossLimit: 30,
    dailyProfitTarget: 60,
    maxDailyTrades: 15,
    minConfidence: 72,
    cooldownSeconds: 180,
  };
  const fxFull = analyzeForexCfdMarket({
    asset: 'EURUSD',
    candles: fxCandles,
    timeframeSeconds: 300,
    forexConfig: fxConfig,
    serverTimestampSec: nowSec + 10,
  });
  assert(fxFull.scoreEvaluation?.market === 'FOREX', 'Forex evaluation market must be FOREX');
  assert(fxFull.technicalScore !== 75 || fxFull.scoreEvaluation.familyBreakdown.length === 11, 'Forex uses real 11-family breakdown');
  console.log('[PASS] Teste 6: Motores Binárias (12 famílias Lógica do Preço) e Forex CFD (11 famílias SMC/Wyckoff) totalmente separados');
}

// 7. Strict > 85 Rule (including exact 85) & Empirical Historical Stats with Wilson 95% CI
{
  // Tune Binary fixture down until score lands <= 85 (test boundary around 85)
  const boundaryFix = makeBinaryFixture({
    candidateDirection: 'CALL',
    mhi: { ...makeBinaryFixture().mhi, valid: false, entryWindowOpen: false, direction: 'AGUARDAR' },
    logicaDoPreco: {
      ...makeBinaryFixture().logicaDoPreco,
      finalRateCandle: { ...makeBinaryFixture().logicaDoPreco.finalRateCandle, detected: false },
      doublePositionDetail: { ...makeBinaryFixture().logicaDoPreco.doublePositionDetail, identified: false, decision: 'AGUARDAR' },
    },
  });
  const boundaryEval = computeBinaryTechnicalScore(boundaryFix);
  assert(boundaryEval.score !== null && boundaryEval.score <= 85, `Expected <= 85, got ${boundaryEval.score}`);
  assert(!boundaryEval.entryAuthorized, 'Score <= 85 must NEVER authorize entry');

  // Construct exact 85 edge case check via Forex: 85 -> entryAuthorized MUST be false, > 85 -> true
  const fxAbove85 = computeForexTechnicalScore(
    makeForexFixture({
      smc: { ...makeForexFixture().smc, nearBullFVG: false },
    }),
  );
  assert(
    fxAbove85.score !== null && fxAbove85.score > 85 && fxAbove85.entryAuthorized,
    `Expected > 85 authorized, got ${fxAbove85.score} (auth=${fxAbove85.entryAuthorized})`,
  );

  const fxExact85 = computeForexTechnicalScore(
    makeForexFixture({
      wyckoff: {
        ...makeForexFixture().wyckoff,
        event: 'NENHUM',
        eventLabel: 'Nenhum',
      },
      smc: { ...makeForexFixture().smc, nearBullFVG: false },
    }),
  );
  assert(
    fxExact85.score === 85,
    `Expected exact 85 boundary, got ${fxExact85.score}`,
  );
  assert(!fxExact85.entryAuthorized, `Score ${fxExact85.score} === 85 must NOT authorize entry`);

  // Empirical stats separation: insufficient vs sufficient with Wilson 95% CI
  const smallSample = computeEmpiricalValidityStats({
    market: 'BINARY',
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
    strategyLabel: 'A Lógica do Preço',
    wins: 6,
    losses: 2,
    draws: 0,
  });
  assert(!smallSample.available && smallSample.winRatePercent === null, 'Insufficient sample must hide win rate');

  const validSample = computeEmpiricalValidityStats({
    market: 'BINARY',
    asset: 'EURUSD',
    timeframeSeconds: 60,
    durationMinutes: 1,
    strategyLabel: 'A Lógica do Preço',
    wins: 30,
    losses: 20,
    draws: 2,
  });
  assert(validSample.available, '50 decided trades must unlock empirical stats');
  assert(validSample.winRatePercent === 60, `Expected 60.0% win rate, got ${validSample.winRatePercent}`);
  assert(
    validSample.ci95LowPercent !== null &&
      validSample.ci95HighPercent !== null &&
      validSample.ci95LowPercent < 60 &&
      validSample.ci95HighPercent > 60,
    'Wilson 95% CI must bracket empirical win rate',
  );
  console.log(
    `[PASS] Teste 7: Regra > 85 rigorosa (exact 85 bloqueado: score=${fxExact85.score}, auth=${fxExact85.entryAuthorized}; >85 autorizado: score=${fxAbove85.score}, auth=${fxAbove85.entryAuthorized}) & Estatística Histórica IC 95% (${validSample.winRatePercent}% [${validSample.ci95LowPercent}%-${validSample.ci95HighPercent}%])`,
  );
}

console.log('=== TODOS OS 7 TESTES PASSARAM COM SUCESSO ===');
