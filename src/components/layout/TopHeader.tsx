import { memo, useMemo, useState } from 'react';
import { Bell, Brain, LogOut, Settings, X } from 'lucide-react';
import type {
  AccountMode,
  BotStatus,
  BrokerBalance,
  BrokerId,
  CentralExecutionState,
  ConnectionStatus,
  EventLogItem,
  MarketType,
  SyncStatus,
} from '../../../shared/types.ts';
import { getBrokerLabel } from '../../../shared/market.ts';
import { useBrokerTheme } from '../../context/ThemeContext.tsx';
import { getSyncHealthDisplay } from '../../utils/executionLabels.ts';
import { GuanyBrandLogo } from '../DigitalBullVisual.tsx';
import { BrokerLogo } from '../ui/BrokerLogo.tsx';
import { StatusIndicator } from '../ui/TerminalPrimitives.tsx';

interface TopHeaderProps {
  broker: BrokerId;
  userEmail: string;
  appVersion?: string;
  connectionStatus: ConnectionStatus;
  wsDisconnected?: boolean;
  syncStatus?: SyncStatus;
  botStatus: BotStatus;
  operationalState?: CentralExecutionState;
  selectedMarket?: MarketType;
  emergencyActive?: boolean;
  accountMode: AccountMode;
  activeBalance: BrokerBalance | null;
  events: EventLogItem[];
  onOpenSettings: () => void;
  onOpenAccountSwitch: () => void;
  onOpenHistory: () => void;
  onOpenAiAdmin?: () => void;
  onLogout: () => void;
}

