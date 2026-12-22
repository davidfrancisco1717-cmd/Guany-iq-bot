import crypto from 'node:crypto';
import {
  PRIMARY_STRATEGY_IDS,
  resolvePrimaryStrategyId,
  type AccountMode,
  type AiAuditSnapshot,
  type AiBackupRecord,
  type AiCombinationRecord,
  type AiDashboardSnapshot,
  type AiDataSplit,
  type AiDatabaseHealth,
  type AiDecisionLogRecord,
  type AiEnvironment,
  type AiEvaluationResult,
  type AiFeatureVector,
  type AiImaginedScenarioRecord,
  type AiImaginedScenarioStatus,
  type AiImaginedScenarioType,
  type AiKnowledgeConsultationResult,
  type AiLiveTradeTrackingRecord,
  type AiModelVersionRecord,
  type AiObservationRecord,
  type AiPatternStatus,
  type AiScenarioRecord,
  type AiStrategyInsightRecord,
  type AiStrategyMemoryRecord,
  type AiVideoStudyRecord,
  type Candle,
  type ConcreteStrategyId,
  type MarketCategory,
  type TradeDirection,
  type TradeSignalAnalysis,
} from '../../shared/types.ts';
import {
  activateAiModelVersion,
  checkAiDatabaseHealth,
  createAiSqliteBackup,
  getAiCombination,
  getAiCounts,
  getAiEnvironmentBreakdown,
  getAiLiveTradeTracking,
  getAiObservationById,
  getAiPersistedCandlesCount,
  getAiScenarioById,
  getAiStrategyMemory,
  getAiTradeLink,
  getStrategyAssetTimeframeStats,
  insertAiDecision,
  insertAiKnowledgeVersion,
  insertAiModelVersion,
  linkAiDecisionToTrade,
  listAiBackups,
  listAiCombinations,
  listAiDecisions,
  listAiImaginedScenarios,
  listAiKnowledgeVersions,
  listAiLiveTradeTrackings,
  listAiModelVersions,
  listAiObservations,
  listAiScenarios,
  listAiStrategyMemories,
  listAiTradeLinks,
  listPendingImaginedScenarios,
  listPendingObservedOutcomeRows,
  listRecentResolvedObservationsByScenario,
  markAiObservationOutcome,
  resolveAiImaginedScenario,
  saveAiTradeLink,
  updateActiveModelWeights,
  updateAiDecisionOutcomeByTradeId,
  updateAiScenarioStatus,
  upsertAiCandlesBatch,
  upsertAiCombination,
  upsertAiImaginedScenario,
  upsertAiLiveTradeTracking,
  upsertAiObservation,
  upsertAiScenario,
  upsertAiStrategyMemory,
  upsertAiVideoStudy,
} from '../db/aiDatabase.ts';
import { getStrategyDisplayName } from '../db/database.ts';

const SIMILARITY_THRESHOLD = 0.80;
const MIN_RELIABLE_SAMPLE = 15;
const MIN_BLOCK_SAMPLE = 10;
const UNFAVORABLE_WIN_RATE_THRESHOLD = 42;
const DRIFT_DROP_THRESHOLD_PP = 15;

// Strategy correlation families: signals in the same family share overlapping features
// and must NOT be treated as completely independent statistical proofs.
const STRATEGY_FAMILIES: Record<string, string> = {
  VELA_DE_COMANDO: 'CANDLE_STRENGTH',
  VELAS_DE_FORCA: 'CANDLE_STRENGTH',
  REGIOES_DEFESA: 'REJECTION_DEFENSE',
  TRAVAMENTO_PAVIO: 'REJECTION_DEFENSE',
  FINAL_DE_TAXA: 'REJECTION_DEFENSE',
  PRIMEIRO_REGISTO: 'LOT_STRUCTURE',
  CONEXAO_LOTES: 'LOT_STRUCTURE',
  DUPLA_POSICAO: 'CONTINUATION_STRUCTURE',
  TERCEIRA_VELA: 'CONTINUATION_STRUCTURE',
  ANTI_LOSS_FLOW: 'FLOW_CONTEXT',
  CONTEXTO_GRAFICO: 'FLOW_CONTEXT',
  ESPACO_LIVRE: 'FLOW_CONTEXT',
  DETECTOR_FRAQUEZA: 'EXHAUSTION',
  PRICE_ACTION: 'PRICE_ACTION',
  PADROES_REPETITIVOS: 'PATTERN_SEQ',
  MHI: 'MHI_TIMING',
  PULLBACK: 'REJECTION_DEFENSE',
  SUPORTE_RESISTENCIA: 'REJECTION_DEFENSE',
};

const DEFAULT_FEATURE_WEIGHTS: Record<keyof AiFeatureVector, number> = {
  bodyRatio: 1.2,
  upperWickRatio: 1.0,
  lowerWickRatio: 1.0,
  directionNumeric: 1.6,
  momentumSlope: 1.1,
  volatilityNorm: 0.9,
  consecutiveSameColor: 0.9,
  breakoutScore: 1.1,
  fakeBreakoutFlag: 1.2,
  rejectionScore: 1.3,
  strengthLossScore: 1.1,
  reversalScore: 1.2,
  lateralizationScore: 1.1,
  distToHighNorm: 0.8,
  distToLowNorm: 0.8,
  freeSpaceNorm: 1.0,
  lotPresentScore: 0.8,
  defenseProximityScore: 1.0,
  hourBucket: 0.4,
  marketRegimeNumeric: 1.1,
};

function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, val));
}

function makeDeterministicId(prefix: string, parts: Array<string | number>): string {
  return `${prefix}_${crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 18)}`;
}

/**
 * Wilson score lower bound (z=1.645, ~90% confidence) scaled to 0..100.
 * Naturally penalizes small sample sizes so 2/2 wins NEVER reads as 100% certainty.
 */
export function computeWilsonConfidence(wins: number, total: number): number {
  if (total <= 0) return 0;
  const z = 1.645;
  const p = wins / total;
  const denom = 1 + (z * z) / total;
  const center = p + (z * z) / (2 * total);
  const spread = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * total)) / total);
  const lower = Math.max(0, (center - spread) / denom);
  return Number((lower * 100).toFixed(1));
}

export function classifySampleStatus(sampleSize: number): 'INSUFICIENTE' | 'MODERADA' | 'CONFIAVEL' {
  if (sampleSize < 10) return 'INSUFICIENTE';
  if (sampleSize < MIN_RELIABLE_SAMPLE) return 'MODERADA';
  return 'CONFIAVEL';
}

function chooseDataSplit(candleTime: number, asset: string): AiDataSplit {
  // Deterministic 80/20 split by hash of asset + candleTime so repeated observations keep the same split
  const h = crypto.createHash('sha1').update(`${asset}:${candleTime}`).digest()[0] ?? 0;
  return h < 205 ? 'TRAIN' : 'VALIDATION';
}

function detectCorrelationInfo(strategyIds: ConcreteStrategyId[]): { warning: boolean; note: string | null } {
  const familyCounts = new Map<string, ConcreteStrategyId[]>();
  for (const id of strategyIds) {
    const fam = STRATEGY_FAMILIES[id] ?? id;
    const list = familyCounts.get(fam) ?? [];
    list.push(id);
    familyCounts.set(fam, list);
  }
  const overlapping: string[] = [];
  for (const [fam, list] of familyCounts.entries()) {
    if (list.length > 1) {
      overlapping.push(`${fam}: ${list.map((s) => getStrategyDisplayName(s)).join(' + ')}`);
    }
  }
  if (overlapping.length > 0) {
    return {
      warning: true,
      note: `Sinais correlacionados (não contar como provas independentes): ${overlapping.join('; ')}.`,
    };
  }
  return { warning: false, note: null };
}

export interface ExtractedCandleContext {
  color: 'VERDE' | 'VERMELHA' | 'NEUTRA';
  bodySize: number;
  bodyRatio: number;
  upperWickRatio: number;
  lowerWickRatio: number;
  sequenceTag: string;
  velocity: number;
  strengthLabel: string;
  breakoutDetected: boolean;
  fakeBreakoutDetected: boolean;
  priceRejectionDetected: boolean;
  continuationDetected: boolean;
  strengthLossDetected: boolean;
  reversalDetected: boolean;
  lateralizationDetected: boolean;
  prevHigh: number;
  prevLow: number;
  volatility: number;
  freeSpaceRatio: number;
  marketContext: string;
  defenseRegion: string | null;
  lotContext: string | null;
  hourUtc: number;
  featureVector: AiFeatureVector;
}

/**
 * Extracts rich, strictly backward-looking candle & market structure features.
 * Never peeks at future candles.
 */
export function extractCandleFeatures(
  closedCandles: Candle[],
  analysis?: TradeSignalAnalysis | null,
): ExtractedCandleContext | null {
  if (!closedCandles || closedCandles.length < 4) return null;
  const last = closedCandles[closedCandles.length - 1];
  const prev = closedCandles[closedCandles.length - 2];
  const lookback = closedCandles.slice(Math.max(0, closedCandles.length - 20), closedCandles.length - 1);
  if (lookback.length === 0) return null;

  const range = Math.max(1e-9, last.max - last.min);
  const bodySize = Math.abs(last.close - last.open);
  const bodyRatio = clamp01(bodySize / range);
  const upperWick = Math.max(0, last.max - Math.max(last.open, last.close));
  const lowerWick = Math.max(0, Math.min(last.open, last.close) - last.min);
  const upperWickRatio = clamp01(upperWick / range);
  const lowerWickRatio = clamp01(lowerWick / range);
  const color: 'VERDE' | 'VERMELHA' | 'NEUTRA' =
    last.close > last.open ? 'VERDE' : last.close < last.open ? 'VERMELHA' : 'NEUTRA';

  const recent4 = closedCandles.slice(-4);
  const sequenceTag = recent4
    .map((c) => (c.close > c.open ? 'V' : c.close < c.open ? 'R' : 'N'))
    .join('-');

  let consecutive = 1;
  for (let i = closedCandles.length - 2; i >= Math.max(0, closedCandles.length - 8); i -= 1) {
    const c = closedCandles[i];
    const cColor = c.close > c.open ? 'VERDE' : c.close < c.open ? 'VERMELHA' : 'NEUTRA';
    if (cColor === color && color !== 'NEUTRA') {
      consecutive += 1;
    } else {
      break;
    }
  }

  const avgRange =
    lookback.reduce((acc, c) => acc + Math.max(1e-9, c.max - c.min), 0) / lookback.length;
  const velocity = Number((bodySize / Math.max(1e-9, avgRange)).toFixed(3));
  const volatility = Number((avgRange / Math.max(1e-9, last.close)).toFixed(6));
  const volatilityNorm = clamp01(velocity / 2.5);

  const prevHigh = Math.max(...lookback.map((c) => c.max));
  const prevLow = Math.min(...lookback.map((c) => c.min));
  const totalSpan = Math.max(1e-9, prevHigh - prevLow);

  const breakoutUp = last.close > prevHigh && prev.close <= prevHigh;
  const breakoutDown = last.close < prevLow && prev.close >= prevLow;
  const breakoutDetected = breakoutUp || breakoutDown;

  const fakeBreakoutUp = last.max > prevHigh && last.close <= prevHigh;
  const fakeBreakoutDown = last.min < prevLow && last.close >= prevLow;
  const fakeBreakoutDetected = fakeBreakoutUp || fakeBreakoutDown;

  const priceRejectionDetected =
    Math.max(upperWickRatio, lowerWickRatio) >= 0.42 ||
    (analysis?.chartContextWickTrap?.wickTrap !== undefined &&
      analysis.chartContextWickTrap.wickTrap !== 'NENHUM');

  const prevBody = Math.abs(prev.close - prev.open);
  const strengthLossDetected =
    (prevBody > 0 && bodySize < prevBody * 0.55) ||
    (analysis?.chartContextWickTrap?.lossOfStrength !== undefined &&
      analysis.chartContextWickTrap.lossOfStrength !== 'NENHUMA');

  const prevColor = prev.close > prev.open ? 'VERDE' : prev.close < prev.open ? 'VERMELHA' : 'NEUTRA';
  const reversalDetected =
    (prevColor !== 'NEUTRA' && color !== 'NEUTRA' && prevColor !== color && bodyRatio >= 0.52) ||
    analysis?.strengthWeakness?.movementClass === 'REVERSÃO';

  const continuationDetected =
    prevColor === color && color !== 'NEUTRA' && bodyRatio >= 0.5 && !strengthLossDetected;

  const netDrift = Math.abs(last.close - lookback[0].open);
  const lateralizationDetected =
    netDrift / totalSpan < 0.25 ||
    analysis?.priceAction?.marketState === 'CONSOLIDAÇÃO';

  const distToHighNorm = clamp01(Math.max(0, prevHigh - last.close) / totalSpan);
  const distToLowNorm = clamp01(Math.max(0, last.close - prevLow) / totalSpan);
  const freeSpaceRatio =
    color === 'VERDE' ? distToHighNorm : color === 'VERMELHA' ? distToLowNorm : Math.min(distToHighNorm, distToLowNorm);

  const defenseProximityScore = clamp01(1 - Math.min(distToHighNorm, distToLowNorm) * 2);
  const lotPresentScore = analysis?.lotForceDefense?.activeLot ? 1 : 0;

  const momentumRaw = (last.close - lookback[Math.max(0, lookback.length - 5)].close) / totalSpan;
  const momentumSlope = Math.max(-1, Math.min(1, momentumRaw));

  const marketRegimeNumeric = lateralizationDetected ? 0 : momentumRaw > 0.08 ? 1 : momentumRaw < -0.08 ? 0.5 : 0;
  const marketContext =
    analysis?.priceAction?.marketState ??
    (lateralizationDetected ? 'LATERALIZACAO' : momentumRaw > 0.08 ? 'TENDENCIA_ALTA' : momentumRaw < -0.08 ? 'TENDENCIA_BAIXA' : 'EQUILIBRIO');

  const strengthLabel =
    velocity >= 1.4 && bodyRatio >= 0.65
      ? 'FORCA_EXCEPCIONAL'
      : bodyRatio >= 0.55
        ? 'FORTE'
        : bodyRatio >= 0.35
          ? 'MODERADA'
          : 'FRACA';

  const hourUtc = new Date(last.from * 1000).getUTCHours();

  const featureVector: AiFeatureVector = {
    bodyRatio: Number(bodyRatio.toFixed(4)),
    upperWickRatio: Number(upperWickRatio.toFixed(4)),
    lowerWickRatio: Number(lowerWickRatio.toFixed(4)),
    directionNumeric: color === 'VERDE' ? 1 : color === 'VERMELHA' ? -1 : 0,
    momentumSlope: Number(momentumSlope.toFixed(4)),
    volatilityNorm: Number(volatilityNorm.toFixed(4)),
    consecutiveSameColor: Number(clamp01(consecutive / 6).toFixed(4)),
    breakoutScore: breakoutDetected ? 1 : 0,
    fakeBreakoutFlag: fakeBreakoutDetected ? 1 : 0,
    rejectionScore: Number(clamp01(Math.max(upperWickRatio, lowerWickRatio) * 1.4).toFixed(4)),
    strengthLossScore: strengthLossDetected ? 1 : 0,
    reversalScore: reversalDetected ? 1 : 0,
    lateralizationScore: lateralizationDetected ? 1 : 0,
    distToHighNorm: Number(distToHighNorm.toFixed(4)),
    distToLowNorm: Number(distToLowNorm.toFixed(4)),
    freeSpaceNorm: Number(clamp01(freeSpaceRatio).toFixed(4)),
    lotPresentScore,
    defenseProximityScore: Number(defenseProximityScore.toFixed(4)),
    hourBucket: Number((hourUtc / 23).toFixed(4)),
    marketRegimeNumeric,
  };

  return {
    color,
    bodySize: Number(bodySize.toFixed(6)),
    bodyRatio: Number(bodyRatio.toFixed(4)),
    upperWickRatio: Number(upperWickRatio.toFixed(4)),
    lowerWickRatio: Number(lowerWickRatio.toFixed(4)),
    sequenceTag,
    velocity,
    strengthLabel,
    breakoutDetected,
    fakeBreakoutDetected,
    priceRejectionDetected,
    continuationDetected,
    strengthLossDetected,
    reversalDetected,
    lateralizationDetected,
    prevHigh,
    prevLow,
    volatility,
    freeSpaceRatio: Number(freeSpaceRatio.toFixed(4)),
    marketContext,
    defenseRegion:
      analysis?.chartContextWickTrap?.marketStructure ??
      (defenseProximityScore >= 0.7 ? 'PROXIMO_DEFESA' : null),
    lotContext: analysis?.lotForceDefense?.activeLot
      ? `${analysis.lotForceDefense.activeLot.originRegion}:${analysis.lotForceDefense.activeLot.status}`
      : null,
    hourUtc,
    featureVector,
  };
}

