import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeMarketType } from '../../shared/market.ts';
import type {
  AccountMode,
  AllowedMarketFilter,
  AnalysisHistoryItem,
  AssetAvailabilityStatus,
  AssetPerformanceMetric,
  BacktestReport,
  BlockedOperationRecord,
  BlockedOperationStage,
  BotConfig,
  BrokerId,
  CatalogCategory,
  CatalogEntry,
  CatalogStrategySummary,
  ConcreteStrategyId,
  EmpiricalValidityStats,
  EventLogItem,
  ExecutionStage,
  ForexCfdConfig,
  ForexPositionRecord,
  GaleConfig,
  MarketCategory,
  MarketModality,
  MarketType,
  MhiPerformanceBucket,
  MhiStats,
  OperationalMemoryEntry,
  PatternPerformanceStat,
  PriceActionLearningStat,
  RejectionCategory,
  StrategyPerformanceMetric,
  TradeDirection,
  TradeExecutionState,
  TradeRecord,
} from '../../shared/types.ts';
import { computeEmpiricalValidityStats } from '../engine/TechnicalScoringEngine.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'guany.db');
const db = new DatabaseSync(DB_PATH);

// Derive AES-256-GCM key from env or a persistent local secret outside git? Better: in-memory fallback per process or env,
// keeping credentials out of plaintext disk. If SESSION_SECRET is unset, use process-scoped random 32 bytes.
const RAW_SECRET = process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
  ? process.env.SESSION_SECRET
  : crypto.randomBytes(32).toString('hex');
const ENCRYPTION_KEY = crypto.createHash('sha256').update(RAW_SECRET).digest();

