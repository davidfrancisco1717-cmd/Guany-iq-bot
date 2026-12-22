import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, RefreshCw, ShieldAlert, WifiOff } from 'lucide-react';
import { normalizeMarketType } from '../../shared/market.ts';
import type {
  AccountMode,
  BotConfig,
  CentralExecutionState,
  MarketType,
  SessionSnapshot,
} from '../../shared/types.ts';
import { ApiControlError, apiClient } from '../api/client.ts';
import { formatExpirationLabel } from '../utils/timeframeLabels.ts';
import { EntryConfirmationModal } from './EntryConfirmationModal.tsx';
import { GuanyAiAdminModal } from './GuanyAiAdminModal.tsx';
import { HistoryModal } from './HistoryModal.tsx';
import { TopHeader } from './layout/TopHeader.tsx';
import { RealAccountModal } from './RealAccountModal.tsx';
import { SettingsModal } from './SettingsModal.tsx';
import { PanelErrorBoundary } from './ui/PanelErrorBoundary.tsx';
import { MainDashboardSection } from './views/MainDashboardSection.tsx';

interface DashboardViewProps {
  snapshot: SessionSnapshot;
  wsDisconnected?: boolean;
  onSnapshotChange: (next: SessionSnapshot) => void;
  onLoggedOut: () => void;
}

type ConfirmActionState =
  | {
      type: 'emergency_stop' | 'logout' | 'switch_real';
      title: string;
      message: string;
      confirmLabel: string;
      tone: 'danger' | 'warning';
      balanceId?: number;
    }
  | {
      type: 'change_expiration';
      durationMinutes: number;
      title: string;
      message: string;
      confirmLabel: string;
      tone: 'warning';
    }
  | null;

