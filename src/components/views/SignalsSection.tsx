import { useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { AnalysisHistoryItem, SessionSnapshot, TradeDirection } from '../../../shared/types.ts';
import { DecisionBadge, EmptyState } from '../ui/TerminalPrimitives.tsx';

type SignalStatusLabel = 'pendente' | 'confirmado' | 'cancelado' | 'concluído';

interface NormalizedSignalRow {
  id: string;
  asset: string;
  direction: TradeDirection | 'AGUARDAR';
  timestamp: number;
  timeframeSeconds: number;
  durationMinutes: number;
  patterns: string[];
  confluences: string;
  justification: string;
  status: SignalStatusLabel;
}

function mapHistoryStatus(item: AnalysisHistoryItem): SignalStatusLabel {
  if (item.outcome === 'PENDING') return 'confirmado';
  if (item.outcome === 'WIN' || item.outcome === 'LOSS' || item.outcome === 'EQUAL') return 'concluído';
  if (item.outcome === 'REJECTED') return 'cancelado';
  if (item.direction === 'AGUARDAR') return 'pendente';
  return 'confirmado';
}

export function SignalsSection({
  snapshot,
  onAnalyzeAsset,
}: {
  snapshot: SessionSnapshot;
  onAnalyzeAsset: (asset: string) => void;
}) {
  const [directionFilter, setDirectionFilter] = useState<'ALL' | 'CALL' | 'PUT' | 'AGUARDAR'>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | SignalStatusLabel>('ALL');

  const rows = useMemo<NormalizedSignalRow[]>(() => {
    const liveRows: NormalizedSignalRow[] = Object.values(snapshot.latestAnalysis).map((a) => {
      const patterns: string[] = [];
      const lp = a.logicaDoPreco;
      if (lp.commandCandleEbook.detected) patterns.push(`Comando ${lp.commandCandleEbook.direction}`);
      if (lp.firstRecord.identified) patterns.push('Primeiro Registo');
      if (lp.doublePositionDetail.identified) patterns.push('Dupla Posição');
      if (lp.triplePosition.detected) patterns.push('Tripla Posição');
      if (lp.finalRateCandle.detected) patterns.push('Final de Taxa');
      if (lp.deinstallTransfer.transferDetected) patterns.push('Transferência');
      if (lp.deinstallTransfer.deinstallationDetected) patterns.push('Desinstalação');

      const status: SignalStatusLabel = !a.dataFresh
        ? 'cancelado'
        : a.direction === 'AGUARDAR'
        ? 'pendente'
        : 'confirmado';

      return {
        id: `live-${a.asset}`,
        asset: a.asset,
        direction: a.direction,
        timestamp: a.timestamp,
        timeframeSeconds: a.timeframeSeconds,
        durationMinutes: a.durationMinutes,
        patterns,
        confluences:
          a.confirmedIndicators.slice(0, 2).join(' · ') ||
          (a.direction === 'PUT' ? lp.confluencesBear : lp.confluencesBull).slice(0, 2).join(' · ') ||
          '—',
        justification:
          a.direction === 'AGUARDAR'
            ? a.rejectionReasons[0] || lp.explanation
            : lp.explanation,
        status,
      };
    });

    const historyRows: NormalizedSignalRow[] = (snapshot.analysisHistory || []).map((h) => ({
      id: h.id,
      asset: h.asset,
      direction: h.direction,
      timestamp: h.createdAt,
      timeframeSeconds: h.timeframeSeconds,
      durationMinutes: h.durationMinutes,
      patterns: h.patternsIdentified ?? [],
      confluences: h.confluencesSummary || '—',
      justification: h.explanationSummary,
      status: mapHistoryStatus(h),
    }));

    return [...liveRows, ...historyRows];
  }, [snapshot.latestAnalysis, snapshot.analysisHistory]);

  const filtered = useMemo(() => {
    return rows.filter((r) => {
      if (directionFilter !== 'ALL' && r.direction !== directionFilter) return false;
      if (statusFilter !== 'ALL' && r.status !== statusFilter) return false;
      return true;
    });
  }, [rows, directionFilter, statusFilter]);

  const statusTone = (status: SignalStatusLabel) => {
    if (status === 'confirmado') return 'text-[#00FF88]';
    if (status === 'concluído') return 'text-[#EAF7F0]';
    if (status === 'cancelado') return 'text-[#FF4655]';
    return 'text-[#F5C451]';
  };

  return (
    <div className="space-y-5">
      <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-[#EAF7F0]">
              Sinais Gerados pelo Motor
            </h2>
            <p className="text-xs text-[#82958B] mt-0.5">
              Registo objetivo das leituras reais sem previsões absolutas nem probabilidades inventadas.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onAnalyzeAsset(snapshot.config.activeChartAsset)}
            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[rgba(85,125,105,0.22)] bg-[#101a16] hover:border-[#00f5a0] text-xs font-medium text-[#EAF7F0] flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#00FF88]" />
            <span>Gerar Leitura Atual</span>
          </button>
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#101a16] border border-[rgba(85,125,105,0.22)] rounded-lg">
            {(['ALL', 'CALL', 'PUT', 'AGUARDAR'] as const).map((dir) => (
              <button
                key={dir}
                type="button"
                onClick={() => setDirectionFilter(dir)}
                className={`px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                  directionFilter === dir
                    ? 'bg-[#00FF88] text-[#050807] font-semibold'
                    : 'text-[#82958B] hover:text-[#EAF7F0]'
                }`}
              >
                {dir === 'ALL' ? 'Todas Direções' : dir}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#101a16] border border-[rgba(85,125,105,0.22)] rounded-lg">
            {(['ALL', 'pendente', 'confirmado', 'cancelado', 'concluído'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1.5 rounded text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                  statusFilter === st
                    ? 'bg-[#00FF88] text-[#050807] font-semibold'
                    : 'text-[#82958B] hover:text-[#EAF7F0]'
                }`}
              >
                {st === 'ALL' ? 'Todos Estados' : st}
              </button>
            ))}
          </div>
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            title="Nenhum sinal corresponde aos filtros"
            description="Inicie o robô ou atualize a análise de um ativo para registar novos sinais reais."
          />
        ) : (
          <div className="space-y-2.5">
            {filtered.slice(0, 40).map((sig) => (
              <article
                key={sig.id}
                className="p-4 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] space-y-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="font-mono text-sm font-bold text-[#EAF7F0]">
                      {sig.asset}
                    </span>
                    <DecisionBadge decision={sig.direction} size="sm" />
                    <span className="font-mono text-[11px] text-[#82958B] tabular-nums">
                      M{Math.round(sig.timeframeSeconds / 60)} · Exp. {sig.durationMinutes}m ·{' '}
                      {new Date(sig.timestamp).toLocaleTimeString('pt-PT')}
                    </span>
                  </div>
                  <span className={`font-mono text-[11px] font-semibold uppercase ${statusTone(sig.status)}`}>
                    {sig.status}
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-[11px]">
                  <div>
                    <span className="text-[#82958B] block">Padrões Identificados</span>
                    <span className="font-mono text-[#EAF7F0]">
                      {sig.patterns.length > 0 ? sig.patterns.slice(0, 4).join(', ') : 'Sem padrão dominante'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#82958B] block">Confluências</span>
                    <span className="text-[#EAF7F0]">{sig.confluences}</span>
                  </div>
                  <div>
                    <span className="text-[#82958B] block">Justificação</span>
                    <span className="text-[#EAF7F0]">{sig.justification}</span>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
