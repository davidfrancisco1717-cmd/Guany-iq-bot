import type {
  Candle,
  CommandCandleAnalysis,
  CommandCandleThresholds,
  ConfidenceBreakdownItem,
  IndicatorSnapshot,
  LogicaDoPrecoSnapshot,
  PriceActionSnapshot,
  TradeDirection,
  TradeSignalAnalysis,
} from '../../shared/types.ts';
import { DEFAULT_COMMAND_CANDLE_THRESHOLDS, evaluateCommandCandleModule } from './CommandCandle.ts';
import { evaluateLogicaDoPreco } from './ConfluenceDecision.ts';
import { analyzePriceAction } from './PriceAction.ts';

function calcEMA(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const result: number[] = new Array(values.length).fill(values[0]);
  let ema = values[0];
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    result[i] = ema;
  }
  return result;
}

function calcRSI(closes: number[], period = 14): number {
  if (closes.length <= period) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }

  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function calcMACD(closes: number[]): {
  macdLine: number;
  signalLine: number;
  histogram: number;
} {
  if (closes.length < 26) {
    return { macdLine: 0, signalLine: 0, histogram: 0 };
  }
  const ema12 = calcEMA(closes, 12);
  const ema26 = calcEMA(closes, 26);
  const macdSeries = closes.map((_, i) => ema12[i] - ema26[i]);
  const signalSeries = calcEMA(macdSeries, 9);
  const last = macdSeries.length - 1;
  return {
    macdLine: macdSeries[last],
    signalLine: signalSeries[last],
    histogram: macdSeries[last] - signalSeries[last],
  };
}

function calcBollinger(closes: number[], period = 20, mult = 2): {
  upper: number;
  middle: number;
  lower: number;
  bandwidthPercent: number;
} {
  const slice = closes.slice(-period);
  const mean = slice.reduce((acc, v) => acc + v, 0) / slice.length;
  const variance = slice.reduce((acc, v) => acc + (v - mean) ** 2, 0) / slice.length;
  const std = Math.sqrt(variance);
  const upper = mean + mult * std;
  const lower = mean - mult * std;
  const bandwidthPercent = mean > 0 ? ((upper - lower) / mean) * 100 : 0;
  return { upper, middle: mean, lower, bandwidthPercent };
}

function calcATR(candles: Candle[], period = 14): number {
  if (candles.length < 2) return 0;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      cur.max - cur.min,
      Math.abs(cur.max - prevClose),
      Math.abs(cur.min - prevClose),
    );
    trs.push(tr);
  }
  const slice = trs.slice(-period);
  return slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
}

function emptyPriceAction(price: number): PriceActionSnapshot {
  return {
    marketState: 'CONSOLIDAÇÃO',
    structureTag: 'LATERAL',
    bosDirection: 'NENHUM',
    chochDirection: 'NENHUM',
    legNature: 'EQUILÍBRIO',
    buyerSellerBalance: 'Histórico de velas insuficiente',
    premiumDiscountZone: 'EQUILÍBRIO',
    rangePositionPercent: 50,
    trendlineState: 'SEM LINHA CLARA',
    liquiditySweepDetected: 'NENHUM',
    fakeoutDetected: false,
    retestDetected: false,
    nearestBSL: price,
    nearestSSL: price,
    orderBlocks: [],
    fairValueGaps: [],
    liquidityPools: [],
    keyZones: [],
    candleReading: {
      name: 'Sem dados suficientes',
      bias: 'NEUTRO',
      bodyPercent: 0,
      upperWickPercent: 0,
      lowerWickPercent: 0,
      momentumNote: 'Aguardar mínimo de 40 velas reais',
    },
    decisionChecks: [],
    explanation: {
      whatPriceIsDoing: 'A aguardar histórico mínimo de 40 velas reais da IQ Option.',
      currentStructure: 'Indefinida',
      liquidityLocation: 'Indefinida',
      testedZone: 'Nenhuma',
      identifiedConfirmation: 'Nenhuma',
      decisionSummary: 'NÃO ENTRAR: dados de mercado insuficientes.',
    },
  };
}

