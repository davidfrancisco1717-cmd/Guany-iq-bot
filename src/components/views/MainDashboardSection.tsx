import { memo, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Crosshair,
  History,
  Lock,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  TrendingDown,
  TrendingUp,
  XCircle,
  Zap,
} from 'lucide-react';
import { getBrokerLabel, normalizeMarketType } from '../../../shared/market.ts';
import type {
  AccountMode,
  BotConfig,
  BotStatus,
  CentralExecutionState,
  ForexPositionRecord,
  MarketCategory,
  MarketType,
  SessionSnapshot,
  TradeRecord,
} from '../../../shared/types.ts';
import { apiClient } from '../../api/client.ts';
import {
  getExecutionStateLabel,
  getSyncHealthDisplay,
  getTradeOutcomeDisplay,
  isActiveOrUnconfirmedTrade,
} from '../../utils/executionLabels.ts';
import { getRejectionCategoryLabel } from '../../utils/rejectionLabels.ts';
import {
  FIXED_EXPIRATIONS,
  FOREX_TIMEFRAMES,
  formatExpirationLabel,
  formatTimeframeLabel,
} from '../../utils/timeframeLabels.ts';
import { useBrokerTheme } from '../../context/ThemeContext.tsx';
import { GuanyBotAvatar } from '../ui/GuanyBotAvatar.tsx';

interface MainDashboardSectionProps {
  snapshot: SessionSnapshot;
  wsDisconnected?: boolean;
  actionBusy: boolean;
  onSelectMarket?: (market: MarketType) => void;
  onStartAutonomous: (params: {
    tradingMode: MarketType;
    stakeAmount: number;
    dailyProfitTarget: number;
  }) => void;
  onControlBot: (
    action: 'start' | 'pause' | 'stop' | 'emergency_stop',
    market?: MarketType,
  ) => void;
  onRequestExpirationChange: (durationMinutes: number) => void;
  onUpdateConfig: (patch: Partial<BotConfig>, successMessage?: string) => void;
  onSwitchAccount: (mode: AccountMode, balanceId?: number) => void;
  onCloseForexPosition?: (positionId: string) => void;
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

function formatPrice(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return val >= 100 ? val.toFixed(3) : val.toFixed(5);
}

function formatForexStatusBadge(status: ForexPositionRecord['status']): {
  label: string;
  toneClass: string;
} {
  switch (status) {
    case 'CLOSED_TP':
      return { label: 'Take Profit', toneClass: 'text-[#00FF91]' };
    case 'CLOSED_SL':
      return { label: 'Stop Loss', toneClass: 'text-[#FF4655]' };
    case 'CLOSED_MANUAL':
      return { label: 'Fecho Manual', toneClass: 'text-[var(--theme-text-primary)]' };
    case 'CLOSED_AUTO':
      return { label: 'Fecho Auto', toneClass: 'text-[#F5C451]' };
    case 'REJECTED':
      return { label: 'Rejeitada', toneClass: 'text-[#FF4655]' };
    default:
      return { label: 'Aberta', toneClass: 'text-[#00FF91]' };
  }
}

const ActiveTradeRow = memo(function ActiveTradeRow({
  trade,
  currency,
  clockOffsetMs,
}: {
  trade: TradeRecord;
  currency: string;
  clockOffsetMs: number;
}) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    setNowMs(Date.now());
    const ticker = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(ticker);
  }, [trade.id]);

  const syncedNowMs = nowMs + clockOffsetMs;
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
    trade.executionState === 'RESULTADO_PENDENTE' || (trade.status === 'OPEN' && remSec === 0);
  const stateLabel =
    isResultPending && trade.executionState !== 'RESULTADO_PENDENTE'
      ? 'RESULTADO PENDENTE'
      : getExecutionStateLabel(trade.executionState, trade.status);

  return (
    <div className="rounded-lg border border-[var(--theme-accent-border-subtle)] bg-[var(--theme-bg-surface)] p-3 space-y-2">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--theme-border-muted)] pb-1.5">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-sm font-extrabold text-[var(--theme-text-primary)] truncate">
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
            isResultPending ? 'text-[#F5C451]' : 'text-[var(--theme-accent-text)]'
          }`}
        >
          {isResultPending ? 'A apurar resultado...' : `Restante: ${remFormatted}`}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2 text-xs">
        <div>
          <span className="block text-[10px] text-[var(--theme-text-secondary)]">ID Corretora</span>
          <span className="font-mono text-xs font-semibold text-[var(--theme-text-primary)] tabular-nums block truncate">
            {trade.brokerOrderId
              ? `#${trade.brokerOrderId}`
              : trade.brokerPositionId
                ? `#${trade.brokerPositionId}`
                : 'A aguardar'}
          </span>
        </div>
        <div>
          <span className="block text-[10px] text-[var(--theme-text-secondary)]">Valor</span>
          <span className="font-mono text-xs font-bold text-[var(--theme-text-primary)] tabular-nums block">
            {trade.amount.toFixed(2)} {currency}
          </span>
        </div>
        <div>
          <span className="block text-[10px] text-[var(--theme-text-secondary)]">Expiração</span>
          <span className="font-mono text-xs text-[var(--theme-text-primary)] tabular-nums block">
            {formatExpirationLabel(trade.durationMinutes)}
          </span>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 pt-1 text-[11px] font-mono">
        <span
          className={`font-bold ${
            isResultPending || trade.status !== 'OPEN' ? 'text-[#F5C451]' : 'text-[var(--theme-accent-text)]'
          }`}
        >
          {stateLabel}
        </span>
        {trade.entryPrice > 0 && (
          <span className="text-[10px] text-[var(--theme-text-secondary)] tabular-nums">
            Abertura: {trade.entryPrice}
          </span>
        )}
      </div>
    </div>
  );
});