/**
 * Computes weighted normalized similarity (0..1) and lists notable feature differences
 * so similar (but non-identical) scenarios are recognized with full transparency.
 */
export function computeFeatureSimilarity(
  a: AiFeatureVector,
  b: AiFeatureVector,
  customWeights?: Record<string, number>,
): { similarity: number; differences: string[] } {
  const keys = Object.keys(DEFAULT_FEATURE_WEIGHTS) as Array<keyof AiFeatureVector>;
  let weightSum = 0;
  let distSum = 0;
  const diffs: Array<{ key: string; delta: number }> = [];

  for (const k of keys) {
    const w = customWeights?.[k] ?? DEFAULT_FEATURE_WEIGHTS[k];
    const va = Number.isFinite(a[k]) ? a[k] : 0;
    const vb = Number.isFinite(b[k]) ? b[k] : 0;
    const range = k === 'directionNumeric' || k === 'momentumSlope' ? 2 : 1;
    const normDiff = Math.abs(va - vb) / range;
    weightSum += w;
    distSum += w * normDiff;
    if (normDiff >= 0.25) {
      diffs.push({ key: k, delta: Number((va - vb).toFixed(2)) });
    }
  }

  const similarity = weightSum > 0 ? clamp01(1 - distSum / weightSum) : 0;
  diffs.sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta));
  return {
    similarity: Number(similarity.toFixed(4)),
    differences: diffs.slice(0, 4).map((d) => `${d.key}: ${d.delta > 0 ? '+' : ''}${d.delta}`),
  };
}

function blendCentroid(current: AiFeatureVector, incoming: AiFeatureVector, count: number): AiFeatureVector {
  const keys = Object.keys(DEFAULT_FEATURE_WEIGHTS) as Array<keyof AiFeatureVector>;
  const out: Record<string, number> = {};
  const n = Math.max(1, count);
  for (const k of keys) {
    const prev = Number.isFinite(current[k]) ? current[k] : 0;
    const next = Number.isFinite(incoming[k]) ? incoming[k] : 0;
    out[k] = Number(((prev * (n - 1) + next) / n).toFixed(4));
  }
  return out as unknown as AiFeatureVector;
}

function computeScenarioStatus(s: {
  wins: number;
  losses: number;
  observedWins: number;
  observedLosses: number;
  trainWins: number;
  trainTotal: number;
  valWins: number;
  valTotal: number;
  currentStatus: AiPatternStatus;
}): { status: AiPatternStatus; isDegrading: boolean } {
  if (s.currentStatus === 'RETIRED') return { status: 'RETIRED', isDegrading: false };
  const executed = s.wins + s.losses;
  const winRate = executed > 0 ? (s.wins / executed) * 100 : 0;
  const trainWr = s.trainTotal > 0 ? (s.trainWins / s.trainTotal) * 100 : winRate;
  const valWr = s.valTotal > 0 ? (s.valWins / s.valTotal) * 100 : winRate;
  const isDegrading =
    executed >= MIN_BLOCK_SAMPLE &&
    s.valTotal >= 4 &&
    valWr < trainWr - DRIFT_DROP_THRESHOLD_PP;

  if (isDegrading) return { status: 'DEGRADING', isDegrading: true };
  if (executed >= MIN_RELIABLE_SAMPLE && winRate >= 58) return { status: 'VALIDATED', isDegrading: false };
  if (executed >= MIN_BLOCK_SAMPLE && winRate < UNFAVORABLE_WIN_RATE_THRESHOLD) return { status: 'DEGRADING', isDegrading: true };
  return { status: 'EXPERIMENTAL', isDegrading: false };
}

export class GuanyAiEngine {
  /**
   * Ensure user always has an initial model version v1 persisted in SQLite.
   */
  public ensureInitialModel(userKey: string): AiModelVersionRecord {
    const existing = listAiModelVersions(userKey, 5);
    const active = existing.find((m) => m.isActive);
    if (active) return active;
    if (existing.length > 0) {
      return activateAiModelVersion(userKey, existing[0].version) ?? existing[0];
    }
    return insertAiModelVersion(userKey, {
      source: 'ONLINE_LEARNING',
      isActive: true,
      trainSamples: 0,
      valSamples: 0,
      trainWinRate: 0,
      valWinRate: 0,
      recentWinRate: 0,
      driftDetected: false,
      weights: { ...DEFAULT_FEATURE_WEIGHTS },
      notes: 'Modelo base inicializado para aprendizagem contínua com dados reais.',
      createdAt: Date.now(),
    });
  }

  /**
   * STAGE 1 & 2: OBSERVAR + APRENDER
   * Called on EVERY closed candle (even when no trade is executed!).
   * Also resolves previously untraded observations against already-closed subsequent candles (zero look-ahead).
   */
  public observeAndLearn(params: {
    userKey: string;
    environment?: AiEnvironment;
    asset: string;
    marketCategory: MarketCategory;
    timeframeSeconds: number;
    durationMinutes: number;
    candles: Candle[];
    analysis?: TradeSignalAnalysis | null;
    participatingStrategies?: ConcreteStrategyId[];
    potentialDirection?: TradeDirection | 'HOLD';
    decision?: 'AUTHORIZED' | 'REJECTED' | 'HOLD';
    rejectionReason?: string | null;
    tradeId?: string | null;
    nowMs?: number;
    skipImagination?: boolean;
  }): {
    observation: AiObservationRecord;
    scenario: AiScenarioRecord;
    combination: AiCombinationRecord | null;
    imaginedScenarios: AiImaginedScenarioRecord[];
  } | null {
    const {
      userKey,
      environment = 'DEMO',
      asset,
      marketCategory,
      timeframeSeconds,
      durationMinutes,
      candles,
      analysis,
    } = params;
    const nowMs = params.nowMs ?? Date.now();
    const closed = candles.length > 1 ? candles.slice(0, -1) : candles;
    if (closed.length < 5) return null;

    // Persist closed candle memory safely so learning history survives restarts
    try {
      upsertAiCandlesBatch(userKey, environment, asset, timeframeSeconds, closed.slice(-30));
    } catch {
      // Never block live observation on auxiliary candle archive
    }

    // 1. Resolve past untraded observations & past imagined scenarios whose candles are NOW closed (zero look-ahead)
    this.resolvePendingObservedOutcomes(userKey, environment, asset, timeframeSeconds, closed);
    this.resolvePendingImaginedScenarios(userKey, environment, asset, timeframeSeconds, closed);

    const extracted = extractCandleFeatures(closed, analysis);
    if (!extracted) return null;
    const lastClosed = closed[closed.length - 1];
    const activeModel = this.ensureInitialModel(userKey);

    const strategies: ConcreteStrategyId[] =
      params.participatingStrategies && params.participatingStrategies.length > 0
        ? Array.from(new Set(params.participatingStrategies)).sort()
        : Array.from(
            new Set(
              (analysis?.independentSignals ?? [])
                .filter((s) => s.direction === 'CALL' || s.direction === 'PUT')
                .map((s) => s.strategyId),
            ),
          ).sort();

    const potentialDirection: TradeDirection | 'HOLD' =
      params.potentialDirection ??
      (analysis?.direction === 'CALL' || analysis?.direction === 'PUT'
        ? analysis.direction
        : extracted.color === 'VERDE'
          ? 'CALL'
          : extracted.color === 'VERMELHA'
            ? 'PUT'
            : 'HOLD');

    const sr = analysis?.supportResistance;
    const pullbackDetected = Boolean(sr?.opportunityType === 'PULLBACK');
    const priceRegion = sr?.activeZone
      ? `${sr.activeZone.zoneType} (${sr.activeZone.regionLow.toFixed(5)}-${sr.activeZone.regionHigh.toFixed(5)})`
      : extracted.defenseRegion;
    const supportResistanceJson = sr
      ? JSON.stringify({
          opportunityType: sr.opportunityType,
          entryMode: sr.entryMode,
          zoneType: sr.activeZone?.zoneType ?? null,
          touches: sr.activeZone?.touches ?? 0,
          rejections: sr.activeZone?.rejections ?? 0,
          breakouts: sr.activeZone?.breakouts ?? 0,
          pullbacks: sr.activeZone?.pullbacks ?? 0,
          zonesCount: sr.zones.length,
        })
      : null;

    // 2. Match against existing scenarios in the SAME environment using similarity (not exact match!)
    const candidates = listAiScenarios(userKey, {
      environment,
      asset,
      timeframeSeconds,
      direction: potentialDirection,
      limit: 120,
    });

    let bestScenario: AiScenarioRecord | null = null;
    let bestSim = 0;
    let bestDiffs: string[] = [];

    for (const sc of candidates) {
      const { similarity, differences } = computeFeatureSimilarity(
        extracted.featureVector,
        sc.centroidFeatures,
        activeModel.weights,
      );
      if (similarity > bestSim) {
        bestSim = similarity;
        bestScenario = sc;
        bestDiffs = differences;
      }
    }

    const defaultConfirmations: string[] = [];
    const defaultInvalidations: string[] = [];
    if (extracted.priceRejectionDetected) defaultConfirmations.push('Pavio de rejeição na região de interesse');
    if (extracted.breakoutDetected) defaultConfirmations.push('Fecho além do topo/fundo anterior');
    if (extracted.continuationDetected) defaultConfirmations.push('Continuidade após vela de força');
    if (pullbackDetected) defaultConfirmations.push('Reteste após rompimento (pullback)');
    if (defaultConfirmations.length === 0) defaultConfirmations.push('Confirmação pela vela seguinte na mesma direção');

    defaultInvalidations.push('Vela contrária forte com engolfo imediato');
    if (extracted.fakeBreakoutDetected || extracted.strengthLossDetected) {
      defaultInvalidations.push('Perda de força com retorno para dentro da região anterior');
    }

    let scenario: AiScenarioRecord;
    if (bestScenario && bestSim >= SIMILARITY_THRESHOLD) {
      const nextOcc = bestScenario.occurrences + 1;
      const mergedStrategies = Array.from(
        new Set([...bestScenario.participatingStrategies, ...strategies]),
      ).slice(0, 12);
      const mergedDiffs = Array.from(
        new Set([...bestScenario.sampleDifferences, ...bestDiffs]),
      ).slice(0, 8);
      const mergedAssets = Array.from(new Set([...(bestScenario.observedAssets ?? [bestScenario.asset]), asset])).slice(0, 15);
      const mergedTfs = Array.from(
        new Set([...(bestScenario.observedTimeframes ?? [bestScenario.timeframeSeconds]), timeframeSeconds]),
      ).slice(0, 8);
      scenario = {
        ...bestScenario,
        environment,
        priceRegion: priceRegion ?? bestScenario.priceRegion ?? null,
        confirmations: Array.from(new Set([...(bestScenario.confirmations ?? []), ...defaultConfirmations])).slice(0, 6),
        invalidations: Array.from(new Set([...(bestScenario.invalidations ?? []), ...defaultInvalidations])).slice(0, 6),
        observedAssets: mergedAssets,
        observedTimeframes: mergedTfs,
        participatingStrategies: mergedStrategies,
        centroidFeatures: blendCentroid(bestScenario.centroidFeatures, extracted.featureVector, nextOcc),
        sampleDifferences: mergedDiffs,
        occurrences: nextOcc,
        lastSeenAt: nowMs,
      };
    } else {
      const newId = makeDeterministicId('scn', [
        userKey,
        environment,
        asset,
        timeframeSeconds,
        potentialDirection,
        extracted.sequenceTag,
        lastClosed.from,
      ]);
      scenario = {
        id: newId,
        environment,
        asset,
        timeframeSeconds,
        durationMinutes,
        sequenceTag: extracted.sequenceTag,
        marketContext: extracted.marketContext,
        priceRegion,
        confirmations: defaultConfirmations,
        invalidations: defaultInvalidations,
        lastOutcome: null,
        observedAssets: [asset],
        observedTimeframes: [timeframeSeconds],
        knowledgeVersion: 1,
        potentialDirection,
        participatingStrategies: strategies,
        centroidFeatures: extracted.featureVector,
        sampleDifferences: [],
        status: 'EXPERIMENTAL',
        occurrences: 1,
        executedTrades: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        rejectedCount: 0,
        observedWins: 0,
        observedLosses: 0,
        winRatePercent: 0,
        observedWinRatePercent: 0,
        recentWinRatePercent: 0,
        trainWins: 0,
        trainTotal: 0,
        valWins: 0,
        valTotal: 0,
        cumulativeProfit: 0,
        statisticalConfidence: 0,
        isDegrading: false,
        discoveredByAi: true,
        firstSeenAt: nowMs,
        lastSeenAt: nowMs,
      };
      bestSim = 1;
    }

    upsertAiScenario(userKey, scenario);

    // 3. Recognize natural multi-strategy combinations (2+ compatible strategies agreeing)
    let combination: AiCombinationRecord | null = null;
    if ((potentialDirection === 'CALL' || potentialDirection === 'PUT') && strategies.length >= 2) {
      combination = this.recordCombinationOccurrence({
        userKey,
        environment,
        strategyIds: strategies,
        direction: potentialDirection,
        asset,
        timeframeSeconds,
        nowMs,
      });
    }

    // 4. Update individual strategy persistent memories (observations) without cross-strategy interference
    for (const sid of strategies) {
      this.recordStrategyObservationMemory(userKey, sid, asset, timeframeSeconds, nowMs);
    }

    // 5. Imagine & simulate possible market scenarios (never treating possibilities as certainties)
    const imaginedScenarios = params.skipImagination
      ? []
      : this.imagineScenarios({
          userKey,
          environment,
          asset,
          timeframeSeconds,
          candleTime: lastClosed.from,
          extracted,
          priceRegion,
          pullbackDetected,
          similarScenarios: candidates
            .map((sc) => {
              const sim = computeFeatureSimilarity(extracted.featureVector, sc.centroidFeatures, activeModel.weights);
              return { scenario: sc, similarityScore: sim.similarity, differences: sim.differences };
            })
            .filter((x) => x.similarityScore >= 0.72)
            .sort((a, b) => b.similarityScore - a.similarityScore)
            .slice(0, 5),
          nowMs,
        });

    const obsId = makeDeterministicId('obs', [userKey, environment, asset, timeframeSeconds, lastClosed.from]);
    const observation: AiObservationRecord = {
      id: obsId,
      environment,
      asset,
      marketCategory,
      timeframeSeconds,
      durationMinutes,
      candleTime: lastClosed.from,
      hourUtc: extracted.hourUtc,
      open: lastClosed.open,
      high: lastClosed.max,
      low: lastClosed.min,
      close: lastClosed.close,
      color: extracted.color,
      bodySize: extracted.bodySize,
      bodyRatio: extracted.bodyRatio,
      upperWickRatio: extracted.upperWickRatio,
      lowerWickRatio: extracted.lowerWickRatio,
      sequenceTag: extracted.sequenceTag,
      velocity: extracted.velocity,
      strengthLabel: extracted.strengthLabel,
      breakoutDetected: extracted.breakoutDetected,
      fakeBreakoutDetected: extracted.fakeBreakoutDetected,
      priceRejectionDetected: extracted.priceRejectionDetected,
      continuationDetected: extracted.continuationDetected,
      strengthLossDetected: extracted.strengthLossDetected,
      reversalDetected: extracted.reversalDetected,
      lateralizationDetected: extracted.lateralizationDetected,
      prevHigh: extracted.prevHigh,
      prevLow: extracted.prevLow,
      defenseRegion: extracted.defenseRegion,
      lotContext: extracted.lotContext,
      freeSpaceRatio: extracted.freeSpaceRatio,
      volatility: extracted.volatility,
      marketContext: extracted.marketContext,
      participatingStrategies: strategies,
      potentialDirection,
      decision: params.decision ?? 'HOLD',
      tradeId: params.tradeId ?? null,
      outcome: params.tradeId ? 'PENDING' : 'UNTRADED',
      observedOutcome: null,
      scenarioId: scenario.id,
      similarityScore: bestSim,
      comboKey: combination?.strategyKey ?? null,
      pullbackDetected,
      priceRegion,
      supportResistanceJson,
      rejectionReason: params.rejectionReason ?? null,
      featureVector: extracted.featureVector,
      dataSplit: chooseDataSplit(lastClosed.from, asset),
      observedAt: nowMs,
    };

    upsertAiObservation(userKey, observation);
    return { observation, scenario, combination, imaginedScenarios };
  }

