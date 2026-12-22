import crypto from 'node:crypto';
import { db } from './database.ts';

export const PRIMARY_ADMIN_EMAIL = 'davidfrancisco1717@gmail.com';

export type AppUserRole = 'ADMIN' | 'USER';
export type AppUserStatus = 'ACTIVE' | 'SUSPENDED';
export type AppUserPlan = 'FREE' | 'PRO' | 'VIP';

export type TeachingDocType =
  | 'EBOOK'
  | 'PDF'
  | 'IMAGEM'
  | 'CAPTURA_GRAFICO'
  | 'ANOTACAO'
  | 'OUTRO';

export type TeachingDocStatus =
  | 'AGUARDANDO_ESTUDO'
  | 'EM_ANALISE'
  | 'ESTUDADO'
  | 'CONHECIMENTO_EXTRAIDO'
  | 'A_VALIDAR'
  | 'VALIDADO'
  | 'ERRO_LEITURA';

export const TEACHING_DOC_STATUSES: readonly TeachingDocStatus[] = [
  'AGUARDANDO_ESTUDO',
  'EM_ANALISE',
  'ESTUDADO',
  'CONHECIMENTO_EXTRAIDO',
  'A_VALIDAR',
  'VALIDADO',
  'ERRO_LEITURA',
] as const;

export const TEACHING_DOC_TYPES: readonly TeachingDocType[] = [
  'EBOOK',
  'PDF',
  'IMAGEM',
  'CAPTURA_GRAFICO',
  'ANOTACAO',
  'OUTRO',
] as const;

db.exec(`
  CREATE TABLE IF NOT EXISTS app_users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'USER',
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    plan TEXT NOT NULL DEFAULT 'FREE',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_login_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_app_users_email ON app_users(email);

  CREATE TABLE IF NOT EXISTS app_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES app_users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_app_sessions_user ON app_sessions(user_id);

  CREATE TABLE IF NOT EXISTS app_password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES app_users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS admin_audit_logs (
    id TEXT PRIMARY KEY,
    actor_user_id TEXT NOT NULL,
    actor_email TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT,
    details_json TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit_logs(created_at DESC);

  CREATE TABLE IF NOT EXISTS learning_documents (
    id TEXT PRIMARY KEY,
    uploaded_by_user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    file_name TEXT,
    doc_type TEXT NOT NULL,
    strategy_id TEXT,
    mime_type TEXT,
    file_size_bytes INTEGER NOT NULL DEFAULT 0,
    raw_content TEXT,
    extracted_knowledge TEXT,
    status TEXT NOT NULL DEFAULT 'AGUARDANDO_ESTUDO',
    error_message TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_learning_docs_status ON learning_documents(status, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_learning_docs_strategy ON learning_documents(strategy_id);

  CREATE TABLE IF NOT EXISTS ai_api_usage (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    provider TEXT NOT NULL DEFAULT 'DEEPSEEK',
    model TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    estimated_cost_usd REAL NOT NULL DEFAULT 0,
    success INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_api_usage(created_at DESC);
`);

export interface AppUserPublic {
  id: string;
  email: string;
  name: string;
  role: AppUserRole;
  status: AppUserStatus;
  plan: AppUserPlan;
  createdAt: number;
  updatedAt: number;
  lastLoginAt: number | null;
}

export interface LearningDocumentRecord {
  id: string;
  uploadedByUserId: string;
  title: string;
  fileName: string | null;
  docType: TeachingDocType;
  strategyId: string | null;
  mimeType: string | null;
  fileSizeBytes: number;
  rawContent: string | null;
  extractedKnowledge: string | null;
  status: TeachingDocStatus;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface AdminAuditLogRecord {
  id: string;
  actorUserId: string;
  actorEmail: string;
  action: string;
  targetType: string;
  targetId: string | null;
  details: Record<string, unknown> | null;
  createdAt: number;
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/**
 * Server-exclusive role determination.
 * Never trusts any role value sent by the client.
 */
export function resolveServerRole(email: string): AppUserRole {
  return normalizeEmail(email) === PRIMARY_ADMIN_EMAIL ? 'ADMIN' : 'USER';
}

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, (err, derived) => {
      if (err) return reject(err);
      resolve(`${salt}:${derived.toString('hex')}`);
    });
  });
}

