import type { EventEmitter } from 'node:events';
import type {
  AccountMode,
  AssetMarketInfo,
  BrokerBalance,
  BrokerId,
  Candle,
  ConnectionStatus,
  TradeDirection,
} from '../../shared/types.ts';

export interface BrokerLoginResult {
  status: 'SUCCESS' | '2FA_REQUIRED' | 'FAILED';
  ssid?: string;
  twoFactorToken?: string;
  twoFactorMethod?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface BinaryOrderResult {
  success: boolean;
  orderId?: string;
  rejectionReason?: string;
  expirationTimestamp?: number;
}

export interface OrderSettlement {
  orderId: string;
  status: 'WIN' | 'LOSS' | 'EQUAL';
  profit: number;
  closePrice: number | null;
}

export interface BrokerClient extends EventEmitter {
  readonly brokerId: BrokerId;
  readonly brokerLabel: string;

  getConnectionStatus(): ConnectionStatus;
  getServerTimestampSec(): number;
  getBalancesList(): BrokerBalance[];
  getActiveBalance(): BrokerBalance | null;
  getAccountMode(): AccountMode;
  getUserInfo(): { email: string; name: string };
  getCachedAssets(): AssetMarketInfo[];

  connect(
    credential: string,
    preferredMode?: AccountMode,
  ): Promise<{
    balances: BrokerBalance[];
    email: string;
    name: string;
  }>;
  disconnect(): void;
  switchAccountMode(mode: AccountMode): BrokerBalance;
  refreshBalances(): Promise<BrokerBalance[]>;
  resetPracticeBalance(): Promise<void>;
  refreshInitializationData(): Promise<AssetMarketInfo[]>;
  subscribeCandles(activeName: string, sizeSeconds: number): void;
  getCandles(activeName: string, intervalSeconds: number, count?: number): Promise<Candle[]>;
  buyBinaryOption(params: {
    asset: string;
    amount: number;
    direction: TradeDirection;
    durationMinutes: number;
  }): Promise<BinaryOrderResult>;
  queryBetInfo(orderId: string): Promise<OrderSettlement | null>;
}