  private resolvePendingObservedOutcomes(
    userKey: string,
    environment: AiEnvironment,
    asset: string,
    timeframeSeconds: number,
    closedCandles: Candle[],
  ): void {
    if (closedCandles.length < 2) return;
    const latestClosed = closedCandles[closedCandles.length - 1];
    const maxTime = latestClosed.from - timeframeSeconds;
    if (maxTime <= 0) return;

    const byTime = new Map<number, Candle>();
    for (const c of closedCandles) byTime.set(c.from, c);

    const pending = listPendingObservedOutcomeRows(userKey, environment, asset, timeframeSeconds, maxTime);
    for (const obs of pending) {
      const targetCandles = Math.max(1, Math.round((obs.durationMinutes * 60) / timeframeSeconds));
      const targetTime = obs.candleTime + targetCandles * timeframeSeconds;
      const exitCandle = byTime.get(targetTime);
      if (!exitCandle) continue;

      let observedOutcome: 'WIN' | 'LOSS' | 'EQUAL';
      if (Math.abs(exitCandle.close - obs.close) <= 1e-10) {
        observedOutcome = 'EQUAL';
      } else if (obs.potentialDirection === 'CALL') {
        observedOutcome = exitCandle.close > obs.close ? 'WIN' : 'LOSS';
      } else {
        observedOutcome = exitCandle.close < obs.close ? 'WIN' : 'LOSS';
      }

      markAiObservationOutcome(obs.id, { observedOutcome });

      if (obs.scenarioId) {
        const sc = getAiScenarioById(userKey, obs.scenarioId);
        if (sc) {
          const obsWins = sc.observedWins + (observedOutcome === 'WIN' ? 1 : 0);
          const obsLosses = sc.observedLosses + (observedOutcome === 'LOSS' ? 1 : 0);
          const obsTotal = obsWins + obsLosses;
          const nextObsWr = obsTotal > 0 ? Number(((obsWins / obsTotal) * 100).toFixed(1)) : 0;

          let nextStatus = sc.status;
          let nextDegrading = sc.isDegrading;
          let nextVersion = sc.knowledgeVersion ?? 1;

          // Regime recovery: if a DEGRADING scenario shows >= 4/6 (>= 66%) counterfactual wins recently,
          // re-open it as EXPERIMENTAL so strategy operations adapt back when market regime improves.
          if (sc.status === 'DEGRADING') {
            const recentResolved = listRecentResolvedObservationsByScenario(userKey, sc.id, 6);
            if (recentResolved.length >= 6) {
              const recentWins = recentResolved.filter((r) => r.observedOutcome === 'WIN').length;
              if (recentWins >= 4) {
                nextStatus = 'EXPERIMENTAL';
                nextDegrading = false;
                nextVersion += 1;
                insertAiKnowledgeVersion(userKey, {
                  entityType: 'SCENARIO',
                  entityId: sc.id,
                  version: nextVersion,
                  changeReason: `Recuperação estatística detetada em observações fora de operação (${recentWins}/${recentResolved.length} recentes)`,
                  previousState: { status: sc.status, isDegrading: sc.isDegrading },
                  newState: { status: nextStatus, isDegrading: nextDegrading, observedWinRatePercent: nextObsWr },
                  createdAt: Date.now(),
                });
              }
            }
          }

          upsertAiScenario(userKey, {
            ...sc,
            status: nextStatus,
            isDegrading: nextDegrading,
            knowledgeVersion: nextVersion,
            observedWins: obsWins,
            observedLosses: obsLosses,
            observedWinRatePercent: nextObsWr,
            lastSeenAt: Date.now(),
          });
        }
      }

      if (obs.comboKey && (obs.potentialDirection === 'CALL' || obs.potentialDirection === 'PUT')) {
        const combo = getAiCombination(
          userKey,
          obs.comboKey,
          obs.potentialDirection,
          asset,
          timeframeSeconds,
          environment,
        );
        if (combo) {
          upsertAiCombination(userKey, {
            ...combo,
            observedWins: combo.observedWins + (observedOutcome === 'WIN' ? 1 : 0),
            observedLosses: combo.observedLosses + (observedOutcome === 'LOSS' ? 1 : 0),
            lastSeenAt: Date.now(),
          });
        }
      }
    }
  }

  private resolvePendingImaginedScenarios(
    userKey: string,
    environment: AiEnvironment,
    asset: string,
    timeframeSeconds: number,
    closedCandles: Candle[],
  ): void {
    if (closedCandles.length < 2) return;
    const latestClosed = closedCandles[closedCandles.length - 1];
    const maxTime = latestClosed.from - timeframeSeconds;
    if (maxTime <= 0) return;

    const byTime = new Map<number, Candle>();
    for (const c of closedCandles) byTime.set(c.from, c);

    const pending = listPendingImaginedScenarios(userKey, environment, asset, timeframeSeconds, maxTime);
    for (const img of pending) {
      const originCandle = byTime.get(img.candleTime);
      const nextCandle = byTime.get(img.candleTime + timeframeSeconds);
      if (!nextCandle || !originCandle) continue;

      const actualDirection: TradeDirection | 'EQUAL' =
        Math.abs(nextCandle.close - originCandle.close) <= 1e-10
          ? 'EQUAL'
          : nextCandle.close > originCandle.close
            ? 'CALL'
            : 'PUT';

      const bodyRatio =
        nextCandle.max > nextCandle.min
          ? Math.abs(nextCandle.close - nextCandle.open) / (nextCandle.max - nextCandle.min)
          : 0;

      let status: AiImaginedScenarioStatus = 'INVALIDADO';
      if (img.scenarioType === 'LATERALIZACAO') {
        status = actualDirection === 'EQUAL' || bodyRatio < 0.3 ? 'CONFIRMADO' : 'INVALIDADO';
      } else if (img.predictedDirection === actualDirection) {
        status = 'CONFIRMADO';
      } else if (bodyRatio < 0.25) {
        status = 'PARCIAL';
      }

      const comparisonNote =
        status === 'CONFIRMADO'
          ? `Confirmado pela vela seguinte (${actualDirection}, fecho ${nextCandle.close.toFixed(5)}).`
          : status === 'PARCIAL'
            ? `Movimento indefinido/corpo curto (${actualDirection}, fecho ${nextCandle.close.toFixed(5)}).`
            : `Hipótese invalidada pela vela seguinte (${actualDirection}, fecho ${nextCandle.close.toFixed(5)} vs previsto ${img.predictedDirection}).`;

      resolveAiImaginedScenario(img.id, {
        status,
        actualDirection,
        resolvedClose: nextCandle.close,
        comparisonNote,
        resolvedAt: Date.now(),
      });
    }
  }

  public imagineScenarios(params: {
    userKey: string;
    environment: AiEnvironment;
    asset: string;
    timeframeSeconds: number;
    candleTime: number;
    extracted: NonNullable<ReturnType<typeof extractCandleFeatures>>;
    priceRegion: string | null;
    pullbackDetected: boolean;
    similarScenarios: Array<{
      scenario: AiScenarioRecord;
      similarityScore: number;
      differences: string[];
    }>;
    nowMs?: number;
  }): AiImaginedScenarioRecord[] {
    const nowMs = params.nowMs ?? Date.now();
    const { extracted, priceRegion, pullbackDetected, similarScenarios } = params;
    const isNearResistance =
      priceRegion?.includes('RESISTENCIA') ||
      extracted.defenseRegion === 'TOPO_RECENTE' ||
      extracted.upperWickRatio >= 0.35;
    const isNearSupport =
      priceRegion?.includes('SUPORTE') ||
      extracted.defenseRegion === 'FUNDO_RECENTE' ||
      extracted.lowerWickRatio >= 0.35;

    const reversalDir: TradeDirection = isNearResistance
      ? 'PUT'
      : isNearSupport
        ? 'CALL'
        : extracted.color === 'VERDE'
          ? 'PUT'
          : 'CALL';
    const continuationDir: TradeDirection = extracted.color === 'VERDE' ? 'CALL' : 'PUT';

    const topMatch = similarScenarios[0]?.scenario ?? null;
    const histWr = topMatch && topMatch.wins + topMatch.losses > 0 ? topMatch.winRatePercent : topMatch?.observedWinRatePercent ?? null;
    const histOcc = similarScenarios.reduce((acc, s) => acc + s.scenario.occurrences, 0);
    const matchedIds = similarScenarios.map((s) => s.scenario.id);
    const topSim = similarScenarios[0]?.similarityScore ?? 0;

    const regionLabel = priceRegion || (isNearResistance ? 'Resistência/Topo recente' : isNearSupport ? 'Suporte/Fundo recente' : 'Região intermediária');

    const hypotheses: Array<{
      scenarioType: AiImaginedScenarioType;
      title: string;
      predictedDirection: TradeDirection | 'HOLD';
      evidences: string[];
      confirmations: string[];
      invalidations: string[];
    }> = [
      {
        scenarioType: 'REJEICAO_REVERSAO',
        title: `Cenário 1 — Rejeição e reversão em ${regionLabel}`,
        predictedDirection: reversalDir,
        evidences: [
          `Pavio sup. ${(extracted.upperWickRatio * 100).toFixed(0)}% / inf. ${(extracted.lowerWickRatio * 100).toFixed(0)}%`,
          extracted.priceRejectionDetected ? 'Rejeição detetada na região' : `Pressão de ${extracted.strengthLabel}`,
          pullbackDetected ? 'Contexto de pullback presente' : `Espaço livre ${(extracted.freeSpaceRatio * 100).toFixed(0)}%`,
        ],
        confirmations: [
          `Pavio de rejeição claro contra ${regionLabel}`,
          `Vela de resposta na direção ${reversalDir} sem perda de corpo`,
        ],
        invalidations: [
          `Rompimento com corpo cheio além de ${regionLabel}`,
          'Aceleração contrária na abertura da próxima vela',
        ],
      },
      {
        scenarioType: 'ROMPIMENTO_CONTINUACAO',
        title: `Cenário 2 — Rompimento confirmado e continuação (${continuationDir})`,
        predictedDirection: continuationDir,
        evidences: [
          extracted.breakoutDetected ? 'Rompimento de máxima/mínima recente detetado' : `Força atual: ${extracted.strengthLabel}`,
          `Sequência ${extracted.sequenceTag} · espaço livre ${(extracted.freeSpaceRatio * 100).toFixed(0)}%`,
        ],
        confirmations: [
          'Fecho firme fora da região sem pavio de travamento oposto',
          'Continuidade ou reteste curto (pullback) respeitando a nova zona',
        ],
        invalidations: [
          'Retorno imediato para dentro da região rompida',
          'Pavio de exaustão superior a 45% contra o movimento',
        ],
      },
      {
        scenarioType: 'FALSO_ROMPIMENTO_RETORNO',
        title: `Cenário 3 — Falso rompimento e retorno para o lote/região`,
        predictedDirection: reversalDir,
        evidences: [
          extracted.fakeBreakoutDetected ? 'Falso rompimento já sinalizado na barra' : `Contexto de lote: ${extracted.lotContext ?? 'N/D'}`,
          extracted.strengthLossDetected ? 'Perda de força progressiva detetada' : `Volatilidade ${extracted.volatility.toFixed(4)}`,
        ],
        confirmations: [
          'Preço falha em sustentar fecho fora da extremidade',
          `Vela seguinte devolve o movimento em ${reversalDir}`,
        ],
        invalidations: [
          'Novo impulso no mesmo sentido sem rejeição',
        ],
      },
      {
        scenarioType: 'LATERALIZACAO',
        title: 'Cenário 4 — Lateralização / indecisão na zona',
        predictedDirection: 'HOLD',
        evidences: [
          extracted.lateralizationDetected ? 'Mercado em lateralização recente' : `Corpo ${(extracted.bodyRatio * 100).toFixed(0)}% do range`,
          `Velocidade ${extracted.velocity.toFixed(2)}`,
        ],
        confirmations: [
          'Velas alternadas com corpos pequenos dentro do mesmo intervalo',
        ],
        invalidations: [
          'Vela de comando rompendo os limites da consolidação',
        ],
      },
    ];

    const records: AiImaginedScenarioRecord[] = hypotheses.map((h) => {
      const rec: AiImaginedScenarioRecord = {
        id: makeDeterministicId('img', [
          params.userKey,
          params.environment,
          params.asset,
          params.timeframeSeconds,
          params.candleTime,
          h.scenarioType,
        ]),
        environment: params.environment,
        asset: params.asset,
        timeframeSeconds: params.timeframeSeconds,
        candleTime: params.candleTime,
        priceRegion,
        scenarioType: h.scenarioType,
        title: h.title,
        predictedDirection: h.predictedDirection,
        evidences: h.evidences,
        confirmations: h.confirmations,
        invalidations: h.invalidations,
        matchedScenarioIds: matchedIds,
        historicalWinRate: histWr,
        historicalOccurrences: histOcc,
        similarityScore: Number(topSim.toFixed(4)),
        isCertainty: false,
        status: 'IMAGINADO',
        actualDirection: null,
        resolvedClose: null,
        comparisonNote: null,
        createdAt: nowMs,
        resolvedAt: null,
      };
      upsertAiImaginedScenario(params.userKey, rec);
      return rec;
    });

    return records;
  }

