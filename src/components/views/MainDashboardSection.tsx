import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Crosshair,
  DollarSign,
  History,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  Target,
  TrendingDown,
  TrendingUp,
  Wallet,
  XCircle,
  Zap,
} from 'lucide-react';
import type {
  AccountMode,
  BotConfig,
  BotStatus,
  SessionSnapshot,
  TradeRecord,
  TradingEngineMode,
} from '../../../shared/types.ts';
import { apiClient } from '../../api/client.ts';
import {
  getExecutionStateLabel,
  getTradeOutcomeDisplay,
  isActiveOrUnconfirmedTrade,
} from '../../utils/executionLabels.ts';
import { getRejectionCategoryLabel } from '../../utils/rejectionLabels.ts';
import {
  FIXED_EXPIRATIONS,
  formatExpirationLabel,
  formatTimeframeLabel,
} from '../../utils/timeframeLabels.ts';
import { GuanyBotAvatar } from '../ui/GuanyBotAvatar.tsx';

interface MainDashboardSectionProps {
  snapshot: SessionSnapshot;
  wsDisconnected?: boolean;
  actionBusy: boolean;
  onStartAutonomous: (params: {
    stakeAmount: number;
    dailyProfitTarget: number;
  }) => void;
  onControlBot: (
    action: 'start' | 'pause' | 'stop' | 'emergency_stop',
    engine?: TradingEngineMode,
  ) => void;
  onRequestExpirationChange: (durationMinutes: number) => void;
  onUpdateConfig: (patch: Partial<BotConfig>, successMessage?: string) => void;
  onSwitchAccount: (mode: AccountMode, balanceId?: number) => void;
  onSyncNow?: () => void;
  onOpenHistoryModal?: () => void;
  onOpenSettingsModal?: () => void;
}

type ServerHealthState = 'checking' | 'online' | 'offline';

