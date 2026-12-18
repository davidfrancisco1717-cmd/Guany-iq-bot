import type {
  AnalysisStageStep,
  AntiLossFlowSnapshot,
  Candle,
  CommandCandleAnalysis,
  EmpiricalValidityStats,
  ForexDirection,
  ForexIntelligenceAnalysis,
  IndependentModuleVote,
  IndicatorSnapshot,
  LogicaDoPrecoSnapshot,
  MarketType,
  MhiSnapshot,
  MultiIndicatorSnapshot,
  PriceActionSnapshot,
  ScoreDirectionLabel,
  ScoreEvaluationStatus,
  ScoreFamilyContribution,
  StrengthWeaknessReversalSnapshot,
  TechnicalScoreEvaluation,
  TradeDirection,
} from '../../shared/types.ts';
import { analyzeThirdCandleLotConnection } from './ThirdCandleLotEngine.ts';
import { analyzeChartContextWickTrap } from './ChartContextWickTrapEngine.ts';
import { analyzeLotForceDefenseSpace } from './LotForceDefenseSpaceEngine.ts';

export const DEFAULT_MIN_EMPIRICAL_SAMPLE = 30;
const WILSON_Z_95 = 1.96;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function roundInt(value: number): number {
  return Math.round(clamp(value, 0, 100));
}

export function buildCalculatingScoreEvaluation(params: {
  market: MarketType;
  reason: string;
  closedCandleTime?: number | null;
  closedBarsCount?: number;
  requiredBarsCount?: number;
}): TechnicalScoreEvaluation {
  const { market, reason, closedCandleTime = null, closedBarsCount = 0, requiredBarsCount = 40 } = params;
  return {
    market,
    status: 'CALCULANDO',
    score: null,
    rawPositiveScore: null,
    direction: 'SEM_DIRECAO',
    entryAuthorized: false,
    stageLabel: `A calcular (${closedBarsCount}/${requiredBarsCount} velas fechadas)`,
    confirmedCount: 0,
    conflictingCount: 0,
    positiveReasons: [],
    negativeReasons: [reason],
    familyBreakdown: [],
    evolutionSteps: [
      {
        id: 'INICIO_DADOS',
        label: 'Recolha de velas fechadas',
        completed: false,
        partialScore: null,
        detail: reason,
      },
      {
        id: 'INDICADORES',
        label: 'Indicadores & Volatilidade',
        completed: false,
        partialScore: null,
        detail: 'A aguardar histórico mínimo.',
      },
      {
        id: 'TENDENCIA',
        label: 'Tendência & Regime',
        completed: false,
        partialScore: null,
        detail: 'A aguardar indicadores.',
      },
      {
        id: 'FORCA_ESTRUTURA',
        label: 'Força & Estrutura',
        completed: false,
        partialScore: null,
        detail: 'A aguardar leitura estrutural.',
      },
      {
        id: 'MODULOS_ESPECIALIZADOS',
        label: market === 'FOREX' ? 'SMC & Wyckoff' : 'A Lógica do Preço',
        completed: false,
        partialScore: null,
        detail: 'A aguardar módulos.',
      },
      {
        id: 'CONFLUENCIA_RISCO',
        label: 'Confluência & Filtros',
        completed: false,
        partialScore: null,
        detail: 'Pontuação indisponível até completar leitura inicial.',
      },
    ],
    updatedAt: Date.now(),
    closedCandleTime,
    invalidationReason: reason,
  };
}

export interface BinaryScoreInput {
  closedCandlesCount: number;
  requiredCandlesCount: number;
  dataFresh: boolean;
  freshIssueMessage: string | null;
  closedCandleTime: number | null;
  candidateDirection: TradeDirection | 'AGUARDAR';
  priceActionDirection: TradeDirection | 'AGUARDAR';
  indicators: IndicatorSnapshot;
  priceAction: PriceActionSnapshot;
  commandCandle: CommandCandleAnalysis;
  logicaDoPreco: LogicaDoPrecoSnapshot;
  mhi: MhiSnapshot;
  multiIndicators: MultiIndicatorSnapshot;
  strengthWeakness: StrengthWeaknessReversalSnapshot;
  antiLossFlow: AntiLossFlowSnapshot;
  moduleVotes: IndependentModuleVote[];
  extraBlockingReasons?: string[];
  candles?: Candle[];
}

