import type { Dispatch, FormEvent, SetStateAction } from 'react';
import { AlertOctagon, Lock, Pause, Play, Shield, Square } from 'lucide-react';
import type { BotConfig, ForexCfdConfig, SessionSnapshot, TradingEngineMode } from '../../../shared/types.ts';

interface RiskManagementSectionProps {
  snapshot: SessionSnapshot;
  draftConfig: BotConfig;
  setDraftConfig: Dispatch<SetStateAction<BotConfig>>;
  actionBusy: boolean;
  onSaveConfig: (e?: FormEvent) => void;
  onControlBot: (action: 'start' | 'pause' | 'stop' | 'emergency_stop', engine?: TradingEngineMode) => void;
  onRequestRealUnlock: () => void;
}

const DEFAULT_FX_RISK: ForexCfdConfig = {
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
  const activeEngine: TradingEngineMode = snapshot.config.tradingMode ?? 'BINARY';
  const activeEngineStatus =
    activeEngine === 'FOREX_CFD' ? (snapshot.forexBotStatus ?? 'STOPPED') : snapshot.botStatus;
  const fx = draftConfig.forexConfig ?? DEFAULT_FX_RISK;
  const updateFx = (patch: Partial<ForexCfdConfig>) => {
    setDraftConfig({
      ...draftConfig,
      forexConfig: {
        ...fx,
        ...patch,
      },
    });
  };
  const openExposure = snapshot.trades
    .filter((t) => t.status === 'OPEN' && t.accountMode === snapshot.accountMode)
    .reduce((acc, t) => acc + t.amount, 0);

  return (
    <div className="space-y-5">
      {/* Execution Toggle & Real Account Safety Gate */}
      <section className="terminal-panel rounded-lg p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-base font-semibold text-[#EAF7F0]">
              Execução ({activeEngine === 'FOREX_CFD' ? 'Forex CFD' : 'Opções Binárias'}) & Conta{' '}
              {snapshot.accountMode === 'TOURNAMENT' ? 'TORNEIO' : snapshot.accountMode}
            </h2>
            <span
              className={`font-mono text-xs font-semibold ${
                activeEngineStatus === 'RUNNING'
                  ? 'text-[#00FF88]'
                  : activeEngineStatus === 'EMERGENCY_STOP'
                  ? 'text-[#FF4655]'
                  : 'text-[#F5C451]'
              }`}
            >
              · {activeEngineStatus}
            </span>
          </div>
          <p className="text-xs text-[#82958B]">
            Política estrita sem Martingale em ambos os motores: exposição limitada, Stop Loss / Take Profit automáticos no Forex CFD e paragem imediata nos limites diários.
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
            disabled={actionBusy || activeEngineStatus === 'RUNNING'}
            onClick={() => onControlBot('start', activeEngine)}
            className="min-h-[40px] px-4 py-2 rounded-lg bg-[#00FF88] hover:bg-[#00bd78] disabled:opacity-40 text-xs font-bold text-[#050807] flex items-center gap-1.5"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Ativar Execução</span>
          </button>
          <button
            type="button"
            disabled={actionBusy || activeEngineStatus !== 'RUNNING'}
            onClick={() => onControlBot('pause', activeEngine)}
            className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] disabled:opacity-40 text-xs font-semibold text-[#F5C451] flex items-center gap-1.5"
          >
            <Pause className="w-3.5 h-3.5" />
            <span>Pausar</span>
          </button>
          <button
            type="button"
            disabled={actionBusy || activeEngineStatus === 'STOPPED'}
            onClick={() => onControlBot('stop', activeEngine)}
            className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] disabled:opacity-40 text-xs font-semibold text-[#EAF7F0] flex items-center gap-1.5"
          >
            <Square className="w-3.5 h-3.5" />
            <span>Desativar</span>
          </button>
          <button
            type="button"
            disabled={actionBusy}
            onClick={() => onControlBot('emergency_stop', activeEngine)}
            className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#FF4655]/14 border border-[#FF4655]/50 text-xs font-semibold text-[#FF4655] flex items-center gap-1.5"
          >
            <AlertOctagon className="w-3.5 h-3.5" />
            <span>Emergência</span>
          </button>
        </div>
      </section>

      <form onSubmit={onSaveConfig} className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-8 terminal-panel rounded-lg p-5 space-y-5">
          <div>
            <h3 className="font-display text-base font-semibold text-[#EAF7F0]">
              Parâmetros de Gestão de Risco
            </h3>
            <p className="text-xs text-[#82958B] mt-0.5">
              Defina o valor fixo por operação, limites diários, pausa entre operações e limite de exposição.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <div>
              <label className="block font-medium text-[#EAF7F0] mb-1.5">
                Valor por Operação ({currency})
              </label>
              <input
                type="number"
                min={1}
                step="0.5"
                value={draftConfig.stakeAmount}
                onChange={(e) => setDraftConfig({ ...draftConfig, stakeAmount: Number(e.target.value) })}
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#EAF7F0] mb-1.5">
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
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#EAF7F0] mb-1.5">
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
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#EAF7F0] mb-1.5">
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
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#EAF7F0] mb-1.5">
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
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#EAF7F0] mb-1.5">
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
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#EAF7F0] mb-1.5">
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
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#EAF7F0] mb-1.5">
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
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#EAF7F0] mb-1.5">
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
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#EAF7F0] mb-1.5">
                Expiração Padrão
              </label>
              <select
                value={draftConfig.durationMinutes}
                onChange={(e) =>
                  setDraftConfig({ ...draftConfig, durationMinutes: Number(e.target.value) })
                }
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
              >
                <option value={1}>1 Minuto</option>
                <option value={2}>2 Minutos</option>
                <option value={5}>5 Minutos</option>
                <option value={15}>15 Minutos</option>
              </select>
            </div>
          </div>

          <div className="pt-4 border-t border-[rgba(85,125,105,0.22)] space-y-4 text-xs">
            <div>
              <h4 className="font-display text-sm font-semibold text-[#EAF7F0]">
                Limiares Quantitativos — Vela de Comando
              </h4>
              <p className="text-[#82958B] mt-0.5">
                Parâmetros de corpo, pavio oposto e janela de comparação (10–20 velas).
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div>
                <label className="block font-medium text-[#EAF7F0] mb-1.5">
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
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#EAF7F0] mb-1.5">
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
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#EAF7F0] mb-1.5">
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
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#EAF7F0] mb-1.5">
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
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#EAF7F0] mb-1.5">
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
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#EAF7F0] mb-1.5">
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
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
                />
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-[rgba(85,125,105,0.22)] space-y-4 text-xs">
            <div>
              <h4 className="font-display text-sm font-semibold text-[#00FF88]">
                Gestão de Risco — Motor Forex CFD
              </h4>
              <p className="text-[#82958B] mt-0.5">
                Volume proporcional ao risco por operação, Stop Loss por ATR14, Take Profit R:R e limites diários independentes.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div>
                <label className="block font-medium text-[#EAF7F0] mb-1.5">
                  Modo de Volume
                </label>
                <select
                  value={fx.volumeMode}
                  onChange={(e) => updateFx({ volumeMode: e.target.value as 'AUTO' | 'FIXED' })}
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
                >
                  <option value="AUTO">Automático (% do Saldo)</option>
                  <option value="FIXED">Volume Fixo ({currency})</option>
                </select>
              </div>

              <div>
                <label className="block font-medium text-[#EAF7F0] mb-1.5">
                  {fx.volumeMode === 'AUTO' ? 'Risco por Operação (%)' : `Volume Fixo (${currency})`}
                </label>
                {fx.volumeMode === 'AUTO' ? (
                  <input
                    type="number"
                    min={0.25}
                    max={10}
                    step="0.25"
                    value={fx.riskPercentPerTrade}
                    onChange={(e) => updateFx({ riskPercentPerTrade: Number(e.target.value) })}
                    className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
                  />
                ) : (
                  <input
                    type="number"
                    min={1}
                    step="1"
                    value={fx.fixedVolumeAmount}
                    onChange={(e) => updateFx({ fixedVolumeAmount: Number(e.target.value) })}
                    className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
                  />
                )}
              </div>

              <div>
                <label className="block font-medium text-[#EAF7F0] mb-1.5">
                  Alavancagem (x)
                </label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  step="5"
                  value={fx.leverage}
                  onChange={(e) => updateFx({ leverage: Number(e.target.value) })}
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#EAF7F0] mb-1.5">
                  Stop Loss (x ATR14)
                </label>
                <input
                  type="number"
                  min={0.8}
                  max={5}
                  step="0.1"
                  value={fx.stopLossAtrMultiplier}
                  onChange={(e) => updateFx({ stopLossAtrMultiplier: Number(e.target.value) })}
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#EAF7F0] mb-1.5">
                  Take Profit (R:R)
                </label>
                <input
                  type="number"
                  min={1}
                  max={6}
                  step="0.2"
                  value={fx.takeProfitRiskReward}
                  onChange={(e) => updateFx({ takeProfitRiskReward: Number(e.target.value) })}
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#EAF7F0] mb-1.5">
                  Máx. Posições Simultâneas
                </label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={fx.maxConcurrentPositions}
                  onChange={(e) => updateFx({ maxConcurrentPositions: Number(e.target.value) })}
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#EAF7F0] mb-1.5">
                  Limite de Perda Diária CFD ({currency})
                </label>
                <input
                  type="number"
                  min={1}
                  step="1"
                  value={fx.dailyLossLimit}
                  onChange={(e) => updateFx({ dailyLossLimit: Number(e.target.value) })}
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#EAF7F0] mb-1.5">
                  Meta Diária CFD ({currency})
                </label>
                <input
                  type="number"
                  min={1}
                  step="1"
                  value={fx.dailyProfitTarget}
                  onChange={(e) => updateFx({ dailyProfitTarget: Number(e.target.value) })}
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#EAF7F0] mb-1.5">
                  Confluência Mín. CFD (55–95)
                </label>
                <input
                  type="number"
                  min={55}
                  max={95}
                  value={fx.minConfidence}
                  onChange={(e) => updateFx({ minConfidence: Number(e.target.value) })}
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-sm font-mono text-[#EAF7F0]"
                />
              </div>
            </div>
          </div>

          <div className="pt-2 flex justify-end">
            <button
              type="submit"
              disabled={actionBusy}
              className="min-h-[42px] px-5 py-2 rounded-lg bg-[#00FF88] hover:bg-[#00bd78] disabled:opacity-50 text-xs font-bold text-[#050807] transition-colors"
            >
              {actionBusy ? 'A guardar...' : 'Guardar Regras de Risco'}
            </button>
          </div>
        </div>

        {/* Right summary column */}
        <div className="lg:col-span-4 terminal-panel rounded-lg p-5 space-y-4">
          <div className="flex items-center gap-2 text-[#EAF7F0]">
            <Shield className="w-4 h-4 text-[#00FF88]" />
            <h3 className="font-display text-base font-semibold">Estado da Proteção</h3>
          </div>

          <div className="space-y-2.5 text-xs">
            <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] flex items-center justify-between">
              <span className="text-[#82958B]">Exposição Binárias</span>
              <span className="font-mono font-semibold text-[#EAF7F0] tabular-nums">
                {openExposure.toFixed(2)} / {(snapshot.config.maxExposureAmount ?? 10).toFixed(2)} {currency}
              </span>
            </div>
            <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] flex items-center justify-between">
              <span className="text-[#82958B]">Margem Perda (Binárias)</span>
              <span className="font-mono font-semibold text-[#EAF7F0] tabular-nums">
                {snapshot.riskStats.dailyLossRemaining.toFixed(2)} {currency}
              </span>
            </div>
            <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] flex items-center justify-between">
              <span className="text-[#82958B]">Posições Abertas (CFD)</span>
              <span className="font-mono font-semibold text-[#EAF7F0] tabular-nums">
                {snapshot.forexRiskStats?.openPositionsCount ?? 0} / {fx.maxConcurrentPositions}
              </span>
            </div>
            <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] flex items-center justify-between">
              <span className="text-[#82958B]">Margem Perda (CFD)</span>
              <span className="font-mono font-semibold text-[#EAF7F0] tabular-nums">
                {(snapshot.forexRiskStats?.dailyLossRemaining ?? fx.dailyLossLimit).toFixed(2)} {currency}
              </span>
            </div>
            <div className="p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] flex items-center justify-between">
              <span className="text-[#82958B]">Perdas Consecutivas (Bin.)</span>
              <span className="font-mono font-semibold text-[#EAF7F0] tabular-nums">
                {snapshot.riskStats.consecutiveLosses} / {snapshot.config.maxConsecutiveLosses}
              </span>
            </div>
          </div>

          <div className="p-3.5 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-xs space-y-1.5">
            <p className="font-semibold text-[#00FF88]">Sem Martingale / Sem Duplicação</p>
            <p className="text-[#82958B] leading-relaxed">
              Política estrita em Binárias ({snapshot.config.stakeAmount.toFixed(2)} {currency}) e Forex CFD ({fx.volumeMode === 'AUTO' ? `${fx.riskPercentPerTrade}% do saldo` : `${fx.fixedVolumeAmount} ${currency}`}). Nunca aumenta o lote após perdas.
            </p>
          </div>
        </div>
      </form>
    </div>
  );
}
