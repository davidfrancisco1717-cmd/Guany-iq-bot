import type {
  Candle,
  EntryTimingOpportunitySnapshot,
  EntryTimingSnapshot,
  EntryTimingState,
  TimedEntrySignal,
} from '../../shared/types.ts';
import {
  calculateBirthPriceZone,
  calculateEntryZone,
  DEFAULT_ENTRY_ZONE_CONFIG,
  type EntryZoneConfig,
} from './EntryZoneCalculator.ts';

export interface CandleEntrySynchronizerConfig {
  /** How many ms BEFORE next candle open to send PROXIMA_VELA orders (default 0ms = exact candle open). */
  nextCandleLeadMs: number;
  /** Opening window grace period AFTER target candle open to capture birth price / touch birth price before aborting (default 2500ms). */
  nextCandleGraceMs: number;
  /** Max ms after candle open to wait for formingCandle.open of the new bar before falling back to first tick at/after open (default 250ms). */
  birthFormingCandleWaitMs: number;
  /** Maximum entry search window for VELA_ATUAL in ms (default 30_000ms = 30s). */
  currentCandleWindowMs: number;
  /** Maximum tolerance in ms to consider a PROXIMA_VELA fill as matching candle open time (default 1500ms). */
  openFillTimeToleranceMs: number;
  /** Maximum recent entries retained for diagnostics panel. */
  maxRecentEntries: number;
  /** Optional dynamic entry zone parameters. */
  zoneConfig?: Partial<EntryZoneConfig>;
}

export const DEFAULT_SYNCHRONIZER_CONFIG: CandleEntrySynchronizerConfig = {
  nextCandleLeadMs: 0,
  nextCandleGraceMs: 2500,
  birthFormingCandleWaitMs: 250,
  currentCandleWindowMs: 30_000,
  openFillTimeToleranceMs: 1500,
  maxRecentEntries: 25,
};

export const ENTRY_TIMING_STATE_LABELS: Record<EntryTimingState, string> = {
  ANALISE_IDENTIFICADA: 'ANÁLISE IDENTIFICADA',
  PREPARANDO_PROXIMA_VELA: 'A PREPARAR PRÓXIMA VELA',
  AGUARDANDO_RECUO: 'A AGUARDAR RECUO',
  ZONA_ENTRADA_IDENTIFICADA: 'ZONA DE ENTRADA IDENTIFICADA',
  ENTRADA_VALIDADA: 'ENTRADA VALIDADA',
  ORDEM_ENVIADA: 'ORDEM ENVIADA',
  OPERACAO_CONFIRMADA: 'OPERAÇÃO CONFIRMADA',
  SINAL_INVALIDADO: 'SINAL INVALIDADO',
  TEMPO_ENTRADA_ESGOTADO: 'TEMPO DE ENTRADA ESGOTADO',
};

export interface MarketPriceContext {
  currentPrice: number;
  recentClosedCandles: Candle[];
  formingCandle?: Candle | null;
}

export interface InternalTimedEntry {
  signal: TimedEntrySignal;
  dedupKey: string;
  state: EntryTimingState;
  detail: string;
  currentPrice: number;
  idealZoneMin: number;
  idealZoneMax: number;
  margin: number;
  maxDistance: number;
  windowMaxMs: number;
  birthPriceCaptured: boolean;
  observedExtremeInWindow: number | null;
  previousPrice: number | null;
  dispatched: boolean;
  sentAtMs: number | null;
  priceAtSend: number | null;
  executedAt: number | null;
  executedPrice: number | null;
  brokerOrderId: string | null;
  executedAtOpenMatch: boolean | null;
  delayMs: number | null;
  updatedAt: number;
  payload?: unknown;
}

export interface EnqueueResult {
  accepted: boolean;
  signalId: string | null;
  reason: string;
  duplicate?: boolean;
  entry?: EntryTimingOpportunitySnapshot;
}

export interface ReadyToDispatchEntry {
  signal: TimedEntrySignal;
  snapshot: EntryTimingOpportunitySnapshot;
  payload?: unknown;
}

function buildDedupKey(signal: TimedEntrySignal): string {
  return `${signal.strategyId}|${signal.asset}|${signal.direction}|${signal.candleOpenTime}|${signal.opportunityType}`;
}

