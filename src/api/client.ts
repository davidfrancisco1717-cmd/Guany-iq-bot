import type {
  AccountMode,
  BotConfig,
  BrokerId,
  KnowledgeConceptEntry,
  PatternPerformanceStat,
  SessionSnapshot,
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

class ApiClient {
  private token: string | null = null;

  setToken(token: string | null): void {
    this.token = token;
  }

  getToken(): string | null {
    return this.token;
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
      this.token = data.token;
    }
    return data;
  }

  async loginWithSsid(ssid: string, broker: BrokerId = 'IQ_OPTION'): Promise<LoginResponse> {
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
      this.token = data.token;
    }
    return data;
  }

  async verifyTwoFactor(
    twoFactorToken: string,
    code: string,
    email?: string,
    broker: BrokerId = 'IQ_OPTION',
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
      this.token = data.token;
    }
    return data;
  }

  async logout(): Promise<void> {
    try {
      if (this.token) {
        await this.request('/api/auth/logout', { method: 'POST' });
      }
    } finally {
      this.token = null;
    }
  }

  async getState(): Promise<SessionSnapshot> {
    return this.request<SessionSnapshot>('/api/state');
  }

  async switchAccount(mode: AccountMode, confirmPhrase?: string): Promise<SessionSnapshot> {
    return this.request<SessionSnapshot>('/api/account/switch', {
      method: 'POST',
      body: JSON.stringify({ mode, confirmPhrase }),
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

  async controlBot(action: 'start' | 'pause' | 'stop' | 'emergency_stop'): Promise<SessionSnapshot> {
    return this.request<SessionSnapshot>('/api/bot/control', {
      method: 'POST',
      body: JSON.stringify({ action }),
    });
  }

  async analyzeAsset(asset: string): Promise<SessionSnapshot> {
    return this.request<SessionSnapshot>('/api/market/analyze', {
      method: 'POST',
      body: JSON.stringify({ asset }),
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

  connectWebSocket(
    onSnapshot: (snapshot: SessionSnapshot) => void,
    onCandleUpdate: (payload: unknown) => void,
    onDisconnect: () => void,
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
          retryTimer = window.setTimeout(connect, 3000);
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
