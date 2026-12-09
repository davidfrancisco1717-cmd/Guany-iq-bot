import { CheckCircle2, Clock, RefreshCw, XCircle } from 'lucide-react';
import type { SessionSnapshot } from '../../../shared/types.ts';
import { CollapsiblePanel, DecisionBadge, EmptyState } from '../ui/TerminalPrimitives.tsx';

interface IntelligentAnalysisSectionProps {
  snapshot: SessionSnapshot;
  onRefreshAnalysis: (asset: string) => void;
}

function fmtPrice(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value < 5 ? value.toFixed(5) : value < 200 ? value.toFixed(3) : value.toFixed(2);
}

export function IntelligentAnalysisSection({
  snapshot,
  onRefreshAnalysis,
}: IntelligentAnalysisSectionProps) {
  const activeAsset = snapshot.config.activeChartAsset;
  const candles = snapshot.chartCandles[activeAsset] || [];
  const analysis = snapshot.latestAnalysis[activeAsset];
  const logic = analysis?.logicaDoPreco;

  if (!analysis || !logic) {
    return (
      <section className="terminal-panel rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-[#EAF7F0]">
              Análise Inteligente em 8 Etapas ({activeAsset})
            </h2>
            <p className="text-xs text-[#82958B]">
              Linha temporal completa desde a receção dos dados até à decisão final.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onRefreshAnalysis(activeAsset)}
            className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#00FF88] text-[#050807] text-xs font-bold flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Atualizar Leitura</span>
          </button>
        </div>
        <EmptyState
          title="Sem análise disponível para este ativo"
          description="Clique em Atualizar Leitura para sincronizar as velas reais da corretora e gerar o pipeline completo de 8 etapas."
        />
      </section>
    );
  }

  const activeBuyerDefs = logic.buyerDefenses.filter((d) => !d.expired);
  const activeSellerDefs = logic.sellerDefenses.filter((d) => !d.expired);

  const stages = [
    {
      step: 1,
      title: 'Receção dos dados',
      passed: analysis.dataFresh && candles.length >= 40,
      statusText: analysis.dataFresh ? 'Dados reais sincronizados' : 'Dados insuficientes ou desatualizados',
      summary: `${candles.length} velas carregadas (${logic.analyzedClosedCandlesCount} fechadas) em M${
        analysis.timeframeSeconds / 60
      } · Última leitura às ${new Date(analysis.timestamp).toLocaleTimeString('pt-PT')}.`,
      detail: logic.formingCandleExcluded
        ? 'Vela em formação excluída da confirmação para evitar sinais prematuros.'
        : 'Feed contínuo pronto para leitura.',
    },
    {
      step: 2,
      title: 'Leitura dos candles',
      passed: logic.candleReading.isClosed,
      statusText: `${logic.candleReading.direction} · ${logic.candleReading.bodyPercent.toFixed(0)}% corpo`,
      summary: `Abertura ${fmtPrice(logic.candleReading.open)} · Fecho ${fmtPrice(
        logic.candleReading.close,
      )} · Pavio Sup. ${logic.candleReading.upperWickPercent.toFixed(1)}% · Pavio Inf. ${logic.candleReading.lowerWickPercent.toFixed(1)}%.`,
      detail: `${logic.candleReading.upperWickMeaning} ${logic.candleReading.lowerWickMeaning}`,
    },
    {
      step: 3,
      title: 'Identificação de padrões',
      passed:
        logic.commandCandleEbook.detected ||
        logic.firstRecord.identified ||
        logic.doublePositionDetail.identified ||
        logic.triplePosition.detected ||
        analysis.commandCandle.commandCandleDetected,
      statusText: logic.marketCycleLabel,
      summary: [
        logic.commandCandleEbook.detected
          ? `Vela de Comando (${logic.commandCandleEbook.direction})`
          : null,
        logic.firstRecord.identified
          ? `Primeiro Registo (${logic.firstRecord.statusLabel})`
          : null,
        logic.doublePositionDetail.identified
          ? `Dupla Posição (${logic.doublePositionDetail.type})`
          : null,
        logic.triplePosition.detected ? 'Tripla Posição' : null,
        logic.finalRateCandle.detected ? `Final de Taxa (${logic.finalRateCandle.side})` : null,
      ]
        .filter(Boolean)
        .join(' · ') || 'Nenhum padrão estrutural dominante nesta vela fechada.',
      detail: analysis.commandCandle.operationModelLabel,
    },
    {
      step: 4,
      title: 'Análise de lotes e defesas',
      passed: logic.activeLots.length > 0 && activeBuyerDefs.length + activeSellerDefs.length > 0,
      statusText: `${logic.activeLots.length} lotes · Def. C:${activeBuyerDefs.length} / V:${activeSellerDefs.length}`,
      summary: logic.newPosition.detected
        ? `Nova posição (${logic.newPosition.trigger}) em ${fmtPrice(logic.newPosition.openLevel)} · Perante o lote: ${logic.peranteLote.classification}.`
        : `Perante o lote: ${logic.peranteLote.classification} · ${logic.microlots.length} microlotes recentes.`,
      detail: logic.peranteLote.note,
    },
    {
      step: 5,
      title: 'Identificação de pressão',
      passed:
        (logic.pressures.altaDetected ||
          logic.pressures.baixaDetected ||
          logic.pressures.novaAltaDetected ||
          logic.pressures.novaBaixaDetected) &&
        !logic.pressures.indecisionByConflictOrTrap,
      statusText: logic.pressures.indecisionByConflictOrTrap
        ? 'Conflito / Travamento'
        : logic.pressures.altaDetected || logic.pressures.novaAltaDetected
        ? 'Pressão Compradora'
        : logic.pressures.baixaDetected || logic.pressures.novaBaixaDetected
        ? 'Pressão Vendedora'
        : 'Pressão Neutra',
      summary: logic.pressures.summary,
      detail: `${logic.deinstallTransfer.transferNote} ${logic.deinstallTransfer.deinstallationNote}`,
    },
    {
      step: 6,
      title: 'Procura de confluências',
      passed: analysis.confidenceScore >= snapshot.config.minConfidence && logic.conflicts.length === 0,
      statusText: `CALL ${logic.confluencesBull.length} · PUT ${logic.confluencesBear.length} · Conflitos ${logic.conflicts.length}`,
      summary:
        analysis.confirmedIndicators.length > 0
          ? analysis.confirmedIndicators.slice(0, 3).join(' · ')
          : [...logic.confluencesBull, ...logic.confluencesBear].slice(0, 3).join(' · ') ||
            'A aguardar alinhamento entre múltiplos conceitos.',
      detail:
        logic.conflicts.length > 0
          ? `Bloqueios: ${logic.conflicts.join(' | ')}`
          : 'Sem bloqueios ativos entre módulos.',
    },
    {
      step: 7,
      title: 'Avaliação da próxima vela',
      passed: logic.expirationCompatible && analysis.commandCandle.expirationCompatible,
      statusText: logic.doublePositionDetail.identified
        ? logic.doublePositionDetail.nextCandleReading
        : `Exp. ${analysis.durationMinutes}m`,
      summary: `${logic.timingNote} ${analysis.commandCandle.timeframeAssessment}`,
      detail: logic.firstRecord.returnAnalysis.summary,
    },
    {
      step: 8,
      title: 'Decisão final',
      passed: analysis.direction !== 'AGUARDAR',
      statusText: `${analysis.direction} (${analysis.confidenceScore}/100)`,
      summary:
        analysis.direction === 'AGUARDAR'
          ? analysis.rejectionReasons.join(' | ') || logic.explanation
          : logic.explanation,
      detail: `Mínimo configurado: ${snapshot.config.minConfidence}/100 · Expiração: ${analysis.durationMinutes} min.`,
    },
  ];

  const approvedCount = analysis.priceAction.decisionChecks.filter((c) => c.passed).length;

  return (
    <div className="space-y-5">
      {/* Summary Header */}
      <section className="terminal-panel rounded-lg p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-base sm:text-lg font-semibold text-[#EAF7F0]">
            Pipeline de Análise Inteligente — {activeAsset}
          </h2>
          <p className="text-xs text-[#82958B] mt-0.5">
            Transparência das 8 etapas executadas antes de emitir CALL, PUT ou AGUARDAR.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <DecisionBadge decision={analysis.direction} size="lg" />
          <button
            type="button"
            onClick={() => onRefreshAnalysis(activeAsset)}
            className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[rgba(85,125,105,0.22)] bg-[#101a16] hover:border-[#00f5a0] text-xs font-medium text-[#EAF7F0] flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#00FF88]" />
            <span>Reanalisar</span>
          </button>
        </div>
      </section>

      {/* 8-Stage Timeline */}
      <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-3">
        <div className="space-y-3">
          {stages.map((stage) => (
            <div
              key={stage.step}
              className="p-4 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] flex flex-col md:flex-row md:items-start justify-between gap-3"
            >
              <div className="flex items-start gap-3 min-w-0">
                <div className="mt-0.5 shrink-0">
                  {stage.passed ? (
                    <CheckCircle2 className="w-4 h-4 text-[#00FF88]" />
                  ) : stage.step === 8 && analysis.direction === 'AGUARDAR' ? (
                    <Clock className="w-4 h-4 text-[#F5C451]" />
                  ) : (
                    <XCircle className="w-4 h-4 text-[#82958B]" />
                  )}
                </div>
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-bold text-[#00FF88] tabular-nums">
                      0{stage.step}.
                    </span>
                    <h3 className="font-display text-sm font-semibold text-[#EAF7F0]">
                      {stage.title}
                    </h3>
                  </div>
                  <p className="text-xs text-[#EAF7F0]/90 leading-relaxed">{stage.summary}</p>
                  <p className="text-[11px] text-[#82958B] leading-relaxed">{stage.detail}</p>
                </div>
              </div>

              <span className="font-mono text-[11px] font-semibold text-[#EAF7F0] md:text-right shrink-0">
                {stage.statusText}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* Collapsible 10-Step Structural Checklist */}
      {analysis.priceAction.decisionChecks.length > 0 && (
        <CollapsiblePanel
          title="Verificação Estrutural de Price Action (10 Critérios)"
          subtitle="Detalhes técnicos de estrutura, liquidez e zonas de reação"
          defaultOpen={false}
          rightSlot={
            <span className="font-mono text-xs text-[#00FF88] tabular-nums">
              {approvedCount} / 10 aprovados
            </span>
          }
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {analysis.priceAction.decisionChecks.map((chk) => (
              <div
                key={chk.step}
                className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] flex items-start justify-between gap-3 text-xs"
              >
                <div>
                  <p className="font-medium text-[#EAF7F0]">
                    {chk.step}. {chk.question}
                  </p>
                  <p className="text-[#82958B] mt-0.5">{chk.answer}</p>
                </div>
                <span
                  className={`font-mono text-[11px] font-semibold shrink-0 ${
                    chk.passed ? 'text-[#00FF88]' : 'text-[#82958B]'
                  }`}
                >
                  {chk.passed ? 'OK' : 'FALHA'}
                </span>
              </div>
            ))}
          </div>
        </CollapsiblePanel>
      )}
    </div>
  );
}