export function validateTimedEntrySignal(signal: TimedEntrySignal): { ok: boolean; reason?: string } {
  if (!signal || typeof signal !== 'object') {
    return { ok: false, reason: 'Sinal ausente ou inválido.' };
  }
  if (!signal.signalId || typeof signal.signalId !== 'string') {
    return { ok: false, reason: 'Identificador do sinal (signalId) obrigatório.' };
  }
  if (!signal.strategyId || !signal.strategyName) {
    return { ok: false, reason: 'Estratégia responsável obrigatória.' };
  }
  if (!signal.asset) {
    return { ok: false, reason: 'Ativo obrigatório.' };
  }
  if (signal.direction !== 'CALL' && signal.direction !== 'PUT') {
    return { ok: false, reason: `Direção inválida (${String(signal.direction)}).` };
  }
  if (signal.opportunityType !== 'PROXIMA_VELA' && signal.opportunityType !== 'VELA_ATUAL') {
    return {
      ok: false,
      reason: 'Tipo de oportunidade obrigatório (PROXIMA_VELA ou VELA_ATUAL). O executor não adivinha a vela pretendida.',
    };
  }
  if (!Number.isFinite(signal.timeframeSeconds) || signal.timeframeSeconds <= 0) {
    return { ok: false, reason: 'Timeframe inválido.' };
  }
  if (!Number.isFinite(signal.referenceCandleTime) || signal.referenceCandleTime <= 0) {
    return { ok: false, reason: 'Vela de referência obrigatória.' };
  }
  if (!Number.isFinite(signal.candleOpenTime) || signal.candleOpenTime <= 0) {
    return { ok: false, reason: 'Horário de abertura da vela alvo obrigatório.' };
  }
  if (!Number.isFinite(signal.candleOpenPrice) || signal.candleOpenPrice <= 0) {
    return { ok: false, reason: 'Preço de abertura da vela obrigatório.' };
  }
  if (!Number.isFinite(signal.identifiedAt) || signal.identifiedAt <= 0) {
    return { ok: false, reason: 'Horário de identificação obrigatório.' };
  }
  if (!Number.isFinite(signal.expiresAt) || signal.expiresAt <= signal.identifiedAt) {
    return { ok: false, reason: 'Prazo de validade inválido.' };
  }
  return { ok: true };
}

/**
 * Central Candle-Entry Synchronizer shared by ALL strategies in GUANY IQ BOT.
 *
 * Strictly enforces:
 *  - Modalidade A (PROXIMA_VELA): prepares ahead of close, waits for the target candle to open (:00),
 *    captures the exact candle birth price (`formingCandle.open` / opening tick), and dispatches ONLY at birth price.
 *  - Modalidade B (VELA_ATUAL): monitors real-time price for pullback near candle open inside a hard 30s window.
 *  - Zero mutation of strategy direction, score, or user financial settings.
 *  - Duplicate prevention per signalId and per (strategyId, asset, direction, candleOpenTime, opportunityType).
 *  - Honest execution reporting: never claims an open-price fill if broker filled elsewhere or delayed.
 */
export class CandleEntrySynchronizer {
  private readonly cfg: CandleEntrySynchronizerConfig;
  private readonly zoneCfg: EntryZoneConfig;
  private readonly active = new Map<string, InternalTimedEntry>();
  private readonly activeDedupKeys = new Map<string, string>(); // dedupKey -> signalId
  private readonly executedDedupKeys = new Set<string>();
  private readonly recent: EntryTimingOpportunitySnapshot[] = [];

  constructor(config?: Partial<CandleEntrySynchronizerConfig>) {
    this.cfg = { ...DEFAULT_SYNCHRONIZER_CONFIG, ...(config ?? {}) };
    this.zoneCfg = { ...DEFAULT_ENTRY_ZONE_CONFIG, ...(config?.zoneConfig ?? {}) };
  }

  getConfig(): CandleEntrySynchronizerConfig {
    return { ...this.cfg, zoneConfig: { ...this.zoneCfg } };
  }

