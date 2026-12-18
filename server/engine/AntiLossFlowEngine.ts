import type {
  AntiLossFlowSnapshot,
  AntiLossFlowWindowState,
  Candle,
  CommandCandleAnalysis,
  ConcreteStrategyId,
  IndependentModuleVote,
  IndicatorSnapshot,
  InternalEngineStatus,
  InternalFlowDirection,
  InternalValidationStep,
  LogicaDoPrecoSnapshot,
  MhiSnapshot,
  MultiIndicatorSnapshot,
  PriceActionSnapshot,
  StrategyCandidateResult,
  StrengthWeaknessReversalSnapshot,
  TradeDirection,
  TradeSignalAnalysis,
} from '../../shared/types.ts';
import { DEFAULT_MULTI_INDICATOR_CONFIG } from './MultiIndicatorEngine.ts';
import { buildCalculatingScoreEvaluation } from './TechnicalScoringEngine.ts';

export interface PendingAntiLossCandidate {
  key: string;
  asset: string;
  timeframeSeconds: number;
  durationMinutes: number;
  direction: TradeDirection;
  originCandleTime: number;
  lastEvaluatedCandleTime: number;
  lastResult?: AntiLossFlowSnapshot;
  originPrice: number;
  strategyUsed: string;
  confidenceScore: number;
}

export class AntiLossFlowWindowStore {
  private readonly pending = new Map<string, PendingAntiLossCandidate>();

  get(key: string): PendingAntiLossCandidate | undefined {
    return this.pending.get(key);
  }

  set(key: string, candidate: PendingAntiLossCandidate): void {
    this.pending.set(key, candidate);
  }

  delete(key: string): void {
    this.pending.delete(key);
  }

  clear(): void {
    this.pending.clear();
  }

  size(): number {
    return this.pending.size;
  }
}

export function buildWindowKey(
  asset: string,
  timeframeSeconds: number,
  durationMinutes: number,
): string {
  return `${asset}:${timeframeSeconds}:${durationMinutes}`;
}

function isValidOhlcCandle(c: Candle | undefined): c is Candle {
  if (!c) return false;
  if (
    !Number.isFinite(c.open) ||
    !Number.isFinite(c.close) ||
    !Number.isFinite(c.max) ||
    !Number.isFinite(c.min) ||
    !Number.isFinite(c.from) ||
    !Number.isFinite(c.to)
  ) {
    return false;
  }
  if (c.open <= 0 || c.close <= 0 || c.max <= 0 || c.min <= 0 || c.max < c.min) {
    return false;
  }
  const eps = Math.max(1e-9, Math.abs(c.close) * 1e-7);
  if (c.max + eps < Math.max(c.open, c.close) || c.min - eps > Math.min(c.open, c.close)) {
    return false;
  }
  return true;
}

function analyzeFlowFromClosedCandles(params: {
  closedCandles: Candle[];
  indicators: IndicatorSnapshot;
  priceAction: PriceActionSnapshot;
  multiIndicators?: MultiIndicatorSnapshot;
}): {
  flow: InternalFlowDirection;
  flowStrength: number;
  buyerRatio: number;
  sellerRatio: number;
  emaAlignedBull: boolean;
  emaAlignedBear: boolean;
  continuityCount: number;
  continuityDir: InternalFlowDirection;
  detail: string;
} {
  const { closedCandles, indicators, priceAction, multiIndicators } = params;
  const recent6 = closedCandles.slice(-6);
  const recent3 = closedCandles.slice(-3);
  const last = closedCandles[closedCandles.length - 1];
  const prev = closedCandles[closedCandles.length - 2] ?? last;

  let bullBodySum = 0;
  let bearBodySum = 0;
  let bullBars = 0;
  let bearBars = 0;
  let closePositionSum = 0;

  for (const c of recent6) {
    const span = Math.max(1e-9, c.max - c.min);
    const body = Math.abs(c.close - c.open);
    if (c.close > c.open) {
      bullBodySum += body;
      bullBars += 1;
    } else if (c.close < c.open) {
      bearBodySum += body;
      bearBars += 1;
    }
    closePositionSum += (c.close - c.min) / span;
  }

  const totalBody = Math.max(1e-9, bullBodySum + bearBodySum);
  const buyerRatio = bullBodySum / totalBody;
  const sellerRatio = bearBodySum / totalBody;
  const avgClosePos = closePositionSum / Math.max(1, recent6.length);

  // Consecutive directional continuity from last closed candle backwards
  let continuityCount = 0;
  let continuityDir: InternalFlowDirection = 'NEUTRO';
  if (last.close > last.open) {
    continuityDir = 'COMPRADOR';
    for (let i = closedCandles.length - 1; i >= 0; i--) {
      if (closedCandles[i].close > closedCandles[i].open) continuityCount += 1;
      else break;
    }
  } else if (last.close < last.open) {
    continuityDir = 'VENDEDOR';
    for (let i = closedCandles.length - 1; i >= 0; i--) {
      if (closedCandles[i].close < closedCandles[i].open) continuityCount += 1;
      else break;
    }
  }

  const emaGap = indicators.ema9 - indicators.ema21;
  const atr = Math.max(1e-9, indicators.atr14);
  const ema50 = multiIndicators?.trend.ema50;
  const emaAlignedBull =
    emaGap > atr * 0.04 &&
    last.close >= indicators.ema9 &&
    (ema50 === undefined || ema50 === 0 || indicators.ema21 >= ema50);
  const emaAlignedBear =
    emaGap < -atr * 0.04 &&
    last.close <= indicators.ema9 &&
    (ema50 === undefined || ema50 === 0 || indicators.ema21 <= ema50);

  const netMove = recent3.length >= 2 ? recent3[recent3.length - 1].close - recent3[0].open : 0;
  const netMoveAtr = netMove / atr;

  let bullScore = 0;
  let bearScore = 0;

  if (buyerRatio >= 0.58) bullScore += 30;
  else if (sellerRatio >= 0.58) bearScore += 30;

  if (bullBars >= 4) bullScore += 18;
  else if (bearBars >= 4) bearScore += 18;

  if (emaAlignedBull) bullScore += 22;
  else if (emaAlignedBear) bearScore += 22;

  if (priceAction.marketState === 'TENDÊNCIA DE ALTA') bullScore += 18;
  else if (priceAction.marketState === 'TENDÊNCIA DE BAIXA') bearScore += 18;

  if (netMoveAtr >= 0.45 && avgClosePos >= 0.55) bullScore += 12;
  else if (netMoveAtr <= -0.45 && avgClosePos <= 0.45) bearScore += 12;

  if (last.close > prev.close && last.close > last.open) bullScore += 8;
  if (last.close < prev.close && last.close < last.open) bearScore += 8;

  let flow: InternalFlowDirection = 'NEUTRO';
  let flowStrength = Math.max(bullScore, bearScore);

  if (bullScore >= 46 && bullScore - bearScore >= 16) {
    flow = 'COMPRADOR';
    flowStrength = Math.min(100, bullScore);
  } else if (bearScore >= 46 && bearScore - bullScore >= 16) {
    flow = 'VENDEDOR';
    flowStrength = Math.min(100, bearScore);
  } else {
    flow = 'NEUTRO';
    flowStrength = Math.max(10, Math.min(48, Math.round(Math.abs(bullScore - bearScore) + 25)));
  }

  const detail = `Fluxo ${flow} (Força ${flowStrength}/100 · Compra ${Math.round(buyerRatio * 100)}% / Venda ${Math.round(sellerRatio * 100)}% · EMA9/21 ${emaGap >= 0 ? 'Alta' : 'Baixa'} · Seq ${continuityCount})`;

  return {
    flow,
    flowStrength,
    buyerRatio,
    sellerRatio,
    emaAlignedBull,
    emaAlignedBear,
    continuityCount,
    continuityDir,
    detail,
  };
}

