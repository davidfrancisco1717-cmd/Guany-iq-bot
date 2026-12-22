import { IQOptionClient } from '../iqoption/IQOptionClient.ts';
import type { BrokerId } from '../../shared/types.ts';
import type { BrokerLoginResult } from '../broker/BrokerClient.ts';

export class BullexClient extends IQOptionClient {
  readonly brokerId: BrokerId = 'BULLEX';
  readonly brokerLabel = 'Bullex';

  constructor() {
    super({
      wsUrl: 'wss://ws.trade.bull-ex.com/echo/websocket',
      wsOrigin: 'https://trade.bull-ex.com',
      clientPlatformId: 82,
    });
  }

  static async authenticateWithCredentials(email: string, password: string): Promise<BrokerLoginResult> {
    try {
      const response = await fetch('https://auth.trade.bull-ex.com/api/v2/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Origin: 'https://trade.bull-ex.com',
          Referer: 'https://trade.bull-ex.com/',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
        body: JSON.stringify({
          identifier: email.trim(),
          password,
        }),
      });

      const rawText = await response.text();
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        return {
          status: 'FAILED',
          errorCode: `HTTP_${response.status}`,
          errorMessage: `Resposta inesperada da Bullex (HTTP ${response.status}).`,
        };
      }

      if (response.ok) {
        const ssid = typeof json.ssid === 'string' ? json.ssid : null;
        if (ssid) {
          return { status: 'SUCCESS', ssid };
        }
      }

      const message = typeof json.message === 'string' ? json.message : '';
      return {
        status: 'FAILED',
        errorCode: typeof json.code === 'string' ? json.code : `HTTP_${response.status}`,
        errorMessage: message || 'Email ou palavra-passe incorretos na Bullex.',
      };
    } catch (err) {
      return {
        status: 'FAILED',
        errorCode: 'NETWORK_ERROR',
        errorMessage: `Erro de ligação à Bullex: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