export function computeBinaryTechnicalScore(input: BinaryScoreInput): TechnicalScoreEvaluation {
  const {
    closedCandlesCount,
    requiredCandlesCount,
    dataFresh,
    freshIssueMessage,
    closedCandleTime,
    candidateDirection,
    priceActionDirection,
    indicators,
    priceAction,
    commandCandle,
    logicaDoPreco,
    mhi,
    multiIndicators,
    strengthWeakness,
    antiLossFlow,
    moduleVotes,
    extraBlockingReasons = [],
  } = input;

  // Determine the evaluation axis strictly from real directional evidence:
  // If candidateDirection is CALL/PUT use it; otherwise evaluate whichever side has stronger module backing.
  let evalAxis: 'CALL' | 'PUT';
  if (candidateDirection === 'CALL' || candidateDirection === 'PUT') {
    evalAxis = candidateDirection;
  } else {
    let bullVotes = 0;
    let bearVotes = 0;
    if (multiIndicators.trend.vote === 'BULLISH') bullVotes += 1.2;
    else if (multiIndicators.trend.vote === 'BEARISH') bearVotes += 1.2;
    if (multiIndicators.impulse.vote === 'BULLISH') bullVotes += 0.8;
    else if (multiIndicators.impulse.vote === 'BEARISH') bearVotes += 0.8;
    if (strengthWeakness.decision === 'CALL') bullVotes += 1.1;
    else if (strengthWeakness.decision === 'PUT') bearVotes += 1.1;
    if (priceActionDirection === 'CALL') bullVotes += 1.0;
    else if (priceActionDirection === 'PUT') bearVotes += 1.0;
    if (commandCandle.decision === 'CALL') bullVotes += 0.9;
    else if (commandCandle.decision === 'PUT') bearVotes += 0.9;
    if (logicaDoPreco.firstRecord.decision === 'CALL') bullVotes += 0.9;
    else if (logicaDoPreco.firstRecord.decision === 'PUT') bearVotes += 0.9;
    if (logicaDoPreco.doublePositionDetail.decision === 'CALL') bullVotes += 0.8;
    else if (logicaDoPreco.doublePositionDetail.decision === 'PUT') bearVotes += 0.8;
    if (mhi.valid && mhi.direction === 'CALL') bullVotes += 0.7;
    else if (mhi.valid && mhi.direction === 'PUT') bearVotes += 0.7;
    if (indicators.ema9 > indicators.ema21) bullVotes += 0.3;
    else if (indicators.ema9 < indicators.ema21) bearVotes += 0.3;
    evalAxis = bullVotes >= bearVotes ? 'CALL' : 'PUT';
  }
  const oppositeAxis: 'CALL' | 'PUT' = evalAxis === 'CALL' ? 'PUT' : 'CALL';
  const expectedVote = evalAxis === 'CALL' ? 'BULLISH' : 'BEARISH';
  const oppositeVote = evalAxis === 'CALL' ? 'BEARISH' : 'BULLISH';

  const familyBreakdown: ScoreFamilyContribution[] = [];
  const positiveReasons: string[] = [];
  const negativeReasons: string[] = [];

  // 1. MOMENTO (max 9) — RSI(14) + Stochastic(%K/%D) merged into ONE non-overlapping family
  {
    const rsi = indicators.rsi14;
    const stochK = multiIndicators.momentum.stochK;
    const stochD = multiIndicators.momentum.stochD;
    const momVote = multiIndicators.momentum.vote;
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    let directionVote: ScoreFamilyContribution['directionVote'] =
      momVote === 'BULLISH' ? 'CALL' : momVote === 'BEARISH' ? 'PUT' : 'NEUTRAL';
    let reason = `RSI ${rsi.toFixed(1)} · Stoch %K ${stochK.toFixed(0)}/%D ${stochD.toFixed(0)}`;

    if (momVote === expectedVote) {
      // Continuous grading within [5, 9] so subtle indicator shifts alter score cleanly
      const rsiMargin =
        evalAxis === 'CALL'
          ? clamp((rsi - 45) / 25, 0, 1)
          : clamp((55 - rsi) / 25, 0, 1);
      const stochMargin =
        evalAxis === 'CALL'
          ? clamp((stochK - stochD + 15) / 35, 0, 1)
          : clamp((stochD - stochK + 15) / 35, 0, 1);
      rawPoints = Math.round(5 + ((rsiMargin + stochMargin) / 2) * 4);
      deltaPoints = rawPoints;
      status = 'CONFIRMED';
      positiveReasons.push(`+${rawPoints} Momento alinhado (${reason})`);
    } else if (momVote === oppositeVote) {
      rawPoints = 0;
      deltaPoints = -10;
      status = 'CONFLICT';
      reason = `Momento aponta ${oppositeAxis} (${reason})`;
      negativeReasons.push(`-10 Conflito em Momento (${reason})`);
    } else {
      // Mild bias when neutral (never exceeds 4 pts so correlated RSI/Stoch cannot masquerade as full confirmation)
      const lean =
        evalAxis === 'CALL'
          ? rsi > 51 && stochK > stochD
            ? 3
            : rsi > 49 || stochK > stochD
              ? 2
              : 0
          : rsi < 49 && stochK < stochD
            ? 3
            : rsi < 51 || stochK < stochD
              ? 2
              : 0;
      rawPoints = lean;
      deltaPoints = lean;
      status = lean > 0 ? 'PARTIAL' : 'NEUTRAL';
      if (lean > 0) positiveReasons.push(`+${lean} Momento parcial (${reason})`);
    }
    familyBreakdown.push({
      familyId: 'MOMENTO',
      familyName: 'Momento (RSI & Estocástico)',
      group: 'BINARY_INDICADORES',
      directionVote,
      rawPoints,
      weightMax: 9,
      deltaPoints,
      status,
      reason,
    });
  }

  // 2. VOLATILIDADE (max 6, -10 penalty if BAIXA or EXTREMA)
  {
    const vol = indicators.volatilityState;
    const acceptable = multiIndicators.volatility.acceptable;
    const ratio = multiIndicators.volatility.atrRatio || 1;
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    let reason = `Volatilidade ${vol} (ATR ${ratio.toFixed(2)}x)`;

    if (vol === 'IDEAL' && acceptable) {
      const stability = 1 - Math.min(1, Math.abs(ratio - 1.15) / 1.2);
      rawPoints = Math.round(4 + stability * 2);
      deltaPoints = rawPoints;
      status = 'CONFIRMED';
      positiveReasons.push(`+${rawPoints} ${reason}`);
    } else {
      rawPoints = 0;
      deltaPoints = -10;
      status = 'PENALTY';
      reason = `Volatilidade desfavorável (${vol}, ATR ${ratio.toFixed(2)}x)`;
      negativeReasons.push(`-10 ${reason}`);
    }
    familyBreakdown.push({
      familyId: 'VOLATILIDADE',
      familyName: 'Volatilidade (ATR & Bollinger)',
      group: 'BINARY_INDICADORES',
      directionVote: 'NEUTRAL',
      rawPoints,
      weightMax: 6,
      deltaPoints,
      status,
      reason,
    });
  }
  const scoreAfterIndicators = familyBreakdown.reduce((acc, f) => acc + f.rawPoints, 0);

  // 3. TENDÊNCIA (max 10)
  {
    const trendVote = multiIndicators.trend.vote;
    const atr = Math.max(indicators.atr14, 1e-8);
    const emaSepAtr = Math.abs(indicators.ema9 - indicators.ema21) / atr;
    const slopeAligned =
      (evalAxis === 'CALL' && indicators.ema9 > indicators.ema21) ||
      (evalAxis === 'PUT' && indicators.ema9 < indicators.ema21);
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] =
      trendVote === 'BULLISH' ? 'CALL' : trendVote === 'BEARISH' ? 'PUT' : 'NEUTRAL';
    let reason = `Regime ${multiIndicators.regime} · EMAs ${indicators.trend}`;

    if (trendVote === expectedVote) {
      rawPoints = Math.round(6 + clamp(emaSepAtr * 2.5, 0, 4));
      deltaPoints = rawPoints;
      status = 'CONFIRMED';
      positiveReasons.push(`+${rawPoints} Tendência alinhada (${reason})`);
    } else if (trendVote === oppositeVote) {
      rawPoints = 0;
      deltaPoints = -13;
      status = 'CONFLICT';
      reason = `Tendência contrária aponta ${oppositeAxis}`;
      negativeReasons.push(`-13 ${reason}`);
    } else if (slopeAligned) {
      rawPoints = Math.round(2 + clamp(emaSepAtr * 2, 0, 2));
      deltaPoints = rawPoints;
      status = 'PARTIAL';
      positiveReasons.push(`+${rawPoints} Inclinação EMA favorável`);
    }
    familyBreakdown.push({
      familyId: 'TENDENCIA',
      familyName: 'Tendência (EMAs & Regime)',
      group: 'BINARY_INDICADORES',
      directionVote,
      rawPoints,
      weightMax: 10,
      deltaPoints,
      status,
      reason,
    });
  }
  const scoreAfterTrend = familyBreakdown.reduce((acc, f) => acc + f.rawPoints, 0);

  // 4. FORÇA (max 10) — ADX(14) + Força da Vela Fechada
  {
    const adx = multiIndicators.strength.adx14;
    const cs = strengthWeakness.candleStrength;
    const expectedForce = evalAxis === 'CALL' ? 'FORÇA COMPRADORA' : 'FORÇA VENDEDORA';
    const oppositeForce = evalAxis === 'CALL' ? 'FORÇA VENDEDORA' : 'FORÇA COMPRADORA';
    const adxPts = clamp(adx / 32, 0, 1) * 4;
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] =
      cs.classification === 'FORÇA COMPRADORA'
        ? 'CALL'
        : cs.classification === 'FORÇA VENDEDORA'
          ? 'PUT'
          : 'NEUTRAL';
    let reason = `ADX ${adx.toFixed(1)} · ${cs.classification}`;

    if (cs.classification === expectedForce) {
      rawPoints = Math.round(4 + adxPts + clamp((cs.bodyRatio * 100) / 45, 0, 2));
      rawPoints = clamp(rawPoints, 4, 10);
      deltaPoints = rawPoints;
      status = 'CONFIRMED';
      positiveReasons.push(`+${rawPoints} Força direcional (${reason})`);
    } else if (cs.classification === oppositeForce) {
      rawPoints = 0;
      deltaPoints = -12;
      status = 'CONFLICT';
      reason = `Pressão contrária: ${cs.classification}`;
      negativeReasons.push(`-12 ${reason}`);
    } else {
      rawPoints = Math.round(clamp(adxPts * 0.75, 0, 3));
      deltaPoints = rawPoints;
      status = rawPoints > 0 ? 'PARTIAL' : 'NEUTRAL';
      if (rawPoints > 0) positiveReasons.push(`+${rawPoints} Força moderada (ADX ${adx.toFixed(1)})`);
    }
    familyBreakdown.push({
      familyId: 'FORCA',
      familyName: 'Força do Movimento (ADX & Vela)',
      group: 'BINARY_INDICADORES',
      directionVote,
      rawPoints,
      weightMax: 10,
      deltaPoints,
      status,
      reason,
    });
  }

  // 5. ESTRUTURA DO PREÇO (max 11) — S&R, Lotes, Defesas, Rompimentos, Reversão Estrutural
  {
    const swr = strengthWeakness;
    const expectedStruct = evalAxis === 'CALL' ? 'TENDÊNCIA DE ALTA' : 'TENDÊNCIA DE BAIXA';
    const oppositeStruct = evalAxis === 'CALL' ? 'TENDÊNCIA DE BAIXA' : 'TENDÊNCIA DE ALTA';
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] =
      swr.decision === 'CALL' || swr.decision === 'PUT' ? swr.decision : 'NEUTRAL';
    let reason = `${swr.structure} · ${swr.breakoutClass}`;

    if (swr.falseBreakoutDetected) {
      rawPoints = 0;
      deltaPoints = -15;
      status = 'CONFLICT';
      reason = swr.falseBreakoutReason || 'Falso rompimento detetado na estrutura';
      negativeReasons.push(`-15 ${reason}`);
    } else if (swr.decision === oppositeAxis) {
      rawPoints = 0;
      deltaPoints = -14;
      status = 'CONFLICT';
      reason = `Estrutura aponta ${oppositeAxis} (${swr.structure})`;
      negativeReasons.push(`-14 ${reason}`);
    } else {
      if (swr.structure === expectedStruct) rawPoints += 4;
      else if (swr.structure === 'CONSOLIDAÇÃO' && swr.decision === evalAxis) rawPoints += 2;
      if (swr.breakoutClass === 'ROMPIMENTO CONFIRMADO' && swr.decision === evalAxis) rawPoints += 4;
      else if (swr.movementClass === 'CONTINUAÇÃO' && swr.decision === evalAxis) rawPoints += 3;
      else if (swr.movementClass === 'REVERSÃO' && swr.approved && swr.decision === evalAxis) rawPoints += 3;
      rawPoints += Math.round(clamp(swr.qualityScore / 100, 0, 1) * 3);
      if (swr.structure === oppositeStruct && swr.movementClass === 'CORREÇÃO') {
        rawPoints = Math.max(0, rawPoints - 3);
        deltaPoints = -10;
        status = 'CONFLICT';
        reason = 'Movimento contra estrutura dominante (correção)';
        negativeReasons.push(`-10 ${reason}`);
      } else {
        rawPoints = clamp(rawPoints, 0, 11);
        deltaPoints = rawPoints;
        status = rawPoints >= 6 ? 'CONFIRMED' : rawPoints > 0 ? 'PARTIAL' : 'NEUTRAL';
        if (rawPoints > 0) positiveReasons.push(`+${rawPoints} Estrutura do preço (${reason})`);
      }
    }
    familyBreakdown.push({
      familyId: 'ESTRUTURA_PRECO',
      familyName: 'Estrutura do Preço (S&R / Rompimentos)',
      group: 'BINARY_PRECO',
      directionVote,
      rawPoints,
      weightMax: 11,
      deltaPoints,
      status,
      reason,
    });
  }
  const scoreAfterStrengthStructure = familyBreakdown.reduce((acc, f) => acc + f.rawPoints, 0);

  // 6. PRICE ACTION (max 10)
  {
    const checksPassed = priceAction.decisionChecks.filter((c) => c.passed).length;
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] =
      priceActionDirection === 'CALL' || priceActionDirection === 'PUT' ? priceActionDirection : 'NEUTRAL';
    let reason = `${checksPassed}/10 critérios · ${priceAction.candleReading.name}`;

    if (priceActionDirection === evalAxis) {
      rawPoints = clamp(Math.round(5 + (checksPassed / 10) * 5), 5, 10);
      deltaPoints = rawPoints;
      status = 'CONFIRMED';
      positiveReasons.push(`+${rawPoints} Price Action (${reason})`);
    } else if (priceActionDirection === oppositeAxis) {
      rawPoints = 0;
      deltaPoints = -14;
      status = 'CONFLICT';
      reason = `Price Action aponta ${oppositeAxis}`;
      negativeReasons.push(`-14 ${reason}`);
    } else {
      rawPoints = Math.round((checksPassed / 10) * 4);
      deltaPoints = rawPoints;
      status = rawPoints > 0 ? 'PARTIAL' : 'NEUTRAL';
      if (rawPoints > 0) positiveReasons.push(`+${rawPoints} Price Action parcial (${checksPassed}/10)`);
    }
    familyBreakdown.push({
      familyId: 'PRICE_ACTION',
      familyName: 'Price Action',
      group: 'BINARY_PRECO',
      directionVote,
      rawPoints,
      weightMax: 10,
      deltaPoints,
      status,
      reason,
    });
  }

  // 7. VELA DE COMANDO (max 8)
  {
    const cmdDir = commandCandle.decision;
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] =
      cmdDir === 'CALL' || cmdDir === 'PUT' ? cmdDir : 'NEUTRAL';
    let reason = commandCandle.commandCandleDetected
      ? `${commandCandle.operationModelLabel} (${commandCandle.metrics.bodyPercent}%)`
      : 'Sem comando dominante';

    if (cmdDir === evalAxis) {
      rawPoints = clamp(Math.round(5 + clamp(commandCandle.metrics.bodyPercent / 35, 0, 3)), 5, 8);
      deltaPoints = rawPoints;
      status = 'CONFIRMED';
      positiveReasons.push(`+${rawPoints} Vela de Comando (${reason})`);
    } else if (cmdDir === oppositeAxis) {
      rawPoints = 0;
      deltaPoints = -12;
      status = 'CONFLICT';
      reason = `Vela de Comando contrária (${oppositeAxis})`;
      negativeReasons.push(`-12 ${reason}`);
    } else if (commandCandle.commandCandleDetected) {
      rawPoints = 2;
      deltaPoints = 2;
      status = 'PARTIAL';
    }
    familyBreakdown.push({
      familyId: 'VELA_DE_COMANDO',
      familyName: 'Vela de Comando',
      group: 'BINARY_PRECO',
      directionVote,
      rawPoints,
      weightMax: 8,
      deltaPoints,
      status,
      reason,
    });
  }

  // 8. PRIMEIRO REGISTO (max 8)
  {
    const fr = logicaDoPreco.firstRecord;
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] =
      fr.decision === 'CALL' || fr.decision === 'PUT' ? fr.decision : 'NEUTRAL';
    let reason = fr.statusLabel;

    if (fr.decision === evalAxis) {
      rawPoints = 8;
      deltaPoints = 8;
      status = 'CONFIRMED';
      positiveReasons.push(`+8 Primeiro Registo (${fr.decisionLabel})`);
    } else if (fr.decision === oppositeAxis) {
      rawPoints = 0;
      deltaPoints = -12;
      status = 'CONFLICT';
      reason = `Primeiro Registo aponta ${oppositeAxis}`;
      negativeReasons.push(`-12 ${reason}`);
    } else if (fr.identified) {
      rawPoints = 3;
      deltaPoints = 3;
      status = 'PARTIAL';
      positiveReasons.push(`+3 Primeiro Registo identificado`);
    }
    familyBreakdown.push({
      familyId: 'PRIMEIRO_REGISTO',
      familyName: 'Primeiro Registo',
      group: 'BINARY_PRECO',
      directionVote,
      rawPoints,
      weightMax: 8,
      deltaPoints,
      status,
      reason,
    });
  }

  // 9. DUPLA POSIÇÃO (max 8)
  {
    const dp = logicaDoPreco.doublePositionDetail;
    const blockedByTrend = strengthWeakness.doublePositionContext.isReversalBlockedByTrend;
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] =
      dp.decision === 'CALL' || dp.decision === 'PUT' ? dp.decision : 'NEUTRAL';
    let reason = dp.identified ? `${dp.type} · ${dp.nextCandleReading}` : 'Sem Dupla Posição ativa';

    if (blockedByTrend) {
      rawPoints = 0;
      deltaPoints = -10;
      status = 'PENALTY';
      reason = strengthWeakness.doublePositionContext.contextualNote;
      negativeReasons.push('-10 Dupla Posição bloqueada por tendência dominante');
    } else if (dp.decision === evalAxis) {
      rawPoints = 8;
      deltaPoints = 8;
      status = 'CONFIRMED';
      positiveReasons.push(`+8 Dupla Posição (${dp.type})`);
    } else if (dp.decision === oppositeAxis) {
      rawPoints = 0;
      deltaPoints = -12;
      status = 'CONFLICT';
      reason = `Dupla Posição aponta ${oppositeAxis}`;
      negativeReasons.push(`-12 ${reason}`);
    } else if (dp.identified) {
      rawPoints = 2;
      deltaPoints = 2;
      status = 'PARTIAL';
    }
    familyBreakdown.push({
      familyId: 'DUPLA_POSICAO',
      familyName: 'Dupla Posição',
      group: 'BINARY_PRECO',
      directionVote,
      rawPoints,
      weightMax: 8,
      deltaPoints,
      status,
      reason,
    });
  }

  // 10. FINAL DE TAXA (max 7)
  {
    const ft = logicaDoPreco.finalRateCandle;
    const ftDir: 'CALL' | 'PUT' | 'NEUTRAL' = !ft.detected
      ? 'NEUTRAL'
      : ft.side === 'COMPRA'
        ? 'CALL'
        : ft.side === 'VENDA'
          ? 'PUT'
          : 'NEUTRAL';
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    let reason = ft.detected ? ft.note || `Final de Taxa ${ft.side}` : 'Sem Final de Taxa';

    if (ft.detected && ft.blockedOppositePressureOrDefense) {
      rawPoints = 0;
      deltaPoints = -10;
      status = 'PENALTY';
      reason = 'Final de Taxa bloqueado por defesa oposta';
      negativeReasons.push(`-10 ${reason}`);
    } else if (ftDir === evalAxis) {
      rawPoints = 7;
      deltaPoints = 7;
      status = 'CONFIRMED';
      positiveReasons.push(`+7 Final de Taxa (${ft.side})`);
    } else if (ftDir === oppositeAxis) {
      rawPoints = 0;
      deltaPoints = -10;
      status = 'CONFLICT';
      reason = `Final de Taxa aponta ${oppositeAxis}`;
      negativeReasons.push(`-10 ${reason}`);
    }
    familyBreakdown.push({
      familyId: 'FINAL_DE_TAXA',
      familyName: 'Final de Taxa',
      group: 'BINARY_PRECO',
      directionVote: ftDir,
      rawPoints,
      weightMax: 7,
      deltaPoints,
      status,
      reason,
    });
  }

  // 11. MHI (max 7)
  {
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] =
      mhi.valid && (mhi.direction === 'CALL' || mhi.direction === 'PUT') ? mhi.direction : 'NEUTRAL';
    let reason = mhi.valid ? `${mhi.sequenceLabel} · ${mhi.direction}` : mhi.cycleLabel;

    if (mhi.valid && mhi.direction === evalAxis) {
      rawPoints = 7;
      deltaPoints = 7;
      status = 'CONFIRMED';
      positiveReasons.push(`+7 MHI (${mhi.sequenceTag})`);
    } else if (mhi.valid && mhi.direction === oppositeAxis) {
      rawPoints = 0;
      deltaPoints = -10;
      status = 'CONFLICT';
      reason = `MHI válido aponta ${oppositeAxis}`;
      negativeReasons.push(`-10 ${reason}`);
    } else if (mhi.entryWindowOpen && mhi.direction === evalAxis) {
      rawPoints = 2;
      deltaPoints = 2;
      status = 'PARTIAL';
    }
    familyBreakdown.push({
      familyId: 'MHI',
      familyName: 'MHI (Método da Hora de Início)',
      group: 'BINARY_PRECO',
      directionVote,
      rawPoints,
      weightMax: 7,
      deltaPoints,
      status,
      reason,
    });
  }

  // 12. ANTI LOSS FLOW (max 7 positive; heavy penalty on manipulation)
  {
    const expectedFlow = evalAxis === 'CALL' ? 'COMPRADOR' : 'VENDEDOR';
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] =
      antiLossFlow.decision === 'CALL' || antiLossFlow.decision === 'PUT'
        ? antiLossFlow.decision
        : 'NEUTRAL';
    let reason = antiLossFlow.reason;

    if (antiLossFlow.manipulationDetected) {
      rawPoints = 0;
      deltaPoints = -45;
      status = 'PENALTY';
      reason = antiLossFlow.manipulationReason || 'Manipulação detetada pelo Anti Loss Flow';
      negativeReasons.push(`-45 ${reason}`);
    } else if (antiLossFlow.approved && antiLossFlow.flow === expectedFlow) {
      rawPoints = 7;
      deltaPoints = 7;
      status = 'CONFIRMED';
      positiveReasons.push(`+7 Anti Loss Flow (${antiLossFlow.flow})`);
    } else if (antiLossFlow.approved) {
      rawPoints = 4;
      deltaPoints = 4;
      status = 'PARTIAL';
      positiveReasons.push('+4 Anti Loss Flow aprovado');
    } else if (antiLossFlow.flow === (evalAxis === 'CALL' ? 'VENDEDOR' : 'COMPRADOR')) {
      rawPoints = 0;
      deltaPoints = -12;
      status = 'CONFLICT';
      reason = `Fluxo institucional contrário (${antiLossFlow.flow})`;
      negativeReasons.push(`-12 ${reason}`);
    }
    familyBreakdown.push({
      familyId: 'ANTI_LOSS_FLOW',
      familyName: 'Anti Loss Flow',
      group: 'BINARY_PRECO',
      directionVote,
      rawPoints,
      weightMax: 7,
      deltaPoints,
      status,
      reason,
    });
  }

  // 13. CONTINUAÇÃO 3ª VELA & CONEXÃO DE LOTES (max 10 positive)
  {
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] = evalAxis;
    let reason = 'Módulo 3ª Vela & Lotes sem sinal ativo';

    if (input.candles && input.candles.length >= 4) {
      const thirdRes = analyzeThirdCandleLotConnection(input.candles, indicators.atr14 || 0.001, closedCandleTime ?? undefined);
      if (thirdRes.authorized && thirdRes.scoreContribution > 0) {
        rawPoints = thirdRes.scoreContribution;
        deltaPoints = thirdRes.scoreContribution;
        status = 'CONFIRMED';
        reason = thirdRes.reason;
        positiveReasons.push(`+${thirdRes.scoreContribution} Continuação 3ª Vela & Lotes (${thirdRes.lotZoneDescription})`);
      } else if (thirdRes.state === 'OPORTUNIDADE REJEITADA') {
        rawPoints = 0;
        deltaPoints = -10;
        status = 'CONFLICT';
        reason = thirdRes.reason;
        negativeReasons.push(`-10 3ª Vela rejeitada: ${thirdRes.reason}`);
      } else {
        reason = thirdRes.reason;
      }
    }

    familyBreakdown.push({
      familyId: 'THIRD_CANDLE_LOT',
      familyName: 'Continuação 3ª Vela & Lotes',
      group: 'BINARY_PRECO',
      directionVote,
      rawPoints,
      weightMax: 10,
      deltaPoints,
      status,
      reason,
    });
  }

  // 14. CONTEXTO GERAL & TRAVAMENTO DE PAVIO (max 10 positive)
  {
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] = evalAxis;
    let reason = 'Contexto geral / travamento de pavio neutro';

    if (input.candles && input.candles.length >= 15) {
      const ctxRes = analyzeChartContextWickTrap({
        candles: input.candles,
        atr: indicators.atr14 || 0.001,
        serverTimestampSec: closedCandleTime ?? undefined,
      });

      if (ctxRes.decision === evalAxis && ctxRes.authorized) {
        rawPoints = ctxRes.scoreContribution;
        deltaPoints = ctxRes.scoreContribution;
        status = 'CONFIRMED';
        reason = ctxRes.reason;
        positiveReasons.push(`+${ctxRes.scoreContribution} Contexto & Travamento (${ctxRes.state})`);
      } else if (
        (evalAxis === 'CALL' && ctxRes.decision === 'PUT') ||
        (evalAxis === 'PUT' && ctxRes.decision === 'CALL')
      ) {
        rawPoints = 0;
        deltaPoints = -12;
        status = 'CONFLICT';
        reason = `Contexto contrário (${ctxRes.decision} · ${ctxRes.state})`;
        negativeReasons.push(`-12 Conflito: ${reason}`);
      } else if (ctxRes.state === 'MERCADO INDEFINIDO') {
        rawPoints = 0;
        deltaPoints = -5;
        status = 'PARTIAL';
        reason = ctxRes.reason;
        negativeReasons.push('-5 Mercado indefinido / consolidação');
      } else {
        reason = ctxRes.reason;
      }
    }

    familyBreakdown.push({
      familyId: 'CHART_CONTEXT_WICK_TRAP',
      familyName: 'Contexto Geral & Travamento',
      group: 'BINARY_PRECO',
      directionVote,
      rawPoints,
      weightMax: 10,
      deltaPoints,
      status,
      reason,
    });
  }

  // 15. CONEXÃO DE LOTES, VELAS DE FORÇA, DEFESAS & ESPAÇO LIVRE (max 10 positive)
  {
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] = evalAxis;
    let reason = 'Análise de lotes, defesas e espaço livre neutra';

    if (input.candles && input.candles.length >= 15) {
      const lotRes = analyzeLotForceDefenseSpace({
        candles: input.candles,
        atr: indicators.atr14 || 0.001,
        serverTimestampSec: closedCandleTime ?? undefined,
      });

      if (lotRes.decision === evalAxis && lotRes.authorized) {
        rawPoints = Math.min(10, Math.max(0, lotRes.scoreContribution));
        deltaPoints = rawPoints;
        status = 'CONFIRMED';
        reason = lotRes.reason;
        positiveReasons.push(`+${rawPoints} Lotes & Espaço Livre (${lotRes.freeSpace})`);
      } else if (
        (evalAxis === 'CALL' && lotRes.decision === 'PUT') ||
        (evalAxis === 'PUT' && lotRes.decision === 'CALL')
      ) {
        rawPoints = 0;
        deltaPoints = -10;
        status = 'CONFLICT';
        reason = `Lotes & Espaço Livre aponta ${lotRes.decision}`;
        negativeReasons.push(`-10 Conflito: ${reason}`);
      } else if (lotRes.scoreContribution < 0) {
        rawPoints = 0;
        deltaPoints = lotRes.scoreContribution;
        status = 'PENALTY';
        reason = lotRes.reason;
        negativeReasons.push(`${lotRes.scoreContribution} ${lotRes.reason}`);
      } else {
        reason = lotRes.reason;
      }
    }

    familyBreakdown.push({
      familyId: 'LOT_FORCE_DEFENSE_SPACE',
      familyName: 'Lotes, Defesas & Espaço Livre',
      group: 'BINARY_PRECO',
      directionVote,
      rawPoints,
      weightMax: 10,
      deltaPoints,
      status,
      reason,
    });
  }

  const rawPositiveScore = clamp(
    familyBreakdown.reduce((acc, f) => acc + Math.max(0, f.rawPoints), 0),
    0,
    100,
  );
  const scoreAfterModules = roundInt(rawPositiveScore);

  // Deductions: conflicts, volatility penalty, manipulation penalty, fakeout, stale data
  const familyPenalties = familyBreakdown.reduce(
    (acc, f) => acc + (f.deltaPoints < 0 ? f.deltaPoints : 0),
    0,
  );
  let netScore = rawPositiveScore + familyPenalties;

  const hasFalseBreakout = Boolean(
    priceAction.fakeoutDetected || strengthWeakness.falseBreakoutDetected,
  );
  if (hasFalseBreakout && !antiLossFlow.manipulationDetected) {
    netScore -= 35;
    negativeReasons.push('-35 Falso rompimento / armadilha detetada');
  }

  if (!dataFresh) {
    netScore -= 45;
    negativeReasons.push(`-45 ${freshIssueMessage || 'Dados de mercado desatualizados'}`);
  }

  for (const extra of extraBlockingReasons) {
    if (extra) negativeReasons.push(extra);
  }

  const confirmedCount = familyBreakdown.filter(
    (f) => f.status === 'CONFIRMED',
  ).length;
  const conflictingCount = familyBreakdown.filter(
    (f) => f.status === 'CONFLICT',
  ).length;

  // Consensus bonus ONLY when broad genuine confluence with zero conflicts & clean flow
  if (
    confirmedCount >= 6 &&
    conflictingCount === 0 &&
    !antiLossFlow.manipulationDetected &&
    !hasFalseBreakout &&
    dataFresh
  ) {
    netScore += 4;
    positiveReasons.push(`+4 Bónus de alinhamento pleno (${confirmedCount} famílias)`);
  }

  // Mandatory consensus filter: if overall modules decided AGUARDAR (HOLD), entry is blocked
  // and if score still happened to exceed 85 without full consensus, deduct for missing consensus cleanly.
  if (candidateDirection === 'AGUARDAR' && netScore > 85) {
    const excessPenalty = Math.max(12, Math.ceil(netScore - 84));
    netScore -= excessPenalty;
    negativeReasons.push(
      `-${excessPenalty} Consenso obrigatório entre módulos ainda incompleto (entrada retida)`,
    );
  }

  const finalScore = roundInt(netScore);
  const status: ScoreEvaluationStatus = !dataFresh
    ? 'DADOS_DESATUALIZADOS'
    : 'VALIDO';

  const hasCriticalBlock =
    status !== 'VALIDO' ||
    antiLossFlow.manipulationDetected ||
    hasFalseBreakout ||
    conflictingCount > 0 ||
    candidateDirection === 'AGUARDAR' ||
    finalScore <= 85;

  const entryAuthorized =
    !hasCriticalBlock &&
    (candidateDirection === 'CALL' || candidateDirection === 'PUT') &&
    finalScore > 85;

  const direction: ScoreDirectionLabel = entryAuthorized || candidateDirection === 'CALL' || candidateDirection === 'PUT'
    ? (candidateDirection as 'CALL' | 'PUT')
    : 'SEM_DIRECAO';

  const evolutionSteps: AnalysisStageStep[] = [
    {
      id: 'INICIO_DADOS',
      label: 'Velas fechadas',
      completed: true,
      partialScore: 0,
      detail: dataFresh
        ? `${closedCandlesCount} velas reais atualizadas`
        : freshIssueMessage || 'Dados desatualizados',
    },
    {
      id: 'INDICADORES',
      label: 'Indicadores & Volatilidade',
      completed: true,
      partialScore: roundInt(scoreAfterIndicators),
      detail: `Momento + Volatilidade: ${scoreAfterIndicators} pts base`,
    },
    {
      id: 'TENDENCIA',
      label: 'Tendência',
      completed: true,
      partialScore: roundInt(scoreAfterTrend),
      detail: `${multiIndicators.regime} (${scoreAfterTrend} pts acumulados)`,
    },
    {
      id: 'FORCA_ESTRUTURA',
      label: 'Força & Estrutura',
      completed: true,
      partialScore: roundInt(scoreAfterStrengthStructure),
      detail: `${strengthWeakness.candleStrength.classification} · ${strengthWeakness.breakoutClass}`,
    },
    {
      id: 'MODULOS_ESPECIALIZADOS',
      label: 'A Lógica do Preço',
      completed: true,
      partialScore: scoreAfterModules,
      detail: `${confirmedCount} famílias confirmadas (${scoreAfterModules} pts brutos)`,
    },
    {
      id: 'CONFLUENCIA_RISCO',
      label: 'Confluência & Filtros',
      completed: true,
      partialScore: finalScore,
      detail:
        status === 'DADOS_DESATUALIZADOS'
          ? 'Invalidada por dados desatualizados'
          : entryAuthorized
            ? `Sinal ${direction} autorizado (${finalScore}/100 > 85)`
            : `Pontuação ${finalScore}/100 (${conflictingCount} conflitos · exige > 85)`,
    },
  ];

  // Reorder moduleVotes check info if any mandatory module held without family conflict
  const mandatoryHoldCount = moduleVotes.filter((v) => v.mandatory && v.vote === 'HOLD').length;
  if (mandatoryHoldCount > 0 && candidateDirection === 'AGUARDAR') {
    const holdReason = moduleVotes.find((v) => v.mandatory && v.vote === 'HOLD');
    if (holdReason) {
      negativeReasons.push(`Filtro obrigatório [${holdReason.moduleName}]: ${holdReason.reason}`);
    }
  }

  return {
    market: 'BINARY',
    status,
    score: finalScore,
    rawPositiveScore: Math.round(rawPositiveScore),
    direction: candidateDirection === 'AGUARDAR' ? 'SEM_DIRECAO' : candidateDirection,
    entryAuthorized,
    stageLabel:
      status === 'DADOS_DESATUALIZADOS'
        ? 'Dados desatualizados'
        : entryAuthorized
          ? `Confluência ${direction} aprovada`
          : `Análise concluída (${confirmedCount} conf. · ${conflictingCount} confl.)`,
    confirmedCount,
    conflictingCount,
    positiveReasons,
    negativeReasons,
    familyBreakdown,
    evolutionSteps,
    updatedAt: Date.now(),
    closedCandleTime,
    invalidationReason: !dataFresh ? freshIssueMessage || 'Dados desatualizados' : null,
  };
}