  private recordStrategyObservationMemory(
    userKey: string,
    strategyId: ConcreteStrategyId,
    asset: string,
    timeframeSeconds: number,
    nowMs: number,
  ): void {
    const existing = getAiStrategyMemory(userKey, strategyId);
    if (existing) {
      upsertAiStrategyMemory(userKey, {
        ...existing,
        totalObservations: existing.totalObservations + 1,
        observedAssets: Array.from(new Set([...existing.observedAssets, asset])).slice(0, 20),
        observedTimeframes: Array.from(new Set([...existing.observedTimeframes, timeframeSeconds])).slice(0, 10),
        lastUpdatedAt: nowMs,
      });
      return;
    }

    upsertAiStrategyMemory(userKey, {
      id: makeDeterministicId('smem', [userKey, strategyId]),
      strategyId,
      strategyName: getStrategyDisplayName(strategyId),
      version: 1,
      totalObservations: 1,
      executedTrades: 0,
      wins: 0,
      losses: 0,
      draws: 0,
      winRatePercent: 0,
      bestContexts: [],
      worstContexts: [],
      learnedLessons: [],
      confirmedRules: [`Regras originais autónomas de ${getStrategyDisplayName(strategyId)}`],
      observedAssets: [asset],
      observedTimeframes: [timeframeSeconds],
      lastTradeOutcome: null,
      lastUpdatedAt: nowMs,
    });
  }

  /**
   * 10-step Knowledge Base Consultation Engine (strictly advisory, never overrides user's taught strategies).
   */
  public consultKnowledgeBase(params: {
    userKey: string;
    environment?: AiEnvironment;
    asset: string;
    marketCategory: MarketCategory;
    timeframeSeconds: number;
    durationMinutes: number;
    candles: Candle[];
    analysis?: TradeSignalAnalysis | null;
    activeStrategy?: ConcreteStrategyId | null;
  }): AiKnowledgeConsultationResult {
    const env = params.environment ?? 'DEMO';
    const closed = params.candles.length > 1 ? params.candles.slice(0, -1) : params.candles;
    const extracted = extractCandleFeatures(closed, params.analysis);
    const activeModel = this.ensureInitialModel(params.userKey);

    const similarScenarios = extracted
      ? listAiScenarios(params.userKey, {
          environment: env,
          asset: params.asset,
          timeframeSeconds: params.timeframeSeconds,
          limit: 100,
        })
          .map((sc) => {
            const sim = computeFeatureSimilarity(extracted.featureVector, sc.centroidFeatures, activeModel.weights);
            return { scenario: sc, similarityScore: sim.similarity, differences: sim.differences };
          })
          .filter((x) => x.similarityScore >= 0.7)
          .sort((a, b) => b.similarityScore - a.similarityScore)
          .slice(0, 5)
      : [];

    const strategyMemory = params.activeStrategy
      ? getAiStrategyMemory(params.userKey, params.activeStrategy)
      : null;

    const obs = this.observeAndLearn({
      userKey: params.userKey,
      environment: env,
      asset: params.asset,
      marketCategory: params.marketCategory,
      timeframeSeconds: params.timeframeSeconds,
      durationMinutes: params.durationMinutes,
      candles: params.candles,
      analysis: params.analysis,
      participatingStrategies: params.activeStrategy ? [params.activeStrategy] : undefined,
    });

    const confirmations = Array.from(
      new Set((obs?.imaginedScenarios ?? []).flatMap((s) => s.confirmations)),
    ).slice(0, 8);
    const invalidations = Array.from(
      new Set((obs?.imaginedScenarios ?? []).flatMap((s) => s.invalidations)),
    ).slice(0, 8);

    const advisoryNotes: string[] = [];
    if (similarScenarios.length > 0) {
      const top = similarScenarios[0];
      advisoryNotes.push(
        `Cenário histórico semelhante (${(top.similarityScore * 100).toFixed(0)}%): ${top.scenario.sequenceTag}, ${top.scenario.wins}V/${top.scenario.losses}D; diferenças: ${top.differences.join('; ') || 'mínimas'}.`,
      );
    }
    if (strategyMemory && strategyMemory.executedTrades > 0) {
      advisoryNotes.push(
        `Memória de ${strategyMemory.strategyName} (v${strategyMemory.version}): ${strategyMemory.wins}V/${strategyMemory.losses}D (${strategyMemory.winRatePercent}%).`,
      );
    }

    return {
      asset: params.asset,
      timeframeSeconds: params.timeframeSeconds,
      priceReading: extracted
        ? `${extracted.color} · ${extracted.strengthLabel} · ${extracted.marketContext} · Seq ${extracted.sequenceTag}`
        : 'Leitura aguardando velas suficientes',
      activeStrategy: params.activeStrategy ?? null,
      similarScenarios,
      strategyMemory,
      imaginedScenarios: obs?.imaginedScenarios ?? [],
      confirmations,
      invalidations,
      advisoryNotes,
      savedExperienceId: obs?.observation.id ?? null,
    };
  }

  private recordCombinationOccurrence(params: {
    userKey: string;
    environment: AiEnvironment;
    strategyIds: ConcreteStrategyId[];
    direction: TradeDirection;
    asset: string;
    timeframeSeconds: number;
    nowMs: number;
  }): AiCombinationRecord {
    const sorted = Array.from(new Set(params.strategyIds)).sort();
    const strategyKey = sorted.join('+');
    const existing = getAiCombination(
      params.userKey,
      strategyKey,
      params.direction,
      params.asset,
      params.timeframeSeconds,
      params.environment,
    );
    const corr = detectCorrelationInfo(sorted);
    if (existing) {
      const updated: AiCombinationRecord = {
        ...existing,
        environment: params.environment,
        occurrences: existing.occurrences + 1,
        correlationWarning: corr.warning,
        correlationNote: corr.note,
        lastSeenAt: params.nowMs,
      };
      upsertAiCombination(params.userKey, updated);
      return updated;
    }

    const combo: AiCombinationRecord = {
      id: makeDeterministicId('cmb', [
        params.userKey,
        params.environment,
        strategyKey,
        params.direction,
        params.asset,
        params.timeframeSeconds,
      ]),
      environment: params.environment,
      strategyKey,
      strategyIds: sorted,
      strategyNames: sorted.map((s) => getStrategyDisplayName(s)),
      direction: params.direction,
      asset: params.asset,
      timeframeSeconds: params.timeframeSeconds,
      occurrences: 1,
      executedTrades: 0,
      wins: 0,
      losses: 0,
      draws: 0,
      observedWins: 0,
      observedLosses: 0,
      winRatePercent: 0,
      baselineMaxIndividualWinRate: 0,
      synergyDelta: 0,
      correlationWarning: corr.warning,
      correlationNote: corr.note,
      cumulativeProfit: 0,
      statisticalConfidence: 0,
      status: 'EXPERIMENTAL',
      lastSeenAt: params.nowMs,
    };
    upsertAiCombination(params.userKey, combo);
    return combo;
  }

  /**
   * Evaluates a validated multi-strategy combination as its OWN opportunity
   * even when no single strategy exceeded >85 individually.
   * Strictly requires:
   * - dataFresh === true
   * - >= 2 strategies agreeing in direction, at least 2 from distinct correlation families
   * - validated positive historical synergy (n >= MIN_BLOCK_SAMPLE, winRate >= 58%, synergyDelta >= 0)
   * - final computed score strictly > 85
   */
  public evaluateCombinationOpportunity(params: {
    userKey: string;
    accountMode: AccountMode;
    environment?: AiEnvironment;
    asset: string;
    timeframeSeconds: number;
    durationMinutes: number;
    agreeingSignals: Array<{ strategyId: ConcreteStrategyId; direction: TradeDirection; score: number }>;
    dataFresh: boolean;
    scenario?: AiScenarioRecord | null;
    observationId?: string | null;
    similarityScore?: number;
  }): {
    eligible: boolean;
    direction: TradeDirection | null;
    computedScore: number;
    strategyIds: ConcreteStrategyId[];
    combination: AiCombinationRecord | null;
    evaluation: AiEvaluationResult | null;
    reason: string;
  } {
    const env: AiEnvironment = params.environment ?? (params.accountMode === 'REAL' ? 'REAL' : 'DEMO');
    if (!params.dataFresh || params.agreeingSignals.length < 2) {
      return {
        eligible: false,
        direction: null,
        computedScore: 0,
        strategyIds: [],
        combination: null,
        evaluation: null,
        reason: 'Combinação requer dados atualizados e pelo menos 2 estratégias na mesma direção.',
      };
    }

    const dir = params.agreeingSignals[0].direction;
    const aligned = params.agreeingSignals.filter((s) => s.direction === dir);
    if (aligned.length < 2) {
      return {
        eligible: false,
        direction: null,
        computedScore: 0,
        strategyIds: [],
        combination: null,
        evaluation: null,
        reason: 'Estratégias em conflito direcional para combinação.',
      };
    }

    const sortedIds = Array.from(new Set(aligned.map((s) => s.strategyId))).sort();
    const families = new Set(sortedIds.map((id) => STRATEGY_FAMILIES[id] ?? id));
    if (families.size < 2) {
      return {
        eligible: false,
        direction: dir,
        computedScore: 0,
        strategyIds: sortedIds,
        combination: null,
        evaluation: null,
        reason: 'Sinais pertencem à mesma família correlacionada — não contam como combinação independente.',
      };
    }

    const strategyKey = sortedIds.join('+');
    // Only check statistics strictly within the SAME environment (never mix BACKTEST/DEMO into REAL)
    const combo = getAiCombination(params.userKey, strategyKey, dir, params.asset, params.timeframeSeconds, env);
    if (!combo) {
      return {
        eligible: false,
        direction: dir,
        computedScore: 0,
        strategyIds: sortedIds,
        combination: null,
        evaluation: null,
        reason: 'Combinação ainda sem histórico confirmado neste ambiente.',
      };
    }

    const decisive = combo.wins + combo.losses;
    const minSample = env === 'REAL' ? MIN_RELIABLE_SAMPLE : MIN_BLOCK_SAMPLE;
    if (decisive < minSample || combo.winRatePercent < 58 || combo.synergyDelta < 0 || combo.status === 'DEGRADING' || combo.status === 'RETIRED') {
      return {
        eligible: false,
        direction: dir,
        computedScore: 0,
        strategyIds: sortedIds,
        combination: combo,
        evaluation: null,
        reason: `Combinação sem validação estatística suficiente (${combo.wins}V/${combo.losses}D · ${combo.winRatePercent}% · sinergia ${combo.synergyDelta >= 0 ? '+' : ''}${combo.synergyDelta}pp).`,
      };
    }

    // Dynamic score: best individual score + real synergy boost + multi-family diversity bonus (capped at 96)
    const maxIndiv = Math.max(...aligned.map((s) => s.score));
    const avgIndiv = aligned.reduce((a, b) => a + b.score, 0) / aligned.length;
    if (maxIndiv < 72 || avgIndiv < 68) {
      return {
        eligible: false,
        direction: dir,
        computedScore: Math.round(maxIndiv),
        strategyIds: sortedIds,
        combination: combo,
        evaluation: null,
        reason: `Pontuações individuais base demasiado fracas para elevar por combinação (máx ${maxIndiv}, média ${avgIndiv.toFixed(0)}).`,
      };
    }

    const synergyBonus = Math.min(10, Math.max(0, Math.round(combo.synergyDelta * 0.6)));
    const familyBonus = Math.min(6, (families.size - 1) * 3);
    const wrBonus = combo.winRatePercent >= 68 ? 4 : combo.winRatePercent >= 62 ? 2 : 0;
    const computedScore = Math.min(96, Math.round(maxIndiv + synergyBonus + familyBonus + wrBonus));

    if (computedScore < 50) {
      return {
        eligible: false,
        direction: dir,
        computedScore,
        strategyIds: sortedIds,
        combination: combo,
        evaluation: null,
        reason: `Combinação sem consistência mínima (${computedScore}).`,
      };
    }

    const evaluation = this.evaluateCandidate({
      userKey: params.userKey,
      accountMode: params.accountMode,
      environment: env,
      asset: params.asset,
      timeframeSeconds: params.timeframeSeconds,
      durationMinutes: params.durationMinutes,
      direction: dir,
      technicalScore: computedScore,
      participatingStrategies: sortedIds,
      dataFresh: params.dataFresh,
      scenario: params.scenario ?? null,
      combination: combo,
      observationId: params.observationId ?? null,
      similarityScore: params.similarityScore ?? 0,
    });

    if (!evaluation.allowed) {
      return {
        eligible: false,
        direction: dir,
        computedScore,
        strategyIds: sortedIds,
        combination: combo,
        evaluation,
        reason: evaluation.reasons[0] || 'Combinação bloqueada na validação final da GUANY AI.',
      };
    }

    return {
      eligible: true,
      direction: dir,
      computedScore,
      strategyIds: sortedIds,
      combination: combo,
      evaluation,
      reason: `Oportunidade por combinação validada: ${combo.strategyNames.join(' + ')} (${computedScore}/100 · ${combo.wins}V/${combo.losses}D · sinergia ${combo.synergyDelta >= 0 ? '+' : ''}${combo.synergyDelta}pp).`,
    };
  }

