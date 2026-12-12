import type { TradeExecutionState, TradeRecord, TradeStatus } from '../../shared/types.ts';

export function getExecutionStateLabel(
  state?: TradeExecutionState | null,
  status?: TradeStatus,
): string {
  if (state) {
    switch (state) {
      case 'ANALISANDO':
        return 'ANALISANDO';
      case 'ORDEM_ENVIADA':
        return 'ORDEM ENVIADA';
      case 'AGUARDANDO_CONFIRMACAO':
        return 'AGUARDANDO CONFIRMAÇÃO';
      case 'ACEITE_PELA_CORRETORA':
        return 'ACEITE PELA CORRETORA';
      case 'OPERACAO_EM_ANDAMENTO':
        return 'EM ANDAMENTO';
      case 'RESULTADO_PENDENTE':
        return 'RESULTADO PENDENTE';
      case 'FINALIZADA':
        return 'FINALIZADA';
      case 'REJEITADA':
        return 'REJEITADA';
      case 'ESTADO_DESCONHECIDO':
        return 'ESTADO DESCONHECIDO — A CONFIRMAR';
    }
  }

  switch (status) {
    case 'PENDING':
      return 'AGUARDANDO CONFIRMAÇÃO';
    case 'OPEN':
      return 'EM ANDAMENTO';
    case 'WIN':
    case 'LOSS':
    case 'EQUAL':
      return 'FINALIZADA';
    case 'REJECTED':
      return 'REJEITADA';
    case 'UNKNOWN':
      return 'ESTADO DESCONHECIDO — A CONFIRMAR';
    default:
      return 'ANALISANDO';
  }
}

export function getTradeOutcomeDisplay(trade: TradeRecord): {
  label: string;
  toneClass: string;
  lifecycleLabel: string;
} {
  const lifecycleLabel = getExecutionStateLabel(trade.executionState, trade.status);

  switch (trade.status) {
    case 'WIN':
      return {
        label: 'VITÓRIA',
        toneClass: 'text-[#00FF91]',
        lifecycleLabel,
      };
    case 'LOSS':
      return {
        label: 'DERROTA',
        toneClass: 'text-[#FF4655]',
        lifecycleLabel,
      };
    case 'EQUAL':
      return {
        label: 'EMPATE',
        toneClass: 'text-[#9BB3A6]',
        lifecycleLabel,
      };
    case 'REJECTED':
      return {
        label: 'REJEITADA',
        toneClass: 'text-[#F5C451]',
        lifecycleLabel,
      };
    case 'UNKNOWN':
      return {
        label: 'ESTADO DESCONHECIDO — A CONFIRMAR',
        toneClass: 'text-[#F5C451]',
        lifecycleLabel,
      };
    case 'PENDING':
      return {
        label: lifecycleLabel,
        toneClass: 'text-[#F5C451]',
        lifecycleLabel,
      };
    case 'OPEN':
      return {
        label: lifecycleLabel,
        toneClass:
          trade.executionState === 'RESULTADO_PENDENTE'
            ? 'text-[#F5C451]'
            : 'text-[#00FF91]',
        lifecycleLabel,
      };
  }
}

export function isActiveOrUnconfirmedTrade(trade: TradeRecord): boolean {
  return (
    trade.status === 'OPEN' ||
    trade.status === 'PENDING' ||
    trade.status === 'UNKNOWN' ||
    trade.executionState === 'RESULTADO_PENDENTE'
  );
}
