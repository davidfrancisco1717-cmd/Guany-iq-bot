import type {
  Candle,
  MarketCategory,
  SupportResistanceChecklist3,
  SupportResistanceChecklistAnswer,
  SupportResistanceDecisionClassification,
  SupportResistanceIntracandleRetraction,
  SupportResistanceMarketCondition,
  SupportResistanceMarketContextClass,
  SupportResistanceOtcCycleClass,
  SupportResistanceOtcCycleWindow,
  SupportResistanceOtcPatternHit,
  SupportResistancePressureInfo,
  SupportResistanceRejectionTrigger,
  SupportResistanceTradingSession,
  SupportResistanceZoneHealthState,
  SupportResistanceZoneSnapshot,
} from '../../shared/types.ts';

/**
 * Pure OHLC Structural Enhancements for the Support & Resistance Engine.
 *
 * ZERO technical indicators: strictly candle bodies, wicks, ranges, swings,
 * zone boundaries, departures, and observed sequences.
 */

export interface CandleShape {
  range: number;
  body: number;
  bodyTop: number;
  bodyBottom: number;
  upperWick: number;
  lowerWick: number;
  bodyRatio: number;
  upperWickRatio: number;
  lowerWickRatio: number;
  isBull: boolean;
  isBear: boolean;
}

export function measureCandle(c: Candle): CandleShape {
  const range = Math.max(1e-9, c.max - c.min);
  const bodyTop = Math.max(c.open, c.close);
  const bodyBottom = Math.min(c.open, c.close);
  const body = bodyTop - bodyBottom;
  const upperWick = Math.max(0, c.max - bodyTop);
  const lowerWick = Math.max(0, bodyBottom - c.min);
  return {
    range,
    body,
    bodyTop,
    bodyBottom,
    upperWick,
    lowerWick,
    bodyRatio: body / range,
    upperWickRatio: upperWick / range,
    lowerWickRatio: lowerWick / range,
    isBull: c.close > c.open,
    isBear: c.close < c.open,
  };
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
}

export function inferMarketCategory(asset: string, explicit?: MarketCategory): MarketCategory {
  if (explicit === 'OTC' || explicit === 'MERCADO_ABERTO') return explicit;
  return asset.toUpperCase().includes('OTC') ? 'OTC' : 'MERCADO_ABERTO';
}

export function resolveTradingSession(
  marketCategory: MarketCategory,
  serverTimestampSec: number,
): SupportResistanceTradingSession {
  if (marketCategory === 'OTC') return 'OTC_CONTINUO';
  const d = new Date(serverTimestampSec * 1000);
  const hourUtc = d.getUTCHours();
  const londonOpen = hourUtc >= 7 && hourUtc < 16;
  const nyOpen = hourUtc >= 12 && hourUtc < 21;
  if (londonOpen && nyOpen) return 'LONDRES_NY';
  if (londonOpen) return 'LONDRES';
  if (nyOpen) return 'NOVA_IORQUE';
  if (hourUtc >= 0 && hourUtc < 7) return 'ASIA';
  return 'FORA_SESSAO';
}

/**
 * Classifies market context into the 6 requested structural states
 * purely from OHLC ranges, bodies, and directional displacement.
 */
