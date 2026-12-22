import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocketServer, type WebSocket } from 'ws';

if (fs.existsSync(path.resolve(process.cwd(), '.env.local'))) {
  dotenv.config({ path: path.resolve(process.cwd(), '.env.local'), override: false });
}
import { getBrokerLabel, normalizeMarketType } from './shared/market.ts';
import type {
  AccountMode,
  BotConfig,
  BrokerId,
  CatalogCategory,
  MarketCategory,
  MarketType,
} from './shared/types.ts';
import {
  decryptSecret,
  deleteSessionByToken,
  deleteTradingKnowledgeEntry,
  getPatternPerformanceStats,
  getSessionByToken,
  getSupportResistanceLearningStats,
  listTradesPaginated,
  listTradingKnowledgeEntries,
  saveSession,
  saveTradingKnowledgeEntry,
} from './server/db/database.ts';
import type { BrokerClient } from './server/broker/BrokerClient.ts';
import { BotManager, UserBotRuntime } from './server/engine/BotManager.ts';
import { LOGICA_DO_PRECO_KB } from './server/engine/LogicaDoPrecoKB.ts';
import { IQOptionClient } from './server/iqoption/IQOptionClient.ts';
import { QuotexClient } from './server/quotex/QuotexClient.ts';
import { ExnovaClient } from './server/exnova/ExnovaClient.ts';
import { PolariumClient } from './server/polarium/PolariumClient.ts';
import { BullexClient } from './server/bullex/BullexClient.ts';
import { PocketOptionClient } from './server/pocketoption/PocketOptionClient.ts';
import { DerivClient } from './server/deriv/DerivClient.ts';
import { mountPlatformRoutes } from './server/routes/platformRoutes.ts';

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

function readAppVersion(): string {
  try {
    const pkgRaw = fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8');
    const pkg = JSON.parse(pkgRaw) as { version?: string };
    return pkg.version || '2.0.0';
  } catch {
    return '2.0.0';
  }
}

const APP_VERSION = readAppVersion();

const botManager = new BotManager();

interface AuthenticatedRequest extends Request {
  authToken?: string;
  runtime?: UserBotRuntime;
}

function parseBrokerId(raw: unknown): BrokerId {
  if (raw === 'EXNOVA') return 'EXNOVA';
  if (raw === 'POLARIUM') return 'POLARIUM';
  if (raw === 'QUOTEX') return 'QUOTEX';
  if (raw === 'BULLEX') return 'BULLEX';
  if (raw === 'POCKET_OPTION') return 'POCKET_OPTION';
  if (raw === 'DERIV') return 'DERIV';
  return 'IQ_OPTION';
}

function createBrokerClient(broker: BrokerId): BrokerClient {
  switch (broker) {
    case 'EXNOVA':
      return new ExnovaClient();
    case 'POLARIUM':
      return new PolariumClient();
    case 'QUOTEX':
      return new QuotexClient();
    case 'BULLEX':
      return new BullexClient();
    case 'POCKET_OPTION':
      return new PocketOptionClient();
    case 'DERIV':
      return new DerivClient();
    case 'IQ_OPTION':
    default:
      return new IQOptionClient();
  }
}



async function resolveOrRestoreRuntime(rawToken: string): Promise<UserBotRuntime | null> {
  const existing = botManager.getRuntime(rawToken);
  if (existing) return existing;

  const row = getSessionByToken(rawToken);
  if (!row) return null;

  const ssid = decryptSecret(row.encrypted_ssid);
  if (!ssid) return null;

  const broker = parseBrokerId(row.broker);
  const client = createBrokerClient(broker);
  try {
    await client.connect(ssid, row.account_mode).catch(() => {});
    const runtime = new UserBotRuntime({
      rawToken,
      userKey: row.user_key,
      userEmail: row.user_email,
      userName: row.user_name,
      realAccountConfirmed: Boolean(row.real_confirmed),
      demoValidated: Boolean(row.demo_validated),
      client,
      appVersion: APP_VERSION,
      isDuplicateEngineActive: (engine) =>
        botManager.hasActiveEngineForUser(row.user_key, engine, rawToken),
    });
    botManager.registerRuntime(runtime);
    void runtime.primeChartCandles().catch(() => {});
    return runtime;
  } catch {
    try {
      const runtime = new UserBotRuntime({
        rawToken,
        userKey: row.user_key,
        userEmail: row.user_email,
        userName: row.user_name,
        realAccountConfirmed: Boolean(row.real_confirmed),
        demoValidated: Boolean(row.demo_validated),
        client,
        appVersion: APP_VERSION,
        isDuplicateEngineActive: (engine) =>
          botManager.hasActiveEngineForUser(row.user_key, engine, rawToken),
      });
      botManager.registerRuntime(runtime);
      return runtime;
    } catch {
      client.disconnect();
      return null;
    }
  }
}

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const rawToken = match?.[1]?.trim();

  if (!rawToken) {
    res.status(401).json({ error: 'Sessão não autenticada.' });
    return;
  }

  const runtime = await resolveOrRestoreRuntime(rawToken);
  if (!runtime) {
    res.status(401).json({ error: 'Sessão expirada ou inválida. Entre novamente na sua conta da corretora.' });
    return;
  }

  req.authToken = rawToken;
  req.runtime = runtime;
  next();
}

