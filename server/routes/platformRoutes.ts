import type { NextFunction, Request, Response, Router } from 'express';
import {
  PRIMARY_STRATEGY_AUXILIARY_MAP,
  PRIMARY_STRATEGY_IDS,
  PRIMARY_STRATEGY_LABELS,
  type ConcreteStrategyId,
} from '../../shared/types.ts';
import {
  callDeepSeekChat,
  getDeepSeekStatus,
  testDeepSeekConnection,
} from '../ai/DeepSeekService.ts';
import {
  getMarketSeparatedStats,
  getSessionByToken,
  getSupportResistanceLearningStats,
  listAnalysisHistory,
  listTradesPaginated,
  listTradingKnowledgeEntries,
  saveTradingKnowledgeEntry,
} from '../db/database.ts';
import {
  type AppUserPlan,
  type AppUserPublic,
  type AppUserStatus,
  TEACHING_DOC_STATUSES,
  TEACHING_DOC_TYPES,
  type TeachingDocStatus,
  type TeachingDocType,
  consumePasswordResetToken,
  createAppSession,
  createAppUser,
  createLearningDocument,
  createPasswordResetToken,
  deleteLearningDocument,
  getAiApiUsageSummary,
  getAppUserByEmail,
  getLearningDocumentById,
  getPlatformDbOverview,
  listAdminAuditLogs,
  listAllAppUsers,
  listLearningDocuments,
  normalizeEmail,
  recordAdminAuditLog,
  resolveAppSessionUser,
  revokeAppSession,
  updateAppUserPlan,
  updateAppUserStatus,
  updateLearningDocumentState,
  verifyPassword,
} from '../db/platformDb.ts';

interface AppAuthRequest extends Request {
  appUser?: AppUserPublic;
  appToken?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function extractBearerToken(req: Request): string {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || '';
}

export function requireAppAuth(req: AppAuthRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Autenticação GUANY necessária.' });
    return;
  }
  const user = resolveAppSessionUser(token);
  if (!user) {
    res.status(401).json({ error: 'Sessão GUANY inválida, expirada ou suspensa.' });
    return;
  }
  req.appUser = user;
  req.appToken = token;
  next();
}

export function requireAppAdmin(req: AppAuthRequest, res: Response, next: NextFunction): void {
  requireAppAuth(req, res, () => {
    if (!req.appUser || req.appUser.role !== 'ADMIN') {
      res.status(403).json({ error: 'Acesso reservado ao administrador principal.' });
      return;
    }
    next();
  });
}

