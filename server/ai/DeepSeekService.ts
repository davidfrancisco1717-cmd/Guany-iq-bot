import {
  PRIMARY_STRATEGY_AUXILIARY_MAP,
  PRIMARY_STRATEGY_IDS,
  PRIMARY_STRATEGY_LABELS,
} from '../../shared/types.ts';
import { getAiApiUsageSummary, recordAiApiUsage } from '../db/platformDb.ts';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';
const DEFAULT_DEEPSEEK_MODEL = 'deepseek-chat';
const DEEPSEEK_ENV_CANDIDATES = ['DEEPSEEK_API_KEY', 'Depseek'] as const;
type DeepSeekEnvName = (typeof DEEPSEEK_ENV_CANDIDATES)[number];

// Conservative public pricing estimates per 1M tokens for internal budget tracking
const ESTIMATED_INPUT_USD_PER_1M = 0.27;
const ESTIMATED_OUTPUT_USD_PER_1M = 1.1;

// Cost-control guardrails: per-user cooldown & rolling per-minute limit
const MIN_COOLDOWN_MS = 1_500;
const MAX_REQUESTS_PER_MINUTE = 12;
const userRateWindows = new Map<string, number[]>();

export type DeepSeekConnectionState =
  | 'NOT_CONFIGURED'
  | 'CONFIGURED_UNTESTED'
  | 'CONNECTED'
  | 'ERROR';

export type DeepSeekErrorCode =
  | 'MISSING_KEY'
  | 'RATE_LIMITED'
  | 'HTTP_401'
  | 'HTTP_402'
  | 'HTTP_403'
  | 'HTTP_429'
  | 'HTTP_5XX'
  | 'HTTP_ERROR'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'EMPTY_RESPONSE';

interface DeepSeekRuntimeCheck {
  state: 'UNTESTED' | 'CONNECTED' | 'ERROR';
  lastTestedAt: string | null;
  lastErrorCode: DeepSeekErrorCode | null;
  lastErrorMessage: string | null;
  lastHttpStatus: number | null;
  lastLatencyMs: number | null;
  keySourceEnvVar: DeepSeekEnvName | null;
}

let runtimeCheck: DeepSeekRuntimeCheck = {
  state: 'UNTESTED',
  lastTestedAt: null,
  lastErrorCode: null,
  lastErrorMessage: null,
  lastHttpStatus: null,
  lastLatencyMs: null,
  keySourceEnvVar: null,
};

function sanitizeAiErrorMessage(raw: string, secretToScrub?: string): string {
  let out = String(raw || '');
  if (secretToScrub && secretToScrub.length >= 6) {
    out = out.split(secretToScrub).join('[REDACTED]');
  }
  return out
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_\-]{8,}/g, 'sk-[REDACTED]')
    .slice(0, 320);
}

function checkRateLimit(userKey: string): string | null {
  const now = Date.now();
  const cutoff = now - 60_000;
  const recent = (userRateWindows.get(userKey) || []).filter((ts) => ts > cutoff);
  if (recent.length > 0 && now - recent[recent.length - 1] < MIN_COOLDOWN_MS) {
    return 'Aguarde um instante antes de enviar outro pedido à API DeepSeek.';
  }
  if (recent.length >= MAX_REQUESTS_PER_MINUTE) {
    return `Limite de pedidos DeepSeek atingido (${MAX_REQUESTS_PER_MINUTE}/min). Aguarde alguns segundos para controlar custos.`;
  }
  recent.push(now);
  userRateWindows.set(userKey, recent);
  return null;
}

function getDeepSeekConfig(): {
  apiKey: string;
  model: string;
  keySourceEnvVar: DeepSeekEnvName | null;
} {
  let apiKey = '';
  let keySourceEnvVar: DeepSeekEnvName | null = null;
  for (const name of DEEPSEEK_ENV_CANDIDATES) {
    const val = (process.env[name] || '').trim();
    if (val.length >= 10) {
      apiKey = val;
      keySourceEnvVar = name;
      break;
    }
  }
  const model = (process.env.DEEPSEEK_MODEL || DEFAULT_DEEPSEEK_MODEL).trim() || DEFAULT_DEEPSEEK_MODEL;
  return { apiKey, model, keySourceEnvVar };
}

function estimateCostUsd(promptTokens: number, completionTokens: number): number {
  const inCost = (Math.max(0, promptTokens) / 1_000_000) * ESTIMATED_INPUT_USD_PER_1M;
  const outCost = (Math.max(0, completionTokens) / 1_000_000) * ESTIMATED_OUTPUT_USD_PER_1M;
  return Number((inCost + outCost).toFixed(6));
}

