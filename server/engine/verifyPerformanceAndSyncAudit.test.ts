import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ExecutionManager } from './ExecutionManager.ts';
import { UserBotRuntime } from './BotManager.ts';
import type { BrokerClient } from '../broker/BrokerClient.ts';

function createMinimalMockClient(): BrokerClient {
  const nowSec = Math.floor(Date.now() / 1000);
  const client: Record<string, unknown> = {
    brokerId: 'IQ_OPTION',
    brokerLabel: 'IQ Option (Audit)',
    on: () => client,
    off: () => client,
    removeListener: () => client,
    removeAllListeners: () => client,
    emit: () => true,
    getConnectionStatus: () => 'CONNECTED',
    getAccountMode: () => 'PRACTICE',
    getUserInfo: () => ({ email: 'audit@guany.test', name: 'Audit' }),
    getBalancesList: () => [{ id: 1, mode: 'PRACTICE', amount: 1000, currency: 'USD', type: 4 }],
    getActiveBalance: () => ({ id: 1, mode: 'PRACTICE', amount: 1000, currency: 'USD', type: 4 }),
    getCachedAssets: () => [
      {
        asset: 'EURUSD-OTC',
        activeId: 76,
        isOpen: true,
        turboOpen: true,
        binaryOpen: true,
        digitalOpen: false,
        cfdSupported: false,
        payoutPercent: 85,
        category: 'OTC',
        otc: true,
        availabilityStatus: 'AVAILABLE',
      },
    ],
    getServerTimestampSec: () => nowSec,
    getServerTimestampMs: () => nowSec * 1000,
    refreshBalances: async () => [{ id: 1, mode: 'PRACTICE', amount: 1000, currency: 'USD', type: 4 }],
    refreshAssets: async () => [],
    queryOpenOptionPositions: async () => [],
    queryClosedOptionPositions: async () => [],
    queryOpenForexPositions: async () => [],
    getBrokerCapabilities: () => ({
      supportsOpenPositions: true,
      supportsClosedHistory: true,
      supportsRealtimeEvents: true,
    }),
    disconnect: () => {},
  };
  return client as unknown as BrokerClient;
}

