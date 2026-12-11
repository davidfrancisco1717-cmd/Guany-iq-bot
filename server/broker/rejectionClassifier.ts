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

export function isUnavailableRejectionCategory(category?: RejectionCategory | null): boolean {
  return (
    category === 'ASSET_UNAVAILABLE' ||
    category === 'ASSET_CLOSED' ||
    category === 'ASSET_SUSPENDED'
  );
}

export function formatRejectionCategory(category?: RejectionCategory | null): string {
  if (!category) return REJECTION_CATEGORY_LABELS.BROKER_REJECTED;
  return REJECTION_CATEGORY_LABELS[category] ?? REJECTION_CATEGORY_LABELS.BROKER_REJECTED;
}

export function serializeRawBrokerResponse(payload: unknown): string {
  if (payload === undefined || payload === null) return '';
  if (typeof payload === 'string') {
    return payload.trim().slice(0, 1400);
  }
  try {
    const json = JSON.stringify(payload);
    return json.length > 1400 ? `${json.slice(0, 1397)}...` : json;
  } catch {
    return String(payload).slice(0, 1400);
  }
}

export function classifyRejectionReason(
  rawText: string,
  statusCode?: number | null,
): RejectionCategory {
  const lower = String(rawText || '').toLowerCase();

  if (
    lower.includes('motor já em execução') ||
    lower.includes('motor ja em execucao') ||
    lower.includes('already running') ||
    lower.includes('instância ativa do motor')
  ) {
    return 'ENGINE_ALREADY_RUNNING';
  }

  if (
    statusCode === 401 ||
    statusCode === 403 ||
    lower.includes('not connected') ||
    lower.includes('disconnected') ||
    lower.includes('unauthenticated') ||
    lower.includes('unauthorized') ||
    lower.includes('not authorized') ||
    lower.includes('session expired') ||
    lower.includes('invalid ssid') ||
    lower.includes('sessão desconectada') ||
    lower.includes('sessao desconectada') ||
    lower.includes('desconectad') ||
    lower.includes('não está ligada') ||
    lower.includes('nao esta ligada') ||
    lower.includes('não autenticad') ||
    lower.includes('nao autenticad')
  ) {
    return 'SESSION_DISCONNECTED';
  }

  if (
    lower.includes('insufficient') ||
    lower.includes('not enough') ||
    lower.includes('low balance') ||
    lower.includes('saldo insuficiente') ||
    lower.includes('no funds') ||
    lower.includes('insufficient funds') ||
    lower.includes('exceeds balance') ||
    lower.includes('balance is too low')
  ) {
    return 'INSUFFICIENT_BALANCE';
  }

  if (
    lower.includes('minimal') ||
    lower.includes('maximal') ||
    lower.includes('min_bet') ||
    lower.includes('max_bet') ||
    lower.includes('min bet') ||
    lower.includes('max bet') ||
    lower.includes('min amount') ||
    lower.includes('max amount') ||
    lower.includes('invalid amount') ||
    lower.includes('valor mínimo') ||
    lower.includes('valor minimo') ||
    lower.includes('valor máximo') ||
    lower.includes('valor maximo') ||
    lower.includes('valor inválido') ||
    lower.includes('valor invalido') ||
    lower.includes('bet limit') ||
    lower.includes('too small') ||
    lower.includes('too large') ||
    (lower.includes('amount') && (lower.includes('min') || lower.includes('max') || lower.includes('invalid')))
  ) {
    return 'INVALID_AMOUNT';
  }

  if (
    lower.includes('deadtime ativo') ||
    lower.includes('proteção contra entradas repetidas') ||
    lower.includes('protecao contra entradas repetidas') ||
    lower.includes('proteção anti-entradas') ||
    lower.includes('cooldown')
  ) {
    return 'DEADTIME_ACTIVE';
  }

  if (
    lower.includes('janela de entrada expirada') ||
    lower.includes('entry window expired') ||
    lower.includes('bet_close') ||
    lower.includes('tempo restante insuficiente') ||
    lower.includes('deadtime')
  ) {
    return 'ENTRY_WINDOW_EXPIRED';
  }

  if (
    lower.includes('unsupported expiration') ||
    lower.includes('invalid expiration') ||
    lower.includes('invalid exp') ||
    lower.includes('expiração não suportada') ||
    lower.includes('expiracao nao suportada') ||
    lower.includes('expiração incompatível') ||
    lower.includes('expiracao incompativel') ||
    lower.includes('duração não suportada') ||
    lower.includes('duracao nao suportada')
  ) {
    return 'UNSUPPORTED_EXPIRATION';
  }

  if (
    lower.includes('ativo suspenso') ||
    lower.includes('suspended') ||
    lower.includes('suspenso')
  ) {
    return 'ASSET_SUSPENDED';
  }

  if (
    lower.includes('ativo fechado') ||
    lower.includes('market is closed') ||
    lower.includes('mercado fechado') ||
    lower.includes('horário de negociação') ||
    lower.includes('fechado') ||
    lower.includes('closed')
  ) {
    return 'ASSET_CLOSED';
  }

  if (
    lower.includes('not available') ||
    lower.includes('unavailable') ||
    lower.includes('cannot purchase an option') ||
    lower.includes('asset is not') ||
    lower.includes('active is not') ||
    lower.includes('disabled') ||
    lower.includes('instrument not found') ||
    lower.includes('indisponível') ||
    lower.includes('indisponivel')
  ) {
    return 'ASSET_UNAVAILABLE';
  }

  if (
    lower.includes('expiration') ||
    lower.includes('expiração') ||
    lower.includes('expiracao') ||
    lower.includes('expired') ||
    lower.includes('prazo')
  ) {
    return 'UNSUPPORTED_EXPIRATION';
  }

  if (
    statusCode === 408 ||
    statusCode === 502 ||
    statusCode === 503 ||
    statusCode === 504 ||
    lower.includes('timeout') ||
    lower.includes('tempo limite') ||
    lower.includes('websocket') ||
    lower.includes('socket') ||
    lower.includes('sem resposta') ||
    lower.includes('erro de comunicação') ||
    lower.includes('erro de comunicacao') ||
    lower.includes('communication') ||
    lower.includes('timesync') ||
    lower.includes('dados desatualizados') ||
    lower.includes('network')
  ) {
    return 'COMMUNICATION_ERROR';
  }

  return 'BROKER_REJECTED';
}