function classifyHttpError(
  status: number,
  bodyText: string,
  apiKey: string,
): { errorCode: DeepSeekErrorCode; message: string } {
  let providerDetail = '';
  try {
    const parsed = JSON.parse(bodyText) as { error?: { message?: string }; message?: string };
    providerDetail = parsed.error?.message || parsed.message || '';
  } catch {
    providerDetail = bodyText.slice(0, 180);
  }
  const cleanDetail = sanitizeAiErrorMessage(providerDetail, apiKey);
  const suffix = cleanDetail ? ` Detalhe: ${cleanDetail}` : '';

  if (status === 401) {
    return {
      errorCode: 'HTTP_401',
      message: `HTTP 401 (Não autorizado): A chave DeepSeek foi rejeitada pela API oficial. Verifique se a chave é válida e não foi revogada.${suffix}`,
    };
  }
  if (status === 402) {
    return {
      errorCode: 'HTTP_402',
      message: `HTTP 402 (Saldo insuficiente): A conta DeepSeek não tem saldo/créditos suficientes para concluir o pedido.${suffix}`,
    };
  }
  if (status === 403) {
    return {
      errorCode: 'HTTP_403',
      message: `HTTP 403 (Acesso negado): A chave não tem permissão para aceder ao modelo ou endpoint solicitado.${suffix}`,
    };
  }
  if (status === 429) {
    return {
      errorCode: 'HTTP_429',
      message: `HTTP 429 (Limite atingido): Demasiados pedidos ou quota excedida na API DeepSeek.${suffix}`,
    };
  }
  if (status >= 500) {
    return {
      errorCode: 'HTTP_5XX',
      message: `HTTP ${status} (Indisponibilidade): Os servidores da DeepSeek devolveram um erro temporário.${suffix}`,
    };
  }
  return {
    errorCode: 'HTTP_ERROR',
    message: `DeepSeek API respondeu HTTP ${status}.${suffix}`,
  };
}

function classifyNetworkError(
  err: unknown,
  apiKey: string,
): { errorCode: DeepSeekErrorCode; message: string } {
  if (err instanceof Error && err.name === 'AbortError') {
    return {
      errorCode: 'TIMEOUT',
      message: 'Tempo limite excedido (30s) ao comunicar com a API oficial do DeepSeek.',
    };
  }
  const raw = err instanceof Error ? err.message : String(err);
  const cause =
    err instanceof Error && err.cause instanceof Error ? ` (${err.cause.message})` : '';
  return {
    errorCode: 'NETWORK_ERROR',
    message: sanitizeAiErrorMessage(
      `Erro de rede ao contactar api.deepseek.com: ${raw}${cause}`,
      apiKey,
    ),
  };
}

export interface DeepSeekStatusResult {
  provider: 'DEEPSEEK';
  endpoint: string;
  envVarChecked: string;
  keySourceEnvVar: DeepSeekEnvName | null;
  configured: boolean;
  connected: boolean;
  available: boolean;
  connectionState: DeepSeekConnectionState;
  model: string;
  supportsImageBinaryInput: false;
  lastTestedAt: string | null;
  lastLatencyMs: number | null;
  lastHttpStatus: number | null;
  lastErrorCode: DeepSeekErrorCode | null;
  lastErrorMessage: string | null;
  message: string;
  usage: ReturnType<typeof getAiApiUsageSummary>;
}