  /**
   * Registers a classified strategy signal for synchronized execution.
   * Never resets or extends an already active signal's 30-second window.
   */
  enqueueSignal(
    signal: TimedEntrySignal,
    market: MarketPriceContext,
    nowMs: number,
    payload?: unknown,
  ): EnqueueResult {
    const check = validateTimedEntrySignal(signal);
    if (!check.ok) {
      return { accepted: false, signalId: signal?.signalId ?? null, reason: check.reason || 'Sinal inválido.' };
    }

    const dedupKey = buildDedupKey(signal);
    if (this.active.has(signal.signalId)) {
      return {
        accepted: false,
        duplicate: true,
        signalId: signal.signalId,
        reason: `Sinal duplicado ignorado (${signal.signalId.slice(0, 8)}).`,
        entry: this.toSnapshot(this.active.get(signal.signalId)!, nowMs),
      };
    }

    const existingSignalId = this.activeDedupKeys.get(dedupKey);
    if (existingSignalId) {
      const existing = this.active.get(existingSignalId);
      return {
        accepted: false,
        duplicate: true,
        signalId: existingSignalId,
        reason: `Sinal já ativo para ${signal.strategyId} em ${signal.asset} (${signal.direction} · ${signal.opportunityType}). Janela original preservada sem reinício.`,
        entry: existing ? this.toSnapshot(existing, nowMs) : undefined,
      };
    }

    if (this.executedDedupKeys.has(dedupKey)) {
      return {
        accepted: false,
        duplicate: true,
        signalId: signal.signalId,
        reason: `Ordem duplicada bloqueada: ${signal.strategyId} já executada para ${signal.asset} (${signal.direction} · vela ${signal.candleOpenTime}).`,
      };
    }

    const safePrice = Number.isFinite(market.currentPrice) && market.currentPrice > 0
      ? market.currentPrice
      : signal.candleOpenPrice;

    // Enforce hard window caps strictly from broker clock
    let effectiveExpiresAt = signal.expiresAt;
    let windowMaxMs = Math.max(0, signal.expiresAt - signal.identifiedAt);

    let effectiveCandleOpenPrice = signal.candleOpenPrice;
    let birthPriceCaptured = false;

    if (signal.opportunityType === 'VELA_ATUAL') {
      if (
        market.formingCandle &&
        market.formingCandle.from === signal.candleOpenTime &&
        Number.isFinite(market.formingCandle.open) &&
        market.formingCandle.open > 0
      ) {
        effectiveCandleOpenPrice = market.formingCandle.open;
      }
      birthPriceCaptured = true;
      const hardWindowEnd = signal.identifiedAt + this.cfg.currentCandleWindowMs;
      const candleCloseMs = (signal.candleOpenTime + signal.timeframeSeconds) * 1000;
      effectiveExpiresAt = Math.min(signal.expiresAt, hardWindowEnd, candleCloseMs);
      windowMaxMs = Math.min(this.cfg.currentCandleWindowMs, Math.max(0, candleCloseMs - signal.identifiedAt));
      if (nowMs >= candleCloseMs) {
        const snap = this.buildRejectedSnapshot(
          { ...signal, candleOpenPrice: effectiveCandleOpenPrice, expiresAt: effectiveExpiresAt },
          safePrice,
          nowMs,
          'SINAL_INVALIDADO',
          'Vela atual já encerrou antes do registo do sinal.',
          windowMaxMs,
        );
        this.pushRecent(snap);
        return { accepted: false, signalId: signal.signalId, reason: snap.detail, entry: snap };
      }
      if (nowMs >= effectiveExpiresAt) {
        const snap = this.buildRejectedSnapshot(
          { ...signal, candleOpenPrice: effectiveCandleOpenPrice, expiresAt: effectiveExpiresAt },
          safePrice,
          nowMs,
          'TEMPO_ENTRADA_ESGOTADO',
          'TEMPO DE ENTRADA ESGOTADO antes da ativação do sinal.',
          windowMaxMs,
        );
        this.pushRecent(snap);
        return { accepted: false, signalId: signal.signalId, reason: snap.detail, entry: snap };
      }
    } else {
      const targetOpenMs = signal.candleOpenTime * 1000;
      effectiveExpiresAt = Math.min(signal.expiresAt, targetOpenMs + this.cfg.nextCandleGraceMs);
      windowMaxMs = Math.max(0, targetOpenMs - this.cfg.nextCandleLeadMs - signal.identifiedAt);
      if (
        market.formingCandle &&
        market.formingCandle.from === signal.candleOpenTime &&
        Number.isFinite(market.formingCandle.open) &&
        market.formingCandle.open > 0
      ) {
        effectiveCandleOpenPrice = market.formingCandle.open;
        birthPriceCaptured = true;
      } else if (nowMs >= targetOpenMs && Number.isFinite(market.currentPrice) && market.currentPrice > 0) {
        if (!market.formingCandle || nowMs - targetOpenMs >= this.cfg.birthFormingCandleWaitMs) {
          effectiveCandleOpenPrice = market.currentPrice;
          birthPriceCaptured = true;
        }
      }
      if (nowMs > targetOpenMs + this.cfg.nextCandleGraceMs) {
        const snap = this.buildRejectedSnapshot(
          { ...signal, candleOpenPrice: effectiveCandleOpenPrice, expiresAt: effectiveExpiresAt },
          safePrice,
          nowMs,
          'SINAL_INVALIDADO',
          'Janela de abertura da próxima vela já ultrapassada.',
          windowMaxMs,
        );
        this.pushRecent(snap);
        return { accepted: false, signalId: signal.signalId, reason: snap.detail, entry: snap };
      }
    }

    const birthZone = calculateBirthPriceZone({
      candleOpenPrice: effectiveCandleOpenPrice,
      currentPrice: safePrice,
      recentClosedCandles: market.recentClosedCandles,
      formingCandle: market.formingCandle ?? null,
      config: this.zoneCfg,
    });

    const zone =
      signal.opportunityType === 'VELA_ATUAL'
        ? calculateEntryZone({
            direction: signal.direction,
            candleOpenPrice: effectiveCandleOpenPrice,
            currentPrice: safePrice,
            recentClosedCandles: market.recentClosedCandles,
            formingCandle: market.formingCandle ?? null,
            config: this.zoneCfg,
          })
        : {
            idealMin: birthZone.idealMin,
            idealMax: birthZone.idealMax,
            margin: birthZone.birthTolerance,
            maxDistance: birthZone.birthTolerance,
          };

    const initialState: EntryTimingState =
      signal.opportunityType === 'PROXIMA_VELA'
        ? 'PREPARANDO_PROXIMA_VELA'
        : 'ANALISE_IDENTIFICADA';

    const initialDetail =
      signal.opportunityType === 'PROXIMA_VELA'
        ? birthPriceCaptured
          ? `Vela alvo aberta (${new Date(signal.candleOpenTime * 1000).toISOString().slice(11, 19)}) no preço de nascimento ${effectiveCandleOpenPrice.toFixed(5)}.`
          : `Sinal preparado para abertura da próxima vela (${new Date(signal.candleOpenTime * 1000).toISOString().slice(11, 19)}). A aguardar nascimento da vela.`
        : `Janela máxima de ${Math.round(this.cfg.currentCandleWindowMs / 1000)}s iniciada junto à abertura ${effectiveCandleOpenPrice.toFixed(5)} (zona ${zone.idealMin.toFixed(5)} – ${zone.idealMax.toFixed(5)}).`;

    const entry: InternalTimedEntry = {
      signal: { ...signal, candleOpenPrice: effectiveCandleOpenPrice, expiresAt: effectiveExpiresAt },
      dedupKey,
      state: initialState,
      detail: initialDetail,
      currentPrice: safePrice,
      idealZoneMin: zone.idealMin,
      idealZoneMax: zone.idealMax,
      margin: zone.margin,
      maxDistance: zone.maxDistance,
      windowMaxMs,
      birthPriceCaptured,
      observedExtremeInWindow: safePrice,
      previousPrice: safePrice,
      dispatched: false,
      sentAtMs: null,
      priceAtSend: null,
      executedAt: null,
      executedPrice: null,
      brokerOrderId: null,
      executedAtOpenMatch: null,
      delayMs: null,
      updatedAt: nowMs,
      payload,
    };

    this.active.set(signal.signalId, entry);
    this.activeDedupKeys.set(dedupKey, signal.signalId);

    return {
      accepted: true,
      signalId: signal.signalId,
      reason: initialDetail,
      entry: this.toSnapshot(entry, nowMs),
    };
  }

