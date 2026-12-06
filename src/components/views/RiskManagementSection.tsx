import type { Dispatch, FormEvent, SetStateAction } from 'react';
import { AlertOctagon, Lock, Pause, Play, Shield, Square } from 'lucide-react';
import type { BotConfig, SessionSnapshot } from '../../../shared/types.ts';

interface RiskManagementSectionProps {
  snapshot: SessionSnapshot;
  draftConfig: BotConfig;
  setDraftConfig: Dispatch<SetStateAction<BotConfig>>;
  actionBusy: boolean;
  onSaveConfig: (e?: FormEvent) => void;
  onControlBot: (action: 'start' | 'pause' | 'stop' | 'emergency_stop') => void;
  onRequestRealUnlock: () => void;
}

export function RiskManagementSection({
  snapshot,
  draftConfig,
  setDraftConfig,
  actionBusy,
  onSaveConfig,
  onControlBot,
  onRequestRealUnlock,
}: RiskManagementSectionProps) {
  const currency = snapshot.activeBalance?.currency || 'USD';
  const openExposure = snapshot.trades
    .filter((t) => t.status === 'OPEN' && t.accountMode === snapshot.accountMode)
    .reduce((acc, t) => acc + t.amount, 0);

  return (
    <div className="space-y-5">
      {/* Execution Toggle & Real Account Safety Gate */}
      <section className="bg-[#101512] border border-[#25332B] rounded-lg p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-base font-semibold text-[#F2F7F4]">
              Execução Automática & Conta {snapshot.accountMode}
            </h2>
            <span
              className={`font-mono text-xs font-semibold ${
                snapshot.botStatus === 'RUNNING'
                  ? 'text-[#00D68F]'
                  : snapshot.botStatus === 'EMERGENCY_STOP'
                  ? 'text-[#FF4D5A]'
                  : 'text-[#F5C451]'
              }`}
            >
              · {snapshot.botStatus}
            </span>
          </div>
          <p className="text-xs text-[#8C9B92]">
            Política estrita sem Martingale: valor fixo por ordem e paragem automática nos limites diários.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {snapshot.accountMode === 'PRACTICE' && (
            <button
              type="button"
              onClick={onRequestRealUnlock}
              className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[#F5C451]/50 bg-[#F5C451]/10 hover:bg-[#F5C451]/20 text-xs font-semibold text-[#F5C451] flex items-center gap-1.5"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Habilitar Conta REAL</span>
            </button>
          )}
          <button
            type="button"
            disabled={actionBusy || snapshot.botStatus === 'RUNNING'}
            onClick={() => onControlBot('start')}
            className="min-h-[40px] px-4 py-2 rounded-lg bg-[#00D68F] hover:bg-[#00A86B] disabled:opacity-40 text-xs font-bold text-[#080B0A] flex items-center gap-1.5"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Ativar Execução</span>
          </button>
          <button
            type="button"
            disabled={actionBusy || snapshot.botStatus !== 'RUNNING'}
            onClick={() => onControlBot('pause')}
            className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#161E19] border border-[#25332B] disabled:opacity-40 text-xs font-semibold text-[#F5C451] flex items-center gap-1.5"
          >
            <Pause className="w-3.5 h-3.5" />
            <span>Pausar</span>
          </button>
          <button
            type="button"
            disabled={actionBusy || snapshot.botStatus === 'STOPPED'}
            onClick={() => onControlBot('stop')}
            className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#161E19] border border-[#25332B] disabled:opacity-40 text-xs font-semibold text-[#F2F7F4] flex items-center gap-1.5"
          >
            <Square className="w-3.5 h-3.5" />
            <span>Desativar</span>
          </button>
          <button
            type="button"
            disabled={actionBusy}
            onClick={() => onControlBot('emergency_stop')}
            className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#FF4D5A]/15 border border-[#FF4D5A]/50 text-xs font-semibold text-[#FF4D5A] flex items-center gap-1.5"
          >
            <AlertOctagon className="w-3.5 h-3.5" />
            <span>Emergência</span>
          </button>
        </div>
      </section>

      <form onSubmit={onSaveConfig} className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-8 bg-[#101512] border border-[#25332B] rounded-lg p-5 space-y-5">
          <div>
            <h3 className="font-display text-base font-semibold text-[#F2F7F4]">
              Parâmetros de Gestão de Risco
            </h3>
            <p className="text-xs text-[#8C9B92] mt-0.5">
              Defina o valor fixo por operação, limites diários, pausa entre operações e limite de exposição.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <div>
              <label className="block font-medium text-[#F2F7F4] mb-1.5">
                Valor por Operação ({currency})
              </label>
              <input
                type="number"
                min={1}
                step="0.5"
                value={draftConfig.stakeAmount}
                onChange={(e) => setDraftConfig({ ...draftConfig, stakeAmount: Number(e.target.value) })}
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#F2F7F4] mb-1.5">
                Limite de Perdas Diárias ({currency})
              </label>
              <input
                type="number"
                min={1}
                step="1"
                value={draftConfig.dailyLossLimit}
                onChange={(e) =>
                  setDraftConfig({ ...draftConfig, dailyLossLimit: Number(e.target.value) })
                }
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#F2F7F4] mb-1.5">
                Meta de Ganhos Diários ({currency})
              </label>
              <input
                type="number"
                min={1}
                step="1"
                value={draftConfig.dailyProfitTarget}
                onChange={(e) =>
                  setDraftConfig({ ...draftConfig, dailyProfitTarget: Number(e.target.value) })
                }
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#F2F7F4] mb-1.5">
                Limite de Operações Diárias
              </label>
              <input
                type="number"
                min={1}
                max={200}
                value={draftConfig.maxDailyTrades}
                onChange={(e) =>
                  setDraftConfig({ ...draftConfig, maxDailyTrades: Number(e.target.value) })
                }
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#F2F7F4] mb-1.5">
                Pausa entre Operações (segundos)
              </label>
              <input
                type="number"
                min={0}
                max={3600}
                step="10"
                value={draftConfig.cooldownSeconds ?? 60}
                onChange={(e) =>
                  setDraftConfig({ ...draftConfig, cooldownSeconds: Number(e.target.value) })
                }
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#F2F7F4] mb-1.5">
                Limite de Exposição Simultânea ({currency})
              </label>
              <input
                type="number"
                min={1}
                step="1"
                value={draftConfig.maxExposureAmount ?? 10}
                onChange={(e) =>
                  setDraftConfig({ ...draftConfig, maxExposureAmount: Number(e.target.value) })
                }
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#F2F7F4] mb-1.5">
                Operações Simultâneas Máximas
              </label>
              <input
                type="number"
                min={1}
                max={10}
                value={draftConfig.maxConcurrentTrades}
                onChange={(e) =>
                  setDraftConfig({ ...draftConfig, maxConcurrentTrades: Number(e.target.value) })
                }
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#F2F7F4] mb-1.5">
                Pausa após Perdas Consecutivas
              </label>
              <input
                type="number"
                min={1}
                max={15}
                value={draftConfig.maxConsecutiveLosses}
                onChange={(e) =>
                  setDraftConfig({ ...draftConfig, maxConsecutiveLosses: Number(e.target.value) })
                }
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#F2F7F4] mb-1.5">
                Confluência Mínima Exigida (55–95)
              </label>
              <input
                type="number"
                min={55}
                max={95}
                value={draftConfig.minConfidence}
                onChange={(e) =>
                  setDraftConfig({ ...draftConfig, minConfidence: Number(e.target.value) })
                }
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#F2F7F4] mb-1.5">
                Expiração Padrão
              </label>
              <select
                value={draftConfig.durationMinutes}
                onChange={(e) =>
                  setDraftConfig({ ...draftConfig, durationMinutes: Number(e.target.value) })
                }
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4]"
              >
                <option value={1}>1 Minuto</option>
                <option value={2}>2 Minutos</option>
                <option value={5}>5 Minutos</option>
                <option value={15}>15 Minutos</option>
              </select>
            </div>
          </div>

          {/* Vela de Comando Thresholds */}
          <div className="pt-4 border-t border-[#25332B] space-y-4 text-xs">
            <div>
              <h4 className="font-display text-sm font-semibold text-[#F2F7F4]">
                Limiares Quantitativos — Vela de Comando
              </h4>
              <p className="text-[#8C9B92] mt-0.5">
                Parâmetros de corpo, pavio oposto e janela de comparação (10–20 velas).
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div>
                <label className="block font-medium text-[#F2F7F4] mb-1.5">
                  Velas de Comparação (10–20)
                </label>
                <input
                  type="number"
                  min={10}
                  max={20}
                  value={draftConfig.commandCandleThresholds.lookbackCandles}
                  onChange={(e) =>
                    setDraftConfig({
                      ...draftConfig,
                      commandCandleThresholds: {
                        ...draftConfig.commandCandleThresholds,
                        lookbackCandles: Number(e.target.value),
                      },
                    })
                  }
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#F2F7F4] mb-1.5">
                  Corpo Mínimo (%)
                </label>
                <input
                  type="number"
                  min={50}
                  max={90}
                  value={draftConfig.commandCandleThresholds.minBodyPercentCommand}
                  onChange={(e) =>
                    setDraftConfig({
                      ...draftConfig,
                      commandCandleThresholds: {
                        ...draftConfig.commandCandleThresholds,
                        minBodyPercentCommand: Number(e.target.value),
                      },
                    })
                  }
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#F2F7F4] mb-1.5">
                  Pavio Oposto Máximo (%)
                </label>
                <input
                  type="number"
                  min={5}
                  max={35}
                  value={draftConfig.commandCandleThresholds.maxOpposingWickPercent}
                  onChange={(e) =>
                    setDraftConfig({
                      ...draftConfig,
                      commandCandleThresholds: {
                        ...draftConfig.commandCandleThresholds,
                        maxOpposingWickPercent: Number(e.target.value),
                      },
                    })
                  }
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#F2F7F4] mb-1.5">
                  Fecho Mín. CALL (%)
                </label>
                <input
                  type="number"
                  min={65}
                  max={98}
                  value={draftConfig.commandCandleThresholds.minClosePositionCallPercent}
                  onChange={(e) =>
                    setDraftConfig({
                      ...draftConfig,
                      commandCandleThresholds: {
                        ...draftConfig.commandCandleThresholds,
                        minClosePositionCallPercent: Number(e.target.value),
                      },
                    })
                  }
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#F2F7F4] mb-1.5">
                  Fecho Máx. PUT (%)
                </label>
                <input
                  type="number"
                  min={2}
                  max={35}
                  value={draftConfig.commandCandleThresholds.maxClosePositionPutPercent}
                  onChange={(e) =>
                    setDraftConfig({
                      ...draftConfig,
                      commandCandleThresholds: {
                        ...draftConfig.commandCandleThresholds,
                        maxClosePositionPutPercent: Number(e.target.value),
                      },
                    })
                  }
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#F2F7F4] mb-1.5">
                  Expansão Mín. vs Média (x)
                </label>
                <input
                  type="number"
                  min={1.05}
                  max={2.5}
                  step="0.05"
                  value={draftConfig.commandCandleThresholds.minBodyExpansionMultiplier}
                  onChange={(e) =>
                    setDraftConfig({
                      ...draftConfig,
                      commandCandleThresholds: {
                        ...draftConfig.commandCandleThresholds,
                        minBodyExpansionMultiplier: Number(e.target.value),
                      },
                    })
                  }
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4]"
                />
              </div>
            </div>
          </div>

          <div className="pt-2 flex justify-end">
            <button
              type="submit"
              disabled={actionBusy}
              className="min-h-[42px] px-5 py-2 rounded-lg bg-[#00D68F] hover:bg-[#00A86B] disabled:opacity-50 text-xs font-bold text-[#080B0A] transition-colors"
            >
              {actionBusy ? 'A guardar...' : 'Guardar Regras de Risco'}
            </button>
          </div>
        </div>

        {/* Right summary column */}
        <div className="lg:col-span-4 bg-[#101512] border border-[#25332B] rounded-lg p-5 space-y-4">
          <div className="flex items-center gap-2 text-[#F2F7F4]">
            <Shield className="w-4 h-4 text-[#00D68F]" />
            <h3 className="font-display text-base font-semibold">Estado da Proteção</h3>
          </div>

          <div className="space-y-2.5 text-xs">
            <div className="p-3 rounded-lg bg-[#161E19] border border-[#25332B] flex items-center justify-between">
              <span className="text-[#8C9B92]">Exposição Atual em Aberto</span>
              <span className="font-mono font-semibold text-[#F2F7F4] tabular-nums">
                {openExposure.toFixed(2)} / {(snapshot.config.maxExposureAmount ?? 10).toFixed(2)} {currency}
              </span>
            </div>
            <div className="p-3 rounded-lg bg-[#161E19] border border-[#25332B] flex items-center justify-between">
              <span className="text-[#8C9B92]">Margem de Perda Restante</span>
              <span className="font-mono font-semibold text-[#F2F7F4] tabular-nums">
                {snapshot.riskStats.dailyLossRemaining.toFixed(2)} {currency}
              </span>
            </div>
            <div className="p-3 rounded-lg bg-[#161E19] border border-[#25332B] flex items-center justify-between">
              <span className="text-[#8C9B92]">Distância até à Meta</span>
              <span className="font-mono font-semibold text-[#00D68F] tabular-nums">
                {snapshot.riskStats.dailyProfitRemaining.toFixed(2)} {currency}
              </span>
            </div>
            <div className="p-3 rounded-lg bg-[#161E19] border border-[#25332B] flex items-center justify-between">
              <span className="text-[#8C9B92]">Perdas Consecutivas</span>
              <span className="font-mono font-semibold text-[#F2F7F4] tabular-nums">
                {snapshot.riskStats.consecutiveLosses} / {snapshot.config.maxConsecutiveLosses}
              </span>
            </div>
            <div className="p-3 rounded-lg bg-[#161E19] border border-[#25332B] flex items-center justify-between">
              <span className="text-[#8C9B92]">Operações Hoje</span>
              <span className="font-mono font-semibold text-[#F2F7F4] tabular-nums">
                {snapshot.riskStats.totalTradesToday} / {snapshot.config.maxDailyTrades}
              </span>
            </div>
          </div>

          <div className="p-3.5 rounded-lg bg-[#161E19] border border-[#25332B] text-xs space-y-1.5">
            <p className="font-semibold text-[#00D68F]">Sem Martingale / Sem Duplicação</p>
            <p className="text-[#8C9B92] leading-relaxed">
              O valor por operação mantém-se estritamente fixo ({snapshot.config.stakeAmount.toFixed(2)} {currency}). Em caso de perda, o sistema nunca multiplica o valor seguinte.
            </p>
          </div>
        </div>
      </form>
    </div>
  );
}