export function classifyMarketContext6(
  candles: Candle[],
  baseCondition: SupportResistanceMarketCondition,
  medianRange: number,
): SupportResistanceMarketContextClass {
  if (candles.length < 18) return 'CONTEXTO_INDEFINIDO';

  const recent6 = candles.slice(-6);
  const prior20 = candles.slice(-26, -6);
  const recentRanges = recent6.map((c) => Math.max(1e-9, c.max - c.min));
  const priorRanges = prior20.map((c) => Math.max(1e-9, c.max - c.min));
  const recentMed = medianOf(recentRanges);
  const priorMed = Math.max(1e-9, medianOf(priorRanges));

  if (recentMed >= priorMed * 2.15 || recentRanges.filter((r) => r >= medianRange * 2.4).length >= 3) {
    return 'VOLATILIDADE_ELEVADA';
  }

  // Check transition: recent directional flip vs prior drift
  const priorNet = prior20.length >= 6 ? prior20[prior20.length - 1].close - prior20[0].open : 0;
  const recentNet = recent6[recent6.length - 1].close - recent6[0].open;
  const normPrior = priorNet / Math.max(1e-9, medianRange);
  const normRecent = recentNet / Math.max(1e-9, medianRange);
  if (
    Math.abs(normPrior) >= 2.5 &&
    Math.abs(normRecent) >= 1.6 &&
    Math.sign(normPrior) !== Math.sign(normRecent)
  ) {
    return 'TRANSICAO';
  }

  if (baseCondition === 'TENDENCIA_ALTA') return 'TENDENCIA_DE_ALTA';
  if (baseCondition === 'TENDENCIA_BAIXA') return 'TENDENCIA_DE_BAIXA';

  // Indefinite if mostly dojis / overlapping erratic bars
  const avgBodyRatio =
    recent6.reduce((s, c) => s + measureCandle(c).bodyRatio, 0) / Math.max(1, recent6.length);
  if (avgBodyRatio < 0.22 && recentMed < medianRange * 0.65) {
    return 'CONTEXTO_INDEFINIDO';
  }

  return 'LATERALIZACAO';
}

/**
 * Detects Elephant Candle (strong displacement, tiny opposing wick) and
 * 4+ consecutive strong directional candles (PRESSÃO DIRECIONAL).
 */
export function evaluatePressureInfo(
  candles: Candle[],
  medianRange: number,
): SupportResistancePressureInfo {
  const empty: SupportResistancePressureInfo = {
    elephantCandleDetected: false,
    elephantDirection: null,
    consecutiveStrongBars: 0,
    consecutiveDirection: null,
    directionalPressureActive: false,
    breakoutPullbackWatch: false,
    summary: 'Sem pressão direcional anômala.',
  };
  if (candles.length < 6) return empty;

  const recentBodies = candles
    .slice(-16, -1)
    .map((c) => measureCandle(c).body)
    .filter((b) => b > 0);
  const medBody = Math.max(medianRange * 0.35, medianOf(recentBodies));
  const last = candles[candles.length - 1];
  const lastM = measureCandle(last);

  // Vela Elefante: body much larger than recent candles + tiny wick in move direction
  const isElephantBull =
    lastM.isBull &&
    lastM.body >= medBody * 1.9 &&
    lastM.bodyRatio >= 0.72 &&
    lastM.upperWickRatio <= 0.18;
  const isElephantBear =
    lastM.isBear &&
    lastM.body >= medBody * 1.9 &&
    lastM.bodyRatio >= 0.72 &&
    lastM.lowerWickRatio <= 0.18;

  const elephantCandleDetected = isElephantBull || isElephantBear;
  const elephantDirection: 'CALL' | 'PUT' | null = isElephantBull
    ? 'CALL'
    : isElephantBear
      ? 'PUT'
      : null;

  // 4+ consecutive relatively strong candles in same direction
  let consecutiveStrongBars = 0;
  let consecutiveDirection: 'CALL' | 'PUT' | null = null;
  for (let i = candles.length - 1; i >= Math.max(0, candles.length - 8); i--) {
    const m = measureCandle(candles[i]);
    const dir: 'CALL' | 'PUT' | null = m.isBull ? 'CALL' : m.isBear ? 'PUT' : null;
    const relativelyStrong = m.body >= medBody * 0.75 && m.bodyRatio >= 0.45;
    if (!dir || !relativelyStrong) break;
    if (consecutiveDirection === null) {
      consecutiveDirection = dir;
      consecutiveStrongBars = 1;
    } else if (dir === consecutiveDirection) {
      consecutiveStrongBars += 1;
    } else {
      break;
    }
  }

  const directionalPressureActive = elephantCandleDetected || consecutiveStrongBars >= 4;
  const parts: string[] = [];
  if (elephantCandleDetected) {
    parts.push(`Vela elefante de ${elephantDirection === 'CALL' ? 'alta' : 'baixa'}`);
  }
  if (consecutiveStrongBars >= 4) {
    parts.push(
      `${consecutiveStrongBars} velas consecutivas fortes de ${consecutiveDirection === 'CALL' ? 'alta' : 'baixa'}`,
    );
  }

  return {
    elephantCandleDetected,
    elephantDirection,
    consecutiveStrongBars,
    consecutiveDirection,
    directionalPressureActive,
    breakoutPullbackWatch: directionalPressureActive,
    summary:
      parts.length > 0
        ? `PRESSÃO DIRECIONAL: ${parts.join(' + ')}. Evitar reversão cega; monitorizar rompimento/pullback.`
        : 'Fluxo normal sem pressão direcional extrema.',
  };
}