export interface ForexScoreInput {
  closedCandlesCount: number;
  requiredCandlesCount: number;
  dataFresh: boolean;
  freshIssueMessage: string | null;
  closedCandleTime: number | null;
  candidateDirection: ForexDirection | 'AGUARDAR';
  trend: ForexIntelligenceAnalysis['trend'];
  ema9: number;
  ema21: number;
  ema50: number;
  rsi14: number;
  atr14: number;
  currentPrice: number;
  volatilityState: ForexIntelligenceAnalysis['volatilityState'];
  bullCloseConfirm: boolean;
  bearCloseConfirm: boolean;
  smc: {
    structure: ForexIntelligenceAnalysis['structure'];
    bosDirection: ForexIntelligenceAnalysis['bosDirection'];
    chochDirection: ForexIntelligenceAnalysis['chochDirection'];
    liquiditySweep: ForexIntelligenceAnalysis['liquiditySweep'];
    premiumDiscountZone: ForexIntelligenceAnalysis['premiumDiscountZone'];
    rangePositionPercent: number;
    nearBullOB: boolean;
    nearBearOB: boolean;
    nearBullFVG: boolean;
    nearBearFVG: boolean;
    whipsawStructure: boolean;
  };
  wyckoff: {
    phase: ForexIntelligenceAnalysis['wyckoffPhase'];
    phaseLabel: string;
    event: ForexIntelligenceAnalysis['wyckoffEvent'];
    eventLabel: string;
    bias: 'ALTA' | 'BAIXA' | 'NEUTRO';
  };
  strengthWeakness: StrengthWeaknessReversalSnapshot;
  blockingReasons: string[];
}