function detectManipulationOnClosedCandles(params: {
  closedCandles: Candle[];
  indicators: IndicatorSnapshot;
  priceAction: PriceActionSnapshot;
  logicaDoPreco: LogicaDoPrecoSnapshot;
  proposedDirection: TradeDirection | 'AGUARDAR';
}): {
  detected: boolean;
  reason: string | null;
} {
  const { closedCandles, indicators, priceAction, logicaDoPreco, proposedDirection } = params;
  const last = closedCandles[closedCandles.length - 1];
  const prev = closedCandles[closedCandles.length - 2] ?? last;
  const atr = Math.max(1e-9, indicators.atr14);

  const baseline = closedCandles.slice(-21, -1);
  const avgSpan =
    baseline.length > 0
      ? baseline.reduce((s, c) => s + Math.max(1e-9, c.max - c.min), 0) / baseline.length
      : Math.max(1e-9, prev.max - prev.min);

  const lastSpan = Math.max(1e-9, last.max - last.min);
  const lastBody = Math.abs(last.close - last.open);
  const upperWick = Math.max(0, last.max - Math.max(last.open, last.close));
  const lowerWick = Math.max(0, Math.min(last.open, last.close) - last.min);
  const upperWickPct = (upperWick / lastSpan) * 100;
  const lowerWickPct = (lowerWick / lastSpan) * 100;
  const bodyPct = (lastBody / lastSpan) * 100;

  // 1. Giant anomaly / institutional spike candle (>2.55x ATR or >2.8x avgSpan)
  if (lastSpan > atr * 2.55 || lastSpan > avgSpan * 2.85) {
    return {
      detected: true,
      reason: `Vela anómala/spike detetada (${(lastSpan / atr).toFixed(2)}x ATR) — provável captura de liquidez ou exaustão.`,
    };
  }

  // 2. Stop-hunt wick trap: huge wick (>62%) snapping back into prior bar range with tiny/opposite body
  const prevHigh = Math.max(...closedCandles.slice(-6, -1).map((c) => c.max));
  const prevLow = Math.min(...closedCandles.slice(-6, -1).map((c) => c.min));
  const bullStopHunt =
    last.max > prevHigh + atr * 0.2 &&
    last.close <= prevHigh &&
    upperWickPct >= 56;
  const bearStopHunt =
    last.min < prevLow - atr * 0.2 &&
    last.close >= prevLow &&
    lowerWickPct >= 56;

  if (bullStopHunt && proposedDirection === 'CALL') {
    return {
      detected: true,
      reason: 'Stop-hunt compradora acima do topo recente com rejeição de fecho — manipulação contra CALL.',
    };
  }
  if (bearStopHunt && proposedDirection === 'PUT') {
    return {
      detected: true,
      reason: 'Stop-hunt vendedora abaixo do fundo recente com rejeição de fecho — manipulação contra PUT.',
    };
  }

  // 3. Asymmetric trap wick on entry candle (massive opposing wick trapping entry direction)
  if (proposedDirection === 'CALL' && upperWickPct >= 58 && bodyPct <= 30) {
    return {
      detected: true,
      reason: `Pavio superior anómalo (${upperWickPct.toFixed(0)}%) bloqueando continuidade CALL.`,
    };
  }
  if (proposedDirection === 'PUT' && lowerWickPct >= 58 && bodyPct <= 30) {
    return {
      detected: true,
      reason: `Pavio inferior anómalo (${lowerWickPct.toFixed(0)}%) bloqueando continuidade PUT.`,
    };
  }

  // 4. Price Action exhaustion/anomaly flag
  if (priceAction.candleReading.name.toLowerCase().includes('anomalia') || priceAction.candleReading.name.toLowerCase().includes('exaustão')) {
    return {
      detected: true,
      reason: `Leitura de vela indica ${priceAction.candleReading.name} — risco de reversão imediata.`,
    };
  }

  // 5. Extreme Final de Taxa exhaustion trap
  if (
    logicaDoPreco.finalRateCandle.detected &&
    logicaDoPreco.finalRateCandle.blockedOppositePressureOrDefense
  ) {
    return {
      detected: true,
      reason: 'Final de Taxa bloqueada por defesa/pressão contrária (risco de manipulação de fecho).',
    };
  }

  // 6. Extreme blow-off RSI
  if (proposedDirection === 'CALL' && indicators.rsi14 >= 82) {
    return {
      detected: true,
      reason: `Sobrecompra extrema (RSI ${indicators.rsi14.toFixed(1)}) — risco de correção contra CALL.`,
    };
  }
  if (proposedDirection === 'PUT' && indicators.rsi14 <= 18) {
    return {
      detected: true,
      reason: `Sobrevenda extrema (RSI ${indicators.rsi14.toFixed(1)}) — risco de repique contra PUT.`,
    };
  }

  // 7. Extreme erratic market volatility
  if (indicators.volatilityState === 'EXTREMA') {
    return {
      detected: true,
      reason: 'Volatilidade extrema / picos erráticos detetados no fecho.',
    };
  }

  return { detected: false, reason: null };
}

