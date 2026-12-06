import { useState } from 'react';
import { Bell, Menu, Settings, X } from 'lucide-react';
import type {
  AccountMode,
  BotStatus,
  BrokerId,
  ConnectionStatus,
  EventLogItem,
} from '../../../shared/types.ts';
import type { TerminalSectionId } from '../../types/navigation.ts';
import { StatusIndicator } from '../ui/TerminalPrimitives.tsx';

interface TopHeaderProps {
  sectionTitle: string;
  broker: BrokerId;
  connectionStatus: ConnectionStatus;
  botStatus: BotStatus;
  accountMode: AccountMode;
  events: EventLogItem[];
  onOpenMobileMenu: () => void;
  onOpenSettings: () => void;
  onOpenAccountSwitch: () => void;
  onOpenAllEvents: () => void;
}

export function TopHeader({
  sectionTitle,
  broker,
  connectionStatus,
  botStatus,
  accountMode,
  events,
  onOpenMobileMenu,
  onOpenSettings,
  onOpenAccountSwitch,
  onOpenAllEvents,
}: TopHeaderProps) {
  const [notifOpen, setNotifOpen] = useState(false);
  const [lastSeenAt, setLastSeenAt] = useState<number>(() => Date.now());

  const brokerLabel = broker === 'QUOTEX' ? 'Quotex' : 'IQ Option';

  const connTone =
    connectionStatus === 'CONNECTED'
      ? 'green'
      : connectionStatus === 'ERROR'
      ? 'red'
      : connectionStatus === 'RECONNECTING' || connectionStatus === 'CONNECTING'
      ? 'yellow'
      : 'muted';

  const connText =
    connectionStatus === 'CONNECTED'
      ? `Ligado à ${brokerLabel}`
      : connectionStatus === 'CONNECTING'
      ? 'A ligar...'
      : connectionStatus === 'RECONNECTING'
      ? 'A reconectar...'
      : connectionStatus === 'ERROR'
      ? 'Erro de ligação'
      : 'Desligado';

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
      ? 'Motor ativo'
      : botStatus === 'PAUSED'
      ? 'Motor pausado'
      : botStatus === 'EMERGENCY_STOP'
      ? 'Emergência'
      : 'Motor parado';

  const unreadCount = events.filter((e) => e.createdAt > lastSeenAt).length;

  return (
    <header className="sticky top-0 z-30 h-14 lg:h-16 bg-[#101512]/95 backdrop-blur border-b border-[#25332B] px-3 sm:px-6 flex items-center justify-between gap-3">
      {/* Left: Mobile Drawer Button + Brand / Current View */}
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Abrir menu de navegação"
          className="lg:hidden min-w-[44px] min-h-[44px] -ml-1.5 flex items-center justify-center rounded-lg text-[#F2F7F4] hover:bg-[#161E19] transition-colors"
        >
          <Menu className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 min-w-0">
          <span className="lg:hidden font-display text-sm font-bold tracking-tight text-[#F2F7F4] whitespace-nowrap">
            GUANY IQ BOT
          </span>
          <span className="hidden lg:inline font-display text-sm font-semibold text-[#F2F7F4] truncate">
            {sectionTitle}
          </span>
        </div>
      </div>

      {/* Center telemetry status (desktop & tablet) */}
      <div className="hidden md:flex items-center gap-5 text-xs">
        <StatusIndicator
          label={connText}
          tone={connTone}
          live={connectionStatus === 'CONNECTED'}
        />
        <span className="text-[#25332B]" aria-hidden="true">
          |
        </span>
        <StatusIndicator
          label={botLabel}
          tone={botTone}
          live={botStatus === 'RUNNING'}
        />
      </div>

      {/* Right actions: DEMO/REAL, Notifications, Settings */}
      <div className="flex items-center gap-2 shrink-0 relative">
        <button
          type="button"
          onClick={onOpenAccountSwitch}
          className={`min-h-[36px] px-3 py-1.5 rounded-lg border font-mono text-xs font-semibold transition-colors whitespace-nowrap ${
            accountMode === 'REAL'
              ? 'bg-[#FF4D5A]/15 border-[#FF4D5A]/50 text-[#FF4D5A] hover:bg-[#FF4D5A]/20'
              : 'bg-[#00D68F]/12 border-[#00D68F]/40 text-[#00D68F] hover:bg-[#00D68F]/20'
          }`}
        >
          {accountMode === 'REAL' ? 'REAL' : 'DEMO'}
        </button>

        <button
          type="button"
          onClick={() => {
            setNotifOpen((prev) => !prev);
            setLastSeenAt(Date.now());
          }}
          aria-label="Notificações do terminal"
          aria-expanded={notifOpen}
          className="relative min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg border border-[#25332B] bg-[#161E19] text-[#F2F7F4] hover:border-[#00D68F]/50 transition-colors"
        >
          <Bell className="w-4 h-4" />
          {unreadCount > 0 && (
            <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#00D68F] text-[#080B0A] font-mono text-[10px] font-bold flex items-center justify-center tabular-nums">
              {unreadCount > 9 ? '9+' : unreadCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Configurações"
          className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg border border-[#25332B] bg-[#161E19] text-[#F2F7F4] hover:border-[#00D68F]/50 transition-colors"
        >
          <Settings className="w-4 h-4" />
        </button>

        {notifOpen && (
          <div className="absolute right-0 top-12 w-80 max-w-[90vw] bg-[#101512] border border-[#25332B] rounded-lg shadow-2xl z-50 overflow-hidden">
            <div className="px-4 py-3 border-b border-[#25332B] flex items-center justify-between">
              <span className="font-display text-xs font-semibold text-[#F2F7F4]">
                Notificações Recentes
              </span>
              <button
                type="button"
                onClick={() => setNotifOpen(false)}
                aria-label="Fechar notificações"
                className="text-[#8C9B92] hover:text-[#F2F7F4] p-1"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-[#25332B]/70">
              {events.length === 0 ? (
                <p className="px-4 py-6 text-xs text-center text-[#8C9B92]">
                  Sem eventos registados nesta sessão.
                </p>
              ) : (
                events.slice(0, 10).map((ev) => (
                  <div key={ev.id} className="px-4 py-2.5 text-xs space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-mono text-[10px] font-semibold uppercase ${
                          ev.level === 'error'
                            ? 'text-[#FF4D5A]'
                            : ev.level === 'warn'
                            ? 'text-[#F5C451]'
                            : ev.level === 'success'
                            ? 'text-[#00D68F]'
                            : 'text-[#8C9B92]'
                        }`}
                      >
                        {ev.category}
                      </span>
                      <span className="font-mono text-[10px] text-[#8C9B92] tabular-nums">
                        {new Date(ev.createdAt).toLocaleTimeString('pt-PT')}
                      </span>
                    </div>
                    <p className="text-[#F2F7F4] leading-snug">{ev.message}</p>
                  </div>
                ))
              )}
            </div>
            <div className="px-4 py-2.5 border-t border-[#25332B] bg-[#080B0A]/60 text-right">
              <button
                type="button"
                onClick={() => {
                  setNotifOpen(false);
                  onOpenAllEvents();
                }}
                className="text-xs font-medium text-[#00D68F] hover:underline"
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

export type { TerminalSectionId };