/**
 * Evaluates rejection trigger WITHOUT requiring any classic candle shape.
 * Focuses on approach, relevant rejection wick relative to body/recent bars,
 * close on defended side, and absence of convincing continuation.
 */
export function evaluateRejectionTrigger(params: {
  candles: Candle[];
  zone: SupportResistanceZoneSnapshot;
  direction: 'CALL' | 'PUT';
  medianRange: number;
  formingCandle?: Candle | null;
}): SupportResistanceRejectionTrigger {
  const { candles, zone, direction, medianRange, formingCandle } = params;
  const ref = candles[candles.length - 1];
  const prev = candles.length >= 2 ? candles[candles.length - 2] : ref;
  const m = measureCandle(ref);
  const pad = Math.max(medianRange * 0.14, (zone.regionHigh - zone.regionLow) * 0.12);

  const recentWicks = candles.slice(-12, -1).map((c) => {
    const cm = measureCandle(c);
    return direction === 'CALL' ? cm.lowerWick : cm.upperWick;
  });
  const medRecentWick = Math.max(medianRange * 0.12, medianOf(recentWicks));

  const approached =
    direction === 'CALL'
      ? (ref.min <= zone.regionHigh + pad && prev.close >= zone.regionLow - pad) ||
        Boolean(formingCandle && formingCandle.min <= zone.regionHigh + pad)
      : (ref.max >= zone.regionLow - pad && prev.close <= zone.regionHigh + pad) ||
        Boolean(formingCandle && formingCandle.max >= zone.regionLow - pad);

  const favWick = direction === 'CALL' ? m.lowerWick : m.upperWick;
  const favWickRatio = direction === 'CALL' ? m.lowerWickRatio : m.upperWickRatio;
  const wickToBodyRatio = m.body > 1e-9 ? Number((favWick / m.body).toFixed(2)) : favWick > 0 ? 5 : 0;
  const wickRelativeToRecent = Number((favWick / medRecentWick).toFixed(2));
  const wickRejected =
    favWickRatio >= 0.28 || (wickToBodyRatio >= 0.8 && wickRelativeToRecent >= 1.25);

  const closedOutsideZone =
    direction === 'CALL'
      ? ref.close >= zone.regionLow - pad * 0.2 && ref.close >= zone.regionLow
      : ref.close <= zone.regionHigh + pad * 0.2 && ref.close <= zone.regionHigh;

  // No convincing continuation against the zone
  const noConvincingContinuation =
    direction === 'CALL'
      ? !(m.isBear && m.bodyRatio >= 0.7 && ref.close < zone.regionLow - pad * 0.3)
      : !(m.isBull && m.bodyRatio >= 0.7 && ref.close > zone.regionHigh + pad * 0.3);

  const triggered = approached && wickRejected && closedOutsideZone && noConvincingContinuation;
  const sideLabel = direction === 'CALL' ? 'inferior (suporte)' : 'superior (resistência)';
  return {
    direction,
    approached,
    wickRejected,
    wickToBodyRatio,
    wickRelativeToRecent,
    closedOutsideZone,
    noConvincingContinuation,
    triggered,
    summary: triggered
      ? `Rejeição ${sideLabel} confirmada (pavio/corpo ${wickToBodyRatio}x, ${wickRelativeToRecent}x vs recentes, fecho defendido).`
      : `Sem rejeição ${sideLabel} completa (aprox=${approached ? 'SIM' : 'NÃO'}, pavio=${wickRejected ? 'SIM' : 'NÃO'}, fecho=${closedOutsideZone ? 'SIM' : 'NÃO'}).`,
  };
}

