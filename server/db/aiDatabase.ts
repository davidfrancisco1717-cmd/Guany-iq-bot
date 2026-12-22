import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiBackupRecord,
  AiCombinationRecord,
  AiDataSplit,
  AiDatabaseHealth,
  AiDecisionLogRecord,
  AiDecisionOutcome,
  AiEnvironment,
  AiFeatureVector,
  AiImaginedScenarioRecord,
  AiImaginedScenarioStatus,
  AiImaginedScenarioType,
  AiKnowledgeVersionRecord,
  AiLiveTradeTrackingRecord,
  AiModelVersionRecord,
  AiObservationRecord,
  AiPatternStatus,
  AiScenarioRecord,
  AiStrategyMemoryRecord,
  AiVideoStudyRecord,
  AiVideoStudyStatus,
  Candle,
  ConcreteStrategyId,
  MarketCategory,
  TradeDirection,
} from '../../shared/types.ts';
import { db } from './database.ts';

db.exec(`
  CREATE TABLE IF NOT EXISTS ai_observations (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    environment TEXT NOT NULL DEFAULT 'DEMO',
    asset TEXT NOT NULL,
    market_category TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    duration_minutes INTEGER NOT NULL,
    candle_time INTEGER NOT NULL,
    hour_utc INTEGER NOT NULL,
    open REAL NOT NULL,
    high REAL NOT NULL,
    low REAL NOT NULL,
    close REAL NOT NULL,
    color TEXT NOT NULL,
    body_size REAL NOT NULL,
    body_ratio REAL NOT NULL,
    upper_wick_ratio REAL NOT NULL,
    lower_wick_ratio REAL NOT NULL,
    sequence_tag TEXT NOT NULL,
    velocity REAL NOT NULL,
    strength_label TEXT NOT NULL,
    breakout_detected INTEGER NOT NULL DEFAULT 0,
    fake_breakout_detected INTEGER NOT NULL DEFAULT 0,
    price_rejection_detected INTEGER NOT NULL DEFAULT 0,
    continuation_detected INTEGER NOT NULL DEFAULT 0,
    strength_loss_detected INTEGER NOT NULL DEFAULT 0,
    reversal_detected INTEGER NOT NULL DEFAULT 0,
    lateralization_detected INTEGER NOT NULL DEFAULT 0,
    prev_high REAL NOT NULL,
    prev_low REAL NOT NULL,
    defense_region TEXT,
    lot_context TEXT,
    free_space_ratio REAL NOT NULL DEFAULT 0,
    volatility REAL NOT NULL DEFAULT 0,
    market_context TEXT NOT NULL,
    participating_strategies_json TEXT NOT NULL,
    potential_direction TEXT NOT NULL,
    decision TEXT NOT NULL,
    trade_id TEXT,
    outcome TEXT NOT NULL DEFAULT 'UNTRADED',
    observed_outcome TEXT,
    scenario_id TEXT,
    similarity_score REAL NOT NULL DEFAULT 0,
    combo_key TEXT,
    feature_vector_json TEXT NOT NULL,
    data_split TEXT NOT NULL DEFAULT 'TRAIN',
    observed_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ai_scenarios (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    environment TEXT NOT NULL DEFAULT 'DEMO',
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    duration_minutes INTEGER NOT NULL,
    sequence_tag TEXT NOT NULL,
    market_context TEXT NOT NULL,
    potential_direction TEXT NOT NULL,
    participating_strategies_json TEXT NOT NULL,
    centroid_features_json TEXT NOT NULL,
    sample_differences_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'EXPERIMENTAL',
    occurrences INTEGER NOT NULL DEFAULT 0,
    executed_trades INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0,
    losses INTEGER NOT NULL DEFAULT 0,
    draws INTEGER NOT NULL DEFAULT 0,
    rejected_count INTEGER NOT NULL DEFAULT 0,
    observed_wins INTEGER NOT NULL DEFAULT 0,
    observed_losses INTEGER NOT NULL DEFAULT 0,
    win_rate_percent REAL NOT NULL DEFAULT 0,
    observed_win_rate_percent REAL NOT NULL DEFAULT 0,
    recent_win_rate_percent REAL NOT NULL DEFAULT 0,
    train_wins INTEGER NOT NULL DEFAULT 0,
    train_total INTEGER NOT NULL DEFAULT 0,
    val_wins INTEGER NOT NULL DEFAULT 0,
    val_total INTEGER NOT NULL DEFAULT 0,
    cumulative_profit REAL NOT NULL DEFAULT 0,
    statistical_confidence REAL NOT NULL DEFAULT 0,
    is_degrading INTEGER NOT NULL DEFAULT 0,
    discovered_by_ai INTEGER NOT NULL DEFAULT 1,
    first_seen_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ai_combinations (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    environment TEXT NOT NULL DEFAULT 'DEMO',
    strategy_key TEXT NOT NULL,
    strategy_ids_json TEXT NOT NULL,
    strategy_names_json TEXT NOT NULL,
    direction TEXT NOT NULL,
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    occurrences INTEGER NOT NULL DEFAULT 0,
    executed_trades INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0,
    losses INTEGER NOT NULL DEFAULT 0,
    draws INTEGER NOT NULL DEFAULT 0,
    observed_wins INTEGER NOT NULL DEFAULT 0,
    observed_losses INTEGER NOT NULL DEFAULT 0,
    win_rate_percent REAL NOT NULL DEFAULT 0,
    baseline_max_individual_win_rate REAL NOT NULL DEFAULT 0,
    synergy_delta REAL NOT NULL DEFAULT 0,
    correlation_warning INTEGER NOT NULL DEFAULT 0,
    correlation_note TEXT,
    cumulative_profit REAL NOT NULL DEFAULT 0,
    statistical_confidence REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'EXPERIMENTAL',
    last_seen_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ai_decisions (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    environment TEXT NOT NULL DEFAULT 'DEMO',
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    duration_minutes INTEGER NOT NULL,
    direction TEXT NOT NULL,
    technical_score REAL NOT NULL,
    historical_win_rate REAL,
    statistical_confidence REAL NOT NULL,
    sample_size INTEGER NOT NULL,
    sample_status TEXT NOT NULL,
    similarity_score REAL NOT NULL,
    recognized_scenario_id TEXT,
    recognized_combo_key TEXT,
    participating_strategies_json TEXT NOT NULL,
    decision TEXT NOT NULL,
    reasons_json TEXT NOT NULL,
    historical_reference TEXT NOT NULL,
    trade_id TEXT,
    outcome TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ai_model_versions (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    environment TEXT NOT NULL DEFAULT 'DEMO',
    version INTEGER NOT NULL,
    source TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 0,
    train_samples INTEGER NOT NULL DEFAULT 0,
    val_samples INTEGER NOT NULL DEFAULT 0,
    train_win_rate REAL NOT NULL DEFAULT 0,
    val_win_rate REAL NOT NULL DEFAULT 0,
    recent_win_rate REAL NOT NULL DEFAULT 0,
    drift_detected INTEGER NOT NULL DEFAULT 0,
    weights_json TEXT NOT NULL,
    notes TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ai_trade_links (
    trade_id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    environment TEXT NOT NULL DEFAULT 'DEMO',
    observation_id TEXT,
    scenario_id TEXT,
    combo_key TEXT,
    decision_id TEXT,
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    duration_minutes INTEGER NOT NULL,
    hour_utc INTEGER NOT NULL,
    direction TEXT NOT NULL,
    market_context TEXT NOT NULL,
    participating_strategies_json TEXT NOT NULL,
    data_split TEXT NOT NULL,
    outcome TEXT,
    profit REAL,
    learned INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    settled_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS ai_candles (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    environment TEXT NOT NULL DEFAULT 'DEMO',
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    candle_time INTEGER NOT NULL,
    open REAL NOT NULL,
    high REAL NOT NULL,
    low REAL NOT NULL,
    close REAL NOT NULL,
    volume REAL REAL NOT NULL DEFAULT 0,
    saved_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ai_video_studies (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    environment TEXT NOT NULL DEFAULT 'DEMO',
    title TEXT NOT NULL,
    source_type TEXT NOT NULL,
    source_url_or_path TEXT NOT NULL,
    strategy_category TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'AGUARDANDO_ESTUDO',
    professor_or_source TEXT NOT NULL,
    duration_seconds INTEGER NOT NULL DEFAULT 0,
    transcript_json TEXT NOT NULL,
    extracted_rules_json TEXT NOT NULL,
    visual_analysis_notes_json TEXT NOT NULL,
    comprehension_score_percent REAL NOT NULL DEFAULT 0,
    validated_by_user INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ai_imagined_scenarios (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    environment TEXT NOT NULL DEFAULT 'DEMO',
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    candle_time INTEGER NOT NULL,
    price_region TEXT,
    scenario_type TEXT NOT NULL,
    title TEXT NOT NULL,
    predicted_direction TEXT NOT NULL,
    evidences_json TEXT NOT NULL,
    confirmations_json TEXT NOT NULL,
    invalidations_json TEXT NOT NULL,
    matched_scenario_ids_json TEXT NOT NULL,
    historical_win_rate REAL,
    historical_occurrences INTEGER NOT NULL DEFAULT 0,
    similarity_score REAL NOT NULL DEFAULT 0,
    is_certainty INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'IMAGINADO',
    actual_direction TEXT,
    resolved_close REAL,
    comparison_note TEXT,
    created_at INTEGER NOT NULL,
    resolved_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS ai_live_trade_tracking (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    environment TEXT NOT NULL DEFAULT 'DEMO',
    trade_id TEXT NOT NULL,
    asset TEXT NOT NULL,
    timeframe_seconds INTEGER NOT NULL,
    duration_minutes INTEGER NOT NULL,
    strategy_id TEXT,
    direction TEXT NOT NULL,
    entry_price REAL NOT NULL,
    current_price REAL,
    max_favorable_excursion REAL NOT NULL DEFAULT 0,
    max_adverse_excursion REAL NOT NULL DEFAULT 0,
    still_valid INTEGER NOT NULL DEFAULT 1,
    entry_conditions_json TEXT NOT NULL,
    invalidation_conditions_json TEXT NOT NULL,
    checkpoints_json TEXT NOT NULL,
    imagined_scenario_ids_json TEXT NOT NULL,
    scenario_id TEXT,
    predicted_thesis TEXT NOT NULL,
    confirmed_outcome TEXT,
    profit REAL,
    what_worked_json TEXT NOT NULL DEFAULT '[]',
    what_failed_json TEXT NOT NULL DEFAULT '[]',
    lesson_summary TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    closed_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS ai_strategy_memory (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    strategy_id TEXT NOT NULL,
    strategy_name TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    total_observations INTEGER NOT NULL DEFAULT 0,
    executed_trades INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0,
    losses INTEGER NOT NULL DEFAULT 0,
    draws INTEGER NOT NULL DEFAULT 0,
    win_rate_percent REAL NOT NULL DEFAULT 0,
    best_contexts_json TEXT NOT NULL DEFAULT '[]',
    worst_contexts_json TEXT NOT NULL DEFAULT '[]',
    learned_lessons_json TEXT NOT NULL DEFAULT '[]',
    confirmed_rules_json TEXT NOT NULL DEFAULT '[]',
    observed_assets_json TEXT NOT NULL DEFAULT '[]',
    observed_timeframes_json TEXT NOT NULL DEFAULT '[]',
    last_trade_outcome TEXT,
    last_updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ai_knowledge_versions (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    change_reason TEXT NOT NULL,
    previous_state_json TEXT,
    new_state_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ai_backups (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    file_path TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    error_message TEXT,
    summary_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
`);