function checkClosedCandleConfirmsDirection(
  candle: Candle,
  prevCandle: Candle,
  direction: TradeDirection,
): boolean {
  const span = Math.max(1e-9, candle.max - candle.min);
  const body = Math.abs(candle.close - candle.open);
  const bodyRatio = body / span;
  const upperWickRatio = Math.max(0, candle.max - Math.max(candle.open, candle.close)) / span;
  const lowerWickRatio = Math.max(0, Math.min(candle.open, candle.close) - candle.min) / span;

  if (direction === 'CALL') {
    const bullishClose = candle.close > candle.open && bodyRatio >= 0.34;
    const bullishHammer = lowerWickRatio >= 0.45 && candle.close >= candle.open && upperWickRatio <= 0.25;
    const closesHigher = candle.close >= prevCandle.close - span * 0.1;
    return (bullishClose || bullishHammer) && closesHigher && upperWickRatio <= 0.42;
  }

  const bearishClose = candle.close < candle.open && bodyRatio >= 0.34;
  const bearishShooting = upperWickRatio >= 0.45 && candle.close <= candle.open && lowerWickRatio <= 0.25;
  const closesLower = candle.close <= prevCandle.close + span * 0.1;
  return (bearishClose || bearishShooting) && closesLower && lowerWickRatio <= 0.42;
}

