import type {
  Candle,
  IndicatorSnapshot,
  MhiCandleType,
  MhiCycleCandle,
  MhiSnapshot,
  PriceActionSnapshot,
  TradeDirection,
} from '../../shared/types.ts';

export const SUPPORTED_TIMEFRAMES_SECONDS = [60, 300, 900, 1800, 3600, 14400] as const;

export function formatTimeframeLabel(timeframeSeconds: number): string {
  if (timeframeSeconds >= 3600 && timeframeSeconds % 3600 === 0) {
    return `H${timeframeSeconds / 3600}`;
  }
  return `M${Math.max(1, Math.round(timeframeSeconds / 60))}`;
}

export function getMhiCandlesPerCycle(timeframeSeconds: number): number {
  switch (timeframeSeconds) {
    case 60: // M1 -> 5-minute blocks (:00, :05, :10...)
      return 5;
    case 300: // M5 -> 30-minute blocks (:00, :30)
      return 6;
    case 900: // M15 -> 1-hour blocks (:00)
      return 4;
    case 1800: // M30 -> 2-hour blocks (00:00, 02:00...)
      return 4;
    case 3600: // H1 -> 4-hour blocks (00:00, 04:00...)
      return 4;
    case 14400: // H4 -> 24-hour blocks (00:00)
      return 6;
    default:
      return 5;
  }
}

export function getMhiEntryWindowSeconds(timeframeSeconds: number): number {
  switch (timeframeSeconds) {
    case 60:
      return 45;
    case 300:
      return 120;
    case 900:
      return 240;
    case 1800:
      return 360;
    case 3600:
      return 600;
    case 14400:
      return 900;
    default:
      return Math.min(300, Math.max(30, Math.round(timeframeSeconds * 0.6)));
  }
}

