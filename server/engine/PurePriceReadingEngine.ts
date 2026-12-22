import type {
  Candle,
  IndependentStrategyAnalysis,
  LogicaDoPrecoSnapshot,
  MajorityDirection,
  PureCandleClass,
  PureMarketStructure,
  PurePriceEvidencePillar,
  PurePriceReadingSnapshot,
  TraderQuestionsAnswers,
} from '../../shared/types.ts';

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function classifySingleCandle(c: Candle, medianRange: number): {
  kind: PureCandleClass;
  label: string;
  body: number;
  range: number;
  upperWick: number;
  lowerWick: number;
  bodyPercent: number;
  upperWickPercent: number;
  lowerWickPercent: number;
  bodyToWickRatio: number;
  isBull: boolean;
  isBear: boolean;
} {
  const range = Math.max(1e-9, c.max - c.min);
  const body = Math.abs(c.close - c.open);
  const upperWick = Math.max(0, c.max - Math.max(c.open, c.close));
  const lowerWick = Math.max(0, Math.min(c.open, c.close) - c.min);
  const totalWick = upperWick + lowerWick;
  const bodyPercent = Math.round((body / range) * 100);
  const upperWickPercent = Math.round((upperWick / range) * 100);
  const lowerWickPercent = Math.round((lowerWick / range) * 100);
  const bodyToWickRatio = Number((body / Math.max(1e-9, totalWick)).toFixed(2));
  const isBull = c.close > c.open;
  const isBear = c.close < c.open;
  const isExpanded = medianRange > 0 && range >= medianRange * 1.15;

  let kind: PureCandleClass = 'EQUILIBRIO';
  let label = 'Vela de equilíbrio';

  if (bodyPercent <= 14) {
    kind = 'INDECISAO_DOJI';
    label = 'Vela de indecisão (doji)';
  } else if (lowerWickPercent >= 52 && upperWickPercent <= 24) {
    kind = 'REJEICAO_COMPRADORA';
    label = 'Rejeição compradora (pavio inferior longo)';
  } else if (upperWickPercent >= 52 && lowerWickPercent <= 24) {
    kind = 'REJEICAO_VENDEDORA';
    label = 'Rejeição vendedora (pavio superior longo)';
  } else if (isBull && bodyPercent >= 62 && (isExpanded || upperWickPercent <= 20)) {
    kind = 'VELA_FORCA_ALTA';
    label = 'Vela de força compradora';
  } else if (isBear && bodyPercent >= 62 && (isExpanded || lowerWickPercent <= 20)) {
    kind = 'VELA_FORCA_BAIXA';
    label = 'Vela de força vendedora';
  } else if (isBull) {
    label = 'Vela compradora moderada';
  } else if (isBear) {
    label = 'Vela vendedora moderada';
  }

  return {
    kind,
    label,
    body,
    range,
    upperWick,
    lowerWick,
    bodyPercent,
    upperWickPercent,
    lowerWickPercent,
    bodyToWickRatio,
    isBull,
    isBear,
  };
}

interface SwingPoint {
  index: number;
  price: number;
}

function findSwingHighs(candles: Candle[], lookback = 2): SwingPoint[] {
  const highs: SwingPoint[] = [];
  for (let i = lookback; i < candles.length - lookback; i++) {
    let ok = true;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j !== i && candles[j].max >= candles[i].max) {
        ok = false;
        break;
      }
    }
    if (ok) highs.push({ index: i, price: candles[i].max });
  }
  return highs;
}

function findSwingLows(candles: Candle[], lookback = 2): SwingPoint[] {
  const lows: SwingPoint[] = [];
  for (let i = lookback; i < candles.length - lookback; i++) {
    let ok = true;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j !== i && candles[j].min <= candles[i].min) {
        ok = false;
        break;
      }
    }
    if (ok) lows.push({ index: i, price: candles[i].min });
  }
  return lows;
}

