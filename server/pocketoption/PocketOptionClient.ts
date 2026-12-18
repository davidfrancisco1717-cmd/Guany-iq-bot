import type { BrokerId } from '../../shared/types.ts';
import type { BrokerLoginResult } from '../broker/BrokerClient.ts';
import { QuotexClient } from '../quotex/QuotexClient.ts';

export class PocketOptionClient extends QuotexClient {
  readonly brokerId: BrokerId = 'POCKET_OPTION';
  readonly brokerLabel: string = 'Pocket Option';

  constructor() {
    super();
  }

  static async authenticateWithCredentials(email: string, password: string): Promise<BrokerLoginResult> {
    try {
      const response = await fetch('https://pocketoption.com/api/v2/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Origin: 'https://pocketoption.com',
          Referer: 'https://pocketoption.com/en/login',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
        body: JSON.stringify({
          email: email.trim(),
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
          errorMessage: `Resposta inesperada da Pocket Option (HTTP ${response.status}). Utilize a ligação por Token de Sessão (SSID) caso o WAF bloqueie o login direto.`,
        };
      }

      if (response.ok) {
        const ssid = typeof json.ssid === 'string' ? json.ssid : (typeof json.token === 'string' ? json.token : null);
        if (ssid) {
          return { status: 'SUCCESS', ssid };
        }
      }

      const message = typeof json.message === 'string' ? json.message : '';
      if (message.toLowerCase().includes('cloudflare') || message.toLowerCase().includes('captcha')) {
        return {
          status: 'FAILED',
          errorCode: 'WAF_CHALLENGE',
          errorMessage: 'A Pocket Option exigiu proteção Cloudflare/Captcha. Utilize a opção "Token de Sessão (SSID)" obtido nas Ferramentas do Programador em pocketoption.com.',
        };
      }

      return {
        status: 'FAILED',
        errorCode: typeof json.code === 'string' ? json.code : `HTTP_${response.status}`,
        errorMessage: message || 'Email ou palavra-passe incorretos na Pocket Option. Verifique as credenciais ou utilize o Token SSID.',
      };
    } catch (err) {
      return {
        status: 'FAILED',
        errorCode: 'NETWORK_ERROR',
        errorMessage: `Erro de ligação à Pocket Option: ${err instanceof Error ? err.message : String(err)}. Utilize a ligação por Token SSID.`,
      };
    }
  }

  static async verifyTwoFactor(twoFactorToken: string, code: string): Promise<BrokerLoginResult> {
    try {
      const response = await fetch('https://pocketoption.com/api/v2/2fa/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Origin: 'https://pocketoption.com',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
        body: JSON.stringify({
          token: twoFactorToken.trim(),
          code: code.trim(),
        }),
      });

      const json = (await response.json()) as Record<string, unknown>;
      if (response.ok && typeof json.ssid === 'string') {
        return { status: 'SUCCESS', ssid: json.ssid };
      }

      return {
        status: 'FAILED',
        errorCode: 'INVALID_2FA',
        errorMessage: typeof json.message === 'string' ? json.message : 'Código 2FA inválido na Pocket Option.',
      };
    } catch (err) {
      return {
        status: 'FAILED',
        errorCode: 'NETWORK_ERROR',
        errorMessage: `Erro na verificação 2FA da Pocket Option: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
