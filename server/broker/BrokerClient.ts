import type { EventEmitter } from 'node:events';
import type {
  AccountMode,
  AssetAvailabilityStatus,
  AssetMarketInfo,
  BrokerBalance,
  BrokerId,
  Candle,
  ConnectionStatus,
  ForexDirection,
  ForexPositionStatus,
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

export interface AssetAvailabilityCheck {
  asset: string;
  available: boolean;
  status: AssetAvailabilityStatus;
  reason: string;
  optionType: 'turbo' | 'binary' | 'digital' | 'closed' | 'unknown';
  payoutPercent: number | null;
  checkedAt: number;
  assetInfo?: AssetMarketInfo;
}

export interface CfdAvailabilityCheck {
  asset: string;
  available: boolean;
  status: AssetAvailabilityStatus;
  reason: string;
  availableLeverages: number[];
  minAmount: number | null;
  checkedAt: number;
}

export interface ForexOrderResult {
  success: boolean;
  orderId?: string;
  positionId?: string;
  entryPrice?: number;
  rejectionReason?: string;
}

export interface BrokerForexPositionUpdate {
  orderId?: string;
  positionId: string;
  asset?: string;
  status: ForexPositionStatus;
  entryPrice?: number | null;
  currentPrice?: number | null;
  closePrice?: number | null;
  unrealizedPnl?: number | null;
  realizedPnl?: number | null;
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
  switchAccountMode(mode: AccountMode, balanceId?: number): BrokerBalance;
  refreshBalances(): Promise<BrokerBalance[]>;
  resetPracticeBalance(): Promise<void>;
  refreshInitializationData(force?: boolean): Promise<AssetMarketInfo[]>;
  verifyAssetAvailability(
    asset: string,
    durationMinutes: number,
    options?: { forceRefresh?: boolean; allowDigitalFallback?: boolean },
  ): Promise<AssetAvailabilityCheck>;
  markAssetUnavailable(asset: string, reason: string, durationMinutes?: number): void;
  verifyCfdAvailability(
    asset: string,
    options?: { forceRefresh?: boolean },
  ): Promise<CfdAvailabilityCheck>;
  subscribeCandles(activeName: string, sizeSeconds: number): void;
  getCandles(activeName: string, intervalSeconds: number, count?: number): Promise<Candle[]>;
  buyBinaryOption(params: {
    asset: string;
    amount: number;
    direction: TradeDirection;
    durationMinutes: number;
    allowDigitalFallback?: boolean;
  }): Promise<BinaryOrderResult>;
  openForexCfdOrder(params: {
    asset: string;
    direction: ForexDirection;
    amount: number;
    leverage: number;
    stopLossPrice: number;
    takeProfitPrice: number;
  }): Promise<ForexOrderResult>;
  closeForexCfdPosition(positionId: string): Promise<{
    success: boolean;
    closePrice?: number | null;
    realizedPnl?: number | null;
    reason?: string;
  }>;
  refreshForexPositions(): Promise<BrokerForexPositionUpdate[]>;
  queryBetInfo(orderId: string): Promise<OrderSettlement | null>;
}
