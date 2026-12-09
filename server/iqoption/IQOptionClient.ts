import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import type {
  AccountMode,
  AssetMarketInfo,
  BrokerBalance,
  BrokerId,
  Candle,
  ConnectionStatus,
  ForexDirection,
  ForexPositionStatus,
  MarketModality,
  TradeDirection,
} from '../../shared/types.ts';
import type {
  AssetAvailabilityCheck,
  BinaryOrderResult,
  BrokerClient,
  BrokerForexPositionUpdate,
  BrokerLoginResult,
  CfdAvailabilityCheck,
  ForexOrderResult,
  OrderSettlement,
} from '../broker/BrokerClient.ts';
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

// Replicates iqoptionapi/expiration.py get_expiration_time(timestamp, duration)
export function computeExpirationTime(serverTimestampSec: number, durationMinutes: number): {
  expTimestamp: number;
  optionTypeId: 1 | 3; // 3 = turbo (<=5m), 1 = binary (>5m)
} {
  const nowSec = Math.floor(serverTimestampSec);
  const baseMinute = nowSec - (nowSec % 60);
  const firstStep = (baseMinute + 60 - nowSec) > 30 ? baseMinute + 60 : baseMinute + 120;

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
  activeId: number;
  open: boolean;
  scheduleOpen: boolean;
  suspended: boolean;
  payoutPercent: number | null;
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

export class IQOptionClient extends EventEmitter implements BrokerClient {
  readonly brokerId: BrokerId = 'IQ_OPTION';
  readonly brokerLabel = 'IQ Option';
  private ws: WebSocket | null = null;
  private ssid: string | null = null;
  private status: ConnectionStatus = 'DISCONNECTED';
  private serverTimestampSec: number = Math.floor(Date.now() / 1000);
  private balances: BrokerBalance[] = [];
  private activeBalanceId: number | null = null;
  private accountMode: AccountMode = 'PRACTICE';
  private userEmail = '';
  private userName = '';
  private requestSeq = 1;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private manualClose = false;
  private dynamicActivesByName = new Map<string, ActiveDefinition>();
  private dynamicActivesById = new Map<number, ActiveDefinition>();
  private lastKnownSpot = new Map<string, number>();
  private initAssetsCache: Map<string, AssetMarketInfo> = new Map();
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
    PendingWaiter<BinaryOrderResult> & { asset: string; durationMinutes: number; modality: 'turbo' | 'binary' | 'digital' }
  > = new Map();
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
  private betInfoWaiters: Map<string, PendingWaiter<OrderSettlement | null>> = new Map();
  private profileWaiter: PendingWaiter<{ balances: BrokerBalance[]; email: string; name: string }> | null = null;
  private balancesWaiter: PendingWaiter<BrokerBalance[]> | null = null;
  private initDataWaiter: PendingWaiter<AssetMarketInfo[]> | null = null;
  private subscribedCandles = new Set<string>();

  constructor() {
    super();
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

  getServerTimestampSec(): number {
    return this.serverTimestampSec;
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
    this.subscribedCandles.clear();
    this.initAssetsCache.clear();
    this.initDataFetchedAt = 0;
    this.initRefreshInFlight = null;
    this.cfdCache.clear();
    this.cfdFetchedAt = 0;
    this.cfdRefreshInFlight = null;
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

      const ws = new WebSocket('wss://iqoption.com/echo/websocket', {
        headers: {
          Origin: 'https://iqoption.com',
          'User-Agent': BROWSER_USER_AGENT,
        },
      });
      this.ws = ws;

      let settled = false;
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Tempo limite esgotado ao ligar ao WebSocket da IQ Option.'));
        }
      }, 12000);

      ws.on('open', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          resolve();
        }
      });

      ws.on('message', (raw) => {
        this.handleMessage(raw.toString());
      });

      ws.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error(`Erro WebSocket IQ Option: ${err.message}`));
        } else {
          this.emit('brokerError', err.message);
        }
      });

      ws.on('close', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error('Ligação WebSocket encerrada pela IQ Option antes da autenticação.'));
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
    const existing = ACTIVE_BY_NAME.get(clean) ?? ACTIVE_BY_ID.get(id);
    if (existing) return existing;
    const def: ActiveDefinition = {
      id,
      name: clean,
      category: inferIQCategory(clean),
    };
    this.dynamicActivesByName.set(clean, def);
    this.dynamicActivesById.set(id, def);
    return def;
  }

  private isScheduleOpen(scheduleRaw: unknown): { hasSchedule: boolean; openNow: boolean } {
    if (!Array.isArray(scheduleRaw) || scheduleRaw.length === 0) {
      return { hasSchedule: false, openNow: true };
    }
    const nowSec = this.serverTimestampSec || Math.floor(Date.now() / 1000);
    let validSlots = 0;
    let openNow = false;
    for (const slot of scheduleRaw) {
      let from = 0;
      let to = 0;
      if (Array.isArray(slot) && slot.length >= 2) {
        from = Number(slot[0]);
        to = Number(slot[1]);
      } else if (slot && typeof slot === 'object') {
        const s = slot as Record<string, unknown>;
        from = Number(s.open ?? s.from ?? s.start ?? 0);
        to = Number(s.close ?? s.to ?? s.end ?? 0);
      }
      if (from > 1_500_000_000 && to > from) {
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
  ): AssetAvailabilityCheck {
    const now = Date.now();
    const cleanAsset = normalizeIQSymbol(asset);
    if (this.status !== 'CONNECTED' || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return {
        asset: cleanAsset,
        available: false,
        status: 'UNKNOWN',
        reason: 'Ligação WebSocket com a IQ Option indisponível para validar o ativo.',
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
        reason: `Informação de disponibilidade de ${cleanAsset} desatualizada na IQ Option (estado desconhecido).`,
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
        optionType: 'unknown',
        payoutPercent: null,
        checkedAt: now,
        assetInfo: info,
      };
    }

    const { optionTypeId } = computeExpirationTime(this.serverTimestampSec, durationMinutes);
    const requiredType: 'turbo' | 'binary' = optionTypeId === 3 ? 'turbo' : 'binary';

    if (requiredType === 'turbo' && info.turboOpen === true) {
      return {
        asset: cleanAsset,
        available: true,
        status: 'AVAILABLE',
        reason: `Ativo ${cleanAsset} disponível em Turbo (${durationMinutes} min).`,
        optionType: 'turbo',
        payoutPercent: info.turboPayoutPercent ?? info.payoutPercent,
        checkedAt: now,
        assetInfo: info,
      };
    }

    if (requiredType === 'binary' && info.binaryOpen === true) {
      return {
        asset: cleanAsset,
        available: true,
        status: 'AVAILABLE',
        reason: `Ativo ${cleanAsset} disponível em Binárias (${durationMinutes} min).`,
        optionType: 'binary',
        payoutPercent: info.binaryPayoutPercent ?? info.payoutPercent,
        checkedAt: now,
        assetInfo: info,
      };
    }

    const digitalSupportsDuration = [1, 5, 15].includes(durationMinutes);
    if (allowDigitalFallback && digitalSupportsDuration && info.digitalOpen === true) {
      return {
        asset: cleanAsset,
        available: true,
        status: 'AVAILABLE',
        reason: `Ativo ${cleanAsset} disponível em Opções Digitais (${durationMinutes} min).`,
        optionType: 'digital',
        payoutPercent: info.digitalPayoutPercent ?? info.payoutPercent,
        checkedAt: now,
        assetInfo: info,
      };
    }

    if (
      info.turboOpen === false ||
      info.binaryOpen === false ||
      info.digitalOpen === false
    ) {
      return {
        asset: cleanAsset,
        available: false,
        status: 'UNAVAILABLE',
        reason:
          info.digitalOpen === true && !digitalSupportsDuration
            ? `Ativo ${cleanAsset} está aberto apenas em Digital (expiração ${durationMinutes} min incompatível; use 1, 5 ou 15 min).`
            : info.binaryOpen === true
              ? `Ativo ${cleanAsset} indisponível para Turbo (${durationMinutes} min); apenas Binárias aberto na IQ Option.`
              : info.turboOpen === true
                ? `Ativo ${cleanAsset} indisponível para Binárias (${durationMinutes} min); apenas Turbo aberto na IQ Option.`
                : info.availabilityReason || `Ativo ${cleanAsset} fechado ou suspenso na IQ Option neste momento.`,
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
      optionType: 'unknown',
      payoutPercent: null,
      checkedAt: now,
      assetInfo: info,
    };
  }

  async verifyAssetAvailability(
    asset: string,
    durationMinutes: number,
    options?: { forceRefresh?: boolean; allowDigitalFallback?: boolean },
  ): Promise<AssetAvailabilityCheck> {
    const now = Date.now();
    const cleanAsset = normalizeIQSymbol(asset);
    if (this.status !== 'CONNECTED' || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return {
        asset: cleanAsset,
        available: false,
        status: 'UNKNOWN',
        reason: 'Ligação WebSocket com a IQ Option indisponível para validar o ativo.',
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
    );
  }

  markAssetUnavailable(asset: string, reason: string, durationMinutes?: number): void {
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
      } else {
        const { optionTypeId } = computeExpirationTime(this.serverTimestampSec, durationMinutes);
        if (optionTypeId === 3) turboOpen = false;
        else binaryOpen = false;
      }
    } else {
      turboOpen = false;
      binaryOpen = false;
      digitalOpen = false;
    }

    const modalities: MarketModality[] = [];
    if (turboOpen) modalities.push('turbo');
    if (binaryOpen) modalities.push('binary');
    if (digitalOpen) modalities.push('digital');
    if (existing?.cfdSupported) modalities.push('forex');

    const stillOpenOption = Boolean(turboOpen) || Boolean(binaryOpen) || Boolean(digitalOpen);
    const otc = existing?.otc ?? cleanAsset.endsWith('-OTC');
    const updated: AssetMarketInfo = {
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
      availabilityReason: reason,
      turboOpen,
      binaryOpen,
      digitalOpen,
      turboPayoutPercent: turboOpen ? (existing?.turboPayoutPercent ?? null) : null,
      binaryPayoutPercent: binaryOpen ? (existing?.binaryPayoutPercent ?? null) : null,
      digitalPayoutPercent: digitalOpen ? (existing?.digitalPayoutPercent ?? null) : null,
      supportedModalities: modalities,
      otc,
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
    const active = this.resolveActiveByName(activeName);
    if (!active) {
      throw new Error(`Ativo desconhecido na IQ Option: ${activeName}`);
    }
    const reqId = this.nextRequestId('cnd');
    const toTs = Math.floor(this.serverTimestampSec || Date.now() / 1000);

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
              this.lastKnownSpot.set(active.name, lastClose);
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
            active_id: active.id,
            size: intervalSeconds,
            to: toTs,
            count,
            '': active.id,
          },
        },
        reqId,
      );
    });
  }

  private async fetchDigitalInstruments(assetName: string, activeId: number): Promise<DigitalInstrumentEntry[]> {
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
            underlying: assetName,
          },
        },
        reqId,
      );
    });
  }

  private async buyDigitalOption(params: {
    asset: string;
    activeId: number;
    amount: number;
    direction: TradeDirection;
    durationMinutes: number;
  }): Promise<BinaryOrderResult> {
    if (!this.activeBalanceId || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return { success: false, rejectionReason: 'Sessão IQ Option indisponível para ordem Digital.' };
    }
    const instruments = await this.fetchDigitalInstruments(params.asset, params.activeId);
    const targetPeriodSec = params.durationMinutes * 60;
    const nowSec = Math.floor(this.serverTimestampSec || Date.now() / 1000);
    const dirLower = params.direction.toLowerCase() as 'call' | 'put';

    const dirMatches = instruments.filter((inst) => inst.direction === dirLower && inst.expiration > nowSec + 10);
    const periodMatches = dirMatches.filter(
      (inst) => inst.periodSec === targetPeriodSec || Math.abs(inst.periodSec - targetPeriodSec) <= 30,
    );
    const pool = periodMatches.length > 0 ? periodMatches : dirMatches;
    if (pool.length === 0) {
      return {
        success: false,
        rejectionReason: `Sem instrumento Digital disponível para ${params.asset} (${params.durationMinutes} min) neste momento.`,
      };
    }

    const spot = this.lastKnownSpot.get(params.asset) ?? null;
    const bestInstrument = [...pool].sort((a, b) => {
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
          rejectionReason: 'Tempo limite (8s) sem confirmação de ordem Digital pela IQ Option.',
        });
      }, 8000);

      this.orderWaiters.set(reqId, {
        asset: params.asset,
        durationMinutes: params.durationMinutes,
        modality: 'digital',
        resolve: (res) => resolve({ ...res, expirationTimestamp: bestInstrument.expiration }),
        reject: (err) => resolve({ success: false, rejectionReason: err.message }),
        timer,
      });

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
    const active = this.resolveActiveByName(cleanAsset);
    if (!active) {
      return { success: false, rejectionReason: `Ativo não mapeado: ${cleanAsset}` };
    }
    if (!this.activeBalanceId) {
      return { success: false, rejectionReason: 'ID de saldo ativo indisponível na sessão IQ Option.' };
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return { success: false, rejectionReason: 'WebSocket IQ Option desconectado.' };
    }

    const guardCheck = this.evaluateCachedAssetAvailability(
      cleanAsset,
      params.durationMinutes,
      params.allowDigitalFallback ?? true,
    );
    if (!guardCheck.available) {
      return {
        success: false,
        rejectionReason: guardCheck.reason,
      };
    }

    if (guardCheck.optionType === 'digital') {
      return this.buyDigitalOption({
        asset: cleanAsset,
        activeId: active.id,
        amount: params.amount,
        direction: params.direction,
        durationMinutes: params.durationMinutes,
      });
    }

    const { expTimestamp, optionTypeId } = computeExpirationTime(
      this.serverTimestampSec,
      params.durationMinutes,
    );
    const reqId = this.nextRequestId('buy');

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.orderWaiters.delete(reqId);
        resolve({
          success: false,
          rejectionReason: 'Tempo limite (8s) sem confirmação de ordem pela IQ Option.',
        });
      }, 8000);

      this.orderWaiters.set(reqId, {
        asset: cleanAsset,
        durationMinutes: params.durationMinutes,
        modality: optionTypeId === 3 ? 'turbo' : 'binary',
        resolve: (res) => resolve({ ...res, expirationTimestamp: expTimestamp }),
        reject: (err) => resolve({ success: false, rejectionReason: err.message }),
        timer,
      });

      this.sendRaw(
        'sendMessage',
        {
          name: 'binary-options.open-option',
          version: '1.0',
          body: {
            price: params.amount,
            active_id: active.id,
            expired: expTimestamp,
            direction: params.direction.toLowerCase(),
            option_type_id: optionTypeId,
            user_balance_id: this.activeBalanceId,
          },
        },
        reqId,
      );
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
            client_platform_id: 9,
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
    const numericId = Number(orderId);
    if (!Number.isFinite(numericId)) return Promise.resolve(null);

    const activeBalance = this.getActiveBalance();
    const reqId = this.nextRequestId('bet');
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.betInfoWaiters.delete(orderId);
        resolve(null);
      }, 5000);

      this.betInfoWaiters.set(orderId, {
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

    if (name === 'timeSync' && typeof msg === 'number') {
      this.serverTimestampSec = msg > 1e12 ? Math.floor(msg / 1000) : Math.floor(msg);
      this.emit('timeSync', this.serverTimestampSec);
      return;
    }

    if (name === 'heartbeat' && typeof msg === 'number') {
      try {
        this.sendRaw('heartbeat', {
          heartbeatTime: Math.trunc(msg),
          userTime: this.serverTimestampSec * 1000,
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
      const candles: Candle[] = rawCandles
        .map((c: Record<string, unknown>) => ({
          id: Number(c.id || 0),
          from: Number(c.from || 0),
          to: Number(c.to || 0),
          open: Number(c.open || 0),
          close: Number(c.close || 0),
          min: Number(c.min || 0),
          max: Number(c.max || 0),
          volume: Number(c.volume || 0),
        }))
        .sort((a, b) => a.from - b.from);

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

    if ((name === 'option' || name === 'digital-option-placed') && msg && typeof msg === 'object') {
      const body = msg as Record<string, unknown>;
      const waiter = this.orderWaiters.get(reqId);
      if (waiter) {
        clearTimeout(timerIfAny(waiter));
        this.orderWaiters.delete(reqId);
        if (body.id !== undefined && body.id !== null) {
          waiter.resolve({ success: true, orderId: String(body.id) });
        } else {
          const reason = String(body.message || body.error || 'Ordem rejeitada pela IQ Option.');
          if (isUnavailableRejectionMessage(reason)) {
            this.markAssetUnavailable(waiter.asset, reason, waiter.durationMinutes);
          }
          waiter.resolve({
            success: false,
            rejectionReason: reason,
          });
        }
      }
      return;
    }

    if (name === 'option-closed' && msg && typeof msg === 'object') {
      const body = msg as Record<string, unknown>;
      const orderId = String(body.option_id || '');
      if (orderId) {
        const profitAmount = Number(body.profit_amount ?? 0);
        const amount = Number(body.amount ?? 0);
        const net = profitAmount - amount;
        const status: OrderSettlement['status'] =
          net > 0 ? 'WIN' : net < 0 ? 'LOSS' : 'EQUAL';
        this.emit('orderSettled', {
          orderId,
          status,
          profit: Number(net.toFixed(2)),
          closePrice: body.value !== undefined ? Number(body.value) : null,
        } satisfies OrderSettlement);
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
        for (const item of rawInsts) {
          if (!item || typeof item !== 'object') continue;
          const r = item as Record<string, unknown>;
          const instrumentId = String(r.instrument_id || r.id || '');
          if (!instrumentId) continue;
          const expiration = Number(r.expiration ?? r.deadtime ?? 0);
          const periodSec = Number(r.period ?? 60);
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
                periodSec,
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

    if ((name === 'order-placed-temp' || name === 'placed-order-temp') && msg && typeof msg === 'object') {
      const body = msg as Record<string, unknown>;
      const waiter = this.forexOrderWaiters.get(reqId);
      if (waiter) {
        clearTimeout(waiter.timer);
        this.forexOrderWaiters.delete(reqId);
        const orderId = body.id !== undefined && body.id !== null ? String(body.id) : '';
        if (orderId) {
          waiter.resolve({
            success: true,
            orderId,
            positionId: body.position_id !== undefined && body.position_id !== null ? String(body.position_id) : undefined,
            entryPrice: body.price !== undefined ? Number(body.price) : undefined,
          });
        } else {
          const reason = String(body.message || body.error || 'Ordem Forex CFD rejeitada pela IQ Option.');
          if (isUnavailableRejectionMessage(reason)) {
            this.cfdCache.set(waiter.asset, {
              asset: waiter.asset,
              available: false,
              status: 'UNAVAILABLE',
              reason,
              availableLeverages: [],
              minAmount: null,
              checkedAt: Date.now(),
            });
            const existing = this.initAssetsCache.get(waiter.asset);
            if (existing) {
              existing.cfdSupported = false;
              existing.cfdAvailabilityStatus = 'UNAVAILABLE';
              existing.cfdReason = reason;
              this.initAssetsCache.set(waiter.asset, existing);
              this.emit('assetsUpdated', this.getCachedAssets());
            }
          }
          waiter.resolve({
            success: false,
            rejectionReason: reason,
          });
        }
      }
      return;
    }

    if (name === 'positions' && msg && typeof msg === 'object') {
      const body = msg as Record<string, unknown>;
      const rawList = Array.isArray(body.positions) ? body.positions : [];
      const updates: BrokerForexPositionUpdate[] = [];
      for (const item of rawList) {
        if (!item || typeof item !== 'object') continue;
        const p = item as Record<string, unknown>;
        const instType = String(p.instrument_type || '').toLowerCase();
        if (instType && instType !== 'forex' && instType !== 'cfd') continue;
        const posId = String(p.id || p.position_id || '');
        if (!posId) continue;
        const rawStatus = String(p.status || 'open').toLowerCase();
        const status: ForexPositionStatus = rawStatus === 'closed' ? 'CLOSED_AUTO' : 'OPEN';
        const unrealized = p.pnl !== undefined ? Number(p.pnl) : p.unrealized_pnl !== undefined ? Number(p.unrealized_pnl) : null;
        updates.push({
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
      }
      if (this.forexPositionsWaiter) {
        clearTimeout(this.forexPositionsWaiter.timer);
        const w = this.forexPositionsWaiter;
        this.forexPositionsWaiter = null;
        w.resolve(updates);
      }
      for (const u of updates) {
        this.emit('forexPositionUpdated', u);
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

      if (String(body.status || '').toLowerCase() === 'closed') {
        const orderId = String(body.external_id || body.id || '');
        const invest = Number(body.invest ?? body.amount ?? 0);
        const closeProfit = Number(body.close_profit ?? body.pnl ?? 0);
        const net = body.pnl !== undefined ? Number(body.pnl) : closeProfit - invest;
        if (orderId) {
          this.emit('orderSettled', {
            orderId,
            status: net > 0 ? 'WIN' : net < 0 ? 'LOSS' : 'EQUAL',
            profit: Number(net.toFixed(2)),
            closePrice: body.close_quote !== undefined ? Number(body.close_quote) : null,
          } satisfies OrderSettlement);
        }
      }
      return;
    }

    if (name === 'listInfoData' && Array.isArray(msg)) {
      for (const item of msg) {
        if (!item || typeof item !== 'object') continue;
        const row = item as Record<string, unknown>;
        if (Number(row.game_state) === 1 && row.id !== undefined) {
          const winStr = String(row.win || '').toLowerCase();
          const orderId = String(row.id);
          const profitAmount = Number(row.profit_amount ?? 0);
          const amount = Number(row.amount ?? 0);
          const net = profitAmount > 0 ? profitAmount - amount : -amount;
          const status: OrderSettlement['status'] =
            winStr === 'win' ? 'WIN' : winStr === 'equal' ? 'EQUAL' : 'LOSS';
          this.emit('orderSettled', {
            orderId,
            status,
            profit: winStr === 'equal' ? 0 : Number(net.toFixed(2)),
            closePrice: row.end_value !== undefined ? Number(row.end_value) : null,
          } satisfies OrderSettlement);
        }
      }
      return;
    }

    if (name === 'api_game_betinfo_result' && msg && typeof msg === 'object') {
      const body = msg as Record<string, unknown>;
      if (body.isSuccessful && body.result && typeof body.result === 'object') {
        const dataMap = ((body.result as Record<string, unknown>).data || {}) as Record<string, Record<string, unknown>>;
        for (const [idKey, info] of Object.entries(dataMap)) {
          const winStr = String(info.win || '').toLowerCase();
          const waiter = this.betInfoWaiters.get(idKey);
          if (winStr && winStr !== '' && waiter) {
            clearTimeout(waiter.timer);
            this.betInfoWaiters.delete(idKey);
            const profit = Number(info.profit ?? 0);
            const deposit = Number(info.deposit ?? 0);
            const net = profit - deposit;
            waiter.resolve({
              orderId: idKey,
              status: winStr === 'win' ? 'WIN' : winStr === 'equal' ? 'EQUAL' : 'LOSS',
              profit: winStr === 'equal' ? 0 : Number(net.toFixed(2)),
              closePrice: info.end_value !== undefined ? Number(info.end_value) : null,
            });
          } else if (waiter) {
            clearTimeout(waiter.timer);
            this.betInfoWaiters.delete(idKey);
            waiter.resolve(null);
          }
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

      const resolved = this.resolveActiveById(activeId) ?? this.resolveActiveByName(cleanName) ?? this.registerDynamicActive(activeId, cleanName);
      const name = resolved?.name ?? cleanName;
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

      nextMap.set(name, {
        underlying: name,
        activeId: resolved?.id ?? activeId,
        open,
        scheduleOpen: sched.openNow,
        suspended,
        payoutPercent,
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
        this.resolveActiveById(activeId) ??
        this.resolveActiveByName(cleanName) ??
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

      const turboOpen = existing?.turboOpen;
      const binaryOpen = existing?.binaryOpen;
      const digitalOpen = dig ? dig.open : existing?.digitalOpen;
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

      const otc = existing?.otc ?? name.endsWith('-OTC');
      const id = existing?.id ?? dig?.activeId ?? def?.id ?? 0;
      const category = existing?.category ?? def?.category ?? inferIQCategory(name);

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
        availabilityReason = cfd?.available
          ? 'Opções fechadas neste momento (Forex CFD aberto)'
          : 'Ativo fechado ou suspenso na IQ Option neste momento.';
      }

      this.initAssetsCache.set(name, {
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
        turboPayoutPercent: turboPayout,
        binaryPayoutPercent: binaryPayout,
        digitalPayoutPercent: digitalPayout,
        supportedModalities: modalities,
        otc,
        scheduleOpenNow: dig?.scheduleOpen ?? existing?.scheduleOpenNow,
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
        turboPayoutPercent: null,
        binaryPayoutPercent: null,
        digitalPayoutPercent: prevDig?.open ? prevDig.payoutPercent : null,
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

        const rawEnabled = activeObj.enabled ?? activeObj.is_enabled;
        const hasExplicitEnabled =
          typeof rawEnabled === 'boolean' || rawEnabled === 1 || rawEnabled === 0;
        if (!hasExplicitEnabled) {
          continue;
        }

        const flagEnabled = rawEnabled === true || rawEnabled === 1;
        const suspended = Boolean(activeObj.is_suspended ?? activeObj.suspended);
        const sched = this.isScheduleOpen(activeObj.schedule);
        const enabled = flagEnabled && !suspended && (!sched.hasSchedule || sched.openNow);
        existing.scheduleOpenNow = sched.openNow;

        const optionMeta = activeObj.option as Record<string, Record<string, unknown>> | undefined;
        const commission = Number(optionMeta?.profit?.commission ?? 0);
        const payout = enabled ? Math.max(0, Math.round(100 - commission)) : null;

        if (optionKey === 'turbo') {
          existing.turboOpen = enabled;
          existing.turboPayoutPercent = payout;
        } else {
          existing.binaryOpen = enabled;
          existing.binaryPayoutPercent = payout;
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