function emptyCommandCandle(lastCandle?: Candle): CommandCandleAnalysis {
  return {
    currentCandleState: 'A aguardar histórico mínimo de velas',
    identifiedDirection: 'NEUTRO',
    commandCandleDetected: false,
    commandCandleIndexOffset: -1,
    metrics: {
      candleTime: lastCandle?.from ?? 0,
      direction: 'NEUTRO',
      bodySize: 0,
      totalRange: 0,
      bodyPercent: 0,
      upperWickSize: 0,
      upperWickPercent: 0,
      lowerWickSize: 0,
      lowerWickPercent: 0,
      closePositionPercent: 50,
      avgBodyLookback: 0,
      bodyVsLookbackRatio: 0,
      volumeAvailable: false,
      volume: 0,
      volumeRatio: null,
      strengthClass: 'VELA_FRACA',
      strengthLabel: 'Vela fraca',
    },
    marketContextSummary: 'Histórico insuficiente para avaliar contexto',
    operationModel: 'NENHUM',
    operationModelLabel: 'Nenhum modelo ativo',
    presentConfirmations: [],
    missingConfirmations: ['Histórico mínimo de 40 velas reais ainda não disponível'],
    timeframeAssessment: 'A aguardar velas',
    expirationCompatible: false,
    decision: 'AGUARDAR',
    confidenceContribution: 0,
    explanation: 'AGUARDAR: histórico insuficiente de velas reais.',
  };
}