export function computeForexTechnicalScore(input: ForexScoreInput): TechnicalScoreEvaluation {
  const {
    closedCandlesCount,
    dataFresh,
    freshIssueMessage,
    closedCandleTime,
    candidateDirection,
    trend,
    ema9,
    ema21,
    rsi14,
    atr14,
    volatilityState,
    bullCloseConfirm,
    bearCloseConfirm,
    smc,
    wyckoff,
    strengthWeakness,
    blockingReasons,
  } = input;

  // Evaluate axis: use candidateDirection if BUY/SELL, else dominant Forex institutional bias
  let evalAxis: 'BUY' | 'SELL';
  if (candidateDirection === 'BUY' || candidateDirection === 'SELL') {
    evalAxis = candidateDirection;
  } else {
    let bull = 0;
    let bear = 0;
    if (trend === 'ALTA') bull += 1.2;
    else if (trend === 'BAIXA') bear += 1.2;
    if (smc.structure === 'HH/HL') bull += 1;
    else if (smc.structure === 'LH/LL') bear += 1;
    if (smc.bosDirection === 'ALTA' || smc.chochDirection === 'ALTA') bull += 1.1;
    else if (smc.bosDirection === 'BAIXA' || smc.chochDirection === 'BAIXA') bear += 1.1;
    if (smc.liquiditySweep === 'SSL_SWEEP') bull += 1;
    else if (smc.liquiditySweep === 'BSL_SWEEP') bear += 1;
    if (smc.nearBullOB || smc.nearBullFVG) bull += 0.9;
    if (smc.nearBearOB || smc.nearBearFVG) bear += 0.9;
    if (wyckoff.bias === 'ALTA') bull += 1;
    else if (wyckoff.bias === 'BAIXA') bear += 1;
    if (strengthWeakness.decision === 'CALL') bull += 0.9;
    else if (strengthWeakness.decision === 'PUT') bear += 0.9;
    evalAxis = bull >= bear ? 'BUY' : 'SELL';
  }
  const oppositeAxis: 'BUY' | 'SELL' = evalAxis === 'BUY' ? 'SELL' : 'BUY';
  const expectedSwr = evalAxis === 'BUY' ? 'CALL' : 'PUT';
  const oppositeSwr = evalAxis === 'BUY' ? 'PUT' : 'CALL';

  const familyBreakdown: ScoreFamilyContribution[] = [];
  const positiveReasons: string[] = [];
  const negativeReasons: string[] = [];

  // 1. MOMENTO (max 7) — RSI14 + close impulse combined as ONE family
  {
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    let directionVote: ScoreFamilyContribution['directionVote'] = 'NEUTRAL';
    let reason = `RSI(14) ${rsi14.toFixed(1)}`;

    const bullMom = rsi14 > 48 && rsi14 < 74;
    const bearMom = rsi14 < 52 && rsi14 > 26;
    if (evalAxis === 'BUY') {
      if (bullMom && bullCloseConfirm) {
        rawPoints = Math.round(5 + clamp((rsi14 - 48) / 22, 0, 1) * 2);
        deltaPoints = rawPoints;
        status = 'CONFIRMED';
        directionVote = 'BUY';
        positiveReasons.push(`+${rawPoints} Momento comprador (${reason})`);
      } else if (rsi14 < 38 || bearCloseConfirm) {
        deltaPoints = -10;
        status = 'CONFLICT';
        directionVote = 'SELL';
        negativeReasons.push(`-10 Momento vendedor contrário (${reason})`);
      } else if (bullMom) {
        rawPoints = 3;
        deltaPoints = 3;
        status = 'PARTIAL';
        directionVote = 'BUY';
      }
    } else {
      if (bearMom && bearCloseConfirm) {
        rawPoints = Math.round(5 + clamp((52 - rsi14) / 22, 0, 1) * 2);
        deltaPoints = rawPoints;
        status = 'CONFIRMED';
        directionVote = 'SELL';
        positiveReasons.push(`+${rawPoints} Momento vendedor (${reason})`);
      } else if (rsi14 > 62 || bullCloseConfirm) {
        deltaPoints = -10;
        status = 'CONFLICT';
        directionVote = 'BUY';
        negativeReasons.push(`-10 Momento comprador contrário (${reason})`);
      } else if (bearMom) {
        rawPoints = 3;
        deltaPoints = 3;
        status = 'PARTIAL';
        directionVote = 'SELL';
      }
    }
    familyBreakdown.push({
      familyId: 'MOMENTO',
      familyName: 'Momento (RSI & Impulso)',
      group: 'FOREX_INDICADORES',
      directionVote,
      rawPoints,
      weightMax: 7,
      deltaPoints,
      status,
      reason,
    });
  }

  // 2. VOLATILIDADE (max 6, -18 if BAIXA/EXTREMA)
  {
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    let reason = `Volatilidade ${volatilityState} (ATR14 ${atr14.toFixed(5)})`;

    if (volatilityState === 'IDEAL') {
      rawPoints = 6;
      deltaPoints = 6;
      status = 'CONFIRMED';
      positiveReasons.push(`+6 ${reason}`);
    } else {
      deltaPoints = -18;
      status = 'PENALTY';
      reason = `Volatilidade ${volatilityState} inadequada para CFD`;
      negativeReasons.push(`-18 ${reason}`);
    }
    familyBreakdown.push({
      familyId: 'VOLATILIDADE',
      familyName: 'Volatilidade (ATR14)',
      group: 'FOREX_INDICADORES',
      directionVote: 'NEUTRAL',
      rawPoints,
      weightMax: 6,
      deltaPoints,
      status,
      reason,
    });
  }
  const scoreAfterIndicators = familyBreakdown.reduce((acc, f) => acc + f.rawPoints, 0);

  // 3. TENDÊNCIA (max 9)
  {
    const safeAtr = Math.max(atr14, 1e-8);
    const sep = Math.abs(ema9 - ema21) / safeAtr;
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] =
      trend === 'ALTA' ? 'BUY' : trend === 'BAIXA' ? 'SELL' : 'NEUTRAL';
    const expectedTrend = evalAxis === 'BUY' ? 'ALTA' : 'BAIXA';
    const oppositeTrend = evalAxis === 'BUY' ? 'BAIXA' : 'ALTA';
    let reason = `EMAs 9/21/50: ${trend}`;

    if (trend === expectedTrend) {
      rawPoints = Math.round(6 + clamp(sep * 2, 0, 3));
      deltaPoints = rawPoints;
      status = 'CONFIRMED';
      positiveReasons.push(`+${rawPoints} Tendência ${trend} alinhada`);
    } else if (trend === oppositeTrend) {
      deltaPoints = -14;
      status = 'CONFLICT';
      reason = `Tendência contrária (${oppositeTrend})`;
      negativeReasons.push(`-14 ${reason}`);
    } else if ((evalAxis === 'BUY' && ema9 > ema21) || (evalAxis === 'SELL' && ema9 < ema21)) {
      rawPoints = 3;
      deltaPoints = 3;
      status = 'PARTIAL';
    }
    familyBreakdown.push({
      familyId: 'TENDENCIA',
      familyName: 'Tendência (EMAs 9/21/50)',
      group: 'FOREX_INDICADORES',
      directionVote,
      rawPoints,
      weightMax: 9,
      deltaPoints,
      status,
      reason,
    });
  }
  const scoreAfterTrend = familyBreakdown.reduce((acc, f) => acc + f.rawPoints, 0);

  // 4. FORÇA (max 8)
  {
    const swr = strengthWeakness;
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] =
      swr.decision === 'CALL' ? 'BUY' : swr.decision === 'PUT' ? 'SELL' : 'NEUTRAL';
    let reason = `${swr.candleStrength.classification} (${Math.round(swr.candleStrength.bodyRatio * 100)}%)`;

    if (swr.decision === expectedSwr) {
      rawPoints = clamp(Math.round(4 + (swr.qualityScore / 100) * 4), 4, 8);
      deltaPoints = rawPoints;
      status = 'CONFIRMED';
      positiveReasons.push(`+${rawPoints} Força institucional (${reason})`);
    } else if (swr.decision === oppositeSwr) {
      deltaPoints = -14;
      status = 'CONFLICT';
      reason = `Força oposta (${swr.candleStrength.classification})`;
      negativeReasons.push(`-14 ${reason}`);
    }
    familyBreakdown.push({
      familyId: 'FORCA',
      familyName: 'Força & Deslocamento',
      group: 'FOREX_SMC_WYCKOFF',
      directionVote,
      rawPoints,
      weightMax: 8,
      deltaPoints,
      status,
      reason,
    });
  }

  // 5. MARKET STRUCTURE (max 11)
  {
    const expectedStruct = evalAxis === 'BUY' ? 'HH/HL' : 'LH/LL';
    const oppositeStruct = evalAxis === 'BUY' ? 'LH/LL' : 'HH/HL';
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] =
      smc.structure === 'HH/HL' ? 'BUY' : smc.structure === 'LH/LL' ? 'SELL' : 'NEUTRAL';
    let reason = `Estrutura ${smc.structure} · ${strengthWeakness.structure}`;

    if (smc.structure === expectedStruct) {
      rawPoints = 8 + (strengthWeakness.structure === (evalAxis === 'BUY' ? 'TENDÊNCIA DE ALTA' : 'TENDÊNCIA DE BAIXA') ? 3 : 0);
      deltaPoints = rawPoints;
      status = 'CONFIRMED';
      positiveReasons.push(`+${rawPoints} Market Structure (${smc.structure})`);
    } else if (smc.structure === oppositeStruct) {
      deltaPoints = -14;
      status = 'CONFLICT';
      reason = `Market Structure contrária (${smc.structure})`;
      negativeReasons.push(`-14 ${reason}`);
    } else {
      rawPoints = 2;
      deltaPoints = 2;
      status = 'PARTIAL';
    }
    familyBreakdown.push({
      familyId: 'MARKET_STRUCTURE',
      familyName: 'Market Structure (HH/HL · LH/LL)',
      group: 'FOREX_SMC_WYCKOFF',
      directionVote,
      rawPoints,
      weightMax: 11,
      deltaPoints,
      status,
      reason,
    });
  }

  // 6. BOS / CHoCH (max 11)
  {
    const expectedBreak = evalAxis === 'BUY' ? 'ALTA' : 'BAIXA';
    const oppositeBreak = evalAxis === 'BUY' ? 'BAIXA' : 'ALTA';
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] =
      smc.bosDirection === 'ALTA' || smc.chochDirection === 'ALTA'
        ? 'BUY'
        : smc.bosDirection === 'BAIXA' || smc.chochDirection === 'BAIXA'
          ? 'SELL'
          : 'NEUTRAL';
    let reason = `BOS ${smc.bosDirection} · CHoCH ${smc.chochDirection}`;

    if (smc.bosDirection === expectedBreak || smc.chochDirection === expectedBreak) {
      if (smc.bosDirection === expectedBreak) rawPoints += 7;
      if (smc.chochDirection === expectedBreak) rawPoints += smc.bosDirection === expectedBreak ? 4 : 9;
      rawPoints = clamp(rawPoints, 0, 11);
      deltaPoints = rawPoints;
      status = 'CONFIRMED';
      positiveReasons.push(`+${rawPoints} BOS/CHoCH (${reason})`);
    } else if (smc.bosDirection === oppositeBreak) {
      deltaPoints = -14;
      status = 'CONFLICT';
      reason = `BOS contrário (${smc.bosDirection})`;
      negativeReasons.push(`-14 ${reason}`);
    }
    familyBreakdown.push({
      familyId: 'BOS_CHOCH',
      familyName: 'BOS / CHoCH',
      group: 'FOREX_SMC_WYCKOFF',
      directionVote,
      rawPoints,
      weightMax: 11,
      deltaPoints,
      status,
      reason,
    });
  }
  const scoreAfterStructure = familyBreakdown.reduce((acc, f) => acc + f.rawPoints, 0);

  // 7. SMC (Premium / Discount + Zona Institucional, max 10)
  {
    const expectedZone = evalAxis === 'BUY' ? 'DISCOUNT' : 'PREMIUM';
    const oppositeZone = evalAxis === 'BUY' ? 'PREMIUM' : 'DISCOUNT';
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] =
      smc.premiumDiscountZone === 'DISCOUNT'
        ? 'BUY'
        : smc.premiumDiscountZone === 'PREMIUM'
          ? 'SELL'
          : 'NEUTRAL';
    let reason = `Zona ${smc.premiumDiscountZone} (${smc.rangePositionPercent}% do range)`;

    if (smc.premiumDiscountZone === expectedZone) {
      rawPoints = 10;
      deltaPoints = 10;
      status = 'CONFIRMED';
      positiveReasons.push(`+10 SMC ${reason}`);
    } else if (smc.premiumDiscountZone === oppositeZone) {
      deltaPoints = -8;
      status = 'CONFLICT';
      reason = `Preço em zona SMC desfavorável (${smc.premiumDiscountZone})`;
      negativeReasons.push(`-8 ${reason}`);
    } else {
      rawPoints = 3;
      deltaPoints = 3;
      status = 'PARTIAL';
    }
    familyBreakdown.push({
      familyId: 'SMC',
      familyName: 'SMC (Premium / Discount)',
      group: 'FOREX_SMC_WYCKOFF',
      directionVote,
      rawPoints,
      weightMax: 10,
      deltaPoints,
      status,
      reason,
    });
  }

  // 8. LIQUIDITY SWEEP (max 10)
  {
    const expectedSweep = evalAxis === 'BUY' ? 'SSL_SWEEP' : 'BSL_SWEEP';
    const oppositeSweep = evalAxis === 'BUY' ? 'BSL_SWEEP' : 'SSL_SWEEP';
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] =
      smc.liquiditySweep === 'SSL_SWEEP'
        ? 'BUY'
        : smc.liquiditySweep === 'BSL_SWEEP'
          ? 'SELL'
          : 'NEUTRAL';
    let reason = smc.liquiditySweep === 'NENHUM' ? 'Sem varrimento ativo' : `Sweep ${smc.liquiditySweep}`;

    if (smc.liquiditySweep === expectedSweep) {
      rawPoints = 10;
      deltaPoints = 10;
      status = 'CONFIRMED';
      positiveReasons.push(`+10 Liquidity Sweep (${expectedSweep})`);
    } else if (smc.liquiditySweep === oppositeSweep) {
      deltaPoints = -14;
      status = 'CONFLICT';
      reason = `Sweep contrário (${oppositeSweep})`;
      negativeReasons.push(`-14 ${reason}`);
    }
    familyBreakdown.push({
      familyId: 'LIQUIDITY_SWEEP',
      familyName: 'Liquidity Sweep (BSL / SSL)',
      group: 'FOREX_SMC_WYCKOFF',
      directionVote,
      rawPoints,
      weightMax: 10,
      deltaPoints,
      status,
      reason,
    });
  }

  // 9. ORDER BLOCKS (max 9)
  {
    const hasAlignedOb = evalAxis === 'BUY' ? smc.nearBullOB : smc.nearBearOB;
    const hasOpposingOb = evalAxis === 'BUY' ? smc.nearBearOB : smc.nearBullOB;
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] = hasAlignedOb
      ? evalAxis
      : hasOpposingOb
        ? oppositeAxis
        : 'NEUTRAL';
    let reason = hasAlignedOb
      ? `Mitigação OB ${evalAxis}`
      : hasOpposingOb
        ? `Barreira OB ${oppositeAxis}`
        : 'Fora de zona Order Block';

    if (hasAlignedOb) {
      rawPoints = 9;
      deltaPoints = 9;
      status = 'CONFIRMED';
      positiveReasons.push(`+9 Order Block alinhado`);
    } else if (hasOpposingOb) {
      deltaPoints = -12;
      status = 'CONFLICT';
      negativeReasons.push(`-12 Barreira Order Block contrária`);
    }
    familyBreakdown.push({
      familyId: 'ORDER_BLOCKS',
      familyName: 'Order Blocks',
      group: 'FOREX_SMC_WYCKOFF',
      directionVote,
      rawPoints,
      weightMax: 9,
      deltaPoints,
      status,
      reason,
    });
  }

  // 10. FAIR VALUE GAPS (max 8)
  {
    const hasAlignedFvg = evalAxis === 'BUY' ? smc.nearBullFVG : smc.nearBearFVG;
    const hasOpposingFvg = evalAxis === 'BUY' ? smc.nearBearFVG : smc.nearBullFVG;
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] = hasAlignedFvg
      ? evalAxis
      : hasOpposingFvg
        ? oppositeAxis
        : 'NEUTRAL';
    const reason = hasAlignedFvg
      ? `FVG ${evalAxis} em mitigação`
      : hasOpposingFvg
        ? `FVG contrário ${oppositeAxis}`
        : 'Sem FVG imediato';

    if (hasAlignedFvg) {
      rawPoints = 8;
      deltaPoints = 8;
      status = 'CONFIRMED';
      positiveReasons.push('+8 Fair Value Gap alinhado');
    } else if (hasOpposingFvg) {
      deltaPoints = -8;
      status = 'CONFLICT';
      negativeReasons.push('-8 Fair Value Gap oposto');
    }
    familyBreakdown.push({
      familyId: 'FAIR_VALUE_GAPS',
      familyName: 'Fair Value Gaps (FVG)',
      group: 'FOREX_SMC_WYCKOFF',
      directionVote,
      rawPoints,
      weightMax: 8,
      deltaPoints,
      status,
      reason,
    });
  }

  // 11. WYCKOFF (max 11)
  {
    const expectedBias = evalAxis === 'BUY' ? 'ALTA' : 'BAIXA';
    const oppositeBias = evalAxis === 'BUY' ? 'BAIXA' : 'ALTA';
    let rawPoints = 0;
    let deltaPoints = 0;
    let status: ScoreFamilyContribution['status'] = 'NEUTRAL';
    const directionVote: ScoreFamilyContribution['directionVote'] =
      wyckoff.bias === 'ALTA' ? 'BUY' : wyckoff.bias === 'BAIXA' ? 'SELL' : 'NEUTRAL';
    let reason = `${wyckoff.phaseLabel} (${wyckoff.eventLabel})`;

    if (wyckoff.bias === expectedBias) {
      rawPoints = 6;
      const alignedEvent =
        (evalAxis === 'BUY' && (wyckoff.event === 'SPRING' || wyckoff.event === 'SOS' || wyckoff.event === 'TEST')) ||
        (evalAxis === 'SELL' && (wyckoff.event === 'UPTHRUST' || wyckoff.event === 'SOW' || wyckoff.event === 'TEST'));
      if (alignedEvent) rawPoints += 5;
      deltaPoints = rawPoints;
      status = 'CONFIRMED';
      positiveReasons.push(`+${rawPoints} Wyckoff (${wyckoff.event})`);
    } else if (wyckoff.bias === oppositeBias) {
      deltaPoints = -14;
      status = 'CONFLICT';
      reason = `Wyckoff aponta ${oppositeBias}`;
      negativeReasons.push(`-14 ${reason}`);
    }
    familyBreakdown.push({
      familyId: 'WYCKOFF',
      familyName: 'Wyckoff (Ciclo & Eventos)',
      group: 'FOREX_SMC_WYCKOFF',
      directionVote,
      rawPoints,
      weightMax: 11,
      deltaPoints,
      status,
      reason,
    });
  }

  const rawPositiveScore = clamp(
    familyBreakdown.reduce((acc, f) => acc + Math.max(0, f.rawPoints), 0),
    0,
    100,
  );
  const scoreAfterModules = roundInt(rawPositiveScore);

  const familyPenalties = familyBreakdown.reduce(
    (acc, f) => acc + (f.deltaPoints < 0 ? f.deltaPoints : 0),
    0,
  );
  let netScore = rawPositiveScore + familyPenalties;

  if (smc.whipsawStructure) {
    netScore -= 35;
    negativeReasons.push('-35 Estrutura Whipsaw (manipulação bilateral de liquidez)');
  }
  if (strengthWeakness.falseBreakoutDetected) {
    netScore -= 30;
    negativeReasons.push(`-30 ${strengthWeakness.falseBreakoutReason || 'Falso rompimento detetado'}`);
  }
  if (!dataFresh) {
    netScore -= 45;
    negativeReasons.push(`-45 ${freshIssueMessage || 'Dados Forex CFD desatualizados'}`);
  }

  for (const r of blockingReasons) {
    if (r) negativeReasons.push(r);
  }

  const confirmedCount = familyBreakdown.filter((f) => f.status === 'CONFIRMED').length;
  const conflictingCount = familyBreakdown.filter((f) => f.status === 'CONFLICT').length;

  if (
    confirmedCount >= 6 &&
    conflictingCount === 0 &&
    !smc.whipsawStructure &&
    !strengthWeakness.falseBreakoutDetected &&
    dataFresh
  ) {
    netScore += 4;
    positiveReasons.push(`+4 Alinhamento institucional pleno (${confirmedCount} famílias)`);
  }

  if (candidateDirection === 'AGUARDAR' && netScore > 85) {
    const excessPenalty = Math.max(12, Math.ceil(netScore - 84));
    netScore -= excessPenalty;
    negativeReasons.push(`-${excessPenalty} Falta confirmação mínima institucional para abertura CFD`);
  }

  const finalScore = roundInt(netScore);
  const status: ScoreEvaluationStatus = !dataFresh
    ? 'DADOS_DESATUALIZADOS'
    : 'VALIDO';

  const hasCriticalBlock =
    status !== 'VALIDO' ||
    smc.whipsawStructure ||
    strengthWeakness.falseBreakoutDetected ||
    blockingReasons.length > 0 ||
    conflictingCount > 0 ||
    candidateDirection === 'AGUARDAR' ||
    finalScore <= 85;

  const entryAuthorized =
    !hasCriticalBlock &&
    (candidateDirection === 'BUY' || candidateDirection === 'SELL') &&
    finalScore > 85;

  const direction: ScoreDirectionLabel =
    candidateDirection === 'BUY' || candidateDirection === 'SELL' ? candidateDirection : 'SEM_DIRECAO';

  const evolutionSteps: AnalysisStageStep[] = [
    {
      id: 'INICIO_DADOS',
      label: 'Velas Forex CFD',
      completed: true,
      partialScore: 0,
      detail: dataFresh
        ? `${closedCandlesCount} velas reais atualizadas`
        : freshIssueMessage || 'Dados desatualizados',
    },
    {
      id: 'INDICADORES',
      label: 'Indicadores & Volatilidade',
      completed: true,
      partialScore: roundInt(scoreAfterIndicators),
      detail: `RSI ${rsi14.toFixed(1)} · Volatilidade ${volatilityState}`,
    },
    {
      id: 'TENDENCIA',
      label: 'Tendência EMAs',
      completed: true,
      partialScore: roundInt(scoreAfterTrend),
      detail: `Tendência ${trend} (${scoreAfterTrend} pts)`,
    },
    {
      id: 'FORCA_ESTRUTURA',
      label: 'Market Structure & BOS',
      completed: true,
      partialScore: roundInt(scoreAfterStructure),
      detail: `${smc.structure} · BOS ${smc.bosDirection} / CHoCH ${smc.chochDirection}`,
    },
    {
      id: 'MODULOS_ESPECIALIZADOS',
      label: 'SMC & Wyckoff',
      completed: true,
      partialScore: scoreAfterModules,
      detail: `${confirmedCount} famílias confirmadas (${scoreAfterModules} pts brutos)`,
    },
    {
      id: 'CONFLUENCIA_RISCO',
      label: 'Confluência & Filtros',
      completed: true,
      partialScore: finalScore,
      detail:
        status === 'DADOS_DESATUALIZADOS'
          ? 'Invalidada por dados desatualizados'
          : entryAuthorized
            ? `Sinal ${direction} autorizado (${finalScore}/100 > 85)`
            : `Pontuação ${finalScore}/100 (${conflictingCount} conflitos · exige > 85)`,
    },
  ];

  return {
    market: 'FOREX',
    status,
    score: finalScore,
    rawPositiveScore: Math.round(rawPositiveScore),
    direction,
    entryAuthorized,
    stageLabel:
      status === 'DADOS_DESATUALIZADOS'
        ? 'Dados desatualizados'
        : entryAuthorized
          ? `Confluência ${direction} aprovada`
          : `Análise SMC/Wyckoff concluída (${confirmedCount} conf. · ${conflictingCount} confl.)`,
    confirmedCount,
    conflictingCount,
    positiveReasons,
    negativeReasons,
    familyBreakdown,
    evolutionSteps,
    updatedAt: Date.now(),
    closedCandleTime,
    invalidationReason: !dataFresh ? freshIssueMessage || 'Dados desatualizados' : null,
  };
}