  /**
   * Evaluates every active timed signal against the broker's current clock and live price context.
   * Returns entries that transitioned into `ENTRADA_VALIDADA` and should be dispatched RIGHT NOW.
   */
  evaluateTick(params: {
    nowMs: number;
    getMarketContext: (signal: TimedEntrySignal) => MarketPriceContext | null;
    isSignalStillValid?: (signal: TimedEntrySignal) => { valid: boolean; reason?: string };
    onEntryFinalized?: (snapshot: EntryTimingOpportunitySnapshot, entry: InternalTimedEntry) => void;
  }): ReadyToDispatchEntry[] {
    const { nowMs, getMarketContext, isSignalStillValid, onEntryFinalized } = params;
    const ready: ReadyToDispatchEntry[] = [];

    for (const [signalId, entry] of Array.from(this.active.entries())) {
      // Entries already dispatched await broker confirmation / timeout externally
      if (entry.dispatched) {
        if (entry.state === 'ORDEM_ENVIADA') {
          const market = getMarketContext(entry.signal);
          if (market && Number.isFinite(market.currentPrice) && market.currentPrice > 0) {
            entry.currentPrice = market.currentPrice;
            entry.updatedAt = nowMs;
          }
        }
        continue;
      }

      const market = getMarketContext(entry.signal);
      if (market && Number.isFinite(market.currentPrice) && market.currentPrice > 0) {
        entry.previousPrice = entry.currentPrice;
        entry.currentPrice = market.currentPrice;
        if (entry.signal.direction === 'CALL') {
          entry.observedExtremeInWindow =
            entry.observedExtremeInWindow === null
              ? market.currentPrice
              : Math.min(entry.observedExtremeInWindow, market.currentPrice);
        } else {
          entry.observedExtremeInWindow =
            entry.observedExtremeInWindow === null
              ? market.currentPrice
              : Math.max(entry.observedExtremeInWindow, market.currentPrice);
        }
      }

      // Check external invalidation rules before any dispatch
      if (isSignalStillValid) {
        const validity = isSignalStillValid(entry.signal);
        if (!validity.valid) {
          this.finalizeEntry(
            signalId,
            'SINAL_INVALIDADO',
            validity.reason || 'Sinal invalidado antes do envio.',
            nowMs,
            onEntryFinalized,
          );
          continue;
        }
      }

      if (entry.signal.opportunityType === 'PROXIMA_VELA') {
        const targetOpenMs = entry.signal.candleOpenTime * 1000;
        const dispatchStartMs = targetOpenMs - this.cfg.nextCandleLeadMs;
        const dispatchDeadlineMs = Math.min(entry.signal.expiresAt, targetOpenMs + this.cfg.nextCandleGraceMs);

        if (nowMs > dispatchDeadlineMs) {
          this.finalizeEntry(
            signalId,
            entry.birthPriceCaptured ? 'TEMPO_ENTRADA_ESGOTADO' : 'SINAL_INVALIDADO',
            entry.birthPriceCaptured
              ? `Preço afastou-se do nascimento da vela (${entry.signal.candleOpenPrice.toFixed(5)}) e não retornou dentro da janela de abertura.`
              : 'Janela de abertura da próxima vela expirou sem confirmação do preço de nascimento.',
            nowMs,
            onEntryFinalized,
          );
          continue;
        }

        // Authoritative birth price capture from the target candle itself (`formingCandle.from === candleOpenTime`)
        const targetCandleBorn =
          Boolean(
            market?.formingCandle &&
              market.formingCandle.from === entry.signal.candleOpenTime &&
              Number.isFinite(market.formingCandle.open) &&
              market.formingCandle.open > 0,
          );

        if (targetCandleBorn && market?.formingCandle) {
          entry.signal.candleOpenPrice = market.formingCandle.open;
          entry.birthPriceCaptured = true;
        } else if (
          !entry.birthPriceCaptured &&
          nowMs >= dispatchStartMs &&
          market &&
          Number.isFinite(market.currentPrice) &&
          market.currentPrice > 0
        ) {
          // If an older forming candle is still shown right at :00.000 due to slight feed lag,
          // wait up to birthFormingCandleWaitMs (250ms) for the new bar's `open`, otherwise lock first tick at/after open.
          const oldBarStillShown = Boolean(
            market.formingCandle && market.formingCandle.from < entry.signal.candleOpenTime,
          );
          if (!oldBarStillShown || nowMs - targetOpenMs >= this.cfg.birthFormingCandleWaitMs) {
            entry.signal.candleOpenPrice = market.currentPrice;
            entry.birthPriceCaptured = true;
          }
        }

        const birthZone = calculateBirthPriceZone({
          candleOpenPrice: entry.signal.candleOpenPrice,
          currentPrice: entry.currentPrice,
          recentClosedCandles: market?.recentClosedCandles ?? [],
          formingCandle: market?.formingCandle ?? null,
          config: this.zoneCfg,
        });
        entry.idealZoneMin = birthZone.idealMin;
        entry.idealZoneMax = birthZone.idealMax;
        entry.margin = birthZone.birthTolerance;
        entry.maxDistance = birthZone.birthTolerance;

        const canEvaluateOpen =
          (nowMs >= dispatchStartMs && nowMs <= dispatchDeadlineMs) ||
          (targetCandleBorn && targetOpenMs - nowMs <= 500);

        if (canEvaluateOpen) {
          if (!entry.birthPriceCaptured) {
            entry.state = 'PREPARANDO_PROXIMA_VELA';
            entry.detail = 'Vela alvo a abrir — a aguardar tick de nascimento da nova vela.';
            entry.updatedAt = nowMs;
          } else if (birthZone.inBirthZone) {
            entry.state = 'ENTRADA_VALIDADA';
            entry.detail = `Entrada na abertura da vela no preço de nascimento (${entry.signal.candleOpenPrice.toFixed(5)} · atual ${entry.currentPrice.toFixed(5)}).`;
            entry.dispatched = true;
            entry.updatedAt = nowMs;
            ready.push({
              signal: entry.signal,
              snapshot: this.toSnapshot(entry, nowMs),
              payload: entry.payload,
            });
          } else {
            entry.state = 'AGUARDANDO_RECUO';
            entry.detail = `A aguardar retorno ao preço de nascimento ${entry.signal.candleOpenPrice.toFixed(5)} (atual ${entry.currentPrice.toFixed(5)} · tol ±${birthZone.birthTolerance.toFixed(5)}).`;
            entry.updatedAt = nowMs;
          }
        } else {
          entry.state = 'PREPARANDO_PROXIMA_VELA';
          const remSec = Math.max(0, (dispatchStartMs - nowMs) / 1000);
          entry.detail = `A preparar entrada para a abertura da próxima vela. Abertura em ${remSec.toFixed(1)}s.`;
          entry.updatedAt = nowMs;
        }
        continue;
      }

      // MODALIDADE B: VELA_ATUAL (strict max 30s window + dynamic entry zone)
      const candleCloseMs = (entry.signal.candleOpenTime + entry.signal.timeframeSeconds) * 1000;
      if (nowMs >= candleCloseMs) {
        this.finalizeEntry(
          signalId,
          'SINAL_INVALIDADO',
          'Vela atual fechou antes de surgir ponto de entrada válido.',
          nowMs,
          onEntryFinalized,
        );
        continue;
      }

      if (nowMs >= entry.signal.expiresAt) {
        this.finalizeEntry(
          signalId,
          'TEMPO_ENTRADA_ESGOTADO',
          'TEMPO DE ENTRADA ESGOTADO — 30s sem retorno à zona válida perto da abertura.',
          nowMs,
          onEntryFinalized,
        );
        continue;
      }

      if (!market || !Number.isFinite(market.currentPrice) || market.currentPrice <= 0) {
        entry.state = 'AGUARDANDO_RECUO';
        entry.detail = 'A aguardar atualização de preço em tempo real da corretora.';
        entry.updatedAt = nowMs;
        continue;
      }

      const zone = calculateEntryZone({
        direction: entry.signal.direction,
        candleOpenPrice: entry.signal.candleOpenPrice,
        currentPrice: market.currentPrice,
        recentClosedCandles: market.recentClosedCandles,
        formingCandle: market.formingCandle ?? null,
        observedExtremeInWindow: entry.observedExtremeInWindow,
        previousPrice: entry.previousPrice,
        config: this.zoneCfg,
      });

      entry.idealZoneMin = zone.idealMin;
      entry.idealZoneMax = zone.idealMax;
      entry.margin = zone.margin;
      entry.maxDistance = zone.maxDistance;
      entry.updatedAt = nowMs;

      if (zone.structureBroken) {
        this.finalizeEntry(signalId, 'SINAL_INVALIDADO', zone.reason, nowMs, onEntryFinalized);
        continue;
      }

      if (zone.inZone && zone.continuationConfirmed) {
        entry.state = 'ENTRADA_VALIDADA';
        entry.detail = zone.reason;
        entry.dispatched = true;
        ready.push({
          signal: entry.signal,
          snapshot: this.toSnapshot(entry, nowMs),
          payload: entry.payload,
        });
      } else if (zone.inZone) {
        entry.state = 'ZONA_ENTRADA_IDENTIFICADA';
        entry.detail = zone.reason;
      } else {
        entry.state = 'AGUARDANDO_RECUO';
        entry.detail = zone.reason;
      }
    }

    return ready;
  }

