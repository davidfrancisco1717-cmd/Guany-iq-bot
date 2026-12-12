import type {
  Candle,
  CommandCandleAnalysis,
  ConcreteStrategyId,
  DecisionCheckItem,
  IndicatorSnapshot,
  LogicaDoPrecoSnapshot,
  MhiSnapshot,
  PriceActionSnapshot,
  StrategyCandidateResult,
  StrategyId,
  TradeDirection,
  WyckoffEvent,
  WyckoffPhase,
  WyckoffSnapshot,
} from '../../shared/types.ts';
import { formatTimeframeLabel } from './MhiStrategy.ts';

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
  mhi: MhiSnapshot;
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
  internalModulesUsed: string[];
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
    mhi,
    dataFresh,
    minConfidence,
    timeframeSeconds,
    durationMinutes,
    strategyMemoryBonus = {},
  } = params;

  const last = candles[candles.length - 1];
  const price = last.close;
  const paReport = priceAction.moduleReport;
  const volOk = indicators.volatilityState === 'IDEAL';
  const marketHazardBlocked = Boolean(paReport && !paReport.marketFilterPassed);
  const finalRateBlocking =
    logicaDoPreco.finalRateCandle.detected &&
    logicaDoPreco.finalRateCandle.candleTime === logicaDoPreco.lastClosedCandleTime;
  const tfMinutes = Math.max(1, Math.round(timeframeSeconds / 60));
  const shortTermModuleCompatible =
    durationMinutes >= 1 &&
    durationMinutes <= Math.max(15, tfMinutes * 3) &&
    (paReport ? paReport.expirationCompatible : true);
  const longHorizonModuleCompatible =
    [1, 5, 15, 30, 60].includes(durationMinutes) &&
    (paReport ? paReport.expirationCompatible : true);

  const candidates: StrategyCandidateResult[] = [];

  // 1. LOGICA_DO_PRECO (núcleo de leitura estrutural, lotes, defesas e Final de Taxa)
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
    const expOk = longHorizonModuleCompatible && logicaDoPreco.expirationCompatible;
    const valid =
      dataFresh &&
      volOk &&
      expOk &&
      (dec === 'CALL' || dec === 'PUT') &&
      logicaDoPreco.confidenceScore >= minConfidence;
    candidates.push({
      strategyId: 'LOGICA_DO_PRECO',
      strategyName: 'A Lógica do Preço',
      direction: valid ? dec : 'AGUARDAR',
      confidenceScore: logicaDoPreco.confidenceScore,
      valid,
      expirationCompatible: expOk,
      suggestedDurationMinutes: durationMinutes,
      identification: `Ciclo ${logicaDoPreco.marketCycleLabel} · Lotes (${logicaDoPreco.activeLots.length}) · Defesas (${logicaDoPreco.buyerDefenses.length + logicaDoPreco.sellerDefenses.length})`,
      confirmation: confList.slice(0, 2).join(' + ') || 'Aguardar conexão lote/defesa',
      entryCriteria: logicaDoPreco.timingNote,
      invalidationCriteria:
        logicaDoPreco.conflicts[0] || 'Travamento em defesa contrária ou Vela Final de Taxa ativa.',
      riskNote: `Expiração fixa ${durationMinutes}m · Volatilidade ${indicators.volatilityState}`,
      reason: valid ? logicaDoPreco.explanation : (logicaDoPreco.conflicts[0] || logicaDoPreco.explanation),
      confirmCount: confList.length,
    });
  }

  // 2. PRIMEIRO_REGISTO
  {
    const fr = logicaDoPreco.firstRecord;
    const expOk = shortTermModuleCompatible;
    const valid =
      dataFresh &&
      volOk &&
      expOk &&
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
      expirationCompatible: expOk,
      suggestedDurationMinutes: durationMinutes,
      identification: fr.activeRecord
        ? `${fr.statusLabel} (${fr.activeRecord.direction} em ${fr.activeRecord.openPrice.toFixed(5)})`
        : 'Sem Primeiro Registo ativo próximo',
      confirmation: fr.confluencesFound.join(' · ') || fr.returnAnalysis.summary,
      entryCriteria: 'Retorno ao Primeiro Registo com defesa ou recuperação confirmada em vela fechada.',
      invalidationCriteria: !expOk
        ? `Módulo Primeiro Registo ignorado para expiração fixa de ${durationMinutes}m.`
        : fr.contradictions[0] || 'Rompimento limpo da região sem reação defensiva.',
      riskNote: `Distância ATR: ${fr.returnAnalysis.distanceToRegionAtr.toFixed(2)}`,
      reason: !expOk
        ? `Primeiro Registo incompatível com expiração fixa de ${durationMinutes}m neste timeframe.`
        : valid
          ? fr.decisionReason
          : (fr.contradictions[0] || fr.returnAnalysis.summary),
      confirmCount: fr.confluencesFound.length,
    });
  }

  // 3. DUPLA_POSICAO
  {
    const dp = logicaDoPreco.doublePositionDetail;
    const expOk = shortTermModuleCompatible;
    const valid =
      dataFresh &&
      volOk &&
      expOk &&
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
      expirationCompatible: expOk,
      suggestedDurationMinutes: durationMinutes,
      identification: dp.identified
        ? `Dupla Posição ${dp.type} (${dp.scenario}) · ${dp.defenseIdentified}`
        : 'Sem padrão de Dupla Posição identificado',
      confirmation: dp.confluencesFound.join(' · ') || dp.nextCandleReading,
      entryCriteria: 'Fechamento dentro do pavio anterior com interesse alinhado e quebra/conexão de defesa.',
      invalidationCriteria: !expOk
        ? `Dupla Posição ignorada para expiração fixa de ${durationMinutes}m.`
        : dp.contradictions[0] || 'Travamento em defesa contrária na ponta do pavio.',
      riskNote: dp.relevantLiquidity || 'Liquidez em avaliação',
      reason: !expOk
        ? `Dupla Posição incompatível com expiração fixa de ${durationMinutes}m neste timeframe.`
        : valid
          ? dp.explanation
          : (dp.contradictions[0] || dp.explanation),
      confirmCount: dp.confluencesFound.length,
    });
  }

  // 4. VELA_DE_COMANDO
  {
    const cmdDir = commandCandle.decision;
    const expOk = shortTermModuleCompatible && commandCandle.expirationCompatible;
    const valid =
      dataFresh &&
      volOk &&
      expOk &&
      !finalRateBlocking &&
      (cmdDir === 'CALL' || cmdDir === 'PUT') &&
      commandCandle.confidenceContribution >= minConfidence;
    candidates.push({
      strategyId: 'VELA_DE_COMANDO',
      strategyName: 'Vela de Comando',
      direction: valid ? cmdDir : 'AGUARDAR',
      confidenceScore: commandCandle.confidenceContribution,
      valid,
      expirationCompatible: expOk,
      suggestedDurationMinutes: durationMinutes,
      identification: `${commandCandle.operationModelLabel} · ${commandCandle.metrics.strengthLabel} (${commandCandle.metrics.bodyPercent}%)`,
      confirmation: commandCandle.presentConfirmations.join(' · ') || 'Sem confirmações suficientes',
      entryCriteria: `Entrada fixa em ${durationMinutes}m com corpo dominante e pavio contrário controlado.`,
      invalidationCriteria: !expOk
        ? `Vela de Comando ignorada para expiração fixa de ${durationMinutes}m.`
        : commandCandle.missingConfirmations[0] || 'Contradição estrutural ou exaustão anómala.',
      riskNote: commandCandle.timeframeAssessment,
      reason: !expOk
        ? `Vela de Comando incompatível com expiração fixa de ${durationMinutes}m neste timeframe.`
        : valid
          ? commandCandle.explanation
          : (commandCandle.missingConfirmations[0] || commandCandle.explanation),
      confirmCount: commandCandle.presentConfirmations.length,
    });
  }

  // 5. SMC_ESTRUTURA_LIQUIDEZ (inclui módulo avançado de Price Action)
  {
    const smcExpOk = longHorizonModuleCompatible && (paReport ? paReport.expirationCompatible : true);
    const smcValid =
      dataFresh &&
      volOk &&
      !marketHazardBlocked &&
      smcExpOk &&
      (priceActionDirection === 'CALL' || priceActionDirection === 'PUT') &&
      (paReport ? paReport.approved : priceActionScore >= minConfidence);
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
      strategyName: 'Price Action & Estrutura SMC',
      direction: smcValid ? dir : 'AGUARDAR',
      confidenceScore: priceActionScore,
      valid: smcValid,
      expirationCompatible: smcExpOk,
      suggestedDurationMinutes: durationMinutes,
      identification: paReport
        ? `${paReport.triggerGroup} · ${paReport.patternIdentified}`
        : `${priceAction.marketState} (${priceAction.structureTag}) · Sweep: ${priceAction.liquiditySweepDetected}`,
      confirmation: paReport ? paReport.zoneAnalyzed : priceAction.explanation.testedZone,
      entryCriteria: 'Filtros de mercado limpos + zona S&R/POI + gatilho fechado (Rejeição, Comando ou Rompimento).',
      invalidationCriteria: paReport?.holdReason || 'Liquidez contrária imediata ou falso rompimento.',
      riskNote: `Zona ${priceAction.premiumDiscountZone} (${priceAction.rangePositionPercent}%)`,
      reason: paReport ? paReport.technicalReason : priceAction.explanation.decisionSummary,
      confirmCount: priceAction.decisionChecks.filter((c) => c.passed).length,
    });
  }

  // 6. ROMPIMENTO_RETESTE
  {
    const breakoutTriggerConfirmed =
      paReport?.triggerGroup === 'ROMPIMENTO_CONTINUIDADE' ||
      (priceAction.retestDetected &&
        !priceAction.fakeoutDetected &&
        (priceAction.bosDirection !== 'NENHUM' || priceAction.trendlineState !== 'SEM LINHA CLARA') &&
        priceAction.candleReading.bias !== 'NEUTRO');
    const brDir: TradeDirection | 'AGUARDAR' = breakoutTriggerConfirmed
      ? priceAction.candleReading.bias === 'ALTA'
        ? 'CALL'
        : priceAction.candleReading.bias === 'BAIXA'
          ? 'PUT'
          : 'AGUARDAR'
      : 'AGUARDAR';
    const alignedWithStruct =
      (brDir === 'CALL' && priceAction.marketState !== 'TENDÊNCIA DE BAIXA') ||
      (brDir === 'PUT' && priceAction.marketState !== 'TENDÊNCIA DE ALTA');
    const score =
      breakoutTriggerConfirmed && alignedWithStruct && !priceAction.fakeoutDetected
        ? Math.min(94, Math.max(72, priceActionScore))
        : 40;
    const valid =
      dataFresh &&
      volOk &&
      !marketHazardBlocked &&
      !priceAction.fakeoutDetected &&
      longHorizonModuleCompatible &&
      breakoutTriggerConfirmed &&
      brDir !== 'AGUARDAR' &&
      alignedWithStruct &&
      score >= Math.min(minConfidence, 72);
    candidates.push({
      strategyId: 'ROMPIMENTO_RETESTE',
      strategyName: 'Rompimento & Reteste',
      direction: valid ? brDir : 'AGUARDAR',
      confidenceScore: score,
      valid,
      expirationCompatible: longHorizonModuleCompatible,
      suggestedDurationMinutes: durationMinutes,
      identification: `Reteste: ${priceAction.retestDetected ? 'Sim' : 'Não'} · BOS: ${priceAction.bosDirection}`,
      confirmation: `${priceAction.candleReading.name} após rompimento confirmado`,
      entryCriteria: 'Fechamento confirmado fora da zona S&R ou reteste limpo com continuidade.',
      invalidationCriteria: 'Falso rompimento com retorno fechado para dentro da zona anterior.',
      riskNote: `Espaço livre e volatilidade ${indicators.volatilityState}`,
      reason: priceAction.fakeoutDetected
        ? 'Falso rompimento detetado — entrada em rompimento bloqueada por segurança.'
        : valid
          ? `Rompimento e continuidade validado em ${brDir} (${priceAction.candleReading.name}).`
          : 'Sem sequência completa de rompimento fechado + reteste/continuidade.',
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
    const valid =
      dataFresh &&
      volOk &&
      longHorizonModuleCompatible &&
      !finalRateBlocking &&
      tDir !== 'AGUARDAR' &&
      tScore >= minConfidence;
    candidates.push({
      strategyId: 'TENDENCIA_CONFIRMACAO',
      strategyName: 'Tendência & Confirmação',
      direction: valid ? tDir : 'AGUARDAR',
      confidenceScore: tScore,
      valid,
      expirationCompatible: longHorizonModuleCompatible,
      suggestedDurationMinutes: durationMinutes,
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
    const valid =
      dataFresh &&
      volOk &&
      longHorizonModuleCompatible &&
      wAligned &&
      wScore >= minConfidence;
    candidates.push({
      strategyId: 'WYCKOFF',
      strategyName: 'Leitura Wyckoff',
      direction: valid ? wBiasDir : 'AGUARDAR',
      confidenceScore: wScore,
      valid,
      expirationCompatible: longHorizonModuleCompatible,
      suggestedDurationMinutes: durationMinutes,
      identification: wyckoff.summary,
      confirmation: `${wyckoff.eventLabel} + ${priceAction.candleReading.name}`,
      entryCriteria: 'Spring/Test em Acumulação (CALL) ou Upthrust/Test em Distribuição (PUT) ou SOS/SOW com força.',
      invalidationCriteria: 'Retorno sem rejeição ou volume ausente contra estrutura dominante.',
      riskNote: `Range Wyckoff: ${wyckoff.rangeLow?.toFixed(5) ?? '—'} a ${wyckoff.rangeHigh?.toFixed(5) ?? '—'}`,
      reason: valid ? `${wyckoff.summary} confirmado em ${wBiasDir}.` : wyckoff.summary,
      confirmCount: valid ? (wyckoff.volumeConfirmed ? 4 : 3) : 1,
    });
  }

  // 9. MHI — Método da Hora de Início (integrado dentro de A Lógica do Preço e validado contra a expiração fixa)
  {
    const mhiExpOk = shortTermModuleCompatible;
    const mhiValid =
      dataFresh &&
      volOk &&
      mhiExpOk &&
      mhi.valid &&
      mhi.entryWindowOpen &&
      (mhi.direction === 'CALL' || mhi.direction === 'PUT') &&
      mhi.confidenceScore >= minConfidence;
    const mhiConfirmCount = mhiValid
      ? (mhi.alternationType === 'ALTERNANCIA' ? 4 : 3) + (mhi.entryWindowOpen ? 1 : 0)
      : 0;
    candidates.push({
      strategyId: 'MHI',
      strategyName: 'MHI — Método da Hora de Início',
      direction: mhiValid ? mhi.direction : 'AGUARDAR',
      confidenceScore: mhi.confidenceScore,
      valid: mhiValid,
      expirationCompatible: mhiExpOk,
      suggestedDurationMinutes: durationMinutes,
      identification: `Ciclo ${mhi.cycleLabel} · Sequência ${mhi.sequenceLabel}${mhi.sequenceTag ? ` (${mhi.sequenceTag})` : ''}`,
      confirmation: `${mhi.alternationLabel} · ${mhi.validationResult}`,
      entryCriteria: `Leitura das 3 primeiras velas fechadas em ${mhi.timeframeLabel} com janela de entrada ativa (${mhi.entryWindowRemainingSec}s restantes).`,
      invalidationCriteria: !mhiExpOk
        ? `MHI ignorado para expiração fixa de ${durationMinutes}m neste timeframe.`
        : 'Velas de indecisão incompatíveis, ausência de padrão 2x1, lateralização sem confirmação ou janela expirada.',
      riskNote: `Timeframe ${mhi.timeframeLabel} · Expiração fixa ${durationMinutes}m · Volatilidade ${indicators.volatilityState}`,
      reason: mhi.reason,
      confirmCount: mhiConfirmCount,
    });
  }

  // Motor central único: A Lógica do Preço combina e seleciona automaticamente apenas módulos compatíveis com a expiração fixa.
  const rankedCandidates = [...candidates].sort((a, b) => {
    const scoreA =
      (a.valid ? 1000 : 0) +
      (a.expirationCompatible !== false ? 50 : 0) +
      a.confidenceScore +
      Math.max(-6, Math.min(6, strategyMemoryBonus[a.strategyId] ?? 0));
    const scoreB =
      (b.valid ? 1000 : 0) +
      (b.expirationCompatible !== false ? 50 : 0) +
      b.confidenceScore +
      Math.max(-6, Math.min(6, strategyMemoryBonus[b.strategyId] ?? 0));
    return scoreB - scoreA;
  });

  const selected = rankedCandidates[0];

  // Direct contradiction protection: check if valid CALL and valid PUT modules exist simultaneously with narrow score diff
  const validCalls = candidates.filter((c) => c.valid && c.direction === 'CALL');
  const validPuts = candidates.filter((c) => c.valid && c.direction === 'PUT');
  const bestCallScore = validCalls.reduce((m, c) => Math.max(m, c.confidenceScore), 0);
  const bestPutScore = validPuts.reduce((m, c) => Math.max(m, c.confidenceScore), 0);
  const crossStrategyTieConflict =
    validCalls.length > 0 && validPuts.length > 0 && Math.abs(bestCallScore - bestPutScore) < 8;

  const finalDirection: TradeDirection | 'AGUARDAR' =
    selected.valid && !crossStrategyTieConflict && !marketHazardBlocked ? selected.direction : 'AGUARDAR';

  const alignedModules =
    finalDirection !== 'AGUARDAR'
      ? rankedCandidates.filter((c) => c.valid && c.direction === finalDirection)
      : rankedCandidates.filter((c) => c.expirationCompatible !== false);

  const synergyBonus =
    finalDirection !== 'AGUARDAR' && alignedModules.length > 1
      ? Math.min(8, (alignedModules.length - 1) * 3)
      : 0;

  const finalConfidence =
    marketHazardBlocked || crossStrategyTieConflict
      ? Math.min(selected.confidenceScore, 55)
      : Math.min(98, selected.confidenceScore + synergyBonus);

  // Sync Price Action moduleReport internal modules confluence (0..10) & confirmations
  if (paReport) {
    const refDir: TradeDirection | null =
      finalDirection !== 'AGUARDAR'
        ? finalDirection
        : paReport.proposedDirection === 'CALL' || paReport.proposedDirection === 'PUT'
          ? paReport.proposedDirection
          : null;

    const moduleConfirmations: string[] = [];
    for (const mod of candidates) {
      if (mod.strategyId === 'SMC_ESTRUTURA_LIQUIDEZ') continue;
      if (mod.valid && (!refDir || mod.direction === refDir)) {
        moduleConfirmations.push(`${mod.strategyName} (${mod.direction} · ${mod.confidenceScore}/100)`);
      }
    }
    if (logicaDoPreco.finalRateCandle.detected && !finalRateBlocking) {
      moduleConfirmations.push('Final de Taxa (sem bloqueio)');
    }
    if (logicaDoPreco.activeLots.length > 0 && logicaDoPreco.decision !== 'AGUARDAR') {
      moduleConfirmations.push(`Lotes & Defesas (${logicaDoPreco.decision})`);
    }

    const confluencePoints =
      moduleConfirmations.length >= 3
        ? 10
        : moduleConfirmations.length === 2
          ? 8
          : moduleConfirmations.length === 1
            ? 5
            : paReport.triggerGroup !== 'NENHUM'
              ? 3
              : 0;

    paReport.otherModulesConfirmations = moduleConfirmations;
    paReport.scoreBreakdown.internalModulesConfluence = confluencePoints;
    const sb = paReport.scoreBreakdown;
    const recomputedTotal = Math.max(
      0,
      Math.min(
        100,
        sb.zoneQuality +
          sb.candleConfirmation +
          sb.marketStructure +
          sb.trendContext +
          sb.riskAndRoom +
          sb.internalModulesConfluence,
      ),
    );
    sb.totalTechnicalQuality = recomputedTotal;
    paReport.technicalQualityScore = recomputedTotal;
  }

  const internalModulesUsedSet = new Set<string>();
  if (finalDirection !== 'AGUARDAR') {
    for (const mod of alignedModules) {
      internalModulesUsedSet.add(mod.strategyName);
    }
    if (logicaDoPreco.finalRateCandle.detected) {
      internalModulesUsedSet.add('Final de Taxa (filtro validado)');
    }
    if (logicaDoPreco.activeLots.length > 0) {
      internalModulesUsedSet.add('Lotes & Defesas');
    }
  } else {
    for (const mod of rankedCandidates.filter((c) => c.expirationCompatible !== false).slice(0, 5)) {
      internalModulesUsedSet.add(mod.strategyName);
    }
    if (finalRateBlocking) {
      internalModulesUsedSet.add('Final de Taxa (proteção ativa)');
    }
  }
  const internalModulesUsed = Array.from(internalModulesUsedSet);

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
      question: '10. Timeframe de análise e expiração da corretora estão válidos?',
      answer: `Análise ${formatTimeframeLabel(timeframeSeconds)} · Expiração ${durationMinutes}m`,
      passed: durationMinutes >= 1 && durationMinutes <= 60 && volOk,
    },
    {
      step: 11,
      question: '11. Não há conflito direto entre estratégias ou Final de Taxa?',
      answer: crossStrategyTieConflict
        ? 'Empate conflituoso entre estratégias CALL e PUT'
        : finalRateBlocking && selected.strategyId !== 'LOGICA_DO_PRECO' && selected.strategyId !== 'MHI'
          ? 'Vela Final de Taxa ativa no último candle fechado'
          : `Sem conflito bloqueante (${price.toFixed(5)})`,
      passed:
        !crossStrategyTieConflict &&
        !(finalRateBlocking && selected.strategyId !== 'LOGICA_DO_PRECO' && selected.strategyId !== 'MHI'),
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
    if (marketHazardBlocked && paReport?.holdReason) {
      rejectionReasons.push(paReport.holdReason);
    } else if (crossStrategyTieConflict) {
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
    internalModulesUsed,
    finalDirection,
    finalConfidence,
    confirmedIndicators: confirmedIndicators.slice(0, 8),
    rejectionReasons: finalDirection === 'AGUARDAR' ? rejectionReasons.slice(0, 6) : [],
  };
}