export const TopHeader = memo(function TopHeader({
  broker,
  userEmail,
  appVersion = '2.0.0',
  connectionStatus,
  wsDisconnected = false,
  syncStatus,
  botStatus,
  operationalState,
  selectedMarket = 'BINARY',
  emergencyActive = false,
  accountMode,
  activeBalance,
  events,
  onOpenSettings,
  onOpenAccountSwitch,
  onOpenHistory,
  onOpenAiAdmin,
  onLogout,
}: TopHeaderProps) {
  const { theme } = useBrokerTheme();
  const [notifOpen, setNotifOpen] = useState(false);
  const [lastSeenAt, setLastSeenAt] = useState<number>(() => Date.now());

  const brokerLabel = getBrokerLabel(broker);

  const syncHealth = getSyncHealthDisplay(syncStatus, connectionStatus, !wsDisconnected);
  const connTone =
    syncHealth.tone === 'ok'
      ? 'green'
      : syncHealth.tone === 'error'
        ? 'red'
        : 'yellow';

  const lastSyncFormatted = syncStatus?.updatedAt
    ? new Date(syncStatus.updatedAt).toLocaleTimeString('pt-PT', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : null;

  const connText = `${brokerLabel} · ${syncHealth.label}`;

  const effectiveState: CentralExecutionState =
    operationalState ??
    (botStatus === 'RUNNING'
      ? 'RUNNING'
      : botStatus === 'PAUSED'
        ? 'PAUSED'
        : 'STOPPED');

  const botTone = wsDisconnected
    ? 'yellow'
    : emergencyActive && effectiveState === 'STOPPED'
      ? 'red'
      : effectiveState === 'RUNNING'
        ? 'green'
        : effectiveState === 'ERROR'
          ? 'red'
          : effectiveState === 'STARTING' ||
              effectiveState === 'PAUSING' ||
              effectiveState === 'PAUSED' ||
              effectiveState === 'STOPPING'
            ? 'yellow'
            : 'muted';

  const marketTag = selectedMarket === 'FOREX' ? 'FOREX' : 'BINÁRIAS';

  const botLabel = wsDisconnected
    ? `A SINCRONIZAR (${marketTag})`
    : emergencyActive && effectiveState === 'STOPPED'
      ? `Emergência · ${marketTag}`
      : effectiveState === 'STARTING'
        ? `STARTING · ${marketTag}`
        : effectiveState === 'RUNNING'
          ? `RUNNING · ${marketTag}`
          : effectiveState === 'PAUSING'
            ? `PAUSING · ${marketTag}`
            : effectiveState === 'PAUSED'
              ? `PAUSED · ${marketTag}`
              : effectiveState === 'STOPPING'
                ? `STOPPING · ${marketTag}`
                : effectiveState === 'ERROR'
                  ? `ERROR · ${marketTag}`
                  : `STOPPED · ${marketTag}`;

  const unreadCount = useMemo(
    () => events.filter((e) => e.createdAt > lastSeenAt).length,
    [events, lastSeenAt],
  );

  return (
    <header className="sticky top-0 z-30 h-14 lg:h-16 bg-[var(--theme-bg-panel)] border-b border-[var(--theme-accent-border-subtle)] px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-4">
      {/* Left: Brand Logo & Version */}
      <div className="flex items-center gap-2.5 min-w-0">
        <GuanyBrandLogo className="w-7 h-7 shrink-0" />
        <div className="min-w-0 flex items-baseline gap-2">
          <span className="font-display text-sm sm:text-base font-extrabold italic tracking-wide text-[var(--theme-text-primary)] whitespace-nowrap truncate">
            GUANY IQ BOT
          </span>
          <span
            className="hidden sm:inline-flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-wider"
            style={{ color: theme.textAccent }}
          >
            <BrokerLogo broker={broker} size="xs" />
            <span>{brokerLabel}</span>
          </span>
          <span className="hidden sm:inline font-mono text-[11px] text-[var(--theme-text-muted)]">
            v{appVersion}
          </span>
        </div>
        {userEmail && (
          <span
            className="hidden xl:inline text-[11px] font-mono text-[var(--theme-text-secondary)] truncate max-w-[180px] pl-2 border-l border-[var(--theme-border-muted)]"
            title={userEmail}
          >
            {userEmail}
          </span>
        )}
      </div>

      {/* Center: Connection & Bot State (desktop & tablet) */}
      <div
        className="hidden md:flex items-center gap-4 text-xs"
        title={lastSyncFormatted ? `Última sincronização às ${lastSyncFormatted}` : undefined}
      >
        <StatusIndicator
          label={connText}
          tone={connTone}
          live={!wsDisconnected && connectionStatus === 'CONNECTED'}
        />
        <span className="text-[var(--theme-border-muted)]" aria-hidden="true">
          |
        </span>
        <StatusIndicator
          label={botLabel}
          tone={botTone}
          live={!wsDisconnected && effectiveState === 'RUNNING'}
        />
      </div>

      {/* Right: Balance Display, DEMO/REAL, Notifications, Settings, Logout */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 relative">
        <div
          className="px-2.5 sm:px-3 py-1.5 rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] flex items-center gap-2 font-mono text-xs tabular-nums"
          title={
            syncHealth.balanceLabel
              ? 'Saldo da conta ativa com movimentação pendente'
              : 'Saldo confirmado da conta ativa'
          }
        >
          <span className="hidden sm:inline text-[10px] uppercase tracking-wider text-[var(--theme-text-secondary)]">
            Saldo
          </span>
          <span className="font-semibold text-[var(--theme-text-primary)] whitespace-nowrap">
            {activeBalance
              ? `${activeBalance.amount.toFixed(2)} ${activeBalance.currency}`
              : '—'}
          </span>
          {syncHealth.balanceLabel && (
            <span className="hidden lg:inline px-1.5 py-0.5 rounded bg-[#F5C451]/15 border border-[#F5C451]/45 text-[9px] font-bold tracking-wide text-[#F5C451] whitespace-nowrap">
              {syncHealth.balanceLabel}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onOpenAccountSwitch}
          title={
            accountMode === 'TOURNAMENT'
              ? activeBalance?.tournamentName || 'Conta de Torneio ativa'
              : 'Gerir modo de conta'
          }
          style={
            accountMode === 'PRACTICE'
              ? {
                  backgroundColor: theme.accentSoft,
                  borderColor: theme.borderAccent,
                  color: theme.textAccent,
                }
              : undefined
          }
          className={`min-h-[34px] px-2.5 sm:px-3 py-1 rounded-lg border font-mono text-xs font-semibold transition-colors whitespace-nowrap ${
            accountMode === 'REAL'
              ? 'bg-[#FF4655]/15 border-[#FF4655]/50 text-[#FF4655] hover:bg-[#FF4655]/25'
              : accountMode === 'TOURNAMENT'
                ? 'bg-[#F5C451]/15 border-[#F5C451]/50 text-[#F5C451] hover:bg-[#F5C451]/25'
                : 'hover:brightness-110'
          }`}
        >
          {accountMode === 'REAL' ? 'REAL' : accountMode === 'TOURNAMENT' ? 'TORNEIO' : 'DEMO'}
        </button>

        <button
          type="button"
          onClick={() => {
            setNotifOpen((prev) => !prev);
            setLastSeenAt(Date.now());
          }}
          aria-label="Notificações do terminal"
          aria-expanded={notifOpen}
          className="relative min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-primary)] hover:border-[var(--theme-accent-border)] transition-colors"
        >
          <Bell className="w-4 h-4" />
          {unreadCount > 0 && (
            <span
              className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full font-mono text-[10px] font-bold flex items-center justify-center tabular-nums"
              style={{ backgroundColor: theme.buttonStartBg, color: theme.buttonStartText }}
            >
              {unreadCount > 9 ? '9+' : unreadCount}
            </span>
          )}
        </button>

        {onOpenAiAdmin && (
          <button
            type="button"
            onClick={onOpenAiAdmin}
            aria-label="GUANY AI — Painel Administrativo"
            title="GUANY AI — Painel Administrativo"
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] hover:border-[var(--theme-accent-border)] transition-colors"
            style={{ color: theme.textAccent }}
          >
            <Brain className="w-4 h-4" />
          </button>
        )}

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Configurações"
          title="Configurações"
          className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-primary)] hover:border-[var(--theme-accent-border)] transition-colors"
        >
          <Settings className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onLogout}
          aria-label="Terminar Sessão"
          title="Terminar Sessão"
          className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-secondary)] hover:text-[#FF4655] hover:border-[#FF4655]/50 transition-colors"
        >
          <LogOut className="w-4 h-4" />
        </button>

        {notifOpen && (
          <div className="absolute right-0 top-12 w-80 max-w-[90vw] rounded-lg border border-[var(--theme-accent-border)] bg-[var(--theme-bg-panel)] shadow-2xl z-50 overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--theme-border-muted)] flex items-center justify-between">
              <span className="font-display text-xs font-semibold text-[var(--theme-text-primary)]">
                Notificações Recentes
              </span>
              <button
                type="button"
                onClick={() => setNotifOpen(false)}
                aria-label="Fechar notificações"
                className="text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)] p-1"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-[var(--theme-border-muted)]">
              {events.length === 0 ? (
                <p className="px-4 py-6 text-xs text-center text-[var(--theme-text-secondary)]">
                  Sem eventos registados nesta sessão.
                </p>
              ) : (
                events.slice(0, 10).map((ev) => (
                  <div key={ev.id} className="px-4 py-2.5 text-xs space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-mono text-[10px] font-semibold uppercase ${
                          ev.level === 'error'
                            ? 'text-[#FF4655]'
                            : ev.level === 'warn'
                            ? 'text-[#F5C451]'
                            : ev.level === 'success'
                            ? 'text-[#00FF88]'
                            : 'text-[var(--theme-text-secondary)]'
                        }`}
                      >
                        {ev.category}
                      </span>
                      <span className="font-mono text-[10px] text-[var(--theme-text-muted)] tabular-nums">
                        {new Date(ev.createdAt).toLocaleTimeString('pt-PT')}
                      </span>
                    </div>
                    <p className="text-[var(--theme-text-primary)] leading-snug">{ev.message}</p>
                  </div>
                ))
              )}
            </div>
            <div className="px-4 py-2.5 border-t border-[var(--theme-border-muted)] bg-[var(--theme-bg-canvas)]/70 text-right">
              <button
                type="button"
                onClick={() => {
                  setNotifOpen(false);
                  onOpenHistory();
                }}
                style={{ color: theme.textAccent }}
                className="text-xs font-medium hover:underline"
              >
                Ver histórico completo
              </button>
            </div>
          </div>
        )}
      </div>
    </header>
  );
});