  markOrderSent(signalId: string, sentAtMs: number, priceAtSend: number): void {
    const entry = this.active.get(signalId);
    if (!entry) return;
    entry.state = 'ORDEM_ENVIADA';
    entry.dispatched = true;
    entry.sentAtMs = sentAtMs;
    entry.priceAtSend = priceAtSend;
    entry.detail = `Ordem enviada à corretora às ${new Date(sentAtMs).toISOString().slice(11, 23)} (preço de referência ${priceAtSend.toFixed(5)}).`;
    entry.updatedAt = sentAtMs;
    this.executedDedupKeys.add(entry.dedupKey);
    if (this.executedDedupKeys.size > 500) {
      const first = this.executedDedupKeys.values().next().value;
      if (first) this.executedDedupKeys.delete(first);
    }
  }

  markOrderConfirmed(
    signalId: string,
    params: { brokerOrderId: string; executedAtMs: number; executedPrice: number | null },
  ): EntryTimingOpportunitySnapshot | null {
    const entry = this.active.get(signalId);
    if (!entry) return null;

    const { brokerOrderId, executedAtMs, executedPrice } = params;
    const delayMs = entry.sentAtMs !== null ? Math.max(0, executedAtMs - entry.sentAtMs) : null;
    const refPrice = executedPrice ?? null;
    const targetOpenMs = entry.signal.candleOpenTime * 1000;

    // Honestly evaluate whether the broker actually executed near the planned opening & price.
    // Never falsely claim "open fill" if broker delayed or filled outside the margin!
    let executedAtOpenMatch: boolean | null = null;
    if (refPrice !== null && Number.isFinite(refPrice)) {
      const priceDiff = Math.abs(refPrice - entry.signal.candleOpenPrice);
      const priceOk = priceDiff <= Math.max(entry.margin * 1.15, entry.signal.candleOpenPrice * 0.00005);
      const timeOk =
        entry.signal.opportunityType === 'PROXIMA_VELA'
          ? Math.abs(executedAtMs - targetOpenMs) <= this.cfg.openFillTimeToleranceMs
          : executedAtMs <= entry.signal.expiresAt + this.cfg.openFillTimeToleranceMs;
      executedAtOpenMatch = priceOk && timeOk;
    }

    const detail =
      executedAtOpenMatch === true
        ? `Ordem #${brokerOrderId} confirmada junto à abertura (preço efetivo ${refPrice?.toFixed(5)} · atraso ${delayMs ?? 0}ms).`
        : executedAtOpenMatch === false
          ? `Ordem #${brokerOrderId} confirmada FORA da abertura prevista (alvo ${entry.signal.candleOpenPrice.toFixed(5)} vs efetivo ${refPrice?.toFixed(5) ?? 'N/D'} · atraso ${delayMs ?? 0}ms).`
          : `Ordem #${brokerOrderId} confirmada pela corretora (preço de execução não devolvido · atraso ${delayMs ?? 0}ms).`;

    entry.state = 'OPERACAO_CONFIRMADA';
    entry.brokerOrderId = brokerOrderId;
    entry.executedAt = executedAtMs;
    entry.executedPrice = refPrice;
    entry.delayMs = delayMs;
    entry.executedAtOpenMatch = executedAtOpenMatch;
    entry.detail = detail;
    entry.updatedAt = executedAtMs;

    const snap = this.toSnapshot(entry, executedAtMs);
    this.removeActive(signalId);
    this.pushRecent(snap);
    return snap;
  }