export function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  return new Promise((resolve) => {
    const parts = storedHash.split(':');
    if (parts.length !== 2) return resolve(false);
    const [salt, keyHex] = parts;
    if (!salt || !keyHex) return resolve(false);
    crypto.scrypt(password, salt, 64, (err, derived) => {
      if (err) return resolve(false);
      const expected = Buffer.from(keyHex, 'hex');
      if (expected.length !== derived.length) return resolve(false);
      resolve(crypto.timingSafeEqual(expected, derived));
    });
  });
}

function mapUserRow(row: Record<string, unknown>): AppUserPublic {
  const email = String(row.email || '');
  // Always enforce PRIMARY_ADMIN_EMAIL server-side even on existing rows
  const role: AppUserRole = resolveServerRole(email);
  const status: AppUserStatus = row.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE';
  const planRaw = String(row.plan || 'FREE');
  const plan: AppUserPlan = planRaw === 'PRO' || planRaw === 'VIP' ? planRaw : 'FREE';
  return {
    id: String(row.id),
    email,
    name: String(row.name || email),
    role,
    status,
    plan,
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
    lastLoginAt: row.last_login_at ? Number(row.last_login_at) : null,
  };
}

export function getAppUserByEmail(email: string): (AppUserPublic & { passwordHash: string }) | null {
  const normalized = normalizeEmail(email);
  const row = db
    .prepare(`SELECT * FROM app_users WHERE email = ? LIMIT 1`)
    .get(normalized) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    ...mapUserRow(row),
    passwordHash: String(row.password_hash || ''),
  };
}

export function getAppUserById(id: string): AppUserPublic | null {
  const row = db
    .prepare(`SELECT * FROM app_users WHERE id = ? LIMIT 1`)
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapUserRow(row) : null;
}

export async function createAppUser(params: {
  email: string;
  name: string;
  password: string;
}): Promise<AppUserPublic> {
  const email = normalizeEmail(params.email);
  const name = params.name.trim() || email.split('@')[0];
  const role = resolveServerRole(email);
  const passwordHash = await hashPassword(params.password);
  const now = Date.now();
  const id = `usr_${crypto.randomUUID()}`;

  db.prepare(
    `INSERT INTO app_users (id, email, name, password_hash, role, status, plan, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'ACTIVE', 'FREE', ?, ?)`,
  ).run(id, email, name, passwordHash, role, now, now);

  return getAppUserById(id)!;
}

export function createAppSession(userId: string, ttlMs = 7 * 24 * 60 * 60 * 1000): {
  rawToken: string;
  expiresAt: number;
} {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const now = Date.now();
  const expiresAt = now + ttlMs;

  db.prepare(
    `INSERT INTO app_sessions (token_hash, user_id, expires_at, created_at)
     VALUES (?, ?, ?, ?)`,
  ).run(tokenHash, userId, expiresAt, now);

  db.prepare(`UPDATE app_users SET last_login_at = ?, updated_at = ? WHERE id = ?`).run(
    now,
    now,
    userId,
  );

  return { rawToken, expiresAt };
}

export function resolveAppSessionUser(rawToken: string): AppUserPublic | null {
  if (!rawToken || rawToken.length < 16) return null;
  const tokenHash = hashToken(rawToken);
  const row = db
    .prepare(
      `SELECT u.*, s.expires_at AS session_expires_at
       FROM app_sessions s
       JOIN app_users u ON u.id = s.user_id
       WHERE s.token_hash = ?
       LIMIT 1`,
    )
    .get(tokenHash) as Record<string, unknown> | undefined;

  if (!row) return null;
  const expiresAt = Number(row.session_expires_at) || 0;
  if (expiresAt <= Date.now()) {
    db.prepare(`DELETE FROM app_sessions WHERE token_hash = ?`).run(tokenHash);
    return null;
  }

  const user = mapUserRow(row);
  if (user.status === 'SUSPENDED') return null;
  return user;
}

