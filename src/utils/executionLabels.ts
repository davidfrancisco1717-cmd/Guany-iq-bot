import type {
  BalanceSyncInfo,
  ConnectionStatus,
  SyncStatus,
  TradeExecutionState,
  TradeRecord,
  TradeStatus,
} from '../../shared/types.ts';

export function getExecutionStateLabel(
  state?: TradeExecutionState | null,
  status?: TradeStatus,
): string {
  if (state) {
    switch (state) {
      case 'ANALISANDO':
        return 'ANALISANDO';
      case 'AGUARDANDO_ENVIO':
        return 'A ENVIAR';
      case 'ORDEM_ENVIADA':
        return 'A ENVIAR';
      case 'AGUARDANDO_CONFIRMACAO':
        return 'A SINCRONIZAR';
      case 'ACEITE_PELA_CORRETORA':
        return 'ABERTA';
      case 'OPERACAO_EM_ANDAMENTO':
        return 'EM ANDAMENTO';
      case 'RESULTADO_PENDENTE':
        return 'A SINCRONIZAR';
      case 'FINALIZADA':
        return 'FECHADA';
      case 'REJEITADA':
        return 'REJEITADA';
      case 'ESTADO_DESCONHECIDO':
        return 'A SINCRONIZAR';
    }
  }

  switch (status) {
    case 'PENDING':
      return 'A ENVIAR';
    case 'OPEN':
      return 'EM ANDAMENTO';
    case 'WIN':
    case 'LOSS':
    case 'EQUAL':
      return 'FECHADA';
    case 'REJECTED':
      return 'REJEITADA';
    case 'UNKNOWN':
      return 'A SINCRONIZAR';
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
        label: 'A SINCRONIZAR',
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

export function getSyncHealthDisplay(
  syncStatus: SyncStatus | undefined,
  connectionStatus: ConnectionStatus,
  wsConnected: boolean,
): {
  label: string;
  tone: 'ok' | 'syncing' | 'warn' | 'error';
  balanceSyncing: boolean;
  balanceLabel: string | null;
} {
  const balanceSync: BalanceSyncInfo | undefined = syncStatus?.balanceSync;
  const balanceSyncing = Boolean(balanceSync && balanceSync.state !== 'SYNCHRONIZED');
  const balanceLabel = balanceSyncing ? 'A SINCRONIZAR SALDO' : null;

  if (!wsConnected && connectionStatus === 'CONNECTED') {
    return {
      label: 'A SINCRONIZAR',
      tone: 'syncing',
      balanceSyncing,
      balanceLabel,
    };
  }

  if (connectionStatus === 'RECONNECTING') {
    return {
      label: 'RECONETANDO',
      tone: 'warn',
      balanceSyncing,
      balanceLabel,
    };
  }

  if (connectionStatus === 'DISCONNECTED') {
    return {
      label: 'DESCONETADO',
      tone: 'error',
      balanceSyncing,
      balanceLabel,
    };
  }

  if (connectionStatus === 'ERROR' || syncStatus?.healthState === 'ERROR') {
    return {
      label: 'ERRO DE SINCRONIZAÇÃO',
      tone: 'error',
      balanceSyncing,
      balanceLabel,
    };
  }

  if (connectionStatus === 'CONNECTING' || syncStatus?.healthState === 'CONNECTED') {
    return {
      label: 'CONECTADO',
      tone: 'syncing',
      balanceSyncing,
      balanceLabel,
    };
  }

  if (
    syncStatus?.state === 'SYNCING' ||
    syncStatus?.healthState === 'SYNCING' ||
    syncStatus?.reconnectSyncPending ||
    balanceSyncing
  ) {
    return {
      label: 'A SINCRONIZAR',
      tone: 'syncing',
      balanceSyncing,
      balanceLabel,
    };
  }

  if (syncStatus?.state === 'DIVERGENCE_ALERT') {
    return {
      label: 'ERRO DE SINCRONIZAÇÃO',
      tone: 'warn',
      balanceSyncing,
      balanceLabel,
    };
  }

  if (syncStatus?.state === 'SYNCHRONIZED' || syncStatus?.healthState === 'SYNCHRONIZED') {
    if (
      connectionStatus === 'CONNECTED' &&
      (!syncStatus.assetsReady || syncStatus.pendingResultCount > 0)
    ) {
      return {
        label: 'A SINCRONIZAR',
        tone: 'syncing',
        balanceSyncing,
        balanceLabel,
      };
    }
    return {
      label: 'SINCRONIZADO',
      tone: 'ok',
      balanceSyncing,
      balanceLabel,
    };
  }

  if (syncStatus?.entrySyncReady === false && connectionStatus === 'CONNECTED') {
    return {
      label: 'A SINCRONIZAR',
      tone: 'syncing',
      balanceSyncing,
      balanceLabel,
    };
  }

  return {
    label: connectionStatus === 'CONNECTED' ? 'CONECTADO' : 'DESCONETADO',
    tone: connectionStatus === 'CONNECTED' ? 'ok' : 'error',
    balanceSyncing,
    balanceLabel,
  };
}