export function getDeepSeekStatus(userId?: string): DeepSeekStatusResult {
  const { apiKey, model, keySourceEnvVar } = getDeepSeekConfig();
  const configured = apiKey.length >= 10;

  if (!configured) {
    return {
      provider: 'DEEPSEEK',
      endpoint: DEEPSEEK_API_URL,
      envVarChecked: DEEPSEEK_ENV_CANDIDATES.join(' | '),
      keySourceEnvVar: null,
      configured: false,
      connected: false,
      available: false,
      connectionState: 'NOT_CONFIGURED',
      model,
      supportsImageBinaryInput: false,
      lastTestedAt: null,
      lastLatencyMs: null,
      lastHttpStatus: null,
      lastErrorCode: 'MISSING_KEY',
      lastErrorMessage: null,
      message:
        'DEEPSEEK_API_KEY (nem o Secret Depseek) está configurada no servidor. Nenhuma resposta é simulada.',
      usage: getAiApiUsageSummary(userId),
    };
  }

  const matchesCheckedSource = runtimeCheck.keySourceEnvVar === keySourceEnvVar;
  const effectiveState: DeepSeekConnectionState =
    matchesCheckedSource && runtimeCheck.state === 'CONNECTED'
      ? 'CONNECTED'
      : matchesCheckedSource && runtimeCheck.state === 'ERROR'
        ? 'ERROR'
        : 'CONFIGURED_UNTESTED';

  const sourceNote =
    keySourceEnvVar === 'Depseek'
      ? ' (lida do Secret "Depseek"; recomenda-se renomear futuramente para DEEPSEEK_API_KEY)'
      : ' (lida de DEEPSEEK_API_KEY)';

  let message: string;
  if (effectiveState === 'CONNECTED') {
    message = `CONECTADO à API oficial DeepSeek${sourceNote} · modelo ${model}. Último teste real OK${runtimeCheck.lastLatencyMs !== null ? ` (${runtimeCheck.lastLatencyMs}ms)` : ''}.`;
  } else if (effectiveState === 'ERROR') {
    message = `Falha na última chamada real à DeepSeek${sourceNote}: ${runtimeCheck.lastErrorMessage || 'erro desconhecido'}`;
  } else {
    message = `Chave detetada no servidor${sourceNote} · modelo ${model}. Ainda sem chamada real confirmada — clique em "Testar Ligação Real".`;
  }

  return {
    provider: 'DEEPSEEK',
    endpoint: DEEPSEEK_API_URL,
    envVarChecked: DEEPSEEK_ENV_CANDIDATES.join(' | '),
    keySourceEnvVar,
    configured: true,
    connected: effectiveState === 'CONNECTED',
    available: true,
    connectionState: effectiveState,
    model,
    supportsImageBinaryInput: false,
    lastTestedAt: matchesCheckedSource ? runtimeCheck.lastTestedAt : null,
    lastLatencyMs: matchesCheckedSource ? runtimeCheck.lastLatencyMs : null,
    lastHttpStatus: matchesCheckedSource ? runtimeCheck.lastHttpStatus : null,
    lastErrorCode: matchesCheckedSource ? runtimeCheck.lastErrorCode : null,
    lastErrorMessage: matchesCheckedSource ? runtimeCheck.lastErrorMessage : null,
    message,
    usage: getAiApiUsageSummary(userId),
  };
}

export interface DeepSeekCompletionResult {
  ok: boolean;
  status: 'SUCCESS' | 'UNAVAILABLE' | 'RATE_LIMITED' | 'ERROR';
  errorCode?: DeepSeekErrorCode;
  upstreamHttpStatus?: number;
  latencyMs?: number;
  model: string;
  content?: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  estimatedCostUsd?: number;
  errorMessage?: string;
}

function buildStrategySystemContext(): string {
  const lines = PRIMARY_STRATEGY_IDS.map((id) => {
    const aux = PRIMARY_STRATEGY_AUXILIARY_MAP[id] ?? [];
    return `- ${PRIMARY_STRATEGY_LABELS[id]} (${id})${aux.length > 0 ? ` · Auxiliares: ${aux.join(', ')}` : ''}`;
  });
  return [
    'És o GUANY AI AGENT, assistente técnico de análise de trading do GUANY IQ BOT.',
    'Estratégias principais independentes (ZERO votação cruzada; sem EMA/RSI/MACD/ADX/ATR obrigatórios):',
    ...lines,
    'Regras de honestidade obrigatórias:',
    '- Nunca inventes saldos, lucros, taxas de acerto ou execuções de ordens.',
    '- Nunca afirmes que uma operação foi executada sem confirmação real da corretora.',
    '- Diferencia claramente conhecimento confirmado de hipóteses ou padrões experimentais.',
    '- Responde em português claro e objetivo.',
  ].join('\n');
}