export function evaluateInternalBinaryValidation(params: {
  asset: string;
  closedCandles: Candle[];
  timeframeSeconds: number;
  durationMinutes: number;
  minConfidence: number;
  dataFresh: boolean;
  serverTimestampSec?: number;
  proposedDirection: TradeDirection | 'AGUARDAR';
  confidenceScore: number;
  indicators: IndicatorSnapshot;
  priceAction: PriceActionSnapshot;
  logicaDoPreco: LogicaDoPrecoSnapshot;
  multiIndicators?: MultiIndicatorSnapshot;
  mhi?: MhiSnapshot;
  strategyCandidates?: StrategyCandidateResult[];
  strategyUsed?: string;
  windowStore?: AntiLossFlowWindowStore;
}): AntiLossFlowSnapshot {
  const {
    asset,
    closedCandles,
    timeframeSeconds,
    durationMinutes,
    minConfidence,
    dataFresh,
    serverTimestampSec,
    proposedDirection,
    confidenceScore,
    indicators,
    priceAction,
    logicaDoPreco,
    multiIndicators,
    strategyCandidates = [],
    strategyUsed = 'A Lógica do Preço',
    windowStore,
  } = params;

  const steps: InternalValidationStep[] = [];
  const lastClosed = closedCandles[closedCandles.length - 1];
  const prevClosed = closedCandles[closedCandles.length - 2] ?? lastClosed;
  const key = buildWindowKey(asset, timeframeSeconds, durationMinutes);
  const existingPending = windowStore?.get(key);

  // If we already produced a deterministic evaluation for this exact closed candle and key, preserve it
  if (
    existingPending &&
    lastClosed &&
    existingPending.lastEvaluatedCandleTime === lastClosed.from &&
    existingPending.lastResult
  ) {
    return existingPending.lastResult;
  }

  // Etapa 1: Qualidade dos dados
  const recentValid =
    closedCandles.length >= 40 &&
    closedCandles.slice(-20).every((c) => isValidOhlcCandle(c));
  const step1Passed = dataFresh && recentValid;
  steps.push({
    step: 1,
    name: 'Qualidade dos dados',
    passed: step1Passed,
    detail: step1Passed
      ? `${closedCandles.length} velas reais OHLC válidas e atualizadas.`
      : !dataFresh
        ? 'Dados de mercado atrasados/desatualizados.'
        : `Histórico insuficiente ou OHLC inválido (${closedCandles.length}/40 velas).`,
  });

  // Etapa 2: Confirmação de velas fechadas
  const refNowSec = serverTimestampSec ?? Math.floor(Date.now() / 1000);
  const lastIsConfirmedClosed = Boolean(
    lastClosed &&
      (lastClosed.to <= refNowSec + 1 || refNowSec - lastClosed.from >= timeframeSeconds - 2),
  );
  const step2Passed = Boolean(lastClosed && lastIsConfirmedClosed);
  steps.push({
    step: 2,
    name: 'Confirmação de velas fechadas',
    passed: step2Passed,
    detail: step2Passed
      ? `Vela fechada confirmada (ts ${lastClosed.from}).`
      : 'Vela atual ainda em formação — bloqueada entrada antecipada.',
  });

  if (!step1Passed || !step2Passed) {
    // Pad remaining mandatory steps as rejected
    const fallbackFlow: InternalFlowDirection = 'NEUTRO';
    const failReason = !step1Passed ? steps[0].detail : steps[1].detail;
    return {
      active: true,
      flow: fallbackFlow,
      flowStrength: 0,
      manipulationDetected: false,
      manipulationReason: null,
      closedCandlesVerified: step2Passed,
      lastClosedCandleTime: lastClosed?.from ?? 0,
      confirmationWindowState: 'INATIVO',
      confirmationCandlesElapsed: 0,
      confirmationWindowMaxCandles: 2,
      decision: 'HOLD',
      approved: false,
      validationState: 'REJEITADA',
      steps,
      reason: failReason,
    };
  }

  // Etapa 3: Tendência e Fluxo (Anti Loss Flow)
  const flowInfo = analyzeFlowFromClosedCandles({
    closedCandles,
    indicators,
    priceAction,
    multiIndicators,
  });

  // Determine effective direction to inspect (new signal OR pending signal in 2-candle confirmation window)
  let targetDirection: TradeDirection | 'AGUARDAR' = proposedDirection;
  let windowState: AntiLossFlowWindowState = 'INATIVO';
  let candlesElapsed = 0;
  let usingPendingCandidate = false;

  if (existingPending) {
    const barsDiff = Math.max(
      0,
      Math.round((lastClosed.from - existingPending.originCandleTime) / Math.max(1, timeframeSeconds)),
    );
    if (barsDiff > 2) {
      windowStore?.delete(key);
      windowState = 'EXPIRADO';
      candlesElapsed = barsDiff;
    } else if (barsDiff >= 1) {
      candlesElapsed = barsDiff;
      if (targetDirection === 'AGUARDAR' || targetDirection === existingPending.direction) {
        targetDirection = existingPending.direction;
        usingPendingCandidate = true;
      } else {
        // Opposing strong direction arrived -> invalidate old pending candidate
        windowStore?.delete(key);
        windowState = 'INVALIDADO';
      }
    }
  }

  const alignedWithFlow =
    targetDirection === 'AGUARDAR'
      ? false
      : targetDirection === 'CALL'
        ? flowInfo.flow === 'COMPRADOR'
        : flowInfo.flow === 'VENDEDOR';
  const againstPredominantFlow =
    targetDirection !== 'AGUARDAR' &&
    ((targetDirection === 'CALL' && flowInfo.flow === 'VENDEDOR') ||
      (targetDirection === 'PUT' && flowInfo.flow === 'COMPRADOR'));

  const step3Passed = targetDirection !== 'AGUARDAR' && !againstPredominantFlow && alignedWithFlow;
  steps.push({
    step: 3,
    name: 'Tendência e Fluxo (Anti Loss Flow)',
    passed: step3Passed,
    detail: againstPredominantFlow
      ? `Bloqueado: sinal ${targetDirection} contra o fluxo ${flowInfo.flow} predominante.`
      : flowInfo.detail,
  });

  // Etapa 4: Análise de manipulação
  const manipCheck = detectManipulationOnClosedCandles({
    closedCandles,
    indicators,
    priceAction,
    logicaDoPreco,
    proposedDirection: targetDirection,
  });
  const step4Passed = !manipCheck.detected;
  steps.push({
    step: 4,
    name: 'Análise de manipulação',
    passed: step4Passed,
    detail: manipCheck.detected
      ? manipCheck.reason || 'Possível vela de manipulação detetada.'
      : 'Sem sinais de vela de manipulação ou armadilha de liquidez.',
  });

  // Etapa 5: Estrutura do preço e pavios/rompimentos
  const isBreakoutTrap =
    (targetDirection === 'CALL' && priceAction.fakeoutDetected && priceAction.candleReading.bias !== 'ALTA') ||
    (targetDirection === 'PUT' && priceAction.fakeoutDetected && priceAction.candleReading.bias !== 'BAIXA');
  const candleConfirms =
    targetDirection !== 'AGUARDAR' &&
    checkClosedCandleConfirmsDirection(lastClosed, prevClosed, targetDirection);
  const volatilityIdeal = indicators.volatilityState === 'IDEAL';
  const step5Passed = volatilityIdeal && !isBreakoutTrap && (targetDirection === 'AGUARDAR' || candleConfirms);
  steps.push({
    step: 5,
    name: 'Estrutura do preço e velas',
    passed: step5Passed,
    detail: !volatilityIdeal
      ? `Volatilidade ${indicators.volatilityState} desfavorável para execução.`
      : isBreakoutTrap
        ? 'Falso rompimento contrário detetado na estrutura.'
        : targetDirection === 'AGUARDAR'
          ? 'A aguardar gatilho estrutural em zona válida.'
          : candleConfirms
            ? `Estrutura ${priceAction.marketState} com vela fechada confirmando ${targetDirection}.`
            : `Vela fechada ainda sem confirmação firme de ${targetDirection} (aguardar fecho seguinte).`,
  });

  // Etapa 6: Confluência das estratégias (A Lógica do Preço + Price Action + MHI + Vela de Comando + Primeiro Registo + Dupla Posição)
  const validCalls = strategyCandidates.filter((c) => c.valid && c.direction === 'CALL');
  const validPuts = strategyCandidates.filter((c) => c.valid && c.direction === 'PUT');
  const directionalConflict = validCalls.length > 0 && validPuts.length > 0;
  const effectiveScore = usingPendingCandidate
    ? Math.max(confidenceScore, existingPending?.confidenceScore ?? 0)
    : confidenceScore;
  const step6Passed =
    targetDirection !== 'AGUARDAR' &&
    !directionalConflict &&
    (usingPendingCandidate ||
      (targetDirection === 'CALL' ? validCalls.length >= 1 : validPuts.length >= 1) ||
      effectiveScore >= minConfidence);
  steps.push({
    step: 6,
    name: 'Confluência das estratégias',
    passed: step6Passed,
    detail: directionalConflict
      ? `Conflito interno (${validCalls.length} CALL vs ${validPuts.length} PUT) — devolvido HOLD.`
      : step6Passed
        ? `Confluência validada via ${usingPendingCandidate ? existingPending?.strategyUsed : strategyUsed} (${effectiveScore}/100).`
        : 'Sem confluência direcional mínima entre os módulos internos.',
  });

  // Etapa 7: Gestão de risco & janela de confirmação Anti Loss Flow (até 2 velas fechadas)
  const effectiveMinConf = Math.max(60, minConfidence);
  const riskScoreOk = effectiveScore >= effectiveMinConf;
  const step7Passed = riskScoreOk && !againstPredominantFlow && !manipCheck.detected;
  steps.push({
    step: 7,
    name: 'Gestão de risco e Anti Loss Flow',
    passed: step7Passed,
    detail: !riskScoreOk
      ? `Pontuação ${effectiveScore}/100 abaixo do mínimo configurado (${effectiveMinConf}/100).`
      : 'Gestão de risco fixa e critérios Anti Loss Flow em conformidade.',
  });

  const hasBrokenRes = priceAction.keyZones.some(
    (z) => (z.kind === 'RESISTANCE' || z.kind === 'SUPPLY') && (z.confirmedBreakoutsCount ?? 0) > 0 && lastClosed.close > z.high,
  );
  const hasBrokenSup = priceAction.keyZones.some(
    (z) => (z.kind === 'SUPPORT' || z.kind === 'DEMAND') && (z.confirmedBreakoutsCount ?? 0) > 0 && lastClosed.close < z.low,
  );
  const extremeMarketMismatch =
    targetDirection !== 'AGUARDAR' &&
    ((targetDirection === 'CALL' &&
      ((priceAction.marketState === 'REVERSÃO PROVÁVEL' && priceAction.chochDirection !== 'ALTA' && !hasBrokenRes) ||
        (priceAction.premiumDiscountZone === 'PREMIUM' &&
          priceAction.rangePositionPercent >= 84 &&
          (priceAction.marketState !== 'TENDÊNCIA DE ALTA' || indicators.rsi14 >= 68)))) ||
      (targetDirection === 'PUT' &&
        ((priceAction.marketState === 'REVERSÃO PROVÁVEL' && priceAction.chochDirection !== 'BAIXA' && !hasBrokenSup) ||
          (priceAction.premiumDiscountZone === 'DISCOUNT' &&
            priceAction.rangePositionPercent <= 16 &&
            (priceAction.marketState !== 'TENDÊNCIA DE BAIXA' || indicators.rsi14 <= 32)))));

  // Etapa 8 & 9: Decisão final e janela de até 2 velas seguintes fechadas
  // Hard blockers cancel any pending confirmation window immediately
  if (againstPredominantFlow || manipCheck.detected || directionalConflict || !volatilityIdeal || extremeMarketMismatch) {
    if (existingPending) {
      windowStore?.delete(key);
      windowState = 'INVALIDADO';
    }
    const rejectReason =
      manipCheck.reason ||
      (extremeMarketMismatch
        ? `Bloqueado pelo Anti Loss Flow: ${targetDirection} em região extrema (${priceAction.premiumDiscountZone} ${priceAction.rangePositionPercent}%) / ${priceAction.marketState}.`
        : againstPredominantFlow
          ? `Bloqueado pelo Anti Loss Flow: sinal ${targetDirection} contra fluxo ${flowInfo.flow}.`
          : directionalConflict
            ? 'Conflito entre sinais dos módulos internos — decisão HOLD.'
            : `Volatilidade ${indicators.volatilityState} desfavorável — decisão HOLD.`);

    steps.push({
      step: 8,
      name: 'Decisão e autorização final',
      passed: false,
      detail: rejectReason,
    });

    return {
      active: true,
      flow: flowInfo.flow,
      flowStrength: flowInfo.flowStrength,
      manipulationDetected: manipCheck.detected,
      manipulationReason: manipCheck.reason,
      closedCandlesVerified: true,
      lastClosedCandleTime: lastClosed.from,
      confirmationWindowState: windowState,
      confirmationCandlesElapsed: candlesElapsed,
      confirmationWindowMaxCandles: 2,
      decision: 'HOLD',
      approved: false,
      validationState: 'REJEITADA',
      steps,
      reason: rejectReason,
    };
  }

  // All mandatory checks pass immediately!
  if (
    targetDirection !== 'AGUARDAR' &&
    step3Passed &&
    step4Passed &&
    step5Passed &&
    step6Passed &&
    step7Passed
  ) {
    if (existingPending) {
      windowStore?.delete(key);
      windowState = 'CONFIRMADO';
    } else {
      windowState = 'CONFIRMADO';
    }
    const okReason = usingPendingCandidate
      ? `Anti Loss Flow confirmou ${targetDirection} na vela ${candlesElapsed}/2 fechada (${flowInfo.flow}).`
      : `Motor Interno e Anti Loss Flow aprovaram ${targetDirection} (${effectiveScore}/100 · Fluxo ${flowInfo.flow}).`;

    steps.push({
      step: 8,
      name: 'Decisão e autorização final',
      passed: true,
      detail: okReason,
    });

    return {
      active: true,
      flow: flowInfo.flow,
      flowStrength: flowInfo.flowStrength,
      manipulationDetected: false,
      manipulationReason: null,
      closedCandlesVerified: true,
      lastClosedCandleTime: lastClosed.from,
      confirmationWindowState: windowState,
      confirmationCandlesElapsed: candlesElapsed,
      confirmationWindowMaxCandles: 2,
      decision: targetDirection,
      approved: true,
      validationState: 'APROVADA',
      steps,
      reason: okReason,
    };
  }

  // Confirmation Window Logic (up to 2 subsequent closed candles)
  if (targetDirection !== 'AGUARDAR' && step6Passed && riskScoreOk && !againstPredominantFlow) {
    if (!existingPending) {
      // Open a 2-candle confirmation window when setup is valid but needs either flow alignment (currently NEUTRO) or closed-candle confirmation
      windowState = 'AGUARDANDO_CONFIRMACAO';
      candlesElapsed = 0;
      const waitReason =
        flowInfo.flow === 'NEUTRO'
          ? `Sinal ${targetDirection} em janela Anti Loss Flow (0/2 velas): a aguardar confirmação do fluxo na próxima vela fechada.`
          : `Sinal ${targetDirection} em janela Anti Loss Flow (0/2 velas): a aguardar fecho de confirmação direcional.`;
      steps.push({
        step: 8,
        name: 'Decisão e autorização final',
        passed: false,
        detail: waitReason,
      });
      const snapshot: AntiLossFlowSnapshot = {
        active: true,
        flow: flowInfo.flow,
        flowStrength: flowInfo.flowStrength,
        manipulationDetected: false,
        manipulationReason: null,
        closedCandlesVerified: true,
        lastClosedCandleTime: lastClosed.from,
        confirmationWindowState: windowState,
        confirmationCandlesElapsed: 0,
        confirmationWindowMaxCandles: 2,
        decision: 'HOLD',
        approved: false,
        validationState: 'REJEITADA',
        steps,
        reason: waitReason,
      };
      windowStore?.set(key, {
        key,
        asset,
        timeframeSeconds,
        durationMinutes,
        direction: targetDirection,
        originCandleTime: lastClosed.from,
        lastEvaluatedCandleTime: lastClosed.from,
        lastResult: snapshot,
        originPrice: lastClosed.close,
        strategyUsed,
        confidenceScore: effectiveScore,
      });
      return snapshot;
    }

    if (usingPendingCandidate && candlesElapsed < 2) {
      windowState = 'AGUARDANDO_CONFIRMACAO';
      const waitReason = `Janela Anti Loss Flow (${candlesElapsed}/2 velas): a aguardar confirmação final para ${targetDirection}.`;
      steps.push({
        step: 8,
        name: 'Decisão e autorização final',
        passed: false,
        detail: waitReason,
      });
      const snapshot: AntiLossFlowSnapshot = {
        active: true,
        flow: flowInfo.flow,
        flowStrength: flowInfo.flowStrength,
        manipulationDetected: false,
        manipulationReason: null,
        closedCandlesVerified: true,
        lastClosedCandleTime: lastClosed.from,
        confirmationWindowState: windowState,
        confirmationCandlesElapsed: candlesElapsed,
        confirmationWindowMaxCandles: 2,
        decision: 'HOLD',
        approved: false,
        validationState: 'REJEITADA',
        steps,
        reason: waitReason,
      };
      windowStore?.set(key, {
        ...existingPending,
        lastEvaluatedCandleTime: lastClosed.from,
        lastResult: snapshot,
      });
      return snapshot;
    }

    if (usingPendingCandidate && candlesElapsed >= 2) {
      // 2 closed candles elapsed without full confirmation -> expire signal!
      windowStore?.delete(key);
      windowState = 'EXPIRADO';
      const expReason = `Sinal ${targetDirection} expirado após 2 velas fechadas sem confirmação do Anti Loss Flow.`;
      steps.push({
        step: 8,
        name: 'Decisão e autorização final',
        passed: false,
        detail: expReason,
      });
      return {
        active: true,
        flow: flowInfo.flow,
        flowStrength: flowInfo.flowStrength,
        manipulationDetected: false,
        manipulationReason: null,
        closedCandlesVerified: true,
        lastClosedCandleTime: lastClosed.from,
        confirmationWindowState: 'EXPIRADO',
        confirmationCandlesElapsed: candlesElapsed,
        confirmationWindowMaxCandles: 2,
        decision: 'HOLD',
        approved: false,
        validationState: 'REJEITADA',
        steps,
        reason: expReason,
      };
    }
  }

  // Otherwise clear any stale pending and return clean HOLD
  if (existingPending && candlesElapsed >= 2) {
    windowStore?.delete(key);
    windowState = 'EXPIRADO';
  }

  const holdReason =
    targetDirection === 'AGUARDAR'
      ? `Sem oportunidade confirmada (${flowInfo.detail}) — decisão HOLD.`
      : steps.find((s) => !s.passed)?.detail || 'Critérios do Motor Interno não satisfeitos — decisão HOLD.';

  steps.push({
    step: 8,
    name: 'Decisão e autorização final',
    passed: false,
    detail: holdReason,
  });

  return {
    active: true,
    flow: flowInfo.flow,
    flowStrength: flowInfo.flowStrength,
    manipulationDetected: false,
    manipulationReason: null,
    closedCandlesVerified: true,
    lastClosedCandleTime: lastClosed.from,
    confirmationWindowState: windowState,
    confirmationCandlesElapsed: candlesElapsed,
    confirmationWindowMaxCandles: 2,
    decision: 'HOLD',
    approved: false,
    validationState: 'REJEITADA',
    steps,
    reason: holdReason,
  };
}

