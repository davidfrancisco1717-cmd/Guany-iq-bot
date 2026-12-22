import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Lock, Settings, ShieldAlert, X } from 'lucide-react';
import { getBrokerLabel, normalizeMarketType } from '../../shared/market.ts';
import type {
  AccountMode,
  AllowedMarketFilter,
  BotConfig,
  BotStatus,
  BrokerBalance,
  BrokerId,
  MarketType,
} from '../../shared/types.ts';
import {
  CONFIGURABLE_TIMEFRAMES,
  FIXED_EXPIRATIONS,
  FOREX_TIMEFRAMES,
} from '../utils/timeframeLabels.ts';
import { useBrokerTheme } from '../context/ThemeContext.tsx';
import { BrokerLogo } from './ui/BrokerLogo.tsx';

interface SettingsModalProps {
  open: boolean;
  broker: BrokerId;
  botStatus: BotStatus;
  selectedMarket?: MarketType;
  isAllStopped: boolean;
  accountMode: AccountMode;
  currency?: string;
  balances: BrokerBalance[];
  config: BotConfig;
  busy: boolean;
  onSaveConfig: (patch: Partial<BotConfig>) => Promise<void>;
  onSwitchAccount: (mode: AccountMode) => void;
  onClose: () => void;
}

export function SettingsModal({
  open,
  broker,
  botStatus,
  selectedMarket,
  isAllStopped,
  accountMode,
  currency = 'USD',
  balances,
  config,
  busy,
  onSaveConfig,
  onSwitchAccount,
  onClose,
}: SettingsModalProps) {
  const { theme } = useBrokerTheme();
  const isStopped = isAllStopped;
  const fx = config.forexConfig;

  const [tradingMode, setTradingMode] = useState<MarketType>(() =>
    normalizeMarketType(selectedMarket ?? config.selectedMarket ?? config.tradingMode, 'BINARY'),
  );
  // Binary state
  const [stakeAmount, setStakeAmount] = useState<string>(String(config.stakeAmount));
  const [referenceBalance, setReferenceBalance] = useState<string>(
    config.referenceBalance !== null && config.referenceBalance !== undefined
      ? String(config.referenceBalance)
      : '',
  );
  const [dailyProfitTarget, setDailyProfitTarget] = useState<string>(String(config.dailyProfitTarget));
  const [dailyLossLimit, setDailyLossLimit] = useState<string>(String(config.dailyLossLimit));
  const [maxDailyTrades, setMaxDailyTrades] = useState<string>(String(config.maxDailyTrades));
  const [maxConcurrentTrades, setMaxConcurrentTrades] = useState<string>(
    String(config.maxConcurrentTrades),
  );
  const [maxConsecutiveLosses, setMaxConsecutiveLosses] = useState<string>(
    String(config.maxConsecutiveLosses),
  );
  const [maxExposureAmount, setMaxExposureAmount] = useState<string>(
    config.maxExposureAmount && config.maxExposureAmount > 0 ? String(config.maxExposureAmount) : '',
  );
  const [allowedMarketCategories, setAllowedMarketCategories] = useState<AllowedMarketFilter>(
    config.allowedMarketCategories ?? 'BOTH',
  );
  const [galeEnabled, setGaleEnabled] = useState<boolean>(Boolean(config.galeConfig?.enabled));
  const [galeMaxLevels, setGaleMaxLevels] = useState<number>(config.galeConfig?.maxLevels ?? 2);
  const [galeMultiplier, setGaleMultiplier] = useState<string>(
    String(config.galeConfig?.multiplier ?? 2),
  );
  const [durationMinutes, setDurationMinutes] = useState<number>(config.durationMinutes);
  const [timeframeSeconds, setTimeframeSeconds] = useState<number>(config.timeframeSeconds);
  const [requireEntryConfirmation, setRequireEntryConfirmation] = useState<boolean>(
    Boolean(config.requireEntryConfirmation),
  );

  // Forex CFD state
  const [fxVolumeMode, setFxVolumeMode] = useState<'AUTO' | 'FIXED'>(fx?.volumeMode ?? 'AUTO');
  const [fxRiskPercent, setFxRiskPercent] = useState<string>(String(fx?.riskPercentPerTrade ?? 1));
  const [fxFixedVolume, setFxFixedVolume] = useState<string>(String(fx?.fixedVolumeAmount ?? 10));
  const [fxLeverage, setFxLeverage] = useState<string>(String(fx?.leverage ?? 100));
  const [fxSlAtrMult, setFxSlAtrMult] = useState<string>(String(fx?.stopLossAtrMultiplier ?? 1.5));
  const [fxTpRr, setFxTpRr] = useState<string>(String(fx?.takeProfitRiskReward ?? 2));
  const [fxTimeframeSec, setFxTimeframeSec] = useState<number>(fx?.timeframeSeconds ?? 300);
  const [fxProfitTarget, setFxProfitTarget] = useState<string>(String(fx?.dailyProfitTarget ?? 50));
  const [fxLossLimit, setFxLossLimit] = useState<string>(String(fx?.dailyLossLimit ?? 25));

  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTradingMode(
      normalizeMarketType(selectedMarket ?? config.selectedMarket ?? config.tradingMode, 'BINARY'),
    );
    setStakeAmount(String(config.stakeAmount));
    setReferenceBalance(
      config.referenceBalance !== null && config.referenceBalance !== undefined
        ? String(config.referenceBalance)
        : '',
    );
    setDailyProfitTarget(String(config.dailyProfitTarget));
    setDailyLossLimit(String(config.dailyLossLimit));
    setMaxDailyTrades(String(config.maxDailyTrades));
    setMaxConcurrentTrades(String(config.maxConcurrentTrades));
    setMaxConsecutiveLosses(String(config.maxConsecutiveLosses));
    setMaxExposureAmount(
      config.maxExposureAmount && config.maxExposureAmount > 0 ? String(config.maxExposureAmount) : '',
    );
    setAllowedMarketCategories(config.allowedMarketCategories ?? 'BOTH');
    setGaleEnabled(Boolean(config.galeConfig?.enabled));
    setGaleMaxLevels(config.galeConfig?.maxLevels ?? 2);
    setGaleMultiplier(String(config.galeConfig?.multiplier ?? 2));
    setDurationMinutes(config.durationMinutes);
    setTimeframeSeconds(config.timeframeSeconds);
    setRequireEntryConfirmation(Boolean(config.requireEntryConfirmation));

    const nextFx = config.forexConfig;
    setFxVolumeMode(nextFx?.volumeMode ?? 'AUTO');
    setFxRiskPercent(String(nextFx?.riskPercentPerTrade ?? 1));
    setFxFixedVolume(String(nextFx?.fixedVolumeAmount ?? 10));
    setFxLeverage(String(nextFx?.leverage ?? 100));
    setFxSlAtrMult(String(nextFx?.stopLossAtrMultiplier ?? 1.5));
    setFxTpRr(String(nextFx?.takeProfitRiskReward ?? 2));
    setFxTimeframeSec(nextFx?.timeframeSeconds ?? 300);
    setFxProfitTarget(String(nextFx?.dailyProfitTarget ?? 50));
    setFxLossLimit(String(nextFx?.dailyLossLimit ?? 25));

    setLocalError(null);
  }, [open, config, selectedMarket]);

  const galePreview = useMemo(() => {
    const base = Math.max(1, Number(stakeAmount) || 1);
    const mult = Math.max(1.1, Math.min(5, Number(galeMultiplier) || 2));
    const maxLvl = Math.max(1, Math.min(5, Math.round(galeMaxLevels)));
    const levels: Array<{ level: number; stake: number; cumulative: number }> = [];
    let cumulative = 0;
    const loopEnd = galeEnabled ? maxLvl : 0;
    for (let lvl = 0; lvl <= loopEnd; lvl += 1) {
      const stake = Number((base * Math.pow(mult, lvl)).toFixed(2));
      cumulative = Number((cumulative + stake).toFixed(2));
      levels.push({ level: lvl, stake, cumulative });
    }
    return {
      levels,
      maxExposure: cumulative,
    };
  }, [stakeAmount, galeEnabled, galeMaxLevels, galeMultiplier]);

  if (!open) return null;

  const demoBal = balances.find((b) => b.mode === 'PRACTICE');
  const realBal = balances.find((b) => b.mode === 'REAL');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isStopped) {
      setLocalError('Pare o robô antes de alterar as configurações.');
      return;
    }

    if (tradingMode === 'FOREX') {
      const parsedRisk = Number(fxRiskPercent);
      const parsedFixedVol = Number(fxFixedVolume);
      const parsedLev = Math.round(Number(fxLeverage));
      const parsedSl = Number(fxSlAtrMult);
      const parsedTp = Number(fxTpRr);
      const parsedGoal = Number(fxProfitTarget);
      const parsedLoss = Number(fxLossLimit);

      if (fxVolumeMode === 'AUTO' && (!Number.isFinite(parsedRisk) || parsedRisk < 0.25 || parsedRisk > 10)) {
        setLocalError('O risco por operação Forex deve ficar entre 0.25% e 10%.');
        return;
      }
      if (fxVolumeMode === 'FIXED' && (!Number.isFinite(parsedFixedVol) || parsedFixedVol < 1)) {
        setLocalError('O volume fixo Forex deve ser de pelo menos 1 USD.');
        return;
      }
      if (!Number.isFinite(parsedLev) || parsedLev < 1 || parsedLev > 500) {
        setLocalError('A alavancagem deve ficar entre 1x e 500x.');
        return;
      }
      if (!Number.isFinite(parsedSl) || parsedSl < 0.8 || parsedSl > 5) {
        setLocalError('O multiplicador de amplitude do Stop Loss deve ficar entre 0.8x e 5x.');
        return;
      }
      if (!Number.isFinite(parsedTp) || parsedTp < 1 || parsedTp > 6) {
        setLocalError('O rácio Risco/Retorno de Take Profit deve ficar entre 1.0 e 6.0.');
        return;
      }
      if (!Number.isFinite(parsedGoal) || parsedGoal < 1 || !Number.isFinite(parsedLoss) || parsedLoss < 1) {
        setLocalError('A meta e o Stop Loss diário Forex devem ser de pelo menos 1.');
        return;
      }

      setLocalError(null);
      try {
        await onSaveConfig({
          selectedMarket: 'FOREX',
          tradingMode: 'FOREX',
          preferredStrategy: config.preferredStrategy ?? 'AUTO',
          forexConfig: {
            activeForexAsset: config.forexConfig?.activeForexAsset ?? 'EURUSD',
            selectedForexAssets: config.forexConfig?.selectedForexAssets ?? ['EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD'],
            timeframeSeconds: fxTimeframeSec,
            volumeMode: fxVolumeMode,
            riskPercentPerTrade: parsedRisk,
            fixedVolumeAmount: parsedFixedVol,
            leverage: parsedLev,
            stopLossAtrMultiplier: parsedSl,
            takeProfitRiskReward: parsedTp,
            maxConcurrentPositions: config.forexConfig?.maxConcurrentPositions ?? 2,
            dailyProfitTarget: parsedGoal,
            dailyLossLimit: parsedLoss,
            maxDailyTrades: config.forexConfig?.maxDailyTrades ?? 15,
            minConfidence: config.forexConfig?.minConfidence ?? 72,
            cooldownSeconds: config.forexConfig?.cooldownSeconds ?? 120,
          },
        });
        onClose();
      } catch (err) {
        setLocalError(err instanceof Error ? err.message : 'Erro ao guardar configurações Forex.');
      }
      return;
    }

    const parsedStake = Number(stakeAmount);
    const parsedTarget = Number(dailyProfitTarget);
    const parsedLoss = Number(dailyLossLimit);
    const parsedMaxDailyTrades = Math.round(Number(maxDailyTrades));
    const parsedMaxConcurrent = Math.round(Number(maxConcurrentTrades));
    const parsedMaxConsecLoss = Math.round(Number(maxConsecutiveLosses));
    const parsedMaxExposure = maxExposureAmount.trim() ? Number(maxExposureAmount) : 0;
    const parsedGaleMult = Number(galeMultiplier);
    const parsedRefBal = referenceBalance.trim() ? Number(referenceBalance) : null;

    if (!Number.isFinite(parsedStake) || parsedStake < 1) {
      setLocalError(`O valor de entrada deve ser de pelo menos 1 ${currency}.`);
      return;
    }
    if (parsedRefBal !== null && (!Number.isFinite(parsedRefBal) || parsedRefBal <= 0)) {
      setLocalError('A banca de referência personalizada deve ser positiva ou deixada vazia.');
      return;
    }
    if (!Number.isFinite(parsedTarget) || parsedTarget < 1) {
      setLocalError('A meta financeira líquida (Stop Win) deve ser de pelo menos 1.');
      return;
    }
    if (!Number.isFinite(parsedLoss) || parsedLoss < 1) {
      setLocalError('O limite de perda (Stop Loss) deve ser de pelo menos 1.');
      return;
    }
    if (!Number.isFinite(parsedMaxDailyTrades) || parsedMaxDailyTrades < 1) {
      setLocalError('O máximo de operações deve ser de pelo menos 1.');
      return;
    }
    if (!Number.isFinite(parsedMaxConcurrent) || parsedMaxConcurrent < 1 || parsedMaxConcurrent > 10) {
      setLocalError('As operações simultâneas devem ficar entre 1 e 10.');
      return;
    }
    if (!Number.isFinite(parsedMaxConsecLoss) || parsedMaxConsecLoss < 1) {
      setLocalError('O limite de perdas consecutivas deve ser de pelo menos 1.');
      return;
    }
    if (!Number.isFinite(parsedMaxExposure) || parsedMaxExposure < 0) {
      setLocalError('A exposição máxima deve ser 0 (sem teto) ou um valor positivo.');
      return;
    }
    if (galeEnabled && (!Number.isFinite(parsedGaleMult) || parsedGaleMult < 1.1 || parsedGaleMult > 5)) {
      setLocalError('O multiplicador do Gale deve ficar entre 1.1x e 5.0x.');
      return;
    }

    setLocalError(null);
    try {
      await onSaveConfig({
        selectedMarket: 'BINARY',
        tradingMode: 'BINARY',
        assetSelectionMode: config.assetSelectionMode ?? 'AUTO',
        preferredStrategy: config.preferredStrategy ?? 'AUTO',
        allowedMarketCategories,
        referenceBalance: parsedRefBal,
        stakeAmount: parsedStake,
        dailyProfitTarget: parsedTarget,
        dailyLossLimit: parsedLoss,
        maxDailyTrades: parsedMaxDailyTrades,
        maxConcurrentTrades: parsedMaxConcurrent,
        maxConsecutiveLosses: parsedMaxConsecLoss,
        galeConfig: {
          enabled: galeEnabled,
          maxLevels: Math.max(1, Math.min(5, Math.round(galeMaxLevels))),
          multiplier: Number(Math.max(1.1, Math.min(5, parsedGaleMult || 2)).toFixed(2)),
        },
        durationMinutes,
        timeframeSeconds,
        requireEntryConfirmation,
        maxExposureAmount: parsedMaxExposure > 0 ? Number(parsedMaxExposure.toFixed(2)) : 0,
      });
      onClose();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Erro ao guardar configurações.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-4 overflow-y-auto">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        className="w-full max-w-xl terminal-panel rounded-xl overflow-hidden shadow-2xl my-auto"
      >
        <div className="px-5 py-4 border-b border-[var(--theme-border-muted)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Settings className="w-5 h-5" style={{ color: theme.accentNeon }} />
            <div>
              <h2
                id="settings-modal-title"
                className="font-display text-base font-semibold text-[var(--theme-text-primary)]"
              >
                Configurações Operacionais
              </h2>
              <p className="text-[11px] text-[var(--theme-text-muted)]">
                Escolha o mercado e configure os parâmetros de risco do motor respetivo
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar configurações"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-[var(--theme-text-muted)] hover:text-[var(--theme-text-primary)] hover:bg-[var(--theme-bg-surface)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4">
          {!isStopped && (
            <div
              role="alert"
              className="p-3.5 rounded-lg border border-[#F5C451]/45 bg-[#F5C451]/10 text-xs text-[#F5C451] flex items-start gap-2.5"
            >
              <Lock className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Motor {botStatus === 'RUNNING' ? 'em execução' : 'pausado'}. As configurações só podem ser alteradas com o robô parado.
              </span>
            </div>
          )}

          {localError && (
            <div className="p-3 rounded-lg border border-[#FF4655]/45 bg-[#FF4655]/12 text-xs text-[#FF8A94]">
              {localError}
            </div>
          )}

          {/* Seleção de Mercado (Binárias vs Forex CFD) */}
          <div className="space-y-2">
            <span className="block text-xs font-medium text-[var(--theme-text-primary)]">
              Mercado / Motor de Análise
            </span>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={!isStopped || busy}
                onClick={() => setTradingMode('BINARY')}
                style={
                  tradingMode === 'BINARY'
                    ? {
                        borderColor: theme.accent,
                        backgroundColor: theme.accentSoft,
                      }
                    : undefined
                }
                className={`min-h-[48px] px-3.5 py-2 rounded-lg border text-left transition-colors disabled:opacity-50 ${
                  tradingMode === 'BINARY'
                    ? 'text-[var(--theme-text-primary)]'
                    : 'border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text-primary)]'
                }`}
              >
                <span
                  className="block font-mono text-xs font-semibold"
                  style={{ color: tradingMode === 'BINARY' ? theme.textAccent : theme.textSecondary }}
                >
                  OPÇÕES BINÁRIAS
                </span>
                <span className="block text-[11px] text-[var(--theme-text-muted)]">
                  A Lógica do Preço · CALL / PUT
                </span>
              </button>

              <button
                type="button"
                disabled={!isStopped || busy}
                onClick={() => setTradingMode('FOREX')}
                style={
                  tradingMode === 'FOREX'
                    ? {
                        borderColor: theme.accent,
                        backgroundColor: theme.accentSoft,
                      }
                    : undefined
                }
                className={`min-h-[48px] px-3.5 py-2 rounded-lg border text-left transition-colors disabled:opacity-50 ${
                  tradingMode === 'FOREX'
                    ? 'text-[var(--theme-text-primary)]'
                    : 'border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text-primary)]'
                }`}
              >
                <span
                  className="block font-mono text-xs font-semibold"
                  style={{ color: tradingMode === 'FOREX' ? theme.textAccent : theme.textSecondary }}
                >
                  FOREX CFD
                </span>
                <span className="block text-[11px] text-[var(--theme-text-muted)]">
                  SMC & Wyckoff · BUY / SELL
                </span>
              </button>
            </div>
            {tradingMode === 'FOREX' && (broker === 'QUOTEX' || broker === 'DERIV') && (
              <p className="text-[11px] text-[#F5C451] flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                <span>A {getBrokerLabel(broker)} suporta apenas Opções Binárias nesta integração — CFDs não são simulados.</span>
              </p>
            )}
          </div>

          {/* Tipo de conta */}
          <div className="space-y-2">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--theme-text-primary)]">
              <span>Tipo de Conta na</span>
              <BrokerLogo broker={broker} size="xs" />
              <span>{getBrokerLabel(broker)}</span>
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={!isStopped || busy}
                onClick={() => onSwitchAccount('PRACTICE')}
                style={
                  accountMode === 'PRACTICE'
                    ? {
                        borderColor: theme.accent,
                        backgroundColor: theme.accentSoft,
                      }
                    : undefined
                }
                className={`min-h-[48px] px-3.5 py-2.5 rounded-lg border text-left transition-colors disabled:opacity-50 ${
                  accountMode === 'PRACTICE'
                    ? 'text-[var(--theme-text-primary)]'
                    : 'border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text-primary)]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span
                    className="font-mono text-xs font-semibold"
                    style={{ color: theme.textAccent }}
                  >
                    CONTA DEMO
                  </span>
                  {accountMode === 'PRACTICE' && (
                    <span
                      className="font-mono text-[10px]"
                      style={{ color: theme.textAccent }}
                    >
                      ATIVA
                    </span>
                  )}
                </div>
                <p className="font-mono text-xs text-[var(--theme-text-primary)] opacity-85 mt-0.5 tabular-nums">
                  {demoBal ? `${demoBal.amount.toFixed(2)} ${demoBal.currency}` : 'PRACTICE'}
                </p>
              </button>

              <button
                type="button"
                disabled={!isStopped || busy}
                onClick={() => onSwitchAccount('REAL')}
                className={`min-h-[48px] px-3.5 py-2.5 rounded-lg border text-left transition-colors disabled:opacity-50 ${
                  accountMode === 'REAL'
                    ? 'border-[#FF4655] bg-[#FF4655]/12 text-[var(--theme-text-primary)]'
                    : 'border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text-primary)]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-semibold text-[#F5C451]">CONTA REAL</span>
                  {accountMode === 'REAL' && (
                    <span className="font-mono text-[10px] text-[#FF4655]">ATIVA</span>
                  )}
                </div>
                <p className="font-mono text-xs text-[var(--theme-text-primary)] opacity-85 mt-0.5 tabular-nums">
                  {realBal ? `${realBal.amount.toFixed(2)} ${realBal.currency}` : 'Capital Real'}
                </p>
              </button>
            </div>
            <p className="text-[11px] text-[var(--theme-text-muted)] flex items-center gap-1.5">
              <ShieldAlert className="w-3.5 h-3.5 text-[#F5C451] shrink-0" />
              <span>Alternar para Conta REAL exige confirmação explícita do utilizador.</span>
            </p>
          </div>

          {tradingMode === 'FOREX' ? (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <span className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    Modo de Volume
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={!isStopped || busy}
                      onClick={() => setFxVolumeMode('AUTO')}
                      style={
                        fxVolumeMode === 'AUTO'
                          ? {
                              borderColor: theme.accent,
                              backgroundColor: theme.accentSoft,
                              color: theme.textAccent,
                            }
                          : undefined
                      }
                      className={`min-h-[44px] rounded-lg border font-mono text-xs font-semibold disabled:opacity-50 ${
                        fxVolumeMode === 'AUTO'
                          ? ''
                          : 'border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-muted)]'
                      }`}
                    >
                      Auto (%)
                    </button>
                    <button
                      type="button"
                      disabled={!isStopped || busy}
                      onClick={() => setFxVolumeMode('FIXED')}
                      style={
                        fxVolumeMode === 'FIXED'
                          ? {
                              borderColor: theme.accent,
                              backgroundColor: theme.accentSoft,
                              color: theme.textAccent,
                            }
                          : undefined
                      }
                      className={`min-h-[44px] rounded-lg border font-mono text-xs font-semibold disabled:opacity-50 ${
                        fxVolumeMode === 'FIXED'
                          ? ''
                          : 'border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-muted)]'
                      }`}
                    >
                      Fixo
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="cfg-fx-vol" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    {fxVolumeMode === 'AUTO' ? 'Risco por Entrada (%)' : 'Volume Fixo (USD)'}
                  </label>
                  <input
                    id="cfg-fx-vol"
                    type="number"
                    min={fxVolumeMode === 'AUTO' ? 0.25 : 1}
                    max={fxVolumeMode === 'AUTO' ? 10 : undefined}
                    step={fxVolumeMode === 'AUTO' ? '0.25' : '1'}
                    disabled={!isStopped || busy}
                    value={fxVolumeMode === 'AUTO' ? fxRiskPercent : fxFixedVolume}
                    onChange={(e) =>
                      fxVolumeMode === 'AUTO'
                        ? setFxRiskPercent(e.target.value)
                        : setFxFixedVolume(e.target.value)
                    }
                    className="w-full min-h-[44px] px-3 py-2 border text-sm font-mono text-[var(--theme-text-primary)] tabular-nums disabled:opacity-50"
                  />
                </div>

                <div>
                  <label htmlFor="cfg-fx-lev" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    Alavancagem (x)
                  </label>
                  <input
                    id="cfg-fx-lev"
                    type="number"
                    min={1}
                    max={500}
                    step="1"
                    disabled={!isStopped || busy}
                    value={fxLeverage}
                    onChange={(e) => setFxLeverage(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 border text-sm font-mono text-[var(--theme-accent-text)] tabular-nums disabled:opacity-50"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <label htmlFor="cfg-fx-tf" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    Timeframe Forex
                  </label>
                  <select
                    id="cfg-fx-tf"
                    disabled={!isStopped || busy}
                    value={fxTimeframeSec}
                    onChange={(e) => setFxTimeframeSec(Number(e.target.value))}
                    className="w-full min-h-[44px] px-3 py-2 border text-sm font-mono text-[var(--theme-text-primary)] disabled:opacity-50"
                  >
                    {FOREX_TIMEFRAMES.map((tf) => (
                      <option key={tf.seconds} value={tf.seconds} className="bg-[var(--theme-bg-panel)] text-[var(--theme-text-primary)]">
                        {tf.description}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="cfg-fx-sl" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    Stop Loss (Amplitude x)
                  </label>
                  <input
                    id="cfg-fx-sl"
                    type="number"
                    min={0.8}
                    max={5}
                    step="0.1"
                    disabled={!isStopped || busy}
                    value={fxSlAtrMult}
                    onChange={(e) => setFxSlAtrMult(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 border text-sm font-mono text-[#FF4655] tabular-nums disabled:opacity-50"
                  />
                </div>

                <div>
                  <label htmlFor="cfg-fx-tp" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    Take Profit (R:R)
                  </label>
                  <input
                    id="cfg-fx-tp"
                    type="number"
                    min={1}
                    max={6}
                    step="0.1"
                    disabled={!isStopped || busy}
                    value={fxTpRr}
                    onChange={(e) => setFxTpRr(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 border text-sm font-mono text-[#00FF91] tabular-nums disabled:opacity-50"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor="cfg-fx-goal" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    Meta Diária Forex (USD)
                  </label>
                  <input
                    id="cfg-fx-goal"
                    type="number"
                    min={1}
                    step="1"
                    disabled={!isStopped || busy}
                    value={fxProfitTarget}
                    onChange={(e) => setFxProfitTarget(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 border text-sm font-mono text-[#00FF91] tabular-nums disabled:opacity-50"
                  />
                </div>
                <div>
                  <label htmlFor="cfg-fx-loss" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    Stop Loss Diário Forex (USD)
                  </label>
                  <input
                    id="cfg-fx-loss"
                    type="number"
                    min={1}
                    step="1"
                    disabled={!isStopped || busy}
                    value={fxLossLimit}
                    onChange={(e) => setFxLossLimit(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 border text-sm font-mono text-[#FF4655] tabular-nums disabled:opacity-50"
                  />
                </div>
              </div>
            </>
          ) : (
            <>
              {/* Valores financeiros Binárias */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <label htmlFor="cfg-stake" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    Valor de entrada ({currency})
                  </label>
                  <input
                    id="cfg-stake"
                    type="number"
                    min={1}
                    step="0.5"
                    disabled={!isStopped || busy}
                    value={stakeAmount}
                    onChange={(e) => setStakeAmount(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 border text-sm font-mono text-[var(--theme-text-primary)] tabular-nums disabled:opacity-50"
                  />
                  <p className="text-[10px] text-[var(--theme-text-muted)] mt-1">
                    {galeEnabled ? `Base para sequência Gale (${currency})` : `Entrada fixa (${currency})`}
                  </p>
                </div>

                <div>
                  <label htmlFor="cfg-stop-win" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    Meta líquida ({currency})
                  </label>
                  <input
                    id="cfg-stop-win"
                    type="number"
                    min={1}
                    step="1"
                    disabled={!isStopped || busy}
                    value={dailyProfitTarget}
                    onChange={(e) => setDailyProfitTarget(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 border text-sm font-mono text-[#00FF91] tabular-nums disabled:opacity-50"
                  />
                  <p className="text-[10px] text-[var(--theme-text-muted)] mt-1">Para ao atingir lucro líquido (META ATINGIDA)</p>
                </div>

                <div>
                  <label htmlFor="cfg-stop-loss" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    Stop Loss ({currency})
                  </label>
                  <input
                    id="cfg-stop-loss"
                    type="number"
                    min={1}
                    step="1"
                    disabled={!isStopped || busy}
                    value={dailyLossLimit}
                    onChange={(e) => setDailyLossLimit(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 border text-sm font-mono text-[#FF4655] tabular-nums disabled:opacity-50"
                  />
                  <p className="text-[10px] text-[var(--theme-text-muted)] mt-1">Limite máximo de perda da sessão</p>
                </div>
              </div>

              {/* Limites Operacionais & Banca de Referência */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div>
                  <label htmlFor="cfg-ref-bal" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    Banca ref. ({currency})
                  </label>
                  <input
                    id="cfg-ref-bal"
                    type="number"
                    min={1}
                    step="1"
                    placeholder="Auto"
                    disabled={!isStopped || busy}
                    value={referenceBalance}
                    onChange={(e) => setReferenceBalance(e.target.value)}
                    className="w-full min-h-[42px] px-3 py-2 border text-sm font-mono text-[var(--theme-text-primary)] tabular-nums disabled:opacity-50"
                  />
                </div>
                <div>
                  <label htmlFor="cfg-max-trades" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    Máx. operações
                  </label>
                  <input
                    id="cfg-max-trades"
                    type="number"
                    min={1}
                    max={500}
                    disabled={!isStopped || busy}
                    value={maxDailyTrades}
                    onChange={(e) => setMaxDailyTrades(e.target.value)}
                    className="w-full min-h-[42px] px-3 py-2 border text-sm font-mono text-[var(--theme-text-primary)] tabular-nums disabled:opacity-50"
                  />
                </div>
                <div>
                  <label htmlFor="cfg-max-concurrent" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    Simultâneas
                  </label>
                  <input
                    id="cfg-max-concurrent"
                    type="number"
                    min={1}
                    max={10}
                    disabled={!isStopped || busy}
                    value={maxConcurrentTrades}
                    onChange={(e) => setMaxConcurrentTrades(e.target.value)}
                    className="w-full min-h-[42px] px-3 py-2 border text-sm font-mono text-[var(--theme-text-primary)] tabular-nums disabled:opacity-50"
                  />
                </div>
                <div>
                  <label htmlFor="cfg-max-consec-loss" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    Perdas seg. máx.
                  </label>
                  <input
                    id="cfg-max-consec-loss"
                    type="number"
                    min={1}
                    max={20}
                    disabled={!isStopped || busy}
                    value={maxConsecutiveLosses}
                    onChange={(e) => setMaxConsecutiveLosses(e.target.value)}
                    className="w-full min-h-[42px] px-3 py-2 border text-sm font-mono text-[var(--theme-text-primary)] tabular-nums disabled:opacity-50"
                  />
                </div>
                <div>
                  <label htmlFor="cfg-max-exposure" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    Exposição máx. ({currency})
                  </label>
                  <input
                    id="cfg-max-exposure"
                    type="number"
                    min={0}
                    step="0.5"
                    placeholder="Sem teto"
                    disabled={!isStopped || busy}
                    value={maxExposureAmount}
                    onChange={(e) => setMaxExposureAmount(e.target.value)}
                    className="w-full min-h-[42px] px-3 py-2 border text-sm font-mono text-[var(--theme-text-primary)] tabular-nums disabled:opacity-50"
                  />
                  <p className="text-[10px] text-[var(--theme-text-muted)] mt-1">
                    0 ou vazio = sem teto adicional
                  </p>
                </div>
              </div>

              {Number(maxExposureAmount) > 0 && Number(stakeAmount) > Number(maxExposureAmount) && (
                <div className="p-2.5 rounded-lg border border-[#FF4655]/45 bg-[#FF4655]/10 text-xs text-[#FF8A94] font-mono">
                  Incompatibilidade: a entrada ({Number(stakeAmount).toFixed(2)} {currency}) excede a exposição máxima configurada ({Number(maxExposureAmount).toFixed(2)} {currency}). O sistema bloqueará novas ordens sem alterar a entrada.
                </div>
              )}

              {/* Filtro de Mercado (Mercado Aberto vs OTC) */}
              <div className="space-y-2">
                <span className="block text-xs font-medium text-[var(--theme-text-primary)]">
                  Mercados permitidos (históricos separados)
                </span>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'BOTH', label: 'Aberto + OTC' },
                      { id: 'OPEN_ONLY', label: 'Só Mercado Aberto' },
                      { id: 'OTC_ONLY', label: 'Só OTC' },
                    ] as Array<{ id: AllowedMarketFilter; label: string }>
                  ).map((opt) => {
                    const active = allowedMarketCategories === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={!isStopped || busy}
                        onClick={() => setAllowedMarketCategories(opt.id)}
                        style={
                          active
                            ? { borderColor: theme.accent, backgroundColor: theme.accentSoft }
                            : undefined
                        }
                        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg border text-xs font-mono font-semibold transition-colors disabled:opacity-50 ${
                          active
                            ? 'text-[var(--theme-text-primary)]'
                            : 'border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-muted)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Expiração & Timeframe */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor="cfg-expiration" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    Tempo de expiração
                  </label>
                  <select
                    id="cfg-expiration"
                    disabled={!isStopped || busy}
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(Number(e.target.value))}
                    className="w-full min-h-[44px] px-3 py-2 border text-sm font-mono text-[var(--theme-text-primary)] disabled:opacity-50"
                  >
                    {FIXED_EXPIRATIONS.map((exp) => (
                      <option key={exp.minutes} value={exp.minutes} className="bg-[var(--theme-bg-panel)] text-[var(--theme-text-primary)]">
                        {exp.label}
                      </option>
                    ))}
                  </select>
                  <p className="text-[10px] text-[var(--theme-text-muted)] mt-1">
                    Expiração fixa da sessão (nunca alterada pelo robô)
                  </p>
                </div>

                <div>
                  <label htmlFor="cfg-timeframe" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1.5">
                    Timeframe de análise
                  </label>
                  <select
                    id="cfg-timeframe"
                    disabled={!isStopped || busy}
                    value={timeframeSeconds}
                    onChange={(e) => setTimeframeSeconds(Number(e.target.value))}
                    className="w-full min-h-[44px] px-3 py-2 border text-sm font-mono text-[var(--theme-text-primary)] disabled:opacity-50"
                  >
                    {CONFIGURABLE_TIMEFRAMES.map((tf) => (
                      <option key={tf.seconds} value={tf.seconds} className="bg-[var(--theme-bg-panel)] text-[var(--theme-text-primary)]">
                        {tf.description}
                      </option>
                    ))}
                  </select>
                  <p className="text-[10px] text-[var(--theme-text-muted)] mt-1">
                    Usado para leitura de velas e catalogação por período
                  </p>
                </div>
              </div>

              {/* Gestão de Gale (Desligado por padrão, limitado por níveis e Stop Loss) */}
              <div className="rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="block text-xs font-semibold text-[var(--theme-text-primary)]">
                      Recuperação (Gale)
                    </span>
                    <span className="block text-[11px] text-[var(--theme-text-muted)]">
                      Desligado por padrão · Nunca infinito · Limitado por Stop Loss e saldo
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={!isStopped || busy}
                      onClick={() => setGaleEnabled(false)}
                      style={
                        !galeEnabled
                          ? { borderColor: theme.accent, backgroundColor: theme.accentSoft }
                          : undefined
                      }
                      className={`px-3 py-1.5 rounded-md border font-mono text-xs font-bold disabled:opacity-50 ${
                        !galeEnabled
                          ? 'text-[var(--theme-text-primary)]'
                          : 'border-[var(--theme-border-muted)] text-[var(--theme-text-muted)]'
                      }`}
                    >
                      DESLIGADO
                    </button>
                    <button
                      type="button"
                      disabled={!isStopped || busy}
                      onClick={() => setGaleEnabled(true)}
                      style={
                        galeEnabled
                          ? { borderColor: '#F5C451', backgroundColor: 'rgba(245, 196, 81, 0.14)' }
                          : undefined
                      }
                      className={`px-3 py-1.5 rounded-md border font-mono text-xs font-bold disabled:opacity-50 ${
                        galeEnabled
                          ? 'text-[#F5C451]'
                          : 'border-[var(--theme-border-muted)] text-[var(--theme-text-muted)]'
                      }`}
                    >
                      LIGADO
                    </button>
                  </div>
                </div>

                {galeEnabled && (
                  <div className="space-y-3 pt-2 border-t border-[var(--theme-border-muted)]">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="cfg-gale-levels" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1">
                          Máx. níveis Gale
                        </label>
                        <select
                          id="cfg-gale-levels"
                          disabled={!isStopped || busy}
                          value={galeMaxLevels}
                          onChange={(e) => setGaleMaxLevels(Number(e.target.value))}
                          className="w-full min-h-[40px] px-3 py-1.5 border text-sm font-mono text-[var(--theme-text-primary)] disabled:opacity-50"
                        >
                          {[1, 2, 3, 4, 5].map((n) => (
                            <option key={n} value={n} className="bg-[var(--theme-bg-panel)] text-[var(--theme-text-primary)]">
                              {n} {n === 1 ? 'nível (G1)' : `níveis (até G${n})`}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="cfg-gale-mult" className="block text-xs font-medium text-[var(--theme-text-primary)] mb-1">
                          Multiplicador
                        </label>
                        <input
                          id="cfg-gale-mult"
                          type="number"
                          min={1.1}
                          max={5}
                          step="0.1"
                          disabled={!isStopped || busy}
                          value={galeMultiplier}
                          onChange={(e) => setGaleMultiplier(e.target.value)}
                          className="w-full min-h-[40px] px-3 py-1.5 border text-sm font-mono text-[var(--theme-text-primary)] tabular-nums disabled:opacity-50"
                        />
                      </div>
                    </div>

                    <div className="rounded-md border border-[#F5C451]/30 bg-[#F5C451]/5 px-3 py-2 space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-mono">
                        <span className="text-[#F5C451] font-semibold">
                          Pré-visualização de Exposição Máxima da Sequência:
                        </span>
                        <span className="text-[#F5C451] font-bold tabular-nums">
                          {galePreview.maxExposure.toFixed(2)} {currency}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] font-mono text-[var(--theme-text-secondary)] tabular-nums">
                        {galePreview.levels.map((lvl) => (
                          <span key={lvl.level}>
                            {lvl.level === 0 ? 'Base' : `G${lvl.level}`}: {lvl.stake.toFixed(2)} {currency} (Acum {lvl.cumulative.toFixed(2)})
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Confirmação de entrada */}
              <div className="space-y-2">
                <span className="block text-xs font-medium text-[var(--theme-text-primary)]">
                  Confirmação de entrada
                </span>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={!isStopped || busy}
                    onClick={() => setRequireEntryConfirmation(false)}
                    style={
                      !requireEntryConfirmation
                        ? {
                            borderColor: theme.accent,
                            backgroundColor: theme.accentSoft,
                          }
                        : undefined
                    }
                    className={`min-h-[46px] px-3.5 py-2 rounded-lg border text-left transition-colors disabled:opacity-50 ${
                      !requireEntryConfirmation
                        ? 'text-[var(--theme-text-primary)]'
                        : 'border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-muted)]'
                    }`}
                  >
                    <span className="block font-mono text-xs font-semibold text-[var(--theme-text-primary)]">
                      DESATIVADA
                    </span>
                    <span className="block text-[11px] text-[var(--theme-text-muted)]">
                      Execução automática imediata
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={!isStopped || busy}
                    onClick={() => setRequireEntryConfirmation(true)}
                    style={
                      requireEntryConfirmation
                        ? {
                            borderColor: theme.accent,
                            backgroundColor: theme.accentSoft,
                          }
                        : undefined
                    }
                    className={`min-h-[46px] px-3.5 py-2 rounded-lg border text-left transition-colors disabled:opacity-50 ${
                      requireEntryConfirmation
                        ? 'text-[var(--theme-text-primary)]'
                        : 'border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-muted)]'
                    }`}
                  >
                    <span
                      className="block font-mono text-xs font-semibold"
                      style={{ color: requireEntryConfirmation ? theme.textAccent : theme.textSecondary }}
                    >
                      ATIVADA
                    </span>
                    <span className="block text-[11px] text-[var(--theme-text-muted)]">
                      Pede confirmação antes da ordem
                    </span>
                  </button>
                </div>
              </div>
            </>
          )}

          <div className="pt-2 border-t border-[var(--theme-border-muted)] flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-4 py-2 rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-xs font-medium text-[var(--theme-text-primary)] hover:border-[var(--theme-accent-border)]"
            >
              Fechar
            </button>
            <button
              type="submit"
              disabled={!isStopped || busy}
              style={{
                backgroundColor: theme.buttonStartBg,
                color: theme.buttonStartText,
                boxShadow: `0 0 18px ${theme.glowColor}`,
              }}
              className="min-h-[44px] px-5 py-2 rounded-lg hover:brightness-110 text-xs font-bold tracking-wide disabled:opacity-40 transition-all"
            >
              {busy ? 'A guardar...' : 'Guardar Configurações'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
