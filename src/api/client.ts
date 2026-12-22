import type {
  AccountMode,
  AiDashboardSnapshot,
  AiModelVersionRecord,
  AiPatternStatus,
  BacktestReport,
  BotConfig,
  BrokerId,
  CatalogCategory,
  CatalogEntry,
  CatalogStrategySummary,
  KnowledgeConceptEntry,
  MarketCategory,
  MarketType,
  PatternPerformanceStat,
  SessionSnapshot,
  StrategyId,
  SyncStatus,
  TradeRecord,
} from '../../shared/types.ts';

export class ApiControlError extends Error {
  readonly snapshot?: SessionSnapshot;

  constructor(message: string, snapshot?: SessionSnapshot) {
    super(message);
    this.name = 'ApiControlError';
    this.snapshot = snapshot;
  }
}

export interface LoginResponse {
  status: 'SUCCESS' | '2FA_REQUIRED' | 'FAILED';
  token?: string;
  snapshot?: SessionSnapshot;
  twoFactorToken?: string;
  twoFactorMethod?: string;
  message?: string;
  error?: string;
  errorCode?: string;
}

export interface HealthStatus {
  ok: boolean;
  service: string;
  version: string;
  timestamp: number;
}

const SESSION_STORAGE_KEY = 'guany_iq_session_token';

class ApiClient {
  private token: string | null = null;

