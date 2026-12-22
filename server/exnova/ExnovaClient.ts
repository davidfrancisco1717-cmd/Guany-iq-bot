import { IQOptionClient } from '../iqoption/IQOptionClient.ts';
import type { BrokerId } from '../../shared/types.ts';
import type { BrokerLoginResult } from '../broker/BrokerClient.ts';

export class ExnovaClient extends IQOptionClient {
  readonly brokerId: BrokerId = 'EXNOVA';
  readonly brokerLabel = 'Exnova';

  constructor() {
    super({
      wsUrl: 'wss://ws.exnova.com/echo/websocket',
      wsOrigin: 'https://exnova.com',
    });
  }

  static async authenticateWithCredentials(email: string, password: string): Promise<BrokerLoginResult> {
    try {
      const response = await fetch('https://auth.exnova.com/api/v2/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Origin: 'https://exnova.com',
          Referer: 'https://exnova.com/',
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
          errorMessage: `Resposta inesperada da Exnova (HTTP ${response.status}).`,
        };
      }

      if (response.ok) {
        const ssid = typeof json.ssid === 'string' ? json.ssid : null;
        if (ssid) {
          return { status: 'SUCCESS', ssid };
        }
      }

      const code = typeof json.code === 'string' ? json.code : '';
      const message = typeof json.message === 'string' ? json.message : '';

      if (code === 'verify' || typeof json.token === 'string') {
        return {
          status: '2FA_REQUIRED',
          twoFactorToken: String(json.token || ''),
          twoFactorMethod: typeof json.method === 'string' ? json.method : '2FA',
          errorMessage: message || 'Verificação em dois fatores exigida pela Exnova.',
        };
      }

      return {
        status: 'FAILED',
        errorCode: code || `HTTP_${response.status}`,
        errorMessage: message || 'Email ou palavra-passe incorretos na Exnova.',
      };
    } catch (err) {
      return {
        status: 'FAILED',
        errorCode: 'NETWORK_ERROR',
        errorMessage: `Erro de ligação à Exnova: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
