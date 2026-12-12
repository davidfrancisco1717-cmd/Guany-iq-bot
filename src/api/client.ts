import type {
  AccountMode,
  BacktestReport,
  BotConfig,
  BrokerId,
  KnowledgeConceptEntry,
  PatternPerformanceStat,
  SessionSnapshot,
  StrategyId,
  SyncStatus,
  TradeRecord,
  TradingEngineMode,
} from '../../shared/types.ts';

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
      if (token && persist) {
        window.localStorage.setItem(SESSION_STORAGE_KEY, token);
      } else {
        window.localStorage.removeItem(SESSION_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors in restricted contexts
    }
  }

  restoreStoredToken(): string | null {
    if (typeof window === 'undefined') return null;
    try {
      const saved = window.localStorage.getItem(SESSION_STORAGE_KEY);
      if (saved && saved.trim()) {
        this.token = saved.trim();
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
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
  }

  getToken(): string | null {
    return this.token;
  }

  async checkHealth(): Promise<HealthStatus> {
    const res = await fetch('/api/health', { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Servidor indisponível (HTTP ${res.status})`);
    }
    return (await res.json()) as HealthStatus;
  }

  private async request<T>(url: string, options: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string> | undefined),
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    const res = await fetch(url, { ...options, headers });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : `Erro HTTP ${res.status}`);
    }
    return data as T;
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

  async controlBot(
    action: 'start' | 'pause' | 'stop' | 'emergency_stop',
    engine?: TradingEngineMode,
  ): Promise<SessionSnapshot> {
    return this.request<SessionSnapshot>('/api/bot/control', {
      method: 'POST',
      body: JSON.stringify({ action, engine }),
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

  async analyzeAsset(asset: string, engine?: TradingEngineMode): Promise<SessionSnapshot> {
    return this.request<SessionSnapshot>('/api/market/analyze', {
      method: 'POST',
      body: JSON.stringify({ asset, engine }),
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

  connectWebSocket(
    onSnapshot: (snapshot: SessionSnapshot) => void,
    onCandleUpdate: (payload: unknown) => void,
    onDisconnect: () => void,
    onConnect?: () => void,
  ): () => void {
    if (!this.token) return () => {};
    let closed = false;
    let ws: WebSocket | null = null;
    let retryTimer: number | null = null;

    const connect = () => {
      if (closed || !this.token) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws?token=${encodeURIComponent(this.token)}`;
      ws = new WebSocket(url);

      ws.onopen = () => {
        if (!closed && onConnect) {
          onConnect();
        }
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data)) as { type: string; data: unknown };
          if (msg.type === 'snapshot') {
            onSnapshot(msg.data as SessionSnapshot);
          } else if (msg.type === 'candleUpdate') {
            onCandleUpdate(msg.data);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        if (!closed) {
          onDisconnect();
          retryTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    connect();

    return () => {
      closed = true;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      if (ws) {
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
