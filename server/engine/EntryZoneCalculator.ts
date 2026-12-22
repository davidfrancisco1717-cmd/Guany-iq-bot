import type {
  Candle,
  ConcreteStrategyId,
  EntryOpportunityType,
  EntryZoneCalculation,
  TradeDirection,
} from '../../shared/types.ts';

export interface EntryZoneConfig {
  /** Fraction of reference amplitude used as base margin around candle open (default 0.14 = 14%). */
  marginRatio: number;
  /** Fraction of reference amplitude allowing slight movement in favor of direction inside zone (default 0.06 = 6%). */
  favorableMarginRatio: number;
  /** Hard upper/lower cap on margin as % of open price (default 0.0004 = 0.04%). */
  maxMarginPricePct: number;
  /** Hard minimum margin as % of open price so dead ticks do not collapse zone to zero (default 0.000015). */
  minMarginPricePct: number;
  /** Maximum acceptable distance from open before price is deemed too far / chasing (default 0.35 * amplitude). */
  maxDistanceRatio: number;
  /** Number of recent closed candles used to measure volatility amplitude (default 10). */
  amplitudeLookback: number;
  /** Minimum pullback fraction of favorable excursion or candle range to treat a tick as continuation confirmation. */
  continuationTickRatio: number;
  /** Fraction of reference amplitude used as tight birth-price tolerance at candle open (default 0.12 = 12%). */
  birthToleranceRatio: number;
  /** Minimum birth-price tolerance as % of open price (default 0.00005 = 0.005%). */
  minBirthTolerancePricePct: number;
  /** Maximum birth-price tolerance as % of open price (default 0.00015 = 0.015%). */
  maxBirthTolerancePricePct: number;
}

export const DEFAULT_ENTRY_ZONE_CONFIG: EntryZoneConfig = {
  marginRatio: 0.14,
  favorableMarginRatio: 0.06,
  maxMarginPricePct: 0.0004,
  minMarginPricePct: 0.000015,
  maxDistanceRatio: 0.35,
  amplitudeLookback: 10,
  continuationTickRatio: 0.03,
  birthToleranceRatio: 0.12,
  minBirthTolerancePricePct: 0.00005,
  maxBirthTolerancePricePct: 0.00015,
};

/**
 * Canonical mapping declaring which candle each strategy explicitly analyzes for.
 * - PROXIMA_VELA: evaluates completed/closing candle and executes AT THE OPENING of the NEXT candle at its birth price.
 * - VELA_ATUAL: evaluates opportunity on the currently forming candle and seeks optimal pullback near its birth/open price (max 30s).
 *
 * Notice this table never overrides a strategy's own explicit `opportunityType` field when provided.
 */
export const STRATEGY_OPPORTUNITY_TYPE_MAP: Record<ConcreteStrategyId, EntryOpportunityType> = {
  // Modalidade A — Próxima Vela (na abertura da vela, no preço onde ela nasce)
  PRICE_ACTION: 'PROXIMA_VELA',
  MHI: 'PROXIMA_VELA',
  PRIMEIRO_REGISTO: 'PROXIMA_VELA',
  DUPLA_POSICAO: 'PROXIMA_VELA',
  VELA_DE_COMANDO: 'PROXIMA_VELA',
  FINAL_DE_TAXA: 'PROXIMA_VELA',
  TERCEIRA_VELA: 'PROXIMA_VELA',
  VELAS_DE_FORCA: 'PROXIMA_VELA',
  DETECTOR_FRAQUEZA: 'PROXIMA_VELA',
  PADROES_REPETITIVOS: 'PROXIMA_VELA',
  LOGICA_DO_PRECO: 'PROXIMA_VELA',
  PULLBACK: 'PROXIMA_VELA',
  SUPORTE_RESISTENCIA: 'PROXIMA_VELA',
  // Forex CFD (not routed through binary synchronizer, listed for Record completeness)
  SMC_ESTRUTURA_LIQUIDEZ: 'PROXIMA_VELA',
  ROMPIMENTO_RETESTE: 'PROXIMA_VELA',
  TENDENCIA_CONFIRMACAO: 'PROXIMA_VELA',
  WYCKOFF: 'PROXIMA_VELA',

  // Modalidade B — Vela Atual (janela máxima de 30s junto à abertura)
  ANTI_LOSS_FLOW: 'VELA_ATUAL',
  CONEXAO_LOTES: 'VELA_ATUAL',
  CONTEXTO_GRAFICO: 'VELA_ATUAL',
  TRAVAMENTO_PAVIO: 'VELA_ATUAL',
  REGIOES_DEFESA: 'VELA_ATUAL',
  ESPACO_LIVRE: 'VELA_ATUAL',
};

