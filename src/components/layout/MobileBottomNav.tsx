import {
  BarChart3,
  CandlestickChart,
  LayoutDashboard,
  Menu,
  Radio,
} from 'lucide-react';
import type { TerminalSectionId } from '../../types/navigation.ts';

interface MobileBottomNavProps {
  activeSection: TerminalSectionId;
  onSelectSection: (section: TerminalSectionId) => void;
  onOpenFullMenu: () => void;
}

export function MobileBottomNav({
  activeSection,
  onSelectSection,
  onOpenFullMenu,
}: MobileBottomNavProps) {
  const items: Array<{
    id: TerminalSectionId;
    label: string;
    Icon: typeof LayoutDashboard;
  }> = [
    { id: 'painel', label: 'Painel', Icon: LayoutDashboard },
    { id: 'mercado', label: 'Mercado', Icon: CandlestickChart },
    { id: 'sinais', label: 'Sinais', Icon: Radio },
    { id: 'operacoes', label: 'Ordens', Icon: BarChart3 },
  ];

  return (
    <nav
      aria-label="Navegação rápida móvel"
      className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[#101512]/95 backdrop-blur border-t border-[#25332B] grid grid-cols-5 h-14"
    >
      {items.map(({ id, label, Icon }) => {
        const isActive = activeSection === id;
        return (
          <button
            key={id}
            type="button"
            onClick={() => onSelectSection(id)}
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors ${
              isActive ? 'text-[#00D68F]' : 'text-[#8C9B92] hover:text-[#F2F7F4]'
            }`}
          >
            <Icon className="w-4 h-4" />
            <span>{label}</span>
          </button>
        );
      })}
      <button
        type="button"
        onClick={onOpenFullMenu}
        className="min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium text-[#8C9B92] hover:text-[#F2F7F4] transition-colors"
      >
        <Menu className="w-4 h-4" />
        <span>Menu</span>
      </button>
    </nav>
  );
}