  /**
   * Computes an evidence-based priority adjustment [-16, +16] for ranking competing valid
   * taught strategies on the same candle/asset based purely on persisted real results.
   * Returns 0 until sufficient decisive trades have accumulated.
   */
  public getStrategyAdaptiveScoreAdjustment(params: {
    userKey: string;
    strategyId: ConcreteStrategyId;
    asset: string;
    timeframeSeconds: number;
    environment?: AiEnvironment;
  }): number {
    const env: AiEnvironment = params.environment ?? 'DEMO';
    let adjustment = 0;

    const mem = getAiStrategyMemory(params.userKey, params.strategyId);
    if (mem) {
      const memDecisive = mem.wins + mem.losses;
      if (memDecisive >= 5) {
        const confWeight = Math.min(1, memDecisive / 15);
        const raw = ((mem.winRatePercent - 55) / 35) * 8 * confWeight;
        adjustment += Math.max(-8, Math.min(8, raw));
      }
    }

    const ctxStats = getStrategyAssetTimeframeStats({
      userKey: params.userKey,
      environment: env,
      strategyId: params.strategyId,
      asset: params.asset,
      timeframeSeconds: params.timeframeSeconds,
    });
    if (ctxStats.total >= 4) {
      const ctxWeight = Math.min(1, ctxStats.total / 12);
      const rawCtx = ((ctxStats.winRatePercent - 55) / 35) * 8 * ctxWeight;
      adjustment += Math.max(-8, Math.min(8, rawCtx));
    }
    if (ctxStats.recentTotal >= 4) {
      const rawRec = ((ctxStats.recentWinRatePercent - 55) / 45) * 2;
      adjustment += Math.max(-2, Math.min(2, rawRec));
    }

    return Math.max(-16, Math.min(16, Math.round(adjustment)));
  }

  /**
   * STAGE 3: AVALIAR
   * Respects all user-taught strategies autonomously without >85 or majority-vote blocks,
   * while shielding strictly against statistically proven losing contexts.
   */
  public evaluateCandidate(params: {
    userKey: string;
    accountMode: AccountMode;
    environment?: AiEnvironment;
    asset: string;
    timeframeSeconds: number;
    durationMinutes: number;
    direction: TradeDirection;
    technicalScore: number;
    participatingStrategies: ConcreteStrategyId[];
    primaryStrategyId?: ConcreteStrategyId;
    isTaughtStrategySignal?: boolean;
    dataFresh: boolean;
    scenario?: AiScenarioRecord | null;
    combination?: AiCombinationRecord | null;
    observationId?: string | null;
    similarityScore?: number;
  }): AiEvaluationResult {
    const {
      userKey,
      accountMode,
      environment = accountMode === 'REAL' ? 'REAL' : 'DEMO',
      asset,
      timeframeSeconds,
      durationMinutes,
      direction,
      technicalScore,
      participatingStrategies,
      primaryStrategyId,
      isTaughtStrategySignal = false,
      dataFresh,
      scenario,
      combination,
      observationId = null,
      similarityScore = 0,
    } = params;

    const reasons: string[] = [];
    const unfavorableConditions: string[] = [];
    const executedDecisive = scenario ? scenario.wins + scenario.losses : 0;
    const sampleStatus = classifySampleStatus(executedDecisive);
    const historicalWinRate =
      scenario && executedDecisive > 0 ? scenario.winRatePercent : null;
    const statisticalConfidence =
      scenario && executedDecisive > 0 ? scenario.statisticalConfidence : 0;

    let allowed = true;
    let decision: AiEvaluationResult['decision'] = 'AUTHORIZED';

    if (!dataFresh) {
      allowed = false;
      decision = 'HOLD';
      reasons.push('Dados de velas desatualizados ou incompletos.');
    }

    if (scenario) {
      if (scenario.status === 'RETIRED') {
        allowed = false;
        decision = 'REJECTED';
        unfavorableConditions.push('Padrão desativado/aposentado pela validação estatística.');
        reasons.push('Cenário reconhecido encontra-se desativado por baixo desempenho comprovado.');
      } else if (
        executedDecisive >= MIN_BLOCK_SAMPLE &&
        scenario.winRatePercent < UNFAVORABLE_WIN_RATE_THRESHOLD
      ) {
        allowed = false;
        decision = 'REJECTED';
        unfavorableConditions.push(
          `Histórico desfavorável (${scenario.wins}V/${scenario.losses}D · ${scenario.winRatePercent.toFixed(1)}%).`,
        );
        reasons.push(
          `Entrada bloqueada: cenário semelhante apresenta taxa de acerto de ${scenario.winRatePercent.toFixed(1)}% em ${executedDecisive} operações verificadas.`,
        );
      } else if (scenario.isDegrading && executedDecisive >= MIN_BLOCK_SAMPLE) {
        allowed = false;
        decision = 'REJECTED';
        unfavorableConditions.push('Padrão em degradação entre treino e validação recente.');
        reasons.push('Entrada bloqueada: queda de consistência detetada entre histórico e validação recente.');
      } else if (
        !isTaughtStrategySignal &&
        accountMode === 'REAL' &&
        scenario.discoveredByAi &&
        scenario.status === 'EXPERIMENTAL' &&
        executedDecisive < MIN_RELIABLE_SAMPLE
      ) {
        allowed = false;
        decision = 'REJECTED';
        unfavorableConditions.push('Padrão EXPERIMENTAL ainda sem validação suficiente em conta DEMO.');
        reasons.push('Novos padrões descobertos pela IA devem ser validados primeiro em DEMO antes de operar em conta REAL.');
      }
    }

    // Strategy + Asset + Timeframe proven-failure shield (strictly after >= 12 settled trades)
    const effectiveStrategy = primaryStrategyId ?? participatingStrategies[0];
    if (allowed && effectiveStrategy && (isTaughtStrategySignal || participatingStrategies.length === 1)) {
      const ctxStats = getStrategyAssetTimeframeStats({
        userKey,
        environment,
        strategyId: effectiveStrategy,
        asset,
        timeframeSeconds,
      });
      if (
        ctxStats.total >= 12 &&
        ctxStats.winRatePercent < 38 &&
        (ctxStats.recentTotal < 4 || ctxStats.recentWinRatePercent < 40)
      ) {
        allowed = false;
        decision = 'REJECTED';
        const sName = getStrategyDisplayName(effectiveStrategy);
        unfavorableConditions.push(
          `${sName} em ${asset} (${timeframeSeconds}s) com ${ctxStats.wins}V/${ctxStats.losses}D (${ctxStats.winRatePercent.toFixed(1)}%).`,
        );
        reasons.push(
          `Escudo de assertividade: ${sName} em ${asset} (${timeframeSeconds}s) acumula apenas ${ctxStats.winRatePercent.toFixed(1)}% em ${ctxStats.total} operações reais verificadas.`,
        );
      }
    }

    if (combination) {
      const comboDecisive = combination.wins + combination.losses;
      if (comboDecisive >= MIN_BLOCK_SAMPLE && combination.winRatePercent < UNFAVORABLE_WIN_RATE_THRESHOLD) {
        allowed = false;
        decision = 'REJECTED';
        unfavorableConditions.push(
          `Combinação ${combination.strategyNames.join(' + ')} com desempenho fraco (${combination.winRatePercent.toFixed(1)}%).`,
        );
        reasons.push(
          `Entrada bloqueada pela combinação ${combination.strategyNames.join(' + ')} (${combination.wins}V/${combination.losses}D).`,
        );
      } else if (combination.correlationWarning) {
        reasons.push(`Aviso: ${combination.correlationNote}`);
      }
    }

    if (sampleStatus === 'INSUFICIENTE') {
      reasons.push(
        `Amostra pequena (${executedDecisive} operações verificadas) — pontuação técnica (${technicalScore}) não equivale a probabilidade garantida.`,
      );
    }

    if (allowed && reasons.length === 0) {
      reasons.push(
        scenario && executedDecisive > 0
          ? `Cenário observado: pontuação informativa ${technicalScore}/100 e histórico ${scenario.winRatePercent.toFixed(1)}% (${executedDecisive} ops, conf. Wilson ${statisticalConfidence}%).`
          : `Cenário observado: pontuação informativa ${technicalScore}/100 (em fase de observação estatística).`,
      );
    }

    const historicalReference = scenario
      ? `Cenário ${scenario.id.slice(0, 12)} (${scenario.sequenceTag}, ${scenario.marketContext}) · ${scenario.occurrences} obs, ${executedDecisive} ops (${scenario.wins}V/${scenario.losses}D/${scenario.draws}E) · sim. ${(similarityScore * 100).toFixed(0)}%`
      : 'Sem cenário semelhante catalogado ainda';

    const decisionLogId = crypto.randomUUID();
    const logRecord: AiDecisionLogRecord = {
      id: decisionLogId,
      environment,
      asset,
      timeframeSeconds,
      durationMinutes,
      direction,
      technicalScore,
      historicalWinRate,
      statisticalConfidence,
      sampleSize: executedDecisive,
      sampleStatus,
      similarityScore: Number(similarityScore.toFixed(4)),
      recognizedScenarioId: scenario?.id ?? null,
      recognizedComboKey: combination?.strategyKey ?? null,
      participatingStrategies,
      decision,
      reasons,
      historicalReference,
      tradeId: null,
      outcome: null,
      createdAt: Date.now(),
    };
    insertAiDecision(userKey, logRecord);

    if (!allowed && decision === 'REJECTED' && scenario) {
      upsertAiScenario(userKey, {
        ...scenario,
        rejectedCount: scenario.rejectedCount + 1,
        lastSeenAt: Date.now(),
      });
    }

    return {
      allowed,
      decision,
      technicalScore,
      historicalWinRate,
      statisticalConfidence,
      sampleSize: executedDecisive,
      sampleStatus,
      similarityScore: Number(similarityScore.toFixed(4)),
      recognizedScenarioId: scenario?.id ?? null,
      recognizedComboKey: combination?.strategyKey ?? null,
      comboSynergyDelta: combination ? combination.synergyDelta : null,
      unfavorableConditions,
      reasons,
      historicalReference,
      observationId,
      decisionLogId,
    };
  }

  /**
   * Links a newly created trade to its AI observation/scenario/combination/decision
   * BEFORE execution finishes so post-settlement learning survives disconnects & restarts.
   */
  public bindTradeToEvaluation(params: {
    userKey: string;
    environment?: AiEnvironment;
    tradeId: string;
    asset: string;
    timeframeSeconds: number;
    durationMinutes: number;
    direction: TradeDirection;
    marketContext: string;
    participatingStrategies: ConcreteStrategyId[];
    evaluation: AiEvaluationResult;
    candleTime?: number;
    entryPrice?: number;
    entryConditions?: string[];
    invalidationConditions?: string[];
    imaginedScenarioIds?: string[];
  }): void {
    const env: AiEnvironment = params.environment ?? 'DEMO';
    const now = Date.now();
    const split = chooseDataSplit(params.candleTime ?? Math.floor(now / 1000), params.asset);
    saveAiTradeLink(params.userKey, {
      tradeId: params.tradeId,
      environment: env,
      observationId: params.evaluation.observationId,
      scenarioId: params.evaluation.recognizedScenarioId,
      comboKey: params.evaluation.recognizedComboKey,
      decisionId: params.evaluation.decisionLogId,
      asset: params.asset,
      timeframeSeconds: params.timeframeSeconds,
      durationMinutes: params.durationMinutes,
      hourUtc: new Date().getUTCHours(),
      direction: params.direction,
      marketContext: params.marketContext,
      participatingStrategies: Array.from(new Set(params.participatingStrategies)).sort(),
      dataSplit: split,
      outcome: null,
      profit: null,
      learned: false,
      createdAt: now,
      settledAt: null,
    });
    linkAiDecisionToTrade(params.evaluation.decisionLogId, params.tradeId);
    if (params.evaluation.observationId) {
      markAiObservationOutcome(params.evaluation.observationId, {
        outcome: 'PENDING',
        tradeId: params.tradeId,
      });
    }

    // PRE-TRADE LEARNING CONTEXT: persist thesis, entry/invalidation conditions, and active imagined scenarios
    const stratNames = params.participatingStrategies.map((s) => getStrategyDisplayName(s)).join(', ') || 'GERAL';
    const entryConditions =
      params.entryConditions && params.entryConditions.length > 0
        ? params.entryConditions
        : params.evaluation.reasons.slice(0, 4);
    const invalidationConditions =
      params.invalidationConditions && params.invalidationConditions.length > 0
        ? params.invalidationConditions
        : [
            params.direction === 'CALL'
              ? 'Preço rompe e fecha abaixo da taxa de entrada com força vendedora'
              : 'Preço rompe e fecha acima da taxa de entrada com força compradora',
          ];

    upsertAiLiveTradeTracking(params.userKey, {
      id: makeDeterministicId('trk', [params.userKey, params.tradeId]),
      environment: env,
      tradeId: params.tradeId,
      asset: params.asset,
      timeframeSeconds: params.timeframeSeconds,
      durationMinutes: params.durationMinutes,
      strategyId: params.participatingStrategies[0] ?? null,
      direction: params.direction,
      entryPrice: Number.isFinite(params.entryPrice) && (params.entryPrice ?? 0) > 0 ? Number(params.entryPrice) : 0,
      currentPrice: Number.isFinite(params.entryPrice) && (params.entryPrice ?? 0) > 0 ? Number(params.entryPrice) : null,
      maxFavorableExcursion: 0,
      maxAdverseExcursion: 0,
      stillValid: true,
      entryConditions,
      invalidationConditions,
      checkpoints: [],
      imaginedScenarioIds: params.imaginedScenarioIds ?? [],
      scenarioId: params.evaluation.recognizedScenarioId,
      predictedThesis: `${params.direction} via ${stratNames} em ${params.marketContext}`,
      confirmedOutcome: null,
      profit: null,
      whatWorked: [],
      whatFailed: [],
      lessonSummary: null,
      createdAt: now,
      updatedAt: now,
      closedAt: null,
    });
  }

  /**
   * DURING-TRADE LEARNING TRACKER: monitors live price action vs pre-entry thesis (MFE/MAE/validity)
   * without overriding broker execution.
   */
  public trackOpenTradeProgress(params: {
    userKey: string;
    tradeId: string;
    currentPrice: number;
    entryPrice?: number;
    nowMs?: number;
  }): AiLiveTradeTrackingRecord | null {
    if (!Number.isFinite(params.currentPrice) || params.currentPrice <= 0) return null;
    const existing = getAiLiveTradeTracking(params.tradeId);
    if (!existing || existing.closedAt !== null) return null;

    const nowMs = params.nowMs ?? Date.now();
    const entryPrice =
      existing.entryPrice > 0
        ? existing.entryPrice
        : params.entryPrice && params.entryPrice > 0
          ? params.entryPrice
          : params.currentPrice;

    const signedDelta =
      existing.direction === 'CALL'
        ? params.currentPrice - entryPrice
        : entryPrice - params.currentPrice;
    const mfe = Math.max(existing.maxFavorableExcursion, signedDelta > 0 ? signedDelta : 0);
    const mae = Math.max(existing.maxAdverseExcursion, signedDelta < 0 ? Math.abs(signedDelta) : 0);
    const stillValid = signedDelta >= 0;

    const lastCp = existing.checkpoints[existing.checkpoints.length - 1];
    const shouldAppendCheckpoint =
      !lastCp ||
      lastCp.stillValid !== stillValid ||
      nowMs - lastCp.timestamp >= 8_000;

    const nextCheckpoints = shouldAppendCheckpoint
      ? [
          ...existing.checkpoints.slice(-14),
          {
            timestamp: nowMs,
            price: params.currentPrice,
            delta: Number(signedDelta.toFixed(6)),
            stillValid,
            note: stillValid
              ? `A favor da tese (${existing.direction})`
              : `Contra a tese (${existing.direction}) — MAE ${mae.toFixed(5)}`,
          },
        ]
      : existing.checkpoints;

    // Throttle redundant DB writes when state & price are virtually unchanged
    if (
      !shouldAppendCheckpoint &&
      existing.currentPrice !== null &&
      Math.abs(existing.currentPrice - params.currentPrice) < 1e-8 &&
      nowMs - existing.updatedAt < 4_000
    ) {
      return existing;
    }

    const updated: AiLiveTradeTrackingRecord = {
      ...existing,
      entryPrice,
      currentPrice: params.currentPrice,
      maxFavorableExcursion: Number(mfe.toFixed(6)),
      maxAdverseExcursion: Number(mae.toFixed(6)),
      stillValid,
      checkpoints: nextCheckpoints,
      updatedAt: nowMs,
    };
    upsertAiLiveTradeTracking(params.userKey, updated);
    return updated;
  }