function emptyLogicaDoPreco(lastCandle?: Candle): LogicaDoPrecoSnapshot {
  const price = lastCandle?.close ?? 0;
  return {
    analyzedClosedCandlesCount: 0,
    lastClosedCandleTime: lastCandle?.from ?? 0,
    formingCandleExcluded: false,
    marketCycle: 'CONSOLIDADO',
    marketCycleLabel: 'Histórico insuficiente (< 40 velas)',
    candleReading: {
      candleTime: lastCandle?.from ?? 0,
      isClosed: false,
      open: price,
      close: price,
      max: lastCandle?.max ?? price,
      min: lastCandle?.min ?? price,
      bodySize: 0,
      totalRange: 0,
      upperWickSize: 0,
      lowerWickSize: 0,
      upperWickPercent: 0,
      lowerWickPercent: 0,
      bodyPercent: 0,
      direction: 'DOJI',
      upperWickMeaning: 'A aguardar velas fechadas',
      lowerWickMeaning: 'A aguardar velas fechadas',
      contextRelation: 'Sem lotes ou defesas suficientes',
    },
    commandCandleEbook: {
      detected: false,
      direction: 'NENHUM',
      candleTime: null,
      domainOpen: null,
      domainHigh: null,
      domainLow: null,
      dividedLot: false,
      priceBehavior: 'NENHUM',
      breakoutCount: 0,
      expired: false,
      note: 'Sem dados suficientes.',
    },
    finalRateCandle: {
      detected: false,
      side: 'NENHUM',
      candleTime: null,
      openLevel: null,
      relevantWickTip: null,
      closedInsideDomain: 'NENHUM',
      nextCandleIsNewPosition: false,
      blockedOppositePressureOrDefense: false,
      note: 'Sem dados suficientes.',
    },
    novaAltaBaixa: {
      classification: 'NENHUM',
      firstRecordOpen: null,
      newExtremeWick: null,
      connectedWithDomain: false,
      trappedInDefense: false,
      insideOppositeCandleDomain: false,
      note: 'Sem dados suficientes.',
    },
    peranteLote: {
      classification: 'NENHUM',
      markedLevel: null,
      brokenWithBody: false,
      hasRequiredOppositeWick: false,
      closedBeyondMarked: false,
      strengthLabel: 'Sem dados',
      note: 'Sem dados suficientes.',
    },
    activeLots: [],
    microlots: [],
    buyerDefenses: [],
    sellerDefenses: [],
    newPosition: {
      detected: false,
      trigger: 'NENHUM',
      openLevel: null,
      highLevel: null,
      lowLevel: null,
      closedOutsideLot: false,
      note: 'Sem dados suficientes.',
    },
    doublePosition: {
      detected: false,
      classification: 'Nenhuma',
      secondWickHigh: null,
      secondWickLow: null,
      brokeDefense: false,
      connectedWithLot: false,
      pendingLiquidityAligned: false,
      note: 'Sem dados suficientes.',
    },
    doublePositionDetail: {
      identified: false,
      type: 'NENHUM',
      state: 'NAO_CONFIRMADO',
      scenario: 'NENHUM',
      firstCandle: null,
      secondCandle: null,
      secondCandleClosedInFirstWick: 'NENHUM',
      upperWickReading: 'A aguardar histórico mínimo de 40 velas fechadas.',
      lowerWickReading: 'A aguardar histórico mínimo de 40 velas fechadas.',
      upperWickExceededFirst: false,
      lowerWickExceededFirst: false,
      brokeDefense: 'NENHUM',
      trappedInDefense: 'NENHUM',
      buyerInterest: false,
      sellerInterest: false,
      defenseIdentified: 'Sem dados suficientes.',
      relevantLiquidity: 'Sem dados suficientes.',
      confluencesFound: [],
      contradictions: ['Histórico mínimo de 40 velas reais necessário para identificar Dupla Posição.'],
      nextCandleReading: 'AGUARDAR',
      decision: 'AGUARDAR',
      explanation: 'Ausência de dados suficientes (mínimo 40 velas fechadas). Decisão: AGUARDAR.',
    },
    triplePosition: {
      detected: false,
      classification: 'Nenhuma',
      secondWickHigh: null,
      secondWickLow: null,
      brokeDefense: false,
      connectedWithLot: false,
      pendingLiquidityAligned: false,
      note: 'Sem dados suficientes.',
    },
    pressures: {
      altaDetected: false,
      baixaDetected: false,
      novaAltaDetected: false,
      novaBaixaDetected: false,
      indecisionByConflictOrTrap: false,
      brokeDomainOrDefense: false,
      trappedOnPreviousPosition: false,
      summary: 'A aguardar histórico mínimo.',
    },
    strengthCandle: {
      detected: false,
      kind: 'NENHUM',
      closedBeyondRelevantPosition: false,
      continuationConfirmed: false,
      nearOppositeStrengthTrap: false,
      note: 'Sem dados suficientes.',
    },
    deinstallTransfer: {
      deinstallationDetected: false,
      deinstallationLocation: 'NENHUM',
      deinstallationBias: 'NENHUM',
      deinstallationNote: 'Sem dados suficientes.',
      transferDetected: false,
      transferDirection: 'NENHUM',
      transferConfluences: [],
      transferNote: 'Sem dados suficientes.',
    },
    pendingWickLiquidity: [],
    firstRecord: {
      identified: false,
      statusLabel: 'Primeiro Registo não confirmado',
      activeRecord: null,
      historicalRecords: [],
      returnAnalysis: {
        movedAway: false,
        returnedToRegion: false,
        returnMoveDirection: 'NENHUM',
        trappedInRegion: false,
        defenseDetected: false,
        brokenRegion: false,
        recoveryOrContinuation: false,
        oppositeStrengthLost: false,
        simpleTouchOnly: false,
        distanceToRegionPrice: 0,
        distanceToRegionAtr: 0,
        summary: 'Dados insuficientes para acompanhar o Primeiro Registo.',
      },
      directionalPressure: 'Nenhuma',
      confluencesFound: [],
      contradictions: ['Histórico mínimo de 40 velas reais necessário para identificar o Primeiro Registo.'],
      decision: 'AGUARDAR',
      decisionLabel: 'AGUARDAR',
      decisionReason: 'Ausência de dados suficientes (mínimo 40 velas fechadas). Decisão: AGUARDAR.',
    },
    confluencesBull: [],
    confluencesBear: [],
    conflicts: ['Histórico mínimo de 40 velas reais necessário para ativar A Lógica do Preço.'],
    decisionStage: 'AUSENCIA_OPORTUNIDADE',
    decision: 'AGUARDAR',
    confidenceScore: 0,
    expirationCompatible: false,
    timingNote: 'A aguardar dados da corretora.',
    explanation: 'A aguardar mínimo de 40 velas fechadas. Decisão: AGUARDAR.',
  };
}

