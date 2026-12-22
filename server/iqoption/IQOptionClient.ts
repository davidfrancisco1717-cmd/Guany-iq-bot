import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import type {
  AccountMode,
  AssetMarketInfo,
  BrokerBalance,
  BrokerCapabilities,
  BrokerId,
  Candle,
  ConnectionStatus,
  ForexDirection,
  ForexPositionStatus,
  MarketModality,
  RejectionCategory,
  TradeDirection,
} from '../../shared/types.ts';
import type {
  AssetAvailabilityCheck,
  BinaryOrderResult,
  BrokerClient,
  BrokerForexPositionUpdate,
  BrokerLoginResult,
  BrokerOptionPositionRecord,
  CfdAvailabilityCheck,
  ForexOrderResult,
  OrderSettlement,
} from '../broker/BrokerClient.ts';
import {
  classifyRejectionReason,
  extractBrokerErrorDetails,
  isUnavailableRejectionCategory,
  serializeRawBrokerResponse,
} from '../broker/rejectionClassifier.ts';
import {
  ACTIVE_BY_ID,
  ACTIVE_BY_NAME,
  IQ_ACTIVES,
  inferIQCategory,
  normalizeIQSymbol,
  type ActiveDefinition,
} from './actives.ts';

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const ASSET_AVAILABILITY_TTL_MS = 15_000;
const ASSET_AVAILABILITY_HARD_STALE_MS = 45_000;
const TIMESYNC_HARD_STALE_MS = 120_000;
const MODALITY_COOLDOWN_MS = 120_000;

function isUnavailableRejectionMessage(reason: string): boolean {
  const lower = reason.toLowerCase();
  return (
    lower.includes('not available') ||
    lower.includes('unavailable') ||
    lower.includes('indispon') ||
    lower.includes('closed') ||
    lower.includes('fechado') ||
    lower.includes('suspended') ||
    lower.includes('suspenso') ||
    lower.includes('disabled') ||
    lower.includes('cannot purchase')
  );
}

function parsePositiveNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

function extractDeadtimeSeconds(
  activeObj: Record<string, unknown>,
  optionMeta?: Record<string, Record<string, unknown>>,
): number | null {
  const direct = parsePositiveNumber(
    activeObj.deadtime ??
      optionMeta?.deadtime ??
      activeObj.bet_close_time ??
      optionMeta?.bet_close_time,
  );
  if (direct !== null && direct <= 3600) return Math.round(direct);
  const betCloseObj = optionMeta?.bet_close_time as unknown;
  if (betCloseObj && typeof betCloseObj === 'object' && !Array.isArray(betCloseObj)) {
    const rec = betCloseObj as Record<string, unknown>;
    const candidate = parsePositiveNumber(rec.enabled ?? rec.default ?? rec.value ?? rec.sec);
    if (candidate !== null && candidate <= 3600) return Math.round(candidate);
  }
  return null;
}

function extractSupportedExpirations(
  optionKey: 'turbo' | 'binary',
  optionMeta?: Record<string, Record<string, unknown>>,
  modalityDeadtimeSec?: number | null,
): number[] {
  const result = new Set<number>();
  let explicitStructurePresent = false;
  if (optionMeta) {
    const expSec = parsePositiveNumber(optionMeta.exp_time);
    const count = parsePositiveNumber(optionMeta.count);
    if (optionKey === 'turbo' && expSec && expSec >= 60) {
      const stepMin = Math.round(expSec / 60);
      if (count) {
        explicitStructurePresent = true;
        const maxSteps = Math.min(12, Math.round(count));
        for (let i = 1; i <= maxSteps; i++) {
          result.add(stepMin * i);
        }
      } else if (stepMin > 1) {
        explicitStructurePresent = true;
        result.add(stepMin);
      }
    } else if (optionKey === 'binary' && expSec && expSec >= 300) {
      const stepMin = Math.round(expSec / 60);
      if (count) {
        explicitStructurePresent = true;
        const maxSteps = Math.min(8, Math.round(count));
        for (let i = 1; i <= maxSteps; i++) {
          result.add(stepMin * i);
        }
      }
    }

    const special = optionMeta.special;
    if (Array.isArray(special)) {
      for (const s of special) {
        if (s && typeof s === 'object') {
          const item = s as Record<string, unknown>;
          if (item.enabled === false || item.enabled === 0) continue;
          const sec = parsePositiveNumber(item.exp_time ?? item.period ?? item.duration);
          if (sec && sec >= 60) {
            explicitStructurePresent = true;
            result.add(Math.round(sec / 60));
          }
        } else {
          const sec = parsePositiveNumber(s);
          if (sec && sec >= 60) {
            explicitStructurePresent = true;
            result.add(Math.round(sec / 60));
          }
        }
      }
    }
  }

  let list = Array.from(result).sort((a, b) => a - b);
  if (list.length === 0 && !explicitStructurePresent) {
    list = optionKey === 'turbo' ? [1, 2, 3, 4, 5] : [15, 30, 45, 60];
  }

  if (optionKey === 'turbo' && modalityDeadtimeSec && modalityDeadtimeSec >= 60) {
    list = list.filter((expMin) => expMin * 60 > modalityDeadtimeSec);
  }

  return list;
}

export type LoginResult = BrokerLoginResult;
export type { BinaryOrderResult, OrderSettlement };

interface PendingWaiter<T> {
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

function extractSsidFromHeaders(headers: Headers): string | null {
  const getSetCookie = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const cookies: string[] = typeof getSetCookie === 'function'
    ? getSetCookie.call(headers)
    : (headers.get('set-cookie') ? [headers.get('set-cookie')!] : []);

  for (const cookieStr of cookies) {
    const match = cookieStr.match(/(?:^|;\s*)ssid=([^;]+)/i);
    if (match && match[1]) {
      return decodeURIComponent(match[1]);
    }
  }
  return null;
}

// Replicates iqoptionapi/expiration.py get_expiration_time(timestamp, duration) with configurable deadtime
export function computeExpirationTime(
  serverTimestampSec: number,
  durationMinutes: number,
  deadtimeSeconds = 30,
): {
  expTimestamp: number;
  optionTypeId: 1 | 3; // 3 = turbo (<=5m), 1 = binary (>5m)
} {
  const nowSec = Math.floor(serverTimestampSec);
  const deadtime = Number.isFinite(deadtimeSeconds) && deadtimeSeconds > 0
    ? Math.min(55, Math.max(5, Math.round(deadtimeSeconds)))
    : 30;
  const baseMinute = nowSec - (nowSec % 60);
  const firstStep = (baseMinute + 60 - nowSec) > deadtime ? baseMinute + 60 : baseMinute + 120;

  const candidates: number[] = [];
  for (let i = 0; i < 5; i++) {
    candidates.push(firstStep + i * 60);
  }

  let cursor = baseMinute;
  let count15 = 0;
  while (count15 < 50) {
    const minuteOfHour = new Date(cursor * 1000).getUTCMinutes();
    if (minuteOfHour % 15 === 0 && cursor - nowSec > 300) {
      candidates.push(cursor);
      count15++;
    }
    cursor += 60;
  }

  const targetSec = durationMinutes * 60;
  let bestIdx = 0;
  let bestDiff = Number.POSITIVE_INFINITY;

  for (let i = 0; i < candidates.length; i++) {
    const remaining = candidates[i] - nowSec;
    if (remaining <= deadtime) continue;
    const diff = Math.abs(remaining - targetSec);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }

  return {
    expTimestamp: candidates[bestIdx],
    optionTypeId: bestIdx < 5 ? 3 : 1,
  };
}

interface DigitalUnderlyingEntry {
  underlying: string;
  rawUnderlying: string;
  activeId: number;
  open: boolean;
  scheduleOpen: boolean;
  scheduleRaw?: unknown;
  suspended: boolean;
  payoutPercent: number | null;
  minAmount: number | null;
  maxAmount: number | null;
  checkedAt: number;
}

interface DigitalInstrumentEntry {
  instrumentId: string;
  expiration: number;
  periodSec: number;
  direction: 'call' | 'put';
  strike: number | null;
  askPrice: number | null;
  payoutPercent: number | null;
}

interface ModalityCooldownEntry {
  until: number;
  reason: string;
  category: RejectionCategory;
}

export class IQOptionClient extends EventEmitter implements BrokerClient {
  readonly brokerId: BrokerId = 'IQ_OPTION';
  readonly brokerLabel: string = 'IQ Option';
  private readonly wsUrl: string;
  private readonly wsOrigin: string;
  private readonly clientPlatformId: number;
  private ws: WebSocket | null = null;
  private ssid: string | null = null;
  private status: ConnectionStatus = 'DISCONNECTED';
  private serverTimestampSec: number = Math.floor(Date.now() / 1000);
  private serverTimeOffsetMs = 0;
  private lastTimeSyncAt = 0;
  private balances: BrokerBalance[] = [];

  constructor(options?: { wsUrl?: string; wsOrigin?: string; clientPlatformId?: number }) {
    super();
    this.wsUrl = options?.wsUrl || 'wss://iqoption.com/echo/websocket';
    this.wsOrigin = options?.wsOrigin || 'https://iqoption.com';
    this.clientPlatformId = Number.isFinite(Number(options?.clientPlatformId))
      ? Number(options?.clientPlatformId)
      : 9;
  }
  private activeBalanceId: number | null = null;
  private userId: number | null = null;
  private accountMode: AccountMode = 'PRACTICE';
  private userEmail = '';
  private userName = '';
  private requestSeq = 1;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private livenessTimer: NodeJS.Timeout | null = null;
  private lastIncomingMessageAt = 0;
  private manualClose = false;
  private dynamicActivesByName = new Map<string, ActiveDefinition>();
  private dynamicActivesById = new Map<number, ActiveDefinition>();
  private lastKnownSpot = new Map<string, number>();
  private initAssetsCache: Map<string, AssetMarketInfo> = new Map();
  private assetSchedules = new Map<string, { turbo?: unknown; binary?: unknown; digital?: unknown }>();
  private modalityCooldowns = new Map<string, ModalityCooldownEntry>();
  private initDataFetchedAt = 0;
  private initRefreshInFlight: Promise<{ ok: boolean; assets: AssetMarketInfo[] }> | null = null;
  private digitalCache = new Map<string, DigitalUnderlyingEntry>();
  private digitalFetchedAt = 0;
  private digitalRefreshInFlight: Promise<{
    ok: boolean;
    map: Map<string, DigitalUnderlyingEntry>;
  }> | null = null;
  private digitalWaiter: PendingWaiter<Map<string, DigitalUnderlyingEntry>> | null = null;
  private digitalInstrumentsWaiters = new Map<string, PendingWaiter<DigitalInstrumentEntry[]>>();
  private cfdCache: Map<string, CfdAvailabilityCheck> = new Map();
  private cfdFetchedAt = 0;
  private cfdRefreshInFlight: Promise<{ ok: boolean; map: Map<string, CfdAvailabilityCheck> }> | null = null;
  private cfdWaiter: PendingWaiter<Map<string, CfdAvailabilityCheck>> | null = null;
  private candleHistoryWaiters: Map<string, PendingWaiter<Candle[]>> = new Map();
  private orderWaiters: Map<
    string,
    PendingWaiter<BinaryOrderResult> & {
      asset: string;
      durationMinutes: number;
      modality: 'turbo' | 'binary' | 'digital';
      activeIdUsed: number;
      requestedAmount: number;
    }
  > = new Map();
  private knownBinaryOrderStakes: Map<string, number> = new Map();
  private forexOrderWaiters: Map<
    string,
    PendingWaiter<ForexOrderResult> & { asset: string }
  > = new Map();
  private forexCloseWaiters: Map<
    string,
    PendingWaiter<{ success: boolean; closePrice?: number | null; realizedPnl?: number | null; reason?: string }> & {
      positionId: string;
    }
  > = new Map();
  private forexPositionsWaiter: PendingWaiter<BrokerForexPositionUpdate[]> | null = null;
  private optionPositionsWaiters: Map<string, PendingWaiter<BrokerOptionPositionRecord[]>> = new Map();
  private historyPositionsWaiters: Map<string, PendingWaiter<BrokerOptionPositionRecord[]>> = new Map();
  private betInfoWaiters: Map<string, PendingWaiter<OrderSettlement | null>> = new Map();
  private betInfoPositionWaiters: Map<string, PendingWaiter<BrokerOptionPositionRecord | null>> = new Map();
  private profileWaiter: PendingWaiter<{ balances: BrokerBalance[]; email: string; name: string }> | null = null;
  private balancesWaiter: PendingWaiter<BrokerBalance[]> | null = null;
  private initDataWaiter: PendingWaiter<AssetMarketInfo[]> | null = null;
  private subscribedCandles = new Set<string>();