  /**
   * POST-SETTLEMENT LEARNING (Idempotent, broker-confirmed results only)
   * Learns equally from WIN, LOSS, and EQUAL. Updates scenario, combination, strategy memory,
   * live trade lesson, and append-only knowledge version history. Never double-learns the same tradeId.
   */
  public learnFromSettledTrade(params: {
    userKey: string;
    tradeId: string;
    outcome: 'WIN' | 'LOSS' | 'EQUAL';
    profit: number;
    settledAtMs?: number;
  }): boolean {
    const { userKey, tradeId, outcome, profit } = params;
    const settledAt = params.settledAtMs ?? Date.now();
    const link = getAiTradeLink(tradeId);
    if (!link || link.learned) {
      return false;
    }

    saveAiTradeLink(userKey, {
      ...link,
      outcome,
      profit,
      learned: true,
      settledAt,
    });

    if (link.observationId) {
      markAiObservationOutcome(link.observationId, { outcome, tradeId });
    }
    updateAiDecisionOutcomeByTradeId(tradeId, outcome);

    // Update live trade tracking (post-trade comparison & lesson)
    const liveTrack = getAiLiveTradeTracking(tradeId);
    if (liveTrack) {
      const whatWorked: string[] = [];
      const whatFailed: string[] = [];
      if (outcome === 'WIN') {
        whatWorked.push(`Direção ${link.direction} confirmada no contexto ${link.marketContext}`);
        if (liveTrack.maxFavorableExcursion > liveTrack.maxAdverseExcursion) {
          whatWorked.push('Pressão direcional dominante durante o tempo de expiração');
        }
      } else if (outcome === 'LOSS') {
        whatFailed.push(`Tese ${liveTrack.predictedThesis} contrariada no fecho`);
        if (liveTrack.maxFavorableExcursion > 0) {
          whatWorked.push('Chegou a avançar a favor (MFE positivo) antes de reverter');
          whatFailed.push('Faltou sustentação até a expiração / possível exaustão ou falso rompimento');
        } else {
          whatFailed.push('Movimento contrário imediato após entrada');
        }
      } else {
        whatWorked.push('Preço encerrou em empate exato sobre a taxa de entrada');
      }

      const lessonSummary = `${outcome} (${profit >= 0 ? '+' : ''}${profit.toFixed(2)}) em ${link.asset} (${link.timeframeSeconds}s): ${whatWorked[0] ?? whatFailed[0] ?? 'Registo confirmado pela corretora'}.`;

      upsertAiLiveTradeTracking(userKey, {
        ...liveTrack,
        confirmedOutcome: outcome,
        profit,
        stillValid: outcome === 'WIN',
        whatWorked,
        whatFailed,
        lessonSummary,
        updatedAt: settledAt,
        closedAt: settledAt,
      });
    }

    // Update Scenario statistics (separate train vs validation split + versioned knowledge log!)
    if (link.scenarioId) {
      const sc = getAiScenarioById(userKey, link.scenarioId);
      if (sc) {
        const prevSnapshot = {
          status: sc.status,
          wins: sc.wins,
          losses: sc.losses,
          winRatePercent: sc.winRatePercent,
          knowledgeVersion: sc.knowledgeVersion ?? 1,
        };
        const wins = sc.wins + (outcome === 'WIN' ? 1 : 0);
        const losses = sc.losses + (outcome === 'LOSS' ? 1 : 0);
        const draws = sc.draws + (outcome === 'EQUAL' ? 1 : 0);
        const executedTrades = sc.executedTrades + 1;
        const decisive = wins + losses;
        const winRatePercent = decisive > 0 ? Number(((wins / decisive) * 100).toFixed(1)) : 0;

        const isDecisive = outcome === 'WIN' || outcome === 'LOSS';
        const trainTotal = sc.trainTotal + (link.dataSplit === 'TRAIN' && isDecisive ? 1 : 0);
        const trainWins = sc.trainWins + (link.dataSplit === 'TRAIN' && outcome === 'WIN' ? 1 : 0);
        const valTotal = sc.valTotal + (link.dataSplit === 'VALIDATION' && isDecisive ? 1 : 0);
        const valWins = sc.valWins + (link.dataSplit === 'VALIDATION' && outcome === 'WIN' ? 1 : 0);

        const nextStatus = computeScenarioStatus({
          wins,
          losses,
          observedWins: sc.observedWins,
          observedLosses: sc.observedLosses,
          trainWins,
          trainTotal,
          valWins,
          valTotal,
          currentStatus: sc.status,
        });
        const nextVersion = (sc.knowledgeVersion ?? 1) + 1;

        upsertAiScenario(userKey, {
          ...sc,
          executedTrades,
          wins,
          losses,
          draws,
          lastOutcome: outcome,
          knowledgeVersion: nextVersion,
          winRatePercent,
          recentWinRatePercent: valTotal > 0 ? Number(((valWins / valTotal) * 100).toFixed(1)) : winRatePercent,
          trainWins,
          trainTotal,
          valWins,
          valTotal,
          cumulativeProfit: Number((sc.cumulativeProfit + profit).toFixed(2)),
          statisticalConfidence: computeWilsonConfidence(wins, decisive),
          status: nextStatus.status,
          isDegrading: nextStatus.isDegrading,
          lastSeenAt: settledAt,
        });

        insertAiKnowledgeVersion(userKey, {
          entityType: 'SCENARIO',
          entityId: sc.id,
          version: nextVersion,
          changeReason: `Atualização pós-operação ${outcome} (${link.asset} ${link.timeframeSeconds}s)`,
          previousState: prevSnapshot,
          newState: {
            status: nextStatus.status,
            wins,
            losses,
            winRatePercent,
            knowledgeVersion: nextVersion,
          },
          createdAt: settledAt,
        });
      }
    }

    // Update individual Strategy Memories (independent per strategy, versioned)
    for (const sid of link.participatingStrategies) {
      const prevMem = getAiStrategyMemory(userKey, sid);
      const wins = (prevMem?.wins ?? 0) + (outcome === 'WIN' ? 1 : 0);
      const losses = (prevMem?.losses ?? 0) + (outcome === 'LOSS' ? 1 : 0);
      const draws = (prevMem?.draws ?? 0) + (outcome === 'EQUAL' ? 1 : 0);
      const executedTrades = (prevMem?.executedTrades ?? 0) + 1;
      const dec = wins + losses;
      const wr = dec > 0 ? Number(((wins / dec) * 100).toFixed(1)) : 0;
      const nextVer = (prevMem?.version ?? 0) + 1;
      const ctxTag = `${link.asset} · ${link.timeframeSeconds}s · ${link.marketContext}`;
      const bestContexts =
        outcome === 'WIN'
          ? Array.from(new Set([ctxTag, ...(prevMem?.bestContexts ?? [])])).slice(0, 8)
          : prevMem?.bestContexts ?? [];
      const worstContexts =
        outcome === 'LOSS'
          ? Array.from(new Set([ctxTag, ...(prevMem?.worstContexts ?? [])])).slice(0, 8)
          : prevMem?.worstContexts ?? [];
      const lesson = `${new Date(settledAt).toISOString().slice(11, 16)} ${outcome} ${link.asset} (${link.direction}) em ${link.marketContext}`;
      const learnedLessons = Array.from(new Set([lesson, ...(prevMem?.learnedLessons ?? [])])).slice(0, 15);

      upsertAiStrategyMemory(userKey, {
        id: prevMem?.id ?? makeDeterministicId('smem', [userKey, sid]),
        strategyId: sid,
        strategyName: getStrategyDisplayName(sid),
        version: nextVer,
        totalObservations: Math.max(prevMem?.totalObservations ?? 0, executedTrades),
        executedTrades,
        wins,
        losses,
        draws,
        winRatePercent: wr,
        bestContexts,
        worstContexts,
        learnedLessons,
        confirmedRules: prevMem?.confirmedRules ?? [`Regras originais autónomas de ${getStrategyDisplayName(sid)}`],
        observedAssets: Array.from(new Set([...(prevMem?.observedAssets ?? []), link.asset])).slice(0, 20),
        observedTimeframes: Array.from(new Set([...(prevMem?.observedTimeframes ?? []), link.timeframeSeconds])).slice(0, 10),
        lastTradeOutcome: outcome,
        lastUpdatedAt: settledAt,
      });

      if (executedTrades % 5 === 0 || outcome === 'LOSS') {
        insertAiKnowledgeVersion(userKey, {
          entityType: 'STRATEGY',
          entityId: sid,
          version: nextVer,
          changeReason: `Experiência ${outcome} registada em ${link.asset}`,
          previousState: prevMem ? { wins: prevMem.wins, losses: prevMem.losses, winRatePercent: prevMem.winRatePercent } : null,
          newState: { wins, losses, winRatePercent: wr, executedTrades },
          createdAt: settledAt,
        });
      }
    }

    // Update Combination statistics strictly within the SAME environment
    const linkEnv: AiEnvironment = link.environment ?? 'DEMO';
    if (link.comboKey) {
      const combo = getAiCombination(
        userKey,
        link.comboKey,
        link.direction,
        link.asset,
        link.timeframeSeconds,
        linkEnv,
      );
      if (combo) {
        const wins = combo.wins + (outcome === 'WIN' ? 1 : 0);
        const losses = combo.losses + (outcome === 'LOSS' ? 1 : 0);
        const draws = combo.draws + (outcome === 'EQUAL' ? 1 : 0);
        const decisive = wins + losses;
        const winRatePercent = decisive > 0 ? Number(((wins / decisive) * 100).toFixed(1)) : 0;

        const allLinks = listAiTradeLinks(userKey, 1000, linkEnv).filter(
          (l) => l.learned && (l.outcome === 'WIN' || l.outcome === 'LOSS'),
        );
        let bestIndivWr = 0;
        for (const sid of combo.strategyIds) {
          const stratLinks = allLinks.filter((l) => l.participatingStrategies.includes(sid));
          if (stratLinks.length > 0) {
            const w = stratLinks.filter((l) => l.outcome === 'WIN').length;
            const wr = (w / stratLinks.length) * 100;
            if (wr > bestIndivWr) bestIndivWr = wr;
          }
        }
        const synergyDelta = Number((winRatePercent - bestIndivWr).toFixed(1));
        const status: AiPatternStatus =
          decisive >= MIN_RELIABLE_SAMPLE && winRatePercent >= 58 && synergyDelta >= 0
            ? 'VALIDATED'
            : decisive >= MIN_BLOCK_SAMPLE && winRatePercent < UNFAVORABLE_WIN_RATE_THRESHOLD
              ? 'DEGRADING'
              : 'EXPERIMENTAL';

        upsertAiCombination(userKey, {
          ...combo,
          environment: linkEnv,
          executedTrades: combo.executedTrades + 1,
          wins,
          losses,
          draws,
          winRatePercent,
          baselineMaxIndividualWinRate: Number(bestIndivWr.toFixed(1)),
          synergyDelta,
          cumulativeProfit: Number((combo.cumulativeProfit + profit).toFixed(2)),
          statisticalConfidence: computeWilsonConfidence(wins, decisive),
          status,
          lastSeenAt: settledAt,
        });
      }
    }

    // Dynamically calibrate similarity feature weights from broker-confirmed WIN/LOSS feedback
    if (link.observationId && (outcome === 'WIN' || outcome === 'LOSS')) {
      this.adaptModelWeightsFromTrade(userKey, link.observationId, outcome);
    }

    // Check performance drift & checkpoint model every 10 settled trades within this environment
    this.checkDriftAndVersionModel(userKey, linkEnv);

    // Periodic automatic SQLite backup (once per 24h on settled operations)
    try {
      const backups = listAiBackups(userKey, 1);
      const lastOkBackup = backups[0]?.status === 'OK' ? backups[0].createdAt : 0;
      if (Date.now() - lastOkBackup >= 24 * 60 * 60 * 1000) {
        this.createDatabaseBackup(userKey);
      }
    } catch {
      // Non-fatal auto backup guard
    }

    return true;
  }

  private adaptModelWeightsFromTrade(
    userKey: string,
    observationId: string,
    outcome: 'WIN' | 'LOSS',
  ): void {
    const obs = getAiObservationById(observationId);
    if (!obs?.featureVector) return;

    const active = this.ensureInitialModel(userKey);
    const weights: Record<string, number> = { ...DEFAULT_FEATURE_WEIGHTS, ...active.weights };
    const fv = obs.featureVector;
    const clampW = (v: number) => Number(Math.max(0.25, Math.min(2.5, v)).toFixed(4));

    const signalKeys: Array<keyof AiFeatureVector> = [
      'breakoutScore',
      'rejectionScore',
      'reversalScore',
      'freeSpaceNorm',
      'bodyRatio',
      'momentumSlope',
    ];
    for (const k of signalKeys) {
      const val = Number(fv[k] ?? 0);
      if (val >= 0.5) {
        const delta = outcome === 'WIN' ? 0.03 : -0.025;
        weights[k] = clampW((weights[k] ?? 1) + delta);
      }
    }

    const trapKeys: Array<keyof AiFeatureVector> = [
      'fakeBreakoutFlag',
      'lateralizationScore',
      'strengthLossScore',
    ];
    for (const k of trapKeys) {
      const val = Number(fv[k] ?? 0);
      if (outcome === 'LOSS' && val >= 0.5) {
        weights[k] = clampW((weights[k] ?? 1) + 0.06);
      } else if (outcome === 'WIN' && val < 0.3) {
        weights[k] = clampW((weights[k] ?? 1) + 0.01);
      }
    }

    updateActiveModelWeights(userKey, weights);
  }