export function evaluateIndependentModuleVotes(params: {
  multiIndicators?: MultiIndicatorSnapshot;
  antiLossFlow: AntiLossFlowSnapshot;
  strengthWeakness?: StrengthWeaknessReversalSnapshot;
  priceAction: PriceActionSnapshot;
  commandCandle: CommandCandleAnalysis;
  logicaDoPreco: LogicaDoPrecoSnapshot;
  mhi?: MhiSnapshot;
  selectedStrategyId?: ConcreteStrategyId;
  strategyCandidates?: StrategyCandidateResult[];
}): {
  votes: IndependentModuleVote[];
  finalDecision: 'CALL' | 'PUT' | 'HOLD';
  approved: boolean;
  reason: string;
} {
  const {
    multiIndicators,
    antiLossFlow,
    strengthWeakness,
    priceAction,
    commandCandle,
    logicaDoPreco,
    mhi,
    selectedStrategyId,
    strategyCandidates = [],
  } = params;

  const paReport = priceAction.moduleReport;
  const candidateMap = new Map<string, StrategyCandidateResult>();
  for (const c of strategyCandidates) {
    candidateMap.set(c.strategyId, c);
  }

  // 1. Multi-Indicadores (sempre obrigatório)
  const multiVote: IndependentModuleVote = multiIndicators
    ? {
        moduleId: 'MULTI_INDICADORES',
        moduleName: 'Multi-Indicadores',
        vote: multiIndicators.decision,
        applicable: true,
        mandatory: true,
        reason: multiIndicators.reason,
      }
    : {
        moduleId: 'MULTI_INDICADORES',
        moduleName: 'Multi-Indicadores',
        vote: 'HOLD',
        applicable: true,
        mandatory: true,
        reason: 'Snapshot Multi-Indicadores indisponível.',
      };

  // 2. Anti Loss Flow (sempre obrigatório)
  const alfVote: IndependentModuleVote = {
    moduleId: 'ANTI_LOSS_FLOW',
    moduleName: 'Anti Loss Flow',
    vote: antiLossFlow.decision,
    applicable: true,
    mandatory: true,
    reason: antiLossFlow.reason,
  };

  // 3. Price Action (obrigatório quando selecionado/gatilho ou quando deteta risco/rejeição/zona contrária/falso rompimento)
  const paCandidate = candidateMap.get('PRICE_ACTION');
  const paRawDecision = paReport?.decision ?? (paCandidate?.valid ? paCandidate.direction : 'AGUARDAR');
  const paDirVote: 'CALL' | 'PUT' | 'HOLD' =
    paRawDecision === 'CALL' || paRawDecision === 'PUT' ? paRawDecision : 'HOLD';
  const paZoneBlocked = Boolean(
    paReport?.holdReason &&
      (paReport.holdReason.includes('Zona contrária') ||
        paReport.holdReason.includes('Falso rompimento') ||
        paReport.holdReason.includes('Expiração configurada')),
  );
  const paHazard = Boolean(
    (paReport && !paReport.marketFilterPassed) ||
      priceAction.fakeoutDetected ||
      paZoneBlocked,
  );
  const paTriggered = Boolean(
    selectedStrategyId === 'PRICE_ACTION' ||
      selectedStrategyId === 'VELA_DE_COMANDO' ||
      paDirVote !== 'HOLD' ||
      (paReport && paReport.triggerGroup !== 'NENHUM') ||
      paHazard,
  );
  const paMandatory = Boolean(
    selectedStrategyId === 'PRICE_ACTION' ||
      selectedStrategyId === 'VELA_DE_COMANDO' ||
      paHazard,
  );
  const paVote: IndependentModuleVote = {
    moduleId: 'PRICE_ACTION',
    moduleName: 'Price Action',
    vote: paHazard ? 'HOLD' : paDirVote,
    applicable: paTriggered,
    mandatory: paMandatory,
    reason: paHazard
      ? paReport?.holdReason || 'Filtro de mercado, zona contrária ou falso rompimento Price Action ativo.'
      : paReport?.technicalReason || priceAction.explanation.decisionSummary,
  };

  // 4. MHI
  const mhiDirVote: 'CALL' | 'PUT' | 'HOLD' =
    mhi?.valid && (mhi.direction === 'CALL' || mhi.direction === 'PUT') ? mhi.direction : 'HOLD';
  const mhiApplicable = Boolean(
    selectedStrategyId === 'MHI' || (mhi && mhi.entryWindowOpen && mhi.state !== 'AGUARDAR'),
  );
  const mhiVote: IndependentModuleVote = {
    moduleId: 'MHI',
    moduleName: 'MHI',
    vote: mhiDirVote,
    applicable: mhiApplicable,
    mandatory: selectedStrategyId === 'MHI',
    reason: mhi?.reason || 'MHI fora da janela operacional.',
  };

  // 5. Primeiro Registo
  const fr = logicaDoPreco.firstRecord;
  const frVoteDir: 'CALL' | 'PUT' | 'HOLD' =
    fr.decision === 'CALL' || fr.decision === 'PUT' ? fr.decision : 'HOLD';
  const frApplicable = Boolean(selectedStrategyId === 'PRIMEIRO_REGISTO' || fr.identified);
  const frVote: IndependentModuleVote = {
    moduleId: 'PRIMEIRO_REGISTO',
    moduleName: 'Primeiro Registo',
    vote: frVoteDir,
    applicable: frApplicable,
    mandatory: selectedStrategyId === 'PRIMEIRO_REGISTO',
    reason: fr.decisionReason || fr.statusLabel,
  };

  // 6. Dupla Posição (contextualizada pelo motor de Força, Fraqueza & Reversão)
  const dp = logicaDoPreco.doublePositionDetail;
  const dpBlockedBySwr = Boolean(
    strengthWeakness &&
      (strengthWeakness.doublePositionContext.isReversalBlockedByTrend ||
        strengthWeakness.doublePositionContext.isWeaknessSignal),
  );
  const dpVoteDir: 'CALL' | 'PUT' | 'HOLD' = dpBlockedBySwr
    ? 'HOLD'
    : dp.decision === 'CALL' || dp.decision === 'PUT'
      ? dp.decision
      : 'HOLD';
  const dpApplicable = Boolean(selectedStrategyId === 'DUPLA_POSICAO' || dp.identified);
  const dpVote: IndependentModuleVote = {
    moduleId: 'DUPLA_POSICAO',
    moduleName: 'Dupla Posição',
    vote: dpVoteDir,
    applicable: dpApplicable,
    mandatory: selectedStrategyId === 'DUPLA_POSICAO' || dpBlockedBySwr,
    reason: dpBlockedBySwr && strengthWeakness
      ? strengthWeakness.doublePositionContext.contextualNote
      : dp.explanation || 'Sem padrão de Dupla Posição ativo.',
  };

  // 7. Vela de Comando
  const cmdVoteDir: 'CALL' | 'PUT' | 'HOLD' =
    commandCandle.decision === 'CALL' || commandCandle.decision === 'PUT'
      ? commandCandle.decision
      : 'HOLD';
  const cmdApplicable = Boolean(
    selectedStrategyId === 'VELA_DE_COMANDO' ||
      commandCandle.commandCandleDetected ||
      cmdVoteDir !== 'HOLD',
  );
  const cmdVote: IndependentModuleVote = {
    moduleId: 'VELA_DE_COMANDO',
    moduleName: 'Vela de Comando',
    vote: cmdVoteDir,
    applicable: cmdApplicable,
    mandatory: selectedStrategyId === 'VELA_DE_COMANDO',
    reason: commandCandle.explanation || 'Sem Vela de Comando dominante ativa.',
  };

  // 8. Final de Taxa (obrigatório sempre que detetado no último fecho)
  const ft = logicaDoPreco.finalRateCandle;
  const ftActiveOnLastCandle =
    ft.detected && ft.candleTime === logicaDoPreco.lastClosedCandleTime;
  const ftVoteDir: 'CALL' | 'PUT' | 'HOLD' = !ftActiveOnLastCandle
    ? 'HOLD'
    : ft.blockedOppositePressureOrDefense
      ? 'HOLD'
      : ft.side === 'COMPRA'
        ? 'CALL'
        : ft.side === 'VENDA'
          ? 'PUT'
          : 'HOLD';
  const ftVote: IndependentModuleVote = {
    moduleId: 'FINAL_DE_TAXA',
    moduleName: 'Final de Taxa',
    vote: ftVoteDir,
    applicable: ftActiveOnLastCandle,
    mandatory: ftActiveOnLastCandle,
    reason: ftActiveOnLastCandle
      ? ft.note || 'Vela Final de Taxa detetada no último fecho.'
      : 'Sem Final de Taxa ativo no fecho atual (não aplicável).',
  };

  // 9. Força, Fraqueza & Reversão Estrutural (obrigatório quando deteta falsa quebra, correção contra-tendência, transição instável, janela pendente ou bloqueio contextual)
  const swrHazard = Boolean(
    strengthWeakness &&
      (strengthWeakness.falseBreakoutDetected ||
        strengthWeakness.doublePositionContext.isReversalBlockedByTrend ||
        strengthWeakness.doublePositionContext.isWeaknessSignal ||
        strengthWeakness.windowState === 'AGUARDANDO_CONFIRMACAO' ||
        strengthWeakness.windowState === 'INVALIDADO' ||
        (strengthWeakness.structure === 'TRANSIÇÃO DE TENDÊNCIA' &&
          strengthWeakness.breakoutClass !== 'ROMPIMENTO CONFIRMADO') ||
        (strengthWeakness.movementClass === 'CORREÇÃO' &&
          ((multiIndicators?.decision === 'CALL' && strengthWeakness.structure === 'TENDÊNCIA DE BAIXA') ||
            (multiIndicators?.decision === 'PUT' && strengthWeakness.structure === 'TENDÊNCIA DE ALTA')))),
  );
  const swrDirVote: 'CALL' | 'PUT' | 'HOLD' = strengthWeakness
    ? swrHazard
      ? 'HOLD'
      : strengthWeakness.decision
    : 'HOLD';
  const swrApplicable = Boolean(
    strengthWeakness && (swrHazard || swrDirVote !== 'HOLD' || strengthWeakness.breakoutClass === 'ROMPIMENTO CONFIRMADO'),
  );
  const swrVote: IndependentModuleVote = {
    moduleId: 'FORCA_FRAQUEZA_REVERSAO',
    moduleName: 'Força, Fraqueza & Reversão',
    vote: swrDirVote,
    applicable: swrApplicable,
    mandatory: swrHazard,
    reason:
      strengthWeakness?.primaryReason || 'Leitura estrutural Força/Fraqueza inativa.',
  };

  const votes: IndependentModuleVote[] = [
    multiVote,
    alfVote,
    swrVote,
    paVote,
    mhiVote,
    frVote,
    dpVote,
    cmdVote,
    ftVote,
  ];

  const mandatoryVotes = votes.filter((v) => v.mandatory);
  const mandatoryHold = mandatoryVotes.find((v) => v.vote === 'HOLD');
  if (mandatoryHold) {
    return {
      votes,
      finalDecision: 'HOLD',
      approved: false,
      reason: `Bloqueado por módulo obrigatório [${mandatoryHold.moduleName}]: ${mandatoryHold.reason}`,
    };
  }

  const mandatoryDirections = new Set(mandatoryVotes.map((v) => v.vote));
  if (mandatoryDirections.size !== 1) {
    return {
      votes,
      finalDecision: 'HOLD',
      approved: false,
      reason: 'Contradição direcional entre módulos obrigatórios — devolvido HOLD.',
    };
  }

  const consensusDir = mandatoryVotes[0]?.vote;
  if (consensusDir !== 'CALL' && consensusDir !== 'PUT') {
    return {
      votes,
      finalDecision: 'HOLD',
      approved: false,
      reason: 'Sem direção consensual entre módulos obrigatórios.',
    };
  }

  // Verificar concordância dos módulos aplicáveis (nenhum módulo aplicável pode votar direção contrária)
  const conflictingApplicable = votes.find(
    (v) => v.applicable && v.vote !== 'HOLD' && v.vote !== consensusDir,
  );
  if (conflictingApplicable) {
    return {
      votes,
      finalDecision: 'HOLD',
      approved: false,
      reason: `Conflito direcional com módulo aplicável [${conflictingApplicable.moduleName}: ${conflictingApplicable.vote} vs ${consensusDir}].`,
    };
  }

  const agreedNames = votes
    .filter((v) => v.applicable && v.vote === consensusDir)
    .map((v) => v.moduleName);

  return {
    votes,
    finalDecision: consensusDir,
    approved: true,
    reason: `Decisão ${consensusDir} aprovada por votação independente (${agreedNames.join(' + ')}).`,
  };
}

