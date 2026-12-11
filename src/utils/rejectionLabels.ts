import type { RejectionCategory } from '../../shared/types.ts';

export const REJECTION_CATEGORY_LABELS: Record<RejectionCategory, string> = {
  ASSET_UNAVAILABLE: 'Ativo indisponível',
  ASSET_CLOSED: 'Ativo fechado',
  ASSET_SUSPENDED: 'Ativo suspenso',
  UNSUPPORTED_EXPIRATION: 'Expiração não suportada',
  ENTRY_WINDOW_EXPIRED: 'Janela de entrada expirada',
  DEADTIME_ACTIVE: 'Deadtime ativo',
  ENGINE_ALREADY_RUNNING: 'Motor já em execução',
  INVALID_AMOUNT: 'Valor inválido',
  INSUFFICIENT_BALANCE: 'Saldo insuficiente',
  SESSION_DISCONNECTED: 'Sessão desconectada',
  COMMUNICATION_ERROR: 'Erro de comunicação',
  BROKER_REJECTED: 'Ordem recusada pela corretora',
};

export function getRejectionCategoryLabel(category?: RejectionCategory | null): string | null {
  if (!category) return null;
  return REJECTION_CATEGORY_LABELS[category] ?? 'Ordem recusada pela corretora';
}

export function getRejectionCategoryTone(category?: RejectionCategory | null): string {
  switch (category) {
    case 'SESSION_DISCONNECTED':
    case 'COMMUNICATION_ERROR':
    case 'DEADTIME_ACTIVE':
    case 'ENGINE_ALREADY_RUNNING':
      return 'bg-[#F5C451]/12 text-[#F5C451] border-[#F5C451]/40';
    case 'INSUFFICIENT_BALANCE':
    case 'INVALID_AMOUNT':
    case 'UNSUPPORTED_EXPIRATION':
    case 'ENTRY_WINDOW_EXPIRED':
      return 'bg-[#FF8A4C]/12 text-[#FFB084] border-[#FF8A4C]/40';
    case 'ASSET_CLOSED':
    case 'ASSET_SUSPENDED':
    case 'ASSET_UNAVAILABLE':
    case 'BROKER_REJECTED':
    default:
      return 'bg-[#FF4655]/12 text-[#FF8A94] border-[#FF4655]/40';
  }
}
