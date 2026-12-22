import crypto from 'node:crypto';
import type {
  AllowedMarketFilter,
  AssetMarketInfo,
  BotConfig,
  Candle,
  CatalogCategory,
  CatalogEntry,
  CatalogStrategySummary,
  CentralManagerDecision,
  IndependentStrategyAnalysis,
  MarketCategory,
  TradeDirection,
  TradeSignalAnalysis,
} from '../../shared/types.ts';

export function classifyMarketCategory(
  asset: string,
  assetInfo?: AssetMarketInfo | null,
): MarketCategory {
  if (assetInfo?.otc === true || assetInfo?.category === 'OTC') {
    return 'OTC';
  }
  const upper = String(asset || '').trim().toUpperCase();
  if (upper.includes('-OTC') || upper.endsWith('_OTC') || upper.endsWith('OTC')) {
    return 'OTC';
  }
  return 'MERCADO_ABERTO';
}

export function isAssetAllowedByMarketFilter(
  marketCategory: MarketCategory,
  filter?: AllowedMarketFilter | null,
): boolean {
  if (!filter || filter === 'BOTH') return true;
  if (filter === 'OPEN_ONLY') return marketCategory === 'MERCADO_ABERTO';
  if (filter === 'OTC_ONLY') return marketCategory === 'OTC';
  return true;
}

function makeCatalogId(parts: Array<string | number>): string {
  return crypto
    .createHash('sha1')
    .update(parts.join('|'))
    .digest('hex')
    .slice(0, 24);
}

function resolveStrategyCatalogCategory(
  signal: IndependentStrategyAnalysis,
  analysis: TradeSignalAnalysis,
): CatalogCategory {
  if (signal.authorized && (signal.direction === 'CALL' || signal.direction === 'PUT')) {
    return 'OPORTUNIDADE_ACEITA';
  }
  switch (signal.strategyId) {
    case 'CONEXAO_LOTES':
      return 'LOTE';
    case 'VELAS_DE_FORCA':
    case 'VELA_DE_COMANDO':
      return 'VELA_FORCA';
    case 'REGIOES_DEFESA':
    case 'TRAVAMENTO_PAVIO':
    case 'FINAL_DE_TAXA':
      return 'REGIAO_DEFESA';
    case 'MHI':
    case 'TERCEIRA_VELA':
      return 'SEQUENCIA_VELAS';
    case 'PADROES_REPETITIVOS':
    case 'PRICE_ACTION':
    case 'PRIMEIRO_REGISTO':
    case 'DUPLA_POSICAO':
      return 'PADRAO';
    case 'DETECTOR_FRAQUEZA':
      return 'REVERSAO';
    case 'CONTEXTO_GRAFICO':
    case 'ESPACO_LIVRE':
    case 'ANTI_LOSS_FLOW':
      return analysis.strengthWeakness?.movementClass === 'REVERSÃO' ? 'REVERSAO' : 'FLUXO';
    default:
      return signal.authorized ? 'OPORTUNIDADE_ACEITA' : 'OPORTUNIDADE_REJEITADA';
  }
}

function describeCandleSequence(candles: Candle[]): string {
  const closed = candles.slice(-4, -1);
  if (closed.length === 0) return 'SEM_SEQUENCIA';
  return closed
    .map((c) => {
      if (c.close > c.open) return 'ALTA';
      if (c.close < c.open) return 'BAIXA';
      return 'DOJI';
    })
    .join(' -> ');
}