export function getInitialInternalEngineStatus(): InternalEngineStatus {
  return {
    motorStatus: 'INATIVO',
    serviceAlive: true,
    analysisActive: false,
    scannerActive: false,
    entryAuthorized: false,
    executingTrade: false,
    entryBlockReason: 'Motor parado — aguardando comando Iniciar.',
    authorizedSignalId: null,
    regime: 'MERCADO INDEFINIDO',
    trendVote: 'NEUTRAL',
    adx14: 0,
    adxClassification: 'FRACA',
    rsi14: 50,
    stochK: 50,
    stochD: 50,
    macdVote: 'NEUTRAL',
    volatilityLabel: 'A aguardar',
    volatilityAcceptable: false,
    agreedFamiliesCount: 0,
    closedCandlesCount: 0,
    requiredCandlesCount: DEFAULT_MULTI_INDICATOR_CONFIG.minRequiredClosedCandles,
    flow: 'NEUTRO',
    antiLossFlowActive: true,
    manipulationDetected: false,
    decision: 'HOLD',
    validationState: 'REJEITADA',
    confirmationWindowState: 'INATIVO',
    confirmationCandlesElapsed: 0,
    moduleVotes: [],
    strengthWeakness: {
      structure: 'CONSOLIDAÇÃO',
      candleStrength: 'FORÇA INSUFICIENTE',
      breakoutClass: 'ROMPIMENTO NÃO CONFIRMADO',
      movementClass: 'INDEFINIDO',
      windowState: 'INATIVO',
      decision: 'HOLD',
      qualityScore: 0,
      primaryReason: 'A aguardar velas fechadas para leitura estrutural.',
      latestTerminalLine: '[ESTRUTURA] A aguardar histórico de velas fechadas.',
    },
    asset: null,
    confidenceScore: 0,
    technicalScore: undefined,
    scoreEvaluation: buildCalculatingScoreEvaluation({
      market: 'BINARY',
      reason: 'A aguardar início da análise e recolha de velas fechadas.',
    }),
    empiricalStats: undefined,
    reason: 'Motor Multi-Indicadores + Anti Loss Flow pronto localmente.',
    steps: [],
    checkedAt: Date.now(),
  };
}

