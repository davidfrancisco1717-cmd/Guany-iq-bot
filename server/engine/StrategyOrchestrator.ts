import type {
  Candle,
  CommandCandleAnalysis,
  ConcreteStrategyId,
  DecisionCheckItem,
  IndicatorSnapshot,
  LogicaDoPrecoSnapshot,
  PriceActionSnapshot,
  StrategyCandidateResult,
  StrategyId,
  TradeDirection,
  WyckoffEvent,
  WyckoffPhase,
  WyckoffSnapshot,
} from '../../shared/types.ts';

export function evaluateWyckoff(params: {
  candles: Candle[];
  priceAction: PriceActionSnapshot;
  atr: number;
}): WyckoffSnapshot {
  const { candles, priceAction, atr } = params;
  if (candles.length < 25) {
    return {
      phase: 'INDEFINIDO',
      phaseLabel: 'Indefinido',
      event: 'NENHUM',
      eventLabel: 'Sem evento Wyckoff claro',
      rangeHigh: null,
      rangeLow: null,
      bias: 'NEUTRO',
      volumeConfirmed: false,
      summary: 'Velas insuficientes para classificação de fases Wyckoff.',
    };
  }

  const recent = candles.slice(-24);
  const prior = candles.slice(-45, -18);
  const last = recent[recent.length - 1];
  const prev = recent[recent.length - 2];

  const baseWindow = recent.slice(0, -3);
  const rangeHigh = Math.max(...baseWindow.map((c) => c.max));
  const rangeLow = Math.min(...baseWindow.map((c) => c.min));
  const rangeSpan = Math.max(rangeHigh - rangeLow, atr * 0.5, 1e-9);

  const priorMean =
    prior.length > 0 ? prior.reduce((s, c) => s + c.close, 0) / prior.length : rangeLow;
  const recentMean = baseWindow.reduce((s, c) => s + c.close, 0) / Math.max(1, baseWindow.length);
  const cameFromDowntrend = priorMean > recentMean + atr * 0.4;
  const cameFromUptrend = priorMean < recentMean - atr * 0.4;

  const avgVol =
    recent.slice(0, -1).reduce((s, c) => s + (c.volume > 0 ? c.volume : 0), 0) /
    Math.max(1, recent.length - 1);
  const volumeConfirmed = avgVol > 0 && last.volume >= avgVol * 1.15;

  const body = Math.abs(last.close - last.open);
  const candleSpan = Math.max(last.max - last.min, 1e-9);
  const bullCandle = last.close > last.open && body / candleSpan >= 0.42;
  const bearCandle = last.close < last.open && body / candleSpan >= 0.42;

  let phase: WyckoffPhase = 'INDEFINIDO';
  if (priceAction.marketState === 'TENDÊNCIA DE ALTA') {
    phase = 'TENDENCIA_MARKUP';
  } else if (priceAction.marketState === 'TENDÊNCIA DE BAIXA') {
    phase = 'TENDENCIA_MARKDOWN';
  } else if (cameFromDowntrend) {
    phase = 'ACUMULACAO';
  } else if (cameFromUptrend) {
    phase = 'DISTRIBUICAO';
  } else {
    phase = priceAction.rangePositionPercent <= 50 ? 'ACUMULACAO' : 'DISTRIBUICAO';
  }

  let event: WyckoffEvent = 'NENHUM';
  let bias: WyckoffSnapshot['bias'] = 'NEUTRO';

  // Spring: wick sweeps below rangeLow & closes back inside/above
  if (
    (last.min < rangeLow - atr * 0.05 || prev.min < rangeLow - atr * 0.05) &&
    last.close > rangeLow &&
    bullCandle
  ) {
    event = 'SPRING';
    bias = 'ALTA';
    if (phase !== 'TENDENCIA_MARKUP') phase = 'ACUMULACAO';
  } else if (
    // Upthrust: wick sweeps above rangeHigh & closes back inside/below
    (last.max > rangeHigh + atr * 0.05 || prev.max > rangeHigh + atr * 0.05) &&
    last.close < rangeHigh &&
    bearCandle
  ) {
    event = 'UPTHRUST';
    bias = 'BAIXA';
    if (phase !== 'TENDENCIA_MARKDOWN') phase = 'DISTRIBUICAO';
  } else if (
    // Sign of Strength (SOS): clean close above rangeHigh
    last.close > rangeHigh &&
    bullCandle &&
    body >= atr * 0.5
  ) {
    event = 'SOS';
    bias = 'ALTA';
    phase = 'TENDENCIA_MARKUP';
  } else if (
    // Sign of Weakness (SOW): clean close below rangeLow
    last.close < rangeLow &&
    bearCandle &&
    body >= atr * 0.5
  ) {
    event = 'SOW';
    bias = 'BAIXA';
    phase = 'TENDENCIA_MARKDOWN';
  } else if (
    // Secondary Test near range extreme
    Math.abs(last.min - rangeLow) <= rangeSpan * 0.18 &&
    bullCandle &&
    phase === 'ACUMULACAO'
  ) {
    event = 'TEST';
    bias = 'ALTA';
  } else if (
    Math.abs(last.max - rangeHigh) <= rangeSpan * 0.18 &&
    bearCandle &&
    phase === 'DISTRIBUICAO'
  ) {
    event = 'TEST';
    bias = 'BAIXA';
  }

  const phaseLabels: Record<WyckoffPhase, string> = {
    ACUMULACAO: 'Fase de Acumulação (Wyckoff)',
    DISTRIBUICAO: 'Fase de Distribuição (Wyckoff)',
    TENDENCIA_MARKUP: 'Fase de Alta / Markup (Wyckoff)',
    TENDENCIA_MARKDOWN: 'Fase de Baixa / Markdown (Wyckoff)',
    INDEFINIDO: 'Transição / Sem fase Wyckoff definida',
  };

  const eventLabels: Record<WyckoffEvent, string> = {
    SPRING: 'Spring (captura de liquidez inferior e rejeição)',
    UPTHRUST: 'Upthrust (captura de liquidez superior e rejeição)',
    SOS: 'SOS — Sign of Strength (rompimento comprador)',
    SOW: 'SOW — Sign of Weakness (rompimento vendedor)',
    TEST: 'Teste secundário na extremidade da estrutura',
    NENHUM: 'Sem evento de gatilho Wyckoff no fecho atual',
  };

  return {
    phase,
    phaseLabel: phaseLabels[phase],
    event,
    eventLabel: eventLabels[event],
    rangeHigh,
    rangeLow,
    bias,
    volumeConfirmed,
    summary: `${phaseLabels[phase]} · ${eventLabels[event]}${volumeConfirmed ? ' · Volume confirmado' : ''}`,
  };
}

