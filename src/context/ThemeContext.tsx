import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { BrokerId } from '../../shared/types.ts';

export interface BrokerThemeConfig {
  id: BrokerId;
  name: string;
  badge: string;
  accent: string;
  accentNeon: string;
  accentHover: string;
  accentSecondary: string;
  accentSoft: string;
  accentSoftStrong: string;
  glowColor: string;
  glowBg: string;
  borderSubtle: string;
  borderMuted: string;
  borderAccent: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  textAccent: string;
  buttonStartBg: string;
  buttonStartText: string;
  buttonStartHover: string;
  buttonStopBg: string;
  buttonStopText: string;
  bgCanvas: string;
  bgPanel: string;
  bgSurface: string;
  bgElevated: string;
  bgOverlay: string;
  badgeBg: string;
  badgeText: string;
}

export const BROKER_THEMES: Record<BrokerId, BrokerThemeConfig> = {
  IQ_OPTION: {
    id: 'IQ_OPTION',
    name: 'IQ Option',
    badge: 'IQ',
    accent: '#FF6B1A',
    accentNeon: '#FF8533',
    accentHover: '#FF7E33',
    accentSecondary: '#D95409',
    accentSoft: 'rgba(255, 107, 26, 0.14)',
    accentSoftStrong: 'rgba(255, 107, 26, 0.24)',
    glowColor: 'rgba(255, 107, 26, 0.34)',
    glowBg: 'radial-gradient(ellipse 72% 40% at 50% 0%, rgba(255, 107, 26, 0.12), transparent 72%)',
    borderSubtle: 'rgba(255, 107, 26, 0.24)',
    borderMuted: 'rgba(155, 114, 88, 0.24)',
    borderAccent: 'rgba(255, 107, 26, 0.50)',
    textPrimary: '#F7F1EB',
    textSecondary: '#BCA595',
    textMuted: '#8F796B',
    textAccent: '#FF9457',
    buttonStartBg: '#FF6B1A',
    buttonStartText: '#FFFFFF',
    buttonStartHover: '#FF7E33',
    buttonStopBg: '#FF4655',
    buttonStopText: '#FFFFFF',
    bgCanvas: '#090604',
    bgPanel: '#130D09',
    bgSurface: '#1B130D',
    bgElevated: '#241911',
    bgOverlay: 'rgba(16, 11, 7, 0.92)',
    badgeBg: 'bg-[#FF6B1A]',
    badgeText: 'text-white',
  },
  EXNOVA: {
    id: 'EXNOVA',
    name: 'Exnova',
    badge: 'EX',
    accent: '#00D26A',
    accentNeon: '#00FF88',
    accentHover: '#19E37E',
    accentSecondary: '#05A857',
    accentSoft: 'rgba(0, 210, 106, 0.13)',
    accentSoftStrong: 'rgba(0, 210, 106, 0.22)',
    glowColor: 'rgba(0, 210, 106, 0.32)',
    glowBg: 'radial-gradient(ellipse 72% 40% at 50% 0%, rgba(0, 210, 106, 0.11), transparent 72%)',
    borderSubtle: 'rgba(0, 210, 106, 0.24)',
    borderMuted: 'rgba(85, 125, 105, 0.24)',
    borderAccent: 'rgba(0, 210, 106, 0.48)',
    textPrimary: '#EAF7F0',
    textSecondary: '#8EA699',
    textMuted: '#6A8174',
    textAccent: '#05DF72',
    buttonStartBg: '#00D26A',
    buttonStartText: '#020805',
    buttonStartHover: '#19E37E',
    buttonStopBg: '#FF4655',
    buttonStopText: '#FFFFFF',
    bgCanvas: '#030906',
    bgPanel: '#07130C',
    bgSurface: '#0B1C12',
    bgElevated: '#102619',
    bgOverlay: 'rgba(5, 14, 9, 0.92)',
    badgeBg: 'bg-[#00D26A]',
    badgeText: 'text-black font-extrabold',
  },
  POLARIUM: {
    id: 'POLARIUM',
    name: 'Polarium',
    badge: 'PL',
    accent: '#0088FF',
    accentNeon: '#38BDF8',
    accentHover: '#2698FF',
    accentSecondary: '#0066CC',
    accentSoft: 'rgba(0, 136, 255, 0.14)',
    accentSoftStrong: 'rgba(0, 136, 255, 0.24)',
    glowColor: 'rgba(0, 136, 255, 0.34)',
    glowBg: 'radial-gradient(ellipse 72% 40% at 50% 0%, rgba(0, 136, 255, 0.12), transparent 72%)',
    borderSubtle: 'rgba(0, 136, 255, 0.25)',
    borderMuted: 'rgba(88, 122, 168, 0.24)',
    borderAccent: 'rgba(56, 189, 248, 0.50)',
    textPrimary: '#EDF4FC',
    textSecondary: '#90A6C4',
    textMuted: '#697F9E',
    textAccent: '#38BDF8',
    buttonStartBg: '#0088FF',
    buttonStartText: '#FFFFFF',
    buttonStartHover: '#2698FF',
    buttonStopBg: '#FF4655',
    buttonStopText: '#FFFFFF',
    bgCanvas: '#030710',
    bgPanel: '#07101F',
    bgSurface: '#0B172C',
    bgElevated: '#10213D',
    bgOverlay: 'rgba(5, 11, 22, 0.92)',
    badgeBg: 'bg-[#0088FF]',
    badgeText: 'text-white',
  },
  QUOTEX: {
    id: 'QUOTEX',
    name: 'Quotex',
    badge: 'QX',
    accent: '#E53935',
    accentNeon: '#FF5C5C',
    accentHover: '#F04438',
    accentSecondary: '#B71C1C',
    accentSoft: 'rgba(229, 57, 53, 0.15)',
    accentSoftStrong: 'rgba(229, 57, 53, 0.26)',
    glowColor: 'rgba(229, 57, 53, 0.34)',
    glowBg: 'radial-gradient(ellipse 72% 40% at 50% 0%, rgba(229, 57, 53, 0.12), transparent 72%)',
    borderSubtle: 'rgba(229, 57, 53, 0.26)',
    borderMuted: 'rgba(150, 92, 98, 0.25)',
    borderAccent: 'rgba(255, 92, 92, 0.50)',
    textPrimary: '#F9EEEE',
    textSecondary: '#BA9498',
    textMuted: '#8D6B6F',
    textAccent: '#FF7070',
    buttonStartBg: '#E53935',
    buttonStartText: '#FFFFFF',
    buttonStartHover: '#F04438',
    buttonStopBg: '#991B1B',
    buttonStopText: '#FFFFFF',
    bgCanvas: '#0A0405',
    bgPanel: '#15090B',
    bgSurface: '#1E0D10',
    bgElevated: '#281116',
    bgOverlay: 'rgba(18, 7, 9, 0.92)',
    badgeBg: 'bg-[#E53935]',
    badgeText: 'text-white',
  },
  BULLEX: {
    id: 'BULLEX',
    name: 'Bullex',
    badge: 'BX',
    accent: '#FFFFFF',
    accentNeon: '#F8FAFC',
    accentHover: '#E2E8F0',
    accentSecondary: '#94A3B8',
    accentSoft: 'rgba(255, 255, 255, 0.11)',
    accentSoftStrong: 'rgba(255, 255, 255, 0.20)',
    glowColor: 'rgba(255, 255, 255, 0.28)',
    glowBg: 'radial-gradient(ellipse 72% 40% at 50% 0%, rgba(255, 255, 255, 0.08), transparent 72%)',
    borderSubtle: 'rgba(255, 255, 255, 0.20)',
    borderMuted: 'rgba(255, 255, 255, 0.14)',
    borderAccent: 'rgba(255, 255, 255, 0.48)',
    textPrimary: '#FFFFFF',
    textSecondary: '#A3A3A3',
    textMuted: '#737373',
    textAccent: '#FFFFFF',
    buttonStartBg: '#FFFFFF',
    buttonStartText: '#050505',
    buttonStartHover: '#E2E8F0',
    buttonStopBg: '#FF4655',
    buttonStopText: '#FFFFFF',
    bgCanvas: '#050505',
    bgPanel: '#0F0F10',
    bgSurface: '#171719',
    bgElevated: '#212124',
    bgOverlay: 'rgba(10, 10, 11, 0.92)',
    badgeBg: 'bg-[#FFFFFF]',
    badgeText: 'text-black font-extrabold',
  },
  POCKET_OPTION: {
    id: 'POCKET_OPTION',
    name: 'Pocket Option',
    badge: 'PO',
    accent: '#0B5CFF',
    accentNeon: '#4D8BFF',
    accentHover: '#2B71FF',
    accentSecondary: '#0842BD',
    accentSoft: 'rgba(11, 92, 255, 0.15)',
    accentSoftStrong: 'rgba(11, 92, 255, 0.25)',
    glowColor: 'rgba(11, 92, 255, 0.34)',
    glowBg: 'radial-gradient(ellipse 72% 40% at 50% 0%, rgba(11, 92, 255, 0.13), transparent 72%)',
    borderSubtle: 'rgba(77, 139, 255, 0.25)',
    borderMuted: 'rgba(85, 110, 175, 0.25)',
    borderAccent: 'rgba(77, 139, 255, 0.52)',
    textPrimary: '#EEF2FC',
    textSecondary: '#8F9EC4',
    textMuted: '#68789F',
    textAccent: '#69A0FF',
    buttonStartBg: '#0B5CFF',
    buttonStartText: '#FFFFFF',
    buttonStartHover: '#2B71FF',
    buttonStopBg: '#FF4655',
    buttonStopText: '#FFFFFF',
    bgCanvas: '#030612',
    bgPanel: '#070E24',
    bgSurface: '#0B1636',
    bgElevated: '#101F4A',
    bgOverlay: 'rgba(5, 10, 26, 0.92)',
    badgeBg: 'bg-[#0B5CFF]',
    badgeText: 'text-white',
  },
  DERIV: {
    id: 'DERIV',
    name: 'Deriv',
    badge: 'DV',
    accent: '#FF444F',
    accentNeon: '#FF6B74',
    accentHover: '#FF5C66',
    accentSecondary: '#C92A35',
    accentSoft: 'rgba(255, 68, 79, 0.14)',
    accentSoftStrong: 'rgba(255, 68, 79, 0.24)',
    glowColor: 'rgba(255, 68, 79, 0.34)',
    glowBg: 'radial-gradient(ellipse 72% 40% at 50% 0%, rgba(255, 68, 79, 0.12), transparent 72%)',
    borderSubtle: 'rgba(255, 107, 116, 0.25)',
    borderMuted: 'rgba(130, 95, 100, 0.25)',
    borderAccent: 'rgba(255, 107, 116, 0.52)',
    textPrimary: '#F7F1F2',
    textSecondary: '#B8A2A6',
    textMuted: '#857074',
    textAccent: '#FF7D85',
    buttonStartBg: '#FF444F',
    buttonStartText: '#FFFFFF',
    buttonStartHover: '#FF5C66',
    buttonStopBg: '#E11D48',
    buttonStopText: '#FFFFFF',
    bgCanvas: '#090607',
    bgPanel: '#120B0D',
    bgSurface: '#1B1114',
    bgElevated: '#26181C',
    bgOverlay: 'rgba(12, 7, 9, 0.92)',
    badgeBg: 'bg-[#FF444F]',
    badgeText: 'text-white',
  },
};