export const MainDashboardSection = memo(function MainDashboardSection({
  snapshot,
  wsDisconnected = false,
  actionBusy,
  onSelectMarket,
  onStartAutonomous,
  onControlBot,
  onRequestExpirationChange,
  onUpdateConfig,
  onSwitchAccount,
  onCloseForexPosition,
  onSyncNow,
  onOpenHistoryModal,
}: MainDashboardSectionProps) {
  const { theme } = useBrokerTheme();
  const [serverState, setServerState] = useState<ServerHealthState>('checking');
  const [appVersion, setAppVersion] = useState<string>(snapshot.appVersion || '2.0.0');
  const [clockOffsetMs, setClockOffsetMs] = useState<number>(0);
  const [auditOpen, setAuditOpen] = useState(false);
  const [syncErrorsOpen, setSyncErrorsOpen] = useState(false);
  const [scoreDetailsOpen, setScoreDetailsOpen] = useState(false);
  const [catalogMarketFilter, setCatalogMarketFilter] = useState<'ALL' | MarketCategory>('ALL');
  const [operationsTab, setOperationsTab] = useState<'ALL' | 'OPEN' | 'CLOSED'>('ALL');

  const tradingMode: MarketType =
    snapshot.selectedMarket ??
    normalizeMarketType(snapshot.config.selectedMarket ?? snapshot.config.tradingMode, 'BINARY');
  const isForexMode = tradingMode === 'FOREX';
  const fxCfg = snapshot.config.forexConfig ?? {
    selectedForexAssets: ['EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD'],
    activeForexAsset: 'EURUSD',
    timeframeSeconds: 300,
    riskPercentPerTrade: 1,
    volumeMode: 'AUTO' as const,
    fixedVolumeAmount: 10,
    leverage: 100,
    stopLossAtrMultiplier: 1.5,
    takeProfitRiskReward: 2,
    maxConcurrentPositions: 2,
    dailyLossLimit: 25,
    dailyProfitTarget: 50,
    maxDailyTrades: 15,
    minConfidence: 72,
    cooldownSeconds: 120,
  };

  // Binary inputs
  const [stakeInput, setStakeInput] = useState<string>(() =>
    String(snapshot.config.stakeAmount ?? 2),
  );
  const [goalInput, setGoalInput] = useState<string>(() =>
    String(snapshot.config.dailyProfitTarget ?? 40),
  );
  const [lossInput, setLossInput] = useState<string>(() =>
    String(snapshot.config.dailyLossLimit ?? 20),
  );

  // Forex CFD inputs
  const [fxVolInput, setFxVolInput] = useState<string>(() =>
    String(
      fxCfg.volumeMode === 'FIXED' ? fxCfg.fixedVolumeAmount : fxCfg.riskPercentPerTrade,
    ),
  );
  const [fxGoalInput, setFxGoalInput] = useState<string>(() =>
    String(fxCfg.dailyProfitTarget ?? 50),
  );
  const [fxLossInput, setFxLossInput] = useState<string>(() =>
    String(fxCfg.dailyLossLimit ?? 25),
  );

  useEffect(() => {
    const serverMs =
      snapshot.serverTimestampMs ??
      (snapshot.serverTimestamp ? snapshot.serverTimestamp * 1000 : null);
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
    setFxVolInput(
      String(
        fxCfg.volumeMode === 'FIXED' ? fxCfg.fixedVolumeAmount : fxCfg.riskPercentPerTrade,
      ),
    );
  }, [fxCfg.volumeMode, fxCfg.fixedVolumeAmount, fxCfg.riskPercentPerTrade]);

  useEffect(() => {
    setFxGoalInput(String(fxCfg.dailyProfitTarget ?? 50));
  }, [fxCfg.dailyProfitTarget]);

  useEffect(() => {
    setFxLossInput(String(fxCfg.dailyLossLimit ?? 25));
  }, [fxCfg.dailyLossLimit]);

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

  const openForexPositions: ForexPositionRecord[] = useMemo(() => {
    return (snapshot.forexPositions ?? []).filter(
      (p) => p.accountMode === snapshot.accountMode && p.status === 'OPEN',
    );
  }, [snapshot.forexPositions, snapshot.accountMode]);

  const openTrade: TradeRecord | null = activeTrades[0] ?? null;
  const openForex: ForexPositionRecord | null = openForexPositions[0] ?? null;

  const currency = snapshot.activeBalance?.currency || 'USD';
  const brokerLabel = getBrokerLabel(snapshot.broker);

  const executionSnapshot = snapshot.executionStateSnapshot;
  const operationalState: CentralExecutionState =
    executionSnapshot?.operationalState ??
    ((isForexMode ? snapshot.forexBotStatus : snapshot.botStatus) === 'RUNNING'
      ? 'RUNNING'
      : (isForexMode ? snapshot.forexBotStatus : snapshot.botStatus) === 'PAUSED'
        ? 'PAUSED'
        : 'STOPPED');
  const emergencyActive = Boolean(executionSnapshot?.emergencyActive);

  const botStatus: BotStatus =
    emergencyActive && operationalState === 'STOPPED'
      ? 'EMERGENCY_STOP'
      : operationalState === 'RUNNING' || operationalState === 'STARTING'
        ? 'RUNNING'
        : operationalState === 'PAUSED' || operationalState === 'PAUSING'
          ? 'PAUSED'
          : 'STOPPED';
  const stopReason =
    executionSnapshot?.lastError ??
    (isForexMode ? snapshot.forexStopReason : snapshot.botStopReason);
  const isRunning = operationalState === 'RUNNING' || operationalState === 'STARTING';
  const isPaused = operationalState === 'PAUSED' || operationalState === 'PAUSING';
  const isAllStopped =
    operationalState === 'STOPPED' || operationalState === 'ERROR';

  const diagnostics = snapshot.diagnostics;

  const parsedStake = Math.max(1, Number(stakeInput) || snapshot.config.stakeAmount || 2);
  const parsedGoal = Math.max(1, Number(goalInput) || snapshot.config.dailyProfitTarget || 40);

  const parsedFxVol =
    fxCfg.volumeMode === 'FIXED'
      ? Math.max(1, Number(fxVolInput) || fxCfg.fixedVolumeAmount || 10)
      : Math.max(0.25, Math.min(10, Number(fxVolInput) || fxCfg.riskPercentPerTrade || 1));
  const parsedFxGoal = Math.max(1, Number(fxGoalInput) || fxCfg.dailyProfitTarget || 50);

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

  const commitFxVol = () => {
    if (fxCfg.volumeMode === 'FIXED') {
      const val = Math.max(1, Number(fxVolInput) || 10);
      setFxVolInput(String(val));
      if (val !== fxCfg.fixedVolumeAmount) {
        onUpdateConfig({ forexConfig: { ...fxCfg, fixedVolumeAmount: val } });
      }
    } else {
      const val = Math.max(0.25, Math.min(10, Number(fxVolInput) || 1));
      setFxVolInput(String(val));
      if (val !== fxCfg.riskPercentPerTrade) {
        onUpdateConfig({ forexConfig: { ...fxCfg, riskPercentPerTrade: val } });
      }
    }
  };

  const commitFxGoal = () => {
    const val = Math.max(1, Number(fxGoalInput) || 50);
    setFxGoalInput(String(val));
    if (val !== fxCfg.dailyProfitTarget) {
      onUpdateConfig({ forexConfig: { ...fxCfg, dailyProfitTarget: val } });
    }
  };

  const commitFxLoss = () => {
    const val = Math.max(1, Number(fxLossInput) || 25);
    setFxLossInput(String(val));
    if (val !== fxCfg.dailyLossLimit) {
      onUpdateConfig({ forexConfig: { ...fxCfg, dailyLossLimit: val } });
    }
  };

  const playableOpenCount = useMemo(() => {
    return snapshot.availableAssets.filter(
      (a) =>
        a.isOpen &&
        a.availabilityStatus === 'AVAILABLE' &&
        (a.binarySupported !== false ||
          Boolean(a.turboOpen) ||
          Boolean(a.binaryOpen) ||
          Boolean(a.digitalOpen) ||
          Boolean(
            a.supportedModalities?.some(
              (m) => m === 'binary' || m === 'turbo' || m === 'digital',
            ),
          )),
    ).length;
  }, [snapshot.availableAssets]);

  const cfdOpenCount = useMemo(() => {
    if (snapshot.broker === 'QUOTEX') return 0;
    const fromAssets = snapshot.availableAssets.filter(
      (a) =>
        a.availabilityStatus === 'AVAILABLE' &&
        (Boolean(a.cfdSupported) ||
          a.cfdAvailabilityStatus === 'AVAILABLE' ||
          Boolean(a.supportedModalities?.includes('forex'))),
    ).length;
    return fromAssets > 0 ? fromAssets : (diagnostics?.forexCfdOpenCount ?? 0);
  }, [snapshot.availableAssets, snapshot.broker, diagnostics?.forexCfdOpenCount]);

  const tournamentBalances = useMemo(() => {
    return snapshot.balances.filter((b) => b.mode === 'TOURNAMENT');
  }, [snapshot.balances]);

  // Binary telemetry
  const activeBinaryAssetName =
    openTrade?.asset ||
    diagnostics?.autoSelectedAsset ||
    snapshot.currentlyAnalyzingAsset ||
    null;
  const activeBinaryAnalysis = activeBinaryAssetName
    ? snapshot.latestAnalysis[activeBinaryAssetName]
    : undefined;
  const activeTimeframeLabel = formatTimeframeLabel(snapshot.config.timeframeSeconds || 60);
  const chosenExpirationLabel = formatExpirationLabel(snapshot.config.durationMinutes || 1);
  const mhiSnapshot = snapshot.mhiSnapshot ?? activeBinaryAnalysis?.mhi ?? null;
  const mhiStats = snapshot.mhiStats;

  const binaryModulesList =
    diagnostics?.internalModulesUsed && diagnostics.internalModulesUsed.length > 0
      ? diagnostics.internalModulesUsed
      : (activeBinaryAnalysis?.internalModulesUsed ?? []);
  const binaryModulesText =
    binaryModulesList.length > 0
      ? binaryModulesList.join(' + ')
      : 'A Lógica do Preço + Price Action + Vela de Comando + MHI + Primeiro Registo + Dupla Posição + Final de Taxa + Anti Loss Flow';

  const rawEngineDecision =
    snapshot.internalEngineStatus?.decision ??
    activeBinaryAnalysis?.antiLossFlow?.decision ??
    activeBinaryAnalysis?.direction ??
    'AGUARDAR';
  const engineValidationApproved =
    (snapshot.internalEngineStatus?.validationState ??
      activeBinaryAnalysis?.antiLossFlow?.validationState) === 'APROVADA';
  const displayBinaryDirection: 'CALL' | 'PUT' | 'HOLD' =
    isRunning &&
    engineValidationApproved &&
    (rawEngineDecision === 'CALL' || rawEngineDecision === 'PUT')
      ? rawEngineDecision
      : openTrade && (openTrade.direction === 'CALL' || openTrade.direction === 'PUT')
        ? openTrade.direction
        : 'HOLD';

  const openTradeStateLabel = openTrade
    ? getExecutionStateLabel(openTrade.executionState, openTrade.status)
    : null;

  const binaryExecutionStatusText = openTrade
    ? `${openTradeStateLabel} (${openTrade.asset} · ${openTrade.direction}${openTrade.brokerOrderId ? ` · #${openTrade.brokerOrderId}` : ''})`
    : isPaused
      ? snapshot.internalEngineStatus?.entryBlockReason ||
        stopReason ||
        'Robô em PAUSA · Varredura e novas entradas bloqueadas'
      : diagnostics?.executionStatusLabel ||
        diagnostics?.recentLifecycle?.[0]?.message ||
        (isRunning ? 'A aguardar oportunidade validada' : 'Motor parado');

  // Forex CFD telemetry
  const activeForexAssetName =
    openForex?.asset ||
    snapshot.forexCurrentlyAnalyzingAsset ||
    fxCfg.activeForexAsset ||
    null;
  const activeForexAnalysis = activeForexAssetName
    ? snapshot.latestForexAnalysis?.[activeForexAssetName]
    : undefined;
  const fxTimeframeLabel = formatTimeframeLabel(fxCfg.timeframeSeconds || 300);

  const rawForexDirection: string =
    openForex?.direction ?? activeForexAnalysis?.direction ?? 'AGUARDAR';
  const displayForexDirection = (
    rawForexDirection === 'BUY' ? 'BUY' : rawForexDirection === 'SELL' ? 'SELL' : 'HOLD'
  ) as 'BUY' | 'SELL' | 'HOLD';

  const forexModulesText =
    activeForexAnalysis?.internalModulesUsed && activeForexAnalysis.internalModulesUsed.length > 0
      ? activeForexAnalysis.internalModulesUsed.join(' + ')
      : 'SMC (BOS / CHoCH / OB / FVG) + Wyckoff (Spring / Upthrust) + Tendência & Liquidez';

  const forexExecutionStatusText = openForex
    ? `Posição ${openForex.direction} aberta (${openForex.asset}${openForex.brokerPositionId ? ` · #${openForex.brokerPositionId}` : ''})`
    : snapshot.broker === 'QUOTEX'
      ? 'Quotex não suporta Forex CFD'
      : activeForexAnalysis
        ? `${activeForexAnalysis.wyckoffPhaseLabel}${activeForexAnalysis.wyckoffEvent !== 'NENHUM' ? ` · ${activeForexAnalysis.wyckoffEventLabel}` : ''}`
        : isRunning
          ? 'A analisar estrutura SMC & Wyckoff...'
          : 'Motor Forex parado';

  // Financial & KPI stats
  const availableBalance =
    snapshot.riskStats.availableBalance ?? snapshot.activeBalance?.amount ?? 0;

  // Binary KPIs
  const sessionProfit =
    snapshot.riskStats.sessionNetProfit ??
    snapshot.riskStats.sessionProfitLoss ??
    snapshot.riskStats.dailyProfitLoss;
  const sessionGoalReached = Boolean(
    !isForexMode &&
      (snapshot.riskStats.sessionGoalReached || snapshot.riskStats.goalReachedLabel === 'META ATINGIDA'),
  );
  const galeState = snapshot.riskStats.galeState;
  const investedSession = snapshot.riskStats.investedSession ?? 0;
  const openExposureAmount = snapshot.riskStats.openExposureAmount ?? 0;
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

  // Forex KPIs
  const fxStats = snapshot.forexRiskStats;
  const fxDailyPnl = fxStats.dailyProfitLoss ?? 0;
  const fxAccountClosedPositions = useMemo(() => {
    return (snapshot.forexPositions ?? []).filter(
      (p) => p.accountMode === snapshot.accountMode && p.status !== 'OPEN' && p.status !== 'REJECTED',
    );
  }, [snapshot.forexPositions, snapshot.accountMode]);
  const fxGrossProfit = fxAccountClosedPositions
    .filter((p) => p.realizedPnl > 0)
    .reduce((sum, p) => sum + p.realizedPnl, 0);
  const fxGrossLoss = fxAccountClosedPositions
    .filter((p) => p.realizedPnl < 0)
    .reduce((sum, p) => sum + Math.abs(p.realizedPnl), 0);
  const fxOpenMargin = openForexPositions.reduce((sum, p) => sum + p.volume, 0);
  const fxOpenUnrealized = openForexPositions.reduce(
    (sum, p) => sum + (p.unrealizedPnl ?? 0),
    0,
  );
  const fxWins = fxStats.winsToday ?? 0;
  const fxLosses = fxStats.lossesToday ?? 0;
  const fxSettledToday = fxWins + fxLosses;
  const fxWinRate = fxSettledToday > 0 ? (fxWins / fxSettledToday) * 100 : 0;
  const lastForexPos =
    (snapshot.forexPositions ?? []).find((p) => p.accountMode === snapshot.accountMode) ?? null;

  const goalProgressPct = isForexMode
    ? Math.max(0, Math.min(100, (fxDailyPnl / Math.max(1, fxCfg.dailyProfitTarget)) * 100))
    : Math.max(
        0,
        Math.min(100, (sessionProfit / Math.max(1, snapshot.config.dailyProfitTarget)) * 100),
      );

  const engineStatusDisplay = useMemo(() => {
    if (wsDisconnected) {
      return {
        label: 'A SINCRONIZAR',
        message:
          'Ligação WebSocket em reconexão — a reconstruir o estado real e mercado selecionado a partir do servidor.',
        tone: 'yellow' as const,
      };
    }
    if (operationalState === 'ERROR') {
      return {
        label: 'ERRO NO MOTOR',
        message: stopReason || 'Falha operacional detetada. Verifique os detalhes e tente novamente.',
        tone: 'red' as const,
      };
    }
    if (emergencyActive && operationalState === 'STOPPED') {
      return {
        label: 'EMERGÊNCIA',
        message: stopReason || 'Paragem de emergência ativa. Execução bloqueada.',
        tone: 'red' as const,
      };
    }
    if (operationalState === 'STARTING') {
      return {
        label: 'STARTING · A INICIAR',
        message: `A validar corretora e armar motor ${isForexMode ? 'SMC & Wyckoff (FOREX)' : 'A Lógica do Preço (BINARY)'}...`,
        tone: 'yellow' as const,
      };
    }
    if (operationalState === 'PAUSING') {
      return {
        label: 'PAUSING · A PAUSAR',
        message: 'A pausar novas entradas preservando posições abertas...',
        tone: 'yellow' as const,
      };
    }
    if (operationalState === 'PAUSED') {
      return {
        label: 'PAUSED · ROBÔ PAUSADO',
        message: stopReason || 'Robô pausado. Nenhuma nova operação será aberta.',
        tone: 'yellow' as const,
      };
    }
    if (operationalState === 'STOPPING') {
      return {
        label: 'STOPPING · A PARAR',
        message: 'A cancelar análises em curso e desarmar o motor...',
        tone: 'yellow' as const,
      };
    }
    if (operationalState === 'STOPPED') {
      if (sessionGoalReached) {
        return {
          label: 'META ATINGIDA',
          message:
            snapshot.riskStats.goalReachedReason ||
            stopReason ||
            `META ATINGIDA · Lucro líquido (${sessionProfit.toFixed(2)} ${currency}) atingiu o objetivo de ${snapshot.config.dailyProfitTarget.toFixed(2)} ${currency}.`,
          tone: 'green' as const,
        };
      }
      return {
        label: 'STOPPED · ROBÔ PARADO',
        message:
          stopReason ||
          (isForexMode
            ? 'Configure risco/volume, meta e alavancagem para iniciar o Motor Forex CFD.'
            : 'Configure o valor de entrada, a meta financeira e o tipo de conta para iniciar.'),
        tone: 'muted' as const,
      };
    }

    if (isForexMode) {
      if (openForex) {
        return {
          label: 'FOREX CFD ATIVO',
          message: `Posição ${openForex.direction} em ${openForex.asset}${openForex.brokerPositionId ? ` (#${openForex.brokerPositionId})` : ''} · SL ${formatPrice(openForex.stopLoss)} / TP ${formatPrice(openForex.takeProfit)}`,
          tone: 'green' as const,
        };
      }
      if (snapshot.forexCurrentlyAnalyzingAsset) {
        return {
          label: 'FOREX CFD ATIVO',
          message: `A analisar SMC & Wyckoff em ${snapshot.forexCurrentlyAnalyzingAsset}...`,
          tone: 'green' as const,
        };
      }
      return {
        label: 'FOREX CFD ATIVO',
        message: 'A procurar estrutura institucional SMC & Wyckoff...',
        tone: 'green' as const,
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
      return {
        label: 'ROBÔ ATIVO',
        message: `${getExecutionStateLabel(openTrade.executionState, openTrade.status)} (${openTrade.asset} · #${openTrade.brokerOrderId || '—'})...`,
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
    wsDisconnected,
    operationalState,
    emergencyActive,
    sessionGoalReached,
    snapshot.riskStats.goalReachedReason,
    snapshot.config.dailyProfitTarget,
    sessionProfit,
    currency,
    stopReason,
    isForexMode,
    openForex,
    snapshot.forexCurrentlyAnalyzingAsset,
    snapshot.pendingOpportunity,
    snapshot.currentlyAnalyzingAsset,
    snapshot.latestAnalysis,
    openTrade,
    opportunitiesAnalyzedCount,
  ]);

  const filteredCatalogSummary = useMemo(() => {
    const list = snapshot.catalogSummary ?? [];
    if (catalogMarketFilter === 'ALL') return list;
    return list.filter((s) => s.marketCategory === catalogMarketFilter);
  }, [snapshot.catalogSummary, catalogMarketFilter]);

  const filteredCatalogEntries = useMemo(() => {
    const list = snapshot.catalogEntries ?? [];
    if (catalogMarketFilter === 'ALL') return list.slice(0, 8);
    return list.filter((e) => e.marketCategory === catalogMarketFilter).slice(0, 8);
  }, [snapshot.catalogEntries, catalogMarketFilter]);

  const accountTrades = useMemo(() => {
    return snapshot.trades.filter((t) => t.accountMode === snapshot.accountMode);
  }, [snapshot.trades, snapshot.accountMode]);

  const openTrades = useMemo(() => {
    return accountTrades.filter((t) => isActiveOrUnconfirmedTrade(t) || t.status === 'OPEN');
  }, [accountTrades]);

  const closedTrades = useMemo(() => {
    return accountTrades.filter(
      (t) =>
        t.status === 'WIN' ||
        t.status === 'LOSS' ||
        t.status === 'EQUAL' ||
        t.status === 'REJECTED' ||
        t.status === 'UNKNOWN',
    );
  }, [accountTrades]);

  const displayedTrades = useMemo(() => {
    if (operationsTab === 'OPEN') return openTrades.slice(0, 30);
    if (operationsTab === 'CLOSED') return closedTrades.slice(0, 30);
    return accountTrades.slice(0, 30);
  }, [operationsTab, openTrades, closedTrades, accountTrades]);

  const accountForexPositions = useMemo(() => {
    return (snapshot.forexPositions ?? []).filter((p) => p.accountMode === snapshot.accountMode);
  }, [snapshot.forexPositions, snapshot.accountMode]);

  const openForexPositionsAll = useMemo(() => {
    return accountForexPositions.filter((p) => p.status === 'OPEN');
  }, [accountForexPositions]);

  const closedForexPositionsAll = useMemo(() => {
    return accountForexPositions.filter((p) => p.status !== 'OPEN');
  }, [accountForexPositions]);

  const displayedForexPositions = useMemo(() => {
    if (operationsTab === 'OPEN') return openForexPositionsAll.slice(0, 30);
    if (operationsTab === 'CLOSED') return closedForexPositionsAll.slice(0, 30);
    return accountForexPositions.slice(0, 30);
  }, [operationsTab, openForexPositionsAll, closedForexPositionsAll, accountForexPositions]);

  const syncHealth = getSyncHealthDisplay(
    snapshot.syncStatus,
    snapshot.connectionStatus,
    !wsDisconnected,
  );

  const brokerConnSummary =
    wsDisconnected
      ? { label: 'A SINCRONIZAR', tone: 'text-[#F5C451]' }
      : snapshot.connectionStatus === 'CONNECTED'
        ? { label: 'CONECTADO', tone: 'text-[#00FF91]' }
        : snapshot.connectionStatus === 'CONNECTING'
          ? { label: 'A CONECTAR...', tone: 'text-[#F5C451]' }
          : snapshot.connectionStatus === 'RECONNECTING'
            ? { label: 'RECONETANDO', tone: 'text-[#F5C451]' }
            : snapshot.connectionStatus === 'ERROR'
              ? { label: 'ERRO DE SINCRONIZAÇÃO', tone: 'text-[#FF4655]' }
              : { label: 'DESCONETADO', tone: 'text-[#FF4655]' };

  const syncStatusLabel = {
    label: syncHealth.label,
    tone:
      syncHealth.tone === 'ok'
        ? 'text-[#00FF91]'
        : syncHealth.tone === 'error'
          ? 'text-[#FF4655]'
          : 'text-[#F5C451]',
  };

  const syncUpdatedAt =
    snapshot.syncUpdatedAt ??
    snapshot.syncStatus?.updatedAt ??
    snapshot.syncStatus?.lastSyncedAt ??
    null;
  const listedAssetsCount =
    snapshot.syncStatus?.listedAssetsCount ?? snapshot.availableAssets?.length ?? 0;
  const purchasableAssetsCount =
    snapshot.syncStatus?.purchasableAssetsCount ??
    (snapshot.availableAssets ?? []).filter(
      (a) => a.purchasableNow ?? (a.isOpen && (a.payoutPercent ?? 0) > 0),
    ).length;
  const unresolvedSyncErrors = (snapshot.syncStatus?.errors ?? []).filter(
    (err) => !err.resolved,
  );

  const serverConnSummary =
    serverState === 'online'
      ? { label: 'Estável', tone: 'text-[#00FF91]' }
      : serverState === 'checking'
        ? { label: 'A verificar...', tone: 'text-[#F5C451]' }
        : { label: 'Offline', tone: 'text-[#FF4655]' };

  const miSnapshot = activeBinaryAnalysis?.multiIndicators;
  const fallbackMotorStatus = isRunning
    ? ('ATIVO' as const)
    : isPaused
      ? ('PAUSADO' as const)
      : ('INATIVO' as const);
  const internalEngine = snapshot.internalEngineStatus ?? {
    motorStatus: fallbackMotorStatus,
    serviceAlive: true,
    analysisActive: isRunning || isPaused,
    scannerActive: isRunning,
    entryAuthorized:
      isRunning &&
      !snapshot.riskStats.pausedByConsecutiveLosses &&
      !snapshot.riskStats.criticalIntegrityError &&
      snapshot.syncStatus?.entrySyncReady !== false &&
      (activeBinaryAnalysis?.antiLossFlow?.validationState ?? 'REJEITADA') === 'APROVADA' &&
      (activeBinaryAnalysis?.antiLossFlow?.decision ?? 'HOLD') !== 'HOLD',
    executingTrade: activeTrades.length > 0 || openForexPositions.length > 0,
    entryBlockReason: !isRunning
      ? isPaused
        ? 'Robô em PAUSA: varredura e novas ordens bloqueadas.'
        : 'Robô INATIVO: novas ordens bloqueadas.'
      : snapshot.syncStatus?.entryBlockReason ?? null,
    authorizedSignalId: activeBinaryAnalysis?.signalId ?? null,
    regime: miSnapshot?.regime ?? 'MERCADO INDEFINIDO',
    trendVote: miSnapshot?.trend.vote ?? 'NEUTRAL',
    adx14: miSnapshot?.strength.adx14 ?? 0,
    adxClassification: miSnapshot?.strength.classification ?? 'FRACA',
    rsi14: miSnapshot?.momentum.rsi14 ?? activeBinaryAnalysis?.indicators.rsi14 ?? 50,
    stochK: miSnapshot?.momentum.stochK ?? 50,
    stochD: miSnapshot?.momentum.stochD ?? 50,
    macdVote: miSnapshot?.impulse.vote ?? 'NEUTRAL',
    volatilityLabel: miSnapshot
      ? miSnapshot.volatility.atrAbnormal
        ? `ANORMAL (${miSnapshot.volatility.atrRatio.toFixed(2)}x)`
        : miSnapshot.volatility.bbCompressed
          ? 'COMPRIMIDA'
          : 'NORMAL'
      : activeBinaryAnalysis?.indicators.volatilityState ?? 'A aguardar',
    volatilityAcceptable: miSnapshot?.volatility.acceptable ?? false,
    agreedFamiliesCount: miSnapshot?.agreedFamiliesCount ?? 0,
    closedCandlesCount: miSnapshot?.closedCandlesCount ?? 0,
    requiredCandlesCount: miSnapshot?.requiredCandlesCount ?? 500,
    flow: activeBinaryAnalysis?.antiLossFlow?.flow ?? 'NEUTRO',
    antiLossFlowActive: activeBinaryAnalysis?.antiLossFlow?.active ?? true,
    manipulationDetected: activeBinaryAnalysis?.antiLossFlow?.manipulationDetected ?? false,
    decision:
      activeBinaryAnalysis?.antiLossFlow?.decision ??
      (activeBinaryAnalysis?.direction === 'CALL' || activeBinaryAnalysis?.direction === 'PUT'
        ? activeBinaryAnalysis.direction
        : 'HOLD'),
    validationState:
      activeBinaryAnalysis?.antiLossFlow?.validationState ??
      (activeBinaryAnalysis?.direction === 'CALL' || activeBinaryAnalysis?.direction === 'PUT'
        ? 'APROVADA'
        : 'REJEITADA'),
    confirmationWindowState:
      activeBinaryAnalysis?.antiLossFlow?.confirmationWindowState ?? 'INATIVO',
    confirmationCandlesElapsed:
      activeBinaryAnalysis?.antiLossFlow?.confirmationCandlesElapsed ?? 0,
    moduleVotes: activeBinaryAnalysis?.moduleVotes ?? [],
    strengthWeakness: activeBinaryAnalysis?.strengthWeakness
      ? {
          structure: activeBinaryAnalysis.strengthWeakness.structure,
          candleStrength: activeBinaryAnalysis.strengthWeakness.candleStrength.classification,
          breakoutClass: activeBinaryAnalysis.strengthWeakness.breakoutClass,
          movementClass: activeBinaryAnalysis.strengthWeakness.movementClass,
          windowState: activeBinaryAnalysis.strengthWeakness.windowState,
          decision: activeBinaryAnalysis.strengthWeakness.decision,
          qualityScore: activeBinaryAnalysis.strengthWeakness.qualityScore,
          primaryReason: activeBinaryAnalysis.strengthWeakness.primaryReason,
          latestTerminalLine: (() => {
            const msgs = activeBinaryAnalysis.strengthWeakness.terminalMessages;
            const last = msgs[msgs.length - 1];
            return last
              ? `[${last.tag}] ${last.message}`
              : activeBinaryAnalysis.strengthWeakness.primaryReason;
          })(),
        }
      : undefined,
    asset: activeBinaryAssetName,
    confidenceScore: activeBinaryAnalysis?.confidenceScore ?? 0,
    technicalScore:
      activeBinaryAnalysis?.scoreEvaluation?.status === 'CALCULANDO'
        ? undefined
        : (activeBinaryAnalysis?.technicalScore ??
          activeBinaryAnalysis?.scoreEvaluation?.score ??
          (activeBinaryAnalysis ? activeBinaryAnalysis.confidenceScore : undefined)),
    scoreEvaluation: activeBinaryAnalysis?.scoreEvaluation,
    empiricalStats: activeBinaryAnalysis?.empiricalStats,
    autoEntryStatus: activeBinaryAnalysis?.autoEntryStatus ?? 'A ANALISAR',
    confirmedModules: activeBinaryAnalysis?.confirmedModules ?? [],
    conflictingModules: activeBinaryAnalysis?.conflictingModules ?? [],
    reason:
      activeBinaryAnalysis?.antiLossFlow?.reason ||
      'Motor Multi-Indicadores + Anti Loss Flow ativo.',
    steps: activeBinaryAnalysis?.antiLossFlow?.steps ?? [],
    checkedAt: activeBinaryAnalysis?.timestamp ?? snapshot.serverTimestampMs ?? Date.now(),
  };

  const activeScoreEvaluation = isForexMode
    ? activeForexAnalysis?.scoreEvaluation
    : (internalEngine.scoreEvaluation ?? activeBinaryAnalysis?.scoreEvaluation);

  const activeEmpiricalStats = isForexMode
    ? activeForexAnalysis?.empiricalStats
    : (internalEngine.empiricalStats ?? activeBinaryAnalysis?.empiricalStats);

  const hasAnyAnalysis = isForexMode
    ? Boolean(activeForexAnalysis)
    : Boolean(activeBinaryAnalysis || internalEngine.scoreEvaluation);

  const rawScoreStatus = activeScoreEvaluation?.status;
  const effectiveScoreStatus: 'CALCULANDO' | 'DADOS_DESATUALIZADOS' | 'VALIDO' =
    wsDisconnected
      ? 'DADOS_DESATUALIZADOS'
      : rawScoreStatus
        ? rawScoreStatus
        : !hasAnyAnalysis
          ? 'CALCULANDO'
          : isForexMode
            ? activeForexAnalysis?.dataFresh === false
              ? 'DADOS_DESATUALIZADOS'
              : 'VALIDO'
            : activeBinaryAnalysis?.dataFresh === false
              ? 'DADOS_DESATUALIZADOS'
              : 'VALIDO';

  const confluenceScoreValue: number | null =
    effectiveScoreStatus === 'CALCULANDO'
      ? null
      : (activeScoreEvaluation?.score ??
        (isForexMode
          ? (activeForexAnalysis?.technicalScore ?? activeForexAnalysis?.confidenceScore ?? null)
          : (internalEngine.technicalScore ?? null)));

  const confluenceScoreDisplay = confluenceScoreValue ?? 0;

  const rawDirectionDisplay = isForexMode ? displayForexDirection : displayBinaryDirection;
  const confluenceDirectionDisplay =
    rawDirectionDisplay === 'HOLD' || activeScoreEvaluation?.direction === 'SEM_DIRECAO'
      ? 'SEM DIREÇÃO'
      : rawDirectionDisplay;

  const confluenceConfirmedModules: string[] = isForexMode
    ? (activeForexAnalysis?.confirmedModules ?? activeForexAnalysis?.confirmations ?? [])
    : (internalEngine.confirmedModules ??
        activeBinaryAnalysis?.confirmedModules ??
        internalEngine.moduleVotes
          ?.filter((v) => v.vote !== 'HOLD' && (displayBinaryDirection === 'HOLD' || v.vote === displayBinaryDirection))
          .map((v) => v.moduleName) ??
        []);

  const confluenceConflictingModules: string[] = isForexMode
    ? (activeForexAnalysis?.conflictingModules ?? [])
    : (internalEngine.conflictingModules ??
        activeBinaryAnalysis?.conflictingModules ??
        []);

  const confluenceAutoStatus: string =
    effectiveScoreStatus === 'DADOS_DESATUALIZADOS'
      ? 'ENTRADA BLOQUEADA'
      : effectiveScoreStatus === 'CALCULANDO'
        ? 'A ANALISAR'
        : isForexMode
          ? openForexPositions.length > 0
            ? 'ENTRADA EXECUTADA'
            : (activeForexAnalysis?.autoEntryStatus ??
              (confluenceScoreValue !== null && confluenceScoreValue > 85 ? 'SINAL APROVADO' : 'A ANALISAR'))
          : activeTrades.length > 0 || internalEngine.executingTrade
            ? 'ENTRADA EXECUTADA'
            : (internalEngine.autoEntryStatus ??
              activeBinaryAnalysis?.autoEntryStatus ??
              (confluenceScoreValue !== null && confluenceScoreValue > 85 ? 'SINAL APROVADO' : 'A ANALISAR'));

  const confluenceBlockReason: string | null =
    wsDisconnected
      ? 'Ligação WebSocket interrompida — DADOS DESATUALIZADOS, novas entradas bloqueadas.'
      : effectiveScoreStatus === 'DADOS_DESATUALIZADOS'
        ? (activeScoreEvaluation?.invalidationReason ||
          'Velas desatualizadas ou incompletas — entrada bloqueada.')
        : effectiveScoreStatus === 'CALCULANDO'
          ? (activeScoreEvaluation?.invalidationReason ||
            'A recolher histórico inicial de velas para calcular pontuação.')
          : isForexMode
            ? (activeForexAnalysis?.entryBlockReason ??
              (!isRunning
                ? isPaused
                  ? 'Robô em PAUSA: novas entradas bloqueadas.'
                  : 'Robô INATIVO: aguarde iniciar o motor.'
                : confluenceScoreDisplay <= 85
                  ? `Pontuação técnica (${confluenceScoreDisplay}/100) <= 85 — entrada não autorizada.`
                  : null))
            : (internalEngine.entryBlockReason ??
              activeBinaryAnalysis?.entryBlockReason ??
              (confluenceScoreDisplay <= 85
                ? `Pontuação técnica (${confluenceScoreDisplay}/100) <= 85 — entrada não autorizada.`
                : null));

  const scoreUpdatedAtMs =
    activeScoreEvaluation?.updatedAt ??
    (isForexMode ? activeForexAnalysis?.timestamp : activeBinaryAnalysis?.timestamp) ??
    internalEngine.checkedAt ??
    null;

  const scoreEvolutionSteps = activeScoreEvaluation?.evolutionSteps ?? [];
  const scorePositiveReasons = activeScoreEvaluation?.positiveReasons ?? [];
  const scoreNegativeReasons = activeScoreEvaluation?.negativeReasons ?? [];
  const scoreFamilyBreakdown = activeScoreEvaluation?.familyBreakdown ?? [];

  const binarySwr = internalEngine.strengthWeakness;
  const forexSwr = activeForexAnalysis?.strengthWeakness
    ? {
        structure: activeForexAnalysis.strengthWeakness.structure,
        candleStrength: activeForexAnalysis.strengthWeakness.candleStrength.classification,
        breakoutClass: activeForexAnalysis.strengthWeakness.breakoutClass,
        movementClass: activeForexAnalysis.strengthWeakness.movementClass,
        windowState: activeForexAnalysis.strengthWeakness.windowState,
        decision: activeForexAnalysis.strengthWeakness.decision,
        qualityScore: activeForexAnalysis.strengthWeakness.qualityScore,
        primaryReason: activeForexAnalysis.strengthWeakness.primaryReason,
        latestTerminalLine: (() => {
          const msgs = activeForexAnalysis.strengthWeakness.terminalMessages;
          const last = msgs[msgs.length - 1];
          return last
            ? `[${last.tag}] ${last.message}`
            : activeForexAnalysis.strengthWeakness.primaryReason;
        })(),
      }
    : undefined;

  const regimeToneClass =
    internalEngine.regime === 'TENDÊNCIA DE ALTA'
      ? 'text-[#00FF91]'
      : internalEngine.regime === 'TENDÊNCIA DE BAIXA'
        ? 'text-[#FF4655]'
        : internalEngine.regime === 'VOLATILIDADE ANORMAL'
          ? 'text-[#FF4655]'
          : internalEngine.regime === 'MERCADO LATERAL'
            ? 'text-[#F5C451]'
            : 'text-[var(--theme-text-secondary)]';

  const voteTone = (vote: 'BULLISH' | 'BEARISH' | 'NEUTRAL') =>
    vote === 'BULLISH'
      ? 'text-[#00FF91]'
      : vote === 'BEARISH'
        ? 'text-[#FF4655]'
        : 'text-[var(--theme-text-secondary)]';

  const flowToneClass =
    internalEngine.manipulationDetected
      ? 'text-[#FF4655]'
      : internalEngine.flow === 'COMPRADOR'
        ? 'text-[#00FF91]'
        : internalEngine.flow === 'VENDEDOR'
          ? 'text-[#FF4655]'
          : 'text-[var(--theme-text-secondary)]';

  const decisionToneClass =
    internalEngine.decision === 'CALL'
      ? 'text-[#00FF91]'
      : internalEngine.decision === 'PUT'
        ? 'text-[#FF4655]'
        : 'text-[var(--theme-text-secondary)]';

  const validationToneClass =
    internalEngine.validationState === 'APROVADA'
      ? 'text-[#00FF91]'
      : internalEngine.manipulationDetected
        ? 'text-[#FF4655]'
        : 'text-[#F5C451]';

  const accountBadgeLabel =
    snapshot.accountMode === 'REAL'
      ? 'REAL'
      : snapshot.accountMode === 'TOURNAMENT'
        ? 'TORNEIO'
        : 'DEMO';

  const startBlockedByQuotexForex = isForexMode && snapshot.broker === 'QUOTEX';

  return (
    <div className="space-y-3.5">
      {/* Row 1: Unified Command Center (8 cols) + Compact 2x2 Control Pad (4 cols) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-3.5 items-stretch">
        {/* Left 8 cols: Bot HUD + Compact Parameter Strip */}
        <section
          aria-label="Estado e configuração do robô"
          className="xl:col-span-8 guany-auto-panel rounded-xl flex flex-col justify-between overflow-hidden"
        >
          {/* Compact Robot HUD Header */}
          <div className="p-4 sm:px-5 sm:py-4 flex flex-wrap items-center gap-4 border-b border-[var(--theme-accent-border-subtle)]">
            <GuanyBotAvatar status={botStatus} className="w-16 h-16 sm:w-20 sm:h-20" />

            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                  <h1 className="font-display text-lg sm:text-xl font-extrabold italic tracking-wide text-[var(--theme-text-primary)] whitespace-nowrap">
                    GUANY IQ BOT
                  </h1>

                  {/* Mercado Switcher (BINARY vs FOREX) — Estado único autoritativo no backend */}
                  <div
                    role="group"
                    aria-label="Selecionar mercado de trading"
                    className="inline-flex items-center p-0.5 rounded-lg bg-[var(--theme-bg-surface)] border"
                    style={{ borderColor: theme.borderSubtle }}
                  >
                    <button
                      type="button"
                      disabled={!isAllStopped || actionBusy}
                      onClick={() =>
                        onSelectMarket
                          ? onSelectMarket('BINARY')
                          : onUpdateConfig(
                              { selectedMarket: 'BINARY', tradingMode: 'BINARY', preferredStrategy: 'AUTO' },
                              'Mercado alterado para Opções Binárias (A Lógica do Preço).',
                            )
                      }
                      style={
                        !isForexMode
                          ? { backgroundColor: theme.buttonStartBg, color: theme.buttonStartText }
                          : undefined
                      }
                      className={`px-2.5 py-1 rounded-md font-mono text-[11px] font-bold transition-colors disabled:opacity-60 whitespace-nowrap ${
                        !isForexMode
                          ? ''
                          : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                      }`}
                    >
                      Opções Binárias
                    </button>
                    <button
                      type="button"
                      disabled={!isAllStopped || actionBusy}
                      onClick={() =>
                        onSelectMarket
                          ? onSelectMarket('FOREX')
                          : onUpdateConfig(
                              { selectedMarket: 'FOREX', tradingMode: 'FOREX', preferredStrategy: 'AUTO' },
                              'Mercado alterado para Forex CFD (SMC & Wyckoff).',
                            )
                      }
                      style={
                        isForexMode
                          ? { backgroundColor: theme.buttonStartBg, color: theme.buttonStartText }
                          : undefined
                      }
                      className={`px-2.5 py-1 rounded-md font-mono text-[11px] font-bold transition-colors disabled:opacity-60 whitespace-nowrap ${
                        isForexMode
                          ? ''
                          : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                      }`}
                    >
                      Forex CFD
                    </button>
                  </div>
                </div>

                <span className="font-mono text-[11px] text-[var(--theme-text-secondary)] tabular-nums whitespace-nowrap">
                  {isForexMode
                    ? `${cfdOpenCount} CFDs abertos · ${brokerLabel}`
                    : `${playableOpenCount} ativos abertos · ${brokerLabel}`}
                </span>
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <span
                  className={`font-display text-base sm:text-lg font-extrabold tracking-wide whitespace-nowrap ${
                    engineStatusDisplay.tone === 'green'
                      ? 'text-[#00FF91]'
                      : engineStatusDisplay.tone === 'yellow'
                        ? 'text-[#F5C451]'
                        : engineStatusDisplay.tone === 'red'
                          ? 'text-[#FF4655]'
                          : 'text-[var(--theme-text-primary)]'
                  }`}
                >
                  {engineStatusDisplay.label}
                </span>
                <span className="text-[var(--theme-border-muted)]" aria-hidden="true">
                  ·
                </span>
                <div className="flex items-center gap-1.5 text-xs text-[var(--theme-text-primary)]/90 min-w-0">
                  <Activity
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isRunning
                        ? 'text-[#00FF91]'
                        : isPaused
                          ? 'text-[#F5C451]'
                          : botStatus === 'EMERGENCY_STOP'
                            ? 'text-[#FF4655]'
                            : 'text-[var(--theme-text-secondary)]'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="truncate" title={engineStatusDisplay.message}>
                    {engineStatusDisplay.message}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Compact 6-Parameter Operational Strip */}
          <div className="p-4 sm:px-5 sm:py-3.5 space-y-3">
            {isForexMode ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 items-end">
                {/* 1. Volume / Risco Forex */}
                <div className="min-w-0">
                  <label
                    htmlFor="auto-fx-vol-input"
                    className="block text-[11px] font-mono text-[var(--theme-text-secondary)] mb-1 truncate"
                  >
                    {fxCfg.volumeMode === 'FIXED' ? `Volume (${currency})` : 'Risco (%)'}
                  </label>
                  <input
                    id="auto-fx-vol-input"
                    type="number"
                    min={fxCfg.volumeMode === 'FIXED' ? 1 : 0.25}
                    max={fxCfg.volumeMode === 'FIXED' ? undefined : 10}
                    step={fxCfg.volumeMode === 'FIXED' ? '1' : '0.25'}
                    disabled={!isAllStopped || actionBusy}
                    value={fxVolInput}
                    onChange={(e) => setFxVolInput(e.target.value)}
                    onBlur={commitFxVol}
                    className="w-full h-9 px-2.5 text-sm font-mono font-bold tabular-nums text-[var(--theme-text-primary)] bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)] rounded-lg focus:outline-none focus:border-[var(--theme-accent-primary)] disabled:opacity-55"
                  />
                </div>

                {/* 2. Meta Diária Forex */}
                <div className="min-w-0">
                  <label
                    htmlFor="auto-fx-goal-input"
                    className="block text-[11px] font-mono text-[var(--theme-text-secondary)] mb-1 truncate"
                  >
                    Meta ({currency})
                  </label>
                  <input
                    id="auto-fx-goal-input"
                    type="number"
                    min={1}
                    step="1"
                    disabled={!isAllStopped || actionBusy}
                    value={fxGoalInput}
                    onChange={(e) => setFxGoalInput(e.target.value)}
                    onBlur={commitFxGoal}
                    style={{ color: theme.textAccent }}
                    className="w-full h-9 px-2.5 text-sm font-mono font-bold tabular-nums bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)] rounded-lg focus:outline-none focus:border-[var(--theme-accent-primary)] disabled:opacity-55"
                  />
                </div>

                {/* 3. Stop Loss Diário Forex */}
                <div className="min-w-0">
                  <label
                    htmlFor="auto-fx-loss-input"
                    className="block text-[11px] font-mono text-[var(--theme-text-secondary)] mb-1 truncate"
                  >
                    Stop Loss ({currency})
                  </label>
                  <input
                    id="auto-fx-loss-input"
                    type="number"
                    min={1}
                    step="1"
                    disabled={!isAllStopped || actionBusy}
                    value={fxLossInput}
                    onChange={(e) => setFxLossInput(e.target.value)}
                    onBlur={commitFxLoss}
                    className="w-full h-9 px-2.5 text-sm font-mono font-bold tabular-nums text-[#FF4655] bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)] rounded-lg focus:outline-none focus:border-[#FF4655]/70 disabled:opacity-55"
                  />
                </div>

                {/* 4. Timeframe Forex */}
                <div className="min-w-0">
                  <label
                    htmlFor="auto-fx-tf-select"
                    className="block text-[11px] font-mono text-[var(--theme-text-secondary)] mb-1 truncate"
                  >
                    Timeframe
                  </label>
                  <select
                    id="auto-fx-tf-select"
                    disabled={!isAllStopped || actionBusy}
                    value={fxCfg.timeframeSeconds}
                    onChange={(e) =>
                      onUpdateConfig({
                        forexConfig: { ...fxCfg, timeframeSeconds: Number(e.target.value) },
                      })
                    }
                    style={{ color: theme.textAccent }}
                    className="w-full h-9 px-2 text-xs font-mono font-bold bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)] rounded-lg focus:outline-none focus:border-[var(--theme-accent-primary)] disabled:opacity-55"
                  >
                    {FOREX_TIMEFRAMES.map((tf) => (
                      <option key={tf.seconds} value={tf.seconds}>
                        {tf.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* 5. Tipo de Conta */}
                <div className="min-w-0">
                  <span className="block text-[11px] font-mono text-[var(--theme-text-secondary)] mb-1 truncate">
                    Conta
                  </span>
                  <div className="flex items-center gap-1 h-9 p-0.5 rounded-lg bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)]">
                    <button
                      type="button"
                      disabled={!isAllStopped || actionBusy}
                      onClick={() => onSwitchAccount('PRACTICE')}
                      style={
                        snapshot.accountMode === 'PRACTICE'
                          ? { backgroundColor: theme.accentSoftStrong, color: theme.textAccent }
                          : undefined
                      }
                      className={`flex-1 h-full px-1.5 rounded-md font-mono text-[11px] font-bold transition-colors disabled:opacity-55 whitespace-nowrap ${
                        snapshot.accountMode === 'PRACTICE'
                          ? ''
                          : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                      }`}
                    >
                      DEMO
                    </button>
                    <button
                      type="button"
                      disabled={!isAllStopped || actionBusy}
                      onClick={() => onSwitchAccount('REAL')}
                      className={`flex-1 h-full px-1.5 rounded-md font-mono text-[11px] font-bold transition-colors disabled:opacity-55 whitespace-nowrap ${
                        snapshot.accountMode === 'REAL'
                          ? 'bg-[#FF4655]/20 text-[#FF4655]'
                          : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                      }`}
                    >
                      REAL
                    </button>
                    {tournamentBalances.length > 0 && (
                      <button
                        type="button"
                        disabled={!isAllStopped || actionBusy}
                        onClick={() =>
                          onSwitchAccount('TOURNAMENT', tournamentBalances[0]?.id)
                        }
                        title="Conta de Torneio"
                        className={`h-full px-1.5 rounded-md font-mono text-[10px] font-bold transition-colors disabled:opacity-55 whitespace-nowrap ${
                          snapshot.accountMode === 'TOURNAMENT'
                            ? 'bg-[#F5C451]/20 text-[#F5C451]'
                            : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                        }`}
                      >
                        TORN
                      </button>
                    )}
                  </div>
                </div>

                {/* 6. Alavancagem */}
                <div className="min-w-0">
                  <label
                    htmlFor="auto-fx-lev-select"
                    className="block text-[11px] font-mono text-[var(--theme-text-secondary)] mb-1 truncate"
                  >
                    Alavancagem
                  </label>
                  <select
                    id="auto-fx-lev-select"
                    disabled={!isAllStopped || actionBusy}
                    value={fxCfg.leverage}
                    onChange={(e) =>
                      onUpdateConfig({
                        forexConfig: { ...fxCfg, leverage: Number(e.target.value) },
                      })
                    }
                    style={{ color: theme.textAccent }}
                    className="w-full h-9 px-2 text-xs font-mono font-bold bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)] rounded-lg focus:outline-none focus:border-[var(--theme-accent-primary)] disabled:opacity-55"
                  >
                    {[10, 25, 50, 100, 200, 300, 500].map((lev) => (
                      <option key={lev} value={lev}>
                        {lev}x (R:R 1:{fxCfg.takeProfitRiskReward})
                      </option>
                    ))}
                    {![10, 25, 50, 100, 200, 300, 500].includes(fxCfg.leverage) && (
                      <option value={fxCfg.leverage}>{fxCfg.leverage}x</option>
                    )}
                  </select>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 items-end">
                {/* 1. Valor de Entrada */}
                <div className="min-w-0">
                  <label
                    htmlFor="auto-stake-input"
                    className="block text-[11px] font-mono text-[var(--theme-text-secondary)] mb-1 truncate"
                  >
                    Entrada ({currency})
                  </label>
                  <input
                    id="auto-stake-input"
                    type="number"
                    min={1}
                    step="0.5"
                    disabled={!isAllStopped || actionBusy}
                    value={stakeInput}
                    onChange={(e) => setStakeInput(e.target.value)}
                    onBlur={commitStake}
                    className="w-full h-9 px-2.5 text-sm font-mono font-bold tabular-nums text-[var(--theme-text-primary)] bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)] rounded-lg focus:outline-none focus:border-[var(--theme-accent-primary)] disabled:opacity-55"
                  />
                </div>

                {/* 2. Meta Financeira */}
                <div className="min-w-0">
                  <label
                    htmlFor="auto-goal-input"
                    className="block text-[11px] font-mono text-[var(--theme-text-secondary)] mb-1 truncate"
                  >
                    Meta ({currency})
                  </label>
                  <input
                    id="auto-goal-input"
                    type="number"
                    min={1}
                    step="1"
                    disabled={!isAllStopped || actionBusy}
                    value={goalInput}
                    onChange={(e) => setGoalInput(e.target.value)}
                    onBlur={commitGoal}
                    style={{ color: theme.textAccent }}
                    className="w-full h-9 px-2.5 text-sm font-mono font-bold tabular-nums bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)] rounded-lg focus:outline-none focus:border-[var(--theme-accent-primary)] disabled:opacity-55"
                  />
                </div>

                {/* 3. Stop Loss */}
                <div className="min-w-0">
                  <label
                    htmlFor="auto-loss-input"
                    className="block text-[11px] font-mono text-[var(--theme-text-secondary)] mb-1 truncate"
                  >
                    Stop Loss ({currency})
                  </label>
                  <input
                    id="auto-loss-input"
                    type="number"
                    min={1}
                    step="1"
                    disabled={!isAllStopped || actionBusy}
                    value={lossInput}
                    onChange={(e) => setLossInput(e.target.value)}
                    onBlur={commitLoss}
                    className="w-full h-9 px-2.5 text-sm font-mono font-bold tabular-nums text-[#FF4655] bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)] rounded-lg focus:outline-none focus:border-[#FF4655]/70 disabled:opacity-55"
                  />
                </div>

                {/* 4. Expiração Fixa */}
                <div className="min-w-0">
                  <label
                    htmlFor="auto-expiration-select"
                    className="block text-[11px] font-mono text-[var(--theme-text-secondary)] mb-1 truncate"
                  >
                    Expiração
                  </label>
                  <select
                    id="auto-expiration-select"
                    disabled={!isAllStopped || actionBusy}
                    value={snapshot.config.durationMinutes}
                    title={!isAllStopped ? 'Pare o robô para alterar a expiração.' : undefined}
                    onChange={(e) => onRequestExpirationChange(Number(e.target.value))}
                    style={{ color: theme.textAccent }}
                    className="w-full h-9 px-2 text-xs font-mono font-bold bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)] rounded-lg focus:outline-none focus:border-[var(--theme-accent-primary)] disabled:opacity-55"
                  >
                    {FIXED_EXPIRATIONS.map((exp) => (
                      <option key={exp.minutes} value={exp.minutes}>
                        {exp.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* 5. Tipo de Conta */}
                <div className="min-w-0">
                  <span className="block text-[11px] font-mono text-[var(--theme-text-secondary)] mb-1 truncate">
                    Conta
                  </span>
                  <div className="flex items-center gap-1 h-9 p-0.5 rounded-lg bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)]">
                    <button
                      type="button"
                      disabled={!isAllStopped || actionBusy}
                      onClick={() => onSwitchAccount('PRACTICE')}
                      style={
                        snapshot.accountMode === 'PRACTICE'
                          ? { backgroundColor: theme.accentSoftStrong, color: theme.textAccent }
                          : undefined
                      }
                      className={`flex-1 h-full px-1.5 rounded-md font-mono text-[11px] font-bold transition-colors disabled:opacity-55 whitespace-nowrap ${
                        snapshot.accountMode === 'PRACTICE'
                          ? ''
                          : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                      }`}
                    >
                      DEMO
                    </button>
                    <button
                      type="button"
                      disabled={!isAllStopped || actionBusy}
                      onClick={() => onSwitchAccount('REAL')}
                      className={`flex-1 h-full px-1.5 rounded-md font-mono text-[11px] font-bold transition-colors disabled:opacity-55 whitespace-nowrap ${
                        snapshot.accountMode === 'REAL'
                          ? 'bg-[#FF4655]/20 text-[#FF4655]'
                          : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                      }`}
                    >
                      REAL
                    </button>
                    {tournamentBalances.length > 0 && (
                      <button
                        type="button"
                        disabled={!isAllStopped || actionBusy}
                        onClick={() =>
                          onSwitchAccount('TOURNAMENT', tournamentBalances[0]?.id)
                        }
                        title="Conta de Torneio"
                        className={`h-full px-1.5 rounded-md font-mono text-[10px] font-bold transition-colors disabled:opacity-55 whitespace-nowrap ${
                          snapshot.accountMode === 'TOURNAMENT'
                            ? 'bg-[#F5C451]/20 text-[#F5C451]'
                            : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                        }`}
                      >
                        TORN
                      </button>
                    )}
                  </div>
                </div>

                {/* 6. Confirmação de Entrada */}
                <div className="min-w-0">
                  <span className="block text-[11px] font-mono text-[var(--theme-text-secondary)] mb-1 truncate">
                    Confirmação
                  </span>
                  <div className="flex items-center gap-1 h-9 p-0.5 rounded-lg bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)]">
                    <button
                      type="button"
                      disabled={!isAllStopped || actionBusy}
                      onClick={() =>
                        onUpdateConfig(
                          { requireEntryConfirmation: false },
                          'Confirmação manual de entrada desativada.',
                        )
                      }
                      style={
                        !snapshot.config.requireEntryConfirmation
                          ? { backgroundColor: theme.accentSoftStrong, color: theme.textAccent }
                          : undefined
                      }
                      className={`flex-1 h-full px-1.5 rounded-md font-mono text-[11px] font-bold transition-colors disabled:opacity-55 whitespace-nowrap ${
                        !snapshot.config.requireEntryConfirmation
                          ? ''
                          : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                      }`}
                    >
                      Auto
                    </button>
                    <button
                      type="button"
                      disabled={!isAllStopped || actionBusy}
                      onClick={() =>
                        onUpdateConfig(
                          { requireEntryConfirmation: true },
                          'Confirmação manual de entrada ativada.',
                        )
                      }
                      style={
                        snapshot.config.requireEntryConfirmation
                          ? { backgroundColor: theme.accentSoftStrong, color: theme.textAccent }
                          : undefined
                      }
                      className={`flex-1 h-full px-1.5 rounded-md font-mono text-[11px] font-bold transition-colors disabled:opacity-55 whitespace-nowrap ${
                        snapshot.config.requireEntryConfirmation
                          ? ''
                          : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                      }`}
                    >
                      Manual
                    </button>
                  </div>
                </div>
              </div>
            )}

            {!isAllStopped && (
              <div className="flex items-center gap-1.5 text-[11px] font-mono text-[#F5C451]">
                <Lock className="w-3 h-3 shrink-0" />
                <span>Parâmetros bloqueados durante a sessão — pare o robô para alterar.</span>
              </div>
            )}

            {isForexMode && snapshot.broker === 'QUOTEX' && (
              <div
                role="alert"
                className="pt-2 border-t border-[#FF4655]/25 flex items-center gap-2 text-xs text-[#FF8A94]"
              >
                <ShieldAlert className="w-4 h-4 text-[#FF4655] shrink-0" />
                <span>
                  A Quotex suporta exclusivamente Opções Binárias. Operações Forex CFD não são simuladas; selecione Opções Binárias ou ligue uma conta IQ Option com CFDs ativos.
                </span>
              </div>
            )}

            {isForexMode && snapshot.broker !== 'QUOTEX' && cfdOpenCount === 0 && (
              <div
                role="status"
                className="pt-2 border-t border-[#F5C451]/20 flex items-center gap-2 text-xs text-[#F5C451]"
              >
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>
                  Nenhum instrumento Forex CFD confirmado pela {brokerLabel} neste momento. O motor nunca simula posições CFD sem suporte real da corretora.
                </span>
              </div>
            )}

            {!isForexMode && playableOpenCount === 0 && (
              <div
                role="status"
                className="pt-2 border-t border-[#F5C451]/20 flex items-center gap-2 text-xs text-[#F5C451]"
              >
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>
                  Nenhum instrumento aberto confirmado pela {brokerLabel} neste momento. O motor retomará automaticamente quando mercados abrirem.
                </span>
              </div>
            )}

            {snapshot.riskStats.criticalIntegrityError && (
              <div
                role="alert"
                className="pt-2 border-t border-[#FF4655]/35 flex items-center gap-2 text-xs text-[#FF8A94]"
              >
                <ShieldAlert className="w-4 h-4 text-[#FF4655] shrink-0" />
                <span>
                  <strong>Bloqueio de Integridade:</strong> {snapshot.riskStats.criticalIntegrityError}
                </span>
              </div>
            )}

            {(snapshot.riskStats.pausedByConsecutiveLosses ||
              snapshot.riskStats.consecutiveLosses >= snapshot.config.maxConsecutiveLosses) && (
              <div
                role="alert"
                className="pt-2 border-t border-[#F5C451]/35 flex flex-wrap items-center justify-between gap-2 text-xs text-[#F5C451]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>
                    <strong>
                      Pausa automática por perdas consecutivas ({snapshot.riskStats.consecutiveLosses}/
                      {snapshot.config.maxConsecutiveLosses}):
                    </strong>{' '}
                    {snapshot.riskStats.consecutiveLossPauseReason ||
                      'Novas entradas bloqueadas por segurança.'}{' '}
                    Clique em <strong>{isPaused ? 'RETOMAR' : 'INICIAR'}</strong> para reiniciar a sequência manualmente.
                  </span>
                </div>
              </div>
            )}

            {isRunning && snapshot.syncStatus?.entrySyncReady === false && snapshot.syncStatus?.entryBlockReason && (
              <div
                role="status"
                className="pt-2 border-t border-[#F5C451]/25 flex items-center gap-2 text-xs text-[#F5C451]"
              >
                <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
                <span>
                  <strong>Entradas bloqueadas pela sincronização:</strong> {snapshot.syncStatus.entryBlockReason}
                </span>
              </div>
            )}
          </div>
        </section>

        {/* Right 4 cols: Compact 2x2 Control Pad + Goal Bar */}
        <aside
          aria-label="Controlo do robô"
          className="xl:col-span-4 guany-auto-panel rounded-xl p-4 sm:px-5 sm:py-4 flex flex-col justify-between gap-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Zap className="w-4 h-4" style={{ color: theme.accentNeon }} aria-hidden="true" />
              <h2 className="font-display text-sm font-bold tracking-wide text-[var(--theme-text-primary)]">
                {isForexMode ? 'Controlo Forex CFD' : 'Controlo Binárias'}
              </h2>
            </div>
            <span className="font-mono text-[11px] text-[var(--theme-text-secondary)] whitespace-nowrap">
              {isForexMode
                ? executionSnapshot?.executionId
                  ? `#${executionSnapshot.executionId.slice(0, 8)} · ${operationalState}`
                  : `${operationalState} · ${fxCfg.leverage}x`
                : galeState?.enabled
                  ? `Gale G${galeState.currentLevel}/${galeState.maxLevels} · Próx ${galeState.nextStake.toFixed(2)} ${currency}`
                  : `Gale DESLIGADO · Fixa ${snapshot.config.stakeAmount.toFixed(2)} ${currency}`}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={
                actionBusy ||
                isRunning ||
                operationalState === 'PAUSING' ||
                operationalState === 'STOPPING'
              }
              onClick={() =>
                onStartAutonomous({
                  tradingMode,
                  stakeAmount: isForexMode ? parsedFxVol : parsedStake,
                  dailyProfitTarget: isForexMode ? parsedFxGoal : parsedGoal,
                })
              }
              style={{
                backgroundColor: theme.buttonStartBg,
                color: theme.buttonStartText,
                boxShadow: `0 0 18px ${theme.glowColor}`,
              }}
              className="min-h-[44px] px-3 py-2 rounded-lg hover:brightness-110 disabled:opacity-45 font-display font-extrabold text-xs tracking-wide flex items-center justify-center gap-2 transition-all"
            >
              <Play className="w-3.5 h-3.5 fill-current shrink-0" />
              <span className="whitespace-nowrap">
                {operationalState === 'STARTING'
                  ? 'A INICIAR...'
                  : operationalState === 'PAUSED'
                    ? 'RETOMAR'
                    : 'INICIAR'}
              </span>
            </button>

            <button
              type="button"
              disabled={actionBusy || operationalState !== 'RUNNING'}
              onClick={() => onControlBot('pause', tradingMode)}
              className="min-h-[44px] px-3 py-2 rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] hover:border-[#F5C451]/60 hover:text-[#F5C451] disabled:opacity-45 text-[var(--theme-text-primary)] font-display font-bold text-xs tracking-wide flex items-center justify-center gap-2"
            >
              <Pause className="w-3.5 h-3.5 fill-current shrink-0" />
              <span className="whitespace-nowrap">PAUSAR</span>
            </button>

            <button
              type="button"
              disabled={
                actionBusy ||
                operationalState === 'STOPPED' ||
                operationalState === 'ERROR' ||
                operationalState === 'STOPPING'
              }
              onClick={() => onControlBot('stop', tradingMode)}
              className="min-h-[44px] px-3 py-2 rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] hover:border-[var(--theme-accent-border)] disabled:opacity-45 text-[var(--theme-text-primary)] font-display font-bold text-xs tracking-wide flex items-center justify-center gap-2"
            >
              <Square className="w-3 h-3 fill-current shrink-0" />
              <span className="whitespace-nowrap">PARAR</span>
            </button>

            <button
              type="button"
              disabled={actionBusy}
              onClick={() => onControlBot('emergency_stop', tradingMode)}
              className="min-h-[44px] px-3 py-2 rounded-lg border border-[#FF4655]/55 bg-[#29090d] hover:bg-[#3a0d13] disabled:opacity-50 text-[#FF8A94] font-display font-extrabold text-xs tracking-wide flex items-center justify-center gap-2"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-[#FF4655] shrink-0" />
              <span className="whitespace-nowrap text-[#FF6B77]">EMERGÊNCIA</span>
            </button>
          </div>
          {startBlockedByQuotexForex && (
            <p className="text-[10px] font-mono text-[#FF8A94]">
              Quotex sem suporte Forex CFD: iniciar aqui colocará o motor em ERROR sem reverter para Binárias.
            </p>
          )}
          {!isRunning && (executionSnapshot?.openOperationsCount ?? 0) > 0 && (
            <p className="text-[10px] font-mono text-[#F5C451]">
              {executionSnapshot?.openOperationsCount} operação(ões) aberta(s) permanecem acompanhadas na corretora.
            </p>
          )}

          {/* Goal Progress integrated cleanly */}
          <div className="pt-1 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[var(--theme-text-secondary)] tabular-nums">
              <span className="truncate">
                {isForexMode
                  ? `Meta Forex: ${fxStats.totalTradesToday} ordens hoje`
                  : `Meta: ${completedTradesCount} ops · ${opportunitiesAnalyzedCount} análises`}
              </span>
              <span className="font-semibold shrink-0" style={{ color: theme.textAccent }}>
                {goalProgressPct.toFixed(0)}%
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-[var(--theme-bg-surface)] overflow-hidden">
              <div
                className="h-full transition-all duration-300"
                style={{ width: `${goalProgressPct}%`, backgroundColor: theme.accentNeon }}
              />
            </div>
          </div>
        </aside>
      </div>

      {/* Row 2: Unified Financial KPIs + Live Engine Strip */}
      <section
        aria-label="Resumo da sessão e motor"
        className="guany-auto-panel rounded-xl overflow-hidden"
      >
        {isForexMode ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-px bg-[var(--theme-border-muted)]">
            <div className="bg-[var(--theme-bg-panel)] px-4 py-3">
              <div className="flex items-center justify-between gap-1">
                <span className="block text-[11px] text-[var(--theme-text-secondary)]">Saldo Atual</span>
                {syncHealth.balanceLabel && (
                  <span className="font-mono text-[9px] font-bold text-[#F5C451] whitespace-nowrap">
                    {syncHealth.balanceLabel}
                  </span>
                )}
              </div>
              <span className="font-mono text-base font-extrabold text-[var(--theme-text-primary)] tabular-nums mt-0.5 block">
                {snapshot.activeBalance
                  ? `${snapshot.activeBalance.amount.toFixed(2)} ${currency}`
                  : '—'}
              </span>
              <span className="font-mono text-[10px] text-[var(--theme-text-secondary)] tabular-nums">
                Disp: {availableBalance.toFixed(2)} {currency}
              </span>
            </div>

            <div className="bg-[var(--theme-bg-panel)] px-4 py-3">
              <span className="block text-[11px] text-[var(--theme-text-secondary)]">Margem / Flutuante</span>
              <span className="font-mono text-base font-extrabold text-[var(--theme-text-primary)] tabular-nums mt-0.5 block">
                {fxOpenMargin.toFixed(2)} {currency}
              </span>
              <span
                className={`font-mono text-[10px] tabular-nums ${
                  fxOpenUnrealized > 0
                    ? 'text-[#00FF91]'
                    : fxOpenUnrealized < 0
                      ? 'text-[#FF4655]'
                      : 'text-[var(--theme-text-secondary)]'
                }`}
              >
                Flut: {fxOpenUnrealized >= 0 ? '+' : ''}
                {fxOpenUnrealized.toFixed(2)} {currency}
              </span>
            </div>

            <div className="bg-[var(--theme-bg-panel)] px-4 py-3">
              <span className="block text-[11px] text-[var(--theme-text-secondary)]">Lucro Forex</span>
              <span className="font-mono text-base font-extrabold text-[#00FF91] tabular-nums mt-0.5 block">
                +{fxGrossProfit.toFixed(2)} {currency}
              </span>
              <span className="font-mono text-[10px] text-[var(--theme-text-secondary)] tabular-nums">
                Líquido hoje: {fxDailyPnl >= 0 ? '+' : ''}
                {fxDailyPnl.toFixed(2)} {currency}
              </span>
            </div>

            <div className="bg-[var(--theme-bg-panel)] px-4 py-3">
              <span className="block text-[11px] text-[var(--theme-text-secondary)]">Prejuízo Forex</span>
              <span
                className={`font-mono text-base font-extrabold tabular-nums mt-0.5 block ${
                  fxGrossLoss > 0 ? 'text-[#FF4655]' : 'text-[var(--theme-text-secondary)]'
                }`}
              >
                -{fxGrossLoss.toFixed(2)} {currency}
              </span>
              <span className="font-mono text-[10px] text-[var(--theme-text-secondary)] tabular-nums">
                SL ATR {fxCfg.stopLossAtrMultiplier}x · R:R 1:{fxCfg.takeProfitRiskReward}
              </span>
            </div>

            <div className="bg-[var(--theme-bg-panel)] px-4 py-3">
              <span className="block text-[11px] text-[var(--theme-text-secondary)]">Posições / Acerto</span>
              <div className="flex items-baseline gap-1.5 mt-0.5">
                <span className="font-mono text-base font-extrabold tabular-nums" style={{ color: theme.textAccent }}>
                  {openForexPositions.length}
                </span>
                <span className="font-mono text-xs text-[var(--theme-text-secondary)] tabular-nums">
                  · {fxWinRate.toFixed(1)}%
                </span>
              </div>
              <span className="font-mono text-[10px] text-[var(--theme-text-secondary)] tabular-nums">
                {fxWins}V / {fxLosses}D · Meta +{fxCfg.dailyProfitTarget.toFixed(0)}
              </span>
            </div>

            <div className="bg-[var(--theme-bg-panel)] px-4 py-3">
              <span className="block text-[11px] text-[var(--theme-text-secondary)]">Última Posição</span>
              {lastForexPos ? (
                <>
                  <span
                    className={`font-mono text-sm font-extrabold tabular-nums mt-0.5 block truncate ${
                      lastForexPos.status === 'OPEN'
                        ? 'text-[var(--theme-accent-text)]'
                        : lastForexPos.realizedPnl > 0
                          ? 'text-[#00FF91]'
                          : lastForexPos.realizedPnl < 0 || lastForexPos.status === 'REJECTED'
                            ? 'text-[#FF4655]'
                            : 'text-[var(--theme-text-primary)]'
                    }`}
                  >
                    {lastForexPos.asset} ·{' '}
                    {lastForexPos.status === 'OPEN'
                      ? 'Aberta'
                      : lastForexPos.status === 'REJECTED'
                        ? 'Rejeitada'
                        : `${lastForexPos.realizedPnl >= 0 ? '+' : ''}${lastForexPos.realizedPnl.toFixed(2)}`}
                  </span>
                  <span className="font-mono text-[10px] text-[var(--theme-text-secondary)] tabular-nums block truncate">
                    #{lastForexPos.brokerPositionId || lastForexPos.brokerOrderId || '—'} ·{' '}
                    {lastForexPos.direction}
                  </span>
                </>
              ) : (
                <span className="font-mono text-xs text-[var(--theme-text-secondary)] mt-1 block">
                  Sem registos ({accountBadgeLabel})
                </span>
              )}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-px bg-[var(--theme-border-muted)]">
            <div className="bg-[var(--theme-bg-panel)] px-4 py-3">
              <div className="flex items-center justify-between gap-1">
                <span className="block text-[11px] text-[var(--theme-text-secondary)]">Saldo Atual</span>
                {syncHealth.balanceLabel && (
                  <span className="font-mono text-[9px] font-bold text-[#F5C451] whitespace-nowrap">
                    {syncHealth.balanceLabel}
                  </span>
                )}
              </div>
              <span className="font-mono text-base font-extrabold text-[var(--theme-text-primary)] tabular-nums mt-0.5 block">
                {snapshot.activeBalance
                  ? `${snapshot.activeBalance.amount.toFixed(2)} ${currency}`
                  : '—'}
              </span>
              <span className="font-mono text-[10px] text-[var(--theme-text-secondary)] tabular-nums">
                Disp: {availableBalance.toFixed(2)} {currency}
              </span>
            </div>

            <div className="bg-[var(--theme-bg-panel)] px-4 py-3">
              <span className="block text-[11px] text-[var(--theme-text-secondary)]">Valor Investido</span>
              <span className="font-mono text-base font-extrabold text-[var(--theme-text-primary)] tabular-nums mt-0.5 block">
                {investedSession.toFixed(2)} {currency}
              </span>
              <span className="font-mono text-[10px] text-[var(--theme-text-secondary)] tabular-nums">
                Em aberto: {openExposureAmount.toFixed(2)} {currency}
              </span>
            </div>

            <div className="bg-[var(--theme-bg-panel)] px-4 py-3">
              <div className="flex items-center justify-between gap-1">
                <span className="block text-[11px] text-[var(--theme-text-secondary)]">Lucro da Sessão</span>
                {sessionGoalReached && (
                  <span className="font-mono text-[10px] font-bold text-[#00FF91] whitespace-nowrap">
                    META ATINGIDA
                  </span>
                )}
              </div>
              <span className="font-mono text-base font-extrabold text-[#00FF91] tabular-nums mt-0.5 block">
                +{sessionGrossProfit.toFixed(2)} {currency}
              </span>
              <span className="font-mono text-[10px] text-[var(--theme-text-secondary)] tabular-nums">
                Líquido: {sessionProfit > 0 ? '+' : ''}
                {sessionProfit.toFixed(2)} {currency}
              </span>
            </div>

            <div className="bg-[var(--theme-bg-panel)] px-4 py-3">
              <span className="block text-[11px] text-[var(--theme-text-secondary)]">Prejuízo da Sessão</span>
              <span
                className={`font-mono text-base font-extrabold tabular-nums mt-0.5 block ${
                  sessionGrossLoss > 0 ? 'text-[#FF4655]' : 'text-[var(--theme-text-secondary)]'
                }`}
              >
                -{sessionGrossLoss.toFixed(2)} {currency}
              </span>
              <span className="font-mono text-[10px] text-[var(--theme-text-secondary)] tabular-nums">
                Acum: {cumulativeProfitLoss >= 0 ? '+' : ''}
                {cumulativeProfitLoss.toFixed(2)} {currency}
              </span>
            </div>

            <div className="bg-[var(--theme-bg-panel)] px-4 py-3">
              <span className="block text-[11px] text-[var(--theme-text-secondary)]">Abertas / Acerto</span>
              <div className="flex items-baseline gap-1.5 mt-0.5">
                <span className="font-mono text-base font-extrabold tabular-nums" style={{ color: theme.textAccent }}>
                  {activeTrades.length}
                </span>
                <span className="font-mono text-xs text-[var(--theme-text-secondary)] tabular-nums">
                  · {overallWinRate.toFixed(1)}%
                </span>
              </div>
              <span className="font-mono text-[10px] text-[var(--theme-text-secondary)] tabular-nums">
                {winsCount}V / {lossesCount}D · Meta +{snapshot.config.dailyProfitTarget.toFixed(0)}
              </span>
            </div>

            <div className="bg-[var(--theme-bg-panel)] px-4 py-3">
              <span className="block text-[11px] text-[var(--theme-text-secondary)]">Última Operação</span>
              {lastTrade && lastTrade.status !== 'REJECTED' ? (
                <>
                  <span
                    className={`font-mono text-sm font-extrabold tabular-nums mt-0.5 block truncate ${
                      lastTrade.status === 'WIN'
                        ? 'text-[#00FF91]'
                        : lastTrade.status === 'LOSS'
                          ? 'text-[#FF4655]'
                          : 'text-[var(--theme-text-primary)]'
                    }`}
                  >
                    {lastTrade.asset} ·{' '}
                    {lastTrade.status === 'WIN' || lastTrade.status === 'LOSS' || lastTrade.status === 'EQUAL'
                      ? `${lastTrade.profit >= 0 ? '+' : ''}${lastTrade.profit.toFixed(2)}`
                      : getExecutionStateLabel(lastTrade.executionState, lastTrade.status)}
                  </span>
                  <span className="font-mono text-[10px] text-[var(--theme-text-secondary)] tabular-nums block truncate">
                    {lastTrade.brokerOrderId ? `#${lastTrade.brokerOrderId}` : 'Sem ID'} · {lastTrade.direction}
                    {lastTrade.signalId ? ` · sig #${lastTrade.signalId.slice(0, 8)}` : ''}
                  </span>
                </>
              ) : (
                <span className="font-mono text-xs text-[var(--theme-text-secondary)] mt-1 block">
                  Sem execuções ({accountBadgeLabel})
                </span>
              )}
            </div>
          </div>
        )}

        {/* Simple Clean Status Bar */}
        <div className="px-4 py-3 border-t border-[var(--theme-accent-border-subtle)] bg-[var(--theme-bg-surface)] flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-2.5 h-2.5 rounded-full bg-[#00FF91] animate-pulse" aria-hidden="true" />
            <span className="font-mono font-bold text-[var(--theme-text-primary)] truncate">
              {isForexMode ? 'Forex CFD · SMC & Wyckoff' : `Opções Binárias · ${playableOpenCount} ativos abertos`}
            </span>
          </div>
          <span className="font-mono text-xs text-[var(--theme-text-secondary)]">
            {isRunning ? 'Robô a analisar o mercado...' : isPaused ? 'Robô em pausa' : 'Robô parado'}
          </span>
        </div>
      </section>

      {/* Row 3: Live Operations (5 cols) | Recent Operations (7 cols) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-3.5 items-stretch">
        {/* OPERAÇÕES / POSIÇÕES EM ANDAMENTO */}
        <section
          aria-label="Operações em andamento"
          className="xl:col-span-5 guany-auto-panel rounded-xl p-4 flex flex-col justify-between gap-3"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-sm font-bold tracking-wide" style={{ color: theme.textAccent }}>
              {isForexMode
                ? `Posições Forex Abertas (${openForexPositions.length})`
                : `Operações em Andamento (${activeTrades.length})`}
            </h2>
            {onSyncNow && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={onSyncNow}
                style={{ borderColor: theme.borderAccent, color: theme.textAccent }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border bg-[var(--theme-bg-surface)] hover:brightness-110 text-[11px] font-mono disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${actionBusy ? 'animate-spin' : ''}`} />
                <span>Sincronizar</span>
              </button>
            )}
          </div>

          {isForexMode ? (
            openForexPositions.length === 0 ? (
              <div className="flex items-center gap-3.5 py-2.5">
                <div className="w-10 h-10 rounded-full border border-[var(--theme-accent-border)] bg-[var(--theme-bg-surface)] flex items-center justify-center shrink-0">
                  <Clock className="w-4 h-4" style={{ color: theme.accentNeon }} aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="font-display text-sm font-semibold text-[var(--theme-text-primary)]">
                    Nenhuma posição CFD aberta
                  </p>
                  <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
                    {isRunning
                      ? 'A monitorizar zonas SMC, Order Blocks, FVG e eventos Wyckoff.'
                      : 'Inicie o Motor Forex CFD para analisar e gerir posições com SL/TP.'}
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[300px] overflow-y-auto pr-1">
                {openForexPositions.map((pos) => {
                  const pnl = pos.unrealizedPnl ?? 0;
                  return (
                    <div
                      key={pos.id}
                      className="rounded-lg border border-[var(--theme-accent-border-subtle)] bg-[var(--theme-bg-surface)] p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2 border-b border-[var(--theme-border-muted)] pb-1.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono text-sm font-extrabold text-[var(--theme-text-primary)] truncate">
                            {pos.asset}
                          </span>
                          <span
                            className={`font-mono text-xs font-bold ${
                              pos.direction === 'BUY' ? 'text-[#00FF91]' : 'text-[#FF4655]'
                            }`}
                          >
                            {pos.direction} · {pos.leverage}x
                          </span>
                        </div>
                        <span
                          className={`font-mono text-xs font-bold tabular-nums shrink-0 ${
                            pnl > 0
                              ? 'text-[#00FF91]'
                              : pnl < 0
                                ? 'text-[#FF4655]'
                                : 'text-[var(--theme-text-primary)]'
                          }`}
                        >
                          {pnl >= 0 ? '+' : ''}
                          {pnl.toFixed(2)} {currency}
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-2 text-xs">
                        <div>
                          <span className="block text-[10px] text-[var(--theme-text-secondary)]">ID / Volume</span>
                          <span className="font-mono text-xs font-semibold text-[var(--theme-text-primary)] tabular-nums block truncate">
                            #{pos.brokerPositionId || pos.brokerOrderId || '—'} ·{' '}
                            {pos.volume.toFixed(2)}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[10px] text-[var(--theme-text-secondary)]">Entrada / Atual</span>
                          <span className="font-mono text-xs text-[var(--theme-text-primary)] tabular-nums block truncate">
                            {formatPrice(pos.entryPrice)} → {formatPrice(pos.currentPrice)}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[10px] text-[var(--theme-text-secondary)]">SL / TP</span>
                          <span className="font-mono text-[11px] text-[var(--theme-text-primary)] tabular-nums block truncate">
                            {formatPrice(pos.stopLoss)} / {formatPrice(pos.takeProfit)}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1 text-[11px] font-mono">
                        <span className="text-[var(--theme-text-secondary)] truncate">
                          Aberta às {formatClockTime(pos.openedAt)}
                        </span>
                        {onCloseForexPosition && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => onCloseForexPosition(pos.id)}
                            className="px-2.5 py-1 rounded border border-[#FF4655]/50 bg-[#29090d] hover:bg-[#3a0d13] text-[#FF8A94] font-bold text-[11px] disabled:opacity-50"
                          >
                            Fechar Posição
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : activeTrades.length === 0 ? (
            <div className="flex items-center gap-3.5 py-2.5">
              <div className="w-10 h-10 rounded-full border border-[var(--theme-accent-border)] bg-[var(--theme-bg-surface)] flex items-center justify-center shrink-0">
                <Clock
                  className={`w-4 h-4 ${isPaused ? 'text-[#F5C451]' : ''}`}
                  style={!isPaused ? { color: theme.accentNeon } : undefined}
                  aria-hidden="true"
                />
              </div>
              <div className="min-w-0">
                <p className="font-display text-sm font-semibold text-[var(--theme-text-primary)]">
                  Nenhuma operação em andamento
                </p>
                <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
                  {isRunning
                    ? 'A varrer automaticamente os mercados compatíveis da corretora.'
                    : isPaused
                      ? 'Robô em PAUSA: varredura e novas ordens bloqueadas (monitorização de abertas preservada).'
                      : 'Inicie o robô para iniciar a varredura e seleção automática.'}
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5 max-h-[300px] overflow-y-auto pr-1">
              {activeTrades.map((trade) => (
                <ActiveTradeRow
                  key={trade.id}
                  trade={trade}
                  currency={currency}
                  clockOffsetMs={clockOffsetMs}
                />
              ))}
            </div>
          )}

          {/* Compact Connection & Sync Footer */}
          <div className="pt-2.5 border-t border-[var(--theme-border-muted)] flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5 text-[var(--theme-text-secondary)]">
              <ShieldCheck className="w-3.5 h-3.5" style={{ color: theme.accentNeon }} aria-hidden="true" />
              <span>{brokerLabel}:</span>
              <span className={`font-semibold ${brokerConnSummary.tone}`}>
                {brokerConnSummary.label}
              </span>
              <span aria-hidden="true">·</span>
              <span>Sincronia:</span>
              <span className={`font-semibold ${syncStatusLabel.tone}`}>
                {syncStatusLabel.label}
              </span>
              {syncUpdatedAt && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    Atualizado às {formatClockTime(syncUpdatedAt)}
                  </span>
                </>
              )}
              {listedAssetsCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    Ativos: {purchasableAssetsCount}/{listedAssetsCount} disponíveis
                  </span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>Servidor:</span>
              <span className={`font-semibold ${serverConnSummary.tone}`}>
                {serverConnSummary.label}
              </span>
              <span aria-hidden="true">·</span>
              <span>Motor Interno:</span>
              <span
                className={`font-mono font-bold ${
                  internalEngine.motorStatus === 'ATIVO'
                    ? 'text-[#00FF91]'
                    : internalEngine.motorStatus === 'PAUSADO'
                      ? 'text-[#F5C451]'
                      : 'text-[var(--theme-text-secondary)]'
                }`}
                title={internalEngine.entryBlockReason || undefined}
              >
                {internalEngine.motorStatus}
              </span>
              <span aria-hidden="true">·</span>
              <span>Entradas:</span>
              <span
                className={`font-mono font-bold ${
                  internalEngine.entryAuthorized ? 'text-[#00FF91]' : 'text-[#F5C451]'
                }`}
                title={internalEngine.entryBlockReason || undefined}
              >
                {internalEngine.entryAuthorized ? 'AUTORIZADAS' : 'BLOQUEADAS'}
              </span>
            </div>
            <div className="flex items-center gap-2.5">
              {unresolvedSyncErrors.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSyncErrorsOpen((prev) => !prev)}
                  className="font-mono text-[10px] text-[#F5C451] hover:underline"
                >
                  {syncErrorsOpen
                    ? 'Ocultar erros'
                    : `Erros de sincronia (${unresolvedSyncErrors.length})`}
                </button>
              )}
              {(executionSnapshot?.transitions?.length ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => setAuditOpen((prev) => !prev)}
                  style={{ color: theme.textAccent }}
                  className="font-mono text-[10px] hover:underline"
                >
                  {auditOpen
                    ? 'Ocultar transições'
                    : `Transições (${executionSnapshot?.transitions.length ?? 0})`}
                </button>
              )}
              <span className="font-mono text-[10px] text-[var(--theme-text-muted)]">v{appVersion}</span>
            </div>
          </div>

          {syncErrorsOpen && unresolvedSyncErrors.length > 0 && (
            <div className="pt-2 border-t border-[#F5C451]/20 space-y-1 max-h-36 overflow-y-auto pr-1 text-[10px] font-mono">
              {unresolvedSyncErrors.slice(0, 8).map((err, idx) => (
                <div
                  key={`${err.timestamp}-${err.code}-${idx}`}
                  className="flex flex-wrap items-baseline justify-between gap-x-2 text-[#F5C451]"
                >
                  <span>
                    {formatClockTime(err.timestamp)} · {err.module} · {err.code}
                  </span>
                  <span className="text-[var(--theme-text-primary)]/90 truncate max-w-full" title={err.message}>
                    {err.message}
                  </span>
                </div>
              ))}
            </div>
          )}

          {auditOpen && (executionSnapshot?.transitions?.length ?? 0) > 0 && (
            <div className="pt-2 border-t border-[var(--theme-border-muted)] space-y-1 max-h-36 overflow-y-auto pr-1 text-[10px] font-mono">
              {executionSnapshot!.transitions.slice(0, 8).map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-wrap items-baseline justify-between gap-x-2 text-[var(--theme-text-primary)]"
                >
                  <span style={{ color: theme.textAccent }}>
                    {formatClockTime(entry.timestamp)} · {entry.event} · {entry.market} ({entry.state})
                  </span>
                  <span className="text-[var(--theme-text-secondary)] truncate max-w-full" title={entry.detail}>
                    {entry.executionId ? `#${entry.executionId.slice(0, 8)} · ` : ''}
                    {entry.detail}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* ÚLTIMAS OPERAÇÕES */}
        <section
          aria-label="Últimas operações"
          className="xl:col-span-7 guany-auto-panel rounded-xl p-4 flex flex-col justify-between gap-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--theme-border-muted)] pb-2.5">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4" style={{ color: theme.accentNeon }} aria-hidden="true" />
              <h2 className="font-display text-sm font-bold tracking-wide" style={{ color: theme.textAccent }}>
                {isForexMode ? 'Posições Forex CFD' : 'Operações na Corretora'}
              </h2>
            </div>

            <div className="flex items-center gap-1 rounded-lg bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)] p-0.5">
              {(
                [
                  { id: 'ALL', label: `Todas (${isForexMode ? accountForexPositions.length : accountTrades.length})` },
                  { id: 'OPEN', label: `Em Andamento (${isForexMode ? openForexPositionsAll.length : openTrades.length})` },
                  { id: 'CLOSED', label: `Fechadas (${isForexMode ? closedForexPositionsAll.length : closedTrades.length})` },
                ] as const
              ).map((tab) => {
                const active = operationsTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setOperationsTab(tab.id)}
                    style={
                      active
                        ? { backgroundColor: theme.accentSoftStrong, color: theme.textAccent }
                        : undefined
                    }
                    className={`px-2.5 py-1 rounded-md font-mono text-[11px] font-bold transition-colors whitespace-nowrap ${
                      active
                        ? ''
                        : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {onOpenHistoryModal && (
              <button
                type="button"
                onClick={onOpenHistoryModal}
                style={{ color: theme.textAccent }}
                className="text-xs font-mono hover:underline whitespace-nowrap"
              >
                Histórico completo
              </button>
            )}
          </div>

          {isForexMode ? (
            displayedForexPositions.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--theme-text-secondary)]">
                {operationsTab === 'OPEN'
                  ? 'Nenhuma posição Forex CFD em andamento nesta conta.'
                  : operationsTab === 'CLOSED'
                    ? 'Nenhuma posição Forex CFD fechada nesta conta.'
                    : 'Nenhuma posição Forex CFD registada nesta conta ainda.'}
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[360px] overflow-y-auto pr-1">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-[var(--theme-bg-surface)] border-b border-[var(--theme-border-muted)] text-[11px] text-[var(--theme-text-secondary)] z-10">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Ativo / ID</th>
                      <th className="py-2 px-3 font-medium">Direção</th>
                      <th className="py-2 px-3 font-medium">Estado / Fecho</th>
                      <th className="py-2 px-3 font-medium text-right">SL / TP</th>
                      <th className="py-2 px-3 font-medium text-right">Resultado ({currency})</th>
                      <th className="py-2 pl-3 font-medium text-right">Hora</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--theme-border-muted)]">
                    {displayedForexPositions.map((pos) => {
                      const badge = formatForexStatusBadge(pos.status);
                      const pnl =
                        pos.status === 'OPEN' ? (pos.unrealizedPnl ?? 0) : pos.realizedPnl;
                      return (
                        <tr key={pos.id} className="hover:bg-[var(--theme-bg-elevated)]/60 transition-colors">
                          <td className="py-2 pr-3 font-mono font-semibold text-[var(--theme-text-primary)] whitespace-nowrap">
                            <span>{pos.asset}</span>
                            <span className="block text-[10px] font-normal text-[var(--theme-text-secondary)]">
                              #{pos.brokerPositionId || pos.brokerOrderId || pos.id.slice(0, 8)}
                            </span>
                          </td>
                          <td
                            className={`py-2 px-3 font-mono font-bold whitespace-nowrap ${
                              pos.direction === 'BUY' ? 'text-[#00FF91]' : 'text-[#FF4655]'
                            }`}
                          >
                            {pos.direction} · {pos.leverage}x
                            <span className="block text-[10px] font-normal text-[var(--theme-text-secondary)]">
                              {pos.volume.toFixed(2)} {currency}
                            </span>
                          </td>
                          <td
                            className="py-2 px-3 whitespace-nowrap"
                            title={pos.rejectionReason || undefined}
                          >
                            <span
                              className={`inline-flex items-center gap-1.5 font-mono text-xs font-semibold ${badge.toneClass}`}
                            >
                              {pos.status === 'CLOSED_TP' ? (
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                              ) : pos.status === 'CLOSED_SL' || pos.status === 'REJECTED' ? (
                                <XCircle className="w-3.5 h-3.5 shrink-0" />
                              ) : (
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                              )}
                              <span>{badge.label}</span>
                            </span>
                          </td>
                          <td className="py-2 px-3 font-mono tabular-nums text-right text-[var(--theme-text-primary)] whitespace-nowrap text-[11px]">
                            {formatPrice(pos.stopLoss)} / {formatPrice(pos.takeProfit)}
                          </td>
                          <td
                            className={`py-2 px-3 font-mono tabular-nums text-right font-semibold whitespace-nowrap ${
                              pos.status === 'REJECTED'
                                ? 'text-[#FF4655]'
                                : pnl > 0
                                  ? 'text-[#00FF91]'
                                  : pnl < 0
                                    ? 'text-[#FF4655]'
                                    : 'text-[var(--theme-text-secondary)]'
                            }`}
                          >
                            {pos.status === 'REJECTED'
                              ? '—'
                              : `${pnl > 0 ? '+' : ''}${pnl.toFixed(2)}`}
                          </td>
                          <td className="py-2 pl-3 font-mono tabular-nums text-right text-[var(--theme-text-secondary)] whitespace-nowrap">
                            {formatClockTime(pos.closedAt ?? pos.openedAt)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )
          ) : displayedTrades.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--theme-text-secondary)]">
              {operationsTab === 'OPEN'
                ? 'Nenhuma operação em andamento na corretora neste momento.'
                : operationsTab === 'CLOSED'
                  ? 'Nenhuma operação fechada registada nesta conta.'
                  : 'Nenhuma operação registada nesta conta ainda.'}
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[360px] overflow-y-auto pr-1">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-[var(--theme-bg-surface)] border-b border-[var(--theme-border-muted)] text-[11px] text-[var(--theme-text-secondary)] z-10">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Ativo / ID</th>
                    <th className="py-2 px-3 font-medium">Direção</th>
                    <th className="py-2 px-3 font-medium">Estado / Resultado</th>
                    <th className="py-2 px-3 font-medium text-right">Pagamento</th>
                    <th className="py-2 px-3 font-medium text-right">Líquido ({currency})</th>
                    <th className="py-2 pl-3 font-medium text-right">Hora</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--theme-border-muted)]">
                  {displayedTrades.map((trade) => {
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
                      <tr key={trade.id} className="hover:bg-[var(--theme-bg-elevated)]/60 transition-colors">
                        <td className="py-2 pr-3 font-mono font-semibold text-[var(--theme-text-primary)] whitespace-nowrap">
                          <span>{trade.asset}</span>
                          <span className="block text-[10px] font-normal text-[var(--theme-text-secondary)]">
                            {trade.brokerOrderId
                              ? `#${trade.brokerOrderId}`
                              : trade.brokerPositionId
                                ? `pos #${trade.brokerPositionId}`
                                : trade.status === 'REJECTED'
                                  ? 'Não enviada'
                                  : 'Sem ID'}
                            {trade.modality && trade.modality !== 'unknown'
                              ? ` · ${trade.modality.toUpperCase()}`
                              : ''}
                            {trade.signalId ? ` · sig #${trade.signalId.slice(0, 8)}` : ''}
                          </span>
                        </td>
                        <td
                          className={`py-2 px-3 font-mono font-bold whitespace-nowrap ${
                            trade.direction === 'CALL' ? 'text-[#00FF91]' : 'text-[#FF4655]'
                          }`}
                        >
                          {trade.direction}
                          <span className="block text-[10px] font-normal text-[var(--theme-text-secondary)]">
                            {trade.amount.toFixed(2)} {currency}
                          </span>
                        </td>
                        <td
                          className="py-2 px-3 whitespace-nowrap"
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
                          <span
                            className={`inline-flex items-center gap-1.5 font-mono text-xs font-semibold ${outcome.toneClass}`}
                          >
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
                        <td className="py-2 px-3 font-mono tabular-nums text-right text-[var(--theme-text-primary)] whitespace-nowrap">
                          {isSettled && displayPayout !== null ? displayPayout.toFixed(2) : '—'}
                        </td>
                        <td
                          className={`py-2 px-3 font-mono tabular-nums text-right font-semibold whitespace-nowrap ${
                            !isSettled
                              ? 'text-[var(--theme-text-secondary)]'
                              : trade.profit > 0
                                ? 'text-[#00FF91]'
                                : trade.profit < 0
                                  ? 'text-[#FF4655]'
                                  : 'text-[var(--theme-text-secondary)]'
                          }`}
                        >
                          {isSettled
                            ? `${trade.profit > 0 ? '+' : ''}${trade.profit.toFixed(2)}`
                            : '—'}
                        </td>
                        <td className="py-2 pl-3 font-mono tabular-nums text-right text-[var(--theme-text-secondary)] whitespace-nowrap">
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

        {/* MHI — MOTOR TOTALMENTE INDEPENDENTE (M1) */}
        {!isForexMode && (
          <section
            aria-label="MHI Motor Autónomo M1"
            className="xl:col-span-12 guany-auto-panel rounded-xl p-4 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--theme-border-muted)] pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg border border-[var(--theme-accent-border)] bg-[var(--theme-bg-surface)] flex items-center justify-center">
                  <Clock className="w-4 h-4" style={{ color: theme.accentNeon }} aria-hidden="true" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="font-display text-sm font-bold tracking-wide" style={{ color: theme.textAccent }}>
                      MHI · Motor Totalmente Independente (M1)
                    </h2>
                    <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-[#00FF91]/10 text-[#00FF91] border border-[#00FF91]/30">
                      100% AUTÓNOMO
                    </span>
                  </div>
                  <p className="text-xs text-[var(--theme-text-secondary)]">
                    Quadrantes de 5 min alinhados ao relógio da corretora · Análise estrita das 3 últimas velas (C3, C4, C5) · Gale desligado por padrão (máx 2 níveis)
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div className="rounded-lg bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)] px-3 py-1.5 text-right font-mono text-xs">
                  <span className="block text-[10px] text-[var(--theme-text-secondary)]">Quadrante Concluído</span>
                  <span className="font-bold text-[var(--theme-text-primary)]">
                    {mhiSnapshot?.quadrantLabel || 'A aguardar fechamento'}
                  </span>
                </div>
                <div className="rounded-lg bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)] px-3 py-1.5 text-right font-mono text-xs">
                  <span className="block text-[10px] text-[var(--theme-text-secondary)]">Direção / Score MHI</span>
                  <span
                    className={`font-bold ${
                      mhiSnapshot?.alternationType === 'CALL'
                        ? 'text-[#00FF91]'
                        : mhiSnapshot?.alternationType === 'PUT'
                          ? 'text-[#FF4655]'
                          : 'text-[var(--theme-text-secondary)]'
                    }`}
                  >
                    {mhiSnapshot?.alternationType || 'HOLD'} ({mhiSnapshot?.score ?? 40}/100)
                  </span>
                </div>
              </div>
            </div>

            {/* MHI Live Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 text-xs font-mono">
              {/* 3 Reference Candles */}
              <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3 space-y-2">
                <span className="text-[10px] font-semibold text-[var(--theme-text-secondary)] uppercase tracking-wider block">
                  3 Últimas Velas (C3, C4, C5)
                </span>
                <div className="flex items-center gap-2 pt-1">
                  {(mhiSnapshot?.referenceCandles && mhiSnapshot.referenceCandles.length > 0
                    ? mhiSnapshot.referenceCandles
                    : [
                        { color: 'NEUTRA', open: 0, close: 0 },
                        { color: 'NEUTRA', open: 0, close: 0 },
                        { color: 'NEUTRA', open: 0, close: 0 },
                      ]
                  ).map((c, idx) => {
                    const isGreen = c.color === 'VERDE';
                    const isRed = c.color === 'VERMELHA';
                    return (
                      <div
                        key={idx}
                        className={`flex-1 rounded-md border p-2 text-center transition-all ${
                          isGreen
                            ? 'bg-[#00FF91]/10 border-[#00FF91]/40 text-[#00FF91]'
                            : isRed
                              ? 'bg-[#FF4655]/10 border-[#FF4655]/40 text-[#FF4655]'
                              : 'bg-[var(--theme-bg-elevated)] border-[var(--theme-border-muted)] text-[var(--theme-text-secondary)]'
                        }`}
                      >
                        <span className="block text-[10px] font-bold">Vela {idx + 3}</span>
                        <span className="text-xs font-extrabold">{c.color}</span>
                        {c.open > 0 && (
                          <span className="block text-[9px] opacity-75 tabular-nums">
                            {formatPrice(c.close)}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Color Counts & Minority */}
              <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3 space-y-2">
                <span className="text-[10px] font-semibold text-[var(--theme-text-secondary)] uppercase tracking-wider block">
                  Contagem & Minoria Apurada
                </span>
                <div className="grid grid-cols-3 gap-1.5 pt-1 text-center">
                  <div className="rounded bg-[#00FF91]/10 border border-[#00FF91]/20 py-1 text-[#00FF91]">
                    <span className="block text-[9px]">Verdes</span>
                    <span className="text-sm font-black">{mhiSnapshot?.greenCount ?? 0}</span>
                  </div>
                  <div className="rounded bg-[#FF4655]/10 border border-[#FF4655]/20 py-1 text-[#FF4655]">
                    <span className="block text-[9px]">Vermelhas</span>
                    <span className="text-sm font-black">{mhiSnapshot?.redCount ?? 0}</span>
                  </div>
                  <div className="rounded bg-[var(--theme-bg-elevated)] border border-[var(--theme-border-muted)] py-1 text-[var(--theme-text-secondary)]">
                    <span className="block text-[9px]">Neutras</span>
                    <span className="text-sm font-black">{mhiSnapshot?.neutralCount ?? 0}</span>
                  </div>
                </div>
                <div className="text-[11px] text-center pt-0.5">
                  <span className="text-[var(--theme-text-secondary)]">Minoria: </span>
                  <span
                    className={`font-bold ${
                      mhiSnapshot?.minorityColor === 'VERDE'
                        ? 'text-[#00FF91]'
                        : mhiSnapshot?.minorityColor === 'VERMELHA'
                          ? 'text-[#FF4655]'
                          : 'text-[#F5C451]'
                    }`}
                  >
                    {mhiSnapshot?.minorityColor || 'NENHUMA / EMPATE (HOLD)'}
                  </span>
                </div>
              </div>

              {/* Telemetry Aberto vs OTC */}
              <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3 space-y-2">
                <span className="text-[10px] font-semibold text-[var(--theme-text-secondary)] uppercase tracking-wider block">
                  Mercado Aberto vs OTC
                </span>
                <div className="space-y-1.5 pt-1 text-[11px]">
                  <div className="flex justify-between items-center">
                    <span className="text-[#00FF91] font-semibold">Mercado Aberto:</span>
                    <span className="font-bold tabular-nums text-[var(--theme-text-primary)]">
                      {mhiStats?.byMarketCategory?.OPEN_MARKET?.winRatePercent !== undefined &&
                      mhiStats.byMarketCategory.OPEN_MARKET.winRatePercent !== null
                        ? `${mhiStats.byMarketCategory.OPEN_MARKET.winRatePercent.toFixed(1)}% (${mhiStats.byMarketCategory.OPEN_MARKET.wins}V/${mhiStats.byMarketCategory.OPEN_MARKET.losses}D)`
                        : 'Sem registos'}
                    </span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-[#F5C451] font-semibold">Mercado OTC:</span>
                    <span className="font-bold tabular-nums text-[var(--theme-text-primary)]">
                      {mhiStats?.byMarketCategory?.OTC?.winRatePercent !== undefined &&
                      mhiStats.byMarketCategory.OTC.winRatePercent !== null
                        ? `${mhiStats.byMarketCategory.OTC.winRatePercent.toFixed(1)}% (${mhiStats.byMarketCategory.OTC.wins}V/${mhiStats.byMarketCategory.OTC.losses}D)`
                        : 'Sem registos'}
                    </span>
                  </div>
                </div>
              </div>

              {/* MHI Execution & Rule status */}
              <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3 space-y-2">
                <span className="text-[10px] font-semibold text-[var(--theme-text-secondary)] uppercase tracking-wider block">
                  Regra Operacional & Autonomia
                </span>
                <div className="space-y-1 pt-1 text-[11px]">
                  <div className="flex justify-between items-center">
                    <span className="text-[var(--theme-text-secondary)]">Timeframe Obrigatório:</span>
                    <span className="font-bold text-[var(--theme-text-primary)]">M1 (1 minuto)</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-[var(--theme-text-secondary)]">Janela de Entrada:</span>
                    <span className="font-bold text-[var(--theme-text-primary)]">1ª vela (:00 a :48s)</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-[var(--theme-text-secondary)]">Gale MHI:</span>
                    <span className="font-bold text-[#F5C451]">Desligado (ou máx 2 níveis)</span>
                  </div>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* CATALOGAÇÃO AUTOMÁTICA (MERCADO ABERTO VS OTC) */}
        <section
          aria-label="Catalogação automática por estratégia e mercado"
          className="xl:col-span-12 guany-auto-panel rounded-xl p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <Activity className="w-4 h-4 shrink-0" style={{ color: theme.accentNeon }} aria-hidden="true" />
              <h2 className="font-display text-sm font-bold tracking-wide" style={{ color: theme.textAccent }}>
                Catalogação Automática · Desempenho por Estratégia (Mercado Aberto vs OTC)
              </h2>
            </div>

            <div className="flex items-center gap-1 rounded-lg bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)] p-0.5">
              {(
                [
                  { id: 'ALL', label: 'Todos' },
                  { id: 'MERCADO_ABERTO', label: 'Mercado Aberto' },
                  { id: 'OTC', label: 'OTC' },
                ] as const
              ).map((tab) => {
                const active = catalogMarketFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCatalogMarketFilter(tab.id)}
                    style={
                      active
                        ? { backgroundColor: theme.accentSoftStrong, color: theme.textAccent }
                        : undefined
                    }
                    className={`px-2.5 py-1 rounded-md font-mono text-[11px] font-bold transition-colors whitespace-nowrap ${
                      active
                        ? ''
                        : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          {filteredCatalogSummary.length === 0 ? (
            <div className="py-4 text-center text-xs text-[var(--theme-text-secondary)]">
              Aguardando ciclos de análise fechados para catalogar padrões, lotes, rompimentos e desempenho por mercado.
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
              <div className="xl:col-span-7 overflow-x-auto border border-[var(--theme-border-muted)] rounded-lg">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[11px] text-[var(--theme-text-secondary)]">
                    <tr>
                      <th className="py-2 px-3 font-medium">Estratégia</th>
                      <th className="py-2 px-3 font-medium">Mercado</th>
                      <th className="py-2 px-3 font-medium text-right">Registos</th>
                      <th className="py-2 px-3 font-medium text-right">Aceites / Rej.</th>
                      <th className="py-2 px-3 font-medium text-right">Ops (V/D)</th>
                      <th className="py-2 px-3 font-medium text-right">Acerto</th>
                      <th className="py-2 px-3 font-medium text-right">Líquido ({currency})</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--theme-border-muted)]">
                    {filteredCatalogSummary.slice(0, 10).map((row) => (
                      <tr key={`${row.strategyId}-${row.marketCategory}`} className="hover:bg-[var(--theme-bg-elevated)]/60">
                        <td className="py-2 px-3 font-medium text-[var(--theme-text-primary)] whitespace-nowrap">
                          {row.strategyName}
                        </td>
                        <td className="py-2 px-3 font-mono text-[11px] whitespace-nowrap">
                          <span className={row.marketCategory === 'OTC' ? 'text-[#F5C451]' : 'text-[#00FF91]'}>
                            {row.marketCategory === 'OTC' ? 'OTC' : 'MERCADO ABERTO'}
                          </span>
                        </td>
                        <td className="py-2 px-3 font-mono tabular-nums text-right text-[var(--theme-text-primary)]">
                          {row.totalCataloged}
                        </td>
                        <td className="py-2 px-3 font-mono tabular-nums text-right text-[var(--theme-text-secondary)]">
                          {row.acceptedCount} / {row.rejectedCount}
                        </td>
                        <td className="py-2 px-3 font-mono tabular-nums text-right text-[var(--theme-text-primary)]">
                          {row.executedTrades} ({row.wins}V/{row.losses}D)
                        </td>
                        <td className="py-2 px-3 font-mono tabular-nums text-right font-semibold text-[var(--theme-text-primary)]">
                          {row.executedTrades > 0 ? `${row.winRatePercent.toFixed(1)}%` : '—'}
                        </td>
                        <td
                          className={`py-2 px-3 font-mono tabular-nums text-right font-semibold ${
                            row.netProfit > 0
                              ? 'text-[#00FF91]'
                              : row.netProfit < 0
                                ? 'text-[#FF4655]'
                                : 'text-[var(--theme-text-secondary)]'
                          }`}
                        >
                          {row.netProfit > 0 ? '+' : ''}
                          {row.netProfit.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="xl:col-span-5 border border-[var(--theme-border-muted)] rounded-lg divide-y divide-[var(--theme-border-muted)] max-h-64 overflow-y-auto">
                {filteredCatalogEntries.length === 0 ? (
                  <div className="p-4 text-xs text-[var(--theme-text-secondary)] text-center">
                    Sem eventos recentes neste filtro de mercado.
                  </div>
                ) : (
                  filteredCatalogEntries.map((entry) => (
                    <div key={entry.id} className="px-3 py-2 text-[11px] flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 font-mono font-semibold text-[var(--theme-text-primary)]">
                          <span>{entry.asset}</span>
                          <span className="text-[var(--theme-text-secondary)]">·</span>
                          <span className={entry.marketCategory === 'OTC' ? 'text-[#F5C451]' : 'text-[#00FF91]'}>
                            {entry.marketCategory === 'OTC' ? 'OTC' : 'ABERTO'}
                          </span>
                          <span className="text-[var(--theme-text-secondary)]">·</span>
                          <span className="text-[var(--theme-text-secondary)] truncate">
                            {entry.strategyName}
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--theme-text-secondary)] truncate" title={entry.reason}>
                          [{entry.category}] {entry.patternOrEvent}
                        </p>
                      </div>
                      <div className="text-right font-mono shrink-0">
                        <span
                          className={`block font-bold ${
                            entry.accepted ? 'text-[#00FF91]' : 'text-[var(--theme-text-muted)]'
                          }`}
                        >
                          {entry.accepted ? `${entry.decision} ACEITE` : 'REJEITADO'}
                        </span>
                        <span className="block text-[10px] text-[var(--theme-text-secondary)] tabular-nums">
                          {entry.confidenceScore}/100 · {formatClockTime(entry.recordedAt)}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
});
