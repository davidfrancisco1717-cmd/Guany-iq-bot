import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Brain,
  CheckCircle2,
  Database,
  GitBranch,
  HardDriveDownload,
  History,
  Layers,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { isPrimaryStrategyId, PRIMARY_STRATEGY_AUXILIARY_MAP } from '../../shared/types.ts';
import type {
  AiDashboardSnapshot,
  AiEnvironment,
  AiPatternStatus,
  AiScenarioRecord,
} from '../../shared/types.ts';
import { apiClient } from '../api/client.ts';
import { formatTimeframeLabel } from '../utils/timeframeLabels.ts';

type AiTab = 'learning' | 'scenarios' | 'strategies' | 'performance' | 'discoveries' | 'audit';

interface GuanyAiAdminModalProps {
  open: boolean;
  activeAsset: string;
  timeframeSeconds: number;
  durationMinutes: number;
  currency: string;
  onClose: () => void;
}

const AI_STATE_META: Record<
  AiDashboardSnapshot['learning']['state'],
  { label: string; className: string }
> = {
  AGUARDANDO_DADOS: {
    label: 'Aguardando Dados',
    className: 'border-[var(--theme-border-muted)] text-[var(--theme-text-secondary)] bg-[var(--theme-bg-surface)]',
  },
  EM_APRENDIZAGEM: {
    label: 'Em Aprendizagem',
    className: 'border-[#F5C451]/50 text-[#F5C451] bg-[#F5C451]/10',
  },
  ATIVA: {
    label: 'Ativa',
    className: 'border-[#00FF88]/50 text-[#00FF88] bg-[#00FF88]/10',
  },
  DERIVA_DETETADA: {
    label: 'Deriva Detetada',
    className: 'border-[#FF4655]/50 text-[#FF4655] bg-[#FF4655]/10',
  },
};

const PATTERN_STATUS_BADGE: Record<AiPatternStatus, { label: string; className: string }> = {
  EXPERIMENTAL: {
    label: 'EXPERIMENTAL',
    className: 'border-[#F5C451]/50 text-[#F5C451] bg-[#F5C451]/10',
  },
  VALIDATED: {
    label: 'VALIDADO',
    className: 'border-[#00FF88]/50 text-[#00FF88] bg-[#00FF88]/10',
  },
  DEGRADING: {
    label: 'EM DEGRADAÇÃO',
    className: 'border-[#FF4655]/50 text-[#FF4655] bg-[#FF4655]/10',
  },
  RETIRED: {
    label: 'DESATIVADO',
    className: 'border-[var(--theme-border-muted)] text-[var(--theme-text-muted)] bg-[var(--theme-bg-canvas)]',
  },
};