export interface EmpiricalSampleInput {
  market: MarketType;
  asset: string;
  timeframeSeconds: number;
  durationMinutes: number | null;
  strategyLabel: string;
  wins: number;
  losses: number;
  draws: number;
  minRequiredSample?: number;
}

export function computeEmpiricalValidityStats(input: EmpiricalSampleInput): EmpiricalValidityStats {
  const minRequiredSample = input.minRequiredSample ?? DEFAULT_MIN_EMPIRICAL_SAMPLE;
  const wins = Math.max(0, Math.round(input.wins));
  const losses = Math.max(0, Math.round(input.losses));
  const draws = Math.max(0, Math.round(input.draws));
  const decided = wins + losses;
  const totalTrades = decided + draws;

  if (decided < minRequiredSample) {
    return {
      available: false,
      market: input.market,
      asset: input.asset,
      timeframeSeconds: input.timeframeSeconds,
      durationMinutes: input.durationMinutes,
      strategyLabel: input.strategyLabel,
      totalTrades,
      wins,
      losses,
      draws,
      winRatePercent: null,
      ci95LowPercent: null,
      ci95HighPercent: null,
      minRequiredSample,
      note:
        decided === 0
          ? `Taxa estatística indisponível: sem histórico real encerrado para ${input.asset}.`
          : `Taxa estatística indisponível: amostra insuficiente (${decided}/${minRequiredSample} operações verificadas em ${input.asset}).`,
    };
  }

  const p = wins / decided;
  const z = WILSON_Z_95;
  const z2 = z * z;
  const denom = 1 + z2 / decided;
  const center = (p + z2 / (2 * decided)) / denom;
  const halfWidth = (z * Math.sqrt((p * (1 - p)) / decided + z2 / (4 * decided * decided))) / denom;

  const winRatePercent = Number((p * 100).toFixed(1));
  const ci95LowPercent = Number((clamp((center - halfWidth) * 100, 0, 100)).toFixed(1));
  const ci95HighPercent = Number((clamp((center + halfWidth) * 100, 0, 100)).toFixed(1));

  return {
    available: true,
    market: input.market,
    asset: input.asset,
    timeframeSeconds: input.timeframeSeconds,
    durationMinutes: input.durationMinutes,
    strategyLabel: input.strategyLabel,
    totalTrades,
    wins,
    losses,
    draws,
    winRatePercent,
    ci95LowPercent,
    ci95HighPercent,
    minRequiredSample,
    note: `Histórico real verificado (${wins}V / ${losses}D em ${decided} ops · IC 95% Wilson [${ci95LowPercent}%–${ci95HighPercent}%]).`,
  };
}