  setToken(token: string | null, persist = false): void {
    this.token = token;
    if (typeof window === 'undefined') return;
    try {
      if (token) {
        // Always keep in sessionStorage so page refreshes preserve live session & market state
        window.sessionStorage.setItem(SESSION_STORAGE_KEY, token);
        if (persist) {
          window.localStorage.setItem(SESSION_STORAGE_KEY, token);
        } else {
          window.localStorage.removeItem(SESSION_STORAGE_KEY);
        }
      } else {
        window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
        window.localStorage.removeItem(SESSION_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors in restricted contexts
    }
  }

  restoreStoredToken(): string | null {
    if (typeof window === 'undefined') return null;
    try {
      const sessionSaved = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
      if (sessionSaved && sessionSaved.trim()) {
        this.token = sessionSaved.trim();
        return this.token;
      }
      const saved = window.localStorage.getItem(SESSION_STORAGE_KEY);
      if (saved && saved.trim()) {
        this.token = saved.trim();
        window.sessionStorage.setItem(SESSION_STORAGE_KEY, this.token);
        return this.token;
      }
    } catch {
      // ignore storage errors
    }
    return null;
  }

  clearStoredToken(): void {
    this.token = null;
    if (typeof window === 'undefined') return;
    try {
      window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
  }

  getToken(): string | null {
    return this.token;
  }

  private inFlightRequests = new Map<string, Promise<unknown>>();

  async checkHealth(): Promise<HealthStatus> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    try {
      const res = await fetch('/api/health', { cache: 'no-store', signal: controller.signal });
      if (!res.ok) {
        throw new Error(`Servidor indisponível (HTTP ${res.status})`);
      }
      return (await res.json()) as HealthStatus;
    } finally {
      clearTimeout(timer);
    }
  }

  private async request<T>(
    url: string,
    options: RequestInit = {},
    meta: { timeoutMs?: number; dedupKey?: string } = {},
  ): Promise<T> {
    const dedupKey = meta.dedupKey || '';
    if (dedupKey && this.inFlightRequests.has(dedupKey)) {
      return this.inFlightRequests.get(dedupKey) as Promise<T>;
    }

    const timeoutMs = meta.timeoutMs ?? 12_000;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string> | undefined),
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    const exec = async (): Promise<T> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          ...options,
          headers,
          signal: options.signal ?? controller.signal,
        });
        const rawText = await res.text();
        let data: Record<string, unknown> = {};
        if (rawText) {
          try {
            data = JSON.parse(rawText) as Record<string, unknown>;
          } catch {
            throw new ApiControlError(
              res.ok
                ? 'Resposta inválida do servidor (JSON malformado).'
                : `Erro HTTP ${res.status}`,
            );
          }
        }
        if (!res.ok) {
          const msg = typeof data.error === 'string' ? data.error : `Erro HTTP ${res.status}`;
          const snapshot =
            data.snapshot && typeof data.snapshot === 'object'
              ? (data.snapshot as SessionSnapshot)
              : undefined;
          throw new ApiControlError(msg, snapshot);
        }
        return data as T;
      } catch (err) {
        if (err instanceof ApiControlError) throw err;
        if (err instanceof Error && err.name === 'AbortError') {
          throw new ApiControlError(`Tempo limite excedido (${Math.round(timeoutMs / 1000)}s).`);
        }
        throw new ApiControlError(
          err instanceof Error ? err.message : 'Erro de rede ao comunicar com o servidor.',
        );
      } finally {
        clearTimeout(timer);
      }
    };

    const promise = exec();
    if (dedupKey) {
      this.inFlightRequests.set(dedupKey, promise);
      promise.finally(() => {
        if (this.inFlightRequests.get(dedupKey) === promise) {
          this.inFlightRequests.delete(dedupKey);
        }
      });
    }
    return promise;
  }

  async loginWithCredentials(
    email: string,
    password: string,
    broker: BrokerId = 'IQ_OPTION',
    rememberSession = false,
  ): Promise<LoginResponse> {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ broker, email, password }),
    });
    const data = (await res.json().catch(() => ({}))) as LoginResponse;
    if (!res.ok && data.status !== '2FA_REQUIRED') {
      throw new Error(data.error || `Falha na autenticação (HTTP ${res.status})`);
    }
    if (data.token) {
      this.setToken(data.token, rememberSession);
    }
    return data;
  }

  async loginWithSsid(
    ssid: string,
    broker: BrokerId = 'IQ_OPTION',
    rememberSession = false,
  ): Promise<LoginResponse> {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ broker, ssid }),
    });
    const data = (await res.json().catch(() => ({}))) as LoginResponse;
    if (!res.ok) {
      throw new Error(data.error || `Falha ao validar SSID (HTTP ${res.status})`);
    }
    if (data.token) {
      this.setToken(data.token, rememberSession);
    }
    return data;
  }

  async verifyTwoFactor(
    twoFactorToken: string,
    code: string,
    email?: string,
    broker: BrokerId = 'IQ_OPTION',
    rememberSession = false,
  ): Promise<LoginResponse> {
    const res = await fetch('/api/auth/verify-2fa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ broker, twoFactorToken, code, email }),
    });
    const data = (await res.json().catch(() => ({}))) as LoginResponse;
    if (!res.ok) {
      throw new Error(data.error || 'Código 2FA inválido ou expirado.');
    }
    if (data.token) {
      this.setToken(data.token, rememberSession);
    }
    return data;
  }

  async logout(): Promise<void> {
    try {
      if (this.token) {
        await this.request('/api/auth/logout', { method: 'POST' });
      }
    } finally {
      this.clearStoredToken();
    }
  }

  async getState(): Promise<SessionSnapshot> {
    return this.request<SessionSnapshot>('/api/state');
  }

  async getTradesHistory(params?: {
    limit?: number;
    offset?: number;
    status?: 'ALL' | 'OPEN' | 'WIN' | 'LOSS' | 'EQUAL' | 'REJECTED' | 'UNKNOWN';
    accountMode?: AccountMode;
    strategyId?: string;
    search?: string;
  }): Promise<{ trades: TradeRecord[]; total: number; limit: number; offset: number }> {
    const qs = new URLSearchParams();
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    if (params?.offset !== undefined) qs.set('offset', String(params.offset));
    if (params?.status) qs.set('status', params.status);
    if (params?.accountMode) qs.set('accountMode', params.accountMode);
    if (params?.strategyId) qs.set('strategyId', params.strategyId);
    if (params?.search) qs.set('search', params.search);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request<{ trades: TradeRecord[]; total: number; limit: number; offset: number }>(
      `/api/trades${suffix}`,
    );
  }

  async getSupportResistanceZones(params?: {
    asset?: string;
    timeframeSeconds?: number;
  }): Promise<{
    zonesCount: number;
    totalSamples: number;
    wins: number;
    losses: number;
    draws: number;
    winRatePercent: number | null;
    thirdTouchStats: {
      totalTrades: number;
      wins: number;
      losses: number;
      draws: number;
      winRatePercent: number | null;
    };
    fourthTouchStats: {
      totalObservations: number;
      breakoutsConfirmed: number;
      heldCount: number;
      breakoutRatePercent: number | null;
    };
  }> {
    const qs = new URLSearchParams();
    if (params?.asset) qs.set('asset', params.asset);
    if (params?.timeframeSeconds) qs.set('timeframeSeconds', String(params.timeframeSeconds));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request(`/api/support-resistance/zones${suffix}`);
  }

  async switchAccount(
    mode: AccountMode,
    confirmPhrase?: string,
    balanceId?: number,
  ): Promise<SessionSnapshot> {
    return this.request<SessionSnapshot>('/api/account/switch', {
      method: 'POST',
      body: JSON.stringify({
        mode,
        confirmPhrase,
        ...(balanceId !== undefined ? { balanceId } : {}),
      }),
    });
  }

  async validateDemo(): Promise<SessionSnapshot> {
    return this.request<SessionSnapshot>('/api/account/validate-demo', {
      method: 'POST',
    });
  }

  async resetDemoBalance(): Promise<SessionSnapshot> {
    return this.request<SessionSnapshot>('/api/account/reset-demo', {
      method: 'POST',
    });
  }

  async updateConfig(config: Partial<BotConfig>): Promise<SessionSnapshot> {
    return this.request<SessionSnapshot>('/api/bot/config', {
      method: 'PUT',
      body: JSON.stringify(config),
    });
  }

  async selectMarket(market: MarketType): Promise<SessionSnapshot> {
    return this.request<SessionSnapshot>('/api/market/select', {
      method: 'POST',
      body: JSON.stringify({ market }),
    });
  }

  async controlBot(
    action: 'start' | 'pause' | 'stop' | 'emergency_stop',
    market?: MarketType,
  ): Promise<SessionSnapshot> {
    return this.request<SessionSnapshot>('/api/bot/control', {
      method: 'POST',
      body: JSON.stringify({ action, ...(market ? { market } : {}) }),
    });
  }

  async confirmOpportunity(opportunityId: string): Promise<SessionSnapshot> {
    return this.request<SessionSnapshot>('/api/bot/opportunity/confirm', {
      method: 'POST',
      body: JSON.stringify({ opportunityId }),
    });
  }

  async rejectOpportunity(opportunityId: string): Promise<SessionSnapshot> {
    return this.request<SessionSnapshot>('/api/bot/opportunity/reject', {
      method: 'POST',
      body: JSON.stringify({ opportunityId }),
    });
  }

  async closeForexPosition(positionId: string): Promise<SessionSnapshot> {
    return this.request<SessionSnapshot>('/api/forex/close', {
      method: 'POST',
      body: JSON.stringify({ positionId }),
    });
  }

  async analyzeAsset(asset: string, market?: MarketType): Promise<SessionSnapshot> {
    return this.request<SessionSnapshot>('/api/market/analyze', {
      method: 'POST',
      body: JSON.stringify({ asset, ...(market ? { market } : {}) }),
    });
  }

  async getKnowledgeBase(): Promise<KnowledgeConceptEntry[]> {
    const res = await this.request<{ concepts: KnowledgeConceptEntry[] }>('/api/logic/knowledge-base');
    return res.concepts;
  }

  async getPatternStats(): Promise<PatternPerformanceStat[]> {
    const res = await this.request<{ stats: PatternPerformanceStat[] }>('/api/logic/stats');
    return res.stats;
  }

  async getCatalog(filters?: {
    strategyId?: string;
    asset?: string;
    marketCategory?: MarketCategory;
    timeframeSeconds?: number;
    category?: CatalogCategory;
    limit?: number;
  }): Promise<{ entries: CatalogEntry[]; summary: CatalogStrategySummary[] }> {
    const params = new URLSearchParams();
    if (filters?.strategyId) params.set('strategyId', filters.strategyId);
    if (filters?.asset) params.set('asset', filters.asset);
    if (filters?.marketCategory) params.set('marketCategory', filters.marketCategory);
    if (filters?.timeframeSeconds !== undefined) params.set('timeframeSeconds', String(filters.timeframeSeconds));
    if (filters?.category) params.set('category', filters.category);
    if (filters?.limit !== undefined) params.set('limit', String(filters.limit));
    const qs = params.toString();
    return this.request<{ entries: CatalogEntry[]; summary: CatalogStrategySummary[] }>(
      `/api/catalog${qs ? `?${qs}` : ''}`,
    );
  }

  async runBacktest(params?: {
    asset?: string;
    timeframeSeconds?: number;
    durationMinutes?: number;
    strategyFilter?: StrategyId;
  }): Promise<{ report: BacktestReport; snapshot: SessionSnapshot }> {
    return this.request<{ report: BacktestReport; snapshot: SessionSnapshot }>('/api/backtest/run', {
      method: 'POST',
      body: JSON.stringify(params ?? {}),
    });
  }

  async syncReconciliation(): Promise<{ syncStatus: SyncStatus; snapshot: SessionSnapshot }> {
    return this.request<{ syncStatus: SyncStatus; snapshot: SessionSnapshot }>(
      '/api/reconciliation/sync',
      { method: 'POST' },
    );
  }

  async lookupBrokerOrder(orderId: string): Promise<{
    result: {
      found: boolean;
      reconciled: boolean;
      trade: TradeRecord | null;
      message: string;
    };
    snapshot: SessionSnapshot;
  }> {
    return this.request('/api/reconciliation/lookup', {
      method: 'POST',
      body: JSON.stringify({ orderId }),
    });
  }

  async dismissSyncAlert(alertId: string): Promise<SessionSnapshot> {
    const res = await this.request<{ snapshot: SessionSnapshot }>(
      '/api/reconciliation/dismiss-alert',
      {
        method: 'POST',
        body: JSON.stringify({ alertId }),
      },
    );
    return res.snapshot;
  }

  async getAiDashboard(environment?: 'ALL' | 'REAL' | 'DEMO' | 'BACKTEST' | 'SIMULATION'): Promise<AiDashboardSnapshot> {
    const query = environment && environment !== 'ALL' ? `?environment=${encodeURIComponent(environment)}` : '';
    return this.request<AiDashboardSnapshot>(`/api/ai/dashboard${query}`);
  }

  async trainAiHistory(params?: {
    asset?: string;
    timeframeSeconds?: number;
    durationMinutes?: number;
    candleCount?: number;
  }): Promise<{
    result: {
      processedObservations: number;
      trainSamples: number;
      valSamples: number;
      trainWinRate: number;
      valWinRate: number;
      discoveredScenarios: number;
      modelVersion: AiModelVersionRecord;
    };
    dashboard: AiDashboardSnapshot;
  }> {
    return this.request('/api/ai/train-history', {
      method: 'POST',
      body: JSON.stringify(params ?? {}),
    });
  }

  async rollbackAiModel(version: number): Promise<{
    model: AiModelVersionRecord;
    dashboard: AiDashboardSnapshot;
  }> {
    return this.request('/api/ai/models/rollback', {
      method: 'POST',
      body: JSON.stringify({ version }),
    });
  }

  async setAiScenarioStatus(
    scenarioId: string,
    status: AiPatternStatus,
  ): Promise<{ ok: boolean; dashboard: AiDashboardSnapshot }> {
    return this.request(`/api/ai/scenarios/${encodeURIComponent(scenarioId)}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    });
  }

  async createAiBackup(): Promise<{
    backup: {
      id: string;
      filePath: string;
      sizeBytes: number;
      status: 'OK' | 'ERROR';
      errorMessage: string | null;
      createdAt: number;
    };
    dashboard: AiDashboardSnapshot;
  }> {
    return this.request('/api/ai/backup', {
      method: 'POST',
    });
  }

  connectWebSocket(
    onSnapshot: (snapshot: SessionSnapshot) => void,
    onCandleUpdate: (payload: unknown) => void,
    onDisconnect: () => void,
    onConnect?: () => void,
    onStatePatch?: (patch: Partial<SessionSnapshot>) => void,
  ): () => void {
    if (!this.token) return () => {};
    let closed = false;
    let ws: WebSocket | null = null;
    let retryTimer: number | null = null;
    let heartbeatTimer: number | null = null;
    let lastMessageAt = Date.now();
    let retryDelayMs = 1_500;
    let lastStateVersion = -1;
    let lastSyncSessionId = '';

    const shouldAccept = (payload: Partial<SessionSnapshot> | null | undefined): boolean => {
      if (!payload || typeof payload !== 'object') return false;
      const incomingSession = String(payload.syncSessionId || '');
      const incomingVer = Number(payload.stateVersion);
      if (incomingSession && lastSyncSessionId && incomingSession !== lastSyncSessionId) {
        lastSyncSessionId = incomingSession;
        lastStateVersion = Number.isFinite(incomingVer) ? incomingVer : -1;
        return true;
      }
      if (incomingSession) lastSyncSessionId = incomingSession;
      if (Number.isFinite(incomingVer) && incomingVer > 0) {
        if (lastStateVersion > 0 && incomingVer < lastStateVersion) return false;
        lastStateVersion = incomingVer;
      }
      return true;
    };

    const clearHeartbeat = () => {
      if (heartbeatTimer !== null) {
        window.clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const connect = () => {
      if (closed || !this.token) return;
      clearHeartbeat();
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws?token=${encodeURIComponent(this.token)}`;
      ws = new WebSocket(url);

      ws.onopen = () => {
        lastMessageAt = Date.now();
        retryDelayMs = 1_500;
        if (!closed && onConnect) {
          onConnect();
        }
        clearHeartbeat();
        heartbeatTimer = window.setInterval(() => {
          if (closed || !ws) return;
          if (Date.now() - lastMessageAt > 35_000) {
            try {
              ws.close();
            } catch {
              // ignore
            }
            return;
          }
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: 'ping' }));
            } catch {
              // ignore
            }
          }
        }, 15_000);
      };

      ws.onmessage = (evt) => {
        lastMessageAt = Date.now();
        try {
          const msg = JSON.parse(String(evt.data)) as { type: string; data: unknown };
          if (msg.type === 'snapshot') {
            const snap = msg.data as SessionSnapshot;
            if (shouldAccept(snap)) onSnapshot(snap);
          } else if (msg.type === 'statePatch' && onStatePatch) {
            const patch = msg.data as Partial<SessionSnapshot>;
            if (shouldAccept(patch)) onStatePatch(patch);
          } else if (msg.type === 'candleUpdate') {
            onCandleUpdate(msg.data);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onerror = () => {
        if (!closed && ws && ws.readyState === WebSocket.OPEN) {
          try {
            ws.close();
          } catch {
            // ignore
          }
        }
      };

      ws.onclose = () => {
        clearHeartbeat();
        if (!closed) {
          onDisconnect();
          const delay = retryDelayMs;
          retryDelayMs = Math.min(10_000, Math.round(retryDelayMs * 1.8));
          retryTimer = window.setTimeout(connect, delay);
        }
      };
    };

    connect();

    return () => {
      closed = true;
      clearHeartbeat();
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    };
  }
}

export const apiClient = new ApiClient();