export function analyzeMarketCandles(params: {
  asset: string;
  candles: Candle[];
  timeframeSeconds: number;
  durationMinutes: number;
  minConfidence: number;
  serverTimestampSec?: number;
  commandCandleThresholds?: CommandCandleThresholds;
}): TradeSignalAnalysis {
  const {
    asset,
    candles,
    timeframeSeconds,
    durationMinutes,
    minConfidence,
    serverTimestampSec,
    commandCandleThresholds = DEFAULT_COMMAND_CANDLE_THRESHOLDS,
  } = params;
  const sorted = [...candles].sort((a, b) => a.from - b.from);
  const lastCandle = sorted[sorted.length - 1];

  const refNowSec = serverTimestampSec ?? Math.floor(Date.now() / 1000);
  const lastAgeSec = lastCandle ? Math.abs(refNowSec - lastCandle.from) : Infinity;
  // Consider candles fresh if latest candle is within 3.5x timeframe (allows slight broker delay)
  const dataFresh = Boolean(lastCandle) && sorted.length >= 40 && lastAgeSec <= timeframeSeconds * 3.5;

  if (sorted.length < 40 || !lastCandle) {
    const fallbackPrice = lastCandle?.close ?? 0;
    return {
      asset,
      timeframeSeconds,
      durationMinutes,
      timestamp: Date.now(),
      dataFresh: false,
      entryPrice: fallbackPrice,
      direction: 'AGUARDAR',
      confidenceScore: 0,
      confirmedIndicators: [],
      rejectionReasons: ['Histórico insuficiente de velas reais (mínimo 40 velas necessárias).'],
      breakdown: [],
      indicators: {
        ema9: fallbackPrice,
        ema21: fallbackPrice,
        rsi14: 50,
        macdLine: 0,
        macdSignal: 0,
        macdHistogram: 0,
        bbUpper: fallbackPrice,
        bbMiddle: fallbackPrice,
        bbLower: fallbackPrice,
        bbBandwidthPercent: 0,
        atr14: 0,
        supportLevel: lastCandle?.min ?? 0,
        resistanceLevel: lastCandle?.max ?? 0,
        trend: 'LATERAL',
        structure: 'Dados insuficientes',
        volatilityState: 'BAIXA',
      },
      priceAction: emptyPriceAction(fallbackPrice),
      commandCandle: emptyCommandCandle(lastCandle),
      logicaDoPreco: emptyLogicaDoPreco(lastCandle),
    };
  }

  const closes = sorted.map((c) => c.close);
  const ema9Series = calcEMA(closes, 9);
  const ema21Series = calcEMA(closes, 21);
  const ema9 = ema9Series[ema9Series.length - 1];
  const ema21 = ema21Series[ema21Series.length - 1];

  const rsi14 = calcRSI(closes, 14);
  const macd = calcMACD(closes);
  const bb = calcBollinger(closes, 20, 2);
  const atr14 = calcATR(sorted, 14);
  const price = lastCandle.close;

  const atrPct = price > 0 ? (atr14 / price) * 100 : 0;
  const currentRange = lastCandle.max - lastCandle.min;
  let volatilityState: IndicatorSnapshot['volatilityState'] = 'IDEAL';
  if (bb.bandwidthPercent < 0.012 || atrPct < 0.0018) {
    volatilityState = 'BAIXA';
  } else if (atr14 > 0 && currentRange > atr14 * 3.2) {
    volatilityState = 'EXTREMA';
  }

  // Primary Brain: Price Action + Liquidity + SMC + 10-step Binary Decision Gate
  const paResult = analyzePriceAction({
    candles: sorted,
    atr: atr14,
    timeframeSeconds,
    durationMinutes,
    auxEma9: ema9,
    auxEma21: ema21,
    auxRsi14: rsi14,
    auxMacdHist: macd.histogram,
    volatilityState,
    dataFresh,
    minConfidence,
  });

  const { priceAction } = paResult;

  // Integrated Brain: VELA DE COMANDO (Models A, B, C)
  const commandCandle = evaluateCommandCandleModule({
    candles: sorted,
    atr: atr14,
    timeframeSeconds,
    durationMinutes,
    volatilityState,
    dataFresh,
    priceAction,
    thresholds: commandCandleThresholds,
  });

  // Reconcile combined binary decision without allowing contradictions or safety bypasses
  let finalDirection: TradeDirection | 'AGUARDAR' = paResult.direction;
  let finalConfidence = paResult.confidenceScore;
  const confirmedIndicators = [...paResult.confirmedReasons];
  const rejectionReasons = [...paResult.rejectionReasons];

  const directConflict =
    paResult.direction !== 'AGUARDAR' &&
    commandCandle.decision !== 'AGUARDAR' &&
    paResult.direction !== commandCandle.decision;

  const commandBlocksEntry = commandCandle.missingConfirmations.some(
    (m) =>
      m.includes('Entrada bloqueada por') ||
      m.includes('Contradição') ||
      !commandCandle.expirationCompatible,
  );

  if (directConflict) {
    finalDirection = 'AGUARDAR';
    finalConfidence = Math.min(paResult.confidenceScore, 55);
    rejectionReasons.unshift(
      `Conflito entre Price Action (${paResult.direction}) e Vela de Comando (${commandCandle.decision}) — NÃO ENTRAR.`,
    );
  } else if (commandCandle.decision !== 'AGUARDAR' && paResult.direction === commandCandle.decision) {
    finalDirection = commandCandle.decision;
    finalConfidence = Math.min(
      100,
      Math.round(paResult.confidenceScore * 0.55 + commandCandle.confidenceContribution * 0.45 + 8),
    );
    confirmedIndicators.unshift(
      `Vela de Comando (${commandCandle.operationModelLabel}): ${commandCandle.explanation}`,
    );
  } else if (commandCandle.decision !== 'AGUARDAR' && paResult.direction === 'AGUARDAR') {
    const cmdDir = commandCandle.decision;
    const isReversal = commandCandle.operationModel === 'MODELO_C_REVERSAO';
    const structuralConflict =
      !isReversal &&
      ((cmdDir === 'CALL' && priceAction.marketState === 'TENDÊNCIA DE BAIXA') ||
        (cmdDir === 'PUT' && priceAction.marketState === 'TENDÊNCIA DE ALTA'));
    const blockedByFakeout = !isReversal && priceAction.fakeoutDetected;

    if (
      dataFresh &&
      volatilityState === 'IDEAL' &&
      commandCandle.expirationCompatible &&
      !structuralConflict &&
      !blockedByFakeout
    ) {
      const combined = Math.min(
        100,
        Math.round(commandCandle.confidenceContribution * 0.72 + paResult.confidenceScore * 0.28),
      );
      if (combined >= minConfidence) {
        finalDirection = cmdDir;
        finalConfidence = combined;
        confirmedIndicators.unshift(
          `Vela de Comando (${commandCandle.operationModelLabel}): ${commandCandle.presentConfirmations.join(' · ')}`,
        );
        rejectionReasons.length = 0;
        priceAction.explanation.decisionSummary = commandCandle.explanation;
      } else {
        finalConfidence = combined;
        rejectionReasons.unshift(
          `Vela de Comando (${commandCandle.operationModelLabel}) com confluência ${combined}/100 abaixo do mínimo (${minConfidence}/100).`,
        );
      }
    }
  } else if (paResult.direction !== 'AGUARDAR' && commandCandle.decision === 'AGUARDAR') {
    if (commandBlocksEntry || !dataFresh || volatilityState !== 'IDEAL') {
      finalDirection = 'AGUARDAR';
      finalConfidence = Math.min(paResult.confidenceScore, 60);
      rejectionReasons.unshift(
        commandCandle.missingConfirmations[0] || 'Vela de Comando bloqueou entrada por falta de contexto/barreira.',
      );
      priceAction.explanation.decisionSummary = `NÃO ENTRAR: ${rejectionReasons[0]}`;
    }
  }

  // Integrated Brain: CÉREBRO — A LÓGICA DO PREÇO (Módulos 1–18, candles fechados)
  const logicaDoPreco = evaluateLogicaDoPreco({
    candles: sorted,
    atr: atr14,
    timeframeSeconds,
    durationMinutes,
    marketState: priceAction.marketState,
    dataFresh,
    volatilityState,
    minConfidence,
    serverTimestampSec,
  });

  // Reconcile Ebook Brain (LogicaDoPreco) with PriceAction & CommandCandle
  const logicFinalRateBlock =
    logicaDoPreco.finalRateCandle.detected &&
    logicaDoPreco.finalRateCandle.candleTime === logicaDoPreco.lastClosedCandleTime;
  const logicDirectClash =
    finalDirection !== 'AGUARDAR' &&
    logicaDoPreco.decision !== 'AGUARDAR' &&
    logicaDoPreco.decision !== finalDirection;

  if (logicDirectClash) {
    finalDirection = 'AGUARDAR';
    finalConfidence = Math.min(finalConfidence, 55);
    rejectionReasons.unshift(
      `Conflito entre Cérebro A Lógica do Preço (${logicaDoPreco.decision}) e leitura anterior — AGUARDAR.`,
    );
  } else if (finalDirection !== 'AGUARDAR' && logicFinalRateBlock) {
    finalDirection = 'AGUARDAR';
    finalConfidence = Math.min(finalConfidence, 60);
    rejectionReasons.unshift(
      'Vela Final de Taxa encerrou o último candle fechado — aguardar confirmação da nova posição (Módulo 3).',
    );
  } else if (finalDirection === 'AGUARDAR' && logicaDoPreco.decision !== 'AGUARDAR') {
    finalDirection = logicaDoPreco.decision;
    finalConfidence = Math.max(finalConfidence, logicaDoPreco.confidenceScore);
    const confluencesList =
      logicaDoPreco.decision === 'CALL'
        ? logicaDoPreco.confluencesBull
        : logicaDoPreco.confluencesBear;
    confirmedIndicators.unshift(
      `Lógica do Preço (${logicaDoPreco.marketCycleLabel}): ${confluencesList.slice(0, 3).join(' · ')}`,
    );
    rejectionReasons.length = 0;
    priceAction.explanation.decisionSummary = logicaDoPreco.explanation;
  } else if (finalDirection !== 'AGUARDAR' && logicaDoPreco.decision === finalDirection) {
    finalConfidence = Math.min(100, Math.round(finalConfidence * 0.6 + logicaDoPreco.confidenceScore * 0.4 + 6));
    confirmedIndicators.unshift(
      `Confluência Lógica do Preço (${logicaDoPreco.marketCycleLabel}): ${logicaDoPreco.explanation}`,
    );
  }

  const supportZone = priceAction.keyZones.find((z) => z.kind === 'DEMAND' || z.kind === 'SUPPORT');
  const resistanceZone = priceAction.keyZones.find((z) => z.kind === 'SUPPLY' || z.kind === 'RESISTANCE');

  const trend: IndicatorSnapshot['trend'] =
    priceAction.marketState === 'TENDÊNCIA DE ALTA'
      ? 'ALTA'
      : priceAction.marketState === 'TENDÊNCIA DE BAIXA'
      ? 'BAIXA'
      : 'LATERAL';

  const indicators: IndicatorSnapshot = {
    ema9,
    ema21,
    rsi14,
    macdLine: macd.macdLine,
    macdSignal: macd.signalLine,
    macdHistogram: macd.histogram,
    bbUpper: bb.upper,
    bbMiddle: bb.middle,
    bbLower: bb.lower,
    bbBandwidthPercent: bb.bandwidthPercent,
    atr14,
    supportLevel: supportZone?.midpoint ?? priceAction.nearestSSL ?? lastCandle.min,
    resistanceLevel: resistanceZone?.midpoint ?? priceAction.nearestBSL ?? lastCandle.max,
    trend,
    structure: `${priceAction.marketState} (${priceAction.structureTag})`,
    volatilityState,
  };

  // Map key weighted breakdown for UI summary from the Price Action checks + Command Candle + Lógica do Preço
  const weights = [18, 10, 18, 12, 12, 14, 8, 8, 0, 0];
  const breakdown: ConfidenceBreakdownItem[] = priceAction.decisionChecks.map((chk, idx) => ({
    criterion: `${chk.step}. ${chk.question.replace('?', '')}`,
    weight: weights[idx] ?? 0,
    passed: chk.passed,
    detail: chk.answer,
  }));
  breakdown.push({
    criterion: '11. Módulo Vela de Comando (Modelos A/B/C)',
    weight: 25,
    passed: commandCandle.decision !== 'AGUARDAR',
    detail: `${commandCandle.operationModelLabel} · ${commandCandle.metrics.strengthLabel} (${commandCandle.metrics.bodyPercent}%)`,
  });
  breakdown.push({
    criterion: '12. Cérebro A Lógica do Preço (Pavios, Lotes e Defesas)',
    weight: 30,
    passed: logicaDoPreco.decision !== 'AGUARDAR',
    detail: `${logicaDoPreco.marketCycleLabel} · ${logicaDoPreco.decisionStage} (${logicaDoPreco.confidenceScore}/100)`,
  });
  breakdown.push({
    criterion: '13. Padrão de Primeiro Registo (A Lógica do Preço)',
    weight: 22,
    passed: logicaDoPreco.firstRecord.decision !== 'AGUARDAR',
    detail: `${logicaDoPreco.firstRecord.statusLabel} · ${logicaDoPreco.firstRecord.decisionLabel}`,
  });
  breakdown.push({
    criterion: '14. Motor de Dupla Posição (A Lógica do Preço)',
    weight: 18,
    passed: logicaDoPreco.doublePositionDetail.decision !== 'AGUARDAR',
    detail: `${logicaDoPreco.doublePositionDetail.identified ? `${logicaDoPreco.doublePositionDetail.type} (${logicaDoPreco.doublePositionDetail.nextCandleReading})` : 'Sem Dupla Posição'} · ${logicaDoPreco.doublePositionDetail.decision}`,
  });

  return {
    asset,
    timeframeSeconds,
    durationMinutes,
    timestamp: Date.now(),
    dataFresh,
    entryPrice: price,
    direction: finalDirection,
    confidenceScore: finalConfidence,
    confirmedIndicators,
    rejectionReasons: finalDirection === 'AGUARDAR' ? rejectionReasons : [],
    breakdown,
    indicators,
    priceAction,
    commandCandle,
    logicaDoPreco,
  };
}
