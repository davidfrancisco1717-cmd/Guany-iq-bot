import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart2,
  CandlestickChart,
  CheckCircle2,
  Clock,
  History,
  Layers,
  Pause,
  Play,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Square,
  Timer,
  Trophy,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import type {
  AccountMode,
  AssetMarketInfo,
  AssetSelectionMode,
  BotStatus,
  ForexCfdConfig,
  ForexPositionRecord,
  SessionSnapshot,
  StrategyId,
  TradeRecord,
  TradingEngineMode,
} from '../../../shared/types.ts';
import { apiClient } from '../../api/client.ts';
import type { TerminalSectionId, TerminalVisualPrefs } from '../../types/navigation.ts';
import { GuanyBotAvatar } from '../ui/GuanyBotAvatar.tsx';
import { getRejectionCategoryLabel } from '../../utils/rejectionLabels.ts';

interface MainDashboardSectionProps {
  snapshot: SessionSnapshot;
  actionBusy: boolean;
  visualPrefs: TerminalVisualPrefs;
  onControlBot: (
    action: 'start' | 'pause' | 'stop' | 'emergency_stop',
    engine?: TradingEngineMode,
  ) => void;
  onChangeTradingMode?: (mode: TradingEngineMode) => void;
  onChangeChartAsset: (asset: string) => void;
  onChangeTimeframe: (tf: number) => void;
  onChangeDuration: (dur: number) => void;
  onChangeAssetSelectionMode?: (mode: AssetSelectionMode) => void;
  onChangePreferredStrategy?: (strategy: StrategyId) => void;
  onChangeForexAsset?: (asset: string) => void;
  onChangeForexTimeframe?: (tf: number) => void;
  onCloseForexPosition?: (positionId: string) => void;
  onSwitchAccount: (mode: AccountMode, balanceId?: number) => void;
  onRefreshAnalysis: (asset: string, engine?: TradingEngineMode) => void;
  onNavigate: (section: TerminalSectionId) => void;
}

type ServerHealthState = 'checking' | 'online' | 'offline';

