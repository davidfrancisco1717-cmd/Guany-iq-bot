import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeMarketType } from '../../shared/market.ts';
import { resolvePrimaryStrategyId } from '../../shared/types.ts';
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
  MarketSeparatedStat,
  MarketType,
  MajorityConfluenceSnapshot,
  MajorityDirection,
  MajorityStatBucket,
  MajorityVoteLearningStats,
  MhiCycleCandle,
  MhiPerformanceBucket,
  MhiStats,
  OperationalMemoryEntry,
  PatternPerformanceStat,
  PriceActionLearningStat,
  ReconciliationStatus,
  RejectionCategory,
  StrategyPerformanceMetric,
  TradeConfigSnapshot,
  TradeDirection,
  TradeExecutionState,
  TradeRecord,
  TradeSyncEvent,
  TradingKnowledgeCategory,
  TradingKnowledgeEntry,
} from '../../shared/types.ts';
import { computeEmpiricalValidityStats } from '../engine/TechnicalScoringEngine.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'guany.db');
export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA temp_store = MEMORY;
  PRAGMA cache_size = -16000;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS app_secrets (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    user_key TEXT PRIMARY KEY,
    user_email TEXT NOT NULL,
    user_name TEXT NOT NULL,
    broker TEXT NOT NULL DEFAULT 'IQ_OPTION',
    account_status TEXT NOT NULL DEFAULT 'ACTIVE',
    permissions_json TEXT NOT NULL DEFAULT '["trader"]',
    profile_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
`);

let masterSecret: string;
try {
  const secretRow = db.prepare('SELECT value FROM app_secrets WHERE key = ?').get('master_encryption_secret') as { value: string } | undefined;
  if (secretRow && secretRow.value) {
    masterSecret = secretRow.value;
  } else {
    masterSecret = process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
      ? process.env.SESSION_SECRET
      : crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT OR REPLACE INTO app_secrets (key, value) VALUES (?, ?)').run('master_encryption_secret', masterSecret);
  }
} catch {
  masterSecret = process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');
}
const ENCRYPTION_KEY = crypto.createHash('sha256').update(masterSecret).digest();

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

  CREATE TABLE IF NOT EXISTS majority_vote_decisions (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    account_mode TEXT NOT NULL,
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    candle_time INTEGER NOT NULL,
    majority_direction TEXT NOT NULL,
    call_votes INTEGER NOT NULL,
    put_votes INTEGER NOT NULL,
    hold_count INTEGER NOT NULL,
    total_valid_votes INTEGER NOT NULL,
    final_score REAL NOT NULL,
    authorized INTEGER NOT NULL DEFAULT 0,
    decision_reason TEXT NOT NULL,
    agreeing_strategies_json TEXT NOT NULL,
    contrary_criteria_json TEXT NOT NULL,
    moving_average_votes_json TEXT NOT NULL,
    trade_id TEXT,
    outcome TEXT NOT NULL DEFAULT 'NOT_EXECUTED',
    profit REAL NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    settled_at INTEGER
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_majority_unique_candle
    ON majority_vote_decisions(user_key, account_mode, asset, timeframe_seconds, candle_time);
  CREATE INDEX IF NOT EXISTS idx_majority_user_created
    ON majority_vote_decisions(user_key, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_majority_trade_id
    ON majority_vote_decisions(trade_id);

  CREATE TABLE IF NOT EXISTS trading_knowledge (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    category TEXT NOT NULL,
    strategy_id TEXT NOT NULL,
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL DEFAULT 60,
    context TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    direction TEXT,
    outcome TEXT,
    trade_id TEXT,
    source TEXT NOT NULL DEFAULT 'USER',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_trading_knowledge_user_created
    ON trading_knowledge(user_key, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_trading_knowledge_lookup
    ON trading_knowledge(user_key, strategy_id, asset, timeframe_seconds);

  CREATE TABLE IF NOT EXISTS sr_zones (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    zone_key TEXT NOT NULL,
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    timeframe_source TEXT NOT NULL,
    zone_type TEXT NOT NULL,
    region_low REAL NOT NULL,
    region_high REAL NOT NULL,
    center_price REAL NOT NULL,
    touches INTEGER NOT NULL DEFAULT 0,
    rejections INTEGER NOT NULL DEFAULT 0,
    breakouts INTEGER NOT NULL DEFAULT 0,
    pullbacks INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0,
    losses INTEGER NOT NULL DEFAULT 0,
    draws INTEGER NOT NULL DEFAULT 0,
    last_outcome TEXT,
    last_breakout_loss_at INTEGER,
    opportunity_type TEXT,
    entry_mode TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(user_key, zone_key, timeframe_seconds)
  );

  CREATE INDEX IF NOT EXISTS idx_sr_zones_lookup
    ON sr_zones(user_key, asset, timeframe_seconds, updated_at DESC);

  CREATE TABLE IF NOT EXISTS sr_zone_events (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    zone_key TEXT NOT NULL,
    trade_id TEXT,
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    zone_type TEXT NOT NULL,
    timeframe_source TEXT NOT NULL,
    opportunity_type TEXT NOT NULL,
    entry_mode TEXT,
    direction TEXT NOT NULL,
    region_low REAL NOT NULL,
    region_high REAL NOT NULL,
    touches INTEGER NOT NULL DEFAULT 0,
    rejections INTEGER NOT NULL DEFAULT 0,
    breakouts INTEGER NOT NULL DEFAULT 0,
    pullbacks INTEGER NOT NULL DEFAULT 0,
    outcome TEXT,
    profit REAL,
    candle_time INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sr_zone_events_trade
    ON sr_zone_events(trade_id);
  CREATE INDEX IF NOT EXISTS idx_sr_zone_events_lookup
    ON sr_zone_events(user_key, asset, timeframe_seconds, created_at DESC);

  CREATE TABLE IF NOT EXISTS sr_scenario_memory (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    market_category TEXT NOT NULL,
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    zone_key TEXT,
    zone_type TEXT,
    touch_number INTEGER NOT NULL DEFAULT 0,
    zone_health_state TEXT,
    pattern_tag TEXT NOT NULL DEFAULT 'SEM_PADRAO',
    decision_classification TEXT NOT NULL,
    strategy_id TEXT NOT NULL DEFAULT 'SUPORTE_RESISTENCIA',
    hour_utc INTEGER NOT NULL DEFAULT 0,
    executed INTEGER NOT NULL DEFAULT 0,
    trade_id TEXT,
    outcome TEXT NOT NULL DEFAULT 'NAO_EXECUTADA',
    profit REAL NOT NULL DEFAULT 0,
    validation_status TEXT NOT NULL DEFAULT 'EXPERIMENTAL',
    evidence_json TEXT,
    candle_time INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(user_key, asset, timeframe_seconds, candle_time, decision_classification, pattern_tag)
  );

  CREATE INDEX IF NOT EXISTS idx_sr_scenario_lookup
    ON sr_scenario_memory(user_key, market_category, asset, timeframe_seconds, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sr_scenario_trade
    ON sr_scenario_memory(trade_id);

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

  CREATE TABLE IF NOT EXISTS market_separated_knowledge (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    market_category TEXT NOT NULL,
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    strategy_id TEXT NOT NULL,
    indicator_or_pattern_tag TEXT NOT NULL,
    validation_status TEXT NOT NULL DEFAULT 'EXPERIMENTAL',
    observations_count INTEGER NOT NULL DEFAULT 0,
    executed_trades INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0,
    losses INTEGER NOT NULL DEFAULT 0,
    draws INTEGER NOT NULL DEFAULT 0,
    net_profit REAL NOT NULL DEFAULT 0,
    last_context_summary TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(user_key, market_category, asset, timeframe_seconds, strategy_id, indicator_or_pattern_tag)
  );
  CREATE INDEX IF NOT EXISTS idx_msk_user_market
    ON market_separated_knowledge(user_key, market_category, updated_at DESC);

  CREATE TABLE IF NOT EXISTS market_separated_trade_links (
    trade_id TEXT NOT NULL,
    user_key TEXT NOT NULL,
    market_category TEXT NOT NULL,
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    strategy_id TEXT NOT NULL,
    indicator_or_pattern_tag TEXT NOT NULL,
    settled_outcome TEXT,
    settled_profit REAL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (trade_id, indicator_or_pattern_tag)
  );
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
  'ALTER TABLE trades ADD COLUMN broker TEXT',
  'ALTER TABLE trades ADD COLUMN config_snapshot_json TEXT',
  'ALTER TABLE trades ADD COLUMN sync_history_json TEXT',
  'ALTER TABLE trades ADD COLUMN reconciliation_status TEXT',
  'ALTER TABLE forex_positions ADD COLUMN timeframe_seconds INTEGER',
  'ALTER TABLE forex_positions ADD COLUMN strategy_id TEXT',
  'ALTER TABLE analysis_history ADD COLUMN signal_id TEXT',
  'ALTER TABLE mhi_telemetry ADD COLUMN market_category TEXT',
  "ALTER TABLE sr_zones ADD COLUMN market_condition TEXT NOT NULL DEFAULT 'LATERALIZADO'",
  "ALTER TABLE sr_zones ADD COLUMN touch_distances_json TEXT NOT NULL DEFAULT '[]'",
  "ALTER TABLE sr_zones ADD COLUMN touch_reactions_json TEXT NOT NULL DEFAULT '[]'",
  'ALTER TABLE sr_zones ADD COLUMN fourth_touch_observations INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE sr_zones ADD COLUMN fourth_touch_breakouts INTEGER NOT NULL DEFAULT 0',
  "ALTER TABLE sr_zone_events ADD COLUMN market_condition TEXT NOT NULL DEFAULT 'LATERALIZADO'",
  'ALTER TABLE sr_zone_events ADD COLUMN touch_number INTEGER NOT NULL DEFAULT 0',
  "ALTER TABLE sr_zone_events ADD COLUMN touch_distances_json TEXT NOT NULL DEFAULT '[]'",
  "ALTER TABLE sr_zone_events ADD COLUMN touch_reactions_json TEXT NOT NULL DEFAULT '[]'",
  'ALTER TABLE sr_zone_events ADD COLUMN candle_note TEXT',
  'ALTER TABLE sr_zone_events ADD COLUMN fourth_touch_broke_out INTEGER',
  'ALTER TABLE mhi_telemetry ADD COLUMN duration_minutes INTEGER DEFAULT 1',
  'ALTER TABLE mhi_telemetry ADD COLUMN quadrant_label TEXT',
  'ALTER TABLE mhi_telemetry ADD COLUMN reference_candles_json TEXT',
  'ALTER TABLE mhi_telemetry ADD COLUMN green_count INTEGER DEFAULT 0',
  'ALTER TABLE mhi_telemetry ADD COLUMN red_count INTEGER DEFAULT 0',
  'ALTER TABLE mhi_telemetry ADD COLUMN neutral_count INTEGER DEFAULT 0',
  'ALTER TABLE mhi_telemetry ADD COLUMN minority_color TEXT',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_trades_client_order_key ON trades(client_order_key) WHERE client_order_key IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS idx_trades_signal_id ON trades(signal_id) WHERE signal_id IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS idx_trades_user_broker_order ON trades(user_key, broker_order_id) WHERE broker_order_id IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS idx_trades_user_broker_pos ON trades(user_key, broker_position_id) WHERE broker_position_id IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS idx_trades_user_status ON trades(user_key, status)',
]) {
  try {
    db.exec(ddl);
  } catch {
    // Column or index already exists
  }
}

db.exec(`
  CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at INTEGER NOT NULL
  );
