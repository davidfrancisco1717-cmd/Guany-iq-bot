import type {
  Candle,
  CommandCandleAnalysis,
  CommandCandleMetrics,
  CommandCandleModel,
  CommandCandleStrength,
  CommandCandleThresholds,
  PriceActionSnapshot,
  TradeDirection,
} from '../../shared/types.ts';

export const DEFAULT_COMMAND_CANDLE_THRESHOLDS: CommandCandleThresholds = {
  lookbackCandles: 15,
  minBodyPercentCommand: 70,
  maxOpposingWickPercent: 18,
  minClosePositionCallPercent: 80,
  maxClosePositionPutPercent: 20,
  minBodyExpansionMultiplier: 1.35,
  maxAnomalyMultiplier: 3.2,
};

const STRENGTH_LABELS: Record<CommandCandleStrength, string> = {
  VELA_FRACA: 'Vela fraca',
  VELA_MODERADA: 'Vela moderada',
  VELA_FORTE: 'Vela forte',
  VELA_DE_COMANDO: 'Vela de comando',
};

const MODEL_LABELS: Record<CommandCandleModel, string> = {
  MODELO_A_CONTINUACAO: 'Modelo A — Continuação',
  MODELO_B_RETESTE: 'Modelo B — Reteste',
  MODELO_C_REVERSAO: 'Modelo C — Reversão',
  NENHUM: 'Nenhum modelo ativo',
};

export function analyzeCandleMetrics(
  candles: Candle[],
  candleIndex: number,
  thresholds: CommandCandleThresholds = DEFAULT_COMMAND_CANDLE_THRESHOLDS,
): CommandCandleMetrics {
  const safeIndex = Math.max(0, Math.min(candles.length - 1, candleIndex));
  const c = candles[safeIndex];
  const lookbackCount = Math.max(10, Math.min(20, Math.round(thresholds.lookbackCandles)));
  const start = Math.max(0, safeIndex - lookbackCount);
  const lookback = candles.slice(start, safeIndex);

  const totalRange = Math.max(1e-9, c.max - c.min);
  const bodySize = Math.abs(c.close - c.open);
  const bodyPercent = (bodySize / totalRange) * 100;
  const upperWickSize = Math.max(0, c.max - Math.max(c.open, c.close));
  const lowerWickSize = Math.max(0, Math.min(c.open, c.close) - c.min);
  const upperWickPercent = (upperWickSize / totalRange) * 100;
  const lowerWickPercent = (lowerWickSize / totalRange) * 100;
  const closePositionPercent = ((c.close - c.min) / totalRange) * 100;

  const direction: CommandCandleMetrics['direction'] =
    c.close > c.open ? 'ALTA' : c.close < c.open ? 'BAIXA' : 'NEUTRO';

  const avgBodyLookback =
    lookback.length > 0
      ? lookback.reduce((sum, item) => sum + Math.abs(item.close - item.open), 0) / lookback.length
      : bodySize;

  const bodyVsLookbackRatio = avgBodyLookback > 0 ? bodySize / avgBodyLookback : 1;

  // Check if volume source is reliable (positive & varying across lookback)
  const vols = lookback.map((item) => item.volume).filter((v) => v > 0);
  const volumeAvailable =
    c.volume > 0 && vols.length >= Math.max(5, Math.floor(lookback.length * 0.6)) && new Set(vols).size > 1;
  const avgVol = volumeAvailable ? vols.reduce((a, b) => a + b, 0) / vols.length : 0;
  const volumeRatio = volumeAvailable && avgVol > 0 ? Number((c.volume / avgVol).toFixed(2)) : null;

  // Quantitative strength classification (never classifies solely by color or size alone)
  let strengthClass: CommandCandleStrength = 'VELA_MODERADA';

  const isCommandCall =
    direction === 'ALTA' &&
    bodyPercent >= thresholds.minBodyPercentCommand &&
    upperWickPercent <= thresholds.maxOpposingWickPercent &&
    closePositionPercent >= thresholds.minClosePositionCallPercent &&
    bodyVsLookbackRatio >= thresholds.minBodyExpansionMultiplier &&
    bodyVsLookbackRatio <= thresholds.maxAnomalyMultiplier;

  const isCommandPut =
    direction === 'BAIXA' &&
    bodyPercent >= thresholds.minBodyPercentCommand &&
    lowerWickPercent <= thresholds.maxOpposingWickPercent &&
    closePositionPercent <= thresholds.maxClosePositionPutPercent &&
    bodyVsLookbackRatio >= thresholds.minBodyExpansionMultiplier &&
    bodyVsLookbackRatio <= thresholds.maxAnomalyMultiplier;

  if (lookback.length >= 8 && (isCommandCall || isCommandPut)) {
    strengthClass = 'VELA_DE_COMANDO';
  } else if (bodyPercent < 38 || bodyVsLookbackRatio < 0.75 || direction === 'NEUTRO') {
    strengthClass = 'VELA_FRACA';
  } else if (bodyPercent >= 55 && bodyVsLookbackRatio >= 1.15) {
    strengthClass = 'VELA_FORTE';
  }

  return {
    candleTime: c.from,
    direction,
    bodySize,
    totalRange,
    bodyPercent: Number(bodyPercent.toFixed(1)),
    upperWickSize,
    upperWickPercent: Number(upperWickPercent.toFixed(1)),
    lowerWickSize,
    lowerWickPercent: Number(lowerWickPercent.toFixed(1)),
    closePositionPercent: Number(closePositionPercent.toFixed(1)),
    avgBodyLookback,
    bodyVsLookbackRatio: Number(bodyVsLookbackRatio.toFixed(2)),
    volumeAvailable,
    volume: c.volume,
    volumeRatio,
    strengthClass,
    strengthLabel: STRENGTH_LABELS[strengthClass],
  };
}