export function DashboardView({
  snapshot,
  wsDisconnected = false,
  onSnapshotChange,
  onLoggedOut,
}: DashboardViewProps) {
  const [actionBusy, setActionBusy] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const controlLockRef = useRef(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; text: string } | null>(null);
  const [realModalOpen, setRealModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<ConfirmActionState>(null);

  const selectedMarket: MarketType =
    snapshot.selectedMarket ??
    normalizeMarketType(snapshot.config.selectedMarket ?? snapshot.config.tradingMode, 'BINARY');
  const executionSnapshot = snapshot.executionStateSnapshot;
  const operationalState: CentralExecutionState =
    executionSnapshot?.operationalState ??
    (snapshot.botStatus === 'RUNNING' || snapshot.forexBotStatus === 'RUNNING'
      ? 'RUNNING'
      : snapshot.botStatus === 'PAUSED' || snapshot.forexBotStatus === 'PAUSED'
        ? 'PAUSED'
        : 'STOPPED');
  const activeBotStatus =
    selectedMarket === 'FOREX' ? snapshot.forexBotStatus : snapshot.botStatus;

  const isBotStopped =
    operationalState === 'STOPPED' || operationalState === 'ERROR';

  const prevOpStateRef = useRef<CentralExecutionState>(operationalState);
  useEffect(() => {
    const prev = prevOpStateRef.current;
    prevOpStateRef.current = operationalState;
    if (
      prev !== operationalState &&
      (operationalState === 'STOPPED' ||
        operationalState === 'PAUSED' ||
        operationalState === 'ERROR' ||
        operationalState === 'STOPPING')
    ) {
      setFeedback((curr) => {
        if (!curr || curr.type !== 'success') return curr;
        if (
          curr.text.includes('iniciado') ||
          curr.text.includes('RUNNING') ||
          curr.text.includes('sincronizado')
        ) {
          return null;
        }
        return curr;
      });
    }
  }, [operationalState]);

  const realBalance = snapshot.balances.find((b) => b.mode === 'REAL');
  const currency = snapshot.activeBalance?.currency || 'USD';

  const historyModalTrades = useMemo(
    () =>
      (snapshot.trades ?? []).filter(
        (t) =>
          t.accountMode === snapshot.accountMode &&
          (t.status === 'WIN' ||
            t.status === 'LOSS' ||
            t.status === 'EQUAL' ||
            t.status === 'REJECTED'),
      ),
    [snapshot.trades, snapshot.accountMode],
  );

  const historyModalForexPositions = useMemo(
    () =>
      (snapshot.forexPositions ?? []).filter(
        (p) => p.accountMode === snapshot.accountMode && p.status !== 'OPEN',
      ),
    [snapshot.forexPositions, snapshot.accountMode],
  );

  const notifyError = (err: unknown) => {
    if (err instanceof ApiControlError && err.snapshot) {
      onSnapshotChange(err.snapshot);
    }
    setFeedback({
      type: 'error',
      text: err instanceof Error ? err.message : 'Ocorreu um erro inesperado.',
    });
  };

  const handleSelectMarket = async (market: MarketType) => {
    if (controlLockRef.current) return;
    controlLockRef.current = true;
    setFeedback(null);
    setActionBusy(true);
    try {
      const next = await apiClient.selectMarket(market);
      onSnapshotChange(next);
      setFeedback({
        type: 'success',
        text:
          next.controlNotice?.message ||
          (market === 'FOREX'
            ? 'Mercado definido para FOREX (SMC & Wyckoff).'
            : 'Mercado definido para BINARY (A Lógica do Preço).'),
      });
    } catch (err) {
      notifyError(err);
    } finally {
      controlLockRef.current = false;
      setActionBusy(false);
    }
  };

  const executeBotControl = async (
    action: 'start' | 'pause' | 'stop' | 'emergency_stop',
    market?: MarketType,
  ) => {
    if (controlLockRef.current) return;
    controlLockRef.current = true;
    setFeedback(null);
    setActionBusy(true);
    try {
      const targetMarket = market ?? selectedMarket;
      const next = await apiClient.controlBot(action, targetMarket);
      onSnapshotChange(next);
      if (action === 'emergency_stop') {
        setFeedback({
          type: 'error',
          text:
            next.controlNotice?.message ||
            'Paragem de emergência ativada. Execução bloqueada até reativação manual.',
        });
      } else if (next.controlNotice?.message) {
        setFeedback({
          type: next.controlNotice.outcome === 'ERROR' ? 'error' : 'success',
          text: next.controlNotice.message,
        });
      }
    } catch (err) {
      notifyError(err);
    } finally {
      controlLockRef.current = false;
      setActionBusy(false);
    }
  };

  const handleBotControl = (
    action: 'start' | 'pause' | 'stop' | 'emergency_stop',
    market?: MarketType,
  ) => {
    if (action === 'emergency_stop') {
      setConfirmAction({
        type: 'emergency_stop',
        title: 'Confirmar Paragem de Emergência',
        message:
          'Esta ação interrompe imediatamente o motor selecionado e impede novas ordens até reativação manual. Confirma?',
        confirmLabel: 'Ativar Paragem de Emergência',
        tone: 'danger',
      });
      return;
    }
    void executeBotControl(action, market);
  };

  const handleStartAutonomous = async ({
    tradingMode,
    stakeAmount,
    dailyProfitTarget,
  }: {
    tradingMode: MarketType;
    stakeAmount: number;
    dailyProfitTarget: number;
  }) => {
    if (controlLockRef.current) return;
    controlLockRef.current = true;
    setFeedback(null);
    setActionBusy(true);
    try {
      const targetMarket = normalizeMarketType(tradingMode, selectedMarket);
      if (targetMarket === 'FOREX') {
        const fx = snapshot.config.forexConfig;
        if (
          isBotStopped &&
          fx &&
          (Math.abs(
            stakeAmount -
              (fx.volumeMode === 'FIXED' ? fx.fixedVolumeAmount : fx.riskPercentPerTrade),
          ) > 0.0001 ||
            Math.abs(dailyProfitTarget - fx.dailyProfitTarget) > 0.0001)
        ) {
          const updated = await apiClient.updateConfig({
            selectedMarket: targetMarket,
            tradingMode: targetMarket,
            preferredStrategy: 'AUTO',
            forexConfig: {
              ...fx,
              ...(fx.volumeMode === 'FIXED'
                ? { fixedVolumeAmount: Math.max(1, stakeAmount) }
                : { riskPercentPerTrade: Math.max(0.25, Math.min(10, stakeAmount)) }),
              dailyProfitTarget: Math.max(1, dailyProfitTarget),
            },
          });
          onSnapshotChange(updated);
        }
      } else {
        if (
          isBotStopped &&
          (Math.abs(stakeAmount - snapshot.config.stakeAmount) > 0.0001 ||
            Math.abs(dailyProfitTarget - snapshot.config.dailyProfitTarget) > 0.0001)
        ) {
          const updated = await apiClient.updateConfig({
            selectedMarket: targetMarket,
            tradingMode: targetMarket,
            stakeAmount,
            dailyProfitTarget,
          });
          onSnapshotChange(updated);
        }
      }

      const next = await apiClient.controlBot('start', targetMarket);
      onSnapshotChange(next);
      setFeedback({
        type: 'success',
        text:
          next.controlNotice?.message ||
          (targetMarket === 'FOREX'
            ? `Motor Forex CFD (SMC & Wyckoff) iniciado · Meta ${dailyProfitTarget.toFixed(2)} ${currency}.`
            : `Motor Opções Binárias (A Lógica do Preço) iniciado · Entrada ${stakeAmount.toFixed(2)} ${currency} · Meta ${dailyProfitTarget.toFixed(2)} ${currency}.`),
      });
    } catch (err) {
      notifyError(err);
    } finally {
      controlLockRef.current = false;
      setActionBusy(false);
    }
  };

  const handleCloseForexPosition = async (positionId: string) => {
    setFeedback(null);
    setActionBusy(true);
    try {
      const next = await apiClient.closeForexPosition(positionId);
      onSnapshotChange(next);
      setFeedback({
        type: 'success',
        text: 'Posição Forex CFD encerrada junto da corretora.',
      });
    } catch (err) {
      notifyError(err);
    } finally {
      setActionBusy(false);
    }
  };

  const handleSwitchMode = async (mode: AccountMode, balanceId?: number) => {
    setFeedback(null);
    if (!isBotStopped) {
      setFeedback({
        type: 'error',
        text: 'Pare o robô antes de alternar o tipo de conta.',
      });
      return;
    }
    if (mode === 'REAL' && (!snapshot.realAccountConfirmed || !snapshot.demoValidated)) {
      setRealModalOpen(true);
      return;
    }
    if (mode === 'REAL' && snapshot.accountMode !== 'REAL') {
      setConfirmAction({
        type: 'switch_real',
        title: 'Alternar para Conta REAL',
        message:
          'A conta REAL executa operações com dinheiro verdadeiro na corretora. Confirma a mudança para Conta REAL?',
        confirmLabel: 'Mudar para Conta REAL',
        tone: 'warning',
        balanceId,
      });
      return;
    }
    await executeSwitchMode(mode, balanceId);
  };

  const executeSwitchMode = async (mode: AccountMode, balanceId?: number) => {
    setActionBusy(true);
    try {
      const next = await apiClient.switchAccount(mode, undefined, balanceId);
      onSnapshotChange(next);
      const label =
        mode === 'REAL'
          ? 'REAL'
          : mode === 'TOURNAMENT'
            ? next.activeBalance?.tournamentName || 'TORNEIO'
            : 'DEMO';
      setFeedback({ type: 'success', text: `Conta alterada para ${label}.` });
    } catch (err) {
      notifyError(err);
    } finally {
      setActionBusy(false);
    }
  };

  const handlePatchConfig = async (
    patch: Partial<BotConfig>,
    successMessage?: string,
    rethrow = false,
  ) => {
    setFeedback(null);
    if (!isBotStopped) {
      const errMsg = 'Pare o robô antes de alterar as configurações.';
      setFeedback({ type: 'error', text: errMsg });
      if (rethrow) throw new Error(errMsg);
      return;
    }
    setActionBusy(true);
    try {
      const next = await apiClient.updateConfig({
        ...patch,
        preferredStrategy: 'AUTO',
      });
      onSnapshotChange(next);
      if (successMessage) {
        setFeedback({ type: 'success', text: successMessage });
      }
    } catch (err) {
      notifyError(err);
      if (rethrow) throw err;
    } finally {
      setActionBusy(false);
    }
  };

  const handleRequestExpirationChange = (durationMinutes: number) => {
    if (durationMinutes === snapshot.config.durationMinutes) return;
    if (!isBotStopped) {
      setFeedback({
        type: 'error',
        text: 'Pare o robô antes de alterar o tempo de expiração.',
      });
      return;
    }
    const label = formatExpirationLabel(durationMinutes);
    setConfirmAction({
      type: 'change_expiration',
      durationMinutes,
      title: 'Confirmar Alteração da Expiração Fixa',
      message: `Pretende definir a expiração fixa da sessão para ${label}? Todas as operações serão executadas exclusivamente com ${label} e o robô nunca mudará este valor automaticamente.`,
      confirmLabel: `Definir ${label}`,
      tone: 'warning',
    });
  };

  const handleSyncNow = async () => {
    setFeedback(null);
    setActionBusy(true);
    try {
      const res = await apiClient.syncReconciliation();
      onSnapshotChange(res.snapshot);
      setFeedback({
        type: res.syncStatus.state === 'DIVERGENCE_ALERT' ? 'error' : 'success',
        text:
          res.syncStatus.state === 'DIVERGENCE_ALERT'
            ? 'Sincronização executada, mas há divergência pendente com a corretora.'
            : 'Estado, posições e saldo sincronizados com a corretora.',
      });
    } catch (err) {
      notifyError(err);
    } finally {
      setActionBusy(false);
    }
  };

  const handleDismissSyncAlert = async (alertId: string) => {
    try {
      const next = await apiClient.dismissSyncAlert(alertId);
      onSnapshotChange(next);
    } catch (err) {
      notifyError(err);
    }
  };

  const handleConfirmEntry = async (opportunityId: string) => {
    setConfirmBusy(true);
    setFeedback(null);
    try {
      const next = await apiClient.confirmOpportunity(opportunityId);
      onSnapshotChange(next);
    } catch (err) {
      notifyError(err);
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleRejectEntry = async (opportunityId: string) => {
    setConfirmBusy(true);
    setFeedback(null);
    try {
      const next = await apiClient.rejectOpportunity(opportunityId);
      onSnapshotChange(next);
    } catch (err) {
      notifyError(err);
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleConfirmModalAction = async () => {
    if (!confirmAction) return;
    const current = confirmAction;
    setConfirmAction(null);
    if (current.type === 'emergency_stop') {
      await executeBotControl('emergency_stop');
    } else if (current.type === 'switch_real') {
      await executeSwitchMode('REAL', current.balanceId);
    } else if (current.type === 'change_expiration') {
      const label = formatExpirationLabel(current.durationMinutes);
      await handlePatchConfig(
        { durationMinutes: current.durationMinutes },
        `Expiração fixa definida para ${label}. O robô usará exclusivamente este tempo.`,
      );
    } else if (current.type === 'logout') {
      try {
        await apiClient.logout();
      } catch {
        // Ignore session expired or invalid errors during logout
      }
      onLoggedOut();
    }
  };

  const requestLogout = () => {
    setConfirmAction({
      type: 'logout',
      title: 'Terminar Sessão na Corretora',
      message:
        snapshot.botStatus === 'RUNNING' || snapshot.forexBotStatus === 'RUNNING'
          ? 'Um motor encontra-se ativo. Terminar sessão irá desligar este terminal.'
          : 'Tem a certeza que pretende encerrar a sessão e regressar ao ecrã de autenticação?',
      confirmLabel: 'Terminar Sessão',
      tone: 'warning',
    });
  };

  const unresolvedSyncAlerts = (snapshot.syncStatus?.activeAlerts ?? []).filter(
    (a) =>
      !a.resolved &&
      (a.code === 'DIVERGENCE_DETECTED' || a.code === 'BALANCE_MISMATCH'),
  );

  const handleOpenSettings = useCallback(() => setSettingsModalOpen(true), []);
  const handleOpenHistory = useCallback(() => setHistoryModalOpen(true), []);
  const handleOpenAiAdmin = useCallback(() => setAiModalOpen(true), []);

  const handleStartAutonomousProp = useCallback(
    (params: {
      tradingMode: MarketType;
      stakeAmount: number;
      dailyProfitTarget: number;
    }) => {
      void handleStartAutonomous(params);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isBotStopped, selectedMarket, snapshot.config, currency],
  );

  return (
    <div className="min-h-screen bg-[var(--theme-bg-canvas)] text-[var(--theme-text-primary)] flex flex-col">
      <PanelErrorBoundary label="Barra Superior">
        <TopHeader
          broker={snapshot.broker}
          userEmail={snapshot.userEmail}
          appVersion={snapshot.appVersion || '2.0.0'}
          connectionStatus={snapshot.connectionStatus}
          wsDisconnected={wsDisconnected}
          syncStatus={snapshot.syncStatus}
          botStatus={activeBotStatus}
          operationalState={operationalState}
          selectedMarket={selectedMarket}
          emergencyActive={executionSnapshot?.emergencyActive}
          accountMode={snapshot.accountMode}
          activeBalance={snapshot.activeBalance}
          events={snapshot.events}
          onOpenSettings={handleOpenSettings}
          onOpenAccountSwitch={handleOpenSettings}
          onOpenHistory={handleOpenHistory}
          onOpenAiAdmin={handleOpenAiAdmin}
          onLogout={requestLogout}
        />
      </PanelErrorBoundary>

      <main className="flex-1 w-full max-w-[1400px] mx-auto px-3 sm:px-5 pt-3.5 pb-6 space-y-3.5 min-w-0">
        {/* WebSocket Syncing Banner (never assumes bot stopped) */}
        {wsDisconnected && (
          <div
            role="status"
            className="px-3.5 py-2.5 rounded-lg border border-[#F5C451]/60 bg-[#1a1506] text-xs flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2.5 text-[#F5C451]">
              <RefreshCw className="w-4 h-4 shrink-0 animate-spin" />
              <div>
                <span className="font-mono font-bold uppercase tracking-wide mr-2">
                  A SINCRONIZAR
                </span>
                <span className="text-[var(--theme-text-primary)]/90">
                  A reconectar ao servidor. O estado real e o mercado selecionado serão reconstruídos automaticamente sem parar o robô.
                </span>
              </div>
            </div>
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handleSyncNow()}
              className="min-h-[32px] px-3 py-1 rounded border border-[#F5C451]/50 bg-[#2b2209] hover:bg-[#3a2e0c] text-[#F5C451] font-mono text-[11px] font-semibold flex items-center gap-1.5 shrink-0 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${actionBusy ? 'animate-spin' : ''}`} />
              <span>Ressincronizar</span>
            </button>
          </div>
        )}

        {/* Broker Connection Interrupted Banner */}
        {!wsDisconnected &&
          (snapshot.connectionStatus === 'DISCONNECTED' ||
            snapshot.connectionStatus === 'RECONNECTING' ||
            snapshot.connectionStatus === 'ERROR') && (
          <div
            role="alert"
            className="px-3.5 py-2.5 rounded-lg border border-[#FF4655]/55 bg-[#1b080b] text-xs flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2.5 text-[#FF4655]">
              <WifiOff className="w-4 h-4 shrink-0" />
              <div>
                <span className="font-mono font-bold uppercase tracking-wide mr-2">
                  {snapshot.connectionStatus === 'RECONNECTING'
                    ? 'RECONETANDO'
                    : snapshot.connectionStatus === 'ERROR'
                      ? 'ERRO DE SINCRONIZAÇÃO'
                      : 'DESCONETADO'}
                </span>
                <span className="text-[var(--theme-text-primary)]/90">
                  A reconectar à corretora. Nenhuma nova operação será aberta e os estados reais serão sincronizados automaticamente.
                </span>
              </div>
            </div>
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handleSyncNow()}
              className="min-h-[32px] px-3 py-1 rounded border border-[#FF4655]/50 bg-[#2b0b10] hover:bg-[#3a1017] text-[var(--theme-text-primary)] font-mono text-[11px] font-semibold flex items-center gap-1.5 shrink-0 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${actionBusy ? 'animate-spin' : ''}`} />
              <span>Sincronizar</span>
            </button>
          </div>
        )}

        {/* Divergence Alert Banner */}
        {(snapshot.syncStatus?.state === 'DIVERGENCE_ALERT' ||
          unresolvedSyncAlerts.length > 0) && (
          <div
            role="alert"
            className="px-3.5 py-2.5 rounded-lg border border-[#F5C451]/60 bg-[#1a1506] text-xs flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="w-4 h-4 text-[#F5C451] shrink-0" />
              <div>
                <span className="font-mono font-bold uppercase text-[#F5C451] mr-2">
                  ERRO DE SINCRONIZAÇÃO
                </span>
                <span className="text-[var(--theme-text-primary)]">
                  {unresolvedSyncAlerts[0]?.message ||
                    'Detetada divergência entre o painel e os registos da corretora.'}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleSyncNow()}
                className="min-h-[30px] px-2.5 py-1 rounded border border-[#F5C451]/50 bg-[#2b2209] hover:bg-[#3a2e0c] text-[#F5C451] font-mono text-[11px] font-semibold"
              >
                Sincronizar agora
              </button>
              <button
                type="button"
                onClick={() => setHistoryModalOpen(true)}
                className="text-[11px] text-[var(--theme-text-primary)] underline px-1.5"
              >
                Ver Histórico
              </button>
              {unresolvedSyncAlerts[0] && (
                <button
                  type="button"
                  onClick={() => void handleDismissSyncAlert(unresolvedSyncAlerts[0].id)}
                  className="text-[11px] text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)] underline px-1.5"
                >
                  Dispensar
                </button>
              )}
            </div>
          </div>
        )}

        {/* Limited Broker Sync Capability Banner */}
        {snapshot.connectionStatus === 'CONNECTED' &&
          snapshot.brokerCapabilities &&
          (!snapshot.brokerCapabilities.supportsOpenPositionQuery ||
            !snapshot.brokerCapabilities.supportsClosedHistoryQuery) && (
            <div
              role="note"
              className="px-3.5 py-2.5 rounded-lg border border-[#F5C451]/45 bg-[#1a1506] text-xs flex items-start gap-2.5"
            >
              <AlertTriangle className="w-4 h-4 text-[#F5C451] shrink-0 mt-0.5" />
              <div className="min-w-0">
                <span className="font-mono font-bold uppercase text-[#F5C451] mr-2">
                  Sincronização Limitada
                </span>
                <span className="text-[var(--theme-text-primary)]/90">
                  {snapshot.brokerCapabilities.syncNote}
                </span>
              </div>
            </div>
          )}

        {/* Invalid Financial State Guard Banner */}
        {(snapshot.riskStats?.financialDataInvalid || snapshot.riskStats?.criticalIntegrityError) && (
          <div
            role="alert"
            className="px-3.5 py-2.5 rounded-lg border border-[#FF4655]/60 bg-[#1b080b] text-xs flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2.5">
              <ShieldAlert className="w-4 h-4 text-[#FF4655] shrink-0" />
              <div>
                <span className="font-mono font-bold uppercase text-[#FF4655] mr-2">
                  ESTADO FINANCEIRO INDISPONÍVEL
                </span>
                <span className="text-[var(--theme-text-primary)]">
                  {snapshot.riskStats.financialDataInvalidReason ||
                    snapshot.riskStats.criticalIntegrityError}
                </span>
              </div>
            </div>
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handleSyncNow()}
              className="min-h-[30px] px-2.5 py-1 rounded border border-[#FF4655]/50 bg-[#2b0b10] hover:bg-[#3a1017] text-[#FF8A94] font-mono text-[11px] font-semibold"
            >
              Reconciliar agora
            </button>
          </div>
        )}

        {feedback && (
          <div
            role="status"
            className={`px-3.5 py-2 rounded-lg border text-xs flex items-center justify-between gap-4 ${
              feedback.type === 'error'
                ? 'bg-[#1a080b] border-[#FF4655]/45 text-[#FF8A94]'
                : 'bg-[var(--theme-accent-soft)] border-[var(--theme-accent-border)] text-[var(--theme-accent-text)]'
            }`}
          >
            <span className="font-medium">{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="text-xs underline opacity-85 hover:opacity-100 shrink-0"
            >
              Fechar
            </button>
          </div>
        )}

        {/* Single Page: Painel Principal com recuperação visual isolada */}
        <PanelErrorBoundary label="Painel Operacional" onRecover={() => void handleSyncNow()}>
          <MainDashboardSection
            snapshot={snapshot}
            wsDisconnected={wsDisconnected}
            actionBusy={actionBusy}
            onSelectMarket={(market) => void handleSelectMarket(market)}
            onStartAutonomous={handleStartAutonomousProp}
            onControlBot={handleBotControl}
            onRequestExpirationChange={handleRequestExpirationChange}
            onUpdateConfig={(patch, msg) => void handlePatchConfig(patch, msg)}
            onSwitchAccount={(mode, balanceId) => void handleSwitchMode(mode, balanceId)}
            onCloseForexPosition={(positionId) => void handleCloseForexPosition(positionId)}
            onSyncNow={() => void handleSyncNow()}
            onOpenHistoryModal={handleOpenHistory}
            onOpenSettingsModal={handleOpenSettings}
          />
        </PanelErrorBoundary>
      </main>

      {/* Quick Operational Settings Modal (TopHeader Gear Button) */}
      <SettingsModal
        open={settingsModalOpen}
        broker={snapshot.broker}
        botStatus={activeBotStatus}
        selectedMarket={selectedMarket}
        isAllStopped={isBotStopped}
        accountMode={snapshot.accountMode}
        currency={currency}
        balances={snapshot.balances}
        config={snapshot.config}
        busy={actionBusy}
        onSaveConfig={async (patch) => {
          await handlePatchConfig(patch, 'Configurações atualizadas com sucesso.', true);
        }}
        onSwitchAccount={(mode) => void handleSwitchMode(mode)}
        onClose={() => setSettingsModalOpen(false)}
      />

      {/* Manual Entry Confirmation Modal */}
      <EntryConfirmationModal
        opportunity={snapshot.pendingOpportunity ?? null}
        currency={currency}
        busy={confirmBusy}
        onConfirm={handleConfirmEntry}
        onReject={handleRejectEntry}
      />

      {/* Full Account History Modal */}
      <HistoryModal
        open={historyModalOpen}
        tradingMode={selectedMarket}
        accountMode={snapshot.accountMode}
        totalTradesCount={snapshot.totalTradesCount}
        trades={historyModalTrades}
        forexPositions={historyModalForexPositions}
        currency={currency}
        onClose={() => setHistoryModalOpen(false)}
      />

      {/* Admin-only GUANY AI Continuous Learning Modal */}
      <GuanyAiAdminModal
        open={aiModalOpen}
        activeAsset={snapshot.config.activeChartAsset || snapshot.config.selectedAssets[0] || ''}
        timeframeSeconds={snapshot.config.timeframeSeconds}
        durationMinutes={snapshot.config.durationMinutes}
        currency={currency}
        onClose={() => setAiModalOpen(false)}
      />

      {/* Real Account Modal */}
      <RealAccountModal
        open={realModalOpen}
        demoValidated={snapshot.demoValidated}
        realBalance={realBalance}
        config={snapshot.config}
        onValidateDemo={async () => {
          const next = await apiClient.validateDemo();
          onSnapshotChange(next);
          setFeedback({ type: 'success', text: 'Validação na conta DEMO concluída.' });
        }}
        onConfirmReal={async (phrase) => {
          const next = await apiClient.switchAccount('REAL', phrase);
          onSnapshotChange(next);
          setFeedback({ type: 'success', text: 'Conta REAL ativada com sucesso.' });
        }}
        onClose={() => setRealModalOpen(false)}
      />

      {/* In-app Confirmation Modal */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-action-title"
            className="w-full max-w-md terminal-panel rounded-lg overflow-hidden shadow-2xl"
          >
            <div className="px-6 py-4 border-b border-[var(--theme-border-muted)] flex items-center gap-2.5">
              <ShieldAlert
                className={`w-5 h-5 ${
                  confirmAction.tone === 'danger' ? 'text-[#FF4655]' : 'text-[#F5C451]'
                }`}
              />
              <h3
                id="confirm-action-title"
                className="font-display text-base font-semibold text-[var(--theme-text-primary)]"
              >
                {confirmAction.title}
              </h3>
            </div>

            <div className="p-6 space-y-5">
              <p className="text-xs text-[var(--theme-text-primary)]/90 leading-relaxed">{confirmAction.message}</p>

              <div className="flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setConfirmAction(null)}
                  className="min-h-[42px] px-4 py-2 rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-xs font-medium text-[var(--theme-text-primary)] hover:border-[var(--theme-accent-border)]"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmModalAction()}
                  className={`min-h-[42px] px-5 py-2 rounded-lg text-xs font-bold transition-colors ${
                    confirmAction.tone === 'danger'
                      ? 'bg-[#FF4655] hover:bg-[#ff5c69] text-white'
                      : 'bg-[#F5C451] hover:bg-[#ffd06d] text-[#0A0A0A]'
                  }`}
                >
                  {confirmAction.confirmLabel}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
