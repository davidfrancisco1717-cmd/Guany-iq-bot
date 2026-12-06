import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import type {
  AccountMode,
  AssetMarketInfo,
  BrokerBalance,
  BrokerId,
  Candle,
  ConnectionStatus,
  TradeDirection,
} from '../../shared/types.ts';
import type {
  BinaryOrderResult,
  BrokerClient,
  BrokerLoginResult,
  OrderSettlement,
} from '../broker/BrokerClient.ts';
import { ACTIVE_BY_ID, ACTIVE_BY_NAME, IQ_ACTIVES } from './actives.ts';

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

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
  private initAssetsCache: Map<string, AssetMarketInfo> = new Map();
  private candleHistoryWaiters: Map<string, PendingWaiter<Candle[]>> = new Map();
  private orderWaiters: Map<string, PendingWaiter<BinaryOrderResult>> = new Map();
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
      optionType: 'closed',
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
    // Refresh balances & market initialization data in background
    void this.refreshInitializationData().catch(() => {});
    return profile;
  }

  disconnect(): void {
    this.manualClose = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.subscribedCandles.clear();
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
        this.selectBalanceForMode(this.accountMode);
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

  private selectBalanceForMode(mode: AccountMode): void {
    const targetType = mode === 'REAL' ? 1 : 4;
    const match = this.balances.find((b) => b.type === targetType) ?? this.balances[0];
    if (match) {
      this.activeBalanceId = match.id;
      this.accountMode = match.mode;
    }
  }

  switchAccountMode(mode: AccountMode): BrokerBalance {
    const targetType = mode === 'REAL' ? 1 : 4;
    const found = this.balances.find((b) => b.type === targetType);
    if (!found) {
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

  async refreshInitializationData(): Promise<AssetMarketInfo[]> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return this.getCachedAssets();
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.initDataWaiter = null;
        resolve(this.getCachedAssets());
      }, 7000);
      this.initDataWaiter = {
        resolve,
        reject: () => resolve(this.getCachedAssets()),
        timer,
      };
      this.sendRaw(
        'sendMessage',
        { name: 'get-initialization-data', version: '3.0', body: {} },
        this.nextRequestId('init'),
      );
    });
  }

  subscribeCandles(activeName: string, sizeSeconds: number): void {
    const active = ACTIVE_BY_NAME.get(activeName);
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
    const active = ACTIVE_BY_NAME.get(activeName);
    if (!active) {
      throw new Error(`Ativo desconhecido: ${activeName}`);
    }
    const reqId = this.nextRequestId('cnd');
    const toTs = Math.floor(this.serverTimestampSec || Date.now() / 1000);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.candleHistoryWaiters.delete(reqId);
        reject(new Error(`Tempo limite ao obter velas reais para ${activeName}.`));
      }, 8000);

      this.candleHistoryWaiters.set(reqId, { resolve, reject, timer });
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

  async buyBinaryOption(params: {
    asset: string;
    amount: number;
    direction: TradeDirection;
    durationMinutes: number;
  }): Promise<BinaryOrderResult> {
    const active = ACTIVE_BY_NAME.get(params.asset);
    if (!active) {
      return { success: false, rejectionReason: `Ativo não mapeado: ${params.asset}` };
    }
    if (!this.activeBalanceId) {
      return { success: false, rejectionReason: 'ID de saldo ativo indisponível na sessão IQ Option.' };
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return { success: false, rejectionReason: 'WebSocket IQ Option desconectado.' };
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
    for (const inst of ['binary-option', 'turbo-option', 'digital-option']) {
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
    for (const inst of ['binary-option', 'turbo-option', 'digital-option']) {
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
      const active = ACTIVE_BY_ID.get(activeId);
      if (active) {
        this.emit('candleTick', {
          asset: active.name,
          size: Number(c.size || 60),
          candle: {
            id: Number(c.id || 0),
            from: Number(c.from || 0),
            to: Number(c.to || 0),
            open: Number(c.open || 0),
            close: Number(c.close || 0),
            min: Number(c.min || 0),
            max: Number(c.max || 0),
            volume: Number(c.volume || 0),
          } satisfies Candle,
        });
      }
      return;
    }

    if (name === 'option' && msg && typeof msg === 'object') {
      const body = msg as Record<string, unknown>;
      const waiter = this.orderWaiters.get(reqId);
      if (waiter) {
        clearTimeout(waiter.timer);
        this.orderWaiters.delete(reqId);
        if (body.id !== undefined && body.id !== null) {
          waiter.resolve({ success: true, orderId: String(body.id) });
        } else {
          waiter.resolve({
            success: false,
            rejectionReason: String(body.message || 'Ordem rejeitada pela IQ Option.'),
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

    if (name === 'position-changed' && msg && typeof msg === 'object') {
      const body = msg as Record<string, unknown>;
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
      if (type !== 1 && type !== 4) continue;
      result.push({
        id: Number(b.id),
        type,
        mode: type === 1 ? 'REAL' : 'PRACTICE',
        amount: Number(b.amount ?? 0),
        currency: String(b.currency || 'USD'),
      });
    }
    return result;
  }

  private parseInitializationData(data: Record<string, unknown>): AssetMarketInfo[] {
    const map = new Map<string, AssetMarketInfo>();
    for (const def of IQ_ACTIVES) {
      map.set(def.name, {
        id: def.id,
        name: def.name,
        category: def.category,
        isOpen: false,
        payoutPercent: null,
        optionType: 'closed',
      });
    }

    for (const optionKey of ['turbo', 'binary'] as const) {
      const section = data[optionKey] as Record<string, unknown> | undefined;
      const actives = section?.actives as Record<string, Record<string, unknown>> | undefined;
      if (!actives) continue;

      for (const activeObj of Object.values(actives)) {
        const rawName = String(activeObj.name || '');
        const cleanName = rawName.includes('.') ? rawName.split('.')[1] : rawName;
        const existing = map.get(cleanName);
        if (!existing) continue;

        const enabled = Boolean(activeObj.enabled) && !Boolean(activeObj.is_suspended);
        const optionMeta = activeObj.option as Record<string, Record<string, unknown>> | undefined;
        const commission = Number(optionMeta?.profit?.commission ?? 0);
        const payout = enabled ? Math.max(0, Math.round(100 - commission)) : null;

        // Prefer keeping turbo status if already open for 1-5m trading
        if (enabled && (!existing.isOpen || optionKey === 'turbo')) {
          existing.isOpen = true;
          existing.payoutPercent = payout;
          existing.optionType = optionKey;
        }
      }
    }

    this.initAssetsCache = map;
    return Array.from(map.values());
  }
}
