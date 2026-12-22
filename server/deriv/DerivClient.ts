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
  serializeRawBrokerResponse,
} from '../broker/rejectionClassifier.ts';

const DERIV_APP_ID = (process.env.DERIV_APP_ID || '1089').trim();
const DERIV_WS_URL = `wss://ws.derivws.com/websockets/v3?app_id=${encodeURIComponent(DERIV_APP_ID)}`;
const DEFAULT_DERIV_EXPIRATIONS = [1, 2, 3, 5, 10, 15, 30, 60];
const ASSET_AVAILABILITY_TTL_MS = 20_000;
const ASSET_COOLDOWN_MS = 120_000;
const REQUEST_TIMEOUT_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 25_000;

interface DerivApiError {
  code?: string;
  message?: string;
}

interface DerivMessage {
  req_id?: number;
  msg_type?: string;
  error?: DerivApiError;
  authorize?: {
    email?: string;
    fullname?: string;
    loginid?: string;
    balance?: number;
    currency?: string;
    is_virtual?: number;
    account_list?: Array<{
      loginid: string;
      currency?: string;
      is_virtual?: number;
      is_disabled?: number;
    }>;
  };
  balance?: {
    balance?: number;
    currency?: string;
    loginid?: string;
    id?: string;
  };
  time?: number;
  active_symbols?: DerivActiveSymbol[];
  candles?: Array<{
    epoch: number;
    open: string | number;
    high: string | number;
    low: string | number;
    close: string | number;
  }>;
  ohlc?: {
    symbol: string;
    granularity: number;
    open_time: number;
    epoch: number;
    open: string | number;
    high: string | number;
    low: string | number;
    close: string | number;
    id?: string;
  };
  proposal?: {
    id: string;
    ask_price: number;
    payout: number;
    spot?: number;
  };
  buy?: {
    contract_id: number;
    buy_price: number;
    payout: number;
    start_time: number;
    balance_after?: number;
    transaction_id?: number;
    longcode?: string;
  };
  proposal_open_contract?: {
    contract_id: number;
    underlying?: string;
    contract_type?: string;
    buy_price?: number;
    payout?: number;
    profit?: number;
    status?: 'open' | 'won' | 'lost' | 'sold';
    is_sold?: number;
    is_expired?: number;
    entry_spot?: number | string;
    exit_spot?: number | string;
    date_start?: number;
    date_expiry?: number;
    sell_time?: number;
  };
  portfolio?: {
    contracts?: Array<{
      contract_id: number;
      symbol?: string;
      contract_type?: string;
      buy_price?: number;
      payout?: number;
      date_start?: number;
      expiry_time?: number;
      currency?: string;
    }>;
  };
  profit_table?: {
    transactions?: Array<{
      contract_id: number;
      buy_price?: number;
      sell_price?: number;
      payout?: number;
      purchase_time?: number;
      sell_time?: number;
      shortcode?: string;
      longcode?: string;
      transaction_id?: number;
    }>;
  };
  topup_virtual?: {
    amount?: number;
    currency?: string;
  };
}

interface DerivActiveSymbol {
  symbol: string;
  display_name?: string;
  market?: string;
  submarket?: string;
  exchange_is_open?: number;
  is_trading_suspended?: number;
  symbol_type?: string;
}