export function evaluateAllStrategies(params: {
  candles: Candle[];
  priceAction: PriceActionSnapshot;
  priceActionDirection: TradeDirection | 'AGUARDAR';
  priceActionScore: number;
  indicators: IndicatorSnapshot;
  commandCandle: CommandCandleAnalysis;
  logicaDoPreco: LogicaDoPrecoSnapshot;
  wyckoff: WyckoffSnapshot;
  dataFresh: boolean;
  minConfidence: number;
  timeframeSeconds: number;
  durationMinutes: number;
  preferredStrategy?: StrategyId;
  strategyMemoryBonus?: Partial<Record<ConcreteStrategyId, number>>;
}): {
  selected: StrategyCandidateResult;
  candidates: StrategyCandidateResult[];
  decisionChecks11: DecisionCheckItem[];
  finalDirection: TradeDirection | 'AGUARDAR';
  finalConfidence: number;
  confirmedIndicators: string[];
  rejectionReasons: string[];
} {
  const {
    candles,
    priceAction,
    priceActionDirection,
    priceActionScore,
    indicators,
    commandCandle,
    logicaDoPreco,
    wyckoff,
    dataFresh,
    minConfidence,
    timeframeSeconds,
    durationMinutes,
    preferredStrategy = 'AUTO',
    strategyMemoryBonus = {},
  } = params;

  const last = candles[candles.length - 1];
  const price = last.close;
  const volOk = indicators.volatilityState === 'IDEAL';
  const finalRateBlocking =
    logicaDoPreco.finalRateCandle.detected &&
    logicaDoPreco.finalRateCandle.candleTime === logicaDoPreco.lastClosedCandleTime;

  const candidates: StrategyCandidateResult[] = [];

  // 1. LOGICA_DO_PRECO
  {
    const dec = logicaDoPreco.decision;
    const confList =
      dec === 'CALL'
        ? logicaDoPreco.confluencesBull
        : dec === 'PUT'
          ? logicaDoPreco.confluencesBear
          : logicaDoPreco.confluencesBull.length >= logicaDoPreco.confluencesBear.length
            ? logicaDoPreco.confluencesBull
            : logicaDoPreco.confluencesBear;
    const valid =
      dataFresh &&
      volOk &&
      (dec === 'CALL' || dec === 'PUT') &&
      logicaDoPreco.confidenceScore >= minConfidence;
    candidates.push({
      strategyId: 'LOGICA_DO_PRECO',
      strategyName: 'A Lógica do Preço',
      direction: valid ? dec : 'AGUARDAR',
      confidenceScore: logicaDoPreco.confidenceScore,
      valid,
      identification: `Ciclo ${logicaDoPreco.marketCycleLabel} · Lotes (${logicaDoPreco.activeLots.length}) · Defesas (${logicaDoPreco.buyerDefenses.length + logicaDoPreco.sellerDefenses.length})`,
      confirmation: confList.slice(0, 2).join(' + ') || 'Aguardar conexão lote/defesa',
      entryCriteria: logicaDoPreco.timingNote,
      invalidationCriteria:
        logicaDoPreco.conflicts[0] || 'Travamento em defesa contrária ou Vela Final de Taxa ativa.',
      riskNote: `Expiração ${durationMinutes}m · Volatilidade ${indicators.volatilityState}`,
      reason: valid ? logicaDoPreco.explanation : (logicaDoPreco.conflicts[0] || logicaDoPreco.explanation),
      confirmCount: confList.length,
    });
  }

  // 2. PRIMEIRO_REGISTO
  {
    const fr = logicaDoPreco.firstRecord;
    const valid =
      dataFresh &&
      volOk &&
      !finalRateBlocking &&
      (fr.decision === 'CALL' || fr.decision === 'PUT') &&
      fr.confluencesFound.length >= 2;
    const score = valid
      ? Math.min(95, 68 + fr.confluencesFound.length * 6)
      : fr.identified
        ? 52
        : 20;
    candidates.push({
      strategyId: 'PRIMEIRO_REGISTO',
      strategyName: 'Primeiro Registo',
      direction: valid ? fr.decision : 'AGUARDAR',
      confidenceScore: score,
      valid,
      identification: fr.activeRecord
        ? `${fr.statusLabel} (${fr.activeRecord.direction} em ${fr.activeRecord.openPrice.toFixed(5)})`
        : 'Sem Primeiro Registo ativo próximo',
      confirmation: fr.confluencesFound.join(' · ') || fr.returnAnalysis.summary,
      entryCriteria: 'Retorno ao Primeiro Registo com defesa ou recuperação confirmada em vela fechada.',
      invalidationCriteria: fr.contradictions[0] || 'Rompimento limpo da região sem reação defensiva.',
      riskNote: `Distância ATR: ${fr.returnAnalysis.distanceToRegionAtr.toFixed(2)}`,
      reason: valid ? fr.decisionReason : (fr.contradictions[0] || fr.returnAnalysis.summary),
      confirmCount: fr.confluencesFound.length,
    });
  }

  // 3. DUPLA_POSICAO
  {
    const dp = logicaDoPreco.doublePositionDetail;
    const valid =
      dataFresh &&
      volOk &&
      !finalRateBlocking &&
      (dp.decision === 'CALL' || dp.decision === 'PUT') &&
      dp.confluencesFound.length >= 2;
    const score = valid
      ? Math.min(94, 67 + dp.confluencesFound.length * 6)
      : dp.identified
        ? 50
        : 18;
    candidates.push({
      strategyId: 'DUPLA_POSICAO',
      strategyName: 'Dupla Posição',
      direction: valid ? dp.decision : 'AGUARDAR',
      confidenceScore: score,
      valid,
      identification: dp.identified
        ? `Dupla Posição ${dp.type} (${dp.scenario}) · ${dp.defenseIdentified}`
        : 'Sem padrão de Dupla Posição identificado',
      confirmation: dp.confluencesFound.join(' · ') || dp.nextCandleReading,
      entryCriteria: 'Fechamento dentro do pavio anterior com interesse alinhado e quebra/conexão de defesa.',
      invalidationCriteria: dp.contradictions[0] || 'Travamento em defesa contrária na ponta do pavio.',
      riskNote: dp.relevantLiquidity || 'Liquidez em avaliação',
      reason: valid ? dp.explanation : (dp.contradictions[0] || dp.explanation),
      confirmCount: dp.confluencesFound.length,
    });
  }

  // 4. VELA_DE_COMANDO
  {
    const cmdDir = commandCandle.decision;
    const valid =
      dataFresh &&
      volOk &&
      !finalRateBlocking &&
      (cmdDir === 'CALL' || cmdDir === 'PUT') &&
      commandCandle.expirationCompatible &&
      commandCandle.confidenceContribution >= minConfidence;
    candidates.push({
      strategyId: 'VELA_DE_COMANDO',
      strategyName: 'Vela de Comando',
      direction: valid ? cmdDir : 'AGUARDAR',
      confidenceScore: commandCandle.confidenceContribution,
      valid,
      identification: `${commandCandle.operationModelLabel} · ${commandCandle.metrics.strengthLabel} (${commandCandle.metrics.bodyPercent}%)`,
      confirmation: commandCandle.presentConfirmations.join(' · ') || 'Sem confirmações suficientes',
      entryCriteria: `Entrada em ${durationMinutes}m com corpo dominante e pavio contrário controlado.`,
      invalidationCriteria: commandCandle.missingConfirmations[0] || 'Contradição estrutural ou exaustão anómala.',
      riskNote: commandCandle.timeframeAssessment,
      reason: valid ? commandCandle.explanation : (commandCandle.missingConfirmations[0] || commandCandle.explanation),
      confirmCount: commandCandle.presentConfirmations.length,
    });
  }

  // 5. SMC_ESTRUTURA_LIQUIDEZ
  {
    const smcValid =
      dataFresh &&
      volOk &&
      (priceActionDirection === 'CALL' || priceActionDirection === 'PUT') &&
      priceActionScore >= minConfidence;
    const bullSignals =
      (priceAction.bosDirection === 'ALTA' || priceAction.chochDirection === 'ALTA') &&
      priceAction.candleReading.bias === 'ALTA';
    const bearSignals =
      (priceAction.bosDirection === 'BAIXA' || priceAction.chochDirection === 'BAIXA') &&
      priceAction.candleReading.bias === 'BAIXA';
    const dir: TradeDirection | 'AGUARDAR' = smcValid
      ? priceActionDirection
      : bullSignals && !bearSignals
        ? 'CALL'
        : bearSignals && !bullSignals
          ? 'PUT'
          : 'AGUARDAR';
    candidates.push({
      strategyId: 'SMC_ESTRUTURA_LIQUIDEZ',
      strategyName: 'Estrutura & Liquidez SMC',
      direction: smcValid ? dir : 'AGUARDAR',
      confidenceScore: priceActionScore,
      valid: smcValid,
      identification: `${priceAction.marketState} (${priceAction.structureTag}) · Sweep: ${priceAction.liquiditySweepDetected}`,
      confirmation: priceAction.explanation.testedZone,
      entryCriteria: 'BOS/CHoCH + zona OB/FVG/POI ou sweep de liquidez com confirmação de vela.',
      invalidationCriteria: 'Liquidez contrária imediata sem espaço livre (R:R desfavorável).',
      riskNote: `Zona ${priceAction.premiumDiscountZone} (${priceAction.rangePositionPercent}%)`,
      reason: smcValid
        ? priceAction.explanation.decisionSummary
        : priceAction.explanation.decisionSummary,
      confirmCount: priceAction.decisionChecks.filter((c) => c.passed).length,
    });
  }

  // 6. ROMPIMENTO_RETESTE
  {
    const hasBreakoutRetest =
      priceAction.retestDetected &&
      (priceAction.bosDirection !== 'NENHUM' || priceAction.trendlineState !== 'SEM LINHA CLARA') &&
      priceAction.candleReading.bias !== 'NEUTRO';
    const brDir: TradeDirection | 'AGUARDAR' = hasBreakoutRetest
      ? priceAction.candleReading.bias === 'ALTA'
        ? 'CALL'
        : 'PUT'
      : 'AGUARDAR';
    const alignedWithStruct =
      (brDir === 'CALL' && priceAction.marketState !== 'TENDÊNCIA DE BAIXA') ||
      (brDir === 'PUT' && priceAction.marketState !== 'TENDÊNCIA DE ALTA');
    const score = hasBreakoutRetest && alignedWithStruct ? Math.min(92, Math.max(72, priceActionScore + 4)) : 40;
    const valid = dataFresh && volOk && hasBreakoutRetest && alignedWithStruct && score >= minConfidence;
    candidates.push({
      strategyId: 'ROMPIMENTO_RETESTE',
      strategyName: 'Rompimento & Reteste',
      direction: valid ? brDir : 'AGUARDAR',
      confidenceScore: score,
      valid,
      identification: `Reteste: ${priceAction.retestDetected ? 'Sim' : 'Não'} · BOS: ${priceAction.bosDirection}`,
      confirmation: `${priceAction.candleReading.name} após reteste em zona rompida`,
      entryCriteria: 'Rompimento prévio seguido de reteste limpo e vela de rejeição na direção rompida.',
      invalidationCriteria: 'Falso rompimento com retorno fechado para dentro da zona anterior.',
      riskNote: `Espaço livre e volatilidade ${indicators.volatilityState}`,
      reason: valid
        ? `Rompimento e reteste validado em ${brDir} (${priceAction.candleReading.name}).`
        : 'Sem sequência completa de rompimento + reteste + rejeição confirmada.',
      confirmCount: valid ? 4 : 1,
    });
  }

  // 7. TENDENCIA_CONFIRMACAO
  {
    const upTrend =
      priceAction.marketState === 'TENDÊNCIA DE ALTA' &&
      indicators.ema9 > indicators.ema21 &&
      indicators.macdHistogram > 0 &&
      indicators.rsi14 >= 45 &&
      indicators.rsi14 <= 72 &&
      priceAction.candleReading.bias === 'ALTA' &&
      !priceAction.candleReading.momentumNote.includes('exaustão');
    const downTrend =
      priceAction.marketState === 'TENDÊNCIA DE BAIXA' &&
      indicators.ema9 < indicators.ema21 &&
      indicators.macdHistogram < 0 &&
      indicators.rsi14 <= 55 &&
      indicators.rsi14 >= 28 &&
      priceAction.candleReading.bias === 'BAIXA' &&
      !priceAction.candleReading.momentumNote.includes('exaustão');

    const tDir: TradeDirection | 'AGUARDAR' = upTrend ? 'CALL' : downTrend ? 'PUT' : 'AGUARDAR';
    let tScore = 35;
    let tConfirmCount = 0;
    if (upTrend || downTrend) {
      tConfirmCount = 4;
      tScore = 76;
      if (priceAction.bosDirection !== 'NENHUM') {
        tScore += 8;
        tConfirmCount += 1;
      }
      if (priceAction.candleReading.bodyPercent >= 58) {
        tScore += 6;
        tConfirmCount += 1;
      }
      if (commandCandle.commandCandleDetected && commandCandle.identifiedDirection === tDir) {
        tScore += 6;
      }
      tScore = Math.min(95, tScore);
    }
    const valid = dataFresh && volOk && !finalRateBlocking && tDir !== 'AGUARDAR' && tScore >= minConfidence;
    candidates.push({
      strategyId: 'TENDENCIA_CONFIRMACAO',
      strategyName: 'Tendência & Confirmação',
      direction: valid ? tDir : 'AGUARDAR',
      confidenceScore: tScore,
      valid,
      identification: `${priceAction.marketState} (${priceAction.structureTag}) · EMA9/21 + MACD + RSI(${indicators.rsi14.toFixed(1)})`,
      confirmation: `${priceAction.candleReading.name} (${priceAction.candleReading.bodyPercent}% corpo)`,
      entryCriteria: 'Tendência estrutural alinhada a EMA9>EMA21 (ou <), MACD favorável e vela impulsiva sem exaustão.',
      invalidationCriteria: 'Sobrecompra/sobrevenda extrema, exaustão de pavio ou vela contra a tendência.',
      riskNote: `RSI ${indicators.rsi14.toFixed(1)} · Volatilidade ${indicators.volatilityState}`,
      reason: valid
        ? `Tendência ${indicators.trend} confirmada por estrutura (${priceAction.structureTag}), EMAs, MACD e fecho de vela em ${tDir}.`
        : 'Tendência ou indicadores auxiliares sem alinhamento completo para entrada.',
      confirmCount: tConfirmCount,
    });
  }

  // 8. WYCKOFF
  {
    const wBiasDir: TradeDirection | 'AGUARDAR' =
      wyckoff.bias === 'ALTA' ? 'CALL' : wyckoff.bias === 'BAIXA' ? 'PUT' : 'AGUARDAR';
    const wAligned =
      wyckoff.event !== 'NENHUM' &&
      wBiasDir !== 'AGUARDAR' &&
      ((wBiasDir === 'CALL' && priceAction.candleReading.bias === 'ALTA') ||
        (wBiasDir === 'PUT' && priceAction.candleReading.bias === 'BAIXA'));
    let wScore = wAligned ? 74 : wyckoff.event !== 'NENHUM' ? 56 : 25;
    if (wAligned && (wyckoff.event === 'SPRING' || wyckoff.event === 'UPTHRUST')) wScore += 10;
    if (wAligned && wyckoff.volumeConfirmed) wScore += 8;
    wScore = Math.min(96, wScore);
    const valid = dataFresh && volOk && wAligned && wScore >= minConfidence;
    candidates.push({
      strategyId: 'WYCKOFF',
      strategyName: 'Leitura Wyckoff',
      direction: valid ? wBiasDir : 'AGUARDAR',
      confidenceScore: wScore,
      valid,
      identification: wyckoff.summary,
      confirmation: `${wyckoff.eventLabel} + ${priceAction.candleReading.name}`,
      entryCriteria: 'Spring/Test em Acumulação (CALL) ou Upthrust/Test em Distribuição (PUT) ou SOS/SOW com força.',
      invalidationCriteria: 'Retorno sem rejeição ou volume ausente contra estrutura dominante.',
      riskNote: `Range Wyckoff: ${wyckoff.rangeLow?.toFixed(5) ?? '—'} a ${wyckoff.rangeHigh?.toFixed(5) ?? '—'}`,
      reason: valid ? `${wyckoff.summary} confirmado em ${wBiasDir}.` : wyckoff.summary,
      confirmCount: valid ? (wyckoff.volumeConfirmed ? 4 : 3) : 1,
    });
  }

  // Rank candidates considering historical memory bonus (bounded +-6 pts) without lowering risk safety
  const rankedCandidates = [...candidates].sort((a, b) => {
    const scoreA = (a.valid ? 1000 : 0) + a.confidenceScore + Math.max(-6, Math.min(6, strategyMemoryBonus[a.strategyId] ?? 0));
    const scoreB = (b.valid ? 1000 : 0) + b.confidenceScore + Math.max(-6, Math.min(6, strategyMemoryBonus[b.strategyId] ?? 0));
    return scoreB - scoreA;
  });

  // Respect explicit preferredStrategy if chosen; otherwise pick top valid strategy (or top candidate for diagnostics)
  let selected: StrategyCandidateResult;
  if (preferredStrategy !== 'AUTO') {
    selected = candidates.find((c) => c.strategyId === preferredStrategy) ?? rankedCandidates[0];
  } else {
    selected = rankedCandidates[0];
  }

  // Direct contradiction protection: check if valid CALL and valid PUT strategies exist simultaneously with narrow score diff
  const validCalls = candidates.filter((c) => c.valid && c.direction === 'CALL');
  const validPuts = candidates.filter((c) => c.valid && c.direction === 'PUT');
  const bestCallScore = validCalls.reduce((m, c) => Math.max(m, c.confidenceScore), 0);
  const bestPutScore = validPuts.reduce((m, c) => Math.max(m, c.confidenceScore), 0);
  const crossStrategyTieConflict =
    validCalls.length > 0 && validPuts.length > 0 && Math.abs(bestCallScore - bestPutScore) < 8;

  const finalDirection: TradeDirection | 'AGUARDAR' =
    selected.valid && !crossStrategyTieConflict ? selected.direction : 'AGUARDAR';
  const finalConfidence = crossStrategyTieConflict
    ? Math.min(selected.confidenceScore, 55)
    : selected.confidenceScore;

  // Build 11-Question Decision Check
  const decisionChecks11: DecisionCheckItem[] = [
    {
      step: 1,
      question: '1. Os dados de velas estão atualizados e completos?',
      answer: dataFresh ? `${candles.length} velas reais em tempo real` : 'Velas atrasadas ou insuficientes',
      passed: dataFresh,
    },
    {
      step: 2,
      question: '2. A estrutura do mercado e fase Wyckoff estão definidas?',
      answer: `${priceAction.marketState} (${priceAction.structureTag}) · ${wyckoff.phaseLabel}`,
      passed:
        priceAction.marketState !== 'CONSOLIDAÇÃO' ||
        wyckoff.event !== 'NENHUM' ||
        logicaDoPreco.marketCycle !== 'ACUMULADO_DOJI',
    },
    {
      step: 3,
      question: '3. O preço está numa zona estratégica (POI/OB/FVG/Lote)?',
      answer: priceAction.explanation.testedZone,
      passed:
        priceAction.orderBlocks.length > 0 ||
        priceAction.fairValueGaps.length > 0 ||
        priceAction.keyZones.length > 0 ||
        logicaDoPreco.activeLots.length > 0,
    },
    {
      step: 4,
      question: '4. Há leitura ou captura de liquidez (Sweep / Spring / Upthrust / Pavios)?',
      answer:
        wyckoff.event !== 'NENHUM'
          ? wyckoff.eventLabel
          : priceAction.liquiditySweepDetected !== 'NENHUM'
            ? `Sweep ${priceAction.liquiditySweepDetected}`
            : `BSL ${priceAction.nearestBSL?.toFixed(5) ?? 'N/D'} / SSL ${priceAction.nearestSSL?.toFixed(5) ?? 'N/D'}`,
      passed:
        priceAction.liquiditySweepDetected !== 'NENHUM' ||
        wyckoff.event !== 'NENHUM' ||
        logicaDoPreco.pendingWickLiquidity.length > 0,
    },
    {
      step: 5,
      question: '5. A vela de gatilho confirma direção e força?',
      answer: `${priceAction.candleReading.name} (${priceAction.candleReading.bodyPercent}% corpo)`,
      passed:
        priceAction.candleReading.bias !== 'NEUTRO' &&
        !priceAction.candleReading.momentumNote.includes('exaustão'),
    },
    {
      step: 6,
      question: '6. Os indicadores auxiliares (EMA9/21, RSI, MACD) não bloqueiam a direção?',
      answer: `EMA9 ${indicators.ema9 > indicators.ema21 ? '>' : '<'} EMA21 · RSI ${indicators.rsi14.toFixed(1)} · MACD Hist ${indicators.macdHistogram >= 0 ? '+' : '-'}`,
      passed:
        finalDirection === 'CALL'
          ? indicators.rsi14 < 78
          : finalDirection === 'PUT'
            ? indicators.rsi14 > 22
            : true,
    },
    {
      step: 7,
      question: '7. A estratégia selecionada possui confluências claras?',
      answer: `${selected.strategyName} (${selected.confirmCount} confluências · ${selected.confidenceScore}/100)`,
      passed: selected.valid,
    },
    {
      step: 8,
      question: '8. Existe espaço livre até à próxima zona contrária?',
      answer: `Posição no range ${priceAction.rangePositionPercent}% (${priceAction.premiumDiscountZone})`,
      passed: priceAction.decisionChecks.find((c) => c.step === 8)?.passed ?? false,
    },
    {
      step: 9,
      question: '9. A volatilidade está dentro da faixa operacional segura?',
      answer: `Volatilidade ${indicators.volatilityState} (ATR ${indicators.atr14.toFixed(5)})`,
      passed: volOk,
    },
    {
      step: 10,
      question: '10. Timeframe e expiração estão compatíveis?',
      answer: `Velas ${timeframeSeconds / 60}m vs Expiração ${durationMinutes}m`,
      passed:
        durationMinutes * 60 >= timeframeSeconds &&
        durationMinutes * 60 <= timeframeSeconds * 5,
    },
    {
      step: 11,
      question: '11. Não há conflito direto entre estratégias ou Final de Taxa?',
      answer: crossStrategyTieConflict
        ? 'Empate conflituoso entre estratégias CALL e PUT'
        : finalRateBlocking
          ? 'Vela Final de Taxa ativa no último candle fechado'
          : `Sem conflito bloqueante (${price.toFixed(5)})`,
      passed: !crossStrategyTieConflict && !(finalRateBlocking && selected.strategyId !== 'LOGICA_DO_PRECO'),
    },
  ];

  const confirmedIndicators: string[] = [];
  const rejectionReasons: string[] = [];

  if (finalDirection !== 'AGUARDAR') {
    confirmedIndicators.push(
      `Estratégia Ativa [${selected.strategyName}]: ${selected.confirmation}`,
      `Identificação: ${selected.identification}`,
    );
    for (const c of decisionChecks11) {
      if (c.passed) confirmedIndicators.push(`${c.question} -> ${c.answer}`);
    }
  } else {
    if (crossStrategyTieConflict) {
      rejectionReasons.push(
        `Conflito equilibrado entre estratégias compradoras (${bestCallScore}/100) e vendedoras (${bestPutScore}/100) — NÃO ENTRAR.`,
      );
    } else if (!dataFresh) {
      rejectionReasons.push('Dados de velas atrasados ou insuficientes para validação.');
    } else if (!volOk) {
      rejectionReasons.push(`Volatilidade ${indicators.volatilityState} fora da faixa ideal.`);
    } else {
      rejectionReasons.push(selected.reason);
      for (const c of decisionChecks11) {
        if (!c.passed) {
          rejectionReasons.push(`${c.question} ${c.answer}`);
        }
      }
    }
  }

  return {
    selected,
    candidates: rankedCandidates,
    decisionChecks11,
    finalDirection,
    finalConfidence,
    confirmedIndicators: confirmedIndicators.slice(0, 8),
    rejectionReasons: finalDirection === 'AGUARDAR' ? rejectionReasons.slice(0, 6) : [],
  };
}
