import { Check, LogOut, RefreshCw, Shield, Trophy } from 'lucide-react';
import type {
  AccountMode,
  AssetSelectionMode,
  BotConfig,
  SessionSnapshot,
  StrategyId,
} from '../../../shared/types.ts';
import type { TerminalSectionId, TerminalVisualPrefs } from '../../types/navigation.ts';
import { StatusIndicator } from '../ui/TerminalPrimitives.tsx';

interface SettingsSectionProps {
  snapshot: SessionSnapshot;
  draftConfig: BotConfig;
  visualPrefs: TerminalVisualPrefs;
  actionBusy: boolean;
  onUpdateVisualPrefs: (next: TerminalVisualPrefs) => void;
  onSwitchAccount: (mode: AccountMode, balanceId?: number) => void;
  onRefreshBalances?: () => void;
  onResetDemoBalance: () => void;
  onOpenMarketSection: () => void;
  onUpdateTimeframe: (tf: number) => void;
  onUpdateDuration: (dur: number) => void;
  onUpdateMinConfidence: (val: number) => void;
  onUpdateConfig?: (patch: Partial<BotConfig>, successMessage?: string) => void;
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
  onRefreshBalances,
  onResetDemoBalance,
  onOpenMarketSection,
  onUpdateTimeframe,
  onUpdateDuration,
  onUpdateMinConfidence,
  onUpdateConfig,
  onOpenRiskSection,
  onLogout,
}: SettingsSectionProps) {
  const brokerLabel = snapshot.broker === 'QUOTEX' ? 'Quotex' : 'IQ Option';
  const practiceBalance = snapshot.balances.find((b) => b.mode === 'PRACTICE');
  const realBalance = snapshot.balances.find((b) => b.mode === 'REAL');
  const tournamentBalances = snapshot.balances.filter((b) => b.mode === 'TOURNAMENT');
  const activeTournament =
    snapshot.accountMode === 'TOURNAMENT' && snapshot.activeBalance?.mode === 'TOURNAMENT'
      ? snapshot.activeBalance
      : tournamentBalances[0];

  return (
    <div className="space-y-5">
      {/* Broker Connection & Auth State */}
      <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-[#EAF7F0]">
              Ligação à Corretora & Autenticação
            </h2>
            <p className="text-xs text-[#82958B] mt-0.5">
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
          <div className="p-3.5 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
            <span className="text-[#82958B] block">Corretora Ativa</span>
            <span className="font-mono font-bold text-[#EAF7F0] mt-1 block">{brokerLabel}</span>
          </div>
          <div className="p-3.5 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)]">
            <span className="text-[#82958B] block">Conta Autenticada</span>
            <span className="font-mono font-semibold text-[#EAF7F0] mt-1 block truncate">
              {snapshot.userEmail}
            </span>
          </div>
          <div className="p-3.5 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] flex items-center justify-between gap-2">
            <div>
              <span className="text-[#82958B] block">Sessão</span>
              <span className="font-mono font-semibold text-[#00FF88] mt-1 block">Autenticada</span>
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#FF4655]/50 text-[#FF4655] hover:bg-[#FF4655]/15 text-xs font-semibold flex items-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Desligar</span>
            </button>
          </div>
        </div>
      </section>

      {/* Account Mode: DEMO / TORNEIO / REAL */}
      <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold text-[#EAF7F0]">
              Modos de Conta (DEMO / TORNEIO / REAL)
            </h3>
            <p className="text-xs text-[#82958B]">
              Opere em DEMO, em contas inscritas em torneios na {brokerLabel} ou em REAL (após validação prévia).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onRefreshBalances && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={onRefreshBalances}
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[rgba(85,125,105,0.22)] bg-[#101a16] hover:border-[#F5C451] text-xs font-medium text-[#EAF7F0] flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5 text-[#F5C451]" />
                <span>Atualizar Saldos</span>
              </button>
            )}
            {snapshot.accountMode === 'PRACTICE' && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={onResetDemoBalance}
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[rgba(85,125,105,0.22)] bg-[#101a16] hover:border-[#00f5a0] text-xs font-medium text-[#00FF88] flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Repor Saldo DEMO</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <button
            type="button"
            disabled={actionBusy}
            onClick={() => onSwitchAccount('PRACTICE')}
            className={`p-4 rounded-lg border text-left transition-colors ${
              snapshot.accountMode === 'PRACTICE'
                ? 'bg-[#00FF88]/10 border-[#00f5a0] text-[#EAF7F0]'
                : 'bg-[#101a16] border-[rgba(85,125,105,0.22)] text-[#82958B] hover:text-[#EAF7F0]'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="font-display font-semibold">Conta DEMO (PRACTICE)</span>
              {snapshot.accountMode === 'PRACTICE' && <Check className="w-4 h-4 text-[#00FF88]" />}
            </div>
            <p className="font-mono text-base font-bold mt-1.5 tabular-nums text-[#EAF7F0]">
              {practiceBalance ? `${practiceBalance.amount.toFixed(2)} ${practiceBalance.currency}` : '—'}
            </p>
          </button>

          <button
            type="button"
            disabled={actionBusy}
            onClick={() => onSwitchAccount('TOURNAMENT', activeTournament?.id)}
            className={`p-4 rounded-lg border text-left transition-colors ${
              snapshot.accountMode === 'TOURNAMENT'
                ? 'bg-[#F5C451]/12 border-[#F5C451] text-[#EAF7F0]'
                : 'bg-[#101a16] border-[rgba(85,125,105,0.22)] text-[#82958B] hover:text-[#EAF7F0]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-display font-semibold flex items-center gap-1.5">
                <Trophy className="w-3.5 h-3.5 text-[#F5C451]" />
                <span>Conta TORNEIO</span>
              </span>
              {snapshot.accountMode === 'TOURNAMENT' ? (
                <Check className="w-4 h-4 text-[#F5C451]" />
              ) : (
                <span className="font-mono text-[11px] text-[#F5C451]">
                  {tournamentBalances.length > 0 ? `${tournamentBalances.length} inscrito(s)` : 'Sem inscrição'}
                </span>
              )}
            </div>
            <p className="font-mono text-base font-bold mt-1.5 tabular-nums text-[#EAF7F0]">
              {activeTournament ? `${activeTournament.amount.toFixed(2)} ${activeTournament.currency}` : '—'}
            </p>
            {activeTournament?.tournamentName && (
              <p className="text-[11px] text-[#82958B] mt-1 truncate">
                {activeTournament.tournamentName}
              </p>
            )}
          </button>

          <button
            type="button"
            disabled={actionBusy}
            onClick={() => onSwitchAccount('REAL')}
            className={`p-4 rounded-lg border text-left transition-colors ${
              snapshot.accountMode === 'REAL'
                ? 'bg-[#FF4655]/12 border-[#FF4655] text-[#EAF7F0]'
                : 'bg-[#101a16] border-[rgba(85,125,105,0.22)] text-[#82958B] hover:text-[#EAF7F0]'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="font-display font-semibold">Conta REAL</span>
              <span className="font-mono text-[11px] text-[#F5C451]">
                {snapshot.realAccountConfirmed ? 'Desbloqueada' : 'Protegida'}
              </span>
            </div>
            <p className="font-mono text-base font-bold mt-1.5 tabular-nums text-[#EAF7F0]">
              {realBalance ? `${realBalance.amount.toFixed(2)} ${realBalance.currency}` : '—'}
            </p>
          </button>
        </div>

        {tournamentBalances.length > 0 ? (
          <div className="pt-2 border-t border-[rgba(85,125,105,0.22)] space-y-2 text-xs">
            <span className="block font-mono text-[11px] uppercase tracking-wider text-[#F5C451]">
              Torneios Inscritos na {brokerLabel}
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {tournamentBalances.map((tb) => {
                const isSelected =
                  snapshot.accountMode === 'TOURNAMENT' && snapshot.activeBalance?.id === tb.id;
                return (
                  <button
                    key={tb.id}
                    type="button"
                    disabled={actionBusy}
                    onClick={() => onSwitchAccount('TOURNAMENT', tb.id)}
                    className={`px-3.5 py-2.5 rounded-lg border flex items-center justify-between gap-2 text-left transition-colors ${
                      isSelected
                        ? 'bg-[#F5C451]/15 border-[#F5C451] text-[#EAF7F0]'
                        : 'bg-[#101a16] border-[rgba(85,125,105,0.22)] text-[#82958B] hover:border-[#F5C451]/60 hover:text-[#EAF7F0]'
                    }`}
                  >
                    <div className="min-w-0">
                      <span className="font-semibold block truncate text-[#EAF7F0]">
                        {tb.tournamentName || `Torneio #${tb.id}`}
                      </span>
                      <span className="font-mono text-[11px] text-[#82958B]">
                        ID {tb.tournamentId ?? tb.id} · Opções Binárias
                      </span>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="font-mono font-bold text-[#F5C451] tabular-nums block">
                        {tb.amount.toFixed(2)} {tb.currency}
                      </span>
                      <span className="text-[10px] font-mono uppercase text-[#82958B]">
                        {isSelected ? 'Ativo' : 'Selecionar'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <p className="text-[11px] text-[#82958B] pt-1">
            Nenhuma conta de torneio inscrita detetada na sua sessão {brokerLabel}. Inscreva-se num torneio na corretora e clique em &ldquo;Atualizar Saldos&rdquo;.
          </p>
        )}
      </section>

      {/* Timeframes, Expiration & Analysis Preferences */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-4 text-xs">
          <h3 className="font-display text-base font-semibold text-[#EAF7F0]">
            Períodos Gráficos, Expiração & Análise
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-[#EAF7F0] mb-1.5">Período Gráfico</label>
              <select
                value={draftConfig.timeframeSeconds}
                onChange={(e) => onUpdateTimeframe(Number(e.target.value))}
                className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] font-mono text-[#EAF7F0]"
              >
                <option value={60}>M1 (1 minuto)</option>
                <option value={120}>M2 (2 minutos)</option>
                <option value={300}>M5 (5 minutos)</option>
              </select>
            </div>

            <div>
              <label className="block font-medium text-[#EAF7F0] mb-1.5">Tempo de Expiração</label>
              <select
                value={draftConfig.durationMinutes}
                onChange={(e) => onUpdateDuration(Number(e.target.value))}
                className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] font-mono text-[#EAF7F0]"
              >
                <option value={1}>1 Minuto</option>
                <option value={2}>2 Minutos</option>
                <option value={5}>5 Minutos</option>
                <option value={15}>15 Minutos</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block font-medium text-[#EAF7F0] mb-1.5">
              Confluência Mínima para Sinal ({draftConfig.minConfidence}/100)
            </label>
            <input
              type="range"
              min={55}
              max={95}
              value={draftConfig.minConfidence}
              onChange={(e) => onUpdateMinConfidence(Number(e.target.value))}
              className="w-full accent-[#00FF88]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div>
              <label className="block font-medium text-[#EAF7F0] mb-1.5">Modo de Seleção de Pares</label>
              <select
                value={draftConfig.assetSelectionMode ?? 'MANUAL'}
                onChange={(e) =>
                  onUpdateConfig?.(
                    { assetSelectionMode: e.target.value as AssetSelectionMode },
                    `Seleção de pares alterada para ${e.target.value}.`,
                  )
                }
                className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] font-mono text-[#EAF7F0]"
              >
                <option value="MANUAL">MANUAL (apenas lista escolhida)</option>
                <option value="AUTO">AUTOMÁTICO (scanner de pares abertos)</option>
              </select>
            </div>

            <div>
              <label className="block font-medium text-[#EAF7F0] mb-1.5">Estratégia Ativa</label>
              <select
                value={draftConfig.preferredStrategy ?? 'AUTO'}
                onChange={(e) =>
                  onUpdateConfig?.(
                    { preferredStrategy: e.target.value as StrategyId },
                    'Estratégia preferencial atualizada.',
                  )
                }
                className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] font-mono text-[#EAF7F0]"
              >
                <option value="AUTO">AUTO (Selector Inteligente)</option>
                <option value="LOGICA_DO_PRECO">Lógica do Preço</option>
                <option value="PRIMEIRO_REGISTO">Primeiro Registo</option>
                <option value="DUPLA_POSICAO">Dupla Posição</option>
                <option value="VELA_DE_COMANDO">Vela de Comando</option>
                <option value="SMC_ESTRUTURA_LIQUIDEZ">SMC / Estrutura & Liquidez</option>
                <option value="ROMPIMENTO_RETESTE">Rompimento e Reteste</option>
                <option value="TENDENCIA_CONFIRMACAO">Tendência com Confirmação</option>
                <option value="WYCKOFF">Ciclo Wyckoff</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
            <div>
              <label className="block font-medium text-[#EAF7F0] mb-1.5">
                Payout Mínimo no Modo Automático ({draftConfig.minPayoutPercent ?? 75}%)
              </label>
              <input
                type="range"
                min={60}
                max={95}
                value={draftConfig.minPayoutPercent ?? 75}
                onChange={(e) =>
                  onUpdateConfig?.({ minPayoutPercent: Number(e.target.value) })
                }
                className="w-full accent-[#00FF88]"
              />
            </div>

            <label className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] cursor-pointer">
              <span className="text-[#EAF7F0]">Fallback automático em Opções Digitais</span>
              <input
                type="checkbox"
                checked={draftConfig.allowDigitalFallback ?? true}
                onChange={(e) =>
                  onUpdateConfig?.(
                    { allowDigitalFallback: e.target.checked },
                    e.target.checked
                      ? 'Fallback em Opções Digitais ativado.'
                      : 'Fallback em Opções Digitais desativado.',
                  )
                }
                className="w-4 h-4 accent-[#00FF88]"
              />
            </label>
          </div>

          <div className="pt-2 border-t border-[rgba(85,125,105,0.22)] flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#82958B]">
              Ativos monitorizados: <strong className="font-mono text-[#EAF7F0]">{snapshot.config.selectedAssets.join(', ')}</strong>
            </span>
            <button
              type="button"
              onClick={onOpenMarketSection}
              className="text-xs font-semibold text-[#00FF88] hover:underline whitespace-nowrap"
            >
              Gerir ativos em Mercado →
            </button>
          </div>

          <div className="pt-2 border-t border-[rgba(85,125,105,0.22)] flex items-center justify-between">
            <span className="text-[#82958B]">Regras avançadas e limites diários</span>
            <button
              type="button"
              onClick={() => onOpenRiskSection('risco')}
              className="text-xs font-semibold text-[#00FF88] hover:underline flex items-center gap-1"
            >
              <Shield className="w-3.5 h-3.5" />
              <span>Abrir Gestão de Risco →</span>
            </button>
          </div>
        </section>

        {/* Visual Preferences */}
        <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-4 text-xs">
          <div>
            <h3 className="font-display text-base font-semibold text-[#EAF7F0]">
              Preferências Visuais do Terminal
            </h3>
            <p className="text-[#82958B] mt-0.5">
              Camadas apresentadas no gráfico e densidade das tabelas (guardadas localmente no dispositivo).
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
                className="flex items-center justify-between gap-3 p-3 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] cursor-pointer"
              >
                <span className="text-[#EAF7F0]">{label}</span>
                <input
                  type="checkbox"
                  checked={visualPrefs[key]}
                  onChange={(e) =>
                    onUpdateVisualPrefs({
                      ...visualPrefs,
                      [key]: e.target.checked,
                    })
                  }
                  className="w-4 h-4 accent-[#00FF88]"
                />
              </label>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
