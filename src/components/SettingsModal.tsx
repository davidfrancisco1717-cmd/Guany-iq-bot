import { useEffect, useState, type FormEvent } from 'react';
import { Lock, Settings, ShieldAlert, X } from 'lucide-react';
import type { AccountMode, BotConfig, BotStatus, BrokerBalance } from '../../shared/types.ts';
import {
  CONFIGURABLE_TIMEFRAMES,
  FIXED_EXPIRATIONS,
} from '../utils/timeframeLabels.ts';

interface SettingsModalProps {
  open: boolean;
  botStatus: BotStatus;
  accountMode: AccountMode;
  balances: BrokerBalance[];
  config: BotConfig;
  busy: boolean;
  onSaveConfig: (patch: Partial<BotConfig>) => Promise<void>;
  onSwitchAccount: (mode: AccountMode) => void;
  onClose: () => void;
}

export function SettingsModal({
  open,
  botStatus,
  accountMode,
  balances,
  config,
  busy,
  onSaveConfig,
  onSwitchAccount,
  onClose,
}: SettingsModalProps) {
  const isStopped = botStatus === 'STOPPED' || botStatus === 'EMERGENCY_STOP';

  const [stakeAmount, setStakeAmount] = useState<string>(String(config.stakeAmount));
  const [dailyProfitTarget, setDailyProfitTarget] = useState<string>(String(config.dailyProfitTarget));
  const [dailyLossLimit, setDailyLossLimit] = useState<string>(String(config.dailyLossLimit));
  const [durationMinutes, setDurationMinutes] = useState<number>(config.durationMinutes);
  const [timeframeSeconds, setTimeframeSeconds] = useState<number>(config.timeframeSeconds);
  const [requireEntryConfirmation, setRequireEntryConfirmation] = useState<boolean>(
    Boolean(config.requireEntryConfirmation),
  );
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setStakeAmount(String(config.stakeAmount));
    setDailyProfitTarget(String(config.dailyProfitTarget));
    setDailyLossLimit(String(config.dailyLossLimit));
    setDurationMinutes(config.durationMinutes);
    setTimeframeSeconds(config.timeframeSeconds);
    setRequireEntryConfirmation(Boolean(config.requireEntryConfirmation));
    setLocalError(null);
  }, [open, config]);

  if (!open) return null;

  const demoBal = balances.find((b) => b.mode === 'PRACTICE');
  const realBal = balances.find((b) => b.mode === 'REAL');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isStopped) {
      setLocalError('Pare o robô antes de alterar as configurações.');
      return;
    }

    const parsedStake = Number(stakeAmount);
    const parsedTarget = Number(dailyProfitTarget);
    const parsedLoss = Number(dailyLossLimit);

    if (!Number.isFinite(parsedStake) || parsedStake < 1) {
      setLocalError('O valor de entrada deve ser de pelo menos 1.');
      return;
    }
    if (!Number.isFinite(parsedTarget) || parsedTarget < 1) {
      setLocalError('A meta financeira (Stop Win) deve ser de pelo menos 1.');
      return;
    }
    if (!Number.isFinite(parsedLoss) || parsedLoss < 1) {
      setLocalError('O Stop Loss deve ser de pelo menos 1.');
      return;
    }

    setLocalError(null);
    try {
      await onSaveConfig({
        tradingMode: 'BINARY',
        assetSelectionMode: 'AUTO',
        preferredStrategy: 'AUTO',
        stakeAmount: parsedStake,
        dailyProfitTarget: parsedTarget,
        dailyLossLimit: parsedLoss,
        durationMinutes,
        timeframeSeconds,
        requireEntryConfirmation,
        maxExposureAmount: Math.max(
          config.maxExposureAmount ?? 10,
          parsedStake * (config.maxConcurrentTrades || 2),
        ),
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
        <div className="px-5 py-4 border-b border-[rgba(85,125,105,0.22)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Settings className="w-5 h-5 text-[#00FF88]" />
            <div>
              <h2
                id="settings-modal-title"
                className="font-display text-base font-semibold text-[#EAF7F0]"
              >
                Configurações Operacionais
              </h2>
              <p className="text-[11px] text-[#82958B]">
                Parâmetros de risco, conta, confirmação e expiração fixa da sessão
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar configurações"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-[#82958B] hover:text-[#EAF7F0] hover:bg-[#101a16]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-5">
          {!isStopped && (
            <div
              role="alert"
              className="p-3.5 rounded-lg border border-[#F5C451]/45 bg-[#F5C451]/10 text-xs text-[#F5C451] flex items-start gap-2.5"
            >
              <Lock className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Robô {botStatus === 'RUNNING' ? 'em execução' : 'pausado'}. As configurações só podem ser alteradas com o robô parado.
              </span>
            </div>
          )}

          {localError && (
            <div className="p-3 rounded-lg border border-[#FF4655]/45 bg-[#FF4655]/12 text-xs text-[#FF8A94]">
              {localError}
            </div>
          )}

          {/* Tipo de conta */}
          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#EAF7F0]">
              Tipo de Conta na IQ Option
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={!isStopped || busy}
                onClick={() => onSwitchAccount('PRACTICE')}
                className={`min-h-[48px] px-3.5 py-2.5 rounded-lg border text-left transition-colors disabled:opacity-50 ${
                  accountMode === 'PRACTICE'
                    ? 'border-[#00FF88] bg-[#00FF88]/12 text-[#EAF7F0]'
                    : 'border-[rgba(85,125,105,0.24)] bg-[#101a16] text-[#82958B] hover:text-[#EAF7F0]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-semibold text-[#00FF88]">CONTA DEMO</span>
                  {accountMode === 'PRACTICE' && (
                    <span className="font-mono text-[10px] text-[#00FF88]">ATIVA</span>
                  )}
                </div>
                <p className="font-mono text-xs text-[#EAF7F0]/85 mt-0.5 tabular-nums">
                  {demoBal ? `${demoBal.amount.toFixed(2)} ${demoBal.currency}` : 'PRACTICE'}
                </p>
              </button>

              <button
                type="button"
                disabled={!isStopped || busy}
                onClick={() => onSwitchAccount('REAL')}
                className={`min-h-[48px] px-3.5 py-2.5 rounded-lg border text-left transition-colors disabled:opacity-50 ${
                  accountMode === 'REAL'
                    ? 'border-[#FF4655] bg-[#FF4655]/12 text-[#EAF7F0]'
                    : 'border-[rgba(85,125,105,0.24)] bg-[#101a16] text-[#82958B] hover:text-[#EAF7F0]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-semibold text-[#F5C451]">CONTA REAL</span>
                  {accountMode === 'REAL' && (
                    <span className="font-mono text-[10px] text-[#FF4655]">ATIVA</span>
                  )}
                </div>
                <p className="font-mono text-xs text-[#EAF7F0]/85 mt-0.5 tabular-nums">
                  {realBal ? `${realBal.amount.toFixed(2)} ${realBal.currency}` : 'Capital Real'}
                </p>
              </button>
            </div>
            <p className="text-[11px] text-[#82958B] flex items-center gap-1.5">
              <ShieldAlert className="w-3.5 h-3.5 text-[#F5C451] shrink-0" />
              <span>Alternar para Conta REAL exige confirmação explícita do utilizador.</span>
            </p>
          </div>

          {/* Valores financeiros */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div>
              <label htmlFor="cfg-stake" className="block text-xs font-medium text-[#EAF7F0] mb-1.5">
                Valor de entrada (USD)
              </label>
              <input
                id="cfg-stake"
                type="number"
                min={1}
                step="0.5"
                disabled={!isStopped || busy}
                value={stakeAmount}
                onChange={(e) => setStakeAmount(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 border text-sm font-mono text-[#EAF7F0] tabular-nums disabled:opacity-50"
              />
              <p className="text-[10px] text-[#82958B] mt-1">Fixo por entrada (sem Martingale)</p>
            </div>

            <div>
              <label htmlFor="cfg-stop-win" className="block text-xs font-medium text-[#EAF7F0] mb-1.5">
                Meta financeira (Stop Win)
              </label>
              <input
                id="cfg-stop-win"
                type="number"
                min={1}
                step="1"
                disabled={!isStopped || busy}
                value={dailyProfitTarget}
                onChange={(e) => setDailyProfitTarget(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 border text-sm font-mono text-[#00FF88] tabular-nums disabled:opacity-50"
              />
              <p className="text-[10px] text-[#82958B] mt-1">Para ao atingir este lucro</p>
            </div>

            <div>
              <label htmlFor="cfg-stop-loss" className="block text-xs font-medium text-[#EAF7F0] mb-1.5">
                Stop Loss (USD)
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
              <p className="text-[10px] text-[#82958B] mt-1">Para ao atingir esta perda</p>
            </div>
          </div>

          {/* Expiração & Timeframe */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label htmlFor="cfg-expiration" className="block text-xs font-medium text-[#EAF7F0] mb-1.5">
                Tempo de expiração
              </label>
              <select
                id="cfg-expiration"
                disabled={!isStopped || busy}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
                className="w-full min-h-[44px] px-3 py-2 border text-sm font-mono text-[#EAF7F0] disabled:opacity-50"
              >
                {FIXED_EXPIRATIONS.map((exp) => (
                  <option key={exp.minutes} value={exp.minutes} className="bg-[#0a100e] text-[#EAF7F0]">
                    {exp.label}
                  </option>
                ))}
              </select>
              <p className="text-[10px] text-[#82958B] mt-1">
                Expiração fixa da sessão (nunca alterada pelo robô)
              </p>
            </div>

            <div>
              <label htmlFor="cfg-timeframe" className="block text-xs font-medium text-[#EAF7F0] mb-1.5">
                Timeframe de análise
              </label>
              <select
                id="cfg-timeframe"
                disabled={!isStopped || busy}
                value={timeframeSeconds}
                onChange={(e) => setTimeframeSeconds(Number(e.target.value))}
                className="w-full min-h-[44px] px-3 py-2 border text-sm font-mono text-[#EAF7F0] disabled:opacity-50"
              >
                {CONFIGURABLE_TIMEFRAMES.map((tf) => (
                  <option key={tf.seconds} value={tf.seconds} className="bg-[#0a100e] text-[#EAF7F0]">
                    {tf.description}
                  </option>
                ))}
              </select>
              <p className="text-[10px] text-[#82958B] mt-1">
                Usado para leitura de velas e padrões
              </p>
            </div>
          </div>

          {/* Confirmação de entrada */}
          <div className="space-y-2">
            <span className="block text-xs font-medium text-[#EAF7F0]">
              Confirmação de entrada
            </span>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={!isStopped || busy}
                onClick={() => setRequireEntryConfirmation(false)}
                className={`min-h-[46px] px-3.5 py-2 rounded-lg border text-left transition-colors disabled:opacity-50 ${
                  !requireEntryConfirmation
                    ? 'border-[#00FF88] bg-[#00FF88]/12 text-[#EAF7F0]'
                    : 'border-[rgba(85,125,105,0.24)] bg-[#101a16] text-[#82958B]'
                }`}
              >
                <span className="block font-mono text-xs font-semibold text-[#EAF7F0]">
                  DESATIVADA
                </span>
                <span className="block text-[11px] text-[#82958B]">
                  Execução automática imediata
                </span>
              </button>

              <button
                type="button"
                disabled={!isStopped || busy}
                onClick={() => setRequireEntryConfirmation(true)}
                className={`min-h-[46px] px-3.5 py-2 rounded-lg border text-left transition-colors disabled:opacity-50 ${
                  requireEntryConfirmation
                    ? 'border-[#00FF88] bg-[#00FF88]/12 text-[#EAF7F0]'
                    : 'border-[rgba(85,125,105,0.24)] bg-[#101a16] text-[#82958B]'
                }`}
              >
                <span className="block font-mono text-xs font-semibold text-[#00FF88]">
                  ATIVADA
                </span>
                <span className="block text-[11px] text-[#82958B]">
                  Pede confirmação antes da ordem
                </span>
              </button>
            </div>
          </div>

          <div className="pt-2 border-t border-[rgba(85,125,105,0.20)] flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-4 py-2 rounded-lg border border-[rgba(85,125,105,0.25)] bg-[#101a16] text-xs font-medium text-[#EAF7F0] hover:border-[#82958B]"
            >
              Fechar
            </button>
            <button
              type="submit"
              disabled={!isStopped || busy}
              className="min-h-[44px] px-5 py-2 rounded-lg bg-[#00FF88] hover:bg-[#00bd78] text-[#050807] text-xs font-bold tracking-wide disabled:opacity-40"
            >
              {busy ? 'A guardar...' : 'Guardar Configurações'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
