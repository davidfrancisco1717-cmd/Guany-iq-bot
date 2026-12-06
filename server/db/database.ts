import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AccountMode,
  AnalysisHistoryItem,
  BotConfig,
  BrokerId,
  EventLogItem,
  PatternPerformanceStat,
  TradeRecord,
} from '../../shared/types.ts';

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
`);

// Safe incremental column migrations for existing databases
for (const ddl of [
  "ALTER TABLE analysis_history ADD COLUMN command_model TEXT NOT NULL DEFAULT 'NENHUM'",
  "ALTER TABLE analysis_history ADD COLUMN candle_strength TEXT NOT NULL DEFAULT 'VELA_MODERADA'",
  'ALTER TABLE analysis_history ADD COLUMN payout_percent REAL',
  "ALTER TABLE analysis_history ADD COLUMN patterns_json TEXT NOT NULL DEFAULT '[]'",
  "ALTER TABLE analysis_history ADD COLUMN lots_defenses_summary TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE analysis_history ADD COLUMN confluences_summary TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE sessions ADD COLUMN broker TEXT NOT NULL DEFAULT 'IQ_OPTION'",
]) {
  try {
    db.exec(ddl);
  } catch {
    // Column already exists
  }
}

export const DEFAULT_BOT_CONFIG: BotConfig = {
  selectedAssets: ['EURUSD', 'GBPUSD', 'EURJPY', 'EURUSD-OTC', 'GBPUSD-OTC'],
  activeChartAsset: 'EURUSD',
  timeframeSeconds: 60,
  durationMinutes: 1,
  stakeAmount: 2,
  maxConcurrentTrades: 2,
  dailyLossLimit: 20,
  dailyProfitTarget: 40,
  maxDailyTrades: 25,
  maxConsecutiveLosses: 3,
  minConfidence: 70,
  cooldownSeconds: 60,
  maxExposureAmount: 10,
  commandCandleThresholds: {
    lookbackCandles: 15,
    minBodyPercentCommand: 70,
    maxOpposingWickPercent: 18,
    minClosePositionCallPercent: 80,
    maxClosePositionPutPercent: 20,
    minBodyExpansionMultiplier: 1.35,
    maxAnomalyMultiplier: 3.2,
  },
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

export function getBotConfig(userKey: string): BotConfig {
  const stmt = db.prepare('SELECT config_json FROM bot_configs WHERE user_key = ?');
  const row = stmt.get(userKey) as { config_json: string } | undefined;
  if (!row) {
    return {
      ...DEFAULT_BOT_CONFIG,
      commandCandleThresholds: { ...DEFAULT_BOT_CONFIG.commandCandleThresholds },
    };
  }
  try {
    const parsed = JSON.parse(row.config_json) as Partial<BotConfig>;
    return {
      ...DEFAULT_BOT_CONFIG,
      ...parsed,
      commandCandleThresholds: {
        ...DEFAULT_BOT_CONFIG.commandCandleThresholds,
        ...(parsed.commandCandleThresholds ?? {}),
      },
    };
  } catch {
    return {
      ...DEFAULT_BOT_CONFIG,
      commandCandleThresholds: { ...DEFAULT_BOT_CONFIG.commandCandleThresholds },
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

export function insertTrade(userKey: string, trade: TradeRecord): void {
  const stmt = db.prepare(`
    INSERT INTO trades (
      id, user_key, broker_order_id, asset, direction, amount, duration_minutes,
      account_mode, entry_price, close_price, status, profit, payout_percent,
      confidence_score, indicators_json, rejection_reason, opened_at, closed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    trade.id,
    userKey,
    trade.brokerOrderId,
    trade.asset,
    trade.direction,
    trade.amount,
    trade.durationMinutes,
    trade.accountMode,
    trade.entryPrice,
    trade.closePrice,
    trade.status,
    trade.profit,
    trade.payoutPercent,
    trade.confidenceScore,
    JSON.stringify(trade.confirmedIndicators),
    trade.rejectionReason,
    trade.openedAt,
    trade.closedAt,
  );
}

export function updateTradeResult(tradeId: string, updates: {
  status: TradeRecord['status'];
  profit: number;
  closePrice: number | null;
  closedAt: number;
  rejectionReason?: string | null;
}): void {
  const stmt = db.prepare(`
    UPDATE trades
    SET status = ?, profit = ?, close_price = ?, closed_at = ?, rejection_reason = COALESCE(?, rejection_reason)
    WHERE id = ?
  `);
  stmt.run(
    updates.status,
    updates.profit,
    updates.closePrice,
    updates.closedAt,
    updates.rejectionReason ?? null,
    tradeId,
  );
}

export function listTrades(userKey: string, limit = 100): TradeRecord[] {
  const stmt = db.prepare(`
    SELECT * FROM trades WHERE user_key = ? ORDER BY opened_at DESC LIMIT ?
  `);
  const rows = stmt.all(userKey, limit) as Array<{
    id: string;
    broker_order_id: string | null;
    asset: string;
    direction: TradeRecord['direction'];
    amount: number;
    duration_minutes: number;
    account_mode: AccountMode;
    entry_price: number;
    close_price: number | null;
    status: TradeRecord['status'];
    profit: number;
    payout_percent: number | null;
    confidence_score: number;
    indicators_json: string;
    rejection_reason: string | null;
    opened_at: number;
    closed_at: number | null;
  }>;
  return rows.map((r) => ({
    id: r.id,
    brokerOrderId: r.broker_order_id,
    asset: r.asset,
    direction: r.direction,
    amount: r.amount,
    durationMinutes: r.duration_minutes,
    accountMode: r.account_mode,
    entryPrice: r.entry_price,
    closePrice: r.close_price,
    status: r.status,
    profit: r.profit,
    payoutPercent: r.payout_percent,
    confidenceScore: r.confidence_score,
    confirmedIndicators: JSON.parse(r.indicators_json) as string[],
    rejectionReason: r.rejection_reason,
    openedAt: r.opened_at,
    closedAt: r.closed_at,
  }));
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
      id, user_key, asset, timeframe_seconds, duration_minutes, direction,
      confidence_score, market_state, command_model, candle_strength, payout_percent,
      patterns_json, lots_defenses_summary, confluences_summary,
      explanation_summary, trade_id, outcome, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    item.id,
    userKey,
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
    item.explanationSummary,
    item.tradeId,
    item.outcome,
    item.createdAt,
  );
}

export function updateAnalysisOutcomeByTradeId(
  tradeId: string,
  outcome: AnalysisHistoryItem['outcome'],
): void {
  const stmt = db.prepare('UPDATE analysis_history SET outcome = ? WHERE trade_id = ?');
  stmt.run(outcome, tradeId);
}

export function listAnalysisHistory(userKey: string, limit = 100): AnalysisHistoryItem[] {
  const stmt = db.prepare(`
    SELECT * FROM analysis_history WHERE user_key = ? ORDER BY created_at DESC LIMIT ?
  `);
  const rows = stmt.all(userKey, limit) as Array<{
    id: string;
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