async function createConnectedSession(params: {
  broker: BrokerId;
  ssid: string;
  fallbackEmail?: string;
}): Promise<{ token: string; runtime: UserBotRuntime }> {
  const client = createBrokerClient(params.broker);
  const profile = await client.connect(params.ssid, 'PRACTICE');

  const defaultEmail =
    params.broker === 'QUOTEX'
      ? 'utilizador@quotex'
      : params.broker === 'DERIV'
        ? 'utilizador@deriv'
        : 'utilizador@iqoption';
  const userEmail = profile.email || params.fallbackEmail || defaultEmail;
  const userName = profile.name || userEmail;
  const userKey = crypto
    .createHash('sha256')
    .update(`${params.broker}:${userEmail.toLowerCase()}`)
    .digest('hex')
    .slice(0, 24);
  const rawToken = crypto.randomBytes(32).toString('hex');

  saveSession({
    rawToken,
    broker: params.broker,
    userKey,
    userEmail,
    userName,
    ssid: params.ssid,
    accountMode: 'PRACTICE',
    realConfirmed: false,
    demoValidated: false,
  });

  const runtime = new UserBotRuntime({
    rawToken,
    userKey,
    userEmail,
    userName,
    realAccountConfirmed: false,
    demoValidated: false,
    client,
    appVersion: APP_VERSION,
    isDuplicateEngineActive: (engine) =>
      botManager.hasActiveEngineForUser(userKey, engine, rawToken),
  });

  runtime.logEvent('success', 'auth', `Sessão iniciada com sucesso na ${client.brokerLabel} (${userEmail}) em conta DEMO.`);
  botManager.registerRuntime(runtime);
  await runtime.primeChartCandles();

  return { token: rawToken, runtime };
}