export function buildCatalogEntriesFromAnalysis(params: {
  asset: string;
  assetInfo?: AssetMarketInfo | null;
  analysis: TradeSignalAnalysis;
  candles: Candle[];
  config: BotConfig;
  centralDecision?: CentralManagerDecision | null;
  recordedAt?: number;
}): CatalogEntry[] {
  const { asset, assetInfo, analysis, candles, config, centralDecision } = params;
  const recordedAt = params.recordedAt ?? Date.now();
  const marketCategory = classifyMarketCategory(asset, assetInfo);
  const timeframeSeconds = analysis.timeframeSeconds || config.timeframeSeconds;
  const durationMinutes = analysis.durationMinutes || config.durationMinutes;
  const closedCandles = candles.length > 1 ? candles.slice(0, -1) : candles;
  const lastClosed = closedCandles[closedCandles.length - 1];
  const candleTime = analysis.closedCandleTime ?? lastClosed?.from ?? Math.floor(recordedAt / 1000);

  const sequenceSummary = describeCandleSequence(candles);
  const flowSummary = analysis.antiLossFlow
    ? `${analysis.antiLossFlow.flow} · ${analysis.antiLossFlow.decision}`
    : analysis.indicators.trend;
  const lotSummary = analysis.lotForceDefense?.activeLot
    ? `${analysis.lotForceDefense.activeLot.originRegion} (${analysis.lotForceDefense.activeLot.status})`
    : analysis.thirdCandleLot?.lotZoneDescription || analysis.lotForceDefense?.state || undefined;
  const strengthSummary = analysis.strengthWeakness?.candleStrength?.classification
    ? String(analysis.strengthWeakness.candleStrength.classification)
    : analysis.logicaDoPreco?.strengthCandle?.note;
  const defenseSummary = analysis.lotForceDefense?.nextDefense
    ? `${analysis.lotForceDefense.nextDefense.side} (${analysis.lotForceDefense.nextDefense.distanceAtr.toFixed(2)}x range)`
    : analysis.logicaDoPreco?.buyerDefenses?.length || analysis.logicaDoPreco?.sellerDefenses?.length
      ? `Comp:${analysis.logicaDoPreco.buyerDefenses.length} / Vend:${analysis.logicaDoPreco.sellerDefenses.length}`
      : undefined;
  const breakoutSummary = analysis.strengthWeakness?.breakoutClass
    ? String(analysis.strengthWeakness.breakoutClass)
    : analysis.chartContextWickTrap?.reason;
  const reversalSummary = analysis.strengthWeakness?.movementClass
    ? String(analysis.strengthWeakness.movementClass)
    : analysis.logicaDoPreco?.firstRecord?.statusLabel;

  const entries: CatalogEntry[] = [];
  const signals = analysis.independentSignals ?? [];

  for (const sig of signals) {
    const dir: TradeDirection = sig.direction === 'PUT' ? 'PUT' : 'CALL';
    const category = resolveStrategyCatalogCategory(sig, analysis);
    const patternOrEvent = sig.authorized
      ? `${sig.strategyName} (${sig.direction})`
      : sig.rejectionReason || `${sig.strategyName} (HOLD)`;

    entries.push({
      id: makeCatalogId([
        sig.strategyId,
        asset,
        marketCategory,
        timeframeSeconds,
        durationMinutes,
        candleTime,
        category,
      ]),
      strategyId: sig.strategyId,
      strategyName: sig.strategyName,
      asset,
      marketCategory,
      timeframeSeconds,
      durationMinutes,
      candleTime,
      category,
      patternOrEvent,
      direction: dir,
      decision: dir,
      accepted: sig.authorized && (sig.direction === 'CALL' || sig.direction === 'PUT'),
      confidenceScore: Math.round(sig.score),
      reason: sig.rejectionReason || sig.rationale,
      flowSummary,
      lotSummary,
      strengthSummary,
      defenseSummary,
      breakoutSummary,
      reversalSummary,
      sequenceSummary,
      metadata: {
        centralAction: centralDecision?.action ?? null,
        selectedByCentral: centralDecision?.selectedSignal?.strategyId === sig.strategyId,
        rawDirection: sig.direction,
        payoutPercent: assetInfo?.payoutPercent ?? null,
      },
      recordedAt,
    });
  }

  // Record explicit structural observation entries on the active candle (breakouts, reversals, lots, sequences)
  if (analysis.strengthWeakness?.breakoutClass === 'ROMPIMENTO CONFIRMADO') {
    entries.push({
      id: makeCatalogId([
        'STRUCT_BREAKOUT',
        asset,
        marketCategory,
        timeframeSeconds,
        durationMinutes,
        candleTime,
        'ROMPIMENTO',
      ]),
      strategyId: 'ROMPIMENTO_RETESTE',
      strategyName: 'Rompimento Confirmado',
      asset,
      marketCategory,
      timeframeSeconds,
      durationMinutes,
      candleTime,
      category: 'ROMPIMENTO',
      patternOrEvent: breakoutSummary || 'Rompimento confirmado em vela fechada',
      direction: analysis.direction === 'PUT' ? 'PUT' : 'CALL',
      decision: analysis.direction === 'PUT' ? 'PUT' : 'CALL',
      accepted: analysis.direction === 'CALL' || analysis.direction === 'PUT',
      confidenceScore: Math.round(analysis.confidenceScore),
      reason: analysis.diagnosticsSummary || 'Rompimento real catalogado',
      flowSummary,
      breakoutSummary,
      sequenceSummary,
      recordedAt,
    });
  }

  if (analysis.strengthWeakness?.movementClass === 'REVERSÃO') {
    entries.push({
      id: makeCatalogId([
        'STRUCT_REVERSAL',
        asset,
        marketCategory,
        timeframeSeconds,
        durationMinutes,
        candleTime,
        'REVERSAO',
      ]),
      strategyId: 'DETECTOR_FRAQUEZA',
      strategyName: 'Reversão Estrutural',
      asset,
      marketCategory,
      timeframeSeconds,
      durationMinutes,
      candleTime,
      category: 'REVERSAO',
      patternOrEvent: reversalSummary || 'Reversão catalogada',
      direction: analysis.direction === 'PUT' ? 'PUT' : 'CALL',
      decision: analysis.direction === 'PUT' ? 'PUT' : 'CALL',
      accepted: analysis.direction === 'CALL' || analysis.direction === 'PUT',
      confidenceScore: Math.round(analysis.confidenceScore),
      reason: analysis.diagnosticsSummary || 'Reversão identificada no fluxo',
      flowSummary,
      reversalSummary,
      sequenceSummary,
      recordedAt,
    });
  }

  if (centralDecision && centralDecision.selectedSignal) {
    const chosen = centralDecision.selectedSignal;
    const isAccepted = centralDecision.action === 'EXECUTAR';
    const cat: CatalogCategory = isAccepted ? 'OPORTUNIDADE_ACEITA' : 'OPORTUNIDADE_REJEITADA';
    entries.push({
      id: makeCatalogId([
        `CENTRAL_${chosen.strategyId}`,
        asset,
        marketCategory,
        timeframeSeconds,
        durationMinutes,
        candleTime,
        cat,
      ]),
      strategyId: chosen.strategyId,
      strategyName: chosen.strategyName,
      asset,
      marketCategory,
      timeframeSeconds,
      durationMinutes,
      candleTime,
      category: cat,
      patternOrEvent: isAccepted
        ? `Entrada Autorizada · ${chosen.strategyName}`
        : `Bloqueada · ${centralDecision.action}`,
      direction: chosen.direction === 'PUT' ? 'PUT' : 'CALL',
      decision: chosen.direction === 'PUT' ? 'PUT' : 'CALL',
      accepted: isAccepted,
      confidenceScore: Math.round(chosen.score),
      reason: centralDecision.reason,
      flowSummary,
      lotSummary,
      strengthSummary,
      defenseSummary,
      breakoutSummary,
      reversalSummary,
      sequenceSummary,
      metadata: {
        centralAction: centralDecision.action,
        conflictingCount: centralDecision.conflictingSignals.length,
      },
      recordedAt,
    });
  }

  return entries;
}

