import { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Cpu,
  Database,
  Play,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import type {
  BacktestReport,
  ExecutionStage,
  SessionSnapshot,
  StrategyId,
} from '../../../shared/types.ts';
import { EmptyState, StatusIndicator } from '../ui/TerminalPrimitives.tsx';
import { getRejectionCategoryLabel, getRejectionCategoryTone } from '../../utils/rejectionLabels.ts';

interface DiagnosticsSectionProps {
  snapshot: SessionSnapshot;
  actionBusy: boolean;
  onRunBacktest: (params: {
    asset?: string;
    timeframeSeconds?: number;
    durationMinutes?: number;
    strategyFilter?: StrategyId;
  }) => Promise<BacktestReport | null>;
  onAnalyzeAsset: (asset: string) => void;
}

const STRATEGY_OPTIONS: Array<{ id: StrategyId; label: string }> = [
  { id: 'AUTO', label: 'AUTO (Selector Inteligente)' },
  { id: 'LOGICA_DO_PRECO', label: 'Lógica do Preço' },
  { id: 'PRIMEIRO_REGISTO', label: 'Primeiro Registo' },
  { id: 'DUPLA_POSICAO', label: 'Dupla Posição' },
  { id: 'VELA_DE_COMANDO', label: 'Vela de Comando' },
  { id: 'SMC_ESTRUTURA_LIQUIDEZ', label: 'SMC / Estrutura & Liquidez' },
  { id: 'ROMPIMENTO_RETESTE', label: 'Rompimento e Reteste' },
  { id: 'TENDENCIA_CONFIRMACAO', label: 'Tendência com Confirmação' },
  { id: 'WYCKOFF', label: 'Ciclo Wyckoff' },
];

const STRATEGY_LABEL_MAP: Record<string, string> = Object.fromEntries(
  STRATEGY_OPTIONS.map((s) => [s.id, s.label]),
);

function stageBadge(stage: ExecutionStage): { label: string; cls: string } {
  switch (stage) {
    case 'SINAL_IDENTIFICADO':
      return {
        label: 'Sinal Identificado',
        cls: 'bg-[#00FF88]/10 text-[#00FF88] border-[#00FF88]/30',
      };
    case 'ORDEM_ENVIADA':
      return {
        label: 'Ordem Enviada',
        cls: 'bg-[#F5C451]/10 text-[#F5C451] border-[#F5C451]/30',
      };
    case 'ORDEM_ACEITE':
      return {
        label: 'Ordem Aceite',
        cls: 'bg-[#00FF88]/15 text-[#00FF88] border-[#00FF88]/40',
      };
    case 'OPERACAO_EXECUTADA':
      return {
        label: 'Operação Executada',
        cls: 'bg-[#00FF88]/20 text-[#00FF88] border-[#00FF88]/50',
      };
    case 'ORDEM_REJEITADA':
      return {
        label: 'Ordem Rejeitada',
        cls: 'bg-[#FF4655]/15 text-[#FF4655] border-[#FF4655]/40',
      };
  }
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('pt-PT', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function DiagnosticsSection({
  snapshot,
  actionBusy,
  onRunBacktest,
  onAnalyzeAsset,
}: DiagnosticsSectionProps) {
  const diag = snapshot.diagnostics;
  const strategyMetrics = snapshot.strategyMetrics ?? [];
  const operationalMemory = snapshot.operationalMemory ?? [];
  const activeAnalysis = snapshot.latestAnalysis[snapshot.config.activeChartAsset];

  const [btAsset, setBtAsset] = useState<string>(snapshot.config.activeChartAsset || 'EURUSD');
  const [btTimeframe, setBtTimeframe] = useState<number>(snapshot.config.timeframeSeconds || 60);
  const [btDuration, setBtDuration] = useState<number>(snapshot.config.durationMinutes || 5);
  const [btStrategy, setBtStrategy] = useState<StrategyId>(snapshot.config.preferredStrategy ?? 'AUTO');
  const [btBusy, setBtBusy] = useState(false);
  const [btError, setBtError] = useState<string | null>(null);
  const [localReport, setLocalReport] = useState<BacktestReport | null>(
    snapshot.lastBacktestReport ?? null,
  );

  const report = localReport ?? snapshot.lastBacktestReport ?? null;

  const assetChoices = useMemo(() => {
    const names = new Set<string>();
    if (snapshot.config.activeChartAsset) names.add(snapshot.config.activeChartAsset);
    for (const a of snapshot.availableAssets) {
      if (a.isOpen || snapshot.config.selectedAssets.includes(a.name)) {
        names.add(a.name);
      }
    }
    if (names.size === 0) names.add('EURUSD');
    return Array.from(names).slice(0, 40);
  }, [snapshot.availableAssets, snapshot.config.activeChartAsset, snapshot.config.selectedAssets]);

  const handleRunBacktest = async () => {
    setBtError(null);
    setBtBusy(true);
    try {
      const next = await onRunBacktest({
        asset: btAsset,
        timeframeSeconds: btTimeframe,
        durationMinutes: btDuration,
        strategyFilter: btStrategy,
      });
      if (next) setLocalReport(next);
    } catch (err) {
      setBtError(err instanceof Error ? err.message : 'Erro ao executar backtest.');
    } finally {
      setBtBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header Telemetry Overview */}
      <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-[#EAF7F0] flex items-center gap-2">
              <Cpu className="w-4 h-4 text-[#00FF88]" />
              <span>DIAGNÓSTICO DO ROBÔ — TELEMETRIA EM TEMPO REAL</span>
            </h2>
            <p className="text-xs text-[#82958B] mt-0.5">
              Visibilidade direta dos mercados abertos por modalidade, ciclo de análise, sinais confirmados, ordens e memória operacional.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <StatusIndicator
              label={
                diag?.connectionStatus === 'CONNECTED'
                  ? `${diag.brokerLabel} Ligado`
                  : diag?.connectionStatus || snapshot.connectionStatus
              }
              tone={snapshot.connectionStatus === 'CONNECTED' ? 'green' : 'yellow'}
              live={snapshot.connectionStatus === 'CONNECTED'}
            />
            <span className="px-2.5 py-1 rounded border border-[#00FF88]/30 bg-[#101a16] font-mono text-[11px] text-[#00FF88]">
              Seleção: {diag?.assetSelectionMode === 'AUTO' ? 'AUTOMÁTICA' : 'MANUAL'}
            </span>
            <span className="px-2.5 py-1 rounded border border-[rgba(85,125,105,0.28)] bg-[#101a16] font-mono text-[11px] text-[#EAF7F0]">
              Estratégia: {STRATEGY_LABEL_MAP[diag?.activeStrategy || 'AUTO'] || 'AUTO'}
            </span>
          </div>
        </div>

        {/* Market & Order Counters */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 text-xs">
          <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
            <span className="text-[11px] text-[#82958B] block">Mercados Detetados</span>
            <span className="font-mono text-lg font-bold text-[#EAF7F0] tabular-nums mt-0.5 block">
              {diag?.marketsDetectedTotal ?? snapshot.availableAssets.length}
            </span>
            <span className="text-[10px] font-mono text-[#00FF88]">
              {diag?.marketsOpenTotal ?? 0} abertos agora
            </span>
          </div>

          <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
            <span className="text-[11px] text-[#82958B] block">Modalidades Abertas</span>
            <span className="font-mono text-xs font-semibold text-[#EAF7F0] tabular-nums mt-1 block">
              Turbo {diag?.turboOpenCount ?? 0} · Bin {diag?.binaryOpenCount ?? 0}
            </span>
            <span className="text-[11px] font-mono text-[#00FF88] block mt-0.5">
              Digital {diag?.digitalOpenCount ?? 0} · OTC {diag?.otcOpenCount ?? 0}
            </span>
          </div>

          <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
            <span className="text-[11px] text-[#82958B] block">Operáveis / CFD</span>
            <span className="font-mono text-lg font-bold text-[#00FF88] tabular-nums mt-0.5 block">
              {diag?.tradableAssetsCount ?? 0}
            </span>
            <span className="text-[10px] font-mono text-[#82958B]">
              Forex CFD: {diag?.forexCfdOpenCount ?? 0}
            </span>
          </div>

          <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
            <span className="text-[11px] text-[#82958B] block">Pares Analisados</span>
            <span className="font-mono text-lg font-bold text-[#EAF7F0] tabular-nums mt-0.5 block">
              {diag?.pairsAnalyzedCount ?? 0}
            </span>
            <span className="text-[10px] font-mono text-[#00FF88]">
              {diag?.opportunitiesFoundCount ?? 0} oportunidade(s)
            </span>
          </div>

          <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
            <span className="text-[11px] text-[#82958B] block">Sinais (Conf. / Rej.)</span>
            <span className="font-mono text-lg font-bold text-[#EAF7F0] tabular-nums mt-0.5 block">
              <span className="text-[#00FF88]">{diag?.signalsConfirmedCount ?? 0}</span>
              {' / '}
              <span className="text-[#F5C451]">{diag?.signalsRejectedCount ?? 0}</span>
            </span>
            <span className="text-[10px] font-mono text-[#82958B]">
              Ativo: {diag?.activeSelectedAsset || snapshot.config.activeChartAsset}
            </span>
          </div>

          <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
            <span className="text-[11px] text-[#82958B] block">Ordens (Env / Ac / Rej)</span>
            <span className="font-mono text-sm font-bold text-[#EAF7F0] tabular-nums mt-1 block">
              {diag?.ordersSentCount ?? 0} ·{' '}
              <span className="text-[#00FF88]">{diag?.ordersAcceptedCount ?? 0}</span> ·{' '}
              <span className="text-[#FF4655]">{diag?.ordersRejectedCount ?? 0}</span>
            </span>
            <span className="text-[10px] font-mono text-[#82958B]">
              Atualizado {diag ? formatTime(diag.updatedAt) : '—'}
            </span>
          </div>
        </div>

        {/* Active Pair 11-Question & Wyckoff Snapshot */}
        {activeAnalysis && (
          <div className="p-3.5 rounded-lg bg-[#050807]/80 border border-[rgba(85,125,105,0.22)] space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-bold text-[#00FF88]">{activeAnalysis.asset}</span>
                <span className="text-[#82958B]">·</span>
                <span className="text-[#EAF7F0] font-medium">
                  {activeAnalysis.strategyName || 'Motor Unificado'}
                </span>
                {activeAnalysis.wyckoff && (
                  <span className="px-2 py-0.5 rounded bg-[#101a16] border border-[rgba(85,125,105,0.25)] font-mono text-[11px] text-[#F5C451]">
                    Wyckoff: {activeAnalysis.wyckoff.phase} ({activeAnalysis.wyckoff.event})
                  </span>
                )}
              </div>
              <span className="font-mono text-[11px] text-[#82958B]">
                Decisão: <strong className="text-[#EAF7F0]">{activeAnalysis.direction}</strong> ({activeAnalysis.confidenceScore}/100)
              </span>
            </div>

            {activeAnalysis.decisionChecks11 && activeAnalysis.decisionChecks11.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
                {activeAnalysis.decisionChecks11.map((chk) => (
                  <div
                    key={chk.step}
                    className="px-2.5 py-1.5 rounded bg-[#101a16] border border-[rgba(85,125,105,0.18)] flex items-start gap-2"
                  >
                    {chk.passed ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#00FF88] shrink-0 mt-0.5" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-[#F5C451] shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <span className="block font-medium text-[#EAF7F0] truncate">
                        {chk.step}. {chk.question}
                      </span>
                      <span className="block text-[10px] text-[#82958B] truncate" title={chk.answer}>
                        {chk.answer}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Pair Diagnostics & 5-Stage Execution Lifecycle */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <section className="xl:col-span-7 terminal-panel rounded-lg p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-semibold text-[#EAF7F0] flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#00FF88]" />
                <span>Diagnóstico por Par & Motivo de Decisão/Rejeição</span>
              </h3>
              <p className="text-[11px] text-[#82958B]">
                Mostra exatamente que modalidades estão abertas, pontuação de qualidade, estratégia escolhida e motivo de bloqueio.
              </p>
            </div>
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => onAnalyzeAsset(snapshot.config.activeChartAsset)}
              className="min-h-[34px] px-3 py-1 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.28)] hover:border-[#00FF88] text-xs font-medium text-[#EAF7F0] flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[#00FF88]" />
              <span>Reanalisar</span>
            </button>
          </div>

          {!diag || diag.pairDiagnostics.length === 0 ? (
            <EmptyState
              title="Sem pares analisados neste ciclo"
              description="Inicie o robô ou clique em Reanalisar para popular o diagnóstico detalhado dos ativos."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[rgba(85,125,105,0.22)] text-[#82958B]">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Ativo</th>
                    <th className="py-2 px-2 font-medium">Modalidades</th>
                    <th className="py-2 px-2 font-medium text-right">Payout</th>
                    <th className="py-2 px-2 font-medium">Estratégia</th>
                    <th className="py-2 px-2 font-medium text-right">Checks</th>
                    <th className="py-2 pl-2 font-medium">Estado / Motivo</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[rgba(85,125,105,0.16)]">
                  {diag.pairDiagnostics.slice(0, 15).map((item) => (
                    <tr key={item.asset} className="hover:bg-[#101a16]/60">
                      <td className="py-2 pr-3 font-mono font-semibold text-[#EAF7F0] whitespace-nowrap">
                        {item.asset}
                        {item.otc && (
                          <span className="ml-1 text-[10px] text-[#F5C451]">OTC</span>
                        )}
                      </td>
                      <td className="py-2 px-2 font-mono text-[11px] text-[#82958B] whitespace-nowrap">
                        {item.modalitiesOpen.length > 0
                          ? item.modalitiesOpen.map((m) => m.toUpperCase()).join(' · ')
                          : 'Fechado'}
                      </td>
                      <td className="py-2 px-2 font-mono tabular-nums text-right text-[#EAF7F0]">
                        {item.payoutPercent !== null ? `${item.payoutPercent}%` : '—'}
                      </td>
                      <td className="py-2 px-2 text-[#82958B] whitespace-nowrap">
                        {item.selectedStrategy
                          ? STRATEGY_LABEL_MAP[item.selectedStrategy] || item.selectedStrategy
                          : '—'}
                      </td>
                      <td className="py-2 px-2 font-mono tabular-nums text-right text-[#EAF7F0]">
                        {item.decisionChecksPassed}/11
                      </td>
                      <td
                        className="py-2 pl-2 max-w-xs truncate"
                        title={item.rejectionReasons.join(' | ')}
                      >
                        {item.signalConfirmed ? (
                          <span className="font-mono font-semibold text-[#00FF88]">
                            {item.direction} ({item.confidenceScore}/100)
                          </span>
                        ) : (
                          <span className="text-[#F5C451]">
                            {item.rejectionReasons[0] || `AGUARDAR (${item.confidenceScore}/100)`}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* 5-Stage Execution Lifecycle */}
        <section className="xl:col-span-5 terminal-panel rounded-lg p-4 sm:p-5 space-y-3">
          <div>
            <h3 className="font-display text-sm font-semibold text-[#EAF7F0] flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[#00FF88]" />
              <span>Ciclo de Vida das Ordens</span>
            </h3>
            <p className="text-[11px] text-[#82958B]">
              Registo sequencial: Sinal → Ordem Enviada → Aceite → Executada ou Rejeitada.
            </p>
          </div>

          {!diag || diag.recentLifecycle.length === 0 ? (
            <EmptyState
              title="Sem eventos no ciclo de execução"
              description="Assim que o robô identificar sinais ou enviar ordens, cada etapa surge aqui em tempo real."
            />
          ) : (
            <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
              {diag.recentLifecycle.slice(0, 20).map((evt) => {
                const badge = stageBadge(evt.stage);
                return (
                  <div
                    key={evt.id}
                    className="p-2.5 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.2)] space-y-1 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${badge.cls}`}>
                          {badge.label}
                        </span>
                        <span className="font-mono font-bold text-[#EAF7F0] truncate">
                          {evt.asset}
                        </span>
                        {evt.direction && (
                          <span
                            className={`font-mono font-bold ${
                              evt.direction === 'CALL' || evt.direction === 'BUY'
                                ? 'text-[#00FF88]'
                                : 'text-[#FF4655]'
                            }`}
                          >
                            {evt.direction}
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-[10px] text-[#82958B] tabular-nums shrink-0">
                        {formatTime(evt.timestamp)}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#82958B] leading-snug">{evt.message}</p>
                    {(evt.rejectionCategory || evt.rawBrokerResponse) && (
                      <div className="pt-1 space-y-1">
                        {evt.rejectionCategory && (
                          <span
                            className={`inline-block px-1.5 py-0.5 rounded border font-mono text-[10px] ${getRejectionCategoryTone(
                              evt.rejectionCategory,
                            )}`}
                          >
                            {getRejectionCategoryLabel(evt.rejectionCategory)}
                          </span>
                        )}
                        {evt.rawBrokerResponse && (
                          <pre className="p-1.5 rounded bg-[#050807] border border-[rgba(85,125,105,0.2)] font-mono text-[10px] text-[#CFE4D8] whitespace-pre-wrap break-all">
                            {evt.rawBrokerResponse}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Operational Memory & Strategy Performance */}
      <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-4">
        <div>
          <h3 className="font-display text-sm font-semibold text-[#EAF7F0] flex items-center gap-2">
            <Database className="w-4 h-4 text-[#00FF88]" />
            <span>Memória Operacional & Desempenho por Estratégia</span>
          </h3>
          <p className="text-[11px] text-[#82958B]">
            Registo empírico guardado em base de dados para priorizar estratégias mais eficazes sem relaxar regras de risco.
          </p>
        </div>

        {strategyMetrics.length === 0 ? (
          <EmptyState
            title="Sem registos de memória operacional"
            description="Quando o robô executar ordens, as métricas por estratégia e contexto ficam registadas aqui."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[rgba(85,125,105,0.22)] text-[#82958B]">
                <tr>
                  <th className="py-2 pr-3 font-medium">Estratégia</th>
                  <th className="py-2 px-2 font-medium text-right">Registos</th>
                  <th className="py-2 px-2 font-medium text-right">Vitórias / Derrotas</th>
                  <th className="py-2 px-2 font-medium text-right">Win Rate</th>
                  <th className="py-2 px-2 font-medium text-right">Profit Factor</th>
                  <th className="py-2 px-2 font-medium text-right">Confiança Média</th>
                  <th className="py-2 pl-2 font-medium text-right">Resultado Líquido</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgba(85,125,105,0.16)]">
                {strategyMetrics.map((m) => (
                  <tr key={m.strategyId} className="hover:bg-[#101a16]/60">
                    <td className="py-2 pr-3 font-semibold text-[#EAF7F0] whitespace-nowrap">
                      {m.strategyName}
                    </td>
                    <td className="py-2 px-2 font-mono tabular-nums text-right text-[#EAF7F0]">
                      {m.totalEntries}
                    </td>
                    <td className="py-2 px-2 font-mono tabular-nums text-right">
                      <span className="text-[#00FF88]">{m.wins}</span>
                      {' / '}
                      <span className="text-[#FF4655]">{m.losses}</span>
                    </td>
                    <td className="py-2 px-2 font-mono tabular-nums text-right text-[#EAF7F0]">
                      {m.winRatePercent !== null ? `${m.winRatePercent}%` : '—'}
                    </td>
                    <td className="py-2 px-2 font-mono tabular-nums text-right text-[#EAF7F0]">
                      {m.profitFactor !== null ? m.profitFactor.toFixed(2) : '—'}
                    </td>
                    <td className="py-2 px-2 font-mono tabular-nums text-right text-[#82958B]">
                      {m.avgConfidence}/100
                    </td>
                    <td
                      className={`py-2 pl-2 font-mono font-bold tabular-nums text-right ${
                        m.netProfit > 0
                          ? 'text-[#00FF88]'
                          : m.netProfit < 0
                            ? 'text-[#FF4655]'
                            : 'text-[#EAF7F0]'
                      }`}
                    >
                      {m.netProfit > 0 ? '+' : ''}
                      {m.netProfit.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {operationalMemory.length > 0 && (
          <div className="pt-2 border-t border-[rgba(85,125,105,0.2)] space-y-2">
            <span className="block font-mono text-[11px] uppercase tracking-wider text-[#82958B]">
              Últimas Entradas na Memória Operacional
            </span>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
              {operationalMemory.slice(0, 6).map((entry) => (
                <div
                  key={entry.id}
                  className="p-2.5 rounded-lg bg-[#050807]/80 border border-[rgba(85,125,105,0.2)] text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-[#EAF7F0]">{entry.asset}</span>
                    <span
                      className={`font-mono font-semibold ${
                        entry.outcome === 'WIN'
                          ? 'text-[#00FF88]'
                          : entry.outcome === 'LOSS' || entry.outcome === 'REJECTED'
                            ? 'text-[#FF4655]'
                            : 'text-[#F5C451]'
                      }`}
                    >
                      {entry.outcome}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#82958B] truncate">
                    {STRATEGY_LABEL_MAP[entry.strategyId] || entry.strategyId} · {entry.marketContext}
                  </p>
                  {(entry.rejectionCategory || entry.rawBrokerResponse) && (
                    <div className="pt-0.5 space-y-1">
                      {entry.rejectionCategory && (
                        <span
                          className={`inline-block px-1.5 py-0.5 rounded border font-mono text-[10px] ${getRejectionCategoryTone(
                            entry.rejectionCategory,
                          )}`}
                        >
                          {getRejectionCategoryLabel(entry.rejectionCategory)}
                        </span>
                      )}
                      {entry.rawBrokerResponse && (
                        <p
                          className="font-mono text-[10px] text-[#CFE4D8]/80 truncate"
                          title={entry.rawBrokerResponse}
                        >
                          {entry.rawBrokerResponse}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Historical Backtest & Walk-Forward Out-of-Sample Validation */}
      <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-sm font-semibold text-[#EAF7F0] flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-[#00FF88]" />
              <span>Backtest Histórico & Validação Walk-Forward (70% IS / 30% OOS)</span>
            </h3>
            <p className="text-[11px] text-[#82958B]">
              Avalia o motor atual sobre velas reais da corretora sem lookahead e mede precisão real out-of-sample.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs items-end">
          <div>
            <label htmlFor="bt-asset" className="block text-[#82958B] mb-1">Ativo</label>
            <select
              id="bt-asset"
              value={btAsset}
              onChange={(e) => setBtAsset(e.target.value)}
              className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.25)] font-mono text-[#EAF7F0]"
            >
              {assetChoices.map((a) => (
                <option key={a} value={a}>{a}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="bt-tf" className="block text-[#82958B] mb-1">Time Frame</label>
            <select
              id="bt-tf"
              value={btTimeframe}
              onChange={(e) => setBtTimeframe(Number(e.target.value))}
              className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.25)] font-mono text-[#EAF7F0]"
            >
              <option value={60}>M1 (60s)</option>
              <option value={120}>M2 (120s)</option>
              <option value={300}>M5 (300s)</option>
            </select>
          </div>

          <div>
            <label htmlFor="bt-dur" className="block text-[#82958B] mb-1">Expiração</label>
            <select
              id="bt-dur"
              value={btDuration}
              onChange={(e) => setBtDuration(Number(e.target.value))}
              className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.25)] font-mono text-[#EAF7F0]"
            >
              <option value={1}>1 min</option>
              <option value={2}>2 min</option>
              <option value={5}>5 min</option>
              <option value={15}>15 min</option>
            </select>
          </div>

          <div>
            <label htmlFor="bt-strategy" className="block text-[#82958B] mb-1">Estratégia</label>
            <select
              id="bt-strategy"
              value={btStrategy}
              onChange={(e) => setBtStrategy(e.target.value as StrategyId)}
              className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.25)] font-mono text-[#EAF7F0]"
            >
              {STRATEGY_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>{opt.label}</option>
              ))}
            </select>
          </div>

          <button
            type="button"
            disabled={btBusy || actionBusy}
            onClick={() => void handleRunBacktest()}
            className="min-h-[38px] px-4 py-2 rounded-lg bg-[#00FF88] hover:bg-[#33FFA8] disabled:opacity-50 text-[#050807] font-display font-bold text-xs flex items-center justify-center gap-2"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>{btBusy ? 'A simular...' : 'Executar Backtest'}</span>
          </button>
        </div>

        {btError && (
          <div className="p-3 rounded-lg bg-[#FF4655]/12 border border-[#FF4655]/40 text-xs text-[#FF4655] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{btError}</span>
          </div>
        )}

        {report && (
          <div className="space-y-4 pt-2 border-t border-[rgba(85,125,105,0.22)]">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
              <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
                <span className="text-[11px] text-[#82958B] block">Win Rate Geral</span>
                <span className="font-mono text-lg font-bold text-[#00FF88] tabular-nums">
                  {report.overallWinRatePercent}%
                </span>
                <span className="text-[10px] text-[#82958B] block">
                  {report.wins}V / {report.losses}D ({report.totalTrades} ops)
                </span>
              </div>

              <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
                <span className="text-[11px] text-[#82958B] block">Out-of-Sample (30%)</span>
                <span className="font-mono text-lg font-bold text-[#EAF7F0] tabular-nums">
                  {report.outOfSampleMetrics.winRatePercent}%
                </span>
                <span className="text-[10px] text-[#82958B] block">
                  {report.outOfSampleMetrics.trades} ops · PF {report.outOfSampleMetrics.profitFactor}
                </span>
              </div>

              <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
                <span className="text-[11px] text-[#82958B] block">In-Sample (70%)</span>
                <span className="font-mono text-lg font-bold text-[#EAF7F0] tabular-nums">
                  {report.inSampleMetrics.winRatePercent}%
                </span>
                <span className="text-[10px] text-[#82958B] block">
                  {report.inSampleMetrics.trades} ops · PF {report.inSampleMetrics.profitFactor}
                </span>
              </div>

              <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
                <span className="text-[11px] text-[#82958B] block">Lucro Líquido</span>
                <span
                  className={`font-mono text-lg font-bold tabular-nums ${
                    report.netProfit >= 0 ? 'text-[#00FF88]' : 'text-[#FF4655]'
                  }`}
                >
                  {report.netProfit >= 0 ? '+' : ''}
                  {report.netProfit.toFixed(2)}
                </span>
                <span className="text-[10px] text-[#82958B] block">
                  {report.candlesTotal} velas analisadas
                </span>
              </div>

              <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
                <span className="text-[11px] text-[#82958B] block">Drawdown Máximo</span>
                <span className="font-mono text-lg font-bold text-[#F5C451] tabular-nums">
                  {report.maxDrawdownPercent}%
                </span>
                <span className="text-[10px] text-[#82958B] block">
                  OOS DD: {report.outOfSampleMetrics.maxDrawdownPercent}%
                </span>
              </div>

              <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
                <span className="text-[11px] text-[#82958B] block">Profit Factor / R:R</span>
                <span className="font-mono text-lg font-bold text-[#EAF7F0] tabular-nums">
                  {report.profitFactor} · {report.avgRiskReward}
                </span>
                <span className="text-[10px] text-[#82958B] block">Métrica empírica</span>
              </div>
            </div>

            <div
              className={`p-3 rounded-lg border text-xs flex items-start gap-2.5 ${
                report.highPrecisionValidated
                  ? 'bg-[#00FF88]/10 border-[#00FF88]/40 text-[#00FF88]'
                  : 'bg-[#F5C451]/10 border-[#F5C451]/40 text-[#F5C451]'
              }`}
            >
              {report.highPrecisionValidated ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <div>
                <span className="font-semibold block">
                  {report.highPrecisionValidated
                    ? 'Critério ≥97% Validado Empiricamente Out-of-Sample'
                    : 'Validação Honesta Out-of-Sample (< 97% ou amostra insuficiente)'}
                </span>
                <span className="opacity-90">{report.validationNote}</span>
              </div>
            </div>

            {report.byStrategy.length > 0 && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                <div className="p-3 rounded-lg bg-[#050807]/80 border border-[rgba(85,125,105,0.22)]">
                  <span className="block font-mono text-[11px] uppercase text-[#82958B] mb-2">
                    Desempenho por Estratégia (Backtest)
                  </span>
                  <div className="space-y-1.5">
                    {report.byStrategy.map((row) => (
                      <div key={row.label} className="flex items-center justify-between gap-2">
                        <span className="text-[#EAF7F0] truncate">
                          {STRATEGY_LABEL_MAP[row.label] || row.label}
                        </span>
                        <span className="font-mono tabular-nums text-[#82958B] shrink-0">
                          {row.wins}V/{row.losses}D ·{' '}
                          <strong className="text-[#00FF88]">{row.winRatePercent}%</strong>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="p-3 rounded-lg bg-[#050807]/80 border border-[rgba(85,125,105,0.22)]">
                  <span className="block font-mono text-[11px] uppercase text-[#82958B] mb-2">
                    Desempenho por Contexto de Mercado
                  </span>
                  <div className="space-y-1.5">
                    {report.byContext.map((row) => (
                      <div key={row.label} className="flex items-center justify-between gap-2">
                        <span className="text-[#EAF7F0] truncate">{row.label}</span>
                        <span className="font-mono tabular-nums text-[#82958B] shrink-0">
                          {row.wins}V/{row.losses}D ·{' '}
                          <strong className="text-[#00FF88]">{row.winRatePercent}%</strong>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
