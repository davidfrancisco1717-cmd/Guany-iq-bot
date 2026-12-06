import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type {
  AccountMode,
  BotConfig,
  CommandCandleThresholds,
  KnowledgeConceptEntry,
  SessionSnapshot,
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

  const [draftConfig, setDraftConfig] = useState<BotConfig>({
    ...snapshot.config,
    cooldownSeconds: snapshot.config.cooldownSeconds ?? 60,
    maxExposureAmount: snapshot.config.maxExposureAmount ?? 10,
    commandCandleThresholds: {
      ...DEFAULT_THRESHOLDS,
      ...(snapshot.config.commandCandleThresholds ?? {}),
    },
  });

  useEffect(() => {
    setDraftConfig({
      ...snapshot.config,
      cooldownSeconds: snapshot.config.cooldownSeconds ?? 60,
      maxExposureAmount: snapshot.config.maxExposureAmount ?? 10,
      commandCandleThresholds: {
        ...DEFAULT_THRESHOLDS,
        ...(snapshot.config.commandCandleThresholds ?? {}),
      },
    });
  }, [snapshot.config]);

  const activeNavMeta =
    TERMINAL_NAV_ITEMS.find((item) => item.id === activeSection) || TERMINAL_NAV_ITEMS[0];
  const realBalance = snapshot.balances.find((b) => b.mode === 'REAL');

  const notifyError = (err: unknown) => {
    setFeedback({
      type: 'error',
      text: err instanceof Error ? err.message : 'Ocorreu um erro inesperado.',
    });
  };

  const executeBotControl = async (action: 'start' | 'pause' | 'stop' | 'emergency_stop') => {
    setFeedback(null);
    setActionBusy(true);
    try {
      const next = await apiClient.controlBot(action);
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
      setActionBusy(false);
    }
  };

  const handleControl = (action: 'start' | 'pause' | 'stop' | 'emergency_stop') => {
    if (action === 'emergency_stop') {
      setConfirmAction({
        type: 'emergency_stop',
        title: 'Confirmar Paragem de Emergência',
        message:
          'Esta ação interrompe imediatamente o robô automático e bloqueia qualquer nova ordem até reativação manual.',
        confirmLabel: 'Ativar Paragem de Emergência',
        tone: 'danger',
      });
      return;
    }
    void executeBotControl(action);
  };

  const executeSwitchMode = async (mode: AccountMode) => {
    setFeedback(null);
    setActionBusy(true);
    try {
      const next = await apiClient.switchAccount(mode);
      onSnapshotChange(next);
      setFeedback({
        type: 'success',
        text: `Conta alterada para ${mode === 'REAL' ? 'REAL' : 'DEMO (PRACTICE)'}.`,
      });
    } catch (err) {
      notifyError(err);
    } finally {
      setActionBusy(false);
    }
  };

  const handleSwitchMode = (mode: AccountMode) => {
    setFeedback(null);
    if (mode === snapshot.accountMode) return;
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
    void executeSwitchMode(mode);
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
    const nextSelected = draftConfig.selectedAssets.includes(assetName)
      ? draftConfig.selectedAssets
      : [...draftConfig.selectedAssets, assetName];
    await handlePatchConfig({
      selectedAssets: nextSelected,
      activeChartAsset: assetName,
    });
  };

  const handleAnalyzeAsset = async (assetName: string) => {
    setFeedback(null);
    try {
      const next = await apiClient.analyzeAsset(assetName);
      onSnapshotChange(next);
    } catch (err) {
      notifyError(err);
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
    <div className="min-h-screen bg-[#080B0A] text-[#F2F7F4] flex overflow-x-hidden">
      {/* Persistent Desktop Sidebar + Mobile Drawer */}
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

      {/* Main Content Workspace */}
      <div className="flex-1 min-w-0 flex flex-col pb-20 lg:pb-8">
        <TopHeader
          sectionTitle={activeNavMeta.label}
          broker={snapshot.broker}
          connectionStatus={snapshot.connectionStatus}
          botStatus={snapshot.botStatus}
          accountMode={snapshot.accountMode}
          events={snapshot.events}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onOpenSettings={() => setActiveSection('configuracoes')}
          onOpenAccountSwitch={() =>
            handleSwitchMode(snapshot.accountMode === 'REAL' ? 'PRACTICE' : 'REAL')
          }
          onOpenAllEvents={() => setActiveSection('historico')}
        />

        <main className="flex-1 w-full max-w-[1480px] mx-auto px-3 sm:px-6 pt-4 sm:pt-5 space-y-5 min-w-0">
          {/* Section Context Bar on Mobile + Subtle Description */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#25332B]/70 pb-3">
            <div className="min-w-0">
              <h1 className="font-display text-lg sm:text-xl font-semibold text-[#F2F7F4] tracking-tight truncate">
                {activeNavMeta.label}
              </h1>
              <p className="text-xs text-[#8C9B92] mt-0.5">{activeNavMeta.description}</p>
            </div>
            <div className="flex items-center gap-2 font-mono text-[11px] text-[#8C9B92]">
              <span>{snapshot.broker === 'QUOTEX' ? 'QUOTEX' : 'IQ OPTION'}</span>
              <span aria-hidden="true">·</span>
              <span className="text-[#F2F7F4]">
                {snapshot.activeBalance
                  ? `${snapshot.activeBalance.amount.toFixed(2)} ${snapshot.activeBalance.currency}`
                  : '—'}
              </span>
            </div>
          </div>

          {/* Feedback Alert */}
          {feedback && (
            <div
              role="status"
              className={`px-4 py-3 rounded-lg border text-xs flex items-center justify-between gap-3 ${
                feedback.type === 'error'
                  ? 'bg-[#FF4D5A]/12 border-[#FF4D5A]/40 text-[#FF4D5A]'
                  : 'bg-[#00D68F]/12 border-[#00D68F]/40 text-[#00D68F]'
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

          {/* Active Section View */}
          {activeSection === 'painel' && (
            <MainDashboardSection
              snapshot={snapshot}
              actionBusy={actionBusy}
              visualPrefs={visualPrefs}
              onControlBot={handleControl}
              onChangeChartAsset={handleChartAssetChange}
              onChangeTimeframe={(tf) => void handlePatchConfig({ timeframeSeconds: tf })}
              onChangeDuration={(dur) => void handlePatchConfig({ durationMinutes: dur })}
              onRefreshAnalysis={handleAnalyzeAsset}
              onNavigate={(section) => setActiveSection(section)}
            />
          )}

          {activeSection === 'mercado' && (
            <MarketSection
              snapshot={snapshot}
              onToggleAsset={handleToggleAsset}
              onOpenAssetInChart={(assetName) => {
                void handleChartAssetChange(assetName);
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
            <OperationsSection snapshot={snapshot} compactTables={visualPrefs.compactTables} />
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

          {activeSection === 'configuracoes' && (
            <SettingsSection
              snapshot={snapshot}
              draftConfig={draftConfig}
              visualPrefs={visualPrefs}
              actionBusy={actionBusy}
              onUpdateVisualPrefs={handleUpdateVisualPrefs}
              onSwitchAccount={handleSwitchMode}
              onResetDemoBalance={handleResetDemoBalance}
              onToggleAsset={handleToggleAsset}
              onUpdateTimeframe={(tf) => void handlePatchConfig({ timeframeSeconds: tf })}
              onUpdateDuration={(dur) => void handlePatchConfig({ durationMinutes: dur })}
              onUpdateMinConfidence={(val) =>
                void handlePatchConfig(
                  { minConfidence: val },
                  `Confluência mínima atualizada para ${val}/100.`,
                )
              }
              onOpenRiskSection={(section) => setActiveSection(section)}
              onLogout={handleRequestLogout}
            />
          )}
        </main>
      </div>

      {/* Compact Mobile Bottom Navigation */}
      <MobileBottomNav
        activeSection={activeSection}
        onSelectSection={(section) => setActiveSection(section)}
        onOpenFullMenu={() => setMobileMenuOpen(true)}
      />

      {/* Explicit REAL Account Activation Gate */}
      <RealAccountModal
        open={realModalOpen}
        demoValidated={snapshot.demoValidated}
        realBalance={realBalance}
        config={snapshot.config}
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

      {/* Confirmation Dialog for Critical Terminal Actions */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-action-title"
            className="w-full max-w-md bg-[#101512] border border-[#25332B] rounded-lg overflow-hidden shadow-2xl"
          >
            <div className="px-5 py-4 border-b border-[#25332B] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <AlertTriangle
                  className={`w-4 h-4 ${
                    confirmAction.tone === 'danger' ? 'text-[#FF4D5A]' : 'text-[#F5C451]'
                  }`}
                />
                <h3
                  id="confirm-action-title"
                  className="font-display text-sm font-semibold text-[#F2F7F4]"
                >
                  {confirmAction.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                aria-label="Fechar confirmação"
                className="text-[#8C9B92] hover:text-[#F2F7F4] p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-[#F2F7F4]/90 leading-relaxed">{confirmAction.message}</p>
              <div className="flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setConfirmAction(null)}
                  className="min-h-[40px] px-4 py-2 rounded-lg border border-[#25332B] bg-[#161E19] text-xs font-medium text-[#F2F7F4] hover:border-[#8C9B92]"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmModalAction()}
                  className={`min-h-[40px] px-4 py-2 rounded-lg text-xs font-semibold transition-colors ${
                    confirmAction.tone === 'danger'
                      ? 'bg-[#FF4D5A] text-white hover:bg-[#FF4D5A]/90'
                      : 'bg-[#F5C451] text-[#080B0A] hover:bg-[#F5C451]/90'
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