const THEME_STORAGE_KEY = 'guany_selected_broker';

function applyThemeToDocument(theme: BrokerThemeConfig) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-broker-theme', theme.id);

  // Core Accent & Interactive Tokens
  root.style.setProperty('--theme-accent-primary', theme.accent);
  root.style.setProperty('--theme-accent-neon', theme.accentNeon);
  root.style.setProperty('--theme-accent-hover', theme.accentHover);
  root.style.setProperty('--theme-accent-secondary', theme.accentSecondary);
  root.style.setProperty('--theme-accent-soft', theme.accentSoft);
  root.style.setProperty('--theme-accent-soft-strong', theme.accentSoftStrong);
  root.style.setProperty('--theme-accent-glow', theme.glowColor);
  root.style.setProperty('--theme-accent-glow-bg', theme.glowBg);
  root.style.setProperty('--theme-accent-border', theme.borderAccent);
  root.style.setProperty('--theme-accent-border-subtle', theme.borderSubtle);
  root.style.setProperty('--theme-border-muted', theme.borderMuted);
  root.style.setProperty('--theme-accent-text', theme.textAccent);

  // Multiple Broker Futuristic Fintech CSS Variables mapping
  root.style.setProperty('--primary', theme.accent);
  root.style.setProperty('--primary-soft', theme.accentSoft);
  root.style.setProperty('--primary-border', theme.borderAccent);
  root.style.setProperty('--bg-main', theme.bgCanvas);
  root.style.setProperty('--bg-card', theme.bgPanel);
  root.style.setProperty('--bg-card-hover', theme.bgSurface);
  root.style.setProperty('--text-main', theme.textPrimary);
  root.style.setProperty('--text-muted', theme.textSecondary);
  root.style.setProperty('--border', theme.borderSubtle);
  root.style.setProperty('--radius', '18px');
  root.style.setProperty('--shadow', '0 12px 35px rgba(0, 0, 0, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.035)');

  // Text Hierarchy Tokens
  root.style.setProperty('--theme-text-primary', theme.textPrimary);
  root.style.setProperty('--theme-text-secondary', theme.textSecondary);
  root.style.setProperty('--theme-text-muted', theme.textMuted);

  // Button Tokens
  root.style.setProperty('--theme-btn-start', theme.buttonStartBg);
  root.style.setProperty('--theme-btn-start-text', theme.buttonStartText);
  root.style.setProperty('--theme-btn-start-hover', theme.buttonStartHover);
  root.style.setProperty('--theme-btn-stop', theme.buttonStopBg);
  root.style.setProperty('--theme-btn-stop-text', theme.buttonStopText);

  // Surface Hierarchy Tokens
  root.style.setProperty('--theme-bg-canvas', theme.bgCanvas);
  root.style.setProperty('--theme-bg-panel', theme.bgPanel);
  root.style.setProperty('--theme-bg-surface', theme.bgSurface);
  root.style.setProperty('--theme-bg-elevated', theme.bgElevated);
  root.style.setProperty('--theme-bg-overlay', theme.bgOverlay);

  // Legacy CSS variable aliases synced automatically
  root.style.setProperty('--bg-canvas', theme.bgCanvas);
  root.style.setProperty('--bg-panel', theme.bgPanel);
  root.style.setProperty('--bg-surface', theme.bgSurface);
  root.style.setProperty('--text-primary', theme.textPrimary);
  root.style.setProperty('--text-secondary', theme.textSecondary);
  root.style.setProperty('--border-subtle', theme.borderMuted);

  // Preserve semantic WIN (green) and LOSS (red) invariant across all broker themes
  root.style.setProperty('--semantic-win', '#00FF91');
  root.style.setProperty('--semantic-loss', '#FF4655');
  root.style.setProperty('--semantic-warn', '#F5C451');

  // Update mobile browser chrome theme-color dynamically
  const metaThemeColor = document.querySelector('meta[name="theme-color"]');
  if (metaThemeColor) {
    metaThemeColor.setAttribute('content', theme.bgCanvas);
  }
}