export function evaluateCommandCandleModule(params: {
  candles: Candle[];
  atr: number;
  timeframeSeconds: number;
  durationMinutes: number;
  volatilityState: 'IDEAL' | 'BAIXA' | 'EXTREMA';
  dataFresh: boolean;
  priceAction: PriceActionSnapshot;
  thresholds?: CommandCandleThresholds;
}): CommandCandleAnalysis {
  const {
    candles,
    atr,
    timeframeSeconds,
    durationMinutes,
    volatilityState,
    dataFresh,
    priceAction,
    thresholds = DEFAULT_COMMAND_CANDLE_THRESHOLDS,
  } = params;

  const lastIdx = candles.length - 1;
  const currentMetrics = analyzeCandleMetrics(candles, lastIdx, thresholds);
  const prevMetrics = lastIdx >= 1 ? analyzeCandleMetrics(candles, lastIdx - 1, thresholds) : currentMetrics;
  const lastCandle = candles[lastIdx];
  const prevCandle = candles[Math.max(0, lastIdx - 1)];

  // Identify most recent command candle among current (offset 0) or last 4 closed candles
  let commandOffset = -1;
  let commandMetrics = currentMetrics;
  for (let offset = 0; offset <= Math.min(4, lastIdx); offset++) {
    const m = offset === 0 ? currentMetrics : analyzeCandleMetrics(candles, lastIdx - offset, thresholds);
    if (m.strengthClass === 'VELA_DE_COMANDO') {
      commandOffset = offset;
      commandMetrics = m;
      break;
    }
  }

  const commandCandleDetected = commandOffset >= 0;
  const refMetrics = commandCandleDetected ? commandMetrics : currentMetrics;
  const identifiedDirection: CommandCandleAnalysis['identifiedDirection'] =
    refMetrics.direction === 'ALTA' ? 'CALL' : refMetrics.direction === 'BAIXA' ? 'PUT' : 'NEUTRO';

  const currentCandleState =
    currentMetrics.strengthClass === 'VELA_DE_COMANDO'
      ? `Vela atual é ${currentMetrics.strengthLabel} (${currentMetrics.direction})`
      : commandOffset > 0
      ? `Vela atual (${currentMetrics.strengthLabel}) após Vela de Comando há ${commandOffset} vela(s)`
      : `Vela atual: ${currentMetrics.strengthLabel} (${currentMetrics.direction})`;

  const price = lastCandle.close;
  const zoneBuffer = Math.max(atr * 0.55, 1e-6);

  // Opposing barriers (Rule 3: never enter directly against important support/resistance ahead of price)
  const blockingResistance = priceAction.keyZones.find(
    (z) =>
      (z.kind === 'RESISTANCE' || z.kind === 'SUPPLY') &&
      z.touches >= 2 &&
      z.midpoint >= price - zoneBuffer * 0.15 &&
      z.low <= price + zoneBuffer,
  );
  const blockingSupport = priceAction.keyZones.find(
    (z) =>
      (z.kind === 'SUPPORT' || z.kind === 'DEMAND') &&
      z.touches >= 2 &&
      z.midpoint <= price + zoneBuffer * 0.15 &&
      z.high >= price - zoneBuffer,
  );

  // Measure free room solely against multi-reaction S&R zones and nearest S&R extremes (pure Binary Price Action)
  const resZonesAbove = priceAction.keyZones
    .filter((z) => (z.kind === 'RESISTANCE' || z.kind === 'SUPPLY') && z.touches >= 1 && z.low > price)
    .map((z) => z.low);
  const supZonesBelow = priceAction.keyZones
    .filter((z) => (z.kind === 'SUPPORT' || z.kind === 'DEMAND') && z.touches >= 1 && z.high < price)
    .map((z) => z.high);

  const upBarriers = [
    ...resZonesAbove,
    ...(priceAction.nearestBSL && priceAction.nearestBSL > price ? [priceAction.nearestBSL] : []),
  ];
  const downBarriers = [
    ...supZonesBelow,
    ...(priceAction.nearestSSL && priceAction.nearestSSL < price ? [priceAction.nearestSSL] : []),
  ];
  const nearestUpBarrier = upBarriers.length > 0 ? Math.min(...upBarriers) : null;
  const nearestDownBarrier = downBarriers.length > 0 ? Math.max(...downBarriers) : null;

  const roomUpAtr = nearestUpBarrier !== null ? (nearestUpBarrier - price) / Math.max(atr, 1e-9) : 2.0;
  const roomDownAtr = nearestDownBarrier !== null ? (price - nearestDownBarrier) / Math.max(atr, 1e-9) : 2.0;

  // Evaluate the 3 independent models (Modelo A, Modelo B, Modelo C)
  const evalModelA = (): {
    matched: boolean;
    dir: TradeDirection | null;
    present: string[];
    missing: string[];
    score: number;
  } => {
    const present: string[] = [];
    const missing: string[] = [];
    if (!commandCandleDetected || commandOffset > 1) {
      missing.push('Nenhuma vela de comando recente (offset 0–1) para continuação');
      return { matched: false, dir: null, present, missing, score: 0 };
    }

    const dir: TradeDirection = commandMetrics.direction === 'ALTA' ? 'CALL' : 'PUT';
    const trendAligned =
      (dir === 'CALL' && priceAction.marketState === 'TENDÊNCIA DE ALTA') ||
      (dir === 'PUT' && priceAction.marketState === 'TENDÊNCIA DE BAIXA');
    const impulseBreakAligned =
      (dir === 'CALL' && lastCandle.close > prevCandle.max && priceAction.structureTag !== 'LH/LL') ||
      (dir === 'PUT' && lastCandle.close < prevCandle.min && priceAction.structureTag !== 'HH/HL');

    if (trendAligned) present.push(`Tendência alinhada (${priceAction.marketState})`);
    else missing.push('Tendência principal não acompanha a vela de comando');

    if (impulseBreakAligned) present.push('Continuidade de máximo/mínimo confirmada na direção do comando');
    else missing.push('Sem rompimento da vela anterior na direção da vela de comando');

    const noBlockingBarrier = dir === 'CALL' ? !blockingResistance : !blockingSupport;
    if (noBlockingBarrier) present.push('Sem resistência/suporte imediato a bloquear');
    else {
      missing.push(
        dir === 'CALL'
          ? 'Entrada bloqueada por resistência/oferta imediata acima'
          : 'Entrada bloqueada por suporte/procura imediata abaixo',
      );
    }

    // Next candle reaction if command candle was c[-2] (offset 1)
    let reactionConfirmed = false;
    if (commandOffset === 1) {
      const cmdMid = (prevCandle.open + prevCandle.close) / 2;
      const holdsMid = dir === 'CALL' ? lastCandle.close >= cmdMid && lastCandle.close >= lastCandle.open : lastCandle.close <= cmdMid && lastCandle.close <= lastCandle.open;
      if (holdsMid) {
        reactionConfirmed = true;
        present.push('Vela seguinte confirmou continuação acima de 50% do comando');
      } else {
        missing.push('Vela seguinte falhou em confirmar continuação');
      }
    } else {
      // Offset 0: require clean room and no fakeout rejection
      const roomOk = dir === 'CALL' ? roomUpAtr >= 0.75 : roomDownAtr >= 0.75;
      if (roomOk && !priceAction.fakeoutDetected) {
        reactionConfirmed = true;
        present.push('Rompimento limpo com espaço livre para continuação');
      } else {
        missing.push('Aguardar confirmação da vela seguinte / espaço reduzido');
      }
    }

    const matched = trendAligned && impulseBreakAligned && noBlockingBarrier && reactionConfirmed;
    const score = (trendAligned ? 25 : 0) + (impulseBreakAligned ? 25 : 0) + (noBlockingBarrier ? 20 : 0) + (reactionConfirmed ? 25 : 0);
    return { matched, dir, present, missing, score };
  };

  const evalModelB = (): {
    matched: boolean;
    dir: TradeDirection | null;
    present: string[];
    missing: string[];
    score: number;
  } => {
    const present: string[] = [];
    const missing: string[] = [];

    // Require an earlier closed command candle (offset 1..4) that broke a multi-touch zone
    let breakCmdOffset = -1;
    let breakDir: TradeDirection | null = null;
    for (let offset = 1; offset <= Math.min(4, lastIdx); offset++) {
      const m = analyzeCandleMetrics(candles, lastIdx - offset, thresholds);
      if (m.strengthClass === 'VELA_DE_COMANDO' && m.direction !== 'NEUTRO') {
        breakCmdOffset = offset;
        breakDir = m.direction === 'ALTA' ? 'CALL' : 'PUT';
        break;
      }
    }

    if (breakCmdOffset < 1 || !breakDir) {
      missing.push('Sem vela de comando prévia (1–4 velas atrás) que tenha rompido zona');
      return { matched: false, dir: null, present, missing, score: 0 };
    }

    const cmdCandle = candles[lastIdx - breakCmdOffset];
    const brokenZone = priceAction.keyZones.find((z) => {
      if (z.touches < 2) return false;
      if (breakDir === 'CALL') {
        return cmdCandle.open <= z.high && cmdCandle.close > z.high;
      }
      return cmdCandle.open >= z.low && cmdCandle.close < z.low;
    });

    if (brokenZone) {
      present.push(`Vela de comando rompeu zona ${brokenZone.kind} (${brokenZone.touches}x)`);
    } else {
      missing.push('Vela de comando prévia não rompeu uma zona de suporte/resistência confirmada');
      return { matched: false, dir: breakDir, present, missing, score: 20 };
    }

    const retestTol = Math.max(atr * 0.45, 1e-6);
    const touchedRetest =
      breakDir === 'CALL'
        ? lastCandle.min <= brokenZone.high + retestTol && lastCandle.close >= brokenZone.midpoint
        : lastCandle.max >= brokenZone.low - retestTol && lastCandle.close <= brokenZone.midpoint;

    if (touchedRetest) present.push('Preço retornou à zona rompida (Reteste)');
    else missing.push('Preço ainda não retestou a zona rompida');

    const rejectionConfirmed =
      breakDir === 'CALL'
        ? lastCandle.close > lastCandle.open && currentMetrics.lowerWickPercent >= 25
        : lastCandle.close < lastCandle.open && currentMetrics.upperWickPercent >= 25;

    if (rejectionConfirmed) present.push('Rejeição confirmada na direção do rompimento');
    else missing.push('Sem rejeição clara na vela atual durante o reteste');

    const otherBlockingRes = blockingResistance && blockingResistance !== brokenZone ? blockingResistance : undefined;
    const otherBlockingSup = blockingSupport && blockingSupport !== brokenZone ? blockingSupport : undefined;
    const roomOk = breakDir === 'CALL' ? !otherBlockingRes && roomUpAtr >= 0.65 : !otherBlockingSup && roomDownAtr >= 0.65;
    if (roomOk) present.push('Espaço livre após reteste');
    else missing.push('Barreira contrária próxima limita o reteste');

    const matched = Boolean(brokenZone) && touchedRetest && rejectionConfirmed && roomOk;
    const score = (brokenZone ? 30 : 0) + (touchedRetest ? 25 : 0) + (rejectionConfirmed ? 25 : 0) + (roomOk ? 15 : 0);
    return { matched, dir: breakDir, present, missing, score };
  };

  const evalModelC = (): {
    matched: boolean;
    dir: TradeDirection | null;
    present: string[];
    missing: string[];
    score: number;
  } => {
    const present: string[] = [];
    const missing: string[] = [];

    const nearSup = priceAction.keyZones.find(
      (z) => (z.kind === 'SUPPORT' || z.kind === 'DEMAND') && lastCandle.min <= z.high + zoneBuffer * 0.6 && lastCandle.close >= z.low,
    );
    const nearRes = priceAction.keyZones.find(
      (z) => (z.kind === 'RESISTANCE' || z.kind === 'SUPPLY') && lastCandle.max >= z.low - zoneBuffer * 0.6 && lastCandle.close <= z.high,
    );

    const hasSrRejection = priceAction.fakeoutDetected || Boolean(nearSup) || Boolean(nearRes);
    if (!hasSrRejection) {
      missing.push('Sem falso rompimento nem toque em zona S&R para reversão');
      return { matched: false, dir: null, present, missing, score: 0 };
    }

    const expectedDir: TradeDirection =
      nearSup || (priceAction.fakeoutDetected && lastCandle.close > lastCandle.open) ? 'CALL' : 'PUT';
    present.push(
      priceAction.fakeoutDetected
        ? 'Falso rompimento com rejeição de S&R detetado'
        : `Reação em zona ${expectedDir === 'CALL' ? 'de Suporte' : 'de Resistência'}`,
    );

    const hasCommandInReversal =
      commandCandleDetected &&
      commandOffset <= 1 &&
      ((expectedDir === 'CALL' && commandMetrics.direction === 'ALTA') ||
        (expectedDir === 'PUT' && commandMetrics.direction === 'BAIXA'));

    if (hasCommandInReversal) present.push('Vela de comando forte na direção da reversão');
    else missing.push('Falta vela de comando contrária após rejeição na zona S&R');

    const hasWickRejection =
      expectedDir === 'CALL'
        ? currentMetrics.lowerWickPercent >= 25 || lastCandle.close > prevCandle.max
        : currentMetrics.upperWickPercent >= 25 || lastCandle.close < prevCandle.min;

    if (hasWickRejection) present.push('Rejeição de pavio / viragem confirmada no fecho');
    else missing.push('Falta rejeição de pavio clara na extremidade da zona');

    const nextConfirm =
      expectedDir === 'CALL'
        ? lastCandle.close > lastCandle.open && !blockingResistance
        : lastCandle.close < lastCandle.open && !blockingSupport;

    if (nextConfirm) present.push('Reação atual sustenta a reversão sem barreira imediata');
    else missing.push('Aguardar confirmação limpa sem barreira oposta');

    const matched = hasSrRejection && hasCommandInReversal && hasWickRejection && nextConfirm;
    const score = (hasSrRejection ? 25 : 0) + (hasCommandInReversal ? 25 : 0) + (hasWickRejection ? 30 : 0) + (nextConfirm ? 15 : 0);
    return { matched, dir: expectedDir, present, missing, score };
  };

  const resA = evalModelA();
  const resB = evalModelB();
  const resC = evalModelC();

  // Select strictly the active matched model (or highest-progress candidate for diagnostics)
  let operationModel: CommandCandleModel = 'NENHUM';
  let activeResult = resA;

  if (resB.matched) {
    operationModel = 'MODELO_B_RETESTE';
    activeResult = resB;
  } else if (resC.matched) {
    operationModel = 'MODELO_C_REVERSAO';
    activeResult = resC;
  } else if (resA.matched) {
    operationModel = 'MODELO_A_CONTINUACAO';
    activeResult = resA;
  } else {
    // Pick most informative non-matched model for transparent missing confirmations
    const candidates = [resA, resB, resC].sort((x, y) => y.score - x.score);
    activeResult = candidates[0];
  }

  // Timeframe vs Expiration compatibility (separated: analysis timeframe controls candles; broker expiration validated independently)
  const tfLabel =
    timeframeSeconds >= 3600 ? `H${timeframeSeconds / 3600}` : `M${Math.round(timeframeSeconds / 60)}`;
  let expirationCompatible = volatilityState === 'IDEAL' && durationMinutes >= 1 && durationMinutes <= 60;
  let timeframeAssessment = `Velas ${tfLabel} · Expiração ${durationMinutes}m`;

  if (volatilityState !== 'IDEAL') {
    expirationCompatible = false;
    timeframeAssessment += ` — Volatilidade ${volatilityState} incompatível para entrada segura.`;
  } else if (!expirationCompatible) {
    timeframeAssessment += ' — Expiração fora do intervalo operacional (1–60m).';
  } else if (operationModel === 'MODELO_B_RETESTE') {
    timeframeAssessment += ' — Expiração validada para rejeição de reteste.';
  } else {
    timeframeAssessment += ' — Timeframe de análise e expiração separados e compatíveis.';
  }

  const presentConfirmations = [...activeResult.present];
  const missingConfirmations = [...activeResult.missing];

  if (refMetrics.volumeAvailable && refMetrics.volumeRatio !== null) {
    if (refMetrics.volumeRatio >= 1.2) {
      presentConfirmations.push(`Volume real acima da média (${refMetrics.volumeRatio}x)`);
    } else {
      missingConfirmations.push(`Volume abaixo de expansão (${refMetrics.volumeRatio}x)`);
    }
  }

  if (!dataFresh) {
    missingConfirmations.unshift('Dados de velas atrasados ou incompletos na IQ Option');
  }
  if (!expirationCompatible) {
    missingConfirmations.push(timeframeAssessment);
  }

  // Check contradictions with overall Price Action state
  const contradiction =
    operationModel !== 'NENHUM' &&
    activeResult.dir !== null &&
    ((activeResult.dir === 'CALL' && priceAction.marketState === 'TENDÊNCIA DE BAIXA' && operationModel === 'MODELO_A_CONTINUACAO') ||
      (activeResult.dir === 'PUT' && priceAction.marketState === 'TENDÊNCIA DE ALTA' && operationModel === 'MODELO_A_CONTINUACAO'));

  if (contradiction) {
    missingConfirmations.unshift('Contradição entre tendência estrutural e direção da vela');
  }

  const validEntry =
    dataFresh &&
    !contradiction &&
    expirationCompatible &&
    operationModel !== 'NENHUM' &&
    activeResult.dir !== null;

  const decision: CommandCandleAnalysis['decision'] = validEntry ? activeResult.dir! : 'AGUARDAR';

  const marketContextSummary = `${priceAction.marketState} (${priceAction.structureTag}) · Faixa ${priceAction.rangePositionPercent}%${priceAction.fakeoutDetected ? ' · Falso rompimento' : ''}`;

  const explanation = validEntry
    ? `${MODEL_LABELS[operationModel]} confirmado em ${decision}: ${commandMetrics.strengthLabel} com ${commandMetrics.bodyPercent}% de corpo (${commandMetrics.bodyVsLookbackRatio}x média das últimas ${thresholds.lookbackCandles} velas) e contexto favorável sem barreira imediata.`
    : `AGUARDAR: ${missingConfirmations[0] || 'Vela atual não reúne contexto completo para entrada com Vela de Comando.'}`;

  return {
    currentCandleState,
    identifiedDirection: validEntry ? activeResult.dir! : identifiedDirection,
    commandCandleDetected,
    commandCandleIndexOffset: commandOffset,
    metrics: refMetrics,
    marketContextSummary,
    operationModel,
    operationModelLabel: MODEL_LABELS[operationModel],
    presentConfirmations,
    missingConfirmations,
    timeframeAssessment,
    expirationCompatible,
    decision,
    confidenceContribution: validEntry ? Math.min(100, activeResult.score) : Math.min(65, activeResult.score),
    explanation,
  };
}