export function revokeAppSession(rawToken: string): void {
  if (!rawToken) return;
  db.prepare(`DELETE FROM app_sessions WHERE token_hash = ?`).run(hashToken(rawToken));
}

export function createPasswordResetToken(userId: string, ttlMs = 30 * 60 * 1000): {
  rawToken: string;
  expiresAt: number;
} {
  const rawToken = crypto.randomBytes(24).toString('hex');
  const now = Date.now();
  const expiresAt = now + ttlMs;
  db.prepare(
    `INSERT INTO app_password_resets (token_hash, user_id, expires_at, used_at, created_at)
     VALUES (?, ?, ?, NULL, ?)`,
  ).run(hashToken(rawToken), userId, expiresAt, now);
  return { rawToken, expiresAt };
}

export async function consumePasswordResetToken(
  rawToken: string,
  newPassword: string,
): Promise<boolean> {
  const tokenHash = hashToken(rawToken);
  const row = db
    .prepare(
      `SELECT user_id, expires_at, used_at FROM app_password_resets WHERE token_hash = ? LIMIT 1`,
    )
    .get(tokenHash) as { user_id: string; expires_at: number; used_at: number | null } | undefined;

  if (!row || row.used_at !== null || row.expires_at <= Date.now()) {
    return false;
  }

  const passwordHash = await hashPassword(newPassword);
  const now = Date.now();
  db.prepare(`UPDATE app_users SET password_hash = ?, updated_at = ? WHERE id = ?`).run(
    passwordHash,
    now,
    row.user_id,
  );
  db.prepare(`UPDATE app_password_resets SET used_at = ? WHERE token_hash = ?`).run(
    now,
    tokenHash,
  );
  // Invalidate existing sessions for security after password reset
  db.prepare(`DELETE FROM app_sessions WHERE user_id = ?`).run(row.user_id);
  return true;
}

export function listAllAppUsers(): AppUserPublic[] {
  const rows = db
    .prepare(`SELECT * FROM app_users ORDER BY created_at DESC LIMIT 500`)
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapUserRow);
}

export function updateAppUserStatus(userId: string, status: AppUserStatus): AppUserPublic | null {
  const target = getAppUserById(userId);
  if (!target) return null;
  if (normalizeEmail(target.email) === PRIMARY_ADMIN_EMAIL && status === 'SUSPENDED') {
    throw new Error('O administrador principal não pode ser suspenso.');
  }
  const now = Date.now();
  db.prepare(`UPDATE app_users SET status = ?, updated_at = ? WHERE id = ?`).run(
    status,
    now,
    userId,
  );
  if (status === 'SUSPENDED') {
    db.prepare(`DELETE FROM app_sessions WHERE user_id = ?`).run(userId);
  }
  return getAppUserById(userId);
}

export function updateAppUserPlan(userId: string, plan: AppUserPlan): AppUserPublic | null {
  const target = getAppUserById(userId);
  if (!target) return null;
  const now = Date.now();
  db.prepare(`UPDATE app_users SET plan = ?, updated_at = ? WHERE id = ?`).run(
    plan,
    now,
    userId,
  );
  return getAppUserById(userId);
}

