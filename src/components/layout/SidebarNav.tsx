import {
  Activity,
  BarChart3,
  BookOpen,
  CandlestickChart as CandlestickIcon,
  Cpu,
  Gauge,
  History,
  LayoutDashboard,
  LogOut,
  Radio,
  Settings,
  Shield,
  X,
} from 'lucide-react';
import type { BrokerId, ConnectionStatus } from '../../../shared/types.ts';
import { TERMINAL_NAV_ITEMS, type TerminalSectionId } from '../../types/navigation.ts';
import { GuanyBrandLogo } from '../DigitalBullVisual.tsx';
import { StatusIndicator } from '../ui/TerminalPrimitives.tsx';

const SECTION_ICONS: Record<TerminalSectionId, typeof LayoutDashboard> = {
  painel: LayoutDashboard,
  mercado: CandlestickIcon,
  analise: Activity,
  padroes: Cpu,
  sinais: Radio,
  operacoes: BarChart3,
  historico: History,
  aprendizagem: BookOpen,
  risco: Shield,
  diagnostico: Gauge,
  configuracoes: Settings,
};

interface SidebarNavProps {
  activeSection: TerminalSectionId;
  onSelectSection: (section: TerminalSectionId) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  broker: BrokerId;
  userEmail: string;
  connectionStatus: ConnectionStatus;
  onLogout: () => void;
}

export function SidebarNav({
  activeSection,
  onSelectSection,
  mobileOpen,
  onCloseMobile,
  broker,
  userEmail,
  connectionStatus,
  onLogout,
}: SidebarNavProps) {
  const brokerLabel = broker === 'QUOTEX' ? 'Quotex' : 'IQ Option';

  const navContent = (
    <div className="flex flex-col h-full bg-[#0a100e]/95 backdrop-blur-md border-r border-[rgba(85,125,105,0.22)]">
      {/* Brand header */}
      <div className="h-16 px-5 border-b border-[rgba(85,125,105,0.22)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <GuanyBrandLogo className="w-7 h-7 shrink-0" />
          <span className="font-display text-sm font-extrabold italic tracking-wide text-[#EAF7F0] whitespace-nowrap truncate">
            GUANY IQ BOT
          </span>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Fechar menu"
          className="lg:hidden min-w-[44px] min-h-[44px] flex items-center justify-center text-[#82958B] hover:text-[#EAF7F0]"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Navigation items */}
      <nav aria-label="Menu principal" className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        {TERMINAL_NAV_ITEMS.map((item) => {
          const Icon = SECTION_ICONS[item.id];
          const isActive = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectSection(item.id);
                onCloseMobile();
              }}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full min-h-[42px] px-3 py-2 rounded-lg flex items-center gap-3 text-left text-[13px] font-medium transition-colors duration-150 ${
                isActive
                  ? 'bg-[#101a16] text-[#00FF88] border border-[rgba(0,245,160,0.32)] shadow-[0_0_20px_-10px_rgba(0,245,160,0.35)]'
                  : 'text-[#82958B] hover:text-[#EAF7F0] hover:bg-[#101a16]/70 border border-transparent'
              }`}
            >
              <Icon
                className={`w-4 h-4 shrink-0 ${isActive ? 'text-[#00FF88]' : 'text-[#82958B]'}`}
              />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Account footer */}
      <div className="p-4 border-t border-[rgba(85,125,105,0.22)] space-y-3 shrink-0 bg-[#050807]/60">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-mono font-semibold text-[#EAF7F0]">{brokerLabel}</span>
            <StatusIndicator
              label={
                connectionStatus === 'CONNECTED'
                  ? 'Ligado'
                  : connectionStatus === 'RECONNECTING'
                  ? 'A reconectar'
                  : connectionStatus === 'CONNECTING'
                  ? 'A ligar'
                  : 'Desligado'
              }
              tone={
                connectionStatus === 'CONNECTED'
                  ? 'green'
                  : connectionStatus === 'ERROR'
                  ? 'red'
                  : connectionStatus === 'RECONNECTING' || connectionStatus === 'CONNECTING'
                  ? 'yellow'
                  : 'muted'
              }
              live={connectionStatus === 'CONNECTED'}
            />
          </div>
          <p className="text-[11px] text-[#82958B] truncate" title={userEmail}>
            {userEmail}
          </p>
        </div>

        <button
          type="button"
          onClick={onLogout}
          className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-[rgba(85,125,105,0.22)] hover:border-[#FF4655]/50 bg-[#101a16] text-xs font-medium text-[#EAF7F0] hover:text-[#FF4655] flex items-center justify-center gap-2 transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Terminar Sessão</span>
        </button>

        <div className="flex items-center justify-between text-[11px] font-mono text-[#7B9487] pt-0.5">
          <span>GUANY IQ BOT</span>
          <span>v2.0.0</span>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen">
        {navContent}
      </aside>

      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-black/75 backdrop-blur-xs"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-72 max-w-[85vw] h-full shadow-2xl">
            {navContent}
          </aside>
        </div>
      )}
    </>
  );
}
