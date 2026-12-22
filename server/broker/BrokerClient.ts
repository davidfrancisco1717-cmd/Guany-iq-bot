import type { EventEmitter } from 'node:events';
import type {
  AccountMode,
  AssetAvailabilityStatus,
  AssetMarketInfo,
  BrokerBalance,
  BrokerCapabilities,
  BrokerId,
  Candle,
  ConnectionStatus,
  ForexDirection,
  ForexPositionStatus,
  MarketModality,
  RejectionCategory,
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
  ambiguous?: boolean;
  orderId?: string;
  brokerPositionId?: string;
  rejectionReason?: string;
  rejectionCategory?: RejectionCategory;
  rawBrokerResponse?: string;
  expirationTimestamp?: number;
  openedAtSec?: number;
  activeIdUsed?: number | null;
  modality?: MarketModality;
}

export interface OrderSettlement {
  orderId: string;
  positionId?: string;
  linkedIds?: string[];
  asset?: string;
  direction?: TradeDirection | null;
  amount?: number | null;
  status: 'WIN' | 'LOSS' | 'EQUAL';
  profit: number;
  payoutAmount?: number | null;
  openPrice?: number | null;
  closePrice: number | null;
  closedAtMs?: number | null;
  rawBrokerResponse?: string;
}

export interface BrokerOptionPositionRecord {
  positionId: string;
  orderId?: string | null;
  linkedIds: string[];
  asset?: string;
  modality?: MarketModality | 'unknown';
  direction?: TradeDirection | null;
  amount?: number | null;
  durationMinutes?: number | null;
  status: 'OPEN' | 'WIN' | 'LOSS' | 'EQUAL' | 'REJECTED';
  profit?: number | null;
  payoutAmount?: number | null;
  resultPending?: boolean;
  openPrice?: number | null;
  closePrice?: number | null;
  openedAtMs?: number | null;
  closedAtMs?: number | null;
  expirationAtMs?: number | null;
  rawBrokerResponse?: string;
}

export interface AssetAvailabilityCheck {
  asset: string;
  available: boolean;
  status: AssetAvailabilityStatus;
  reason: string;
  rejectionCategory?: RejectionCategory;
  optionType: 'turbo' | 'binary' | 'digital' | 'closed' | 'unknown';
  payoutPercent: number | null;
  checkedAt: number;
  activeId?: number | null;
  minAmount?: number | null;
  maxAmount?: number | null;
  deadtimeSeconds?: number | null;
  supportedExpirations?: number[];
  assetInfo?: AssetMarketInfo;
}

export interface CfdAvailabilityCheck {
  asset: string;
  available: boolean;
  status: AssetAvailabilityStatus;
  reason: string;
  rejectionCategory?: RejectionCategory;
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
  rejectionCategory?: RejectionCategory;
  rawBrokerResponse?: string;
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
  getCapabilities?(): BrokerCapabilities;
  getServerTimestampSec(): number;
  getServerTimestampMs?(): number;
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
    options?: {
      forceRefresh?: boolean;
      allowDigitalFallback?: boolean;
      amount?: number;
    },
  ): Promise<AssetAvailabilityCheck>;
  markAssetUnavailable(
    asset: string,
    reason: string,
    durationMinutes?: number,
    category?: RejectionCategory,
  ): void;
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
  queryOptionById?(orderId: string): Promise<BrokerOptionPositionRecord | null>;
  queryOpenOptionPositions(): Promise<BrokerOptionPositionRecord[]>;
  queryClosedOptionPositions(limit?: number): Promise<BrokerOptionPositionRecord[]>;
}