/**
 * Same-candle retraction assessment (VELA_ATUAL) preserving existing timing window.
 * Never delays entries and never chases extended price.
 */
export function evaluateIntracandleRetraction(params: {
  candles: Candle[];
  zone: SupportResistanceZoneSnapshot;
  formingCandle?: Candle | null;
  timeframeSeconds: number;
  serverTimestampSec: number;
  medianRange: number;
}): SupportResistanceIntracandleRetraction {
  const { candles, zone, formingCandle, timeframeSeconds, serverTimestampSec, medianRange } = params;
  if (!formingCandle) {
    return {
      evaluated: false,
      valid: false,
      direction: null,
      stretchedApproach: false,
      intrabarRejectionRatio: 0,
      velocitySlowing: false,
      structureValid: true,
      reason: 'Sem vela em formação para avaliar retração intravela.',
    };
  }

  const elapsedSec = Math.max(0, serverTimestampSec - formingCandle.from);
  if (elapsedSec >= timeframeSeconds) {
    return {
      evaluated: true,
      valid: false,
      direction: null,
      stretchedApproach: false,
      intrabarRejectionRatio: 0,
      velocitySlowing: false,
      structureValid: false,
      reason: 'Vela atual encerrada — retração cancelada.',
    };
  }

  const fm = measureCandle(formingCandle);
  const pad = Math.max(medianRange * 0.14, (zone.regionHigh - zone.regionLow) * 0.12);
  const touched = formingCandle.max >= zone.regionLow - pad && formingCandle.min <= zone.regionHigh + pad;
  const stretchedApproach = fm.range >= medianRange * 1.15;
  const dir: 'CALL' | 'PUT' = zone.zoneType === 'SUPORTE' ? 'CALL' : 'PUT';
  const intrabarRejectionRatio = Number(
    (dir === 'CALL' ? fm.lowerWickRatio : fm.upperWickRatio).toFixed(2),
  );
  const structureValid =
    dir === 'CALL'
      ? formingCandle.close >= zone.regionLow - medianRange * 0.25
      : formingCandle.close <= zone.regionHigh + medianRange * 0.25;

  const prev = candles[candles.length - 1];
  const prevBody = prev ? measureCandle(prev).body : medianRange * 0.5;
  const velocitySlowing = intrabarRejectionRatio >= 0.26 && fm.body <= Math.max(prevBody * 1.25, medianRange * 0.9);
  const withinWindow = elapsedSec <= Math.min(35, timeframeSeconds * 0.6);

  const valid = touched && stretchedApproach && intrabarRejectionRatio >= 0.26 && structureValid && velocitySlowing && withinWindow;
  return {
    evaluated: true,
    valid,
    direction: valid ? dir : null,
    stretchedApproach,
    intrabarRejectionRatio,
    velocitySlowing,
    structureValid,
    reason: valid
      ? `Retração intravela válida na ${zone.zoneType} (pavio ${Math.round(intrabarRejectionRatio * 100)}%, estrutura preservada).`
      : !touched
        ? 'Vela atual ainda não tocou a zona.'
        : !structureValid
          ? 'Estrutura invadida além da margem — sem perseguir preço.'
          : !withinWindow
            ? 'Janela intravela encerrada para evitar atraso.'
            : 'Aguardando perda de força/rejeição intravela.',
  };
}

/**
 * Classifies zone wear/health state from visits, departure, and breakout state.
 */