/**
 * Pure OHLC Price-Reading Engine — ZERO TECHNICAL INDICATORS.
 *
 * Strictly analyzes raw candle OHLC geometry, swings, body/wick ratios,
 * sequences, breakouts/false breakouts, pullbacks, defense regions,
 * free space, and autonomous trading strategy outputs.
 *
 * Does NOT compute or import EMA, SMA, RSI, MACD, ADX, ATR, Stochastic,
 * CCI, or Bollinger Bands.
 */
export function evaluatePurePriceReading(params: {
  asset: string;
  candles: Candle[];
  timeframeSeconds: number;
  dataFresh: boolean;
  independentSignals?: IndependentStrategyAnalysis[];
  logicaDoPreco?: LogicaDoPrecoSnapshot | null;
  validatedHistoryWinRate?: number | null;
  validatedHistorySamples?: number;
  nowMs?: number;
}): PurePriceReadingSnapshot {
  const {
    asset,
    candles,
    timeframeSeconds,
    dataFresh,
    independentSignals = [],
    logicaDoPreco = null,
    validatedHistoryWinRate = null,
    validatedHistorySamples = 0,
    nowMs = Date.now(),
  } = params;

  const emptyOhlc = {
    open: 0,
    high: 0,
    low: 0,
    close: 0,
    range: 0,
    body: 0,
    upperWick: 0,
    lowerWick: 0,
    bodyPercent: 0,
    upperWickPercent: 0,
    lowerWickPercent: 0,
    bodyToWickRatio: 0,
  };

  if (!candles || candles.length < 5) {
    return {
      asset,
      timeframeSeconds,
      candleTime: candles?.[candles.length - 1]?.from ?? 0,
      dataFresh: false,
      ohlc: emptyOhlc,
      candleClass: 'INDECISAO_DOJI',
      candleClassLabel: 'Dados insuficientes',
      sequenceSummary: 'Sem histórico OHLC suficiente.',
      structure: 'INDEFINICAO',
      structureLabel: 'Indefinição (dados insuficientes)',
      structureDetail: 'Aguardar pelo menos 5 velas fechadas.',
      behaviorShift: 'Sem leitura',
      breakoutState: 'NENHUM',
      pullbackState: 'NENHUM',
      defenseAbove: null,
      defenseBelow: null,
      freeSpaceUpPercent: 0,
      freeSpaceDownPercent: 0,
      direction: 'HOLD',
      patternIdentified: 'Nenhum',
      responsibleStrategy: null,
      evidences: [],
      invalidations: ['Histórico insuficiente de velas OHLC.'],
      evidenceScore: 0,
      evidenceScoreDisclaimer: 'Score baseado em evidências de preço (não representa probabilidade de vitória).',
      evidencePillars: [],
      traderAnswers: {
        q1WhatPriceDoing: 'Sem dados suficientes de velas fechadas.',
        q2CurrentStructure: 'Indefinida.',
        q3TrendOrConsolidation: 'Indefinição.',
        q4DevelopingPattern: 'Nenhum padrão identificado.',
        q5StrategyRecognized: 'Nenhuma.',
        q6ProbableDirection: 'HOLD',
        q7WhatConfirmsEntry: 'Aguardar velas OHLC válidas e atualizadas.',
        q8WhatInvalidatesEntry: 'Dados insuficientes ou desatualizados.',
        q9CorrectEntryTiming: 'Aguardar atualização das velas.',
      },
      timestamp: nowMs,
    };
  }

  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const recent = candles.slice(-20);
  const medianRange = median(recent.map((c) => Math.max(1e-9, c.max - c.min)));
  const metrics = classifySingleCandle(last, medianRange);

  // Candle sequence analysis (last 5 closed candles)
  const seq5 = candles.slice(-5);
  const bullsInSeq = seq5.filter((c) => c.close > c.open).length;
  const bearsInSeq = seq5.filter((c) => c.close < c.open).length;
  const dojisInSeq = seq5.filter((c) => {
    const r = Math.max(1e-9, c.max - c.min);
    return Math.abs(c.close - c.open) / r <= 0.15;
  }).length;

  let alternating = 0;
  for (let i = 1; i < seq5.length; i++) {
    const prevDir = seq5[i - 1].close >= seq5[i - 1].open ? 1 : -1;
    const curDir = seq5[i].close >= seq5[i].open ? 1 : -1;
    if (prevDir !== curDir) alternating += 1;
  }

  let sequenceSummary = 'Sequência equilibrada.';
  if (dojisInSeq >= 3) {
    sequenceSummary = `Acúmulo de indecisão (${dojisInSeq}/5 velas doji).`;
  } else if (bullsInSeq >= 4) {
    sequenceSummary = `Fluxo comprador dominante (${bullsInSeq}/5 velas de alta).`;
  } else if (bearsInSeq >= 4) {
    sequenceSummary = `Fluxo vendedor dominante (${bearsInSeq}/5 velas de baixa).`;
  } else if (alternating >= 3) {
    sequenceSummary = 'Alternância constante entre compradores e vendedores (lateralização).';
  } else if (bullsInSeq > bearsInSeq) {
    sequenceSummary = `Pressão compradora moderada (${bullsInSeq} alta vs ${bearsInSeq} baixa).`;
  } else if (bearsInSeq > bullsInSeq) {
    sequenceSummary = `Pressão vendedora moderada (${bearsInSeq} baixa vs ${bullsInSeq} alta).`;
  }

  // Pure OHLC Swing Structure (HH/HL vs LH/LL vs Consolidação)
  const structWindow = candles.slice(-40);
  const swingHighs = findSwingHighs(structWindow, 2);
  const swingLows = findSwingLows(structWindow, 2);
  const lastHigh = swingHighs[swingHighs.length - 1];
  const prevHigh = swingHighs[swingHighs.length - 2];
  const lastLow = swingLows[swingLows.length - 1];
  const prevLow = swingLows[swingLows.length - 2];

  const hh = Boolean(lastHigh && prevHigh && lastHigh.price > prevHigh.price);
  const hl = Boolean(lastLow && prevLow && lastLow.price > prevLow.price);
  const lh = Boolean(lastHigh && prevHigh && lastHigh.price < prevHigh.price);
  const ll = Boolean(lastLow && prevLow && lastLow.price < prevLow.price);

  const windowMax = Math.max(...recent.map((c) => c.max));
  const windowMin = Math.min(...recent.map((c) => c.min));
  const windowSpan = Math.max(1e-9, windowMax - windowMin);

  let structure: PureMarketStructure = 'INDEFINICAO';
  let structureLabel = 'Indefinição estrutural';
  let structureDetail = 'Sem sequência clara de topos e fundos.';

  if (hh && hl) {
    structure = 'TENDENCIA_ALTA';
    structureLabel = 'Tendência de Alta (HH/HL)';
    structureDetail = 'Topos e fundos ascendentes confirmados pela estrutura OHLC.';
  } else if (lh && ll) {
    structure = 'TENDENCIA_BAIXA';
    structureLabel = 'Tendência de Baixa (LH/LL)';
    structureDetail = 'Topos e fundos descendentes confirmados pela estrutura OHLC.';
  } else if (alternating >= 3 || dojisInSeq >= 3 || (windowSpan <= medianRange * 3.8 && recent.length >= 12)) {
    structure = 'CONSOLIDACAO';
    structureLabel = 'Consolidação / Lateralização';
    structureDetail = 'Preço preso entre máximas e mínimas próximas sem rompimento sustentado.';
  } else if (last.close > (prevHigh?.price ?? windowMax) && hl) {
    structure = 'TENDENCIA_ALTA';
    structureLabel = 'Tendência de Alta (Rompimento)';
    structureDetail = 'Corpo rompeu topo anterior mantendo fundo ascendente.';
  } else if (last.close < (prevLow?.price ?? windowMin) && lh) {
    structure = 'TENDENCIA_BAIXA';
    structureLabel = 'Tendência de Baixa (Rompimento)';
    structureDetail = 'Corpo rompeu fundo anterior mantendo topo descendente.';
  }

  // Defense regions above and below current close (from OHLC swings + Logic of Price defenses)
  const highCandidates = [
    ...swingHighs.map((s) => s.price),
    ...(logicaDoPreco?.sellerDefenses?.filter((d) => !d.expired).map((d) => d.openPrice) ?? []),
  ].filter((p) => Number.isFinite(p) && p > last.close + medianRange * 0.05);
  const lowCandidates = [
    ...swingLows.map((s) => s.price),
    ...(logicaDoPreco?.buyerDefenses?.filter((d) => !d.expired).map((d) => d.openPrice) ?? []),
  ].filter((p) => Number.isFinite(p) && p < last.close - medianRange * 0.05);

  const defenseAbove = highCandidates.length > 0 ? Math.min(...highCandidates) : null;
  const defenseBelow = lowCandidates.length > 0 ? Math.max(...lowCandidates) : null;

  const freeSpaceUpRatio = defenseAbove !== null ? (defenseAbove - last.close) / Math.max(1e-9, medianRange) : 2.5;
  const freeSpaceDownRatio = defenseBelow !== null ? (last.close - defenseBelow) / Math.max(1e-9, medianRange) : 2.5;
  const freeSpaceUpPercent = Math.min(100, Math.round((freeSpaceUpRatio / 3) * 100));
  const freeSpaceDownPercent = Math.min(100, Math.round((freeSpaceDownRatio / 3) * 100));

  // Breakout / false breakout detection strictly from OHLC
  const prior20 = candles.slice(-21, -1);
  const priorHigh = prior20.length > 0 ? Math.max(...prior20.map((c) => c.max)) : last.max;
  const priorLow = prior20.length > 0 ? Math.min(...prior20.map((c) => c.min)) : last.min;
  let breakoutState: PurePriceReadingSnapshot['breakoutState'] = 'NENHUM';

  if (last.max > priorHigh && last.close <= priorHigh && metrics.upperWickPercent >= 35) {
    breakoutState = 'FALSO_ROMPIMENTO';
  } else if (last.min < priorLow && last.close >= priorLow && metrics.lowerWickPercent >= 35) {
    breakoutState = 'FALSO_ROMPIMENTO';
  } else if (last.close > priorHigh && metrics.bodyPercent >= 45) {
    breakoutState = 'ROMPIMENTO_ALTA';
  } else if (last.close < priorLow && metrics.bodyPercent >= 45) {
    breakoutState = 'ROMPIMENTO_BAIXA';
  }

  // Pullback detection strictly from OHLC
  let pullbackState: PurePriceReadingSnapshot['pullbackState'] = 'NENHUM';
  if (structure === 'TENDENCIA_ALTA' && prev.close < prev.open && metrics.isBull) {
    pullbackState = 'PULLBACK_ALTA';
  } else if (structure === 'TENDENCIA_BAIXA' && prev.close > prev.open && metrics.isBear) {
    pullbackState = 'PULLBACK_BAIXA';
  }

  // Behavior shift
  let behaviorShift = 'Sem mudança brusca de comportamento.';
  if (breakoutState === 'FALSO_ROMPIMENTO') {
    behaviorShift = 'Falso rompimento com rejeição — possível reversão ou armadilha de liquidez.';
  } else if (breakoutState === 'ROMPIMENTO_ALTA') {
    behaviorShift = 'Rompimento de máxima anterior com corpo comprador.';
  } else if (breakoutState === 'ROMPIMENTO_BAIXA') {
    behaviorShift = 'Rompimento de mínima anterior com corpo vendedor.';
  } else if (pullbackState === 'PULLBACK_ALTA') {
    behaviorShift = 'Recuo vendedor encerrado por vela de retoma compradora.';
  } else if (pullbackState === 'PULLBACK_BAIXA') {
    behaviorShift = 'Recuo comprador encerrado por vela de retoma vendedora.';
  } else if (metrics.kind === 'INDECISAO_DOJI') {
    behaviorShift = 'Perda momentânea de força direcional (indecisão).';
  }

  // Independent strategy agreement summary (excluding HOLD)
  const validCallStrats = independentSignals.filter((s) => s.direction === 'CALL');
  const validPutStrats = independentSignals.filter((s) => s.direction === 'PUT');
  const leadStrat =
    validCallStrats.length > validPutStrats.length
      ? [...validCallStrats].sort((a, b) => Number(b.authorized) - Number(a.authorized) || b.score - a.score)[0]
      : validPutStrats.length > validCallStrats.length
        ? [...validPutStrats].sort((a, b) => Number(b.authorized) - Number(a.authorized) || b.score - a.score)[0]
        : null;

  let direction: MajorityDirection = 'HOLD';
  if (validCallStrats.length > validPutStrats.length) direction = 'CALL';
  else if (validPutStrats.length > validCallStrats.length) direction = 'PUT';

  const alignedCount =
    direction === 'CALL'
      ? validCallStrats.length
      : direction === 'PUT'
        ? validPutStrats.length
        : 0;
  const totalDirVotes = validCallStrats.length + validPutStrats.length;

  // Build 8-pillar Evidence-Based Score (0–100, ZERO technical indicators)
  const pillarEstrutura =
    structure === 'TENDENCIA_ALTA' || structure === 'TENDENCIA_BAIXA'
      ? (direction === 'CALL' && structure === 'TENDENCIA_ALTA') ||
        (direction === 'PUT' && structure === 'TENDENCIA_BAIXA')
        ? 16
        : 7
      : structure === 'CONSOLIDACAO'
        ? 8
        : 4;

  const hasStrongPattern =
    breakoutState !== 'NENHUM' ||
    pullbackState !== 'NENHUM' ||
    metrics.kind === 'REJEICAO_COMPRADORA' ||
    metrics.kind === 'REJEICAO_VENDEDORA' ||
    metrics.kind === 'VELA_FORCA_ALTA' ||
    metrics.kind === 'VELA_FORCA_BAIXA' ||
    Boolean(logicaDoPreco?.firstRecord?.decision && logicaDoPreco.firstRecord.decision !== 'AGUARDAR') ||
    Boolean(logicaDoPreco?.doublePositionDetail?.identified);
  const pillarPadrao = hasStrongPattern ? 14 : 6;

  const candleConfirmsDir =
    (direction === 'CALL' && (metrics.kind === 'VELA_FORCA_ALTA' || metrics.kind === 'REJEICAO_COMPRADORA' || metrics.isBull)) ||
    (direction === 'PUT' && (metrics.kind === 'VELA_FORCA_BAIXA' || metrics.kind === 'REJEICAO_VENDEDORA' || metrics.isBear));
  const pillarConfirmacao =
    direction !== 'HOLD' && candleConfirmsDir
      ? metrics.kind.includes('FORCA') || metrics.kind.includes('REJEICAO')
        ? 15
        : 10
      : 4;

  const nearDefense =
    (direction === 'CALL' && defenseBelow !== null && (last.close - defenseBelow) <= medianRange * 1.4) ||
    (direction === 'PUT' && defenseAbove !== null && (defenseAbove - last.close) <= medianRange * 1.4) ||
    pullbackState !== 'NENHUM';
  const pillarRegiao = nearDefense ? 11 : 6;

  const freeSpaceOk =
    direction === 'CALL'
      ? freeSpaceUpRatio >= 1.2
      : direction === 'PUT'
        ? freeSpaceDownRatio >= 1.2
        : false;
  const pillarEspaco = freeSpaceOk
    ? 11
    : direction === 'CALL'
      ? Math.round((freeSpaceUpPercent / 100) * 10)
      : direction === 'PUT'
        ? Math.round((freeSpaceDownPercent / 100) * 10)
        : 4;

  const pillarContexto =
    dojisInSeq >= 3
      ? 2
      : (direction === 'CALL' && bullsInSeq >= 3) || (direction === 'PUT' && bearsInSeq >= 3)
        ? 10
        : alternating >= 3
          ? 4
          : 6;

  const pillarHistorico =
    validatedHistorySamples >= 5 && validatedHistoryWinRate !== null
      ? Math.max(0, Math.min(8, Math.round((validatedHistoryWinRate / 100) * 8)))
      : 4; // Neutral baseline when no real history exists (never invents wins!)

  const ratio = totalDirVotes > 0 ? alignedCount / totalDirVotes : 0;
  const pillarConcordancia =
    direction !== 'HOLD' && totalDirVotes > 0
      ? Math.min(
          15,
          Math.round(ratio * 10 + Math.min(5, alignedCount * 1.2)),
        )
      : 0;

  const evidencePillars: PurePriceEvidencePillar[] = [
    { key: 'estrutura', label: 'Qualidade da Estrutura', score: pillarEstrutura, maxScore: 16, detail: structureLabel },
    { key: 'padrao', label: 'Clareza do Padrão', score: pillarPadrao, maxScore: 14, detail: behaviorShift },
    { key: 'confirmacao', label: 'Força da Confirmação', score: pillarConfirmacao, maxScore: 15, detail: metrics.label },
    { key: 'regiao_entrada', label: 'Região de Entrada', score: pillarRegiao, maxScore: 11, detail: nearDefense ? 'Próximo de defesa / zona de recuo' : 'Meio do movimento' },
    { key: 'espaco_livre', label: 'Espaço Livre', score: pillarEspaco, maxScore: 11, detail: direction === 'CALL' ? `${freeSpaceUpPercent}% livre até topo` : direction === 'PUT' ? `${freeSpaceDownPercent}% livre até fundo` : 'A aguardar direção' },
    { key: 'contexto_velas', label: 'Contexto das Velas', score: pillarContexto, maxScore: 10, detail: sequenceSummary },
    { key: 'historico_validado', label: 'Histórico Validado', score: pillarHistorico, maxScore: 8, detail: validatedHistorySamples >= 5 && validatedHistoryWinRate !== null ? `${validatedHistoryWinRate.toFixed(1)}% (${validatedHistorySamples} ops reais)` : 'Base neutra (sem amostra suficiente)' },
    { key: 'concordancia_estrategias', label: 'Concordância Estratégias', score: pillarConcordancia, maxScore: 15, detail: totalDirVotes > 0 ? `${alignedCount}/${totalDirVotes} votos a favor` : 'Sem votos válidos' },
  ];

  const evidenceScore = dataFresh
    ? Math.max(0, Math.min(100, evidencePillars.reduce((acc, p) => acc + p.score, 0)))
    : 0;

  // Pattern label
  let patternIdentified = metrics.label;
  if (leadStrat) {
    patternIdentified = `${leadStrat.strategyName} · ${metrics.label}`;
  } else if (pullbackState !== 'NENHUM') {
    patternIdentified = pullbackState === 'PULLBACK_ALTA' ? 'Pullback de Alta (OHLC)' : 'Pullback de Baixa (OHLC)';
  } else if (breakoutState === 'FALSO_ROMPIMENTO') {
    patternIdentified = 'Falso Rompimento com Rejeição';
  }

  // Evidences & invalidations
  const evidences: string[] = [];
  if (structure === 'TENDENCIA_ALTA' || structure === 'TENDENCIA_BAIXA') {
    evidences.push(structureLabel);
  }
  if (candleConfirmsDir && direction !== 'HOLD') {
    evidences.push(`${metrics.label} confirma ${direction}`);
  }
  if (freeSpaceOk && direction !== 'HOLD') {
    evidences.push(`Espaço livre favorável até próxima região de defesa`);
  }
  if (alignedCount > 0 && direction !== 'HOLD') {
    evidences.push(`${alignedCount} estratégia(s) independente(s) alinhada(s) em ${direction}`);
  }
  if (pullbackState !== 'NENHUM') {
    evidences.push(pullbackState === 'PULLBACK_ALTA' ? 'Recuo comprador concluído' : 'Recuo vendedor concluído');
  }

  const invalidations: string[] = [];
  if (!dataFresh) invalidations.push('Velas desatualizadas ou incompletas.');
  if (breakoutState === 'FALSO_ROMPIMENTO') invalidations.push('Falso rompimento / armadilha de pavio.');
  if (dojisInSeq >= 3) invalidations.push('Excesso de velas de indecisão (dojis).');
  if (direction === 'CALL' && defenseAbove !== null && freeSpaceUpRatio < 0.6) {
    invalidations.push(`Resistência/defesa vendedora imediata em ${defenseAbove.toFixed(5)}.`);
  }
  if (direction === 'PUT' && defenseBelow !== null && freeSpaceDownRatio < 0.6) {
    invalidations.push(`Suporte/defesa compradora imediata em ${defenseBelow.toFixed(5)}.`);
  }

  // 9 Trader Questions — explicit plain-Portuguese reasoning
  const timingHint =
    leadStrat?.opportunityType === 'VELA_ATUAL'
      ? 'VELA_ATUAL: aguardar recuo/retorno à zona da abertura (janela máx. 30s).'
      : 'PRÓXIMA_VELA: preparar sinal e disparar ~1s antes do fecho da vela atual.';

  const traderAnswers: TraderQuestionsAnswers = {
    q1WhatPriceDoing: `${metrics.label} (corpo ${metrics.bodyPercent}% · pavio sup. ${metrics.upperWickPercent}% · pavio inf. ${metrics.lowerWickPercent}%). ${sequenceSummary}`,
    q2CurrentStructure: `${structureLabel} — ${structureDetail}`,
    q3TrendOrConsolidation:
      structure === 'TENDENCIA_ALTA'
        ? 'Tendência de alta.'
        : structure === 'TENDENCIA_BAIXA'
          ? 'Tendência de baixa.'
          : structure === 'CONSOLIDACAO'
            ? 'Consolidação / lateralização.'
            : 'Indefinição.',
    q4DevelopingPattern: patternIdentified,
    q5StrategyRecognized: leadStrat ? `${leadStrat.strategyName} (${leadStrat.score}/100)` : 'Nenhuma estratégia confirmada.',
    q6ProbableDirection: direction,
    q7WhatConfirmsEntry:
      evidences.length > 0 ? evidences.join(' · ') : 'Aguardar vela e padrão validado segundo as regras da estratégia.',
    q8WhatInvalidatesEntry:
      invalidations.length > 0 ? invalidations.join(' · ') : 'Perda da estrutura ou fecho contrário à zona de entrada.',
    q9CorrectEntryTiming: timingHint,
  };

  return {
    asset,
    timeframeSeconds,
    candleTime: last.from,
    dataFresh,
    ohlc: {
      open: last.open,
      high: last.max,
      low: last.min,
      close: last.close,
      range: metrics.range,
      body: metrics.body,
      upperWick: metrics.upperWick,
      lowerWick: metrics.lowerWick,
      bodyPercent: metrics.bodyPercent,
      upperWickPercent: metrics.upperWickPercent,
      lowerWickPercent: metrics.lowerWickPercent,
      bodyToWickRatio: metrics.bodyToWickRatio,
    },
    candleClass: metrics.kind,
    candleClassLabel: metrics.label,
    sequenceSummary,
    structure,
    structureLabel,
    structureDetail,
    behaviorShift,
    breakoutState,
    pullbackState,
    defenseAbove,
    defenseBelow,
    freeSpaceUpPercent,
    freeSpaceDownPercent,
    direction,
    patternIdentified,
    responsibleStrategy: leadStrat?.strategyName ?? null,
    evidences,
    invalidations,
    evidenceScore,
    evidenceScoreDisclaimer: 'Score baseado em evidências de preço (não representa probabilidade de vitória).',
    evidencePillars,
    traderAnswers,
    timestamp: nowMs,
  };
}
