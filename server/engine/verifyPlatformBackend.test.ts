import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { db } from '../db/database.ts';
import {
  PRIMARY_ADMIN_EMAIL,
  consumePasswordResetToken,
  createAppSession,
  createAppUser,
  createLearningDocument,
  createPasswordResetToken,
  deleteLearningDocument,
  getAppUserByEmail,
  getLearningDocumentById,
  listAdminAuditLogs,
  recordAdminAuditLog,
  resolveAppSessionUser,
  resolveServerRole,
  revokeAppSession,
  updateAppUserPlan,
  updateAppUserStatus,
  updateLearningDocumentState,
  verifyPassword,
} from '../db/platformDb.ts';
import { callDeepSeekChat, getDeepSeekStatus } from '../ai/DeepSeekService.ts';

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    console.log(`PASS: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`FAIL: ${name}`, err);
    failed += 1;
  }
}

async function main(): Promise<void> {
  const unique = crypto.randomBytes(6).toString('hex');
  const normalEmail = `test-user-${unique}@example.test`;
  const testPassword = `TestPass_${crypto.randomBytes(6).toString('hex')}!`;
  const newPassword = `NewPass_${crypto.randomBytes(6).toString('hex')}!`;
  const preExistingAdmin = getAppUserByEmail(PRIMARY_ADMIN_EMAIL);
  const createdUserIds: string[] = [];
  const createdDocIds: string[] = [];
  const createdAuditActor = `test-actor-${unique}`;
  const origDeepSeekKey = process.env.DEEPSEEK_API_KEY;
  const origDepseekAlias = process.env.Depseek;

  try {
    await runTest('1. Server-exclusive ADMIN role resolution', () => {
      assert.equal(resolveServerRole(PRIMARY_ADMIN_EMAIL), 'ADMIN');
      assert.equal(resolveServerRole(`  ${PRIMARY_ADMIN_EMAIL.toUpperCase()}  `), 'ADMIN');
      assert.equal(resolveServerRole('qualquer@exemplo.com'), 'USER');
      assert.equal(resolveServerRole('admin@guany.com'), 'USER');
    });

    await runTest('2. User registration, scrypt password hashing, and role enforcement', async () => {
      const user = await createAppUser({
        email: normalEmail,
        name: 'Utilizador Teste',
        password: testPassword,
      });
      createdUserIds.push(user.id);
      assert.equal(user.role, 'USER');
      assert.equal(user.status, 'ACTIVE');
      assert.equal(user.plan, 'FREE');

      const stored = getAppUserByEmail(normalEmail);
      assert.ok(stored);
      assert.notEqual(stored.passwordHash, testPassword);
      assert.equal(await verifyPassword(testPassword, stored.passwordHash), true);
      assert.equal(await verifyPassword('errada-1234', stored.passwordHash), false);
    });

    await runTest('3. Primary admin account gets ADMIN strictly on server and cannot be suspended', async () => {
      let adminUser = preExistingAdmin
        ? {
            id: preExistingAdmin.id,
            email: preExistingAdmin.email,
            role: preExistingAdmin.role,
          }
        : await createAppUser({
            email: PRIMARY_ADMIN_EMAIL,
            name: 'Admin Principal Teste',
            password: testPassword,
          });
      if (!preExistingAdmin) {
        createdUserIds.push(adminUser.id);
      }
      assert.equal(adminUser.role, 'ADMIN');

      assert.throws(() => {
        updateAppUserStatus(adminUser.id, 'SUSPENDED');
      }, /administrador principal não pode ser suspenso/i);
    });

    await runTest('4. Session lifecycle, suspension blocks session, plan update works', () => {
      const user = getAppUserByEmail(normalEmail)!;
      const { rawToken } = createAppSession(user.id);
      const resolved = resolveAppSessionUser(rawToken);
      assert.ok(resolved);
      assert.equal(resolved.id, user.id);

      const upgraded = updateAppUserPlan(user.id, 'PRO');
      assert.equal(upgraded?.plan, 'PRO');

      const suspended = updateAppUserStatus(user.id, 'SUSPENDED');
      assert.equal(suspended?.status, 'SUSPENDED');
      assert.equal(resolveAppSessionUser(rawToken), null);

      const reactivated = updateAppUserStatus(user.id, 'ACTIVE');
      assert.equal(reactivated?.status, 'ACTIVE');

      const session2 = createAppSession(user.id);
      assert.ok(resolveAppSessionUser(session2.rawToken));
      revokeAppSession(session2.rawToken);
      assert.equal(resolveAppSessionUser(session2.rawToken), null);
    });

    await runTest('5. Password reset invalidates old sessions and rejects token reuse', async () => {
      const user = getAppUserByEmail(normalEmail)!;
      const oldSession = createAppSession(user.id);
      assert.ok(resolveAppSessionUser(oldSession.rawToken));

      const reset = createPasswordResetToken(user.id);
      const ok = await consumePasswordResetToken(reset.rawToken, newPassword);
      assert.equal(ok, true);
      assert.equal(resolveAppSessionUser(oldSession.rawToken), null);

      const reused = await consumePasswordResetToken(reset.rawToken, testPassword);
      assert.equal(reused, false);

      const updated = getAppUserByEmail(normalEmail)!;
      assert.equal(await verifyPassword(newPassword, updated.passwordHash), true);
      assert.equal(await verifyPassword(testPassword, updated.passwordHash), false);
    });

    await runTest('6. Teaching Center document starts AGUARDANDO_ESTUDO and supports full lifecycle', () => {
      const user = getAppUserByEmail(normalEmail)!;
      const doc = createLearningDocument({
        uploadedByUserId: user.id,
        title: 'Apostila Teste S/R',
        fileName: 'teste-sr.txt',
        docType: 'ANOTACAO',
        strategyId: 'SUPORTE_RESISTENCIA',
        rawContent: 'Anotação de teste com regras de terceiro toque em lateralização.',
      });
      createdDocIds.push(doc.id);
      assert.equal(doc.status, 'AGUARDANDO_ESTUDO');
      assert.equal(doc.extractedKnowledge, null);

      const analyzing = updateLearningDocumentState(doc.id, { status: 'EM_ANALISE' });
      assert.equal(analyzing?.status, 'EM_ANALISE');

      const errDoc = updateLearningDocumentState(doc.id, {
        status: 'ERRO_LEITURA',
        errorMessage: 'Sem chave DeepSeek configurada.',
      });
      assert.equal(errDoc?.status, 'ERRO_LEITURA');
      assert.ok(errDoc?.errorMessage);

      const deleted = deleteLearningDocument(doc.id);
      assert.equal(deleted, true);
      assert.equal(getLearningDocumentById(doc.id), null);
    });

    await runTest('7. DeepSeek reports UNAVAILABLE honestly when DEEPSEEK_API_KEY and Depseek are unset', async () => {
      delete process.env.DEEPSEEK_API_KEY;
      delete process.env.Depseek;
      const status = getDeepSeekStatus();
      assert.equal(status.provider, 'DEEPSEEK');
      assert.equal(status.configured, false);
      assert.equal(status.connected, false);
      assert.equal(status.available, false);
      assert.equal(status.connectionState, 'NOT_CONFIGURED');
      assert.equal(status.supportsImageBinaryInput, false);

      const res = await callDeepSeekChat({
        endpoint: '/test/analyze',
        userPrompt: 'Analisa este cenário.',
      });
      assert.equal(res.ok, false);
      assert.equal(res.status, 'UNAVAILABLE');
      assert.equal(res.content, undefined);
    });

    await runTest('8. Admin audit log records and retrieves structured entries', () => {
      recordAdminAuditLog({
        actorUserId: createdAuditActor,
        actorEmail: PRIMARY_ADMIN_EMAIL,
        action: 'TEST_VERIFY_ACTION',
        targetType: 'unit_test',
        targetId: unique,
        details: { ok: true },
      });
      const logs = listAdminAuditLogs(20);
      const found = logs.find((l) => l.actorUserId === createdAuditActor && l.targetId === unique);
      assert.ok(found);
      assert.equal(found.action, 'TEST_VERIFY_ACTION');
    });
  } finally {
    if (origDeepSeekKey === undefined) {
      delete process.env.DEEPSEEK_API_KEY;
    } else {
      process.env.DEEPSEEK_API_KEY = origDeepSeekKey;
    }
    if (origDepseekAlias === undefined) {
      delete process.env.Depseek;
    } else {
      process.env.Depseek = origDepseekAlias;
    }

    for (const id of createdDocIds) {
      db.prepare(`DELETE FROM learning_documents WHERE id = ?`).run(id);
    }
    for (const id of createdUserIds) {
      db.prepare(`DELETE FROM app_sessions WHERE user_id = ?`).run(id);
      db.prepare(`DELETE FROM app_password_resets WHERE user_id = ?`).run(id);
      db.prepare(`DELETE FROM app_users WHERE id = ?`).run(id);
    }
    db.prepare(`DELETE FROM admin_audit_logs WHERE actor_user_id = ?`).run(createdAuditActor);
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