export function recordAdminAuditLog(params: {
  actorUserId: string;
  actorEmail: string;
  action: string;
  targetType: string;
  targetId?: string | null;
  details?: Record<string, unknown> | null;
}): void {
  db.prepare(
    `INSERT INTO admin_audit_logs (id, actor_user_id, actor_email, action, target_type, target_id, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    `aud_${crypto.randomUUID()}`,
    params.actorUserId,
    params.actorEmail,
    params.action,
    params.targetType,
    params.targetId ?? null,
    params.details ? JSON.stringify(params.details) : null,
    Date.now(),
  );
}

export function listAdminAuditLogs(limit = 100): AdminAuditLogRecord[] {
  const safeLimit = Math.max(1, Math.min(500, limit));
  const rows = db
    .prepare(`SELECT * FROM admin_audit_logs ORDER BY created_at DESC LIMIT ?`)
    .all(safeLimit) as Array<Record<string, unknown>>;
  return rows.map((r) => {
    let details: Record<string, unknown> | null = null;
    if (typeof r.details_json === 'string' && r.details_json) {
      try {
        details = JSON.parse(r.details_json) as Record<string, unknown>;
      } catch {
        details = null;
      }
    }
    return {
      id: String(r.id),
      actorUserId: String(r.actor_user_id),
      actorEmail: String(r.actor_email),
      action: String(r.action),
      targetType: String(r.target_type),
      targetId: r.target_id ? String(r.target_id) : null,
      details,
      createdAt: Number(r.created_at) || 0,
    };
  });
}

function mapDocRow(r: Record<string, unknown>): LearningDocumentRecord {
  const docTypeRaw = String(r.doc_type || 'OUTRO');
  const docType: TeachingDocType = TEACHING_DOC_TYPES.includes(docTypeRaw as TeachingDocType)
    ? (docTypeRaw as TeachingDocType)
    : 'OUTRO';
  const statusRaw = String(r.status || 'AGUARDANDO_ESTUDO');
  const status: TeachingDocStatus = TEACHING_DOC_STATUSES.includes(statusRaw as TeachingDocStatus)
    ? (statusRaw as TeachingDocStatus)
    : 'AGUARDANDO_ESTUDO';
  return {
    id: String(r.id),
    uploadedByUserId: String(r.uploaded_by_user_id),
    title: String(r.title),
    fileName: r.file_name ? String(r.file_name) : null,
    docType,
    strategyId: r.strategy_id ? String(r.strategy_id) : null,
    mimeType: r.mime_type ? String(r.mime_type) : null,
    fileSizeBytes: Number(r.file_size_bytes) || 0,
    rawContent: r.raw_content ? String(r.raw_content) : null,
    extractedKnowledge: r.extracted_knowledge ? String(r.extracted_knowledge) : null,
    status,
    errorMessage: r.error_message ? String(r.error_message) : null,
    createdAt: Number(r.created_at) || 0,
    updatedAt: Number(r.updated_at) || 0,
  };
}

export function createLearningDocument(input: {
  uploadedByUserId: string;
  title: string;
  fileName?: string | null;
  docType: TeachingDocType;
  strategyId?: string | null;
  mimeType?: string | null;
  fileSizeBytes?: number;
  rawContent?: string | null;
}): LearningDocumentRecord {
  const now = Date.now();
  const id = `doc_${crypto.randomUUID()}`;
  // Never declare a document as "learned" merely on upload — always starts as AGUARDANDO_ESTUDO.
  db.prepare(
    `INSERT INTO learning_documents (
       id, uploaded_by_user_id, title, file_name, doc_type, strategy_id, mime_type,
       file_size_bytes, raw_content, extracted_knowledge, status, error_message, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'AGUARDANDO_ESTUDO', NULL, ?, ?)`,
  ).run(
    id,
    input.uploadedByUserId,
    input.title.trim(),
    input.fileName ?? null,
    input.docType,
    input.strategyId ?? null,
    input.mimeType ?? null,
    Number(input.fileSizeBytes) || (input.rawContent ? Buffer.byteLength(input.rawContent, 'utf8') : 0),
    input.rawContent ?? null,
    now,
    now,
  );
  return getLearningDocumentById(id)!;
}

export function getLearningDocumentById(id: string): LearningDocumentRecord | null {
  const row = db
    .prepare(`SELECT * FROM learning_documents WHERE id = ? LIMIT 1`)
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapDocRow(row) : null;
}

export function listLearningDocuments(params?: {
  status?: TeachingDocStatus;
  strategyId?: string;
}): LearningDocumentRecord[] {
  const clauses: string[] = [];
  const values: Array<string | number> = [];
  if (params?.status) {
    clauses.push('status = ?');
    values.push(params.status);
  }
  if (params?.strategyId) {
    clauses.push('strategy_id = ?');
    values.push(params.strategyId);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM learning_documents ${where} ORDER BY updated_at DESC LIMIT 200`)
    .all(...values) as Array<Record<string, unknown>>;
  return rows.map(mapDocRow);
}