async function runTests() {
  let passed = 0;
  const check = async (name: string, fn: () => void | Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`PASS ${passed}: ${name}`);
  };

  // 1. ExecutionManager rapid duplicate start clicks remain idempotent & safe
  await check('ExecutionManager deduplicates rapid concurrent start clicks', async () => {
    let stateChanges = 0;
    const seenStates: string[] = [];
    const em = new ExecutionManager({
      initialMarket: 'BINARY',
      onStateChanged: () => {
        stateChanges += 1;
        seenStates.push(em.getOperationalState());
      },
    });
    const hooks = {
      onBeforeStart: async () => {
        await new Promise((r) => setTimeout(r, 40));
        return { ok: true as const };
      },
      onArmEngine: async () => ({ ok: true as const }),
      onTriggerFirstCycle: () => {},
    };
    const [r1, r2, r3] = await Promise.all([
      em.requestStart(hooks, 'BINARY'),
      em.requestStart(hooks, 'BINARY'),
      em.requestStart(hooks, 'BINARY'),
    ]);
    assert.equal(em.getOperationalState(), 'RUNNING');
    assert.equal(r1.outcome, 'STARTED');
    assert.ok(r2.idempotent || r2.outcome === 'STARTED');
    assert.ok(r3.idempotent || r3.outcome === 'STARTED');
    assert.ok(seenStates.includes('STARTING'), 'Expected STARTING state transition');
    assert.ok(seenStates.includes('RUNNING'), 'Expected RUNNING state transition');
    assert.ok(stateChanges >= 2);
  });

  // 2. ExecutionManager emergencyStop overrides running state immediately
  await check('ExecutionManager pause, stop, and emergencyStop transitions', async () => {
    const em = new ExecutionManager({ initialMarket: 'BINARY', onStateChanged: () => {} });
    await em.requestStart(
      {
        onBeforeStart: async () => ({ ok: true as const }),
        onArmEngine: async () => ({ ok: true as const }),
        onTriggerFirstCycle: () => {},
      },
      'BINARY',
    );
    assert.equal(em.getOperationalState(), 'RUNNING');
    const pNotice = em.pause({ onDisarmEngine: () => {} });
    assert.equal(pNotice.outcome, 'PAUSED');
    assert.equal(em.getOperationalState(), 'PAUSED');
    const eNotice = em.emergencyStop({ onDisarmEngine: () => {} }, 0, 'nenhuma ordem');
    assert.equal(eNotice.outcome, 'EMERGENCY_STOP');
    assert.equal(em.getOperationalState(), 'STOPPED');
    assert.equal(em.isEmergencyActive(), true);
  });

  // 3. BotManager getLightState() payload is dramatically smaller than full getSnapshot()
  await check('BotManager getLightState() returns compact delta payload and caches slow reads', () => {
    const runtime = new UserBotRuntime({
      rawToken: `perf-audit-${Date.now()}`,
      userKey: `perf_audit_user_${Date.now()}`,
      userEmail: 'audit@guany.test',
      userName: 'Audit User',
      realAccountConfirmed: false,
      demoValidated: false,
      client: createMinimalMockClient(),
    });
    try {
      const full1 = runtime.getSnapshot();
      const full2 = runtime.getSnapshot();
      const light = runtime.getLightState();

      // Cached read-only arrays should share exact reference within TTL window
      assert.equal(full1.catalogEntries, full2.catalogEntries, 'Slow snapshot cache should reuse catalogEntries');
      assert.equal(full1.events, full2.events, 'Slow snapshot cache should reuse events');

      // Invalidation clears cache cleanly
      runtime.invalidateSnapshotCache();
      const full3 = runtime.getSnapshot();
      assert.notEqual(full1.events, full3.events, 'invalidateSnapshotCache should rebuild slow snapshot sections');

      const lightBytes = Buffer.byteLength(JSON.stringify(light), 'utf8');
      const fullBytes = Buffer.byteLength(JSON.stringify(full1), 'utf8');
      console.log(`   Measured empty-user snapshot: full=${fullBytes}B vs light=${lightBytes}B`);
      assert.ok(light.stateVersion !== undefined && light.executionStateSnapshot !== undefined);
      assert.ok(light.candleRemainingSec !== undefined);
      assert.ok(!('catalogEntries' in light), 'Light patch must omit heavy catalogEntries');
      assert.ok(!('tradingKnowledge' in light), 'Light patch must omit heavy tradingKnowledge');
      assert.ok(lightBytes <= fullBytes, `Expected light (${lightBytes}B) <= full (${fullBytes}B)`);
    } finally {
      runtime.destroy();
    }
  });

  // 4. BotManager THROTTLED emitStateUpdate coalesces rapid bursts into a single stateDelta emit
  await check('BotManager coalesces rapid THROTTLED emitStateUpdate bursts', async () => {
    const runtime = new UserBotRuntime({
      rawToken: `perf-coalesce-${Date.now()}`,
      userKey: `perf_coalesce_user_${Date.now()}`,
      userEmail: 'audit@guany.test',
      userName: 'Audit User',
      realAccountConfirmed: false,
      demoValidated: false,
      client: createMinimalMockClient(),
    });
    try {
      let deltaCount = 0;
      let fullCount = 0;
      runtime.on('stateDelta', () => {
        deltaCount += 1;
      });
      runtime.on('stateUpdate', () => {
        fullCount += 1;
      });
      const emitFn = (runtime as unknown as { emitStateUpdate: (p?: 'IMMEDIATE' | 'THROTTLED') => void })
        .emitStateUpdate.bind(runtime);
      for (let i = 0; i < 12; i += 1) {
        emitFn('THROTTLED');
      }
      await new Promise((r) => setTimeout(r, 480));
      assert.equal(fullCount, 0, 'THROTTLED ticks should emit stateDelta when stateDelta listener is attached');
      assert.ok(deltaCount >= 1 && deltaCount <= 2, `Expected 1-2 coalesced deltas, got ${deltaCount}`);

      emitFn('IMMEDIATE');
      assert.equal(fullCount, 1, 'IMMEDIATE transition must emit full stateUpdate synchronously');
    } finally {
      runtime.destroy();
    }
  });

  // 5. public/guany-app.js syntax validation via node --check
  await check('public/guany-app.js passes strict syntax check', () => {
    execFileSync('node', ['--check', 'public/guany-app.js'], { stdio: 'pipe' });
  });

  // 6. Static contract audit verifying required perf/sync/a11y safeguards are in place
  await check('Runtime UI, API client, server, and CSS contain required hardening safeguards', () => {
    const appJs = fs.readFileSync(path.resolve('public/guany-app.js'), 'utf8');
    const clientTs = fs.readFileSync(path.resolve('src/api/client.ts'), 'utf8');
    const serverTs = fs.readFileSync(path.resolve('server.ts'), 'utf8');
    const indexHtml = fs.readFileSync(path.resolve('index.html'), 'utf8');

    // public/guany-app.js safeguards
    assert.ok(appJs.includes('AbortController'), 'guany-app.js must use AbortController');
    assert.ok(appJs.includes('withActionLock'), 'guany-app.js must lock buttons per-action');
    assert.ok(appJs.includes('pollInFlight'), 'guany-app.js must prevent overlapping fallback polls');
    assert.ok(appJs.includes('lastStateVersion'), 'guany-app.js must filter out-of-order stateVersion');
    assert.ok(appJs.includes('requestAnimationFrame'), 'guany-app.js must coalesce renders via rAF');
    assert.ok(appJs.includes('historyTradeRowMap'), 'guany-app.js must reuse keyed history rows');
    assert.ok(appJs.includes('activeTradeRowMap'), 'guany-app.js must reuse keyed active trade rows');
    assert.ok(appJs.includes('lastAssetsSig'), 'guany-app.js must cache asset selector signature');
    assert.ok(appJs.includes('visibilitychange'), 'guany-app.js must pause polling when tab hidden');
    assert.ok(appJs.includes('beforeunload'), 'guany-app.js must cleanup timers/WS on unload');

    // src/api/client.ts safeguards
    assert.ok(clientTs.includes('AbortController'), 'client.ts must use AbortController');
    assert.ok(clientTs.includes('inFlightRequests'), 'client.ts must deduplicate in-flight requests');
    assert.ok(clientTs.includes('statePatch'), 'client.ts must handle incremental statePatch messages');
    assert.ok(clientTs.includes('lastStateVersion'), 'client.ts must guard monotonic stateVersion');

    // server.ts safeguards
    assert.ok(serverTs.includes("app.get('/guanytraderbot.html'"), 'server.ts must redirect legacy HTML');
    assert.ok(serverTs.includes("sendPayload('statePatch'"), 'server.ts must emit statePatch deltas');
    assert.ok(serverTs.includes('refreshBalance'), 'server.ts /api/state must gate remote balance refreshes');

    // index.html CSS safeguards
    assert.ok(indexHtml.includes('prefers-reduced-motion: reduce'), 'index.html must respect reduced motion');
    assert.ok(indexHtml.includes('@media (max-width: 768px)'), 'index.html must reduce heavy GPU effects on mobile');
    assert.ok(indexHtml.includes('content-visibility: auto'), 'index.html must optimize scrolling lists');
    assert.ok(indexHtml.includes('.is-busy'), 'index.html must define .is-busy button state');

    // Removed unwanted user-facing sections must remain removed
    assert.ok(!indexHtml.includes('id="signalsPanelCard"'), 'signalsPanelCard must remain removed');
    assert.ok(!indexHtml.includes('id="liveAnalysisStrip"'), 'liveAnalysisStrip must remain removed');
  });

  console.log(`\nALL ${passed}/6 PERFORMANCE & SYNC AUDIT TESTS PASSED.`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