export function GuanyAiAdminModal({
  open,
  activeAsset,
  timeframeSeconds,
  durationMinutes,
  currency,
  onClose,
}: GuanyAiAdminModalProps) {
  const [activeTab, setActiveTab] = useState<AiTab>('learning');
  const [environmentFilter, setEnvironmentFilter] = useState<AiEnvironment | 'ALL'>('ALL');
  const [data, setData] = useState<AiDashboardSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [trainingBusy, setTrainingBusy] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadDashboard = useCallback(async (envOverride?: AiEnvironment | 'ALL') => {
    const targetEnv = envOverride ?? environmentFilter;
    setLoading(true);
    setError(null);
    try {
      const next = await apiClient.getAiDashboard(targetEnv);
      setData(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar painel GUANY AI.');
    } finally {
      setLoading(false);
    }
  }, [environmentFilter]);

  useEffect(() => {
    if (open) {
      void loadDashboard(environmentFilter);
    }
  }, [open, environmentFilter, loadDashboard]);

  if (!open) return null;

  const handleTrainHistory = async () => {
    setTrainingBusy(true);
    setError(null);
    setNotice(null);
    try {
      const out = await apiClient.trainAiHistory({
        asset: activeAsset || undefined,
        timeframeSeconds,
        durationMinutes,
        candleCount: 400,
      });
      setData(out.dashboard);
      setNotice(
        `Treino histórico real concluído em ${activeAsset || 'ativo atual'}: ${out.result.processedObservations} velas observadas · Treino ${out.result.trainWinRate}% (${out.result.trainSamples}) · Validação ${out.result.valWinRate}% (${out.result.valSamples}) · v${out.result.modelVersion.version}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao treinar com histórico real.');
    } finally {
      setTrainingBusy(false);
    }
  };

  const handleRollback = async (version: number) => {
    setActionBusyId(`rollback:${version}`);
    setError(null);
    setNotice(null);
    try {
      const out = await apiClient.rollbackAiModel(version);
      setData(out.dashboard);
      setNotice(`Modelo revertido para os parâmetros da versão v${version} (nova ativa: v${out.model.version}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao reverter versão do modelo.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleScenarioStatus = async (scenarioId: string, status: AiPatternStatus) => {
    setActionBusyId(`scn:${scenarioId}`);
    setError(null);
    setNotice(null);
    try {
      const out = await apiClient.setAiScenarioStatus(scenarioId, status);
      setData(out.dashboard);
      setNotice(`Estado do cenário ${scenarioId.slice(0, 12)} atualizado para ${PATTERN_STATUS_BADGE[status].label}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao atualizar estado do cenário.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleCreateBackup = async () => {
    setActionBusyId('backup');
    setError(null);
    setNotice(null);
    try {
      const out = await apiClient.createAiBackup();
      setData(out.dashboard);
      if (out.backup.status === 'OK') {
        setNotice(`Cópia de segurança SQLite gravada (${Math.max(1, Math.round(out.backup.sizeBytes / 1024))} KB).`);
      } else {
        setError(`Falha ao gravar cópia de segurança: ${out.backup.errorMessage ?? 'erro desconhecido'}.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao executar cópia de segurança.');
    } finally {
      setActionBusyId(null);
    }
  };

  const stateMeta = data ? AI_STATE_META[data.learning.state] : AI_STATE_META.AGUARDANDO_DADOS;
  const maxEvoObs = data
    ? Math.max(1, ...data.learning.evolutionSeries.map((e) => e.observations))
    : 1;

  const renderScenarioCard = (sc: AiScenarioRecord, showControls = false) => {
    const badge = PATTERN_STATUS_BADGE[sc.status];
    const execDecisive = sc.wins + sc.losses;
    const obsDecisive = sc.observedWins + sc.observedLosses;
    const isBusy = actionBusyId === `scn:${sc.id}`;

    return (
      <div
        key={sc.id}
        className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3 space-y-2 text-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-mono font-semibold text-[var(--theme-text-primary)]">{sc.asset}</span>
            <span className="font-mono text-[10px] text-[var(--theme-text-muted)]">
              {formatTimeframeLabel(sc.timeframeSeconds)} · {sc.durationMinutes}m
            </span>
            <span
              className={`font-mono text-[10px] font-bold ${
                sc.potentialDirection === 'CALL'
                  ? 'text-[#00FF88]'
                  : sc.potentialDirection === 'PUT'
                    ? 'text-[#FF4655]'
                    : 'text-[var(--theme-text-muted)]'
              }`}
            >
              {sc.potentialDirection}
            </span>
            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[var(--theme-bg-canvas)] border border-[var(--theme-border-muted)] text-[var(--theme-text-secondary)]">
              {sc.sequenceTag}
            </span>
          </div>
          <span className={`font-mono text-[10px] font-semibold px-2 py-0.5 rounded border ${badge.className}`}>
            {badge.label}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px] tabular-nums">
          <div>
            <span className="block text-[9px] uppercase text-[var(--theme-text-muted)]">Observações</span>
            <span className="text-[var(--theme-text-primary)]">{sc.occurrences}</span>
            {obsDecisive > 0 && (
              <span className="text-[var(--theme-text-secondary)]"> ({sc.observedWinRatePercent}%)</span>
            )}
          </div>
          <div>
            <span className="block text-[9px] uppercase text-[var(--theme-text-muted)]">Operações Reais</span>
            <span className="text-[var(--theme-text-primary)]">
              {sc.wins}V/{sc.losses}D/{sc.draws}E
            </span>
          </div>
          <div>
            <span className="block text-[9px] uppercase text-[var(--theme-text-muted)]">Acerto / Wilson</span>
            <span
              className={
                execDecisive === 0
                  ? 'text-[var(--theme-text-muted)]'
                  : sc.winRatePercent >= 55
                    ? 'text-[#00FF88]'
                    : sc.winRatePercent < 45
                      ? 'text-[#FF4655]'
                      : 'text-[#F5C451]'
              }
            >
              {execDecisive > 0 ? `${sc.winRatePercent}% (${sc.statisticalConfidence}%)` : '—'}
            </span>
          </div>
          <div>
            <span className="block text-[9px] uppercase text-[var(--theme-text-muted)]">Contexto</span>
            <span className="text-[var(--theme-text-secondary)] truncate block">{sc.marketContext}</span>
          </div>
        </div>

        {sc.sampleDifferences.length > 0 && (
          <p className="text-[10px] text-[var(--theme-text-muted)] leading-snug">
            Variações observadas: {sc.sampleDifferences.slice(0, 3).join(' · ')}
          </p>
        )}

        {showControls && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--theme-border-muted)]">
            <span className="font-mono text-[10px] text-[var(--theme-text-muted)]">
              Treino: {sc.trainWins}/{sc.trainTotal} · Validação: {sc.valWins}/{sc.valTotal}
            </span>
            <div className="flex items-center gap-1.5">
              {sc.status !== 'VALIDATED' && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleScenarioStatus(sc.id, 'VALIDATED')}
                  className="px-2 py-1 rounded border border-[#00FF88]/40 text-[#00FF88] hover:bg-[#00FF88]/10 text-[10px] font-mono disabled:opacity-50"
                >
                  Validar
                </button>
              )}
              {sc.status !== 'RETIRED' && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleScenarioStatus(sc.id, 'RETIRED')}
                  className="px-2 py-1 rounded border border-[#FF4655]/40 text-[#FF4655] hover:bg-[#FF4655]/10 text-[10px] font-mono disabled:opacity-50"
                >
                  Desativar
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="GUANY AI — Painel Administrativo"
        className="w-full max-w-5xl max-h-[90vh] flex flex-col rounded-xl border border-[var(--theme-accent-border)] bg-[var(--theme-bg-panel)] shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="px-4 sm:px-6 py-3.5 border-b border-[var(--theme-border-muted)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Brain className="w-5 h-5 shrink-0 text-[var(--theme-accent-text)]" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="font-display text-sm sm:text-base font-bold text-[var(--theme-text-primary)] truncate">
                  GUANY AI — Aprendizagem Contínua
                </h2>
                <span className={`font-mono text-[10px] font-semibold px-2 py-0.5 rounded border whitespace-nowrap ${stateMeta.className}`}>
                  {stateMeta.label}
                </span>
              </div>
              <p className="text-[11px] text-[var(--theme-text-secondary)] truncate">
                Painel administrativo · Dados reais persistidos em SQLite · Fluxo: OBSERVAR → APRENDER → AVALIAR → EXECUTAR
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void loadDashboard()}
              disabled={loading}
              title="Atualizar dados"
              className="p-2 rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-primary)] hover:border-[var(--theme-accent-border)] disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar painel GUANY AI"
              className="p-2 rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Tabs + Environment Isolation Filter */}
        <div className="px-4 sm:px-6 pt-2.5 border-b border-[var(--theme-border-muted)] flex flex-wrap items-center justify-between gap-2 bg-[var(--theme-bg-canvas)]/40">
          <div className="flex items-center gap-1 overflow-x-auto">
            {(
              [
                { id: 'learning', label: 'Aprendizagem', icon: Activity },
                { id: 'scenarios', label: 'Cenários & Lições', icon: Layers },
                { id: 'strategies', label: 'Estratégias', icon: BookOpen },
                { id: 'performance', label: 'Desempenho', icon: TrendingUp },
                { id: 'discoveries', label: 'Descobertas', icon: Sparkles },
                { id: 'audit', label: 'Auditoria', icon: History },
              ] as const
            ).map(({ id, label, icon: Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
                    active
                      ? 'border-[var(--theme-accent-text)] text-[var(--theme-text-primary)]'
                      : 'border-transparent text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1 pb-2 overflow-x-auto">
            {(
              [
                { id: 'ALL', label: 'TODOS' },
                { id: 'REAL', label: 'REAL' },
                { id: 'DEMO', label: 'DEMO' },
                { id: 'BACKTEST', label: 'BACKTEST' },
                { id: 'SIMULATION', label: 'SIM' },
              ] as const
            ).map((env) => {
              const active = environmentFilter === env.id;
              const stats =
                env.id !== 'ALL' && data?.environmentBreakdown
                  ? data.environmentBreakdown[env.id]
                  : null;
              return (
                <button
                  key={env.id}
                  type="button"
                  onClick={() => setEnvironmentFilter(env.id)}
                  className={`px-2 py-1 rounded border font-mono text-[10px] transition-colors whitespace-nowrap ${
                    active
                      ? 'border-[var(--theme-accent-border)] bg-[var(--theme-accent-soft)] text-[var(--theme-accent-text)] font-semibold'
                      : 'border-[var(--theme-border-muted)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text-primary)]'
                  }`}
                >
                  {env.label}
                  {stats && stats.observations > 0 ? ` (${stats.observations})` : ''}
                </button>
              );
            })}
          </div>
        </div>

        {/* Feedback Banners */}
        {(error || notice) && (
          <div className="px-4 sm:px-6 pt-3 space-y-2">
            {error && (
              <div className="px-3 py-2 rounded-lg border border-[#FF4655]/50 bg-[#FF4655]/10 text-xs text-[#FF4655] flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}
            {notice && (
              <div className="px-3 py-2 rounded-lg border border-[#00FF88]/40 bg-[#00FF88]/10 text-xs text-[#00FF88] flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{notice}</span>
              </div>
            )}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-4">
          {!data && loading && (
            <div className="py-12 text-center text-xs text-[var(--theme-text-secondary)]">
              A carregar métricas reais da GUANY AI...
            </div>
          )}

          {data && activeTab === 'learning' && (
            <div className="space-y-4">
              {/* Database Health & Permanent Memory Strip */}
              <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1 text-xs min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Database className="w-4 h-4 text-[var(--theme-accent-text)] shrink-0" />
                    <span className="font-semibold text-[var(--theme-text-primary)]">
                      Memória Permanente SQLite
                    </span>
                    <span
                      className={`font-mono text-[10px] font-semibold px-2 py-0.5 rounded border ${
                        data.databaseHealth.status === 'SAUDAVEL'
                          ? 'border-[#00FF88]/40 text-[#00FF88] bg-[#00FF88]/10'
                          : data.databaseHealth.status === 'ATENCAO'
                            ? 'border-[#F5C451]/40 text-[#F5C451] bg-[#F5C451]/10'
                            : 'border-[#FF4655]/50 text-[#FF4655] bg-[#FF4655]/10'
                      }`}
                    >
                      {data.databaseHealth.status}
                    </span>
                    <span className="font-mono text-[10px] text-[var(--theme-text-muted)] tabular-nums">
                      {(data.databaseHealth.sizeBytes / 1024).toFixed(0)} KB · Backup: {data.databaseHealth.lastBackupStatus}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--theme-text-secondary)]">
                    {data.databaseHealth.lastError
                      ? `Erro recente na base de dados: ${data.databaseHealth.lastError}`
                      : data.databaseHealth.lastBackupAt
                        ? `Último backup real: ${new Date(data.databaseHealth.lastBackupAt).toLocaleString('pt-PT')}`
                        : 'Base de dados operacional em disco — recomenda-se criar uma cópia de segurança inicial.'}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={actionBusyId === 'backup'}
                  onClick={() => void handleCreateBackup()}
                  className="px-3 py-2 rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-canvas)] hover:border-[var(--theme-accent-border)] text-[var(--theme-text-primary)] text-xs font-semibold flex items-center gap-2 disabled:opacity-50 whitespace-nowrap"
                >
                  <HardDriveDownload className="w-3.5 h-3.5" />
                  {actionBusyId === 'backup' ? 'A gravar backup...' : 'Criar Cópia de Segurança'}
                </button>
              </div>

              {/* KPI Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
                {[
                  { label: 'Velas Persistidas', value: data.audit.persistedCandlesCount },
                  { label: 'Experiências Acumuladas', value: data.learning.accumulatedExperiences },
                  { label: 'Cenários Catalogados', value: data.learning.catalogedScenarios },
                  { label: 'Recuperados do Passado', value: data.learning.recoveredPastScenariosCount },
                  { label: 'Cenários Imaginados', value: data.learning.imaginedScenariosCount },
                  { label: 'Padrões Identificados', value: data.learning.validatedPatterns + data.learning.newExperimentalPatterns },
                  { label: 'Memórias Estratégicas', value: data.learning.activeStrategyMemoriesCount },
                  { label: 'Experimentais (DEMO)', value: data.learning.newExperimentalPatterns },
                  { label: 'Ganhos Verificados', value: data.performance.executedWins },
                  { label: 'Perdas Verificadas', value: data.performance.executedLosses },
                ].map((kpi) => (
                  <div
                    key={kpi.label}
                    className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3"
                  >
                    <span className="block text-[10px] uppercase tracking-wider text-[var(--theme-text-muted)]">
                      {kpi.label}
                    </span>
                    <span className="block mt-1 font-mono text-lg font-bold text-[var(--theme-text-primary)] tabular-nums">
                      {kpi.value}
                    </span>
                  </div>
                ))}
              </div>

              {/* Controls & Split */}
              <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1 text-xs">
                  <div className="font-semibold text-[var(--theme-text-primary)]">
                    Modelo Ativo: <span className="font-mono">v{data.learning.activeModelVersion}</span>
                    <span className="ml-2 font-mono text-[11px] text-[var(--theme-text-secondary)]">
                      Treino: {data.learning.trainSamples} · Validação: {data.learning.valSamples}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--theme-text-secondary)]">
                    Separação cronológica treino/validação sem viés futuro.{' '}
                    {data.learning.lastObservationAt
                      ? `Última aprendizagem: ${new Date(data.learning.lastObservationAt).toLocaleString('pt-PT')}.`
                      : 'Nenhuma vela observada ainda.'}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={trainingBusy || !activeAsset}
                  onClick={() => void handleTrainHistory()}
                  className="px-3.5 py-2 rounded-lg border border-[var(--theme-accent-border)] bg-[var(--theme-accent-soft)] text-[var(--theme-accent-text)] text-xs font-semibold hover:brightness-110 disabled:opacity-50 flex items-center gap-2 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${trainingBusy ? 'animate-spin' : ''}`} />
                  {trainingBusy ? 'A treinar...' : `Treinar Histórico Real (${activeAsset || '—'})`}
                </button>
              </div>

              {/* Evolution Bars */}
              <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3.5 space-y-2.5">
                <h3 className="text-xs font-semibold text-[var(--theme-text-primary)]">
                  Evolução Diária da Aprendizagem
                </h3>
                {data.learning.evolutionSeries.length === 0 ? (
                  <p className="text-xs text-[var(--theme-text-muted)]">
                    Ainda sem séries diárias registadas.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {data.learning.evolutionSeries.map((pt) => (
                      <div key={pt.bucketLabel} className="flex items-center gap-3 text-[11px] font-mono tabular-nums">
                        <span className="w-12 text-[var(--theme-text-muted)]">{pt.bucketLabel}</span>
                        <div className="flex-1 h-2.5 rounded bg-[var(--theme-bg-canvas)] overflow-hidden">
                          <div
                            className="h-full bg-[var(--theme-accent-text)]/80"
                            style={{ width: `${Math.max(4, (pt.observations / maxEvoObs) * 100)}%` }}
                          />
                        </div>
                        <span className="w-24 text-right text-[var(--theme-text-primary)]">
                          {pt.observations} obs
                        </span>
                        <span className="w-28 text-right text-[var(--theme-text-secondary)]">
                          {pt.trades > 0 ? `${pt.trades} ops (${pt.winRatePercent}%)` : '—'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Model Versions */}
              <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3.5 space-y-2.5">
                <div className="flex items-center gap-2">
                  <GitBranch className="w-4 h-4 text-[var(--theme-accent-text)]" />
                  <h3 className="text-xs font-semibold text-[var(--theme-text-primary)]">
                    Versões do Modelo e Reversão (Rollback)
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[11px] font-mono">
                    <thead>
                      <tr className="border-b border-[var(--theme-border-muted)] text-[var(--theme-text-muted)] uppercase text-[10px]">
                        <th className="py-1.5 pr-3">Versão</th>
                        <th className="py-1.5 pr-3">Origem</th>
                        <th className="py-1.5 pr-3">Treino</th>
                        <th className="py-1.5 pr-3">Validação</th>
                        <th className="py-1.5 pr-3">Notas</th>
                        <th className="py-1.5 text-right">Ação</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--theme-border-muted)]">
                      {data.modelVersions.map((m) => (
                        <tr key={m.version}>
                          <td className="py-2 pr-3 whitespace-nowrap">
                            <span className="text-[var(--theme-text-primary)] font-semibold">v{m.version}</span>
                            {m.isActive && (
                              <span className="ml-1.5 text-[9px] px-1.5 py-0.5 rounded bg-[#00FF88]/15 text-[#00FF88] border border-[#00FF88]/40">
                                ATIVA
                              </span>
                            )}
                            {m.driftDetected && (
                              <span className="ml-1.5 text-[9px] px-1.5 py-0.5 rounded bg-[#FF4655]/15 text-[#FF4655] border border-[#FF4655]/40">
                                DERIVA
                              </span>
                            )}
                          </td>
                          <td className="py-2 pr-3 text-[var(--theme-text-secondary)] whitespace-nowrap">{m.source}</td>
                          <td className="py-2 pr-3 tabular-nums whitespace-nowrap">
                            {m.trainSamples > 0 ? `${m.trainWinRate}% (${m.trainSamples})` : '—'}
                          </td>
                          <td className="py-2 pr-3 tabular-nums whitespace-nowrap">
                            {m.valSamples > 0 ? `${m.valWinRate}% (${m.valSamples})` : '—'}
                          </td>
                          <td className="py-2 pr-3 text-[var(--theme-text-secondary)] max-w-[260px] truncate" title={m.notes}>
                            {m.notes}
                          </td>
                          <td className="py-2 text-right whitespace-nowrap">
                            {!m.isActive && (
                              <button
                                type="button"
                                disabled={actionBusyId === `rollback:${m.version}`}
                                onClick={() => void handleRollback(m.version)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--theme-border-muted)] hover:border-[var(--theme-accent-border)] text-[var(--theme-text-primary)] text-[10px] disabled:opacity-50"
                              >
                                <RotateCcw className="w-3 h-3" />
                                Reverter
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {data && activeTab === 'scenarios' && (
            <div className="space-y-4">
              {/* Imagined Scenarios */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-[var(--theme-text-primary)]">
                    Cenários Imaginados e Simulação de Mercado ({data.imaginedScenarios.length})
                  </h3>
                  <span className="text-[10px] font-mono text-[var(--theme-text-muted)]">
                    Possibilidades testadas contra velas reais seguintes (sem certezas absolutas)
                  </span>
                </div>
                {data.imaginedScenarios.length === 0 ? (
                  <p className="text-xs text-[var(--theme-text-muted)]">
                    Ainda sem cenários imaginados registados neste ambiente.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {data.imaginedScenarios.slice(0, 20).map((im) => (
                      <div
                        key={im.id}
                        className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3 space-y-2 text-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-semibold text-[var(--theme-text-primary)] truncate">{im.title}</div>
                            <div className="font-mono text-[10px] text-[var(--theme-text-muted)]">
                              {im.asset} · {formatTimeframeLabel(im.timeframeSeconds)} · Previsto {im.predictedDirection}
                              {im.actualDirection ? ` vs Real ${im.actualDirection}` : ''}
                            </div>
                          </div>
                          <span
                            className={`font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded border shrink-0 ${
                              im.status === 'CONFIRMADO'
                                ? 'border-[#00FF88]/40 text-[#00FF88] bg-[#00FF88]/10'
                                : im.status === 'INVALIDADO'
                                  ? 'border-[#FF4655]/40 text-[#FF4655] bg-[#FF4655]/10'
                                  : im.status === 'PARCIAL'
                                    ? 'border-[#F5C451]/40 text-[#F5C451] bg-[#F5C451]/10'
                                    : 'border-[var(--theme-border-muted)] text-[var(--theme-text-secondary)]'
                            }`}
                          >
                            {im.status}
                          </span>
                        </div>

                        <div className="text-[11px] text-[var(--theme-text-secondary)] space-y-1">
                          <div>
                            <span className="text-[var(--theme-text-muted)]">Evidências: </span>
                            {im.evidences.join(' · ')}
                          </div>
                          <div>
                            <span className="text-[#00FF88]/90">Confirmações: </span>
                            {im.confirmations.join(' · ')}
                          </div>
                          <div>
                            <span className="text-[#FF4655]/90">Invalidações: </span>
                            {im.invalidations.join(' · ')}
                          </div>
                        </div>

                        {im.comparisonNote && (
                          <div className="pt-1 border-t border-[var(--theme-border-muted)] text-[10px] font-mono text-[var(--theme-text-secondary)]">
                            {im.comparisonNote}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Pre / During / Post Live Trade Learning Lessons */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-[var(--theme-text-primary)]">
                  Aprendizagem Antes, Durante e Depois das Operações ({data.liveTradeLessons.length})
                </h3>
                {data.liveTradeLessons.length === 0 ? (
                  <p className="text-xs text-[var(--theme-text-muted)]">
                    Nenhuma operação acompanhada ao vivo ainda.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {data.liveTradeLessons.slice(0, 16).map((lt) => (
                      <div
                        key={lt.id}
                        className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3 space-y-1.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-mono text-[11px] flex items-center gap-2">
                            <span className="font-semibold text-[var(--theme-text-primary)]">{lt.asset}</span>
                            <span className={lt.direction === 'CALL' ? 'text-[#00FF88]' : 'text-[#FF4655]'}>
                              {lt.direction}
                            </span>
                            <span className="text-[var(--theme-text-muted)]">
                              {formatTimeframeLabel(lt.timeframeSeconds)} · {lt.durationMinutes}m
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded border text-[10px] ${
                                lt.confirmedOutcome === 'WIN'
                                  ? 'border-[#00FF88]/40 text-[#00FF88] bg-[#00FF88]/10'
                                  : lt.confirmedOutcome === 'LOSS'
                                    ? 'border-[#FF4655]/40 text-[#FF4655] bg-[#FF4655]/10'
                                    : 'border-[#F5C451]/40 text-[#F5C451] bg-[#F5C451]/10'
                              }`}
                            >
                              {lt.confirmedOutcome ?? (lt.stillValid ? 'EM CURSO · VÁLIDA' : 'EM CURSO · CONTRA')}
                            </span>
                          </div>
                          <span className="font-mono text-[10px] text-[var(--theme-text-muted)] tabular-nums">
                            MFE: {lt.maxFavorableExcursion.toFixed(5)} · MAE: {lt.maxAdverseExcursion.toFixed(5)} · {lt.checkpoints.length} checkpoints
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--theme-text-secondary)]">Tese: {lt.predictedThesis}</p>
                        {lt.whatWorked.length > 0 && (
                          <p className="text-[11px] text-[#00FF88]/90">Funcionou: {lt.whatWorked.join(' · ')}</p>
                        )}
                        {lt.whatFailed.length > 0 && (
                          <p className="text-[11px] text-[#FF4655]/90">Falhou: {lt.whatFailed.join(' · ')}</p>
                        )}
                        {lt.lessonSummary && (
                          <p className="text-[10px] font-mono text-[var(--theme-text-muted)] pt-1 border-t border-[var(--theme-border-muted)]">
                            {lt.lessonSummary}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {data && activeTab === 'strategies' && (() => {
            const primaryMemories = data.strategyMemories.filter((sm) => isPrimaryStrategyId(sm.strategyId));
            return (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-[var(--theme-text-primary)]">
                    Memória Individual Permanente · 5 Estratégias Principais ({primaryMemories.length})
                  </h3>
                  <span className="text-[10px] font-mono text-[var(--theme-text-muted)]">
                    Módulos auxiliares preservados internamente como recursos de conhecimento
                  </span>
                </div>
                {primaryMemories.length === 0 ? (
                  <p className="text-xs text-[var(--theme-text-muted)]">
                    Nenhuma memória estratégica registada ainda para os 5 motores principais.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {primaryMemories.map((sm) => {
                      const auxList = isPrimaryStrategyId(sm.strategyId)
                        ? PRIMARY_STRATEGY_AUXILIARY_MAP[sm.strategyId]
                        : [];
                      return (
                        <div
                          key={sm.id}
                          className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3 space-y-2 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[var(--theme-text-primary)]">{sm.strategyName}</span>
                            <span className="font-mono text-[10px] text-[var(--theme-text-muted)] tabular-nums">
                              v{sm.version} · {sm.totalObservations} obs · {sm.wins}V/{sm.losses}D ({sm.winRatePercent}%)
                            </span>
                          </div>
                          <div className="text-[10px] font-mono text-[var(--theme-text-muted)]">
                            Ativos: {sm.observedAssets.join(', ') || '—'} · Timeframes:{' '}
                            {sm.observedTimeframes.map((tf) => formatTimeframeLabel(tf)).join(', ') || '—'}
                          </div>
                          {auxList.length > 0 && (
                            <div className="text-[10px] text-[var(--theme-text-secondary)]">
                              Recursos auxiliares: {auxList.join(' · ')}
                            </div>
                          )}
                          {sm.bestContexts.length > 0 && (
                            <div className="text-[11px] text-[#00FF88]/90">
                              Melhores contextos: {sm.bestContexts.slice(0, 2).join(' · ')}
                            </div>
                          )}
                          {sm.worstContexts.length > 0 && (
                            <div className="text-[11px] text-[#FF4655]/90">
                              Contextos com falhas: {sm.worstContexts.slice(0, 2).join(' · ')}
                            </div>
                          )}
                          {sm.learnedLessons.length > 0 && (
                            <div className="text-[10px] text-[var(--theme-text-secondary)] pt-1 border-t border-[var(--theme-border-muted)]">
                              Últimas lições: {sm.learnedLessons.slice(0, 2).join(' · ')}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()}

          {data && activeTab === 'performance' && (
            <div className="space-y-4">
              {/* Summary Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3">
                  <span className="text-[10px] uppercase text-[var(--theme-text-muted)]">Operações Executadas</span>
                  <div className="mt-1 font-mono text-lg font-bold tabular-nums">
                    {data.performance.executedTradesTotal}
                  </div>
                  <div className="font-mono text-[10px] text-[var(--theme-text-secondary)]">
                    {data.performance.executedWins}V / {data.performance.executedLosses}D / {data.performance.executedDraws}E
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3">
                  <span className="text-[10px] uppercase text-[var(--theme-text-muted)]">Acerto Real Confirmado</span>
                  <div className="mt-1 font-mono text-lg font-bold tabular-nums">
                    {data.performance.executedTradesTotal > 0
                      ? `${data.performance.executedWinRatePercent}%`
                      : '—'}
                  </div>
                  <div className="font-mono text-[10px] text-[var(--theme-text-muted)]">
                    Corretora (WIN/LOSS)
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3">
                  <span className="text-[10px] uppercase text-[var(--theme-text-muted)]">Acerto Cenários Observados</span>
                  <div className="mt-1 font-mono text-lg font-bold tabular-nums">
                    {data.performance.observedWinRatePercent > 0
                      ? `${data.performance.observedWinRatePercent}%`
                      : '—'}
                  </div>
                  <div className="font-mono text-[10px] text-[var(--theme-text-muted)]">
                    Sem entrada executada
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3">
                  <span className="text-[10px] uppercase text-[var(--theme-text-muted)]">Lucro Acumulado</span>
                  <div
                    className={`mt-1 font-mono text-lg font-bold tabular-nums ${
                      data.performance.cumulativeProfit > 0
                        ? 'text-[#00FF88]'
                        : data.performance.cumulativeProfit < 0
                          ? 'text-[#FF4655]'
                          : 'text-[var(--theme-text-primary)]'
                    }`}
                  >
                    {data.performance.cumulativeProfit >= 0 ? '+' : ''}
                    {data.performance.cumulativeProfit.toFixed(2)} {currency}
                  </div>
                </div>
              </div>

              {data.performance.executedTradesTotal < 15 && (
                <div className="px-3 py-2 rounded-lg border border-[#F5C451]/40 bg-[#F5C451]/10 text-xs text-[#F5C451] flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  <span>
                    Amostra pequena ({data.performance.executedTradesTotal}/15 operações liquidadas). Pontuações técnicas nunca representam probabilidade garantida de vitória.
                  </span>
                </div>
              )}

              {/* Strategy Breakdown */}
              <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3.5 space-y-2.5">
                <h3 className="text-xs font-semibold text-[var(--theme-text-primary)]">
                  Insights por Estratégia Independente
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[11px] font-mono">
                    <thead>
                      <tr className="border-b border-[var(--theme-border-muted)] text-[var(--theme-text-muted)] uppercase text-[10px]">
                        <th className="py-1.5 pr-3">Estratégia</th>
                        <th className="py-1.5 pr-3">Obs.</th>
                        <th className="py-1.5 pr-3">Ops</th>
                        <th className="py-1.5 pr-3">Acerto / Wilson</th>
                        <th className="py-1.5 pr-3">Melhores Ativos</th>
                        <th className="py-1.5 pr-3">Horários UTC</th>
                        <th className="py-1.5">Estado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--theme-border-muted)]">
                      {data.performance.byStrategy.map((s) => (
                        <tr key={s.strategyId}>
                          <td className="py-2 pr-3 font-sans text-[var(--theme-text-primary)] whitespace-nowrap">
                            {s.strategyName}
                          </td>
                          <td className="py-2 pr-3 tabular-nums">{s.totalObservations}</td>
                          <td className="py-2 pr-3 tabular-nums whitespace-nowrap">
                            {s.wins}V/{s.losses}D/{s.draws}E
                          </td>
                          <td className="py-2 pr-3 tabular-nums whitespace-nowrap">
                            {s.wins + s.losses > 0 ? `${s.winRatePercent}% (${s.statisticalConfidence}%)` : '—'}
                          </td>
                          <td className="py-2 pr-3 text-[var(--theme-text-secondary)]">
                            {s.bestAssets.length > 0
                              ? s.bestAssets.map((a) => `${a.asset} (${a.winRate}%)`).join(', ')
                              : '—'}
                          </td>
                          <td className="py-2 pr-3 text-[var(--theme-text-secondary)]">
                            {s.bestHoursUtc.length > 0
                              ? s.bestHoursUtc.map((h) => `${String(h.hourUtc).padStart(2, '0')}h (${h.winRate}%)`).join(', ')
                              : '—'}
                          </td>
                          <td className="py-2 whitespace-nowrap">
                            {s.driftDetected ? (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#FF4655]/15 text-[#FF4655] border border-[#FF4655]/40">
                                DERIVA
                              </span>
                            ) : s.needsMoreObservations ? (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#F5C451]/10 text-[#F5C451] border border-[#F5C451]/40">
                                Amostra curta
                              </span>
                            ) : (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#00FF88]/10 text-[#00FF88] border border-[#00FF88]/40">
                                Confiável
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Assets & Timeframes */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3.5 space-y-2">
                  <h3 className="text-xs font-semibold text-[var(--theme-text-primary)]">Por Ativo</h3>
                  {data.performance.byAsset.length === 0 ? (
                    <p className="text-xs text-[var(--theme-text-muted)]">Sem operações liquidadas ainda.</p>
                  ) : (
                    <div className="space-y-1.5 font-mono text-[11px] tabular-nums">
                      {data.performance.byAsset.map((a) => (
                        <div key={a.asset} className="flex items-center justify-between gap-2">
                          <span className="text-[var(--theme-text-primary)]">{a.asset}</span>
                          <span className="text-[var(--theme-text-secondary)]">
                            {a.wins}V/{a.losses}D · {a.winRatePercent}% ·{' '}
                            <span className={a.profit >= 0 ? 'text-[#00FF88]' : 'text-[#FF4655]'}>
                              {a.profit >= 0 ? '+' : ''}
                              {a.profit.toFixed(2)}
                            </span>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3.5 space-y-2">
                  <h3 className="text-xs font-semibold text-[var(--theme-text-primary)]">Por Timeframe</h3>
                  {data.performance.byTimeframe.length === 0 ? (
                    <p className="text-xs text-[var(--theme-text-muted)]">Sem operações liquidadas ainda.</p>
                  ) : (
                    <div className="space-y-1.5 font-mono text-[11px] tabular-nums">
                      {data.performance.byTimeframe.map((tf) => (
                        <div key={tf.timeframeSeconds} className="flex items-center justify-between gap-2">
                          <span className="text-[var(--theme-text-primary)]">
                            {formatTimeframeLabel(tf.timeframeSeconds)}
                          </span>
                          <span className="text-[var(--theme-text-secondary)]">
                            {tf.wins}V/{tf.losses}D · {tf.winRatePercent}% ·{' '}
                            <span className={tf.profit >= 0 ? 'text-[#00FF88]' : 'text-[#FF4655]'}>
                              {tf.profit >= 0 ? '+' : ''}
                              {tf.profit.toFixed(2)}
                            </span>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {data && activeTab === 'discoveries' && (
            <div className="space-y-4">
              {/* Combinations */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-[var(--theme-text-primary)] flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--theme-accent-text)]" />
                  Combinações Naturais de Estratégias ({data.discoveries.bestCombinations.length})
                </h3>
                {data.discoveries.bestCombinations.length === 0 ? (
                  <p className="text-xs text-[var(--theme-text-muted)]">
                    Nenhuma combinação recorrente de 2+ estratégias registada ainda.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {data.discoveries.bestCombinations.map((c) => (
                      <div
                        key={c.id}
                        className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3 space-y-1.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[var(--theme-text-primary)] truncate">
                            {c.strategyNames.join(' + ')}
                          </span>
                          <span className="font-mono text-[10px] text-[var(--theme-text-muted)] shrink-0">
                            {c.asset} · {c.direction}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] tabular-nums">
                          <span>{c.occurrences} obs</span>
                          <span>
                            {c.wins}V/{c.losses}D ({c.winRatePercent}%)
                          </span>
                          <span
                            className={
                              c.synergyDelta > 0
                                ? 'text-[#00FF88]'
                                : c.synergyDelta < 0
                                  ? 'text-[#FF4655]'
                                  : 'text-[var(--theme-text-secondary)]'
                            }
                          >
                            Sinergia: {c.synergyDelta >= 0 ? '+' : ''}
                            {c.synergyDelta} pp
                          </span>
                        </div>
                        {c.correlationWarning && (
                          <div className="text-[10px] text-[#F5C451] flex items-start gap-1">
                            <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                            <span>{c.correlationNote}</span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Working vs Failing */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-[#00FF88] flex items-center gap-1.5">
                    <TrendingUp className="w-3.5 h-3.5" />
                    Padrões com Bom Desempenho ({data.discoveries.workingPatterns.length})
                  </h3>
                  {data.discoveries.workingPatterns.length === 0 ? (
                    <p className="text-xs text-[var(--theme-text-muted)]">Nenhum padrão validado ainda.</p>
                  ) : (
                    data.discoveries.workingPatterns.map((sc) => renderScenarioCard(sc, true))
                  )}
                </div>

                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-[#FF4655] flex items-center gap-1.5">
                    <TrendingDown className="w-3.5 h-3.5" />
                    Padrões em Falha / Degradação ({data.discoveries.failingPatterns.length + data.discoveries.degradingPatterns.length})
                  </h3>
                  {data.discoveries.failingPatterns.length === 0 && data.discoveries.degradingPatterns.length === 0 ? (
                    <p className="text-xs text-[var(--theme-text-muted)]">Nenhum padrão em falha detetado.</p>
                  ) : (
                    <>
                      {data.discoveries.failingPatterns.map((sc) => renderScenarioCard(sc, true))}
                      {data.discoveries.degradingPatterns
                        .filter((d) => !data.discoveries.failingPatterns.some((f) => f.id === d.id))
                        .map((sc) => renderScenarioCard(sc, true))}
                    </>
                  )}
                </div>
              </div>

              {/* Experimental */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-[#F5C451]">
                  Padrões Experimentais (bloqueados em REAL até validação em DEMO) — {data.discoveries.experimentalScenarios.length}
                </h3>
                {data.discoveries.experimentalScenarios.length === 0 ? (
                  <p className="text-xs text-[var(--theme-text-muted)]">Nenhum padrão experimental registado.</p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {data.discoveries.experimentalScenarios.slice(0, 12).map((sc) => renderScenarioCard(sc, true))}
                  </div>
                )}
              </div>
            </div>
          )}

          {data && activeTab === 'audit' && (
            <div className="space-y-4">
              {/* Audit Summary Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3">
                  <span className="text-[10px] uppercase text-[var(--theme-text-muted)]">Autorizadas</span>
                  <div className="mt-1 font-mono text-lg font-bold text-[#00FF88] tabular-nums">
                    {data.audit.authorizedCount}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3">
                  <span className="text-[10px] uppercase text-[var(--theme-text-muted)]">Rejeitadas</span>
                  <div className="mt-1 font-mono text-lg font-bold text-[#FF4655] tabular-nums">
                    {data.audit.rejectedCount}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3">
                  <span className="text-[10px] uppercase text-[var(--theme-text-muted)]">HOLD / Aguardar</span>
                  <div className="mt-1 font-mono text-lg font-bold text-[#F5C451] tabular-nums">
                    {data.audit.holdCount}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3">
                  <span className="text-[10px] uppercase text-[var(--theme-text-muted)]">Contrafactual Rejeit.</span>
                  <div className="mt-1 font-mono text-xs font-bold tabular-nums text-[var(--theme-text-primary)]">
                    {data.audit.rejectedCounterfactualLosses} evit. / {data.audit.rejectedCounterfactualWins} perd.
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3">
                  <span className="text-[10px] uppercase text-[var(--theme-text-muted)]">Velas Persistidas</span>
                  <div className="mt-1 font-mono text-lg font-bold text-[var(--theme-text-primary)] tabular-nums">
                    {data.audit.persistedCandlesCount}
                  </div>
                </div>
              </div>

              {/* Reasons, Errors & Sync Issues */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3 space-y-2">
                  <h3 className="text-xs font-semibold text-[var(--theme-text-primary)]">
                    Principais Motivos de Rejeição
                  </h3>
                  {data.audit.rejectionReasons.length === 0 ? (
                    <p className="text-[11px] text-[var(--theme-text-muted)]">Nenhuma rejeição registada.</p>
                  ) : (
                    <div className="space-y-1 text-[11px]">
                      {data.audit.rejectionReasons.slice(0, 6).map((rr, idx) => (
                        <div key={idx} className="flex items-start justify-between gap-2">
                          <span className="text-[var(--theme-text-secondary)] truncate" title={rr.reason}>
                            {rr.reason}
                          </span>
                          <span className="font-mono text-[var(--theme-text-primary)] shrink-0">
                            {rr.count}x
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3 space-y-2">
                  <h3 className="text-xs font-semibold text-[var(--theme-text-primary)]">
                    Erros de Execução ({data.audit.executionErrors.length})
                  </h3>
                  {data.audit.executionErrors.length === 0 ? (
                    <p className="text-[11px] text-[var(--theme-text-muted)]">Sem erros de execução ativos.</p>
                  ) : (
                    <div className="space-y-1.5 text-[11px]">
                      {data.audit.executionErrors.slice(0, 6).map((err, idx) => (
                        <div key={idx} className="space-y-0.5">
                          <div className="font-mono text-[10px] text-[#FF4655]">
                            {err.asset} · {new Date(err.timestamp).toLocaleTimeString('pt-PT')}
                          </div>
                          <div className="text-[var(--theme-text-secondary)] truncate" title={err.message}>
                            {err.message}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3 space-y-2">
                  <h3 className="text-xs font-semibold text-[var(--theme-text-primary)]">
                    Problemas de Sincronização ({data.audit.syncIssues.length})
                  </h3>
                  {data.audit.syncIssues.length === 0 ? (
                    <p className="text-[11px] text-[#00FF88]">Sem divergências de sincronização.</p>
                  ) : (
                    <div className="space-y-1.5 text-[11px]">
                      {data.audit.syncIssues.map((si, idx) => (
                        <div key={idx} className="space-y-0.5">
                          <div className="font-mono text-[10px] text-[#F5C451]">
                            {si.asset} · {si.status}
                          </div>
                          <div className="text-[var(--theme-text-secondary)]">{si.message}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Decision Log */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-[var(--theme-text-primary)]">
                  Registo de Decisões Avaliadas ({data.decisions.length})
                </h3>
                {data.decisions.length === 0 ? (
                  <div className="py-10 text-center text-xs text-[var(--theme-text-muted)]">
                    Nenhuma decisão avaliada pela GUANY AI neste ambiente ainda.
                  </div>
                ) : (
                  data.decisions.map((d) => (
                    <div
                      key={d.id}
                      className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3 space-y-1.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 font-mono">
                          <span className="font-semibold text-[var(--theme-text-primary)]">{d.asset}</span>
                          {d.environment && (
                            <span className="text-[9px] px-1.5 py-0.5 rounded border border-[var(--theme-border-muted)] text-[var(--theme-text-muted)]">
                              {d.environment}
                            </span>
                          )}
                          <span className={d.direction === 'CALL' ? 'text-[#00FF88]' : 'text-[#FF4655]'}>
                            {d.direction}
                          </span>
                          <span className="text-[10px] text-[var(--theme-text-muted)]">
                            {formatTimeframeLabel(d.timeframeSeconds)} · {d.durationMinutes}m
                          </span>
                          <span
                            className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                              d.decision === 'AUTHORIZED'
                                ? 'border-[#00FF88]/40 text-[#00FF88] bg-[#00FF88]/10'
                                : d.decision === 'REJECTED'
                                  ? 'border-[#FF4655]/40 text-[#FF4655] bg-[#FF4655]/10'
                                  : 'border-[#F5C451]/40 text-[#F5C451] bg-[#F5C451]/10'
                            }`}
                          >
                            {d.decision === 'AUTHORIZED'
                              ? 'AUTORIZADA'
                              : d.decision === 'REJECTED'
                                ? 'REJEITADA'
                                : 'AGUARDAR'}
                          </span>
                          {d.outcome && (
                            <span
                              className={`text-[10px] font-bold ${
                                d.outcome === 'WIN'
                                  ? 'text-[#00FF88]'
                                  : d.outcome === 'LOSS'
                                    ? 'text-[#FF4655]'
                                    : 'text-[#F5C451]'
                              }`}
                            >
                              {d.outcome}
                            </span>
                          )}
                        </div>
                        <span className="font-mono text-[10px] text-[var(--theme-text-muted)] tabular-nums">
                          {new Date(d.createdAt).toLocaleString('pt-PT')}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-4 font-mono text-[11px] tabular-nums">
                        <span>Score técnico: {d.technicalScore}/100</span>
                        <span>
                          Acerto histórico:{' '}
                          {d.historicalWinRate !== null ? `${d.historicalWinRate}%` : 'Sem histórico'}
                        </span>
                        <span>Wilson: {d.statisticalConfidence}%</span>
                        <span>
                          Amostra: {d.sampleSize} ({d.sampleStatus})
                        </span>
                        <span>Similaridade: {(d.similarityScore * 100).toFixed(0)}%</span>
                      </div>

                      <p className="text-[11px] text-[var(--theme-text-secondary)]">
                        {d.historicalReference}
                      </p>
                      {d.reasons.length > 0 && (
                        <ul className="list-disc list-inside text-[11px] text-[var(--theme-text-muted)] space-y-0.5">
                          {d.reasons.map((r, idx) => (
                            <li key={idx}>{r}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))
                )}
              </div>

              {/* Knowledge Versioning History & Backups */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3 space-y-2">
                  <h3 className="text-xs font-semibold text-[var(--theme-text-primary)]">
                    Versionamento de Conhecimento ({data.knowledgeVersions.length})
                  </h3>
                  {data.knowledgeVersions.length === 0 ? (
                    <p className="text-[11px] text-[var(--theme-text-muted)]">Sem alterações versionadas ainda.</p>
                  ) : (
                    <div className="space-y-1.5 text-[11px] max-h-64 overflow-y-auto">
                      {data.knowledgeVersions.slice(0, 12).map((kv) => (
                        <div key={kv.id} className="border-b border-[var(--theme-border-muted)] pb-1 last:border-0">
                          <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                            <span className="text-[var(--theme-accent-text)]">
                              {kv.entityType} · v{kv.version}
                            </span>
                            <span className="text-[var(--theme-text-muted)] tabular-nums">
                              {new Date(kv.createdAt).toLocaleString('pt-PT')}
                            </span>
                          </div>
                          <div className="text-[var(--theme-text-secondary)]">{kv.changeReason}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-[var(--theme-text-primary)]">
                      Cópias de Segurança SQLite ({data.backups.length})
                    </h3>
                    <button
                      type="button"
                      disabled={actionBusyId === 'backup'}
                      onClick={() => void handleCreateBackup()}
                      className="px-2 py-1 rounded border border-[var(--theme-border-muted)] hover:border-[var(--theme-accent-border)] text-[10px] font-mono text-[var(--theme-text-primary)] disabled:opacity-50"
                    >
                      Novo Backup
                    </button>
                  </div>
                  {data.backups.length === 0 ? (
                    <p className="text-[11px] text-[var(--theme-text-muted)]">Nenhum backup criado ainda.</p>
                  ) : (
                    <div className="space-y-1.5 text-[11px] max-h-64 overflow-y-auto">
                      {data.backups.map((bk) => (
                        <div key={bk.id} className="border-b border-[var(--theme-border-muted)] pb-1 last:border-0 font-mono text-[10px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className={bk.status === 'OK' ? 'text-[#00FF88]' : 'text-[#FF4655]'}>
                              {bk.status} · {(bk.sizeBytes / 1024).toFixed(0)} KB
                            </span>
                            <span className="text-[var(--theme-text-muted)] tabular-nums">
                              {new Date(bk.createdAt).toLocaleString('pt-PT')}
                            </span>
                          </div>
                          <div className="text-[var(--theme-text-secondary)] truncate" title={bk.filePath}>
                            {bk.summaryJson.candles} velas · {bk.summaryJson.scenarios} cenários · {bk.summaryJson.strategyMemories} estratégias
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