`);

// One-time migration: old SettingsModal silently stored stakeAmount * maxConcurrentTrades (e.g. 2 * 2 = 4)
// in bot_configs.maxExposureAmount before any user-facing field existed. Reset those legacy hidden caps to 0 once.
try {
  const alreadyApplied = db
    .prepare('SELECT 1 FROM schema_migrations WHERE name = ?')
    .get('reset_legacy_hidden_max_exposure_v1');
  if (!alreadyApplied) {
    const rows = db.prepare('SELECT user_key, config_json FROM bot_configs').all() as Array<{
      user_key: string;
      config_json: string;
    }>;
    const updStmt = db.prepare('UPDATE bot_configs SET config_json = ?, updated_at = ? WHERE user_key = ?');
    const now = Date.now();
    for (const r of rows) {
      try {
        const parsed = JSON.parse(r.config_json) as Record<string, unknown>;
        if (typeof parsed.maxExposureAmount === 'number' && parsed.maxExposureAmount > 0) {
          parsed.maxExposureAmount = 0;
          updStmt.run(JSON.stringify(parsed), now, r.user_key);
        }
      } catch {
        // Ignore malformed legacy row
      }
    }
    db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(
      'reset_legacy_hidden_max_exposure_v1',
      now,
    );
  }
} catch {
  // Ignore migration errors on fresh initialization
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
  maxExposureAmount: 0,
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

  const userStmt = db.prepare(`
    INSERT INTO users (user_key, user_email, user_name, broker, account_status, permissions_json, profile_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'ACTIVE', '["trader"]', '{}', ?, ?)
    ON CONFLICT(user_key) DO UPDATE SET
      user_email = excluded.user_email,
      user_name = excluded.user_name,
      broker = excluded.broker,
      updated_at = excluded.updated_at
  `);
  userStmt.run(params.userKey, params.userEmail, params.userName, params.broker, now, now);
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
    const rawDuration = Number(parsed.durationMinutes);
    const normalizedDuration =
      Number.isFinite(rawDuration) && rawDuration > 0
        ? rawDuration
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
    const assetSelectionMode =
      parsed.assetSelectionMode === 'MANUAL' || parsed.assetSelectionMode === 'AUTO'
        ? parsed.assetSelectionMode
        : DEFAULT_BOT_CONFIG.assetSelectionMode ?? 'AUTO';
    const preferredStrategy =
      typeof parsed.preferredStrategy === 'string' && parsed.preferredStrategy.trim()
        ? (parsed.preferredStrategy as BotConfig['preferredStrategy'])
        : DEFAULT_BOT_CONFIG.preferredStrategy ?? 'AUTO';
    const enabledStrategies = Array.isArray(parsed.enabledStrategies)
      ? Array.from(
          new Set(
            parsed.enabledStrategies.filter(
              (s): s is ConcreteStrategyId => typeof s === 'string' && s.trim().length > 0,
            ),
          ),
        )
      : undefined;
    const rawMaxExposure = Number(parsed.maxExposureAmount);
    const maxExposureAmount =
      parsed.maxExposureAmount !== null &&
      parsed.maxExposureAmount !== undefined &&
      Number.isFinite(rawMaxExposure) &&
      rawMaxExposure > 0
        ? Number(rawMaxExposure.toFixed(2))
        : 0;
    return {
      ...DEFAULT_BOT_CONFIG,
      ...parsed,
      preferredStrategy,
      assetSelectionMode,
      ...(enabledStrategies !== undefined ? { enabledStrategies } : {}),
      allowedMarketCategories: normalizeAllowedMarketFilter(parsed.allowedMarketCategories),
      referenceBalance,
      maxExposureAmount,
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

interface TradeSqlRow {
  id: string;
  signal_id?: string | null;
  broker?: BrokerId | null;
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
  config_snapshot_json?: string | null;
  sync_history_json?: string | null;
  reconciliation_status?: ReconciliationStatus | null;
  opened_at: number;
  closed_at: number | null;
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapTradeRow(r: TradeSqlRow): TradeRecord {
  return {
    id: r.id,
    signalId: r.signal_id ?? null,
    broker: r.broker ?? null,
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
    confirmedIndicators: safeParseJson<string[]>(r.indicators_json, []),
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
    configSnapshot: safeParseJson<TradeConfigSnapshot | null>(r.config_snapshot_json, null),
    syncHistory: safeParseJson<TradeSyncEvent[]>(r.sync_history_json, []),
    reconciliationStatus: r.reconciliation_status ?? null,
    openedAt: r.opened_at,
    closedAt: r.closed_at,
  };
}

export function getTradeById(tradeId: string): TradeRecord | null {
  const row = db.prepare('SELECT * FROM trades WHERE id = ? LIMIT 1').get(tradeId) as TradeSqlRow | undefined;
  return row ? mapTradeRow(row) : null;
}

export function appendTradeSyncEvent(tradeId: string, event: TradeSyncEvent): void {
  const existing = db
    .prepare('SELECT sync_history_json FROM trades WHERE id = ? LIMIT 1')
    .get(tradeId) as { sync_history_json?: string | null } | undefined;
  if (!existing) return;
  const history = safeParseJson<TradeSyncEvent[]>(existing.sync_history_json, []);
  history.push(event);
  // Keep latest 50 transitions per trade to prevent unbounded row growth
  const trimmed = history.length > 50 ? history.slice(history.length - 50) : history;
  db.prepare('UPDATE trades SET sync_history_json = ? WHERE id = ?').run(JSON.stringify(trimmed), tradeId);
}

export function insertTrade(userKey: string, trade: TradeRecord): void {
  const cleanBrokerOrderId = trade.brokerOrderId ? String(trade.brokerOrderId).replace(/^#/, '').trim() : '';
  const cleanBrokerPosId = trade.brokerPositionId ? String(trade.brokerPositionId).replace(/^#/, '').trim() : '';
  if (cleanBrokerOrderId && findTradeByBrokerId(userKey, cleanBrokerOrderId)) {
    return;
  }
  if (cleanBrokerPosId && findTradeByBrokerId(userKey, cleanBrokerPosId)) {
    return;
  }
  const executionState = trade.executionState ?? inferExecutionStateFromStatus(trade.status);
  const marketCategory = trade.marketCategory ?? inferMarketCategoryFromAsset(trade.asset);
  const stmt = db.prepare(`
    INSERT INTO trades (
      id, user_key, signal_id, broker, broker_order_id, broker_position_id, client_order_key, modality,
      market_category, gale_level, execution_state,
      asset, direction, amount, duration_minutes, timeframe_seconds, strategy_id, strategy_name,
      account_mode, entry_price, close_price, status, profit, payout_amount, payout_percent,
      confidence_score, indicators_json, rejection_reason, rejection_category, raw_broker_response,
      balance_before, balance_after, expected_expires_at, reconciliation_note,
      config_snapshot_json, sync_history_json, reconciliation_status, opened_at, closed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    trade.id,
    userKey,
    trade.signalId ?? null,
    trade.broker ?? null,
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
    trade.configSnapshot ? JSON.stringify(trade.configSnapshot) : null,
    JSON.stringify(trade.syncHistory ?? []),
    trade.reconciliationStatus ?? null,
    trade.openedAt,
    trade.closedAt,
  );
}

export function updateTradeExecution(tradeId: string, updates: {
  broker?: BrokerId | null;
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
  reconciliationStatus?: ReconciliationStatus | null;
  rejectionReason?: string | null;
  rejectionCategory?: RejectionCategory | null;
  rawBrokerResponse?: string | null;
  closedAt?: number | null;
  syncEvent?: TradeSyncEvent;
}): void {
  const stmt = db.prepare(`
    UPDATE trades
    SET
      broker = COALESCE(?, broker),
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
      reconciliation_status = COALESCE(?, reconciliation_status),
      rejection_reason = COALESCE(?, rejection_reason),
      rejection_category = COALESCE(?, rejection_category),
      raw_broker_response = COALESCE(?, raw_broker_response),
      closed_at = COALESCE(?, closed_at)
    WHERE id = ?
  `);
  stmt.run(
    updates.broker ?? null,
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
    updates.reconciliationStatus ?? null,
    updates.rejectionReason ?? null,
    updates.rejectionCategory ?? null,
    updates.rawBrokerResponse ?? null,
    updates.closedAt ?? null,
    tradeId,
  );
  if (updates.syncEvent) {
    appendTradeSyncEvent(tradeId, updates.syncEvent);
  }
}