export function extractBrokerErrorDetails(
  frame: unknown,
  msgOverride?: unknown,
): {
  summary: string;
  rawBrokerResponse: string;
  category: RejectionCategory;
  statusCode: number | null;
} {
  const frameObj =
    frame && typeof frame === 'object' ? (frame as Record<string, unknown>) : null;
  const msg = msgOverride !== undefined ? msgOverride : frameObj?.msg ?? frame;
  const msgObj = msg && typeof msg === 'object' ? (msg as Record<string, unknown>) : null;
  const bodyObj =
    msgObj?.body && typeof msgObj.body === 'object'
      ? (msgObj.body as Record<string, unknown>)
      : null;

  const statusCandidate =
    typeof frameObj?.status === 'number'
      ? frameObj.status
      : typeof msgObj?.status === 'number'
        ? msgObj.status
        : typeof bodyObj?.status === 'number'
          ? bodyObj.status
          : null;

  const parts: string[] = [];
  const pushStr = (val: unknown) => {
    if (typeof val === 'string' && val.trim().length > 0) {
      parts.push(val.trim());
    }
  };

  if (typeof msg === 'string') {
    pushStr(msg);
  }
  pushStr(msgObj?.message);
  pushStr(msgObj?.error);
  pushStr(msgObj?.reason);
  pushStr(msgObj?.description);
  pushStr(bodyObj?.message);
  pushStr(bodyObj?.error);
  pushStr(bodyObj?.reason);
  pushStr(frameObj?.error);
  pushStr(frameObj?.reason);

  const errorsField = msgObj?.errors ?? bodyObj?.errors;
  if (Array.isArray(errorsField)) {
    for (const item of errorsField) {
      if (typeof item === 'string') pushStr(item);
      else if (item && typeof item === 'object') {
        const errItem = item as Record<string, unknown>;
        pushStr(errItem.message ?? errItem.error ?? errItem.reason);
      }
    }
  } else if (errorsField && typeof errorsField === 'object') {
    pushStr(JSON.stringify(errorsField));
  }

  const codeCandidate =
    msgObj?.code ?? bodyObj?.code ?? frameObj?.code ?? null;
  if (typeof codeCandidate === 'string' && codeCandidate.trim()) {
    parts.push(`code=${codeCandidate.trim()}`);
  } else if (typeof codeCandidate === 'number') {
    parts.push(`code=${codeCandidate}`);
  }

  const rawBrokerResponse = serializeRawBrokerResponse(frame ?? msg);
  const summary =
    parts.length > 0
      ? Array.from(new Set(parts)).join(' | ')
      : rawBrokerResponse || 'Ordem recusada pela corretora.';
  const category = classifyRejectionReason(
    `${summary} ${rawBrokerResponse}`,
    statusCandidate,
  );

  return {
    summary,
    rawBrokerResponse,
    category,
    statusCode: statusCandidate,
  };
}