  private recordKnownBinaryOrderStake(
    ids: Array<string | number | null | undefined>,
    stake: number | null | undefined,
  ): void {
    if (stake === null || stake === undefined || !Number.isFinite(stake) || stake <= 0 || stake >= 100_000) {
      return;
    }
    const cleanStake = Number(stake.toFixed(2));
    for (const rawId of ids) {
      if (rawId === null || rawId === undefined) continue;
      const cleanId = String(rawId).trim().replace(/^#/, '');
      if (!cleanId || cleanId === '0') continue;
      this.knownBinaryOrderStakes.set(cleanId, cleanStake);
    }
    while (this.knownBinaryOrderStakes.size > 600) {
      const oldest = this.knownBinaryOrderStakes.keys().next().value;
      if (!oldest) break;
      this.knownBinaryOrderStakes.delete(oldest);
    }
  }

  private getKnownBinaryOrderStake(ids: Array<string | number | null | undefined>): number | null {
    for (const rawId of ids) {
      if (rawId === null || rawId === undefined) continue;
      const cleanId = String(rawId).trim().replace(/^#/, '');
      if (!cleanId || cleanId === '0') continue;
      const found = this.knownBinaryOrderStakes.get(cleanId);
      if (found !== undefined && Number.isFinite(found) && found > 0) {
        return found;
      }
    }
    return null;
  }

  private resolveNormalizedStakeAmount(params: {
    idCandidates: Array<string | number | null | undefined>;
    enrolledRaw?: number | null;
    rawAmount?: number | null;
    payoutHint?: number | null;
  }): number | null {
    const knownStake = this.getKnownBinaryOrderStake(params.idCandidates);
    const enrolled =
      params.enrolledRaw !== null &&
      params.enrolledRaw !== undefined &&
      Number.isFinite(params.enrolledRaw) &&
      params.enrolledRaw > 0 &&
      params.enrolledRaw < 100_000
        ? Number(params.enrolledRaw.toFixed(2))
        : null;

    if (enrolled !== null) {
      if (knownStake === null || Math.abs(enrolled - knownStake) <= Math.max(0.05, knownStake * 0.05)) {
        return enrolled;
      }
      return knownStake;
    }

    const raw =
      params.rawAmount !== null &&
      params.rawAmount !== undefined &&
      Number.isFinite(params.rawAmount) &&
      params.rawAmount > 0
        ? params.rawAmount
        : null;

    if (raw === null) {
      return knownStake;
    }

    const microScaled = raw >= 100_000 ? Number((raw / 1_000_000).toFixed(2)) : null;

    if (knownStake !== null) {
      if (Math.abs(raw - knownStake) <= Math.max(0.05, knownStake * 0.05)) {
        return Number(raw.toFixed(2));
      }
      if (
        microScaled !== null &&
        Math.abs(microScaled - knownStake) <= Math.max(0.05, knownStake * 0.05)
      ) {
        return knownStake;
      }
      if (raw >= 100_000) {
        return knownStake;
      }
      return Number(raw.toFixed(2));
    }

    if (microScaled !== null && microScaled >= 0.5 && microScaled <= 50_000) {
      const payoutHint = params.payoutHint;
      if (
        payoutHint !== null &&
        payoutHint !== undefined &&
        Number.isFinite(payoutHint) &&
        payoutHint > 0 &&
        payoutHint < 100_000
      ) {
        // Legacy Bullex/IQ Option frames send `amount` in 1e6 micro-units while `profit_amount`/`win_enrolled_amount` is in USD
        if (microScaled <= payoutHint * 1.1) {
          return microScaled;
        }
      }
      // Retail binary option stakes never reach >= 500,000 USD in one order; normalize 1e6 micro-units safely
      if (raw >= 500_000) {
        return microScaled;
      }
      return null;
    }

    return raw < 100_000 ? Number(raw.toFixed(2)) : null;
  }

  private sanitizeOptionOutcome(params: {
    winStr: string;
    amount: number | null;
    rawPayout: number | null;
    explicitNetPnl?: number | null;
  }): {
    status: BrokerOptionPositionRecord['status'];
    profit: number | null;
    payoutAmount: number | null;
    resultPending: boolean;
  } {
    const { winStr, amount, rawPayout, explicitNetPnl } = params;
    const payout =
      rawPayout !== null &&
      Number.isFinite(rawPayout) &&
      rawPayout >= 0 &&
      rawPayout < 500_000
        ? Number(rawPayout.toFixed(2))
        : null;
    const netFromExplicit =
      explicitNetPnl !== undefined &&
      explicitNetPnl !== null &&
      Number.isFinite(explicitNetPnl) &&
      Math.abs(explicitNetPnl) < 500_000
        ? Number(explicitNetPnl.toFixed(2))
        : null;

    if (winStr === 'equal') {
      return {
        status: 'EQUAL',
        profit: 0,
        payoutAmount: amount !== null ? Number(amount.toFixed(2)) : payout,
        resultPending: false,
      };
    }

    if (winStr === 'win') {
      const candidateProfit =
        netFromExplicit !== null
          ? netFromExplicit
          : payout !== null && amount !== null && amount > 0
            ? Number((payout - amount).toFixed(2))
            : null;
      if (candidateProfit !== null && candidateProfit > 0 && candidateProfit < 500_000) {
        return {
          status: 'WIN',
          profit: candidateProfit,
          payoutAmount:
            payout !== null
              ? payout
              : amount !== null
                ? Number((amount + candidateProfit).toFixed(2))
                : null,
          resultPending: false,
        };
      }
      return { status: 'OPEN', profit: null, payoutAmount: null, resultPending: true };
    }

    if (winStr === 'loose' || winStr === 'loss') {
      if (amount !== null && amount > 0) {
        const candidateProfit =
          netFromExplicit !== null && netFromExplicit <= 0 && netFromExplicit >= -(amount + 0.05)
            ? netFromExplicit
            : payout !== null && payout >= 0 && payout <= amount + 0.05
              ? Number((payout - amount).toFixed(2))
              : Number((-amount).toFixed(2));
        if (candidateProfit <= 0 && candidateProfit >= -(amount + 0.05)) {
          return {
            status: 'LOSS',
            profit: candidateProfit,
            payoutAmount:
              payout !== null && payout <= amount + 0.05
                ? payout
                : Number(Math.max(0, amount + candidateProfit).toFixed(2)),
            resultPending: false,
          };
        }
      }
      return { status: 'OPEN', profit: null, payoutAmount: null, resultPending: true };
    }

    if (netFromExplicit !== null) {
      const status = netFromExplicit > 0 ? 'WIN' : netFromExplicit < 0 ? 'LOSS' : 'EQUAL';
      if (status === 'LOSS' && amount !== null && netFromExplicit < -(amount + 0.05)) {
        return { status: 'OPEN', profit: null, payoutAmount: null, resultPending: true };
      }
      return {
        status,
        profit: netFromExplicit,
        payoutAmount:
          payout !== null
            ? payout
            : amount !== null
              ? Number(Math.max(0, amount + netFromExplicit).toFixed(2))
              : null,
        resultPending: false,
      };
    }

    if (payout !== null && amount !== null && amount > 0) {
      const net = Number((payout - amount).toFixed(2));
      return {
        status: net > 0 ? 'WIN' : net < 0 ? 'LOSS' : 'EQUAL',
        profit: net,
        payoutAmount: payout,
        resultPending: false,
      };
    }

    return { status: 'OPEN', profit: null, payoutAmount: null, resultPending: true };
  }

  static async authenticateWithCredentials(email: string, password: string): Promise<LoginResult> {
    try {
      const response = await fetch('https://auth.iqoption.com/api/v2/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Origin: 'https://iqoption.com',
          Referer: 'https://iqoption.com/',
          'User-Agent': BROWSER_USER_AGENT,
        },
        body: JSON.stringify({
          identifier: email.trim(),
          password,
        }),
      });

      const ssidCookie = extractSsidFromHeaders(response.headers);
      const rawText = await response.text();
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        // Cloudflare HTML or non-JSON WAF challenge
        if (response.status === 403 || rawText.includes('cf-browser-verification') || rawText.includes('Cloudflare')) {
          return {
            status: 'FAILED',
            errorCode: 'WAF_CHALLENGE',
            errorMessage:
              'A IQ Option bloqueou o pedido automático com verificação Cloudflare/WAF neste IP. Utilize a opção "Token de Sessão (SSID)" obtido no navegador autenticado.',
          };
        }
        return {
          status: 'FAILED',
          errorCode: `HTTP_${response.status}`,
          errorMessage: `Resposta inesperada da IQ Option (HTTP ${response.status}).`,
        };
      }

      if (response.ok) {
        const ssidFromBody = typeof json.ssid === 'string' ? json.ssid : null;
        const finalSsid = ssidCookie || ssidFromBody;
        if (finalSsid) {
          return { status: 'SUCCESS', ssid: finalSsid };
        }
      }

      const code = typeof json.code === 'string' ? json.code : '';
      const message = typeof json.message === 'string' ? json.message : '';

      if (code === 'verify' || typeof json.token === 'string') {
        return {
          status: '2FA_REQUIRED',
          twoFactorToken: String(json.token || ''),
          twoFactorMethod: typeof json.method === 'string' ? json.method : '2FA',
          errorMessage: message || 'Autenticação em dois fatores exigida pela IQ Option.',
        };
      }

      if (code === 'invalid_credentials') {
        return {
          status: 'FAILED',
          errorCode: 'INVALID_CREDENTIALS',
          errorMessage: 'Email ou palavra-passe incorretos na IQ Option.',
        };
      }

      if (code === 'requests_limit_exceeded' || response.status === 429) {
        return {
          status: 'FAILED',
          errorCode: 'RATE_LIMIT',
          errorMessage: 'Limite de tentativas excedido na IQ Option. Aguarde alguns minutos antes de tentar novamente.',
        };
      }

      if (code === 'captcha_required' || message.toLowerCase().includes('captcha')) {
        return {
          status: 'FAILED',
          errorCode: 'CAPTCHA_REQUIRED',
          errorMessage:
            'A IQ Option exigiu CAPTCHA neste login. Por segurança não contornamos proteções — entre no site oficial e utilize o Token de Sessão (SSID).',
        };
      }

      return {
        status: 'FAILED',
        errorCode: code || `HTTP_${response.status}`,
        errorMessage: message || `Falha na autenticação IQ Option (HTTP ${response.status}).`,
      };
    } catch (err) {
      return {
        status: 'FAILED',
        errorCode: 'NETWORK_ERROR',
        errorMessage: `Erro de ligação ao servidor de autenticação IQ Option: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  static async verifyTwoFactor(twoFactorToken: string, code: string): Promise<LoginResult> {
    try {
      const response = await fetch('https://auth.iqoption.com/api/v2/verify/2fa', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Origin: 'https://iqoption.com',
          Referer: 'https://iqoption.com/',
          'User-Agent': BROWSER_USER_AGENT,
        },
        body: JSON.stringify({
          code: code.trim(),
          token: twoFactorToken,
        }),
      });

      const ssidCookie = extractSsidFromHeaders(response.headers);
      const rawText = await response.text();
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        return {
          status: 'FAILED',
          errorCode: `HTTP_${response.status}`,
          errorMessage: `Resposta inesperada na verificação 2FA (HTTP ${response.status}).`,
        };
      }

      const ssidFromBody = typeof json.ssid === 'string' ? json.ssid : null;
      const finalSsid = ssidCookie || ssidFromBody;
      if (response.ok && finalSsid) {
        return { status: 'SUCCESS', ssid: finalSsid };
      }

      return {
        status: 'FAILED',
        errorCode: typeof json.code === 'string' ? json.code : `HTTP_${response.status}`,
        errorMessage:
          typeof json.message === 'string'
            ? json.message
            : 'Código de verificação 2FA inválido ou expirado.',
      };
    } catch (err) {
      return {
        status: 'FAILED',
        errorCode: 'NETWORK_ERROR',
        errorMessage: `Erro ao validar código 2FA: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  getConnectionStatus(): ConnectionStatus {
    return this.status;
  }

  getCapabilities(): BrokerCapabilities {
    return {
      supportsOpenPositionQuery: true,
      supportsClosedHistoryQuery: true,
      supportsOrderLookup: true,
      supportsForexCfd: true,
      syncNote:
        'Sincronização bidirecional completa disponível (consulta de posições abertas, histórico fechado, consulta por ID e eventos em tempo real).',
    };
  }

  getServerTimestampSec(): number {
    if (this.lastTimeSyncAt > 0) {
      return Math.floor((Date.now() + this.serverTimeOffsetMs) / 1000);
    }
    return Math.floor(Date.now() / 1000);
  }

  getServerTimestampMs(): number {
    if (this.lastTimeSyncAt > 0) {
      return Math.round(Date.now() + this.serverTimeOffsetMs);
    }
    return Date.now();
  }

  getBalancesList(): BrokerBalance[] {
    return this.balances;
  }

  getActiveBalance(): BrokerBalance | null {
    return this.balances.find((b) => b.id === this.activeBalanceId) ?? null;
  }

  getAccountMode(): AccountMode {
    return this.accountMode;
  }

  getUserInfo(): { email: string; name: string } {
    return { email: this.userEmail, name: this.userName };
  }

  getCachedAssets(): AssetMarketInfo[] {
    if (this.initAssetsCache.size > 0) {
      return Array.from(this.initAssetsCache.values());
    }
    return IQ_ACTIVES.map((a) => ({
      id: a.id,
      name: a.name,
      category: a.category,
      isOpen: false,
      payoutPercent: null,
      optionType: 'unknown',
      availabilityStatus: 'UNKNOWN',
      availabilityReason: 'A aguardar informação de disponibilidade da IQ Option.',
      binarySupported: false,
      cfdSupported: false,
      cfdAvailabilityStatus: 'UNKNOWN',
      cfdReason: 'A aguardar verificação Forex CFD na IQ Option.',
    }));
  }

  async connect(ssid: string, preferredMode: AccountMode = 'PRACTICE'): Promise<{
    balances: BrokerBalance[];
    email: string;
    name: string;
  }> {
    this.manualClose = false;
    this.ssid = ssid.trim();
    this.accountMode = preferredMode;
    this.setStatus('CONNECTING');

    await this.openSocket();
    const profile = await this.sendSsidAndAwaitProfile(this.ssid);
    this.userEmail = profile.email;
    this.userName = profile.name;
    this.balances = profile.balances;
    this.selectBalanceForMode(preferredMode);
    this.setStatus('CONNECTED');
    this.reconnectAttempts = 0;

    // Subscribe to real-time portfolio events like iqoptionapi stable_api.py
    this.subscribePortfolioChanges();
    // Refresh balances & market initialization data in background (Binary + Forex CFD)
    void this.refreshInitializationData().catch(() => {});
    void this.fetchCfdUnderlyingListInternal().catch(() => {});
    return profile;
  }

  disconnect(): void {
    this.manualClose = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.livenessTimer) {
      clearInterval(this.livenessTimer);
      this.livenessTimer = null;
    }
    this.lastIncomingMessageAt = 0;
    this.subscribedCandles.clear();
    this.initAssetsCache.clear();
    this.assetSchedules.clear();
    this.modalityCooldowns.clear();
    this.initDataFetchedAt = 0;
    this.initRefreshInFlight = null;
    this.digitalCache.clear();
    this.digitalFetchedAt = 0;
    this.digitalRefreshInFlight = null;
    this.cfdCache.clear();
    this.cfdFetchedAt = 0;
    this.cfdRefreshInFlight = null;
    this.lastTimeSyncAt = 0;
    this.serverTimeOffsetMs = 0;
    for (const w of this.orderWaiters.values()) {
      clearTimeout(w.timer);
    }
    this.orderWaiters.clear();
    for (const w of this.forexOrderWaiters.values()) {
      clearTimeout(w.timer);
    }
    this.forexOrderWaiters.clear();
    for (const w of this.forexCloseWaiters.values()) {
      clearTimeout(w.timer);
    }
    this.forexCloseWaiters.clear();
    if (this.cfdWaiter) {
      clearTimeout(this.cfdWaiter.timer);
      this.cfdWaiter = null;
    }
    if (this.forexPositionsWaiter) {
      clearTimeout(this.forexPositionsWaiter.timer);
      this.forexPositionsWaiter = null;
    }
    for (const w of this.optionPositionsWaiters.values()) {
      clearTimeout(w.timer);
      w.resolve([]);
    }
    this.optionPositionsWaiters.clear();
    for (const w of this.historyPositionsWaiters.values()) {
      clearTimeout(w.timer);
      w.resolve([]);
    }
    this.historyPositionsWaiters.clear();
    for (const w of this.betInfoWaiters.values()) {
      clearTimeout(w.timer);
      w.resolve(null);
    }
    this.betInfoWaiters.clear();
    for (const w of this.betInfoPositionWaiters.values()) {
      clearTimeout(w.timer);
      w.resolve(null);
    }
    this.betInfoPositionWaiters.clear();
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.close();
      } catch {
        // ignore close errors
      }
      this.ws = null;
    }
    this.ssid = null;
    this.userId = null;
    this.balances = [];
    this.activeBalanceId = null;
    this.setStatus('DISCONNECTED');
  }

  private setStatus(next: ConnectionStatus): void {
    this.status = next;
    this.emit('status', next);
  }