interface ThemeContextValue {
  broker: BrokerId;
  theme: BrokerThemeConfig;
  setBrokerTheme: (broker: BrokerId) => void;
  allThemes: Record<BrokerId, BrokerThemeConfig>;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function getInitialBroker(): BrokerId {
  if (typeof window !== 'undefined') {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (
      stored === 'IQ_OPTION' ||
      stored === 'EXNOVA' ||
      stored === 'POLARIUM' ||
      stored === 'QUOTEX' ||
      stored === 'BULLEX' ||
      stored === 'POCKET_OPTION' ||
      stored === 'DERIV'
    ) {
      return stored;
    }
  }
  return 'IQ_OPTION';
}

export function ThemeProvider({
  children,
  activeBroker,
}: {
  children: ReactNode;
  activeBroker?: BrokerId;
}) {
  const [broker, setBrokerState] = useState<BrokerId>(() => {
    return activeBroker || getInitialBroker();
  });

  const setBrokerTheme = useCallback((nextBroker: BrokerId) => {
    setBrokerState(nextBroker);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, nextBroker);
      } catch {
        // ignore localStorage quota errors
      }
    }
    const themeConfig = BROKER_THEMES[nextBroker] || BROKER_THEMES.IQ_OPTION;
    applyThemeToDocument(themeConfig);
  }, []);

  useEffect(() => {
    if (activeBroker && BROKER_THEMES[activeBroker]) {
      setBrokerTheme(activeBroker);
    }
  }, [activeBroker, setBrokerTheme]);

  useEffect(() => {
    const currentTheme = BROKER_THEMES[broker] || BROKER_THEMES.IQ_OPTION;
    applyThemeToDocument(currentTheme);
  }, [broker]);

  const value = useMemo<ThemeContextValue>(() => {
    return {
      broker,
      theme: BROKER_THEMES[broker] || BROKER_THEMES.IQ_OPTION,
      setBrokerTheme,
      allThemes: BROKER_THEMES,
    };
  }, [broker, setBrokerTheme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useBrokerTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    const fallback = BROKER_THEMES.IQ_OPTION;
    return {
      broker: 'IQ_OPTION',
      theme: fallback,
      setBrokerTheme: () => {},
      allThemes: BROKER_THEMES,
    };
  }
  return ctx;
}