export function buildInternalEngineStatusFromAnalysis(
  analysis: TradeSignalAnalysis,
): InternalEngineStatus {
  const alf = analysis.antiLossFlow;
  const mi = analysis.multiIndicators;
  const swr = analysis.strengthWeakness;
  const rawDecision: 'CALL' | 'PUT' | 'HOLD' =
    analysis.direction === 'CALL' || analysis.direction === 'PUT'
      ? analysis.direction
      : 'HOLD';
  const isApproved = rawDecision !== 'HOLD';

  const volatilityLabel = mi
    ? mi.volatility.atrAbnormal
      ? `ANORMAL (${mi.volatility.atrRatio.toFixed(2)}x ATR)`
      : mi.volatility.bbCompressed
        ? `COMPRIMIDA (${(mi.volatility.bbWidthRatio * 100).toFixed(0)}%)`
        : 'NORMAL'
    : analysis.indicators.volatilityState;

  const latestTerminalMsg = swr?.terminalMessages[swr.terminalMessages.length - 1];

  return {
    motorStatus: 'ATIVO',
    serviceAlive: true,
    analysisActive: true,
    scannerActive: false,
    entryAuthorized: isApproved,
    executingTrade: false,
    authorizedSignalId: isApproved ? (analysis.signalId ?? null) : null,
    regime: mi?.regime ?? 'MERCADO INDEFINIDO',
    trendVote: mi?.trend.vote ?? 'NEUTRAL',
    adx14: mi?.strength.adx14 ?? 0,
    adxClassification: mi?.strength.classification ?? 'FRACA',
    rsi14: mi?.momentum.rsi14 ?? analysis.indicators.rsi14,
    stochK: mi?.momentum.stochK ?? 50,
    stochD: mi?.momentum.stochD ?? 50,
    macdVote: mi?.impulse.vote ?? 'NEUTRAL',
    volatilityLabel,
    volatilityAcceptable: mi?.volatility.acceptable ?? analysis.indicators.volatilityState === 'IDEAL',
    agreedFamiliesCount: mi?.agreedFamiliesCount ?? 0,
    closedCandlesCount: mi?.closedCandlesCount ?? 0,
    requiredCandlesCount: mi?.requiredCandlesCount ?? DEFAULT_MULTI_INDICATOR_CONFIG.minRequiredClosedCandles,
    flow:
      alf?.flow ??
      (analysis.indicators.trend === 'ALTA'
        ? 'COMPRADOR'
        : analysis.indicators.trend === 'BAIXA'
          ? 'VENDEDOR'
          : 'NEUTRO'),
    antiLossFlowActive: alf?.active ?? true,
    manipulationDetected: alf?.manipulationDetected ?? false,
    decision: rawDecision,
    validationState: isApproved ? 'APROVADA' : 'REJEITADA',
    confirmationWindowState:
      alf?.confirmationWindowState ?? (isApproved ? 'CONFIRMADO' : 'INATIVO'),
    confirmationCandlesElapsed: alf?.confirmationCandlesElapsed ?? 0,
    moduleVotes: analysis.moduleVotes ?? [],
    strengthWeakness: swr
      ? {
          structure: swr.structure,
          candleStrength: swr.candleStrength.classification,
          breakoutClass: swr.breakoutClass,
          movementClass: swr.movementClass,
          windowState: swr.windowState,
          decision: swr.decision,
          qualityScore: swr.qualityScore,
          primaryReason: swr.primaryReason,
          latestTerminalLine: latestTerminalMsg
            ? `[${latestTerminalMsg.tag}] ${latestTerminalMsg.message}`
            : `[DECISÃO] ${swr.decision} — ${swr.primaryReason}`,
        }
      : undefined,
    asset: analysis.asset,
    confidenceScore: analysis.confidenceScore,
    technicalScore: analysis.technicalScore ?? analysis.scoreEvaluation?.score ?? undefined,
    scoreEvaluation: analysis.scoreEvaluation,
    empiricalStats: analysis.empiricalStats,
    autoEntryStatus: analysis.autoEntryStatus,
    confirmedModules: analysis.confirmedModules,
    conflictingModules: analysis.conflictingModules,
    entryBlockReason: analysis.entryBlockReason ?? (isApproved ? null : analysis.rejectionReasons[0] || alf?.reason || 'Decisão HOLD.'),
    reason:
      analysis.diagnosticsSummary ||
      alf?.reason ||
      mi?.reason ||
      'Análise interna concluída.',
    steps: alf?.steps ?? [],
    checkedAt: Date.now(),
  };
}