  markInvalidated(signalId: string, reason: string, nowMs: number): EntryTimingOpportunitySnapshot | null {
    return this.finalizeEntry(signalId, 'SINAL_INVALIDADO', reason, nowMs);
  }

  markTimedOut(signalId: string, reason: string, nowMs: number): EntryTimingOpportunitySnapshot | null {
    return this.finalizeEntry(signalId, 'TEMPO_ENTRADA_ESGOTADO', reason, nowMs);
  }

  cancelAll(reason: string, nowMs: number): void {
    for (const signalId of Array.from(this.active.keys())) {
      this.finalizeEntry(signalId, 'SINAL_INVALIDADO', reason, nowMs);
    }
  }

  hasActiveForAsset(asset: string): boolean {
    for (const entry of this.active.values()) {
      if (entry.signal.asset === asset) return true;
    }
    return false;
  }

  hasActiveSignal(signalId: string): boolean {
    return this.active.has(signalId);
  }

  getEntryState(signalId: string): EntryTimingState | null {
    const activeEntry = this.active.get(signalId);
    if (activeEntry) return activeEntry.state;
    const recentEntry = this.recent.find((r) => r.signalId === signalId);
    return recentEntry?.state ?? null;
  }

  getActiveCount(): number {
    return this.active.size;
  }