function ensureColumn(table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

// Non-destructive migration for existing SQLite databases created before environment isolation & rich continuous learning
ensureColumn('ai_observations', 'environment', "TEXT NOT NULL DEFAULT 'DEMO'");
ensureColumn('ai_observations', 'pullback_detected', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('ai_observations', 'price_region', 'TEXT');
ensureColumn('ai_observations', 'support_resistance_json', 'TEXT');
ensureColumn('ai_observations', 'rejection_reason', 'TEXT');

ensureColumn('ai_scenarios', 'environment', "TEXT NOT NULL DEFAULT 'DEMO'");
ensureColumn('ai_scenarios', 'price_region', 'TEXT');
ensureColumn('ai_scenarios', 'confirmations_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('ai_scenarios', 'invalidations_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('ai_scenarios', 'last_outcome', 'TEXT');
ensureColumn('ai_scenarios', 'observed_assets_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('ai_scenarios', 'observed_timeframes_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('ai_scenarios', 'knowledge_version', 'INTEGER NOT NULL DEFAULT 1');

ensureColumn('ai_combinations', 'environment', "TEXT NOT NULL DEFAULT 'DEMO'");
ensureColumn('ai_decisions', 'environment', "TEXT NOT NULL DEFAULT 'DEMO'");
ensureColumn('ai_model_versions', 'environment', "TEXT NOT NULL DEFAULT 'DEMO'");
ensureColumn('ai_trade_links', 'environment', "TEXT NOT NULL DEFAULT 'DEMO'");

// Drop legacy unique indexes that lacked environment so BACKTEST / DEMO / REAL never overwrite each other
db.exec(`
  DROP INDEX IF EXISTS idx_ai_obs_unique;
  DROP INDEX IF EXISTS idx_ai_combo_unique;

  CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_obs_env_unique
    ON ai_observations(user_key, environment, asset, timeframe_seconds, candle_time);
  CREATE INDEX IF NOT EXISTS idx_ai_obs_user_time
    ON ai_observations(user_key, observed_at DESC);
  CREATE INDEX IF NOT EXISTS idx_ai_obs_user_env_time
    ON ai_observations(user_key, environment, observed_at DESC);
  CREATE INDEX IF NOT EXISTS idx_ai_obs_user_scenario
    ON ai_observations(user_key, scenario_id);

  CREATE INDEX IF NOT EXISTS idx_ai_scenarios_user_lookup
    ON ai_scenarios(user_key, environment, asset, timeframe_seconds, potential_direction);

  CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_combo_env_unique
    ON ai_combinations(user_key, environment, strategy_key, direction, asset, timeframe_seconds);
  CREATE INDEX IF NOT EXISTS idx_ai_combo_user_seen
    ON ai_combinations(user_key, environment, last_seen_at DESC);

  CREATE INDEX IF NOT EXISTS idx_ai_decisions_user_time
    ON ai_decisions(user_key, environment, created_at DESC);

  CREATE INDEX IF NOT EXISTS idx_ai_models_user_ver
    ON ai_model_versions(user_key, version DESC);

  CREATE INDEX IF NOT EXISTS idx_ai_trade_links_user
    ON ai_trade_links(user_key, environment, learned, created_at DESC);

  CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_candles_unique
    ON ai_candles(user_key, asset, timeframe_seconds, candle_time);
  CREATE INDEX IF NOT EXISTS idx_ai_candles_lookup
    ON ai_candles(user_key, asset, timeframe_seconds, candle_time DESC);

  CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_imagined_unique
    ON ai_imagined_scenarios(user_key, environment, asset, timeframe_seconds, candle_time, scenario_type);
  CREATE INDEX IF NOT EXISTS idx_ai_imagined_pending
    ON ai_imagined_scenarios(user_key, environment, status, candle_time DESC);

  CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_live_track_trade
    ON ai_live_trade_tracking(trade_id);
  CREATE INDEX IF NOT EXISTS idx_ai_live_track_user
    ON ai_live_trade_tracking(user_key, environment, updated_at DESC);

  CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_strategy_mem_unique
    ON ai_strategy_memory(user_key, strategy_id);

  CREATE INDEX IF NOT EXISTS idx_ai_knowledge_ver_user
    ON ai_knowledge_versions(user_key, created_at DESC);

  CREATE INDEX IF NOT EXISTS idx_ai_backups_user
    ON ai_backups(user_key, created_at DESC);
`);

let lastAiDbWriteAt: number | null = null;
let lastAiDbError: string | null = null;

function markAiDbWriteOk(): void {
  lastAiDbWriteAt = Date.now();
  lastAiDbError = null;
}

export function recordAiDatabaseError(err: unknown): void {
  lastAiDbError = err instanceof Error ? err.message : String(err);
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function upsertAiCandlesBatch(
  userKey: string,
  environment: AiEnvironment,
  asset: string,
  timeframeSeconds: number,
  candles: Candle[],
): number {
  if (!candles || candles.length === 0) return 0;
  const now = Date.now();
  const stmt = db.prepare(`
    INSERT INTO ai_candles (id, user_key, environment, asset, timeframe_seconds, candle_time, open, high, low, close, volume, saved_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_key, asset, timeframe_seconds, candle_time) DO UPDATE SET
      open = excluded.open,
      high = excluded.high,
      low = excluded.low,
      close = excluded.close,
      volume = excluded.volume,
      saved_at = excluded.saved_at
  `);
  db.exec('BEGIN');
  try {
    for (const c of candles) {
      if (!Number.isFinite(c.from) || c.from <= 0) continue;
      const id = crypto
        .createHash('sha1')
        .update(`${userKey}|${asset}|${timeframeSeconds}|${c.from}`)
        .digest('hex')
        .slice(0, 20);
      stmt.run(
        id,
        userKey,
        environment,
        asset,
        timeframeSeconds,
        Math.floor(c.from),
        c.open,
        c.max,
        c.min,
        c.close,
        c.volume ?? 0,
        now,
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  }
  return candles.length;
}

export function getAiPersistedCandlesCount(userKey: string, environment?: AiEnvironment): number {
  const row = environment
    ? (db.prepare('SELECT COUNT(*) AS cnt FROM ai_candles WHERE user_key = ? AND environment = ?').get(userKey, environment) as { cnt?: number } | undefined)
    : (db.prepare('SELECT COUNT(*) AS cnt FROM ai_candles WHERE user_key = ?').get(userKey) as { cnt?: number } | undefined);
  return Number(row?.cnt ?? 0);
}

export function upsertAiObservation(userKey: string, obs: AiObservationRecord): void {
  const env: AiEnvironment = obs.environment ?? 'DEMO';
  try {
    db.prepare(`
      INSERT INTO ai_observations (
        id, user_key, environment, asset, market_category, timeframe_seconds, duration_minutes,
        candle_time, hour_utc, open, high, low, close, color, body_size, body_ratio,
        upper_wick_ratio, lower_wick_ratio, sequence_tag, velocity, strength_label,
        breakout_detected, fake_breakout_detected, price_rejection_detected,
        continuation_detected, strength_loss_detected, reversal_detected, lateralization_detected,
        prev_high, prev_low, defense_region, lot_context, free_space_ratio, volatility,
        market_context, participating_strategies_json, potential_direction, decision,
        trade_id, outcome, observed_outcome, scenario_id, similarity_score, combo_key,
        pullback_detected, price_region, support_resistance_json, rejection_reason,
        feature_vector_json, data_split, observed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_key, environment, asset, timeframe_seconds, candle_time) DO UPDATE SET
        participating_strategies_json = excluded.participating_strategies_json,
        potential_direction = excluded.potential_direction,
        decision = CASE WHEN ai_observations.outcome IN ('WIN','LOSS','EQUAL') THEN ai_observations.decision ELSE excluded.decision END,
        trade_id = COALESCE(excluded.trade_id, ai_observations.trade_id),
        observed_outcome = COALESCE(excluded.observed_outcome, ai_observations.observed_outcome),
        scenario_id = COALESCE(excluded.scenario_id, ai_observations.scenario_id),
        similarity_score = MAX(ai_observations.similarity_score, excluded.similarity_score),
        combo_key = COALESCE(excluded.combo_key, ai_observations.combo_key),
        pullback_detected = MAX(ai_observations.pullback_detected, excluded.pullback_detected),
        price_region = COALESCE(excluded.price_region, ai_observations.price_region),
        support_resistance_json = COALESCE(excluded.support_resistance_json, ai_observations.support_resistance_json),
        rejection_reason = COALESCE(excluded.rejection_reason, ai_observations.rejection_reason),
        observed_at = excluded.observed_at
    `).run(
      obs.id,
      userKey,
      env,
      obs.asset,
      obs.marketCategory,
      obs.timeframeSeconds,
      obs.durationMinutes,
      obs.candleTime,
      obs.hourUtc,
      obs.open,
      obs.high,
      obs.low,
      obs.close,
      obs.color,
      obs.bodySize,
      obs.bodyRatio,
      obs.upperWickRatio,
      obs.lowerWickRatio,
      obs.sequenceTag,
      obs.velocity,
      obs.strengthLabel,
      obs.breakoutDetected ? 1 : 0,
      obs.fakeBreakoutDetected ? 1 : 0,
      obs.priceRejectionDetected ? 1 : 0,
      obs.continuationDetected ? 1 : 0,
      obs.strengthLossDetected ? 1 : 0,
      obs.reversalDetected ? 1 : 0,
      obs.lateralizationDetected ? 1 : 0,
      obs.prevHigh,
      obs.prevLow,
      obs.defenseRegion,
      obs.lotContext,
      obs.freeSpaceRatio,
      obs.volatility,
      obs.marketContext,
      JSON.stringify(obs.participatingStrategies),
      obs.potentialDirection,
      obs.decision,
      obs.tradeId,
      obs.outcome,
      obs.observedOutcome,
      obs.scenarioId,
      obs.similarityScore,
      obs.comboKey,
      obs.pullbackDetected ? 1 : 0,
      obs.priceRegion ?? null,
      obs.supportResistanceJson ?? null,
      obs.rejectionReason ?? null,
      JSON.stringify(obs.featureVector),
      obs.dataSplit,
      obs.observedAt,
    );
    markAiDbWriteOk();
  } catch (err) {
    recordAiDatabaseError(err);
    throw err;
  }
}

function mapObservationRow(r: Record<string, unknown>): AiObservationRecord {
  return {
    id: String(r.id),
    environment: (r.environment ? String(r.environment) : 'DEMO') as AiEnvironment,
    asset: String(r.asset),
    marketCategory: String(r.market_category) as MarketCategory,
    timeframeSeconds: Number(r.timeframe_seconds),
    durationMinutes: Number(r.duration_minutes),
    candleTime: Number(r.candle_time),
    hourUtc: Number(r.hour_utc),
    open: Number(r.open),
    high: Number(r.high),
    low: Number(r.low),
    close: Number(r.close),
    color: String(r.color) as AiObservationRecord['color'],
    bodySize: Number(r.body_size),
    bodyRatio: Number(r.body_ratio),
    upperWickRatio: Number(r.upper_wick_ratio),
    lowerWickRatio: Number(r.lower_wick_ratio),
    sequenceTag: String(r.sequence_tag),
    velocity: Number(r.velocity),
    strengthLabel: String(r.strength_label),
    breakoutDetected: Boolean(r.breakout_detected),
    fakeBreakoutDetected: Boolean(r.fake_breakout_detected),
    priceRejectionDetected: Boolean(r.price_rejection_detected),
    continuationDetected: Boolean(r.continuation_detected),
    strengthLossDetected: Boolean(r.strength_loss_detected),
    reversalDetected: Boolean(r.reversal_detected),
    lateralizationDetected: Boolean(r.lateralization_detected),
    prevHigh: Number(r.prev_high),
    prevLow: Number(r.prev_low),
    defenseRegion: r.defense_region ? String(r.defense_region) : null,
    lotContext: r.lot_context ? String(r.lot_context) : null,
    freeSpaceRatio: Number(r.free_space_ratio),
    volatility: Number(r.volatility),
    marketContext: String(r.market_context),
    participatingStrategies: parseJson<ConcreteStrategyId[]>(r.participating_strategies_json as string, []),
    potentialDirection: String(r.potential_direction) as TradeDirection | 'HOLD',
    decision: String(r.decision) as AiDecisionOutcome,
    tradeId: r.trade_id ? String(r.trade_id) : null,
    outcome: String(r.outcome) as AiObservationRecord['outcome'],
    observedOutcome: r.observed_outcome ? (String(r.observed_outcome) as 'WIN' | 'LOSS' | 'EQUAL') : null,
    scenarioId: r.scenario_id ? String(r.scenario_id) : null,
    similarityScore: Number(r.similarity_score),
    comboKey: r.combo_key ? String(r.combo_key) : null,
    pullbackDetected: Boolean(r.pullback_detected),
    priceRegion: r.price_region ? String(r.price_region) : null,
    supportResistanceJson: r.support_resistance_json ? String(r.support_resistance_json) : null,
    rejectionReason: r.rejection_reason ? String(r.rejection_reason) : null,
    featureVector: parseJson<AiFeatureVector>(r.feature_vector_json as string, {} as AiFeatureVector),
    dataSplit: String(r.data_split) as AiDataSplit,
    observedAt: Number(r.observed_at),
  };
}

export function listAiObservations(
  userKey: string,
  limit = 200,
  environment?: AiEnvironment,
): AiObservationRecord[] {
  const rows = environment
    ? (db
        .prepare('SELECT * FROM ai_observations WHERE user_key = ? AND environment = ? ORDER BY observed_at DESC LIMIT ?')
        .all(userKey, environment, limit) as Array<Record<string, unknown>>)
    : (db
        .prepare('SELECT * FROM ai_observations WHERE user_key = ? ORDER BY observed_at DESC LIMIT ?')
        .all(userKey, limit) as Array<Record<string, unknown>>);
  return rows.map(mapObservationRow);
}

export function listPendingObservedOutcomeRows(
  userKey: string,
  environment: AiEnvironment,
  asset: string,
  timeframeSeconds: number,
  maxCandleTime: number,
): AiObservationRecord[] {
  const rows = db
    .prepare(
      `SELECT * FROM ai_observations
       WHERE user_key = ? AND environment = ? AND asset = ? AND timeframe_seconds = ?
         AND observed_outcome IS NULL
         AND potential_direction IN ('CALL', 'PUT')
         AND candle_time <= ?
       ORDER BY candle_time ASC LIMIT 40`,
    )
    .all(userKey, environment, asset, timeframeSeconds, maxCandleTime) as Array<Record<string, unknown>>;
  return rows.map(mapObservationRow);
}

export function getAiObservationById(observationId: string): AiObservationRecord | null {
  const row = db
    .prepare('SELECT * FROM ai_observations WHERE id = ? LIMIT 1')
    .get(observationId) as Record<string, unknown> | undefined;
  return row ? mapObservationRow(row) : null;
}

export function listRecentResolvedObservationsByScenario(
  userKey: string,
  scenarioId: string,
  limit = 10,
): AiObservationRecord[] {
  const rows = db
    .prepare(
      `SELECT * FROM ai_observations
       WHERE user_key = ? AND scenario_id = ? AND observed_outcome IN ('WIN', 'LOSS')
       ORDER BY candle_time DESC LIMIT ?`,
    )
    .all(userKey, scenarioId, limit) as Array<Record<string, unknown>>;
  return rows.map(mapObservationRow);
}

export function markAiObservationOutcome(
  observationId: string,
  updates: { observedOutcome?: 'WIN' | 'LOSS' | 'EQUAL'; outcome?: AiObservationRecord['outcome']; tradeId?: string },
): void {
  db.prepare(`
    UPDATE ai_observations
    SET
      observed_outcome = COALESCE(?, observed_outcome),
      outcome = COALESCE(?, outcome),
      trade_id = COALESCE(?, trade_id)
    WHERE id = ?
  `).run(updates.observedOutcome ?? null, updates.outcome ?? null, updates.tradeId ?? null, observationId);
}

export function markAiObservationDecisionRejected(
  observationId: string,
  rejectionReason: string,
): void {
  try {
    db.prepare(`
      UPDATE ai_observations
      SET decision = 'REJECTED', outcome = 'UNTRADED', rejection_reason = ?
      WHERE id = ?
    `).run(rejectionReason, observationId);
    markAiDbWriteOk();
  } catch (err) {
    recordAiDatabaseError(err);
  }
}

export function upsertAiScenario(userKey: string, scenario: AiScenarioRecord): void {
  const env: AiEnvironment = scenario.environment ?? 'DEMO';
  try {
    db.prepare(`
      INSERT INTO ai_scenarios (
        id, user_key, environment, asset, timeframe_seconds, duration_minutes, sequence_tag, market_context,
        price_region, confirmations_json, invalidations_json, last_outcome, observed_assets_json, observed_timeframes_json, knowledge_version,
        potential_direction, participating_strategies_json, centroid_features_json, sample_differences_json,
        status, occurrences, executed_trades, wins, losses, draws, rejected_count,
        observed_wins, observed_losses, win_rate_percent, observed_win_rate_percent, recent_win_rate_percent,
        train_wins, train_total, val_wins, val_total, cumulative_profit, statistical_confidence,
        is_degrading, discovered_by_ai, first_seen_at, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        price_region = COALESCE(excluded.price_region, ai_scenarios.price_region),
        confirmations_json = excluded.confirmations_json,
        invalidations_json = excluded.invalidations_json,
        last_outcome = COALESCE(excluded.last_outcome, ai_scenarios.last_outcome),
        observed_assets_json = excluded.observed_assets_json,
        observed_timeframes_json = excluded.observed_timeframes_json,
        knowledge_version = MAX(ai_scenarios.knowledge_version, excluded.knowledge_version),
        participating_strategies_json = excluded.participating_strategies_json,
        centroid_features_json = excluded.centroid_features_json,
        sample_differences_json = excluded.sample_differences_json,
        status = excluded.status,
        occurrences = excluded.occurrences,
        executed_trades = excluded.executed_trades,
        wins = excluded.wins,
        losses = excluded.losses,
        draws = excluded.draws,
        rejected_count = excluded.rejected_count,
        observed_wins = excluded.observed_wins,
        observed_losses = excluded.observed_losses,
        win_rate_percent = excluded.win_rate_percent,
        observed_win_rate_percent = excluded.observed_win_rate_percent,
        recent_win_rate_percent = excluded.recent_win_rate_percent,
        train_wins = excluded.train_wins,
        train_total = excluded.train_total,
        val_wins = excluded.val_wins,
        val_total = excluded.val_total,
        cumulative_profit = excluded.cumulative_profit,
        statistical_confidence = excluded.statistical_confidence,
        is_degrading = excluded.is_degrading,
        last_seen_at = excluded.last_seen_at
    `).run(
      scenario.id,
      userKey,
      env,
      scenario.asset,
      scenario.timeframeSeconds,
      scenario.durationMinutes,
      scenario.sequenceTag,
      scenario.marketContext,
      scenario.priceRegion ?? null,
      JSON.stringify(scenario.confirmations ?? []),
      JSON.stringify(scenario.invalidations ?? []),
      scenario.lastOutcome ?? null,
      JSON.stringify(scenario.observedAssets ?? [scenario.asset]),
      JSON.stringify(scenario.observedTimeframes ?? [scenario.timeframeSeconds]),
      scenario.knowledgeVersion ?? 1,
      scenario.potentialDirection,
      JSON.stringify(scenario.participatingStrategies),
      JSON.stringify(scenario.centroidFeatures),
      JSON.stringify(scenario.sampleDifferences),
      scenario.status,
      scenario.occurrences,
      scenario.executedTrades,
      scenario.wins,
      scenario.losses,
      scenario.draws,
      scenario.rejectedCount,
      scenario.observedWins,
      scenario.observedLosses,
      scenario.winRatePercent,
      scenario.observedWinRatePercent,
      scenario.recentWinRatePercent,
      scenario.trainWins,
      scenario.trainTotal,
      scenario.valWins,
      scenario.valTotal,
      scenario.cumulativeProfit,
      scenario.statisticalConfidence,
      scenario.isDegrading ? 1 : 0,
      scenario.discoveredByAi ? 1 : 0,
      scenario.firstSeenAt,
      scenario.lastSeenAt,
    );
    markAiDbWriteOk();
  } catch (err) {
    recordAiDatabaseError(err);
    throw err;
  }
}

function mapScenarioRow(r: Record<string, unknown>): AiScenarioRecord {
  const asset = String(r.asset);
  const tf = Number(r.timeframe_seconds);
  return {
    id: String(r.id),
    environment: (r.environment ? String(r.environment) : 'DEMO') as AiEnvironment,
    asset,
    timeframeSeconds: tf,
    durationMinutes: Number(r.duration_minutes),
    sequenceTag: String(r.sequence_tag),
    marketContext: String(r.market_context),
    priceRegion: r.price_region ? String(r.price_region) : null,
    confirmations: parseJson<string[]>(r.confirmations_json as string, []),
    invalidations: parseJson<string[]>(r.invalidations_json as string, []),
    lastOutcome: r.last_outcome ? (String(r.last_outcome) as 'WIN' | 'LOSS' | 'EQUAL') : null,
    observedAssets: parseJson<string[]>(r.observed_assets_json as string, [asset]),
    observedTimeframes: parseJson<number[]>(r.observed_timeframes_json as string, [tf]),
    knowledgeVersion: Number(r.knowledge_version ?? 1),
    potentialDirection: String(r.potential_direction) as TradeDirection | 'HOLD',
    participatingStrategies: parseJson<ConcreteStrategyId[]>(r.participating_strategies_json as string, []),
    centroidFeatures: parseJson<AiFeatureVector>(r.centroid_features_json as string, {} as AiFeatureVector),
    sampleDifferences: parseJson<string[]>(r.sample_differences_json as string, []),
    status: String(r.status) as AiPatternStatus,
    occurrences: Number(r.occurrences),
    executedTrades: Number(r.executed_trades),
    wins: Number(r.wins),
    losses: Number(r.losses),
    draws: Number(r.draws),
    rejectedCount: Number(r.rejected_count),
    observedWins: Number(r.observed_wins),
    observedLosses: Number(r.observed_losses),
    winRatePercent: Number(r.win_rate_percent),
    observedWinRatePercent: Number(r.observed_win_rate_percent),
    recentWinRatePercent: Number(r.recent_win_rate_percent),
    trainWins: Number(r.train_wins),
    trainTotal: Number(r.train_total),
    valWins: Number(r.val_wins),
    valTotal: Number(r.val_total),
    cumulativeProfit: Number(r.cumulative_profit),
    statisticalConfidence: Number(r.statistical_confidence),
    isDegrading: Boolean(r.is_degrading),
    discoveredByAi: Boolean(r.discovered_by_ai),
    firstSeenAt: Number(r.first_seen_at),
    lastSeenAt: Number(r.last_seen_at),
  };
}

export function listAiScenarios(
  userKey: string,
  filters?: {
    environment?: AiEnvironment;
    asset?: string;
    timeframeSeconds?: number;
    direction?: TradeDirection | 'HOLD';
    limit?: number;
  },
): AiScenarioRecord[] {
  const clauses: string[] = ['user_key = ?'];
  const params: Array<string | number> = [userKey];
  if (filters?.environment) {
    clauses.push('environment = ?');
    params.push(filters.environment);
  }
  if (filters?.asset) {
    clauses.push('asset = ?');
    params.push(filters.asset);
  }
  if (filters?.timeframeSeconds !== undefined) {
    clauses.push('timeframe_seconds = ?');
    params.push(filters.timeframeSeconds);
  }
  if (filters?.direction) {
    clauses.push('potential_direction = ?');
    params.push(filters.direction);
  }
  const limit = Math.max(1, Math.min(500, filters?.limit ?? 200));
  const rows = db
    .prepare(`SELECT * FROM ai_scenarios WHERE ${clauses.join(' AND ')} ORDER BY last_seen_at DESC LIMIT ?`)
    .all(...params, limit) as Array<Record<string, unknown>>;
  return rows.map(mapScenarioRow);
}

export function getAiScenarioById(userKey: string, scenarioId: string): AiScenarioRecord | null {
  const row = db
    .prepare('SELECT * FROM ai_scenarios WHERE user_key = ? AND id = ? LIMIT 1')
    .get(userKey, scenarioId) as Record<string, unknown> | undefined;
  return row ? mapScenarioRow(row) : null;
}

export function updateAiScenarioStatus(userKey: string, scenarioId: string, status: AiPatternStatus): boolean {
  const res = db
    .prepare('UPDATE ai_scenarios SET status = ?, last_seen_at = ? WHERE user_key = ? AND id = ?')
    .run(status, Date.now(), userKey, scenarioId);
  return Number(res.changes ?? 0) > 0;
}

export function upsertAiCombination(userKey: string, combo: AiCombinationRecord): void {
  const env: AiEnvironment = combo.environment ?? 'DEMO';
  db.prepare(`
    INSERT INTO ai_combinations (
      id, user_key, environment, strategy_key, strategy_ids_json, strategy_names_json, direction,
      asset, timeframe_seconds, occurrences, executed_trades, wins, losses, draws,
      observed_wins, observed_losses, win_rate_percent, baseline_max_individual_win_rate,
      synergy_delta, correlation_warning, correlation_note, cumulative_profit,
      statistical_confidence, status, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_key, environment, strategy_key, direction, asset, timeframe_seconds) DO UPDATE SET
      occurrences = excluded.occurrences,
      executed_trades = excluded.executed_trades,
      wins = excluded.wins,
      losses = excluded.losses,
      draws = excluded.draws,
      observed_wins = excluded.observed_wins,
      observed_losses = excluded.observed_losses,
      win_rate_percent = excluded.win_rate_percent,
      baseline_max_individual_win_rate = excluded.baseline_max_individual_win_rate,
      synergy_delta = excluded.synergy_delta,
      correlation_warning = excluded.correlation_warning,
      correlation_note = excluded.correlation_note,
      cumulative_profit = excluded.cumulative_profit,
      statistical_confidence = excluded.statistical_confidence,
      status = excluded.status,
      last_seen_at = excluded.last_seen_at
  `).run(
    combo.id,
    userKey,
    env,
    combo.strategyKey,
    JSON.stringify(combo.strategyIds),
    JSON.stringify(combo.strategyNames),
    combo.direction,
    combo.asset,
    combo.timeframeSeconds,
    combo.occurrences,
    combo.executedTrades,
    combo.wins,
    combo.losses,
    combo.draws,
    combo.observedWins,
    combo.observedLosses,
    combo.winRatePercent,
    combo.baselineMaxIndividualWinRate,
    combo.synergyDelta,
    combo.correlationWarning ? 1 : 0,
    combo.correlationNote,
    combo.cumulativeProfit,
    combo.statisticalConfidence,
    combo.status,
    combo.lastSeenAt,
  );
}

export function getAiCombination(
  userKey: string,
  strategyKey: string,
  direction: TradeDirection,
  asset: string,
  timeframeSeconds: number,
  environment: AiEnvironment = 'DEMO',
): AiCombinationRecord | null {
  const row = db
    .prepare(
      `SELECT * FROM ai_combinations
       WHERE user_key = ? AND environment = ? AND strategy_key = ? AND direction = ? AND asset = ? AND timeframe_seconds = ? LIMIT 1`,
    )
    .get(userKey, environment, strategyKey, direction, asset, timeframeSeconds) as Record<string, unknown> | undefined;
  return row ? mapCombinationRow(row) : null;
}

function mapCombinationRow(r: Record<string, unknown>): AiCombinationRecord {
  return {
    id: String(r.id),
    environment: (r.environment ? String(r.environment) : 'DEMO') as AiEnvironment,
    strategyKey: String(r.strategy_key),
    strategyIds: parseJson<ConcreteStrategyId[]>(r.strategy_ids_json as string, []),
    strategyNames: parseJson<string[]>(r.strategy_names_json as string, []),
    direction: String(r.direction) as TradeDirection,
    asset: String(r.asset),
    timeframeSeconds: Number(r.timeframe_seconds),
    occurrences: Number(r.occurrences),
    executedTrades: Number(r.executed_trades),
    wins: Number(r.wins),
    losses: Number(r.losses),
    draws: Number(r.draws),
    observedWins: Number(r.observed_wins),
    observedLosses: Number(r.observed_losses),
    winRatePercent: Number(r.win_rate_percent),
    baselineMaxIndividualWinRate: Number(r.baseline_max_individual_win_rate),
    synergyDelta: Number(r.synergy_delta),
    correlationWarning: Boolean(r.correlation_warning),
    correlationNote: r.correlation_note ? String(r.correlation_note) : null,
    cumulativeProfit: Number(r.cumulative_profit),
    statisticalConfidence: Number(r.statistical_confidence),
    status: String(r.status) as AiPatternStatus,
    lastSeenAt: Number(r.last_seen_at),
  };
}

export function listAiCombinations(
  userKey: string,
  limit = 150,
  environment?: AiEnvironment,
): AiCombinationRecord[] {
  const rows = environment
    ? (db
        .prepare('SELECT * FROM ai_combinations WHERE user_key = ? AND environment = ? ORDER BY executed_trades DESC, occurrences DESC, last_seen_at DESC LIMIT ?')
        .all(userKey, environment, limit) as Array<Record<string, unknown>>)
    : (db
        .prepare('SELECT * FROM ai_combinations WHERE user_key = ? ORDER BY executed_trades DESC, occurrences DESC, last_seen_at DESC LIMIT ?')
        .all(userKey, limit) as Array<Record<string, unknown>>);
  return rows.map(mapCombinationRow);
}

export function insertAiDecision(userKey: string, decision: AiDecisionLogRecord): void {
  const env: AiEnvironment = decision.environment ?? 'DEMO';
  db.prepare(`
    INSERT INTO ai_decisions (
      id, user_key, environment, asset, timeframe_seconds, duration_minutes, direction,
      technical_score, historical_win_rate, statistical_confidence, sample_size,
      sample_status, similarity_score, recognized_scenario_id, recognized_combo_key,
      participating_strategies_json, decision, reasons_json, historical_reference,
      trade_id, outcome, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    decision.id,
    userKey,
    env,
    decision.asset,
    decision.timeframeSeconds,
    decision.durationMinutes,
    decision.direction,
    decision.technicalScore,
    decision.historicalWinRate,
    decision.statisticalConfidence,
    decision.sampleSize,
    decision.sampleStatus,
    decision.similarityScore,
    decision.recognizedScenarioId,
    decision.recognizedComboKey,
    JSON.stringify(decision.participatingStrategies),
    decision.decision,
    JSON.stringify(decision.reasons),
    decision.historicalReference,
    decision.tradeId,
    decision.outcome,
    decision.createdAt,
  );
}

export function updateAiDecisionOutcomeByTradeId(
  tradeId: string,
  outcome: 'WIN' | 'LOSS' | 'EQUAL' | 'PENDING',
): void {
  db.prepare('UPDATE ai_decisions SET outcome = ? WHERE trade_id = ?').run(outcome, tradeId);
}

export function linkAiDecisionToTrade(decisionId: string, tradeId: string): void {
  db.prepare("UPDATE ai_decisions SET trade_id = ?, outcome = 'PENDING' WHERE id = ?").run(tradeId, decisionId);
}

export function listAiDecisions(
  userKey: string,
  limit = 100,
  environment?: AiEnvironment,
): AiDecisionLogRecord[] {
  const rows = environment
    ? (db
        .prepare('SELECT * FROM ai_decisions WHERE user_key = ? AND environment = ? ORDER BY created_at DESC LIMIT ?')
        .all(userKey, environment, limit) as Array<Record<string, unknown>>)
    : (db
        .prepare('SELECT * FROM ai_decisions WHERE user_key = ? ORDER BY created_at DESC LIMIT ?')
        .all(userKey, limit) as Array<Record<string, unknown>>);
  return rows.map((r) => ({
    id: String(r.id),
    environment: (r.environment ? String(r.environment) : 'DEMO') as AiEnvironment,
    asset: String(r.asset),
    timeframeSeconds: Number(r.timeframe_seconds),
    durationMinutes: Number(r.duration_minutes),
    direction: String(r.direction) as TradeDirection | 'HOLD',
    technicalScore: Number(r.technical_score),
    historicalWinRate: r.historical_win_rate !== null && r.historical_win_rate !== undefined ? Number(r.historical_win_rate) : null,
    statisticalConfidence: Number(r.statistical_confidence),
    sampleSize: Number(r.sample_size),
    sampleStatus: String(r.sample_status) as AiDecisionLogRecord['sampleStatus'],
    similarityScore: Number(r.similarity_score),
    recognizedScenarioId: r.recognized_scenario_id ? String(r.recognized_scenario_id) : null,
    recognizedComboKey: r.recognized_combo_key ? String(r.recognized_combo_key) : null,
    participatingStrategies: parseJson<ConcreteStrategyId[]>(r.participating_strategies_json as string, []),
    decision: String(r.decision) as AiDecisionOutcome,
    reasons: parseJson<string[]>(r.reasons_json as string, []),
    historicalReference: String(r.historical_reference),
    tradeId: r.trade_id ? String(r.trade_id) : null,
    outcome: r.outcome ? (String(r.outcome) as AiDecisionLogRecord['outcome']) : null,
    createdAt: Number(r.created_at),
  }));
}

export interface AiTradeLinkRow {
  tradeId: string;
  environment?: AiEnvironment;
  observationId: string | null;
  scenarioId: string | null;
  comboKey: string | null;
  decisionId: string | null;
  asset: string;
  timeframeSeconds: number;
  durationMinutes: number;
  hourUtc: number;
  direction: TradeDirection;
  marketContext: string;
  participatingStrategies: ConcreteStrategyId[];
  dataSplit: AiDataSplit;
  outcome: 'WIN' | 'LOSS' | 'EQUAL' | null;
  profit: number | null;
  learned: boolean;
  createdAt: number;
  settledAt: number | null;
}

export function saveAiTradeLink(userKey: string, link: AiTradeLinkRow): void {
  const env: AiEnvironment = link.environment ?? 'DEMO';
  db.prepare(`
    INSERT INTO ai_trade_links (
      trade_id, user_key, environment, observation_id, scenario_id, combo_key, decision_id,
      asset, timeframe_seconds, duration_minutes, hour_utc, direction, market_context,
      participating_strategies_json, data_split, outcome, profit, learned, created_at, settled_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(trade_id) DO UPDATE SET
      outcome = COALESCE(excluded.outcome, ai_trade_links.outcome),
      profit = COALESCE(excluded.profit, ai_trade_links.profit),
      learned = MAX(ai_trade_links.learned, excluded.learned),
      settled_at = COALESCE(excluded.settled_at, ai_trade_links.settled_at)
  `).run(
    link.tradeId,
    userKey,
    env,
    link.observationId,
    link.scenarioId,
    link.comboKey,
    link.decisionId,
    link.asset,
    link.timeframeSeconds,
    link.durationMinutes,
    link.hourUtc,
    link.direction,
    link.marketContext,
    JSON.stringify(link.participatingStrategies),
    link.dataSplit,
    link.outcome,
    link.profit,
    link.learned ? 1 : 0,
    link.createdAt,
    link.settledAt,
  );
}

function mapTradeLinkRow(r: Record<string, unknown>): AiTradeLinkRow {
  return {
    tradeId: String(r.trade_id),
    environment: (r.environment ? String(r.environment) : 'DEMO') as AiEnvironment,
    observationId: r.observation_id ? String(r.observation_id) : null,
    scenarioId: r.scenario_id ? String(r.scenario_id) : null,
    comboKey: r.combo_key ? String(r.combo_key) : null,
    decisionId: r.decision_id ? String(r.decision_id) : null,
    asset: String(r.asset),
    timeframeSeconds: Number(r.timeframe_seconds),
    durationMinutes: Number(r.duration_minutes),
    hourUtc: Number(r.hour_utc),
    direction: String(r.direction) as TradeDirection,
    marketContext: String(r.market_context),
    participatingStrategies: parseJson<ConcreteStrategyId[]>(r.participating_strategies_json as string, []),
    dataSplit: String(r.data_split) as AiDataSplit,
    outcome: r.outcome ? (String(r.outcome) as 'WIN' | 'LOSS' | 'EQUAL') : null,
    profit: r.profit !== null && r.profit !== undefined ? Number(r.profit) : null,
    learned: Boolean(r.learned),
    createdAt: Number(r.created_at),
    settledAt: r.settled_at !== null && r.settled_at !== undefined ? Number(r.settled_at) : null,
  };
}

export function getAiTradeLink(tradeId: string): AiTradeLinkRow | null {
  const r = db
    .prepare('SELECT * FROM ai_trade_links WHERE trade_id = ? LIMIT 1')
    .get(tradeId) as Record<string, unknown> | undefined;
  return r ? mapTradeLinkRow(r) : null;
}

export function listAiTradeLinks(
  userKey: string,
  limit = 500,
  environment?: AiEnvironment,
): AiTradeLinkRow[] {
  const rows = environment
    ? (db
        .prepare('SELECT * FROM ai_trade_links WHERE user_key = ? AND environment = ? ORDER BY created_at DESC LIMIT ?')
        .all(userKey, environment, limit) as Array<Record<string, unknown>>)
    : (db
        .prepare('SELECT * FROM ai_trade_links WHERE user_key = ? ORDER BY created_at DESC LIMIT ?')
        .all(userKey, limit) as Array<Record<string, unknown>>);
  return rows.map(mapTradeLinkRow);
}

export function getStrategyAssetTimeframeStats(params: {
  userKey: string;
  environment: AiEnvironment;
  strategyId: ConcreteStrategyId;
  asset: string;
  timeframeSeconds: number;
  limit?: number;
}): {
  total: number;
  wins: number;
  losses: number;
  winRatePercent: number;
  recentTotal: number;
  recentWinRatePercent: number;
} {
  const rows = db
    .prepare(
      `SELECT * FROM ai_trade_links
       WHERE user_key = ? AND environment = ? AND asset = ? AND timeframe_seconds = ?
         AND learned = 1 AND outcome IN ('WIN', 'LOSS')
       ORDER BY COALESCE(settled_at, created_at) DESC LIMIT ?`,
    )
    .all(
      params.userKey,
      params.environment,
      params.asset,
      params.timeframeSeconds,
      params.limit ?? 200,
    ) as Array<Record<string, unknown>>;

  const matched = rows
    .map(mapTradeLinkRow)
    .filter((l) => l.participatingStrategies.includes(params.strategyId));

  const wins = matched.filter((l) => l.outcome === 'WIN').length;
  const losses = matched.filter((l) => l.outcome === 'LOSS').length;
  const total = wins + losses;
  const recent = matched.slice(0, 6);
  const recentWins = recent.filter((l) => l.outcome === 'WIN').length;
  const recentTotal = recent.length;

  return {
    total,
    wins,
    losses,
    winRatePercent: total > 0 ? Number(((wins / total) * 100).toFixed(1)) : 0,
    recentTotal,
    recentWinRatePercent: recentTotal > 0 ? Number(((recentWins / recentTotal) * 100).toFixed(1)) : 0,
  };
}

export function insertAiModelVersion(userKey: string, input: Omit<AiModelVersionRecord, 'id' | 'version'>): AiModelVersionRecord {
  const env: AiEnvironment = input.environment ?? (input.source === 'HISTORICAL_TRAINING' ? 'BACKTEST' : 'DEMO');
  const maxRow = db
    .prepare('SELECT COALESCE(MAX(version), 0) AS max_ver FROM ai_model_versions WHERE user_key = ?')
    .get(userKey) as { max_ver?: number } | undefined;
  const nextVersion = Number(maxRow?.max_ver ?? 0) + 1;
  const id = crypto.randomUUID();
  if (input.isActive) {
    db.prepare('UPDATE ai_model_versions SET is_active = 0 WHERE user_key = ?').run(userKey);
  }
  db.prepare(`
    INSERT INTO ai_model_versions (
      id, user_key, environment, version, source, is_active, train_samples, val_samples,
      train_win_rate, val_win_rate, recent_win_rate, drift_detected, weights_json, notes, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    userKey,
    env,
    nextVersion,
    input.source,
    input.isActive ? 1 : 0,
    input.trainSamples,
    input.valSamples,
    input.trainWinRate,
    input.valWinRate,
    input.recentWinRate,
    input.driftDetected ? 1 : 0,
    JSON.stringify(input.weights),
    input.notes,
    input.createdAt,
  );
  return { id, version: nextVersion, ...input, environment: env };
}

export function listAiModelVersions(userKey: string, limit = 30): AiModelVersionRecord[] {
  const rows = db
    .prepare('SELECT * FROM ai_model_versions WHERE user_key = ? ORDER BY version DESC LIMIT ?')
    .all(userKey, limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    environment: (r.environment ? String(r.environment) : 'DEMO') as AiEnvironment,
    version: Number(r.version),
    source: String(r.source) as AiModelVersionRecord['source'],
    isActive: Boolean(r.is_active),
    trainSamples: Number(r.train_samples),
    valSamples: Number(r.val_samples),
    trainWinRate: Number(r.train_win_rate),
    valWinRate: Number(r.val_win_rate),
    recentWinRate: Number(r.recent_win_rate),
    driftDetected: Boolean(r.drift_detected),
    weights: parseJson<Record<string, number>>(r.weights_json as string, {}),
    notes: String(r.notes),
    createdAt: Number(r.created_at),
  }));
}

export function activateAiModelVersion(userKey: string, version: number): AiModelVersionRecord | null {
  const exists = db
    .prepare('SELECT * FROM ai_model_versions WHERE user_key = ? AND version = ? LIMIT 1')
    .get(userKey, version) as Record<string, unknown> | undefined;
  if (!exists) return null;
  db.prepare('UPDATE ai_model_versions SET is_active = 0 WHERE user_key = ?').run(userKey);
  db.prepare('UPDATE ai_model_versions SET is_active = 1 WHERE user_key = ? AND version = ?').run(userKey, version);
  const models = listAiModelVersions(userKey, 50);
  return models.find((m) => m.version === version) ?? null;
}

export function updateActiveModelWeights(userKey: string, weights: Record<string, number>): void {
  try {
    db.prepare('UPDATE ai_model_versions SET weights_json = ? WHERE user_key = ? AND is_active = 1').run(
      JSON.stringify(weights),
      userKey,
    );
    markAiDbWriteOk();
  } catch (err) {
    recordAiDatabaseError(err);
  }
}

export function getAiCounts(userKey: string, environment?: AiEnvironment): {
  totalObservations: number;
  untradedObservations: number;
  trainSamples: number;
  valSamples: number;
  lastObservationAt: number | null;
  rejectedCounterfactualWins: number;
  rejectedCounterfactualLosses: number;
} {
  const row = environment
    ? (db
        .prepare(
          `SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN outcome = 'UNTRADED' THEN 1 ELSE 0 END) AS untraded,
            SUM(CASE WHEN data_split = 'TRAIN' THEN 1 ELSE 0 END) AS train_cnt,
            SUM(CASE WHEN data_split = 'VALIDATION' THEN 1 ELSE 0 END) AS val_cnt,
            SUM(CASE WHEN decision = 'REJECTED' AND observed_outcome = 'WIN' THEN 1 ELSE 0 END) AS rej_win,
            SUM(CASE WHEN decision = 'REJECTED' AND observed_outcome = 'LOSS' THEN 1 ELSE 0 END) AS rej_loss,
            MAX(observed_at) AS last_at
           FROM ai_observations WHERE user_key = ? AND environment = ?`,
        )
        .get(userKey, environment) as Record<string, unknown> | undefined)
    : (db
        .prepare(
          `SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN outcome = 'UNTRADED' THEN 1 ELSE 0 END) AS untraded,
            SUM(CASE WHEN data_split = 'TRAIN' THEN 1 ELSE 0 END) AS train_cnt,
            SUM(CASE WHEN data_split = 'VALIDATION' THEN 1 ELSE 0 END) AS val_cnt,
            SUM(CASE WHEN decision = 'REJECTED' AND observed_outcome = 'WIN' THEN 1 ELSE 0 END) AS rej_win,
            SUM(CASE WHEN decision = 'REJECTED' AND observed_outcome = 'LOSS' THEN 1 ELSE 0 END) AS rej_loss,
            MAX(observed_at) AS last_at
           FROM ai_observations WHERE user_key = ?`,
        )
        .get(userKey) as Record<string, unknown> | undefined);
  return {
    totalObservations: Number(row?.total ?? 0),
    untradedObservations: Number(row?.untraded ?? 0),
    trainSamples: Number(row?.train_cnt ?? 0),
    valSamples: Number(row?.val_cnt ?? 0),
    lastObservationAt: row?.last_at !== null && row?.last_at !== undefined ? Number(row.last_at) : null,
    rejectedCounterfactualWins: Number(row?.rej_win ?? 0),
    rejectedCounterfactualLosses: Number(row?.rej_loss ?? 0),
  };
}

export function getAiEnvironmentBreakdown(
  userKey: string,
): Record<AiEnvironment, { observations: number; trades: number; winRatePercent: number }> {
  const envs: AiEnvironment[] = ['REAL', 'DEMO', 'BACKTEST', 'SIMULATION'];
  const out: Record<AiEnvironment, { observations: number; trades: number; winRatePercent: number }> = {
    REAL: { observations: 0, trades: 0, winRatePercent: 0 },
    DEMO: { observations: 0, trades: 0, winRatePercent: 0 },
    BACKTEST: { observations: 0, trades: 0, winRatePercent: 0 },
    SIMULATION: { observations: 0, trades: 0, winRatePercent: 0 },
  };
  for (const env of envs) {
    const obsRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM ai_observations WHERE user_key = ? AND environment = ?')
      .get(userKey, env) as { cnt?: number } | undefined;
    const tradeRow = db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN outcome = 'WIN' THEN 1 ELSE 0 END) AS wins,
          SUM(CASE WHEN outcome = 'LOSS' THEN 1 ELSE 0 END) AS losses
         FROM ai_trade_links WHERE user_key = ? AND environment = ? AND learned = 1`,
      )
      .get(userKey, env) as { total?: number; wins?: number; losses?: number } | undefined;
    const wins = Number(tradeRow?.wins ?? 0);
    const losses = Number(tradeRow?.losses ?? 0);
    out[env] = {
      observations: Number(obsRow?.cnt ?? 0),
      trades: Number(tradeRow?.total ?? 0),
      winRatePercent: wins + losses > 0 ? Number(((wins / (wins + losses)) * 100).toFixed(1)) : 0,
    };
  }
  return out;
}

// ---------- IMAGINED SCENARIOS (SCENARIO SIMULATION) ----------

function mapImaginedScenarioRow(r: Record<string, unknown>): AiImaginedScenarioRecord {
  return {
    id: String(r.id),
    environment: (r.environment ? String(r.environment) : 'DEMO') as AiEnvironment,
    asset: String(r.asset),
    timeframeSeconds: Number(r.timeframe_seconds),
    candleTime: Number(r.candle_time),
    priceRegion: r.price_region ? String(r.price_region) : null,
    scenarioType: String(r.scenario_type) as AiImaginedScenarioType,
    title: String(r.title),
    predictedDirection: String(r.predicted_direction) as TradeDirection | 'HOLD',
    evidences: parseJson<string[]>(r.evidences_json as string, []),
    confirmations: parseJson<string[]>(r.confirmations_json as string, []),
    invalidations: parseJson<string[]>(r.invalidations_json as string, []),
    matchedScenarioIds: parseJson<string[]>(r.matched_scenario_ids_json as string, []),
    historicalWinRate:
      r.historical_win_rate !== null && r.historical_win_rate !== undefined ? Number(r.historical_win_rate) : null,
    historicalOccurrences: Number(r.historical_occurrences ?? 0),
    similarityScore: Number(r.similarity_score ?? 0),
    isCertainty: false,
    status: String(r.status) as AiImaginedScenarioStatus,
    actualDirection: r.actual_direction ? (String(r.actual_direction) as TradeDirection | 'EQUAL') : null,
    resolvedClose: r.resolved_close !== null && r.resolved_close !== undefined ? Number(r.resolved_close) : null,
    comparisonNote: r.comparison_note ? String(r.comparison_note) : null,
    createdAt: Number(r.created_at),
    resolvedAt: r.resolved_at !== null && r.resolved_at !== undefined ? Number(r.resolved_at) : null,
  };
}

export function upsertAiImaginedScenario(userKey: string, rec: AiImaginedScenarioRecord): void {
  try {
    db.prepare(`
      INSERT INTO ai_imagined_scenarios (
        id, user_key, environment, asset, timeframe_seconds, candle_time, price_region,
        scenario_type, title, predicted_direction, evidences_json, confirmations_json,
        invalidations_json, matched_scenario_ids_json, historical_win_rate, historical_occurrences,
        similarity_score, is_certainty, status, actual_direction, resolved_close,
        comparison_note, created_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_key, environment, asset, timeframe_seconds, candle_time, scenario_type) DO UPDATE SET
        evidences_json = excluded.evidences_json,
        confirmations_json = excluded.confirmations_json,
        invalidations_json = excluded.invalidations_json,
        matched_scenario_ids_json = excluded.matched_scenario_ids_json,
        historical_win_rate = excluded.historical_win_rate,
        historical_occurrences = excluded.historical_occurrences,
        similarity_score = excluded.similarity_score,
        status = CASE WHEN ai_imagined_scenarios.status = 'IMAGINADO' THEN excluded.status ELSE ai_imagined_scenarios.status END
    `).run(
      rec.id,
      userKey,
      rec.environment,
      rec.asset,
      rec.timeframeSeconds,
      rec.candleTime,
      rec.priceRegion,
      rec.scenarioType,
      rec.title,
      rec.predictedDirection,
      JSON.stringify(rec.evidences),
      JSON.stringify(rec.confirmations),
      JSON.stringify(rec.invalidations),
      JSON.stringify(rec.matchedScenarioIds),
      rec.historicalWinRate,
      rec.historicalOccurrences,
      rec.similarityScore,
      rec.status,
      rec.actualDirection,
      rec.resolvedClose,
      rec.comparisonNote,
      rec.createdAt,
      rec.resolvedAt,
    );
    markAiDbWriteOk();
  } catch (err) {
    recordAiDatabaseError(err);
    throw err;
  }
}

export function listPendingImaginedScenarios(
  userKey: string,
  environment: AiEnvironment,
  asset: string,
  timeframeSeconds: number,
  maxCandleTime: number,
): AiImaginedScenarioRecord[] {
  const rows = db
    .prepare(
      `SELECT * FROM ai_imagined_scenarios
       WHERE user_key = ? AND environment = ? AND asset = ? AND timeframe_seconds = ?
         AND status = 'IMAGINADO' AND candle_time <= ?
       ORDER BY candle_time ASC LIMIT 80`,
    )
    .all(userKey, environment, asset, timeframeSeconds, maxCandleTime) as Array<Record<string, unknown>>;
  return rows.map(mapImaginedScenarioRow);
}

export function resolveAiImaginedScenario(
  id: string,
  updates: {
    status: AiImaginedScenarioStatus;
    actualDirection: TradeDirection | 'EQUAL';
    resolvedClose: number;
    comparisonNote: string;
    resolvedAt: number;
  },
): void {
  try {
    db.prepare(
      `UPDATE ai_imagined_scenarios
       SET status = ?, actual_direction = ?, resolved_close = ?, comparison_note = ?, resolved_at = ?
       WHERE id = ?`,
    ).run(
      updates.status,
      updates.actualDirection,
      updates.resolvedClose,
      updates.comparisonNote,
      updates.resolvedAt,
      id,
    );
    markAiDbWriteOk();
  } catch (err) {
    recordAiDatabaseError(err);
    throw err;
  }
}

export function listAiImaginedScenarios(
  userKey: string,
  limit = 100,
  environment?: AiEnvironment,
): AiImaginedScenarioRecord[] {
  const rows = environment
    ? (db
        .prepare(
          'SELECT * FROM ai_imagined_scenarios WHERE user_key = ? AND environment = ? ORDER BY created_at DESC LIMIT ?',
        )
        .all(userKey, environment, limit) as Array<Record<string, unknown>>)
    : (db
        .prepare('SELECT * FROM ai_imagined_scenarios WHERE user_key = ? ORDER BY created_at DESC LIMIT ?')
        .all(userKey, limit) as Array<Record<string, unknown>>);
  return rows.map(mapImaginedScenarioRow);
}

// ---------- LIVE TRADE TRACKING (BEFORE / DURING / AFTER) ----------

function mapLiveTradeTrackingRow(r: Record<string, unknown>): AiLiveTradeTrackingRecord {
  return {
    id: String(r.id),
    environment: (r.environment ? String(r.environment) : 'DEMO') as AiEnvironment,
    tradeId: String(r.trade_id),
    asset: String(r.asset),
    timeframeSeconds: Number(r.timeframe_seconds),
    durationMinutes: Number(r.duration_minutes),
    strategyId: r.strategy_id ? (String(r.strategy_id) as ConcreteStrategyId) : null,
    direction: String(r.direction) as TradeDirection,
    entryPrice: Number(r.entry_price),
    currentPrice: r.current_price !== null && r.current_price !== undefined ? Number(r.current_price) : null,
    maxFavorableExcursion: Number(r.max_favorable_excursion ?? 0),
    maxAdverseExcursion: Number(r.max_adverse_excursion ?? 0),
    stillValid: Boolean(r.still_valid),
    entryConditions: parseJson<string[]>(r.entry_conditions_json as string, []),
    invalidationConditions: parseJson<string[]>(r.invalidation_conditions_json as string, []),
    checkpoints: parseJson<AiLiveTradeTrackingRecord['checkpoints']>(r.checkpoints_json as string, []),
    imaginedScenarioIds: parseJson<string[]>(r.imagined_scenario_ids_json as string, []),
    scenarioId: r.scenario_id ? String(r.scenario_id) : null,
    predictedThesis: String(r.predicted_thesis),
    confirmedOutcome: r.confirmed_outcome ? (String(r.confirmed_outcome) as 'WIN' | 'LOSS' | 'EQUAL') : null,
    profit: r.profit !== null && r.profit !== undefined ? Number(r.profit) : null,
    whatWorked: parseJson<string[]>(r.what_worked_json as string, []),
    whatFailed: parseJson<string[]>(r.what_failed_json as string, []),
    lessonSummary: r.lesson_summary ? String(r.lesson_summary) : null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    closedAt: r.closed_at !== null && r.closed_at !== undefined ? Number(r.closed_at) : null,
  };
}

export function upsertAiLiveTradeTracking(userKey: string, rec: AiLiveTradeTrackingRecord): void {
  try {
    db.prepare(`
      INSERT INTO ai_live_trade_tracking (
        id, user_key, environment, trade_id, asset, timeframe_seconds, duration_minutes,
        strategy_id, direction, entry_price, current_price, max_favorable_excursion,
        max_adverse_excursion, still_valid, entry_conditions_json, invalidation_conditions_json,
        checkpoints_json, imagined_scenario_ids_json, scenario_id, predicted_thesis,
        confirmed_outcome, profit, what_worked_json, what_failed_json, lesson_summary,
        created_at, updated_at, closed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(trade_id) DO UPDATE SET
        current_price = excluded.current_price,
        max_favorable_excursion = excluded.max_favorable_excursion,
        max_adverse_excursion = excluded.max_adverse_excursion,
        still_valid = excluded.still_valid,
        checkpoints_json = excluded.checkpoints_json,
        confirmed_outcome = COALESCE(excluded.confirmed_outcome, ai_live_trade_tracking.confirmed_outcome),
        profit = COALESCE(excluded.profit, ai_live_trade_tracking.profit),
        what_worked_json = excluded.what_worked_json,
        what_failed_json = excluded.what_failed_json,
        lesson_summary = COALESCE(excluded.lesson_summary, ai_live_trade_tracking.lesson_summary),
        updated_at = excluded.updated_at,
        closed_at = COALESCE(excluded.closed_at, ai_live_trade_tracking.closed_at)
    `).run(
      rec.id,
      userKey,
      rec.environment,
      rec.tradeId,
      rec.asset,
      rec.timeframeSeconds,
      rec.durationMinutes,
      rec.strategyId,
      rec.direction,
      rec.entryPrice,
      rec.currentPrice,
      rec.maxFavorableExcursion,
      rec.maxAdverseExcursion,
      rec.stillValid ? 1 : 0,
      JSON.stringify(rec.entryConditions),
      JSON.stringify(rec.invalidationConditions),
      JSON.stringify(rec.checkpoints),
      JSON.stringify(rec.imaginedScenarioIds),
      rec.scenarioId,
      rec.predictedThesis,
      rec.confirmedOutcome,
      rec.profit,
      JSON.stringify(rec.whatWorked),
      JSON.stringify(rec.whatFailed),
      rec.lessonSummary,
      rec.createdAt,
      rec.updatedAt,
      rec.closedAt,
    );
    markAiDbWriteOk();
  } catch (err) {
    recordAiDatabaseError(err);
    throw err;
  }
}

export function getAiLiveTradeTracking(tradeId: string): AiLiveTradeTrackingRecord | null {
  const row = db
    .prepare('SELECT * FROM ai_live_trade_tracking WHERE trade_id = ? LIMIT 1')
    .get(tradeId) as Record<string, unknown> | undefined;
  return row ? mapLiveTradeTrackingRow(row) : null;
}

export function listAiLiveTradeTrackings(
  userKey: string,
  limit = 60,
  environment?: AiEnvironment,
): AiLiveTradeTrackingRecord[] {
  const rows = environment
    ? (db
        .prepare(
          'SELECT * FROM ai_live_trade_tracking WHERE user_key = ? AND environment = ? ORDER BY updated_at DESC LIMIT ?',
        )
        .all(userKey, environment, limit) as Array<Record<string, unknown>>)
    : (db
        .prepare('SELECT * FROM ai_live_trade_tracking WHERE user_key = ? ORDER BY updated_at DESC LIMIT ?')
        .all(userKey, limit) as Array<Record<string, unknown>>);
  return rows.map(mapLiveTradeTrackingRow);
}

// ---------- INDIVIDUAL STRATEGY PERSISTENT MEMORY ----------

function mapStrategyMemoryRow(r: Record<string, unknown>): AiStrategyMemoryRecord {
  return {
    id: String(r.id),
    strategyId: String(r.strategy_id) as ConcreteStrategyId,
    strategyName: String(r.strategy_name),
    version: Number(r.version ?? 1),
    totalObservations: Number(r.total_observations ?? 0),
    executedTrades: Number(r.executed_trades ?? 0),
    wins: Number(r.wins ?? 0),
    losses: Number(r.losses ?? 0),
    draws: Number(r.draws ?? 0),
    winRatePercent: Number(r.win_rate_percent ?? 0),
    bestContexts: parseJson<string[]>(r.best_contexts_json as string, []),
    worstContexts: parseJson<string[]>(r.worst_contexts_json as string, []),
    learnedLessons: parseJson<string[]>(r.learned_lessons_json as string, []),
    confirmedRules: parseJson<string[]>(r.confirmed_rules_json as string, []),
    observedAssets: parseJson<string[]>(r.observed_assets_json as string, []),
    observedTimeframes: parseJson<number[]>(r.observed_timeframes_json as string, []),
    lastTradeOutcome: r.last_trade_outcome ? (String(r.last_trade_outcome) as 'WIN' | 'LOSS' | 'EQUAL') : null,
    lastUpdatedAt: Number(r.last_updated_at),
  };
}

export function getAiStrategyMemory(userKey: string, strategyId: ConcreteStrategyId): AiStrategyMemoryRecord | null {
  const row = db
    .prepare('SELECT * FROM ai_strategy_memory WHERE user_key = ? AND strategy_id = ? LIMIT 1')
    .get(userKey, strategyId) as Record<string, unknown> | undefined;
  return row ? mapStrategyMemoryRow(row) : null;
}

export function upsertAiStrategyMemory(userKey: string, rec: AiStrategyMemoryRecord): void {
  try {
    db.prepare(`
      INSERT INTO ai_strategy_memory (
        id, user_key, strategy_id, strategy_name, version, total_observations,
        executed_trades, wins, losses, draws, win_rate_percent,
        best_contexts_json, worst_contexts_json, learned_lessons_json, confirmed_rules_json,
        observed_assets_json, observed_timeframes_json, last_trade_outcome, last_updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_key, strategy_id) DO UPDATE SET
        strategy_name = excluded.strategy_name,
        version = excluded.version,
        total_observations = excluded.total_observations,
        executed_trades = excluded.executed_trades,
        wins = excluded.wins,
        losses = excluded.losses,
        draws = excluded.draws,
        win_rate_percent = excluded.win_rate_percent,
        best_contexts_json = excluded.best_contexts_json,
        worst_contexts_json = excluded.worst_contexts_json,
        learned_lessons_json = excluded.learned_lessons_json,
        confirmed_rules_json = excluded.confirmed_rules_json,
        observed_assets_json = excluded.observed_assets_json,
        observed_timeframes_json = excluded.observed_timeframes_json,
        last_trade_outcome = COALESCE(excluded.last_trade_outcome, ai_strategy_memory.last_trade_outcome),
        last_updated_at = excluded.last_updated_at
    `).run(
      rec.id,
      userKey,
      rec.strategyId,
      rec.strategyName,
      rec.version,
      rec.totalObservations,
      rec.executedTrades,
      rec.wins,
      rec.losses,
      rec.draws,
      rec.winRatePercent,
      JSON.stringify(rec.bestContexts),
      JSON.stringify(rec.worstContexts),
      JSON.stringify(rec.learnedLessons),
      JSON.stringify(rec.confirmedRules),
      JSON.stringify(rec.observedAssets),
      JSON.stringify(rec.observedTimeframes),
      rec.lastTradeOutcome,
      rec.lastUpdatedAt,
    );
    markAiDbWriteOk();
  } catch (err) {
    recordAiDatabaseError(err);
    throw err;
  }
}

export function listAiStrategyMemories(userKey: string): AiStrategyMemoryRecord[] {
  const rows = db
    .prepare('SELECT * FROM ai_strategy_memory WHERE user_key = ? ORDER BY executed_trades DESC, total_observations DESC')
    .all(userKey) as Array<Record<string, unknown>>;
  return rows.map(mapStrategyMemoryRow);
}

// ---------- CENTRO DE ESTUDOS (VIDEO & AULA LEARNING) ----------

function mapVideoStudyRow(r: Record<string, unknown>): AiVideoStudyRecord {
  return {
    id: String(r.id),
    userKey: String(r.user_key),
    environment: (r.environment ? String(r.environment) : 'DEMO') as AiEnvironment,
    title: String(r.title),
    sourceType: String(r.source_type) as AiVideoStudyRecord['sourceType'],
    sourceUrlOrPath: String(r.source_url_or_path),
    strategyCategory: String(r.strategy_category) as AiVideoStudyRecord['strategyCategory'],
    status: String(r.status) as AiVideoStudyStatus,
    professorOrSource: String(r.professor_or_source),
    durationSeconds: Number(r.duration_seconds ?? 0),
    transcriptJson: parseJson<AiVideoStudyRecord['transcriptJson']>(r.transcript_json as string, []),
    extractedRules: parseJson<AiVideoStudyRecord['extractedRules']>(r.extracted_rules_json as string, {
      entryRules: [],
      exitRules: [],
      confirmations: [],
      invalidations: [],
      timeframes: [],
      examples: [],
      mistakesToAvoid: [],
      keyTimestamps: [],
    }),
    visualAnalysisNotes: parseJson<string[]>(r.visual_analysis_notes_json as string, []),
    comprehensionScorePercent: Number(r.comprehension_score_percent ?? 0),
    validatedByUser: Boolean(r.validated_by_user),
    errorMessage: r.error_message ? String(r.error_message) : null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export function upsertAiVideoStudy(userKey: string, rec: AiVideoStudyRecord): void {
  try {
    db.prepare(`
      INSERT INTO ai_video_studies (
        id, user_key, environment, title, source_type, source_url_or_path,
        strategy_category, status, professor_or_source, duration_seconds,
        transcript_json, extracted_rules_json, visual_analysis_notes_json,
        comprehension_score_percent, validated_by_user, error_message, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        strategy_category = excluded.strategy_category,
        status = excluded.status,
        professor_or_source = excluded.professor_or_source,
        duration_seconds = excluded.duration_seconds,
        transcript_json = excluded.transcript_json,
        extracted_rules_json = excluded.extracted_rules_json,
        visual_analysis_notes_json = excluded.visual_analysis_notes_json,
        comprehension_score_percent = excluded.comprehension_score_percent,
        validated_by_user = excluded.validated_by_user,
        error_message = excluded.error_message,
        updated_at = excluded.updated_at
    `).run(
      rec.id,
      userKey,
      rec.environment,
      rec.title,
      rec.sourceType,
      rec.sourceUrlOrPath,
      rec.strategyCategory,
      rec.status,
      rec.professorOrSource,
      rec.durationSeconds,
      JSON.stringify(rec.transcriptJson),
      JSON.stringify(rec.extractedRules),
      JSON.stringify(rec.visualAnalysisNotes),
      rec.comprehensionScorePercent,
      rec.validatedByUser ? 1 : 0,
      rec.errorMessage ?? null,
      rec.createdAt,
      rec.updatedAt,
    );
    markAiDbWriteOk();
  } catch (err) {
    recordAiDatabaseError(err);
    throw err;
  }
}

export function getAiVideoStudyById(id: string): AiVideoStudyRecord | null {
  const row = db.prepare('SELECT * FROM ai_video_studies WHERE id = ? LIMIT 1').get(id) as Record<string, unknown> | undefined;
  return row ? mapVideoStudyRow(row) : null;
}

export function listAiVideoStudies(userKey: string, limit = 100, environment?: AiEnvironment): AiVideoStudyRecord[] {
  const rows = environment
    ? (db
        .prepare('SELECT * FROM ai_video_studies WHERE user_key = ? AND environment = ? ORDER BY updated_at DESC LIMIT ?')
        .all(userKey, environment, limit) as Array<Record<string, unknown>>)
    : (db
        .prepare('SELECT * FROM ai_video_studies WHERE user_key = ? ORDER BY updated_at DESC LIMIT ?')
        .all(userKey, limit) as Array<Record<string, unknown>>);
  return rows.map(mapVideoStudyRow);
}

export function deleteAiVideoStudy(id: string): boolean {
  try {
    const res = db.prepare('DELETE FROM ai_video_studies WHERE id = ?').run(id);
    markAiDbWriteOk();
    return res.changes > 0;
  } catch (err) {
    recordAiDatabaseError(err);
    return false;
  }
}

// ---------- KNOWLEDGE VERSIONING & AUDIT LOG (NEVER OVERWRITE SILENTLY) ----------

export function insertAiKnowledgeVersion(
  userKey: string,
  input: Omit<AiKnowledgeVersionRecord, 'id' | 'createdAt'> & { createdAt?: number },
): AiKnowledgeVersionRecord {
  const id = crypto.randomUUID();
  const createdAt = input.createdAt ?? Date.now();
  try {
    db.prepare(`
      INSERT INTO ai_knowledge_versions (
        id, user_key, entity_type, entity_id, version, change_reason,
        previous_state_json, new_state_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      userKey,
      input.entityType,
      input.entityId,
      input.version,
      input.changeReason,
      input.previousState ? JSON.stringify(input.previousState) : null,
      JSON.stringify(input.newState),
      createdAt,
    );
    markAiDbWriteOk();
  } catch (err) {
    recordAiDatabaseError(err);
    throw err;
  }
  return {
    id,
    entityType: input.entityType,
    entityId: input.entityId,
    version: input.version,
    changeReason: input.changeReason,
    previousState: input.previousState,
    newState: input.newState,
    createdAt,
  };
}

export function listAiKnowledgeVersions(userKey: string, limit = 60): AiKnowledgeVersionRecord[] {
  const rows = db
    .prepare('SELECT * FROM ai_knowledge_versions WHERE user_key = ? ORDER BY created_at DESC LIMIT ?')
    .all(userKey, limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    entityType: String(r.entity_type) as AiKnowledgeVersionRecord['entityType'],
    entityId: String(r.entity_id),
    version: Number(r.version),
    changeReason: String(r.change_reason),
    previousState: parseJson<Record<string, unknown> | null>(r.previous_state_json as string, null),
    newState: parseJson<Record<string, unknown>>(r.new_state_json as string, {}),
    createdAt: Number(r.created_at),
  }));
}

// ---------- REAL SQLITE BACKUPS & HEALTH CHECK ----------

function getMainDatabasePath(): string {
  const row = db.prepare('PRAGMA database_list').get() as { file?: string } | undefined;
  return row?.file || path.resolve(process.cwd(), 'data', 'guany.db');
}

export function listAiBackups(userKey: string, limit = 20): AiBackupRecord[] {
  const rows = db
    .prepare('SELECT * FROM ai_backups WHERE user_key = ? ORDER BY created_at DESC LIMIT ?')
    .all(userKey, limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    filePath: String(r.file_path),
    sizeBytes: Number(r.size_bytes ?? 0),
    status: String(r.status) as 'OK' | 'ERROR',
    errorMessage: r.error_message ? String(r.error_message) : null,
    summaryJson: parseJson<AiBackupRecord['summaryJson']>(r.summary_json as string, {
      candles: 0,
      observations: 0,
      scenarios: 0,
      imaginedScenarios: 0,
      strategyMemories: 0,
      knowledgeVersions: 0,
    }),
    createdAt: Number(r.created_at),
  }));
}

export function createAiSqliteBackup(userKey: string, backupDir?: string): AiBackupRecord {
  const createdAt = Date.now();
  const id = crypto.randomUUID();
  const resolvedDir = backupDir || path.resolve(process.cwd(), 'data', 'backups');
  fs.mkdirSync(resolvedDir, { recursive: true });
  const stamp = new Date(createdAt).toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(resolvedDir, `guany-memory-${stamp}.sqlite`);

  const summary = {
    candles: Number((db.prepare('SELECT COUNT(*) AS c FROM ai_candles WHERE user_key = ?').get(userKey) as { c?: number })?.c ?? 0),
    observations: Number((db.prepare('SELECT COUNT(*) AS c FROM ai_observations WHERE user_key = ?').get(userKey) as { c?: number })?.c ?? 0),
    scenarios: Number((db.prepare('SELECT COUNT(*) AS c FROM ai_scenarios WHERE user_key = ?').get(userKey) as { c?: number })?.c ?? 0),
    imaginedScenarios: Number((db.prepare('SELECT COUNT(*) AS c FROM ai_imagined_scenarios WHERE user_key = ?').get(userKey) as { c?: number })?.c ?? 0),
    strategyMemories: Number((db.prepare('SELECT COUNT(*) AS c FROM ai_strategy_memory WHERE user_key = ?').get(userKey) as { c?: number })?.c ?? 0),
    knowledgeVersions: Number((db.prepare('SELECT COUNT(*) AS c FROM ai_knowledge_versions WHERE user_key = ?').get(userKey) as { c?: number })?.c ?? 0),
  };

  let status: 'OK' | 'ERROR' = 'OK';
  let errorMessage: string | null = null;
  let sizeBytes = 0;

  try {
    const escapedPath = filePath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escapedPath}'`);
    const stat = fs.statSync(filePath);
    sizeBytes = stat.size;
    markAiDbWriteOk();
  } catch (err) {
    status = 'ERROR';
    errorMessage = err instanceof Error ? err.message : String(err);
    recordAiDatabaseError(err);
  }

  db.prepare(`
    INSERT INTO ai_backups (id, user_key, file_path, size_bytes, status, error_message, summary_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, userKey, filePath, sizeBytes, status, errorMessage, JSON.stringify(summary), createdAt);

  return {
    id,
    filePath,
    sizeBytes,
    status,
    errorMessage,
    summaryJson: summary,
    createdAt,
  };
}

export function checkAiDatabaseHealth(userKey: string): AiDatabaseHealth {
  const dbPath = getMainDatabasePath();
  let available = false;
  let sizeBytes = 0;
  let liveError = lastAiDbError;

  try {
    db.prepare('SELECT 1 AS ok').get();
    available = true;
    if (dbPath && dbPath !== ':memory:' && fs.existsSync(dbPath)) {
      sizeBytes = fs.statSync(dbPath).size;
    }
  } catch (err) {
    available = false;
    liveError = err instanceof Error ? err.message : String(err);
  }

  const backups = available ? listAiBackups(userKey, 1) : [];
  const latestBackup = backups[0] ?? null;

  return {
    available,
    status: !available ? 'INDISPONIVEL' : liveError || latestBackup?.status === 'ERROR' ? 'ATENCAO' : 'SAUDAVEL',
    dbPath,
    sizeBytes,
    lastWriteAt: lastAiDbWriteAt,
    lastError: liveError,
    lastBackupAt: latestBackup?.createdAt ?? null,
    lastBackupStatus: latestBackup ? latestBackup.status : 'PENDENTE',
    lastBackupPath: latestBackup?.filePath ?? null,
  };
}