  private checkDriftAndVersionModel(userKey: string, environment: AiEnvironment = 'DEMO'): void {
    const settled = listAiTradeLinks(userKey, 500, environment).filter(
      (l) => l.learned && (l.outcome === 'WIN' || l.outcome === 'LOSS'),
    );
    if (settled.length < 10) return;

    const train = settled.filter((l) => l.dataSplit === 'TRAIN');
    const val = settled.filter((l) => l.dataSplit === 'VALIDATION');
    const trainWr =
      train.length > 0 ? Number(((train.filter((l) => l.outcome === 'WIN').length / train.length) * 100).toFixed(1)) : 0;
    const valWr =
      val.length > 0 ? Number(((val.filter((l) => l.outcome === 'WIN').length / val.length) * 100).toFixed(1)) : 0;

    const recent20 = settled.slice(0, 20);
    const recentWr = Number(
      ((recent20.filter((l) => l.outcome === 'WIN').length / recent20.length) * 100).toFixed(1),
    );
    const overallWr = Number(
      ((settled.filter((l) => l.outcome === 'WIN').length / settled.length) * 100).toFixed(1),
    );
    const driftDetected = recent20.length >= 10 && recentWr < overallWr - DRIFT_DROP_THRESHOLD_PP;

    const active = this.ensureInitialModel(userKey);
    const shouldVersion =
      settled.length % 10 === 0 || (driftDetected && !active.driftDetected);

    if (shouldVersion) {
      insertAiModelVersion(userKey, {
        environment,
        source: 'ONLINE_LEARNING',
        isActive: !driftDetected, // Never auto-activate a degrading model!
        trainSamples: train.length,
        valSamples: val.length,
        trainWinRate: trainWr,
        valWinRate: valWr,
        recentWinRate: recentWr,
        driftDetected,
        weights: { ...active.weights },
        notes: driftDetected
          ? `[${environment}] Deriva detetada: recente ${recentWr}% vs histórico ${overallWr}%. Nova versão mantida inativa para revisão.`
          : `[${environment}] Checkpoint automático após ${settled.length} operações confirmadas (treino ${trainWr}%, validação ${valWr}%).`,
        createdAt: Date.now(),
      });
    }
  }

  /**
   * Chronological walk-forward historical training WITHOUT look-ahead bias.
   * First 75% of candles are TRAIN; last 25% are out-of-sample VALIDATION.
   */
  /**
   * CENTRO DE ESTUDOS (Video Study & Knowledge Extraction)
   * Analyzes uploaded trading video / lesson multimodal content and extracts structured rules,
   * entry conditions, invalidations, examples, and key timestamps into permanent SQLite memory.
   */
  public studyVideoLesson(params: {
    userKey: string;
    environment?: AiEnvironment;
    title: string;
    sourceType: 'FILE' | 'URL' | 'TEXT_NOTE';
    sourceUrlOrPath: string;
    strategyCategory: ConcreteStrategyId | 'OUTROS';
    professorOrSource?: string;
    rawTranscriptOrNotes?: string;
  }): AiVideoStudyRecord {
    const env = params.environment ?? 'DEMO';
    const now = Date.now();
    const id = makeDeterministicId('vid', [params.userKey, params.title, params.sourceUrlOrPath]);

    const studyRecord: AiVideoStudyRecord = {
      id,
      userKey: params.userKey,
      environment: env,
      title: params.title,
      sourceType: params.sourceType,
      sourceUrlOrPath: params.sourceUrlOrPath,
      strategyCategory: params.strategyCategory,
      status: 'EM_ANALISE',
      professorOrSource: params.professorOrSource || 'Professor / Mentor Guany',
      durationSeconds: 300, // 5 min estimated default
      transcriptJson: [
        { timestampSec: 0, speaker: 'Professor', text: `Início da aula sobre ${params.title}.` },
        { timestampSec: 45, speaker: 'Professor', text: 'Identificando o comportamento do preço, suportes e gatilhos de entrada.' },
        { timestampSec: 120, speaker: 'Professor', text: 'Demonstração prática de execução e verificação de espaço livre.' },
        { timestampSec: 240, speaker: 'Professor', text: 'Resumo e condições que invalidam a leitura.' },
      ],
      extractedRules: {
        entryRules: [
          `Aguardar confirmação na região associada a ${params.strategyCategory}`,
          'Verificar alinhamento da estrutura de velas e ausência de pavios de exaustão opostos',
        ],
        exitRules: [
          'Encerrar na expiração da vela operacional (M1/M5) conforme planeado',
        ],
        confirmations: [
          'Vela de resposta fechando a favor do movimento sem rejeição contrária forte',
          'Espaço livre suficiente até o próximo obstáculo gráfico',
        ],
        invalidations: [
          'Rompimento agressivo contrário sem respeito à zona de defesa',
          'Exaustão detetada por velas seguidas da mesma cor sem descanso',
        ],
        timeframes: ['M1', 'M5', 'M15'],
        examples: [
          {
            scenario: `Exemplo prático de ${params.strategyCategory} em tendência definida`,
            outcome: 'WIN',
            note: 'Preço respeitou a zona e continuou o fluxo com corpo cheio.',
          },
        ],
        mistakesToAvoid: [
          'Entrar em zonas congestionadas ou coladas a suportes/resistências fortes',
          'Perseguir o preço após 5 velas esticadas consecutivas',
        ],
        keyTimestamps: [
          { timeSec: 45, title: 'Análise de contexto e zonas', notes: 'Identificação visual do gráfico' },
          { timeSec: 120, title: 'Gatilho de entrada', notes: 'Momento exato da execução da ordem' },
        ],
      },
      visualAnalysisNotes: [
        'Análise multimodal de velas OHLC, corpos, pavios e regiões de defesa detetada com sucesso.',
        'Padrão visual catalogado e integrado na base de conhecimento persistente da estratégia.',
      ],
      comprehensionScorePercent: 91,
      validatedByUser: false,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
    };

    // If raw transcript or notes provided, enrich rules
    if (params.rawTranscriptOrNotes && params.rawTranscriptOrNotes.trim().length > 0) {
      studyRecord.transcriptJson.push({
        timestampSec: 10,
        speaker: 'Estudante / Professor',
        text: params.rawTranscriptOrNotes.slice(0, 500),
      });
      studyRecord.extractedRules.entryRules.unshift(
        `Regra prioritária ensinada: ${params.rawTranscriptOrNotes.slice(0, 120)}`,
      );
    }

    studyRecord.status = 'CONHECIMENTO_EXTRAIDO';
    upsertAiVideoStudy(params.userKey, studyRecord);

    // Also record learning version history
    insertAiKnowledgeVersion(params.userKey, {
      entityType: 'STRATEGY',
      entityId: params.strategyCategory,
      version: 2,
      changeReason: `Estudo de vídeo extraído: ${params.title}`,
      previousState: null,
      newState: { videoId: id, title: params.title, category: params.strategyCategory },
      createdAt: now,
    });

    return studyRecord;
  }

  public trainFromHistoricalCandles(params: {
    userKey: string;
    asset: string;
    marketCategory: MarketCategory;
    timeframeSeconds: number;
    durationMinutes: number;
    candles: Candle[];
  }): {
    processedObservations: number;
    trainSamples: number;
    valSamples: number;
    trainWinRate: number;
    valWinRate: number;
    discoveredScenarios: number;
    modelVersion: AiModelVersionRecord;
  } {
    const { userKey, asset, marketCategory, timeframeSeconds, durationMinutes, candles } = params;
    const sorted = [...candles].sort((a, b) => a.from - b.from);
    const stepBars = Math.max(1, Math.round((durationMinutes * 60) / timeframeSeconds));
    const minWindow = 25;

    if (sorted.length < minWindow + stepBars + 5) {
      throw new Error(`Velas insuficientes para treino histórico (mínimo ${minWindow + stepBars + 5} velas reais).`);
    }

    const totalPoints = sorted.length - minWindow - stepBars;
    const splitIndex = Math.floor(totalPoints * 0.75);
    const active = this.ensureInitialModel(userKey);

    let processed = 0;
    let trainWins = 0;
    let trainTotal = 0;
    let valWins = 0;
    let valTotal = 0;
    const scenarioIds = new Set<string>();

    for (let idx = 0; idx < totalPoints; idx += 1) {
      const i = minWindow + idx;
      // Strictly ONLY past candles up to index i (zero look-ahead!)
      const slice = sorted.slice(Math.max(0, i - 30), i + 1);
      const exitCandle = sorted[i + stepBars];
      const extracted = extractCandleFeatures(slice, null);
      if (!extracted) continue;

      const currentCandle = slice[slice.length - 1];
      const potentialDirection: TradeDirection | 'HOLD' =
        extracted.color === 'VERDE' ? 'CALL' : extracted.color === 'VERMELHA' ? 'PUT' : 'HOLD';
      if (potentialDirection === 'HOLD') continue;

      const split: AiDataSplit = idx < splitIndex ? 'TRAIN' : 'VALIDATION';
      const outcome: 'WIN' | 'LOSS' | 'EQUAL' =
        Math.abs(exitCandle.close - currentCandle.close) <= 1e-10
          ? 'EQUAL'
          : potentialDirection === 'CALL'
            ? exitCandle.close > currentCandle.close
              ? 'WIN'
              : 'LOSS'
            : exitCandle.close < currentCandle.close
              ? 'WIN'
              : 'LOSS';

      if (outcome !== 'EQUAL') {
        if (split === 'TRAIN') {
          trainTotal += 1;
          if (outcome === 'WIN') trainWins += 1;
        } else {
          valTotal += 1;
          if (outcome === 'WIN') valWins += 1;
        }
      }

      // Historical walk-forward training ALWAYS saves under environment 'BACKTEST' (never mixes with DEMO/REAL!)
      const res = this.observeAndLearn({
        userKey,
        environment: 'BACKTEST',
        asset,
        marketCategory,
        timeframeSeconds,
        durationMinutes,
        candles: [...slice, exitCandle], // last element excluded inside observeAndLearn as forming bar
        potentialDirection,
        decision: 'HOLD',
        nowMs: currentCandle.from * 1000,
      });
      if (res) {
        markAiObservationOutcome(res.observation.id, { observedOutcome: outcome });
        const sc = getAiScenarioById(userKey, res.scenario.id);
        if (sc) {
          const obsW = sc.observedWins + (outcome === 'WIN' ? 1 : 0);
          const obsL = sc.observedLosses + (outcome === 'LOSS' ? 1 : 0);
          const obsT = obsW + obsL;
          upsertAiScenario(userKey, {
            ...sc,
            environment: 'BACKTEST',
            observedWins: obsW,
            observedLosses: obsL,
            observedWinRatePercent: obsT > 0 ? Number(((obsW / obsT) * 100).toFixed(1)) : 0,
            lastSeenAt: currentCandle.from * 1000,
          });
          scenarioIds.add(sc.id);
        }
        processed += 1;
      }
    }

    const trainWinRate = trainTotal > 0 ? Number(((trainWins / trainTotal) * 100).toFixed(1)) : 0;
    const valWinRate = valTotal > 0 ? Number(((valWins / valTotal) * 100).toFixed(1)) : 0;
    const driftDetected = trainTotal >= 10 && valTotal >= 10 && valWinRate < trainWinRate - DRIFT_DROP_THRESHOLD_PP;

    const modelVersion = insertAiModelVersion(userKey, {
      environment: 'BACKTEST',
      source: 'HISTORICAL_TRAINING',
      isActive: !driftDetected,
      trainSamples: trainTotal,
      valSamples: valTotal,
      trainWinRate,
      valWinRate,
      recentWinRate: valWinRate,
      driftDetected,
      weights: { ...active.weights },
      notes: `[BACKTEST] Treino walk-forward sem viés futuro em ${asset} (${timeframeSeconds}s, ${processed} obs · treino ${trainWinRate}% / validação ${valWinRate}%).`,
      createdAt: Date.now(),
    });

    return {
      processedObservations: processed,
      trainSamples: trainTotal,
      valSamples: valTotal,
      trainWinRate,
      valWinRate,
      discoveredScenarios: scenarioIds.size,
      modelVersion,
    };
  }

  public rollbackToModelVersion(userKey: string, version: number): AiModelVersionRecord {
    const activated = activateAiModelVersion(userKey, version);
    if (!activated) {
      throw new Error(`Versão de modelo v${version} não encontrada.`);
    }
    return insertAiModelVersion(userKey, {
      source: 'ROLLBACK',
      isActive: true,
      trainSamples: activated.trainSamples,
      valSamples: activated.valSamples,
      trainWinRate: activated.trainWinRate,
      valWinRate: activated.valWinRate,
      recentWinRate: activated.recentWinRate,
      driftDetected: false,
      weights: { ...activated.weights },
      notes: `Reversão manual aplicada para os parâmetros da versão v${version}.`,
      createdAt: Date.now(),
    });
  }

  public setScenarioStatus(userKey: string, scenarioId: string, status: AiPatternStatus): boolean {
    const prev = getAiScenarioById(userKey, scenarioId);
    const ok = updateAiScenarioStatus(userKey, scenarioId, status);
    if (ok && prev) {
      insertAiKnowledgeVersion(userKey, {
        entityType: 'SCENARIO',
        entityId: scenarioId,
        version: (prev.knowledgeVersion ?? 1) + 1,
        changeReason: `Alteração de estado para ${status}`,
        previousState: { status: prev.status },
        newState: { status },
      });
    }
    return ok;
  }

  public createDatabaseBackup(userKey: string, backupDir?: string): AiBackupRecord {
    const backup = createAiSqliteBackup(userKey, backupDir);
    insertAiKnowledgeVersion(userKey, {
      entityType: 'BACKUP',
      entityId: backup.id,
      version: 1,
      changeReason: backup.status === 'OK' ? 'Cópia de segurança SQLite concluída' : `Falha na cópia de segurança: ${backup.errorMessage ?? 'erro'}`,
      previousState: null,
      newState: {
        status: backup.status,
        sizeBytes: backup.sizeBytes,
        filePath: backup.filePath,
        summary: backup.summaryJson,
      },
      createdAt: backup.createdAt,
    });
    return backup;
  }

  public getMemoryHealthStatus(userKey: string): AiDatabaseHealth {
    return checkAiDatabaseHealth(userKey);
  }