export function classifyZoneHealthState(
  zone: Pick<
    SupportResistanceZoneSnapshot,
    'distinctTouches' | 'brokenDirection' | 'chewedStats' | 'rejections'
  >,
): SupportResistanceZoneHealthState {
  if (zone.brokenDirection !== null) return 'ZONA_ROMPIDA';
  if (zone.chewedStats?.isChewed) {
    return zone.chewedStats.reactionTrend === 'DIMINUINDO' || zone.chewedStats.closesInsideCount >= 2
      ? 'ZONA_FRAGILIZADA'
      : 'ZONA_EM_DESGASTE';
  }
  if (zone.distinctTouches <= 1) return 'ZONA_FRESCA';
  if (zone.distinctTouches === 2) return 'PRIMEIRO_RETESTE';
  if (zone.distinctTouches === 3) return 'SEGUNDO_RETESTE';
  return 'ZONA_FRAGILIZADA';
}

/**
 * Recognizes the 6 requested OTC patterns purely from observable OHLC data.
 * None are treated as guaranteed predictions.
 */
export function detectOtcPatterns(params: {
  candles: Candle[];
  zone: SupportResistanceZoneSnapshot;
  medianRange: number;
  pressureInfo: SupportResistancePressureInfo;
}): SupportResistanceOtcPatternHit[] {
  const { candles, zone, medianRange, pressureInfo } = params;
  const hits: SupportResistanceOtcPatternHit[] = [];
  if (candles.length < 5) return hits;

  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const lm = measureCandle(last);
  const pad = Math.max(medianRange * 0.14, (zone.regionHigh - zone.regionLow) * 0.12);

  // A. BATEU, VOLTOU, TESTOU (temporary poke beyond zone + close back inside defended side + wick)
  const pokeSupport =
    zone.zoneType === 'SUPORTE' &&
    last.min < zone.regionLow - pad * 0.25 &&
    last.close >= zone.regionLow &&
    lm.lowerWickRatio >= 0.3;
  const pokeResist =
    zone.zoneType === 'RESISTENCIA' &&
    last.max > zone.regionHigh + pad * 0.25 &&
    last.close <= zone.regionHigh &&
    lm.upperWickRatio >= 0.3;
  if (pokeSupport || pokeResist) {
    hits.push({
      pattern: 'BATEU_VOLTOU_TESTOU',
      label: 'Bateu, voltou, testou (falso rompimento)',
      evidence: `Pavios ultrapassaram ${zone.zoneType} e fecharam de volta no lado defendido.`,
      bias: 'REVERSAO',
    });
  }

  // B. ESCADINHA DE DESGASTE (3-4 approaching candles with progressively smaller bodies)
  const tail4 = candles.slice(-4);
  if (tail4.length === 4) {
    const shapes = tail4.map(measureCandle);
    const sameApproach =
      zone.zoneType === 'SUPORTE'
        ? shapes.slice(-3).every((s) => s.isBear)
        : shapes.slice(-3).every((s) => s.isBull);
    const shrinking3 =
      shapes[1].body > shapes[2].body * 1.05 && shapes[2].body > shapes[3].body * 1.05;
    const shrinking4 =
      shapes[0].body > shapes[1].body * 1.03 && shrinking3;
    const nearZone = last.max >= zone.regionLow - medianRange * 0.6 && last.min <= zone.regionHigh + medianRange * 0.6;
    if (sameApproach && (shrinking3 || shrinking4) && nearZone) {
      hits.push({
        pattern: 'ESCADINHA_DESGASTE',
        label: 'Escadinha de desgaste',
        evidence: '3–4 velas consecutivas com corpos progressivamente menores perdendo força na chegada.',
        bias: 'REVERSAO',
      });
    }
  }

  // C. DUPLA REJEIÇÃO (two attempts past the same zone with rejection wicks failing to hold outside)
  const pm = measureCandle(prev);
  const dblSup =
    zone.zoneType === 'SUPORTE' &&
    last.min <= zone.regionLow + pad &&
    prev.min <= zone.regionLow + pad &&
    last.close >= zone.regionLow &&
    prev.close >= zone.regionLow &&
    lm.lowerWickRatio >= 0.25 &&
    pm.lowerWickRatio >= 0.25;
  const dblRes =
    zone.zoneType === 'RESISTENCIA' &&
    last.max >= zone.regionHigh - pad &&
    prev.max >= zone.regionHigh - pad &&
    last.close <= zone.regionHigh &&
    prev.close <= zone.regionHigh &&
    lm.upperWickRatio >= 0.25 &&
    pm.upperWickRatio >= 0.25;
  if (dblSup || dblRes) {
    hits.push({
      pattern: 'DUPLA_REJEICAO',
      label: 'Dupla rejeição na região',
      evidence: 'Duas tentativas consecutivas deixaram pavios na mesma zona sem sustentar fora.',
      bias: 'REVERSAO',
    });
  }

  // D. TREM DE VELAS (4+ strong consecutive candles in same direction)
  if (pressureInfo.consecutiveStrongBars >= 4) {
    hits.push({
      pattern: 'TREM_DE_VELAS',
      label: `Trem de velas (${pressureInfo.consecutiveStrongBars} fortes)`,
      evidence: `${pressureInfo.consecutiveStrongBars} velas fortes consecutivas com pouca rejeição contrária.`,
      bias: 'CONTINUACAO',
    });
  }

  // E. TRAVAMENTO DE CORPO (candle body closes flush at zone boundary with minimal rejection wick)
  const flushTol = Math.max(medianRange * 0.16, (zone.regionHigh - zone.regionLow) * 0.2);
  const bodyLockRes =
    zone.zoneType === 'RESISTENCIA' &&
    lm.isBull &&
    Math.abs(lm.bodyTop - zone.regionHigh) <= flushTol &&
    lm.upperWickRatio <= 0.14;
  const bodyLockSup =
    zone.zoneType === 'SUPORTE' &&
    lm.isBear &&
    Math.abs(lm.bodyBottom - zone.regionLow) <= flushTol &&
    lm.lowerWickRatio <= 0.14;
  if (bodyLockRes || bodyLockSup) {
    hits.push({
      pattern: 'TRAVAMENTO_CORPO',
      label: 'Travamento de corpo no limite',
      evidence: 'Corpo fechou rente ao limite da zona com mínima rejeição (risco de continuação/rompimento).',
      bias: 'CONTINUACAO',
    });
  }

  // F. APROXIMAÇÃO EM V (rapid direct move with few/no pullbacks arriving with large displacement)
  const tail5 = candles.slice(-5);
  if (tail5.length === 5) {
    const netDisp = Math.abs(last.close - tail5[0].open);
    const sameDirCount = tail5.filter((c) =>
      zone.zoneType === 'SUPORTE' ? c.close < c.open : c.close > c.open,
    ).length;
    const touchesZoneNow = last.max >= zone.regionLow - pad && last.min <= zone.regionHigh + pad;
    if (touchesZoneNow && sameDirCount >= 4 && netDisp >= medianRange * 3.2) {
      hits.push({
        pattern: 'APROXIMACAO_EM_V',
        label: 'Aproximação em V',
        evidence: `Deslocamento rápido (${(netDisp / medianRange).toFixed(1)}x amplitude) com ${sameDirCount}/5 velas diretas.`,
        bias: 'CAUTELA',
      });
    }
  }

  return hits;
}

