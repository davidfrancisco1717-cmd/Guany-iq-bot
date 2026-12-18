import type {
  Candle,
  IndicatorSnapshot,
  MhiCandleType,
  MhiCycleCandle,
  MhiSnapshot,
  PriceActionSnapshot,
  TradeDirection,
} from '../../shared/types.ts';

export const SUPPORTED_TIMEFRAMES_SECONDS = [60] as const;

export function formatTimeframeLabel(timeframeSeconds: number): string {
  if (timeframeSeconds >= 3600 && timeframeSeconds % 3600 === 0) {
    return `H${timeframeSeconds / 3600}`;
  }
  return `M${Math.max(1, Math.round(timeframeSeconds / 60))}`;
}

export function getMhiCandlesPerCycle(timeframeSeconds = 60): number {
  return 5;
}

export function getMhiEntryWindowSeconds(timeframeSeconds = 60): number {
  return 48;
}

export function formatUtcClock(sec: number): string {
  const d = new Date(sec * 1000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatQuadrantLabel(startSec: number): string {
  // startSec is :00, end minute is :04 (startSec + 240)
  return `${formatUtcClock(startSec)}–${formatUtcClock(startSec + 240)}`;
}

function classifyCandleColor(candle: Candle): {
  color: 'VERDE' | 'VERMELHA' | 'NEUTRA';
  type: MhiCandleType;
  bodyPercent: number;
} {
  const range = Math.max(0, candle.max - candle.min);
  const body = Math.abs(candle.close - candle.open);
  const bodyPercent = range > 0 ? Math.round((body / range) * 100) : 0;

  if (candle.close > candle.open) {
    return { color: 'VERDE', type: 'VERDE', bodyPercent };
  } else if (candle.close < candle.open) {
    return { color: 'VERMELHA', type: 'VERMELHA', bodyPercent };
  } else {
    return { color: 'NEUTRA', type: 'NEUTRA', bodyPercent: 0 };
  }
}

function shortColorChar(color: 'VERDE' | 'VERMELHA' | 'NEUTRA'): string {
  return color === 'VERDE' ? 'V' : color === 'VERMELHA' ? 'B' : 'N';
}

/**
 * Parâmetros para avaliação da Estratégia MHI.
 * Nota: indicatorSnapshot e priceAction são aceites apenas por compatibilidade
 * com interfaces legadas, mas JAMAIS influenciam ou alteram a decisão da MHI.
 */
export interface EvaluateMhiStrategyParams {
  closedCandles: Candle[];
  timeframeSeconds: number;
  durationMinutes?: number;
  serverTimestampSec?: number;
  dataFresh?: boolean;
  minConfidence?: number;
  sequenceBonus?: number;
  executedQuadrants?: Set<number> | Map<number, number>;
  // Parâmetros opcionais ignorados pelo motor autónomo:
  indicators?: IndicatorSnapshot;
  priceAction?: PriceActionSnapshot;
}

/**
 * Estratégia MHI — Método da Hora de Início (Motor Totalmente Independente).
 *
 * 1. Timeframe obrigatório: M1.
 * 2. Quadrantes de 5 minutos alinhados ao relógio da corretora (12:00–12:04, 12:05–12:09, etc.).
 * 3. Em cada quadrante concluído, analisa exclusivamente as 3 últimas velas fechadas (C3, C4, C5).
 * 4. Classificação:
 *    - VERDE: close > open
 *    - VERMELHA: close < open
 *    - NEUTRA: close === open
 * 5. Regra da Minoria:
 *    - 3 vermelhas / 0 verdes -> Minoria VERDE -> CALL
 *    - 2 vermelhas / 1 verde  -> Minoria VERDE -> CALL
 *    - 2 verdes / 1 vermelha  -> Minoria VERMELHA -> PUT
 *    - 3 verdes / 0 vermelhas -> Minoria VERMELHA -> PUT
 *    - Empate ou velas neutras -> HOLD
 * 6. Entrada:
 *    - Na primeira vela do quadrante seguinte (primeiros 48s), sem dados futuros.
 * 7. Autonomia absoluta:
 *    - Nenhuma outra estratégia (Price Action, SMC, Wyckoff, etc.) interfere.
 */
export function evaluateMhiStrategy(params: EvaluateMhiStrategyParams): MhiSnapshot {
  const {
    closedCandles,
    timeframeSeconds,
    durationMinutes,
    serverTimestampSec,
    dataFresh = true,
    executedQuadrants,
  } = params;

  const refNowSec = serverTimestampSec ?? Math.floor(Date.now() / 1000);
  const tfLabel = formatTimeframeLabel(timeframeSeconds);

  // Timeframe obrigatório: M1 (60 segundos)
  if (timeframeSeconds !== 60) {
    return {
      state: 'BLOQUEADO',
      stateLabel: 'Timeframe incompatível',
      timeframeSeconds,
      timeframeLabel: tfLabel,
      cycleStartSec: Math.floor(refNowSec / 300) * 300,
      cycleEndSec: Math.floor(refNowSec / 300) * 300 + 300,
      cycleLabel: formatQuadrantLabel(Math.floor(refNowSec / 300) * 300),
      quadrantLabel: formatQuadrantLabel(Math.floor(refNowSec / 300) * 300),
      candlesPerCycle: 5,
      candlesInCycle: [],
      referenceCandles: [],
      greenCount: 0,
      redCount: 0,
      neutralCount: 0,
      minorityColor: 'NENHUMA',
      sequenceTag: null,
      sequenceLabel: 'Timeframe incompatível',
      alternationType: 'INCOMPLETO',
      alternationLabel: 'Exige M1',
      indecisionCount: 0,
      direction: 'AGUARDAR',
      entryWindowOpen: false,
      entryWindowRemainingSec: 0,
      validationResult: `Rejeitado: MHI exige timeframe M1 (atual: ${tfLabel})`,
      confidenceScore: 30,
      valid: false,
      reason: `Timeframe obrigatório da MHI é M1 (1 minuto). Timeframe atual: ${tfLabel}.`,
    };
  }

  // Alinhamento ao relógio da corretora em intervalos de 5 minutos (300 segundos)
  const currentBlockStartSec = Math.floor(refNowSec / 300) * 300;
  const currentBlockEndSec = currentBlockStartSec + 300;
  const secondsIntoCurrentBlock = refNowSec - currentBlockStartSec;
  const inFirstCandle = secondsIntoCurrentBlock < 60;

  // O quadrante concluído cuja análise determina a entrada
  const concludedQuadrantStartSec = inFirstCandle
    ? currentBlockStartSec - 300
    : currentBlockStartSec;
  const concludedQuadrantEndSec = concludedQuadrantStartSec + 300;
  const concludedQuadrantLabel = formatQuadrantLabel(concludedQuadrantStartSec);
  const nextQuadrantStartSec = concludedQuadrantEndSec;
  const nextQuadrantLabel = formatQuadrantLabel(nextQuadrantStartSec);

  // Verificação de integridade dos dados das velas
  if (!dataFresh || closedCandles.length < 5) {
    return {
      state: 'BLOQUEADO',
      stateLabel: 'Dados insuficientes',
      timeframeSeconds: 60,
      timeframeLabel: 'M1',
      cycleStartSec: concludedQuadrantStartSec,
      cycleEndSec: concludedQuadrantEndSec,
      cycleLabel: concludedQuadrantLabel,
      quadrantLabel: concludedQuadrantLabel,
      concludedQuadrantStartSec,
      concludedQuadrantEndSec,
      nextQuadrantStartSec,
      candlesPerCycle: 5,
      candlesInCycle: [],
      referenceCandles: [],
      greenCount: 0,
      redCount: 0,
      neutralCount: 0,
      minorityColor: 'NENHUMA',
      sequenceTag: null,
      sequenceLabel: 'Sem dados suficientes',
      alternationType: 'INCOMPLETO',
      alternationLabel: 'Dados insuficientes',
      indecisionCount: 0,
      direction: 'AGUARDAR',
      entryWindowOpen: false,
      entryWindowRemainingSec: 0,
      validationResult: 'Rejeitado: dados de velas fechadas insuficientes ou desatualizados',
      confidenceScore: 30,
      valid: false,
      reason: 'Dados de velas fechadas insuficientes ou desatualizados para validar o quadrante MHI.',
    };
  }

  // Localizar as 3 últimas velas fechadas do quadrante concluído:
  // No quadrante [startSec, startSec + 300):
  // Vela 3: startSec + 120 (:02)
  // Vela 4: startSec + 180 (:03)
  // Vela 5: startSec + 240 (:04, fecho em startSec + 300)
  const target3From = concludedQuadrantStartSec + 120;
  const target4From = concludedQuadrantStartSec + 180;
  const target5From = concludedQuadrantStartSec + 240;
  const toleranceSec = 3;

  const c3 = closedCandles.find(
    (c) => Math.abs(c.from - target3From) <= toleranceSec && c.to <= refNowSec + 1,
  );
  const c4 = closedCandles.find(
    (c) => Math.abs(c.from - target4From) <= toleranceSec && c.to <= refNowSec + 1,
  );
  const c5 = closedCandles.find(
    (c) => Math.abs(c.from - target5From) <= toleranceSec && c.to <= refNowSec + 1,
  );

  // Se ainda estamos no meio do quadrante atual (minutos :01, :02, :03, :04):
  if (!inFirstCandle) {
    const closedCountInCurrent = Math.min(5, Math.floor(secondsIntoCurrentBlock / 60));
    return {
      state: 'ANALISANDO',
      stateLabel: `A aguardar quadrante (${closedCountInCurrent}/5)`,
      timeframeSeconds: 60,
      timeframeLabel: 'M1',
      cycleStartSec: currentBlockStartSec,
      cycleEndSec: currentBlockEndSec,
      cycleLabel: formatQuadrantLabel(currentBlockStartSec),
      quadrantLabel: formatQuadrantLabel(currentBlockStartSec),
      concludedQuadrantStartSec,
      concludedQuadrantEndSec,
      nextQuadrantStartSec: currentBlockEndSec,
      candlesPerCycle: 5,
      candlesInCycle: [],
      referenceCandles: [],
      greenCount: 0,
      redCount: 0,
      neutralCount: 0,
      minorityColor: 'NENHUMA',
      sequenceTag: null,
      sequenceLabel: 'A aguardar conclusão do quadrante',
      alternationType: 'INCOMPLETO',
      alternationLabel: `Quadrante em formação (${closedCountInCurrent}/5 velas)`,
      indecisionCount: 0,
      direction: 'AGUARDAR',
      entryWindowOpen: false,
      entryWindowRemainingSec: 0,
      validationResult: 'A aguardar encerramento do quadrante',
      confidenceScore: 40,
      valid: false,
      reason: `Quadrante ${formatQuadrantLabel(currentBlockStartSec)} em formação. Entrada autorizada exclusivamente na 1ª vela do quadrante seguinte.`,
    };
  }

  // Estamos na 1ª vela do novo quadrante (minuto :00, de 0 a 59 segundos):
  // As 3 velas de referência do quadrante concluído devem estar disponíveis
  if (!c3 || !c4 || !c5) {
    return {
      state: 'BLOQUEADO',
      stateLabel: 'Quadrante incompleto',
      timeframeSeconds: 60,
      timeframeLabel: 'M1',
      cycleStartSec: concludedQuadrantStartSec,
      cycleEndSec: concludedQuadrantEndSec,
      cycleLabel: concludedQuadrantLabel,
      quadrantLabel: concludedQuadrantLabel,
      concludedQuadrantStartSec,
      concludedQuadrantEndSec,
      nextQuadrantStartSec,
      candlesPerCycle: 5,
      candlesInCycle: [],
      referenceCandles: [],
      greenCount: 0,
      redCount: 0,
      neutralCount: 0,
      minorityColor: 'NENHUMA',
      sequenceTag: null,
      sequenceLabel: 'Velas de referência em falta',
      alternationType: 'INCOMPLETO',
      alternationLabel: 'Velas em falta',
      indecisionCount: 0,
      direction: 'AGUARDAR',
      entryWindowOpen: false,
      entryWindowRemainingSec: 0,
      validationResult: 'Rejeitado: velas de referência do quadrante anterior não localizadas',
      confidenceScore: 35,
      valid: false,
      reason: `Quadrante ${concludedQuadrantLabel} incompleto: não foram encontradas as 3 últimas velas fechadas.`,
    };
  }

  // Classificar cada uma das 3 últimas velas do quadrante concluído
  const ref1 = classifyCandleColor(c3);
  const ref2 = classifyCandleColor(c4);
  const ref3 = classifyCandleColor(c5);

  const referenceCandles: MhiCycleCandle[] = [
    {
      index: 1,
      from: c3.from,
      to: c3.to,
      open: c3.open,
      close: c3.close,
      max: c3.max,
      min: c3.min,
      color: ref1.color,
      type: ref1.type,
      bodyPercent: ref1.bodyPercent,
    },
    {
      index: 2,
      from: c4.from,
      to: c4.to,
      open: c4.open,
      close: c4.close,
      max: c4.max,
      min: c4.min,
      color: ref2.color,
      type: ref2.type,
      bodyPercent: ref2.bodyPercent,
    },
    {
      index: 3,
      from: c5.from,
      to: c5.to,
      open: c5.open,
      close: c5.close,
      max: c5.max,
      min: c5.min,
      color: ref3.color,
      type: ref3.type,
      bodyPercent: ref3.bodyPercent,
    },
  ];

  const greenCount =
    (ref1.color === 'VERDE' ? 1 : 0) +
    (ref2.color === 'VERDE' ? 1 : 0) +
    (ref3.color === 'VERDE' ? 1 : 0);
  const redCount =
    (ref1.color === 'VERMELHA' ? 1 : 0) +
    (ref2.color === 'VERMELHA' ? 1 : 0) +
    (ref3.color === 'VERMELHA' ? 1 : 0);
  const neutralCount =
    (ref1.color === 'NEUTRA' ? 1 : 0) +
    (ref2.color === 'NEUTRA' ? 1 : 0) +
    (ref3.color === 'NEUTRA' ? 1 : 0);

  const sequenceTag = `${shortColorChar(ref1.color)}${shortColorChar(ref2.color)}${shortColorChar(ref3.color)}`;
  const sequenceLabel = `${ref1.color} · ${ref2.color} · ${ref3.color}`;

  // Janela de entrada na 1ª vela do novo quadrante (primeiros 48s)
  const windowSec = getMhiEntryWindowSeconds(60);
  const elapsedInEntrySec = secondsIntoCurrentBlock;
  const entryWindowOpen = elapsedInEntrySec >= 0 && elapsedInEntrySec <= windowSec;
  const entryWindowRemainingSec = entryWindowOpen ? Math.max(0, windowSec - elapsedInEntrySec) : 0;

  // Verificação de duplicação para o mesmo quadrante
  const alreadyExecuted =
    executedQuadrants instanceof Set
      ? executedQuadrants.has(currentBlockStartSec)
      : executedQuadrants instanceof Map
        ? executedQuadrants.has(currentBlockStartSec)
        : false;

  // 5. REGRA DA MINORIA MHI (Critérios objetivos sem qualquer confluência externa)
  let direction: TradeDirection | 'AGUARDAR' = 'AGUARDAR';
  let minorityColor: 'VERDE' | 'VERMELHA' | 'NEUTRA' | 'NENHUMA' = 'NENHUMA';
  let score = 40;
  let valid = false;
  let validationResult = '';
  let reason = '';
  let alternationType: MhiSnapshot['alternationType'] = 'PREDOMINANCIA';
  let alternationLabel = '';

  if (neutralCount > 0) {
    // Presença de vela neutra impede determinar uma minoria única
    direction = 'AGUARDAR';
    minorityColor = 'NEUTRA';
    score = 40;
    valid = false;
    alternationType = 'INDECISAO';
    alternationLabel = `Indecisão (${neutralCount} vela neutra/Doji)`;
    validationResult = `Rejeitado: presença de ${neutralCount} vela(s) neutra(s) (Doji)`;
    reason = `Quadrante ${concludedQuadrantLabel} contém ${neutralCount} vela(s) neutra(s) (Doji) — minoria indefinida. Operação retida.`;
  } else if (greenCount === redCount) {
    // Empate na contagem de cores
    direction = 'AGUARDAR';
    minorityColor = 'NENHUMA';
    score = 40;
    valid = false;
    alternationType = 'ALTERNANCIA';
    alternationLabel = 'Empate de cores';
    validationResult = 'Rejeitado: empate na contagem de cores';
    reason = `Quadrante ${concludedQuadrantLabel} com empate entre verdes e vermelhas — sem minoria identificada.`;
  } else if (greenCount < redCount) {
    // Minoria VERDE -> CALL
    minorityColor = 'VERDE';
    direction = 'CALL';
    // 3 vermelhas e 0 verdes = unanimidade forte (score 95)
    // 2 vermelhas e 1 verde  = predominância 2x1 (score 90)
    score = redCount === 3 ? 95 : 90;
    valid = true;
    alternationType = redCount === 3 ? 'UNANIMIDADE' : 'PREDOMINANCIA';
    alternationLabel =
      redCount === 3
        ? '3 vermelhas e 0 verdes (Minoria VERDE)'
        : '2 vermelhas e 1 verde (Minoria VERDE)';
    validationResult = `Aprovado: Minoria VERDE -> CALL (${score}/100)`;
    reason = `MHI Quadrante ${concludedQuadrantLabel} (${sequenceLabel}): minoria VERDE identificada. Ordem CALL autorizada para a 1ª vela de ${nextQuadrantLabel}.`;
  } else {
    // Minoria VERMELHA -> PUT
    minorityColor = 'VERMELHA';
    direction = 'PUT';
    // 3 verdes e 0 vermelhas = unanimidade forte (score 95)
    // 2 verdes e 1 vermelha  = predominância 2x1 (score 90)
    score = greenCount === 3 ? 95 : 90;
    valid = true;
    alternationType = greenCount === 3 ? 'UNANIMIDADE' : 'PREDOMINANCIA';
    alternationLabel =
      greenCount === 3
        ? '3 verdes e 0 vermelhas (Minoria VERMELHA)'
        : '2 verdes e 1 vermelha (Minoria VERMELHA)';
    validationResult = `Aprovado: Minoria VERMELHA -> PUT (${score}/100)`;
    reason = `MHI Quadrante ${concludedQuadrantLabel} (${sequenceLabel}): minoria VERMELHA identificada. Ordem PUT autorizada para a 1ª vela de ${nextQuadrantLabel}.`;
  }

  // Verificação de duplicação: se já enviou ordem neste quadrante, bloqueia
  if (alreadyExecuted) {
    return {
      state: 'BLOQUEADO',
      stateLabel: 'Ordem já enviada neste quadrante',
      timeframeSeconds: 60,
      timeframeLabel: 'M1',
      cycleStartSec: concludedQuadrantStartSec,
      cycleEndSec: concludedQuadrantEndSec,
      cycleLabel: concludedQuadrantLabel,
      quadrantLabel: concludedQuadrantLabel,
      concludedQuadrantStartSec,
      concludedQuadrantEndSec,
      nextQuadrantStartSec,
      candlesPerCycle: 5,
      candlesInCycle: referenceCandles,
      referenceCandles,
      greenCount,
      redCount,
      neutralCount,
      minorityColor,
      sequenceTag,
      sequenceLabel,
      alternationType,
      alternationLabel,
      indecisionCount: neutralCount,
      direction: 'AGUARDAR',
      entryWindowOpen,
      entryWindowRemainingSec,
      validationResult: `Ordem já executada para o quadrante ${nextQuadrantLabel}`,
      confidenceScore: 30,
      valid: false,
      reason: `Entrada MHI já realizada no quadrante ${nextQuadrantLabel}. Proteção contra entradas duplicadas ativa.`,
      executedQuadrant: true,
    };
  }

  // Verificação de expiração da janela de entrada da 1ª vela
  if (!entryWindowOpen && valid) {
    return {
      state: 'BLOQUEADO',
      stateLabel: 'Janela de entrada expirada',
      timeframeSeconds: 60,
      timeframeLabel: 'M1',
      cycleStartSec: concludedQuadrantStartSec,
      cycleEndSec: concludedQuadrantEndSec,
      cycleLabel: concludedQuadrantLabel,
      quadrantLabel: concludedQuadrantLabel,
      concludedQuadrantStartSec,
      concludedQuadrantEndSec,
      nextQuadrantStartSec,
      candlesPerCycle: 5,
      candlesInCycle: referenceCandles,
      referenceCandles,
      greenCount,
      redCount,
      neutralCount,
      minorityColor,
      sequenceTag,
      sequenceLabel,
      alternationType,
      alternationLabel,
      indecisionCount: neutralCount,
      direction: 'AGUARDAR',
      entryWindowOpen: false,
      entryWindowRemainingSec: 0,
      validationResult: `Janela expirada (${elapsedInEntrySec}s > ${windowSec}s)`,
      confidenceScore: 35,
      valid: false,
      reason: `Janela de entrada da 1ª vela de ${nextQuadrantLabel} expirada (${elapsedInEntrySec}s > ${windowSec}s). A aguardar próximo quadrante.`,
    };
  }

  return {
    state: valid ? 'OPORTUNIDADE' : 'AGUARDAR',
    stateLabel: valid ? `Oportunidade MHI (${direction})` : 'A aguardar oportunidade',
    timeframeSeconds: 60,
    timeframeLabel: 'M1',
    cycleStartSec: concludedQuadrantStartSec,
    cycleEndSec: concludedQuadrantEndSec,
    cycleLabel: concludedQuadrantLabel,
    quadrantLabel: concludedQuadrantLabel,
    concludedQuadrantStartSec,
    concludedQuadrantEndSec,
    nextQuadrantStartSec,
    candlesPerCycle: 5,
    candlesInCycle: referenceCandles,
    referenceCandles,
    greenCount,
    redCount,
    neutralCount,
    minorityColor,
    sequenceTag,
    sequenceLabel,
    alternationType,
    alternationLabel,
    indecisionCount: neutralCount,
    direction,
    entryWindowOpen,
    entryWindowRemainingSec,
    validationResult,
    confidenceScore: score,
    valid,
    reason,
  };
}