interface PendingRequest {
  resolve: (msg: DerivMessage) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

function stableSymbolId(symbol: string): number {
  let hash = 2166136261;
  for (let i = 0; i < symbol.length; i += 1) {
    hash ^= symbol.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % 2_000_000_000;
}

function normalizeSymbolKey(value: string): string {
  return value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function mapCategory(sym: DerivActiveSymbol): AssetMarketInfo['category'] {
  const market = (sym.market || '').toLowerCase();
  const submarket = (sym.submarket || '').toLowerCase();
  if (market === 'forex') return 'FOREX';
  if (market === 'cryptocurrency') return 'CRYPTO';
  if (market === 'commodities') return 'COMMODITIES';
  if (market === 'indices' || submarket.includes('index') || submarket.includes('indices')) {
    return market === 'synthetic_index' ? 'OTC' : 'INDICES';
  }
  if (market === 'stocks' || submarket.includes('stock')) return 'STOCKS';
  return 'OTC';
}

function buildDisplayName(sym: DerivActiveSymbol): string {
  const raw = sym.display_name?.trim();
  if (raw) return raw;
  if (sym.symbol.startsWith('frx') && sym.symbol.length === 9) {
    return `${sym.symbol.slice(3, 6)}/${sym.symbol.slice(6, 9)}`;
  }
  return sym.symbol;
}

function parseDirectionFromContractType(raw?: string): TradeDirection | null {
  const upper = (raw || '').toUpperCase();
  if (upper.startsWith('CALL')) return 'CALL';
  if (upper.startsWith('PUT')) return 'PUT';
  return null;
}

function extractSymbolFromShortcode(shortcode?: string): string | undefined {
  if (!shortcode) return undefined;
  const parts = shortcode.split('_');
  // Typical format: CALL_R_100_10_1700000000_1700000060_S0P_0
  if (parts.length < 3) return undefined;
  const candidate: string[] = [];
  for (let i = 1; i < parts.length; i += 1) {
    const p = parts[i];
    if (/^\d+(\.\d+)?$/.test(p) && candidate.length >= 1) break;
    candidate.push(p);
  }
  return candidate.length > 0 ? candidate.join('_') : undefined;
}

export class DerivClient extends EventEmitter implements BrokerClient {
  readonly brokerId: BrokerId = 'DERIV';
  readonly brokerLabel = 'Deriv';

  private ws: WebSocket | null = null;
  private status: ConnectionStatus = 'DISCONNECTED';
  private token = '';
  private shouldReconnect = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;

  private reqCounter = 1;
  private pending = new Map<number, PendingRequest>();

  private serverTimeOffsetSec = 0;
  private userEmail = '';
  private userName = '';
  private loginId = '';
  private activeCurrency = 'USD';
  private accountMode: AccountMode = 'PRACTICE';
  private balances: BrokerBalance[] = [];
  private activeBalance: BrokerBalance | null = null;

  private rawSymbols: DerivActiveSymbol[] = [];
  private assetsMap = new Map<string, AssetMarketInfo>();
  private symbolByKey = new Map<string, string>();
  private assetNameBySymbol = new Map<string, string>();
  private availabilityCache = new Map<string, AssetAvailabilityCheck>();
  private cooldownMap = new Map<string, { until: number; reason: string; category?: RejectionCategory }>();
  private lastAssetsRefreshMs = 0;

  private candleSubscriptions = new Set<string>();
  private subscribedContracts = new Set<number>();
  private settledOrders = new Set<string>();

  getConnectionStatus(): ConnectionStatus {
    return this.status;
  }

  getCapabilities(): BrokerCapabilities {
    return {
      supportsOpenPositionQuery: true,
      supportsClosedHistoryQuery: true,
      supportsOrderLookup: true,
      supportsForexCfd: false,
      syncNote:
        'Deriv WebSocket oficial ativo (Rise/Fall). Posições abertas, histórico fechado e consulta de contratos são sincronizados em tempo real. Forex CFD (MT5) não é suportado nesta API.',
    };
  }

  getServerTimestampSec(): number {
    return Math.floor(Date.now() / 1000) + this.serverTimeOffsetSec;
  }

  getServerTimestampMs(): number {
    return Date.now() + this.serverTimeOffsetSec * 1000;
  }

  getBalancesList(): BrokerBalance[] {
    return [...this.balances];
  }

  getActiveBalance(): BrokerBalance | null {
    return this.activeBalance;
  }

  getAccountMode(): AccountMode {
    return this.accountMode;
  }

  getUserInfo(): { email: string; name: string } {
    return { email: this.userEmail, name: this.userName };
  }

  getCachedAssets(): AssetMarketInfo[] {
    const now = Date.now();
    return Array.from(this.assetsMap.values()).map((asset) => {
      const cd = this.cooldownMap.get(asset.name);
      if (cd && cd.until > now) {
        return {
          ...asset,
          availabilityStatus: 'UNAVAILABLE',
          isOpen: false,
          binaryOpen: false,
          purchasableNow: false,
          cooldownUntil: cd.until,
          lastRejectionReason: cd.reason,
          availabilityReason: cd.reason,
        };
      }
      return asset;
    });
  }

  /**
   * Deriv official WebSocket API authenticates via API Tokens rather than raw email/password.
   * Users generate a scoped token (Read + Trade) at https://app.deriv.com/account/api-token.
   */
  static async authenticateWithCredentials(
    _email: string,
    _password: string,
  ): Promise<BrokerLoginResult> {
    return {
      status: 'FAILED',
      errorCode: 'DERIV_TOKEN_REQUIRED',
      errorMessage:
        'A API oficial da Deriv utiliza Token de API em vez de e-mail e palavra-passe. Gere um token (permissões Read e Trade) em app.deriv.com/account/api-token e cole na opção Token.',
    };
  }

  static async verifyTwoFactor(
    _twoFactorToken: string,
    _code: string,
  ): Promise<BrokerLoginResult> {
    return {
      status: 'FAILED',
      errorCode: 'DERIV_2FA_NOT_APPLICABLE',
      errorMessage:
        'A ligação à Deriv é feita diretamente com o seu Token de API em app.deriv.com/account/api-token.',
    };
  }

  private setStatus(next: ConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.emit('status', next);
  }

  private openSocket(): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(DERIV_WS_URL, { handshakeTimeout: 12_000 });
      let settled = false;

      const onOpen = () => {
        if (settled) return;
        settled = true;
        ws.off('error', onError);
        resolve(ws);
      };

      const onError = (err: Error) => {
        if (settled) return;
        settled = true;
        ws.off('open', onOpen);
        reject(new Error(`Falha ao ligar à API da Deriv (${err.message}).`));
      };

      ws.once('open', onOpen);
      ws.once('error', onError);
    });
  }

  private sendRequest(payload: Record<string, unknown>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<DerivMessage> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Ligação WebSocket com a Deriv não está ativa.'));
    }

    const reqId = this.reqCounter++;
    const body = { ...payload, req_id: reqId };

