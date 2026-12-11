import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type {
  AccountMode,
  BacktestReport,
  BotConfig,
  CommandCandleThresholds,
  ForexCfdConfig,
  KnowledgeConceptEntry,
  SessionSnapshot,
  StrategyId,
  TradingEngineMode,
} from '../../shared/types.ts';
import { apiClient } from '../api/client.ts';
import {
  loadVisualPrefs,
  saveVisualPrefs,
  TERMINAL_NAV_ITEMS,
  type TerminalSectionId,
  type TerminalVisualPrefs,
} from '../types/navigation.ts';
import { MobileBottomNav } from './layout/MobileBottomNav.tsx';
import { SidebarNav } from './layout/SidebarNav.tsx';
import { TopHeader } from './layout/TopHeader.tsx';
import { RealAccountModal } from './RealAccountModal.tsx';
import { DiagnosticsSection } from './views/DiagnosticsSection.tsx';
import { HistoryStatsSection } from './views/HistoryStatsSection.tsx';
import { IntelligentAnalysisSection } from './views/IntelligentAnalysisSection.tsx';
import { KnowledgeLearningSection } from './views/KnowledgeLearningSection.tsx';
import { LogicPatternsSection } from './views/LogicPatternsSection.tsx';
import { MainDashboardSection } from './views/MainDashboardSection.tsx';
import { MarketSection } from './views/MarketSection.tsx';
import { OperationsSection } from './views/OperationsSection.tsx';
import { RiskManagementSection } from './views/RiskManagementSection.tsx';
import { SettingsSection } from './views/SettingsSection.tsx';
import { SignalsSection } from './views/SignalsSection.tsx';

const DEFAULT_THRESHOLDS: CommandCandleThresholds = {
  lookbackCandles: 15,
  minBodyPercentCommand: 70,
  maxOpposingWickPercent: 18,
  minClosePositionCallPercent: 80,
  maxClosePositionPutPercent: 20,
  minBodyExpansionMultiplier: 1.35,
  maxAnomalyMultiplier: 3.2,
};

const DEFAULT_FOREX_CONFIG_UI: ForexCfdConfig = {
  activeForexAsset: 'EURUSD',
  selectedForexAssets: ['EURUSD', 'GBPUSD', 'USDJPY'],
  timeframeSeconds: 300,
  volumeMode: 'AUTO',
  fixedVolumeAmount: 10,
  riskPercentPerTrade: 1.5,
  leverage: 50,
  stopLossAtrMultiplier: 1.8,
  takeProfitRiskReward: 2.0,
  maxConcurrentPositions: 2,
  dailyLossLimit: 50,
  dailyProfitTarget: 100,
  maxDailyTrades: 15,
  minConfidence: 70,
  cooldownSeconds: 120,
};

const DEFAULT_BOT_CONFIG_UI: BotConfig = {
  tradingMode: 'BINARY',
  activeChartAsset: 'EURUSD',
  selectedAssets: ['EURUSD'],
  assetSelectionMode: 'MANUAL',
  preferredStrategy: 'AUTO',
  timeframeSeconds: 60,
  durationMinutes: 1,
  stakeAmount: 2,
  minConfidence: 75,
  minPayoutPercent: 75,
  allowDigitalFallback: true,
  dailyLossLimit: 50,
  dailyProfitTarget: 100,
  maxConsecutiveLosses: 3,
  maxDailyTrades: 20,
  maxConcurrentTrades: 2,
  cooldownSeconds: 60,
  maxExposureAmount: 10,
  commandCandleThresholds: DEFAULT_THRESHOLDS,
  forexConfig: DEFAULT_FOREX_CONFIG_UI,
};

function buildSafeConfig(cfg?: Partial<BotConfig> | null): BotConfig {
  return {
    ...DEFAULT_BOT_CONFIG_UI,
    ...(cfg ?? {}),
    tradingMode: cfg?.tradingMode ?? 'BINARY',
    assetSelectionMode: cfg?.assetSelectionMode ?? 'MANUAL',
    preferredStrategy: cfg?.preferredStrategy ?? 'AUTO',
    minPayoutPercent: cfg?.minPayoutPercent ?? 75,
    allowDigitalFallback: cfg?.allowDigitalFallback ?? true,
    maxConcurrentTrades: cfg?.maxConcurrentTrades ?? 2,
    cooldownSeconds: cfg?.cooldownSeconds ?? 60,
    maxExposureAmount: cfg?.maxExposureAmount ?? 10,
    commandCandleThresholds: {
      ...DEFAULT_THRESHOLDS,
      ...(cfg?.commandCandleThresholds ?? {}),
    },
    forexConfig: {
      ...DEFAULT_FOREX_CONFIG_UI,
      ...(cfg?.forexConfig ?? {}),
    },
  };
}

