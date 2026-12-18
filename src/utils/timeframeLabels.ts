export const CONFIGURABLE_TIMEFRAMES = [
  { seconds: 60, label: 'M1', description: 'M1 (1 minuto)' },
  { seconds: 300, label: 'M5', description: 'M5 (5 minutos)' },
  { seconds: 900, label: 'M15', description: 'M15 (15 minutos)' },
  { seconds: 1800, label: 'M30', description: 'M30 (30 minutos)' },
  { seconds: 3600, label: 'H1', description: 'H1 (1 hora)' },
  { seconds: 14400, label: 'H4', description: 'H4 (4 horas)' },
] as const;

export const FIXED_EXPIRATIONS = [
  { minutes: 1, label: '1 minuto', shortLabel: '1 min' },
  { minutes: 5, label: '5 minutos', shortLabel: '5 min' },
  { minutes: 15, label: '15 minutos', shortLabel: '15 min' },
  { minutes: 30, label: '30 minutos', shortLabel: '30 min' },
  { minutes: 60, label: '1 hora', shortLabel: '1 hora' },
] as const;

export const FOREX_TIMEFRAMES = [
  { seconds: 60, label: 'M1', description: 'M1 (1 minuto)' },
  { seconds: 300, label: 'M5', description: 'M5 (5 minutos)' },
  { seconds: 900, label: 'M15', description: 'M15 (15 minutos)' },
  { seconds: 3600, label: 'H1', description: 'H1 (1 hora)' },
] as const;

export function formatTimeframeLabel(timeframeSeconds: number): string {
  if (timeframeSeconds >= 3600 && timeframeSeconds % 3600 === 0) {
    return `H${timeframeSeconds / 3600}`;
  }
  return `M${Math.max(1, Math.round(timeframeSeconds / 60))}`;
}

export function formatExpirationLabel(minutes: number): string {
  if (minutes === 60) return '1 hora';
  if (minutes === 1) return '1 minuto';
  return `${minutes} minutos`;
}

export function durationToTimeframeSeconds(minutes: number): number {
  switch (minutes) {
    case 5:
      return 300;
    case 15:
      return 900;
    case 30:
      return 1800;
    case 60:
      return 3600;
    default:
      return 60;
  }
}
