import crypto from 'node:crypto';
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

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const ASSET_AVAILABILITY_TTL_MS = 15_000;
const ASSET_AVAILABILITY_HARD_STALE_MS = 45_000;
const ASSET_COOLDOWN_MS = 120_000;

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

const QUOTEX_BASE_URL = 'https://qxbroker.com';
const QUOTEX_WS_ENDPOINTS = [
  'wss://ws2.qxbroker.com/socket.io/?EIO=3&transport=websocket',
  'wss://ws.qxbroker.com/socket.io/?EIO=3&transport=websocket',
];

const DEFAULT_QUOTEX_ASSET_NAMES = [
  'EURUSD',
  'GBPUSD',
  'EURJPY',
  'USDJPY',
  'AUDUSD',
  'USDCAD',
  'EURGBP',
  'EURUSD_otc',
  'GBPUSD_otc',
  'EURJPY_otc',
  'USDJPY_otc',
  'AUDUSD_otc',
];

interface PendingWaiter<T> {
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface PendingTwoFactorChallenge {
  cookies: string;
  csrfToken: string;
  postUrl: string;
  email: string;
  createdAt: number;
}

const pendingTwoFactorChallenges = new Map<string, PendingTwoFactorChallenge>();

function pruneExpiredChallenges(): void {
  const now = Date.now();
  for (const [k, v] of pendingTwoFactorChallenges.entries()) {
    if (now - v.createdAt > 5 * 60_000) {
      pendingTwoFactorChallenges.delete(k);
    }
  }
}

function getSetCookieHeaders(headers: Headers): string[] {
  const fn = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof fn === 'function') {
    return fn.call(headers);
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

function mergeCookies(existingCookieHeader: string, setCookieHeaders: string[]): string {
  const jar = new Map<string, string>();
  if (existingCookieHeader) {
    for (const part of existingCookieHeader.split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) {
        jar.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
      }
    }
  }
  for (const raw of setCookieHeaders) {
    const firstPart = raw.split(';')[0] || '';
    const idx = firstPart.indexOf('=');
    if (idx > 0) {
      jar.set(firstPart.slice(0, idx).trim(), firstPart.slice(idx + 1).trim());
    }
  }
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function extractCookieValue(cookieHeader: string, name: string): string | null {
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0 && part.slice(0, idx).trim().toLowerCase() === name.toLowerCase()) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

function extractCsrfToken(html: string): string | null {
  const inputMatch =
    html.match(/name=["']_token["'][^>]*value=["']([^"']+)["']/i) ||
    html.match(/value=["']([^"']+)["'][^>]*name=["']_token["']/i) ||
    html.match(/<meta[^>]*name=["']csrf-token["'][^>]*content=["']([^"']+)["']/i);
  return inputMatch?.[1] || null;
}

function isCloudflareChallenge(status: number, body: string): boolean {
  const lower = body.toLowerCase();
  return (
    status === 403 ||
    lower.includes('cf-browser-verification') ||
    lower.includes('challenges.cloudflare.com') ||
    lower.includes('cf-turnstile') ||
    lower.includes('just a moment')
  );
}

/**
 * Aceita tanto o token SSID puro quanto o payload Socket.IO completo:
 * `42["authorization",{"session":"...","isDemo":1,"tournamentId":0}]`
 */
export function parseQuotexSessionInput(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';

  const authMatch = trimmed.match(/"session"\s*:\s*"([^"]+)"/);
  if (authMatch && authMatch[1]) {
    return authMatch[1].trim();
  }

  // Remove aspas envolventes ou prefixo ssid= caso o utilizador tenha copiado do DevTools
  let cleaned = trimmed.replace(/^["']+|["']+$/g, '').trim();
  if (/^ssid\s*=\s*/i.test(cleaned)) {
    cleaned = cleaned.replace(/^ssid\s*=\s*/i, '').replace(/^["']+|["']+$/g, '').trim();
  }
  return cleaned;
}

function toQuotexAssetSymbol(name: string): string {
  // O projeto usa EURUSD-OTC internamente; na Quotex o sufixo padrão é EURUSD_otc
  if (name.endsWith('-OTC')) {
    return `${name.slice(0, -4)}_otc`;
  }
  return name;
}

function fromQuotexAssetSymbol(symbol: string): string {
  if (symbol.endsWith('_otc')) {
    return `${symbol.slice(0, -4)}-OTC`;
  }
  return symbol;
}

function inferCategory(assetName: string): AssetMarketInfo['category'] {
  if (assetName.endsWith('-OTC') || assetName.endsWith('_otc')) return 'OTC';
  if (/BTC|ETH|LTC|XRP|SOL|ADA|BNB|DOGE|DOT|AVAX|LINK|SHIB|TON|TRX/i.test(assetName)) return 'CRYPTO';
  if (/XAU|XAG|OIL|WTI|BRENT|GAS|GOLD|SILVER|COPPER/i.test(assetName)) return 'COMMODITIES';
  if (/SP500|US500|US30|NAS100|US100|UK100|GER30|GER40|DAX|FRA40|CAC|JP225|NIKKEI|IBEX|FTSE|HK50|ASX/i.test(assetName)) return 'INDICES';
  if (/AAPL|AMZN|GOOGL|MSFT|TSLA|META|NVDA|NFLX|INTC|IBM|BA|MCD|KO|DIS|JPM|PFE|VISA/i.test(assetName)) return 'STOCKS';
  return 'FOREX';
}

export class QuotexClient extends EventEmitter implements BrokerClient {
  readonly brokerId: BrokerId = 'QUOTEX';
  readonly brokerLabel: string = 'Quotex';

  private ws: WebSocket | null = null;
  private sessionToken: string | null = null;
  private status: ConnectionStatus = 'DISCONNECTED';
  private serverTimestampSec: number = Math.floor(Date.now() / 1000);
  private balances: BrokerBalance[] = [];
  private activeBalanceId: number | null = null;
  private activeTournamentId = 0;
  private accountMode: AccountMode = 'PRACTICE';
  private userEmail = '';
  private userName = '';
  private requestSeq = 1;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private manualClose = false;

  private pendingBinaryEvent: string | null = null;
  private assetsCache = new Map<string, AssetMarketInfo>();
  private assetCooldowns = new Map<string, { until: number; reason: string; category: RejectionCategory }>();
  private initDataFetchedAt = 0;
  private initRefreshInFlight: Promise<{ ok: boolean; assets: AssetMarketInfo[] }> | null = null;
  private subscribedCandles = new Set<string>();
  private liveCandleBuffers = new Map<string, Candle>();

  private authWaiter: PendingWaiter<{ balances: BrokerBalance[]; email: string; name: string }> | null = null;
  private balancesWaiter: PendingWaiter<BrokerBalance[]> | null = null;
  private initDataWaiter: PendingWaiter<AssetMarketInfo[]> | null = null;
  private candleHistoryWaiters: Array<{
    assetSymbol: string;
    intervalSeconds: number;
    waiter: PendingWaiter<Candle[]>;
  }> = [];
  private orderWaiters = new Map<string, PendingWaiter<BinaryOrderResult> & { asset: string }>();
  private activeOrderQueue: string[] = [];

  constructor() {
    super();
  }

  static async authenticateWithCredentials(email: string, password: string): Promise<BrokerLoginResult> {
    pruneExpiredChallenges();
    try {
      const signInUrl = `${QUOTEX_BASE_URL}/pt/sign-in`;
      const pageRes = await fetch(signInUrl, {
        method: 'GET',
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'pt-PT,pt;q=0.9,en-US;q=0.8,en;q=0.7',
          'User-Agent': BROWSER_USER_AGENT,
        },
        redirect: 'manual',
      });

      let cookieJar = mergeCookies('', getSetCookieHeaders(pageRes.headers));
      const html = await pageRes.text();

      if (isCloudflareChallenge(pageRes.status, html)) {
        return {
          status: 'FAILED',
          errorCode: 'WAF_CHALLENGE',
          errorMessage:
            'A Quotex ativou verificação Cloudflare/Turnstile neste servidor. Entre manualmente em qxbroker.com no seu navegador e utilize o separador "Token de Sessão (SSID)".',
        };
      }

      const csrfToken = extractCsrfToken(html);
      if (!csrfToken) {
        return {
          status: 'FAILED',
          errorCode: 'CSRF_MISSING',
          errorMessage:
            'Não foi possível obter o token CSRF da página de login da Quotex. Utilize a opção "Token de Sessão (SSID)".',
        };
      }

      const form = new URLSearchParams();
      form.set('_token', csrfToken);
      form.set('email', email.trim());
      form.set('password', password);
      form.set('remember', '1');

      const loginRes = await fetch(signInUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'text/html,application/json,*/*;q=0.8',
          Origin: QUOTEX_BASE_URL,
          Referer: signInUrl,
          Cookie: cookieJar,
          'User-Agent': BROWSER_USER_AGENT,
        },
        body: form.toString(),
        redirect: 'manual',
      });

      cookieJar = mergeCookies(cookieJar, getSetCookieHeaders(loginRes.headers));
      const loginBody = await loginRes.text();

      if (isCloudflareChallenge(loginRes.status, loginBody)) {
        return {
          status: 'FAILED',
          errorCode: 'WAF_CHALLENGE',
          errorMessage:
            'A Quotex solicitou proteção Cloudflare/Captcha no login direto. Entre em qxbroker.com no navegador e cole o Token SSID.',
        };
      }

      // Verifica se a Quotex pediu PIN/2FA
      const locationHeader = loginRes.headers.get('location') || '';
      const requiresPin =
        locationHeader.includes('pin') ||
        locationHeader.includes('two-factor') ||
        loginBody.toLowerCase().includes('name="code"') ||
        loginBody.toLowerCase().includes('verification code') ||
        loginBody.toLowerCase().includes('código de verificação');

      if (requiresPin) {
        const twoFactorToken = crypto.randomBytes(24).toString('hex');
        let nextUrl = `${QUOTEX_BASE_URL}/pt/sign-in/pin`;
        if (locationHeader) {
          try {
            const resolved = new URL(locationHeader, QUOTEX_BASE_URL);
            if (
              resolved.protocol === 'https:' &&
              (resolved.hostname === 'qxbroker.com' || resolved.hostname.endsWith('.qxbroker.com'))
            ) {
              nextUrl = resolved.toString();
            }
          } catch {
            // keep safe default URL
          }
        }
        pendingTwoFactorChallenges.set(twoFactorToken, {
          cookies: cookieJar,
          csrfToken: extractCsrfToken(loginBody) || csrfToken,
          postUrl: nextUrl,
          email: email.trim(),
          createdAt: Date.now(),
        });
        return {
          status: '2FA_REQUIRED',
          twoFactorToken,
          twoFactorMethod: 'PIN / Email Quotex',
          errorMessage: 'A Quotex enviou um código PIN de verificação para o seu email ou autenticador.',
        };
      }

      // Tenta extrair o token de sessão via cookie ssid ou endpoint digest
      const resolvedToken = await QuotexClient.extractSessionTokenFromSession(cookieJar, loginBody);
      if (resolvedToken) {
        return { status: 'SUCCESS', ssid: resolvedToken };
      }

      if (
        loginBody.toLowerCase().includes('invalid') ||
        loginBody.toLowerCase().includes('incorreto') ||
        loginBody.toLowerCase().includes('these credentials do not match')
      ) {
        return {
          status: 'FAILED',
          errorCode: 'INVALID_CREDENTIALS',
          errorMessage: 'Email ou palavra-passe incorretos na Quotex.',
        };
      }

      return {
        status: 'FAILED',
        errorCode: `HTTP_${loginRes.status}`,
        errorMessage:
          'A Quotex exigiu validação adicional no navegador (Captcha/Turnstile). Utilize o separador "Token de Sessão (SSID)" copiado de qxbroker.com.',
      };
    } catch (err) {
      return {
        status: 'FAILED',
        errorCode: 'NETWORK_ERROR',
        errorMessage: `Erro de ligação à Quotex: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  static async verifyTwoFactor(twoFactorToken: string, code: string): Promise<BrokerLoginResult> {
    pruneExpiredChallenges();
    const challenge = pendingTwoFactorChallenges.get(twoFactorToken);
    if (!challenge) {
      return {
        status: 'FAILED',
        errorCode: 'CHALLENGE_EXPIRED',
        errorMessage: 'Sessão de verificação PIN da Quotex expirada. Tente entrar novamente.',
      };
    }
    pendingTwoFactorChallenges.delete(twoFactorToken);

    try {
      const form = new URLSearchParams();
      form.set('_token', challenge.csrfToken);
      form.set('code', code.trim());

      const res = await fetch(challenge.postUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'text/html,application/json,*/*;q=0.8',
          Origin: QUOTEX_BASE_URL,
          Referer: challenge.postUrl,
          Cookie: challenge.cookies,
          'User-Agent': BROWSER_USER_AGENT,
        },
        body: form.toString(),
        redirect: 'manual',
      });

      const cookieJar = mergeCookies(challenge.cookies, getSetCookieHeaders(res.headers));
      const body = await res.text();
      const resolvedToken = await QuotexClient.extractSessionTokenFromSession(cookieJar, body);
      if (resolvedToken) {
        return { status: 'SUCCESS', ssid: resolvedToken };
      }

      return {
        status: 'FAILED',
        errorCode: 'INVALID_2FA',
        errorMessage: 'Código PIN inválido ou expirado na Quotex.',
      };
    } catch (err) {
      return {
        status: 'FAILED',
        errorCode: 'NETWORK_ERROR',
        errorMessage: `Erro na verificação PIN da Quotex: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  private static async extractSessionTokenFromSession(
    cookieJar: string,
    htmlOrJson: string,
  ): Promise<string | null> {
    const ssidCookie = extractCookieValue(cookieJar, 'ssid');
    if (ssidCookie && ssidCookie.length >= 10) {
      return ssidCookie;
    }

    const tokenInScript =
      htmlOrJson.match(/window\.settings\s*=\s*\{[^}]*"token"\s*:\s*"([^"]+)"/) ||
      htmlOrJson.match(/"token"\s*:\s*"([A-Za-z0-9._-]{16,})"/);
    if (tokenInScript && tokenInScript[1]) {
      return tokenInScript[1];
    }

    // Consulta o cabinet digest usando cookies autenticados
    try {
      const digestRes = await fetch(`${QUOTEX_BASE_URL}/api/v1/cabinets/digest`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Cookie: cookieJar,
          Referer: `${QUOTEX_BASE_URL}/pt/trade`,
          'User-Agent': BROWSER_USER_AGENT,
        },
      });
      if (digestRes.ok) {
        const json = (await digestRes.json().catch(() => ({}))) as Record<string, unknown>;
        const data = (json.data as Record<string, unknown> | undefined) || json;
        if (typeof data.token === 'string' && data.token.length >= 10) {
          return data.token;
        }
      }
    } catch {
      // ignore digest fallback failure
    }

    return null;
  }

  getConnectionStatus(): ConnectionStatus {
    return this.status;
  }

  getServerTimestampSec(): number {
    return this.serverTimestampSec;
  }

  getServerTimestampMs(): number {
    return this.serverTimestampSec * 1000;
  }

  getBalancesList(): BrokerBalance[] {
    return this.balances;
  }

  getActiveBalance(): BrokerBalance | null {
    return (
      this.balances.find((b) => b.id === this.activeBalanceId && b.mode === this.accountMode) ??
      this.balances.find((b) => b.id === this.activeBalanceId) ??
      null
    );
  }

  getAccountMode(): AccountMode {
    return this.accountMode;
  }

  getUserInfo(): { email: string; name: string } {
    return { email: this.userEmail, name: this.userName };
  }

  getCachedAssets(): AssetMarketInfo[] {
    if (this.assetsCache.size > 0) {
      return Array.from(this.assetsCache.values());
    }
    return DEFAULT_QUOTEX_ASSET_NAMES.map((sym, idx) => {
      const name = fromQuotexAssetSymbol(sym);
      return {
        id: 1000 + idx,
        name,
        category: inferCategory(name),
        isOpen: false,
        payoutPercent: null,
        optionType: 'unknown',
        availabilityStatus: 'UNKNOWN',
        availabilityReason: 'A aguardar informação de disponibilidade da Quotex.',
        binarySupported: true,
        cfdSupported: false,
        cfdAvailabilityStatus: 'UNAVAILABLE',
        cfdReason: 'A Quotex opera apenas Opções Binárias; Forex CFD não é suportado.',
      };
    });
  }

  async connect(
    credential: string,
    preferredMode: AccountMode = 'PRACTICE',
  ): Promise<{ balances: BrokerBalance[]; email: string; name: string }> {
    const parsedToken = parseQuotexSessionInput(credential);
    if (!parsedToken || parsedToken.length < 10) {
      throw new Error('Token SSID / Sessão Quotex inválido.');
    }

    this.manualClose = false;
    this.sessionToken = parsedToken;
    this.accountMode = preferredMode;
    this.setStatus('CONNECTING');

    await this.openSocketWithFallback();
    const profile = await this.sendAuthorizationAndAwait(parsedToken, preferredMode);
    this.userEmail = profile.email;
    this.userName = profile.name;
    this.balances = profile.balances;
    this.selectBalanceForMode(preferredMode);
    this.setStatus('CONNECTED');
    this.reconnectAttempts = 0;

    void this.refreshInitializationData().catch(() => {});
    return profile;
  }

  disconnect(): void {
    this.manualClose = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.subscribedCandles.clear();
    this.liveCandleBuffers.clear();
    this.assetsCache.clear();
    this.assetCooldowns.clear();
    this.initDataFetchedAt = 0;
    this.initRefreshInFlight = null;
    for (const w of this.orderWaiters.values()) {
      clearTimeout(w.timer);
    }
    this.orderWaiters.clear();
    this.activeOrderQueue = [];
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.close();
      } catch {
        // ignore close error
      }
      this.ws = null;
    }
    this.sessionToken = null;
    this.balances = [];
    this.activeBalanceId = null;
    this.activeTournamentId = 0;
    this.setStatus('DISCONNECTED');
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
          'Nenhuma conta de torneio inscrita encontrada na sessão da Quotex. Inscreva-se num torneio na corretora primeiro.',
        );
      }
      throw new Error(`Conta ${mode} não encontrada no perfil da Quotex.`);
    }
    this.activeBalanceId = found.id;
    this.accountMode = mode;
    this.activeTournamentId = mode === 'TOURNAMENT' ? Number(found.tournamentId ?? found.id) : 0;
    if (this.sessionToken && this.ws?.readyState === WebSocket.OPEN) {
      this.sendSocketEvent('authorization', {
        session: this.sessionToken,
        isDemo: mode === 'PRACTICE' ? 1 : 0,
        tournamentId: this.activeTournamentId,
      });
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
      }, 4500);
      this.balancesWaiter = {
        resolve: (b) => resolve(b),
        reject: () => resolve(this.balances),
        timer,
      };
      this.sendSocketEvent('get_balance', {});
    });
  }

  async resetPracticeBalance(): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.sendSocketEvent('demo/refill', {});
      setTimeout(() => {
        void this.refreshBalances();
      }, 1000);
    }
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
      }, 5500);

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
        this.sendSocketEvent('instruments/list', {});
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

  async refreshInitializationData(force = false): Promise<AssetMarketInfo[]> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return this.getCachedAssets();
    }
    if (!force && this.assetsCache.size > 0 && Date.now() - this.initDataFetchedAt < 5_000) {
      return this.getCachedAssets();
    }
    const res = await this.fetchInitializationDataInternal();
    return res.assets;
  }

  private getActiveAssetCooldown(asset: string): { until: number; reason: string; category: RejectionCategory } | null {
    const entry = this.assetCooldowns.get(asset);
    if (!entry) return null;
    if (Date.now() >= entry.until) {
      this.assetCooldowns.delete(asset);
      return null;
    }
    return entry;
  }

  private evaluateCachedAssetAvailability(
    asset: string,
    durationMinutes = 1,
    amount?: number,
  ): AssetAvailabilityCheck {
    const now = Date.now();
    if (this.status !== 'CONNECTED' || !this.ws || this.ws.readyState !== WebSocket.OPEN || !this.sessionToken) {
      return {
        asset,
        available: false,
        status: 'UNKNOWN',
        reason: 'Sessão WebSocket com a Quotex desconectada para validar o ativo.',
        rejectionCategory: 'SESSION_DISCONNECTED',
        optionType: 'unknown',
        payoutPercent: null,
        checkedAt: now,
      };
    }

    if (this.assetsCache.size === 0 || this.initDataFetchedAt === 0) {
      return {
        asset,
        available: false,
        status: 'UNKNOWN',
        reason: `A Quotex ainda não forneceu dados de disponibilidade para ${asset} (estado desconhecido).`,
        rejectionCategory: 'COMMUNICATION_ERROR',
        optionType: 'unknown',
        payoutPercent: null,
        checkedAt: now,
      };
    }

    if (now - this.initDataFetchedAt > ASSET_AVAILABILITY_HARD_STALE_MS) {
      return {
        asset,
        available: false,
        status: 'UNKNOWN',
        reason: `Informação de disponibilidade de ${asset} desatualizada na Quotex (${Math.round((now - this.initDataFetchedAt) / 1000)}s).`,
        rejectionCategory: 'COMMUNICATION_ERROR',
        optionType: 'unknown',
        payoutPercent: null,
        checkedAt: now,
      };
    }

    const cooldown = this.getActiveAssetCooldown(asset);
    if (cooldown) {
      return {
        asset,
        available: false,
        status: 'UNAVAILABLE',
        reason:
          cooldown.category === 'DEADTIME_ACTIVE'
            ? `DEADTIME ATIVO em ${asset}: ${cooldown.reason}`
            : `Ativo ${asset} em pausa após recusa da Quotex: ${cooldown.reason}`,
        rejectionCategory: cooldown.category,
        optionType: 'closed',
        payoutPercent: null,
        checkedAt: now,
        assetInfo: this.assetsCache.get(asset),
      };
    }

    const info = this.assetsCache.get(asset);
    if (!info || info.availabilityStatus === 'UNKNOWN') {
      return {
        asset,
        available: false,
        status: 'UNKNOWN',
        reason:
          info?.availabilityReason ||
          `A Quotex não forneceu informação de disponibilidade para ${asset} (estado desconhecido).`,
        rejectionCategory: 'ASSET_UNAVAILABLE',
        optionType: 'unknown',
        payoutPercent: null,
        checkedAt: now,
        assetInfo: info,
      };
    }

    if (!info.isOpen || info.availabilityStatus === 'UNAVAILABLE') {
      const lowerReason = (info.availabilityReason || '').toLowerCase();
      const isSuspended =
        info.binaryStatus === 'SUSPENDED' ||
        lowerReason.includes('suspens') ||
        lowerReason.includes('suspended');
      const category: RejectionCategory = isSuspended ? 'ASSET_SUSPENDED' : 'ASSET_CLOSED';
      return {
        asset,
        available: false,
        status: 'UNAVAILABLE',
        reason:
          info.availabilityReason ||
          (isSuspended
            ? `ATIVO SUSPENSO: ${asset} encontra-se temporariamente suspenso na Quotex.`
            : `ATIVO FECHADO: ${asset} encontra-se fechado na Quotex neste momento.`),
        rejectionCategory: category,
        optionType: 'closed',
        payoutPercent: null,
        checkedAt: now,
        assetInfo: info,
      };
    }

    if (!Number.isFinite(durationMinutes) || durationMinutes < 1 || durationMinutes > 60) {
      return {
        asset,
        available: false,
        status: 'UNAVAILABLE',
        reason: `EXPIRAÇÃO NÃO SUPORTADA: ${durationMinutes} min em ${asset} na Quotex.`,
        rejectionCategory: 'UNSUPPORTED_EXPIRATION',
        optionType: 'binary',
        payoutPercent: info.payoutPercent,
        checkedAt: now,
        assetInfo: info,
      };
    }

    if (
      info.supportedExpirations &&
      info.supportedExpirations.length > 0 &&
      !info.supportedExpirations.includes(durationMinutes)
    ) {
      return {
        asset,
        available: false,
        status: 'UNAVAILABLE',
        reason: `EXPIRAÇÃO NÃO SUPORTADA: ${durationMinutes} min em ${asset} na Quotex (aceites: ${info.supportedExpirations.join(', ')} min).`,
        rejectionCategory: 'UNSUPPORTED_EXPIRATION',
        optionType: 'binary',
        payoutPercent: info.payoutPercent,
        checkedAt: now,
        supportedExpirations: info.supportedExpirations,
        assetInfo: info,
      };
    }

    const minAllowed = info.minAmount ?? 1;
    const maxAllowed = info.maxAmount ?? null;
    if (amount !== undefined) {
      if (!Number.isFinite(amount) || amount <= 0) {
        return {
          asset,
          available: false,
          status: 'UNAVAILABLE',
          reason: `Valor de entrada inválido (${amount}) para ${asset}.`,
          rejectionCategory: 'INVALID_AMOUNT',
          optionType: 'binary',
          payoutPercent: info.payoutPercent,
          checkedAt: now,
          minAmount: minAllowed,
          maxAmount: maxAllowed,
          assetInfo: info,
        };
      }
      if (Math.abs(amount - Number(amount.toFixed(2))) > 1e-6) {
        return {
          asset,
          available: false,
          status: 'UNAVAILABLE',
          reason: `Valor ${amount} excede a precisão monetária permitida (incremento mínimo 0.01) em ${asset} · Mín: ${minAllowed.toFixed(2)}${maxAllowed !== null ? ` · Máx: ${maxAllowed.toFixed(2)}` : ''}. Valor não foi alterado automaticamente.`,
          rejectionCategory: 'INVALID_AMOUNT',
          optionType: 'binary',
          payoutPercent: info.payoutPercent,
          checkedAt: now,
          minAmount: minAllowed,
          maxAmount: maxAllowed,
          assetInfo: info,
        };
      }
      if (amount < minAllowed) {
        return {
          asset,
          available: false,
          status: 'UNAVAILABLE',
          reason: `Valor ${amount.toFixed(2)} abaixo do mínimo permitido (${minAllowed.toFixed(2)}) em ${asset}${maxAllowed !== null ? ` · Máx: ${maxAllowed.toFixed(2)}` : ''} · Incremento: 0.01. Valor não foi alterado automaticamente.`,
          rejectionCategory: 'INVALID_AMOUNT',
          optionType: 'binary',
          payoutPercent: info.payoutPercent,
          checkedAt: now,
          minAmount: minAllowed,
          maxAmount: maxAllowed,
          assetInfo: info,
        };
      }
      if (maxAllowed !== null && amount > maxAllowed) {
        return {
          asset,
          available: false,
          status: 'UNAVAILABLE',
          reason: `Valor ${amount.toFixed(2)} acima do máximo permitido (${maxAllowed.toFixed(2)}) em ${asset} · Mín: ${minAllowed.toFixed(2)} · Incremento: 0.01. Valor não foi alterado automaticamente.`,
          rejectionCategory: 'INVALID_AMOUNT',
          optionType: 'binary',
          payoutPercent: info.payoutPercent,
          checkedAt: now,
          minAmount: minAllowed,
          maxAmount: maxAllowed,
          assetInfo: info,
        };
      }
      const activeBal = this.getActiveBalance();
      if (activeBal && Number.isFinite(activeBal.amount) && amount > activeBal.amount) {
        return {
          asset,
          available: false,
          status: 'UNAVAILABLE',
          reason: `Saldo insuficiente na conta ${activeBal.mode} (${activeBal.amount.toFixed(2)} ${activeBal.currency}) para entrada de ${amount.toFixed(2)}.`,
          rejectionCategory: 'INSUFFICIENT_BALANCE',
          optionType: 'binary',
          payoutPercent: info.payoutPercent,
          checkedAt: now,
          minAmount: minAllowed,
          maxAmount: maxAllowed,
          assetInfo: info,
        };
      }
    }

    return {
      asset,
      available: true,
      status: 'AVAILABLE',
      reason: `Ativo ${asset} disponível na Quotex (${durationMinutes} min).`,
      optionType: 'binary',
      payoutPercent: info.payoutPercent,
      checkedAt: now,
      activeId: info.id,
      minAmount: minAllowed,
      maxAmount: maxAllowed,
      supportedExpirations: info.supportedExpirations,
      assetInfo: info,
    };
  }

  async verifyAssetAvailability(
    asset: string,
    durationMinutes: number,
    options?: { forceRefresh?: boolean; allowDigitalFallback?: boolean; amount?: number },
  ): Promise<AssetAvailabilityCheck> {
    const now = Date.now();
    if (this.status !== 'CONNECTED' || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return {
        asset,
        available: false,
        status: 'UNKNOWN',
        reason: 'Ligação WebSocket com a Quotex indisponível para validar o ativo.',
        rejectionCategory: 'SESSION_DISCONNECTED',
        optionType: 'unknown',
        payoutPercent: null,
        checkedAt: now,
      };
    }

    const needsRefresh =
      Boolean(options?.forceRefresh) ||
      this.assetsCache.size === 0 ||
      this.initDataFetchedAt === 0 ||
      now - this.initDataFetchedAt > ASSET_AVAILABILITY_TTL_MS;

    if (needsRefresh) {
      const res = await this.fetchInitializationDataInternal();
      if (options?.forceRefresh && !res.ok) {
        return {
          asset,
          available: false,
          status: 'UNKNOWN',
          reason: `Não foi possível revalidar em tempo real a disponibilidade de ${asset} na Quotex (estado desconhecido).`,
          rejectionCategory: 'COMMUNICATION_ERROR',
          optionType: 'unknown',
          payoutPercent: null,
          checkedAt: Date.now(),
        };
      }
    }

    return this.evaluateCachedAssetAvailability(asset, durationMinutes, options?.amount);
  }

  markAssetUnavailable(
    asset: string,
    reason: string,
    _durationMinutes?: number,
    category: RejectionCategory = 'ASSET_UNAVAILABLE',
  ): void {
    const existing = this.assetsCache.get(asset);
    const now = Date.now();
    const effectiveCategory: RejectionCategory = isUnavailableRejectionCategory(category)
      ? category
      : classifyRejectionReason(reason);
    const resolvedCategory: RejectionCategory = isUnavailableRejectionCategory(effectiveCategory)
      ? effectiveCategory
      : 'ASSET_SUSPENDED';

    this.assetCooldowns.set(asset, {
      until: now + ASSET_COOLDOWN_MS,
      reason,
      category: resolvedCategory,
    });
    this.assetsCache.set(asset, {
      ...(existing ?? {}),
      id: existing?.id ?? 0,
      name: asset,
      category: existing?.category ?? inferCategory(asset),
      isOpen: false,
      binaryOpen: false,
      binaryStatus: resolvedCategory === 'ASSET_SUSPENDED' ? 'SUSPENDED' : 'CLOSED',
      payoutPercent: null,
      optionType: 'closed',
      availabilityStatus: 'UNAVAILABLE',
      availabilityReason: reason,
      lastCheckedAt: now,
    });
    this.emit('assetsUpdated', this.getCachedAssets());
  }

  subscribeCandles(activeName: string, sizeSeconds: number): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const symbol = toQuotexAssetSymbol(activeName);
    const key = `${symbol}:${sizeSeconds}`;
    if (this.subscribedCandles.has(key)) return;
    this.subscribedCandles.add(key);
    this.sendSocketEvent('sub_candles', { asset: symbol, period: sizeSeconds });
    this.sendSocketEvent('instruments/update', { asset: symbol, period: sizeSeconds });
  }

  async getCandles(activeName: string, intervalSeconds: number, count = 120): Promise<Candle[]> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Ligação WebSocket com a Quotex não está aberta.');
    }
    const symbol = toQuotexAssetSymbol(activeName);
    const toTs = Math.floor(this.serverTimestampSec || Date.now() / 1000);

    return new Promise((resolve, reject) => {
      const entry: {
        assetSymbol: string;
        intervalSeconds: number;
        waiter: PendingWaiter<Candle[]>;
      } = {
        assetSymbol: symbol,
        intervalSeconds,
        waiter: {
          resolve,
          reject,
          timer: setTimeout(() => {
            this.candleHistoryWaiters = this.candleHistoryWaiters.filter((w) => w !== entry);
            reject(new Error(`Tempo limite ao obter velas reais da Quotex para ${activeName}.`));
          }, 8000),
        },
      };
      this.candleHistoryWaiters.push(entry);

      this.sendSocketEvent('history/load', {
        asset: symbol,
        symbol,
        period: intervalSeconds,
        time: toTs,
        offset: count * intervalSeconds,
        limit: count,
      });
    });
  }

  async buyBinaryOption(params: {
    asset: string;
    amount: number;
    direction: TradeDirection;
    durationMinutes: number;
  }): Promise<BinaryOrderResult> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.status !== 'CONNECTED' || !this.sessionToken) {
      return {
        success: false,
        rejectionReason: 'WebSocket Quotex desconectado.',
        rejectionCategory: 'SESSION_DISCONNECTED',
        modality: 'binary',
      };
    }

    const guardCheck = await this.verifyAssetAvailability(params.asset, params.durationMinutes, {
      forceRefresh: false,
      amount: params.amount,
    });
    if (!guardCheck.available) {
      return {
        success: false,
        rejectionReason: guardCheck.reason,
        rejectionCategory:
          guardCheck.rejectionCategory ?? classifyRejectionReason(guardCheck.reason),
        activeIdUsed: guardCheck.activeId ?? null,
        modality: 'binary',
      };
    }

    const reqId = this.nextRequestId('qx');
    const symbol = toQuotexAssetSymbol(params.asset);
    const durationSec = params.durationMinutes * 60;
    const isDemo = this.accountMode === 'PRACTICE' ? 1 : 0;
    const tournamentId = this.accountMode === 'TOURNAMENT' ? this.activeTournamentId : 0;

    if (this.accountMode === 'TOURNAMENT' && tournamentId <= 0) {
      return {
        success: false,
        rejectionReason: 'Conta de torneio não selecionada ou sem ID de torneio ativo na Quotex.',
        rejectionCategory: 'SESSION_DISCONNECTED',
        activeIdUsed: guardCheck.activeId ?? null,
        modality: 'binary',
      };
    }

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.orderWaiters.delete(reqId);
        this.activeOrderQueue = this.activeOrderQueue.filter((id) => id !== reqId);
        resolve({
          success: false,
          ambiguous: true,
          rejectionReason: 'Tempo limite (8s) sem confirmação de ordem pela Quotex.',
          rejectionCategory: 'COMMUNICATION_ERROR',
          activeIdUsed: guardCheck.activeId ?? null,
          modality: 'binary',
        });
      }, 8000);

      this.orderWaiters.set(reqId, {
        asset: params.asset,
        resolve: (res) =>
          resolve({
            ...res,
            activeIdUsed: guardCheck.activeId ?? null,
            modality: 'binary',
          }),
        reject: (err) =>
          resolve({
            success: false,
            rejectionReason: err.message,
            rejectionCategory: classifyRejectionReason(err.message),
            activeIdUsed: guardCheck.activeId ?? null,
            modality: 'binary',
          }),
        timer,
      });
      this.activeOrderQueue.push(reqId);

      this.sendSocketEvent('orders/open', {
        asset: symbol,
        amount: params.amount,
        time: durationSec,
        action: params.direction.toLowerCase(),
        isDemo,
        tournamentId,
        requestId: reqId,
        optionType: 100,
      });
    });
  }

  getCapabilities(): BrokerCapabilities {
    return {
      supportsOpenPositionQuery: false,
      supportsClosedHistoryQuery: false,
      supportsOrderLookup: false,
      supportsForexCfd: false,
      syncNote: `A corretora ${this.brokerLabel} não disponibiliza API para consultar posições abertas, histórico fechado ou recuperar ordens perdidas após desconexão. Apenas liquidações recebidas em tempo real via WebSocket enquanto ligado são confirmadas. Forex CFD não é suportado.`,
    };
  }

  queryBetInfo(_orderId: string): Promise<OrderSettlement | null> {
    // Quotex envia liquidações por evento WebSocket (s_orders/close)
    return Promise.resolve(null);
  }

  async queryOpenOptionPositions(): Promise<BrokerOptionPositionRecord[]> {
    return [];
  }

  async queryClosedOptionPositions(_limit = 30): Promise<BrokerOptionPositionRecord[]> {
    return [];
  }

  async queryOptionById(_orderId: string): Promise<BrokerOptionPositionRecord | null> {
    return null;
  }

  async verifyCfdAvailability(asset: string): Promise<CfdAvailabilityCheck> {
    return {
      asset,
      available: false,
      status: 'UNAVAILABLE',
      reason: 'A Quotex disponibiliza apenas Opções Binárias. Forex CFD não é suportado nesta corretora.',
      availableLeverages: [],
      minAmount: null,
      checkedAt: Date.now(),
    };
  }

  async openForexCfdOrder(_params: {
    asset: string;
    direction: ForexDirection;
    amount: number;
    leverage: number;
    stopLossPrice: number;
    takeProfitPrice: number;
  }): Promise<ForexOrderResult> {
    return {
      success: false,
      rejectionReason: 'Execução Forex CFD indisponível: a corretora Quotex suporta apenas Opções Binárias.',
    };
  }

  async closeForexCfdPosition(_positionId: string): Promise<{
    success: boolean;
    closePrice?: number | null;
    realizedPnl?: number | null;
    reason?: string;
  }> {
    return {
      success: false,
      reason: 'Forex CFD não suportado pela Quotex.',
    };
  }

  async refreshForexPositions(): Promise<BrokerForexPositionUpdate[]> {
    return [];
  }

  private setStatus(next: ConnectionStatus): void {
    this.status = next;
    this.emit('status', next);
  }

  private nextRequestId(prefix = 'qx'): string {
    this.requestSeq += 1;
    return `${prefix}_${this.requestSeq}`;
  }

  private sendSocketEvent(event: string, payload: unknown): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Ligação WebSocket com a Quotex não está aberta.');
    }
    this.ws.send(`42${JSON.stringify([event, payload])}`);
  }

  private async openSocketWithFallback(): Promise<void> {
    let lastError: Error | null = null;
    for (const endpoint of QUOTEX_WS_ENDPOINTS) {
      try {
        await this.openSingleSocket(endpoint);
        return;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }
    throw lastError || new Error('Não foi possível ligar ao WebSocket da Quotex.');
  }

  private openSingleSocket(url: string): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.ws) {
        try {
          this.ws.removeAllListeners();
          this.ws.close();
        } catch {
          // ignore
        }
      }
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }

      const ws = new WebSocket(url, {
        headers: {
          Origin: QUOTEX_BASE_URL,
          'User-Agent': BROWSER_USER_AGENT,
        },
      });
      this.ws = ws;

      let settled = false;
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.close();
          } catch {
            // ignore
          }
          reject(new Error('Tempo limite esgotado ao ligar ao WebSocket da Quotex.'));
        }
      }, 10000);

      ws.on('open', () => {
        // Inicia heartbeat Engine.IO
        this.pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send('2');
          }
        }, 20_000);
      });

      ws.on('message', (data, isBinary) => {
        if (isBinary || Buffer.isBuffer(data)) {
          const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
          this.handleBinaryPayload(text);
          return;
        }
        const raw = data.toString();
        if (raw.startsWith('0')) {
          // Engine.IO open packet — garante ACK Socket.IO namespace /
          try {
            const meta = JSON.parse(raw.slice(1)) as { pingInterval?: number };
            if (!meta.pingInterval) {
              ws.send('40');
            }
          } catch {
            // ignore
          }
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            resolve();
          }
          return;
        }
        if (raw === '40' && !settled) {
          settled = true;
          clearTimeout(timeout);
          resolve();
          return;
        }
        this.handleSocketFrame(raw);
      });

      ws.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error(`Erro WebSocket Quotex: ${err.message}`));
        } else {
          this.emit('brokerError', err.message);
        }
      });

      ws.on('close', () => {
        if (this.pingTimer) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error('Ligação WebSocket encerrada pela Quotex antes da autenticação.'));
          return;
        }
        if (!this.manualClose && this.sessionToken) {
          this.scheduleReconnect();
        } else {
          this.setStatus('DISCONNECTED');
        }
      });
    });
  }

  private scheduleReconnect(): void {
    if (this.manualClose || !this.sessionToken || this.reconnectTimer) return;
    this.setStatus('RECONNECTING');
    this.reconnectAttempts += 1;
    const delayMs = Math.min(30000, 1500 * Math.pow(2, Math.min(this.reconnectAttempts - 1, 4)));

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.manualClose || !this.sessionToken) return;
      try {
        await this.openSocketWithFallback();
        const profile = await this.sendAuthorizationAndAwait(this.sessionToken, this.accountMode);
        this.balances = profile.balances;
        this.selectBalanceForMode(this.accountMode);
        this.setStatus('CONNECTED');
        this.reconnectAttempts = 0;
        for (const key of this.subscribedCandles) {
          const [asset, periodStr] = key.split(':');
          this.sendSocketEvent('sub_candles', { asset, period: Number(periodStr) });
        }
        this.emit('reconnected');
      } catch (err) {
        this.emit('brokerError', err instanceof Error ? err.message : String(err));
        this.scheduleReconnect();
      }
    }, delayMs);
  }

  private sendAuthorizationAndAwait(
    session: string,
    mode: AccountMode,
  ): Promise<{ balances: BrokerBalance[]; email: string; name: string }> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.authWaiter = null;
        reject(new Error('Token SSID rejeitado ou expirado pela Quotex (sem confirmação s_authorization).'));
      }, 10000);

      this.authWaiter = { resolve, reject, timer };
      this.sendSocketEvent('authorization', {
        session,
        isDemo: mode === 'PRACTICE' ? 1 : 0,
        tournamentId: mode === 'TOURNAMENT' ? this.activeTournamentId : 0,
      });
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
      this.activeTournamentId =
        match.mode === 'TOURNAMENT' ? Number(match.tournamentId ?? match.id) : 0;
    }
  }

  private handleSocketFrame(raw: string): void {
    if (raw === '2') {
      this.ws?.send('3');
      return;
    }
    if (raw === '3' || raw === '40') {
      return;
    }
    if (raw.startsWith('451-')) {
      try {
        const arr = JSON.parse(raw.slice(4)) as [string, unknown];
        if (Array.isArray(arr) && typeof arr[0] === 'string') {
          this.pendingBinaryEvent = arr[0];
        }
      } catch {
        this.pendingBinaryEvent = null;
      }
      return;
    }
    if (raw.startsWith('42')) {
      try {
        const arr = JSON.parse(raw.slice(2)) as [string, unknown];
        if (Array.isArray(arr) && typeof arr[0] === 'string') {
          this.dispatchEvent(arr[0], arr[1]);
        }
      } catch {
        // ignore malformed event frame
      }
    }
  }

  private handleBinaryPayload(text: string): void {
    const event = this.pendingBinaryEvent;
    this.pendingBinaryEvent = null;
    if (!event) return;
    try {
      const data = JSON.parse(text) as unknown;
      this.dispatchEvent(event, data);
    } catch {
      // ignore non-JSON binary frame
    }
  }

  private dispatchEvent(event: string, data: unknown): void {
    if (event === 's_authorization') {
      const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
      if (obj.error || obj.status === false) {
        if (this.authWaiter) {
          clearTimeout(this.authWaiter.timer);
          const w = this.authWaiter;
          this.authWaiter = null;
          w.reject(new Error(String(obj.message || 'Sessão Quotex inválida ou expirada.')));
        }
        return;
      }

      const email = String(obj.email || this.userEmail || 'utilizador@quotex');
      const name = String(obj.nickName || obj.name || email);
      const balances = this.extractBalancesFromPayload(obj);
      if (balances.length > 0) {
        this.balances = balances;
      }

      if (this.authWaiter) {
        clearTimeout(this.authWaiter.timer);
        const w = this.authWaiter;
        this.authWaiter = null;
        w.resolve({ balances: this.balances, email, name });
      }
      this.emit('balancesUpdated', this.balances);
      return;
    }

    if (event === 'authorization/reject' || event === 'error' || event === 'orders/open/reject') {
      const details = extractBrokerErrorDetails(data);
      const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
      const reqId = typeof obj?.requestId === 'string'
        ? obj.requestId
        : event === 'orders/open/reject'
          ? this.activeOrderQueue.shift()
          : undefined;
      if (reqId && this.orderWaiters.has(reqId)) {
        const waiter = this.orderWaiters.get(reqId)!;
        clearTimeout(waiter.timer);
        this.orderWaiters.delete(reqId);
        this.activeOrderQueue = this.activeOrderQueue.filter((id) => id !== reqId);
        if (
          isUnavailableRejectionCategory(details.category) ||
          isUnavailableRejectionMessage(details.summary)
        ) {
          this.markAssetUnavailable(waiter.asset, details.summary, undefined, details.category);
        }
        waiter.resolve({
          success: false,
          rejectionReason: details.summary,
          rejectionCategory: details.category,
          rawBrokerResponse: details.rawBrokerResponse,
        });
        return;
      }

      const msg =
        typeof data === 'object' && data && 'message' in data
          ? String((data as Record<string, unknown>).message)
          : details.summary || 'Autenticação rejeitada pela Quotex.';
      if (this.authWaiter) {
        clearTimeout(this.authWaiter.timer);
        const w = this.authWaiter;
        this.authWaiter = null;
        w.reject(new Error(msg));
      } else {
        this.emit('brokerError', msg);
      }
      return;
    }

    if (event === 's_balance/list' || event === 'balance') {
      const parsed = this.extractBalancesFromPayload(data);
      if (parsed.length > 0) {
        const hasTournament = parsed.some((b) => b.mode === 'TOURNAMENT');
        const preservedTournaments = hasTournament
          ? []
          : this.balances.filter((b) => b.mode === 'TOURNAMENT');
        this.balances = [...parsed, ...preservedTournaments];
        if (this.balancesWaiter) {
          clearTimeout(this.balancesWaiter.timer);
          const w = this.balancesWaiter;
          this.balancesWaiter = null;
          w.resolve(this.balances);
        }
        this.emit('balancesUpdated', this.balances);
      }
      return;
    }

    if (event === 'tournaments' || event === 's_tournaments' || event === 's_tournaments/list') {
      const parsedTournaments = this.extractBalancesFromPayload(data).filter(
        (b) => b.mode === 'TOURNAMENT',
      );
      if (parsedTournaments.length > 0) {
        const nonTournament = this.balances.filter((b) => b.mode !== 'TOURNAMENT');
        this.balances = [...nonTournament, ...parsedTournaments];
        this.emit('balancesUpdated', this.balances);
      }
      return;
    }

    if (event === 'instruments/list' || event === 'instruments/update') {
      const parsedAssets = this.parseInstruments(data);
      if (parsedAssets.length > 0) {
        if (this.initDataWaiter) {
          clearTimeout(this.initDataWaiter.timer);
          const w = this.initDataWaiter;
          this.initDataWaiter = null;
          w.resolve(parsedAssets);
        }
        this.emit('assetsUpdated', parsedAssets);
      }
      return;
    }

    if (event === 'history/list' || event === 'history/list/v2' || event === 'candles') {
      this.handleCandlesHistoryPayload(data);
      return;
    }

    if (event === 'quotes/stream') {
      this.handleQuotesStreamPayload(data);
      return;
    }

    if (event === 's_orders/open') {
      const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
      const reqId = typeof obj.requestId === 'string' ? obj.requestId : this.activeOrderQueue.shift();
      if (reqId) {
        const waiter = this.orderWaiters.get(reqId);
        if (waiter) {
          clearTimeout(waiter.timer);
          this.orderWaiters.delete(reqId);
          this.activeOrderQueue = this.activeOrderQueue.filter((id) => id !== reqId);
          if (obj.id !== undefined && obj.id !== null) {
            waiter.resolve({
              success: true,
              orderId: String(obj.id),
              rawBrokerResponse: serializeRawBrokerResponse(data),
            });
          } else {
            const details = extractBrokerErrorDetails(data);
            if (
              isUnavailableRejectionCategory(details.category) ||
              isUnavailableRejectionMessage(details.summary)
            ) {
              this.markAssetUnavailable(waiter.asset, details.summary, undefined, details.category);
            }
            waiter.resolve({
              success: false,
              rejectionReason: details.summary,
              rejectionCategory: details.category,
              rawBrokerResponse: details.rawBrokerResponse,
            });
          }
        }
      }
      return;
    }

    if (event === 's_orders/close') {
      const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
      const deals = Array.isArray(obj.deals) ? obj.deals : [obj];
      for (const item of deals) {
        if (!item || typeof item !== 'object') continue;
        const d = item as Record<string, unknown>;
        const orderId = String(d.id || d.orderId || '');
        if (!orderId) continue;
        const profit = Number(d.profit ?? 0);
        const amount = Number(d.amount ?? 0);
        const net = d.netProfit !== undefined ? Number(d.netProfit) : profit > 0 ? profit - amount : -amount;
        const status: OrderSettlement['status'] = net > 0 ? 'WIN' : net < 0 ? 'LOSS' : 'EQUAL';
        this.emit('orderSettled', {
          orderId,
          status,
          profit: Number(net.toFixed(2)),
          closePrice: d.closePrice !== undefined ? Number(d.closePrice) : null,
        } satisfies OrderSettlement);
      }
    }
  }

  private extractBalancesFromPayload(data: unknown): BrokerBalance[] {
    const result: BrokerBalance[] = [];
    if (!data || typeof data !== 'object') return result;

    const pushUnique = (bal: BrokerBalance) => {
      const idx = result.findIndex((x) => x.mode === bal.mode && x.id === bal.id);
      if (idx >= 0) result[idx] = bal;
      else result.push(bal);
    };

    const obj = data as Record<string, unknown>;
    const currency = String(obj.currency || 'USD');

    if (obj.demoBalance !== undefined) {
      pushUnique({
        id: 4,
        type: 4,
        mode: 'PRACTICE',
        amount: Number(obj.demoBalance ?? 0),
        currency,
        label: 'Conta DEMO',
      });
    }
    if (obj.liveBalance !== undefined) {
      pushUnique({
        id: 1,
        type: 1,
        mode: 'REAL',
        amount: Number(obj.liveBalance ?? 0),
        currency,
        label: 'Conta REAL',
      });
    }

    const rawTournamentId = Number(obj.tournamentId ?? obj.activeTournamentId ?? 0);
    if (obj.tournamentBalance !== undefined && Number.isFinite(rawTournamentId) && rawTournamentId > 0) {
      const tName = String(obj.tournamentName || `Torneio #${rawTournamentId}`);
      pushUnique({
        id: rawTournamentId,
        type: 2,
        mode: 'TOURNAMENT',
        amount: Number(obj.tournamentBalance ?? 0),
        currency,
        tournamentId: rawTournamentId,
        tournamentName: tName,
        label: tName,
      });
    }

    const rawTournaments = Array.isArray(obj.tournaments) ? obj.tournaments : [];
    for (const item of rawTournaments) {
      if (!item || typeof item !== 'object') continue;
      const t = item as Record<string, unknown>;
      const tId = Number(t.tournamentId ?? t.tournament_id ?? t.id ?? 0);
      if (!Number.isFinite(tId) || tId <= 0) continue;
      if (t.isEnrolled === false || t.enrolled === false) continue;
      const tName = String(t.name || t.title || `Torneio #${tId}`);
      pushUnique({
        id: tId,
        type: 2,
        mode: 'TOURNAMENT',
        amount: Number(t.balance ?? t.amount ?? t.currentBalance ?? 0),
        currency: String(t.currency || currency),
        tournamentId: tId,
        tournamentName: tName,
        label: tName,
      });
    }

    if (result.length === 0 && !Array.isArray(data) && obj.balance !== undefined) {
      const tId = Number(obj.tournamentId ?? 0);
      if (Number.isFinite(tId) && tId > 0) {
        const tName = String(obj.tournamentName || `Torneio #${tId}`);
        pushUnique({
          id: tId,
          type: 2,
          mode: 'TOURNAMENT',
          amount: Number(obj.balance ?? 0),
          currency,
          tournamentId: tId,
          tournamentName: tName,
          label: tName,
        });
      } else {
        const isDemo = obj.isDemo !== undefined ? Boolean(obj.isDemo) : this.accountMode === 'PRACTICE';
        pushUnique({
          id: isDemo ? 4 : 1,
          type: isDemo ? 4 : 1,
          mode: isDemo ? 'PRACTICE' : 'REAL',
          amount: Number(obj.balance ?? 0),
          currency,
          label: isDemo ? 'Conta DEMO' : 'Conta REAL',
        });
      }
    }

    if (Array.isArray(data)) {
      for (const row of data) {
        if (!row || typeof row !== 'object') continue;
        const r = row as Record<string, unknown>;
        const tId = Number(r.tournamentId ?? r.tournament_id ?? 0);
        const isTournament =
          (Number.isFinite(tId) && tId > 0) || Number(r.type) === 2 || Boolean(r.isTournament);
        if (isTournament) {
          if (r.isEnrolled === false || r.enrolled === false) continue;
          const resolvedId = Number.isFinite(tId) && tId > 0 ? tId : Number(r.id ?? 0);
          if (!Number.isFinite(resolvedId) || resolvedId <= 0) continue;
          const tName = String(r.tournamentName ?? r.name ?? r.title ?? `Torneio #${resolvedId}`);
          pushUnique({
            id: resolvedId,
            type: 2,
            mode: 'TOURNAMENT',
            amount: Number(r.balance ?? r.amount ?? r.currentBalance ?? 0),
            currency: String(r.currency || currency),
            tournamentId: resolvedId,
            tournamentName: tName,
            label: tName,
          });
          continue;
        }
        const isDemo = Boolean(r.isDemo ?? r.demo);
        pushUnique({
          id: Number(r.id ?? (isDemo ? 4 : 1)),
          type: isDemo ? 4 : 1,
          mode: isDemo ? 'PRACTICE' : 'REAL',
          amount: Number(r.balance ?? r.amount ?? 0),
          currency: String(r.currency || currency),
          label: isDemo ? 'Conta DEMO' : 'Conta REAL',
        });
      }
    }
    return result;
  }

  private parseInstruments(data: unknown): AssetMarketInfo[] {
    if (!Array.isArray(data)) return this.getCachedAssets();
    const now = Date.now();
    let idx = 1;
    const defaultExpirations = [1, 2, 3, 4, 5, 10, 15, 30, 45, 60];
    for (const row of data) {
      if (Array.isArray(row) && typeof row[1] === 'string') {
        const rawSym = String(row[1]);
        const name = fromQuotexAssetSymbol(rawSym);
        const rawOpen = row[14];
        const hasAvailability = typeof rawOpen === 'boolean' || typeof rawOpen === 'number';
        const cooldown = this.getActiveAssetCooldown(name);
        const isOpen = !cooldown && (hasAvailability ? Number(rawOpen) === 1 || rawOpen === true : false);
        const payout = typeof row[5] === 'number' ? Math.round(row[5]) : null;
        const otc = name.endsWith('-OTC');
        const binaryStatus: AssetMarketInfo['binaryStatus'] = cooldown
          ? cooldown.category === 'ASSET_SUSPENDED'
            ? 'SUSPENDED'
            : 'CLOSED'
          : !hasAvailability
            ? 'UNKNOWN'
            : isOpen
              ? 'OPEN'
              : 'CLOSED';
        this.assetsCache.set(name, {
          id: Number(row[0] ?? idx++),
          name,
          category: otc ? 'OTC' : inferCategory(name),
          isOpen,
          payoutPercent: isOpen ? payout : null,
          optionType: !hasAvailability ? 'unknown' : isOpen ? 'binary' : 'closed',
          availabilityStatus: cooldown
            ? 'UNAVAILABLE'
            : !hasAvailability
              ? 'UNKNOWN'
              : isOpen
                ? 'AVAILABLE'
                : 'UNAVAILABLE',
          availabilityReason: cooldown
            ? cooldown.reason
            : !hasAvailability
              ? 'A Quotex não forneceu estado de disponibilidade para este ativo (estado desconhecido).'
              : isOpen
                ? 'Ativo disponível na Quotex.'
                : 'ATIVO FECHADO: mercado fechado na Quotex neste momento.',
          turboOpen: false,
          binaryOpen: isOpen,
          digitalOpen: false,
          binaryStatus,
          binaryPayoutPercent: isOpen ? payout : null,
          supportedExpirations: isOpen ? defaultExpirations : [],
          binarySupportedExpirations: isOpen ? defaultExpirations : [],
          minAmount: 1,
          maxAmount: null,
          supportedModalities: isOpen ? ['binary'] : [],
          otc,
          binarySupported: true,
          cfdSupported: false,
          cfdAvailabilityStatus: 'UNAVAILABLE',
          cfdReason: 'Forex CFD não disponível na Quotex.',
          lastCheckedAt: now,
        });
      } else if (row && typeof row === 'object') {
        const r = row as Record<string, unknown>;
        const rawSym = String(r.symbol || r.name || '');
        if (!rawSym) continue;
        const name = fromQuotexAssetSymbol(rawSym);
        const rawOpen = r.isOpen ?? r.active;
        const isSuspended = Boolean(r.isSuspended ?? r.suspended ?? r.disabled);
        const hasAvailability = typeof rawOpen === 'boolean' || typeof rawOpen === 'number' || isSuspended;
        const cooldown = this.getActiveAssetCooldown(name);
        const rawIsOpen = hasAvailability && !isSuspended ? Number(rawOpen) === 1 || rawOpen === true : false;
        const isOpen = !cooldown && rawIsOpen;
        const payout = r.profit !== undefined ? Math.round(Number(r.profit)) : null;
        const minAmtRaw = Number(r.minAmount ?? r.min_amount ?? 1);
        const maxAmtRaw = Number(r.maxAmount ?? r.max_amount ?? NaN);
        const minAmount = Number.isFinite(minAmtRaw) && minAmtRaw > 0 ? minAmtRaw : 1;
        const maxAmount = Number.isFinite(maxAmtRaw) && maxAmtRaw > 0 ? maxAmtRaw : null;
        const otc = name.endsWith('-OTC');
        const binaryStatus: AssetMarketInfo['binaryStatus'] = cooldown
          ? cooldown.category === 'ASSET_SUSPENDED'
            ? 'SUSPENDED'
            : 'CLOSED'
          : isSuspended
            ? 'SUSPENDED'
            : !hasAvailability
              ? 'UNKNOWN'
              : isOpen
                ? 'OPEN'
                : 'CLOSED';
        this.assetsCache.set(name, {
          id: Number(r.id ?? idx++),
          name,
          category: otc ? 'OTC' : inferCategory(name),
          isOpen,
          payoutPercent: isOpen ? payout : null,
          optionType: !hasAvailability ? 'unknown' : isOpen ? 'binary' : 'closed',
          availabilityStatus: cooldown
            ? 'UNAVAILABLE'
            : !hasAvailability
              ? 'UNKNOWN'
              : isOpen
                ? 'AVAILABLE'
                : 'UNAVAILABLE',
          availabilityReason: cooldown
            ? cooldown.reason
            : isSuspended
              ? `ATIVO SUSPENSO: ${name} encontra-se temporariamente suspenso pela Quotex.`
              : !hasAvailability
                ? 'A Quotex não forneceu estado de disponibilidade para este ativo (estado desconhecido).'
                : isOpen
                  ? 'Ativo disponível na Quotex.'
                  : 'ATIVO FECHADO: mercado fechado na Quotex neste momento.',
          turboOpen: false,
          binaryOpen: isOpen,
          digitalOpen: false,
          binaryStatus,
          binaryPayoutPercent: isOpen ? payout : null,
          supportedExpirations: isOpen ? defaultExpirations : [],
          binarySupportedExpirations: isOpen ? defaultExpirations : [],
          minAmount,
          maxAmount,
          supportedModalities: isOpen ? ['binary'] : [],
          otc,
          binarySupported: true,
          cfdSupported: false,
          cfdAvailabilityStatus: 'UNAVAILABLE',
          cfdReason: 'Forex CFD não disponível na Quotex.',
          lastCheckedAt: now,
        });
      }
    }
    this.initDataFetchedAt = now;
    return this.getCachedAssets();
  }

  private handleCandlesHistoryPayload(data: unknown): void {
    const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const rawList = Array.isArray(data)
      ? data
      : Array.isArray(obj.history)
      ? obj.history
      : Array.isArray(obj.candles)
      ? obj.candles
      : [];

    const period = Number(obj.period || 60);
    const candles: Candle[] = rawList
      .map((item) => {
        if (Array.isArray(item)) {
          // Formato [time, open, close, high, low] ou [time, price]
          const ts = Number(item[0] || 0);
          const open = Number(item[1] || 0);
          const close = Number(item[2] ?? open);
          const max = Number(item[3] ?? Math.max(open, close));
          const min = Number(item[4] ?? Math.min(open, close));
          return { from: ts, to: ts + period, open, close, min, max, volume: Number(item[5] || 0) };
        }
        const c = item as Record<string, unknown>;
        const from = Number(c.time ?? c.from ?? 0);
        return {
          from,
          to: Number(c.to ?? from + period),
          open: Number(c.open ?? 0),
          close: Number(c.close ?? 0),
          min: Number(c.low ?? c.min ?? 0),
          max: Number(c.high ?? c.max ?? 0),
          volume: Number(c.volume ?? 0),
        };
      })
      .filter((c) => c.from > 0)
      .sort((a, b) => a.from - b.from);

    if (candles.length > 0) {
      this.serverTimestampSec = Math.max(this.serverTimestampSec, candles[candles.length - 1].from);
    }

    const reqSymbol = typeof obj.asset === 'string' ? obj.asset : typeof obj.symbol === 'string' ? obj.symbol : null;
    const waiterIdx = reqSymbol
      ? this.candleHistoryWaiters.findIndex((w) => w.assetSymbol === reqSymbol)
      : 0;
    if (waiterIdx >= 0 && this.candleHistoryWaiters[waiterIdx]) {
      const target = this.candleHistoryWaiters.splice(waiterIdx, 1)[0];
      clearTimeout(target.waiter.timer);
      target.waiter.resolve(candles);
    }
  }

  private handleQuotesStreamPayload(data: unknown): void {
    const items = Array.isArray(data) ? data : [data];
    for (const entry of items) {
      if (!Array.isArray(entry) || entry.length < 3) continue;
      const rawSym = String(entry[0]);
      const ts = Math.floor(Number(entry[1]));
      const price = Number(entry[2]);
      if (!rawSym || !Number.isFinite(ts) || !Number.isFinite(price)) continue;

      this.serverTimestampSec = Math.max(this.serverTimestampSec, ts);
      const assetName = fromQuotexAssetSymbol(rawSym);

      for (const sub of this.subscribedCandles) {
        const [subSym, sizeStr] = sub.split(':');
        if (subSym !== rawSym) continue;
        const size = Number(sizeStr) || 60;
        const bucketStart = ts - (ts % size);
        const key = `${assetName}:${size}`;
        const existing = this.liveCandleBuffers.get(key);
        let candle: Candle;
        if (!existing || existing.from !== bucketStart) {
          candle = {
            from: bucketStart,
            to: bucketStart + size,
            open: price,
            close: price,
            min: price,
            max: price,
            volume: 1,
          };
        } else {
          candle = {
            ...existing,
            close: price,
            min: Math.min(existing.min, price),
            max: Math.max(existing.max, price),
            volume: existing.volume + 1,
          };
        }
        this.liveCandleBuffers.set(key, candle);
        this.emit('candleTick', { asset: assetName, size, candle });
      }
    }
  }
}