function classifyCycleWindow(
  windowCandles: Candle[],
  windowMinutes: 5 | 15 | 30 | 45,
  medianRange: number,
): SupportResistanceOtcCycleWindow {
  if (windowCandles.length < 4) {
    return {
      windowMinutes,
      barsEvaluated: windowCandles.length,
      classification: 'LATERALIZACAO',
      reversalRate: 0,
      breakoutCount: 0,
      falseBreakoutCount: 0,
      sufficientData: false,
    };
  }

  let reversals = 0;
  let breakoutCount = 0;
  let falseBreakoutCount = 0;

  let runningHigh = Math.max(windowCandles[0].max, windowCandles[1].max);
  let runningLow = Math.min(windowCandles[0].min, windowCandles[1].min);

  for (let i = 1; i < windowCandles.length; i++) {
    const prev = windowCandles[i - 1];
    const cur = windowCandles[i];
    const prevDir = prev.close > prev.open ? 1 : prev.close < prev.open ? -1 : 0;
    const curDir = cur.close > cur.open ? 1 : cur.close < cur.open ? -1 : 0;
    if (prevDir !== 0 && curDir !== 0 && prevDir !== curDir) reversals += 1;

    if (i >= 3) {
      const m = measureCandle(cur);
      const brokeUp = cur.close > runningHigh + medianRange * 0.2 && m.bodyRatio >= 0.45;
      const brokeDn = cur.close < runningLow - medianRange * 0.2 && m.bodyRatio >= 0.45;
      const fakeUp = cur.max > runningHigh + medianRange * 0.2 && cur.close <= runningHigh;
      const fakeDn = cur.min < runningLow - medianRange * 0.2 && cur.close >= runningLow;
      if (brokeUp || brokeDn) breakoutCount += 1;
      if (fakeUp || fakeDn) falseBreakoutCount += 1;
      runningHigh = Math.max(runningHigh, cur.max);
      runningLow = Math.min(runningLow, cur.min);
    }
  }

  const reversalRate = Number((reversals / Math.max(1, windowCandles.length - 1)).toFixed(2));
  const netMove = Math.abs(windowCandles[windowCandles.length - 1].close - windowCandles[0].open);
  const totalMoveRatio = netMove / Math.max(1e-9, medianRange);

  let classification: SupportResistanceOtcCycleClass = 'LATERALIZACAO';
  if (falseBreakoutCount >= 2 && falseBreakoutCount >= breakoutCount) {
    classification = 'FALSOS_ROMPIMENTOS';
  } else if (breakoutCount >= 3 && totalMoveRatio >= 3.0) {
    classification = 'ROMPIMENTOS_SUCESSIVOS';
  } else if (totalMoveRatio >= Math.max(3.5, windowCandles.length * 0.25)) {
    classification = 'TENDENCIA_PROLONGADA';
  } else if (reversalRate >= 0.58) {
    classification = 'REVERSAO_FREQUENTE';
  }

  return {
    windowMinutes,
    barsEvaluated: windowCandles.length,
    classification,
    reversalRate,
    breakoutCount,
    falseBreakoutCount,
    sufficientData: windowCandles.length >= Math.max(4, Math.min(5, Math.round((windowMinutes * 60) / 300))),
  };
}