  getSnapshot(nowMs: number): EntryTimingSnapshot {
    const activeSnaps = Array.from(this.active.values())
      .map((e) => this.toSnapshot(e, nowMs))
      .sort((a, b) => b.identifiedAt - a.identifiedAt);
    return {
      active: activeSnaps,
      recent: [...this.recent],
      serverClockMs: nowMs,
      nextCandleLeadMs: this.cfg.nextCandleLeadMs,
      currentCandleWindowMs: this.cfg.currentCandleWindowMs,
    };
  }

  private finalizeEntry(
    signalId: string,
    terminalState: 'SINAL_INVALIDADO' | 'TEMPO_ENTRADA_ESGOTADO',
    reason: string,
    nowMs: number,
    onEntryFinalized?: (snapshot: EntryTimingOpportunitySnapshot, entry: InternalTimedEntry) => void,
  ): EntryTimingOpportunitySnapshot | null {
    const entry = this.active.get(signalId);
    if (!entry) return null;
    entry.state = terminalState;
    entry.detail = reason;
    entry.updatedAt = nowMs;
    const snap = this.toSnapshot(entry, nowMs);
    this.removeActive(signalId);
    this.pushRecent(snap);
    onEntryFinalized?.(snap, entry);
    return snap;
  }

  private removeActive(signalId: string): void {
    const entry = this.active.get(signalId);
    if (!entry) return;
    this.active.delete(signalId);
    if (this.activeDedupKeys.get(entry.dedupKey) === signalId) {
      this.activeDedupKeys.delete(entry.dedupKey);
    }
  }