function formatUtcClock(sec: number): string {
  const d = new Date(sec * 1000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function classifyMhiCandle(candle: Candle, avgBody: number): {
  type: MhiCandleType;
  bodyPercent: number;
} {
  const range = Math.max(0, candle.max - candle.min);
  const body = Math.abs(candle.close - candle.open);
  const bodyRatio = range > 0 ? body / range : 0;
  const bodyPercent = Math.round(bodyRatio * 100);

  if (
    range <= 0 ||
    body <= 1e-12 ||
    bodyRatio < 0.22 ||
    (avgBody > 0 && body < avgBody * 0.18 && bodyRatio < 0.35)
  ) {
    return { type: 'INDECISAO', bodyPercent };
  }

  return {
    type: candle.close > candle.open ? 'ALTA' : 'BAIXA',
    bodyPercent,
  };
}

function shortTypeChar(type: MhiCandleType): string {
  return type === 'ALTA' ? 'A' : type === 'BAIXA' ? 'B' : 'I';
}

/**
 * Estratégia MHI — Método da Hora de Início.
 * Totalmente independente das regras da Lógica do Preço.
 * Lê exclusivamente as 3 primeiras velas fechadas de cada ciclo no timeframe escolhido.
 */
export function evaluateMhiStrategy(params: {
  closedCandles: Candle[];
  timeframeSeconds: number;
  durationMinutes?: number;
  serverTimestampSec?: number;
  dataFresh: boolean;
  indicators: IndicatorSnapshot;
  priceAction: PriceActionSnapshot;
  minConfidence: number;
  sequenceBonus?: number;
}): MhiSnapshot {
  const {
    closedCandles,
    timeframeSeconds,
    durationMinutes,
    serverTimestampSec,
    dataFresh,
    indicators,
    priceAction,
    minConfidence,
    sequenceBonus = 0,
  } = params;

  const refNowSec = serverTimestampSec ?? Math.floor(Date.now() / 1000);
  const tfLabel = formatTimeframeLabel(timeframeSeconds);
  const candlesPerCycle = getMhiCandlesPerCycle(timeframeSeconds);
  const cycleDurationSec = timeframeSeconds * candlesPerCycle;
  const cycleStartSec = Math.floor(refNowSec / cycleDurationSec) * cycleDurationSec;
  const cycleEndSec = cycleStartSec + cycleDurationSec;
  const cycleLabel = `${formatUtcClock(cycleStartSec)}–${formatUtcClock(cycleEndSec)} (${tfLabel})`;
  const windowSec = getMhiEntryWindowSeconds(timeframeSeconds);

  const emptyResult = (
    state: MhiSnapshot['state'],
    stateLabel: string,
    validationResult: string,
    reason: string,
    candlesInCycle: MhiCycleCandle[] = [],
  ): MhiSnapshot => ({
    state,
    stateLabel,
    timeframeSeconds,
    timeframeLabel: tfLabel,
    cycleStartSec,
    cycleEndSec,
    cycleLabel,
    candlesPerCycle,
    candlesInCycle,
    sequenceTag: candlesInCycle.length === 3 ? candlesInCycle.map((c) => shortTypeChar(c.type)).join('') : null,
    sequenceLabel: candlesInCycle.length > 0 ? candlesInCycle.map((c) => c.type).join(' · ') : 'A aguardar velas',
    alternationType: 'INCOMPLETO',
    alternationLabel: 'Ciclo em formação',
    indecisionCount: candlesInCycle.filter((c) => c.type === 'INDECISAO').length,
    direction: 'AGUARDAR',
    entryWindowOpen: false,
    entryWindowRemainingSec: 0,
    validationResult,
    confidenceScore: 0,
    valid: false,
    reason,
  });

  const maxMhiMinutes = Math.max(15, Math.round((timeframeSeconds / 60) * 3));
  if (durationMinutes !== undefined && durationMinutes > maxMhiMinutes) {
    return emptyResult(
      'BLOQUEADO',
      'Expiração incompatível com MHI',
      `Ignorado: MHI não compatível com expiração fixa de ${durationMinutes}m em ${tfLabel}`,
      `MHI ignorado para expiração fixa de ${durationMinutes}m em ${tfLabel} (sem alterar expiração).`,
    );
  }

  if (!dataFresh || closedCandles.length < 15) {
    return emptyResult(
      'BLOQUEADO',
      'Dados insuficientes',
      'Rejeitado: dados de velas incompletos ou desatualizados',
      'Dados de velas fechadas insuficientes ou desatualizados para validar o ciclo MHI.',
    );
  }

  // Average body over recent closed candles to detect micro-doji indecision accurately
  const recentLookback = closedCandles.slice(-20);
  const avgBody =
    recentLookback.reduce((acc, c) => acc + Math.abs(c.close - c.open), 0) /
    Math.max(1, recentLookback.length);

  // Collect strictly closed candles belonging to the current cycle [cycleStartSec, cycleStartSec + 3*tf)
  // Tolerate up to +-3s timestamp drift from broker candle alignment
  const firstThreeTargets = [
    cycleStartSec,
    cycleStartSec + timeframeSeconds,
    cycleStartSec + timeframeSeconds * 2,
  ];
  const toleranceSec = Math.max(3, Math.floor(timeframeSeconds * 0.05));

  const matchedCandles: Candle[] = [];
  for (const targetFrom of firstThreeTargets) {
    const match = closedCandles.find(
      (c) =>
        Math.abs(c.from - targetFrom) <= toleranceSec &&
        c.to <= refNowSec + 1,
    );
    if (match) {
      matchedCandles.push(match);
    }
  }

  const classifiedPartial: MhiCycleCandle[] = matchedCandles.map((c, idx) => {
    const cls = classifyMhiCandle(c, avgBody);
    return {
      index: (idx + 1) as 1 | 2 | 3,
      from: c.from,
      to: c.to,
      type: cls.type,
      bodyPercent: cls.bodyPercent,
    };
  });

  // Step 1/2 check: ensure all 3 first candles of current cycle exist and are closed
  const entryStartSec = cycleStartSec + timeframeSeconds * 3;
  if (refNowSec < entryStartSec) {
    const completedCount = classifiedPartial.length;
    return emptyResult(
      'ANALISANDO',
      `A analisar ciclo (${completedCount}/3 velas)`,
      `A aguardar conclusão das 3 primeiras velas do ciclo (${completedCount}/3 fechadas)`,
      `Ciclo ${cycleLabel} em formação: ${completedCount}/3 primeiras velas fechadas.`,
      classifiedPartial,
    );
  }

  if (matchedCandles.length < 3) {
    return emptyResult(
      'BLOQUEADO',
      'Ciclo incompleto',
      'Rejeitado: faltam velas fechadas no início do ciclo',
      `Dados incompletos no ciclo ${cycleLabel}: apenas ${matchedCandles.length}/3 velas iniciais disponíveis.`,
      classifiedPartial,
    );
  }

  // Step 8: Validate entry window (only valid right after the 3rd candle closes, before candle 4 closes or window expires)
  const elapsedInEntrySec = refNowSec - entryStartSec;
  const entryWindowOpen = elapsedInEntrySec >= 0 && elapsedInEntrySec <= windowSec;
  const entryWindowRemainingSec = entryWindowOpen
    ? Math.max(0, Math.round(windowSec - elapsedInEntrySec))
    : 0;

  const candlesInCycle = classifiedPartial;
  const sequenceTag = candlesInCycle.map((c) => shortTypeChar(c.type)).join('');
  const sequenceLabel = candlesInCycle.map((c) => c.type).join(' · ');
  const bullCount = candlesInCycle.filter((c) => c.type === 'ALTA').length;
  const bearCount = candlesInCycle.filter((c) => c.type === 'BAIXA').length;
  const indecisionCount = candlesInCycle.filter((c) => c.type === 'INDECISAO').length;

  // Step 5: Analyze alternation vs predominance
  let alternationType: MhiSnapshot['alternationType'] = 'PREDOMINANCIA';
  let alternationLabel = 'Predominância 2x1';
  if (indecisionCount > 0) {
    alternationType = 'INDECISAO';
    alternationLabel = `Indecisão (${indecisionCount} vela${indecisionCount > 1 ? 's' : ''} Doji)`;
  } else if (bullCount === 3 || bearCount === 3) {
    alternationType = 'UNANIMIDADE';
    alternationLabel = bullCount === 3 ? '3 velas de ALTA (sem contraste)' : '3 velas de BAIXA (sem contraste)';
  } else if (sequenceTag === 'ABA' || sequenceTag === 'BAB') {
    alternationType = 'ALTERNANCIA';
    alternationLabel = 'Alternância simétrica (padrão sanduíche)';
  } else {
    alternationType = 'PREDOMINANCIA';
    alternationLabel = bullCount === 2 ? 'Predominância 2 ALTA vs 1 BAIXA' : 'Predominância 2 BAIXA vs 1 ALTA';
  }

  const baseResult = (overrides: Partial<MhiSnapshot>): MhiSnapshot => ({
    state: 'AGUARDAR',
    stateLabel: 'A aguardar',
    timeframeSeconds,
    timeframeLabel: tfLabel,
    cycleStartSec,
    cycleEndSec,
    cycleLabel,
    candlesPerCycle,
    candlesInCycle,
    sequenceTag,
    sequenceLabel,
    alternationType,
    alternationLabel,
    indecisionCount,
    direction: 'AGUARDAR',
    entryWindowOpen,
    entryWindowRemainingSec,
    validationResult: 'Aguardando validação',
    confidenceScore: 30,
    valid: false,
    reason: 'Sem padrão MHI válido.',
    ...overrides,
  });

  if (!entryWindowOpen) {
    const expiredBy = Math.max(0, Math.round(elapsedInEntrySec - windowSec));
    return baseResult({
      state: 'BLOQUEADO',
      stateLabel: 'Janela expirada',
      confidenceScore: 25,
      validationResult: `Rejeitado: janela de entrada MHI expirada (${expiredBy}s após o limite)`,
      reason: `Janela de entrada do ciclo ${cycleLabel} expirada (${elapsedInEntrySec}s > ${windowSec}s). Aguardar próximo ciclo.`,
    });
  }

  // Reject incompatible indecision candles
  if (indecisionCount > 0) {
    return baseResult({
      state: 'BLOQUEADO',
      stateLabel: 'Indecisão incompatível',
      confidenceScore: 28,
      validationResult: `Rejeitado: ${indecisionCount} vela(s) de indecisão/Doji na sequência ${sequenceTag}`,
      reason: `Sequência ${sequenceLabel} contém vela(s) de indecisão incompatível(eis) com MHI.`,
    });
  }

  // Reject 3 identical candles (no minority pattern)
  if (alternationType === 'UNANIMIDADE') {
    return baseResult({
      state: 'BLOQUEADO',
      stateLabel: 'Sem padrão de minoria',
      confidenceScore: 35,
      validationResult: `Rejeitado: ausência de contraste (${sequenceLabel})`,
      reason: `Três velas idênticas (${sequenceLabel}) no ciclo ${cycleLabel}: sem contraste de minoria MHI.`,
    });
  }

  // Determine probable next direction by MHI Minority rule:
  // 2 ALTA + 1 BAIXA -> PUT (minoria)
  // 2 BAIXA + 1 ALTA -> CALL (minoria)
  const predictedDir: TradeDirection = bullCount === 2 ? 'PUT' : 'CALL';

  // Reject dead-flat / extreme volatility or unconfirmed sideways consolidation
  if (indicators.volatilityState !== 'IDEAL') {
    return baseResult({
      state: 'BLOQUEADO',
      stateLabel: 'Volatilidade incompatível',
      direction: predictedDir,
      confidenceScore: 42,
      validationResult: `Rejeitado: volatilidade ${indicators.volatilityState} (lateralização morta ou pico extremo)`,
      reason: `MHI ${sequenceTag} (${predictedDir}) bloqueado por volatilidade ${indicators.volatilityState}.`,
    });
  }

  const nearSupport =
    priceAction.nearestSSL !== null &&
    indicators.atr14 > 0 &&
    Math.abs(closedCandles[closedCandles.length - 1].close - priceAction.nearestSSL) <= indicators.atr14 * 1.1;
  const nearResistance =
    priceAction.nearestBSL !== null &&
    indicators.atr14 > 0 &&
    Math.abs(priceAction.nearestBSL - closedCandles[closedCandles.length - 1].close) <= indicators.atr14 * 1.1;

  const hasZoneOrOscillatorConfirmation =
    (predictedDir === 'CALL' &&
      (nearSupport ||
        priceAction.premiumDiscountZone === 'DISCOUNT' ||
        indicators.rsi14 <= 48 ||
        priceAction.retestDetected)) ||
    (predictedDir === 'PUT' &&
      (nearResistance ||
        priceAction.premiumDiscountZone === 'PREMIUM' ||
        indicators.rsi14 >= 52 ||
        priceAction.retestDetected));

  // Sideways consolidation without structural/oscillator/alternation confirmation
  if (
    priceAction.marketState === 'CONSOLIDAÇÃO' &&
    alternationType !== 'ALTERNANCIA' &&
    !hasZoneOrOscillatorConfirmation &&
    priceAction.rangePositionPercent >= 38 &&
    priceAction.rangePositionPercent <= 62
  ) {
    return baseResult({
      state: 'BLOQUEADO',
      stateLabel: 'Lateralização sem confirmação',
      direction: predictedDir,
      confidenceScore: 48,
      validationResult: `Rejeitado: lateralização no centro do range (${priceAction.rangePositionPercent}%) sem confirmação`,
      reason: `MHI ${sequenceTag} descartado: mercado lateralizado no meio do range sem confirmação estrutural.`,
    });
  }

  // Counter-trend impulse check (prevent fighting a strong breakout trend without rejection)
  const strongCounterTrend =
    (predictedDir === 'PUT' &&
      indicators.trend === 'ALTA' &&
      indicators.ema9 > indicators.ema21 &&
      priceAction.bosDirection === 'ALTA' &&
      candlesInCycle[2].type === 'ALTA' &&
      !nearResistance &&
      indicators.rsi14 < 66) ||
    (predictedDir === 'CALL' &&
      indicators.trend === 'BAIXA' &&
      indicators.ema9 < indicators.ema21 &&
      priceAction.bosDirection === 'BAIXA' &&
      candlesInCycle[2].type === 'BAIXA' &&
      !nearSupport &&
      indicators.rsi14 > 34);

  if (strongCounterTrend) {
    return baseResult({
      state: 'BLOQUEADO',
      stateLabel: 'Contra tendência forte',
      direction: predictedDir,
      confidenceScore: 54,
      validationResult: `Rejeitado: entrada ${predictedDir} contra tendência forte (${indicators.trend}) e BOS ativo`,
      reason: `MHI ${sequenceTag} (${predictedDir}) bloqueado por forte tendência contrária (${indicators.trend} / BOS ${priceAction.bosDirection}).`,
    });
  }

  // Score calculation
  let score = 70;
  if (alternationType === 'ALTERNANCIA') score += 6;
  if (
    (predictedDir === 'CALL' && candlesInCycle[2].type === 'ALTA') ||
    (predictedDir === 'PUT' && candlesInCycle[2].type === 'BAIXA')
  ) {
    // 3rd candle already initiated shift toward minority direction
    score += 4;
  }
  if (hasZoneOrOscillatorConfirmation) score += 8;
  if (
    (predictedDir === 'CALL' && indicators.trend === 'ALTA') ||
    (predictedDir === 'PUT' && indicators.trend === 'BAIXA')
  ) {
    score += 6;
  }
  if (indicators.bbBandwidthPercent >= 0.025 && indicators.bbBandwidthPercent <= 0.45) {
    score += 3;
  }

  const boundedHistBonus = Math.max(-5, Math.min(6, Math.round(sequenceBonus)));
  score = Math.max(0, Math.min(96, score + boundedHistBonus));

  if (score < minConfidence) {
    return baseResult({
      state: 'AGUARDAR',
      stateLabel: 'Confluência insuficiente',
      direction: predictedDir,
      confidenceScore: score,
      validationResult: `Aguardar: confiança ${score}/100 abaixo do mínimo (${minConfidence}/100)`,
      reason: `MHI ${sequenceTag} (${predictedDir}) com ${score}/100 (abaixo do mínimo ${minConfidence}/100).`,
    });
  }

  return baseResult({
    state: 'OPORTUNIDADE',
    stateLabel: `Oportunidade MHI (${predictedDir})`,
    direction: predictedDir,
    confidenceScore: score,
    valid: true,
    validationResult: `Aprovado (${score}/100 · janela ${entryWindowRemainingSec}s restantes)`,
    reason: `MHI ${cycleLabel} · Sequência ${sequenceLabel} (${sequenceTag}) · ${alternationLabel} · Direção prevista ${predictedDir} (${score}/100).`,
  });
}