export function encryptSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(payload: string): string | null {
  try {
    const [ivHex, tagHex, dataHex] = payload.split(':');
    if (!ivHex || !tagHex || !dataHex) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', ENCRYPTION_KEY, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    user_email TEXT NOT NULL,
    user_name TEXT NOT NULL,
    encrypted_ssid TEXT NOT NULL,
    account_mode TEXT NOT NULL DEFAULT 'PRACTICE',
    real_confirmed INTEGER NOT NULL DEFAULT 0,
    demo_validated INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS bot_configs (
    user_key TEXT PRIMARY KEY,
    config_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS trades (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    broker_order_id TEXT,
    asset TEXT NOT NULL,
    direction TEXT NOT NULL,
    amount REAL NOT NULL,
    duration_minutes INTEGER NOT NULL,
    account_mode TEXT NOT NULL,
    entry_price REAL NOT NULL,
    close_price REAL,
    status TEXT NOT NULL,
    profit REAL NOT NULL DEFAULT 0,
    payout_percent REAL,
    confidence_score REAL NOT NULL,
    indicators_json TEXT NOT NULL,
    rejection_reason TEXT,
    opened_at INTEGER NOT NULL,
    closed_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_trades_user_opened ON trades(user_key, opened_at DESC);

  CREATE TABLE IF NOT EXISTS event_logs (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    level TEXT NOT NULL,
    category TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_events_user_created ON event_logs(user_key, created_at DESC);

  CREATE TABLE IF NOT EXISTS analysis_history (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    duration_minutes INTEGER NOT NULL,
    direction TEXT NOT NULL,
    confidence_score REAL NOT NULL,
    market_state TEXT NOT NULL,
    explanation_summary TEXT NOT NULL,
    trade_id TEXT,
    outcome TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_analysis_user_created ON analysis_history(user_key, created_at DESC);

  CREATE TABLE IF NOT EXISTS blocked_operations (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    asset TEXT NOT NULL,
    direction TEXT,
    amount REAL NOT NULL,
    duration_minutes INTEGER NOT NULL,
    account_mode TEXT NOT NULL,
    stage TEXT NOT NULL,
    availability_status TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_blocked_ops_user_created ON blocked_operations(user_key, created_at DESC);

  CREATE TABLE IF NOT EXISTS forex_positions (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    broker_order_id TEXT,
    broker_position_id TEXT,
    asset TEXT NOT NULL,
    direction TEXT NOT NULL,
    volume REAL NOT NULL,
    leverage REAL NOT NULL,
    account_mode TEXT NOT NULL,
    entry_price REAL NOT NULL,
    current_price REAL,
    stop_loss REAL NOT NULL,
    take_profit REAL NOT NULL,
    close_price REAL,
    status TEXT NOT NULL,
    unrealized_pnl REAL,
    realized_pnl REAL NOT NULL DEFAULT 0,
    confidence_score REAL NOT NULL,
    confirmations_json TEXT NOT NULL,
    rejection_reason TEXT,
    opened_at INTEGER NOT NULL,
    closed_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_forex_positions_user_opened ON forex_positions(user_key, opened_at DESC);

  CREATE TABLE IF NOT EXISTS operational_memory (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    trade_id TEXT,
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    strategy_id TEXT NOT NULL,
    market_context TEXT NOT NULL,
    entry_conditions_json TEXT NOT NULL,
    confidence_score REAL NOT NULL,
    outcome TEXT NOT NULL,
    profit REAL NOT NULL DEFAULT 0,
    execution_stage TEXT NOT NULL,
    error_message TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_op_memory_user_created ON operational_memory(user_key, created_at DESC);

  CREATE TABLE IF NOT EXISTS mhi_telemetry (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    trade_id TEXT,
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    cycle_start_sec INTEGER NOT NULL,
    sequence_tag TEXT NOT NULL,
    direction TEXT NOT NULL,
    confidence_score REAL NOT NULL,
    executed INTEGER NOT NULL DEFAULT 0,
    outcome TEXT NOT NULL DEFAULT 'NOT_EXECUTED',
    profit REAL NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_mhi_unique_cycle
    ON mhi_telemetry(user_key, asset, timeframe_seconds, cycle_start_sec);
  CREATE INDEX IF NOT EXISTS idx_mhi_user_created ON mhi_telemetry(user_key, created_at DESC);

  CREATE TABLE IF NOT EXISTS backtest_reports (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    duration_minutes INTEGER NOT NULL,
    report_json TEXT NOT NULL,
    generated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_backtest_user_generated
    ON backtest_reports(user_key, generated_at DESC);

  CREATE TABLE IF NOT EXISTS strategy_catalog (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    strategy_id TEXT NOT NULL,
    strategy_name TEXT NOT NULL,
    asset TEXT NOT NULL,
    market_category TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    duration_minutes INTEGER NOT NULL,
    candle_time INTEGER NOT NULL,
    category TEXT NOT NULL,
    pattern_or_event TEXT NOT NULL,
    direction TEXT NOT NULL,
    decision TEXT NOT NULL,
    accepted INTEGER NOT NULL DEFAULT 0,
    confidence_score REAL NOT NULL DEFAULT 0,
    reason TEXT NOT NULL DEFAULT '',
    flow_summary TEXT,
    lot_summary TEXT,
    strength_summary TEXT,
    defense_summary TEXT,
    breakout_summary TEXT,
    reversal_summary TEXT,
    sequence_summary TEXT,
    metadata_json TEXT,
    recorded_at INTEGER NOT NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_catalog_unique
    ON strategy_catalog(user_key, strategy_id, asset, market_category, timeframe_seconds, duration_minutes, candle_time, category);
  CREATE INDEX IF NOT EXISTS idx_catalog_user_recorded
    ON strategy_catalog(user_key, recorded_at DESC);
  CREATE INDEX IF NOT EXISTS idx_catalog_strategy_market
    ON strategy_catalog(user_key, strategy_id, market_category, timeframe_seconds);
`);

// Safe incremental column migrations for existing databases
for (const ddl of [
  "ALTER TABLE analysis_history ADD COLUMN command_model TEXT NOT NULL DEFAULT 'NENHUM'",
  "ALTER TABLE analysis_history ADD COLUMN candle_strength TEXT NOT NULL DEFAULT 'VELA_MODERADA'",
  'ALTER TABLE analysis_history ADD COLUMN payout_percent REAL',
  "ALTER TABLE analysis_history ADD COLUMN patterns_json TEXT NOT NULL DEFAULT '[]'",
  "ALTER TABLE analysis_history ADD COLUMN lots_defenses_summary TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE analysis_history ADD COLUMN confluences_summary TEXT NOT NULL DEFAULT ''",
  'ALTER TABLE analysis_history ADD COLUMN zone_type TEXT',
  'ALTER TABLE analysis_history ADD COLUMN pattern_type TEXT',
  'ALTER TABLE analysis_history ADD COLUMN profit REAL NOT NULL DEFAULT 0',
  "ALTER TABLE sessions ADD COLUMN broker TEXT NOT NULL DEFAULT 'IQ_OPTION'",
  'ALTER TABLE trades ADD COLUMN rejection_category TEXT',
  'ALTER TABLE trades ADD COLUMN raw_broker_response TEXT',
  'ALTER TABLE blocked_operations ADD COLUMN rejection_category TEXT',
  'ALTER TABLE blocked_operations ADD COLUMN raw_broker_response TEXT',
  'ALTER TABLE forex_positions ADD COLUMN rejection_category TEXT',
  'ALTER TABLE forex_positions ADD COLUMN raw_broker_response TEXT',
  'ALTER TABLE operational_memory ADD COLUMN rejection_category TEXT',
  'ALTER TABLE operational_memory ADD COLUMN raw_broker_response TEXT',
  'ALTER TABLE trades ADD COLUMN broker_position_id TEXT',
  'ALTER TABLE trades ADD COLUMN client_order_key TEXT',
  'ALTER TABLE trades ADD COLUMN modality TEXT',
  'ALTER TABLE trades ADD COLUMN execution_state TEXT',
  'ALTER TABLE trades ADD COLUMN balance_before REAL',
  'ALTER TABLE trades ADD COLUMN balance_after REAL',
  'ALTER TABLE trades ADD COLUMN expected_expires_at INTEGER',
  'ALTER TABLE trades ADD COLUMN reconciliation_note TEXT',
  'ALTER TABLE trades ADD COLUMN payout_amount REAL',
  'ALTER TABLE trades ADD COLUMN signal_id TEXT',
  'ALTER TABLE trades ADD COLUMN timeframe_seconds INTEGER',
  'ALTER TABLE trades ADD COLUMN strategy_id TEXT',
  'ALTER TABLE trades ADD COLUMN market_category TEXT',
  'ALTER TABLE trades ADD COLUMN gale_level INTEGER DEFAULT 0',
  'ALTER TABLE trades ADD COLUMN strategy_name TEXT',
  'ALTER TABLE forex_positions ADD COLUMN timeframe_seconds INTEGER',
  'ALTER TABLE forex_positions ADD COLUMN strategy_id TEXT',
  'ALTER TABLE analysis_history ADD COLUMN signal_id TEXT',
  'ALTER TABLE mhi_telemetry ADD COLUMN market_category TEXT',
  'ALTER TABLE mhi_telemetry ADD COLUMN duration_minutes INTEGER DEFAULT 1',
  'ALTER TABLE mhi_telemetry ADD COLUMN quadrant_label TEXT',
  'ALTER TABLE mhi_telemetry ADD COLUMN reference_candles_json TEXT',
  'ALTER TABLE mhi_telemetry ADD COLUMN green_count INTEGER DEFAULT 0',
  'ALTER TABLE mhi_telemetry ADD COLUMN red_count INTEGER DEFAULT 0',
  'ALTER TABLE mhi_telemetry ADD COLUMN neutral_count INTEGER DEFAULT 0',
  'ALTER TABLE mhi_telemetry ADD COLUMN minority_color TEXT',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_trades_client_order_key ON trades(client_order_key) WHERE client_order_key IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS idx_trades_signal_id ON trades(signal_id) WHERE signal_id IS NOT NULL',
]) {
  try {
    db.exec(ddl);
  } catch {
    // Column or index already exists
  }
}

export const DEFAULT_FOREX_CONFIG: ForexCfdConfig = {
  selectedForexAssets: ['EURUSD', 'GBPUSD', 'USDJPY', 'EURJPY'],
  activeForexAsset: 'EURUSD',
  timeframeSeconds: 300,
  riskPercentPerTrade: 1.0,
  volumeMode: 'AUTO',
  fixedVolumeAmount: 10,
  leverage: 50,
  stopLossAtrMultiplier: 1.5,
  takeProfitRiskReward: 2.0,
  maxConcurrentPositions: 2,
  dailyLossLimit: 30,
  dailyProfitTarget: 60,
  maxDailyTrades: 15,
  minConfidence: 72,
  cooldownSeconds: 180,
};

export const DEFAULT_GALE_CONFIG: GaleConfig = {
  enabled: false,
  maxLevels: 2,
  multiplier: 2,
};

export const DEFAULT_BOT_CONFIG: BotConfig = {
  selectedMarket: 'BINARY',
  tradingMode: 'BINARY',
  assetSelectionMode: 'AUTO',
  preferredStrategy: 'AUTO',
  allowedMarketCategories: 'BOTH',
  minPayoutPercent: 75,
  allowDigitalFallback: true,
  selectedAssets: ['EURUSD', 'GBPUSD', 'EURJPY', 'EURUSD-OTC', 'GBPUSD-OTC'],
  activeChartAsset: 'EURUSD',
  timeframeSeconds: 60,
  durationMinutes: 1,
  referenceBalance: null,
  stakeAmount: 2,
  maxConcurrentTrades: 2,
  dailyLossLimit: 20,
  dailyProfitTarget: 40,
  maxDailyTrades: 25,
  maxConsecutiveLosses: 3,
  minConfidence: 70,
  cooldownSeconds: 60,
  maxExposureAmount: 10,
  requireEntryConfirmation: false,
  galeConfig: { ...DEFAULT_GALE_CONFIG },
  commandCandleThresholds: {
    lookbackCandles: 15,
    minBodyPercentCommand: 70,
    maxOpposingWickPercent: 18,
    minClosePositionCallPercent: 80,
    maxClosePositionPutPercent: 20,
    minBodyExpansionMultiplier: 1.35,
    maxAnomalyMultiplier: 3.2,
  },
  forexConfig: { ...DEFAULT_FOREX_CONFIG },
};

export interface StoredSessionRow {
  token_hash: string;
  broker?: BrokerId;
  user_key: string;
  user_email: string;
  user_name: string;
  encrypted_ssid: string;
  account_mode: AccountMode;
  real_confirmed: number;
  demo_validated: number;
  created_at: number;
  updated_at: number;
}

export function saveSession(params: {
  rawToken: string;
  broker: BrokerId;
  userKey: string;
  userEmail: string;
  userName: string;
  ssid: string;
  accountMode: AccountMode;
  realConfirmed: boolean;
  demoValidated: boolean;
}): void {
  const now = Date.now();
  const stmt = db.prepare(`
    INSERT INTO sessions (token_hash, broker, user_key, user_email, user_name, encrypted_ssid, account_mode, real_confirmed, demo_validated, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(token_hash) DO UPDATE SET
      broker = excluded.broker,
      encrypted_ssid = excluded.encrypted_ssid,
      account_mode = excluded.account_mode,
      real_confirmed = excluded.real_confirmed,
      demo_validated = excluded.demo_validated,
      updated_at = excluded.updated_at
  `);
  stmt.run(
    hashToken(params.rawToken),
    params.broker,
    params.userKey,
    params.userEmail,
    params.userName,
    encryptSecret(params.ssid),
    params.accountMode,
    params.realConfirmed ? 1 : 0,
    params.demoValidated ? 1 : 0,
    now,
    now,
  );
}

export function getSessionByToken(rawToken: string): StoredSessionRow | null {
  const stmt = db.prepare('SELECT * FROM sessions WHERE token_hash = ?');
  const row = stmt.get(hashToken(rawToken)) as StoredSessionRow | undefined;
  return row ?? null;
}

export function updateSessionFlags(rawToken: string, updates: {
  accountMode?: AccountMode;
  realConfirmed?: boolean;
  demoValidated?: boolean;
  ssid?: string;
}): void {
  const current = getSessionByToken(rawToken);
  if (!current) return;
  const stmt = db.prepare(`
    UPDATE sessions
    SET account_mode = ?, real_confirmed = ?, demo_validated = ?, encrypted_ssid = ?, updated_at = ?
    WHERE token_hash = ?
  `);
  stmt.run(
    updates.accountMode ?? current.account_mode,
    updates.realConfirmed !== undefined ? (updates.realConfirmed ? 1 : 0) : current.real_confirmed,
    updates.demoValidated !== undefined ? (updates.demoValidated ? 1 : 0) : current.demo_validated,
    updates.ssid ? encryptSecret(updates.ssid) : current.encrypted_ssid,
    Date.now(),
    hashToken(rawToken),
  );
}

export function deleteSessionByToken(rawToken: string): void {
  const stmt = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  stmt.run(hashToken(rawToken));
}

export function normalizeAllowedMarketFilter(value: unknown): AllowedMarketFilter {
  if (value === 'OPEN_ONLY' || value === 'OTC_ONLY' || value === 'BOTH') {
    return value;
  }
  return 'BOTH';
}

export function normalizeStoredGaleConfig(input?: Partial<GaleConfig> | null): GaleConfig {
  const enabled = Boolean(input?.enabled);
  const rawMaxLevels = Number(input?.maxLevels);
  const maxLevels = Number.isFinite(rawMaxLevels)
    ? Math.max(1, Math.min(5, Math.round(rawMaxLevels)))
    : DEFAULT_GALE_CONFIG.maxLevels;
  const rawMultiplier = Number(input?.multiplier);
  const multiplier = Number.isFinite(rawMultiplier)
    ? Math.max(1.1, Math.min(5, Number(rawMultiplier.toFixed(2))))
    : DEFAULT_GALE_CONFIG.multiplier;
  return {
    enabled,
    maxLevels,
    multiplier,
  };
}

export function getBotConfig(userKey: string): BotConfig {
  const stmt = db.prepare('SELECT config_json FROM bot_configs WHERE user_key = ?');
  const row = stmt.get(userKey) as { config_json: string } | undefined;
  if (!row) {
    return {
      ...DEFAULT_BOT_CONFIG,
      galeConfig: { ...DEFAULT_GALE_CONFIG },
      commandCandleThresholds: { ...DEFAULT_BOT_CONFIG.commandCandleThresholds },
      forexConfig: { ...DEFAULT_FOREX_CONFIG },
    };
  }
  try {
    const parsed = JSON.parse(row.config_json) as Partial<BotConfig>;
    const normalizedDuration = [1, 5, 15, 30, 60].includes(Number(parsed.durationMinutes))
      ? Number(parsed.durationMinutes)
      : Number(parsed.durationMinutes) === 2
        ? 5
        : DEFAULT_BOT_CONFIG.durationMinutes;
    const normalizedMarket = normalizeMarketType(parsed.selectedMarket ?? parsed.tradingMode, 'BINARY');
    const rawRefBalance = Number(parsed.referenceBalance);
    const referenceBalance =
      parsed.referenceBalance !== null &&
      parsed.referenceBalance !== undefined &&
      Number.isFinite(rawRefBalance) &&
      rawRefBalance > 0
        ? Number(rawRefBalance.toFixed(2))
        : null;
    return {
      ...DEFAULT_BOT_CONFIG,
      ...parsed,
      preferredStrategy: 'AUTO',
      assetSelectionMode: 'AUTO',
      allowedMarketCategories: normalizeAllowedMarketFilter(parsed.allowedMarketCategories),
      referenceBalance,
      durationMinutes: normalizedDuration,
      requireEntryConfirmation: Boolean(parsed.requireEntryConfirmation),
      selectedMarket: normalizedMarket,
      tradingMode: normalizedMarket,
      galeConfig: normalizeStoredGaleConfig(parsed.galeConfig),
      commandCandleThresholds: {
        ...DEFAULT_BOT_CONFIG.commandCandleThresholds,
        ...(parsed.commandCandleThresholds ?? {}),
      },
      forexConfig: {
        ...DEFAULT_FOREX_CONFIG,
        ...(parsed.forexConfig ?? {}),
      },
    };
  } catch {
    return {
      ...DEFAULT_BOT_CONFIG,
      galeConfig: { ...DEFAULT_GALE_CONFIG },
      commandCandleThresholds: { ...DEFAULT_BOT_CONFIG.commandCandleThresholds },
      forexConfig: { ...DEFAULT_FOREX_CONFIG },
    };
  }
}

export function saveBotConfig(userKey: string, config: BotConfig): void {
  const stmt = db.prepare(`
    INSERT INTO bot_configs (user_key, config_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(user_key) DO UPDATE SET
      config_json = excluded.config_json,
      updated_at = excluded.updated_at
  `);
  stmt.run(userKey, JSON.stringify(config), Date.now());
}

function inferExecutionStateFromStatus(status: TradeRecord['status']): TradeExecutionState {
  switch (status) {
    case 'PENDING':
      return 'AGUARDANDO_CONFIRMACAO';
    case 'OPEN':
      return 'OPERACAO_EM_ANDAMENTO';
    case 'WIN':
    case 'LOSS':
    case 'EQUAL':
      return 'FINALIZADA';
    case 'REJECTED':
      return 'REJEITADA';
    case 'UNKNOWN':
      return 'ESTADO_DESCONHECIDO';
  }
}

function inferMarketCategoryFromAsset(asset: string): MarketCategory {
  const upper = String(asset || '').toUpperCase();
  return upper.includes('-OTC') || upper.endsWith('OTC') ? 'OTC' : 'MERCADO_ABERTO';
}

export function insertTrade(userKey: string, trade: TradeRecord): void {
  const cleanBrokerId = trade.brokerOrderId ? String(trade.brokerOrderId).replace(/^#/, '').trim() : '';
  if (cleanBrokerId) {
    const existing = findTradeByBrokerId(userKey, cleanBrokerId);
    if (existing) {
      return;
    }
  }
  const executionState = trade.executionState ?? inferExecutionStateFromStatus(trade.status);
  const marketCategory = trade.marketCategory ?? inferMarketCategoryFromAsset(trade.asset);
  const stmt = db.prepare(`
    INSERT INTO trades (
      id, user_key, signal_id, broker_order_id, broker_position_id, client_order_key, modality,
      market_category, gale_level, execution_state,
      asset, direction, amount, duration_minutes, timeframe_seconds, strategy_id, strategy_name,
      account_mode, entry_price, close_price, status, profit, payout_amount, payout_percent,
      confidence_score, indicators_json, rejection_reason, rejection_category, raw_broker_response,
      balance_before, balance_after, expected_expires_at, reconciliation_note, opened_at, closed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    trade.id,
    userKey,
    trade.signalId ?? null,
    trade.brokerOrderId,
    trade.brokerPositionId ?? null,
    trade.clientOrderKey ?? null,
    trade.modality ?? null,
    marketCategory,
    Number.isFinite(Number(trade.galeLevel)) ? Number(trade.galeLevel) : 0,
    executionState,
    trade.asset,
    trade.direction,
    trade.amount,
    trade.durationMinutes,
    trade.timeframeSeconds ?? null,
    trade.strategyId ?? null,
    trade.strategyName ?? null,
    trade.accountMode,
    trade.entryPrice,
    trade.closePrice,
    trade.status,
    trade.profit,
    trade.payoutAmount ?? null,
    trade.payoutPercent,
    trade.confidenceScore,
    JSON.stringify(trade.confirmedIndicators),
    trade.rejectionReason,
    trade.rejectionCategory ?? null,
    trade.rawBrokerResponse ?? null,
    trade.balanceBefore ?? null,
    trade.balanceAfter ?? null,
    trade.expectedExpiresAt ?? null,
    trade.reconciliationNote ?? null,
    trade.openedAt,
    trade.closedAt,
  );
}

export function updateTradeExecution(tradeId: string, updates: {
  brokerOrderId?: string | null;
  brokerPositionId?: string | null;
  modality?: MarketModality | 'unknown' | null;
  executionState?: TradeExecutionState;
  status?: TradeRecord['status'];
  entryPrice?: number;
  payoutAmount?: number | null;
  balanceAfter?: number | null;
  expectedExpiresAt?: number | null;
  reconciliationNote?: string | null;
  rejectionReason?: string | null;
  rejectionCategory?: RejectionCategory | null;
  rawBrokerResponse?: string | null;
  closedAt?: number | null;
}): void {
  const stmt = db.prepare(`
    UPDATE trades
    SET
      broker_order_id = COALESCE(?, broker_order_id),
      broker_position_id = COALESCE(?, broker_position_id),
      modality = COALESCE(?, modality),
      execution_state = COALESCE(?, execution_state),
      status = COALESCE(?, status),
      entry_price = COALESCE(?, entry_price),
      payout_amount = COALESCE(?, payout_amount),
      balance_after = COALESCE(?, balance_after),
      expected_expires_at = COALESCE(?, expected_expires_at),
      reconciliation_note = COALESCE(?, reconciliation_note),
      rejection_reason = COALESCE(?, rejection_reason),
      rejection_category = COALESCE(?, rejection_category),
      raw_broker_response = COALESCE(?, raw_broker_response),
      closed_at = COALESCE(?, closed_at)
    WHERE id = ?
  `);
  stmt.run(
    updates.brokerOrderId ?? null,
    updates.brokerPositionId ?? null,
    updates.modality ?? null,
    updates.executionState ?? null,
    updates.status ?? null,
    updates.entryPrice ?? null,
    updates.payoutAmount ?? null,
    updates.balanceAfter ?? null,
    updates.expectedExpiresAt ?? null,
    updates.reconciliationNote ?? null,
    updates.rejectionReason ?? null,
    updates.rejectionCategory ?? null,
    updates.rawBrokerResponse ?? null,
    updates.closedAt ?? null,
    tradeId,
  );
}

export function updateTradeResult(tradeId: string, updates: {
  status: TradeRecord['status'];
  profit: number;
  payoutAmount?: number | null;
  closePrice: number | null;
  closedAt: number;
  executionState?: TradeExecutionState;
  brokerOrderId?: string | null;
  brokerPositionId?: string | null;
  balanceAfter?: number | null;
  reconciliationNote?: string | null;
  rejectionReason?: string | null;
  rejectionCategory?: RejectionCategory | null;
  rawBrokerResponse?: string | null;
}): void {
  const nextExecutionState = updates.executionState ?? inferExecutionStateFromStatus(updates.status);
  const stmt = db.prepare(`
    UPDATE trades
    SET status = ?, profit = ?, payout_amount = COALESCE(?, payout_amount), close_price = ?, closed_at = ?,
        execution_state = ?,
        broker_order_id = COALESCE(?, broker_order_id),
        broker_position_id = COALESCE(?, broker_position_id),
        balance_after = COALESCE(?, balance_after),
        reconciliation_note = COALESCE(?, reconciliation_note),
        rejection_reason = COALESCE(?, rejection_reason),
        rejection_category = COALESCE(?, rejection_category),
        raw_broker_response = COALESCE(?, raw_broker_response)
    WHERE id = ?
  `);
  stmt.run(
    updates.status,
    updates.profit,
    updates.payoutAmount ?? null,
    updates.closePrice,
    updates.closedAt,
    nextExecutionState,
    updates.brokerOrderId ?? null,
    updates.brokerPositionId ?? null,
    updates.balanceAfter ?? null,
    updates.reconciliationNote ?? null,
    updates.rejectionReason ?? null,
    updates.rejectionCategory ?? null,
    updates.rawBrokerResponse ?? null,
    tradeId,
  );
}

export function listTrades(userKey: string, limit = 100): TradeRecord[] {
  const stmt = db.prepare(`
    SELECT * FROM trades WHERE user_key = ? ORDER BY opened_at DESC LIMIT ?
  `);
  const rows = stmt.all(userKey, limit) as Array<{
    id: string;
    signal_id?: string | null;
    broker_order_id: string | null;
    broker_position_id?: string | null;
    client_order_key?: string | null;
    modality?: MarketModality | 'unknown' | null;
    market_category?: MarketCategory | null;
    gale_level?: number | null;
    execution_state?: TradeExecutionState | null;
    asset: string;
    direction: TradeRecord['direction'];
    amount: number;
    duration_minutes: number;
    account_mode: AccountMode;
    entry_price: number;
    close_price: number | null;
    status: TradeRecord['status'];
    profit: number;
    payout_amount?: number | null;
    payout_percent: number | null;
    confidence_score: number;
    indicators_json: string;
    rejection_reason: string | null;
    rejection_category?: RejectionCategory | null;
    raw_broker_response?: string | null;
    balance_before?: number | null;
    balance_after?: number | null;
    expected_expires_at?: number | null;
    reconciliation_note?: string | null;
    timeframe_seconds?: number | null;
    strategy_id?: string | null;
    strategy_name?: string | null;
    opened_at: number;
    closed_at: number | null;
  }>;
  return rows.map((r) => ({
    id: r.id,
    signalId: r.signal_id ?? null,
    brokerOrderId: r.broker_order_id,
    brokerPositionId: r.broker_position_id ?? null,
    clientOrderKey: r.client_order_key ?? null,
    modality: r.modality ?? null,
    marketCategory: r.market_category ?? inferMarketCategoryFromAsset(r.asset),
    galeLevel: Number.isFinite(Number(r.gale_level)) ? Number(r.gale_level) : 0,
    executionState: r.execution_state ?? inferExecutionStateFromStatus(r.status),
    asset: r.asset,
    direction: r.direction,
    amount: r.amount,
    durationMinutes: r.duration_minutes,
    accountMode: r.account_mode,
    entryPrice: r.entry_price,
    closePrice: r.close_price,
    status: r.status,
    profit: r.profit,
    payoutAmount: r.payout_amount ?? null,
    payoutPercent: r.payout_percent,
    confidenceScore: r.confidence_score,
    confirmedIndicators: JSON.parse(r.indicators_json) as string[],
    rejectionReason: r.rejection_reason,
    rejectionCategory: r.rejection_category ?? null,
    rawBrokerResponse: r.raw_broker_response ?? null,
    balanceBefore: r.balance_before ?? null,
    balanceAfter: r.balance_after ?? null,
    expectedExpiresAt: r.expected_expires_at ?? null,
    reconciliationNote: r.reconciliation_note ?? null,
    timeframeSeconds: r.timeframe_seconds ?? null,
    strategyId: r.strategy_id ?? null,
    strategyName: r.strategy_name ?? null,
    openedAt: r.opened_at,
    closedAt: r.closed_at,
  }));
}

export function findTradeByBrokerId(userKey: string, brokerId: string): TradeRecord | null {
  const clean = String(brokerId).replace(/^#/, '').trim();
  if (!clean) return null;
  return (
    listTrades(userKey, 200).find(
      (t) =>
        (t.brokerOrderId && String(t.brokerOrderId).trim() === clean) ||
        (t.brokerPositionId && String(t.brokerPositionId).trim() === clean),
    ) ?? null
  );
}

export function insertEventLog(userKey: string, event: EventLogItem): void {
  const stmt = db.prepare(`
    INSERT INTO event_logs (id, user_key, level, category, message, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  stmt.run(event.id, userKey, event.level, event.category, event.message, event.createdAt);
}

export function listEventLogs(userKey: string, limit = 120): EventLogItem[] {
  const stmt = db.prepare(`
    SELECT id, level, category, message, created_at FROM event_logs
    WHERE user_key = ? ORDER BY created_at DESC LIMIT ?
  `);
  const rows = stmt.all(userKey, limit) as Array<{
    id: string;
    level: EventLogItem['level'];
    category: EventLogItem['category'];
    message: string;
    created_at: number;
  }>;
  return rows.map((r) => ({
    id: r.id,
    level: r.level,
    category: r.category,
    message: r.message,
    createdAt: r.created_at,
  }));
}

export function insertAnalysisHistory(userKey: string, item: AnalysisHistoryItem): void {
  const stmt = db.prepare(`
    INSERT INTO analysis_history (
      id, user_key, signal_id, asset, timeframe_seconds, duration_minutes, direction,
      confidence_score, market_state, command_model, candle_strength, payout_percent,
      patterns_json, lots_defenses_summary, confluences_summary,
      zone_type, pattern_type, profit,
      explanation_summary, trade_id, outcome, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    item.id,
    userKey,
    item.signalId ?? null,
    item.asset,
    item.timeframeSeconds,
    item.durationMinutes,
    item.direction,
    item.confidenceScore,
    item.marketState,
    item.commandModel,
    item.candleStrength,
    item.payoutPercent,
    JSON.stringify(item.patternsIdentified ?? []),
    item.lotsDefensesSummary ?? '',
    item.confluencesSummary ?? '',
    item.zoneType ?? null,
    item.patternType ?? null,
    item.profit ?? 0,
    item.explanationSummary,
    item.tradeId,
    item.outcome,
    item.createdAt,
  );
}

export function updateAnalysisOutcomeByTradeId(
  tradeId: string,
  outcome: AnalysisHistoryItem['outcome'],
  profit?: number,
): void {
  if (typeof profit === 'number' && Number.isFinite(profit)) {
    const stmt = db.prepare('UPDATE analysis_history SET outcome = ?, profit = ? WHERE trade_id = ?');
    stmt.run(outcome, profit, tradeId);
    return;
  }
  const stmt = db.prepare('UPDATE analysis_history SET outcome = ? WHERE trade_id = ?');
  stmt.run(outcome, tradeId);
}

export function listAnalysisHistory(userKey: string, limit = 100): AnalysisHistoryItem[] {
  const stmt = db.prepare(`
    SELECT * FROM analysis_history WHERE user_key = ? ORDER BY created_at DESC LIMIT ?
  `);
  const rows = stmt.all(userKey, limit) as Array<{
    id: string;
    signal_id?: string | null;
    asset: string;
    timeframe_seconds: number;
    duration_minutes: number;
    direction: AnalysisHistoryItem['direction'];
    confidence_score: number;
    market_state: string;
    command_model?: AnalysisHistoryItem['commandModel'];
    candle_strength?: AnalysisHistoryItem['candleStrength'];
    payout_percent?: number | null;
    patterns_json?: string;
    lots_defenses_summary?: string;
    confluences_summary?: string;
    zone_type?: string | null;
    pattern_type?: string | null;
    profit?: number | null;
    explanation_summary: string;
    trade_id: string | null;
    outcome: AnalysisHistoryItem['outcome'];
    created_at: number;
  }>;
  return rows.map((r) => {
    let parsedPatterns: string[] = [];
    if (r.patterns_json) {
      try {
        parsedPatterns = JSON.parse(r.patterns_json) as string[];
      } catch {
        parsedPatterns = [];
      }
    }
    return {
      id: r.id,
      signalId: r.signal_id ?? null,
      asset: r.asset,
      timeframeSeconds: r.timeframe_seconds,
      durationMinutes: r.duration_minutes,
      direction: r.direction,
      confidenceScore: r.confidence_score,
      marketState: r.market_state,
      commandModel: r.command_model || 'NENHUM',
      candleStrength: r.candle_strength || 'VELA_MODERADA',
      payoutPercent: r.payout_percent ?? null,
      patternsIdentified: parsedPatterns,
      patternType: r.pattern_type ?? undefined,
      zoneType: r.zone_type ?? undefined,
      profit: r.profit ?? 0,
      lotsDefensesSummary: r.lots_defenses_summary || '',
      confluencesSummary: r.confluences_summary || '',
      explanationSummary: r.explanation_summary,
      tradeId: r.trade_id,
      outcome: r.outcome,
      createdAt: r.created_at,
    };
  });
}

export function getPatternPerformanceStats(userKey: string): PatternPerformanceStat[] {
  const rows = listAnalysisHistory(userKey, 500);
  const buckets = new Map<
    string,
    {
      asset: string;
      timeframeSeconds: number;
      patternTag: string;
      totalSignals: number;
      executedTrades: number;
      wins: number;
      losses: number;
    }
  >();

  for (const row of rows) {
    const tags =
      row.patternsIdentified && row.patternsIdentified.length > 0
        ? row.patternsIdentified
        : [row.commandModel !== 'NENHUM' ? row.commandModel : 'SEM_PADRAO'];

    for (const tag of tags) {
      const key = `${row.asset}::${row.timeframeSeconds}::${tag}`;
      let b = buckets.get(key);
      if (!b) {
        b = {
          asset: row.asset,
          timeframeSeconds: row.timeframeSeconds,
          patternTag: tag,
          totalSignals: 0,
          executedTrades: 0,
          wins: 0,
          losses: 0,
        };
        buckets.set(key, b);
      }
      b.totalSignals += 1;
      if (row.outcome === 'WIN' || row.outcome === 'LOSS' || row.outcome === 'EQUAL' || row.outcome === 'PENDING') {
        b.executedTrades += 1;
      }
      if (row.outcome === 'WIN') b.wins += 1;
      if (row.outcome === 'LOSS') b.losses += 1;
    }
  }

  return Array.from(buckets.values())
    .map((b) => {
      const settled = b.wins + b.losses;
      return {
        ...b,
        winRatePercent: settled > 0 ? Number(((b.wins / settled) * 100).toFixed(1)) : null,
      };
    })
    .sort((a, b) => b.executedTrades - a.executedTrades || b.totalSignals - a.totalSignals)
    .slice(0, 40);
}

export function getPriceActionLearningStats(userKey: string): PriceActionLearningStat[] {
  const stmt = db.prepare(`
    SELECT
      ah.asset AS asset,
      ah.timeframe_seconds AS timeframe_seconds,
      COALESCE(ah.pattern_type, ah.command_model, 'GERAL') AS pattern_type,
      ah.direction AS direction,
      COALESCE(ah.zone_type, 'GERAL') AS zone_type,
      ah.market_state AS market_condition,
      ah.duration_minutes AS duration_minutes,
      ah.outcome AS outcome,
      COALESCE(t.profit, ah.profit, 0) AS profit
    FROM analysis_history ah
    LEFT JOIN trades t ON t.id = ah.trade_id
    WHERE ah.user_key = ?
      AND ah.direction IN ('CALL', 'PUT')
      AND ah.outcome IN ('WIN', 'LOSS', 'EQUAL')
    ORDER BY ah.created_at DESC
    LIMIT 1000
  `);
  const rows = stmt.all(userKey) as Array<{
    asset: string;
    timeframe_seconds: number;
    pattern_type: string;
    direction: TradeDirection;
    zone_type: string;
    market_condition: string;
    duration_minutes: number;
    outcome: 'WIN' | 'LOSS' | 'EQUAL';
    profit: number;
  }>;

  const buckets = new Map<string, PriceActionLearningStat>();
  for (const r of rows) {
    const key = [
      r.asset,
      r.timeframe_seconds,
      r.pattern_type,
      r.direction,
      r.zone_type,
      r.market_condition,
      r.duration_minutes,
    ].join('::');

    let cur = buckets.get(key);
    if (!cur) {
      cur = {
        asset: r.asset,
        timeframeSeconds: r.timeframe_seconds,
        patternType: r.pattern_type,
        direction: r.direction,
        zoneType: r.zone_type,
        marketCondition: r.market_condition,
        durationMinutes: r.duration_minutes,
        tradesCount: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        winRatePercent: null,
        netProfit: 0,
        sampleAdequate: false,
      };
      buckets.set(key, cur);
    }

    cur.tradesCount += 1;
    if (r.outcome === 'WIN') cur.wins += 1;
    else if (r.outcome === 'LOSS') cur.losses += 1;
    else cur.draws += 1;
    cur.netProfit = Number((cur.netProfit + (Number.isFinite(r.profit) ? r.profit : 0)).toFixed(2));
  }

  return Array.from(buckets.values())
    .map((b) => {
      const decided = b.wins + b.losses;
      return {
        ...b,
        winRatePercent: decided > 0 ? Number(((b.wins / decided) * 100).toFixed(1)) : null,
        sampleAdequate: decided >= 30,
      };
    })
    .sort((a, b) => b.tradesCount - a.tradesCount || b.netProfit - a.netProfit)
    .slice(0, 60);
}

export function insertBlockedOperation(userKey: string, record: BlockedOperationRecord): void {
  const stmt = db.prepare(`
    INSERT INTO blocked_operations (
      id, user_key, asset, direction, amount, duration_minutes,
      account_mode, stage, availability_status, reason, rejection_category, raw_broker_response, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    record.id,
    userKey,
    record.asset,
    record.direction,
    record.amount,
    record.durationMinutes,
    record.accountMode,
    record.stage,
    record.availabilityStatus,
    record.reason,
    record.rejectionCategory ?? null,
    record.rawBrokerResponse ?? null,
    record.createdAt,
  );
}

export function listBlockedOperations(userKey: string, limit = 80): BlockedOperationRecord[] {
  const stmt = db.prepare(`
    SELECT * FROM blocked_operations WHERE user_key = ? ORDER BY created_at DESC LIMIT ?
  `);
  const rows = stmt.all(userKey, limit) as Array<{
    id: string;
    asset: string;
    direction: BlockedOperationRecord['direction'];
    amount: number;
    duration_minutes: number;
    account_mode: AccountMode;
    stage: BlockedOperationStage;
    availability_status: AssetAvailabilityStatus;
    reason: string;
    rejection_category?: RejectionCategory | null;
    raw_broker_response?: string | null;
    created_at: number;
  }>;
  return rows.map((r) => ({
    id: r.id,
    asset: r.asset,
    direction: r.direction ?? null,
    amount: r.amount,
    durationMinutes: r.duration_minutes,
    accountMode: r.account_mode,
    stage: r.stage,
    availabilityStatus: r.availability_status,
    reason: r.reason,
    rejectionCategory: r.rejection_category ?? null,
    rawBrokerResponse: r.raw_broker_response ?? null,
    createdAt: r.created_at,
  }));
}

export function insertForexPosition(userKey: string, pos: ForexPositionRecord): void {
  const stmt = db.prepare(`
    INSERT INTO forex_positions (
      id, user_key, broker_order_id, broker_position_id, asset, direction, volume, leverage,
      account_mode, entry_price, current_price, stop_loss, take_profit, close_price,
      status, unrealized_pnl, realized_pnl, confidence_score, confirmations_json,
      rejection_reason, rejection_category, raw_broker_response, opened_at, closed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    pos.id,
    userKey,
    pos.brokerOrderId,
    pos.brokerPositionId,
    pos.asset,
    pos.direction,
    pos.volume,
    pos.leverage,
    pos.accountMode,
    pos.entryPrice,
    pos.currentPrice,
    pos.stopLoss,
    pos.takeProfit,
    pos.closePrice,
    pos.status,
    pos.unrealizedPnl,
    pos.realizedPnl,
    pos.confidenceScore,
    JSON.stringify(pos.confirmations),
    pos.rejectionReason,
    pos.rejectionCategory ?? null,
    pos.rawBrokerResponse ?? null,
    pos.openedAt,
    pos.closedAt,
  );
}

export function updateForexPosition(
  positionId: string,
  updates: {
    brokerPositionId?: string | null;
    currentPrice?: number | null;
    unrealizedPnl?: number | null;
    realizedPnl?: number;
    closePrice?: number | null;
    status?: ForexPositionRecord['status'];
    closedAt?: number | null;
    rejectionReason?: string | null;
  },
): void {
  const stmt = db.prepare(`
    UPDATE forex_positions
    SET
      broker_position_id = COALESCE(?, broker_position_id),
      current_price = COALESCE(?, current_price),
      unrealized_pnl = COALESCE(?, unrealized_pnl),
      realized_pnl = COALESCE(?, realized_pnl),
      close_price = COALESCE(?, close_price),
      status = COALESCE(?, status),
      closed_at = COALESCE(?, closed_at),
      rejection_reason = COALESCE(?, rejection_reason)
    WHERE id = ?
  `);
  stmt.run(
    updates.brokerPositionId ?? null,
    updates.currentPrice ?? null,
    updates.unrealizedPnl ?? null,
    updates.realizedPnl ?? null,
    updates.closePrice ?? null,
    updates.status ?? null,
    updates.closedAt ?? null,
    updates.rejectionReason ?? null,
    positionId,
  );
}

export function listForexPositions(userKey: string, limit = 100): ForexPositionRecord[] {
  const stmt = db.prepare(`
    SELECT * FROM forex_positions WHERE user_key = ? ORDER BY opened_at DESC LIMIT ?
  `);
  const rows = stmt.all(userKey, limit) as Array<{
    id: string;
    broker_order_id: string | null;
    broker_position_id: string | null;
    asset: string;
    direction: ForexPositionRecord['direction'];
    volume: number;
    leverage: number;
    account_mode: AccountMode;
    entry_price: number;
    current_price: number | null;
    stop_loss: number;
    take_profit: number;
    close_price: number | null;
    status: ForexPositionRecord['status'];
    unrealized_pnl: number | null;
    realized_pnl: number;
    confidence_score: number;
    confirmations_json: string;
    rejection_reason: string | null;
    rejection_category?: RejectionCategory | null;
    raw_broker_response?: string | null;
    opened_at: number;
    closed_at: number | null;
  }>;
  return rows.map((r) => {
    let confirmations: string[] = [];
    try {
      confirmations = JSON.parse(r.confirmations_json) as string[];
    } catch {
      confirmations = [];
    }
    return {
      id: r.id,
      brokerOrderId: r.broker_order_id,
      brokerPositionId: r.broker_position_id,
      asset: r.asset,
      direction: r.direction,
      volume: r.volume,
      leverage: r.leverage,
      accountMode: r.account_mode,
      entryPrice: r.entry_price,
      currentPrice: r.current_price,
      stopLoss: r.stop_loss,
      takeProfit: r.take_profit,
      closePrice: r.close_price,
      status: r.status,
      unrealizedPnl: r.unrealized_pnl,
      realizedPnl: r.realized_pnl,
      confidenceScore: r.confidence_score,
      confirmations,
      rejectionReason: r.rejection_reason,
      rejectionCategory: r.rejection_category ?? null,
      rawBrokerResponse: r.raw_broker_response ?? null,
      openedAt: r.opened_at,
      closedAt: r.closed_at,
    };
  });
}

const STRATEGY_LABELS: Record<ConcreteStrategyId, string> = {
  PRICE_ACTION: 'Price Action',
  MHI: 'MHI — Método da Hora de Início',
  PRIMEIRO_REGISTO: 'Primeiro Registo',
  DUPLA_POSICAO: 'Dupla Posição',
  VELA_DE_COMANDO: 'Vela de Comando',
  FINAL_DE_TAXA: 'Final de Taxa',
  ANTI_LOSS_FLOW: 'Anti Loss Flow',
  TERCEIRA_VELA: 'Continuação na Terceira Vela',
  CONEXAO_LOTES: 'Conexão de Lotes',
  CONTEXTO_GRAFICO: 'Contexto Geral do Gráfico',
  TRAVAMENTO_PAVIO: 'Travamento de Pavio',
  VELAS_DE_FORCA: 'Velas de Força',
  REGIOES_DEFESA: 'Regiões de Defesa',
  ESPACO_LIVRE: 'Espaço Livre',
  DETECTOR_FRAQUEZA: 'Detector de Fraqueza',
  PADROES_REPETITIVOS: 'Padrões Repetitivos',
  LOGICA_DO_PRECO: 'A Lógica do Preço',
  SMC_ESTRUTURA_LIQUIDEZ: 'Estrutura & Liquidez SMC',
  ROMPIMENTO_RETESTE: 'Rompimento & Reteste',
  TENDENCIA_CONFIRMACAO: 'Tendência & Confirmação',
  WYCKOFF: 'Leitura Wyckoff',
};

export function getStrategyDisplayName(strategyId: ConcreteStrategyId): string {
  return STRATEGY_LABELS[strategyId] ?? strategyId;
}

export function insertOperationalMemory(
  userKey: string,
  entry: OperationalMemoryEntry & { tradeId?: string | null },
): void {
  const stmt = db.prepare(`
    INSERT INTO operational_memory (
      id, user_key, trade_id, asset, timeframe_seconds, strategy_id,
      market_context, entry_conditions_json, confidence_score,
      outcome, profit, execution_stage, error_message, rejection_category, raw_broker_response, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    entry.id,
    userKey,
    entry.tradeId ?? null,
    entry.asset,
    entry.timeframeSeconds,
    entry.strategyId,
    entry.marketContext,
    JSON.stringify(entry.entryConditions ?? []),
    entry.confidenceScore,
    entry.outcome,
    entry.profit,
    entry.executionStage,
    entry.errorMessage,
    entry.rejectionCategory ?? null,
    entry.rawBrokerResponse ?? null,
    entry.createdAt,
  );
}

export function updateOperationalMemoryByTradeId(
  tradeId: string,
  updates: {
    outcome: OperationalMemoryEntry['outcome'];
    profit: number;
    executionStage: ExecutionStage;
    errorMessage?: string | null;
    rejectionCategory?: RejectionCategory | null;
    rawBrokerResponse?: string | null;
  },
): void {
  const stmt = db.prepare(`
    UPDATE operational_memory
    SET outcome = ?, profit = ?, execution_stage = ?,
        error_message = COALESCE(?, error_message),
        rejection_category = COALESCE(?, rejection_category),
        raw_broker_response = COALESCE(?, raw_broker_response)
    WHERE trade_id = ?
  `);
  stmt.run(
    updates.outcome,
    updates.profit,
    updates.executionStage,
    updates.errorMessage ?? null,
    updates.rejectionCategory ?? null,
    updates.rawBrokerResponse ?? null,
    tradeId,
  );
}

export function listOperationalMemory(userKey: string, limit = 120): OperationalMemoryEntry[] {
  const stmt = db.prepare(`
    SELECT * FROM operational_memory WHERE user_key = ? ORDER BY created_at DESC LIMIT ?
  `);
  const rows = stmt.all(userKey, limit) as Array<{
    id: string;
    asset: string;
    timeframe_seconds: number;
    strategy_id: ConcreteStrategyId;
    market_context: string;
    entry_conditions_json: string;
    confidence_score: number;
    outcome: OperationalMemoryEntry['outcome'];
    profit: number;
    execution_stage: ExecutionStage;
    error_message: string | null;
    rejection_category?: RejectionCategory | null;
    raw_broker_response?: string | null;
    created_at: number;
  }>;
  return rows.map((r) => {
    let conditions: string[] = [];
    try {
      conditions = JSON.parse(r.entry_conditions_json) as string[];
    } catch {
      conditions = [];
    }
    return {
      id: r.id,
      asset: r.asset,
      timeframeSeconds: r.timeframe_seconds,
      strategyId: r.strategy_id,
      marketContext: r.market_context,
      entryConditions: conditions,
      confidenceScore: r.confidence_score,
      outcome: r.outcome,
      profit: r.profit,
      executionStage: r.execution_stage,
      errorMessage: r.error_message,
      rejectionCategory: r.rejection_category ?? null,
      rawBrokerResponse: r.raw_broker_response ?? null,
      createdAt: r.created_at,
    };
  });
}

export function getStrategyPerformanceMetrics(userKey: string): StrategyPerformanceMetric[] {
  const rows = listOperationalMemory(userKey, 500);
  const buckets = new Map<
    ConcreteStrategyId,
    {
      strategyId: ConcreteStrategyId;
      totalEntries: number;
      wins: number;
      losses: number;
      draws: number;
      rejected: number;
      netProfit: number;
      grossProfit: number;
      grossLoss: number;
      confidenceSum: number;
    }
  >();

  for (const r of rows) {
    let b = buckets.get(r.strategyId);
    if (!b) {
      b = {
        strategyId: r.strategyId,
        totalEntries: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        rejected: 0,
        netProfit: 0,
        grossProfit: 0,
        grossLoss: 0,
        confidenceSum: 0,
      };
      buckets.set(r.strategyId, b);
    }
    b.totalEntries += 1;
    b.confidenceSum += r.confidenceScore;
    if (r.outcome === 'WIN') {
      b.wins += 1;
      b.grossProfit += Math.max(0, r.profit);
      b.netProfit += r.profit;
    } else if (r.outcome === 'LOSS') {
      b.losses += 1;
      b.grossLoss += Math.abs(Math.min(0, r.profit));
      b.netProfit += r.profit;
    } else if (r.outcome === 'EQUAL') {
      b.draws += 1;
    } else if (r.outcome === 'REJECTED') {
      b.rejected += 1;
    }
  }

  return Array.from(buckets.values())
    .map((b) => {
      const decided = b.wins + b.losses;
      return {
        strategyId: b.strategyId,
        strategyName: getStrategyDisplayName(b.strategyId),
        totalEntries: b.totalEntries,
        wins: b.wins,
        losses: b.losses,
        draws: b.draws,
        rejected: b.rejected,
        winRatePercent: decided > 0 ? Number(((b.wins / decided) * 100).toFixed(1)) : null,
        netProfit: Number(b.netProfit.toFixed(2)),
        avgConfidence: b.totalEntries > 0 ? Number((b.confidenceSum / b.totalEntries).toFixed(1)) : 0,
        profitFactor:
          b.grossLoss > 0
            ? Number((b.grossProfit / b.grossLoss).toFixed(2))
            : b.grossProfit > 0
              ? 99
              : null,
      };
    })
    .sort((a, b) => (b.winRatePercent ?? -1) - (a.winRatePercent ?? -1) || b.wins - a.wins);
}

export function getAssetPerformanceMetrics(userKey: string): AssetPerformanceMetric[] {
  const rows = listTrades(userKey, 400);
  const buckets = new Map<
    string,
    {
      asset: string;
      wins: number;
      losses: number;
      draws: number;
      rejected: number;
      netProfit: number;
    }
  >();

  for (const r of rows) {
    let b = buckets.get(r.asset);
    if (!b) {
      b = {
        asset: r.asset,
        wins: 0,
        losses: 0,
        draws: 0,
        rejected: 0,
        netProfit: 0,
      };
      buckets.set(r.asset, b);
    }
    if (r.status === 'WIN') {
      b.wins += 1;
      b.netProfit += r.profit;
    } else if (r.status === 'LOSS') {
      b.losses += 1;
      b.netProfit += r.profit;
    } else if (r.status === 'EQUAL') {
      b.draws += 1;
    } else if (r.status === 'REJECTED') {
      b.rejected += 1;
    }
  }

  return Array.from(buckets.values())
    .map((b) => {
      const settledTrades = b.wins + b.losses + b.draws;
      const decided = b.wins + b.losses;
      return {
        asset: b.asset,
        settledTrades,
        wins: b.wins,
        losses: b.losses,
        draws: b.draws,
        rejected: b.rejected,
        winRatePercent: decided > 0 ? Number(((b.wins / decided) * 100).toFixed(1)) : null,
        netProfit: Number(b.netProfit.toFixed(2)),
      };
    })
    .sort((a, b) => (b.winRatePercent ?? -1) - (a.winRatePercent ?? -1) || b.netProfit - a.netProfit);
}

export function recordMhiOpportunity(
  userKey: string,
  params: {
    asset: string;
    timeframeSeconds: number;
    cycleStartSec: number;
    sequenceTag: string;
    direction: TradeDirection;
    confidenceScore: number;
    marketCategory?: MarketCategory;
    durationMinutes?: number;
    quadrantLabel?: string;
    referenceCandles?: MhiCycleCandle[];
    greenCount?: number;
    redCount?: number;
    neutralCount?: number;
    minorityColor?: string;
  },
): void {
  const stmt = db.prepare(`
    INSERT INTO mhi_telemetry (
      id, user_key, trade_id, asset, timeframe_seconds, cycle_start_sec,
      sequence_tag, direction, confidence_score, executed, outcome, profit, created_at,
      market_category, duration_minutes, quadrant_label, reference_candles_json,
      green_count, red_count, neutral_count, minority_color
    ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, 0, 'NOT_EXECUTED', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_key, asset, timeframe_seconds, cycle_start_sec) DO UPDATE SET
      sequence_tag = excluded.sequence_tag,
      direction = excluded.direction,
      confidence_score = MAX(mhi_telemetry.confidence_score, excluded.confidence_score),
      market_category = COALESCE(excluded.market_category, mhi_telemetry.market_category),
      duration_minutes = COALESCE(excluded.duration_minutes, mhi_telemetry.duration_minutes),
      quadrant_label = COALESCE(excluded.quadrant_label, mhi_telemetry.quadrant_label),
      reference_candles_json = COALESCE(excluded.reference_candles_json, mhi_telemetry.reference_candles_json),
      green_count = COALESCE(excluded.green_count, mhi_telemetry.green_count),
      red_count = COALESCE(excluded.red_count, mhi_telemetry.red_count),
      neutral_count = COALESCE(excluded.neutral_count, mhi_telemetry.neutral_count),
      minority_color = COALESCE(excluded.minority_color, mhi_telemetry.minority_color)
  `);
  stmt.run(
    crypto.randomUUID(),
    userKey,
    params.asset,
    params.timeframeSeconds,
    params.cycleStartSec,
    params.sequenceTag,
    params.direction,
    params.confidenceScore,
    Date.now(),
    params.marketCategory ?? (params.asset.endsWith('-OTC') ? 'OTC' : 'MERCADO_ABERTO'),
    params.durationMinutes ?? 1,
    params.quadrantLabel ?? null,
    params.referenceCandles ? JSON.stringify(params.referenceCandles) : null,
    params.greenCount ?? 0,
    params.redCount ?? 0,
    params.neutralCount ?? 0,
    params.minorityColor ?? null,
  );
}

export function markMhiTradeExecution(
  userKey: string,
  params: {
    tradeId: string;
    asset: string;
    timeframeSeconds: number;
    cycleStartSec: number;
    sequenceTag: string;
    direction: TradeDirection;
    confidenceScore: number;
    outcome: 'PENDING' | 'REJECTED';
    marketCategory?: MarketCategory;
    durationMinutes?: number;
    quadrantLabel?: string;
  },
): void {
  const executed = params.outcome === 'PENDING' ? 1 : 0;
  const stmt = db.prepare(`
    INSERT INTO mhi_telemetry (
      id, user_key, trade_id, asset, timeframe_seconds, cycle_start_sec,
      sequence_tag, direction, confidence_score, executed, outcome, profit, created_at,
      market_category, duration_minutes, quadrant_label
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
    ON CONFLICT(user_key, asset, timeframe_seconds, cycle_start_sec) DO UPDATE SET
      trade_id = excluded.trade_id,
      executed = excluded.executed,
      outcome = excluded.outcome,
      confidence_score = excluded.confidence_score,
      market_category = COALESCE(excluded.market_category, mhi_telemetry.market_category),
      duration_minutes = COALESCE(excluded.duration_minutes, mhi_telemetry.duration_minutes),
      quadrant_label = COALESCE(excluded.quadrant_label, mhi_telemetry.quadrant_label)
  `);
  stmt.run(
    crypto.randomUUID(),
    userKey,
    params.tradeId,
    params.asset,
    params.timeframeSeconds,
    params.cycleStartSec,
    params.sequenceTag,
    params.direction,
    params.confidenceScore,
    executed,
    params.outcome,
    Date.now(),
    params.marketCategory ?? (params.asset.endsWith('-OTC') ? 'OTC' : 'MERCADO_ABERTO'),
    params.durationMinutes ?? 1,
    params.quadrantLabel ?? null,
  );
}

export function updateMhiOutcomeByTradeId(
  tradeId: string,
  outcome: 'WIN' | 'LOSS' | 'EQUAL' | 'REJECTED',
  profit: number,
): void {
  const stmt = db.prepare(`
    UPDATE mhi_telemetry
    SET outcome = ?, profit = ?, executed = CASE WHEN ? = 'REJECTED' THEN 0 ELSE 1 END
    WHERE trade_id = ?
  `);
  stmt.run(outcome, profit, outcome, tradeId);
}

function formatMhiTimeframeKey(tfSeconds: number): string {
  if (tfSeconds >= 3600 && tfSeconds % 3600 === 0) {
    return `H${tfSeconds / 3600}`;
  }
  return `M${Math.max(1, Math.round(tfSeconds / 60))}`;
}

export function getMhiStats(userKey: string): MhiStats {
  const stmt = db.prepare(`
    SELECT asset, timeframe_seconds, sequence_tag, executed, outcome, profit,
           market_category, duration_minutes
    FROM mhi_telemetry
    WHERE user_key = ?
    ORDER BY created_at DESC
    LIMIT 1000
  `);
  const rows = stmt.all(userKey) as Array<{
    asset: string;
    timeframe_seconds: number;
    sequence_tag: string;
    executed: number;
    outcome: string;
    profit: number;
    market_category?: string | null;
    duration_minutes?: number | null;
  }>;

  let opportunitiesIdentified = 0;
  let executedTrades = 0;
  let wins = 0;
  let losses = 0;
  let draws = 0;
  let netProfit = 0;

  const mapByAsset = new Map<string, MhiPerformanceBucket>();
  const mapByMarketCategory = new Map<string, MhiPerformanceBucket>();
  const mapByExpiration = new Map<string, MhiPerformanceBucket>();
  const mapByTimeframe = new Map<string, MhiPerformanceBucket>();
  const mapBySequence = new Map<string, MhiPerformanceBucket>();

  const bump = (
    map: Map<string, MhiPerformanceBucket>,
    key: string,
    row: { executed: number; outcome: string; profit: number },
  ) => {
    let b = map.get(key);
    if (!b) {
      b = {
        key,
        opportunities: 0,
        executedTrades: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        winRatePercent: null,
        netProfit: 0,
      };
      map.set(key, b);
    }
    b.opportunities += 1;
    if (row.executed === 1) b.executedTrades += 1;
    if (row.outcome === 'WIN') {
      b.wins += 1;
      b.netProfit += row.profit;
    } else if (row.outcome === 'LOSS') {
      b.losses += 1;
      b.netProfit += row.profit;
    } else if (row.outcome === 'EQUAL') {
      b.draws += 1;
    }
  };

  for (const r of rows) {
    opportunitiesIdentified += 1;
    if (r.executed === 1) executedTrades += 1;
    if (r.outcome === 'WIN') {
      wins += 1;
      netProfit += r.profit;
    } else if (r.outcome === 'LOSS') {
      losses += 1;
      netProfit += r.profit;
    } else if (r.outcome === 'EQUAL') {
      draws += 1;
    }

    bump(mapByAsset, r.asset, r);
    const cat = r.market_category || (r.asset.endsWith('-OTC') ? 'OTC' : 'MERCADO_ABERTO');
    bump(mapByMarketCategory, cat, r);
    const exp = `${r.duration_minutes || 1}m`;
    bump(mapByExpiration, exp, r);
    bump(mapByTimeframe, formatMhiTimeframeKey(r.timeframe_seconds), r);
    bump(mapBySequence, r.sequence_tag, r);
  }

  const finalize = (map: Map<string, MhiPerformanceBucket>): MhiPerformanceBucket[] =>
    Array.from(map.values())
      .map((b) => {
        const decided = b.wins + b.losses;
        return {
          ...b,
          winRatePercent: decided > 0 ? Number(((b.wins / decided) * 100).toFixed(1)) : null,
          netProfit: Number(b.netProfit.toFixed(2)),
        };
      })
      .sort((a, b) => b.executedTrades - a.executedTrades || b.opportunities - a.opportunities);

  const decidedTotal = wins + losses;
  return {
    opportunitiesIdentified,
    executedTrades,
    wins,
    losses,
    draws,
    winRatePercent: decidedTotal > 0 ? Number(((wins / decidedTotal) * 100).toFixed(1)) : null,
    netProfit: Number(netProfit.toFixed(2)),
    byAsset: finalize(mapByAsset),
    byMarketCategory: finalize(mapByMarketCategory),
    byExpiration: finalize(mapByExpiration),
    byTimeframe: finalize(mapByTimeframe),
    bySequence: finalize(mapBySequence),
  };
}

export function saveBacktestReport(userKey: string, report: BacktestReport): void {
  const stmt = db.prepare(`
    INSERT INTO backtest_reports (
      id, user_key, asset, timeframe_seconds, duration_minutes, report_json, generated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      report_json = excluded.report_json,
      generated_at = excluded.generated_at
  `);
  stmt.run(
    report.id,
    userKey,
    report.asset,
    report.timeframeSeconds,
    report.durationMinutes,
    JSON.stringify(report),
    report.generatedAt,
  );
}

export function getLatestBacktestReport(userKey: string): BacktestReport | null {
  const stmt = db.prepare(`
    SELECT report_json
    FROM backtest_reports
    WHERE user_key = ?
    ORDER BY generated_at DESC
    LIMIT 1
  `);
  const row = stmt.get(userKey) as { report_json: string } | undefined;
  if (!row?.report_json) return null;
  try {
    return JSON.parse(row.report_json) as BacktestReport;
  } catch {
    return null;
  }
}

export function getEmpiricalTradeCounts(params: {
  userKey: string;
  market: MarketType;
  asset: string;
  timeframeSeconds: number;
  durationMinutes?: number | null;
  strategyId?: string | null;
}): { wins: number; losses: number; draws: number } {
  const { userKey, market, asset, timeframeSeconds, durationMinutes, strategyId } = params;
  if (market === 'FOREX') {
    const stmt = db.prepare(`
      SELECT status, realized_pnl
      FROM forex_positions
      WHERE user_key = ?
        AND asset = ?
        AND status IN ('CLOSED_TP', 'CLOSED_SL', 'CLOSED_MANUAL', 'CLOSED_AUTO')
        AND (timeframe_seconds IS NULL OR timeframe_seconds = ?)
    `);
    const rows = stmt.all(userKey, asset, timeframeSeconds) as Array<{
      status: string;
      realized_pnl: number;
    }>;
    let wins = 0;
    let losses = 0;
    let draws = 0;
    for (const r of rows) {
      if (r.realized_pnl > 0) wins += 1;
      else if (r.realized_pnl < 0) losses += 1;
      else draws += 1;
    }
    return { wins, losses, draws };
  }

  // Binary Options: only settled trades with verifiable broker outcome matching asset, timeframe, expiration and strategy
  const stmt = db.prepare(`
    SELECT
      t.status AS status,
      COALESCE(t.timeframe_seconds, om.timeframe_seconds, ah.timeframe_seconds) AS eff_tf,
      COALESCE(t.strategy_id, om.strategy_id) AS eff_strategy
    FROM trades t
    LEFT JOIN operational_memory om ON om.trade_id = t.id
    LEFT JOIN analysis_history ah ON ah.trade_id = t.id
    WHERE t.user_key = ?
      AND t.asset = ?
      AND t.status IN ('WIN', 'LOSS', 'EQUAL')
      AND (? IS NULL OR t.duration_minutes = ?)
  `);
  const dur = durationMinutes ?? null;
  const rows = stmt.all(userKey, asset, dur, dur) as Array<{
    status: string;
    eff_tf: number | null;
    eff_strategy: string | null;
  }>;

  let wins = 0;
  let losses = 0;
  let draws = 0;
  for (const r of rows) {
    if (r.eff_tf !== null && r.eff_tf !== undefined && r.eff_tf !== timeframeSeconds) {
      continue;
    }
    if (strategyId && r.eff_strategy && r.eff_strategy !== strategyId && strategyId !== 'AUTO') {
      continue;
    }
    if (r.status === 'WIN') wins += 1;
    else if (r.status === 'LOSS') losses += 1;
    else if (r.status === 'EQUAL') draws += 1;
  }
  return { wins, losses, draws };
}

export function getVerifiedEmpiricalStats(params: {
  userKey: string;
  market: MarketType;
  asset: string;
  timeframeSeconds: number;
  durationMinutes?: number | null;
  strategyId?: string | null;
  strategyLabel?: string;
  minRequiredSample?: number;
}): EmpiricalValidityStats {
  const counts = getEmpiricalTradeCounts(params);
  return computeEmpiricalValidityStats({
    market: params.market,
    asset: params.asset,
    timeframeSeconds: params.timeframeSeconds,
    durationMinutes: params.market === 'FOREX' ? null : (params.durationMinutes ?? null),
    strategyLabel:
      params.strategyLabel ||
      (params.market === 'FOREX' ? 'SMC & Wyckoff' : 'A Lógica do Preço'),
    wins: counts.wins,
    losses: counts.losses,
    draws: counts.draws,
    minRequiredSample: params.minRequiredSample,
  });
}

export function upsertCatalogEntries(userKey: string, entries: CatalogEntry[]): void {
  if (!entries.length) return;
  const stmt = db.prepare(`
    INSERT INTO strategy_catalog (
      id, user_key, strategy_id, strategy_name, asset, market_category,
      timeframe_seconds, duration_minutes, candle_time, category, pattern_or_event,
      direction, decision, accepted, confidence_score, reason,
      flow_summary, lot_summary, strength_summary, defense_summary,
      breakout_summary, reversal_summary, sequence_summary, metadata_json, recorded_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_key, strategy_id, asset, market_category, timeframe_seconds, duration_minutes, candle_time, category)
    DO UPDATE SET
      strategy_name = excluded.strategy_name,
      pattern_or_event = excluded.pattern_or_event,
      direction = excluded.direction,
      decision = excluded.decision,
      accepted = excluded.accepted,
      confidence_score = excluded.confidence_score,
      reason = excluded.reason,
      flow_summary = excluded.flow_summary,
      lot_summary = excluded.lot_summary,
      strength_summary = excluded.strength_summary,
      defense_summary = excluded.defense_summary,
      breakout_summary = excluded.breakout_summary,
      reversal_summary = excluded.reversal_summary,
      sequence_summary = excluded.sequence_summary,
      metadata_json = excluded.metadata_json,
      recorded_at = excluded.recorded_at
  `);

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const entry of entries) {
      stmt.run(
        entry.id,
        userKey,
        entry.strategyId,
        entry.strategyName,
        entry.asset,
        entry.marketCategory,
        entry.timeframeSeconds,
        entry.durationMinutes,
        entry.candleTime,
        entry.category,
        entry.patternOrEvent,
        entry.direction,
        entry.decision,
        entry.accepted ? 1 : 0,
        entry.confidenceScore,
        entry.reason,
        entry.flowSummary ?? null,
        entry.lotSummary ?? null,
        entry.strengthSummary ?? null,
        entry.defenseSummary ?? null,
        entry.breakoutSummary ?? null,
        entry.reversalSummary ?? null,
        entry.sequenceSummary ?? null,
        entry.metadata ? JSON.stringify(entry.metadata) : null,
        entry.recordedAt,
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function listCatalogEntries(
  userKey: string,
  filters?: {
    strategyId?: string;
    asset?: string;
    marketCategory?: MarketCategory;
    timeframeSeconds?: number;
    category?: CatalogCategory;
    limit?: number;
  },
): CatalogEntry[] {
  const limit = Math.max(1, Math.min(500, filters?.limit ?? 120));
  const stmt = db.prepare(`
    SELECT * FROM strategy_catalog
    WHERE user_key = ?
      AND (? IS NULL OR strategy_id = ?)
      AND (? IS NULL OR asset = ?)
      AND (? IS NULL OR market_category = ?)
      AND (? IS NULL OR timeframe_seconds = ?)
      AND (? IS NULL OR category = ?)
    ORDER BY recorded_at DESC, candle_time DESC
    LIMIT ?
  `);
  const sId = filters?.strategyId ?? null;
  const asset = filters?.asset ?? null;
  const mCat = filters?.marketCategory ?? null;
  const tf = filters?.timeframeSeconds ?? null;
  const cat = filters?.category ?? null;
  const rows = stmt.all(userKey, sId, sId, asset, asset, mCat, mCat, tf, tf, cat, cat, limit) as Array<{
    id: string;
    strategy_id: string;
    strategy_name: string;
    asset: string;
    market_category: MarketCategory;
    timeframe_seconds: number;
    duration_minutes: number;
    candle_time: number;
    category: CatalogCategory;
    pattern_or_event: string;
    direction: TradeDirection;
    decision: TradeDirection;
    accepted: number;
    confidence_score: number;
    reason: string;
    flow_summary: string | null;
    lot_summary: string | null;
    strength_summary: string | null;
    defense_summary: string | null;
    breakout_summary: string | null;
    reversal_summary: string | null;
    sequence_summary: string | null;
    metadata_json: string | null;
    recorded_at: number;
  }>;

  return rows.map((r) => {
    let metadata: Record<string, unknown> | undefined;
    if (r.metadata_json) {
      try {
        metadata = JSON.parse(r.metadata_json) as Record<string, unknown>;
      } catch {
        metadata = undefined;
      }
    }
    return {
      id: r.id,
      strategyId: r.strategy_id,
      strategyName: r.strategy_name,
      asset: r.asset,
      marketCategory: r.market_category,
      timeframeSeconds: r.timeframe_seconds,
      durationMinutes: r.duration_minutes,
      candleTime: r.candle_time,
      category: r.category,
      patternOrEvent: r.pattern_or_event,
      direction: r.direction,
      decision: r.decision,
      accepted: r.accepted === 1,
      confidenceScore: r.confidence_score,
      reason: r.reason,
      flowSummary: r.flow_summary ?? undefined,
      lotSummary: r.lot_summary ?? undefined,
      strengthSummary: r.strength_summary ?? undefined,
      defenseSummary: r.defense_summary ?? undefined,
      breakoutSummary: r.breakout_summary ?? undefined,
      reversalSummary: r.reversal_summary ?? undefined,
      sequenceSummary: r.sequence_summary ?? undefined,
      metadata,
      recordedAt: r.recorded_at,
    };
  });
}

export function getCatalogSummary(
  userKey: string,
  filters?: { marketCategory?: MarketCategory; timeframeSeconds?: number },
): CatalogStrategySummary[] {
  const mCat = filters?.marketCategory ?? null;
  const tf = filters?.timeframeSeconds ?? null;

  const catalogRows = db
    .prepare(`
      SELECT
        strategy_id,
        MAX(strategy_name) AS strategy_name,
        market_category,
        COUNT(*) AS total_cataloged,
        SUM(CASE WHEN accepted = 1 THEN 1 ELSE 0 END) AS accepted_count,
        SUM(CASE WHEN accepted = 0 THEN 1 ELSE 0 END) AS rejected_count,
        SUM(CASE WHEN category = 'PADRAO' OR category = 'SEQUENCIA_VELAS' THEN 1 ELSE 0 END) AS patterns_count,
        SUM(CASE WHEN category = 'ROMPIMENTO' THEN 1 ELSE 0 END) AS breakouts_count,
        SUM(CASE WHEN category = 'REVERSAO' THEN 1 ELSE 0 END) AS reversals_count,
        SUM(CASE WHEN category = 'LOTE' THEN 1 ELSE 0 END) AS lots_count,
        AVG(confidence_score) AS avg_score,
        MAX(recorded_at) AS last_seen_at
      FROM strategy_catalog
      WHERE user_key = ?
        AND (? IS NULL OR market_category = ?)
        AND (? IS NULL OR timeframe_seconds = ?)
      GROUP BY strategy_id, market_category
      ORDER BY last_seen_at DESC
    `)
    .all(userKey, mCat, mCat, tf, tf) as Array<{
    strategy_id: string;
    strategy_name: string;
    market_category: MarketCategory;
    total_cataloged: number;
    accepted_count: number;
    rejected_count: number;
    patterns_count: number;
    breakouts_count: number;
    reversals_count: number;
    lots_count: number;
    avg_score: number;
    last_seen_at: number;
  }>;

  const tradeRows = db
    .prepare(`
      SELECT
        COALESCE(strategy_id, 'CENTRAL_MULTI') AS strategy_id,
        COALESCE(MAX(strategy_name), COALESCE(strategy_id, 'Central Multi-Estratégias')) AS strategy_name,
        COALESCE(market_category, CASE WHEN UPPER(asset) LIKE '%-OTC%' OR UPPER(asset) LIKE '%OTC%' THEN 'OTC' ELSE 'MERCADO_ABERTO' END) AS market_category,
        COUNT(*) AS executed_trades,
        SUM(CASE WHEN status = 'WIN' THEN 1 ELSE 0 END) AS wins,
        SUM(CASE WHEN status = 'LOSS' THEN 1 ELSE 0 END) AS losses,
        SUM(CASE WHEN status = 'EQUAL' THEN 1 ELSE 0 END) AS draws,
        SUM(profit) AS net_profit,
        MAX(opened_at) AS last_trade_at
      FROM trades
      WHERE user_key = ?
        AND status IN ('WIN', 'LOSS', 'EQUAL')
        AND (? IS NULL OR timeframe_seconds = ?)
      GROUP BY COALESCE(strategy_id, 'CENTRAL_MULTI'),
               COALESCE(market_category, CASE WHEN UPPER(asset) LIKE '%-OTC%' OR UPPER(asset) LIKE '%OTC%' THEN 'OTC' ELSE 'MERCADO_ABERTO' END)
    `)
    .all(userKey, tf, tf) as Array<{
    strategy_id: string;
    strategy_name: string;
    market_category: MarketCategory;
    executed_trades: number;
    wins: number;
    losses: number;
    draws: number;
    net_profit: number;
    last_trade_at: number;
  }>;

  const merged = new Map<string, CatalogStrategySummary>();
  for (const c of catalogRows) {
    const key = `${c.strategy_id}::${c.market_category}`;
    merged.set(key, {
      strategyId: c.strategy_id,
      strategyName: c.strategy_name,
      marketCategory: c.market_category,
      totalCataloged: Number(c.total_cataloged) || 0,
      acceptedCount: Number(c.accepted_count) || 0,
      rejectedCount: Number(c.rejected_count) || 0,
      patternsCount: Number(c.patterns_count) || 0,
      breakoutsCount: Number(c.breakouts_count) || 0,
      reversalsCount: Number(c.reversals_count) || 0,
      lotsCount: Number(c.lots_count) || 0,
      executedTrades: 0,
      wins: 0,
      losses: 0,
      draws: 0,
      winRatePercent: 0,
      netProfit: 0,
      avgScore: Math.round(Number(c.avg_score) || 0),
      lastSeenAt: Number(c.last_seen_at) || 0,
    });
  }

  for (const t of tradeRows) {
    if (mCat && t.market_category !== mCat) continue;
    const key = `${t.strategy_id}::${t.market_category}`;
    const existing = merged.get(key) ?? {
      strategyId: t.strategy_id,
      strategyName: t.strategy_name,
      marketCategory: t.market_category,
      totalCataloged: 0,
      acceptedCount: 0,
      rejectedCount: 0,
      patternsCount: 0,
      breakoutsCount: 0,
      reversalsCount: 0,
      lotsCount: 0,
      executedTrades: 0,
      wins: 0,
      losses: 0,
      draws: 0,
      winRatePercent: 0,
      netProfit: 0,
      avgScore: 0,
      lastSeenAt: 0,
    };
    existing.executedTrades = Number(t.executed_trades) || 0;
    existing.wins = Number(t.wins) || 0;
    existing.losses = Number(t.losses) || 0;
    existing.draws = Number(t.draws) || 0;
    const decisive = existing.wins + existing.losses;
    existing.winRatePercent = decisive > 0 ? Number(((existing.wins / decisive) * 100).toFixed(1)) : 0;
    existing.netProfit = Number((Number(t.net_profit) || 0).toFixed(2));
    existing.lastSeenAt = Math.max(existing.lastSeenAt, Number(t.last_trade_at) || 0);
    merged.set(key, existing);
  }

  return Array.from(merged.values()).sort(
    (a, b) => b.executedTrades - a.executedTrades || b.totalCataloged - a.totalCataloged || b.lastSeenAt - a.lastSeenAt,
  );
}

export function clearUserEngineDataForTest(userKey: string): void {
  for (const table of [
    'strategy_catalog',
    'trades',
    'blocked_operations',
    'analysis_history',
    'operational_memory',
    'event_logs',
    'mhi_telemetry',
    'bot_configs',
  ]) {
    db.prepare(`DELETE FROM ${table} WHERE user_key = ?`).run(userKey);
  }
}







