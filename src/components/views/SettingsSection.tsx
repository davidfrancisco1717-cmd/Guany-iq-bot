import { Check, LogOut, RefreshCw, Shield } from 'lucide-react';
import type { AccountMode, BotConfig, SessionSnapshot } from '../../../shared/types.ts';
import type { TerminalSectionId, TerminalVisualPrefs } from '../../types/navigation.ts';
import { StatusIndicator } from '../ui/TerminalPrimitives.tsx';

interface SettingsSectionProps {
  snapshot: SessionSnapshot;
  draftConfig: BotConfig;
  visualPrefs: TerminalVisualPrefs;
  actionBusy: boolean;
  onUpdateVisualPrefs: (next: TerminalVisualPrefs) => void;
  onSwitchAccount: (mode: AccountMode) => void;
  onResetDemoBalance: () => void;
  onToggleAsset: (assetName: string) => void;
  onUpdateTimeframe: (tf: number) => void;
  onUpdateDuration: (dur: number) => void;
  onUpdateMinConfidence: (val: number) => void;
  onOpenRiskSection: (section: TerminalSectionId) => void;
  onLogout: () => void;
}

export function SettingsSection({
  snapshot,
  draftConfig,
  visualPrefs,
  actionBusy,
  onUpdateVisualPrefs,
  onSwitchAccount,
  onResetDemoBalance,
  onToggleAsset,
  onUpdateTimeframe,
  onUpdateDuration,
  onUpdateMinConfidence,
  onOpenRiskSection,
  onLogout,
}: SettingsSectionProps) {
  const brokerLabel = snapshot.broker === 'QUOTEX' ? 'Quotex' : 'IQ Option';
  const practiceBalance = snapshot.balances.find((b) => b.mode === 'PRACTICE');
  const realBalance = snapshot.balances.find((b) => b.mode === 'REAL');

  return (
    <div className="space-y-5">
      {/* Broker Connection & Auth State */}
      <section className="bg-[#101512] border border-[#25332B] rounded-lg p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-[#F2F7F4]">
              Ligação à Corretora & Autenticação
            </h2>
            <p className="text-xs text-[#8C9B92] mt-0.5">
              Sessão segura mantida no servidor com token cifrado. Nenhuma palavra-passe ou credencial é guardada no navegador.
            </p>
          </div>
          <StatusIndicator
            label={
              snapshot.connectionStatus === 'CONNECTED'
                ? `Ligado à ${brokerLabel}`
                : snapshot.connectionStatus
            }
            tone={snapshot.connectionStatus === 'CONNECTED' ? 'green' : 'yellow'}
            live={snapshot.connectionStatus === 'CONNECTED'}
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="p-3.5 rounded-lg bg-[#161E19] border border-[#25332B]">
            <span className="text-[#8C9B92] block">Corretora Ativa</span>
            <span className="font-mono font-bold text-[#F2F7F4] mt-1 block">{brokerLabel}</span>
          </div>
          <div className="p-3.5 rounded-lg bg-[#161E19] border border-[#25332B]">
            <span className="text-[#8C9B92] block">Conta Autenticada</span>
            <span className="font-mono font-semibold text-[#F2F7F4] mt-1 block truncate">
              {snapshot.userEmail}
            </span>
          </div>
          <div className="p-3.5 rounded-lg bg-[#161E19] border border-[#25332B] flex items-center justify-between gap-2">
            <div>
              <span className="text-[#8C9B92] block">Sessão</span>
              <span className="font-mono font-semibold text-[#00D68F] mt-1 block">Autenticada</span>
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#FF4D5A]/50 text-[#FF4D5A] hover:bg-[#FF4D5A]/15 text-xs font-semibold flex items-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Desligar</span>
            </button>
          </div>
        </div>
      </section>

      {/* Account Mode: DEMO / REAL */}
      <section className="bg-[#101512] border border-[#25332B] rounded-lg p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold text-[#F2F7F4]">
              Conta DEMO / REAL
            </h3>
            <p className="text-xs text-[#8C9B92]">
              A conta REAL requer validação prévia em DEMO e confirmação explícita do utilizador.
            </p>
          </div>
          {snapshot.accountMode === 'PRACTICE' && (
            <button
              type="button"
              disabled={actionBusy}
              onClick={onResetDemoBalance}
              className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#25332B] bg-[#161E19] hover:border-[#00D68F] text-xs font-medium text-[#00D68F] flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Repor Saldo DEMO</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <button
            type="button"
            disabled={actionBusy}
            onClick={() => onSwitchAccount('PRACTICE')}
            className={`p-4 rounded-lg border text-left transition-colors ${
              snapshot.accountMode === 'PRACTICE'
                ? 'bg-[#00D68F]/12 border-[#00D68F] text-[#F2F7F4]'
                : 'bg-[#161E19] border-[#25332B] text-[#8C9B92] hover:text-[#F2F7F4]'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="font-display font-semibold">Conta DEMO (PRACTICE)</span>
              {snapshot.accountMode === 'PRACTICE' && <Check className="w-4 h-4 text-[#00D68F]" />}
            </div>
            <p className="font-mono text-base font-bold mt-1.5 tabular-nums text-[#F2F7F4]">
              {practiceBalance ? `${practiceBalance.amount.toFixed(2)} ${practiceBalance.currency}` : '—'}
            </p>
          </button>

          <button
            type="button"
            disabled={actionBusy}
            onClick={() => onSwitchAccount('REAL')}
            className={`p-4 rounded-lg border text-left transition-colors ${
              snapshot.accountMode === 'REAL'
                ? 'bg-[#FF4D5A]/12 border-[#FF4D5A] text-[#F2F7F4]'
                : 'bg-[#161E19] border-[#25332B] text-[#8C9B92] hover:text-[#F2F7F4]'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="font-display font-semibold">Conta REAL</span>
              <span className="font-mono text-[11px] text-[#F5C451]">
                {snapshot.realAccountConfirmed ? 'Desbloqueada' : 'Protegida'}
              </span>
            </div>
            <p className="font-mono text-base font-bold mt-1.5 tabular-nums text-[#F2F7F4]">
              {realBalance ? `${realBalance.amount.toFixed(2)} ${realBalance.currency}` : '—'}
            </p>
          </button>
        </div>
      </section>

      {/* Timeframes, Expiration & Analysis Preferences */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="bg-[#101512] border border-[#25332B] rounded-lg p-4 sm:p-5 space-y-4 text-xs">
          <h3 className="font-display text-base font-semibold text-[#F2F7F4]">
            Períodos Gráficos, Expiração & Análise
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-[#F2F7F4] mb-1.5">Período Gráfico</label>
              <select
                value={draftConfig.timeframeSeconds}
                onChange={(e) => onUpdateTimeframe(Number(e.target.value))}
                className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#161E19] border border-[#25332B] font-mono text-[#F2F7F4]"
              >
                <option value={60}>M1 (1 minuto)</option>
                <option value={120}>M2 (2 minutos)</option>
                <option value={300}>M5 (5 minutos)</option>
              </select>
            </div>

            <div>
              <label className="block font-medium text-[#F2F7F4] mb-1.5">Tempo de Expiração</label>
              <select
                value={draftConfig.durationMinutes}
                onChange={(e) => onUpdateDuration(Number(e.target.value))}
                className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#161E19] border border-[#25332B] font-mono text-[#F2F7F4]"
              >
                <option value={1}>1 Minuto</option>
                <option value={2}>2 Minutos</option>
                <option value={5}>5 Minutos</option>
                <option value={15}>15 Minutos</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block font-medium text-[#F2F7F4] mb-1.5">
              Confluência Mínima para Sinal ({draftConfig.minConfidence}/100)
            </label>
            <input
              type="range"
              min={55}
              max={95}
              value={draftConfig.minConfidence}
              onChange={(e) => onUpdateMinConfidence(Number(e.target.value))}
              className="w-full accent-[#00D68F]"
            />
          </div>

          <div className="pt-2 border-t border-[#25332B] flex items-center justify-between">
            <span className="text-[#8C9B92]">Regras avançadas e limites diários</span>
            <button
              type="button"
              onClick={() => onOpenRiskSection('risco')}
              className="text-xs font-semibold text-[#00D68F] hover:underline flex items-center gap-1"
            >
              <Shield className="w-3.5 h-3.5" />
              <span>Abrir Gestão de Risco →</span>
            </button>
          </div>
        </section>

        {/* Visual Preferences */}
        <section className="bg-[#101512] border border-[#25332B] rounded-lg p-4 sm:p-5 space-y-4 text-xs">
          <div>
            <h3 className="font-display text-base font-semibold text-[#F2F7F4]">
              Preferências Visuais do Terminal
            </h3>
            <p className="text-[#8C9B92] mt-0.5">
              Camadas apresentadas no gráfico e densidade das tabelas (guardadas apenas localmente no dispositivo).
            </p>
          </div>

          <div className="space-y-2.5">
            {(
              [
                ['showFirstRecordOnChart', 'Mostrar zonas de Primeiro Registo no gráfico'],
                ['showDoubleTripleOnChart', 'Mostrar marcações de Dupla e Tripla Posição'],
                ['showDefensesAndLotsOnChart', 'Mostrar defesas, linhas de abertura e pavios'],
                ['showSmcZonesOnChart', 'Mostrar zonas OB / FVG / Liquidez'],
                ['showAuxIndicatorsOnChart', 'Mostrar indicadores auxiliares (EMA 9/21 e Bollinger)'],
                ['compactTables', 'Tabelas em modo compacto'],
              ] as const
            ).map(([key, label]) => (
              <label
                key={key}
                className="flex items-center justify-between gap-3 p-3 rounded-lg bg-[#161E19] border border-[#25332B] cursor-pointer"
              >
                <span className="text-[#F2F7F4]">{label}</span>
                <input
                  type="checkbox"
                  checked={visualPrefs[key]}
                  onChange={(e) =>
                    onUpdateVisualPrefs({
                      ...visualPrefs,
                      [key]: e.target.checked,
                    })
                  }
                  className="w-4 h-4 accent-[#00D68F]"
                />
              </label>
            ))}
          </div>
        </section>
      </div>

      {/* Quick Asset Selection */}
      <section className="bg-[#101512] border border-[#25332B] rounded-lg p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-display text-base font-semibold text-[#F2F7F4]">
            Seleção Rápida de Ativos ({snapshot.config.selectedAssets.length} ativos)
          </h3>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-2">
          {snapshot.availableAssets.map((asset) => {
            const selected = snapshot.config.selectedAssets.includes(asset.name);
            return (
              <button
                key={asset.name}
                type="button"
                onClick={() => onToggleAsset(asset.name)}
                className={`min-h-[42px] px-3 py-2 rounded-lg border text-left text-xs transition-colors flex items-center justify-between gap-1.5 ${
                  selected
                    ? 'bg-[#00D68F]/12 border-[#00D68F] text-[#F2F7F4]'
                    : 'bg-[#161E19] border-[#25332B] text-[#8C9B92] hover:text-[#F2F7F4]'
                }`}
              >
                <span className="font-mono font-semibold truncate">{asset.name}</span>
                {selected && <Check className="w-3.5 h-3.5 text-[#00D68F] shrink-0" />}
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
