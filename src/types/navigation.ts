export type TerminalSectionId =
  | 'painel'
  | 'mercado'
  | 'analise'
  | 'padroes'
  | 'sinais'
  | 'operacoes'
  | 'historico'
  | 'aprendizagem'
  | 'risco'
  | 'diagnostico'
  | 'configuracoes';

export interface TerminalVisualPrefs {
  compactTables: boolean;
  showAuxIndicatorsOnChart: boolean;
  showFirstRecordOnChart: boolean;
  showDoubleTripleOnChart: boolean;
  showDefensesAndLotsOnChart: boolean;
  showSmcZonesOnChart: boolean;
}

export const DEFAULT_VISUAL_PREFS: TerminalVisualPrefs = {
  compactTables: false,
  showAuxIndicatorsOnChart: true,
  showFirstRecordOnChart: true,
  showDoubleTripleOnChart: true,
  showDefensesAndLotsOnChart: true,
  showSmcZonesOnChart: true,
};

const VISUAL_PREFS_STORAGE_KEY = 'guany_terminal_visual_prefs_v1';

export function loadVisualPrefs(): TerminalVisualPrefs {
  try {
    const raw = window.localStorage.getItem(VISUAL_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_VISUAL_PREFS;
    const parsed = JSON.parse(raw) as Partial<TerminalVisualPrefs>;
    return {
      ...DEFAULT_VISUAL_PREFS,
      compactTables: Boolean(parsed.compactTables ?? DEFAULT_VISUAL_PREFS.compactTables),
      showAuxIndicatorsOnChart: Boolean(
        parsed.showAuxIndicatorsOnChart ?? DEFAULT_VISUAL_PREFS.showAuxIndicatorsOnChart,
      ),
      showFirstRecordOnChart: Boolean(
        parsed.showFirstRecordOnChart ?? DEFAULT_VISUAL_PREFS.showFirstRecordOnChart,
      ),
      showDoubleTripleOnChart: Boolean(
        parsed.showDoubleTripleOnChart ?? DEFAULT_VISUAL_PREFS.showDoubleTripleOnChart,
      ),
      showDefensesAndLotsOnChart: Boolean(
        parsed.showDefensesAndLotsOnChart ?? DEFAULT_VISUAL_PREFS.showDefensesAndLotsOnChart,
      ),
      showSmcZonesOnChart: Boolean(
        parsed.showSmcZonesOnChart ?? DEFAULT_VISUAL_PREFS.showSmcZonesOnChart,
      ),
    };
  } catch {
    return DEFAULT_VISUAL_PREFS;
  }
}

export function saveVisualPrefs(prefs: TerminalVisualPrefs): void {
  try {
    window.localStorage.setItem(VISUAL_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

export const TERMINAL_NAV_ITEMS: Array<{
  id: TerminalSectionId;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  {
    id: 'painel',
    label: 'Painel principal',
    shortLabel: 'Painel',
    description: 'Visão geral, gráfico em tempo real, decisão e controlo do robô',
  },
  {
    id: 'mercado',
    label: 'Mercado',
    shortLabel: 'Mercado',
    description: 'Ativos financeiros, estado de abertura, payout e scanner técnico',
  },
  {
    id: 'analise',
    label: 'Análise inteligente',
    shortLabel: 'Análise',
    description: 'Fluxo passo a passo da leitura do mercado até à decisão final',
  },
  {
    id: 'padroes',
    label: 'Padrões da Lógica do Preço',
    shortLabel: 'Padrões',
    description: 'GUANY INTELLIGENCE ENGINE, Primeiro Registo, Dupla Posição e Comando',
  },
  {
    id: 'sinais',
    label: 'Sinais',
    shortLabel: 'Sinais',
    description: 'Sinais gerados com padrões, confluências, justificação e estado real',
  },
  {
    id: 'operacoes',
    label: 'Operações',
    shortLabel: 'Ordens',
    description: 'Operações em andamento e concluídas diretamente na corretora',
  },
  {
    id: 'historico',
    label: 'Histórico',
    shortLabel: 'Histórico',
    description: 'Estatísticas reais por ativo, período, padrão, direção e dia',
  },
  {
    id: 'aprendizagem',
    label: 'Aprendizagem',
    shortLabel: 'Base',
    description: 'Base de Conhecimento da Lógica do Preço e estatísticas empíricas',
  },
  {
    id: 'risco',
    label: 'Gestão de risco',
    shortLabel: 'Risco',
    description: 'Limites diários, exposição, pausas e controlo da execução automática',
  },
  {
    id: 'diagnostico',
    label: 'Diagnóstico do Robô',
    shortLabel: 'Diagnóstico',
    description: 'Telemetria em tempo real, mercados abertos, ciclo de execução, memória e backtest',
  },
  {
    id: 'configuracoes',
    label: 'Configurações',
    shortLabel: 'Config.',
    description: 'Ligação à corretora, conta DEMO/REAL, ativos e preferências',
  },
];