    return new Promise<DerivMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error(`Tempo limite excedido ao comunicar com a Deriv (${String(Object.keys(payload)[0] || 'pedido')}).`));
      }, timeoutMs);

      this.pending.set(reqId, { resolve, reject, timer });

      try {
        this.ws!.send(JSON.stringify(body));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(reqId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private rejectAllPending(reason: string): void {
    for (const [reqId, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      this.pending.delete(reqId);
    }
  }

  private bindSocketHandlers(ws: WebSocket): void {
    ws.on('message', (data) => {
      this.handleRawMessage(data.toString('utf8'));
    });

    ws.on('close', () => {
      this.stopHeartbeat();
      this.rejectAllPending('Ligação WebSocket com a Deriv encerrada.');
      if (this.ws === ws) {
        this.ws = null;
      }
      if (this.shouldReconnect) {
        this.setStatus('RECONNECTING');
        this.scheduleReconnect();
      } else {
        this.setStatus('DISCONNECTED');
      }
    });

    ws.on('error', (err) => {
      this.emit('brokerError', err.message || 'Erro WebSocket Deriv.');
    });
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        void this.sendRequest({ ping: 1 }, 8_000).catch(() => {
          // Heartbeat errors are handled by socket close/reconnect cycle.
        });
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || !this.shouldReconnect || !this.token) return;
    const delay = Math.min(30_000, 1_500 * Math.pow(1.6, this.reconnectAttempts));
    this.reconnectAttempts += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.shouldReconnect) return;
      void this.performReconnect();
    }, delay);
  }

  private async performReconnect(): Promise<void> {
    try {
      await this.establishSession(this.token, this.accountMode);
      this.reconnectAttempts = 0;
      // Restore candle subscriptions after reconnect.
      const existingSubs = Array.from(this.candleSubscriptions);
      this.candleSubscriptions.clear();
      for (const key of existingSubs) {
        const [symbol, sizeStr] = key.split('::');
        const size = Number(sizeStr);
        if (symbol && Number.isFinite(size) && size > 0) {
          this.subscribeCandlesBySymbol(symbol, size);
        }
      }
      this.emit('reconnected');
    } catch (err) {
      this.emit('brokerError', err instanceof Error ? err.message : String(err));
      this.scheduleReconnect();
    }
  }

  private async establishSession(rawToken: string, _preferredMode?: AccountMode): Promise<void> {
    const cleanToken = rawToken.trim();
    if (!cleanToken) {
      throw new Error('Token de API da Deriv não informado.');
    }

    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        old.removeAllListeners();
        old.close();
      } catch {
        // ignore close error
      }
    }

    const ws = await this.openSocket();
    this.ws = ws;
    this.bindSocketHandlers(ws);

    const authResp = await this.sendRequest({ authorize: cleanToken });
    if (authResp.error) {
      const msg = authResp.error.message || 'Token de API da Deriv inválido ou sem permissões.';
      throw new Error(msg);
    }

    const auth = authResp.authorize;
    if (!auth || !auth.loginid) {
      throw new Error('Resposta de autorização da Deriv incompleta.');
    }

    this.token = cleanToken;
    this.loginId = auth.loginid;
    this.activeCurrency = auth.currency || 'USD';
    this.accountMode = auth.is_virtual === 1 ? 'PRACTICE' : 'REAL';
    this.userEmail = auth.email || `${auth.loginid.toLowerCase()}@deriv`;
    this.userName = auth.fullname?.trim() || auth.loginid;

    const initialBalance: BrokerBalance = {
      id: stableSymbolId(auth.loginid),
      type: this.accountMode === 'PRACTICE' ? 4 : 1,
      mode: this.accountMode,
      amount: Number(auth.balance ?? 0),
      currency: this.activeCurrency,
      label: `${auth.loginid} (${this.accountMode === 'PRACTICE' ? 'Demo' : 'Real'})`,
    };
    this.balances = [initialBalance];
    this.activeBalance = initialBalance;
    this.emit('balancesUpdated', this.balances);

    this.startHeartbeat();

    // Sync server clock
    try {
      const timeResp = await this.sendRequest({ time: 1 }, 8_000);
      if (typeof timeResp.time === 'number' && Number.isFinite(timeResp.time)) {
        this.serverTimeOffsetSec = timeResp.time - Math.floor(Date.now() / 1000);
      }
    } catch {
      // Non-fatal fallback to local clock
    }

    // Subscribe to real-time balance updates
    try {
      await this.sendRequest({ balance: 1, subscribe: 1 }, 8_000);
    } catch {
      // Non-fatal; balance can still be refreshed manually
    }

    this.setStatus('CONNECTED');
  }

  async connect(
    credential: string,
    preferredMode?: AccountMode,
  ): Promise<{ balances: BrokerBalance[]; email: string; name: string }> {
    this.shouldReconnect = true;
    this.setStatus('CONNECTING');
    try {
      await this.establishSession(credential, preferredMode);
      await this.refreshInitializationData(true);
      return {
        balances: this.getBalancesList(),
        email: this.userEmail,
        name: this.userName,
      };
    } catch (err) {
      this.shouldReconnect = false;
      this.setStatus('DISCONNECTED');
      if (this.ws) {
        try {
          this.ws.removeAllListeners();
          this.ws.close();
        } catch {
          // ignore
        }
        this.ws = null;
      }
      throw err;
    }
  }

  disconnect(): void {
    this.shouldReconnect = false;
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.candleSubscriptions.clear();
    this.subscribedContracts.clear();
    this.rejectAllPending('Sessão Deriv encerrada pelo utilizador.');
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.setStatus('DISCONNECTED');
  }

  switchAccountMode(mode: AccountMode, balanceId?: number): BrokerBalance {
    if (balanceId !== undefined) {
      const found = this.balances.find((b) => b.id === balanceId);
      if (found) {
        this.activeBalance = found;
        this.accountMode = found.mode;
        return found;
      }
    }
    const matching = this.balances.find((b) => b.mode === mode);
    if (matching) {
      this.activeBalance = matching;
      this.accountMode = matching.mode;
      return matching;
    }
    throw new Error(
      mode === 'REAL'
        ? 'O token de API atual pertence a uma conta Demo (virtual). Para operar em conta REAL na Deriv, gere um token na sua conta Real em app.deriv.com/account/api-token.'
        : 'O token de API atual pertence a uma conta Real. Para operar em conta DEMO na Deriv, gere um token na sua conta Demo em app.deriv.com/account/api-token.',
    );
  }

  async refreshBalances(): Promise<BrokerBalance[]> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return this.getBalancesList();
    }
    try {
      const resp = await this.sendRequest({ balance: 1 }, 8_000);
      if (resp.balance && typeof resp.balance.balance === 'number') {
        this.applyBalanceUpdate(
          resp.balance.balance,
          resp.balance.currency || this.activeCurrency,
          resp.balance.loginid || this.loginId,
        );
      }
    } catch {
      // Keep last confirmed balance
    }
    return this.getBalancesList();
  }

  private applyBalanceUpdate(amount: number, currency: string, loginId: string): void {
    const mode = loginId.toUpperCase().startsWith('VRT') ? 'PRACTICE' : this.accountMode;
    const updated: BrokerBalance = {
      id: stableSymbolId(loginId || this.loginId),
      type: mode === 'PRACTICE' ? 4 : 1,
      mode,
      amount: Number(amount),
      currency: currency || this.activeCurrency,
      label: `${loginId || this.loginId} (${mode === 'PRACTICE' ? 'Demo' : 'Real'})`,
    };
    this.balances = [updated];
    this.activeBalance = updated;
    this.activeCurrency = updated.currency;
    this.accountMode = mode;
    this.emit('balancesUpdated', this.balances);
  }

  async resetPracticeBalance(): Promise<void> {
    if (this.accountMode !== 'PRACTICE') {
      throw new Error('O recarregamento virtual só está disponível em contas Demo da Deriv.');
    }
    const resp = await this.sendRequest({ topup_virtual: 1 });
    if (resp.error) {
      throw new Error(resp.error.message || 'Não foi possível recarregar o saldo virtual da Deriv.');
    }
    await this.refreshBalances();
  }

  async refreshInitializationData(force = false): Promise<AssetMarketInfo[]> {
    const now = Date.now();
    if (!force && this.assetsMap.size > 0 && now - this.lastAssetsRefreshMs < 45_000) {
      return this.getCachedAssets();
    }

    const resp = await this.sendRequest({ active_symbols: 'brief', product_type: 'basic' }, 15_000);
    if (resp.error || !Array.isArray(resp.active_symbols)) {
      throw new Error(resp.error?.message || 'Falha ao carregar lista de ativos da Deriv.');
    }

    this.rawSymbols = resp.active_symbols;
    this.assetsMap.clear();
    this.symbolByKey.clear();
    this.assetNameBySymbol.clear();

    // Prioritize synthetic indices (24/7) and major forex pairs first for clean UX.
    const sorted = [...this.rawSymbols].sort((a, b) => {
      const aScore = a.market === 'synthetic_index' ? 0 : a.market === 'forex' ? 1 : 2;
      const bScore = b.market === 'synthetic_index' ? 0 : b.market === 'forex' ? 1 : 2;
      if (aScore !== bScore) return aScore - bScore;
      return (a.symbol || '').localeCompare(b.symbol || '');
    });

    for (const sym of sorted) {
      if (!sym.symbol) continue;
      // Include all compatible Deriv binary/rise-fall markets (synthetic, forex, crypto, commodities, indices, basket)
      const isOpen = sym.exchange_is_open === 1 && sym.is_trading_suspended !== 1;
      const category = mapCategory(sym);
      const displayName = buildDisplayName(sym);
      const isSynthetic = sym.market === 'synthetic_index';
      const minStake = 1;
      const maxStake = 50_000;

      const info: AssetMarketInfo = {
        id: stableSymbolId(sym.symbol),
        name: sym.symbol,
        category,
        isOpen,
        payoutPercent: isOpen ? 85 : null,
        optionType: isOpen ? 'binary' : 'closed',
        availabilityStatus: isOpen ? 'AVAILABLE' : 'UNAVAILABLE',
        availabilityReason: isOpen ? 'Ativo aberto na Deriv.' : 'Mercado fechado ou suspenso na Deriv.',
        turboOpen: isOpen,
        binaryOpen: isOpen,
        digitalOpen: false,
        turboPayoutPercent: isOpen ? 85 : null,
        binaryPayoutPercent: isOpen ? 85 : null,
        digitalPayoutPercent: null,
        turboActiveId: stableSymbolId(sym.symbol),
        binaryActiveId: stableSymbolId(sym.symbol),
        digitalActiveId: null,
        minAmount: minStake,
        maxAmount: maxStake,
        turboMinAmount: minStake,
        turboMaxAmount: maxStake,
        binaryMinAmount: minStake,
        binaryMaxAmount: maxStake,
        deadtimeSeconds: 5,
        turboDeadtimeSeconds: 5,
        binaryDeadtimeSeconds: 5,
        turboStatus: isOpen ? 'OPEN' : 'CLOSED',
        binaryStatus: isOpen ? 'OPEN' : 'CLOSED',
        digitalStatus: 'CLOSED',
        supportedExpirations: [...DEFAULT_DERIV_EXPIRATIONS],
        turboSupportedExpirations: [...DEFAULT_DERIV_EXPIRATIONS],
        binarySupportedExpirations: [...DEFAULT_DERIV_EXPIRATIONS],
        digitalSupportedExpirations: [],
        supportedModalities: isOpen ? ['binary', 'turbo'] : [],
        otc: isSynthetic,
        scheduleOpenNow: isOpen,
        isListed: true,
        purchasableNow: isOpen,
        binarySupported: true,
        cfdSupported: false,
        cfdAvailabilityStatus: 'UNAVAILABLE',
        cfdReason: 'Deriv WebSocket API suporta contratos Rise/Fall (Binárias); CFD requer MT5.',
      };

      this.assetsMap.set(sym.symbol, info);
      this.symbolByKey.set(normalizeSymbolKey(sym.symbol), sym.symbol);
      this.symbolByKey.set(normalizeSymbolKey(displayName), sym.symbol);
      this.assetNameBySymbol.set(sym.symbol, sym.symbol);

      // Convenient alias e.g. "EURUSD" -> "frxEURUSD"
      if (sym.symbol.startsWith('frx') && sym.symbol.length > 3) {
        const plain = sym.symbol.slice(3);
        if (!this.symbolByKey.has(normalizeSymbolKey(plain))) {
          this.symbolByKey.set(normalizeSymbolKey(plain), sym.symbol);
        }
      }
    }

    this.lastAssetsRefreshMs = Date.now();
    const list = this.getCachedAssets();
    this.emit('assetsUpdated', list);
    return list;
  }

  private resolveSymbol(asset: string): string | null {
    if (!asset) return null;
    if (this.assetsMap.has(asset)) return asset;
    const key = normalizeSymbolKey(asset);
    return this.symbolByKey.get(key) || null;
  }

  async verifyAssetAvailability(
    asset: string,
    durationMinutes: number,
    options?: {
      forceRefresh?: boolean;
      allowDigitalFallback?: boolean;
      amount?: number;
    },
  ): Promise<AssetAvailabilityCheck> {
    const now = Date.now();
    const symbol = this.resolveSymbol(asset);
    if (!symbol) {
      return {
        asset,
        available: false,
        status: 'UNAVAILABLE',
        reason: `Ativo "${asset}" não encontrado no catálogo atual da Deriv.`,
        rejectionCategory: 'ASSET_UNAVAILABLE',
        optionType: 'closed',
        payoutPercent: null,
        checkedAt: now,
      };
    }

    const cd = this.cooldownMap.get(symbol);
    if (cd && cd.until > now) {
      return {
        asset: symbol,
        available: false,
        status: 'UNAVAILABLE',
        reason: cd.reason,
        rejectionCategory: cd.category || 'ASSET_UNAVAILABLE',
        optionType: 'closed',
        payoutPercent: null,
        checkedAt: now,
      };
    }

    const cacheKey = `${symbol}::${durationMinutes}`;
    const cached = this.availabilityCache.get(cacheKey);
    if (!options?.forceRefresh && cached && now - cached.checkedAt < ASSET_AVAILABILITY_TTL_MS) {
      return cached;
    }

    const info = this.assetsMap.get(symbol);
    if (!info || !info.isOpen) {
      const res: AssetAvailabilityCheck = {
        asset: symbol,
        available: false,
        status: 'UNAVAILABLE',
        reason: `Ativo ${symbol} está fechado ou suspenso na Deriv.`,
        rejectionCategory: 'ASSET_CLOSED',
        optionType: 'closed',
        payoutPercent: null,
        checkedAt: now,
        assetInfo: info,
      };
      this.availabilityCache.set(cacheKey, res);
      return res;
    }

    // Confirm real live contract proposal & exact payout % from Deriv
    const stake = Math.max(1, Number(options?.amount ?? 1));
    try {
      const propResp = await this.sendRequest(
        {
          proposal: 1,
          amount: stake,
          basis: 'stake',
          contract_type: 'CALL',
          currency: this.activeCurrency,
          duration: Math.max(1, Math.round(durationMinutes)),
          duration_unit: 'm',
          symbol,
        },
        10_000,
      );

      if (propResp.error || !propResp.proposal) {
        const msg = propResp.error?.message || `Contrato indisponível para ${symbol} (${durationMinutes}m).`;
        const res: AssetAvailabilityCheck = {
          asset: symbol,
          available: false,
          status: 'UNAVAILABLE',
          reason: msg,
          rejectionCategory: classifyRejectionReason(msg),
          optionType: 'closed',
          payoutPercent: null,
          checkedAt: now,
          assetInfo: info,
        };
        this.availabilityCache.set(cacheKey, res);
        return res;
      }

      const ask = Number(propResp.proposal.ask_price || stake);
      const payout = Number(propResp.proposal.payout || 0);
      const payoutPercent =
        ask > 0 && payout > ask ? Math.round(((payout - ask) / ask) * 1000) / 10 : info.payoutPercent;

      // Update cached asset payout with real live Deriv value
      info.payoutPercent = payoutPercent;
      info.binaryPayoutPercent = payoutPercent;
      info.turboPayoutPercent = payoutPercent;

      const res: AssetAvailabilityCheck = {
        asset: symbol,
        available: true,
        status: 'AVAILABLE',
        reason: `Deriv Rise/Fall aberto (${payoutPercent ?? 0}% payout).`,
        optionType: 'binary',
        payoutPercent,
        checkedAt: now,
        activeId: info.id,
        minAmount: info.minAmount ?? 1,
        maxAmount: info.maxAmount ?? 50_000,
        deadtimeSeconds: 5,
        supportedExpirations: [...DEFAULT_DERIV_EXPIRATIONS],
        assetInfo: { ...info },
      };
      this.availabilityCache.set(cacheKey, res);
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        asset: symbol,
        available: false,
        status: 'UNKNOWN',
        reason: `Não foi possível verificar cotação real na Deriv: ${msg}`,
        optionType: 'unknown',
        payoutPercent: null,
        checkedAt: now,
        assetInfo: info,
      };
    }
  }

  markAssetUnavailable(
    asset: string,
    reason: string,
    _durationMinutes?: number,
    category?: RejectionCategory,
  ): void {
    const symbol = this.resolveSymbol(asset) || asset;
    this.cooldownMap.set(symbol, {
      until: Date.now() + ASSET_COOLDOWN_MS,
      reason,
      category,
    });
  }

  async verifyCfdAvailability(asset: string): Promise<CfdAvailabilityCheck> {
    return {
      asset,
      available: false,
      status: 'UNAVAILABLE',
      reason: 'A API WebSocket da Deriv suporta apenas contratos Rise/Fall (Binárias). CFDs requerem MT5.',
      rejectionCategory: 'ASSET_UNAVAILABLE',
      availableLeverages: [],
      minAmount: null,
      checkedAt: Date.now(),
    };
  }

  subscribeCandles(activeName: string, sizeSeconds: number): void {
    const symbol = this.resolveSymbol(activeName);
    if (!symbol) return;
    this.subscribeCandlesBySymbol(symbol, sizeSeconds);
  }

  private subscribeCandlesBySymbol(symbol: string, sizeSeconds: number): void {
    const granularity = Math.max(60, Math.round(sizeSeconds));
    const subKey = `${symbol}::${granularity}`;
    if (this.candleSubscriptions.has(subKey)) return;
    this.candleSubscriptions.add(subKey);

    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    void this.sendRequest(
      {
        ticks_history: symbol,
        adjust_start_time: 1,
        count: 100,
        end: 'latest',
        granularity,
        style: 'candles',
        subscribe: 1,
      },
      12_000,
    ).catch(() => {
      this.candleSubscriptions.delete(subKey);
    });
  }

  async getCandles(activeName: string, intervalSeconds: number, count = 120): Promise<Candle[]> {
    const symbol = this.resolveSymbol(activeName);
    if (!symbol) {
      throw new Error(`Ativo "${activeName}" não encontrado na Deriv.`);
    }
    const granularity = Math.max(60, Math.round(intervalSeconds));
    const resp = await this.sendRequest(
      {
        ticks_history: symbol,
        adjust_start_time: 1,
        count: Math.max(10, Math.min(1000, count)),
        end: 'latest',
        granularity,
        style: 'candles',
      },
      15_000,
    );

    if (resp.error) {
      throw new Error(resp.error.message || `Falha ao obter velas de ${symbol} na Deriv.`);
    }

    const rawCandles = Array.isArray(resp.candles) ? resp.candles : [];
    return rawCandles
      .map((c) => {
        const fromSec = Number(c.epoch);
        const open = Number(c.open);
        const high = Number(c.high);
        const low = Number(c.low);
        const close = Number(c.close);
        return {
          id: fromSec,
          from: fromSec,
          to: fromSec + granularity,
          open,
          close,
          min: low,
          max: high,
          volume: 0,
        };
      })
      .filter(
        (c) =>
          Number.isFinite(c.from) &&
          Number.isFinite(c.open) &&
          Number.isFinite(c.close) &&
          Number.isFinite(c.min) &&
          Number.isFinite(c.max),
      )
      .sort((a, b) => a.from - b.from);
  }

  async buyBinaryOption(params: {
    asset: string;
    amount: number;
    direction: TradeDirection;
    durationMinutes: number;
    allowDigitalFallback?: boolean;
  }): Promise<BinaryOrderResult> {
    const symbol = this.resolveSymbol(params.asset);
    if (!symbol) {
      return {
        success: false,
        rejectionReason: `Ativo "${params.asset}" indisponível na Deriv.`,
        rejectionCategory: 'ASSET_UNAVAILABLE',
      };
    }

    const contractType = params.direction === 'CALL' ? 'CALL' : 'PUT';
    const stake = Math.round(params.amount * 100) / 100;
    const duration = Math.max(1, Math.round(params.durationMinutes));

    try {
      // Step 1: Request official proposal for the exact stake, duration and contract type
      const propResp = await this.sendRequest(
        {
          proposal: 1,
          amount: stake,
          basis: 'stake',
          contract_type: contractType,
          currency: this.activeCurrency,
          duration,
          duration_unit: 'm',
          symbol,
        },
        12_000,
      );

      if (propResp.error || !propResp.proposal?.id) {
        const reason = propResp.error?.message || 'Proposta rejeitada pela Deriv.';
        return {
          success: false,
          rejectionReason: reason,
          rejectionCategory: classifyRejectionReason(reason),
          rawBrokerResponse: serializeRawBrokerResponse(propResp),
        };
      }

      // Step 2: Execute official buy using the returned proposal id & ask price
      const buyResp = await this.sendRequest(
        {
          buy: propResp.proposal.id,
          price: propResp.proposal.ask_price,
        },
        12_000,
      );

      if (buyResp.error || !buyResp.buy?.contract_id) {
        const reason = buyResp.error?.message || 'Ordem rejeitada pela Deriv.';
        return {
          success: false,
          rejectionReason: reason,
          rejectionCategory: classifyRejectionReason(reason),
          rawBrokerResponse: serializeRawBrokerResponse(buyResp),
        };
      }

      const contractId = buyResp.buy.contract_id;
      const openedAtSec = Number(buyResp.buy.start_time || this.getServerTimestampSec());
      const expirationTimestamp = openedAtSec + duration * 60;

      if (typeof buyResp.buy.balance_after === 'number') {
        this.applyBalanceUpdate(buyResp.buy.balance_after, this.activeCurrency, this.loginId);
      }

      // Subscribe to contract updates so we emit orderSettled in real time upon expiry
      this.subscribeOpenContract(contractId);

      return {
        success: true,
        orderId: String(contractId),
        brokerPositionId: String(contractId),
        openedAtSec,
        expirationTimestamp,
        activeIdUsed: stableSymbolId(symbol),
        modality: 'binary',
        rawBrokerResponse: serializeRawBrokerResponse(buyResp),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        ambiguous: msg.toLowerCase().includes('tempo limite'),
        rejectionReason: msg,
        rejectionCategory: classifyRejectionReason(msg),
      };
    }
  }

  private subscribeOpenContract(contractId: number): void {
    if (this.subscribedContracts.has(contractId)) return;
    this.subscribedContracts.add(contractId);
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    void this.sendRequest(
      {
        proposal_open_contract: 1,
        contract_id: contractId,
        subscribe: 1,
      },
      10_000,
    ).catch(() => {
      this.subscribedContracts.delete(contractId);
    });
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
      rejectionReason: 'A API WebSocket da Deriv não suporta ordens Forex CFD (apenas Rise/Fall).',
      rejectionCategory: 'ASSET_UNAVAILABLE',
    };
  }

  async closeForexCfdPosition(): Promise<{ success: boolean; reason?: string }> {
    return {
      success: false,
      reason: 'A API WebSocket da Deriv não suporta posições Forex CFD.',
    };
  }

  async refreshForexPositions(): Promise<BrokerForexPositionUpdate[]> {
    return [];
  }

  async queryBetInfo(orderId: string): Promise<OrderSettlement | null> {
    const rec = await this.queryOptionById(orderId);
    if (!rec || rec.status === 'OPEN' || rec.status === 'REJECTED') {
      return null;
    }
    return {
      orderId: String(rec.orderId || orderId),
      positionId: rec.positionId,
      linkedIds: rec.linkedIds,
      asset: rec.asset,
      direction: rec.direction,
      amount: rec.amount,
      status: rec.status,
      profit: Number(rec.profit ?? 0),
      payoutAmount: rec.payoutAmount ?? null,
      openPrice: rec.openPrice ?? null,
      closePrice: rec.closePrice ?? null,
      closedAtMs: rec.closedAtMs ?? Date.now(),
      rawBrokerResponse: rec.rawBrokerResponse,
    };
  }

  async queryOptionById(orderId: string): Promise<BrokerOptionPositionRecord | null> {
    const contractId = Number(orderId);
    if (!Number.isFinite(contractId) || contractId <= 0) return null;

    try {
      const resp = await this.sendRequest(
        { proposal_open_contract: 1, contract_id: contractId },
        10_000,
      );
      if (resp.error || !resp.proposal_open_contract) return null;
      return this.mapContractToPositionRecord(resp.proposal_open_contract, resp);
    } catch {
      return null;
    }
  }

  private mapContractToPositionRecord(
    c: NonNullable<DerivMessage['proposal_open_contract']>,
    rawMsg?: DerivMessage,
  ): BrokerOptionPositionRecord {
    const idStr = String(c.contract_id);
    const buyPrice = Number(c.buy_price ?? 0);
    const profit = Number(c.profit ?? 0);
    const isSold = c.is_sold === 1 || c.is_expired === 1 || c.status === 'won' || c.status === 'lost' || c.status === 'sold';

    let status: BrokerOptionPositionRecord['status'] = 'OPEN';
    if (isSold) {
      if (c.status === 'won' || profit > 0) status = 'WIN';
      else if (c.status === 'lost' || profit < 0) status = 'LOSS';
      else status = 'EQUAL';
    }

    const durationMin =
      c.date_start && c.date_expiry ? Math.max(1, Math.round((c.date_expiry - c.date_start) / 60)) : null;

    return {
      positionId: idStr,
      orderId: idStr,
      linkedIds: [idStr],
      asset: c.underlying,
      modality: 'binary',
      direction: parseDirectionFromContractType(c.contract_type),
      amount: buyPrice || null,
      durationMinutes: durationMin,
      status,
      profit: isSold ? profit : null,
      payoutAmount: isSold ? buyPrice + profit : Number(c.payout ?? 0) || null,
      resultPending: !isSold,
      openPrice: c.entry_spot !== undefined ? Number(c.entry_spot) : null,
      closePrice: c.exit_spot !== undefined ? Number(c.exit_spot) : null,
      openedAtMs: c.date_start ? c.date_start * 1000 : null,
      closedAtMs: c.sell_time ? c.sell_time * 1000 : c.date_expiry && isSold ? c.date_expiry * 1000 : null,
      expirationAtMs: c.date_expiry ? c.date_expiry * 1000 : null,
      rawBrokerResponse: rawMsg ? serializeRawBrokerResponse(rawMsg) : undefined,
    };
  }

  async queryOpenOptionPositions(): Promise<BrokerOptionPositionRecord[]> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return [];
    try {
      const resp = await this.sendRequest({ portfolio: 1 }, 10_000);
      const contracts = resp.portfolio?.contracts;
      if (!Array.isArray(contracts)) return [];
      return contracts.map((c) => {
        const idStr = String(c.contract_id);
        return {
          positionId: idStr,
          orderId: idStr,
          linkedIds: [idStr],
          asset: c.symbol,
          modality: 'binary' as const,
          direction: parseDirectionFromContractType(c.contract_type),
          amount: c.buy_price ?? null,
          durationMinutes:
            c.date_start && c.expiry_time ? Math.max(1, Math.round((c.expiry_time - c.date_start) / 60)) : null,
          status: 'OPEN' as const,
          profit: null,
          payoutAmount: c.payout ?? null,
          resultPending: true,
          openedAtMs: c.date_start ? c.date_start * 1000 : null,
          expirationAtMs: c.expiry_time ? c.expiry_time * 1000 : null,
        };
      });
    } catch {
      return [];
    }
  }

  async queryClosedOptionPositions(limit = 50): Promise<BrokerOptionPositionRecord[]> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return [];
    try {
      const resp = await this.sendRequest(
        {
          profit_table: 1,
          description: 1,
          limit: Math.max(1, Math.min(200, limit)),
          sort: 'DESC',
        },
        12_000,
      );
      const txns = resp.profit_table?.transactions;
      if (!Array.isArray(txns)) return [];

      return txns.map((t) => {
        const idStr = String(t.contract_id);
        const buyPrice = Number(t.buy_price ?? 0);
        const sellPrice = Number(t.sell_price ?? 0);
        const profit = Math.round((sellPrice - buyPrice) * 100) / 100;
        const status: BrokerOptionPositionRecord['status'] =
          profit > 0 ? 'WIN' : profit < 0 ? 'LOSS' : 'EQUAL';

        return {
          positionId: idStr,
          orderId: idStr,
          linkedIds: [idStr],
          asset: extractSymbolFromShortcode(t.shortcode),
          modality: 'binary' as const,
          direction: parseDirectionFromContractType(t.shortcode),
          amount: buyPrice || null,
          durationMinutes:
            t.purchase_time && t.sell_time ? Math.max(1, Math.round((t.sell_time - t.purchase_time) / 60)) : null,
          status,
          profit,
          payoutAmount: sellPrice,
          resultPending: false,
          openedAtMs: t.purchase_time ? t.purchase_time * 1000 : null,
          closedAtMs: t.sell_time ? t.sell_time * 1000 : null,
        };
      });
    } catch {
      return [];
    }
  }

  private handleRawMessage(raw: string): void {
    let msg: DerivMessage;
    try {
      msg = JSON.parse(raw) as DerivMessage;
    } catch {
      return;
    }

    // Resolve correlated pending request if present
    if (typeof msg.req_id === 'number') {
      const pending = this.pending.get(msg.req_id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(msg.req_id);
        pending.resolve(msg);
      }
    }

    // Handle streaming balance updates
    if (msg.msg_type === 'balance' && msg.balance && typeof msg.balance.balance === 'number') {
      this.applyBalanceUpdate(
        msg.balance.balance,
        msg.balance.currency || this.activeCurrency,
        msg.balance.loginid || this.loginId,
      );
      return;
    }

    // Handle streaming OHLC candle updates
    if (msg.msg_type === 'ohlc' && msg.ohlc) {
      const o = msg.ohlc;
      const fromSec = Number(o.open_time);
      const size = Number(o.granularity || 60);
      const candle: Candle = {
        id: fromSec,
        from: fromSec,
        to: fromSec + size,
        open: Number(o.open),
        close: Number(o.close),
        min: Number(o.low),
        max: Number(o.high),
        volume: 0,
      };
      if (
        Number.isFinite(candle.from) &&
        Number.isFinite(candle.open) &&
        Number.isFinite(candle.close) &&
        Number.isFinite(candle.min) &&
        Number.isFinite(candle.max)
      ) {
        this.emit('candleTick', { asset: o.symbol, size, candle });
      }
      return;
    }

    // Handle streaming contract status / settlement updates
    if (msg.msg_type === 'proposal_open_contract' && msg.proposal_open_contract) {
      const c = msg.proposal_open_contract;
      const record = this.mapContractToPositionRecord(c, msg);
      this.emit('optionPositionUpdated', record);

      const idStr = String(c.contract_id);
      if (record.status !== 'OPEN' && record.status !== 'REJECTED' && !this.settledOrders.has(idStr)) {
        this.settledOrders.add(idStr);
        this.subscribedContracts.delete(c.contract_id);
        const settlement: OrderSettlement = {
          orderId: idStr,
          positionId: idStr,
          linkedIds: [idStr],
          asset: c.underlying,
          direction: record.direction,
          amount: record.amount,
          status: record.status,
          profit: Number(record.profit ?? 0),
          payoutAmount: record.payoutAmount ?? null,
          openPrice: record.openPrice ?? null,
          closePrice: record.closePrice ?? null,
          closedAtMs: record.closedAtMs ?? Date.now(),
          rawBrokerResponse: record.rawBrokerResponse,
        };
        this.emit('orderSettled', settlement);
      }
    }
  }
}