export function updateLearningDocumentState(
  id: string,
  patch: {
    status: TeachingDocStatus;
    extractedKnowledge?: string | null;
    errorMessage?: string | null;
  },
): LearningDocumentRecord | null {
  const existing = getLearningDocumentById(id);
  if (!existing) return null;
  const now = Date.now();
  db.prepare(
    `UPDATE learning_documents
     SET status = ?,
         extracted_knowledge = COALESCE(?, extracted_knowledge),
         error_message = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(
    patch.status,
    patch.extractedKnowledge ?? null,
    patch.errorMessage ?? null,
    now,
    id,
  );
  return getLearningDocumentById(id);
}

export function deleteLearningDocument(id: string): boolean {
  const result = db.prepare(`DELETE FROM learning_documents WHERE id = ?`).run(id);
  return Number(result.changes || 0) > 0;
}

export function recordAiApiUsage(input: {
  userId?: string | null;
  provider?: string;
  model: string;
  endpoint: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  success: boolean;
  errorMessage?: string | null;
}): void {
  db.prepare(
    `INSERT INTO ai_api_usage (
       id, user_id, provider, model, endpoint, prompt_tokens, completion_tokens,
       total_tokens, estimated_cost_usd, success, error_message, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    `aiu_${crypto.randomUUID()}`,
    input.userId ?? null,
    input.provider ?? 'DEEPSEEK',
    input.model,
    input.endpoint,
    input.promptTokens,
    input.completionTokens,
    input.totalTokens,
    input.estimatedCostUsd,
    input.success ? 1 : 0,
    input.errorMessage ?? null,
    Date.now(),
  );
}

export function getAiApiUsageSummary(userId?: string): {
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  totalTokens: number;
  estimatedTotalCostUsd: number;
  last24hRequests: number;
  last24hCostUsd: number;
} {
  const since24h = Date.now() - 24 * 60 * 60 * 1000;
  const where = userId ? 'WHERE user_id = ?' : '';
  const args = userId ? [userId] : [];
  const total = db
    .prepare(
      `SELECT
         COUNT(*) as cnt,
         SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) as ok_cnt,
         SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) as err_cnt,
         SUM(total_tokens) as tokens,
         SUM(estimated_cost_usd) as cost
       FROM ai_api_usage ${where}`,
    )
    .get(...args) as Record<string, unknown> | undefined;

  const where24 = userId ? 'WHERE user_id = ? AND created_at >= ?' : 'WHERE created_at >= ?';
  const args24 = userId ? [userId, since24h] : [since24h];
  const recent = db
    .prepare(
      `SELECT COUNT(*) as cnt, SUM(estimated_cost_usd) as cost
       FROM ai_api_usage ${where24}`,
    )
    .get(...args24) as Record<string, unknown> | undefined;

  return {
    totalRequests: Number(total?.cnt) || 0,
    successfulRequests: Number(total?.ok_cnt) || 0,
    failedRequests: Number(total?.err_cnt) || 0,
    totalTokens: Number(total?.tokens) || 0,
    estimatedTotalCostUsd: Number((Number(total?.cost) || 0).toFixed(6)),
    last24hRequests: Number(recent?.cnt) || 0,
    last24hCostUsd: Number((Number(recent?.cost) || 0).toFixed(6)),
  };
}

export function getPlatformDbOverview(): {
  usersCount: number;
  documentsCount: number;
  auditLogsCount: number;
  tradesCount: number;
  srZonesCount: number;
  knowledgeCount: number;
} {
  const count = (table: string) => {
    try {
      const r = db.prepare(`SELECT COUNT(*) as c FROM ${table}`).get() as { c?: number } | undefined;
      return Number(r?.c) || 0;
    } catch {
      return 0;
    }
  };
  return {
    usersCount: count('app_users'),
    documentsCount: count('learning_documents'),
    auditLogsCount: count('admin_audit_logs'),
    tradesCount: count('trades'),
    srZonesCount: count('sr_zones'),
    knowledgeCount: count('trading_knowledge'),
  };
}