export function getStrategyOpportunityType(strategyId?: ConcreteStrategyId | null): EntryOpportunityType | null {
  if (!strategyId) return null;
  return STRATEGY_OPPORTUNITY_TYPE_MAP[strategyId] ?? null;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

export interface BirthPriceZoneResult {
  openPrice: number;
  birthTolerance: number;
  idealMin: number;
  idealMax: number;
  distanceFromBirth: number;
  inBirthZone: boolean;
}

/**
 * Computes the strict candle-birth price band around the target candle's opening price (`open`).
 * Uses solely recent closed candle amplitudes (high - low), with zero extra indicators.
 */
export function calculateBirthPriceZone(params: {
  candleOpenPrice: number;
  currentPrice: number;
  recentClosedCandles: Candle[];
  formingCandle?: Candle | null;
  config?: Partial<EntryZoneConfig>;
}): BirthPriceZoneResult {
  const { candleOpenPrice, currentPrice, recentClosedCandles, formingCandle = null } = params;
  const cfg: EntryZoneConfig = { ...DEFAULT_ENTRY_ZONE_CONFIG, ...(params.config ?? {}) };
  const safeOpen = Number.isFinite(candleOpenPrice) && candleOpenPrice > 0 ? candleOpenPrice : currentPrice;
  const safeCurr = Number.isFinite(currentPrice) && currentPrice > 0 ? currentPrice : safeOpen;

  const slice = recentClosedCandles.slice(-cfg.amplitudeLookback);
  const amplitudes = slice
    .map((c) => Math.max(0, c.max - c.min))
    .filter((a) => Number.isFinite(a) && a > 0);
  const recentAmplitude =
    amplitudes.length > 0
      ? median(amplitudes)
      : Math.max(safeOpen * 0.0002, formingCandle ? Math.max(0, formingCandle.max - formingCandle.min) : 0);

  const rawTol = recentAmplitude * cfg.birthToleranceRatio;
  const minTol = safeOpen * cfg.minBirthTolerancePricePct;
  const maxTol = safeOpen * cfg.maxBirthTolerancePricePct;
  const birthTolerance = Math.max(minTol, Math.min(maxTol, rawTol));
  const distanceFromBirth = Math.abs(safeCurr - safeOpen);

  return {
    openPrice: safeOpen,
    birthTolerance,
    idealMin: safeOpen - birthTolerance,
    idealMax: safeOpen + birthTolerance,
    distanceFromBirth,
    inBirthZone: distanceFromBirth <= birthTolerance,
  };
}

/**
 * Computes the dynamic entry zone around `candleOpenPrice` using strictly:
 *  - recent candle amplitudes (`high - low`)
 *  - current forming candle range
 *  - simple price structure (previous candle extreme as invalidation boundary)
 *
 * ZERO additional technical indicators are used (no RSI, MACD, ADX, ATR, Stochastic).
 */
export function calculateEntryZone(params: {
  direction: TradeDirection;
  candleOpenPrice: number;
  currentPrice: number;
  recentClosedCandles: Candle[];
  formingCandle?: Candle | null;
  observedExtremeInWindow?: number | null;
  previousPrice?: number | null;
  config?: Partial<EntryZoneConfig>;
}): EntryZoneCalculation {
  const {
    direction,
    candleOpenPrice,
    currentPrice,
    recentClosedCandles,
    formingCandle = null,
    observedExtremeInWindow = null,
    previousPrice = null,
  } = params;
  const cfg: EntryZoneConfig = { ...DEFAULT_ENTRY_ZONE_CONFIG, ...(params.config ?? {}) };

  const safeOpen = Number.isFinite(candleOpenPrice) && candleOpenPrice > 0 ? candleOpenPrice : currentPrice;
  const slice = recentClosedCandles.slice(-cfg.amplitudeLookback);
  const amplitudes = slice
    .map((c) => Math.max(0, c.max - c.min))
    .filter((a) => Number.isFinite(a) && a > 0);

  const recentAmplitude =
    amplitudes.length > 0
      ? median(amplitudes)
      : Math.max(safeOpen * 0.0002, formingCandle ? Math.max(0, formingCandle.max - formingCandle.min) : 0);

  const currentCandleRange = formingCandle ? Math.max(0, formingCandle.max - formingCandle.min) : 0;

  // Blend recent structure amplitude with current forming candle volatility (bounded)
  const effectiveVolatility =
    currentCandleRange > 0
      ? Math.min(recentAmplitude * 1.6, Math.max(recentAmplitude * 0.75, recentAmplitude * 0.65 + currentCandleRange * 0.35))
      : recentAmplitude;

  const rawMargin = effectiveVolatility * cfg.marginRatio;
  const minMargin = safeOpen * cfg.minMarginPricePct;
  const maxMargin = safeOpen * cfg.maxMarginPricePct;
  const margin = Math.max(minMargin, Math.min(maxMargin, rawMargin));

  const favorableAllowance = Math.max(
    minMargin * 0.5,
    Math.min(maxMargin * 0.7, effectiveVolatility * cfg.favorableMarginRatio),
  );
  const maxDistance = Math.max(margin * 1.8, Math.min(maxMargin * 2.2, effectiveVolatility * cfg.maxDistanceRatio));

  // Simple price structure boundary from last closed candle (no external indicators)
  const refCandle = slice.length > 0 ? slice[slice.length - 1] : null;
  const structureFloor =
    refCandle && Number.isFinite(refCandle.min)
      ? Math.min(refCandle.min, safeOpen - maxDistance * 1.15)
      : safeOpen - maxDistance * 1.4;
  const structureCeiling =
    refCandle && Number.isFinite(refCandle.max)
      ? Math.max(refCandle.max, safeOpen + maxDistance * 1.15)
      : safeOpen + maxDistance * 1.4;

  if (direction === 'CALL') {
    const idealMin = safeOpen - margin;
    const idealMax = safeOpen + favorableAllowance;
    const structureBroken = currentPrice < structureFloor;
    const tooFar = currentPrice > safeOpen + maxDistance;
    const inZone = !structureBroken && currentPrice >= idealMin && currentPrice <= idealMax;

    // Continuation confirmation near open for CALL:
    //  - price recovered/held at or slightly above open, OR
    //  - price bounced upward from the pullback extreme / previous tick inside the zone.
    const bouncedFromLow =
      observedExtremeInWindow !== null &&
      currentPrice - observedExtremeInWindow >= margin * cfg.continuationTickRatio;
    const tickingUp = previousPrice !== null && currentPrice > previousPrice;
    const holdingAboveOpen = currentPrice >= safeOpen && currentPrice <= idealMax;
    const continuationConfirmed = inZone && (holdingAboveOpen || bouncedFromLow || tickingUp);

    let reason = '';
    if (structureBroken) {
      reason = `Estrutura de alta invalidada (${currentPrice.toFixed(5)} < piso ${structureFloor.toFixed(5)}).`;
    } else if (tooFar) {
      reason = `Preço demasiado afastado acima da abertura (${currentPrice.toFixed(5)} > limite ${(safeOpen + maxDistance).toFixed(5)}). Sem perseguição.`;
    } else if (continuationConfirmed) {
      reason = `Retorno à zona CALL (${idealMin.toFixed(5)} – ${idealMax.toFixed(5)}) com confirmação de continuidade de alta.`;
    } else if (inZone) {
      reason = `Preço dentro da zona CALL (${idealMin.toFixed(5)} – ${idealMax.toFixed(5)}), a aguardar confirmação de retoma.`;
    } else if (currentPrice < idealMin) {
      reason = `Recuo abaixo da margem CALL (${currentPrice.toFixed(5)} < ${idealMin.toFixed(5)}). A aguardar rejeição.`;
    } else {
      reason = `A aguardar recuo em direção à abertura (${safeOpen.toFixed(5)}) para zona CALL (${idealMin.toFixed(5)} – ${idealMax.toFixed(5)}).`;
    }

    return {
      openPrice: safeOpen,
      idealMin,
      idealMax,
      margin,
      maxDistance,
      recentAmplitude,
      currentCandleRange,
      structureFloor,
      structureCeiling,
      inZone,
      tooFar,
      structureBroken,
      continuationConfirmed,
      reason,
    };
  }

  // PUT
  const idealMin = safeOpen - favorableAllowance;
  const idealMax = safeOpen + margin;
  const structureBroken = currentPrice > structureCeiling;
  const tooFar = currentPrice < safeOpen - maxDistance;
  const inZone = !structureBroken && currentPrice >= idealMin && currentPrice <= idealMax;

  const rejectedFromHigh =
    observedExtremeInWindow !== null &&
    observedExtremeInWindow - currentPrice >= margin * cfg.continuationTickRatio;
  const tickingDown = previousPrice !== null && currentPrice < previousPrice;
  const holdingBelowOpen = currentPrice <= safeOpen && currentPrice >= idealMin;
  const continuationConfirmed = inZone && (holdingBelowOpen || rejectedFromHigh || tickingDown);

  let reason = '';
  if (structureBroken) {
    reason = `Estrutura de baixa invalidada (${currentPrice.toFixed(5)} > teto ${structureCeiling.toFixed(5)}).`;
  } else if (tooFar) {
    reason = `Preço demasiado afastado abaixo da abertura (${currentPrice.toFixed(5)} < limite ${(safeOpen - maxDistance).toFixed(5)}). Sem perseguição.`;
  } else if (continuationConfirmed) {
    reason = `Recuperação à zona PUT (${idealMin.toFixed(5)} – ${idealMax.toFixed(5)}) com confirmação de continuidade de baixa.`;
  } else if (inZone) {
    reason = `Preço dentro da zona PUT (${idealMin.toFixed(5)} – ${idealMax.toFixed(5)}), a aguardar confirmação de rejeição.`;
  } else if (currentPrice > idealMax) {
    reason = `Recuperação acima da margem PUT (${currentPrice.toFixed(5)} > ${idealMax.toFixed(5)}). A aguardar rejeição.`;
  } else {
    reason = `A aguardar recuperação em direção à abertura (${safeOpen.toFixed(5)}) para zona PUT (${idealMin.toFixed(5)} – ${idealMax.toFixed(5)}).`;
  }

  return {
    openPrice: safeOpen,
    idealMin,
    idealMax,
    margin,
    maxDistance,
    recentAmplitude,
    currentCandleRange,
    structureFloor,
    structureCeiling,
    inZone,
    tooFar,
    structureBroken,
    continuationConfirmed,
    reason,
  };
}