export async function callDeepSeekChat(params: {
  userId?: string | null;
  endpoint: string;
  userPrompt: string;
  contextData?: string;
  maxTokens?: number;
  temperature?: number;
  isConnectionTest?: boolean;
}): Promise<DeepSeekCompletionResult> {
  const { apiKey, model, keySourceEnvVar } = getDeepSeekConfig();
  if (!apiKey || apiKey.length < 10) {
    return {
      ok: false,
      status: 'UNAVAILABLE',
      errorCode: 'MISSING_KEY',
      model,
      errorMessage:
        'DeepSeek indisponível: DEEPSEEK_API_KEY (nem Depseek) não configurada no backend. Nenhuma resposta simulada foi gerada.',
    };
  }

  const limitMsg = checkRateLimit(params.userId || 'global');
  if (limitMsg) {
    return {
      ok: false,
      status: 'RATE_LIMITED',
      errorCode: 'RATE_LIMITED',
      model,
      errorMessage: limitMsg,
    };
  }

  const messages: Array<{ role: 'system' | 'user'; content: string }> = params.isConnectionTest
    ? [{ role: 'user', content: params.userPrompt }]
    : [{ role: 'system', content: buildStrategySystemContext() }];

  if (!params.isConnectionTest && params.contextData?.trim()) {
    messages.push({
      role: 'system',
      content: `Contexto real persistido do sistema:\n${params.contextData.slice(0, 8000)}`,
    });
  }
  if (!params.isConnectionTest) {
    messages.push({ role: 'user', content: params.userPrompt.slice(0, 12_000) });
  }

  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);

  try {
    const resp = await fetch(DEEPSEEK_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: params.temperature ?? 0.25,
        max_tokens: Math.max(8, Math.min(2048, params.maxTokens ?? 900)),
        stream: false,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    const latencyMs = Date.now() - startedAt;

    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      const classified = classifyHttpError(resp.status, errBody, apiKey);
      runtimeCheck = {
        state: 'ERROR',
        lastTestedAt: new Date().toISOString(),
        lastErrorCode: classified.errorCode,
        lastErrorMessage: classified.message,
        lastHttpStatus: resp.status,
        lastLatencyMs: latencyMs,
        keySourceEnvVar,
      };
      recordAiApiUsage({
        userId: params.userId,
        provider: 'DEEPSEEK',
        model,
        endpoint: params.endpoint,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        success: false,
        errorMessage: classified.message,
      });
      return {
        ok: false,
        status: 'ERROR',
        errorCode: classified.errorCode,
        upstreamHttpStatus: resp.status,
        latencyMs,
        model,
        errorMessage: classified.message,
      };
    }

    const data = (await resp.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    const content = data.choices?.[0]?.message?.content?.trim() || '';
    const actualModel = data.model || model;
    const promptTokens = Number(data.usage?.prompt_tokens) || 0;
    const completionTokens = Number(data.usage?.completion_tokens) || 0;
    const totalTokens = Number(data.usage?.total_tokens) || promptTokens + completionTokens;
    const costUsd = estimateCostUsd(promptTokens, completionTokens);

    recordAiApiUsage({
      userId: params.userId,
      provider: 'DEEPSEEK',
      model: actualModel,
      endpoint: params.endpoint,
      promptTokens,
      completionTokens,
      totalTokens,
      estimatedCostUsd: costUsd,
      success: Boolean(content),
      errorMessage: content ? undefined : 'Resposta vazia da API DeepSeek.',
    });

    if (!content) {
      const msg = 'A API do DeepSeek devolveu HTTP 200, mas sem conteúdo na resposta.';
      runtimeCheck = {
        state: 'ERROR',
        lastTestedAt: new Date().toISOString(),
        lastErrorCode: 'EMPTY_RESPONSE',
        lastErrorMessage: msg,
        lastHttpStatus: resp.status,
        lastLatencyMs: latencyMs,
        keySourceEnvVar,
      };
      return {
        ok: false,
        status: 'ERROR',
        errorCode: 'EMPTY_RESPONSE',
        upstreamHttpStatus: resp.status,
        latencyMs,
        model: actualModel,
        errorMessage: msg,
      };
    }

    runtimeCheck = {
      state: 'CONNECTED',
      lastTestedAt: new Date().toISOString(),
      lastErrorCode: null,
      lastErrorMessage: null,
      lastHttpStatus: resp.status,
      lastLatencyMs: latencyMs,
      keySourceEnvVar,
    };

    return {
      ok: true,
      status: 'SUCCESS',
      upstreamHttpStatus: resp.status,
      latencyMs,
      model: actualModel,
      content,
      promptTokens,
      completionTokens,
      totalTokens,
      estimatedCostUsd: costUsd,
    };
  } catch (err) {
    clearTimeout(timer);
    const latencyMs = Date.now() - startedAt;
    const classified = classifyNetworkError(err, apiKey);
    runtimeCheck = {
      state: 'ERROR',
      lastTestedAt: new Date().toISOString(),
      lastErrorCode: classified.errorCode,
      lastErrorMessage: classified.message,
      lastHttpStatus: null,
      lastLatencyMs: latencyMs,
      keySourceEnvVar,
    };
    recordAiApiUsage({
      userId: params.userId,
      provider: 'DEEPSEEK',
      model,
      endpoint: params.endpoint,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      success: false,
      errorMessage: classified.message,
    });
    return {
      ok: false,
      status: 'ERROR',
      errorCode: classified.errorCode,
      latencyMs,
      model,
      errorMessage: classified.message,
    };
  }
}

export async function testDeepSeekConnection(userId?: string | null): Promise<DeepSeekCompletionResult> {
  return callDeepSeekChat({
    userId,
    endpoint: '/api/ai/deepseek/test',
    userPrompt: 'Responde apenas com a palavra: OK',
    maxTokens: 16,
    temperature: 0,
    isConnectionTest: true,
  });
}