/**
 * Evaluates empirical OTC behavior across 5m, 15m, 30m, and 45m windows.
 * Makes ZERO claims about broker internals — strictly observable OHLC facts.
 */
export function analyzeOtcCycles(
  candles: Candle[],
  timeframeSeconds: number,
  medianRange: number,
): { windows: SupportResistanceOtcCycleWindow[]; cycleChangeDetected: boolean } {
  const tf = Math.max(60, timeframeSeconds);
  const sizes: Array<5 | 15 | 30 | 45> = [5, 15, 30, 45];
  const windows = sizes.map((min) => {
    const barsNeeded = Math.max(4, Math.round((min * 60) / tf));
    return classifyCycleWindow(candles.slice(-barsNeeded), min, medianRange);
  });

  const w5 = windows[0];
  const w30 = windows[2];
  const cycleChangeDetected =
    w5.sufficientData &&
    w30.sufficientData &&
    w5.classification !== w30.classification;
  if (cycleChangeDetected) {
    w5.classification = 'MUDANCA_DE_COMPORTAMENTO';
  }

  return { windows, cycleChangeDetected };
}

export function buildChecklist3Questions(params: {
  marketContextClass: SupportResistanceMarketContextClass;
  zone: SupportResistanceZoneSnapshot;
  rejectionTrigger: SupportResistanceRejectionTrigger | null;
  pressureInfo: SupportResistancePressureInfo;
}): SupportResistanceChecklist3 {
  const { marketContextClass, zone, rejectionTrigger, pressureInfo } = params;

  const respeitandoZonasAnteriores: SupportResistanceChecklistAnswer =
    marketContextClass === 'VOLATILIDADE_ELEVADA' || marketContextClass === 'CONTEXTO_INDEFINIDO'
      ? 'INDEFINIDO'
      : zone.brokenDirection !== null || (pressureInfo.directionalPressureActive && zone.rejections === 0)
        ? 'NAO'
        : zone.rejections >= 1
          ? 'SIM'
          : 'INDEFINIDO';

  const chegadaComFraquezaOuRejeicao: SupportResistanceChecklistAnswer =
    pressureInfo.directionalPressureActive
      ? 'NAO'
      : rejectionTrigger?.triggered
        ? 'SIM'
        : rejectionTrigger
          ? rejectionTrigger.wickRejected
            ? 'INDEFINIDO'
            : 'NAO'
          : 'INDEFINIDO';

  const health = zone.zoneHealthState ?? classifyZoneHealthState(zone);
  const zonaComCondicoesDeDefesa: SupportResistanceChecklistAnswer =
    health === 'ZONA_ROMPIDA' || health === 'ZONA_FRAGILIZADA' || health === 'ZONA_EM_DESGASTE'
      ? 'NAO'
      : health === 'ZONA_FRESCA' || health === 'PRIMEIRO_RETESTE' || health === 'SEGUNDO_RETESTE'
        ? 'SIM'
        : 'INDEFINIDO';

  return {
    respeitandoZonasAnteriores,
    chegadaComFraquezaOuRejeicao,
    zonaComCondicoesDeDefesa,
    summary: `Checklist S/R: respeita zonas=${respeitandoZonasAnteriores}, fraqueza/rejeição=${chegadaComFraquezaOuRejeicao}, defesa intacta=${zonaComCondicoesDeDefesa}.`,
  };
}

