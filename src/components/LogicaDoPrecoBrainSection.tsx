import { useState } from 'react';
import { BookOpen, ChevronDown, ChevronUp, Cpu } from 'lucide-react';
import type {
  CommandCandleAnalysis,
  KnowledgeConceptEntry,
  LogicaDoPrecoSnapshot,
  PatternPerformanceStat,
  PriceActionSnapshot,
  TradeSignalAnalysis,
} from '../../shared/types.ts';
import { formatTimeframeLabel } from '../utils/timeframeLabels.ts';
import { CollapsiblePanel, DecisionBadge, EmptyState } from './ui/TerminalPrimitives.tsx';

const STAGE_LABELS: Record<LogicaDoPrecoSnapshot['decisionStage'], string> = {
  INFORMACAO: '1 · Informação',
  CONFIRMACAO: '2 · Confirmação',
  OPORTUNIDADE: '3 · Oportunidade',
  ENTRADA: '4 · Entrada Validada',
  AUSENCIA_OPORTUNIDADE: 'Ausência de Oportunidade',
};

function fmtPrice(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value < 5 ? value.toFixed(5) : value < 200 ? value.toFixed(3) : value.toFixed(2);
}

interface EngineModuleCardData {
  id: string;
  name: string;
  status: string;
  active: boolean;
  lastAnalysis: string;
  result: string;
  explanation: string;
  dataUsed: string;
}