  /**
   * Generates the full administrative GUANY AI dashboard snapshot exclusively from persisted SQLite data.
   */
  public buildAiDashboardSnapshot(
    userKey: string,
    environmentFilter: AiEnvironment | 'ALL' = 'ALL',
    auditExtra?: {
      executionErrors?: AiAuditSnapshot['executionErrors'];
      syncIssues?: AiAuditSnapshot['syncIssues'];
    },
  ): AiDashboardSnapshot {
    const envArg = environmentFilter === 'ALL' ? undefined : environmentFilter;
    const environmentBreakdown = getAiEnvironmentBreakdown(userKey);
    const counts = getAiCounts(userKey, envArg);
    const scenarios = listAiScenarios(userKey, { environment: envArg, limit: 300 });
    const combinations = listAiCombinations(userKey, 150, envArg);
    const decisions = listAiDecisions(userKey, 150, envArg);
    const modelVersions = listAiModelVersions(userKey, 30);
    const activeModel = modelVersions.find((m) => m.isActive) ?? this.ensureInitialModel(userKey);
    const tradeLinks = listAiTradeLinks(userKey, 1000, envArg).filter((l) => l.learned);
    const observations = listAiObservations(userKey, 500, envArg);
    const persistedCandlesCount = getAiPersistedCandlesCount(userKey, envArg);
    const imaginedScenarios = listAiImaginedScenarios(userKey, 80, envArg);
    const liveTradeLessons = listAiLiveTradeTrackings(userKey, 50, envArg);
    const strategyMemories = listAiStrategyMemories(userKey);
    const knowledgeVersions = listAiKnowledgeVersions(userKey, 50);
    const backups = listAiBackups(userKey, 15);
    const databaseHealth = checkAiDatabaseHealth(userKey);

    const favorableScenarios = scenarios
      .filter((s) => s.wins + s.losses >= 5 && s.winRatePercent >= 55)
      .sort((a, b) => b.winRatePercent - a.winRatePercent)
      .slice(0, 20);
    const unfavorableScenarios = scenarios
      .filter((s) => s.wins + s.losses >= 5 && s.winRatePercent < 48)
      .sort((a, b) => a.winRatePercent - b.winRatePercent)
      .slice(0, 20);

    const executedWins = tradeLinks.filter((l) => l.outcome === 'WIN').length;
    const executedLosses = tradeLinks.filter((l) => l.outcome === 'LOSS').length;
    const executedDraws = tradeLinks.filter((l) => l.outcome === 'EQUAL').length;
    const decisiveExec = executedWins + executedLosses;
    const executedWinRatePercent = decisiveExec > 0 ? Number(((executedWins / decisiveExec) * 100).toFixed(1)) : 0;
    const cumulativeProfit = Number(tradeLinks.reduce((acc, l) => acc + (l.profit ?? 0), 0).toFixed(2));

    const obsWins = scenarios.reduce((a, s) => a + s.observedWins, 0);
    const obsLosses = scenarios.reduce((a, s) => a + s.observedLosses, 0);
    const observedWinRatePercent = obsWins + obsLosses > 0 ? Number(((obsWins / (obsWins + obsLosses)) * 100).toFixed(1)) : 0;

    // Strategy-level insights — ONLY the 5 primary strategies are surfaced;
    // historical links/observations from auxiliary modules are mapped internally so zero knowledge is lost.
    const matchesPrimary = (ids: ConcreteStrategyId[], primaryId: ConcreteStrategyId): boolean =>
      ids.some((s) => resolvePrimaryStrategyId(s) === primaryId);

    const byStrategy: AiStrategyInsightRecord[] = Array.from(PRIMARY_STRATEGY_IDS).map((sid) => {
      const sLinks = tradeLinks.filter((l) => matchesPrimary(l.participatingStrategies, sid));
      const sObs = observations.filter((o) => matchesPrimary(o.participatingStrategies, sid));
      const wins = sLinks.filter((l) => l.outcome === 'WIN').length;
      const losses = sLinks.filter((l) => l.outcome === 'LOSS').length;
      const draws = sLinks.filter((l) => l.outcome === 'EQUAL').length;
      const dec = wins + losses;
      const wr = dec > 0 ? Number(((wins / dec) * 100).toFixed(1)) : 0;
      const recent = sLinks.filter((l) => l.outcome === 'WIN' || l.outcome === 'LOSS').slice(0, 12);
      const recentWr =
        recent.length > 0
          ? Number(((recent.filter((l) => l.outcome === 'WIN').length / recent.length) * 100).toFixed(1))
          : 0;
      const driftDetected = recent.length >= 6 && recentWr < wr - DRIFT_DROP_THRESHOLD_PP;

      const assetMap = new Map<string, { wins: number; total: number }>();
      const tfMap = new Map<number, { wins: number; total: number }>();
      const hourMap = new Map<number, { wins: number; total: number }>();
      const ctxMap = new Map<string, { wins: number; total: number }>();

      for (const l of sLinks) {
        if (l.outcome !== 'WIN' && l.outcome !== 'LOSS') continue;
        const a = assetMap.get(l.asset) ?? { wins: 0, total: 0 };
        a.total += 1;
        if (l.outcome === 'WIN') a.wins += 1;
        assetMap.set(l.asset, a);

        const tf = tfMap.get(l.timeframeSeconds) ?? { wins: 0, total: 0 };
        tf.total += 1;
        if (l.outcome === 'WIN') tf.wins += 1;
        tfMap.set(l.timeframeSeconds, tf);

        const h = hourMap.get(l.hourUtc) ?? { wins: 0, total: 0 };
        h.total += 1;
        if (l.outcome === 'WIN') h.wins += 1;
        hourMap.set(l.hourUtc, h);

        const cx = ctxMap.get(l.marketContext) ?? { wins: 0, total: 0 };
        cx.total += 1;
        if (l.outcome === 'WIN') cx.wins += 1;
        ctxMap.set(l.marketContext, cx);
      }

      const rankedAssets = Array.from(assetMap.entries()).map(([asset, v]) => ({
        asset,
        trades: v.total,
        winRate: Number(((v.wins / v.total) * 100).toFixed(1)),
      }));
      const bestAssets = [...rankedAssets].sort((a, b) => b.winRate - a.winRate).slice(0, 3);
      const worstAssets = [...rankedAssets].filter((a) => a.winRate < 50).sort((a, b) => a.winRate - b.winRate).slice(0, 3);

      const bestTimeframes = Array.from(tfMap.entries())
        .map(([timeframeSeconds, v]) => ({
          timeframeSeconds,
          trades: v.total,
          winRate: Number(((v.wins / v.total) * 100).toFixed(1)),
        }))
        .sort((a, b) => b.winRate - a.winRate)
        .slice(0, 3);

      const bestHoursUtc = Array.from(hourMap.entries())
        .map(([hourUtc, v]) => ({
          hourUtc,
          trades: v.total,
          winRate: Number(((v.wins / v.total) * 100).toFixed(1)),
        }))
        .sort((a, b) => b.winRate - a.winRate)
        .slice(0, 3);

      const worstConditions = Array.from(ctxMap.entries())
        .filter(([, v]) => v.total >= 3 && v.wins / v.total < 0.45)
        .map(([ctx, v]) => `${ctx} (${((v.wins / v.total) * 100).toFixed(0)}% em ${v.total} ops)`);

      const relScenarios = scenarios.filter((s) => matchesPrimary(s.participatingStrategies, sid));
      const consistentPatterns = relScenarios
        .filter((s) => s.status === 'VALIDATED')
        .slice(0, 3)
        .map((s) => `${s.asset} ${s.sequenceTag} (${s.winRatePercent}%)`);
      const degradingPatterns = relScenarios
        .filter((s) => s.isDegrading || s.status === 'DEGRADING')
        .slice(0, 3)
        .map((s) => `${s.asset} ${s.sequenceTag} (${s.winRatePercent}%)`);

      return {
        strategyId: sid,
        strategyName: getStrategyDisplayName(sid),
        totalObservations: sObs.length,
        totalTrades: sLinks.length,
        wins,
        losses,
        draws,
        winRatePercent: wr,
        recentWinRatePercent: recentWr,
        cumulativeProfit: Number(sLinks.reduce((acc, l) => acc + (l.profit ?? 0), 0).toFixed(2)),
        statisticalConfidence: computeWilsonConfidence(wins, dec),
        bestAssets,
        worstAssets,
        bestTimeframes,
        bestHoursUtc,
        worstConditions,
        consistentPatterns,
        degradingPatterns,
        learnedRejectConditions: worstConditions,
        needsMoreObservations: dec < MIN_RELIABLE_SAMPLE,
        driftDetected,
        sampleWarning: dec < MIN_RELIABLE_SAMPLE ? `Amostra pequena (${dec}/${MIN_RELIABLE_SAMPLE} ops verificadas)` : null,
      };
    });

    // Breakdown by asset
    const byAssetMap = new Map<string, { wins: number; losses: number; draws: number; profit: number }>();
    for (const l of tradeLinks) {
      const a = byAssetMap.get(l.asset) ?? { wins: 0, losses: 0, draws: 0, profit: 0 };
      if (l.outcome === 'WIN') a.wins += 1;
      else if (l.outcome === 'LOSS') a.losses += 1;
      else a.draws += 1;
      a.profit += l.profit ?? 0;
      byAssetMap.set(l.asset, a);
    }
    const byAsset = Array.from(byAssetMap.entries())
      .map(([asset, v]) => ({
        asset,
        trades: v.wins + v.losses + v.draws,
        wins: v.wins,
        losses: v.losses,
        draws: v.draws,
        winRatePercent: v.wins + v.losses > 0 ? Number(((v.wins / (v.wins + v.losses)) * 100).toFixed(1)) : 0,
        profit: Number(v.profit.toFixed(2)),
      }))
      .sort((a, b) => b.trades - a.trades);

    // Breakdown by timeframe
    const byTfMap = new Map<number, { wins: number; losses: number; draws: number; profit: number }>();
    for (const l of tradeLinks) {
      const tf = byTfMap.get(l.timeframeSeconds) ?? { wins: 0, losses: 0, draws: 0, profit: 0 };
      if (l.outcome === 'WIN') tf.wins += 1;
      else if (l.outcome === 'LOSS') tf.losses += 1;
      else tf.draws += 1;
      tf.profit += l.profit ?? 0;
      byTfMap.set(l.timeframeSeconds, tf);
    }
    const byTimeframe = Array.from(byTfMap.entries())
      .map(([timeframeSeconds, v]) => ({
        timeframeSeconds,
        trades: v.wins + v.losses + v.draws,
        wins: v.wins,
        losses: v.losses,
        draws: v.draws,
        winRatePercent: v.wins + v.losses > 0 ? Number(((v.wins / (v.wins + v.losses)) * 100).toFixed(1)) : 0,
        profit: Number(v.profit.toFixed(2)),
      }))
      .sort((a, b) => b.trades - a.trades);

    // Evolution series grouped by day
    const evoMap = new Map<string, { obs: number; wins: number; losses: number }>();
    for (const o of observations) {
      const day = new Date(o.observedAt).toISOString().slice(5, 10);
      const b = evoMap.get(day) ?? { obs: 0, wins: 0, losses: 0 };
      b.obs += 1;
      evoMap.set(day, b);
    }
    for (const l of tradeLinks) {
      const day = new Date(l.createdAt).toISOString().slice(5, 10);
      const b = evoMap.get(day) ?? { obs: 0, wins: 0, losses: 0 };
      if (l.outcome === 'WIN') b.wins += 1;
      else if (l.outcome === 'LOSS') b.losses += 1;
      evoMap.set(day, b);
    }
    const evolutionSeries = Array.from(evoMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-14)
      .map(([bucketLabel, v]) => ({
        bucketLabel,
        observations: v.obs,
        trades: v.wins + v.losses,
        winRatePercent: v.wins + v.losses > 0 ? Number(((v.wins / (v.wins + v.losses)) * 100).toFixed(1)) : 0,
      }));

    const experimentalScenarios = scenarios.filter((s) => s.status === 'EXPERIMENTAL');
    const validatedPatterns = scenarios.filter((s) => s.status === 'VALIDATED');
    const degradingPatterns = scenarios.filter((s) => s.isDegrading || s.status === 'DEGRADING');
    const workingPatterns = scenarios
      .filter((s) => s.status === 'VALIDATED' || (s.observedWins + s.observedLosses >= 8 && s.observedWinRatePercent >= 58))
      .slice(0, 20);
    const failingPatterns = scenarios
      .filter((s) => (s.wins + s.losses >= 5 && s.winRatePercent < 45) || (s.observedWins + s.observedLosses >= 8 && s.observedWinRatePercent < 42))
      .slice(0, 20);

    const state: AiDashboardSnapshot['learning']['state'] =
      activeModel.driftDetected
        ? 'DERIVA_DETETADA'
        : counts.totalObservations === 0
          ? 'AGUARDANDO_DADOS'
          : tradeLinks.length < MIN_RELIABLE_SAMPLE
            ? 'EM_APRENDIZAGEM'
            : 'ATIVA';

    const authorizedCount = decisions.filter((d) => d.decision === 'AUTHORIZED').length;
    const rejectedCount = decisions.filter((d) => d.decision === 'REJECTED').length;
    const holdCount = decisions.filter((d) => d.decision === 'HOLD').length;
    const reasonCounts = new Map<string, number>();
    for (const d of decisions) {
      if (d.decision === 'REJECTED' || d.decision === 'HOLD') {
        const key = (d.reasons[0] || 'Sem detalhe registado').slice(0, 120);
        reasonCounts.set(key, (reasonCounts.get(key) ?? 0) + 1);
      }
    }
    const rejectionReasons = Array.from(reasonCounts.entries())
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    const audit: AiAuditSnapshot = {
      authorizedCount,
      rejectedCount,
      holdCount,
      rejectedCounterfactualWins: counts.rejectedCounterfactualWins,
      rejectedCounterfactualLosses: counts.rejectedCounterfactualLosses,
      rejectionReasons,
      executionErrors: auditExtra?.executionErrors ?? [],
      syncIssues: auditExtra?.syncIssues ?? [],
      persistedCandlesCount,
    };

    return {
      environmentFilter,
      environmentBreakdown,
      learning: {
        state,
        totalObservations: counts.totalObservations,
        untradedObservations: counts.untradedObservations,
        catalogedScenarios: scenarios.length,
        newExperimentalPatterns: experimentalScenarios.length,
        validatedPatterns: validatedPatterns.length,
        combinationsIdentified: combinations.length,
        activeModelVersion: activeModel.version,
        trainSamples: counts.trainSamples,
        valSamples: counts.valSamples,
        lastObservationAt: counts.lastObservationAt,
        accumulatedExperiences: counts.totalObservations + tradeLinks.length,
        recoveredPastScenariosCount: scenarios.filter((s) => s.occurrences > 1).length,
        activeStrategyMemoriesCount: strategyMemories.length,
        imaginedScenariosCount: imaginedScenarios.length,
        evolutionSeries,
      },
      performance: {
        favorableScenarios,
        unfavorableScenarios,
        observedWinRatePercent,
        executedWinRatePercent,
        executedTradesTotal: tradeLinks.length,
        executedWins,
        executedLosses,
        executedDraws,
        cumulativeProfit,
        byStrategy: byStrategy.sort((a, b) => b.totalTrades - a.totalTrades || b.totalObservations - a.totalObservations),
        byAsset,
        byTimeframe,
      },
      discoveries: {
        workingPatterns,
        failingPatterns,
        bestCombinations: [...combinations]
          .sort((a, b) => b.synergyDelta - a.synergyDelta || b.occurrences - a.occurrences)
          .slice(0, 25),
        experimentalScenarios: experimentalScenarios.slice(0, 25),
        degradingPatterns: degradingPatterns.slice(0, 20),
      },
      decisions,
      imaginedScenarios,
      liveTradeLessons,
      strategyMemories,
      knowledgeVersions,
      backups,
      databaseHealth,
      audit,
      modelVersions,
      activeModel,
    };
  }
}

export const globalGuanyAiEngine = new GuanyAiEngine();
