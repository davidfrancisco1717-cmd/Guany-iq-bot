import type {
  AssetMarketInfo,
  Candle,
  ConcreteStrategyId,
  MarketModality,
  PriceActionSignal,
  TradeSignalAnalysis,
} from '../../shared/types.ts';

export interface GroqValidationInput {
  asset: string;
  category: AssetMarketInfo['category'];
  otc: boolean;
  modality: MarketModality | 'unknown';
  durationMinutes: number;
  timeframeSeconds: number;
  payoutPercent: number | null;
  analysis: TradeSignalAnalysis;
  candles?: Candle[];
  assetWinRatePercent?: number | null;
  assetSettledTrades?: number;
}

export interface GroqValidationResult {
  used: boolean;
  approved: boolean;
  decision: PriceActionSignal;
  confidenceAdjustment: number;
  reason: string;
  model: string | null;
}

export type GroqFetchFn = typeof fetch;

export async function validateSignalWithGroq(
  input: GroqValidationInput,
  options?: {
    apiKey?: string;
    model?: string;
    timeoutMs?: number;
    fetchFn?: GroqFetchFn;
  },
): Promise<GroqValidationResult> {
  const apiKey = (options?.apiKey ?? process.env.GROQ_API_KEY ?? '').trim();
  const model = (options?.model ?? process.env.GROQ_MODEL ?? 'llama-3.3-70b-versatile').trim();
  const timeoutMs = options?.timeoutMs ?? 2500;
  const fetchFn = options?.fetchFn ?? fetch;

  const proposedDirection: PriceActionSignal =
    input.analysis.direction === 'CALL' || input.analysis.direction === 'PUT'
      ? input.analysis.direction
      : 'HOLD';

  if (!apiKey) {
    return {
      used: false,
      approved: true,
      decision: proposedDirection,
      confidenceAdjustment: 0,
      reason: 'Filtro Groq opcional inativo (GROQ_API_KEY não configurada).',
      model: null,
    };
  }

  // Groq never initiates signals on its own when the technical engine did not propose CALL/PUT
  if (proposedDirection === 'HOLD') {
    return {
      used: false,
      approved: false,
      decision: 'HOLD',
      confidenceAdjustment: 0,
      reason: 'Sem direção técnica CALL/PUT proposta pelo motor — Groq não inicia operações.',
      model,
    };
  }

  const paReport = input.analysis.priceAction.moduleReport;
  const recentClosedCandles = (input.candles ?? [])
    .slice(-8)
    .map((c) => ({
      t: c.from,
      o: c.open,
      h: c.max,
      l: c.min,
      c: c.close,
    }));

  const isMhi =
    input.analysis.strategyUsed === 'MHI' ||
    (input.analysis.strategyName || '').toUpperCase().includes('MHI');

  const payloadSummary = {
    asset: input.asset,
    category: input.category,
    otc: input.otc,
    modality: input.modality,
    timeframeSeconds: input.timeframeSeconds,
    fixedDurationMinutes: input.durationMinutes,
    proposedDirection,
    payoutPercent: input.payoutPercent,
    strategyId: input.analysis.strategyUsed || 'AUTO',
    engine: input.analysis.engineLabel || 'A Lógica do Preço',
    technicalQualityScore: input.analysis.confidenceScore,
    marketContext: {
      marketState: input.analysis.priceAction.marketState,
      structureTag: input.analysis.priceAction.structureTag,
      trend: input.analysis.indicators.trend,
      rsi14: Number(input.analysis.indicators.rsi14.toFixed(1)),
      volatilityState: input.analysis.indicators.volatilityState,
      premiumDiscountZone: input.analysis.priceAction.premiumDiscountZone,
    },
    priceAction: {
      triggerGroup: paReport?.triggerGroup ?? 'NENHUM',
      patternIdentified: paReport?.patternIdentified ?? input.analysis.priceAction.candleReading.name,
      zoneAnalyzed: paReport?.zoneAnalyzed ?? input.analysis.priceAction.explanation.testedZone,
      candleState: paReport?.candleStateLabel ?? input.analysis.priceAction.candleReading.name,
      otherModulesConfirmations: paReport?.otherModulesConfirmations ?? input.analysis.internalModulesUsed ?? [],
    },
    recentClosedOhlcCandles: recentClosedCandles,
    confirmedCriteria: input.analysis.confirmedIndicators.slice(0, 6),
    mhiDetails: input.analysis.mhi
      ? {
          isActiveStrategy: isMhi,
          state: input.analysis.mhi.state,
          cycleLabel: input.analysis.mhi.cycleLabel,
          sequenceTag: input.analysis.mhi.sequenceTag,
          alternationType: input.analysis.mhi.alternationType,
          indecisionCount: input.analysis.mhi.indecisionCount,
          entryWindowOpen: input.analysis.mhi.entryWindowOpen,
        }
      : null,
    assetHistoricalWinRate: input.assetWinRatePercent ?? null,
    assetHistoricalTrades: input.assetSettledTrades ?? 0,
  };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let res: Response;
    try {
      res = await fetchFn('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          temperature: 0.1,
          max_tokens: 180,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content:
                'You are a strict secondary validation filter for an automated binary options trading engine ("A Lógica do Preço"). ' +
                'Never initiate trades or suggest reversing against the engine. Validate the proposedDirection ("CALL" or "PUT") using the provided closed OHLC candles, zoneAnalyzed, patternIdentified, timeframeSeconds, fixedDurationMinutes, and marketContext. ' +
                'You MUST respond strictly in JSON with exact keys: ' +
                '{"decision": "CALL" | "PUT" | "HOLD", "confidenceAdjustment": integer between -10 and 5, "reason": "short Portuguese explanation"}. ' +
                'Return "HOLD" if there is any structural contradiction, false breakout risk, exhaustion, poor candle confirmation, or mismatch with the zone/timeframe.',
            },
            {
              role: 'user',
              content: JSON.stringify(payloadSummary),
            },
          ],
        }),
      });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      return {
        used: true,
        approved: false,
        decision: 'HOLD',
        confidenceAdjustment: 0,
        reason: `Filtro Groq bloqueou entrada por indisponibilidade/erro HTTP ${res.status}.`,
        model,
      };
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = data.choices?.[0]?.message?.content?.trim();
    if (!rawContent) {
      return {
        used: true,
        approved: false,
        decision: 'HOLD',
        confidenceAdjustment: 0,
        reason: 'Filtro Groq bloqueou entrada por resposta vazia.',
        model,
      };
    }

    const parsed = JSON.parse(rawContent) as {
      decision?: unknown;
      approved?: unknown;
      confidenceAdjustment?: unknown;
      reason?: unknown;
    };

    const rawDecision = typeof parsed.decision === 'string' ? parsed.decision.trim().toUpperCase() : '';
    const decision: PriceActionSignal =
      rawDecision === 'CALL' || rawDecision === 'PUT' || rawDecision === 'HOLD'
        ? rawDecision
        : parsed.approved === true
          ? proposedDirection
          : 'HOLD';

    // Strict veto rule: only approve if Groq explicitly confirms the exact proposedDirection
    const approved = decision === proposedDirection && parsed.approved !== false;

    const rawAdj = Number(parsed.confidenceAdjustment ?? 0);
    const confidenceAdjustment = Number.isFinite(rawAdj)
      ? Math.max(-10, Math.min(5, Math.round(rawAdj)))
      : 0;

    const reason =
      typeof parsed.reason === 'string' && parsed.reason.trim()
        ? parsed.reason.trim()
        : approved
          ? `Validação Groq confirmou ${decision}.`
          : decision === 'HOLD'
            ? 'Filtro Groq retornou HOLD e vetou a operação.'
            : `Filtro Groq divergiu (${decision} vs ${proposedDirection}) e vetou a operação.`;

    return {
      used: true,
      approved,
      decision,
      confidenceAdjustment,
      reason,
      model,
    };
  } catch (err) {
    return {
      used: true,
      approved: false,
      decision: 'HOLD',
      confidenceAdjustment: 0,
      reason: `Filtro Groq bloqueou entrada por timeout/falha (${err instanceof Error ? err.message : 'rede'}).`,
      model,
    };
  }
}

export function formatGroqStrategyTag(strategyId?: ConcreteStrategyId | null): string {
  return strategyId ?? 'AUTO';
}