const FALLBACK_FOREX_CONFIG: ForexCfdConfig = {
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

function isAssetPlayableForDuration(
  asset: AssetMarketInfo,
  broker: SessionSnapshot['broker'],
  durationMinutes: number,
  allowDigitalFallback = true,
): boolean {
  if (asset.availabilityStatus !== 'AVAILABLE' || !asset.isOpen) return false;
  if (asset.optionType === 'closed' || asset.optionType === 'unknown') return false;
  if (broker === 'IQ_OPTION') {
    const turboExps =
      asset.turboSupportedExpirations !== undefined
        ? asset.turboSupportedExpirations
        : [1, 2, 3, 4, 5];
    const binaryExps =
      asset.binarySupportedExpirations && asset.binarySupportedExpirations.length > 0
        ? asset.binarySupportedExpirations
        : [15, 30, 45, 60];
    const digitalExps =
      asset.digitalSupportedExpirations && asset.digitalSupportedExpirations.length > 0
        ? asset.digitalSupportedExpirations
        : [1, 5, 15];

    const turboDeadtimeOk =
      asset.turboDeadtimeSeconds === undefined ||
      asset.turboDeadtimeSeconds === null ||
      asset.turboDeadtimeSeconds < durationMinutes * 60;

    const turboOk =
      durationMinutes <= 5 &&
      asset.turboOpen === true &&
      turboDeadtimeOk &&
      turboExps.includes(durationMinutes);
    const binaryOk =
      durationMinutes > 5 &&
      asset.binaryOpen === true &&
      binaryExps.includes(durationMinutes);
    const digitalOk =
      allowDigitalFallback &&
      [1, 5, 15].includes(durationMinutes) &&
      asset.digitalOpen === true &&
      digitalExps.includes(durationMinutes);

    if (turboOk || binaryOk || digitalOk) return true;
    if (
      asset.turboOpen === undefined &&
      asset.binaryOpen === undefined &&
      asset.digitalOpen === undefined
    ) {
      if (asset.supportedExpirations && asset.supportedExpirations.length > 0) {
        return asset.supportedExpirations.includes(durationMinutes);
      }
      const requiresTurbo = durationMinutes <= 5;
      return requiresTurbo ? asset.optionType === 'turbo' : asset.optionType === 'binary';
    }
    return false;
  }
  if (asset.supportedExpirations && asset.supportedExpirations.length > 0) {
    return asset.supportedExpirations.includes(durationMinutes);
  }
  return true;
}

function isAssetPlayableForCfd(asset: AssetMarketInfo): boolean {
  return asset.cfdSupported === true && asset.cfdAvailabilityStatus === 'AVAILABLE';
}

function formatClockTime(timestampMs: number): string {
  return new Date(timestampMs).toLocaleTimeString('pt-PT', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatRemainingTime(openedAt: number, durationMinutes: number, nowMs: number): string {
  const expiresAt = openedAt + durationMinutes * 60_000;
  const remainingSec = Math.max(0, Math.ceil((expiresAt - nowMs) / 1000));
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatPrice(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return val < 20 ? val.toFixed(5) : val.toFixed(2);
}

export function MainDashboardSection({
  snapshot,
  actionBusy,
  onControlBot,
  onChangeTradingMode,
  onChangeChartAsset,
  onChangeTimeframe,
  onChangeDuration,
  onChangeAssetSelectionMode,
  onChangePreferredStrategy,
  onChangeForexAsset,
  onChangeForexTimeframe,
  onCloseForexPosition,
  onSwitchAccount,
  onNavigate,
}: MainDashboardSectionProps) {
  const [serverState, setServerState] = useState<ServerHealthState>('checking');
  const [appVersion, setAppVersion] = useState<string>('2.0.0');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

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

  const tradingMode: TradingEngineMode = snapshot.config.tradingMode ?? 'BINARY';
  const fxConfig: ForexCfdConfig = snapshot.config.forexConfig ?? FALLBACK_FOREX_CONFIG;

  const openTrade: TradeRecord | null = useMemo(() => {
    return (
      snapshot.trades.find(
        (t) => t.status === 'OPEN' && t.accountMode === snapshot.accountMode,
      ) ?? null
    );
  }, [snapshot.trades, snapshot.accountMode]);

  const openForexPositions: ForexPositionRecord[] = useMemo(() => {
    return (snapshot.forexPositions ?? []).filter(
      (p) => p.status === 'OPEN' && p.accountMode === snapshot.accountMode,
    );
  }, [snapshot.forexPositions, snapshot.accountMode]);

  // Live 1s countdown ticker only while an active binary trade is open
  useEffect(() => {
    if (!openTrade) return;
    setNowMs(Date.now());
    const ticker = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(ticker);
  }, [openTrade]);

  const currency = snapshot.activeBalance?.currency || 'USD';
  const brokerLabel = snapshot.broker === 'QUOTEX' ? 'Quotex' : 'IQ Option';
  const activeAsset = snapshot.config.activeChartAsset;
  const activeAnalysis = snapshot.latestAnalysis[activeAsset];

  const allowDigital = snapshot.config.allowDigitalFallback ?? true;
  const assetSelectionMode = snapshot.config.assetSelectionMode ?? 'MANUAL';
  const preferredStrategy = snapshot.config.preferredStrategy ?? 'AUTO';

  // Binary / Digital assets strictly filtered by real broker availability
  const playableAssets = useMemo(() => {
    return snapshot.availableAssets
      .filter((asset) =>
        isAssetPlayableForDuration(
          asset,
          snapshot.broker,
          snapshot.config.durationMinutes,
          allowDigital,
        ),
      )
      .sort((a, b) => (b.payoutPercent ?? 0) - (a.payoutPercent ?? 0));
  }, [snapshot.availableAssets, snapshot.broker, snapshot.config.durationMinutes, allowDigital]);

  const activeAssetIsPlayable = playableAssets.some((a) => a.name === activeAsset);
  const activeAssetMeta = snapshot.availableAssets.find((a) => a.name === activeAsset);

  // Forex CFD assets strictly filtered by broker CFD confirmation
  const cfdPlayableAssets = useMemo(() => {
    return snapshot.availableAssets.filter((asset) => isAssetPlayableForCfd(asset));
  }, [snapshot.availableAssets]);

  const activeForexAsset = fxConfig.activeForexAsset;
  const activeForexIsPlayable = cfdPlayableAssets.some((a) => a.name === activeForexAsset);
  const activeForexMeta = snapshot.availableAssets.find((a) => a.name === activeForexAsset);
  const activeForexAnalysis = (snapshot.latestForexAnalysis ?? {})[activeForexAsset];

  const tournamentBalances = useMemo(() => {
    return snapshot.balances.filter((b) => b.mode === 'TOURNAMENT');
  }, [snapshot.balances]);

  const modeSelectValue =
    snapshot.accountMode === 'TOURNAMENT' && snapshot.activeBalance
      ? `TOURNAMENT:${snapshot.activeBalance.id}`
      : snapshot.accountMode;

  const handleModeSelectChange = (rawValue: string) => {
    if (rawValue.startsWith('TOURNAMENT:')) {
      const idNum = Number(rawValue.slice('TOURNAMENT:'.length));
      onSwitchAccount('TOURNAMENT', Number.isFinite(idNum) && idNum > 0 ? idNum : undefined);
      return;
    }
    onSwitchAccount(rawValue as AccountMode);
  };

  const assetBlockNotice = useMemo(() => {
    if (tradingMode === 'FOREX_CFD') {
      if (snapshot.accountMode === 'TOURNAMENT') {
        return 'O modo TORNEIO opera exclusivamente em Opções Binárias. Alterne para DEMO ou REAL para operar Forex CFD.';
      }
      if (snapshot.broker === 'QUOTEX') {
        return 'A corretora Quotex suporta apenas Opções Binárias e não disponibiliza execução Forex CFD.';
      }
      if (cfdPlayableAssets.length === 0) {
        return `Nenhum ativo Forex CFD autorizado ou disponível na conta ${brokerLabel} neste momento. A execução permanece bloqueada.`;
      }
      if (!activeForexIsPlayable) {
        return (
          activeForexMeta?.cfdReason ||
          `Par ${activeForexAsset} indisponível para Forex CFD na ${brokerLabel}. Selecione um par CFD disponível.`
        );
      }
      return null;
    }

    if (playableAssets.length === 0) {
      return `Nenhum ativo binário ou digital disponível na ${brokerLabel} para ${snapshot.config.durationMinutes} min neste momento.`;
    }
    if (!activeAssetIsPlayable && assetSelectionMode !== 'AUTO') {
      if (!activeAssetMeta || activeAssetMeta.availabilityStatus === 'UNKNOWN') {
        return `Disponibilidade de ${activeAsset} ainda não validada pela ${brokerLabel}. Selecione uma paridade disponível ou ative o modo AUTOMÁTICO.`;
      }
      return (
        activeAssetMeta.availabilityReason ||
        `${activeAsset} indisponível para expiração de ${snapshot.config.durationMinutes} min. Selecione uma paridade aberta ou ative o modo AUTOMÁTICO.`
      );
    }
    return null;
  }, [
    tradingMode,
    snapshot.accountMode,
    snapshot.broker,
    cfdPlayableAssets.length,
    activeForexIsPlayable,
    activeForexMeta,
    activeForexAsset,
    playableAssets.length,
    activeAssetIsPlayable,
    activeAssetMeta,
    activeAsset,
    assetSelectionMode,
    brokerLabel,
    snapshot.config.durationMinutes,
  ]);

  const currentBotStatus: BotStatus =
    tradingMode === 'FOREX_CFD' ? (snapshot.forexBotStatus ?? 'STOPPED') : snapshot.botStatus;
  const currentStopReason =
    tradingMode === 'FOREX_CFD' ? (snapshot.forexStopReason ?? null) : snapshot.botStopReason;
  const currentAnalyzingAsset =
    tradingMode === 'FOREX_CFD'
      ? (snapshot.forexCurrentlyAnalyzingAsset ?? null)
      : snapshot.currentlyAnalyzingAsset;

  const engineStatusDisplay = useMemo(() => {
    if (currentBotStatus === 'EMERGENCY_STOP') {
      return {
        badgeLabel: 'EMERGÊNCIA',
        message: currentStopReason || 'Paragem de emergência ativa. Execução bloqueada.',
        tone: 'red' as const,
      };
    }
    if (currentBotStatus === 'PAUSED') {
      return {
        badgeLabel: 'ROBÔ PAUSADO',
        message: currentStopReason || 'Robô pausado. Nenhuma nova operação será aberta.',
        tone: 'yellow' as const,
      };
    }
    if (currentBotStatus === 'STOPPED') {
      return {
        badgeLabel: 'ROBÔ PARADO',
        message:
          currentStopReason ||
          (tradingMode === 'FOREX_CFD'
            ? 'Motor Forex CFD parado. Selecione o par CFD e carregue em INICIAR ROBÔ.'
            : 'Robô parado. Selecione a paridade e carregue em INICIAR ROBÔ.'),
        tone: 'muted' as const,
      };
    }

    if (tradingMode === 'FOREX_CFD') {
      if (openForexPositions.length > 0) {
        return {
          badgeLabel: 'ROBÔ ATIVO',
          message: `A acompanhar ${openForexPositions.length} posição(ões) Forex CFD com SL/TP...`,
          tone: 'green' as const,
        };
      }
      if (currentAnalyzingAsset) {
        const sig = (snapshot.latestForexAnalysis ?? {})[currentAnalyzingAsset];
        if (sig && sig.dataFresh && (sig.direction === 'BUY' || sig.direction === 'SELL')) {
          return {
            badgeLabel: 'ROBÔ ATIVO',
            message: `Oportunidade ${sig.direction} identificada em ${currentAnalyzingAsset}...`,
            tone: 'green' as const,
          };
        }
        return {
          badgeLabel: 'ROBÔ ATIVO',
          message: 'A analisar tendência, estrutura, liquidez e volatilidade...',
          tone: 'green' as const,
        };
      }
      return {
        badgeLabel: 'ROBÔ ATIVO',
        message: 'A aguardar confluência Forex CFD multi-fator...',
        tone: 'green' as const,
      };
    }

    // BINARY RUNNING
    if (openTrade) {
      const ageMs = Date.now() - openTrade.openedAt;
      return {
        badgeLabel: 'ROBÔ ATIVO',
        message: ageMs < 10_000 ? 'A executar operação...' : 'A aguardar próxima oportunidade...',
        tone: 'green' as const,
      };
    }

    if (currentAnalyzingAsset) {
      const analyzingSignal = snapshot.latestAnalysis[currentAnalyzingAsset];
      if (
        analyzingSignal &&
        analyzingSignal.dataFresh &&
        (analyzingSignal.direction === 'CALL' || analyzingSignal.direction === 'PUT')
      ) {
        return {
          badgeLabel: 'ROBÔ ATIVO',
          message: 'Oportunidade identificada...',
          tone: 'green' as const,
        };
      }
      return {
        badgeLabel: 'ROBÔ ATIVO',
        message: 'A analisar o mercado...',
        tone: 'green' as const,
      };
    }

    if (
      activeAnalysis &&
      activeAnalysis.dataFresh &&
      (activeAnalysis.direction === 'CALL' || activeAnalysis.direction === 'PUT')
    ) {
      return {
        badgeLabel: 'ROBÔ ATIVO',
        message: 'Oportunidade identificada...',
        tone: 'green' as const,
      };
    }

    const hasRecentCycleOrBlock =
      (snapshot.blockedOperations || []).some((b) => Date.now() - b.createdAt < 60_000) ||
      (snapshot.analysisHistory || []).length > 0;

    return {
      badgeLabel: 'ROBÔ ATIVO',
      message: hasRecentCycleOrBlock
        ? 'A aguardar próxima oportunidade...'
        : 'A procurar oportunidade...',
      tone: 'green' as const,
    };
  }, [
    currentBotStatus,
    currentStopReason,
    currentAnalyzingAsset,
    tradingMode,
    openForexPositions.length,
    snapshot.latestForexAnalysis,
    snapshot.latestAnalysis,
    snapshot.blockedOperations,
    snapshot.analysisHistory,
    openTrade,
    activeAnalysis,
  ]);

  // Binary statistics
  const realStats = useMemo(() => {
    const executed = snapshot.trades.filter(
      (t) => t.accountMode === snapshot.accountMode && t.status !== 'REJECTED',
    );
    const total = executed.length;
    const wins = executed.filter((t) => t.status === 'WIN').length;
    const losses = executed.filter((t) => t.status === 'LOSS').length;
    const netProfit = executed.reduce((acc, t) => acc + t.profit, 0);
    return {
      total,
      wins,
      losses,
      netProfit: Number(netProfit.toFixed(2)),
    };
  }, [snapshot.trades, snapshot.accountMode]);

  // Forex CFD statistics
  const forexStats = useMemo(() => {
    const executed = (snapshot.forexPositions ?? []).filter(
      (p) => p.accountMode === snapshot.accountMode && p.status !== 'REJECTED',
    );
    const closed = executed.filter(
      (p) =>
        p.status === 'CLOSED_TP' ||
        p.status === 'CLOSED_SL' ||
        p.status === 'CLOSED_MANUAL' ||
        p.status === 'CLOSED_AUTO',
    );
    const open = executed.filter((p) => p.status === 'OPEN');
    const wins = closed.filter((p) => p.realizedPnl > 0).length;
    const losses = closed.filter((p) => p.realizedPnl < 0).length;
    const realized = closed.reduce((acc, p) => acc + p.realizedPnl, 0);
    const unrealized = open.reduce((acc, p) => acc + (p.unrealizedPnl ?? 0), 0);
    const totalPnl = Number((realized + unrealized).toFixed(2));
    return {
      openCount: open.length,
      total: executed.length,
      wins,
      losses,
      totalPnl,
    };
  }, [snapshot.forexPositions, snapshot.accountMode]);

  const latestFiveTrades = useMemo(() => {
    return snapshot.trades
      .filter((t) => t.accountMode === snapshot.accountMode)
      .slice(0, 5);
  }, [snapshot.trades, snapshot.accountMode]);

  const latestFiveForex = useMemo(() => {
    return (snapshot.forexPositions ?? [])
      .filter((p) => p.accountMode === snapshot.accountMode)
      .slice(0, 5);
  }, [snapshot.forexPositions, snapshot.accountMode]);

  const brokerConnSummary =
    snapshot.connectionStatus === 'CONNECTED'
      ? { label: 'Online', tone: 'text-[#00FF91]', dot: 'bg-[#00FF91] shadow-[0_0_8px_#00FF91]' }
      : snapshot.connectionStatus === 'CONNECTING'
        ? { label: 'A ligar...', tone: 'text-[#F5C451]', dot: 'bg-[#F5C451]' }
        : snapshot.connectionStatus === 'RECONNECTING'
          ? { label: 'A reconectar...', tone: 'text-[#F5C451]', dot: 'bg-[#F5C451]' }
          : snapshot.connectionStatus === 'ERROR'
            ? { label: 'Erro na ligação', tone: 'text-[#FF4655]', dot: 'bg-[#FF4655]' }
            : { label: 'Desligada', tone: 'text-[#8EA699]', dot: 'bg-[#60796D]' };

  const serverConnSummary =
    serverState === 'online'
      ? { label: 'Estável', tone: 'text-[#00FF91]', dot: 'bg-[#00FF91] shadow-[0_0_8px_#00FF91]' }
      : serverState === 'checking'
        ? { label: 'A verificar...', tone: 'text-[#F5C451]', dot: 'bg-[#F5C451]' }
        : { label: 'Offline', tone: 'text-[#FF4655]', dot: 'bg-[#FF4655]' };

  const isRunning = currentBotStatus === 'RUNNING';
  const isPaused = currentBotStatus === 'PAUSED';
  const isStopped = currentBotStatus === 'STOPPED';
  const anyEngineRunning =
    snapshot.botStatus === 'RUNNING' || (snapshot.forexBotStatus ?? 'STOPPED') === 'RUNNING';

  return (
    <div className="space-y-4">
      {/* Independent Engine Mode Selector */}
      <section
        aria-label="Selector de motor de negociação"
        className="guany-auto-panel rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3"
      >
        <div className="flex items-center gap-2">
          <CandlestickChart className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
          <span className="text-[11px] font-mono uppercase tracking-wider text-[#8EA699]">
            Motor de Negociação
          </span>
        </div>

        <div className="flex items-center gap-1.5 p-1 rounded-xl bg-[#050807] border border-[#00FF91]/20">
          <button
            type="button"
            onClick={() => onChangeTradingMode?.('BINARY')}
            className={`min-h-[34px] px-3.5 py-1 rounded-lg text-xs font-display font-bold tracking-wide flex items-center gap-2 transition-colors ${
              tradingMode === 'BINARY'
                ? 'bg-[#00FF91] text-[#020805]'
                : 'text-[#8EA699] hover:text-[#EAF7F0]'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                snapshot.botStatus === 'RUNNING'
                  ? tradingMode === 'BINARY'
                    ? 'bg-[#020805]'
                    : 'bg-[#00FF91]'
                  : 'bg-current opacity-40'
              }`}
              aria-hidden="true"
            />
            <span>OPÇÕES BINÁRIAS</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeTradingMode?.('FOREX_CFD')}
            className={`min-h-[34px] px-3.5 py-1 rounded-lg text-xs font-display font-bold tracking-wide flex items-center gap-2 transition-colors ${
              tradingMode === 'FOREX_CFD'
                ? 'bg-[#00FF91] text-[#020805]'
                : 'text-[#8EA699] hover:text-[#EAF7F0]'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                (snapshot.forexBotStatus ?? 'STOPPED') === 'RUNNING'
                  ? tradingMode === 'FOREX_CFD'
                    ? 'bg-[#020805]'
                    : 'bg-[#00FF91]'
                  : 'bg-current opacity-40'
              }`}
              aria-hidden="true"
            />
            <span>FOREX CFD</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('diagnostico')}
          className="min-h-[34px] px-3 py-1 rounded-lg border border-[#00FF91]/25 bg-[#050807] hover:border-[#00FF91]/60 text-[11px] font-mono text-[#00FF91] flex items-center gap-2 transition-colors"
        >
          <span>Diagnóstico ({playableAssets.length} abertos)</span>
        </button>
      </section>

      {/* Top Grid: Central Bot Status + Config Bar (Left) & Bot Control (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Left 8 cols */}
        <div className="xl:col-span-8 flex flex-col gap-4 justify-between">
          {/* ÁREA CENTRAL — ESTADO DO ROBÔ */}
          <section
            aria-label="Estado do robô"
            className="guany-auto-panel rounded-2xl p-5 sm:p-6 flex flex-col sm:flex-row items-center gap-5 sm:gap-7 flex-1 justify-center sm:justify-start"
          >
            <GuanyBotAvatar status={currentBotStatus} />

            <div className="flex-1 min-w-0 text-center sm:text-left">
              <h1 className="font-display text-2xl sm:text-[30px] font-extrabold italic tracking-wide text-[#F2FBF6] leading-tight">
                GUANY IQ BOT
              </h1>
              <p className="text-[11px] sm:text-xs font-mono tracking-[0.2em] text-[#8EA699] uppercase mt-0.5">
                {tradingMode === 'FOREX_CFD'
                  ? 'MOTOR AUTÓNOMO FOREX CFD'
                  : 'ROBÔ AUTÓNOMO DE BINÁRIAS'}
              </p>

              {/* Status Pill / Capsule */}
              <div className="mt-4 flex justify-center sm:justify-start">
                <div
                  className={`inline-flex items-center gap-3.5 px-4 sm:px-5 py-2.5 rounded-full border transition-colors ${
                    engineStatusDisplay.tone === 'green'
                      ? 'bg-[#041d11] border-[#00FF91]/60 shadow-[0_0_26px_rgba(0,255,145,0.16)]'
                      : engineStatusDisplay.tone === 'yellow'
                        ? 'bg-[#1c1606] border-[#F5C451]/55'
                        : engineStatusDisplay.tone === 'red'
                          ? 'bg-[#21090c] border-[#FF4655]/60'
                          : 'bg-[#0a140f] border-[#557D69]/40'
                  }`}
                >
                  <span
                    className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 border ${
                      engineStatusDisplay.tone === 'green'
                        ? 'bg-[#00FF91]/18 border-[#00FF91]/55 text-[#00FF91]'
                        : engineStatusDisplay.tone === 'yellow'
                          ? 'bg-[#F5C451]/18 border-[#F5C451]/55 text-[#F5C451]'
                          : engineStatusDisplay.tone === 'red'
                            ? 'bg-[#FF4655]/18 border-[#FF4655]/55 text-[#FF4655]'
                            : 'bg-[#122019] border-[#557D69]/40 text-[#9BB3A6]'
                    }`}
                  >
                    {currentBotStatus === 'RUNNING' ? (
                      <Play className="w-4 h-4 fill-current" />
                    ) : currentBotStatus === 'PAUSED' ? (
                      <Pause className="w-4 h-4 fill-current" />
                    ) : currentBotStatus === 'EMERGENCY_STOP' ? (
                      <AlertOctagon className="w-4 h-4" />
                    ) : (
                      <Square className="w-4 h-4 fill-current" />
                    )}
                  </span>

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
                    {engineStatusDisplay.badgeLabel}
                  </span>
                </div>
              </div>

              {/* Dynamic Engine Activity Line */}
              <div className="mt-3.5 flex items-center justify-center sm:justify-start gap-2.5 text-xs sm:text-sm">
                <Activity
                  className={`w-4 h-4 shrink-0 ${
                    isRunning
                      ? 'text-[#00FF91] motion-safe:animate-pulse'
                      : isPaused
                        ? 'text-[#F5C451]'
                        : currentBotStatus === 'EMERGENCY_STOP'
                          ? 'text-[#FF4655]'
                          : 'text-[#8EA699]'
                  }`}
                  aria-hidden="true"
                />
                <span className="text-[#D8EAE0] font-medium">{engineStatusDisplay.message}</span>
                {isRunning && currentAnalyzingAsset && (
                  <span className="font-mono text-xs text-[#00FF91] hidden sm:inline">
                    · {currentAnalyzingAsset}
                  </span>
                )}
              </div>
            </div>
          </section>

          {/* CONFIGURAÇÃO DE NEGOCIAÇÃO */}
          <section
            aria-label="Configuração de negociação"
            className="guany-auto-panel rounded-2xl px-4 py-3"
          >
            {tradingMode === 'BINARY' ? (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 lg:gap-0 lg:divide-x divide-[#00FF91]/18">
                {/* 1. PARIDADE BINÁRIA */}
                <div className="flex items-center gap-2.5 lg:pr-4 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-[#00FF91]/10 border border-[#00FF91]/25 flex items-center justify-center shrink-0">
                    <Layers className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <label
                      htmlFor="cfg-parity"
                      className="block text-[10px] font-mono uppercase tracking-wider text-[#8EA699]"
                    >
                      Paridade
                    </label>
                    <select
                      id="cfg-parity"
                      aria-label="Paridade"
                      value={activeAssetIsPlayable ? activeAsset : ''}
                      onChange={(e) => {
                        if (e.target.value) onChangeChartAsset(e.target.value);
                      }}
                      className="guany-config-select w-full py-0.5 text-sm font-mono font-bold text-[#F2FBF6] focus:outline-none cursor-pointer truncate"
                    >
                      {!activeAssetIsPlayable && (
                        <option value="" disabled className="bg-[#07120c] text-[#8EA699]">
                          {playableAssets.length > 0 ? 'Selecionar paridade...' : 'Sem ativos abertos'}
                        </option>
                      )}
                      {playableAssets.map((asset) => {
                        const dur = snapshot.config.durationMinutes;
                        const turboExps =
                          asset.turboSupportedExpirations !== undefined
                            ? asset.turboSupportedExpirations
                            : [1, 2, 3, 4, 5];
                        const binaryExps =
                          asset.binarySupportedExpirations && asset.binarySupportedExpirations.length > 0
                            ? asset.binarySupportedExpirations
                            : [15, 30, 45, 60];
                        const turboOk =
                          dur <= 5 &&
                          asset.turboOpen === true &&
                          (asset.turboDeadtimeSeconds == null || asset.turboDeadtimeSeconds < dur * 60) &&
                          turboExps.includes(dur);
                        const binaryOk =
                          dur > 5 &&
                          asset.binaryOpen === true &&
                          binaryExps.includes(dur);
                        const viaDigital =
                          snapshot.broker === 'IQ_OPTION' &&
                          asset.digitalOpen === true &&
                          !(turboOk || binaryOk);
                        return (
                          <option key={asset.name} value={asset.name} className="bg-[#07120c] text-[#EAF7F0]">
                            {asset.name}
                            {viaDigital ? ' [Digital]' : ''}
                            {asset.payoutPercent !== null ? ` (${asset.payoutPercent}%)` : ''}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </div>

                {/* 2. TIMEFRAME BINÁRIO */}
                <div className="flex items-center gap-2.5 lg:px-4 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-[#00FF91]/10 border border-[#00FF91]/25 flex items-center justify-center shrink-0">
                    <Clock className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <label
                      htmlFor="cfg-timeframe"
                      className="block text-[10px] font-mono uppercase tracking-wider text-[#8EA699]"
                    >
                      Time Frame
                    </label>
                    <select
                      id="cfg-timeframe"
                      aria-label="Time Frame"
                      value={snapshot.config.timeframeSeconds}
                      onChange={(e) => onChangeTimeframe(Number(e.target.value))}
                      className="guany-config-select w-full py-0.5 text-sm font-mono font-bold text-[#F2FBF6] focus:outline-none cursor-pointer"
                    >
                      <option value={60} className="bg-[#07120c] text-[#EAF7F0]">M1</option>
                      <option value={120} className="bg-[#07120c] text-[#EAF7F0]">M2</option>
                      <option value={300} className="bg-[#07120c] text-[#EAF7F0]">M5</option>
                    </select>
                  </div>
                </div>

                {/* 3. EXPIRAÇÃO */}
                <div className="flex items-center gap-2.5 lg:px-4 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-[#00FF91]/10 border border-[#00FF91]/25 flex items-center justify-center shrink-0">
                    <Timer className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <label
                      htmlFor="cfg-expiration"
                      className="block text-[10px] font-mono uppercase tracking-wider text-[#8EA699]"
                    >
                      Expiração
                    </label>
                    <select
                      id="cfg-expiration"
                      aria-label="Expiração"
                      value={snapshot.config.durationMinutes}
                      onChange={(e) => onChangeDuration(Number(e.target.value))}
                      className="guany-config-select w-full py-0.5 text-sm font-mono font-bold text-[#F2FBF6] focus:outline-none cursor-pointer"
                    >
                      <option value={1} className="bg-[#07120c] text-[#EAF7F0]">1 min</option>
                      <option value={2} className="bg-[#07120c] text-[#EAF7F0]">2 min</option>
                      <option value={5} className="bg-[#07120c] text-[#EAF7F0]">5 min</option>
                      <option value={15} className="bg-[#07120c] text-[#EAF7F0]">15 min</option>
                    </select>
                  </div>
                </div>

                {/* 4. MODO */}
                <div className="flex items-center gap-2.5 lg:pl-4 min-w-0">
                  <span
                    className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                      snapshot.accountMode === 'REAL'
                        ? 'bg-[#FF4655] shadow-[0_0_8px_#FF4655]'
                        : snapshot.accountMode === 'TOURNAMENT'
                          ? 'bg-[#F5C451] shadow-[0_0_8px_#F5C451]'
                          : 'bg-[#00FF91] shadow-[0_0_8px_#00FF91]'
                    }`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <label
                      htmlFor="cfg-mode"
                      className="block text-[10px] font-mono uppercase tracking-wider text-[#8EA699]"
                    >
                      Modo
                    </label>
                    <select
                      id="cfg-mode"
                      aria-label="Modo de conta"
                      value={modeSelectValue}
                      disabled={anyEngineRunning || actionBusy}
                      onChange={(e) => handleModeSelectChange(e.target.value)}
                      className={`guany-config-select w-full py-0.5 text-sm font-mono font-bold focus:outline-none cursor-pointer disabled:opacity-60 ${
                        snapshot.accountMode === 'REAL'
                          ? 'text-[#FF4655]'
                          : snapshot.accountMode === 'TOURNAMENT'
                            ? 'text-[#F5C451]'
                            : 'text-[#00FF91]'
                      }`}
                    >
                      <option value="PRACTICE" className="bg-[#07120c] text-[#00FF91]">DEMO</option>
                      {tournamentBalances.length > 0 ? (
                        tournamentBalances.map((tb) => (
                          <option
                            key={`t-${tb.id}`}
                            value={`TOURNAMENT:${tb.id}`}
                            className="bg-[#07120c] text-[#F5C451]"
                          >
                            TORNEIO · {tb.tournamentName || `#${tb.id}`}
                          </option>
                        ))
                      ) : (
                        <option value="TOURNAMENT" className="bg-[#07120c] text-[#F5C451]">
                          TORNEIO (sem inscrição)
                        </option>
                      )}
                      <option value="REAL" className="bg-[#07120c] text-[#FF4655]">REAL</option>
                    </select>
                  </div>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 lg:gap-0 lg:divide-x divide-[#00FF91]/18">
                {/* 1. PARIDADE FOREX CFD */}
                <div className="flex items-center gap-2.5 lg:pr-4 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-[#00FF91]/10 border border-[#00FF91]/25 flex items-center justify-center shrink-0">
                    <Layers className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <label
                      htmlFor="cfg-forex-parity"
                      className="block text-[10px] font-mono uppercase tracking-wider text-[#8EA699]"
                    >
                      Paridade CFD
                    </label>
                    <select
                      id="cfg-forex-parity"
                      aria-label="Paridade Forex CFD"
                      value={activeForexIsPlayable ? activeForexAsset : ''}
                      onChange={(e) => {
                        if (e.target.value) onChangeForexAsset?.(e.target.value);
                      }}
                      className="guany-config-select w-full py-0.5 text-sm font-mono font-bold text-[#F2FBF6] focus:outline-none cursor-pointer truncate"
                    >
                      {!activeForexIsPlayable && (
                        <option value="" disabled className="bg-[#07120c] text-[#8EA699]">
                          {cfdPlayableAssets.length > 0 ? 'Selecionar par CFD...' : 'Sem pares CFD'}
                        </option>
                      )}
                      {cfdPlayableAssets.map((asset) => (
                        <option key={asset.name} value={asset.name} className="bg-[#07120c] text-[#EAF7F0]">
                          {asset.name} (CFD)
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* 2. TIMEFRAME FOREX */}
                <div className="flex items-center gap-2.5 lg:px-4 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-[#00FF91]/10 border border-[#00FF91]/25 flex items-center justify-center shrink-0">
                    <Clock className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <label
                      htmlFor="cfg-forex-timeframe"
                      className="block text-[10px] font-mono uppercase tracking-wider text-[#8EA699]"
                    >
                      Time Frame
                    </label>
                    <select
                      id="cfg-forex-timeframe"
                      aria-label="Time Frame Forex CFD"
                      value={fxConfig.timeframeSeconds}
                      onChange={(e) => onChangeForexTimeframe?.(Number(e.target.value))}
                      className="guany-config-select w-full py-0.5 text-sm font-mono font-bold text-[#F2FBF6] focus:outline-none cursor-pointer"
                    >
                      <option value={60} className="bg-[#07120c] text-[#EAF7F0]">M1</option>
                      <option value={300} className="bg-[#07120c] text-[#EAF7F0]">M5</option>
                      <option value={900} className="bg-[#07120c] text-[#EAF7F0]">M15</option>
                      <option value={3600} className="bg-[#07120c] text-[#EAF7F0]">H1</option>
                    </select>
                  </div>
                </div>

                {/* 3. VOLUME / ALAVANCAGEM */}
                <div className="flex items-center gap-2.5 lg:px-4 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-[#00FF91]/10 border border-[#00FF91]/25 flex items-center justify-center shrink-0">
                    <Scale className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('risco')}
                    className="min-w-0 flex-1 text-left hover:opacity-90"
                    title="Configurar volume e gestão de risco Forex CFD"
                  >
                    <span className="block text-[10px] font-mono uppercase tracking-wider text-[#8EA699]">
                      Volume / Risco
                    </span>
                    <span className="block py-0.5 text-sm font-mono font-bold text-[#F2FBF6] truncate">
                      {fxConfig.volumeMode === 'AUTO'
                        ? `${fxConfig.riskPercentPerTrade}% · ${fxConfig.leverage}x`
                        : `${fxConfig.fixedVolumeAmount} ${currency} · ${fxConfig.leverage}x`}
                    </span>
                  </button>
                </div>

                {/* 4. MODO */}
                <div className="flex items-center gap-2.5 lg:pl-4 min-w-0">
                  <span
                    className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                      snapshot.accountMode === 'REAL'
                        ? 'bg-[#FF4655] shadow-[0_0_8px_#FF4655]'
                        : snapshot.accountMode === 'TOURNAMENT'
                          ? 'bg-[#F5C451] shadow-[0_0_8px_#F5C451]'
                          : 'bg-[#00FF91] shadow-[0_0_8px_#00FF91]'
                    }`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <label
                      htmlFor="cfg-forex-mode"
                      className="block text-[10px] font-mono uppercase tracking-wider text-[#8EA699]"
                    >
                      Modo
                    </label>
                    <select
                      id="cfg-forex-mode"
                      aria-label="Modo de conta"
                      value={modeSelectValue}
                      disabled={anyEngineRunning || actionBusy}
                      onChange={(e) => handleModeSelectChange(e.target.value)}
                      className={`guany-config-select w-full py-0.5 text-sm font-mono font-bold focus:outline-none cursor-pointer disabled:opacity-60 ${
                        snapshot.accountMode === 'REAL'
                          ? 'text-[#FF4655]'
                          : snapshot.accountMode === 'TOURNAMENT'
                            ? 'text-[#F5C451]'
                            : 'text-[#00FF91]'
                      }`}
                    >
                      <option value="PRACTICE" className="bg-[#07120c] text-[#00FF91]">DEMO</option>
                      {tournamentBalances.length > 0 ? (
                        tournamentBalances.map((tb) => (
                          <option
                            key={`tfx-${tb.id}`}
                            value={`TOURNAMENT:${tb.id}`}
                            className="bg-[#07120c] text-[#F5C451]"
                          >
                            TORNEIO · {tb.tournamentName || `#${tb.id}`}
                          </option>
                        ))
                      ) : (
                        <option value="TOURNAMENT" className="bg-[#07120c] text-[#F5C451]">
                          TORNEIO (sem inscrição)
                        </option>
                      )}
                      <option value="REAL" className="bg-[#07120c] text-[#FF4655]">REAL</option>
                    </select>
                  </div>
                </div>
              </div>
            )}

            {tradingMode === 'BINARY' && (
              <div className="mt-2.5 pt-2.5 border-t border-[#00FF91]/12 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="cfg-selection-mode" className="text-[10px] font-mono uppercase tracking-wider text-[#8EA699] shrink-0">
                    Seleção de Pares
                  </label>
                  <select
                    id="cfg-selection-mode"
                    value={assetSelectionMode}
                    onChange={(e) => onChangeAssetSelectionMode?.(e.target.value as AssetSelectionMode)}
                    className="guany-config-select py-0.5 text-xs font-mono font-bold text-[#00FF91] focus:outline-none cursor-pointer text-right"
                  >
                    <option value="MANUAL" className="bg-[#07120c] text-[#EAF7F0]">MANUAL</option>
                    <option value="AUTO" className="bg-[#07120c] text-[#00FF91]">AUTOMÁTICO (Scanner)</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="cfg-strategy-select" className="text-[10px] font-mono uppercase tracking-wider text-[#8EA699] shrink-0">
                    Estratégia
                  </label>
                  <select
                    id="cfg-strategy-select"
                    value={preferredStrategy}
                    onChange={(e) => onChangePreferredStrategy?.(e.target.value as StrategyId)}
                    className="guany-config-select py-0.5 text-xs font-mono font-bold text-[#F2FBF6] focus:outline-none cursor-pointer text-right truncate max-w-[210px]"
                  >
                    <option value="AUTO" className="bg-[#07120c] text-[#00FF91]">AUTO (Selector Inteligente)</option>
                    <option value="LOGICA_DO_PRECO" className="bg-[#07120c] text-[#EAF7F0]">Lógica do Preço</option>
                    <option value="PRIMEIRO_REGISTO" className="bg-[#07120c] text-[#EAF7F0]">Primeiro Registo</option>
                    <option value="DUPLA_POSICAO" className="bg-[#07120c] text-[#EAF7F0]">Dupla Posição</option>
                    <option value="VELA_DE_COMANDO" className="bg-[#07120c] text-[#EAF7F0]">Vela de Comando</option>
                    <option value="SMC_ESTRUTURA_LIQUIDEZ" className="bg-[#07120c] text-[#EAF7F0]">SMC / Estrutura & Liquidez</option>
                    <option value="ROMPIMENTO_RETESTE" className="bg-[#07120c] text-[#EAF7F0]">Rompimento e Reteste</option>
                    <option value="TENDENCIA_CONFIRMACAO" className="bg-[#07120c] text-[#EAF7F0]">Tendência + Confirmação</option>
                    <option value="WYCKOFF" className="bg-[#07120c] text-[#EAF7F0]">Ciclo Wyckoff</option>
                  </select>
                </div>
              </div>
            )}

            {assetBlockNotice && (
              <div
                role="status"
                className="mt-2.5 pt-2.5 border-t border-[#F5C451]/20 flex items-center gap-2 text-xs text-[#F5C451]"
              >
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>{assetBlockNotice}</span>
              </div>
            )}
          </section>
        </div>

        {/* Right 4 cols: CONTROLO DO ROBÔ */}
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
            <span className="font-mono text-[10px] uppercase tracking-wider text-[#00FF91]">
              {tradingMode === 'FOREX_CFD' ? 'FOREX CFD' : 'BINÁRIAS'}
            </span>
          </div>

          <div className="grid grid-cols-2 xl:grid-cols-1 gap-2.5 flex-1">
            <button
              type="button"
              disabled={actionBusy || isRunning}
              onClick={() => onControlBot('start', tradingMode)}
              className="min-h-[48px] px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#00C872] to-[#00FF91] hover:from-[#00E07F] hover:to-[#33FFA8] disabled:opacity-45 text-[#020805] font-display font-extrabold text-xs sm:text-sm tracking-wide flex items-center justify-center gap-2.5 shadow-[0_0_24px_rgba(0,255,145,0.22)]"
            >
              <Play className="w-4 h-4 fill-current shrink-0" />
              <span className="whitespace-nowrap">INICIAR ROBÔ</span>
            </button>

            <button
              type="button"
              disabled={actionBusy || !isRunning}
              onClick={() => onControlBot('pause', tradingMode)}
              className="min-h-[46px] px-4 py-2.5 rounded-xl border border-[#557D69]/35 bg-[#0a1610] hover:border-[#F5C451]/60 hover:text-[#F5C451] disabled:opacity-45 text-[#EAF7F0] font-display font-bold text-xs sm:text-sm tracking-wide flex items-center justify-center gap-2.5"
            >
              <Pause className="w-4 h-4 fill-current shrink-0" />
              <span className="whitespace-nowrap">PAUSAR ROBÔ</span>
            </button>

            <button
              type="button"
              disabled={actionBusy || isStopped}
              onClick={() => onControlBot('stop', tradingMode)}
              className="min-h-[46px] px-4 py-2.5 rounded-xl border border-[#557D69]/35 bg-[#0a1610] hover:border-[#8EA699] disabled:opacity-45 text-[#EAF7F0] font-display font-bold text-xs sm:text-sm tracking-wide flex items-center justify-center gap-2.5"
            >
              <Square className="w-4 h-4 fill-current shrink-0" />
              <span className="whitespace-nowrap">PARAR ROBÔ</span>
            </button>

            <button
              type="button"
              disabled={actionBusy}
              onClick={() => onControlBot('emergency_stop', tradingMode)}
              className="min-h-[48px] px-4 py-2.5 rounded-xl border border-[#FF4655]/60 bg-gradient-to-r from-[#3a0c11] to-[#23070a] hover:from-[#4c1017] hover:to-[#2e090d] disabled:opacity-50 text-[#FF8A94] font-display font-extrabold text-xs sm:text-sm tracking-wide flex items-center justify-center gap-2.5 shadow-[0_0_22px_rgba(255,70,85,0.14)]"
            >
              <AlertTriangle className="w-4 h-4 text-[#FF4655] shrink-0" />
              <span className="whitespace-nowrap text-[#FF6B77]">EMERGÊNCIA</span>
            </button>
          </div>
        </aside>
      </div>

      {/* Middle Row: OPERAÇÃO / POSIÇÕES ATUAIS + ESTATÍSTICAS */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {tradingMode === 'BINARY' ? (
          <>
            {/* BINARY CURRENT OPERATION */}
            <section
              aria-label="Operação atual"
              className="lg:col-span-7 guany-auto-panel rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BarChart2 className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
                  <h2 className="font-display text-sm font-bold tracking-wider uppercase text-[#00FF91]">
                    Operação Atual
                  </h2>
                </div>
                {openTrade && (
                  <span className="font-mono text-xs font-semibold text-[#00FF91] tabular-nums">
                    Expira em {formatRemainingTime(openTrade.openedAt, openTrade.durationMinutes, nowMs)}
                  </span>
                )}
              </div>

              {!openTrade ? (
                <div className="flex items-center gap-4 py-2">
                  <div className="w-12 h-12 rounded-full border border-[#00FF91]/30 bg-[#05140c] flex items-center justify-center shrink-0">
                    <Clock className="w-6 h-6 text-[#00FF91]" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <p className="font-display text-base sm:text-lg font-semibold text-[#F2FBF6]">
                      Nenhuma operação em andamento.
                    </p>
                    <p className="text-xs sm:text-sm text-[#8EA699] mt-0.5">
                      O robô está à procura de uma oportunidade.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <span className="block text-[11px] text-[#8EA699]">Ativo</span>
                    <span className="font-mono text-sm font-bold text-[#F2FBF6] mt-0.5 block">
                      {openTrade.asset}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[11px] text-[#8EA699]">Direção</span>
                    <span
                      className={`font-mono text-sm font-bold mt-0.5 block ${
                        openTrade.direction === 'CALL' ? 'text-[#00FF91]' : 'text-[#FF4655]'
                      }`}
                    >
                      {openTrade.direction}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[11px] text-[#8EA699]">Valor da entrada</span>
                    <span className="font-mono text-sm font-bold text-[#F2FBF6] tabular-nums mt-0.5 block">
                      {openTrade.amount.toFixed(2)} {currency}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[11px] text-[#8EA699]">Hora da entrada</span>
                    <span className="font-mono text-xs font-medium text-[#EAF7F0] tabular-nums mt-0.5 block">
                      {formatClockTime(openTrade.openedAt)}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[11px] text-[#8EA699]">Tempo de expiração</span>
                    <span className="font-mono text-xs font-medium text-[#EAF7F0] tabular-nums mt-0.5 block">
                      {openTrade.durationMinutes} min
                    </span>
                  </div>
                  <div>
                    <span className="block text-[11px] text-[#8EA699]">Estado da operação</span>
                    <span className="font-mono text-xs font-semibold text-[#00FF91] mt-0.5 block">
                      Em andamento
                    </span>
                  </div>
                </div>
              )}
            </section>

            {/* BINARY STATS */}
            <section
              aria-label="Estatísticas"
              className="lg:col-span-5 guany-auto-panel rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-4"
            >
              <div className="flex items-center gap-2">
                <Trophy className="w-4 h-4 text-[#F5C451]" aria-hidden="true" />
                <h2 className="font-display text-sm font-bold tracking-wider uppercase text-[#00FF91]">
                  Estatísticas
                </h2>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center py-1">
                <div>
                  <span className="block text-[11px] text-[#8EA699]">Operações</span>
                  <span className="font-display text-2xl font-extrabold text-[#F2FBF6] tabular-nums mt-1 block">
                    {realStats.total}
                  </span>
                </div>
                <div>
                  <span className="block text-[11px] text-[#8EA699]">Vitórias</span>
                  <span className="font-display text-2xl font-extrabold text-[#00FF91] tabular-nums mt-1 block">
                    {realStats.wins}
                  </span>
                </div>
                <div>
                  <span className="block text-[11px] text-[#8EA699]">Derrotas</span>
                  <span className="font-display text-2xl font-extrabold text-[#FF4655] tabular-nums mt-1 block">
                    {realStats.losses}
                  </span>
                </div>
                <div>
                  <span className="block text-[11px] text-[#8EA699]">Lucro/Prejuízo</span>
                  <span
                    className={`font-mono text-lg sm:text-xl font-extrabold tabular-nums mt-1.5 block whitespace-nowrap ${
                      realStats.netProfit > 0
                        ? 'text-[#00FF91]'
                        : realStats.netProfit < 0
                          ? 'text-[#FF4655]'
                          : 'text-[#EAF7F0]'
                    }`}
                  >
                    {realStats.netProfit > 0 ? '+' : ''}
                    {realStats.netProfit.toFixed(2)} {currency}
                  </span>
                </div>
              </div>
            </section>
          </>
        ) : (
          <>
            {/* FOREX CFD OPEN POSITIONS / INTELLIGENCE */}
            <section
              aria-label="Posições Forex CFD abertas"
              className="lg:col-span-7 guany-auto-panel rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BarChart2 className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
                  <h2 className="font-display text-sm font-bold tracking-wider uppercase text-[#00FF91]">
                    Posições Abertas Forex CFD ({openForexPositions.length})
                  </h2>
                </div>
                {activeForexAnalysis && (
                  <span className="font-mono text-[11px] text-[#8EA699]">
                    Leitura {activeForexAsset}: {activeForexAnalysis.direction} ({activeForexAnalysis.confidenceScore}/100)
                  </span>
                )}
              </div>

              {openForexPositions.length === 0 ? (
                <div className="space-y-3 py-1">
                  <div className="flex items-center gap-4">
                    <div className="w-11 h-11 rounded-full border border-[#00FF91]/30 bg-[#05140c] flex items-center justify-center shrink-0">
                      <Clock className="w-5 h-5 text-[#00FF91]" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <p className="font-display text-base font-semibold text-[#F2FBF6]">
                        Nenhuma posição Forex CFD aberta.
                      </p>
                      <p className="text-xs text-[#8EA699] mt-0.5">
                        {activeForexAnalysis
                          ? activeForexAnalysis.summary
                          : 'O motor aguarda confluência multi-fator com Stop Loss e Take Profit validados.'}
                      </p>
                    </div>
                  </div>
                  {activeForexAnalysis && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-[#00FF91]/12 text-xs">
                      <div>
                        <span className="block text-[10px] text-[#8EA699]">Tendência / Estrutura</span>
                        <span className="font-mono font-semibold text-[#EAF7F0]">
                          {activeForexAnalysis.trend} · {activeForexAnalysis.structure}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[10px] text-[#8EA699]">Volatilidade</span>
                        <span className="font-mono font-semibold text-[#EAF7F0]">
                          {activeForexAnalysis.volatilityState}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[10px] text-[#8EA699]">Stop Loss Sugerido</span>
                        <span className="font-mono font-semibold text-[#FF4655] tabular-nums">
                          {formatPrice(activeForexAnalysis.suggestedStopLoss)}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[10px] text-[#8EA699]">Take Profit Sugerido</span>
                        <span className="font-mono font-semibold text-[#00FF91] tabular-nums">
                          {formatPrice(activeForexAnalysis.suggestedTakeProfit)}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {openForexPositions.slice(0, 3).map((pos) => {
                    const livePnl = pos.unrealizedPnl ?? 0;
                    return (
                    <div
                      key={pos.id}
                      className="p-3 rounded-xl bg-[#050807]/80 border border-[#00FF91]/20 grid grid-cols-2 sm:grid-cols-6 gap-2 items-center text-xs"
                    >
                      <div>
                        <span className="font-mono font-bold text-[#F2FBF6] block">{pos.asset}</span>
                        <span
                          className={`inline-flex items-center gap-0.5 font-mono font-bold ${
                            pos.direction === 'BUY' ? 'text-[#00FF91]' : 'text-[#FF4655]'
                          }`}
                        >
                          {pos.direction === 'BUY' ? (
                            <ArrowUpRight className="w-3.5 h-3.5" />
                          ) : (
                            <ArrowDownRight className="w-3.5 h-3.5" />
                          )}
                          {pos.direction}
                        </span>
                      </div>

                      <div>
                        <span className="block text-[10px] text-[#8EA699]">Entrada / Atual</span>
                        <span className="font-mono text-[#EAF7F0] tabular-nums">
                          {formatPrice(pos.entryPrice)} / {formatPrice(pos.currentPrice)}
                        </span>
                      </div>

                      <div>
                        <span className="block text-[10px] text-[#8EA699]">SL / TP</span>
                        <span className="font-mono text-[11px] tabular-nums">
                          <span className="text-[#FF4655]">{formatPrice(pos.stopLoss)}</span>
                          {' / '}
                          <span className="text-[#00FF91]">{formatPrice(pos.takeProfit)}</span>
                        </span>
                      </div>

                      <div>
                        <span className="block text-[10px] text-[#8EA699]">Volume</span>
                        <span className="font-mono text-[#EAF7F0] tabular-nums">
                          {pos.volume.toFixed(2)} {currency} ({pos.leverage}x)
                        </span>
                      </div>

                      <div>
                        <span className="block text-[10px] text-[#8EA699]">PnL em Tempo Real</span>
                        <span
                          className={`font-mono font-bold tabular-nums ${
                            livePnl > 0
                              ? 'text-[#00FF91]'
                              : livePnl < 0
                                ? 'text-[#FF4655]'
                                : 'text-[#EAF7F0]'
                          }`}
                        >
                          {livePnl >= 0 ? '+' : ''}
                          {livePnl.toFixed(2)} {currency}
                        </span>
                      </div>

                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => onCloseForexPosition?.(pos.id)}
                          className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[#FF4655]/45 bg-[#FF4655]/12 hover:bg-[#FF4655]/25 text-[#FF8A94] font-mono text-[11px] font-semibold flex items-center gap-1"
                        >
                          <X className="w-3 h-3" />
                          <span>Fechar</span>
                        </button>
                      </div>
                    </div>
                  );
                  })}
                </div>
              )}
            </section>

            {/* FOREX CFD STATS */}
            <section
              aria-label="Estatísticas Forex CFD"
              className="lg:col-span-5 guany-auto-panel rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-4"
            >
              <div className="flex items-center gap-2">
                <Trophy className="w-4 h-4 text-[#F5C451]" aria-hidden="true" />
                <h2 className="font-display text-sm font-bold tracking-wider uppercase text-[#00FF91]">
                  Estatísticas Forex CFD
                </h2>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center py-1">
                <div>
                  <span className="block text-[11px] text-[#8EA699]">Abertas</span>
                  <span className="font-display text-2xl font-extrabold text-[#F5C451] tabular-nums mt-1 block">
                    {forexStats.openCount}
                  </span>
                </div>
                <div>
                  <span className="block text-[11px] text-[#8EA699]">Operações</span>
                  <span className="font-display text-2xl font-extrabold text-[#F2FBF6] tabular-nums mt-1 block">
                    {forexStats.total}
                  </span>
                </div>
                <div>
                  <span className="block text-[11px] text-[#8EA699]">Ganho / Perda</span>
                  <span className="font-display text-xl font-extrabold text-[#EAF7F0] tabular-nums mt-1.5 block">
                    <span className="text-[#00FF91]">{forexStats.wins}</span>
                    {' / '}
                    <span className="text-[#FF4655]">{forexStats.losses}</span>
                  </span>
                </div>
                <div>
                  <span className="block text-[11px] text-[#8EA699]">PnL Total</span>
                  <span
                    className={`font-mono text-lg sm:text-xl font-extrabold tabular-nums mt-1.5 block whitespace-nowrap ${
                      forexStats.totalPnl > 0
                        ? 'text-[#00FF91]'
                        : forexStats.totalPnl < 0
                          ? 'text-[#FF4655]'
                          : 'text-[#EAF7F0]'
                    }`}
                  >
                    {forexStats.totalPnl > 0 ? '+' : ''}
                    {forexStats.totalPnl.toFixed(2)} {currency}
                  </span>
                </div>
              </div>
            </section>
          </>
        )}
      </div>

      {/* Bottom Row: ÚLTIMAS OPERAÇÕES + ESTADO DA LIGAÇÃO */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {tradingMode === 'BINARY' ? (
          <section
            aria-label="Últimas operações"
            className="xl:col-span-8 guany-auto-panel rounded-2xl p-4 sm:p-5 space-y-3"
          >
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
              <h2 className="font-display text-sm font-bold tracking-wider uppercase text-[#00FF91]">
                Últimas Operações
              </h2>
            </div>

            {latestFiveTrades.length === 0 ? (
              <p className="text-xs sm:text-sm text-[#8EA699] py-4 text-center">
                Nenhuma operação registada nesta conta ainda.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs sm:text-sm">
                  <thead className="border-b border-[#00FF91]/15 text-[11px] text-[#8EA699]">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Ativo</th>
                      <th className="py-2 px-3 font-medium">Direção</th>
                      <th className="py-2 px-3 font-medium">Resultado</th>
                      <th className="py-2 px-3 font-medium">Valor</th>
                      <th className="py-2 pl-3 font-medium text-right">Horário</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#00FF91]/10">
                    {latestFiveTrades.map((trade) => {
                      const isRejected = trade.status === 'REJECTED';
                      const isWin = trade.status === 'WIN';
                      const isLoss = trade.status === 'LOSS';
                      const isOpen = trade.status === 'OPEN';

                      return (
                        <tr key={trade.id} className="hover:bg-[#0c1d14]/60 transition-colors">
                          <td className="py-2.5 pr-3 font-mono font-semibold text-[#F2FBF6] whitespace-nowrap">
                            {trade.asset}
                          </td>
                          <td
                            className={`py-2.5 px-3 font-mono font-bold whitespace-nowrap ${
                              trade.direction === 'CALL' ? 'text-[#00FF91]' : 'text-[#FF4655]'
                            }`}
                          >
                            {trade.direction}
                          </td>
                          <td
                            className="py-2.5 px-3 whitespace-nowrap"
                            title={
                              isRejected
                                ? [
                                    trade.rejectionCategory
                                      ? getRejectionCategoryLabel(trade.rejectionCategory)
                                      : null,
                                    trade.rejectionReason,
                                    trade.rawBrokerResponse
                                      ? `Resposta original: ${trade.rawBrokerResponse}`
                                      : null,
                                  ]
                                    .filter(Boolean)
                                    .join(' — ') || 'Ordem rejeitada pela corretora'
                                : undefined
                            }
                          >
                            {isWin ? (
                              <span className="inline-flex items-center gap-1.5 font-medium text-[#00FF91]">
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                <span>Vitória</span>
                              </span>
                            ) : isLoss ? (
                              <span className="inline-flex items-center gap-1.5 font-medium text-[#FF4655]">
                                <XCircle className="w-3.5 h-3.5 shrink-0" />
                                <span>Derrota</span>
                              </span>
                            ) : isRejected ? (
                              <div className="space-y-0.5">
                                <span className="inline-flex items-center gap-1.5 font-medium text-[#F5C451]">
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                  <span>
                                    {trade.rejectionCategory
                                      ? `Rejeitada · ${getRejectionCategoryLabel(trade.rejectionCategory)}`
                                      : 'Rejeitada'}
                                  </span>
                                </span>
                                {trade.rejectionReason && (
                                  <span className="block text-[10px] text-[#8EA699] max-w-[200px] truncate">
                                    {trade.rejectionReason}
                                  </span>
                                )}
                              </div>
                            ) : isOpen ? (
                              <span className="inline-flex items-center gap-1.5 font-medium text-[#00FF91]/90">
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                                <span>Em curso</span>
                              </span>
                            ) : (
                              <span className="font-medium text-[#9BB3A6]">Empate</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-[#EAF7F0] whitespace-nowrap">
                            {trade.amount.toFixed(2)} {currency}
                          </td>
                          <td className="py-2.5 pl-3 font-mono tabular-nums text-right text-[#CFE4D8] whitespace-nowrap">
                            {formatClockTime(trade.openedAt)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ) : (
          <section
            aria-label="Últimas operações Forex CFD"
            className="xl:col-span-8 guany-auto-panel rounded-2xl p-4 sm:p-5 space-y-3"
          >
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-[#00FF91]" aria-hidden="true" />
              <h2 className="font-display text-sm font-bold tracking-wider uppercase text-[#00FF91]">
                Últimas Operações Forex CFD
              </h2>
            </div>

            {latestFiveForex.length === 0 ? (
              <p className="text-xs sm:text-sm text-[#8EA699] py-4 text-center">
                Nenhuma operação Forex CFD registada nesta conta ainda.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs sm:text-sm">
                  <thead className="border-b border-[#00FF91]/15 text-[11px] text-[#8EA699]">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Paridade</th>
                      <th className="py-2 px-3 font-medium">Direção</th>
                      <th className="py-2 px-3 font-medium">Entrada / SL / TP</th>
                      <th className="py-2 px-3 font-medium">Volume</th>
                      <th className="py-2 px-3 font-medium">Estado</th>
                      <th className="py-2 pl-3 font-medium text-right">PnL</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#00FF91]/10">
                    {latestFiveForex.map((pos) => {
                      const pnl = pos.status === 'OPEN' ? (pos.unrealizedPnl ?? 0) : pos.realizedPnl;
                      return (
                        <tr key={pos.id} className="hover:bg-[#0c1d14]/60 transition-colors">
                          <td className="py-2.5 pr-3 font-mono font-semibold text-[#F2FBF6] whitespace-nowrap">
                            {pos.asset}
                          </td>
                          <td
                            className={`py-2.5 px-3 font-mono font-bold whitespace-nowrap ${
                              pos.direction === 'BUY' ? 'text-[#00FF91]' : 'text-[#FF4655]'
                            }`}
                          >
                            {pos.direction}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] tabular-nums text-[#CFE4D8] whitespace-nowrap">
                            {formatPrice(pos.entryPrice)} ·{' '}
                            <span className="text-[#FF4655]">{formatPrice(pos.stopLoss)}</span> ·{' '}
                            <span className="text-[#00FF91]">{formatPrice(pos.takeProfit)}</span>
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-[#EAF7F0] whitespace-nowrap">
                            {pos.volume.toFixed(2)} {currency} ({pos.leverage}x)
                          </td>
                          <td
                            className="py-2.5 px-3 whitespace-nowrap"
                            title={
                              pos.rawBrokerResponse
                                ? `${pos.rejectionReason || ''}\nResposta original: ${pos.rawBrokerResponse}`
                                : pos.rejectionReason || undefined
                            }
                          >
                            {pos.status === 'OPEN' ? (
                              <span className="font-medium text-[#00FF91]">Aberta</span>
                            ) : pos.status === 'REJECTED' ? (
                              <span className="font-medium text-[#F5C451]">
                                {pos.rejectionCategory
                                  ? `Rejeitada · ${getRejectionCategoryLabel(pos.rejectionCategory)}`
                                  : 'Rejeitada'}
                              </span>
                            ) : (
                              <span className="font-medium text-[#CFE4D8]">Fechada</span>
                            )}
                          </td>
                          <td
                            className={`py-2.5 pl-3 font-mono font-semibold tabular-nums text-right whitespace-nowrap ${
                              pnl > 0 ? 'text-[#00FF91]' : pnl < 0 ? 'text-[#FF4655]' : 'text-[#8EA699]'
                            }`}
                          >
                            {pnl > 0 ? '+' : ''}
                            {pnl.toFixed(2)} {currency}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* ESTADO DA LIGAÇÃO */}
        <section
          aria-label="Estado da ligação"
          className="xl:col-span-4 guany-auto-panel rounded-2xl p-4 sm:p-5 flex items-center gap-4"
        >
          <div className="w-12 h-12 rounded-2xl border border-[#00FF91]/35 bg-[#04170d] flex items-center justify-center shrink-0">
            <ShieldCheck className="w-6 h-6 text-[#00FF91]" aria-hidden="true" />
          </div>

          <div className="flex-1 min-w-0 space-y-1.5 text-xs">
            <h2 className="font-display text-sm font-bold text-[#00FF91]">Ligação Segura</h2>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[#8EA699] flex items-center gap-1.5">
                <span className={`w-2 h-2 rounded-full shrink-0 ${brokerConnSummary.dot}`} aria-hidden="true" />
                <span>{brokerLabel}:</span>
              </span>
              <span className={`font-semibold ${brokerConnSummary.tone}`}>{brokerConnSummary.label}</span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[#8EA699] flex items-center gap-1.5">
                <span className={`w-2 h-2 rounded-full shrink-0 ${serverConnSummary.dot}`} aria-hidden="true" />
                <span>Servidor:</span>
              </span>
              <span className={`font-semibold ${serverConnSummary.tone}`}>{serverConnSummary.label}</span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[#8EA699]">Forex CFD:</span>
              <span
                className={`font-medium ${
                  snapshot.broker === 'QUOTEX' || cfdPlayableAssets.length === 0
                    ? 'text-[#F5C451]'
                    : 'text-[#00FF91]'
                }`}
              >
                {snapshot.broker === 'QUOTEX'
                  ? 'Não suportado'
                  : cfdPlayableAssets.length > 0
                    ? `${cfdPlayableAssets.length} pares ativos`
                    : 'Indisponível'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[#8EA699]">Sessão / Versão:</span>
              <span className="font-mono font-semibold text-[#CFE4D8]">
                {snapshot.accountMode === 'REAL'
                  ? 'REAL'
                  : snapshot.accountMode === 'TOURNAMENT'
                    ? 'TORNEIO'
                    : 'DEMO'}{' '}
                · v{appVersion}
              </span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