export function mountPlatformRoutes(app: Router): void {
  // === 1. SEPARATED GUANY APPLICATION AUTHENTICATION (ADMIN / USER) ===

  app.post('/api/app-auth/register', async (req, res) => {
    try {
      const body = (req.body || {}) as { email?: unknown; name?: unknown; password?: unknown };
      const email = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';
      const password = typeof body.password === 'string' ? body.password : '';

      if (!EMAIL_RE.test(email)) {
        res.status(400).json({ error: 'Informe um endereço de e-mail válido.' });
        return;
      }
      if (password.length < 8) {
        res.status(400).json({ error: 'A palavra-passe deve ter pelo menos 8 caracteres.' });
        return;
      }
      if (getAppUserByEmail(email)) {
        res.status(409).json({ error: 'Já existe uma conta registada com este e-mail.' });
        return;
      }

      // Role is assigned strictly on the server (never read from req.body.role)
      const user = await createAppUser({ email, name: name || email.split('@')[0], password });
      const { rawToken, expiresAt } = createAppSession(user.id);
      res.status(201).json({
        status: 'SUCCESS',
        token: rawToken,
        expiresAt,
        user,
      });
    } catch {
      res.status(500).json({ error: 'Erro interno ao criar conta.' });
    }
  });

  app.post('/api/app-auth/login', async (req, res) => {
    try {
      const body = (req.body || {}) as { email?: unknown; password?: unknown };
      const email = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
      const password = typeof body.password === 'string' ? body.password : '';

      if (!EMAIL_RE.test(email) || !password) {
        res.status(400).json({ error: 'Informe e-mail e palavra-passe válidos.' });
        return;
      }

      const record = getAppUserByEmail(email);
      if (!record) {
        res.status(401).json({ error: 'Credenciais inválidas.' });
        return;
      }
      if (record.status === 'SUSPENDED') {
        res.status(403).json({ error: 'Esta conta foi suspensa pelo administrador.' });
        return;
      }

      const ok = await verifyPassword(password, record.passwordHash);
      if (!ok) {
        res.status(401).json({ error: 'Credenciais inválidas.' });
        return;
      }

      const { rawToken, expiresAt } = createAppSession(record.id);
      const { passwordHash: _ignored, ...publicUser } = record;
      res.json({
        status: 'SUCCESS',
        token: rawToken,
        expiresAt,
        user: publicUser,
      });
    } catch {
      res.status(500).json({ error: 'Erro interno ao iniciar sessão.' });
    }
  });

  app.post('/api/app-auth/logout', (req, res) => {
    const token = extractBearerToken(req);
    if (token) revokeAppSession(token);
    res.json({ ok: true });
  });

  app.get('/api/app-auth/me', requireAppAuth, (req: AppAuthRequest, res) => {
    res.json({ user: req.appUser });
  });

  app.post('/api/app-auth/forgot-password', (req, res) => {
    const body = (req.body || {}) as { email?: unknown };
    const email = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
    if (!EMAIL_RE.test(email)) {
      res.status(400).json({ error: 'Informe um e-mail válido.' });
      return;
    }

    const record = getAppUserByEmail(email);
    if (record) {
      // Token is created and stored hashed server-side; external SMTP is required to actually send email.
      createPasswordResetToken(record.id);
    }

    res.json({
      ok: true,
      emailDeliveryConfigured: false,
      message:
        'Pedido registado. O envio automático de e-mail de recuperação requer configuração de um serviço SMTP externo no servidor.',
    });
  });

  app.post('/api/app-auth/reset-password', async (req, res) => {
    try {
      const body = (req.body || {}) as { token?: unknown; newPassword?: unknown };
      const token = typeof body.token === 'string' ? body.token.trim() : '';
      const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
      if (!token || newPassword.length < 8) {
        res.status(400).json({
          error: 'Informe o token válido e uma nova palavra-passe com pelo menos 8 caracteres.',
        });
        return;
      }

      const ok = await consumePasswordResetToken(token, newPassword);
      if (!ok) {
        res.status(400).json({ error: 'Token de recuperação inválido ou expirado.' });
        return;
      }
      res.json({ ok: true, message: 'Palavra-passe atualizada. Inicie sessão novamente.' });
    } catch {
      res.status(500).json({ error: 'Erro interno ao redefinir palavra-passe.' });
    }
  });

  // === 2. PLATFORM STATUS & DEEPSEEK AI AGENT (OFFICIAL API · SERVER-SIDE KEY ONLY) ===

  app.get('/api/platform/status', requireAppAuth, (req: AppAuthRequest, res) => {
    try {
      const overview = getPlatformDbOverview();
      const ai = getDeepSeekStatus(req.appUser?.id);
      res.json({
        database: {
          ok: true,
          engine: 'SQLite',
          usersCount: req.appUser?.role === 'ADMIN' ? overview.usersCount : undefined,
          documentsCount: overview.documentsCount,
        },
        ai: {
          provider: ai.provider,
          endpoint: ai.endpoint,
          envVarChecked: ai.envVarChecked,
          keySourceEnvVar: ai.keySourceEnvVar,
          configured: ai.configured,
          connected: ai.connected,
          available: ai.available,
          connectionState: ai.connectionState,
          model: ai.model,
          lastTestedAt: ai.lastTestedAt,
          lastLatencyMs: ai.lastLatencyMs,
          lastHttpStatus: ai.lastHttpStatus,
          lastErrorCode: ai.lastErrorCode,
          lastErrorMessage: ai.lastErrorMessage,
          message: ai.message,
          usage: ai.usage,
        },
        strategies: PRIMARY_STRATEGY_IDS.map((id) => ({
          id,
          label: PRIMARY_STRATEGY_LABELS[id],
          independent: true,
          crossStrategyVoting: false,
          auxiliaryModules: PRIMARY_STRATEGY_AUXILIARY_MAP[id] ?? [],
        })),
      });
    } catch {
      res.status(500).json({ error: 'Erro ao consultar estado da plataforma.' });
    }
  });

  app.get('/api/ai/deepseek/status', requireAppAuth, (req: AppAuthRequest, res) => {
    res.json(getDeepSeekStatus(req.appUser?.id));
  });

  app.post('/api/ai/deepseek/test', requireAppAuth, async (req: AppAuthRequest, res) => {
    const result = await testDeepSeekConnection(req.appUser?.id);
    const statusInfo = getDeepSeekStatus(req.appUser?.id);
    if (!result.ok) {
      const code =
        result.status === 'UNAVAILABLE'
          ? 503
          : result.status === 'RATE_LIMITED' || result.errorCode === 'HTTP_429'
            ? 429
            : result.errorCode === 'HTTP_5XX'
              ? 503
              : 502;
      res.status(code).json({ ok: false, result, statusInfo });
      return;
    }
    res.json({ ok: true, result, statusInfo });
  });

  app.get('/api/ai/deepseek/usage', requireAppAuth, (req: AppAuthRequest, res) => {
    const scopeUser = req.appUser?.role === 'ADMIN' ? undefined : req.appUser?.id;
    res.json(getAiApiUsageSummary(scopeUser));
  });

  app.post('/api/ai/deepseek/analyze', requireAppAuth, async (req: AppAuthRequest, res) => {
    const body = (req.body || {}) as {
      prompt?: unknown;
      context?: unknown;
      strategyId?: unknown;
      includeSystemContext?: unknown;
      saveObservation?: unknown;
      hasImageAttachment?: unknown;
    };
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    const extraContext = typeof body.context === 'string' ? body.context.trim() : '';
    const rawStrategyId = typeof body.strategyId === 'string' ? body.strategyId.trim() : '';
    const strategyFilter =
      rawStrategyId && (PRIMARY_STRATEGY_IDS as readonly string[]).includes(rawStrategyId)
        ? (rawStrategyId as ConcreteStrategyId)
        : undefined;

    if (!prompt) {
      res.status(400).json({ error: 'Informe uma pergunta ou análise para o agente DeepSeek.' });
      return;
    }
    if (body.hasImageAttachment === true) {
      res.status(422).json({
        error:
          'O endpoint DeepSeek configurado (deepseek-chat) aceita texto estruturado. Para análise de capturas de gráfico, forneça a descrição OHLC ou aguarde integração de modelo de visão.',
      });
      return;
    }

    const contextSections: string[] = [];
    if (extraContext) {
      contextSections.push(`Contexto fornecido pelo utilizador:\n${extraContext.slice(0, 3000)}`);
    }

    const brokerHeader = req.headers['x-broker-token'];
    const brokerToken = typeof brokerHeader === 'string' ? brokerHeader.trim() : '';
    const brokerSession = brokerToken ? getSessionByToken(brokerToken) : null;

    if (body.includeSystemContext !== false) {
      const teachingDocs = listLearningDocuments({ strategyId: strategyFilter }).filter(
        (d) =>
          (d.status === 'VALIDADO' || d.status === 'CONHECIMENTO_EXTRAIDO') &&
          d.extractedKnowledge,
      );
      if (teachingDocs.length > 0) {
        const docSummary = teachingDocs
          .slice(0, 4)
          .map(
            (d) =>
              `- [${d.status}] ${d.title} (${d.strategyId || 'GERAL'}): ${String(d.extractedKnowledge).slice(0, 600)}`,
          )
          .join('\n');
        contextSections.push(`Centro de Ensino (conhecimento extraído/validado):\n${docSummary}`);
      }

      if (brokerSession) {
        const userKey = brokerSession.user_key;
        const knowledge = listTradingKnowledgeEntries(userKey, {
          strategyId: strategyFilter,
          limit: 6,
        });
        if (knowledge.length > 0) {
          const kbSummary = knowledge
            .map(
              (k) =>
                `- [${k.category}/${k.source}] ${k.title} (${k.asset}, ${k.timeframeSeconds}s): ${k.content.slice(0, 260)}`,
            )
            .join('\n');
          contextSections.push(`Memória persistente do utilizador:\n${kbSummary}`);
        }

        const srStats = getSupportResistanceLearningStats(userKey);
        if (srStats.thirdTouchStats || srStats.fourthTouchStats) {
          contextSections.push(
            `Estatísticas S/R (3º toque): ${JSON.stringify(srStats.thirdTouchStats || {})} | 4º toque: ${JSON.stringify(srStats.fourthTouchStats || {})}`,
          );
        }

        const openMarketStats = getMarketSeparatedStats(userKey, {
          marketCategory: 'MERCADO_ABERTO',
          strategyId: strategyFilter,
          limit: 8,
        });
        const otcMarketStats = getMarketSeparatedStats(userKey, {
          marketCategory: 'OTC',
          strategyId: strategyFilter,
          limit: 8,
        });
        if (openMarketStats.length > 0) {
          contextSections.push(
            `Estatísticas separadas — MERCADO_ABERTO:\n${openMarketStats
              .map(
                (s) =>
                  `- [${s.validationStatus}] ${s.asset} (${s.timeframeSeconds}s · ${s.strategyId} · ${s.indicatorOrPatternTag}): obs=${s.observationsCount}, ops=${s.executedTrades}, W=${s.wins}/L=${s.losses}/D=${s.draws}${s.winRatePercent !== null ? ` (${s.winRatePercent}%)` : ''}, P/L=${s.netProfit.toFixed(2)}`,
              )
              .join('\n')}`,
          );
        }
        if (otcMarketStats.length > 0) {
          contextSections.push(
            `Estatísticas separadas — OTC (VWAP não aplicável):\n${otcMarketStats
              .map(
                (s) =>
                  `- [${s.validationStatus}] ${s.asset} (${s.timeframeSeconds}s · ${s.strategyId} · ${s.indicatorOrPatternTag}): obs=${s.observationsCount}, ops=${s.executedTrades}, W=${s.wins}/L=${s.losses}/D=${s.draws}${s.winRatePercent !== null ? ` (${s.winRatePercent}%)` : ''}, P/L=${s.netProfit.toFixed(2)}`,
              )
              .join('\n')}`,
          );
        }

        const recentAnalyses = listAnalysisHistory(userKey, 5);
        if (recentAnalyses.length > 0) {
          contextSections.push(
            `Leituras recentes de contexto e auxiliares:\n${recentAnalyses
              .map(
                (a) =>
                  `- ${a.asset} (${a.timeframeSeconds}s · ${a.direction} · ${a.confidenceScore}/100): ${a.explanationSummary.slice(0, 220)}`,
              )
              .join('\n')}`,
          );
        }

        const demoTrades = listTradesPaginated(userKey, {
          limit: 5,
          offset: 0,
          status: 'ALL',
          accountMode: 'PRACTICE',
          strategyId: strategyFilter,
        }).trades;
        const realTrades = listTradesPaginated(userKey, {
          limit: 5,
          offset: 0,
          status: 'ALL',
          accountMode: 'REAL',
          strategyId: strategyFilter,
        }).trades;

        if (demoTrades.length > 0) {
          contextSections.push(
            `Últimas operações DEMO (PRACTICE):\n${demoTrades
              .map(
                (t) =>
                  `- ${t.asset} ${t.direction} ${t.status} P/L=${t.profit} (${t.strategyName || t.strategyId || 'N/A'})`,
              )
              .join('\n')}`,
          );
        }
        if (realTrades.length > 0) {
          contextSections.push(
            `Últimas operações REAL:\n${realTrades
              .map(
                (t) =>
                  `- ${t.asset} ${t.direction} ${t.status} P/L=${t.profit} (${t.strategyName || t.strategyId || 'N/A'})`,
              )
              .join('\n')}`,
          );
        }
      }
    }

    const result = await callDeepSeekChat({
      userId: req.appUser?.id,
      endpoint: '/api/ai/deepseek/analyze',
      userPrompt: prompt,
      contextData: contextSections.join('\n\n') || undefined,
    });

    if (!result.ok) {
      const code =
        result.status === 'UNAVAILABLE'
          ? 503
          : result.status === 'RATE_LIMITED' || result.errorCode === 'HTTP_429'
            ? 429
            : result.errorCode === 'HTTP_5XX'
              ? 503
              : 502;
      res.status(code).json(result);
      return;
    }

    let savedEntryId: string | null = null;
    if (body.saveObservation === true && brokerSession && result.content) {
      const entry = saveTradingKnowledgeEntry(brokerSession.user_key, {
        category: 'ENSINAMENTO',
        strategyId: strategyFilter || 'GERAL',
        asset: 'GERAL',
        timeframeSeconds: 60,
        context: 'ANALISE_DEEPSEEK',
        title: prompt.slice(0, 80),
        content: result.content.slice(0, 2000),
        direction: null,
        outcome: null,
        tradeId: null,
        source: 'USER',
      });
      savedEntryId = entry.id;
    }

    res.json({
      ...result,
      contextUsed: contextSections.length > 0,
      savedObservationId: savedEntryId,
    });
  });

  // === 3. TEACHING CENTER (ADMIN DOCUMENT LIFECYCLE) ===

  app.get('/api/teaching-center/documents', requireAppAdmin, (req, res) => {
    const statusRaw = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const strategyId = typeof req.query.strategyId === 'string' ? req.query.strategyId.trim() : undefined;
    const status = TEACHING_DOC_STATUSES.includes(statusRaw as TeachingDocStatus)
      ? (statusRaw as TeachingDocStatus)
      : undefined;
    res.json({ documents: listLearningDocuments({ status, strategyId }) });
  });

  app.post('/api/teaching-center/documents', requireAppAdmin, (req: AppAuthRequest, res) => {
    try {
      const body = (req.body || {}) as {
        title?: unknown;
        fileName?: unknown;
        docType?: unknown;
        strategyId?: unknown;
        mimeType?: unknown;
        fileSizeBytes?: unknown;
        rawContent?: unknown;
      };
      const title = typeof body.title === 'string' ? body.title.trim().slice(0, 140) : '';
      const rawDocType = typeof body.docType === 'string' ? body.docType.trim().toUpperCase() : 'OUTRO';
      const docType: TeachingDocType = TEACHING_DOC_TYPES.includes(rawDocType as TeachingDocType)
        ? (rawDocType as TeachingDocType)
        : 'OUTRO';
      const rawContent =
        typeof body.rawContent === 'string' ? body.rawContent.slice(0, 120_000) : null;

      if (!title) {
        res.status(400).json({ error: 'Informe o título do material de estudo.' });
        return;
      }

      const doc = createLearningDocument({
        uploadedByUserId: req.appUser!.id,
        title,
        fileName: typeof body.fileName === 'string' ? body.fileName.trim().slice(0, 180) : null,
        docType,
        strategyId: typeof body.strategyId === 'string' ? body.strategyId.trim() || null : null,
        mimeType: typeof body.mimeType === 'string' ? body.mimeType.trim().slice(0, 80) : null,
        fileSizeBytes: Number(body.fileSizeBytes) || 0,
        rawContent,
      });

      recordAdminAuditLog({
        actorUserId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'TEACHING_DOC_UPLOADED',
        targetType: 'learning_document',
        targetId: doc.id,
        details: { title: doc.title, docType: doc.docType, strategyId: doc.strategyId },
      });

      res.status(201).json({ document: doc });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erro ao guardar documento.' });
    }
  });

  app.post('/api/teaching-center/documents/:id/analyze', requireAppAdmin, async (req: AppAuthRequest, res) => {
    const docId = String(req.params.id || '');
    const doc = getLearningDocumentById(docId);
    if (!doc) {
      res.status(404).json({ error: 'Documento não encontrado.' });
      return;
    }

    if (!doc.rawContent || doc.rawContent.trim().length < 20) {
      const updated = updateLearningDocumentState(doc.id, {
        status: 'ERRO_LEITURA',
        errorMessage:
          'Sem texto extraível disponível para análise. Para PDFs ou imagens binárias, forneça o texto/anotação extraída antes de solicitar análise pelo DeepSeek.',
      });
      res.status(422).json({ document: updated, error: updated?.errorMessage });
      return;
    }

    updateLearningDocumentState(doc.id, { status: 'EM_ANALISE', errorMessage: null });

    const aiRes = await callDeepSeekChat({
      userId: req.appUser!.id,
      endpoint: '/api/teaching-center/documents/analyze',
      userPrompt:
        'Extrai de forma estruturada as regras objetivas de entrada, invalidação, timeframe, gestão e relação com as 5 estratégias principais deste material. Não inventes regras não presentes no texto.',
      contextData: `Título: ${doc.title}\nEstratégia alvo: ${doc.strategyId || 'Geral'}\nConteúdo:\n${doc.rawContent}`,
      maxTokens: 1200,
    });

    if (!aiRes.ok || !aiRes.content) {
      const updated = updateLearningDocumentState(doc.id, {
        status: 'ERRO_LEITURA',
        errorMessage: aiRes.errorMessage || 'Falha ao analisar documento com DeepSeek.',
      });
      res.status(aiRes.status === 'UNAVAILABLE' ? 503 : 502).json({
        document: updated,
        error: updated?.errorMessage,
      });
      return;
    }

    const updated = updateLearningDocumentState(doc.id, {
      status: 'CONHECIMENTO_EXTRAIDO',
      extractedKnowledge: aiRes.content,
      errorMessage: null,
    });

    recordAdminAuditLog({
      actorUserId: req.appUser!.id,
      actorEmail: req.appUser!.email,
      action: 'TEACHING_DOC_ANALYZED',
      targetType: 'learning_document',
      targetId: doc.id,
      details: { tokens: aiRes.totalTokens ?? 0, estimatedCostUsd: aiRes.estimatedCostUsd ?? 0 },
    });

    res.json({ document: updated, aiUsage: { totalTokens: aiRes.totalTokens, estimatedCostUsd: aiRes.estimatedCostUsd } });
  });

  app.patch('/api/teaching-center/documents/:id/status', requireAppAdmin, (req: AppAuthRequest, res) => {
    const body = (req.body || {}) as { status?: unknown; errorMessage?: unknown };
    const statusRaw = typeof body.status === 'string' ? body.status.trim().toUpperCase() : '';
    if (!TEACHING_DOC_STATUSES.includes(statusRaw as TeachingDocStatus)) {
      res.status(400).json({ error: 'Estado de documento inválido.' });
      return;
    }
    const docId = String(req.params.id || '');
    const updated = updateLearningDocumentState(docId, {
      status: statusRaw as TeachingDocStatus,
      errorMessage: typeof body.errorMessage === 'string' ? body.errorMessage.trim() || null : null,
    });
    if (!updated) {
      res.status(404).json({ error: 'Documento não encontrado.' });
      return;
    }
    recordAdminAuditLog({
      actorUserId: req.appUser!.id,
      actorEmail: req.appUser!.email,
      action: 'TEACHING_DOC_STATUS_CHANGED',
      targetType: 'learning_document',
      targetId: updated.id,
      details: { status: updated.status },
    });
    res.json({ document: updated });
  });

  app.delete('/api/teaching-center/documents/:id', requireAppAdmin, (req: AppAuthRequest, res) => {
    const docId = String(req.params.id || '');
    const ok = deleteLearningDocument(docId);
    if (!ok) {
      res.status(404).json({ error: 'Documento não encontrado.' });
      return;
    }
    recordAdminAuditLog({
      actorUserId: req.appUser!.id,
      actorEmail: req.appUser!.email,
      action: 'TEACHING_DOC_DELETED',
      targetType: 'learning_document',
      targetId: docId,
    });
    res.json({ ok: true });
  });

  // === 4. ADMIN PANEL ROUTES ===

  app.get('/api/admin/overview', requireAppAdmin, (_req, res) => {
    res.json({
      database: getPlatformDbOverview(),
      ai: getDeepSeekStatus(),
      strategies: PRIMARY_STRATEGY_IDS.map((id) => ({
        id,
        label: PRIMARY_STRATEGY_LABELS[id],
        auxiliaryModules: PRIMARY_STRATEGY_AUXILIARY_MAP[id] ?? [],
      })),
    });
  });

  app.get('/api/admin/users', requireAppAdmin, (_req, res) => {
    res.json({ users: listAllAppUsers() });
  });

  app.patch('/api/admin/users/:id/status', requireAppAdmin, (req: AppAuthRequest, res) => {
    try {
      const body = (req.body || {}) as { status?: unknown };
      const raw = typeof body.status === 'string' ? body.status.trim().toUpperCase() : '';
      if (raw !== 'ACTIVE' && raw !== 'SUSPENDED') {
        res.status(400).json({ error: 'Estado inválido. Utilize ACTIVE ou SUSPENDED.' });
        return;
      }
      const status: AppUserStatus = raw;
      const updated = updateAppUserStatus(String(req.params.id || ''), status);
      if (!updated) {
        res.status(404).json({ error: 'Utilizador não encontrado.' });
        return;
      }
      recordAdminAuditLog({
        actorUserId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'USER_STATUS_CHANGED',
        targetType: 'app_user',
        targetId: updated.id,
        details: { status: updated.status },
      });
      res.json({ user: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao atualizar estado.' });
    }
  });

  app.patch('/api/admin/users/:id/plan', requireAppAdmin, (req: AppAuthRequest, res) => {
    const body = (req.body || {}) as { plan?: unknown };
    const raw = typeof body.plan === 'string' ? body.plan.trim().toUpperCase() : '';
    if (raw !== 'FREE' && raw !== 'PRO' && raw !== 'VIP') {
      res.status(400).json({ error: 'Plano inválido. Utilize FREE, PRO ou VIP.' });
      return;
    }
    const plan: AppUserPlan = raw;
    const updated = updateAppUserPlan(String(req.params.id || ''), plan);
    if (!updated) {
      res.status(404).json({ error: 'Utilizador não encontrado.' });
      return;
    }
    recordAdminAuditLog({
      actorUserId: req.appUser!.id,
      actorEmail: req.appUser!.email,
      action: 'USER_PLAN_CHANGED',
      targetType: 'app_user',
      targetId: updated.id,
      details: { plan: updated.plan },
    });
    res.json({ user: updated });
  });

  app.get('/api/admin/audit-logs', requireAppAdmin, (req, res) => {
    const limit = Number(req.query.limit) || 100;
    res.json({ logs: listAdminAuditLogs(limit) });
  });

  app.get('/api/admin/strategies', requireAppAdmin, (_req, res) => {
    res.json({
      strategies: PRIMARY_STRATEGY_IDS.map((id) => ({
        id,
        label: PRIMARY_STRATEGY_LABELS[id],
        independent: true,
        crossStrategyVoting: false,
        auxiliaryModules: PRIMARY_STRATEGY_AUXILIARY_MAP[id] ?? [],
      })),
    });
  });
}