export function updateTradeResult(tradeId: string, updates: {
  broker?: BrokerId | null;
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
  reconciliationStatus?: ReconciliationStatus | null;
  rejectionReason?: string | null;
  rejectionCategory?: RejectionCategory | null;
  rawBrokerResponse?: string | null;
  syncEvent?: TradeSyncEvent;
}): void {
  const nextExecutionState = updates.executionState ?? inferExecutionStateFromStatus(updates.status);
  const stmt = db.prepare(`
    UPDATE trades
    SET status = ?, profit = ?, payout_amount = COALESCE(?, payout_amount), close_price = ?, closed_at = ?,
        execution_state = ?,
        broker = COALESCE(?, broker),
        broker_order_id = COALESCE(?, broker_order_id),
        broker_position_id = COALESCE(?, broker_position_id),
        balance_after = COALESCE(?, balance_after),
        reconciliation_note = COALESCE(?, reconciliation_note),
        reconciliation_status = COALESCE(?, reconciliation_status),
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
    updates.broker ?? null,
    updates.brokerOrderId ?? null,
    updates.brokerPositionId ?? null,
    updates.balanceAfter ?? null,
    updates.reconciliationNote ?? null,
    updates.reconciliationStatus ?? null,
    updates.rejectionReason ?? null,
    updates.rejectionCategory ?? null,
    updates.rawBrokerResponse ?? null,
    tradeId,
  );
  if (updates.syncEvent) {
    appendTradeSyncEvent(tradeId, updates.syncEvent);
  }
}

export function listTrades(userKey: string, limit = 100): TradeRecord[] {
  const stmt = db.prepare(`
    SELECT * FROM trades WHERE user_key = ? ORDER BY opened_at DESC LIMIT ?
  `);
  const rows = stmt.all(userKey, limit) as unknown as TradeSqlRow[];
  return rows.map(mapTradeRow);
}

export function listActiveTrades(userKey: string, accountMode?: AccountMode): TradeRecord[] {
  if (accountMode) {
    const stmt = db.prepare(`
      SELECT * FROM trades
      WHERE user_key = ? AND account_mode = ?
        AND (status IN ('OPEN', 'PENDING', 'UNKNOWN') OR execution_state = 'RESULTADO_PENDENTE')
      ORDER BY opened_at DESC
    `);
    const rows = stmt.all(userKey, accountMode) as unknown as TradeSqlRow[];
    return rows.map(mapTradeRow);
  }
  const stmt = db.prepare(`
    SELECT * FROM trades
    WHERE user_key = ?
      AND (status IN ('OPEN', 'PENDING', 'UNKNOWN') OR execution_state = 'RESULTADO_PENDENTE')
    ORDER BY opened_at DESC
  `);
  const rows = stmt.all(userKey) as unknown as TradeSqlRow[];
  return rows.map(mapTradeRow);
}

export interface TradeListFilters {
  limit?: number;
  offset?: number;
  status?: 'ALL' | 'OPEN' | 'WIN' | 'LOSS' | 'EQUAL' | 'REJECTED' | 'UNKNOWN';
  accountMode?: AccountMode;
  strategyId?: string;
  search?: string;
}

function buildTradeWhereClause(userKey: string, filters?: TradeListFilters): {
  whereSql: string;
  params: Array<string | number>;
} {
  const clauses: string[] = ['user_key = ?'];
  const params: Array<string | number> = [userKey];

  if (filters?.accountMode) {
    clauses.push('account_mode = ?');
    params.push(filters.accountMode);
  }
  if (filters?.status && filters.status !== 'ALL') {
    if (filters.status === 'OPEN') {
      clauses.push("(status IN ('OPEN', 'PENDING', 'UNKNOWN') OR execution_state = 'RESULTADO_PENDENTE')");
    } else {
      clauses.push('status = ?');
      params.push(filters.status);
    }
  }
  if (filters?.strategyId && filters.strategyId !== 'ALL') {
    clauses.push('strategy_id = ?');
    params.push(filters.strategyId);
  }
  if (filters?.search && filters.search.trim()) {
    const q = `%${filters.search.trim().replace(/^#/, '')}%`;
    clauses.push('(asset LIKE ? OR broker_order_id LIKE ? OR broker_position_id LIKE ? OR strategy_name LIKE ? OR id LIKE ?)');
    params.push(q, q, q, q, q);
  }

  return {
    whereSql: clauses.join(' AND '),
    params,
  };
}

export function countTrades(userKey: string, filters?: TradeListFilters): number {
  const { whereSql, params } = buildTradeWhereClause(userKey, filters);
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM trades WHERE ${whereSql}`)
    .get(...params) as { cnt?: number } | undefined;
  return Number(row?.cnt ?? 0);
}

export function listTradesPaginated(
  userKey: string,
  filters?: TradeListFilters,
): { trades: TradeRecord[]; total: number } {
  const limit = Math.max(1, Math.min(500, Math.round(Number(filters?.limit ?? 100))));
  const offset = Math.max(0, Math.round(Number(filters?.offset ?? 0)));
  const { whereSql, params } = buildTradeWhereClause(userKey, filters);
  const total = countTrades(userKey, filters);
  const rows = db
    .prepare(`SELECT * FROM trades WHERE ${whereSql} ORDER BY opened_at DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset) as unknown as TradeSqlRow[];
  return {
    trades: rows.map(mapTradeRow),
    total,
  };
}

export function findTradeByBrokerId(userKey: string, brokerId: string): TradeRecord | null {
  const clean = String(brokerId).replace(/^#/, '').trim();
  if (!clean) return null;
  const row = db
    .prepare(
      `SELECT * FROM trades
       WHERE user_key = ? AND (broker_order_id = ? OR broker_order_id = ? OR broker_position_id = ? OR broker_position_id = ?)
       ORDER BY opened_at DESC LIMIT 1`,
    )
    .get(userKey, clean, `#${clean}`, clean, `#${clean}`) as TradeSqlRow | undefined;
  return row ? mapTradeRow(row) : null;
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
  PULLBACK: 'Pullback',
  SUPORTE_RESISTENCIA: 'Suporte e Resistência',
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

export interface CumulativeTradeStats {
  totalWinsAll: number;
  totalLossesAll: number;
  totalDrawsAll: number;
  completedTradesTotal: number;
  cumulativeProfitLoss: number;
}

export function getCumulativeTradeStats(userKey: string, accountMode?: AccountMode): CumulativeTradeStats {
  const modeParam = accountMode ?? null;
  const rows = db
    .prepare(`
      SELECT
        id,
        broker_order_id,
        broker_position_id,
        status,
        profit,
        opened_at,
        reconciliation_status
      FROM trades
      WHERE user_key = ?
        AND (? IS NULL OR account_mode = ?)
        AND status IN ('WIN', 'LOSS', 'EQUAL')
        AND ABS(profit) < 500000
        AND COALESCE(reconciliation_status, 'CONFIRMED') != 'UNCONFIRMED'
      ORDER BY opened_at DESC
    `)
    .all(userKey, modeParam, modeParam) as Array<{
      id: string;
      broker_order_id: string | null;
      broker_position_id: string | null;
      status: TradeRecord['status'];
      profit: number;
      opened_at: number;
      reconciliation_status?: ReconciliationStatus | null;
    }>;

  const seenKeys = new Set<string>();
  let totalWinsAll = 0;
  let totalLossesAll = 0;
  let totalDrawsAll = 0;
  let cumulativeProfitLoss = 0;

  for (const r of rows) {
    const orderKey = r.broker_order_id ? String(r.broker_order_id).replace(/^#/, '').trim() : '';
    const posKey = r.broker_position_id ? String(r.broker_position_id).replace(/^#/, '').trim() : '';
    const dedupKey = orderKey || posKey || r.id;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    if (r.status === 'WIN') {
      totalWinsAll += 1;
      cumulativeProfitLoss += Number(r.profit) || 0;
    } else if (r.status === 'LOSS') {
      totalLossesAll += 1;
      cumulativeProfitLoss += Number(r.profit) || 0;
    } else if (r.status === 'EQUAL') {
      totalDrawsAll += 1;
    }
  }

  return {
    totalWinsAll,
    totalLossesAll,
    totalDrawsAll,
    completedTradesTotal: totalWinsAll + totalLossesAll + totalDrawsAll,
    cumulativeProfitLoss: Number(cumulativeProfitLoss.toFixed(2)),
  };
}

export function getStrategyPerformanceMetrics(
  userKey: string,
  accountMode?: AccountMode,
): StrategyPerformanceMetric[] {
  const modeParam = accountMode ?? null;
  const rows = db
    .prepare(`
      SELECT
        id,
        broker_order_id,
        broker_position_id,
        strategy_id,
        strategy_name,
        status,
        profit,
        confidence_score,
        opened_at,
        reconciliation_status
      FROM trades
      WHERE user_key = ?
        AND (? IS NULL OR account_mode = ?)
        AND status IN ('WIN', 'LOSS', 'EQUAL', 'REJECTED')
        AND ABS(profit) < 500000
        AND COALESCE(reconciliation_status, 'CONFIRMED') != 'UNCONFIRMED'
      ORDER BY opened_at DESC
    `)
    .all(userKey, modeParam, modeParam) as Array<{
      id: string;
      broker_order_id: string | null;
      broker_position_id: string | null;
      strategy_id: string | null;
      strategy_name: string | null;
      status: TradeRecord['status'];
      profit: number;
      confidence_score: number;
      opened_at: number;
      reconciliation_status?: ReconciliationStatus | null;
    }>;

  const seenKeys = new Set<string>();
  const buckets = new Map<
    ConcreteStrategyId,
    {
      strategyId: ConcreteStrategyId;
      strategyName: string;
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
    const orderKey = r.broker_order_id ? String(r.broker_order_id).replace(/^#/, '').trim() : '';
    const posKey = r.broker_position_id ? String(r.broker_position_id).replace(/^#/, '').trim() : '';
    const dedupKey = orderKey || posKey || r.id;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const rawStrategyId = (r.strategy_id && r.strategy_id !== 'AUTO' ? r.strategy_id : 'LOGICA_DO_PRECO') as ConcreteStrategyId;
    const strategyId = (resolvePrimaryStrategyId(rawStrategyId) ?? rawStrategyId) as ConcreteStrategyId;
    let b = buckets.get(strategyId);
    if (!b) {
      b = {
        strategyId,
        strategyName: getStrategyDisplayName(strategyId),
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
      buckets.set(strategyId, b);
    }
    b.totalEntries += 1;
    b.confidenceSum += Number(r.confidence_score) || 0;
    const profit = Number(r.profit) || 0;
    if (r.status === 'WIN') {
      b.wins += 1;
      b.grossProfit += Math.max(0, profit);
      b.netProfit += profit;
    } else if (r.status === 'LOSS') {
      b.losses += 1;
      b.grossLoss += Math.abs(Math.min(0, profit));
      b.netProfit += profit;
    } else if (r.status === 'EQUAL') {
      b.draws += 1;
    } else if (r.status === 'REJECTED') {
      b.rejected += 1;
    }
  }

  return Array.from(buckets.values())
    .map((b) => {
      const decided = b.wins + b.losses;
      return {
        strategyId: b.strategyId,
        strategyName: b.strategyName,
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
        AND ABS(profit) < 500000
        AND COALESCE(reconciliation_status, 'CONFIRMED') != 'UNCONFIRMED'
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

export function recordMajorityVoteDecision(
  userKey: string,
  accountMode: AccountMode,
  snapshot: MajorityConfluenceSnapshot,
): string {
  const existing = db
    .prepare(
      `SELECT id FROM majority_vote_decisions
       WHERE user_key = ? AND account_mode = ? AND asset = ? AND timeframe_seconds = ? AND candle_time = ?`,
    )
    .get(userKey, accountMode, snapshot.asset, snapshot.timeframeSeconds, snapshot.candleTime) as
    | { id: string }
    | undefined;

  const agreeingJson = JSON.stringify(snapshot.agreeingStrategyIds);
  const contraryJson = JSON.stringify(snapshot.contraryCriteria);
  const maJson = JSON.stringify(snapshot.movingAverageVotes);

  if (existing?.id) {
    db.prepare(
      `UPDATE majority_vote_decisions
       SET majority_direction = ?, call_votes = ?, put_votes = ?, hold_count = ?,
           total_valid_votes = ?, final_score = ?, authorized = ?, decision_reason = ?,
           agreeing_strategies_json = ?, contrary_criteria_json = ?, moving_average_votes_json = ?
       WHERE id = ? AND trade_id IS NULL`,
    ).run(
      snapshot.majorityDirection,
      snapshot.callVotes,
      snapshot.putVotes,
      snapshot.holdCount,
      snapshot.totalValidVotes,
      snapshot.finalScore,
      snapshot.authorized ? 1 : 0,
      snapshot.decisionReason,
      agreeingJson,
      contraryJson,
      maJson,
      existing.id,
    );
    return existing.id;
  }

  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO majority_vote_decisions (
      id, user_key, account_mode, asset, timeframe_seconds, candle_time,
      majority_direction, call_votes, put_votes, hold_count, total_valid_votes,
      final_score, authorized, decision_reason, agreeing_strategies_json,
      contrary_criteria_json, moving_average_votes_json, trade_id, outcome, profit, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'NOT_EXECUTED', 0, ?)`,
  ).run(
    id,
    userKey,
    accountMode,
    snapshot.asset,
    snapshot.timeframeSeconds,
    snapshot.candleTime,
    snapshot.majorityDirection,
    snapshot.callVotes,
    snapshot.putVotes,
    snapshot.holdCount,
    snapshot.totalValidVotes,
    snapshot.finalScore,
    snapshot.authorized ? 1 : 0,
    snapshot.decisionReason,
    agreeingJson,
    contraryJson,
    maJson,
    snapshot.timestamp,
  );
  return id;
}

export function linkMajorityVoteToTrade(decisionId: string, tradeId: string): void {
  if (!decisionId || !tradeId) return;
  db.prepare(`UPDATE majority_vote_decisions SET trade_id = ? WHERE id = ?`).run(tradeId, decisionId);
}

export function updateMajorityVoteOutcomeByTradeId(
  tradeId: string,
  outcome: string,
  profit: number,
): void {
  if (!tradeId) return;
  const normalized =
    outcome === 'WIN' || outcome === 'LOSS' || outcome === 'EQUAL' ? outcome : 'NOT_EXECUTED';
  db.prepare(
    `UPDATE majority_vote_decisions
     SET outcome = ?, profit = ?, settled_at = ?
     WHERE trade_id = ?`,
  ).run(normalized, Number.isFinite(profit) ? profit : 0, Date.now(), tradeId);
}

function finalizeBuckets(map: Map<string, { label: string; wins: number; losses: number; draws: number; profit: number }>): MajorityStatBucket[] {
  const out: MajorityStatBucket[] = [];
  for (const [key, v] of map.entries()) {
    const decisive = v.wins + v.losses;
    out.push({
      key,
      label: v.label,
      settled: v.wins + v.losses + v.draws,
      wins: v.wins,
      losses: v.losses,
      draws: v.draws,
      winRatePercent: decisive > 0 ? Number(((v.wins / decisive) * 100).toFixed(1)) : null,
      netProfit: Number(v.profit.toFixed(2)),
    });
  }
  return out.sort((a, b) => b.settled - a.settled || (b.winRatePercent ?? -1) - (a.winRatePercent ?? -1));
}

function formatMajorityTf(seconds: number): string {
  if (seconds < 60) return `S${seconds}`;
  if (seconds < 3600) return `M${Math.round(seconds / 60)}`;
  return `H${Math.round(seconds / 3600)}`;
}

/**
 * Computes strictly real aggregated learning statistics from recorded majority decisions
 * and broker-confirmed settled outcomes. Never invents data or auto-mutates strategy weights.
 */
export function getMajorityVoteLearningStats(
  userKey: string,
  accountMode?: AccountMode,
): MajorityVoteLearningStats {
  const rows = (
    accountMode
      ? db
          .prepare(
            `SELECT * FROM majority_vote_decisions
             WHERE user_key = ? AND account_mode = ?
             ORDER BY created_at DESC LIMIT 1000`,
          )
          .all(userKey, accountMode)
      : db
          .prepare(
            `SELECT * FROM majority_vote_decisions
             WHERE user_key = ?
             ORDER BY created_at DESC LIMIT 1000`,
          )
          .all(userKey)
  ) as Array<Record<string, unknown>>;

  let wins = 0;
  let losses = 0;
  let draws = 0;
  let netProfit = 0;

  const byDir = new Map<string, { label: string; wins: number; losses: number; draws: number; profit: number }>();
  const byAsset = new Map<string, { label: string; wins: number; losses: number; draws: number; profit: number }>();
  const byTf = new Map<string, { label: string; wins: number; losses: number; draws: number; profit: number }>();
  const byCombo = new Map<string, { label: string; wins: number; losses: number; draws: number; profit: number }>();
  const byContrary = new Map<string, { label: string; wins: number; losses: number; draws: number; profit: number }>();

  const bump = (
    map: Map<string, { label: string; wins: number; losses: number; draws: number; profit: number }>,
    key: string,
    label: string,
    outcome: string,
    profit: number,
  ) => {
    const cur = map.get(key) ?? { label, wins: 0, losses: 0, draws: 0, profit: 0 };
    if (outcome === 'WIN') cur.wins += 1;
    else if (outcome === 'LOSS') cur.losses += 1;
    else if (outcome === 'EQUAL') cur.draws += 1;
    cur.profit += profit;
    map.set(key, cur);
  };

  for (const r of rows) {
    const outcome = String(r.outcome ?? 'NOT_EXECUTED');
    if (outcome !== 'WIN' && outcome !== 'LOSS' && outcome !== 'EQUAL') continue;
    const profit = Number(r.profit) || 0;
    if (outcome === 'WIN') wins += 1;
    else if (outcome === 'LOSS') losses += 1;
    else draws += 1;
    netProfit += profit;

    const dir = String(r.majority_direction ?? 'HOLD');
    const asset = String(r.asset ?? '');
    const tfSec = Number(r.timeframe_seconds) || 60;
    const tfLabel = formatMajorityTf(tfSec);

    bump(byDir, dir, `MAIORIA ${dir}`, outcome, profit);
    if (asset) bump(byAsset, asset, asset, outcome, profit);
    bump(byTf, tfLabel, tfLabel, outcome, profit);

    try {
      const agreeing = JSON.parse(String(r.agreeing_strategies_json ?? '[]')) as string[];
      if (Array.isArray(agreeing) && agreeing.length > 0) {
        const comboKey = [...agreeing].sort().slice(0, 4).join(' + ');
        const comboLabel = [...agreeing]
          .sort()
          .slice(0, 4)
          .map((id) => getStrategyDisplayName(id as ConcreteStrategyId))
          .join(' + ');
        bump(byCombo, comboKey, comboLabel, outcome, profit);
      }
    } catch {
      // Ignore malformed JSON
    }

    try {
      const contrary = JSON.parse(String(r.contrary_criteria_json ?? '[]')) as string[];
      if (Array.isArray(contrary)) {
        for (const c of contrary.slice(0, 6)) {
          const cleanLabel = String(c).replace(/\s*\([^)]*\)\s*$/, '').trim();
          if (cleanLabel) bump(byContrary, cleanLabel, cleanLabel, outcome, profit);
        }
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  const settledTrades = wins + losses + draws;
  const decisive = wins + losses;

  const recentOutcomes = rows.slice(0, 20).map((r) => {
    let contraryCount = 0;
    try {
      const arr = JSON.parse(String(r.contrary_criteria_json ?? '[]')) as unknown[];
      if (Array.isArray(arr)) contraryCount = arr.length;
    } catch {
      contraryCount = 0;
    }
    const rawOut = String(r.outcome ?? 'NOT_EXECUTED');
    const outcome =
      rawOut === 'WIN' || rawOut === 'LOSS' || rawOut === 'EQUAL' ? rawOut : 'NOT_EXECUTED';
    const rawDir = String(r.majority_direction ?? 'HOLD');
    const majorityDirection: MajorityDirection =
      rawDir === 'CALL' || rawDir === 'PUT' ? rawDir : 'HOLD';

    return {
      id: String(r.id),
      asset: String(r.asset ?? ''),
      timeframeSeconds: Number(r.timeframe_seconds) || 60,
      majorityDirection,
      callVotes: Number(r.call_votes) || 0,
      putVotes: Number(r.put_votes) || 0,
      holdCount: Number(r.hold_count) || 0,
      finalScore: Number(r.final_score) || 0,
      contraryCount,
      authorized: Number(r.authorized) === 1,
      outcome: outcome as 'WIN' | 'LOSS' | 'EQUAL' | 'NOT_EXECUTED',
      profit: Number(r.profit) || 0,
      createdAt: Number(r.created_at) || 0,
    };
  });

  return {
    totalRecorded: rows.length,
    settledTrades,
    wins,
    losses,
    draws,
    winRatePercent: decisive > 0 ? Number(((wins / decisive) * 100).toFixed(1)) : null,
    netProfit: Number(netProfit.toFixed(2)),
    byDirection: finalizeBuckets(byDir),
    byAsset: finalizeBuckets(byAsset).slice(0, 8),
    byTimeframe: finalizeBuckets(byTf).slice(0, 6),
    topCombinations: finalizeBuckets(byCombo).slice(0, 6),
    toleratedContraryStats: finalizeBuckets(byContrary).slice(0, 8),
    recentOutcomes,
  };
}

export function saveTradingKnowledgeEntry(
  userKey: string,
  entry: Omit<TradingKnowledgeEntry, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
): TradingKnowledgeEntry {
  const now = Date.now();
  const id = entry.id && entry.id.trim().length > 0 ? entry.id.trim() : crypto.randomUUID();
  const cleanAsset = (entry.asset || 'GERAL').trim().toUpperCase();
  const cleanTf = Number.isFinite(entry.timeframeSeconds) && entry.timeframeSeconds > 0 ? Math.round(entry.timeframeSeconds) : 60;
  const cleanContext = (entry.context || 'GERAL').trim().slice(0, 180);
  const cleanTitle = (entry.title || 'Conhecimento de trading').trim().slice(0, 140);
  const cleanContent = (entry.content || '').trim().slice(0, 4000);
  const direction =
    entry.direction === 'CALL' || entry.direction === 'PUT' || entry.direction === 'HOLD'
      ? entry.direction
      : null;
  const outcome =
    entry.outcome === 'WIN' ||
    entry.outcome === 'LOSS' ||
    entry.outcome === 'EQUAL' ||
    entry.outcome === 'REJECTED' ||
    entry.outcome === 'NOT_EXECUTED'
      ? entry.outcome
      : null;

  const existing = db
    .prepare(`SELECT created_at FROM trading_knowledge WHERE id = ? AND user_key = ?`)
    .get(id, userKey) as { created_at: number } | undefined;

  if (existing) {
    db.prepare(
      `UPDATE trading_knowledge
       SET category = ?, strategy_id = ?, asset = ?, timeframe_seconds = ?,
           context = ?, title = ?, content = ?, direction = ?, outcome = ?,
           trade_id = ?, source = ?, updated_at = ?
       WHERE id = ? AND user_key = ?`,
    ).run(
      entry.category,
      entry.strategyId || 'GERAL',
      cleanAsset,
      cleanTf,
      cleanContext,
      cleanTitle,
      cleanContent,
      direction,
      outcome,
      entry.tradeId ?? null,
      entry.source || 'USER',
      now,
      id,
      userKey,
    );
  } else {
    db.prepare(
      `INSERT INTO trading_knowledge (
        id, user_key, category, strategy_id, asset, timeframe_seconds,
        context, title, content, direction, outcome, trade_id, source, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      userKey,
      entry.category,
      entry.strategyId || 'GERAL',
      cleanAsset,
      cleanTf,
      cleanContext,
      cleanTitle,
      cleanContent,
      direction,
      outcome,
      entry.tradeId ?? null,
      entry.source || 'USER',
      now,
      now,
    );
  }

  return {
    id,
    category: entry.category,
    strategyId: (entry.strategyId || 'GERAL') as ConcreteStrategyId | 'GERAL',
    asset: cleanAsset,
    timeframeSeconds: cleanTf,
    context: cleanContext,
    title: cleanTitle,
    content: cleanContent,
    direction,
    outcome,
    tradeId: entry.tradeId ?? null,
    source: entry.source || 'USER',
    createdAt: existing?.created_at ?? now,
    updatedAt: now,
  };
}

export function listTradingKnowledgeEntries(
  userKey: string,
  filters?: {
    strategyId?: string;
    asset?: string;
    timeframeSeconds?: number;
    category?: TradingKnowledgeCategory;
    limit?: number;
  },
): TradingKnowledgeEntry[] {
  const limit = Math.min(200, Math.max(1, filters?.limit ?? 60));
  const clauses = ['user_key = ?'];
  const params: Array<string | number> = [userKey];

  if (filters?.strategyId) {
    clauses.push('strategy_id = ?');
    params.push(filters.strategyId);
  }
  if (filters?.asset) {
    clauses.push('asset = ?');
    params.push(filters.asset.toUpperCase());
  }
  if (filters?.timeframeSeconds && filters.timeframeSeconds > 0) {
    clauses.push('timeframe_seconds = ?');
    params.push(Math.round(filters.timeframeSeconds));
  }
  if (filters?.category) {
    clauses.push('category = ?');
    params.push(filters.category);
  }
  params.push(limit);

  const rows = db
    .prepare(
      `SELECT * FROM trading_knowledge WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC LIMIT ?`,
    )
    .all(...params) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    category: String(r.category) as TradingKnowledgeCategory,
    strategyId: String(r.strategy_id) as ConcreteStrategyId | 'GERAL',
    asset: String(r.asset),
    timeframeSeconds: Number(r.timeframe_seconds) || 60,
    context: String(r.context),
    title: String(r.title),
    content: String(r.content),
    direction:
      r.direction === 'CALL' || r.direction === 'PUT' || r.direction === 'HOLD'
        ? r.direction
        : null,
    outcome:
      r.outcome === 'WIN' ||
      r.outcome === 'LOSS' ||
      r.outcome === 'EQUAL' ||
      r.outcome === 'REJECTED' ||
      r.outcome === 'NOT_EXECUTED'
        ? r.outcome
        : null,
    tradeId: r.trade_id ? String(r.trade_id) : null,
    source: r.source === 'SYSTEM_CONFIRMED' ? 'SYSTEM_CONFIRMED' : 'USER',
    createdAt: Number(r.created_at) || 0,
    updatedAt: Number(r.updated_at) || 0,
  }));
}

export function deleteTradingKnowledgeEntry(userKey: string, id: string): boolean {
  const res = db.prepare(`DELETE FROM trading_knowledge WHERE user_key = ? AND id = ?`).run(userKey, id);
  return Number(res.changes) > 0;
}

export function clearUserEngineDataForTest(userKey: string): void {
  for (const table of [
    'market_separated_trade_links',
    'market_separated_knowledge',
    'sr_zone_events',
    'sr_zones',
    'trading_knowledge',
    'majority_vote_decisions',
    'ai_backups',
    'ai_knowledge_versions',
    'ai_strategy_memory',
    'ai_live_trade_tracking',
    'ai_imagined_scenarios',
    'ai_trade_links',
    'ai_decisions',
    'ai_model_versions',
    'ai_combinations',
    'ai_scenarios',
    'ai_observations',
    'strategy_catalog',
    'trades',
    'blocked_operations',
    'analysis_history',
    'operational_memory',
    'event_logs',
    'mhi_telemetry',
    'bot_configs',
  ]) {
    try {
      db.prepare(`DELETE FROM ${table} WHERE user_key = ?`).run(userKey);
    } catch {
      // Ignore if optional AI table has not been initialized yet
    }
  }
}

export interface PersistedSrZoneRecord {
  id: string;
  zoneKey: string;
  asset: string;
  timeframeSeconds: number;
  timeframeSource: string;
  zoneType: 'SUPORTE' | 'RESISTENCIA';
  regionLow: number;
  regionHigh: number;
  centerPrice: number;
  touches: number;
  rejections: number;
  breakouts: number;
  pullbacks: number;
  wins: number;
  losses: number;
  draws: number;
  lastOutcome: string | null;
  lastBreakoutLossAt: number | null;
  opportunityType: string | null;
  entryMode: string | null;
  marketCondition: string;
  touchDistancesBars: number[];
  touchReactions: string[];
  fourthTouchObservations: number;
  fourthTouchBreakouts: number;
  createdAt: number;
  updatedAt: number;
}

function safeParseJsonArray<T>(raw: unknown): T[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export function upsertSupportResistanceZone(
  userKey: string,
  input: {
    zoneKey: string;
    asset: string;
    timeframeSeconds: number;
    timeframeSource: string;
    zoneType: 'SUPORTE' | 'RESISTENCIA';
    regionLow: number;
    regionHigh: number;
    centerPrice: number;
    touches: number;
    rejections: number;
    breakouts: number;
    pullbacks: number;
    opportunityType?: string | null;
    entryMode?: string | null;
    marketCondition?: string | null;
    touchDistancesBars?: number[];
    touchReactions?: string[];
  },
): void {
  const now = Date.now();
  const id = `srz_${input.zoneKey}_${input.timeframeSeconds}`;
  const existing = db
    .prepare(
      `SELECT id, touches, rejections, breakouts, pullbacks FROM sr_zones WHERE user_key = ? AND zone_key = ? AND timeframe_seconds = ?`,
    )
    .get(userKey, input.zoneKey, input.timeframeSeconds) as
    | { id: string; touches: number; rejections: number; breakouts: number; pullbacks: number }
    | undefined;

  const distJson = JSON.stringify(input.touchDistancesBars ?? []);
  const reactJson = JSON.stringify(input.touchReactions ?? []);
  const marketCond = input.marketCondition ?? 'LATERALIZADO';

  if (existing) {
    db.prepare(
      `UPDATE sr_zones
       SET timeframe_source = ?, region_low = ?, region_high = ?, center_price = ?,
           touches = ?, rejections = ?, breakouts = ?, pullbacks = ?,
           opportunity_type = COALESCE(?, opportunity_type),
           entry_mode = COALESCE(?, entry_mode),
           market_condition = ?,
           touch_distances_json = ?,
           touch_reactions_json = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(
      input.timeframeSource,
      input.regionLow,
      input.regionHigh,
      input.centerPrice,
      Math.max(existing.touches, input.touches),
      Math.max(existing.rejections, input.rejections),
      Math.max(existing.breakouts, input.breakouts),
      Math.max(existing.pullbacks, input.pullbacks),
      input.opportunityType ?? null,
      input.entryMode ?? null,
      marketCond,
      distJson,
      reactJson,
      now,
      existing.id,
    );
  } else {
    db.prepare(
      `INSERT INTO sr_zones (
         id, user_key, zone_key, asset, timeframe_seconds, timeframe_source, zone_type,
         region_low, region_high, center_price, touches, rejections, breakouts, pullbacks,
         opportunity_type, entry_mode, market_condition, touch_distances_json, touch_reactions_json,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      `${id}_${now}`,
      userKey,
      input.zoneKey,
      input.asset,
      input.timeframeSeconds,
      input.timeframeSource,
      input.zoneType,
      input.regionLow,
      input.regionHigh,
      input.centerPrice,
      input.touches,
      input.rejections,
      input.breakouts,
      input.pullbacks,
      input.opportunityType ?? null,
      input.entryMode ?? null,
      marketCond,
      distJson,
      reactJson,
      now,
      now,
    );
  }
}

export function recordSupportResistanceTradeLink(
  userKey: string,
  input: {
    tradeId: string;
    zoneKey: string;
    asset: string;
    timeframeSeconds: number;
    zoneType: 'SUPORTE' | 'RESISTENCIA';
    timeframeSource: string;
    opportunityType: string;
    entryMode?: string | null;
    direction: 'CALL' | 'PUT';
    regionLow: number;
    regionHigh: number;
    touches: number;
    rejections: number;
    breakouts: number;
    pullbacks: number;
    candleTime: number;
    marketCondition?: string | null;
    touchNumber?: number;
    touchDistancesBars?: number[];
    touchReactions?: string[];
    candleNote?: string | null;
  },
): string {
  const now = Date.now();
  const id = `sre_${crypto.randomUUID()}`;
  db.prepare(
    `INSERT INTO sr_zone_events (
       id, user_key, zone_key, trade_id, asset, timeframe_seconds, zone_type, timeframe_source,
       opportunity_type, entry_mode, direction, region_low, region_high,
       touches, rejections, breakouts, pullbacks, candle_time,
       market_condition, touch_number, touch_distances_json, touch_reactions_json, candle_note,
       created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    userKey,
    input.zoneKey,
    input.tradeId,
    input.asset,
    input.timeframeSeconds,
    input.zoneType,
    input.timeframeSource,
    input.opportunityType,
    input.entryMode ?? null,
    input.direction,
    input.regionLow,
    input.regionHigh,
    input.touches,
    input.rejections,
    input.breakouts,
    input.pullbacks,
    input.candleTime,
    input.marketCondition ?? 'LATERALIZADO',
    input.touchNumber ?? input.touches,
    JSON.stringify(input.touchDistancesBars ?? []),
    JSON.stringify(input.touchReactions ?? []),
    input.candleNote ?? null,
    now,
  );
  return id;
}

/**
 * Records a 4th+ touch observation separately from 3rd-touch trades so the
 * platform can study breakout probability on the 4th visit honestly.
 */
export function recordSupportResistanceFourthTouchObservation(
  userKey: string,
  input: {
    zoneKey: string;
    asset: string;
    timeframeSeconds: number;
    zoneType: 'SUPORTE' | 'RESISTENCIA';
    timeframeSource: string;
    regionLow: number;
    regionHigh: number;
    centerPrice: number;
    touches: number;
    rejections: number;
    breakouts: number;
    pullbacks: number;
    marketCondition: string;
    brokeOut: boolean;
    touchDistancesBars?: number[];
    touchReactions?: string[];
    candleTime: number;
    candleNote?: string | null;
  },
): boolean {
  upsertSupportResistanceZone(userKey, {
    zoneKey: input.zoneKey,
    asset: input.asset,
    timeframeSeconds: input.timeframeSeconds,
    timeframeSource: input.timeframeSource,
    zoneType: input.zoneType,
    regionLow: input.regionLow,
    regionHigh: input.regionHigh,
    centerPrice: input.centerPrice,
    touches: input.touches,
    rejections: input.rejections,
    breakouts: input.breakouts,
    pullbacks: input.pullbacks,
    opportunityType: 'QUARTO_TOQUE_OBSERVACAO',
    entryMode: null,
    marketCondition: input.marketCondition,
    touchDistancesBars: input.touchDistancesBars,
    touchReactions: input.touchReactions,
  });

  const existing = db
    .prepare(
      `SELECT id, fourth_touch_broke_out FROM sr_zone_events
       WHERE user_key = ? AND zone_key = ? AND timeframe_seconds = ?
         AND opportunity_type = 'QUARTO_TOQUE_OBSERVACAO' AND candle_time = ?
       LIMIT 1`,
    )
    .get(userKey, input.zoneKey, input.timeframeSeconds, input.candleTime) as
    | { id: string; fourth_touch_broke_out: number | null }
    | undefined;

  if (existing) {
    // If previously recorded as held and now confirmed breakout on the same bar, upgrade cleanly
    if (input.brokeOut && existing.fourth_touch_broke_out !== 1) {
      db.prepare(`UPDATE sr_zone_events SET fourth_touch_broke_out = 1 WHERE id = ?`).run(existing.id);
      db.prepare(
        `UPDATE sr_zones SET fourth_touch_breakouts = fourth_touch_breakouts + 1, updated_at = ?
         WHERE user_key = ? AND zone_key = ? AND timeframe_seconds = ?`,
      ).run(Date.now(), userKey, input.zoneKey, input.timeframeSeconds);
    }
    return false;
  }

  const now = Date.now();
  db.prepare(
    `INSERT INTO sr_zone_events (
       id, user_key, zone_key, trade_id, asset, timeframe_seconds, zone_type, timeframe_source,
       opportunity_type, entry_mode, direction, region_low, region_high,
       touches, rejections, breakouts, pullbacks, candle_time,
       market_condition, touch_number, touch_distances_json, touch_reactions_json,
       candle_note, fourth_touch_broke_out, created_at
     ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, 'QUARTO_TOQUE_OBSERVACAO', NULL, 'HOLD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    `sre4_${crypto.randomUUID()}`,
    userKey,
    input.zoneKey,
    input.asset,
    input.timeframeSeconds,
    input.zoneType,
    input.timeframeSource,
    input.regionLow,
    input.regionHigh,
    input.touches,
    input.rejections,
    input.breakouts,
    input.pullbacks,
    input.candleTime,
    input.marketCondition,
    input.touches,
    JSON.stringify(input.touchDistancesBars ?? []),
    JSON.stringify(input.touchReactions ?? []),
    input.candleNote ?? null,
    input.brokeOut ? 1 : 0,
    now,
  );

  db.prepare(
    `UPDATE sr_zones
     SET fourth_touch_observations = fourth_touch_observations + 1,
         fourth_touch_breakouts = fourth_touch_breakouts + ?,
         updated_at = ?
     WHERE user_key = ? AND zone_key = ? AND timeframe_seconds = ?`,
  ).run(input.brokeOut ? 1 : 0, now, userKey, input.zoneKey, input.timeframeSeconds);

  return true;
}

export function updateSupportResistanceOutcomeByTradeId(
  tradeId: string,
  outcome: 'WIN' | 'LOSS' | 'EQUAL' | string,
  profit: number,
): void {
  const event = db
    .prepare(
      `SELECT id, user_key, zone_key, timeframe_seconds, opportunity_type, breakouts
       FROM sr_zone_events WHERE trade_id = ? LIMIT 1`,
    )
    .get(tradeId) as
    | {
        id: string;
        user_key: string;
        zone_key: string;
        timeframe_seconds: number;
        opportunity_type: string;
        breakouts: number;
      }
    | undefined;
  if (!event) return;

  db.prepare(`UPDATE sr_zone_events SET outcome = ?, profit = ? WHERE id = ?`).run(
    outcome,
    profit,
    event.id,
  );
  settleSupportResistanceScenarioByTradeId(tradeId, outcome, profit);

  const isWin = outcome === 'WIN';
  const isLoss = outcome === 'LOSS';
  const isDraw = outcome === 'EQUAL';
  const breakoutLossAt =
    isLoss && (event.opportunity_type === 'PULLBACK' || event.breakouts > 0)
      ? Date.now()
      : null;

  db.prepare(
    `UPDATE sr_zones
     SET wins = wins + ?,
         losses = losses + ?,
         draws = draws + ?,
         last_outcome = ?,
         last_breakout_loss_at = COALESCE(?, last_breakout_loss_at),
         updated_at = ?
     WHERE user_key = ? AND zone_key = ? AND timeframe_seconds = ?`,
  ).run(
    isWin ? 1 : 0,
    isLoss ? 1 : 0,
    isDraw ? 1 : 0,
    outcome,
    breakoutLossAt,
    Date.now(),
    event.user_key,
    event.zone_key,
    event.timeframe_seconds,
  );
}

export function listSupportResistanceCooldownZoneKeys(
  userKey: string,
  asset: string,
  timeframeSeconds: number,
  cooldownMs = 45 * 60 * 1000,
): string[] {
  const cutoff = Date.now() - cooldownMs;
  const rows = db
    .prepare(
      `SELECT zone_key FROM sr_zones
       WHERE user_key = ? AND asset = ? AND timeframe_seconds = ?
         AND last_breakout_loss_at IS NOT NULL AND last_breakout_loss_at >= ?`,
    )
    .all(userKey, asset, timeframeSeconds, cutoff) as Array<{ zone_key: string }>;
  return rows.map((r) => r.zone_key);
}

export function getSupportResistanceLearningStats(
  userKey: string,
  asset?: string,
  timeframeSeconds?: number,
): {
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
  zones: PersistedSrZoneRecord[];
} {
  const clauses = ['user_key = ?'];
  const params: Array<string | number> = [userKey];
  if (asset) {
    clauses.push('asset = ?');
    params.push(asset);
  }
  if (timeframeSeconds && timeframeSeconds > 0) {
    clauses.push('timeframe_seconds = ?');
    params.push(timeframeSeconds);
  }
  const rows = db
    .prepare(
      `SELECT * FROM sr_zones WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC LIMIT 100`,
    )
    .all(...params) as Array<Record<string, unknown>>;

  let wins = 0;
  let losses = 0;
  let draws = 0;
  const zones: PersistedSrZoneRecord[] = rows.map((r) => {
    const w = Number(r.wins) || 0;
    const l = Number(r.losses) || 0;
    const d = Number(r.draws) || 0;
    wins += w;
    losses += l;
    draws += d;
    return {
      id: String(r.id),
      zoneKey: String(r.zone_key),
      asset: String(r.asset),
      timeframeSeconds: Number(r.timeframe_seconds) || 60,
      timeframeSource: String(r.timeframe_source),
      zoneType: r.zone_type === 'RESISTENCIA' ? 'RESISTENCIA' : 'SUPORTE',
      regionLow: Number(r.region_low) || 0,
      regionHigh: Number(r.region_high) || 0,
      centerPrice: Number(r.center_price) || 0,
      touches: Number(r.touches) || 0,
      rejections: Number(r.rejections) || 0,
      breakouts: Number(r.breakouts) || 0,
      pullbacks: Number(r.pullbacks) || 0,
      wins: w,
      losses: l,
      draws: d,
      lastOutcome: r.last_outcome ? String(r.last_outcome) : null,
      lastBreakoutLossAt: r.last_breakout_loss_at ? Number(r.last_breakout_loss_at) : null,
      opportunityType: r.opportunity_type ? String(r.opportunity_type) : null,
      entryMode: r.entry_mode ? String(r.entry_mode) : null,
      marketCondition: r.market_condition ? String(r.market_condition) : 'LATERALIZADO',
      touchDistancesBars: safeParseJsonArray<number>(r.touch_distances_json),
      touchReactions: safeParseJsonArray<string>(r.touch_reactions_json),
      fourthTouchObservations: Number(r.fourth_touch_observations) || 0,
      fourthTouchBreakouts: Number(r.fourth_touch_breakouts) || 0,
      createdAt: Number(r.created_at) || 0,
      updatedAt: Number(r.updated_at) || 0,
    };
  });

  // Separate learning aggregation for 3rd-touch entries
  const thirdRow = db
    .prepare(
      `SELECT
         COUNT(*) as total,
         SUM(CASE WHEN outcome = 'WIN' THEN 1 ELSE 0 END) as wins,
         SUM(CASE WHEN outcome = 'LOSS' THEN 1 ELSE 0 END) as losses,
         SUM(CASE WHEN outcome = 'EQUAL' THEN 1 ELSE 0 END) as draws
       FROM sr_zone_events
       WHERE ${clauses.join(' AND ')}
         AND (opportunity_type = 'TERCEIRO_TOQUE' OR touch_number = 3)
         AND trade_id IS NOT NULL`,
    )
    .get(...params) as
    | { total: number | null; wins: number | null; losses: number | null; draws: number | null }
    | undefined;

  const tWins = Number(thirdRow?.wins) || 0;
  const tLosses = Number(thirdRow?.losses) || 0;
  const tDraws = Number(thirdRow?.draws) || 0;
  const tDecided = tWins + tLosses;

  // Separate learning aggregation for 4th+ touch breakout observations
  const fourthRow = db
    .prepare(
      `SELECT
         COUNT(*) as total,
         SUM(CASE WHEN fourth_touch_broke_out = 1 THEN 1 ELSE 0 END) as breakouts
       FROM sr_zone_events
       WHERE ${clauses.join(' AND ')}
         AND opportunity_type = 'QUARTO_TOQUE_OBSERVACAO'`,
    )
    .get(...params) as { total: number | null; breakouts: number | null } | undefined;

  const fTotal = Number(fourthRow?.total) || 0;
  const fBreakouts = Number(fourthRow?.breakouts) || 0;
  const fHeld = Math.max(0, fTotal - fBreakouts);

  const decided = wins + losses;
  return {
    zonesCount: zones.length,
    totalSamples: decided + draws,
    wins,
    losses,
    draws,
    winRatePercent: decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : null,
    thirdTouchStats: {
      totalTrades: Number(thirdRow?.total) || 0,
      wins: tWins,
      losses: tLosses,
      draws: tDraws,
      winRatePercent: tDecided > 0 ? Number(((tWins / tDecided) * 100).toFixed(1)) : null,
    },
    fourthTouchStats: {
      totalObservations: fTotal,
      breakoutsConfirmed: fBreakouts,
      heldCount: fHeld,
      breakoutRatePercent: fTotal > 0 ? Number(((fBreakouts / fTotal) * 100).toFixed(1)) : null,
    },
    zones,
  };
}

export function recordMarketSeparatedObservation(
  userKey: string,
  params: {
    marketCategory: MarketCategory;
    asset: string;
    timeframeSeconds: number;
    strategyId: string;
    indicatorOrPatternTag: string;
    contextSummary?: string | null;
    validationStatus?: 'EXPERIMENTAL' | 'VALIDATED';
  },
): void {
  const now = Date.now();
  const id = crypto.randomUUID();
  const mCat: MarketCategory = params.marketCategory === 'OTC' ? 'OTC' : 'MERCADO_ABERTO';
  const tag = (params.indicatorOrPatternTag || 'GERAL').trim().toUpperCase().slice(0, 64);
  const strat = (params.strategyId || 'GERAL').trim().slice(0, 64);
  const initialStatus = params.validationStatus === 'VALIDATED' ? 'VALIDATED' : 'EXPERIMENTAL';

  db.prepare(
    `INSERT INTO market_separated_knowledge (
       id, user_key, market_category, asset, timeframe_seconds, strategy_id,
       indicator_or_pattern_tag, validation_status, observations_count,
       executed_trades, wins, losses, draws, net_profit, last_context_summary,
       created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 0, 0, 0, 0, ?, ?, ?)
     ON CONFLICT(user_key, market_category, asset, timeframe_seconds, strategy_id, indicator_or_pattern_tag)
     DO UPDATE SET
       observations_count = observations_count + 1,
       last_context_summary = COALESCE(excluded.last_context_summary, market_separated_knowledge.last_context_summary),
       updated_at = excluded.updated_at`,
  ).run(
    id,
    userKey,
    mCat,
    params.asset,
    Math.max(1, Math.round(params.timeframeSeconds || 60)),
    strat,
    tag,
    initialStatus,
    params.contextSummary ? params.contextSummary.slice(0, 280) : null,
    now,
    now,
  );
}

export function linkTradeToMarketSeparatedKnowledge(
  userKey: string,
  params: {
    tradeId: string;
    marketCategory: MarketCategory;
    asset: string;
    timeframeSeconds: number;
    strategyId: string;
    tags: string[];
    contextSummary?: string | null;
  },
): void {
  const now = Date.now();
  const mCat: MarketCategory = params.marketCategory === 'OTC' ? 'OTC' : 'MERCADO_ABERTO';
  const tf = Math.max(1, Math.round(params.timeframeSeconds || 60));
  const strat = (params.strategyId || 'GERAL').trim().slice(0, 64);
  const uniqueTags = Array.from(
    new Set(
      (params.tags.length > 0 ? params.tags : ['EXECUCAO_PRINCIPAL'])
        .map((t) => String(t || '').trim().toUpperCase().slice(0, 64))
        .filter(Boolean),
    ),
  );

  for (const tag of uniqueTags) {
    db.prepare(
      `INSERT INTO market_separated_knowledge (
         id, user_key, market_category, asset, timeframe_seconds, strategy_id,
         indicator_or_pattern_tag, validation_status, observations_count,
         executed_trades, wins, losses, draws, net_profit, last_context_summary,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'EXPERIMENTAL', 0, 0, 0, 0, 0, 0, ?, ?, ?)
       ON CONFLICT(user_key, market_category, asset, timeframe_seconds, strategy_id, indicator_or_pattern_tag)
       DO UPDATE SET updated_at = excluded.updated_at`,
    ).run(
      crypto.randomUUID(),
      userKey,
      mCat,
      params.asset,
      tf,
      strat,
      tag,
      params.contextSummary ? params.contextSummary.slice(0, 280) : null,
      now,
      now,
    );

    db.prepare(
      `INSERT OR IGNORE INTO market_separated_trade_links (
         trade_id, user_key, market_category, asset, timeframe_seconds,
         strategy_id, indicator_or_pattern_tag, settled_outcome, settled_profit, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
    ).run(params.tradeId, userKey, mCat, params.asset, tf, strat, tag, now);
  }
}

export function settleMarketSeparatedObservation(
  userKey: string,
  params: {
    tradeId?: string | null;
    marketCategory: MarketCategory;
    asset: string;
    timeframeSeconds: number;
    strategyId: string;
    outcome: 'WIN' | 'LOSS' | 'EQUAL';
    profit: number;
    fallbackTag?: string;
  },
): void {
  const now = Date.now();
  const mCat: MarketCategory = params.marketCategory === 'OTC' ? 'OTC' : 'MERCADO_ABERTO';
  const tf = Math.max(1, Math.round(params.timeframeSeconds || 60));
  const strat = (params.strategyId || 'GERAL').trim().slice(0, 64);
  const isWin = params.outcome === 'WIN' ? 1 : 0;
  const isLoss = params.outcome === 'LOSS' ? 1 : 0;
  const isDraw = params.outcome === 'EQUAL' ? 1 : 0;
  const profitVal = Number.isFinite(params.profit) ? params.profit : 0;

  if (params.tradeId) {
    const existingLinks = db
      .prepare(
        `SELECT indicator_or_pattern_tag, settled_outcome
         FROM market_separated_trade_links
         WHERE trade_id = ? AND user_key = ?`,
      )
      .all(params.tradeId, userKey) as Array<{
      indicator_or_pattern_tag: string;
      settled_outcome: string | null;
    }>;

    if (existingLinks.length > 0) {
      for (const link of existingLinks) {
        if (link.settled_outcome) continue; // already settled idempotently
        db.prepare(
          `UPDATE market_separated_trade_links
           SET settled_outcome = ?, settled_profit = ?
           WHERE trade_id = ? AND user_key = ? AND indicator_or_pattern_tag = ?`,
        ).run(params.outcome, profitVal, params.tradeId, userKey, link.indicator_or_pattern_tag);

        db.prepare(
          `UPDATE market_separated_knowledge
           SET executed_trades = executed_trades + 1,
               wins = wins + ?,
               losses = losses + ?,
               draws = draws + ?,
               net_profit = ROUND(net_profit + ?, 2),
               validation_status = CASE WHEN (wins + losses + ? + ?) >= 1 THEN 'VALIDATED' ELSE validation_status END,
               updated_at = ?
           WHERE user_key = ? AND market_category = ? AND asset = ? AND timeframe_seconds = ?
             AND strategy_id = ? AND indicator_or_pattern_tag = ?`,
        ).run(
          isWin,
          isLoss,
          isDraw,
          profitVal,
          isWin,
          isLoss,
          now,
          userKey,
          mCat,
          params.asset,
          tf,
          strat,
          link.indicator_or_pattern_tag,
        );
      }
      return;
    }
  }

  // Fallback: match existing observed tags for this exact (marketCategory, asset, timeframeSeconds, strategyId) or create one
  const observedRows = db
    .prepare(
      `SELECT id, indicator_or_pattern_tag FROM market_separated_knowledge
       WHERE user_key = ? AND market_category = ? AND asset = ? AND timeframe_seconds = ? AND strategy_id = ?`,
    )
    .all(userKey, mCat, params.asset, tf, strat) as Array<{
    id: string;
    indicator_or_pattern_tag: string;
  }>;

  const targetTags =
    observedRows.length > 0
      ? observedRows.map((r) => r.indicator_or_pattern_tag)
      : [(params.fallbackTag || 'EXECUCAO_PRINCIPAL').trim().toUpperCase().slice(0, 64)];

  for (const tag of targetTags) {
    if (params.tradeId) {
      const insertLink = db
        .prepare(
          `INSERT OR IGNORE INTO market_separated_trade_links (
             trade_id, user_key, market_category, asset, timeframe_seconds,
             strategy_id, indicator_or_pattern_tag, settled_outcome, settled_profit, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(params.tradeId, userKey, mCat, params.asset, tf, strat, tag, params.outcome, profitVal, now);
      if (Number(insertLink.changes) === 0) continue;
    }

    db.prepare(
      `INSERT INTO market_separated_knowledge (
         id, user_key, market_category, asset, timeframe_seconds, strategy_id,
         indicator_or_pattern_tag, validation_status, observations_count,
         executed_trades, wins, losses, draws, net_profit, last_context_summary,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, NULL, ?, ?)
       ON CONFLICT(user_key, market_category, asset, timeframe_seconds, strategy_id, indicator_or_pattern_tag)
       DO UPDATE SET
         executed_trades = executed_trades + 1,
         wins = wins + ?,
         losses = losses + ?,
         draws = draws + ?,
         net_profit = ROUND(net_profit + ?, 2),
         validation_status = CASE WHEN (wins + losses + ? + ?) >= 1 THEN 'VALIDATED' ELSE validation_status END,
         updated_at = ?`,
    ).run(
      crypto.randomUUID(),
      userKey,
      mCat,
      params.asset,
      tf,
      strat,
      tag,
      isWin + isLoss >= 1 ? 'VALIDATED' : 'EXPERIMENTAL',
      isWin,
      isLoss,
      isDraw,
      profitVal,
      now,
      now,
      isWin,
      isLoss,
      isDraw,
      profitVal,
      isWin,
      isLoss,
      now,
    );
  }
}

export function getMarketSeparatedStats(
  userKey: string,
  filters?: {
    marketCategory?: MarketCategory;
    asset?: string;
    strategyId?: string;
    limit?: number;
  },
): MarketSeparatedStat[] {
  const clauses = ['user_key = ?'];
  const params: Array<string | number> = [userKey];
  if (filters?.marketCategory) {
    clauses.push('market_category = ?');
    params.push(filters.marketCategory === 'OTC' ? 'OTC' : 'MERCADO_ABERTO');
  }
  if (filters?.asset) {
    clauses.push('asset = ?');
    params.push(filters.asset);
  }
  if (filters?.strategyId) {
    clauses.push('strategy_id = ?');
    params.push(filters.strategyId);
  }
  const limit = Math.min(200, Math.max(1, filters?.limit ?? 80));
  params.push(limit);

  const rows = db
    .prepare(
      `SELECT * FROM market_separated_knowledge
       WHERE ${clauses.join(' AND ')}
       ORDER BY executed_trades DESC, observations_count DESC, updated_at DESC
       LIMIT ?`,
    )
    .all(...params) as Array<Record<string, unknown>>;

  return rows.map((r) => {
    const wins = Number(r.wins) || 0;
    const losses = Number(r.losses) || 0;
    const decided = wins + losses;
    return {
      marketCategory: r.market_category === 'OTC' ? 'OTC' : 'MERCADO_ABERTO',
      asset: String(r.asset),
      timeframeSeconds: Number(r.timeframe_seconds) || 60,
      strategyId: String(r.strategy_id),
      indicatorOrPatternTag: String(r.indicator_or_pattern_tag),
      validationStatus: r.validation_status === 'VALIDATED' ? 'VALIDATED' : 'EXPERIMENTAL',
      observationsCount: Number(r.observations_count) || 0,
      executedTrades: Number(r.executed_trades) || 0,
      wins,
      losses,
      draws: Number(r.draws) || 0,
      winRatePercent: decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : null,
      netProfit: Number(r.net_profit) || 0,
    };
  });
}

export function recordSupportResistanceScenario(
  userKey: string,
  input: {
    marketCategory: 'MERCADO_ABERTO' | 'OTC';
    asset: string;
    timeframeSeconds: number;
    zoneKey?: string | null;
    zoneType?: string | null;
    touchNumber?: number;
    zoneHealthState?: string | null;
    patternTag?: string | null;
    decisionClassification: string;
    hourUtc?: number;
    executed?: boolean;
    tradeId?: string | null;
    outcome?: 'WIN' | 'LOSS' | 'EQUAL' | 'PENDING' | 'NAO_EXECUTADA';
    profit?: number;
    validationStatus?: 'EXPERIMENTAL' | 'VALIDATED';
    evidence?: string[];
    candleTime: number;
  },
): void {
  const now = Date.now();
  const patternTag = input.patternTag || 'SEM_PADRAO';
  const hourUtc = Number.isFinite(input.hourUtc)
    ? Math.max(0, Math.min(23, Math.floor(input.hourUtc as number)))
    : new Date(input.candleTime * 1000).getUTCHours();

  db.prepare(
    `INSERT INTO sr_scenario_memory (
       id, user_key, market_category, asset, timeframe_seconds, zone_key, zone_type,
       touch_number, zone_health_state, pattern_tag, decision_classification,
       strategy_id, hour_utc, executed, trade_id, outcome, profit,
       validation_status, evidence_json, candle_time, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SUPORTE_RESISTENCIA', ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_key, asset, timeframe_seconds, candle_time, decision_classification, pattern_tag)
     DO UPDATE SET
       executed = CASE WHEN excluded.executed = 1 THEN 1 ELSE sr_scenario_memory.executed END,
       trade_id = COALESCE(excluded.trade_id, sr_scenario_memory.trade_id),
       outcome = CASE WHEN excluded.outcome IN ('WIN','LOSS','EQUAL','PENDING') THEN excluded.outcome ELSE sr_scenario_memory.outcome END,
       profit = CASE WHEN excluded.outcome IN ('WIN','LOSS','EQUAL') THEN excluded.profit ELSE sr_scenario_memory.profit END,
       evidence_json = COALESCE(excluded.evidence_json, sr_scenario_memory.evidence_json)`,
  ).run(
    `srsc_${crypto.randomUUID()}`,
    userKey,
    input.marketCategory,
    input.asset,
    input.timeframeSeconds,
    input.zoneKey ?? null,
    input.zoneType ?? null,
    Math.max(0, Math.floor(input.touchNumber ?? 0)),
    input.zoneHealthState ?? null,
    patternTag,
    input.decisionClassification,
    hourUtc,
    input.executed ? 1 : 0,
    input.tradeId ?? null,
    input.outcome ?? (input.executed ? 'PENDING' : 'NAO_EXECUTADA'),
    Number(input.profit ?? 0),
    input.validationStatus ?? 'EXPERIMENTAL',
    JSON.stringify((input.evidence ?? []).slice(0, 12)),
    input.candleTime,
    now,
  );
}

export function settleSupportResistanceScenarioByTradeId(
  tradeId: string,
  outcome: 'WIN' | 'LOSS' | 'EQUAL' | string,
  profit: number,
): void {
  const mapped = outcome === 'WIN' || outcome === 'LOSS' || outcome === 'EQUAL' ? outcome : 'NAO_EXECUTADA';
  db.prepare(
    `UPDATE sr_scenario_memory
     SET outcome = ?, profit = ?, executed = 1
     WHERE trade_id = ?`,
  ).run(mapped, Number(profit || 0), tradeId);
}

export interface SrComparisonBucket {
  label: string;
  observations: number;
  executed: number;
  wins: number;
  losses: number;
  draws: number;
  winRatePercent: number | null;
  netProfit: number;
}

export function getSupportResistanceComparisonStats(
  userKey: string,
  filters?: { marketCategory?: 'MERCADO_ABERTO' | 'OTC'; asset?: string; timeframeSeconds?: number },
): {
  totalScenarios: number;
  byTouch: SrComparisonBucket[];
  freshVsWorn: SrComparisonBucket[];
  singleVsDoubleRejection: SrComparisonBucket[];
  wearVsStrength: SrComparisonBucket[];
  falseVsConfirmedBreakout: SrComparisonBucket[];
  byMarket: SrComparisonBucket[];
} {
  const clauses = ['user_key = ?'];
  const params: Array<string | number> = [userKey];
  if (filters?.marketCategory) {
    clauses.push('market_category = ?');
    params.push(filters.marketCategory);
  }
  if (filters?.asset) {
    clauses.push('asset = ?');
    params.push(filters.asset);
  }
  if (filters?.timeframeSeconds && filters.timeframeSeconds > 0) {
    clauses.push('timeframe_seconds = ?');
    params.push(filters.timeframeSeconds);
  }

  const rows = db
    .prepare(
      `SELECT market_category, touch_number, zone_health_state, pattern_tag,
              decision_classification, executed, outcome, profit
       FROM sr_scenario_memory
       WHERE ${clauses.join(' AND ')}
       ORDER BY created_at DESC LIMIT 2000`,
    )
    .all(...params) as Array<Record<string, unknown>>;

  const bucketOf = (label: string, subset: Array<Record<string, unknown>>): SrComparisonBucket => {
    let executed = 0;
    let wins = 0;
    let losses = 0;
    let draws = 0;
    let netProfit = 0;
    for (const r of subset) {
      if (Number(r.executed) === 1) executed += 1;
      const out = String(r.outcome);
      if (out === 'WIN') wins += 1;
      else if (out === 'LOSS') losses += 1;
      else if (out === 'EQUAL') draws += 1;
      netProfit += Number(r.profit) || 0;
    }
    const decided = wins + losses;
    return {
      label,
      observations: subset.length,
      executed,
      wins,
      losses,
      draws,
      winRatePercent: decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : null,
      netProfit: Number(netProfit.toFixed(2)),
    };
  };

  return {
    totalScenarios: rows.length,
    byTouch: [
      bucketOf('1º toque', rows.filter((r) => Number(r.touch_number) === 1)),
      bucketOf('2º toque', rows.filter((r) => Number(r.touch_number) === 2)),
      bucketOf('3º toque', rows.filter((r) => Number(r.touch_number) === 3)),
      bucketOf('4º+ toque', rows.filter((r) => Number(r.touch_number) >= 4)),
    ],
    freshVsWorn: [
      bucketOf(
        'Zonas frescas / retestes',
        rows.filter((r) =>
          ['ZONA_FRESCA', 'PRIMEIRO_RETESTE', 'SEGUNDO_RETESTE'].includes(String(r.zone_health_state)),
        ),
      ),
      bucketOf(
        'Zonas desgastadas / fragilizadas',
        rows.filter((r) =>
          ['ZONA_EM_DESGASTE', 'ZONA_FRAGILIZADA'].includes(String(r.zone_health_state)),
        ),
      ),
    ],
    singleVsDoubleRejection: [
      bucketOf(
        'Rejeição simples',
        rows.filter(
          (r) =>
            String(r.pattern_tag) !== 'DUPLA_REJEICAO' &&
            String(r.decision_classification).includes('REJEIÇÃO'),
        ),
      ),
      bucketOf(
        'Dupla rejeição',
        rows.filter((r) => String(r.pattern_tag) === 'DUPLA_REJEICAO'),
      ),
    ],
    wearVsStrength: [
      bucketOf(
        'Escadinha de desgaste',
        rows.filter((r) => String(r.pattern_tag) === 'ESCADINHA_DESGASTE'),
      ),
      bucketOf(
        'Vela de força / trem de velas',
        rows.filter((r) =>
          ['TREM_DE_VELAS', 'VELA_ELEFANTE'].includes(String(r.pattern_tag)),
        ),
      ),
    ],
    falseVsConfirmedBreakout: [
      bucketOf(
        'Falso rompimento (bateu-voltou)',
        rows.filter((r) => String(r.pattern_tag) === 'BATEU_VOLTOU_TESTOU'),
      ),
      bucketOf(
        'Rompimento confirmado',
        rows.filter(
          (r) =>
            String(r.zone_health_state) === 'ZONA_ROMPIDA' ||
            String(r.decision_classification) === 'POSSÍVEL ROMPIMENTO',
        ),
      ),
    ],
    byMarket: [
      bucketOf('MERCADO_ABERTO', rows.filter((r) => r.market_category === 'MERCADO_ABERTO')),
      bucketOf('OTC', rows.filter((r) => r.market_category === 'OTC')),
    ],
  };
}