  private pushRecent(snap: EntryTimingOpportunitySnapshot): void {
    this.recent.unshift(snap);
    if (this.recent.length > this.cfg.maxRecentEntries) {
      this.recent.length = this.cfg.maxRecentEntries;
    }
  }

  private buildRejectedSnapshot(
    signal: TimedEntrySignal,
    currentPrice: number,
    nowMs: number,
    state: EntryTimingState,
    detail: string,
    windowMaxMs: number,
  ): EntryTimingOpportunitySnapshot {
    return {
      signalId: signal.signalId,
      strategyId: signal.strategyId,
      strategyName: signal.strategyName,
      asset: signal.asset,
      direction: signal.direction,
      timeframeSeconds: signal.timeframeSeconds,
      opportunityType: signal.opportunityType,
      referenceCandleTime: signal.referenceCandleTime,
      candleOpenTime: signal.candleOpenTime,
      candleOpenPrice: signal.candleOpenPrice,
      currentPrice,
      idealZoneMin: signal.candleOpenPrice,
      idealZoneMax: signal.candleOpenPrice,
      margin: 0,
      maxDistance: 0,
      remainingWindowMs: 0,
      windowMaxMs,
      identifiedAt: signal.identifiedAt,
      expiresAt: signal.expiresAt,
      state,
      statusLabel: ENTRY_TIMING_STATE_LABELS[state],
      detail,
      executedAt: null,
      executedPrice: null,
      brokerOrderId: null,
      executedAtOpenMatch: null,
      delayMs: null,
      updatedAt: nowMs,
    };
  }

  private toSnapshot(entry: InternalTimedEntry, nowMs: number): EntryTimingOpportunitySnapshot {
    const remainingWindowMs =
      entry.state === 'OPERACAO_CONFIRMADA' ||
      entry.state === 'SINAL_INVALIDADO' ||
      entry.state === 'TEMPO_ENTRADA_ESGOTADO'
        ? 0
        : entry.signal.opportunityType === 'PROXIMA_VELA'
          ? nowMs < entry.signal.candleOpenTime * 1000 - this.cfg.nextCandleLeadMs
            ? Math.max(0, entry.signal.candleOpenTime * 1000 - this.cfg.nextCandleLeadMs - nowMs)
            : Math.max(0, entry.signal.expiresAt - nowMs)
          : Math.max(0, entry.signal.expiresAt - nowMs);

    return {
      signalId: entry.signal.signalId,
      strategyId: entry.signal.strategyId,
      strategyName: entry.signal.strategyName,
      asset: entry.signal.asset,
      direction: entry.signal.direction,
      timeframeSeconds: entry.signal.timeframeSeconds,
      opportunityType: entry.signal.opportunityType,
      referenceCandleTime: entry.signal.referenceCandleTime,
      candleOpenTime: entry.signal.candleOpenTime,
      candleOpenPrice: entry.signal.candleOpenPrice,
      currentPrice: entry.currentPrice,
      idealZoneMin: entry.idealZoneMin,
      idealZoneMax: entry.idealZoneMax,
      margin: entry.margin,
      maxDistance: entry.maxDistance,
      remainingWindowMs,
      windowMaxMs: entry.windowMaxMs,
      identifiedAt: entry.signal.identifiedAt,
      expiresAt: entry.signal.expiresAt,
      state: entry.state,
      statusLabel: ENTRY_TIMING_STATE_LABELS[entry.state],
      detail: entry.detail,
      executedAt: entry.executedAt,
      executedPrice: entry.executedPrice,
      brokerOrderId: entry.brokerOrderId,
      executedAtOpenMatch: entry.executedAtOpenMatch,
      delayMs: entry.delayMs,
      updatedAt: entry.updatedAt,
    };
  }
}