export function resolveDecisionClassification(params: {
  authorized: boolean;
  direction: 'CALL' | 'PUT' | 'HOLD';
  opportunityType: string;
  regionBroken: boolean;
  pressureInfo: SupportResistancePressureInfo;
  zoneHealthState: SupportResistanceZoneHealthState;
  otcPatterns: SupportResistanceOtcPatternHit[];
  confirmation: 'AGUARDANDO' | 'CONFIRMADA' | 'INVALIDADA';
  fourthTouchBlocked: boolean;
}): SupportResistanceDecisionClassification {
  const {
    authorized,
    direction,
    opportunityType,
    regionBroken,
    pressureInfo,
    zoneHealthState,
    otcPatterns,
    confirmation,
    fourthTouchBlocked,
  } = params;

  if (authorized && direction === 'CALL') {
    return opportunityType === 'PULLBACK'
      ? 'CALL — PULLBACK APÓS ROMPIMENTO'
      : 'CALL — REJEIÇÃO NO SUPORTE';
  }
  if (authorized && direction === 'PUT') {
    return opportunityType === 'PULLBACK'
      ? 'PUT — PULLBACK APÓS ROMPIMENTO'
      : 'PUT — REJEIÇÃO NA RESISTÊNCIA';
  }
  if (regionBroken || otcPatterns.some((p) => p.pattern === 'TRAVAMENTO_CORPO')) {
    return 'POSSÍVEL ROMPIMENTO';
  }
  if (pressureInfo.directionalPressureActive) {
    return 'PRESSÃO DIRECIONAL';
  }
  if (
    fourthTouchBlocked ||
    zoneHealthState === 'ZONA_EM_DESGASTE' ||
    zoneHealthState === 'ZONA_FRAGILIZADA'
  ) {
    return 'ZONA EM DESGASTE';
  }
  if (confirmation === 'AGUARDANDO') {
    return 'AGUARDAR CONFIRMAÇÃO';
  }
  return 'NÃO ENTRAR';
}