async function bootstrapServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '256kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'GUANY IQ BOT',
      version: APP_VERSION,
      timestamp: Date.now(),
    });
  });

  // Option A: Broker email/password OR direct legitimate SSID token (IQ Option / Quotex)
  app.post('/api/auth/login', async (req, res) => {
    try {
      const body = (req.body || {}) as {
        broker?: unknown;
        email?: unknown;
        password?: unknown;
        ssid?: unknown;
      };
      const broker = parseBrokerId(body.broker);
      const brokerLabel = getBrokerLabel(broker);

      const directSsid = typeof body.ssid === 'string' ? body.ssid.trim() : '';
      if (directSsid) {
        if (directSsid.length < 10) {
          res.status(400).json({ error: `Token SSID da ${brokerLabel} inválido.` });
          return;
        }
        const { token, runtime } = await createConnectedSession({ broker, ssid: directSsid });
        res.json({ status: 'SUCCESS', token, snapshot: runtime.getSnapshot() });
        return;
      }

      const email = typeof body.email === 'string' ? body.email.trim() : '';
      const password = typeof body.password === 'string' ? body.password : '';

      if (!email || !password) {
        res.status(400).json({ error: `Informe o email e a palavra-passe da sua conta ${brokerLabel}.` });
        return;
      }

      let authRes;
      switch (broker) {
        case 'EXNOVA':
          authRes = await ExnovaClient.authenticateWithCredentials(email, password);
          break;
        case 'POLARIUM':
          authRes = await PolariumClient.authenticateWithCredentials(email, password);
          break;
        case 'QUOTEX':
          authRes = await QuotexClient.authenticateWithCredentials(email, password);
          break;
        case 'BULLEX':
          authRes = await BullexClient.authenticateWithCredentials(email, password);
          break;
        case 'POCKET_OPTION':
          authRes = await PocketOptionClient.authenticateWithCredentials(email, password);
          break;
        case 'DERIV':
          authRes = await DerivClient.authenticateWithCredentials(email, password);
          break;
        case 'IQ_OPTION':
        default:
          authRes = await IQOptionClient.authenticateWithCredentials(email, password);
          break;
      }

      if (authRes.status === '2FA_REQUIRED') {
        res.json({
          status: '2FA_REQUIRED',
          twoFactorToken: authRes.twoFactorToken,
          twoFactorMethod: authRes.twoFactorMethod,
          message: authRes.errorMessage,
        });
        return;
      }

      if (authRes.status !== 'SUCCESS' || !authRes.ssid) {
        res.status(401).json({
          status: 'FAILED',
          errorCode: authRes.errorCode,
          error: authRes.errorMessage || `Falha ao autenticar na ${brokerLabel}.`,
        });
        return;
      }

      const { token, runtime } = await createConnectedSession({
        broker,
        ssid: authRes.ssid,
        fallbackEmail: email,
      });
      res.json({ status: 'SUCCESS', token, snapshot: runtime.getSnapshot() });
    } catch (err) {
      res.status(401).json({
        status: 'FAILED',
        error: err instanceof Error ? err.message : 'Erro ao estabelecer ligação com a corretora.',
      });
    }
  });

  app.post('/api/auth/verify-2fa', async (req, res) => {
    try {
      const body = (req.body || {}) as {
        broker?: unknown;
        twoFactorToken?: unknown;
        code?: unknown;
        email?: unknown;
      };
      const broker = parseBrokerId(body.broker);
      const twoFactorToken = typeof body.twoFactorToken === 'string' ? body.twoFactorToken.trim() : '';
      const code = typeof body.code === 'string' ? body.code.trim() : '';
      const email = typeof body.email === 'string' ? body.email.trim() : undefined;

      if (!twoFactorToken || !code) {
        res.status(400).json({ error: 'Informe o código de verificação recebido.' });
        return;
      }

      let verifyRes;
      switch (broker) {
        case 'EXNOVA':
          verifyRes = await ExnovaClient.verifyTwoFactor(twoFactorToken, code);
          break;
        case 'POLARIUM':
          verifyRes = await PolariumClient.verifyTwoFactor(twoFactorToken, code);
          break;
        case 'QUOTEX':
          verifyRes = await QuotexClient.verifyTwoFactor(twoFactorToken, code);
          break;
        case 'BULLEX':
          verifyRes = await BullexClient.verifyTwoFactor(twoFactorToken, code);
          break;
        case 'POCKET_OPTION':
          verifyRes = await PocketOptionClient.verifyTwoFactor(twoFactorToken, code);
          break;
        case 'DERIV':
          verifyRes = await DerivClient.verifyTwoFactor(twoFactorToken, code);
          break;
        case 'IQ_OPTION':
        default:
          verifyRes = await IQOptionClient.verifyTwoFactor(twoFactorToken, code);
          break;
      }

      if (verifyRes.status !== 'SUCCESS' || !verifyRes.ssid) {
        res.status(401).json({
          errorCode: verifyRes.errorCode,
          error: verifyRes.errorMessage || 'Código 2FA inválido ou expirado.',
        });
        return;
      }

      const { token, runtime } = await createConnectedSession({
        broker,
        ssid: verifyRes.ssid,
        fallbackEmail: email,
      });
      res.json({ status: 'SUCCESS', token, snapshot: runtime.getSnapshot() });
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Erro na verificação 2FA.',
      });
    }
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
    const token = req.authToken!;
    req.runtime?.logEvent('info', 'auth', 'Utilizador desligou a conta manualmente.');
    botManager.removeRuntime(token);
    deleteSessionByToken(token);
    res.json({ ok: true });
  });

  app.get('/api/state', requireAuth, async (req: AuthenticatedRequest, res) => {
    const forceRefresh = req.query.refreshBalance === '1' || req.query.refreshBalance === 'true';
    const lastRefreshMs = req.runtime!.getLastBalanceRefreshWallMs();
    const isStale = Date.now() - lastRefreshMs > 8_000;
    if (forceRefresh || isStale) {
      await Promise.race([
        req.runtime!.client.refreshBalances().catch(() => []),
        new Promise((resolve) => setTimeout(resolve, 2_500)),
      ]);
    }
    res.json(req.runtime!.getSnapshot());
  });

  app.post('/api/account/switch', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as {
        mode?: unknown;
        confirmPhrase?: unknown;
        balanceId?: unknown;
      };
      const mode: AccountMode | null =
        body.mode === 'REAL'
          ? 'REAL'
          : body.mode === 'PRACTICE'
            ? 'PRACTICE'
            : body.mode === 'TOURNAMENT'
              ? 'TOURNAMENT'
              : null;
      if (!mode) {
        res.status(400).json({ error: 'Tipo de conta inválido. Escolha PRACTICE, REAL ou TOURNAMENT.' });
        return;
      }
      const confirmPhrase = typeof body.confirmPhrase === 'string' ? body.confirmPhrase : undefined;
      const rawBalanceId = Number(body.balanceId);
      const balanceId =
        body.balanceId !== undefined && Number.isFinite(rawBalanceId) && rawBalanceId > 0
          ? rawBalanceId
          : undefined;
      req.runtime!.switchAccount(mode, confirmPhrase, balanceId);
      res.json(req.runtime!.getSnapshot());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/account/validate-demo', requireAuth, (req: AuthenticatedRequest, res) => {
    req.runtime!.validateDemoExplicitly();
    res.json(req.runtime!.getSnapshot());
  });

  app.post('/api/account/reset-demo', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (req.runtime!.client.getAccountMode() !== 'PRACTICE') {
        res.status(400).json({ error: 'A reposição de saldo só está disponível na conta DEMO (PRACTICE).' });
        return;
      }
      await req.runtime!.client.resetPracticeBalance();
      req.runtime!.logEvent('info', 'broker', `Pedido de reposição de saldo DEMO enviado à ${req.runtime!.client.brokerLabel}.`);
      res.json(req.runtime!.getSnapshot());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/bot/config', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const snap = req.runtime!.getSnapshot();
      res.json({
        config: req.runtime!.getConfig(),
        isConfigLocked: req.runtime!.isConfigLocked(),
        stateVersion: snap.stateVersion,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/bot/config', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      if (req.runtime!.isConfigLocked()) {
        res.status(409).json({ error: 'Pare o robô antes de alterar as configurações.' });
        return;
      }
      const body = (req.body || {}) as Partial<BotConfig>;
      const savedConfig = req.runtime!.updateConfig(body);
      res.json({
        ...req.runtime!.getSnapshot(),
        config: savedConfig,
        configConfirmed: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const statusCode = msg.includes('Pare o robô') ? 409 : 400;
      res.status(statusCode).json({ error: msg });
    }
  });

  app.get('/api/trades', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const rawLimit = Number(req.query.limit ?? 100);
      const rawOffset = Number(req.query.offset ?? 0);
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500, Math.round(rawLimit))) : 100;
      const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.round(rawOffset)) : 0;
      const rawStatus = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
      const allowedStatuses = new Set(['ALL', 'OPEN', 'WIN', 'LOSS', 'EQUAL', 'REJECTED', 'UNKNOWN']);
      const status = (allowedStatuses.has(rawStatus) ? rawStatus : 'ALL') as
        | 'ALL'
        | 'OPEN'
        | 'WIN'
        | 'LOSS'
        | 'EQUAL'
        | 'REJECTED'
        | 'UNKNOWN';
      const rawMode = typeof req.query.accountMode === 'string' ? req.query.accountMode.toUpperCase() : '';
      const accountMode: AccountMode | undefined =
        rawMode === 'PRACTICE' || rawMode === 'REAL' || rawMode === 'TOURNAMENT' ? rawMode : undefined;
      const strategyId =
        typeof req.query.strategyId === 'string' && req.query.strategyId.trim()
          ? req.query.strategyId.trim()
          : undefined;
      const search =
        typeof req.query.search === 'string' && req.query.search.trim()
          ? req.query.search.trim().slice(0, 80)
          : undefined;
      const { trades, total } = listTradesPaginated(req.runtime!.userKey, {
        limit,
        offset,
        status,
        accountMode,
        strategyId,
        search,
      });
      res.json({ trades, total, limit, offset });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/market/select', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as { market?: unknown };
      const controlNotice = req.runtime!.selectMarket(body.market);
      res.json({
        ...req.runtime!.getSnapshot(),
        controlNotice,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : String(err),
        snapshot: req.runtime!.getSnapshot(),
      });
    }
  });

  app.post('/api/bot/control', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as { action?: unknown; market?: unknown; engine?: unknown };
      const action = String(body.action || '');
      if (
        action !== 'start' &&
        action !== 'pause' &&
        action !== 'stop' &&
        action !== 'emergency_stop'
      ) {
        res.status(400).json({
          error: 'Comando de controlo inválido.',
          snapshot: req.runtime!.getSnapshot(),
        });
        return;
      }

      const rawMarket = body.market !== undefined ? body.market : body.engine;
      let requestedMarket: MarketType | undefined;
      if (rawMarket !== undefined && rawMarket !== null && rawMarket !== '') {
        if (rawMarket !== 'BINARY' && rawMarket !== 'FOREX' && rawMarket !== 'FOREX_CFD') {
          res.status(400).json({
            error: 'Mercado inválido. Apenas BINARY e FOREX são permitidos.',
            snapshot: req.runtime!.getSnapshot(),
          });
          return;
        }
        requestedMarket = normalizeMarketType(rawMarket);
      }

      const controlNotice = await req.runtime!.controlExecution(action, requestedMarket);
      const snapshot = {
        ...req.runtime!.getSnapshot(),
        controlNotice,
      };

      if (controlNotice.outcome === 'ERROR') {
        res.status(400).json({
          error: controlNotice.message,
          snapshot,
        });
        return;
      }

      res.json(snapshot);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({
        error: msg,
        snapshot: req.runtime!.getSnapshot(),
      });
    }
  });

  app.post('/api/bot/opportunity/confirm', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as { opportunityId?: unknown };
      const opportunityId = typeof body.opportunityId === 'string' ? body.opportunityId.trim() : '';
      if (!opportunityId) {
        res.status(400).json({ error: 'Identificador da oportunidade em falta.' });
        return;
      }
      const snapshot = await req.runtime!.confirmPendingOpportunity(opportunityId);
      res.json(snapshot);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/bot/opportunity/reject', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as { opportunityId?: unknown };
      const opportunityId = typeof body.opportunityId === 'string' ? body.opportunityId.trim() : '';
      if (!opportunityId) {
        res.status(400).json({ error: 'Identificador da oportunidade em falta.' });
        return;
      }
      const snapshot = req.runtime!.rejectPendingOpportunity(opportunityId);
      res.json(snapshot);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/forex/close', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as { positionId?: unknown };
      const positionId = typeof body.positionId === 'string' ? body.positionId.trim() : '';
      if (!positionId) {
        res.status(400).json({ error: 'Identificador da posição Forex CFD em falta.' });
        return;
      }
      await req.runtime!.closeForexPosition(positionId);
      res.json(req.runtime!.getSnapshot());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/market/analyze', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as { asset?: unknown; market?: unknown; engine?: unknown };
      const snap = req.runtime!.getSnapshot();
      const engine: MarketType = normalizeMarketType(
        body.market ?? body.engine,
        snap.selectedMarket ?? 'BINARY',
      );
      const asset = typeof body.asset === 'string' && body.asset.trim()
        ? body.asset.trim()
        : engine === 'FOREX'
          ? (snap.config.forexConfig?.activeForexAsset || 'EURUSD')
          : snap.config.activeChartAsset;
      if (engine === 'FOREX') {
        await req.runtime!.primeForexCandles(asset);
      } else {
        await req.runtime!.primeChartCandles(asset);
      }
      res.json(req.runtime!.getSnapshot());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/logic/knowledge-base', (_req, res) => {
    res.json({ concepts: LOGICA_DO_PRECO_KB });
  });

  app.get('/api/logic/stats', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ stats: getPatternPerformanceStats(req.runtime!.userKey) });
  });

  app.get('/api/catalog', requireAuth, (req: AuthenticatedRequest, res) => {
    const strategyId =
      typeof req.query.strategyId === 'string' && req.query.strategyId.trim()
        ? req.query.strategyId.trim()
        : undefined;
    const asset =
      typeof req.query.asset === 'string' && req.query.asset.trim()
        ? req.query.asset.trim()
        : undefined;
    const marketCategory =
      req.query.marketCategory === 'MERCADO_ABERTO' || req.query.marketCategory === 'OTC'
        ? (req.query.marketCategory as MarketCategory)
        : undefined;
    const timeframeSeconds =
      req.query.timeframeSeconds !== undefined && Number.isFinite(Number(req.query.timeframeSeconds))
        ? Number(req.query.timeframeSeconds)
        : undefined;
    const category =
      typeof req.query.category === 'string' && req.query.category.trim()
        ? (req.query.category.trim() as CatalogCategory)
        : undefined;
    const limit =
      req.query.limit !== undefined && Number.isFinite(Number(req.query.limit))
        ? Number(req.query.limit)
        : undefined;

    res.json(
      req.runtime!.getCatalogData({
        strategyId,
        asset,
        marketCategory,
        timeframeSeconds,
        category,
        limit,
      }),
    );
  });

  app.post('/api/backtest/run', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as {
        asset?: unknown;
        timeframeSeconds?: unknown;
        durationMinutes?: unknown;
        strategyFilter?: unknown;
      };
      const asset = typeof body.asset === 'string' && body.asset.trim() ? body.asset.trim() : undefined;
      const rawTf = Number(body.timeframeSeconds);
      const timeframeSeconds =
        body.timeframeSeconds !== undefined &&
        [60, 300, 900, 1800, 3600, 14400].includes(rawTf)
          ? rawTf
          : undefined;
      const rawDur = Number(body.durationMinutes);
      const durationMinutes =
        body.durationMinutes !== undefined && [1, 2, 5, 15, 30, 60].includes(rawDur)
          ? rawDur
          : undefined;
      const strategyFilter =
        typeof body.strategyFilter === 'string' && body.strategyFilter.trim()
          ? (body.strategyFilter.trim() as BotConfig['preferredStrategy'])
          : req.runtime!.getSnapshot().config.preferredStrategy ?? 'AUTO';

      const report = await req.runtime!.runBacktest({
        asset,
        timeframeSeconds,
        durationMinutes,
        strategyFilter,
      });

      res.json({ report, snapshot: req.runtime!.getSnapshot() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/reconciliation/sync', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const syncStatus = await req.runtime!.syncReconciliationNow();
      res.json({ syncStatus, snapshot: req.runtime!.getSnapshot() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/reconciliation/lookup', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as { orderId?: unknown };
      const orderId = typeof body.orderId === 'string' ? body.orderId.trim() : '';
      if (!orderId) {
        res.status(400).json({ error: 'Informe o ID da operação na corretora.' });
        return;
      }
      const result = await req.runtime!.lookupBrokerOrder(orderId);
      res.json({ result, snapshot: req.runtime!.getSnapshot() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/reconciliation/dismiss-alert', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as { alertId?: unknown };
      const alertId = typeof body.alertId === 'string' ? body.alertId.trim() : '';
      if (alertId) {
        req.runtime!.dismissSyncAlert(alertId);
      }
      res.json({ snapshot: req.runtime!.getSnapshot() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/ai/dashboard', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const rawEnv = typeof req.query.environment === 'string' ? req.query.environment.trim().toUpperCase() : 'ALL';
      const validEnvs = ['ALL', 'REAL', 'DEMO', 'BACKTEST', 'SIMULATION'];
      const environmentFilter = (validEnvs.includes(rawEnv) ? rawEnv : 'ALL') as
        | 'ALL'
        | 'REAL'
        | 'DEMO'
        | 'BACKTEST'
        | 'SIMULATION';
      res.json(req.runtime!.getAiDashboard(environmentFilter));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/ai/train-history', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as {
        asset?: unknown;
        timeframeSeconds?: unknown;
        durationMinutes?: unknown;
        candleCount?: unknown;
      };
      const asset = typeof body.asset === 'string' && body.asset.trim() ? body.asset.trim() : undefined;
      const rawTf = Number(body.timeframeSeconds);
      const timeframeSeconds =
        body.timeframeSeconds !== undefined && [60, 300, 900, 1800, 3600, 14400].includes(rawTf)
          ? rawTf
          : undefined;
      const rawDur = Number(body.durationMinutes);
      const durationMinutes =
        body.durationMinutes !== undefined && [1, 2, 5, 15, 30, 60].includes(rawDur)
          ? rawDur
          : undefined;
      const rawCount = Number(body.candleCount);
      const candleCount =
        body.candleCount !== undefined && Number.isFinite(rawCount)
          ? Math.min(1000, Math.max(120, Math.floor(rawCount)))
          : undefined;

      const out = await req.runtime!.trainAiFromHistory({
        asset,
        timeframeSeconds,
        durationMinutes,
        candleCount,
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/ai/models/rollback', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as { version?: unknown };
      const version = Number(body.version);
      if (!Number.isInteger(version) || version < 1) {
        res.status(400).json({ error: 'Versão de modelo inválida.' });
        return;
      }
      const out = req.runtime!.rollbackAiModel(version);
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/ai/scenarios/:id/status', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const scenarioId = String(req.params.id || '').trim();
      const body = (req.body || {}) as { status?: unknown };
      const status = typeof body.status === 'string' ? body.status.trim() : '';
      if (!scenarioId) {
        res.status(400).json({ error: 'ID de cenário inválido.' });
        return;
      }
      if (!['EXPERIMENTAL', 'VALIDATED', 'DEGRADING', 'RETIRED'].includes(status)) {
        res.status(400).json({ error: 'Estado de padrão inválido.' });
        return;
      }
      const out = req.runtime!.setAiScenarioStatus(
        scenarioId,
        status as 'EXPERIMENTAL' | 'VALIDATED' | 'DEGRADING' | 'RETIRED',
      );
      if (!out.ok) {
        res.status(404).json({ error: 'Cenário não encontrado.' });
        return;
      }
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/ai/backup', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const out = req.runtime!.createAiBackup();
      res.json(out);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/knowledge', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const strategyId = typeof req.query.strategyId === 'string' ? req.query.strategyId : undefined;
      const asset = typeof req.query.asset === 'string' ? req.query.asset : undefined;
      const tfRaw = Number(req.query.timeframeSeconds);
      const timeframeSeconds = Number.isFinite(tfRaw) && tfRaw > 0 ? tfRaw : undefined;
      const entries = listTradingKnowledgeEntries(req.runtime!.userKey, {
        strategyId,
        asset,
        timeframeSeconds,
        limit: 100,
      });
      res.json({ entries });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/support-resistance/zones', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const asset = typeof req.query.asset === 'string' && req.query.asset.trim() ? req.query.asset.trim() : undefined;
      const tfRaw = Number(req.query.timeframeSeconds);
      const timeframeSeconds = Number.isFinite(tfRaw) && tfRaw > 0 ? tfRaw : undefined;
      const stats = getSupportResistanceLearningStats(req.runtime!.userKey, asset, timeframeSeconds);
      res.json(stats);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/knowledge', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const content = typeof body.content === 'string' ? body.content.trim() : '';
      if (!title || !content) {
        res.status(400).json({ error: 'Título e conteúdo do ensinamento são obrigatórios.' });
        return;
      }
      const allowedCategories = new Set([
        'ENSINAMENTO',
        'EXEMPLO',
        'OPERACAO_VENCEDORA',
        'OPERACAO_PERDEDORA',
        'OPERACAO_REJEITADA',
        'OPORTUNIDADE_NAO_ENTRADA',
        'COMPORTAMENTO_REPETITIVO',
        'COMBINACAO_NATURAL',
      ]);
      const category =
        typeof body.category === 'string' && allowedCategories.has(body.category)
          ? (body.category as Parameters<typeof saveTradingKnowledgeEntry>[1]['category'])
          : 'ENSINAMENTO';
      const direction =
        body.direction === 'CALL' || body.direction === 'PUT' || body.direction === 'HOLD'
          ? body.direction
          : null;
      const entry = saveTradingKnowledgeEntry(req.runtime!.userKey, {
        category,
        strategyId: (typeof body.strategyId === 'string' && body.strategyId.trim()
          ? body.strategyId.trim()
          : 'GERAL') as Parameters<typeof saveTradingKnowledgeEntry>[1]['strategyId'],
        asset: typeof body.asset === 'string' ? body.asset : 'GERAL',
        timeframeSeconds: Number(body.timeframeSeconds) || 60,
        context: typeof body.context === 'string' ? body.context : 'GERAL',
        title,
        content,
        direction,
        outcome: null,
        tradeId: null,
        source: 'USER',
      });
      res.status(201).json({ entry });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/knowledge/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const ok = deleteTradingKnowledgeEntry(req.runtime!.userKey, String(req.params.id || ''));
      if (!ok) {
        res.status(404).json({ error: 'Registo de conhecimento não encontrado.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  mountPlatformRoutes(app);

  // Prevent the legacy standalone copy from being accidentally served as the official interface.
  app.get('/guanytraderbot.html', (_req, res) => {
    res.redirect(302, '/');
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (url.pathname !== '/ws') {
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', async (ws: WebSocket, req) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const token = url.searchParams.get('token') || '';
    if (!token) {
      ws.close(4001, 'Missing auth token');
      return;
    }

    const runtime = await resolveOrRestoreRuntime(token);
    if (!runtime) {
      ws.close(4001, 'Invalid session');
      return;
    }

    let isAlive = true;
    ws.on('pong', () => {
      isAlive = true;
    });

    let lastFullSnapshotSentAt = 0;
    let lastSentStateVersion = -1;
    const FULL_SYNC_INTERVAL_MS = 15_000;

    const sendPayload = (type: string, data: unknown) => {
      if (ws.readyState !== ws.OPEN) return;
      try {
        ws.send(JSON.stringify({ type, data }));
      } catch {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
    };

    ws.on('message', (raw) => {
      isAlive = true;
      try {
        const parsed = JSON.parse(String(raw)) as { type?: string };
        if (parsed.type === 'ping') {
          sendPayload('pong', {
            serverTimestampMs: Date.now(),
            stateVersion: runtime.executionManager.getStateVersion(),
            operationalState: runtime.executionManager.getOperationalState(),
            selectedMarket: runtime.executionManager.getSelectedMarket(),
          });
        }
      } catch {
        // ignore non-json client frames
      }
    });

    const heartbeatTimer = setInterval(() => {
      if (ws.readyState !== ws.OPEN) return;
      if (!isAlive) {
        ws.terminate();
        return;
      }
      isAlive = false;
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }, 15_000);

    const initialSnap = runtime.getSnapshot();
    lastFullSnapshotSentAt = Date.now();
    lastSentStateVersion = Number(initialSnap.stateVersion || 0);
    sendPayload('snapshot', initialSnap);
    if (runtime.client.getConnectionStatus() === 'CONNECTED') {
      void runtime.syncReconciliationNow().catch(() => {});
    }

    const onState = (snapshot: unknown) => {
      const sv = Number((snapshot as { stateVersion?: number } | null)?.stateVersion ?? 0);
      if (sv > 0 && sv < lastSentStateVersion) return;
      if (sv > 0) lastSentStateVersion = sv;
      lastFullSnapshotSentAt = Date.now();
      sendPayload('snapshot', snapshot);
    };
    const onStateDelta = (patch: unknown) => {
      const now = Date.now();
      if (now - lastFullSnapshotSentAt >= FULL_SYNC_INTERVAL_MS) {
        const full = runtime.getSnapshot();
        lastFullSnapshotSentAt = now;
        lastSentStateVersion = Number(full.stateVersion || lastSentStateVersion);
        sendPayload('snapshot', full);
        return;
      }
      const sv = Number((patch as { stateVersion?: number } | null)?.stateVersion ?? 0);
      if (sv > 0 && sv < lastSentStateVersion) return;
      if (sv > 0) lastSentStateVersion = sv;
      sendPayload('statePatch', patch);
    };
    const onCandle = (payload: unknown) => sendPayload('candleUpdate', payload);

    runtime.on('stateUpdate', onState);
    runtime.on('stateDelta', onStateDelta);
    runtime.on('candleUpdate', onCandle);

    const stateSyncTicker = setInterval(() => {
      if (ws.readyState !== ws.OPEN) return;
      try {
        const snap = runtime.getSnapshot();
        const sv = Number(snap.stateVersion || 0);
        if (sv > lastSentStateVersion) {
          lastSentStateVersion = sv;
          sendPayload('snapshot', snap);
        }
      } catch {
        // ignore
      }
    }, 2_000);

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeatTimer);
      clearInterval(stateSyncTicker);
      runtime.off('stateUpdate', onState);
      runtime.off('stateDelta', onStateDelta);
      runtime.off('candleUpdate', onCandle);
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`GUANY IQ BOT server listening on http://0.0.0.0:${PORT}`);
  });
}

void bootstrapServer();