  private openSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.ws) {
        try {
          this.ws.removeAllListeners();
          this.ws.close();
        } catch {
          // ignore
        }
      }

      const ws = new WebSocket(this.wsUrl, {
        headers: {
          Origin: this.wsOrigin,
          'User-Agent': BROWSER_USER_AGENT,
        },
      });
      this.ws = ws;

      let settled = false;
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`Tempo limite esgotado ao ligar ao WebSocket da ${this.brokerLabel}.`));
        }
      }, 12000);

      ws.on('open', () => {
        this.lastIncomingMessageAt = Date.now();
        if (this.livenessTimer) {
          clearInterval(this.livenessTimer);
          this.livenessTimer = null;
        }
        this.livenessTimer = setInterval(() => {
          if (this.manualClose || this.ws !== ws) return;
          if (ws.readyState !== WebSocket.OPEN) return;
          const silentMs = Date.now() - this.lastIncomingMessageAt;
          if (silentMs > 40_000) {
            this.emit(
              'brokerError',
              `WebSocket ${this.brokerLabel} sem resposta há ${Math.round(silentMs / 1000)}s — a forçar reconexão.`,
            );
            try {
              ws.terminate();
            } catch {
              try {
                ws.close();
              } catch {
                // ignore
              }
            }
            return;
          }
          if (silentMs > 18_000 && this.status === 'CONNECTED') {
            try {
              this.sendRaw(
                'sendMessage',
                { name: 'get-balances', version: '1.0' },
                this.nextRequestId('keepalive'),
              );
            } catch {
              // ignore keepalive send error
            }
          }
        }, 10_000);

        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          resolve();
        }
      });

      ws.on('message', (raw) => {
        this.lastIncomingMessageAt = Date.now();
        this.handleMessage(raw.toString());
      });

      ws.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error(`Erro WebSocket ${this.brokerLabel}: ${err.message}`));
        } else {
          this.emit('brokerError', err.message);
        }
      });

      ws.on('close', () => {
        if (this.livenessTimer) {
          clearInterval(this.livenessTimer);
          this.livenessTimer = null;
        }
        for (const [reqId, w] of this.orderWaiters.entries()) {
          clearTimeout(w.timer);
          this.orderWaiters.delete(reqId);
          w.resolve({
            success: false,
            ambiguous: true,
            rejectionReason: `Ligação WebSocket encerrada antes da confirmação da ordem na ${this.brokerLabel}.`,
            rejectionCategory: 'COMMUNICATION_ERROR',
            activeIdUsed: w.activeIdUsed,
            modality: w.modality,
          });
        }
        for (const [idKey, w] of this.betInfoWaiters.entries()) {
          clearTimeout(w.timer);
          this.betInfoWaiters.delete(idKey);
          w.resolve(null);
        }
        for (const [idKey, w] of this.betInfoPositionWaiters.entries()) {
          clearTimeout(w.timer);
          this.betInfoPositionWaiters.delete(idKey);
          w.resolve(null);
        }
        for (const [reqKey, w] of this.optionPositionsWaiters.entries()) {
          clearTimeout(w.timer);
          this.optionPositionsWaiters.delete(reqKey);
          w.resolve([]);
        }
        for (const [reqKey, w] of this.historyPositionsWaiters.entries()) {
          clearTimeout(w.timer);
          this.historyPositionsWaiters.delete(reqKey);
          w.resolve([]);
        }
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error(`Ligação WebSocket encerrada pela ${this.brokerLabel} antes da autenticação.`));
          return;
        }
        if (!this.manualClose && this.ssid) {
          this.scheduleReconnect();
        } else {
          this.setStatus('DISCONNECTED');
        }
      });
    });
  }

  private scheduleReconnect(): void {
    if (this.manualClose || !this.ssid || this.reconnectTimer) return;
    this.setStatus('RECONNECTING');
    this.reconnectAttempts += 1;
    const delayMs = Math.min(30000, 1500 * Math.pow(2, Math.min(this.reconnectAttempts - 1, 4)));
    this.emit('reconnecting', { attempt: this.reconnectAttempts, delayMs });

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.manualClose || !this.ssid) return;
      try {
        await this.openSocket();
        const profile = await this.sendSsidAndAwaitProfile(this.ssid);
        this.balances = profile.balances;
        this.selectBalanceForMode(this.accountMode, this.activeBalanceId ?? undefined);
        this.setStatus('CONNECTED');
        this.reconnectAttempts = 0;
        this.subscribePortfolioChanges();
        for (const key of this.subscribedCandles) {
          const [activeIdStr, sizeStr] = key.split(':');
          this.sendRaw('subscribeMessage', {
            name: 'candle-generated',
            params: {
              routingFilters: {
                active_id: activeIdStr,
                size: Number(sizeStr),
              },
            },
          });
        }
        this.emit('reconnected');
      } catch (err) {
        this.emit('brokerError', err instanceof Error ? err.message : String(err));
        this.scheduleReconnect();
      }
    }, delayMs);
  }

  private nextRequestId(prefix = 'req'): string {
    this.requestSeq += 1;
    return `${prefix}_${this.requestSeq}`;
  }

  private sendRaw(name: string, msg: unknown, requestId = ''): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Ligação WebSocket com a IQ Option não está aberta.');
    }
    this.ws.send(JSON.stringify({ name, msg, request_id: requestId }));
  }

  private sendSsidAndAwaitProfile(ssid: string): Promise<{
    balances: BrokerBalance[];
    email: string;
    name: string;
  }> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.profileWaiter = null;
        reject(new Error('Sessão SSID inválida, expirada ou rejeitada pela IQ Option.'));
      }, 10000);

      this.profileWaiter = { resolve, reject, timer };
      this.sendRaw('ssid', ssid, '');
    });
  }

  private selectBalanceForMode(mode: AccountMode, preferredBalanceId?: number): void {
    const targetType = mode === 'REAL' ? 1 : mode === 'TOURNAMENT' ? 2 : 4;
    const match =
      (preferredBalanceId !== undefined
        ? this.balances.find((b) => b.mode === mode && b.id === preferredBalanceId)
        : undefined) ??
      this.balances.find((b) => b.type === targetType) ??
      this.balances[0];
    if (match) {
      this.activeBalanceId = match.id;
      this.accountMode = match.mode;
    }
  }

  switchAccountMode(mode: AccountMode, balanceId?: number): BrokerBalance {
    const targetType = mode === 'REAL' ? 1 : mode === 'TOURNAMENT' ? 2 : 4;
    const found =
      balanceId !== undefined
        ? this.balances.find((b) => b.type === targetType && b.id === balanceId)
        : this.balances.find((b) => b.type === targetType);
    if (!found) {
      if (mode === 'TOURNAMENT') {
        throw new Error(
          'Nenhuma conta de torneio inscrita encontrada no perfil da IQ Option. Inscreva-se num torneio na corretora primeiro.',
        );
      }
      throw new Error(`Conta ${mode} não encontrada no perfil da IQ Option.`);
    }
    if (this.activeBalanceId !== null && this.ws?.readyState === WebSocket.OPEN) {
      this.togglePortfolioSubscription('unsubscribeMessage', this.activeBalanceId);
    }
    this.activeBalanceId = found.id;
    this.accountMode = mode;
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.togglePortfolioSubscription('subscribeMessage', found.id);
    }
    this.emit('balancesUpdated', this.balances);
    return found;
  }

  async refreshBalances(): Promise<BrokerBalance[]> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return this.balances;
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.balancesWaiter = null;
        resolve(this.balances);
      }, 5000);
      this.balancesWaiter = {
        resolve: (b) => resolve(b),
        reject: () => resolve(this.balances),
        timer,
      };
      this.sendRaw('sendMessage', { name: 'get-balances', version: '1.0' }, this.nextRequestId('bal'));
    });
  }

  async resetPracticeBalance(): Promise<void> {
    this.sendRaw('sendMessage', { name: 'reset-training-balance', version: '2.0' }, this.nextRequestId('rst'));
    setTimeout(() => {
      void this.refreshBalances();
    }, 1000);
  }

  private fetchInitializationDataInternal(): Promise<{ ok: boolean; assets: AssetMarketInfo[] }> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.resolve({ ok: false, assets: this.getCachedAssets() });
    }
    if (this.initRefreshInFlight) {
      return this.initRefreshInFlight;
    }

    const promise = new Promise<{ ok: boolean; assets: AssetMarketInfo[] }>((resolve) => {
      const timer = setTimeout(() => {
        this.initDataWaiter = null;
        this.initRefreshInFlight = null;
        resolve({ ok: false, assets: this.getCachedAssets() });
      }, 7000);

      this.initDataWaiter = {
        resolve: (assets) => {
          this.initRefreshInFlight = null;
          resolve({ ok: true, assets });
        },
        reject: () => {
          this.initRefreshInFlight = null;
          resolve({ ok: false, assets: this.getCachedAssets() });
        },
        timer,
      };

      try {
        this.sendRaw(
          'sendMessage',
          { name: 'get-initialization-data', version: '3.0', body: {} },
          this.nextRequestId('init'),
        );
      } catch {
        clearTimeout(timer);
        this.initDataWaiter = null;
        this.initRefreshInFlight = null;
        resolve({ ok: false, assets: this.getCachedAssets() });
      }
    });

    this.initRefreshInFlight = promise;
    return promise;
  }

  private resolveActiveByName(assetName: string): ActiveDefinition | undefined {
    const clean = normalizeIQSymbol(assetName);
    return (
      ACTIVE_BY_NAME.get(assetName) ??
      ACTIVE_BY_NAME.get(clean) ??
      this.dynamicActivesByName.get(assetName) ??
      this.dynamicActivesByName.get(clean)
    );
  }

  private resolveActiveById(activeId: number): ActiveDefinition | undefined {
    return ACTIVE_BY_ID.get(activeId) ?? this.dynamicActivesById.get(activeId);
  }

  private registerDynamicActive(id: number, rawName: string): ActiveDefinition | null {
    const clean = normalizeIQSymbol(rawName);
    if (!clean || !Number.isFinite(id) || id <= 0) return null;
    const existingByName = ACTIVE_BY_NAME.get(clean) ?? this.dynamicActivesByName.get(clean);
    if (existingByName) return existingByName;
    const def: ActiveDefinition = {
      id,
      name: clean,
      category: inferIQCategory(clean),
    };
    this.dynamicActivesByName.set(clean, def);
    if (!ACTIVE_BY_ID.has(id)) {
      this.dynamicActivesById.set(id, def);
    }
    return def;
  }

  private getActiveCooldown(assetName: string, modality: 'turbo' | 'binary' | 'digital'): ModalityCooldownEntry | null {
    const key = `${assetName}:${modality}`;
    const entry = this.modalityCooldowns.get(key);
    if (!entry) return null;
    if (Date.now() >= entry.until) {
      this.modalityCooldowns.delete(key);
      return null;
    }
    return entry;
  }

  private setModalityCooldown(
    assetName: string,
    modality: 'turbo' | 'binary' | 'digital',
    reason: string,
    category: RejectionCategory = 'ASSET_UNAVAILABLE',
  ): void {
    this.modalityCooldowns.set(`${assetName}:${modality}`, {
      until: Date.now() + MODALITY_COOLDOWN_MS,
      reason,
      category,
    });
  }

  private isScheduleOpen(scheduleRaw: unknown): { hasSchedule: boolean; openNow: boolean } {
    if (!Array.isArray(scheduleRaw) || scheduleRaw.length === 0) {
      return { hasSchedule: false, openNow: true };
    }
    const nowSec = this.getServerTimestampSec();
    let validSlots = 0;
    let openNow = false;
    const toEpochSec = (val: unknown): number => {
      const n = Number(val ?? 0);
      if (!Number.isFinite(n) || n <= 0) return 0;
      return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
    };
    for (const slot of scheduleRaw) {
      let from = 0;
      let to = 0;
      if (Array.isArray(slot) && slot.length >= 2) {
        from = toEpochSec(slot[0]);
        to = toEpochSec(slot[1]);
      } else if (slot && typeof slot === 'object') {
        const s = slot as Record<string, unknown>;
        from = toEpochSec(s.open ?? s.from ?? s.start);
        to = toEpochSec(s.close ?? s.to ?? s.end);
      }
      if (from > 1_000_000_000 && to > from) {
        validSlots += 1;
        if (nowSec >= from && nowSec <= to) {
          openNow = true;
        }
      }
    }
    if (validSlots === 0) {
      return { hasSchedule: false, openNow: true };
    }
    return { hasSchedule: true, openNow };
  }

  async refreshInitializationData(force = false): Promise<AssetMarketInfo[]> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return this.getCachedAssets();
    }
    if (
      !force &&
      this.initAssetsCache.size > 0 &&
      Date.now() - this.initDataFetchedAt < 5_000 &&
      Date.now() - this.digitalFetchedAt < 10_000
    ) {
      return this.getCachedAssets();
    }
    const [res] = await Promise.all([
      this.fetchInitializationDataInternal(),
      force || Date.now() - this.digitalFetchedAt > 10_000
        ? this.fetchDigitalUnderlyingListInternal()
        : Promise.resolve({ ok: true, map: this.digitalCache }),
      force || Date.now() - this.cfdFetchedAt > 20_000
        ? this.fetchCfdUnderlyingListInternal()
        : Promise.resolve({ ok: true, map: this.cfdCache }),
    ]);
    return this.initAssetsCache.size > 0 ? this.getCachedAssets() : res.assets;
  }

  private fetchDigitalUnderlyingListInternal(): Promise<{
    ok: boolean;
    map: Map<string, DigitalUnderlyingEntry>;
  }> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.resolve({ ok: false, map: this.digitalCache });
    }
    if (this.digitalRefreshInFlight) {
      return this.digitalRefreshInFlight;
    }

    const promise = new Promise<{ ok: boolean; map: Map<string, DigitalUnderlyingEntry> }>((resolve) => {
      const timer = setTimeout(() => {
        this.digitalWaiter = null;
        this.digitalRefreshInFlight = null;
        resolve({ ok: false, map: this.digitalCache });
      }, 4500);

      this.digitalWaiter = {
        resolve: (map) => {
          this.digitalRefreshInFlight = null;
          resolve({ ok: true, map });
        },
        reject: () => {
          this.digitalRefreshInFlight = null;
          resolve({ ok: false, map: this.digitalCache });
        },
        timer,
      };

      try {
        this.sendRaw(
          'sendMessage',
          { name: 'get-underlying-list', version: '2.0', body: { type: 'digital-option' } },
          this.nextRequestId('dig'),
        );
      } catch {
        clearTimeout(timer);
        this.digitalWaiter = null;
        this.digitalRefreshInFlight = null;
        resolve({ ok: false, map: this.digitalCache });
      }
    });

    this.digitalRefreshInFlight = promise;
    return promise;
  }

  private fetchCfdUnderlyingListInternal(): Promise<{
    ok: boolean;
    map: Map<string, CfdAvailabilityCheck>;
  }> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.resolve({ ok: false, map: this.cfdCache });
    }
    if (this.cfdRefreshInFlight) {
      return this.cfdRefreshInFlight;
    }

    const promise = new Promise<{ ok: boolean; map: Map<string, CfdAvailabilityCheck> }>((resolve) => {
      const timer = setTimeout(() => {
        this.cfdWaiter = null;
        this.cfdRefreshInFlight = null;
        resolve({ ok: false, map: this.cfdCache });
      }, 4500);

      this.cfdWaiter = {
        resolve: (map) => {
          this.cfdRefreshInFlight = null;
          resolve({ ok: true, map });
        },
        reject: () => {
          this.cfdRefreshInFlight = null;
          resolve({ ok: false, map: this.cfdCache });
        },
        timer,
      };

      try {
        this.sendRaw(
          'sendMessage',
          { name: 'get-underlying-list', version: '2.0', body: { type: 'forex' } },
          this.nextRequestId('cfd'),
        );
      } catch {
        clearTimeout(timer);
        this.cfdWaiter = null;
        this.cfdRefreshInFlight = null;
        resolve({ ok: false, map: this.cfdCache });
      }
    });

    this.cfdRefreshInFlight = promise;
    return promise;
  }

  private evaluateCachedAssetAvailability(
    asset: string,
    durationMinutes: number,
    allowDigitalFallback = true,
    amount?: number,
  ): AssetAvailabilityCheck {
    const now = Date.now();
    const cleanAsset = normalizeIQSymbol(asset);
    if (this.status !== 'CONNECTED' || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return {
        asset: cleanAsset,
        available: false,
        status: 'UNKNOWN',
        reason: 'Sessão WebSocket com a IQ Option desconectada para validar o ativo.',
        rejectionCategory: 'SESSION_DISCONNECTED',
        optionType: 'unknown',
        payoutPercent: null,
        checkedAt: now,
      };
    }

    if (!this.activeBalanceId) {
      return {
        asset: cleanAsset,
        available: false,
        status: 'UNKNOWN',
        reason: 'Sessão IQ Option sem saldo ativo autenticado.',
        rejectionCategory: 'SESSION_DISCONNECTED',
        optionType: 'unknown',
        payoutPercent: null,
        checkedAt: now,
      };
    }

    if (this.lastTimeSyncAt > 0 && now - this.lastTimeSyncAt > TIMESYNC_HARD_STALE_MS) {
      return {
        asset: cleanAsset,
        available: false,
        status: 'UNKNOWN',
        reason: `Sincronização horária (timeSync) com a IQ Option desatualizada há ${Math.round((now - this.lastTimeSyncAt) / 1000)}s.`,
        rejectionCategory: 'COMMUNICATION_ERROR',
        optionType: 'unknown',
        payoutPercent: null,
        checkedAt: now,
      };
    }

    const info =
      this.initAssetsCache.get(asset) ??
      this.initAssetsCache.get(cleanAsset);
    const activeDef = this.resolveActiveByName(cleanAsset);
    if (!activeDef && !info) {
      return {
        asset: cleanAsset,
        available: false,
        status: 'UNKNOWN',
        reason: `Ativo ${cleanAsset} não reconhecido na IQ Option.`,
        rejectionCategory: 'ASSET_UNAVAILABLE',
        optionType: 'unknown',
        payoutPercent: null,
        checkedAt: now,
      };
    }

    if (
      (this.initAssetsCache.size === 0 || this.initDataFetchedAt === 0) &&
      this.digitalFetchedAt === 0
    ) {
      return {
        asset: cleanAsset,
        available: false,
        status: 'UNKNOWN',
        reason: `A IQ Option ainda não forneceu dados de disponibilidade para ${cleanAsset} (estado desconhecido).`,
        rejectionCategory: 'COMMUNICATION_ERROR',
        optionType: 'unknown',
        payoutPercent: null,
        checkedAt: now,
      };
    }

    const latestFetch = Math.max(this.initDataFetchedAt, this.digitalFetchedAt);
    if (latestFetch === 0 || now - latestFetch > ASSET_AVAILABILITY_HARD_STALE_MS) {
      return {
        asset: cleanAsset,
        available: false,
        status: 'UNKNOWN',
        reason: `Dados de mercado de ${cleanAsset} desatualizados na IQ Option (${Math.round((now - latestFetch) / 1000)}s sem atualização).`,
        rejectionCategory: 'COMMUNICATION_ERROR',
        optionType: 'unknown',
        payoutPercent: null,
        checkedAt: now,
      };
    }

    if (!info || info.availabilityStatus === 'UNKNOWN') {
      return {
        asset: cleanAsset,
        available: false,
        status: 'UNKNOWN',
        reason:
          info?.availabilityReason ||
          `A IQ Option não forneceu estado de disponibilidade para ${cleanAsset} (estado desconhecido).`,
        rejectionCategory: 'ASSET_UNAVAILABLE',
        optionType: 'unknown',
        payoutPercent: null,
        checkedAt: now,
        assetInfo: info,
      };
    }

    const serverNowSec = this.getServerTimestampSec();
    const rawTurboDeadtime = info.turboDeadtimeSeconds ?? (info.deadtimeSeconds !== null && info.deadtimeSeconds !== undefined && info.deadtimeSeconds <= 55 ? info.deadtimeSeconds : 30);
    const turboDeadtimeSec = Math.min(55, Math.max(5, rawTurboDeadtime));
    const binaryDeadtimeSec = info.binaryDeadtimeSeconds ?? 300;
    const requiredType: 'turbo' | 'binary' = durationMinutes <= 5 ? 'turbo' : 'binary';

    const validateStakeAndBalance = (
      selectedModality: 'turbo' | 'binary' | 'digital',
      minAllowed: number | null,
      maxAllowed: number | null,
    ): { ok: boolean; reason?: string; category?: RejectionCategory } => {
      if (amount !== undefined) {
        if (!Number.isFinite(amount) || amount <= 0) {
          return {
            ok: false,
            reason: `Valor da entrada inválido (${amount}) para ${cleanAsset}.`,
            category: 'INVALID_AMOUNT',
          };
        }
        const effectiveMin = minAllowed ?? 1;
        if (Math.abs(amount - Number(amount.toFixed(2))) > 1e-6) {
          return {
            ok: false,
            reason: `Valor ${amount} excede a precisão monetária permitida (incremento mínimo 0.01) para ${cleanAsset} em ${selectedModality}. Mín: ${effectiveMin.toFixed(2)}${maxAllowed !== null ? ` · Máx: ${maxAllowed.toFixed(2)}` : ''}. Valor não foi alterado automaticamente.`,
            category: 'INVALID_AMOUNT',
          };
        }
        if (amount < effectiveMin) {
          return {
            ok: false,
            reason: `Valor ${amount.toFixed(2)} abaixo do mínimo permitido (${effectiveMin.toFixed(2)}) para ${cleanAsset} em ${selectedModality}${maxAllowed !== null ? ` · Máx: ${maxAllowed.toFixed(2)}` : ''} · Incremento: 0.01. Valor não foi alterado automaticamente.`,
            category: 'INVALID_AMOUNT',
          };
        }
        if (maxAllowed !== null && amount > maxAllowed) {
          return {
            ok: false,
            reason: `Valor ${amount.toFixed(2)} acima do máximo permitido (${maxAllowed.toFixed(2)}) para ${cleanAsset} em ${selectedModality} · Mín: ${effectiveMin.toFixed(2)} · Incremento: 0.01. Valor não foi alterado automaticamente.`,
            category: 'INVALID_AMOUNT',
          };
        }
        const activeBal = this.getActiveBalance();
        if (activeBal && Number.isFinite(activeBal.amount) && amount > activeBal.amount) {
          return {
            ok: false,
            reason: `Saldo insuficiente na conta ${activeBal.mode} (${activeBal.amount.toFixed(2)} ${activeBal.currency}) para entrada de ${amount.toFixed(2)}.`,
            category: 'INSUFFICIENT_BALANCE',
          };
        }
      }
      return { ok: true };
    };

    const schedules = this.assetSchedules.get(cleanAsset);
    const turboCooldown = this.getActiveCooldown(cleanAsset, 'turbo');
    const binaryCooldown = this.getActiveCooldown(cleanAsset, 'binary');
    const digitalCooldown = this.getActiveCooldown(cleanAsset, 'digital');

    const turboScheduleOpen = schedules?.turbo ? this.isScheduleOpen(schedules.turbo).openNow : true;
    const binaryScheduleOpen = schedules?.binary ? this.isScheduleOpen(schedules.binary).openNow : true;
    const digitalScheduleOpen = schedules?.digital ? this.isScheduleOpen(schedules.digital).openNow : true;

    const turboActuallyOpen = info.turboOpen === true && !turboCooldown && turboScheduleOpen;
    const binaryActuallyOpen = info.binaryOpen === true && !binaryCooldown && binaryScheduleOpen;
    const digitalActuallyOpen = info.digitalOpen === true && !digitalCooldown && digitalScheduleOpen;

    const turboSupportedExps =
      info.turboSupportedExpirations !== undefined
        ? info.turboSupportedExpirations
        : info.supportedExpirations && info.supportedExpirations.length > 0
          ? info.supportedExpirations.filter((m) => m <= 5)
          : [1, 2, 3, 4, 5];
    const binarySupportedExps =
      info.binarySupportedExpirations && info.binarySupportedExpirations.length > 0
        ? info.binarySupportedExpirations
        : [15, 30, 45, 60];
    const digitalSupportedExps =
      info.digitalSupportedExpirations && info.digitalSupportedExpirations.length > 0
        ? info.digitalSupportedExpirations
        : [1, 5, 15];

    const turboSupportsRequested = turboSupportedExps.includes(durationMinutes);
    const binarySupportsRequested = binarySupportedExps.includes(durationMinutes);
    const digitalSupportsRequested = digitalSupportedExps.includes(durationMinutes);

    if (requiredType === 'turbo' && turboActuallyOpen && turboSupportsRequested) {
      const turboPayout = info.turboPayoutPercent ?? info.payoutPercent;
      if (turboPayout !== null && turboPayout <= 0) {
        return {
          asset: cleanAsset,
          available: false,
          status: 'UNAVAILABLE',
          reason: `ATIVO SUSPENSO: payout Turbo de ${cleanAsset} encontra-se a 0% neste momento.`,
          rejectionCategory: 'ASSET_SUSPENDED',
          optionType: 'turbo',
          payoutPercent: turboPayout,
          checkedAt: now,
          activeId: info.turboActiveId ?? info.id,
          assetInfo: info,
        };
      }
      const effectiveDeadtime = Math.min(58, turboDeadtimeSec + 3);
      const { expTimestamp, optionTypeId } = computeExpirationTime(
        serverNowSec,
        durationMinutes,
        effectiveDeadtime,
      );
      if (
        optionTypeId !== 3 ||
        !Number.isFinite(expTimestamp) ||
        expTimestamp - serverNowSec <= turboDeadtimeSec + 2
      ) {
        return {
          asset: cleanAsset,
          available: false,
          status: 'UNAVAILABLE',
          reason: `JANELA DE ENTRADA EXPIRADA em ${cleanAsset}: tempo restante insuficiente antes do encerramento Turbo (${durationMinutes} min · cutoff ${turboDeadtimeSec}s).`,
          rejectionCategory: 'ENTRY_WINDOW_EXPIRED',
          optionType: 'turbo',
          payoutPercent: turboPayout,
          checkedAt: now,
          activeId: info.turboActiveId ?? info.id,
          deadtimeSeconds: turboDeadtimeSec,
          supportedExpirations: turboSupportedExps,
          assetInfo: info,
        };
      }

      const minAmt = info.turboMinAmount ?? info.minAmount ?? 1;
      const maxAmt = info.turboMaxAmount ?? info.maxAmount ?? null;
      const stakeCheck = validateStakeAndBalance('turbo', minAmt, maxAmt);
      if (!stakeCheck.ok) {
        return {
          asset: cleanAsset,
          available: false,
          status: 'UNAVAILABLE',
          reason: stakeCheck.reason!,
          rejectionCategory: stakeCheck.category,
          optionType: 'turbo',
          payoutPercent: info.turboPayoutPercent ?? info.payoutPercent,
          checkedAt: now,
          activeId: info.turboActiveId ?? info.id,
          minAmount: minAmt,
          maxAmount: maxAmt,
          deadtimeSeconds: turboDeadtimeSec,
          supportedExpirations: turboSupportedExps,
          assetInfo: info,
        };
      }

      return {
        asset: cleanAsset,
        available: true,
        status: 'AVAILABLE',
        reason: `Ativo ${cleanAsset} disponível em Turbo (${durationMinutes} min, ID ${info.turboActiveId ?? info.id}).`,
        optionType: 'turbo',
        payoutPercent: info.turboPayoutPercent ?? info.payoutPercent,
        checkedAt: now,
        activeId: info.turboActiveId ?? info.id,
        minAmount: minAmt,
        maxAmount: maxAmt,
        deadtimeSeconds: turboDeadtimeSec,
        supportedExpirations: turboSupportedExps,
        assetInfo: info,
      };
    }

    if (requiredType === 'binary' && binaryActuallyOpen && binarySupportsRequested) {
      const { expTimestamp, optionTypeId } = computeExpirationTime(
        serverNowSec,
        durationMinutes,
        binaryDeadtimeSec,
      );
      if (optionTypeId !== 1 || !Number.isFinite(expTimestamp) || expTimestamp - serverNowSec <= binaryDeadtimeSec) {
        return {
          asset: cleanAsset,
          available: false,
          status: 'UNAVAILABLE',
          reason: `JANELA DE ENTRADA EXPIRADA em ${cleanAsset}: tempo restante insuficiente para Binárias (${durationMinutes} min · cutoff ${binaryDeadtimeSec}s).`,
          rejectionCategory: 'ENTRY_WINDOW_EXPIRED',
          optionType: 'binary',
          payoutPercent: info.binaryPayoutPercent ?? info.payoutPercent,
          checkedAt: now,
          activeId: info.binaryActiveId ?? info.id,
          supportedExpirations: binarySupportedExps,
          deadtimeSeconds: binaryDeadtimeSec,
          assetInfo: info,
        };
      }
      const minAmt = info.binaryMinAmount ?? info.minAmount ?? 1;
      const maxAmt = info.binaryMaxAmount ?? info.maxAmount ?? null;
      const stakeCheck = validateStakeAndBalance('binary', minAmt, maxAmt);
      if (!stakeCheck.ok) {
        return {
          asset: cleanAsset,
          available: false,
          status: 'UNAVAILABLE',
          reason: stakeCheck.reason!,
          rejectionCategory: stakeCheck.category,
          optionType: 'binary',
          payoutPercent: info.binaryPayoutPercent ?? info.payoutPercent,
          checkedAt: now,
          activeId: info.binaryActiveId ?? info.id,
          minAmount: minAmt,
          maxAmount: maxAmt,
          deadtimeSeconds: binaryDeadtimeSec,
          supportedExpirations: binarySupportedExps,
          assetInfo: info,
        };
      }
      return {
        asset: cleanAsset,
        available: true,
        status: 'AVAILABLE',
        reason: `Ativo ${cleanAsset} disponível em Binárias (${durationMinutes} min, ID ${info.binaryActiveId ?? info.id}).`,
        optionType: 'binary',
        payoutPercent: info.binaryPayoutPercent ?? info.payoutPercent,
        checkedAt: now,
        activeId: info.binaryActiveId ?? info.id,
        minAmount: minAmt,
        maxAmount: maxAmt,
        deadtimeSeconds: binaryDeadtimeSec,
        supportedExpirations: binarySupportedExps,
        assetInfo: info,
      };
    }

    if (allowDigitalFallback && digitalActuallyOpen && digitalSupportsRequested) {
      const digEntry = this.digitalCache.get(cleanAsset);
      const minAmt = digEntry?.minAmount ?? info.minAmount ?? 1;
      const maxAmt = digEntry?.maxAmount ?? info.maxAmount ?? null;
      const stakeCheck = validateStakeAndBalance('digital', minAmt, maxAmt);
      if (!stakeCheck.ok) {
        return {
          asset: cleanAsset,
          available: false,
          status: 'UNAVAILABLE',
          reason: stakeCheck.reason!,
          rejectionCategory: stakeCheck.category,
          optionType: 'digital',
          payoutPercent: info.digitalPayoutPercent ?? info.payoutPercent,
          checkedAt: now,
          activeId: info.digitalActiveId ?? digEntry?.activeId ?? info.id,
          minAmount: minAmt,
          maxAmount: maxAmt,
          supportedExpirations: digitalSupportedExps,
          assetInfo: info,
        };
      }

      return {
        asset: cleanAsset,
        available: true,
        status: 'AVAILABLE',
        reason: `Ativo ${cleanAsset} disponível em Opções Digitais (${durationMinutes} min, ID ${info.digitalActiveId ?? info.id}).`,
        optionType: 'digital',
        payoutPercent: info.digitalPayoutPercent ?? info.payoutPercent,
        checkedAt: now,
        activeId: info.digitalActiveId ?? info.id,
        minAmount: minAmt,
        maxAmount: maxAmt,
        supportedExpirations: digitalSupportedExps,
        assetInfo: info,
      };
    }

    // Specific cooldown diagnostics
    if (requiredType === 'turbo' && turboCooldown) {
      const remSec = Math.max(1, Math.ceil((turboCooldown.until - now) / 1000));
      return {
        asset: cleanAsset,
        available: false,
        status: 'UNAVAILABLE',
        reason: `${turboCooldown.category === 'DEADTIME_ACTIVE' ? 'DEADTIME ATIVO' : 'ATIVO SUSPENSO'} em ${cleanAsset} (Turbo em pausa por ${remSec}s): ${turboCooldown.reason}`,
        rejectionCategory: turboCooldown.category,
        optionType: 'closed',
        payoutPercent: null,
        checkedAt: now,
        assetInfo: info,
      };
    }

    if (requiredType === 'binary' && binaryCooldown) {
      const remSec = Math.max(1, Math.ceil((binaryCooldown.until - now) / 1000));
      return {
        asset: cleanAsset,
        available: false,
        status: 'UNAVAILABLE',
        reason: `${binaryCooldown.category === 'DEADTIME_ACTIVE' ? 'DEADTIME ATIVO' : 'ATIVO SUSPENSO'} em ${cleanAsset} (Binárias em pausa por ${remSec}s): ${binaryCooldown.reason}`,
        rejectionCategory: binaryCooldown.category,
        optionType: 'closed',
        payoutPercent: null,
        checkedAt: now,
        assetInfo: info,
      };
    }

    if (
      info.turboOpen === false ||
      info.binaryOpen === false ||
      info.digitalOpen === false ||
      info.turboOpen === true ||
      info.binaryOpen === true ||
      info.digitalOpen === true ||
      !turboScheduleOpen ||
      !binaryScheduleOpen
    ) {
      // Check unsupported expiration across open modalities
      const alternativeExps: string[] = [];
      if (turboActuallyOpen && turboSupportedExps.length > 0) {
        alternativeExps.push(`Turbo: ${turboSupportedExps.join(', ')} min`);
      }
      if (binaryActuallyOpen && binarySupportedExps.length > 0) {
        alternativeExps.push(`Binárias: ${binarySupportedExps.join(', ')} min`);
      }
      if (digitalActuallyOpen && digitalSupportedExps.length > 0) {
        alternativeExps.push(`Digital: ${digitalSupportedExps.join(', ')} min`);
      }

      if (alternativeExps.length > 0) {
        const unionSupported = Array.from(
          new Set([
            ...(turboActuallyOpen ? turboSupportedExps : []),
            ...(binaryActuallyOpen ? binarySupportedExps : []),
            ...(digitalActuallyOpen ? digitalSupportedExps : []),
          ]),
        ).sort((a, b) => a - b);
        return {
          asset: cleanAsset,
          available: false,
          status: 'UNAVAILABLE',
          reason: `EXPIRAÇÃO NÃO SUPORTADA em ${cleanAsset}: duração ${durationMinutes} min incompatível; expirações disponíveis na corretora: ${alternativeExps.join(' | ')}.`,
          rejectionCategory: 'UNSUPPORTED_EXPIRATION',
          optionType: 'closed',
          payoutPercent: null,
          checkedAt: now,
          supportedExpirations: unionSupported,
          assetInfo: info,
        };
      }

      // Distinguish schedule/closed vs suspended
      if ((!turboScheduleOpen && requiredType === 'turbo') || (!binaryScheduleOpen && requiredType === 'binary')) {
        return {
          asset: cleanAsset,
          available: false,
          status: 'UNAVAILABLE',
          reason: `ATIVO FECHADO em ${cleanAsset}: fora do horário de negociação ${requiredType === 'turbo' ? 'Turbo' : 'Binárias'} da IQ Option.`,
          rejectionCategory: 'ASSET_CLOSED',
          optionType: 'closed',
          payoutPercent: null,
          checkedAt: now,
          assetInfo: info,
        };
      }

      const isSuspended =
        (requiredType === 'turbo' && info.turboStatus === 'SUSPENDED') ||
        (requiredType === 'binary' && info.binaryStatus === 'SUSPENDED') ||
        info.turboStatus === 'SUSPENDED' ||
        info.binaryStatus === 'SUSPENDED' ||
        info.digitalStatus === 'SUSPENDED';

      if (isSuspended) {
        return {
          asset: cleanAsset,
          available: false,
          status: 'UNAVAILABLE',
          reason: `ATIVO SUSPENSO em ${cleanAsset}: instrumento temporariamente suspenso pela IQ Option.`,
          rejectionCategory: 'ASSET_SUSPENDED',
          optionType: 'closed',
          payoutPercent: null,
          checkedAt: now,
          assetInfo: info,
        };
      }

      return {
        asset: cleanAsset,
        available: false,
        status: 'UNAVAILABLE',
        reason: `ATIVO FECHADO em ${cleanAsset}: mercado fechado na IQ Option para expiração de ${durationMinutes} min.`,
        rejectionCategory: 'ASSET_CLOSED',
        optionType: 'closed',
        payoutPercent: null,
        checkedAt: now,
        assetInfo: info,
      };
    }

    return {
      asset: cleanAsset,
      available: false,
      status: 'UNKNOWN',
      reason: `Sem confirmação da IQ Option para ${cleanAsset} em ${durationMinutes} min (estado desconhecido).`,
      rejectionCategory: 'COMMUNICATION_ERROR',
      optionType: 'unknown',
      payoutPercent: null,
      checkedAt: now,
      assetInfo: info,
    };
  }

  async verifyAssetAvailability(
    asset: string,
    durationMinutes: number,
    options?: { forceRefresh?: boolean; allowDigitalFallback?: boolean; amount?: number },
  ): Promise<AssetAvailabilityCheck> {
    const now = Date.now();
    const cleanAsset = normalizeIQSymbol(asset);
    if (this.status !== 'CONNECTED' || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return {
        asset: cleanAsset,
        available: false,
        status: 'UNKNOWN',
        reason: 'Ligação WebSocket com a IQ Option indisponível para validar o ativo.',
        rejectionCategory: 'SESSION_DISCONNECTED',
        optionType: 'unknown',
        payoutPercent: null,
        checkedAt: now,
      };
    }

    const needsRefresh =
      Boolean(options?.forceRefresh) ||
      this.initAssetsCache.size === 0 ||
      this.initDataFetchedAt === 0 ||
      now - this.initDataFetchedAt > ASSET_AVAILABILITY_TTL_MS ||
      now - this.digitalFetchedAt > ASSET_AVAILABILITY_TTL_MS;

    if (needsRefresh) {
      const [initRes, digRes] = await Promise.all([
        this.fetchInitializationDataInternal(),
        this.fetchDigitalUnderlyingListInternal(),
      ]);
      if (options?.forceRefresh && !initRes.ok && !digRes.ok) {
        return {
          asset: cleanAsset,
          available: false,
          status: 'UNKNOWN',
          reason: `Não foi possível revalidar em tempo real a disponibilidade de ${cleanAsset} na IQ Option (estado desconhecido).`,
          rejectionCategory: 'COMMUNICATION_ERROR',
          optionType: 'unknown',
          payoutPercent: null,
          checkedAt: Date.now(),
        };
      }
    }

    return this.evaluateCachedAssetAvailability(
      cleanAsset,
      durationMinutes,
      options?.allowDigitalFallback ?? true,
      options?.amount,
    );
  }

  markAssetUnavailable(
    asset: string,
    reason: string,
    durationMinutes?: number,
    category: RejectionCategory = 'ASSET_UNAVAILABLE',
  ): void {
    const cleanAsset = normalizeIQSymbol(asset);
    const existing = this.initAssetsCache.get(cleanAsset) ?? this.initAssetsCache.get(asset);
    const activeDef = this.resolveActiveByName(cleanAsset);
    const now = Date.now();

    let turboOpen = existing?.turboOpen;
    let binaryOpen = existing?.binaryOpen;
    let digitalOpen = existing?.digitalOpen;
    if (durationMinutes !== undefined) {
      const guard = this.evaluateCachedAssetAvailability(cleanAsset, durationMinutes, true);
      if (guard.optionType === 'digital') {
        digitalOpen = false;
        this.setModalityCooldown(cleanAsset, 'digital', reason, category);
      } else {
        const modalityDeadtime =
          durationMinutes <= 5
            ? Math.min(55, Math.max(5, existing?.turboDeadtimeSeconds ?? 30))
            : (existing?.binaryDeadtimeSeconds ?? 300);
        const { optionTypeId } = computeExpirationTime(
          this.getServerTimestampSec(),
          durationMinutes,
          modalityDeadtime,
        );
        if (optionTypeId === 3) {
          turboOpen = false;
          this.setModalityCooldown(cleanAsset, 'turbo', reason, category);
        } else {
          binaryOpen = false;
          this.setModalityCooldown(cleanAsset, 'binary', reason, category);
        }
      }
    } else {
      turboOpen = false;
      binaryOpen = false;
      digitalOpen = false;
      this.setModalityCooldown(cleanAsset, 'turbo', reason, category);
      this.setModalityCooldown(cleanAsset, 'binary', reason, category);
      this.setModalityCooldown(cleanAsset, 'digital', reason, category);
    }

    const modalities: MarketModality[] = [];
    if (turboOpen) modalities.push('turbo');
    if (binaryOpen) modalities.push('binary');
    if (digitalOpen) modalities.push('digital');
    if (existing?.cfdSupported) modalities.push('forex');

    const stillOpenOption = Boolean(turboOpen) || Boolean(binaryOpen) || Boolean(digitalOpen);
    const otc = existing?.otc ?? cleanAsset.endsWith('-OTC');
    const updated: AssetMarketInfo = {
      ...(existing ?? {}),
      id: existing?.id ?? activeDef?.id ?? 0,
      name: cleanAsset,
      category: existing?.category ?? activeDef?.category ?? inferIQCategory(cleanAsset),
      isOpen: stillOpenOption,
      payoutPercent: stillOpenOption
        ? turboOpen
          ? (existing?.turboPayoutPercent ?? existing?.payoutPercent ?? null)
          : binaryOpen
            ? (existing?.binaryPayoutPercent ?? existing?.payoutPercent ?? null)
            : (existing?.digitalPayoutPercent ?? existing?.payoutPercent ?? null)
        : null,
      optionType: turboOpen ? 'turbo' : binaryOpen ? 'binary' : digitalOpen ? 'digital' : 'closed',
      availabilityStatus: stillOpenOption ? 'AVAILABLE' : 'UNAVAILABLE',
      availabilityReason: stillOpenOption
        ? `Modalidade recusada em ${cleanAsset} (${reason}); outras modalidades ainda abertas.`
        : reason,
      turboOpen,
      binaryOpen,
      digitalOpen,
      turboPayoutPercent: turboOpen ? (existing?.turboPayoutPercent ?? null) : null,
      binaryPayoutPercent: binaryOpen ? (existing?.binaryPayoutPercent ?? null) : null,
      digitalPayoutPercent: digitalOpen ? (existing?.digitalPayoutPercent ?? null) : null,
      supportedModalities: modalities,
      otc,
      scheduleOpenNow: existing?.scheduleOpenNow,
      isListed: true,
      purchasableNow: stillOpenOption,
      cooldownUntil: Date.now() + MODALITY_COOLDOWN_MS,
      lastRejectionReason: reason,
      binarySupported: stillOpenOption,
      cfdSupported: existing?.cfdSupported,
      cfdAvailabilityStatus: existing?.cfdAvailabilityStatus,
      cfdReason: existing?.cfdReason,
      cfdAvailableLeverages: existing?.cfdAvailableLeverages,
      cfdMinAmount: existing?.cfdMinAmount,
      lastCheckedAt: now,
    };

    this.initAssetsCache.set(cleanAsset, updated);
    this.emit('assetsUpdated', this.getCachedAssets());
  }

  async verifyCfdAvailability(
    asset: string,
    options?: { forceRefresh?: boolean },
  ): Promise<CfdAvailabilityCheck> {
    const now = Date.now();
    const cleanAsset = normalizeIQSymbol(asset);
    if (this.status !== 'CONNECTED' || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return {
        asset: cleanAsset,
        available: false,
        status: 'UNKNOWN',
        reason: 'Ligação WebSocket com a IQ Option indisponível para validar Forex CFD.',
        availableLeverages: [],
        minAmount: null,
        checkedAt: now,
      };
    }

    const needsRefresh =
      Boolean(options?.forceRefresh) ||
      this.cfdFetchedAt === 0 ||
      now - this.cfdFetchedAt > ASSET_AVAILABILITY_TTL_MS;

    if (needsRefresh) {
      const res = await this.fetchCfdUnderlyingListInternal();
      if (options?.forceRefresh && !res.ok) {
        return {
          asset: cleanAsset,
          available: false,
          status: 'UNKNOWN',
          reason: `A IQ Option não confirmou em tempo real a disponibilidade CFD para ${cleanAsset} (estado desconhecido).`,
          availableLeverages: [],
          minAmount: null,
          checkedAt: Date.now(),
        };
      }
    }

    if (this.cfdFetchedAt === 0 || Date.now() - this.cfdFetchedAt > ASSET_AVAILABILITY_HARD_STALE_MS) {
      return {
        asset: cleanAsset,
        available: false,
        status: 'UNKNOWN',
        reason: `Sem confirmação recente da IQ Option sobre instrumentos Forex CFD para ${cleanAsset}.`,
        availableLeverages: [],
        minAmount: null,
        checkedAt: Date.now(),
      };
    }

    const cached = this.cfdCache.get(cleanAsset) ?? this.cfdCache.get(asset);
    if (!cached) {
      return {
        asset: cleanAsset,
        available: false,
        status: 'UNAVAILABLE',
        reason: `Ativo ${cleanAsset} não está disponível para negociação Forex CFD nesta conta IQ Option.`,
        availableLeverages: [],
        minAmount: null,
        checkedAt: Date.now(),
      };
    }

    return cached;
  }

  subscribeCandles(activeName: string, sizeSeconds: number): void {
    const active = this.resolveActiveByName(activeName);
    if (!active || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const key = `${active.id}:${sizeSeconds}`;
    if (this.subscribedCandles.has(key)) return;
    this.subscribedCandles.add(key);
    this.sendRaw('subscribeMessage', {
      name: 'candle-generated',
      params: {
        routingFilters: {
          active_id: String(active.id),
          size: Number(sizeSeconds),
        },
      },
    });
  }

  async getCandles(activeName: string, intervalSeconds: number, count = 120): Promise<Candle[]> {
    const clean = normalizeIQSymbol(activeName);
    const active = this.resolveActiveByName(clean);
    const cachedInfo = this.initAssetsCache.get(clean) ?? this.initAssetsCache.get(activeName);
    const primaryId = active?.id ?? cachedInfo?.id ?? 0;
    if (!primaryId) {
      throw new Error(`Ativo desconhecido na IQ Option: ${activeName}`);
    }

    const requestForId = (targetId: number): Promise<Candle[]> => {
      const reqId = this.nextRequestId('cnd');
      const toTs = this.getServerTimestampSec();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.candleHistoryWaiters.delete(reqId);
          reject(new Error(`Tempo limite ao obter velas reais para ${activeName}.`));
        }, 8000);

        this.candleHistoryWaiters.set(reqId, {
          resolve: (candles) => {
            if (candles.length > 0) {
              const lastClose = candles[candles.length - 1].close;
              if (Number.isFinite(lastClose) && lastClose > 0) {
                this.lastKnownSpot.set(clean, lastClose);
              }
            }
            resolve(candles);
          },
          reject,
          timer,
        });
        this.sendRaw(
          'sendMessage',
          {
            name: 'get-candles',
            version: '2.0',
            body: {
              active_id: targetId,
              size: intervalSeconds,
              to: toTs,
              count,
              '': targetId,
            },
          },
          reqId,
        );
      });
    };

    const primaryCandles = await requestForId(primaryId);
    if (primaryCandles.length > 0) {
      return primaryCandles;
    }

    const altIds = [
      cachedInfo?.turboActiveId,
      cachedInfo?.binaryActiveId,
      cachedInfo?.digitalActiveId,
      cachedInfo?.id,
    ].filter((id): id is number => typeof id === 'number' && id > 0 && id !== primaryId);

    for (const altId of altIds) {
      const fallbackCandles = await requestForId(altId).catch(() => []);
      if (fallbackCandles.length > 0) {
        return fallbackCandles;
      }
    }
    return primaryCandles;
  }

  private async fetchDigitalInstruments(underlying: string, activeId: number): Promise<DigitalInstrumentEntry[]> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return [];
    const reqId = this.nextRequestId('diginst');
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.digitalInstrumentsWaiters.delete(reqId);
        resolve([]);
      }, 5000);

      this.digitalInstrumentsWaiters.set(reqId, {
        resolve,
        reject: () => resolve([]),
        timer,
      });

      this.sendRaw(
        'sendMessage',
        {
          name: 'digital-option-instruments.get-instruments',
          version: '1.0',
          body: {
            instrument_type: 'digital-option',
            asset_id: activeId,
            underlying,
          },
        },
        reqId,
      );
    });
  }

  private async buyDigitalOption(params: {
    asset: string;
    underlying: string;
    activeId: number;
    amount: number;
    direction: TradeDirection;
    durationMinutes: number;
  }): Promise<BinaryOrderResult> {
    if (!this.activeBalanceId || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return {
        success: false,
        rejectionReason: 'Sessão IQ Option indisponível para ordem Digital.',
        rejectionCategory: 'SESSION_DISCONNECTED',
        activeIdUsed: params.activeId,
        modality: 'digital',
      };
    }

    let instruments = await this.fetchDigitalInstruments(params.underlying, params.activeId);
    if (instruments.length === 0 && params.underlying !== params.asset) {
      instruments = await this.fetchDigitalInstruments(params.asset, params.activeId);
    }

    const targetPeriodSec = params.durationMinutes * 60;
    const nowSec = this.getServerTimestampSec();
    const dirLower = params.direction.toLowerCase() as 'call' | 'put';

    const dirMatches = instruments.filter(
      (inst) => inst.direction === dirLower && inst.expiration > nowSec + 10,
    );
    const periodMatches = dirMatches.filter(
      (inst) => inst.periodSec === targetPeriodSec || Math.abs(inst.periodSec - targetPeriodSec) <= 30,
    );
    if (periodMatches.length === 0) {
      return {
        success: false,
        rejectionReason: `Sem instrumento Digital disponível para ${params.asset} na expiração exata de ${params.durationMinutes} min.`,
        rejectionCategory: dirMatches.length > 0 ? 'UNSUPPORTED_EXPIRATION' : 'ASSET_UNAVAILABLE',
        activeIdUsed: params.activeId,
        modality: 'digital',
      };
    }

    const spot = this.lastKnownSpot.get(params.asset) ?? null;
    const bestInstrument = [...periodMatches].sort((a, b) => {
      const expDiffA = Math.abs(a.expiration - nowSec - targetPeriodSec);
      const expDiffB = Math.abs(b.expiration - nowSec - targetPeriodSec);
      if (Math.abs(expDiffA - expDiffB) > 25) return expDiffA - expDiffB;
      if (spot !== null && a.strike !== null && b.strike !== null) {
        return Math.abs(a.strike - spot) - Math.abs(b.strike - spot);
      }
      return expDiffA - expDiffB;
    })[0];

    const reqId = this.nextRequestId('buydig');
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.orderWaiters.delete(reqId);
        resolve({
          success: false,
          ambiguous: true,
          rejectionReason: 'Tempo limite (10s) sem confirmação de ordem Digital pela IQ Option.',
          rejectionCategory: 'COMMUNICATION_ERROR',
          activeIdUsed: params.activeId,
          modality: 'digital',
        });
      }, 10_000);

      this.orderWaiters.set(reqId, {
        asset: params.asset,
        durationMinutes: params.durationMinutes,
        modality: 'digital',
        activeIdUsed: params.activeId,
        requestedAmount: params.amount,
        resolve: (res) => {
          if (res.success) {
            this.recordKnownBinaryOrderStake([res.orderId, res.brokerPositionId], params.amount);
          }
          resolve({
            ...res,
            expirationTimestamp: res.expirationTimestamp ?? bestInstrument.expiration,
            openedAtSec: res.openedAtSec ?? this.getServerTimestampSec(),
            activeIdUsed: params.activeId,
            modality: 'digital',
          });
        },
        reject: (err) =>
          resolve({
            success: false,
            ambiguous: true,
            rejectionReason: err.message,
            rejectionCategory: classifyRejectionReason(err.message),
            activeIdUsed: params.activeId,
            modality: 'digital',
          }),
        timer,
      });

      try {
        this.sendRaw(
          'sendMessage',
          {
            name: 'digital-options.place-digital-option',
            version: '2.0',
            body: {
              user_balance_id: this.activeBalanceId,
              instrument_id: bestInstrument.instrumentId,
              amount: String(Number(params.amount.toFixed(2))),
              asset_id: params.activeId,
            },
          },
          reqId,
        );
      } catch (err) {
        clearTimeout(timer);
        this.orderWaiters.delete(reqId);
        resolve({
          success: false,
          ambiguous: true,
          rejectionReason: err instanceof Error ? err.message : 'Falha ao enviar ordem Digital.',
          rejectionCategory: 'COMMUNICATION_ERROR',
          activeIdUsed: params.activeId,
          modality: 'digital',
        });
      }
    });
  }

  async buyBinaryOption(params: {
    asset: string;
    amount: number;
    direction: TradeDirection;
    durationMinutes: number;
    allowDigitalFallback?: boolean;
  }): Promise<BinaryOrderResult> {
    const cleanAsset = normalizeIQSymbol(params.asset);
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.status !== 'CONNECTED') {
      return {
        success: false,
        rejectionReason: 'WebSocket IQ Option desconectado.',
        rejectionCategory: 'SESSION_DISCONNECTED',
      };
    }
    if (!this.activeBalanceId) {
      return {
        success: false,
        rejectionReason: 'ID de saldo ativo indisponível na sessão IQ Option.',
        rejectionCategory: 'SESSION_DISCONNECTED',
      };
    }

    const guardCheck = await this.verifyAssetAvailability(cleanAsset, params.durationMinutes, {
      forceRefresh: false,
      allowDigitalFallback: params.allowDigitalFallback ?? true,
      amount: params.amount,
    });
    if (!guardCheck.available) {
      return {
        success: false,
        rejectionReason: guardCheck.reason,
        rejectionCategory:
          guardCheck.rejectionCategory ?? classifyRejectionReason(guardCheck.reason),
        activeIdUsed: guardCheck.activeId ?? null,
      };
    }

    const cachedInfo = this.initAssetsCache.get(cleanAsset) ?? guardCheck.assetInfo;
    const active = this.resolveActiveByName(cleanAsset);

    if (guardCheck.optionType === 'digital') {
      const digitalActiveId =
        cachedInfo?.digitalActiveId ?? guardCheck.activeId ?? cachedInfo?.id ?? active?.id ?? 0;
      if (!digitalActiveId) {
        return {
          success: false,
          rejectionReason: `ID Digital não mapeado para ${cleanAsset}.`,
          rejectionCategory: 'ASSET_UNAVAILABLE',
          modality: 'digital',
        };
      }
      return this.buyDigitalOption({
        asset: cleanAsset,
        underlying: cachedInfo?.digitalUnderlying ?? cleanAsset,
        activeId: digitalActiveId,
        amount: params.amount,
        direction: params.direction,
        durationMinutes: params.durationMinutes,
      });
    }

    const modality: 'turbo' | 'binary' = guardCheck.optionType === 'binary' ? 'binary' : 'turbo';
    const orderActiveId =
      modality === 'turbo'
        ? cachedInfo?.turboActiveId ?? guardCheck.activeId ?? cachedInfo?.id ?? active?.id ?? 0
        : cachedInfo?.binaryActiveId ?? guardCheck.activeId ?? cachedInfo?.id ?? active?.id ?? 0;

    if (!orderActiveId || orderActiveId <= 0) {
      return {
        success: false,
        rejectionReason: `ID de ativo inválido para ${cleanAsset} em ${modality}.`,
        rejectionCategory: 'ASSET_UNAVAILABLE',
        modality,
      };
    }

    const deadtimeSec =
      guardCheck.deadtimeSeconds ??
      (modality === 'turbo'
        ? Math.min(55, Math.max(5, cachedInfo?.turboDeadtimeSeconds ?? 30))
        : (cachedInfo?.binaryDeadtimeSeconds ?? 300));
    const effectiveDeadtimeSec =
      modality === 'turbo' ? Math.min(58, deadtimeSec + 3) : deadtimeSec;
    const { expTimestamp, optionTypeId } = computeExpirationTime(
      this.getServerTimestampSec(),
      params.durationMinutes,
      effectiveDeadtimeSec,
    );
    const reqId = this.nextRequestId('buy');

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.orderWaiters.delete(reqId);
        resolve({
          success: false,
          ambiguous: true,
          rejectionReason: 'Tempo limite (10s) sem confirmação de ordem pela IQ Option.',
          rejectionCategory: 'COMMUNICATION_ERROR',
          activeIdUsed: orderActiveId,
          modality,
        });
      }, 10_000);

      this.orderWaiters.set(reqId, {
        asset: cleanAsset,
        durationMinutes: params.durationMinutes,
        modality,
        activeIdUsed: orderActiveId,
        requestedAmount: params.amount,
        resolve: (res) => {
          if (res.success) {
            this.recordKnownBinaryOrderStake([res.orderId, res.brokerPositionId], params.amount);
          }
          resolve({
            ...res,
            expirationTimestamp: res.expirationTimestamp ?? expTimestamp,
            openedAtSec: res.openedAtSec ?? this.getServerTimestampSec(),
            activeIdUsed: orderActiveId,
            modality,
          });
        },
        reject: (err) =>
          resolve({
            success: false,
            ambiguous: true,
            rejectionReason: err.message,
            rejectionCategory: classifyRejectionReason(err.message),
            activeIdUsed: orderActiveId,
            modality,
          }),
        timer,
      });

      try {
        this.sendRaw(
          'sendMessage',
          {
            name: 'binary-options.open-option',
            version: '1.0',
            body: {
              price: params.amount,
              active_id: orderActiveId,
              expired: expTimestamp,
              direction: params.direction.toLowerCase(),
              option_type_id: optionTypeId,
              user_balance_id: this.activeBalanceId,
            },
          },
          reqId,
        );
      } catch (err) {
        clearTimeout(timer);
        this.orderWaiters.delete(reqId);
        resolve({
          success: false,
          ambiguous: true,
          rejectionReason: err instanceof Error ? err.message : 'Falha ao enviar ordem binária.',
          rejectionCategory: 'COMMUNICATION_ERROR',
          activeIdUsed: orderActiveId,
          modality,
        });
      }
    });
  }

  async openForexCfdOrder(params: {
    asset: string;
    direction: ForexDirection;
    amount: number;
    leverage: number;
    stopLossPrice: number;
    takeProfitPrice: number;
  }): Promise<ForexOrderResult> {
    const active = this.resolveActiveByName(params.asset);
    if (!active) {
      return { success: false, rejectionReason: `Ativo Forex não mapeado: ${params.asset}` };
    }
    if (!this.activeBalanceId) {
      return { success: false, rejectionReason: 'ID de saldo ativo indisponível na sessão IQ Option.' };
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return { success: false, rejectionReason: 'WebSocket IQ Option desconectado.' };
    }

    const guard = await this.verifyCfdAvailability(params.asset, { forceRefresh: false });
    if (!guard.available) {
      return {
        success: false,
        rejectionReason: guard.reason,
      };
    }

    const reqId = this.nextRequestId('fx');
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.forexOrderWaiters.delete(reqId);
        resolve({
          success: false,
          rejectionReason: 'Tempo limite (8s) sem confirmação de abertura Forex CFD pela IQ Option.',
        });
      }, 8000);

      this.forexOrderWaiters.set(reqId, {
        asset: params.asset,
        resolve,
        reject: (err) => resolve({ success: false, rejectionReason: err.message }),
        timer,
      });

      this.sendRaw(
        'sendMessage',
        {
          name: 'place-order-temp',
          version: '4.0',
          body: {
            user_balance_id: this.activeBalanceId,
            client_platform_id: this.clientPlatformId,
            instrument_type: 'forex',
            instrument_id: active.name,
            side: params.direction.toLowerCase(),
            type: 'market',
            amount: String(Number(params.amount.toFixed(2))),
            leverage: Math.max(1, Math.round(params.leverage)),
            limit_price: null,
            stop_price: null,
            stop_lose_kind: 'price',
            stop_lose_value: params.stopLossPrice,
            take_profit_kind: 'price',
            take_profit_value: params.takeProfitPrice,
            use_trail_stop: false,
            auto_margin_call: false,
          },
        },
        reqId,
      );
    });
  }

  async closeForexCfdPosition(positionId: string): Promise<{
    success: boolean;
    closePrice?: number | null;
    realizedPnl?: number | null;
    reason?: string;
  }> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return { success: false, reason: 'WebSocket IQ Option desconectado.' };
    }
    const reqId = this.nextRequestId('fxc');
    const numericId = Number(positionId);
    const parsedId = Number.isFinite(numericId) ? numericId : positionId;

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.forexCloseWaiters.delete(reqId);
        resolve({
          success: false,
          reason: 'Tempo limite sem confirmação de fecho da posição Forex CFD pela IQ Option.',
        });
      }, 7000);

      this.forexCloseWaiters.set(reqId, {
        positionId,
        resolve,
        reject: (err) => resolve({ success: false, reason: err.message }),
        timer,
      });

      this.sendRaw(
        'sendMessage',
        {
          name: 'close-position',
          version: '1.0',
          body: {
            position_id: parsedId,
          },
        },
        reqId,
      );
    });
  }

  async refreshForexPositions(): Promise<BrokerForexPositionUpdate[]> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.activeBalanceId) {
      return [];
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.forexPositionsWaiter = null;
        resolve([]);
      }, 5000);

      this.forexPositionsWaiter = {
        resolve,
        reject: () => resolve([]),
        timer,
      };

      this.sendRaw(
        'sendMessage',
        {
          name: 'get-positions',
          version: '2.0',
          body: {
            user_balance_id: this.activeBalanceId,
            instrument_types: ['forex'],
          },
        },
        this.nextRequestId('fxpos'),
      );
    });
  }

  queryBetInfo(orderId: string): Promise<OrderSettlement | null> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.resolve(null);
    }
    const cleanId = orderId.trim().replace(/^#/, '');
    const numericId = Number(cleanId);
    if (!Number.isFinite(numericId) || numericId <= 0) return Promise.resolve(null);

    const activeBalance = this.getActiveBalance();
    const reqId = this.nextRequestId('bet');
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.betInfoWaiters.delete(cleanId);
        resolve(null);
      }, 5000);

      this.betInfoWaiters.set(cleanId, {
        resolve,
        reject: () => resolve(null),
        timer,
      });

      this.sendRaw(
        'api_game_betinfo',
        {
          currency: activeBalance?.currency || 'USD',
          'id[0]': numericId,
        },
        reqId,
      );
    });
  }

  private queryBetInfoPositionRecord(orderId: string): Promise<BrokerOptionPositionRecord | null> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.resolve(null);
    }
    const cleanId = orderId.trim().replace(/^#/, '');
    const numericId = Number(cleanId);
    if (!Number.isFinite(numericId) || numericId <= 0) return Promise.resolve(null);

    const activeBalance = this.getActiveBalance();
    const reqId = this.nextRequestId('betpos');
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.betInfoPositionWaiters.delete(cleanId);
        resolve(null);
      }, 5000);

      this.betInfoPositionWaiters.set(cleanId, {
        resolve,
        reject: () => resolve(null),
        timer,
      });

      this.sendRaw(
        'api_game_betinfo',
        {
          currency: activeBalance?.currency || 'USD',
          'id[0]': numericId,
        },
        reqId,
      );
    });
  }

  async queryOptionById(orderId: string): Promise<BrokerOptionPositionRecord | null> {
    const cleanId = orderId.trim().replace(/^#/, '');
    if (!cleanId || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return null;
    }

    const matchesId = (p: BrokerOptionPositionRecord): boolean => {
      if (p.positionId === cleanId || p.orderId === cleanId) return true;
      return p.linkedIds.some((lid) => lid === cleanId || lid.replace(/^[a-z-]+-(\d+)$/i, '$1') === cleanId);
    };

    const [openPositions, closedPositions] = await Promise.all([
      this.queryOpenOptionPositions().catch(() => [] as BrokerOptionPositionRecord[]),
      this.queryClosedOptionPositions(60).catch(() => [] as BrokerOptionPositionRecord[]),
    ]);

    const closedMatch = closedPositions.find(matchesId);
    if (closedMatch && !closedMatch.resultPending) {
      return closedMatch;
    }

    const openMatch = openPositions.find(matchesId);
    const betInfoMatch = await this.queryBetInfoPositionRecord(cleanId).catch(() => null);
    if (betInfoMatch && betInfoMatch.status !== 'OPEN' && !betInfoMatch.resultPending) {
      return betInfoMatch;
    }

    if (closedMatch) {
      if (betInfoMatch) {
        return {
          ...closedMatch,
          ...betInfoMatch,
          linkedIds: Array.from(new Set([...closedMatch.linkedIds, ...betInfoMatch.linkedIds])),
        };
      }
      return closedMatch;
    }

    if (openMatch) {
      if (betInfoMatch) {
        return {
          ...openMatch,
          ...betInfoMatch,
          linkedIds: Array.from(new Set([...openMatch.linkedIds, ...betInfoMatch.linkedIds])),
        };
      }
      return openMatch;
    }

    return betInfoMatch;
  }

  async queryOpenOptionPositions(): Promise<BrokerOptionPositionRecord[]> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.activeBalanceId) {
      return [];
    }
    const reqId = this.nextRequestId('optpos');
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.optionPositionsWaiters.delete(reqId);
        resolve([]);
      }, 4500);

      this.optionPositionsWaiters.set(reqId, {
        resolve,
        reject: () => resolve([]),
        timer,
      });

      try {
        this.sendRaw(
          'sendMessage',
          {
            name: 'get-positions',
            version: '2.0',
            body: {
              user_balance_id: this.activeBalanceId,
              instrument_types: ['turbo-option', 'binary-option', 'digital-option'],
            },
          },
          reqId,
        );
      } catch {
        clearTimeout(timer);
        this.optionPositionsWaiters.delete(reqId);
        resolve([]);
      }
    });
  }

  private queryClosedOptionPositionsBatch(
    limit: number,
    offset: number,
  ): Promise<BrokerOptionPositionRecord[]> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.activeBalanceId) {
      return Promise.resolve([]);
    }
    const reqId = this.nextRequestId('opthist');
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.historyPositionsWaiters.delete(reqId);
        resolve([]);
      }, 5000);

      this.historyPositionsWaiters.set(reqId, {
        resolve,
        reject: () => resolve([]),
        timer,
      });

      try {
        this.sendRaw(
          'sendMessage',
          {
            name: 'get-history-positions',
            version: '2.0',
            body: {
              ...(this.userId ? { user_id: this.userId } : {}),
              user_balance_id: this.activeBalanceId,
              instrument_types: ['turbo-option', 'binary-option', 'digital-option'],
              limit,
              offset,
            },
          },
          reqId,
        );
      } catch {
        clearTimeout(timer);
        this.historyPositionsWaiters.delete(reqId);
        resolve([]);
      }
    });
  }

  async queryClosedOptionPositions(limit = 30): Promise<BrokerOptionPositionRecord[]> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.activeBalanceId) {
      return [];
    }
    const targetLimit = Math.max(1, Math.min(200, Math.round(Number(limit) || 30)));
    const pageSize = Math.min(30, targetLimit);
    const collected: BrokerOptionPositionRecord[] = [];
    const seenIds = new Set<string>();
    let offset = 0;

    while (collected.length < targetLimit) {
      const batchSize = Math.min(pageSize, targetLimit - collected.length);
      const batch = await this.queryClosedOptionPositionsBatch(batchSize, offset);
      if (batch.length === 0) break;

      let addedInBatch = 0;
      for (const item of batch) {
        const key = String(item.positionId || item.orderId || '');
        if (key && seenIds.has(key)) continue;
        if (key) seenIds.add(key);
        collected.push(item);
        addedInBatch += 1;
      }

      if (batch.length < batchSize || addedInBatch === 0) {
        break;
      }
      offset += batch.length;
    }

    return collected;
  }

  private normalizeEpochMs(val: unknown): number | null {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n > 1e12 ? Math.round(n) : Math.round(n * 1000);
  }

  private parseOptionPositionItem(p: Record<string, unknown>): BrokerOptionPositionRecord | null {
    const rawInstType = String(p.instrument_type || p.option_type || '').toLowerCase();
    if (rawInstType === 'forex' || rawInstType === 'cfd') return null;

    const rawEvent =
      p.raw_event && typeof p.raw_event === 'object'
        ? (p.raw_event as Record<string, unknown>)
        : null;

    const positionId = String(
      p.id ?? p.position_id ?? rawEvent?.position_id ?? rawEvent?.id ?? '',
    ).trim();
    const rawExtId = p.external_id !== undefined && p.external_id !== null ? String(p.external_id) : '';
    const strippedExtId = rawExtId.replace(/^[a-z-]+-(\d+)$/i, '$1');

    const linkedSet = new Set<string>();
    const addId = (val: unknown) => {
      if (val === undefined || val === null) return;
      const s = String(val).trim();
      if (!s || s === '0') return;
      linkedSet.add(s);
      const stripped = s.replace(/^[a-z-]+-(\d+)$/i, '$1');
      if (stripped && stripped !== s) linkedSet.add(stripped);
    };

    addId(positionId);
    addId(p.position_id);
    addId(p.option_id);
    addId(p.order_id);
    addId(rawExtId);
    addId(strippedExtId);
    addId(rawEvent?.position_id);
    addId(rawEvent?.option_id);
    addId(rawEvent?.id);

    const orderIdsSources = [p.order_ids, rawEvent?.order_ids];
    for (const src of orderIdsSources) {
      if (Array.isArray(src)) {
        for (const oid of src) addId(oid);
      }
    }

    const linkedIds = Array.from(linkedSet);
    if (linkedIds.length === 0) return null;

    const orderId =
      (rawEvent?.option_id !== undefined ? String(rawEvent.option_id) : null) ??
      (Array.isArray(rawEvent?.order_ids) && rawEvent.order_ids.length > 0
        ? String(rawEvent.order_ids[0])
        : null) ??
      (strippedExtId || null) ??
      (positionId || null);

    const activeIdNum = Number(p.active_id ?? rawEvent?.active_id ?? 0);
    const activeById = Number.isFinite(activeIdNum) && activeIdNum > 0
      ? this.resolveActiveById(activeIdNum)
      : undefined;
    const rawSym = String(
      p.instrument_underlying ?? p.active ?? rawEvent?.active ?? rawEvent?.asset ?? p.instrument_id ?? '',
    );
    const asset = activeById?.name ?? (rawSym ? normalizeIQSymbol(rawSym) : undefined);

    const modality: MarketModality | 'unknown' = rawInstType.includes('digital')
      ? 'digital'
      : rawInstType.includes('turbo')
        ? 'turbo'
        : rawInstType.includes('binary')
          ? 'binary'
          : 'unknown';

    const rawDir = String(
      p.direction ?? rawEvent?.direction ?? rawEvent?.instrument_dir ?? p.side ?? '',
    ).toLowerCase();
    const direction: TradeDirection | null =
      rawDir === 'call' || rawDir === 'buy'
        ? 'CALL'
        : rawDir === 'put' || rawDir === 'sell'
          ? 'PUT'
          : null;

    const enrolledHint = parsePositiveNumber(
      p.enrolled_amount ?? rawEvent?.enrolled_amount ?? p.invest ?? rawEvent?.invest,
    );
    const rawAmountHint = parsePositiveNumber(
      p.amount ?? p.price ?? rawEvent?.amount ?? rawEvent?.deposit ?? rawEvent?.price,
    );
    const closeProfitRaw = Number(
      p.close_profit ??
        p.win_enrolled_amount ??
        rawEvent?.win_enrolled_amount ??
        p.win_amount ??
        p.profit_amount ??
        rawEvent?.profit_amount ??
        rawEvent?.win_amount ??
        NaN,
    );
    const amount = this.resolveNormalizedStakeAmount({
      idCandidates: [positionId, orderId, ...linkedIds],
      enrolledRaw: enrolledHint,
      rawAmount: rawAmountHint,
      payoutHint: Number.isFinite(closeProfitRaw) ? closeProfitRaw : null,
    });
    if (amount !== null) {
      this.recordKnownBinaryOrderStake([positionId, orderId, ...linkedIds], amount);
    }

    const rawStatus = String(p.status || '').toLowerCase();
    const winFlag = String(rawEvent?.win ?? p.win ?? p.result ?? '').toLowerCase();
    const isClosed =
      rawStatus === 'closed' ||
      rawStatus === 'settled' ||
      winFlag === 'win' ||
      winFlag === 'loose' ||
      winFlag === 'loss' ||
      winFlag === 'equal';

    let status: BrokerOptionPositionRecord['status'] = 'OPEN';
    let profit: number | null = null;
    let payoutAmount: number | null = null;
    let resultPending = false;
    if (rawStatus === 'rejected' || rawStatus === 'canceled') {
      status = 'REJECTED';
      profit = 0;
      payoutAmount = 0;
    } else if (isClosed) {
      const explicitPnl =
        p.pnl_net !== undefined && Number.isFinite(Number(p.pnl_net))
          ? Number(p.pnl_net)
          : p.pnl !== undefined && Number.isFinite(Number(p.pnl))
            ? Number(p.pnl)
            : null;
      const sanitized = this.sanitizeOptionOutcome({
        winStr: winFlag,
        amount,
        rawPayout: Number.isFinite(closeProfitRaw) ? closeProfitRaw : null,
        explicitNetPnl: explicitPnl,
      });
      status = sanitized.status;
      profit = sanitized.profit;
      payoutAmount = sanitized.payoutAmount;
      resultPending = sanitized.resultPending;
    }

    const openPriceRaw = Number(p.open_quote ?? rawEvent?.open_value ?? rawEvent?.open_quote ?? rawEvent?.value ?? p.value ?? NaN);
    const closePriceRaw = Number(
      p.close_quote ??
        rawEvent?.close_quote ??
        rawEvent?.end_value ??
        rawEvent?.expiration_value ??
        rawEvent?.close_value ??
        p.close_value ??
        rawEvent?.closed_value ??
        NaN,
    );
    const openedAtMs = this.normalizeEpochMs(
      p.open_time ?? p.created_at ?? rawEvent?.created ?? rawEvent?.open_time,
    );
    const closedAtMs = this.normalizeEpochMs(
      p.close_time ?? rawEvent?.close_time ?? p.updated_at,
    );
    const expirationAtMs = this.normalizeEpochMs(
      p.expiration ?? rawEvent?.expired ?? rawEvent?.expiration_time ?? p.expired,
    );
    const durationMinutes =
      openedAtMs && expirationAtMs && expirationAtMs > openedAtMs
        ? Math.max(1, Math.round((expirationAtMs - openedAtMs) / 60_000))
        : undefined;

    return {
      positionId: positionId || linkedIds[0],
      orderId,
      linkedIds,
      asset,
      modality,
      direction,
      amount,
      durationMinutes,
      status,
      profit,
      payoutAmount,
      resultPending,
      openPrice: Number.isFinite(openPriceRaw) ? openPriceRaw : null,
      closePrice: Number.isFinite(closePriceRaw) ? closePriceRaw : null,
      openedAtMs,
      closedAtMs,
      expirationAtMs,
      rawBrokerResponse: serializeRawBrokerResponse(p),
    };
  }

  private subscribePortfolioChanges(): void {
    if (this.activeBalanceId !== null) {
      this.togglePortfolioSubscription('subscribeMessage', this.activeBalanceId);
    }
    for (const inst of ['binary-option', 'turbo-option', 'digital-option', 'forex']) {
      this.sendRaw('subscribeMessage', {
        name: 'portfolio.order-changed',
        params: {
          routingFilters: {
            instrument_type: inst,
            ...(this.userId ? { user_id: this.userId } : {}),
            ...(this.activeBalanceId !== null ? { user_balance_id: this.activeBalanceId } : {}),
          },
        },
      });
    }
  }

  private togglePortfolioSubscription(action: 'subscribeMessage' | 'unsubscribeMessage', balanceId: number): void {
    for (const inst of ['binary-option', 'turbo-option', 'digital-option', 'forex']) {
      this.sendRaw(action, {
        name: 'portfolio.position-changed',
        params: {
          routingFilters: {
            instrument_type: inst,
            user_balance_id: balanceId,
            ...(this.userId ? { user_id: this.userId } : {}),
          },
        },
      });
    }
  }

  private handleMessage(raw: string): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    const name = String(message.name || '');
    const msg = message.msg as Record<string, unknown> | unknown;
    const reqId = typeof message.request_id === 'string' ? message.request_id : '';
    const statusNum = typeof message.status === 'number' ? message.status : null;

    if (name === 'timeSync' && typeof msg === 'number') {
      const serverMs = msg > 1e12 ? msg : msg * 1000;
      this.serverTimeOffsetMs = serverMs - Date.now();
      this.serverTimestampSec = Math.floor(serverMs / 1000);
      this.lastTimeSyncAt = Date.now();
      this.emit('timeSync', this.getServerTimestampSec());
      return;
    }

    if (name === 'heartbeat' && typeof msg === 'number') {
      try {
        this.sendRaw('heartbeat', {
          heartbeatTime: Math.trunc(msg),
          userTime: this.getServerTimestampSec() * 1000,
        });
      } catch {
        // ignore
      }
      return;
    }

    if (name === 'profile') {
      if (msg === false || !msg || typeof msg !== 'object') {
        if (this.profileWaiter) {
          clearTimeout(this.profileWaiter.timer);
          const w = this.profileWaiter;
          this.profileWaiter = null;
          w.reject(new Error('SSID inválido ou sessão terminada pela IQ Option.'));
        }
        return;
      }

      const profileObj = msg as Record<string, unknown>;
      const parsedUserId = Number(profileObj.user_id ?? profileObj.id ?? 0);
      this.userId = Number.isFinite(parsedUserId) && parsedUserId > 0 ? parsedUserId : null;
      const rawBalances = Array.isArray(profileObj.balances) ? profileObj.balances : [];
      const parsedBalances = this.parseBalances(rawBalances);
      this.balances = parsedBalances;
      const email = String(profileObj.email || '');
      const nameStr = [profileObj.first_name, profileObj.last_name].filter(Boolean).join(' ') || email;

      if (this.profileWaiter) {
        clearTimeout(this.profileWaiter.timer);
        const w = this.profileWaiter;
        this.profileWaiter = null;
        w.resolve({ balances: parsedBalances, email, name: nameStr });
      }
      this.emit('balancesUpdated', parsedBalances);
      return;
    }

    if (name === 'balances' && Array.isArray(msg)) {
      const parsed = this.parseBalances(msg);
      this.balances = parsed;
      if (this.balancesWaiter) {
        clearTimeout(this.balancesWaiter.timer);
        const w = this.balancesWaiter;
        this.balancesWaiter = null;
        w.resolve(parsed);
      }
      this.emit('balancesUpdated', parsed);
      return;
    }

    if (name === 'initialization-data' && msg && typeof msg === 'object') {
      const parsedAssets = this.parseInitializationData(msg as Record<string, unknown>);
      if (this.initDataWaiter) {
        clearTimeout(this.initDataWaiter.timer);
        const w = this.initDataWaiter;
        this.initDataWaiter = null;
        w.resolve(parsedAssets);
      }
      this.emit('assetsUpdated', parsedAssets);
      return;
    }

    if (name === 'candles' && msg && typeof msg === 'object') {
      const body = msg as Record<string, unknown>;
      const rawCandles = Array.isArray(body.candles) ? body.candles : [];
      const dedup = new Map<number, Candle>();
      for (const c of rawCandles as Array<Record<string, unknown>>) {
        const from = Number(c.from || 0);
        const to = Number(c.to || 0);
        const open = Number(c.open || 0);
        const close = Number(c.close || 0);
        const min = Number(c.min || 0);
        const max = Number(c.max || 0);
        const volume = Number(c.volume || 0);
        if (
          !Number.isFinite(from) ||
          from <= 0 ||
          !Number.isFinite(open) ||
          !Number.isFinite(close) ||
          !Number.isFinite(min) ||
          !Number.isFinite(max) ||
          min > max
        ) {
          continue;
        }
        dedup.set(from, {
          id: Number(c.id || 0),
          from,
          to: Number.isFinite(to) && to > 0 ? to : from,
          open,
          close,
          min,
          max,
          volume: Number.isFinite(volume) ? volume : 0,
        });
      }
      const candles = Array.from(dedup.values()).sort((a, b) => a.from - b.from);

      const waiter = this.candleHistoryWaiters.get(reqId);
      if (waiter) {
        clearTimeout(waiter.timer);
        this.candleHistoryWaiters.delete(reqId);
        waiter.resolve(candles);
      }
      return;
    }

    if (name === 'candle-generated' && msg && typeof msg === 'object') {
      const c = msg as Record<string, unknown>;
      const activeId = Number(c.active_id || 0);
      const active = this.resolveActiveById(activeId);
      if (active) {
        const closeVal = Number(c.close || 0);
        if (Number.isFinite(closeVal) && closeVal > 0) {
          this.lastKnownSpot.set(active.name, closeVal);
        }
        this.emit('candleTick', {
          asset: active.name,
          size: Number(c.size || 60),
          candle: {
            id: Number(c.id || 0),
            from: Number(c.from || 0),
            to: Number(c.to || 0),
            open: Number(c.open || 0),
            close: closeVal,
            min: Number(c.min || 0),
            max: Number(c.max || 0),
            volume: Number(c.volume || 0),
          } satisfies Candle,
        });
      }
      return;
    }

    if (
      name === 'option' ||
      name === 'digital-option-placed' ||
      name === 'option-opened' ||
      name === 'socket-option-opened' ||
      name === 'error'
    ) {
      const waiter = reqId ? this.orderWaiters.get(reqId) : undefined;
      const body = msg && typeof msg === 'object' ? (msg as Record<string, unknown>) : null;
      const rawBuyId = body ? (body.id ?? body.option_id ?? body.order_id ?? body.position_id) : undefined;
      const buyId =
        rawBuyId !== undefined && rawBuyId !== null && String(rawBuyId).trim() !== '' && String(rawBuyId) !== '0'
          ? String(rawBuyId)
          : null;
      const statusOk =
        statusNum === null ||
        statusNum === 0 ||
        (statusNum >= 200 && statusNum < 400) ||
        (statusNum >= 2000 && statusNum < 3000);

      if (waiter) {
        clearTimeout(timerIfAny(waiter));
        this.orderWaiters.delete(reqId);
        if (name !== 'error' && buyId && statusOk) {
          waiter.resolve({
            success: true,
            orderId: buyId,
            brokerPositionId:
              body?.position_id !== undefined && body?.position_id !== null
                ? String(body.position_id)
                : undefined,
            expirationTimestamp:
              this.normalizeEpochMs(body?.expired ?? body?.expiration) !== null
                ? Math.floor(this.normalizeEpochMs(body?.expired ?? body?.expiration)! / 1000)
                : undefined,
            openedAtSec:
              this.normalizeEpochMs(body?.created ?? body?.open_time) !== null
                ? Math.floor(this.normalizeEpochMs(body?.created ?? body?.open_time)! / 1000)
                : undefined,
            rawBrokerResponse: serializeRawBrokerResponse(message),
          });
        } else {
          const details = extractBrokerErrorDetails(message, msg);
          if (
            isUnavailableRejectionCategory(details.category) ||
            isUnavailableRejectionMessage(details.summary)
          ) {
            this.markAssetUnavailable(
              waiter.asset,
              details.summary,
              waiter.durationMinutes,
              details.category === 'ASSET_CLOSED'
                ? 'ASSET_CLOSED'
                : details.category === 'DEADTIME_ACTIVE' || details.category === 'ENTRY_WINDOW_EXPIRED'
                  ? 'DEADTIME_ACTIVE'
                  : 'ASSET_SUSPENDED',
            );
            // Force background refresh so all asset availability/schedules stay aligned after any rejection
            void this.refreshInitializationData(true).catch(() => {});
          }
          waiter.resolve({
            success: false,
            ambiguous: false,
            rejectionReason: details.summary,
            rejectionCategory: details.category,
            rawBrokerResponse: details.rawBrokerResponse,
          });
        }
        return;
      }

      if ((name === 'socket-option-opened' || name === 'option-opened') && body && buyId) {
        const activeIdNum = Number(body.active_id ?? 0);
        const activeDef = activeIdNum > 0 ? this.resolveActiveById(activeIdNum) : undefined;
        const optType = Number(body.option_type_id ?? 0);
        const dirRaw = String(body.direction ?? '').toLowerCase();
        const openedAmount = this.resolveNormalizedStakeAmount({
          idCandidates: [buyId, body.position_id !== undefined ? String(body.position_id) : null],
          enrolledRaw: parsePositiveNumber(body.enrolled_amount ?? body.invest),
          rawAmount: parsePositiveNumber(body.amount ?? body.price),
        });
        if (openedAmount !== null) {
          this.recordKnownBinaryOrderStake(
            [buyId, body.position_id !== undefined ? String(body.position_id) : null],
            openedAmount,
          );
        }
        const posUpdate: BrokerOptionPositionRecord = {
          positionId: String(body.position_id ?? buyId),
          orderId: buyId,
          linkedIds: Array.from(new Set([buyId, body.position_id !== undefined ? String(body.position_id) : ''].filter(Boolean))),
          asset: activeDef?.name ?? (typeof body.active === 'string' ? normalizeIQSymbol(body.active) : undefined),
          modality: optType === 3 ? 'turbo' : optType === 1 ? 'binary' : 'unknown',
          direction: dirRaw === 'call' ? 'CALL' : dirRaw === 'put' ? 'PUT' : null,
          amount: openedAmount,
          status: 'OPEN',
          openPrice: body.value !== undefined ? Number(body.value) : null,
          openedAtMs: this.normalizeEpochMs(body.created ?? body.open_time) ?? Date.now(),
          expirationAtMs: this.normalizeEpochMs(body.expired ?? body.expiration),
          rawBrokerResponse: serializeRawBrokerResponse(message),
        };
        this.emit('optionPositionUpdated', posUpdate);
        return;
      }

      if (name === 'error' && reqId) {
        const fxWaiter = this.forexOrderWaiters.get(reqId);
        if (fxWaiter) {
          clearTimeout(fxWaiter.timer);
          this.forexOrderWaiters.delete(reqId);
          const details = extractBrokerErrorDetails(message, msg);
          fxWaiter.resolve({
            success: false,
            rejectionReason: details.summary,
            rejectionCategory: details.category,
            rawBrokerResponse: details.rawBrokerResponse,
          });
          return;
        }
      }
      return;
    }

    if ((name === 'option-closed' || name === 'socket-option-closed') && msg && typeof msg === 'object') {
      const body = msg as Record<string, unknown>;
      const orderId = String(body.option_id ?? body.id ?? '').trim();
      const positionId =
        body.position_id !== undefined && body.position_id !== null ? String(body.position_id) : undefined;
      if (orderId || positionId) {
        const activeIdNum = Number(body.active_id ?? 0);
        const activeDef = activeIdNum > 0 ? this.resolveActiveById(activeIdNum) : undefined;
        const asset =
          activeDef?.name ??
          (typeof body.active === 'string' && body.active.trim() ? normalizeIQSymbol(body.active) : undefined);
        const dirRaw = String(body.direction ?? body.instrument_dir ?? '').toLowerCase();
        const direction: TradeDirection | null =
          dirRaw === 'call' || dirRaw === 'buy'
            ? 'CALL'
            : dirRaw === 'put' || dirRaw === 'sell'
              ? 'PUT'
              : null;
        const winStr = String(body.win || body.result || '').toLowerCase();
        const rawProfitAmount = Number(
          body.win_enrolled_amount ?? body.profit_amount ?? body.win_amount ?? body.profit ?? NaN,
        );
        const enrolledRaw = parsePositiveNumber(body.enrolled_amount ?? body.invest);
        const rawAmount = parsePositiveNumber(body.amount ?? body.deposit);
        const amount = this.resolveNormalizedStakeAmount({
          idCandidates: [orderId, positionId],
          enrolledRaw,
          rawAmount,
          payoutHint: Number.isFinite(rawProfitAmount) ? rawProfitAmount : null,
        });
        const closedAtMs =
          this.normalizeEpochMs(body.close_time ?? body.expired ?? body.expiration) ?? Date.now();
        const openPriceCandidates = [body.open_value, body.open_quote, body.value, body.strike];
        const openPriceNum = openPriceCandidates.find(
          (v) => v !== undefined && v !== null && Number.isFinite(Number(v)) && Number(v) > 0,
        );
        const openPrice = openPriceNum !== undefined ? Number(openPriceNum) : null;

        const closePriceCandidates = [
          body.close_quote,
          body.end_value,
          body.expiration_value,
          body.close_value,
          body.closed_value,
          body.exit_quote,
        ];
        const closePriceNum = closePriceCandidates.find(
          (v) => v !== undefined && v !== null && Number.isFinite(Number(v)) && Number(v) > 0,
        );
        const closePrice = closePriceNum !== undefined ? Number(closePriceNum) : null;
        const linkedIds = Array.from(new Set([orderId, positionId || ''].filter(Boolean)));

        const explicitNet =
          body.pnl_net !== undefined && Number.isFinite(Number(body.pnl_net))
            ? Number(body.pnl_net)
            : null;
        const sanitized = this.sanitizeOptionOutcome({
          winStr,
          amount,
          rawPayout: Number.isFinite(rawProfitAmount) ? rawProfitAmount : null,
          explicitNetPnl: explicitNet,
        });
        const status: OrderSettlement['status'] | null =
          !sanitized.resultPending &&
          (sanitized.status === 'WIN' || sanitized.status === 'LOSS' || sanitized.status === 'EQUAL')
            ? sanitized.status
            : null;
        const profit = sanitized.profit;
        const payoutAmount = sanitized.payoutAmount;

        if (status && profit !== null) {
          this.emit('orderSettled', {
            orderId: orderId || positionId!,
            positionId,
            linkedIds,
            asset,
            direction,
            amount,
            payoutAmount,
            status,
            profit,
            openPrice,
            closePrice,
            closedAtMs,
            rawBrokerResponse: serializeRawBrokerResponse(message),
          } satisfies OrderSettlement);
          void this.refreshBalances().catch(() => {});
        } else {
          this.emit('optionPositionUpdated', {
            positionId: positionId || orderId,
            orderId: orderId || null,
            linkedIds,
            asset,
            modality: 'unknown',
            direction,
            amount,
            status: 'OPEN',
            resultPending: true,
            openPrice,
            closePrice,
            expirationAtMs: this.normalizeEpochMs(body.expired ?? body.expiration),
            rawBrokerResponse: serializeRawBrokerResponse(message),
          } satisfies BrokerOptionPositionRecord);
        }
      }
      return;
    }

    if ((name === 'instruments' || name === 'digital-option-instruments.instruments') && msg && typeof msg === 'object') {
      const body = msg as Record<string, unknown>;
      const rawInsts = Array.isArray(body.instruments) ? body.instruments : [];
      const waiter = this.digitalInstrumentsWaiters.get(reqId);
      if (waiter) {
        clearTimeout(waiter.timer);
        this.digitalInstrumentsWaiters.delete(reqId);
        const parsed: DigitalInstrumentEntry[] = [];
        const inferPeriodFromSymbol = (sym: string, fallbackSec: number): number => {
          const match = sym.match(/PT(\d+)([MH])/i);
          if (match) {
            const val = Number(match[1]);
            const unit = match[2].toUpperCase();
            if (Number.isFinite(val) && val > 0) {
              return unit === 'H' ? val * 3600 : val * 60;
            }
          }
          return fallbackSec;
        };
        for (const item of rawInsts) {
          if (!item || typeof item !== 'object') continue;
          const r = item as Record<string, unknown>;
          const instrumentId = String(r.instrument_id || r.id || '');
          if (!instrumentId) continue;
          const rawExp = Number(r.expiration ?? r.deadtime ?? 0);
          const expiration = rawExp > 1e12 ? Math.floor(rawExp / 1000) : Math.floor(rawExp);
          const rawPeriodSec = Number(r.period ?? 60);
          const periodSec =
            Number.isFinite(rawPeriodSec) && rawPeriodSec > 0
              ? rawPeriodSec
              : inferPeriodFromSymbol(instrumentId, 60);
          const dataArr = Array.isArray(r.data) ? r.data : null;
          if (dataArr) {
            for (const dItem of dataArr) {
              if (!dItem || typeof dItem !== 'object') continue;
              const d = dItem as Record<string, unknown>;
              const subId = String(d.symbol || d.instrument_id || '');
              const dir = String(d.direction || '').toLowerCase() === 'put' ? 'put' : 'call';
              if (!subId) continue;
              parsed.push({
                instrumentId: subId,
                expiration,
                periodSec: Number(r.period ?? inferPeriodFromSymbol(subId, periodSec)),
                direction: dir,
                strike: Number.isFinite(Number(d.strike ?? r.strike)) ? Number(d.strike ?? r.strike) : null,
                askPrice: Number.isFinite(Number(d.ask)) ? Number(d.ask) : null,
                payoutPercent: Number.isFinite(Number(d.profit_percent)) ? Number(d.profit_percent) : null,
              });
            }
          } else {
            const dir =
              String(r.direction || '').toLowerCase() === 'put' || instrumentId.toUpperCase().endsWith('P')
                ? 'put'
                : 'call';
            parsed.push({
              instrumentId,
              expiration,
              periodSec,
              direction: dir,
              strike: Number.isFinite(Number(r.strike ?? r.value)) ? Number(r.strike ?? r.value) : null,
              askPrice: Number.isFinite(Number(r.ask)) ? Number(r.ask) : null,
              payoutPercent: Number.isFinite(Number(r.profit_percent)) ? Number(r.profit_percent) : null,
            });
          }
        }
        waiter.resolve(parsed);
      }
      return;
    }

    if (name === 'underlying-list' && msg && typeof msg === 'object') {
      const body = msg as Record<string, unknown>;
      const listType = String(body.type || '').toLowerCase();
      if (listType === 'digital-option' || listType === 'digital') {
        const parsedDigital = this.parseDigitalUnderlyingList(body);
        if (this.digitalWaiter) {
          clearTimeout(this.digitalWaiter.timer);
          const w = this.digitalWaiter;
          this.digitalWaiter = null;
          w.resolve(parsedDigital);
        }
        this.emit('assetsUpdated', this.getCachedAssets());
      } else if (listType === 'forex' || (!listType && this.cfdWaiter)) {
        const parsedMap = this.parseCfdUnderlyingList(body);
        if (this.cfdWaiter) {
          clearTimeout(this.cfdWaiter.timer);
          const w = this.cfdWaiter;
          this.cfdWaiter = null;
          w.resolve(parsedMap);
        }
        this.emit('assetsUpdated', this.getCachedAssets());
      }
      return;
    }

    if (name === 'order-placed-temp' || name === 'placed-order-temp') {
      const body = msg && typeof msg === 'object' ? (msg as Record<string, unknown>) : null;
      const waiter = this.forexOrderWaiters.get(reqId);
      if (waiter) {
        clearTimeout(waiter.timer);
        this.forexOrderWaiters.delete(reqId);
        const orderId = body && body.id !== undefined && body.id !== null ? String(body.id) : '';
        const statusOk =
          statusNum === null ||
          statusNum === 0 ||
          (statusNum >= 200 && statusNum < 400) ||
          (statusNum >= 2000 && statusNum < 3000);
        if (orderId && statusOk) {
          waiter.resolve({
            success: true,
            orderId,
            positionId: body?.position_id !== undefined && body?.position_id !== null ? String(body.position_id) : undefined,
            entryPrice: body?.price !== undefined ? Number(body.price) : undefined,
            rawBrokerResponse: serializeRawBrokerResponse(message),
          });
        } else {
          const details = extractBrokerErrorDetails(message, msg);
          if (details.category === 'ASSET_UNAVAILABLE' || isUnavailableRejectionMessage(details.summary)) {
            this.cfdCache.set(waiter.asset, {
              asset: waiter.asset,
              available: false,
              status: 'UNAVAILABLE',
              reason: details.summary,
              rejectionCategory: 'ASSET_UNAVAILABLE',
              availableLeverages: [],
              minAmount: null,
              checkedAt: Date.now(),
            });
            const existing = this.initAssetsCache.get(waiter.asset);
            if (existing) {
              existing.cfdSupported = false;
              existing.cfdAvailabilityStatus = 'UNAVAILABLE';
              existing.cfdReason = details.summary;
              this.initAssetsCache.set(waiter.asset, existing);
              this.emit('assetsUpdated', this.getCachedAssets());
            }
          }
          waiter.resolve({
            success: false,
            rejectionReason: details.summary,
            rejectionCategory: details.category,
            rawBrokerResponse: details.rawBrokerResponse,
          });
        }
      }
      return;
    }

    if (name === 'positions' && msg && typeof msg === 'object') {
      const body = msg as Record<string, unknown>;
      const rawList = Array.isArray(body.positions) ? body.positions : [];
      const forexUpdates: BrokerForexPositionUpdate[] = [];
      const optionPositions: BrokerOptionPositionRecord[] = [];
      for (const item of rawList) {
        if (!item || typeof item !== 'object') continue;
        const p = item as Record<string, unknown>;
        const instType = String(p.instrument_type || '').toLowerCase();
        if (instType === 'forex' || instType === 'cfd') {
          const posId = String(p.id || p.position_id || '');
          if (!posId) continue;
          const rawStatus = String(p.status || 'open').toLowerCase();
          const status: ForexPositionStatus = rawStatus === 'closed' ? 'CLOSED_AUTO' : 'OPEN';
          const unrealized = p.pnl !== undefined ? Number(p.pnl) : p.unrealized_pnl !== undefined ? Number(p.unrealized_pnl) : null;
          forexUpdates.push({
            positionId: posId,
            orderId: p.external_id !== undefined ? String(p.external_id) : undefined,
            asset: typeof p.instrument_id === 'string' ? p.instrument_id.replace('/', '') : undefined,
            status,
            entryPrice: p.open_quote !== undefined ? Number(p.open_quote) : null,
            currentPrice: p.current_quote !== undefined ? Number(p.current_quote) : null,
            closePrice: p.close_quote !== undefined ? Number(p.close_quote) : null,
            unrealizedPnl: unrealized !== null && Number.isFinite(unrealized) ? Number(unrealized.toFixed(2)) : null,
            realizedPnl:
              status !== 'OPEN' && unrealized !== null && Number.isFinite(unrealized)
                ? Number(unrealized.toFixed(2))
                : null,
          });
        } else {
          const parsedOpt = this.parseOptionPositionItem(p);
          if (parsedOpt) {
            optionPositions.push(parsedOpt);
          }
        }
      }
      if (reqId.startsWith('fxpos_') && this.forexPositionsWaiter) {
        clearTimeout(this.forexPositionsWaiter.timer);
        const w = this.forexPositionsWaiter;
        this.forexPositionsWaiter = null;
        w.resolve(forexUpdates);
      } else if (reqId && this.optionPositionsWaiters.has(reqId)) {
        const w = this.optionPositionsWaiters.get(reqId)!;
        clearTimeout(w.timer);
        this.optionPositionsWaiters.delete(reqId);
        w.resolve(optionPositions);
      } else {
        if (this.forexPositionsWaiter && forexUpdates.length > 0) {
          clearTimeout(this.forexPositionsWaiter.timer);
          const w = this.forexPositionsWaiter;
          this.forexPositionsWaiter = null;
          w.resolve(forexUpdates);
        }
        const firstEntry = this.optionPositionsWaiters.entries().next();
        if (!firstEntry.done) {
          const [fallbackReqId, w] = firstEntry.value;
          clearTimeout(w.timer);
          this.optionPositionsWaiters.delete(fallbackReqId);
          w.resolve(optionPositions);
        }
      }
      for (const u of forexUpdates) {
        this.emit('forexPositionUpdated', u);
      }
      for (const opt of optionPositions) {
        this.emit('optionPositionUpdated', opt);
      }
      return;
    }

    if (name === 'history-positions' && msg && typeof msg === 'object') {
      const body = msg as Record<string, unknown>;
      const rawList = Array.isArray(body.positions) ? body.positions : [];
      const historyItems: BrokerOptionPositionRecord[] = [];
      for (const item of rawList) {
        if (!item || typeof item !== 'object') continue;
        const parsed = this.parseOptionPositionItem(item as Record<string, unknown>);
        if (parsed) historyItems.push(parsed);
      }
      if (reqId && this.historyPositionsWaiters.has(reqId)) {
        const w = this.historyPositionsWaiters.get(reqId)!;
        clearTimeout(w.timer);
        this.historyPositionsWaiters.delete(reqId);
        w.resolve(historyItems);
      } else {
        const firstEntry = this.historyPositionsWaiters.entries().next();
        if (!firstEntry.done) {
          const [fallbackReqId, w] = firstEntry.value;
          clearTimeout(w.timer);
          this.historyPositionsWaiters.delete(fallbackReqId);
          w.resolve(historyItems);
        }
      }
      return;
    }

    if (name === 'close-position' && msg && typeof msg === 'object') {
      const body = msg as Record<string, unknown>;
      const waiter = this.forexCloseWaiters.get(reqId);
      if (waiter) {
        clearTimeout(waiter.timer);
        this.forexCloseWaiters.delete(reqId);
        if (body.error || body.message) {
          waiter.resolve({
            success: false,
            reason: String(body.message || body.error || 'Erro ao fechar posição Forex CFD.'),
          });
        } else {
          waiter.resolve({
            success: true,
            closePrice: body.close_quote !== undefined ? Number(body.close_quote) : null,
            realizedPnl: body.pnl !== undefined ? Number(body.pnl) : null,
          });
        }
      }
      return;
    }

    if (name === 'order-changed' && msg && typeof msg === 'object') {
      const body = msg as Record<string, unknown>;
      const instType = String(body.instrument_type || '').toLowerCase();
      if (instType === 'forex' || instType === 'cfd') {
        const orderId = body.id !== undefined ? String(body.id) : '';
        const positionId = body.position_id !== undefined ? String(body.position_id) : '';
        const statusStr = String(body.status || '').toLowerCase();
        if (orderId && positionId) {
          this.emit('forexPositionUpdated', {
            orderId,
            positionId,
            asset: typeof body.instrument_id === 'string' ? body.instrument_id.replace('/', '') : undefined,
            status: statusStr === 'rejected' || statusStr === 'canceled' ? 'REJECTED' : 'OPEN',
            entryPrice: body.avg_price !== undefined ? Number(body.avg_price) : null,
          } satisfies BrokerForexPositionUpdate);
        }
        return;
      }

      const orderId = body.id !== undefined ? String(body.id) : '';
      const positionId = body.position_id !== undefined ? String(body.position_id) : '';
      const statusStr = String(body.status || '').toLowerCase();
      if (orderId || positionId) {
        const linkedIds = Array.from(new Set([orderId, positionId].filter(Boolean)));
        const activeIdNum = Number(body.active_id ?? 0);
        const activeById = activeIdNum > 0 ? this.resolveActiveById(activeIdNum) : undefined;
        const optStatus: BrokerOptionPositionRecord['status'] =
          statusStr === 'rejected' || statusStr === 'canceled' ? 'REJECTED' : 'OPEN';
        this.emit('optionPositionUpdated', {
          positionId: positionId || orderId,
          orderId: orderId || null,
          linkedIds,
          asset:
            activeById?.name ??
            (typeof body.instrument_underlying === 'string'
              ? normalizeIQSymbol(body.instrument_underlying)
              : undefined),
          modality: instType.includes('digital')
            ? 'digital'
            : instType.includes('turbo')
              ? 'turbo'
              : instType.includes('binary')
                ? 'binary'
                : 'unknown',
          amount: parsePositiveNumber(body.execute_amount ?? body.amount ?? body.limit_price),
          status: optStatus,
          openPrice: body.avg_price !== undefined ? Number(body.avg_price) : null,
          rawBrokerResponse: serializeRawBrokerResponse(message),
        } satisfies BrokerOptionPositionRecord);
      }
      return;
    }

    if (name === 'position-changed' && msg && typeof msg === 'object') {
      const body = msg as Record<string, unknown>;
      const instType = String(body.instrument_type || '').toLowerCase();
      if (instType === 'forex' || instType === 'cfd') {
        const posId = String(body.id || body.position_id || '');
        const rawStatus = String(body.status || '').toLowerCase();
        const status: ForexPositionStatus = rawStatus === 'closed' ? 'CLOSED_AUTO' : 'OPEN';
        const pnl = body.pnl !== undefined ? Number(body.pnl) : body.close_profit !== undefined ? Number(body.close_profit) : null;
        if (posId) {
          const update: BrokerForexPositionUpdate = {
            positionId: posId,
            orderId: body.external_id !== undefined ? String(body.external_id) : undefined,
            asset: typeof body.instrument_id === 'string' ? body.instrument_id.replace('/', '') : undefined,
            status,
            entryPrice: body.open_quote !== undefined ? Number(body.open_quote) : null,
            currentPrice: body.current_quote !== undefined ? Number(body.current_quote) : null,
            closePrice: body.close_quote !== undefined ? Number(body.close_quote) : null,
            unrealizedPnl: status === 'OPEN' && pnl !== null && Number.isFinite(pnl) ? Number(pnl.toFixed(2)) : null,
            realizedPnl: status !== 'OPEN' && pnl !== null && Number.isFinite(pnl) ? Number(pnl.toFixed(2)) : null,
          };
          this.emit('forexPositionUpdated', update);
          for (const [wReqId, waiter] of this.forexCloseWaiters.entries()) {
            if (waiter.positionId === posId && status !== 'OPEN') {
              clearTimeout(waiter.timer);
              this.forexCloseWaiters.delete(wReqId);
              waiter.resolve({
                success: true,
                closePrice: update.closePrice,
                realizedPnl: update.realizedPnl,
              });
            }
          }
        }
        return;
      }

      const parsedOpt = this.parseOptionPositionItem(body);
      if (parsedOpt) {
        this.emit('optionPositionUpdated', parsedOpt);
        if (
          !parsedOpt.resultPending &&
          (parsedOpt.status === 'WIN' || parsedOpt.status === 'LOSS' || parsedOpt.status === 'EQUAL') &&
          typeof parsedOpt.profit === 'number' &&
          Number.isFinite(parsedOpt.profit)
        ) {
          this.emit('orderSettled', {
            orderId: parsedOpt.orderId || parsedOpt.positionId,
            positionId: parsedOpt.positionId,
            linkedIds: parsedOpt.linkedIds,
            asset: parsedOpt.asset,
            direction: parsedOpt.direction,
            amount: parsedOpt.amount ?? null,
            payoutAmount: parsedOpt.payoutAmount ?? null,
            status: parsedOpt.status,
            profit: parsedOpt.profit,
            openPrice: parsedOpt.openPrice ?? null,
            closePrice: parsedOpt.closePrice ?? null,
            closedAtMs: parsedOpt.closedAtMs ?? Date.now(),
            rawBrokerResponse: parsedOpt.rawBrokerResponse,
          } satisfies OrderSettlement);
          void this.refreshBalances().catch(() => {});
        }
      }
      return;
    }

    if (name === 'listInfoData' && Array.isArray(msg)) {
      let settledAny = false;
      for (const item of msg) {
        if (!item || typeof item !== 'object') continue;
        const row = item as Record<string, unknown>;
        if (Number(row.game_state) === 1 && row.id !== undefined) {
          const winStr = String(row.win || '').toLowerCase();
          const orderId = String(row.id);
          const profitAmount = Number(
            row.win_enrolled_amount ?? row.profit_amount ?? row.win_amount ?? NaN,
          );
          const amount = this.resolveNormalizedStakeAmount({
            idCandidates: [orderId],
            enrolledRaw: parsePositiveNumber(row.enrolled_amount ?? row.invest),
            rawAmount: parsePositiveNumber(row.amount ?? row.deposit),
            payoutHint: Number.isFinite(profitAmount) ? profitAmount : null,
          });
          if (amount === null || amount <= 0) continue;
          const activeIdNum = Number(row.active_id ?? 0);
          const activeDef = activeIdNum > 0 ? this.resolveActiveById(activeIdNum) : undefined;
          const dirRaw = String(row.direction ?? '').toLowerCase();
          const direction: TradeDirection | null =
            dirRaw === 'call' ? 'CALL' : dirRaw === 'put' ? 'PUT' : null;
          const sanitized = this.sanitizeOptionOutcome({
            winStr,
            amount,
            rawPayout: Number.isFinite(profitAmount) ? profitAmount : null,
          });
          const status: OrderSettlement['status'] | null =
            !sanitized.resultPending &&
            (sanitized.status === 'WIN' || sanitized.status === 'LOSS' || sanitized.status === 'EQUAL')
              ? sanitized.status
              : null;
          const profit = sanitized.profit;
          const payoutAmount = sanitized.payoutAmount;

          if (status && profit !== null) {
            settledAny = true;
            this.emit('orderSettled', {
              orderId,
              linkedIds: [orderId],
              asset:
                activeDef?.name ??
                (typeof row.active === 'string' && row.active.trim() ? normalizeIQSymbol(row.active) : undefined),
              direction,
              amount,
              payoutAmount,
              status,
              profit,
              openPrice: row.value !== undefined && Number.isFinite(Number(row.value)) ? Number(row.value) : null,
              closePrice:
                row.end_value !== undefined && Number.isFinite(Number(row.end_value))
                  ? Number(row.end_value)
                  : null,
              closedAtMs: this.normalizeEpochMs(row.expired ?? row.close_time) ?? Date.now(),
              rawBrokerResponse: serializeRawBrokerResponse(row),
            } satisfies OrderSettlement);
          }
        }
      }
      if (settledAny) {
        void this.refreshBalances().catch(() => {});
      }
      return;
    }

    if (name === 'api_game_betinfo_result' && msg && typeof msg === 'object') {
      const body = msg as Record<string, unknown>;
      if (body.isSuccessful && body.result && typeof body.result === 'object') {
        const dataMap = ((body.result as Record<string, unknown>).data || {}) as Record<string, Record<string, unknown>>;
        for (const [idKey, info] of Object.entries(dataMap)) {
          const cleanKey = idKey.trim().replace(/^#/, '');
          const winStr = String(info.win || '').toLowerCase();
          const grossProfitRaw = Number(
            info.win_enrolled_amount ?? info.profit ?? info.win_amount ?? info.profit_amount ?? NaN,
          );
          const normalizedDeposit = this.resolveNormalizedStakeAmount({
            idCandidates: [cleanKey],
            enrolledRaw: parsePositiveNumber(info.enrolled_amount ?? info.invest),
            rawAmount: parsePositiveNumber(info.deposit ?? info.amount),
            payoutHint: Number.isFinite(grossProfitRaw) ? grossProfitRaw : null,
          });
          const deposit = normalizedDeposit ?? 0;
          const activeIdNum = Number(info.active_id ?? 0);
          const activeDef = activeIdNum > 0 ? this.resolveActiveById(activeIdNum) : undefined;
          const asset =
            activeDef?.name ??
            (typeof info.active === 'string' && info.active.trim() ? normalizeIQSymbol(info.active) : undefined);
          const dirRaw = String(info.direction ?? '').toLowerCase();
          const direction: TradeDirection | null =
            dirRaw === 'call' ? 'CALL' : dirRaw === 'put' ? 'PUT' : null;
          const openPrice =
            info.value !== undefined && Number.isFinite(Number(info.value)) ? Number(info.value) : null;
          const closePrice =
            info.end_value !== undefined && Number.isFinite(Number(info.end_value))
              ? Number(info.end_value)
              : null;
          const openedAtMs = this.normalizeEpochMs(info.created ?? info.open_time);
          const expirationAtMs = this.normalizeEpochMs(info.expired ?? info.expiration_time);
          const closedAtMs =
            winStr !== ''
              ? this.normalizeEpochMs(info.close_time ?? info.expired ?? info.expiration_time) ?? Date.now()
              : null;
          const durationMinutes =
            openedAtMs && expirationAtMs && expirationAtMs > openedAtMs
              ? Math.max(1, Math.round((expirationAtMs - openedAtMs) / 60_000))
              : undefined;
          const rawStr = serializeRawBrokerResponse(info);

          let resolvedSettlement: OrderSettlement | null = null;
          const sanitizedBet =
            winStr !== '' || Number.isFinite(grossProfitRaw)
              ? this.sanitizeOptionOutcome({
                  winStr,
                  amount: deposit > 0 ? deposit : null,
                  rawPayout: Number.isFinite(grossProfitRaw) ? grossProfitRaw : null,
                })
              : { status: 'OPEN' as const, profit: null, payoutAmount: null, resultPending: false };
          const resolvedPosStatus: BrokerOptionPositionRecord['status'] = sanitizedBet.status;
          const resolvedNet: number | null = sanitizedBet.profit;
          const resolvedPayout: number | null = sanitizedBet.payoutAmount;
          const resultPending = sanitizedBet.resultPending;

          if (
            (resolvedPosStatus === 'WIN' ||
              resolvedPosStatus === 'LOSS' ||
              resolvedPosStatus === 'EQUAL') &&
            resolvedNet !== null
          ) {
            resolvedSettlement = {
              orderId: cleanKey,
              linkedIds: [cleanKey],
              asset,
              direction,
              amount: deposit > 0 ? deposit : null,
              payoutAmount: resolvedPayout,
              status: resolvedPosStatus,
              profit: resolvedNet,
              openPrice,
              closePrice,
              closedAtMs,
              rawBrokerResponse: rawStr,
            };
          }

          const waiter = this.betInfoWaiters.get(cleanKey);
          if (waiter) {
            clearTimeout(waiter.timer);
            this.betInfoWaiters.delete(cleanKey);
            waiter.resolve(resolvedSettlement);
          }

          const posWaiter = this.betInfoPositionWaiters.get(cleanKey);
          if (posWaiter) {
            clearTimeout(posWaiter.timer);
            this.betInfoPositionWaiters.delete(cleanKey);
            posWaiter.resolve({
              positionId: cleanKey,
              orderId: cleanKey,
              linkedIds: [cleanKey],
              asset,
              modality: durationMinutes !== undefined && durationMinutes <= 5 ? 'turbo' : 'binary',
              direction,
              amount: deposit > 0 ? deposit : null,
              durationMinutes,
              status: resolvedPosStatus,
              profit: resolvedNet,
              payoutAmount: resolvedPayout,
              resultPending,
              openPrice,
              closePrice,
              openedAtMs,
              closedAtMs,
              expirationAtMs,
              rawBrokerResponse: rawStr,
            });
          }
        }
      } else {
        // Complete pending betinfo waiters cleanly when broker indicates unsuccessful/empty lookup
        for (const [idKey, waiter] of this.betInfoWaiters.entries()) {
          clearTimeout(waiter.timer);
          this.betInfoWaiters.delete(idKey);
          waiter.resolve(null);
        }
        for (const [idKey, posWaiter] of this.betInfoPositionWaiters.entries()) {
          clearTimeout(posWaiter.timer);
          this.betInfoPositionWaiters.delete(idKey);
          posWaiter.resolve(null);
        }
      }
    }
  }

  private parseBalances(rawBalances: unknown[]): BrokerBalance[] {
    const result: BrokerBalance[] = [];
    for (const item of rawBalances) {
      if (!item || typeof item !== 'object') continue;
      const b = item as Record<string, unknown>;
      const type = Number(b.type);
      if (type !== 1 && type !== 2 && type !== 4) continue;
      const mode: AccountMode = type === 1 ? 'REAL' : type === 2 ? 'TOURNAMENT' : 'PRACTICE';
      const rawTournamentId = Number(b.tournament_id ?? b.tournamentId ?? 0);
      const tournamentId = Number.isFinite(rawTournamentId) && rawTournamentId > 0 ? rawTournamentId : null;
      const rawTournamentName = String(b.tournament_name ?? b.tournamentName ?? b.name ?? b.title ?? '').trim();
      const tournamentName =
        mode === 'TOURNAMENT'
          ? rawTournamentName || (tournamentId ? `Torneio #${tournamentId}` : `Torneio #${Number(b.id)}`)
          : null;
      result.push({
        id: Number(b.id),
        type,
        mode,
        amount: Number(b.amount ?? 0),
        currency: String(b.currency || 'USD'),
        ...(tournamentId ? { tournamentId } : {}),
        ...(tournamentName
          ? { tournamentName, label: tournamentName }
          : { label: mode === 'REAL' ? 'Conta REAL' : 'Conta DEMO' }),
      });
    }
    return result;
  }

  private parseDigitalUnderlyingList(data: Record<string, unknown>): Map<string, DigitalUnderlyingEntry> {
    const now = Date.now();
    const rawList = Array.isArray(data.underlying) ? data.underlying : [];
    const nextMap = new Map<string, DigitalUnderlyingEntry>();

    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const u = item as Record<string, unknown>;
      const activeId = Number(u.active_id ?? u.id ?? 0);
      const rawName = String(u.name || u.underlying || '').trim();
      const cleanName = normalizeIQSymbol(rawName);
      if (!cleanName) continue;

      const resolved =
        this.resolveActiveByName(cleanName) ??
        this.resolveActiveById(activeId) ??
        this.registerDynamicActive(activeId, cleanName);
      const name = resolved?.name ?? cleanName;
      if (Number.isFinite(activeId) && activeId > 0) {
        this.dynamicActivesById.set(activeId, {
          id: activeId,
          name,
          category: resolved?.category ?? inferIQCategory(name),
        });
      }

      const suspended = Boolean(u.is_suspended ?? u.suspended);
      const rawEnabled = u.is_enabled ?? u.enabled;
      const hasEnabledFlag = typeof rawEnabled === 'boolean' || typeof rawEnabled === 'number';
      const flagOpen = hasEnabledFlag ? (rawEnabled === true || Number(rawEnabled) === 1) : !suspended;
      const sched = this.isScheduleOpen(u.schedule);
      const open = flagOpen && !suspended && (!sched.hasSchedule || sched.openNow);
      const rawProfit = Number(u.profit ?? u.payout ?? u.deadtime_profit ?? NaN);
      const payoutPercent =
        open && Number.isFinite(rawProfit) && rawProfit > 0
          ? Math.round(rawProfit <= 1 ? rawProfit * 100 : rawProfit)
          : open
            ? 85
            : null;
      const minAmount = parsePositiveNumber(u.minimal_bet ?? u.min_bet ?? u.min_amount);
      const maxAmount = parsePositiveNumber(u.maximal_bet ?? u.max_bet ?? u.max_amount);

      const prevDig = nextMap.get(name);
      if (prevDig && prevDig.open && !open) {
        continue;
      }

      const existingSched = this.assetSchedules.get(name) ?? {};
      this.assetSchedules.set(name, { ...existingSched, digital: u.schedule });

      nextMap.set(name, {
        underlying: name,
        rawUnderlying: rawName || name,
        activeId: Number.isFinite(activeId) && activeId > 0 ? activeId : (resolved?.id ?? 0),
        open,
        scheduleOpen: sched.openNow,
        scheduleRaw: u.schedule,
        suspended,
        payoutPercent,
        minAmount,
        maxAmount,
        checkedAt: now,
      });
    }

    this.digitalCache = nextMap;
    this.digitalFetchedAt = now;
    this.reconcileAssetModalities(now);
    return nextMap;
  }

  private parseCfdUnderlyingList(data: Record<string, unknown>): Map<string, CfdAvailabilityCheck> {
    const now = Date.now();
    const rawList = Array.isArray(data.underlying) ? data.underlying : [];
    const nextCache = new Map<string, CfdAvailabilityCheck>();

    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const u = item as Record<string, unknown>;
      const activeId = Number(u.active_id ?? u.id ?? 0);
      const rawName = String(u.name || '').trim();
      const cleanName = normalizeIQSymbol(rawName);
      const matched =
        this.resolveActiveByName(cleanName) ??
        this.resolveActiveById(activeId) ??
        this.registerDynamicActive(activeId, cleanName);
      if (!matched) continue;

      const suspended = Boolean(u.is_suspended ?? u.suspended);
      const rawEnabled = u.is_enabled ?? u.enabled;
      const flagOpen =
        rawEnabled === undefined ? true : rawEnabled === true || Number(rawEnabled) === 1;
      const sched = this.isScheduleOpen(u.schedule);
      const enabled = flagOpen && !suspended && (!sched.hasSchedule || sched.openNow);

      const leveragesRaw = Array.isArray(u.leverages)
        ? u.leverages
        : Array.isArray(u.leverage_list)
          ? u.leverage_list
          : [];
      const availableLeverages = leveragesRaw
        .map((v) => Number(v))
        .filter((v) => Number.isFinite(v) && v >= 1);
      const minAmountRaw = u.min_amount ?? u.minimal_bet;
      const minAmount =
        typeof minAmountRaw === 'number' && Number.isFinite(minAmountRaw) && minAmountRaw > 0
          ? minAmountRaw
          : null;

      nextCache.set(matched.name, {
        asset: matched.name,
        available: enabled,
        status: enabled ? 'AVAILABLE' : 'UNAVAILABLE',
        reason: enabled
          ? `Forex CFD ativo em ${matched.name} na IQ Option.`
          : `Forex CFD suspenso ou fechado em ${matched.name} na IQ Option.`,
        rejectionCategory: enabled ? undefined : 'ASSET_UNAVAILABLE',
        availableLeverages,
        minAmount,
        checkedAt: now,
      });
    }

    this.cfdCache = nextCache;
    this.cfdFetchedAt = now;
    this.reconcileAssetModalities(now);
    return nextCache;
  }

  private reconcileAssetModalities(now: number): void {
    const allNames = new Set<string>([
      ...this.initAssetsCache.keys(),
      ...this.digitalCache.keys(),
      ...this.cfdCache.keys(),
    ]);

    for (const name of allNames) {
      const def = this.resolveActiveByName(name);
      const existing = this.initAssetsCache.get(name);
      const dig = this.digitalCache.get(name);
      const cfd = this.cfdCache.get(name);

      const turboCooldown = this.getActiveCooldown(name, 'turbo');
      const binaryCooldown = this.getActiveCooldown(name, 'binary');
      const digitalCooldown = this.getActiveCooldown(name, 'digital');

      const turboOpen = turboCooldown ? false : existing?.turboOpen;
      const binaryOpen = binaryCooldown ? false : existing?.binaryOpen;
      const digitalOpen = digitalCooldown ? false : (dig ? dig.open : existing?.digitalOpen);
      const turboPayout = turboOpen ? (existing?.turboPayoutPercent ?? null) : null;
      const binaryPayout = binaryOpen ? (existing?.binaryPayoutPercent ?? null) : null;
      const digitalPayout = digitalOpen ? (dig?.payoutPercent ?? existing?.digitalPayoutPercent ?? null) : null;

      const modalities: MarketModality[] = [];
      if (turboOpen === true) modalities.push('turbo');
      if (binaryOpen === true) modalities.push('binary');
      if (digitalOpen === true) modalities.push('digital');
      if (cfd?.available) modalities.push('forex');

      const anyOptionOpen = turboOpen === true || binaryOpen === true || digitalOpen === true;
      const hasAnyFlag =
        turboOpen !== undefined || binaryOpen !== undefined || digitalOpen !== undefined;

      const turboStatus: AssetMarketInfo['turboStatus'] = turboCooldown
        ? 'SUSPENDED'
        : existing?.turboStatus ?? (turboOpen === true ? 'OPEN' : turboOpen === false ? 'CLOSED' : 'UNKNOWN');
      const binaryStatus: AssetMarketInfo['binaryStatus'] = binaryCooldown
        ? 'SUSPENDED'
        : existing?.binaryStatus ?? (binaryOpen === true ? 'OPEN' : binaryOpen === false ? 'CLOSED' : 'UNKNOWN');
      const digitalStatus: AssetMarketInfo['digitalStatus'] = digitalCooldown
        ? 'SUSPENDED'
        : dig
          ? dig.suspended
            ? 'SUSPENDED'
            : dig.open
              ? 'OPEN'
              : 'CLOSED'
          : (existing?.digitalStatus ?? (digitalOpen === true ? 'OPEN' : digitalOpen === false ? 'CLOSED' : 'UNKNOWN'));

      const otc = existing?.otc ?? name.endsWith('-OTC');
      const id =
        existing?.turboActiveId ??
        existing?.binaryActiveId ??
        dig?.activeId ??
        existing?.id ??
        def?.id ??
        0;
      const category = existing?.category ?? def?.category ?? inferIQCategory(name);

      const minAmount =
        existing?.turboMinAmount ??
        existing?.binaryMinAmount ??
        dig?.minAmount ??
        existing?.minAmount ??
        null;
      const maxAmount =
        existing?.turboMaxAmount ??
        existing?.binaryMaxAmount ??
        dig?.maxAmount ??
        existing?.maxAmount ??
        null;

      const turboExps = existing?.turboSupportedExpirations;
      const binaryExps = existing?.binarySupportedExpirations;
      const digitalExps = digitalOpen !== undefined ? [1, 5, 15] : existing?.digitalSupportedExpirations;
      const combinedSupportedExps = Array.from(
        new Set([
          ...(turboOpen === true && turboExps ? turboExps : []),
          ...(binaryOpen === true && binaryExps ? binaryExps : []),
          ...(digitalOpen === true && digitalExps ? digitalExps : []),
          ...(!anyOptionOpen ? [...(turboExps ?? []), ...(binaryExps ?? []), ...(digitalExps ?? [])] : []),
        ]),
      ).sort((a, b) => a - b);

      let availabilityStatus: AssetMarketInfo['availabilityStatus'] = 'UNKNOWN';
      let optionType: AssetMarketInfo['optionType'] = 'unknown';
      let payoutPercent: number | null = null;
      let availabilityReason = 'A IQ Option não forneceu disponibilidade para este ativo (estado desconhecido).';

      if (anyOptionOpen) {
        availabilityStatus = 'AVAILABLE';
        optionType = turboOpen ? 'turbo' : binaryOpen ? 'binary' : 'digital';
        payoutPercent = turboOpen
          ? turboPayout
          : binaryOpen
            ? binaryPayout
            : digitalPayout;
        const labels: string[] = [];
        if (turboOpen) labels.push('Turbo');
        if (binaryOpen) labels.push('Binárias');
        if (digitalOpen) labels.push('Digital');
        if (cfd?.available) labels.push('Forex CFD');
        availabilityReason = `Disponível em ${labels.join(', ')}`;
      } else if (hasAnyFlag) {
        availabilityStatus = 'UNAVAILABLE';
        optionType = 'closed';
        const hasSuspended =
          turboStatus === 'SUSPENDED' || binaryStatus === 'SUSPENDED' || digitalStatus === 'SUSPENDED';
        availabilityReason =
          turboCooldown?.reason ||
          binaryCooldown?.reason ||
          digitalCooldown?.reason ||
          (cfd?.available
            ? 'ATIVO FECHADO em Opções neste momento (Forex CFD aberto)'
            : hasSuspended
              ? `ATIVO SUSPENSO em ${name}: instrumento suspenso pela IQ Option neste momento.`
              : `ATIVO FECHADO em ${name}: mercado fechado pela IQ Option neste momento.`);
      }

      this.initAssetsCache.set(name, {
        ...(existing ?? {}),
        id,
        name,
        category,
        isOpen: anyOptionOpen,
        payoutPercent,
        optionType,
        availabilityStatus,
        availabilityReason,
        turboOpen,
        binaryOpen,
        digitalOpen,
        turboStatus,
        binaryStatus,
        digitalStatus,
        turboPayoutPercent: turboPayout,
        binaryPayoutPercent: binaryPayout,
        digitalPayoutPercent: digitalPayout,
        turboActiveId: existing?.turboActiveId ?? null,
        binaryActiveId: existing?.binaryActiveId ?? null,
        digitalActiveId: dig?.activeId ?? existing?.digitalActiveId ?? null,
        digitalUnderlying: dig?.rawUnderlying ?? existing?.digitalUnderlying ?? null,
        minAmount,
        maxAmount,
        turboMinAmount: existing?.turboMinAmount ?? null,
        turboMaxAmount: existing?.turboMaxAmount ?? null,
        binaryMinAmount: existing?.binaryMinAmount ?? null,
        binaryMaxAmount: existing?.binaryMaxAmount ?? null,
        deadtimeSeconds: existing?.turboDeadtimeSeconds ?? existing?.deadtimeSeconds ?? 30,
        turboDeadtimeSeconds: existing?.turboDeadtimeSeconds ?? 30,
        binaryDeadtimeSeconds: existing?.binaryDeadtimeSeconds ?? 300,
        supportedExpirations: combinedSupportedExps.length > 0 ? combinedSupportedExps : existing?.supportedExpirations,
        turboSupportedExpirations: turboExps,
        binarySupportedExpirations: binaryExps,
        digitalSupportedExpirations: digitalExps,
        supportedModalities: modalities,
        otc,
        scheduleOpenNow: dig?.scheduleOpen ?? existing?.scheduleOpenNow,
        isListed: true,
        purchasableNow: anyOptionOpen,
        cooldownUntil: turboCooldown?.until ?? binaryCooldown?.until ?? digitalCooldown?.until ?? null,
        lastRejectionReason:
          turboCooldown?.reason ??
          binaryCooldown?.reason ??
          digitalCooldown?.reason ??
          existing?.lastRejectionReason ??
          null,
        binarySupported: anyOptionOpen,
        cfdSupported: Boolean(cfd?.available),
        cfdAvailabilityStatus: cfd ? cfd.status : this.cfdFetchedAt > 0 ? 'UNAVAILABLE' : 'UNKNOWN',
        cfdReason: cfd
          ? cfd.reason
          : this.cfdFetchedAt > 0
            ? `Ativo ${name} sem disponibilidade Forex CFD confirmada nesta conta IQ Option.`
            : 'A aguardar verificação Forex CFD na IQ Option.',
        cfdAvailableLeverages: cfd?.availableLeverages,
        cfdMinAmount: cfd?.minAmount ?? null,
        lastCheckedAt: now,
      });
    }
  }

  private parseInitializationData(data: Record<string, unknown>): AssetMarketInfo[] {
    const now = Date.now();
    const map = new Map<string, AssetMarketInfo>();

    const makeBaseEntry = (def: ActiveDefinition): AssetMarketInfo => {
      const prevCfd = this.cfdCache.get(def.name);
      const prevDig = this.digitalCache.get(def.name);
      return {
        id: def.id,
        name: def.name,
        category: def.category,
        isOpen: false,
        payoutPercent: null,
        optionType: 'unknown',
        availabilityStatus: 'UNKNOWN',
        availabilityReason: 'A IQ Option não forneceu informação de disponibilidade para este ativo.',
        turboOpen: undefined,
        binaryOpen: undefined,
        digitalOpen: prevDig?.open,
        turboStatus: 'UNKNOWN',
        binaryStatus: 'UNKNOWN',
        digitalStatus: prevDig ? (prevDig.suspended ? 'SUSPENDED' : prevDig.open ? 'OPEN' : 'CLOSED') : 'UNKNOWN',
        turboPayoutPercent: null,
        binaryPayoutPercent: null,
        digitalPayoutPercent: prevDig?.open ? prevDig.payoutPercent : null,
        turboActiveId: null,
        binaryActiveId: null,
        digitalActiveId: prevDig?.activeId ?? null,
        digitalUnderlying: prevDig?.rawUnderlying ?? null,
        minAmount: prevDig?.minAmount ?? null,
        maxAmount: prevDig?.maxAmount ?? null,
        turboMinAmount: null,
        turboMaxAmount: null,
        binaryMinAmount: null,
        binaryMaxAmount: null,
        deadtimeSeconds: 30,
        turboDeadtimeSeconds: 30,
        binaryDeadtimeSeconds: 300,
        supportedModalities: [],
        otc: def.name.endsWith('-OTC'),
        binarySupported: false,
        cfdSupported: Boolean(prevCfd?.available),
        cfdAvailabilityStatus: prevCfd ? prevCfd.status : this.cfdFetchedAt > 0 ? 'UNAVAILABLE' : 'UNKNOWN',
        cfdReason: prevCfd
          ? prevCfd.reason
          : this.cfdFetchedAt > 0
            ? `Ativo ${def.name} não disponível em Forex CFD nesta conta IQ Option.`
            : 'A aguardar verificação Forex CFD na IQ Option.',
        cfdAvailableLeverages: prevCfd?.availableLeverages,
        cfdMinAmount: prevCfd?.minAmount ?? null,
        lastCheckedAt: now,
      };
    };

    for (const def of IQ_ACTIVES) {
      map.set(def.name, makeBaseEntry(def));
    }
    for (const def of this.dynamicActivesByName.values()) {
      if (!map.has(def.name)) {
        map.set(def.name, makeBaseEntry(def));
      }
    }

    for (const optionKey of ['turbo', 'binary'] as const) {
      const section = data[optionKey] as Record<string, unknown> | undefined;
      const actives = section?.actives as Record<string, Record<string, unknown>> | undefined;
      if (!actives) continue;

      for (const [keyId, activeObj] of Object.entries(actives)) {
        if (!activeObj || typeof activeObj !== 'object') continue;
        const rawName = String(activeObj.name || activeObj.ticker || '');
        const cleanName = normalizeIQSymbol(rawName);
        const numericId = Number(activeObj.id ?? keyId ?? 0);
        if (!cleanName) continue;

        let def = this.resolveActiveByName(cleanName);
        if (!def && Number.isFinite(numericId) && numericId > 0) {
          def = this.registerDynamicActive(numericId, cleanName) ?? undefined;
        }
        const entryKey = def?.name ?? cleanName;
        let existing = map.get(entryKey);
        if (!existing && def) {
          existing = makeBaseEntry(def);
          map.set(entryKey, existing);
        }
        if (!existing) continue;

        if (Number.isFinite(numericId) && numericId > 0) {
          this.dynamicActivesById.set(numericId, {
            id: numericId,
            name: entryKey,
            category: existing.category,
          });
        }

        const rawEnabled = activeObj.enabled ?? activeObj.is_enabled;
        const hasExplicitEnabled =
          typeof rawEnabled === 'boolean' || rawEnabled === 1 || rawEnabled === 0;
        if (!hasExplicitEnabled) {
          continue;
        }

        const flagEnabled = rawEnabled === true || rawEnabled === 1;
        const suspended = Boolean(activeObj.is_suspended ?? activeObj.suspended);
        const sched = this.isScheduleOpen(activeObj.schedule);
        const cooldown = this.getActiveCooldown(entryKey, optionKey);

        const optionMeta = activeObj.option as Record<string, Record<string, unknown>> | undefined;
        const commission = Number(optionMeta?.profit?.commission ?? 0);
        const optionExplicitDisabled =
          optionMeta && typeof optionMeta.enabled === 'boolean' ? optionMeta.enabled === false : false;
        const rawPayout = Number.isFinite(commission) ? Math.max(0, Math.round(100 - commission)) : 0;
        const payoutUsable = !optionExplicitDisabled && rawPayout > 0;
        const enabled =
          flagEnabled &&
          !suspended &&
          payoutUsable &&
          (!sched.hasSchedule || sched.openNow) &&
          !cooldown;

        const alreadyOpenForModality =
          optionKey === 'turbo' ? existing.turboOpen === true : existing.binaryOpen === true;
        if (alreadyOpenForModality && !enabled) {
          // Do not let a closed legacy duplicate (e.g. EURUSD id=1) overwrite an open entry (e.g. EURUSD-op id=1861)
          continue;
        }

        existing.scheduleOpenNow = sched.openNow;
        const prevSched = this.assetSchedules.get(entryKey) ?? {};
        this.assetSchedules.set(entryKey, {
          ...prevSched,
          [optionKey]: activeObj.schedule,
        });

        const payout = enabled ? rawPayout : null;

        const minBet = parsePositiveNumber(
          activeObj.minimal_bet ?? activeObj.min_bet ?? optionMeta?.minimal_bet,
        );
        const maxBet = parsePositiveNumber(
          activeObj.maximal_bet ?? activeObj.max_bet ?? optionMeta?.maximal_bet,
        );
        const deadtime = extractDeadtimeSeconds(activeObj, optionMeta);
        const modStatus: 'OPEN' | 'CLOSED' | 'SUSPENDED' =
          suspended || !payoutUsable
            ? 'SUSPENDED'
            : !flagEnabled || !sched.openNow
              ? 'CLOSED'
              : cooldown
                ? 'SUSPENDED'
                : 'OPEN';

        if (optionKey === 'turbo') {
          existing.turboOpen = enabled;
          existing.turboStatus = modStatus;
          existing.turboPayoutPercent = payout;
          if (deadtime !== null) {
            existing.turboDeadtimeSeconds = deadtime;
            existing.deadtimeSeconds = deadtime;
          }
          if (Number.isFinite(numericId) && numericId > 0) {
            existing.turboActiveId = numericId;
            if (enabled || !existing.binaryActiveId) {
              existing.id = numericId;
            }
          }
          if (minBet !== null) existing.turboMinAmount = minBet;
          if (maxBet !== null) existing.turboMaxAmount = maxBet;
          const turboExps = extractSupportedExpirations('turbo', optionMeta, deadtime);
          existing.turboSupportedExpirations = turboExps;
          existing.supportedExpirations = turboExps;
        } else {
          existing.binaryOpen = enabled;
          existing.binaryStatus = modStatus;
          existing.binaryPayoutPercent = payout;
          if (deadtime !== null) {
            existing.binaryDeadtimeSeconds = deadtime;
          }
          if (Number.isFinite(numericId) && numericId > 0) {
            existing.binaryActiveId = numericId;
            if (enabled && !existing.turboOpen) {
              existing.id = numericId;
            }
          }
          if (minBet !== null) existing.binaryMinAmount = minBet;
          if (maxBet !== null) existing.binaryMaxAmount = maxBet;
          const binaryExps = extractSupportedExpirations('binary', optionMeta, deadtime);
          existing.binarySupportedExpirations = binaryExps;
          if (!existing.supportedExpirations || existing.supportedExpirations.length === 0) {
            existing.supportedExpirations = binaryExps;
          }
        }
      }
    }

    this.initAssetsCache = map;
    this.initDataFetchedAt = now;
    this.reconcileAssetModalities(now);
    return Array.from(this.initAssetsCache.values());
  }
}

function timerIfAny(waiter: { timer: NodeJS.Timeout }): NodeJS.Timeout {
  return waiter.timer;
}