export function GuanyIntelligenceEngineGrid({
  asset,
  analysis,
}: {
  asset: string;
  analysis?: TradeSignalAnalysis;
}) {
  const [filterMode, setFilterMode] = useState<'ACTIVE' | 'ALL'>('ACTIVE');

  const logic = analysis?.logicaDoPreco;
  const cmd = analysis?.commandCandle;
  const lastTimeStr = analysis
    ? new Date(analysis.timestamp).toLocaleTimeString('pt-PT')
    : 'A aguardar leitura';

  if (!analysis || !logic) {
    return (
      <section className="terminal-panel rounded-lg p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <Cpu className="w-4 h-4 text-[#00FF88]" />
          <div>
            <h2 className="font-display text-base font-semibold text-[#EAF7F0]">
              GUANY INTELLIGENCE ENGINE
            </h2>
            <p className="text-xs text-[#82958B]">
              Estado em tempo real dos 16 módulos ligados ao motor de análise ({asset}).
            </p>
          </div>
        </div>
        <EmptyState
          title="Motor a aguardar histórico mínimo de velas fechadas"
          description="Assim que a corretora enviar pelo menos 40 velas reais para o ativo selecionado, os 16 módulos do GUANY INTELLIGENCE ENGINE exibirão as leituras reais."
        />
      </section>
    );
  }

  const activeBuyerDefs = logic.buyerDefenses.filter((d) => !d.expired);
  const activeSellerDefs = logic.sellerDefenses.filter((d) => !d.expired);
  const openWicks = logic.pendingWickLiquidity.filter((w) => !w.closedByPrice);

  const modules: EngineModuleCardData[] = [
    {
      id: 'candle-reading',
      name: 'Leitura de candles',
      status: logic.analyzedClosedCandlesCount >= 40 ? 'Ativo' : 'A aguardar dados',
      active: true,
      lastAnalysis: lastTimeStr,
      result: `${logic.candleReading.direction} · Corpo ${logic.candleReading.bodyPercent.toFixed(0)}%`,
      explanation: `${logic.candleReading.upperWickMeaning} ${logic.candleReading.lowerWickMeaning}`,
      dataUsed: `A:${fmtPrice(logic.candleReading.open)} F:${fmtPrice(logic.candleReading.close)} · Pavio Sup:${logic.candleReading.upperWickPercent.toFixed(1)}% Inf:${logic.candleReading.lowerWickPercent.toFixed(1)}%`,
    },
    {
      id: 'command-candle',
      name: 'Velas de comando',
      status: logic.commandCandleEbook.detected || cmd?.commandCandleDetected ? 'Detetada' : 'Monitorização',
      active: logic.commandCandleEbook.detected || Boolean(cmd?.commandCandleDetected),
      lastAnalysis: lastTimeStr,
      result: logic.commandCandleEbook.detected
        ? `${logic.commandCandleEbook.direction} (${logic.commandCandleEbook.breakoutCount}/3 romp.)`
        : cmd?.operationModelLabel || 'Sem comando ativo',
      explanation: logic.commandCandleEbook.note || cmd?.explanation || 'Sem vela de comando ativa.',
      dataUsed: `Domínio: ${fmtPrice(logic.commandCandleEbook.domainOpen)} · Corpo: ${cmd?.metrics.bodyPercent.toFixed(1) ?? '0'}% · Expansão: ${cmd?.metrics.bodyVsLookbackRatio.toFixed(2) ?? '0'}x`,
    },
    {
      id: 'final-rate',
      name: 'Velas finais de taxa',
      status: logic.finalRateCandle.detected ? 'Detetada' : 'Monitorização',
      active: logic.finalRateCandle.detected,
      lastAnalysis: lastTimeStr,
      result: logic.finalRateCandle.detected
        ? `${logic.finalRateCandle.side} · Domínio ${logic.finalRateCandle.closedInsideDomain}`
        : 'Não detetada',
      explanation: logic.finalRateCandle.note,
      dataUsed: `Abertura: ${fmtPrice(logic.finalRateCandle.openLevel)} · Pavio: ${fmtPrice(logic.finalRateCandle.relevantWickTip)}`,
    },
    {
      id: 'first-record',
      name: 'Primeiro Registo',
      status: logic.firstRecord.identified ? logic.firstRecord.activeRecord?.state || 'Ativo' : 'Monitorização',
      active: logic.firstRecord.identified,
      lastAnalysis: lastTimeStr,
      result: `${logic.firstRecord.statusLabel} (${logic.firstRecord.decision})`,
      explanation: logic.firstRecord.decisionReason,
      dataUsed: logic.firstRecord.activeRecord
        ? `Abertura: ${fmtPrice(logic.firstRecord.activeRecord.openPrice)} · Região: ${fmtPrice(logic.firstRecord.activeRecord.regionLow)}–${fmtPrice(logic.firstRecord.activeRecord.regionHigh)}`
        : `${logic.firstRecord.historicalRecords.length} registos no histórico recente`,
    },
    {
      id: 'double-position',
      name: 'Dupla Posição',
      status: logic.doublePositionDetail.identified ? logic.doublePositionDetail.state : 'Monitorização',
      active: logic.doublePositionDetail.identified,
      lastAnalysis: lastTimeStr,
      result: logic.doublePositionDetail.identified
        ? `${logic.doublePositionDetail.type} · ${logic.doublePositionDetail.decision}`
        : 'Sem padrão ativo',
      explanation: logic.doublePositionDetail.explanation,
      dataUsed: logic.doublePositionDetail.secondCandle
        ? `2ª vela fechou em ${logic.doublePositionDetail.secondCandleClosedInFirstWick} (${fmtPrice(logic.doublePositionDetail.secondCandle.close)})`
        : 'A aguardar 2 velas consecutivas compatíveis',
    },
    {
      id: 'triple-position',
      name: 'Tripla Posição',
      status: logic.triplePosition.detected ? 'Detetada' : 'Monitorização',
      active: logic.triplePosition.detected,
      lastAnalysis: lastTimeStr,
      result: logic.triplePosition.detected ? logic.triplePosition.classification : 'Não detetada',
      explanation: logic.triplePosition.note,
      dataUsed: `Conexão lote: ${logic.triplePosition.connectedWithLot ? 'Sim' : 'Não'} · Rompeu defesa: ${logic.triplePosition.brokeDefense ? 'Sim' : 'Não'}`,
    },
    {
      id: 'new-high-low',
      name: 'Novas altas e novas baixas',
      status: logic.novaAltaBaixa.classification !== 'NENHUM' ? 'Ativo' : 'Monitorização',
      active: logic.novaAltaBaixa.classification !== 'NENHUM',
      lastAnalysis: lastTimeStr,
      result: `${logic.novaAltaBaixa.classification} · ${logic.peranteLote.classification}`,
      explanation: `${logic.novaAltaBaixa.note} ${logic.peranteLote.note}`,
      dataUsed: `1º Registo: ${fmtPrice(logic.novaAltaBaixa.firstRecordOpen)} · Extremo: ${fmtPrice(logic.novaAltaBaixa.newExtremeWick)}`,
    },
    {
      id: 'defenses',
      name: 'Defesas',
      status: activeBuyerDefs.length + activeSellerDefs.length > 0 ? 'Ativas' : 'Sem defesas',
      active: activeBuyerDefs.length + activeSellerDefs.length > 0,
      lastAnalysis: lastTimeStr,
      result: `Compra: ${activeBuyerDefs.length} · Venda: ${activeSellerDefs.length}`,
      explanation: 'Marcações de reversão válidas até no máximo 3 rompimentos por nível.',
      dataUsed: `Próx. C: ${fmtPrice(activeBuyerDefs[0]?.extremePrice)} · Próx. V: ${fmtPrice(activeSellerDefs[0]?.extremePrice)}`,
    },
    {
      id: 'lots-divisions',
      name: 'Lotes e divisões',
      status: logic.activeLots.length > 0 ? 'Mapeado' : 'A aguardar',
      active: logic.activeLots.length > 0,
      lastAnalysis: lastTimeStr,
      result: `${logic.activeLots.length} lotes · ${logic.microlots.length} microlotes`,
      explanation: logic.newPosition.detected
        ? `Nova posição (${logic.newPosition.trigger}) em ${fmtPrice(logic.newPosition.openLevel)}.`
        : 'Domínios compradores e vendedores separados por reversões e divisões.',
      dataUsed: logic.activeLots[logic.activeLots.length - 1]
        ? `Último lote: ${logic.activeLots[logic.activeLots.length - 1].kind} (${logic.activeLots[logic.activeLots.length - 1].candleCount}v)`
        : 'Sem lotes ativos',
    },
    {
      id: 'pressure-hl',
      name: 'Pressão de alta e baixa',
      status: logic.pressures.altaDetected || logic.pressures.baixaDetected ? 'Ativa' : 'Neutra',
      active: logic.pressures.altaDetected || logic.pressures.baixaDetected,
      lastAnalysis: lastTimeStr,
      result: `Alta: ${logic.pressures.altaDetected ? 'SIM' : 'NÃO'} · Baixa: ${logic.pressures.baixaDetected ? 'SIM' : 'NÃO'}`,
      explanation: logic.pressures.summary,
      dataUsed: `Rompeu defesa: ${logic.pressures.brokeDomainOrDefense ? 'Sim' : 'Não'} · Conflito: ${logic.pressures.indecisionByConflictOrTrap ? 'Sim' : 'Não'}`,
    },
    {
      id: 'pressure-nhnl',
      name: 'Pressão de nova alta e nova baixa',
      status: logic.pressures.novaAltaDetected || logic.pressures.novaBaixaDetected ? 'Ativa' : 'Neutra',
      active: logic.pressures.novaAltaDetected || logic.pressures.novaBaixaDetected,
      lastAnalysis: lastTimeStr,
      result: `Nova Alta: ${logic.pressures.novaAltaDetected ? 'SIM' : 'NÃO'} · Nova Baixa: ${logic.pressures.novaBaixaDetected ? 'SIM' : 'NÃO'}`,
      explanation: logic.pressures.trappedOnPreviousPosition
        ? 'Pressão travada na posição anterior.'
        : 'Avaliação da intenção direcional na reversão entre lotes opostos.',
      dataUsed: `Conflito simultâneo: ${logic.pressures.indecisionByConflictOrTrap ? 'Detetado' : 'Ausente'}`,
    },
    {
      id: 'strength-candles',
      name: 'Velas de força',
      status: logic.strengthCandle.detected ? 'Detetada' : 'Monitorização',
      active: logic.strengthCandle.detected,
      lastAnalysis: lastTimeStr,
      result: logic.strengthCandle.detected ? logic.strengthCandle.kind : 'Não detetada',
      explanation: logic.strengthCandle.note,
      dataUsed: `Rompeu posição: ${logic.strengthCandle.closedBeyondRelevantPosition ? 'Sim' : 'Não'} · Armadilha: ${logic.strengthCandle.nearOppositeStrengthTrap ? 'Sim' : 'Não'}`,
    },
    {
      id: 'deinstallation',
      name: 'Desinstalação',
      status: logic.deinstallTransfer.deinstallationDetected ? 'Detetada' : 'Monitorização',
      active: logic.deinstallTransfer.deinstallationDetected,
      lastAnalysis: lastTimeStr,
      result: logic.deinstallTransfer.deinstallationDetected
        ? `${logic.deinstallTransfer.deinstallationLocation} -> ${logic.deinstallTransfer.deinstallationBias}`
        : 'Não detetada',
      explanation: logic.deinstallTransfer.deinstallationNote,
      dataUsed: `Local: ${logic.deinstallTransfer.deinstallationLocation} · Viés: ${logic.deinstallTransfer.deinstallationBias}`,
    },
    {
      id: 'transfer',
      name: 'Transferência',
      status: logic.deinstallTransfer.transferDetected ? 'Detetada' : 'Monitorização',
      active: logic.deinstallTransfer.transferDetected,
      lastAnalysis: lastTimeStr,
      result: logic.deinstallTransfer.transferDetected
        ? logic.deinstallTransfer.transferDirection
        : 'Não detetada',
      explanation: logic.deinstallTransfer.transferNote,
      dataUsed: `Confluências: ${logic.deinstallTransfer.transferConfluences.length}`,
    },
    {
      id: 'wick-liquidity',
      name: 'Liquidez dos pavios',
      status: openWicks.length > 0 ? 'Pendente' : 'Equilibrada',
      active: openWicks.length > 0,
      lastAnalysis: lastTimeStr,
      result: `${openWicks.length} pendentes (${logic.pendingWickLiquidity.length} total)`,
      explanation: logic.timingNote,
      dataUsed: openWicks[0]
        ? `Alvo #${openWicks[0].rank}: ${fmtPrice(openWicks[0].price)} (${openWicks[0].distanceAtr.toFixed(2)}x range)`
        : 'Sem pavios pendentes próximos',
    },
    {
      id: 'general-confluence',
      name: 'Confluência geral',
      status: analysis.dataFresh ? 'Sincronizada' : 'Dados desatualizados',
      active: analysis.direction !== 'AGUARDAR',
      lastAnalysis: lastTimeStr,
      result: `${analysis.direction} · ${analysis.confidenceScore}/100`,
      explanation:
        analysis.direction === 'AGUARDAR'
          ? analysis.rejectionReasons[0] || logic.explanation
          : analysis.confirmedIndicators[0] || logic.explanation,
      dataUsed: `CALL: ${logic.confluencesBull.length} · PUT: ${logic.confluencesBear.length} · Conflitos: ${logic.conflicts.length}`,
    },
  ];

  const activeCount = modules.filter((m) => m.active).length;
  const visibleModules =
    filterMode === 'ACTIVE' ? modules.filter((m) => m.active) : modules;

  return (
    <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Cpu className="w-4 h-4 text-[#00FF88] shrink-0" />
          <div>
            <h2 className="font-display text-base font-semibold text-[#EAF7F0]">
              GUANY INTELLIGENCE ENGINE
            </h2>
            <p className="text-xs text-[#82958B]">
              {activeCount} de 16 módulos ativos nas velas fechadas de {asset}.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-[#101a16] border border-[rgba(85,125,105,0.22)] rounded-lg">
            <button
              type="button"
              onClick={() => setFilterMode('ACTIVE')}
              className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                filterMode === 'ACTIVE'
                  ? 'bg-[#00FF88] text-[#050807] font-semibold'
                  : 'text-[#82958B] hover:text-[#EAF7F0]'
              }`}
            >
              Ativos ({activeCount})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('ALL')}
              className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                filterMode === 'ALL'
                  ? 'bg-[#00FF88] text-[#050807] font-semibold'
                  : 'text-[#82958B] hover:text-[#EAF7F0]'
              }`}
            >
              Todos (16)
            </button>
          </div>

          <DecisionBadge decision={analysis.direction} size="sm" />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
        {visibleModules.map((mod) => (
          <article
            key={mod.id}
            className="bg-[#101a16] border border-[rgba(85,125,105,0.22)] rounded-lg p-3.5 flex flex-col justify-between gap-2 text-xs"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display font-semibold text-[#EAF7F0] truncate">{mod.name}</h3>
                <span
                  className={`font-mono text-[10.5px] font-semibold shrink-0 ${
                    mod.active ? 'text-[#00FF88]' : 'text-[#82958B]'
                  }`}
                >
                  {mod.status}
                </span>
              </div>

              <p className="font-mono text-[11px] font-semibold text-[#EAF7F0]">{mod.result}</p>
              <p className="text-[11px] text-[#82958B] leading-relaxed line-clamp-3">
                {mod.explanation}
              </p>
            </div>

            <div className="pt-2 border-t border-[rgba(85,125,105,0.2)] space-y-0.5 text-[10.5px] font-mono text-[#82958B] tabular-nums">
              <p className="truncate text-[#EAF7F0]/90" title={mod.dataUsed}>
                {mod.dataUsed}
              </p>
              <p>Última leitura: {mod.lastAnalysis}</p>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

export function PriceActionModuleDiagnosticCard({
  asset,
  analysis,
  timeframeSeconds,
  durationMinutes,
}: {
  asset: string;
  analysis?: TradeSignalAnalysis;
  timeframeSeconds: number;
  durationMinutes: number;
}) {
  const pa: PriceActionSnapshot | undefined = analysis?.priceAction;
  const report = pa?.moduleReport;
  if (!analysis || !pa || !report) return null;

  const sb = report.scoreBreakdown;

  return (
    <div className="p-4 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.28)] space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-sm font-semibold text-[#EAF7F0]">
            Módulo Interno: Price Action — {asset}
          </h3>
          <p className="text-[11px] text-[#82958B] mt-0.5">
            Filtros de mercado, zonas S&amp;R adaptativas, gatilhos em velas fechadas e qualidade técnica verificável (sem probabilidade fictícia).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-2.5 py-0.5 rounded border font-mono text-[11px] font-bold ${
              report.approved
                ? 'bg-[#00FF88]/15 text-[#00FF88] border-[#00FF88]/40'
                : 'bg-[#F5C451]/15 text-[#F5C451] border-[#F5C451]/40'
            }`}
          >
            Price Action: {report.approved ? 'APROVADO' : 'REJEITADO'}
          </span>
          <span className="px-2 py-0.5 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.28)] font-mono text-[11px] font-semibold text-[#EAF7F0]">
            Direção: {report.proposedDirection}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
        <div className="p-2.5 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)]">
          <span className="text-[11px] text-[#82958B] block">Padrão Identificado</span>
          <span className="font-mono font-semibold text-[#00FF88] mt-0.5 block">
            {report.patternIdentified}
          </span>
          <span className="font-mono text-[10px] text-[#82958B] block mt-0.5">
            Grupo: {report.triggerGroup}
          </span>
        </div>

        <div className="p-2.5 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)]">
          <span className="text-[11px] text-[#82958B] block">Zona Analisada</span>
          <span className="font-mono font-semibold text-[#EAF7F0] mt-0.5 block truncate" title={report.zoneAnalyzed}>
            {report.zoneAnalyzed}
          </span>
          <span className="font-mono text-[10px] text-[#82958B] block mt-0.5">
            {report.analysisDataUsed.activeZonesCount} zonas mapeadas · Tol. {report.analysisDataUsed.adaptiveZoneTolerance}
          </span>
        </div>

        <div className="p-2.5 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)]">
          <span className="text-[11px] text-[#82958B] block">Qualidade Técnica (0–100)</span>
          <span className="font-mono font-bold text-[#EAF7F0] mt-0.5 block tabular-nums">
            {report.technicalQualityScore}/100
          </span>
          <span className="font-mono text-[10px] text-[#82958B] block mt-0.5 tabular-nums">
            Z:{sb.zoneQuality}/20 · V:{sb.candleConfirmation}/20 · E:{sb.marketStructure}/20 · T:{sb.trendContext}/15 · R:{sb.riskAndRoom}/15 · M:{sb.internalModulesConfluence}/10
          </span>
        </div>

        <div className="p-2.5 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)]">
          <span className="text-[11px] text-[#82958B] block">Timeframe &amp; Expiração Fixa</span>
          <span className="font-mono font-semibold text-[#EAF7F0] mt-0.5 block">
            {report.timeframeLabel || formatTimeframeLabel(timeframeSeconds)} · Exp. {report.configuredExpirationMinutes || durationMinutes}m
          </span>
          <span
            className={`font-mono text-[10px] block mt-0.5 ${
              report.expirationCompatible ? 'text-[#00FF88]' : 'text-[#FF4655]'
            }`}
          >
            {report.expirationCompatible ? 'Combinação compatível' : 'Combinação incompatível (HOLD)'}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
        <div className="p-3 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)] space-y-1">
          <span className="text-[#82958B] font-medium block">Estado da Vela &amp; Motivo</span>
          <p className="font-mono text-[#EAF7F0]">{report.candleStateLabel}</p>
          {report.holdReason ? (
            <p className="text-[#F5C451] pt-1 border-t border-[rgba(85,125,105,0.2)]">
              <span className="font-semibold">Motivo de HOLD: </span>
              {report.holdReason}
            </p>
          ) : (
            <p className="text-[#00FF88] pt-1 border-t border-[rgba(85,125,105,0.2)]">
              {report.technicalReason}
            </p>
          )}
        </div>

        <div className="p-3 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)] space-y-1">
          <span className="text-[#82958B] font-medium block">
            Confirmações dos Outros Módulos ({report.otherModulesConfirmations.length})
          </span>
          {report.otherModulesConfirmations.length === 0 ? (
            <p className="text-[#82958B]">
              Nenhum outro módulo interno alinhado nesta vela fechada.
            </p>
          ) : (
            <ul className="space-y-0.5 text-[#00FF88]">
              {report.otherModulesConfirmations.map((c, idx) => (
                <li key={idx}>• {c}</li>
              ))}
            </ul>
          )}
          <p className="text-[10px] text-[#82958B] pt-1 border-t border-[rgba(85,125,105,0.2)] font-mono">
            {sb.validatedWinRateEstimatePercent !== null && sb.sampleSize >= 30
              ? `Taxa empírica validada (${sb.sampleSize} ops): ${sb.validatedWinRateEstimatePercent}%`
              : `Amostra empírica atual (${sb.sampleSize}/30 ops mín. para estimativa estatística)`}
          </p>
        </div>
      </div>
    </div>
  );
}

export function LogicaDoPrecoBrainSection({
  asset,
  logic,
  analysis,
  timeframeSeconds,
  durationMinutes,
}: {
  asset: string;
  logic?: LogicaDoPrecoSnapshot;
  analysis?: TradeSignalAnalysis;
  timeframeSeconds: number;
  durationMinutes: number;
}) {
  return (
    <CollapsiblePanel
      title={`Padrões — A Lógica do Preço (${asset})`}
      subtitle={`Leitura integrada por velas fechadas (${formatTimeframeLabel(timeframeSeconds)} · Exp. ${durationMinutes}m)`}
      rightSlot={
        logic ? (
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
            <span className="text-[#82958B]">{logic.marketCycleLabel}</span>
            <span className="text-[#82958B]" aria-hidden="true">·</span>
            <span className="text-[#EAF7F0]">{STAGE_LABELS[logic.decisionStage]}</span>
            <DecisionBadge decision={logic.decision} size="sm" />
          </div>
        ) : undefined
      }
    >
      {!logic ? (
        <EmptyState
          title="A aguardar histórico mínimo de velas fechadas"
          description="O motor A Lógica do Preço precisa de pelo menos 40 velas fechadas reais da corretora para identificar lotes, defesas, Primeiro Registo e Dupla Posição."
        />
      ) : (
        <div className="space-y-4 text-xs">
          <PriceActionModuleDiagnosticCard
            asset={asset}
            analysis={analysis}
            timeframeSeconds={timeframeSeconds}
            durationMinutes={durationMinutes}
          />
          {/* Primeiro Registo */}
          <div className="p-4 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-sm font-semibold text-[#EAF7F0]">
                  Primeiro Registo — {logic.firstRecord.statusLabel}
                </h3>
                <p className="text-[11px] text-[#82958B] mt-0.5">
                  Reversão, abertura da posição, região do pavio, afastamento, regresso e defesa.
                </p>
              </div>
              <DecisionBadge decision={logic.firstRecord.decision} size="sm" />
            </div>

            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2.5">
              <div className="p-2.5 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)]">
                <span className="text-[11px] text-[#82958B] block">Direção & Estado</span>
                <span
                  className={`font-mono font-semibold mt-0.5 block ${
                    logic.firstRecord.activeRecord?.direction === 'COMPRA'
                      ? 'text-[#00FF88]'
                      : logic.firstRecord.activeRecord?.direction === 'VENDA'
                      ? 'text-[#FF4655]'
                      : 'text-[#82958B]'
                  }`}
                >
                  {logic.firstRecord.activeRecord
                    ? `${logic.firstRecord.activeRecord.direction} · ${logic.firstRecord.activeRecord.state}`
                    : 'NENHUM'}
                </span>
              </div>

              <div className="p-2.5 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)]">
                <span className="text-[11px] text-[#82958B] block">Preço de Abertura</span>
                <span className="font-mono font-semibold text-[#EAF7F0] mt-0.5 block tabular-nums">
                  {fmtPrice(logic.firstRecord.activeRecord?.openPrice)}
                </span>
              </div>

              <div className="p-2.5 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)]">
                <span className="text-[11px] text-[#82958B] block">Região do Registo</span>
                <span className="font-mono font-semibold text-[#EAF7F0] mt-0.5 block tabular-nums">
                  {logic.firstRecord.activeRecord
                    ? `${fmtPrice(logic.firstRecord.activeRecord.regionLow)} – ${fmtPrice(logic.firstRecord.activeRecord.regionHigh)}`
                    : '—'}
                </span>
              </div>

              <div className="p-2.5 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)]">
                <span className="text-[11px] text-[#82958B] block">Distância Atual</span>
                <span className="font-mono font-semibold text-[#00FF88] mt-0.5 block tabular-nums">
                  {logic.firstRecord.activeRecord
                    ? `${logic.firstRecord.returnAnalysis.distanceToRegionPrice.toFixed(5)} (${logic.firstRecord.returnAnalysis.distanceToRegionAtr.toFixed(2)}x range)`
                    : '—'}
                </span>
              </div>

              <div className="p-2.5 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)]">
                <span className="text-[11px] text-[#82958B] block">Regresso & Defesa</span>
                <span className="font-mono font-semibold text-[#EAF7F0] mt-0.5 block">
                  {logic.firstRecord.returnAnalysis.returnedToRegion ? 'Regressou' : 'Sem regresso'} ·{' '}
                  {logic.firstRecord.returnAnalysis.defenseDetected ? 'Com defesa' : 'Sem defesa'}
                </span>
              </div>

              <div className="p-2.5 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)]">
                <span className="text-[11px] text-[#82958B] block">Pressão Direcional</span>
                <span
                  className="font-mono font-semibold text-[#EAF7F0] mt-0.5 block truncate"
                  title={logic.firstRecord.directionalPressure}
                >
                  {logic.firstRecord.directionalPressure}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
              <div className="p-3 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)] space-y-1">
                <span className="text-[#82958B] font-medium block">
                  Confluências ({logic.firstRecord.confluencesFound.length})
                </span>
                {logic.firstRecord.confluencesFound.length === 0 ? (
                  <p className="text-[#82958B]">Nenhuma confluência confirmada para o Primeiro Registo.</p>
                ) : (
                  <ul className="space-y-0.5 text-[#00FF88]">
                    {logic.firstRecord.confluencesFound.slice(0, 5).map((item, idx) => (
                      <li key={idx}>• {item}</li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="p-3 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)] space-y-1">
                <span className="text-[#82958B] font-medium block">Acompanhamento & Motivo</span>
                <p className="text-[#82958B]">{logic.firstRecord.returnAnalysis.summary}</p>
                <p className="text-[#EAF7F0] font-medium pt-1 border-t border-[rgba(85,125,105,0.2)]">
                  {logic.firstRecord.decisionReason}
                </p>
              </div>
            </div>
          </div>

          {/* Dupla Posição */}
          {logic.doublePositionDetail && (
            <div className="p-4 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm font-semibold text-[#EAF7F0]">
                    Dupla Posição — {logic.doublePositionDetail.identified ? 'Padrão Identificado' : 'Sem Padrão Ativo'}
                  </h3>
                  <p className="text-[11px] text-[#82958B] mt-0.5">
                    Fechamento da 2ª vela no pavio da 1ª, interesse nos pavios, defesas e leitura para a próxima vela.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] text-[#82958B]">
                    {logic.doublePositionDetail.nextCandleReading}
                  </span>
                  <DecisionBadge decision={logic.doublePositionDetail.decision} size="sm" />
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2.5">
                <div className="p-2.5 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)]">
                  <span className="text-[11px] text-[#82958B] block">Tipo & Estado</span>
                  <span
                    className={`font-mono font-semibold mt-0.5 block ${
                      logic.doublePositionDetail.type === 'COMPRA'
                        ? 'text-[#00FF88]'
                        : logic.doublePositionDetail.type === 'VENDA'
                        ? 'text-[#FF4655]'
                        : 'text-[#82958B]'
                    }`}
                  >
                    {logic.doublePositionDetail.type} · {logic.doublePositionDetail.state}
                  </span>
                </div>

                <div className="p-2.5 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)]">
                  <span className="text-[11px] text-[#82958B] block">1ª Vela (OHLC)</span>
                  <span className="font-mono text-[11px] font-semibold text-[#EAF7F0] mt-0.5 block tabular-nums">
                    {logic.doublePositionDetail.firstCandle
                      ? `A:${fmtPrice(logic.doublePositionDetail.firstCandle.open)} F:${fmtPrice(logic.doublePositionDetail.firstCandle.close)}`
                      : '—'}
                  </span>
                </div>

                <div className="p-2.5 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)]">
                  <span className="text-[11px] text-[#82958B] block">2ª Vela (OHLC)</span>
                  <span className="font-mono text-[11px] font-semibold text-[#EAF7F0] mt-0.5 block tabular-nums">
                    {logic.doublePositionDetail.secondCandle
                      ? `A:${fmtPrice(logic.doublePositionDetail.secondCandle.open)} F:${fmtPrice(logic.doublePositionDetail.secondCandle.close)}`
                      : '—'}
                  </span>
                </div>

                <div className="p-2.5 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)]">
                  <span className="text-[11px] text-[#82958B] block">Fechamento da 2ª</span>
                  <span className="font-mono font-semibold text-[#00FF88] mt-0.5 block truncate">
                    {logic.doublePositionDetail.secondCandleClosedInFirstWick === 'PAVIO_SUPERIOR'
                      ? 'Pavio Superior'
                      : logic.doublePositionDetail.secondCandleClosedInFirstWick === 'PAVIO_INFERIOR'
                      ? 'Pavio Inferior'
                      : 'Fora do Pavio'}
                  </span>
                </div>

                <div className="p-2.5 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)]">
                  <span className="text-[11px] text-[#82958B] block">Interesse nos Pavios</span>
                  <span className="font-mono font-semibold text-[#EAF7F0] mt-0.5 block">
                    C:{logic.doublePositionDetail.buyerInterest ? 'Sim' : 'Não'} · V:
                    {logic.doublePositionDetail.sellerInterest ? 'Sim' : 'Não'}
                  </span>
                </div>

                <div className="p-2.5 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)]">
                  <span className="text-[11px] text-[#82958B] block">Defesa / Travamento</span>
                  <span className="font-mono font-semibold text-[#EAF7F0] mt-0.5 block truncate">
                    Rompeu: {logic.doublePositionDetail.brokeDefense} · Trava: {logic.doublePositionDetail.trappedInDefense}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
                <div className="p-3 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)] space-y-1">
                  <span className="text-[#82958B] font-medium block">Pavios & Defesas</span>
                  <p className="text-[#EAF7F0]">
                    <span className="text-[#82958B]">Superior: </span>
                    {logic.doublePositionDetail.upperWickReading}
                  </p>
                  <p className="text-[#EAF7F0]">
                    <span className="text-[#82958B]">Inferior: </span>
                    {logic.doublePositionDetail.lowerWickReading}
                  </p>
                  <p className="text-[#82958B] pt-1 border-t border-[rgba(85,125,105,0.2)]">
                    {logic.doublePositionDetail.defenseIdentified} · {logic.doublePositionDetail.relevantLiquidity}
                  </p>
                </div>

                <div className="p-3 rounded bg-[#0a100e] border border-[rgba(85,125,105,0.2)] space-y-1">
                  <span className="text-[#82958B] font-medium block">Confluências & Decisão</span>
                  {logic.doublePositionDetail.confluencesFound.length > 0 && (
                    <ul className="space-y-0.5 text-[#00FF88]">
                      {logic.doublePositionDetail.confluencesFound.slice(0, 4).map((c, idx) => (
                        <li key={idx}>• {c}</li>
                      ))}
                    </ul>
                  )}
                  {logic.doublePositionDetail.contradictions.length > 0 && (
                    <ul className="space-y-0.5 text-[#F5C451]">
                      {logic.doublePositionDetail.contradictions.slice(0, 3).map((c, idx) => (
                        <li key={idx}>• {c}</li>
                      ))}
                    </ul>
                  )}
                  <p className="text-[#EAF7F0] font-medium pt-1 border-t border-[rgba(85,125,105,0.2)]">
                    {logic.doublePositionDetail.explanation}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </CollapsiblePanel>
  );
}

export function CommandCandleSection({
  asset,
  commandCandle,
  timeframeSeconds,
  durationMinutes,
  onOpenThresholds,
}: {
  asset: string;
  commandCandle?: CommandCandleAnalysis;
  timeframeSeconds: number;
  durationMinutes: number;
  onOpenThresholds?: () => void;
}) {
  return (
    <CollapsiblePanel
      title={`Vela de Comando — ${asset}`}
      subtitle="Análise quantitativa de força, pavios, posição de fecho e modelos A / B / C"
      rightSlot={
        <div className="flex items-center gap-2.5">
          {onOpenThresholds && (
            <button
              type="button"
              onClick={onOpenThresholds}
              className="text-xs font-medium text-[#00FF88] hover:underline whitespace-nowrap"
            >
              Limiares
            </button>
          )}
          {commandCandle && <DecisionBadge decision={commandCandle.decision} size="sm" />}
        </div>
      }
    >
      {!commandCandle ? (
        <EmptyState
          title="Módulo Vela de Comando a aguardar dados"
          description="São necessárias velas fechadas recentes para calcular a força relativa do corpo e validar os modelos de entrada."
        />
      ) : (
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
              <span className="text-[11px] text-[#82958B] block">Estado da Vela</span>
              <span className="text-[#EAF7F0] font-medium mt-1 block">
                {commandCandle.currentCandleState}
              </span>
            </div>

            <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
              <span className="text-[11px] text-[#82958B] block">Direção & Força</span>
              <span className="font-mono text-[#EAF7F0] font-semibold mt-1 block">
                {commandCandle.identifiedDirection} · {commandCandle.metrics.strengthLabel}
              </span>
              <span className="font-mono text-[11px] text-[#82958B] mt-0.5 block tabular-nums">
                Expansão: {commandCandle.metrics.bodyVsLookbackRatio.toFixed(2)}x média
              </span>
            </div>

            <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
              <span className="text-[11px] text-[#82958B] block">Corpo & Pavios</span>
              <span className="font-mono text-[#EAF7F0] font-semibold mt-1 block tabular-nums">
                Corpo {commandCandle.metrics.bodyPercent.toFixed(1)}% · Fecho {commandCandle.metrics.closePositionPercent.toFixed(1)}%
              </span>
              <span className="font-mono text-[11px] text-[#82958B] mt-0.5 block tabular-nums">
                Sup. {commandCandle.metrics.upperWickPercent.toFixed(1)}% · Inf. {commandCandle.metrics.lowerWickPercent.toFixed(1)}%
              </span>
            </div>

            <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
              <span className="text-[11px] text-[#82958B] block">Modelo Identificado</span>
              <span className="text-[#00FF88] font-semibold mt-1 block">
                {commandCandle.operationModelLabel}
              </span>
              <span className="font-mono text-[11px] text-[#82958B] mt-0.5 block tabular-nums">
                {formatTimeframeLabel(timeframeSeconds)} · Exp. {durationMinutes}m
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="p-3.5 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] space-y-1.5">
              <span className="font-medium text-[#00FF88] block">
                Confirmações Presentes ({commandCandle.presentConfirmations.length})
              </span>
              {commandCandle.presentConfirmations.length === 0 ? (
                <p className="text-[#82958B]">Nenhuma confirmação ativa nesta vela.</p>
              ) : (
                <ul className="space-y-1 text-[#EAF7F0]">
                  {commandCandle.presentConfirmations.map((c, idx) => (
                    <li key={idx}>• {c}</li>
                  ))}
                </ul>
              )}
            </div>

            <div className="p-3.5 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] space-y-1.5">
              <span className="font-medium text-[#F5C451] block">
                Confirmações em Falta ({commandCandle.missingConfirmations.length})
              </span>
              {commandCandle.missingConfirmations.length === 0 ? (
                <p className="text-[#00FF88]">Todos os critérios do modelo estão satisfeitos.</p>
              ) : (
                <ul className="space-y-1 text-[#82958B]">
                  {commandCandle.missingConfirmations.map((m, idx) => (
                    <li key={idx}>• {m}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="p-3.5 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] space-y-1">
            <p className="text-[#82958B]">
              <span className="text-[#EAF7F0] font-medium">Contexto: </span>
              {commandCandle.marketContextSummary} · {commandCandle.timeframeAssessment}
            </p>
            <p className="text-[#EAF7F0] font-medium pt-1 border-t border-[rgba(85,125,105,0.2)]">
              Decisão ({commandCandle.decision}): {commandCandle.explanation}
            </p>
          </div>
        </div>
      )}
    </CollapsiblePanel>
  );
}

export function PatternPerformanceSection({ stats }: { stats?: PatternPerformanceStat[] }) {
  const rows = stats || [];
  return (
    <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-3">
      <div>
        <h3 className="font-display text-base font-semibold text-[#EAF7F0]">
          Desempenho Empírico Registado por Padrão, Ativo e Período
        </h3>
        <p className="text-xs text-[#82958B] mt-0.5">
          Estatísticas calculadas exclusivamente a partir das operações liquidadas e guardadas na base de dados local. O bot não altera regras sozinho sem validação explícita.
        </p>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[rgba(85,125,105,0.22)] text-[#82958B]">
            <tr>
              <th className="py-2.5 pr-3 font-medium">Ativo</th>
              <th className="py-2.5 px-3 font-medium">Período</th>
              <th className="py-2.5 px-3 font-medium">Padrão</th>
              <th className="py-2.5 px-3 font-medium text-right">Sinais</th>
              <th className="py-2.5 px-3 font-medium text-right">Executados</th>
              <th className="py-2.5 px-3 font-medium text-right">V / D</th>
              <th className="py-2.5 pl-3 font-medium text-right">Acerto Real</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[rgba(85,125,105,0.16)]">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-6 text-center text-[#82958B]">
                  Ainda não existem operações liquidadas associadas a padrões nesta conta.
                </td>
              </tr>
            ) : (
              rows.slice(0, 25).map((row, idx) => (
                <tr
                  key={`${row.asset}-${row.timeframeSeconds}-${row.patternTag}-${idx}`}
                  className="hover:bg-[#101a16]/70 transition-colors"
                >
                  <td className="py-2.5 pr-3 font-mono font-semibold text-[#EAF7F0]">
                    {row.asset}
                  </td>
                  <td className="py-2.5 px-3 font-mono text-[#82958B]">
                    {formatTimeframeLabel(row.timeframeSeconds)}
                  </td>
                  <td className="py-2.5 px-3 font-mono text-[#00FF88]">{row.patternTag}</td>
                  <td className="py-2.5 px-3 font-mono tabular-nums text-right text-[#EAF7F0]">
                    {row.totalSignals}
                  </td>
                  <td className="py-2.5 px-3 font-mono tabular-nums text-right text-[#EAF7F0]">
                    {row.executedTrades}
                  </td>
                  <td className="py-2.5 px-3 font-mono tabular-nums text-right text-[#EAF7F0]">
                    {row.wins}V / {row.losses}D
                  </td>
                  <td className="py-2.5 pl-3 font-mono tabular-nums text-right font-semibold text-[#EAF7F0]">
                    {row.winRatePercent !== null ? `${row.winRatePercent.toFixed(1)}%` : '—'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function KnowledgeBaseSection({
  concepts,
  searchQuery = '',
  selectedConceptId,
}: {
  concepts: KnowledgeConceptEntry[];
  searchQuery?: string;
  selectedConceptId?: string | null;
}) {
  const [openId, setOpenId] = useState<string | null>(selectedConceptId ?? concepts[0]?.id ?? null);

  const filtered = concepts.filter((c) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      c.name.toLowerCase().includes(q) ||
      c.definition.toLowerCase().includes(q) ||
      c.identificationRules.some((r) => r.toLowerCase().includes(q))
    );
  });

  const activeOpenId = selectedConceptId ?? openId;

  return (
    <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <BookOpen className="w-4 h-4 text-[#00FF88] shrink-0" />
          <div>
            <h3 className="font-display text-base font-semibold text-[#EAF7F0]">
              BASE DE CONHECIMENTO — A Lógica do Preço
            </h3>
            <p className="text-xs text-[#82958B]">
              Regras de identificação, validação, anulação e interpretação utilizadas pelo motor de análise.
            </p>
          </div>
        </div>
        <span className="font-mono text-xs text-[#82958B] tabular-nums">
          {filtered.length} módulos
        </span>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          title="Nenhum módulo encontrado"
          description="Ajuste o termo de pesquisa para consultar os conceitos da metodologia A Lógica do Preço."
        />
      ) : (
        <div className="space-y-2">
          {filtered.map((concept) => {
            const isOpen = activeOpenId === concept.id;
            return (
              <div
                key={concept.id}
                className="rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() => setOpenId(isOpen ? null : concept.id)}
                  aria-expanded={isOpen}
                  className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#0a100e]/60 transition-colors"
                >
                  <div className="min-w-0">
                    <span className="font-display text-xs sm:text-sm font-semibold text-[#EAF7F0] block">
                      {concept.name}
                    </span>
                    <span className="text-[11px] text-[#82958B] line-clamp-1">
                      {concept.definition}
                    </span>
                  </div>
                  {isOpen ? (
                    <ChevronUp className="w-4 h-4 text-[#82958B] shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-[#82958B] shrink-0" />
                  )}
                </button>

                {isOpen && (
                  <div className="px-4 pb-4 pt-3 border-t border-[rgba(85,125,105,0.2)] bg-[#0a100e] grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                    <div className="space-y-2">
                      <div>
                        <p className="font-semibold text-[#00FF88] mb-1">Condições de Identificação</p>
                        <ul className="space-y-1 text-[#EAF7F0]/90">
                          {concept.identificationRules.map((r, i) => (
                            <li key={i}>• {r}</li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <p className="font-semibold text-[#00bd78] mb-1">Regras Obrigatórias do Motor</p>
                        <ul className="space-y-1 text-[#EAF7F0]/90">
                          {concept.requiredConditions.map((r, i) => (
                            <li key={i}>• {r}</li>
                          ))}
                        </ul>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div>
                        <p className="font-semibold text-[#F5C451] mb-1">Anulação & Indecisão</p>
                        <ul className="space-y-1 text-[#82958B]">
                          {concept.invalidationConditions.map((r, i) => (
                            <li key={i}>• {r}</li>
                          ))}
                        </ul>
                      </div>
                      <div className="pt-2 border-t border-[rgba(85,125,105,0.2)] space-y-1">
                        <p className="text-[#EAF7F0]">
                          <span className="text-[#00FF88] font-semibold">Exemplo CALL: </span>
                          {concept.bullishInterpretation}
                        </p>
                        <p className="text-[#EAF7F0]">
                          <span className="text-[#FF4655] font-semibold">Exemplo PUT: </span>
                          {concept.bearishInterpretation}
                        </p>
                        <p className="text-[#82958B]">
                          <span className="text-[#F5C451] font-medium">Indecisão: </span>
                          {concept.indecisionCases}
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