export function summarizeCatalogInMemory(entries: CatalogEntry[]): CatalogStrategySummary[] {
  const map = new Map<string, CatalogStrategySummary & { scoreSum: number }>();
  for (const e of entries) {
    const key = `${e.strategyId}::${e.marketCategory}`;
    const existing = map.get(key) ?? {
      strategyId: e.strategyId,
      strategyName: e.strategyName,
      marketCategory: e.marketCategory,
      totalCataloged: 0,
      acceptedCount: 0,
      rejectedCount: 0,
      patternsCount: 0,
      breakoutsCount: 0,
      reversalsCount: 0,
      lotsCount: 0,
      executedTrades: 0,
      wins: 0,
      losses: 0,
      draws: 0,
      winRatePercent: 0,
      netProfit: 0,
      avgScore: 0,
      lastSeenAt: 0,
      scoreSum: 0,
    };
    existing.totalCataloged += 1;
    if (e.accepted) existing.acceptedCount += 1;
    else existing.rejectedCount += 1;
    if (e.category === 'PADRAO' || e.category === 'SEQUENCIA_VELAS') existing.patternsCount += 1;
    if (e.category === 'ROMPIMENTO') existing.breakoutsCount += 1;
    if (e.category === 'REVERSAO') existing.reversalsCount += 1;
    if (e.category === 'LOTE') existing.lotsCount += 1;
    existing.scoreSum += e.confidenceScore;
    existing.avgScore = Math.round(existing.scoreSum / existing.totalCataloged);
    existing.lastSeenAt = Math.max(existing.lastSeenAt, e.recordedAt);
    map.set(key, existing);
  }
  return Array.from(map.values()).map(({ scoreSum: _s, ...rest }) => rest);
}
