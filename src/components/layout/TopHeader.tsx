import { useState } from 'react';
import { Bell, LogOut, Settings, X } from 'lucide-react';
import type {
  AccountMode,
  BotStatus,
  BrokerBalance,
  BrokerId,
  ConnectionStatus,
  EventLogItem,
} from '../../../shared/types.ts';
import { GuanyBrandLogo } from '../DigitalBullVisual.tsx';
import { StatusIndicator } from '../ui/TerminalPrimitives.tsx';

interface TopHeaderProps {
  broker: BrokerId;
  userEmail: string;
  appVersion?: string;
  connectionStatus: ConnectionStatus;
  wsDisconnected?: boolean;
  botStatus: BotStatus;
  accountMode: AccountMode;
  activeBalance: BrokerBalance | null;
  events: EventLogItem[];
  onOpenSettings: () => void;
  onOpenAccountSwitch: () => void;
  onOpenHistory: () => void;
  onLogout: () => void;
}

export function TopHeader({
  broker,
  userEmail,
  appVersion = '2.0.0',
  connectionStatus,
  wsDisconnected = false,
  botStatus,
  accountMode,
  activeBalance,
  events,
  onOpenSettings,
  onOpenAccountSwitch,
  onOpenHistory,
  onLogout,
}: TopHeaderProps) {
  const [notifOpen, setNotifOpen] = useState(false);
  const [lastSeenAt, setLastSeenAt] = useState<number>(() => Date.now());

  const brokerLabel = broker === 'QUOTEX' ? 'Quotex' : 'IQ Option';

  const connTone =
    wsDisconnected || connectionStatus === 'ERROR' || connectionStatus === 'DISCONNECTED'
      ? 'red'
      : connectionStatus === 'CONNECTED'
      ? 'green'
      : connectionStatus === 'RECONNECTING' || connectionStatus === 'CONNECTING'
      ? 'yellow'
      : 'muted';

  const connText =
    wsDisconnected
      ? 'CONEXÃO INTERROMPIDA'
      : connectionStatus === 'CONNECTED'
      ? `Ligado à ${brokerLabel}`
      : connectionStatus === 'CONNECTING'
      ? 'A ligar...'
      : connectionStatus === 'RECONNECTING'
      ? 'CONEXÃO INTERROMPIDA (A reconectar...)'
      : 'CONEXÃO INTERROMPIDA';

  const botTone =
    botStatus === 'RUNNING'
      ? 'green'
      : botStatus === 'EMERGENCY_STOP'
      ? 'red'
      : botStatus === 'PAUSED'
      ? 'yellow'
      : 'muted';

  const botLabel =
    botStatus === 'RUNNING'
      ? 'Robô ativo'
      : botStatus === 'PAUSED'
      ? 'Robô pausado'
      : botStatus === 'EMERGENCY_STOP'
      ? 'Emergência'
      : 'Robô parado';

  const unreadCount = events.filter((e) => e.createdAt > lastSeenAt).length;

  return (
    <header className="sticky top-0 z-30 h-14 lg:h-16 bg-[#0a100e]/92 backdrop-blur-md border-b border-[rgba(85,125,105,0.22)] px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-4">
      {/* Left: Brand Logo & Version */}
      <div className="flex items-center gap-2.5 min-w-0">
        <GuanyBrandLogo className="w-7 h-7 shrink-0" />
        <div className="min-w-0 flex items-baseline gap-2">
          <span className="font-display text-sm sm:text-base font-extrabold italic tracking-wide text-[#EAF7F0] whitespace-nowrap truncate">
            GUANY IQ BOT
          </span>
          <span className="hidden sm:inline font-mono text-[11px] text-[#7B9487]">
            v{appVersion}
          </span>
        </div>
        {userEmail && (
          <span
            className="hidden xl:inline text-[11px] font-mono text-[#82958B] truncate max-w-[180px] pl-2 border-l border-[rgba(85,125,105,0.25)]"
            title={userEmail}
          >
            {userEmail}
          </span>
        )}
      </div>

      {/* Center: Connection & Bot State (desktop & tablet) */}
      <div className="hidden md:flex items-center gap-4 text-xs">
        <StatusIndicator
          label={connText}
          tone={connTone}
          live={connectionStatus === 'CONNECTED'}
        />
        <span className="text-[rgba(85,125,105,0.35)]" aria-hidden="true">
          |
        </span>
        <StatusIndicator
          label={botLabel}
          tone={botTone}
          live={botStatus === 'RUNNING'}
        />
      </div>

      {/* Right: Balance Display, DEMO/REAL, Notifications, Settings, Logout */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 relative">
        <div
          className="px-2.5 sm:px-3 py-1.5 rounded-lg border border-[rgba(85,125,105,0.22)] bg-[#101a16]/90 flex items-center gap-2 font-mono text-xs tabular-nums"
          title="Saldo da conta ativa"
        >
          <span className="hidden sm:inline text-[10px] uppercase tracking-wider text-[#82958B]">
            Saldo
          </span>
          <span className="font-semibold text-[#EAF7F0] whitespace-nowrap">
            {activeBalance
              ? `${activeBalance.amount.toFixed(2)} ${activeBalance.currency}`
              : '—'}
          </span>
        </div>

        <button
          type="button"
          onClick={onOpenAccountSwitch}
          title={
            accountMode === 'TOURNAMENT'
              ? activeBalance?.tournamentName || 'Conta de Torneio ativa'
              : 'Gerir modo de conta'
          }
          className={`min-h-[34px] px-2.5 sm:px-3 py-1 rounded-lg border font-mono text-xs font-semibold transition-colors whitespace-nowrap ${
            accountMode === 'REAL'
              ? 'bg-[#FF4655]/15 border-[#FF4655]/50 text-[#FF4655] hover:bg-[#FF4655]/25'
              : accountMode === 'TOURNAMENT'
                ? 'bg-[#F5C451]/15 border-[#F5C451]/50 text-[#F5C451] hover:bg-[#F5C451]/25'
                : 'bg-[#00FF88]/10 border-[#00f5a0]/40 text-[#00FF88] hover:bg-[#00FF88]/18'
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
          className="relative min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg border border-[rgba(85,125,105,0.22)] bg-[#101a16] text-[#EAF7F0] hover:border-[#00f5a0]/50 transition-colors"
        >
          <Bell className="w-4 h-4" />
          {unreadCount > 0 && (
            <span className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-[#00FF88] text-[#050807] font-mono text-[10px] font-bold flex items-center justify-center tabular-nums">
              {unreadCount > 9 ? '9+' : unreadCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Configurações"
          title="Configurações"
          className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg border border-[rgba(85,125,105,0.22)] bg-[#101a16] text-[#EAF7F0] hover:border-[#00f5a0]/50 transition-colors"
        >
          <Settings className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onLogout}
          aria-label="Terminar Sessão"
          title="Terminar Sessão"
          className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg border border-[rgba(85,125,105,0.22)] bg-[#101a16] text-[#82958B] hover:text-[#FF4655] hover:border-[#FF4655]/50 transition-colors"
        >
          <LogOut className="w-4 h-4" />
        </button>

        {notifOpen && (
          <div className="absolute right-0 top-12 w-80 max-w-[90vw] terminal-panel rounded-lg shadow-2xl z-50 overflow-hidden">
            <div className="px-4 py-3 border-b border-[rgba(85,125,105,0.22)] flex items-center justify-between">
              <span className="font-display text-xs font-semibold text-[#EAF7F0]">
                Notificações Recentes
              </span>
              <button
                type="button"
                onClick={() => setNotifOpen(false)}
                aria-label="Fechar notificações"
                className="text-[#82958B] hover:text-[#EAF7F0] p-1"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-[rgba(85,125,105,0.16)]">
              {events.length === 0 ? (
                <p className="px-4 py-6 text-xs text-center text-[#82958B]">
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
                            : 'text-[#82958B]'
                        }`}
                      >
                        {ev.category}
                      </span>
                      <span className="font-mono text-[10px] text-[#82958B] tabular-nums">
                        {new Date(ev.createdAt).toLocaleTimeString('pt-PT')}
                      </span>
                    </div>
                    <p className="text-[#EAF7F0] leading-snug">{ev.message}</p>
                  </div>
                ))
              )}
            </div>
            <div className="px-4 py-2.5 border-t border-[rgba(85,125,105,0.22)] bg-[#050807]/70 text-right">
              <button
                type="button"
                onClick={() => {
                  setNotifOpen(false);
                  onOpenHistory();
                }}
                className="text-xs font-medium text-[#00FF88] hover:underline"
              >
                Ver histórico completo
              </button>
            </div>
          </div>
        )}
      </div>
    </header>
  );
}