function formatClockTime(timestampMs: number): string {
  return new Date(timestampMs).toLocaleTimeString('pt-PT', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getRemainingSeconds(
  openedAt: number,
  durationMinutes: number,
  syncedNowMs: number,
  expectedExpiresAt?: number | null,
): number {
  const expiresAt = expectedExpiresAt ?? openedAt + durationMinutes * 60_000;
  return Math.max(0, Math.ceil((expiresAt - syncedNowMs) / 1000));
}

function formatRemainingTime(
  openedAt: number,
  durationMinutes: number,
  syncedNowMs: number,
  expectedExpiresAt?: number | null,
): string {
  const remainingSec = getRemainingSeconds(openedAt, durationMinutes, syncedNowMs, expectedExpiresAt);
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function MainDashboardSection({
  snapshot,
  wsDisconnected = false,
  actionBusy,
  onStartAutonomous,
  onControlBot,
  onRequestExpirationChange,
  onUpdateConfig,
  onSwitchAccount,
  onSyncNow,
  onOpenHistoryModal,
}: MainDashboardSectionProps) {
  const [serverState, setServerState] = useState<ServerHealthState>('checking');
  const [appVersion, setAppVersion] = useState<string>(snapshot.appVersion || '2.0.0');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [clockOffsetMs, setClockOffsetMs] = useState<number>(0);
  const [stakeInput, setStakeInput] = useState<string>(() =>
    String(snapshot.config.stakeAmount ?? 2),
  );
  const [goalInput, setGoalInput] = useState<string>(() =>
    String(snapshot.config.dailyProfitTarget ?? 40),
  );
  const [lossInput, setLossInput] = useState<string>(() =>
    String(snapshot.config.dailyLossLimit ?? 20),
  );

  useEffect(() => {
    const serverMs = snapshot.serverTimestampMs ?? (snapshot.serverTimestamp ? snapshot.serverTimestamp * 1000 : null);
    if (serverMs && Number.isFinite(serverMs)) {
      setClockOffsetMs(serverMs - Date.now());
    }
  }, [snapshot.serverTimestampMs, snapshot.serverTimestamp]);

  useEffect(() => {
    setStakeInput(String(snapshot.config.stakeAmount ?? 2));
  }, [snapshot.config.stakeAmount]);

  useEffect(() => {
    setGoalInput(String(snapshot.config.dailyProfitTarget ?? 40));
  }, [snapshot.config.dailyProfitTarget]);

  useEffect(() => {
    setLossInput(String(snapshot.config.dailyLossLimit ?? 20));
  }, [snapshot.config.dailyLossLimit]);

  useEffect(() => {
    let active = true;

    const pingHealth = async () => {
      try {
        const health = await apiClient.checkHealth();
        if (!active) return;
        setServerState(health.ok ? 'online' : 'offline');
        if (health.version) setAppVersion(health.version);
      } catch {
        if (!active) return;
        setServerState('offline');
      }
    };

    void pingHealth();
    const healthTimer = window.setInterval(() => {
      void pingHealth();
    }, 30_000);

    return () => {
      active = false;
      window.clearInterval(healthTimer);
    };
  }, []);

  const activeTrades: TradeRecord[] = useMemo(() => {
    return snapshot.trades.filter(
      (t) => isActiveOrUnconfirmedTrade(t) && t.accountMode === snapshot.accountMode,
    );
  }, [snapshot.trades, snapshot.accountMode]);

  const openTrade: TradeRecord | null = activeTrades[0] ?? null;
  const syncedNowMs = nowMs + clockOffsetMs;

  useEffect(() => {
    if (activeTrades.length === 0) return;
    setNowMs(Date.now());
    const ticker = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(ticker);
  }, [activeTrades.length]);

  const currency = snapshot.activeBalance?.currency || 'USD';
  const brokerLabel = snapshot.broker === 'QUOTEX' ? 'Quotex' : 'IQ Option';
  const botStatus: BotStatus = snapshot.botStatus;
  const isRunning = botStatus === 'RUNNING';
  const isPaused = botStatus === 'PAUSED';
  const isStopped = botStatus === 'STOPPED';
  const diagnostics = snapshot.diagnostics;

  const parsedStake = Math.max(1, Number(stakeInput) || snapshot.config.stakeAmount || 2);
  const parsedGoal = Math.max(1, Number(goalInput) || snapshot.config.dailyProfitTarget || 40);

  const commitStake = () => {
    const val = Math.max(1, Number(stakeInput) || 2);
    setStakeInput(String(val));
    if (val !== snapshot.config.stakeAmount) {
      onUpdateConfig({ stakeAmount: val });
    }
  };

  const commitGoal = () => {
    const val = Math.max(1, Number(goalInput) || 40);
    setGoalInput(String(val));
    if (val !== snapshot.config.dailyProfitTarget) {
      onUpdateConfig({ dailyProfitTarget: val });
    }
  };

  const commitLoss = () => {
    const val = Math.max(1, Number(lossInput) || 20);
    setLossInput(String(val));
    if (val !== snapshot.config.dailyLossLimit) {
      onUpdateConfig({ dailyLossLimit: val });
    }
  };

  const playableOpenCount = useMemo(() => {
    return snapshot.availableAssets.filter(
      (a) => a.isOpen && a.availabilityStatus === 'AVAILABLE',
    ).length;
  }, [snapshot.availableAssets]);

  const tournamentBalances = useMemo(() => {
    return snapshot.balances.filter((b) => b.mode === 'TOURNAMENT');
  }, [snapshot.balances]);

  const isStoppedOrEmergency = botStatus === 'STOPPED' || botStatus === 'EMERGENCY_STOP';
  const activeAssetName =
    openTrade?.asset ||
    diagnostics?.autoSelectedAsset ||
    snapshot.currentlyAnalyzingAsset ||
    null;

  const activeAnalysis = activeAssetName ? snapshot.latestAnalysis[activeAssetName] : undefined;
  const activeTimeframeLabel = formatTimeframeLabel(snapshot.config.timeframeSeconds || 60);
  const chosenExpirationLabel = formatExpirationLabel(snapshot.config.durationMinutes || 1);

  const engineDisplayName = diagnostics?.engineLabel || 'A Lógica do Preço';
  const internalModulesList =
    diagnostics?.internalModulesUsed && diagnostics.internalModulesUsed.length > 0
      ? diagnostics.internalModulesUsed
      : (activeAnalysis?.internalModulesUsed ?? []);
  const internalModulesText =
    internalModulesList.length > 0
      ? internalModulesList.join(' + ')
      : 'Seleção automática interna';

  const rawDirection =
    openTrade?.direction ||
    diagnostics?.autoSelectedDirection ||
    activeAnalysis?.direction ||
    'AGUARDAR';
  const displayDirection: 'CALL' | 'PUT' | 'HOLD' =
    rawDirection === 'CALL' ? 'CALL' : rawDirection === 'PUT' ? 'PUT' : 'HOLD';

  const openTradeStateLabel = openTrade
    ? getExecutionStateLabel(openTrade.executionState, openTrade.status)
    : null;

  const executionStatusText = openTrade
    ? `${openTradeStateLabel} (${openTrade.asset} · ${openTrade.direction}${openTrade.brokerOrderId ? ` · #${openTrade.brokerOrderId}` : ''})`
    : diagnostics?.executionStatusLabel ||
      diagnostics?.recentLifecycle?.[0]?.message ||
      (isRunning ? 'A aguardar oportunidade validada' : 'Motor parado');

  const sessionProfit = snapshot.riskStats.sessionProfitLoss ?? snapshot.riskStats.dailyProfitLoss;
  const investedSession = snapshot.riskStats.investedSession ?? 0;
  const openExposureAmount = snapshot.riskStats.openExposureAmount ?? 0;
  const availableBalance =
    snapshot.riskStats.availableBalance ?? snapshot.activeBalance?.amount ?? 0;
  const sessionGrossProfit = snapshot.riskStats.sessionGrossProfit ?? Math.max(0, sessionProfit);
  const sessionGrossLoss = snapshot.riskStats.sessionGrossLoss ?? Math.max(0, -sessionProfit);
  const cumulativeProfitLoss =
    snapshot.riskStats.cumulativeProfitLoss ?? snapshot.riskStats.dailyProfitLoss;
  const winsCount = snapshot.riskStats.totalWinsAll ?? snapshot.riskStats.winsToday;
  const lossesCount = snapshot.riskStats.totalLossesAll ?? snapshot.riskStats.lossesToday;
  const overallWinRate =
    snapshot.riskStats.overallWinRatePercent ?? snapshot.riskStats.winRatePercent;
  const lastTrade = snapshot.riskStats.lastTrade ?? null;
  const completedTradesCount =
    snapshot.riskStats.completedTradesSession ??
    snapshot.trades.filter(
      (t) =>
        t.accountMode === snapshot.accountMode &&
        (t.status === 'WIN' || t.status === 'LOSS' || t.status === 'EQUAL'),
    ).length;

  const opportunitiesAnalyzedCount =
    diagnostics?.opportunitiesAnalyzedCount ?? diagnostics?.pairsAnalyzedCount ?? 0;

  const goalProgressPct = Math.max(
    0,
    Math.min(100, (sessionProfit / Math.max(1, snapshot.config.dailyProfitTarget)) * 100),
  );

  const engineStatusDisplay = useMemo(() => {
    if (botStatus === 'EMERGENCY_STOP') {
      return {
        label: 'EMERGÊNCIA',
        message: snapshot.botStopReason || 'Paragem de emergência ativa. Execução bloqueada.',
        tone: 'red' as const,
      };
    }
    if (botStatus === 'PAUSED') {
      return {
        label: 'ROBÔ PAUSADO',
        message: snapshot.botStopReason || 'Robô pausado. Nenhuma nova operação será aberta.',
        tone: 'yellow' as const,
      };
    }
    if (botStatus === 'STOPPED') {
      return {
        label: 'ROBÔ PARADO',
        message:
          snapshot.botStopReason ||
          'Configure o valor de entrada, a meta financeira e o tipo de conta para iniciar.',
        tone: 'muted' as const,
      };
    }

    if (snapshot.pendingOpportunity) {
      return {
        label: 'CONFIRMAÇÃO PENDENTE',
        message: `Oportunidade em ${snapshot.pendingOpportunity.asset} (${snapshot.pendingOpportunity.direction} · ${snapshot.pendingOpportunity.qualityScore}/100) aguarda a sua decisão.`,
        tone: 'yellow' as const,
      };
    }

    if (openTrade) {
      if (openTrade.status === 'UNKNOWN' || openTrade.executionState === 'ESTADO_DESCONHECIDO') {
        return {
          label: 'A RECONCILIAR',
          message: `ESTADO DESCONHECIDO — A CONFIRMAR em ${openTrade.asset}${openTrade.reconciliationNote ? ` · ${openTrade.reconciliationNote}` : ''}`,
          tone: 'yellow' as const,
        };
      }
      if (openTrade.status === 'PENDING') {
        return {
          label: 'ROBÔ ATIVO',
          message: `${getExecutionStateLabel(openTrade.executionState, openTrade.status)} em ${openTrade.asset}...`,
          tone: 'yellow' as const,
        };
      }
      const ageMs = Date.now() - openTrade.openedAt;
      return {
        label: 'ROBÔ ATIVO',
        message:
          ageMs < 10_000
            ? `${getExecutionStateLabel(openTrade.executionState, openTrade.status)} em ${openTrade.asset} (#${openTrade.brokerOrderId || '—'})...`
            : `Operação em andamento (${openTrade.asset} · #${openTrade.brokerOrderId || '—'})...`,
        tone: 'green' as const,
      };
    }

    if (snapshot.currentlyAnalyzingAsset) {
      const analyzingSignal = snapshot.latestAnalysis[snapshot.currentlyAnalyzingAsset];
      if (
        analyzingSignal &&
        analyzingSignal.dataFresh &&
        (analyzingSignal.direction === 'CALL' || analyzingSignal.direction === 'PUT')
      ) {
        return {
          label: 'ROBÔ ATIVO',
          message: `Oportunidade identificada em ${snapshot.currentlyAnalyzingAsset}...`,
          tone: 'green' as const,
        };
      }
      return {
        label: 'ROBÔ ATIVO',
        message: `A analisar o mercado (${snapshot.currentlyAnalyzingAsset})...`,
        tone: 'green' as const,
      };
    }

    return {
      label: 'ROBÔ ATIVO',
      message:
        opportunitiesAnalyzedCount > 0
          ? 'A aguardar próxima oportunidade validada...'
          : 'A procurar oportunidade na corretora...',
      tone: 'green' as const,
    };
  }, [
    botStatus,
    snapshot.botStopReason,
    snapshot.pendingOpportunity,
    snapshot.currentlyAnalyzingAsset,
    snapshot.latestAnalysis,
    openTrade,
    opportunitiesAnalyzedCount,
  ]);

  const latestFiveTrades = useMemo(() => {
    return snapshot.trades
      .filter((t) => t.accountMode === snapshot.accountMode)
      .slice(0, 5);
  }, [snapshot.trades, snapshot.accountMode]);

  const brokerConnSummary =
    wsDisconnected
      ? { label: 'CONEXÃO INTERROMPIDA', tone: 'text-[#FF4655]' }
      : snapshot.connectionStatus === 'CONNECTED'
      ? { label: 'Online', tone: 'text-[#00FF91]' }
      : snapshot.connectionStatus === 'CONNECTING'
        ? { label: 'A ligar...', tone: 'text-[#F5C451]' }
        : snapshot.connectionStatus === 'RECONNECTING'
          ? { label: 'CONEXÃO INTERROMPIDA', tone: 'text-[#F5C451]' }
          : snapshot.connectionStatus === 'ERROR'
            ? { label: 'CONEXÃO INTERROMPIDA', tone: 'text-[#FF4655]' }
            : { label: 'CONEXÃO INTERROMPIDA', tone: 'text-[#FF4655]' };

  const syncStatusLabel =
    wsDisconnected || snapshot.syncStatus?.state === 'DISCONNECTED'
      ? { label: 'Desligado', tone: 'text-[#FF4655]' }
      : snapshot.syncStatus?.state === 'DIVERGENCE_ALERT'
        ? { label: 'ALERTA DE SINCRONIZAÇÃO', tone: 'text-[#F5C451]' }
        : snapshot.syncStatus?.state === 'SYNCING'
          ? { label: 'A sincronizar...', tone: 'text-[#F5C451]' }
          : { label: 'Sincronizado', tone: 'text-[#00FF91]' };

  const serverConnSummary =
    serverState === 'online'
      ? { label: 'Estável', tone: 'text-[#00FF91]' }
      : serverState === 'checking'
        ? { label: 'A verificar...', tone: 'text-[#F5C451]' }
        : { label: 'Offline', tone: 'text-[#FF4655]' };

  const accountBadgeLabel =
    snapshot.accountMode === 'REAL'
      ? 'REAL'
      : snapshot.accountMode === 'TOURNAMENT'
        ? 'TORNEIO'
        : 'DEMO';

  return (
    <div className="space-y-4">
      {/* Top Row: Central Robot Status + 3-Element Autonomous Setup (8 cols) | 4 Controls (4 cols) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Left 8 cols */}
        <div className="xl:col-span-8 flex flex-col gap-4 justify-between">
          {/* ÁREA CENTRAL — ESTADO DO ROBÔ */}
          <section
            aria-label="Estado do robô"
            className="guany-auto-panel rounded-2xl p-5 sm:p-6 flex flex-col sm:flex-row items-center gap-5 sm:gap-7 flex-1 justify-center sm:justify-start"
          >
            <GuanyBotAvatar status={botStatus} />

            <div className="flex-1 min-w-0 text-center sm:text-left">
              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5">
                <h1 className="font-display text-2xl sm:text-[30px] font-extrabold italic tracking-wide text-[#F2FBF6] leading-tight">
                  GUANY IQ BOT
                </h1>
                <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#00FF91]/85">
                  · MODO AUTÓNOMO
                </span>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-center sm:justify-start gap-3">
                <span
                  className={`font-display text-xl sm:text-2xl font-extrabold tracking-wide ${
                    engineStatusDisplay.tone === 'green'
                      ? 'text-[#00FF91]'
                      : engineStatusDisplay.tone === 'yellow'
                        ? 'text-[#F5C451]'
                        : engineStatusDisplay.tone === 'red'
                          ? 'text-[#FF4655]'
                          : 'text-[#CFE4D8]'
                  }`}
                >
                  {engineStatusDisplay.label}
                </span>
                <span className="text-[#557D69]" aria-hidden="true">
                  ·
                </span>
                <span className="font-mono text-xs text-[#8EA699]">
                  {playableOpenCount} instrumentos abertos na {brokerLabel}
                </span>
              </div>

              {/* Dynamic Activity Line */}
              <div className="mt-2.5 flex items-center justify-center sm:justify-start gap-2 text-xs sm:text-sm">
                <Activity
                  className={`w-4 h-4 shrink-0 ${
                    isRunning
                      ? 'text-[#00FF91] motion-safe:animate-pulse'
                      : isPaused
                        ? 'text-[#F5C451]'
                        : botStatus === 'EMERGENCY_STOP'
                          ? 'text-[#FF4655]'
                          : 'text-[#8EA699]'
                  }`}
                  aria-hidden="true"
                />
                <span className="text-[#D8EAE0] font-medium">{engineStatusDisplay.message}</span>
              </div>
            </div>
          </section>

          {/* CONFIGURAÇÃO PRINCIPAL AUTÓNOMA */}
          <section
            aria-label="Configuração autónoma"
            className="guany-auto-panel rounded-2xl p-4 sm:px-5 sm:py-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 lg:gap-0 lg:divide-x divide-[#00FF91]/18">
              {/* 1. VALOR DE ENTRADA */}
              <div className="flex items-center gap-3 lg:pr-4 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-[#00FF91]/10 border border-[#00FF91]/25 flex items-center justify-center shrink-0">
                  <DollarSign className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <label
                    htmlFor="auto-stake-input"
                    className="block text-[10px] font-mono uppercase tracking-wider text-[#8EA699]"
                  >
                    1. Valor de Entrada ({currency})
                  </label>
                  <input
                    id="auto-stake-input"
                    type="number"
                    min={1}
                    step="0.5"
                    disabled={!isStoppedOrEmergency || actionBusy}
                    value={stakeInput}
                    onChange={(e) => setStakeInput(e.target.value)}
                    onBlur={commitStake}
                    className="w-full mt-0.5 py-1 px-2 text-base font-mono font-bold tabular-nums text-[#F2FBF6] bg-[#06110b] border border-[#557D69]/30 rounded-lg focus:outline-none focus:border-[#00FF91]/70 disabled:opacity-60"
                  />
                </div>
              </div>

              {/* 2. META FINANCEIRA */}
              <div className="flex items-center gap-3 lg:px-4 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-[#00FF91]/10 border border-[#00FF91]/25 flex items-center justify-center shrink-0">
                  <Target className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <label
                    htmlFor="auto-goal-input"
                    className="block text-[10px] font-mono uppercase tracking-wider text-[#8EA699]"
                  >
                    2. Meta Financeira ({currency})
                  </label>
                  <input
                    id="auto-goal-input"
                    type="number"
                    min={1}
                    step="1"
                    disabled={!isStoppedOrEmergency || actionBusy}
                    value={goalInput}
                    onChange={(e) => setGoalInput(e.target.value)}
                    onBlur={commitGoal}
                    className="w-full mt-0.5 py-1 px-2 text-base font-mono font-bold tabular-nums text-[#00FF91] bg-[#06110b] border border-[#557D69]/30 rounded-lg focus:outline-none focus:border-[#00FF91]/70 disabled:opacity-60"
                  />
                </div>
              </div>

              {/* 3. EXPIRAÇÃO FIXA */}
              <div className="flex items-center gap-3 lg:px-4 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-[#00FF91]/10 border border-[#00FF91]/25 flex items-center justify-center shrink-0">
                  <Clock className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <label
                    htmlFor="auto-expiration-select"
                    className="block text-[10px] font-mono uppercase tracking-wider text-[#8EA699]"
                  >
                    3. Expiração
                  </label>
                  <select
                    id="auto-expiration-select"
                    disabled={!isStoppedOrEmergency || actionBusy}
                    value={snapshot.config.durationMinutes}
                    title={!isStoppedOrEmergency ? 'Pare o robô para alterar a expiração.' : undefined}
                    onChange={(e) => onRequestExpirationChange(Number(e.target.value))}
                    className="w-full mt-0.5 py-1.5 px-2 text-sm font-mono font-bold text-[#00FF91] bg-[#06110b] border border-[#557D69]/30 rounded-lg focus:outline-none focus:border-[#00FF91]/70 disabled:opacity-60"
                  >
                    {FIXED_EXPIRATIONS.map((exp) => (
                      <option key={exp.minutes} value={exp.minutes}>
                        {exp.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* 4. TIPO DE CONTA: DEMO OU REAL */}
              <div className="flex items-center gap-3 lg:pl-4 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-[#00FF91]/10 border border-[#00FF91]/25 flex items-center justify-center shrink-0">
                  <Wallet className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <span className="block text-[10px] font-mono uppercase tracking-wider text-[#8EA699]">
                    4. Tipo de Conta
                  </span>
                  <div className="mt-1 flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!isStoppedOrEmergency || actionBusy}
                      onClick={() => onSwitchAccount('PRACTICE')}
                      className={`flex-1 min-h-[34px] px-2 rounded-lg font-mono text-xs font-bold border transition-colors disabled:opacity-60 ${
                        snapshot.accountMode === 'PRACTICE'
                          ? 'bg-[#00FF91]/18 border-[#00FF91]/70 text-[#00FF91]'
                          : 'bg-[#06110b] border-[#557D69]/30 text-[#8EA699] hover:text-[#EAF7F0]'
                      }`}
                    >
                      DEMO
                    </button>
                    <button
                      type="button"
                      disabled={!isStoppedOrEmergency || actionBusy}
                      onClick={() => onSwitchAccount('REAL')}
                      className={`flex-1 min-h-[34px] px-2 rounded-lg font-mono text-xs font-bold border transition-colors disabled:opacity-60 ${
                        snapshot.accountMode === 'REAL'
                          ? 'bg-[#FF4655]/18 border-[#FF4655]/70 text-[#FF4655]'
                          : 'bg-[#06110b] border-[#557D69]/30 text-[#8EA699] hover:text-[#EAF7F0]'
                      }`}
                    >
                      REAL
                    </button>
                    {tournamentBalances.length > 0 && (
                      <button
                        type="button"
                        disabled={!isStoppedOrEmergency || actionBusy}
                        onClick={() =>
                          onSwitchAccount('TOURNAMENT', tournamentBalances[0]?.id)
                        }
                        title="Conta de Torneio"
                        className={`min-h-[34px] px-2 rounded-lg font-mono text-[11px] font-bold border transition-colors disabled:opacity-60 ${
                          snapshot.accountMode === 'TOURNAMENT'
                            ? 'bg-[#F5C451]/18 border-[#F5C451]/70 text-[#F5C451]'
                            : 'bg-[#06110b] border-[#557D69]/30 text-[#8EA699] hover:text-[#EAF7F0]'
                        }`}
                      >
                        TORNEIO
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Compact secondary row: Stop Loss + Confirmação de Entrada */}
            <div className="mt-3 pt-3 border-t border-[#00FF91]/14 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-center">
              <div className="lg:col-span-4 flex items-center gap-3 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-[#FF4655]/10 border border-[#FF4655]/25 flex items-center justify-center shrink-0">
                  <AlertOctagon className="w-4 h-4 text-[#FF4655]" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1 flex items-center justify-between gap-2">
                  <label
                    htmlFor="auto-loss-input"
                    className="text-[11px] font-mono uppercase tracking-wider text-[#8EA699] whitespace-nowrap"
                  >
                    Stop Loss ({currency})
                  </label>
                  <input
                    id="auto-loss-input"
                    type="number"
                    min={1}
                    step="1"
                    disabled={!isStoppedOrEmergency || actionBusy}
                    value={lossInput}
                    onChange={(e) => setLossInput(e.target.value)}
                    onBlur={commitLoss}
                    className="w-24 py-1 px-2 text-sm font-mono font-bold tabular-nums text-[#FF4655] bg-[#06110b] border border-[#557D69]/30 rounded-lg focus:outline-none focus:border-[#FF4655]/70 disabled:opacity-60 text-right"
                  />
                </div>
              </div>

              <div className="lg:col-span-5 flex items-center justify-between gap-3">
                <span className="text-[11px] font-mono uppercase tracking-wider text-[#8EA699]">
                  Confirmação de Entrada
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!isStoppedOrEmergency || actionBusy}
                    onClick={() =>
                      onUpdateConfig(
                        { requireEntryConfirmation: false },
                        'Confirmação manual de entrada desativada.',
                      )
                    }
                    className={`min-h-[32px] px-2.5 rounded-lg font-mono text-[11px] font-bold border transition-colors disabled:opacity-60 ${
                      !snapshot.config.requireEntryConfirmation
                        ? 'bg-[#00FF91]/18 border-[#00FF91]/70 text-[#00FF91]'
                        : 'bg-[#06110b] border-[#557D69]/30 text-[#8EA699] hover:text-[#EAF7F0]'
                    }`}
                  >
                    Desativada
                  </button>
                  <button
                    type="button"
                    disabled={!isStoppedOrEmergency || actionBusy}
                    onClick={() =>
                      onUpdateConfig(
                        { requireEntryConfirmation: true },
                        'Confirmação manual de entrada ativada.',
                      )
                    }
                    className={`min-h-[32px] px-2.5 rounded-lg font-mono text-[11px] font-bold border transition-colors disabled:opacity-60 ${
                      snapshot.config.requireEntryConfirmation
                        ? 'bg-[#00FF91]/18 border-[#00FF91]/70 text-[#00FF91]'
                        : 'bg-[#06110b] border-[#557D69]/30 text-[#8EA699] hover:text-[#EAF7F0]'
                    }`}
                  >
                    Ativada
                  </button>
                </div>
              </div>

              <div className="lg:col-span-3 text-right">
                <span className="font-mono text-[10px] text-[#8EA699]">
                  {isStoppedOrEmergency
                    ? 'Editável apenas com robô parado'
                    : 'Pare o robô para alterar'}
                </span>
              </div>
            </div>

            {playableOpenCount === 0 && (
              <div
                role="status"
                className="mt-3 pt-2.5 border-t border-[#F5C451]/20 flex items-center gap-2 text-xs text-[#F5C451]"
              >
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>
                  Nenhum instrumento aberto confirmado pela {brokerLabel} neste momento. O motor retomará automaticamente assim que mercados compatíveis abrirem.
                </span>
              </div>
            )}
          </section>
        </div>

        {/* Right 4 cols: CONTROLO DO ROBÔ (APENAS 4 BOTÕES) */}
        <aside
          aria-label="Controlo do robô"
          className="xl:col-span-4 guany-auto-panel rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-3.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Zap className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
              <h2 className="font-display text-sm font-bold tracking-wider uppercase text-[#EAF7F0]">
                Controlo do Robô
              </h2>
            </div>
            <span className="font-mono text-[11px] text-[#8EA699]">
              Entrada fixa · Sem Martingale
            </span>
          </div>

          <div className="grid grid-cols-2 xl:grid-cols-1 gap-2.5 flex-1">
            <button
              type="button"
              disabled={actionBusy || isRunning}
              onClick={() =>
                onStartAutonomous({
                  stakeAmount: parsedStake,
                  dailyProfitTarget: parsedGoal,
                })
              }
              className="min-h-[48px] px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#00C872] to-[#00FF91] hover:from-[#00E07F] hover:to-[#33FFA8] disabled:opacity-45 text-[#020805] font-display font-extrabold text-xs sm:text-sm tracking-wide flex items-center justify-center gap-2.5 shadow-[0_0_24px_rgba(0,255,145,0.22)]"
            >
              <Play className="w-4 h-4 fill-current shrink-0" />
              <span className="whitespace-nowrap">INICIAR</span>
            </button>

            <button
              type="button"
              disabled={actionBusy || !isRunning}
              onClick={() => onControlBot('pause', 'BINARY')}
              className="min-h-[46px] px-4 py-2.5 rounded-xl border border-[#557D69]/35 bg-[#0a1610] hover:border-[#F5C451]/60 hover:text-[#F5C451] disabled:opacity-45 text-[#EAF7F0] font-display font-bold text-xs sm:text-sm tracking-wide flex items-center justify-center gap-2.5"
            >
              <Pause className="w-4 h-4 fill-current shrink-0" />
              <span className="whitespace-nowrap">PAUSAR</span>
            </button>

            <button
              type="button"
              disabled={actionBusy || isStopped}
              onClick={() => onControlBot('stop', 'BINARY')}
              className="min-h-[46px] px-4 py-2.5 rounded-xl border border-[#557D69]/35 bg-[#0a1610] hover:border-[#8EA699] disabled:opacity-45 text-[#EAF7F0] font-display font-bold text-xs sm:text-sm tracking-wide flex items-center justify-center gap-2.5"
            >
              <Square className="w-4 h-4 fill-current shrink-0" />
              <span className="whitespace-nowrap">PARAR</span>
            </button>

            <button
              type="button"
              disabled={actionBusy}
              onClick={() => onControlBot('emergency_stop', 'BINARY')}
              className="min-h-[48px] px-4 py-2.5 rounded-xl border border-[#FF4655]/60 bg-gradient-to-r from-[#3a0c11] to-[#23070a] hover:from-[#4c1017] hover:to-[#2e090d] disabled:opacity-50 text-[#FF8A94] font-display font-extrabold text-xs sm:text-sm tracking-wide flex items-center justify-center gap-2.5 shadow-[0_0_22px_rgba(255,70,85,0.14)]"
            >
              <AlertTriangle className="w-4 h-4 text-[#FF4655] shrink-0" />
              <span className="whitespace-nowrap text-[#FF6B77]">EMERGÊNCIA</span>
            </button>
          </div>
        </aside>
      </div>

      {/* Autonomous Telemetry Grid: Saldo, Lucro da sessão, Meta, Valor de entrada, Conta, Estado, Paridade, Estratégia, Direção, Concluídas, Oportunidades */}
      <section
        aria-label="Resumo autónomo da sessão"
        className="guany-auto-panel rounded-2xl p-4 sm:p-5 space-y-4"
      >
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 pb-4 border-b border-[#00FF91]/14">
          <div>
            <span className="block text-[11px] text-[#8EA699]">Saldo Atual</span>
            <span className="font-mono text-base sm:text-lg font-extrabold text-[#F2FBF6] tabular-nums mt-0.5 block">
              {snapshot.activeBalance
                ? `${snapshot.activeBalance.amount.toFixed(2)} ${currency}`
                : '—'}
            </span>
            <span className="font-mono text-[10px] text-[#8EA699] tabular-nums">
              Disponível: {availableBalance.toFixed(2)} {currency}
            </span>
          </div>

          <div>
            <span className="block text-[11px] text-[#8EA699]">Valor Investido</span>
            <span className="font-mono text-base sm:text-lg font-extrabold text-[#EAF7F0] tabular-nums mt-0.5 block">
              {investedSession.toFixed(2)} {currency}
            </span>
            <span className="font-mono text-[10px] text-[#8EA699] tabular-nums">
              Em aberto: {openExposureAmount.toFixed(2)} {currency}
            </span>
          </div>

          <div>
            <span className="block text-[11px] text-[#8EA699]">Lucro da Sessão</span>
            <span className="font-mono text-base sm:text-lg font-extrabold text-[#00FF91] tabular-nums mt-0.5 block">
              +{sessionGrossProfit.toFixed(2)} {currency}
            </span>
            <span className="font-mono text-[10px] text-[#8EA699] tabular-nums">
              Líquido: {sessionProfit > 0 ? '+' : ''}
              {sessionProfit.toFixed(2)} {currency}
            </span>
          </div>

          <div>
            <span className="block text-[11px] text-[#8EA699]">Prejuízo da Sessão</span>
            <span
              className={`font-mono text-base sm:text-lg font-extrabold tabular-nums mt-0.5 block ${
                sessionGrossLoss > 0 ? 'text-[#FF4655]' : 'text-[#8EA699]'
              }`}
            >
              -{sessionGrossLoss.toFixed(2)} {currency}
            </span>
            <span className="font-mono text-[10px] text-[#8EA699] tabular-nums">
              Acumulado: {cumulativeProfitLoss >= 0 ? '+' : ''}
              {cumulativeProfitLoss.toFixed(2)} {currency}
            </span>
          </div>

          <div>
            <span className="block text-[11px] text-[#8EA699]">Abertas / Acerto</span>
            <div className="flex items-baseline gap-2 mt-0.5">
              <span className="font-mono text-base sm:text-lg font-extrabold text-[#00FF91] tabular-nums">
                {activeTrades.length}
              </span>
              <span className="font-mono text-xs text-[#8EA699] tabular-nums">
                · {overallWinRate.toFixed(1)}%
              </span>
            </div>
            <span className="font-mono text-[10px] text-[#8EA699] tabular-nums">
              {winsCount}V / {lossesCount}D · Meta +{snapshot.config.dailyProfitTarget.toFixed(2)}
            </span>
          </div>

          <div>
            <span className="block text-[11px] text-[#8EA699]">Última Operação</span>
            {lastTrade ? (
              <>
                <span
                  className={`font-mono text-sm font-extrabold tabular-nums mt-0.5 block truncate ${
                    lastTrade.status === 'WIN'
                      ? 'text-[#00FF91]'
                      : lastTrade.status === 'LOSS'
                        ? 'text-[#FF4655]'
                        : 'text-[#EAF7F0]'
                  }`}
                >
                  {lastTrade.asset} ·{' '}
                  {lastTrade.status === 'WIN' || lastTrade.status === 'LOSS' || lastTrade.status === 'EQUAL'
                    ? `${lastTrade.profit >= 0 ? '+' : ''}${lastTrade.profit.toFixed(2)}`
                    : getExecutionStateLabel(lastTrade.executionState, lastTrade.status)}
                </span>
                <span className="font-mono text-[10px] text-[#8EA699] tabular-nums block truncate">
                  {lastTrade.brokerOrderId ? `#${lastTrade.brokerOrderId}` : 'Sem ID'} · {lastTrade.direction}
                </span>
              </>
            ) : (
              <span className="font-mono text-xs text-[#8EA699] mt-1 block">
                Sem registos ({accountBadgeLabel})
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-start">
          <div>
            <span className="block text-[11px] text-[#8EA699]">Motor</span>
            <span className="font-display text-sm font-extrabold text-[#00FF91] mt-0.5 block">
              {engineDisplayName}
            </span>
          </div>

          <div>
            <span className="block text-[11px] text-[#8EA699]">Expiração Escolhida</span>
            <span className="font-mono text-sm font-bold text-[#F2FBF6] mt-0.5 block">
              {chosenExpirationLabel}
            </span>
          </div>

          <div>
            <span className="block text-[11px] text-[#8EA699]">Timeframe de Análise</span>
            <span className="font-mono text-sm font-bold text-[#00FF91] mt-0.5 block">
              {activeTimeframeLabel}
            </span>
          </div>

          <div>
            <span className="block text-[11px] text-[#8EA699]">Ativo Selecionado Automaticamente</span>
            <span className="font-mono text-sm font-bold text-[#F2FBF6] mt-0.5 block truncate">
              {activeAssetName || 'A aguardar seleção'}
              {diagnostics?.autoSelectedModality && diagnostics.autoSelectedModality !== 'unknown'
                ? ` · ${diagnostics.autoSelectedModality.toUpperCase()}`
                : ''}
            </span>
          </div>

          <div className="sm:col-span-2">
            <span className="block text-[11px] text-[#8EA699]">Estratégias Internas Utilizadas</span>
            <span
              className="font-mono text-xs font-semibold text-[#00FF91] mt-0.5 block truncate"
              title={internalModulesText}
            >
              {internalModulesText}
            </span>
          </div>

          <div>
            <span className="block text-[11px] text-[#8EA699]">Direção</span>
            <span
              className={`inline-flex items-center gap-1 font-mono text-sm font-bold mt-0.5 ${
                displayDirection === 'CALL'
                  ? 'text-[#00FF91]'
                  : displayDirection === 'PUT'
                    ? 'text-[#FF4655]'
                    : 'text-[#8EA699]'
              }`}
            >
              {displayDirection === 'CALL' && <TrendingUp className="w-4 h-4" />}
              {displayDirection === 'PUT' && <TrendingDown className="w-4 h-4" />}
              {displayDirection === 'HOLD' && <Crosshair className="w-3.5 h-3.5" />}
              <span>{displayDirection}</span>
            </span>
          </div>

          <div>
            <span className="block text-[11px] text-[#8EA699]">Estado da Operação</span>
            <span
              className="font-mono text-xs font-semibold text-[#EAF7F0] mt-0.5 block truncate"
              title={executionStatusText}
            >
              {executionStatusText}
            </span>
          </div>
        </div>

        {/* Clean Goal Progress Bar */}
        <div className="pt-1 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#8EA699] tabular-nums">
            <span>
              Progresso da Meta · {completedTradesCount} ops concluídas · {opportunitiesAnalyzedCount} oportunidades analisadas
            </span>
            <span>{goalProgressPct.toFixed(0)}%</span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-[#06110b] overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-[#00C872] to-[#00FF91] transition-all duration-300"
              style={{ width: `${goalProgressPct}%` }}
            />
          </div>
        </div>
      </section>

      {/* Bottom Row: OPERAÇÃO ATUAL (5 cols) | ÚLTIMAS OPERAÇÕES & LIGAÇÃO (7 cols) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* OPERAÇÕES EM ANDAMENTO */}
        <section
          aria-label="Operações em andamento"
          className="xl:col-span-5 guany-auto-panel rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="font-display text-sm font-bold tracking-wider uppercase text-[#00FF91]">
                Operações em Andamento ({activeTrades.length})
              </h2>
            </div>
            {onSyncNow && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={onSyncNow}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[#00FF91]/30 bg-[#05140c] hover:border-[#00FF91]/60 text-[11px] font-mono text-[#00FF91] disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${actionBusy ? 'animate-spin' : ''}`} />
                <span>Sincronizar</span>
              </button>
            )}
          </div>

          {activeTrades.length === 0 ? (
            <div className="flex items-center gap-4 py-3">
              <div className="w-11 h-11 rounded-full border border-[#00FF91]/30 bg-[#05140c] flex items-center justify-center shrink-0">
                <Clock className="w-5 h-5 text-[#00FF91]" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <p className="font-display text-base font-semibold text-[#F2FBF6]">
                  Nenhuma operação em andamento
                </p>
                <p className="text-xs text-[#8EA699] mt-0.5">
                  {isRunning
                    ? 'A varrer automaticamente os mercados compatíveis da corretora.'
                    : 'Inicie o robô para iniciar a varredura e seleção automática.'}
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-3 max-h-[340px] overflow-y-auto pr-1">
              {activeTrades.map((trade) => {
                const remSec = getRemainingSeconds(
                  trade.openedAt,
                  trade.durationMinutes,
                  syncedNowMs,
                  trade.expectedExpiresAt,
                );
                const remFormatted = formatRemainingTime(
                  trade.openedAt,
                  trade.durationMinutes,
                  syncedNowMs,
                  trade.expectedExpiresAt,
                );
                const isResultPending =
                  trade.executionState === 'RESULTADO_PENDENTE' ||
                  (trade.status === 'OPEN' && remSec === 0);
                const stateLabel =
                  isResultPending && trade.executionState !== 'RESULTADO_PENDENTE'
                    ? 'RESULTADO PENDENTE'
                    : getExecutionStateLabel(trade.executionState, trade.status);

                return (
                  <div
                    key={trade.id}
                    className="rounded-xl border border-[#00FF91]/20 bg-[#06110b]/90 p-3 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-[#00FF91]/12 pb-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono text-sm font-extrabold text-[#F2FBF6] truncate">
                          {trade.asset}
                        </span>
                        <span
                          className={`font-mono text-xs font-bold ${
                            trade.direction === 'CALL' ? 'text-[#00FF91]' : 'text-[#FF4655]'
                          }`}
                        >
                          {trade.direction}
                        </span>
                      </div>
                      <span
                        className={`font-mono text-xs font-bold tabular-nums shrink-0 ${
                          isResultPending ? 'text-[#F5C451]' : 'text-[#00FF91]'
                        }`}
                      >
                        {isResultPending
                          ? 'A aguardar resultado oficial...'
                          : `Tempo restante: ${remFormatted}`}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                      <div>
                        <span className="block text-[10px] text-[#8EA699]">ID Corretora</span>
                        <span className="font-mono text-xs font-semibold text-[#EAF7F0] tabular-nums block truncate">
                          {trade.brokerOrderId
                            ? `#${trade.brokerOrderId}`
                            : trade.brokerPositionId
                              ? `#${trade.brokerPositionId}`
                              : 'A aguardar ID'}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[10px] text-[#8EA699]">Investimento</span>
                        <span className="font-mono text-xs font-bold text-[#F2FBF6] tabular-nums block">
                          {trade.amount.toFixed(2)} {currency}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[10px] text-[#8EA699]">Expiração</span>
                        <span className="font-mono text-xs text-[#EAF7F0] tabular-nums block">
                          {formatExpirationLabel(trade.durationMinutes)} · {formatClockTime(trade.openedAt)}
                        </span>
                      </div>
                      <div className="col-span-2 sm:col-span-3 flex flex-wrap items-center justify-between gap-2">
                        <span
                          className={`font-mono text-[11px] font-bold ${
                            isResultPending || trade.status !== 'OPEN'
                              ? 'text-[#F5C451]'
                              : 'text-[#00FF91]'
                          }`}
                        >
                          Estado: {stateLabel}
                        </span>
                        {trade.entryPrice > 0 && (
                          <span className="font-mono text-[10px] text-[#8EA699] tabular-nums">
                            Abertura: {trade.entryPrice}
                          </span>
                        )}
                      </div>
                    </div>

                    {trade.reconciliationNote && (
                      <p className="text-[11px] font-mono text-[#CFE4D8]/85 bg-[#040c08] border border-[#00FF91]/12 rounded px-2 py-1">
                        {trade.reconciliationNote}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Compact Connection & Sync Footer */}
          <div className="pt-3 border-t border-[#00FF91]/12 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2 text-[#8EA699]">
              <ShieldCheck className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
              <span>{brokerLabel}:</span>
              <span className={`font-semibold ${brokerConnSummary.tone}`}>
                {brokerConnSummary.label}
              </span>
              <span aria-hidden="true">·</span>
              <span>Sincronia:</span>
              <span className={`font-semibold ${syncStatusLabel.tone}`}>
                {syncStatusLabel.label}
              </span>
              <span aria-hidden="true">·</span>
              <span>Servidor:</span>
              <span className={`font-semibold ${serverConnSummary.tone}`}>
                {serverConnSummary.label}
              </span>
            </div>
            <span className="font-mono text-[11px] text-[#7B9487]">v{appVersion}</span>
          </div>
        </section>

        {/* ÚLTIMAS OPERAÇÕES */}
        <section
          aria-label="Últimas operações"
          className="xl:col-span-7 guany-auto-panel rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
              <h2 className="font-display text-sm font-bold tracking-wider uppercase text-[#00FF91]">
                Últimas Operações
              </h2>
            </div>
            <div className="flex items-center gap-3">
              {onOpenHistoryModal && (
                <button
                  type="button"
                  onClick={onOpenHistoryModal}
                  className="text-xs font-mono text-[#00FF91] hover:underline"
                >
                  Histórico completo
                </button>
              )}
            </div>
          </div>

          {latestFiveTrades.length === 0 ? (
            <div className="py-6 text-center text-xs sm:text-sm text-[#8EA699]">
              Nenhuma operação registada nesta conta ainda.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs sm:text-sm">
                <thead className="border-b border-[#00FF91]/15 text-[11px] text-[#8EA699]">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Ativo / ID</th>
                    <th className="py-2 px-3 font-medium">Direção</th>
                    <th className="py-2 px-3 font-medium">Estado / Resultado</th>
                    <th className="py-2 px-3 font-medium text-right">Pagamento</th>
                    <th className="py-2 px-3 font-medium text-right">Líquido ({currency})</th>
                    <th className="py-2 pl-3 font-medium text-right">Encerramento</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#00FF91]/10">
                  {latestFiveTrades.map((trade) => {
                    const outcome = getTradeOutcomeDisplay(trade);
                    const isSettled =
                      trade.status === 'WIN' || trade.status === 'LOSS' || trade.status === 'EQUAL';
                    const displayPayout =
                      trade.payoutAmount !== null && trade.payoutAmount !== undefined
                        ? trade.payoutAmount
                        : isSettled
                          ? Math.max(0, trade.amount + trade.profit)
                          : null;

                    return (
                      <tr key={trade.id} className="hover:bg-[#0c1d14]/60 transition-colors">
                        <td className="py-2.5 pr-3 font-mono font-semibold text-[#F2FBF6] whitespace-nowrap">
                          <span>{trade.asset}</span>
                          <span className="block text-[10px] font-normal text-[#8EA699]">
                            {trade.brokerOrderId
                              ? `#${trade.brokerOrderId}`
                              : trade.brokerPositionId
                                ? `pos #${trade.brokerPositionId}`
                                : 'Sem ID'}
                            {trade.modality && trade.modality !== 'unknown'
                              ? ` · ${trade.modality.toUpperCase()}`
                              : ''}
                          </span>
                        </td>
                        <td
                          className={`py-2.5 px-3 font-mono font-bold whitespace-nowrap ${
                            trade.direction === 'CALL' ? 'text-[#00FF91]' : 'text-[#FF4655]'
                          }`}
                        >
                          {trade.direction}
                          <span className="block text-[10px] font-normal text-[#8EA699]">
                            {trade.amount.toFixed(2)} {currency}
                          </span>
                        </td>
                        <td
                          className="py-2.5 px-3 whitespace-nowrap"
                          title={
                            [
                              trade.reconciliationNote,
                              trade.rejectionCategory
                                ? getRejectionCategoryLabel(trade.rejectionCategory)
                                : null,
                              trade.rejectionReason,
                            ]
                              .filter(Boolean)
                              .join(' — ') || undefined
                          }
                        >
                          <span className={`inline-flex items-center gap-1.5 font-mono text-xs font-semibold ${outcome.toneClass}`}>
                            {trade.status === 'WIN' ? (
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            ) : trade.status === 'LOSS' ? (
                              <XCircle className="w-3.5 h-3.5 shrink-0" />
                            ) : trade.status === 'REJECTED' ||
                              trade.status === 'UNKNOWN' ||
                              trade.status === 'PENDING' ||
                              trade.executionState === 'RESULTADO_PENDENTE' ? (
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            ) : (
                              <Clock className="w-3.5 h-3.5 shrink-0" />
                            )}
                            <span>{outcome.label}</span>
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-[#CFE4D8] whitespace-nowrap">
                          {isSettled && displayPayout !== null ? displayPayout.toFixed(2) : '—'}
                        </td>
                        <td
                          className={`py-2.5 px-3 font-mono tabular-nums text-right font-semibold whitespace-nowrap ${
                            !isSettled
                              ? 'text-[#8EA699]'
                              : trade.profit > 0
                                ? 'text-[#00FF91]'
                                : trade.profit < 0
                                  ? 'text-[#FF4655]'
                                  : 'text-[#9BB3A6]'
                          }`}
                        >
                          {isSettled
                            ? `${trade.profit > 0 ? '+' : ''}${trade.profit.toFixed(2)}`
                            : '—'}
                        </td>
                        <td className="py-2.5 pl-3 font-mono tabular-nums text-right text-[#CFE4D8] whitespace-nowrap">
                          {formatClockTime(trade.closedAt ?? trade.openedAt)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