interface DashboardViewProps {
  snapshot: SessionSnapshot;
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
    }
  | null;

export function DashboardView({ snapshot, onSnapshotChange, onLoggedOut }: DashboardViewProps) {
  const [activeSection, setActiveSection] = useState<TerminalSectionId>('painel');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const controlLockRef = useRef(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; text: string } | null>(null);
  const [realModalOpen, setRealModalOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<ConfirmActionState>(null);
  const [knowledgeBase, setKnowledgeBase] = useState<KnowledgeConceptEntry[]>([]);
  const [visualPrefs, setVisualPrefs] = useState<TerminalVisualPrefs>(() => loadVisualPrefs());

  useEffect(() => {
    let active = true;
    apiClient
      .getKnowledgeBase()
      .then((concepts) => {
        if (active) setKnowledgeBase(concepts);
      })
      .catch(() => {
        // Non-fatal if knowledge base fails to preload
      });
    return () => {
      active = false;
    };
  }, []);

  const safeConfig = buildSafeConfig(snapshot?.config);
  const [draftConfig, setDraftConfig] = useState<BotConfig>(() => buildSafeConfig(snapshot?.config));

  useEffect(() => {
    setDraftConfig(buildSafeConfig(snapshot?.config));
  }, [snapshot?.config]);

  const activeNavMeta =
    TERMINAL_NAV_ITEMS.find((item) => item.id === activeSection) || TERMINAL_NAV_ITEMS[0];
  const realBalance = (snapshot?.balances ?? []).find((b) => b.mode === 'REAL');

  const notifyError = (err: unknown) => {
    setFeedback({
      type: 'error',
      text: err instanceof Error ? err.message : 'Ocorreu um erro inesperado.',
    });
  };

  const executeBotControl = async (
    action: 'start' | 'pause' | 'stop' | 'emergency_stop',
    engine?: TradingEngineMode,
  ) => {
    if (controlLockRef.current) return;
    controlLockRef.current = true;
    setFeedback(null);
    setActionBusy(true);
    try {
      const targetEngine = engine ?? safeConfig.tradingMode ?? 'BINARY';
      const next = await apiClient.controlBot(action, targetEngine);
      onSnapshotChange(next);
      if (action === 'emergency_stop') {
        setFeedback({
          type: 'error',
          text: 'Paragem de emergência ativada. Execução automática bloqueada.',
        });
      }
    } catch (err) {
      notifyError(err);
    } finally {
      controlLockRef.current = false;
      setActionBusy(false);
    }
  };

  const handleControl = (
    action: 'start' | 'pause' | 'stop' | 'emergency_stop',
    engine?: TradingEngineMode,
  ) => {
    if (action === 'emergency_stop') {
      setConfirmAction({
        type: 'emergency_stop',
        title: 'Confirmar Paragem de Emergência',
        message:
          'Esta ação interrompe imediatamente os motores automáticos (Binárias e Forex CFD) e bloqueia qualquer nova ordem até reativação manual.',
        confirmLabel: 'Ativar Paragem de Emergência',
        tone: 'danger',
      });
      return;
    }
    void executeBotControl(action, engine);
  };

  const executeSwitchMode = async (mode: AccountMode, balanceId?: number) => {
    setFeedback(null);
    setActionBusy(true);
    try {
      const next = await apiClient.switchAccount(mode, undefined, balanceId);
      onSnapshotChange(next);
      const label =
        mode === 'REAL'
          ? 'REAL'
          : mode === 'TOURNAMENT'
            ? `TORNEIO (${next.activeBalance?.tournamentName || next.activeBalance?.label || 'Ativo'})`
            : 'DEMO (PRACTICE)';
      setFeedback({
        type: 'success',
        text: `Conta alterada para ${label}.`,
      });
    } catch (err) {
      notifyError(err);
    } finally {
      setActionBusy(false);
    }
  };

  const handleSwitchMode = (mode: AccountMode, balanceId?: number) => {
    setFeedback(null);
    const sameMode = mode === snapshot.accountMode;
    const sameBalance =
      balanceId === undefined || balanceId === snapshot.activeBalance?.id;
    if (sameMode && sameBalance) return;
    if (mode === 'REAL' && (!snapshot.realAccountConfirmed || !snapshot.demoValidated)) {
      setRealModalOpen(true);
      return;
    }
    if (mode === 'REAL') {
      setConfirmAction({
        type: 'switch_real',
        title: 'Alternar para Conta REAL',
        message:
          'Atenção: ao ativar o modo REAL, as operações confirmadas utilizam capital financeiro verdadeiro. Confirma que pretende alternar para a conta REAL?',
        confirmLabel: 'Confirmar Conta REAL',
        tone: 'warning',
      });
      return;
    }
    void executeSwitchMode(mode, balanceId);
  };

  const handleRefreshBalances = async () => {
    setFeedback(null);
    setActionBusy(true);
    try {
      const next = await apiClient.getState();
      onSnapshotChange(next);
      const tCount = next.balances.filter((b) => b.mode === 'TOURNAMENT').length;
      setFeedback({
        type: 'success',
        text:
          tCount > 0
            ? `Saldos atualizados (${tCount} conta(s) de torneio detetada(s)).`
            : 'Saldos atualizados a partir da corretora.',
      });
    } catch (err) {
      notifyError(err);
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveConfig = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    setFeedback(null);
    setActionBusy(true);
    try {
      const next = await apiClient.updateConfig(draftConfig);
      onSnapshotChange(next);
      setFeedback({ type: 'success', text: 'Configurações guardadas e aplicadas ao motor do robô.' });
    } catch (err) {
      notifyError(err);
    } finally {
      setActionBusy(false);
    }
  };

  const handlePatchConfig = async (patch: Partial<BotConfig>, successMessage?: string) => {
    setFeedback(null);
    try {
      const next = await apiClient.updateConfig(patch);
      onSnapshotChange(next);
      if (successMessage) {
        setFeedback({ type: 'success', text: successMessage });
      }
    } catch (err) {
      notifyError(err);
    }
  };

  const handleToggleAsset = async (assetName: string) => {
    const exists = draftConfig.selectedAssets.includes(assetName);
    const nextSelected = exists
      ? draftConfig.selectedAssets.filter((a) => a !== assetName)
      : [...draftConfig.selectedAssets, assetName];

    if (nextSelected.length === 0) {
      setFeedback({ type: 'error', text: 'Selecione pelo menos um ativo financeiro.' });
      return;
    }

    const updated: BotConfig = {
      ...draftConfig,
      selectedAssets: nextSelected,
      activeChartAsset: nextSelected.includes(draftConfig.activeChartAsset)
        ? draftConfig.activeChartAsset
        : nextSelected[0],
    };
    setDraftConfig(updated);
    await handlePatchConfig({
      selectedAssets: updated.selectedAssets,
      activeChartAsset: updated.activeChartAsset,
    });
  };

  const handleChartAssetChange = async (assetName: string) => {
    const nextSelected = [
      assetName,
      ...draftConfig.selectedAssets.filter((a) => a !== assetName),
    ];
    await handlePatchConfig({
      selectedAssets: nextSelected,
      activeChartAsset: assetName,
    });
  };

  const handleAnalyzeAsset = async (assetName: string, engine?: TradingEngineMode) => {
    setFeedback(null);
    try {
      const next = await apiClient.analyzeAsset(assetName, engine);
      onSnapshotChange(next);
    } catch (err) {
      notifyError(err);
    }
  };

  const handleForexAssetChange = async (assetName: string) => {
    const baseFx = draftConfig.forexConfig ?? DEFAULT_FOREX_CONFIG_UI;
    const nextSelected = [
      assetName,
      ...baseFx.selectedForexAssets.filter((a) => a !== assetName),
    ];
    await handlePatchConfig({
      forexConfig: {
        ...baseFx,
        activeForexAsset: assetName,
        selectedForexAssets: nextSelected,
      },
    });
  };

  const handleToggleForexAsset = async (assetName: string) => {
    const baseFx = draftConfig.forexConfig ?? DEFAULT_FOREX_CONFIG_UI;
    const exists = baseFx.selectedForexAssets.includes(assetName);
    const nextSelected = exists
      ? baseFx.selectedForexAssets.filter((a) => a !== assetName)
      : [...baseFx.selectedForexAssets, assetName];
    if (nextSelected.length === 0) {
      setFeedback({ type: 'error', text: 'Selecione pelo menos um par Forex CFD.' });
      return;
    }
    await handlePatchConfig({
      forexConfig: {
        ...baseFx,
        selectedForexAssets: nextSelected,
        activeForexAsset: nextSelected.includes(baseFx.activeForexAsset)
          ? baseFx.activeForexAsset
          : nextSelected[0],
      },
    });
  };

  const handleCloseForexPosition = async (positionId: string) => {
    setFeedback(null);
    setActionBusy(true);
    try {
      const next = await apiClient.closeForexPosition(positionId);
      onSnapshotChange(next);
      setFeedback({ type: 'success', text: 'Posição Forex CFD encerrada na corretora.' });
    } catch (err) {
      notifyError(err);
    } finally {
      setActionBusy(false);
    }
  };

  const handleResetDemoBalance = async () => {
    setFeedback(null);
    setActionBusy(true);
    try {
      const next = await apiClient.resetDemoBalance();
      onSnapshotChange(next);
      setFeedback({ type: 'success', text: 'Pedido de reposição de saldo DEMO enviado à corretora.' });
    } catch (err) {
      notifyError(err);
    } finally {
      setActionBusy(false);
    }
  };

  const handleUpdateVisualPrefs = (next: TerminalVisualPrefs) => {
    setVisualPrefs(next);
    saveVisualPrefs(next);
  };

  const handleRunBacktest = async (params: {
    asset?: string;
    timeframeSeconds?: number;
    durationMinutes?: number;
    strategyFilter?: StrategyId;
  }): Promise<BacktestReport | null> => {
    setFeedback(null);
    const res = await apiClient.runBacktest(params);
    onSnapshotChange(res.snapshot);
    return res.report;
  };

  const handleRequestLogout = () => {
    setConfirmAction({
      type: 'logout',
      title: 'Terminar Sessão',
      message:
        snapshot.botStatus === 'RUNNING'
          ? 'O robô encontra-se em execução. Terminar sessão irá desligar a ligação local deste terminal.'
          : 'Pretende encerrar a sessão atual e voltar ao ecrã de autenticação?',
      confirmLabel: 'Terminar Sessão',
      tone: 'warning',
    });
  };

  const handleConfirmModalAction = async () => {
    if (!confirmAction) return;
    const actionType = confirmAction.type;
    setConfirmAction(null);
    if (actionType === 'emergency_stop') {
      await executeBotControl('emergency_stop');
    } else if (actionType === 'switch_real') {
      await executeSwitchMode('REAL');
    } else if (actionType === 'logout') {
      await apiClient.logout();
      onLoggedOut();
    }
  };

  return (
    <div className="min-h-screen bg-[#050807] text-[#EAF7F0] flex overflow-x-hidden">
      <SidebarNav
        activeSection={activeSection}
        onSelectSection={(section) => setActiveSection(section)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        broker={snapshot.broker}
        userEmail={snapshot.userEmail}
        connectionStatus={snapshot.connectionStatus}
        onLogout={handleRequestLogout}
      />

      <div className="flex-1 min-w-0 flex flex-col pb-20 lg:pb-8">
        <TopHeader
          sectionTitle={activeNavMeta.label}
          broker={snapshot.broker}
          connectionStatus={snapshot.connectionStatus}
          botStatus={snapshot.botStatus}
          accountMode={snapshot.accountMode}
          activeBalance={snapshot.activeBalance}
          events={snapshot.events}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onOpenSettings={() => setActiveSection('configuracoes')}
          onOpenAccountSwitch={() => setActiveSection('configuracoes')}
          onOpenAllEvents={() => setActiveSection('historico')}
        />

        <main
          className={`flex-1 w-full max-w-[1480px] mx-auto px-3 sm:px-6 pt-4 sm:pt-5 space-y-4 min-w-0 ${
            activeSection === 'painel' ? 'dashboard-workspace' : ''
          }`}
        >
          {/* Compact header only on secondary sections (Painel stays ultra-clean) */}
          {activeSection !== 'painel' && (
            <div className="flex items-center justify-between gap-2 border-b border-[rgba(85,125,105,0.22)] pb-3">
              <h1 className="font-display text-lg sm:text-xl font-semibold text-[#EAF7F0] tracking-tight truncate">
                {activeNavMeta.label}
              </h1>
              <span className="font-mono text-[11px] text-[#82958B] shrink-0">
                {snapshot.broker === 'QUOTEX' ? 'QUOTEX' : 'IQ OPTION'}
              </span>
            </div>
          )}

          {feedback && (
            <div
              role="status"
              className={`px-4 py-3 rounded-lg border text-xs flex items-center justify-between gap-3 ${
                feedback.type === 'error'
                  ? 'bg-[#FF4655]/12 border-[#FF4655]/40 text-[#FF4655]'
                  : 'bg-[#00FF88]/10 border-[#00f5a0]/40 text-[#00FF88]'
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

          {activeSection === 'painel' && (
            <MainDashboardSection
              snapshot={snapshot}
              actionBusy={actionBusy}
              visualPrefs={visualPrefs}
              onControlBot={handleControl}
              onChangeTradingMode={(mode) => void handlePatchConfig({ tradingMode: mode })}
              onChangeChartAsset={handleChartAssetChange}
              onChangeTimeframe={(tf) => void handlePatchConfig({ timeframeSeconds: tf })}
              onChangeDuration={(dur) => void handlePatchConfig({ durationMinutes: dur })}
              onChangeAssetSelectionMode={(mode) =>
                void handlePatchConfig(
                  { assetSelectionMode: mode },
                  mode === 'AUTO'
                    ? 'Seleção automática de pares ativada.'
                    : 'Seleção manual de pares ativada.',
                )
              }
              onChangePreferredStrategy={(strategy) =>
                void handlePatchConfig({ preferredStrategy: strategy })
              }
              onChangeForexAsset={(assetName) => void handleForexAssetChange(assetName)}
              onChangeForexTimeframe={(tf) => {
                const baseFx = draftConfig.forexConfig ?? DEFAULT_FOREX_CONFIG_UI;
                void handlePatchConfig({ forexConfig: { ...baseFx, timeframeSeconds: tf } });
              }}
              onCloseForexPosition={(posId) => void handleCloseForexPosition(posId)}
              onSwitchAccount={handleSwitchMode}
              onRefreshAnalysis={handleAnalyzeAsset}
              onNavigate={(section) => setActiveSection(section)}
            />
          )}

          {activeSection === 'mercado' && (
            <MarketSection
              snapshot={snapshot}
              onToggleAsset={handleToggleAsset}
              onToggleForexAsset={(assetName) => void handleToggleForexAsset(assetName)}
              onOpenAssetInChart={(assetName) => {
                void handleChartAssetChange(assetName);
                setActiveSection('painel');
              }}
              onSelectForexPair={(assetName) => {
                void handlePatchConfig({
                  tradingMode: 'FOREX_CFD',
                  forexConfig: {
                    ...(draftConfig.forexConfig ?? DEFAULT_FOREX_CONFIG_UI),
                    activeForexAsset: assetName,
                  },
                });
                setActiveSection('painel');
              }}
              onAnalyzeAsset={handleAnalyzeAsset}
            />
          )}

          {activeSection === 'analise' && (
            <IntelligentAnalysisSection
              snapshot={snapshot}
              onRefreshAnalysis={handleAnalyzeAsset}
            />
          )}

          {activeSection === 'padroes' && (
            <LogicPatternsSection
              snapshot={snapshot}
              onOpenRiskThresholds={() => setActiveSection('risco')}
            />
          )}

          {activeSection === 'sinais' && (
            <SignalsSection snapshot={snapshot} onAnalyzeAsset={handleAnalyzeAsset} />
          )}

          {activeSection === 'operacoes' && (
            <OperationsSection
              snapshot={snapshot}
              compactTables={visualPrefs.compactTables}
              actionBusy={actionBusy}
              onCloseForexPosition={(posId) => void handleCloseForexPosition(posId)}
            />
          )}

          {activeSection === 'historico' && <HistoryStatsSection snapshot={snapshot} />}

          {activeSection === 'aprendizagem' && (
            <KnowledgeLearningSection
              concepts={knowledgeBase}
              patternStats={snapshot.patternStats}
            />
          )}

          {activeSection === 'risco' && (
            <RiskManagementSection
              snapshot={snapshot}
              draftConfig={draftConfig}
              setDraftConfig={setDraftConfig}
              actionBusy={actionBusy}
              onSaveConfig={handleSaveConfig}
              onControlBot={handleControl}
              onRequestRealUnlock={() => setRealModalOpen(true)}
            />
          )}

          {activeSection === 'diagnostico' && (
            <DiagnosticsSection
              snapshot={snapshot}
              actionBusy={actionBusy}
              onRunBacktest={handleRunBacktest}
              onAnalyzeAsset={(assetName) => void handleAnalyzeAsset(assetName, 'BINARY')}
            />
          )}

          {activeSection === 'configuracoes' && (
            <SettingsSection
              snapshot={snapshot}
              draftConfig={draftConfig}
              visualPrefs={visualPrefs}
              actionBusy={actionBusy}
              onUpdateVisualPrefs={handleUpdateVisualPrefs}
              onSwitchAccount={handleSwitchMode}
              onRefreshBalances={() => void handleRefreshBalances()}
              onResetDemoBalance={handleResetDemoBalance}
              onOpenMarketSection={() => setActiveSection('mercado')}
              onUpdateTimeframe={(tf) => void handlePatchConfig({ timeframeSeconds: tf })}
              onUpdateDuration={(dur) => void handlePatchConfig({ durationMinutes: dur })}
              onUpdateMinConfidence={(val) =>
                void handlePatchConfig(
                  { minConfidence: val },
                  `Confluência mínima atualizada para ${val}/100.`,
                )
              }
              onUpdateConfig={(patch, msg) => void handlePatchConfig(patch, msg)}
              onOpenRiskSection={(section) => setActiveSection(section)}
              onLogout={handleRequestLogout}
            />
          )}
        </main>
      </div>

      <MobileBottomNav
        activeSection={activeSection}
        onSelectSection={(section) => setActiveSection(section)}
        onOpenFullMenu={() => setMobileMenuOpen(true)}
      />

      <RealAccountModal
        open={realModalOpen}
        demoValidated={snapshot.demoValidated}
        realBalance={realBalance}
        config={safeConfig}
        onValidateDemo={async () => {
          const next = await apiClient.validateDemo();
          onSnapshotChange(next);
        }}
        onConfirmReal={async (phrase) => {
          const next = await apiClient.switchAccount('REAL', phrase);
          onSnapshotChange(next);
          setFeedback({ type: 'success', text: 'Conta REAL desbloqueada e ativa.' });
        }}
        onClose={() => setRealModalOpen(false)}
      />

      {confirmAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-action-title"
            className="w-full max-w-md terminal-panel rounded-lg overflow-hidden shadow-2xl"
          >
            <div className="px-5 py-4 border-b border-[rgba(85,125,105,0.22)] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <AlertTriangle
                  className={`w-4 h-4 ${
                    confirmAction.tone === 'danger' ? 'text-[#FF4655]' : 'text-[#F5C451]'
                  }`}
                />
                <h3
                  id="confirm-action-title"
                  className="font-display text-sm font-semibold text-[#EAF7F0]"
                >
                  {confirmAction.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                aria-label="Fechar confirmação"
                className="text-[#82958B] hover:text-[#EAF7F0] p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-[#EAF7F0]/90 leading-relaxed">{confirmAction.message}</p>
              <div className="flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setConfirmAction(null)}
                  className="min-h-[40px] px-4 py-2 rounded-lg border border-[rgba(85,125,105,0.22)] bg-[#101a16] text-xs font-medium text-[#EAF7F0] hover:border-[#82958B]"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmModalAction()}
                  className={`min-h-[40px] px-4 py-2 rounded-lg text-xs font-semibold transition-colors ${
                    confirmAction.tone === 'danger'
                      ? 'bg-[#FF4655] text-white hover:bg-[#FF4655]/90'
                      : 'bg-[#F5C451] text-[#050807] hover:bg-[#F5C451]/90'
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
