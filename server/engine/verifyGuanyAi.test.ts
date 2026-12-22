import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Candle, ConcreteStrategyId } from '../../shared/types.ts';
import {
  GuanyAiEngine,
  classifySampleStatus,
  computeFeatureSimilarity,
  computeWilsonConfidence,
  extractCandleFeatures,
} from './GuanyAiEngine.ts';
import { clearUserEngineDataForTest } from '../db/database.ts';
import { CentralMultiStrategyManager } from './CentralMultiStrategyManager.ts';
import {
  getAiCounts,
  getAiLiveTradeTracking,
  getAiStrategyMemory,
  listAiImaginedScenarios,
  listAiKnowledgeVersions,
  listAiModelVersions,
  listAiObservations,
  listAiScenarios,
  upsertAiObservation,
  upsertAiScenario,
} from '../db/aiDatabase.ts';

const TEST_USER = `test_guany_ai_${Date.now()}`;

function makeCandleSeries(count: number, startSec = 1700000000): Candle[] {
  const out: Candle[] = [];
  let price = 1.1;
  for (let i = 0; i < count; i += 1) {
    const drift = i % 3 === 0 ? 0.0006 : i % 3 === 1 ? -0.0003 : 0.0004;
    const open = Number(price.toFixed(5));
    const close = Number((price + drift).toFixed(5));
    const high = Number((Math.max(open, close) + 0.00025).toFixed(5));
    const low = Number((Math.min(open, close) - 0.0002).toFixed(5));
    out.push({
      from: startSec + i * 60,
      to: startSec + (i + 1) * 60,
      open,
      close,
      min: low,
      max: high,
      volume: 100 + (i % 7) * 15,
    });
    price = close;
  }
  return out;
}

function run() {
  clearUserEngineDataForTest(TEST_USER);
  const engine = new GuanyAiEngine();
  let passed = 0;

  try {
    // 1. Feature extraction strictly finite & backward-looking
    const series = makeCandleSeries(80);
    const feat = extractCandleFeatures(series.slice(0, 40), null);
    assert.ok(feat, 'Expected extracted candle features');
    for (const [k, v] of Object.entries(feat.featureVector)) {
      assert.ok(Number.isFinite(v), `Feature ${k} must be finite`);
    }
    const wilsonSmall = computeWilsonConfidence(2, 2);
    assert.ok(wilsonSmall < 75, `Wilson confidence for 2/2 (${wilsonSmall}) must penalize small sample`);
    assert.equal(classifySampleStatus(3), 'INSUFICIENTE');
    assert.equal(classifySampleStatus(12), 'MODERADA');
    assert.equal(classifySampleStatus(15), 'CONFIAVEL');
    console.log('PASS [1] Feature extraction, Wilson confidence & sample adequacy');
    passed += 1;

    // 2. Continuous observation persists untraded scenarios without duplicates
    const obsA = engine.observeAndLearn({
      userKey: TEST_USER,
      asset: 'EURUSD',
      marketCategory: 'MERCADO_ABERTO',
      timeframeSeconds: 60,
      durationMinutes: 1,
      candles: series.slice(0, 35),
      decision: 'HOLD',
    });
    const obsADup = engine.observeAndLearn({
      userKey: TEST_USER,
      asset: 'EURUSD',
      marketCategory: 'MERCADO_ABERTO',
      timeframeSeconds: 60,
      durationMinutes: 1,
      candles: series.slice(0, 35),
      decision: 'HOLD',
    });
    assert.ok(obsA && obsADup);
    assert.equal(obsA.observation.id, obsADup.observation.id);
    assert.equal(listAiObservations(TEST_USER, 50).length, 1, 'Duplicate candle must not create duplicate observation');
    console.log('PASS [2] Untraded continuous observation & zero duplicates');
    passed += 1;

    // 3. Similarity clustering matches non-identical similar candles and tracks differences
    const feat2 = extractCandleFeatures(series.slice(0, 40), null)!;
    const tweaked = {
      ...feat.featureVector,
      bodyRatio: Math.max(0, feat.featureVector.bodyRatio - 0.12),
      upperWickRatio: Math.min(1, feat.featureVector.upperWickRatio + 0.30),
    };
    const simResult = computeFeatureSimilarity(feat2.featureVector, tweaked);
    assert.ok(simResult.similarity >= 0.8 && simResult.similarity < 1, `Expected partial high similarity, got ${simResult.similarity}`);
    assert.ok(simResult.differences.length > 0, 'Expected recorded differences between similar candles');
    console.log('PASS [3] Feature similarity clustering & difference tracking');
    passed += 1;

    // 4. Multi-strategy combination tracking & correlation family detection
    const corrStrategies: ConcreteStrategyId[] = ['VELA_DE_COMANDO', 'VELAS_DE_FORCA'];
    const comboObs = engine.observeAndLearn({
      userKey: TEST_USER,
      asset: 'GBPUSD',
      marketCategory: 'MERCADO_ABERTO',
      timeframeSeconds: 60,
      durationMinutes: 1,
      candles: series.slice(0, 42),
      participatingStrategies: corrStrategies,
      potentialDirection: 'CALL',
      decision: 'AUTHORIZED',
    });
    assert.ok(comboObs?.combination, 'Expected natural multi-strategy combination to be recorded');
    assert.equal(comboObs.combination.correlationWarning, true, 'Same-family strategies must raise correlation warning');
    assert.ok(comboObs.combination.correlationNote?.includes('CANDLE_STRENGTH'));
    console.log('PASS [4] Strategy combination tracking & correlation detection');
    passed += 1;

    // 5. Evaluation check: score <= 85 no longer blocked, EXPERIMENTAL blocked in REAL mode, small-sample note
    const evalSub85Score = engine.evaluateCandidate({
      userKey: TEST_USER,
      accountMode: 'PRACTICE',
      asset: 'GBPUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'CALL',
      technicalScore: 76,
      participatingStrategies: ['MHI'],
      dataFresh: true,
      scenario: comboObs.scenario,
      combination: comboObs.combination,
      observationId: comboObs.observation.id,
      similarityScore: comboObs.observation.similarityScore,
    });
    assert.equal(evalSub85Score.allowed, true, 'Score <= 85 must not block valid strategies anymore');
    assert.equal(evalSub85Score.decision, 'AUTHORIZED');

    const evalExpReal = engine.evaluateCandidate({
      userKey: TEST_USER,
      accountMode: 'REAL',
      asset: 'GBPUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'CALL',
      technicalScore: 91,
      participatingStrategies: corrStrategies,
      dataFresh: true,
      scenario: comboObs.scenario,
      combination: comboObs.combination,
      observationId: comboObs.observation.id,
      similarityScore: comboObs.observation.similarityScore,
    });
    assert.equal(evalExpReal.allowed, false, 'EXPERIMENTAL AI pattern must be blocked in REAL mode');
    assert.equal(evalExpReal.decision, 'REJECTED');

    const evalDemo = engine.evaluateCandidate({
      userKey: TEST_USER,
      accountMode: 'PRACTICE',
      asset: 'GBPUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'CALL',
      technicalScore: 92,
      participatingStrategies: corrStrategies,
      dataFresh: true,
      scenario: comboObs.scenario,
      combination: comboObs.combination,
      observationId: comboObs.observation.id,
      similarityScore: comboObs.observation.similarityScore,
    });
    assert.equal(evalDemo.allowed, true, 'Experimental pattern allowed in DEMO mode');
    assert.equal(evalDemo.sampleStatus, 'INSUFICIENTE');
    assert.equal(evalDemo.historicalWinRate, null, 'No fake win rate before real settled trades');
    console.log('PASS [5] Evaluation check (no >85 gate, REAL block on EXPERIMENTAL, sample status)');
    passed += 1;

    // 6. Idempotent post-settlement learning for WIN, LOSS, EQUAL
    engine.bindTradeToEvaluation({
      userKey: TEST_USER,
      tradeId: 'trade_win_1',
      asset: 'GBPUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'CALL',
      marketContext: comboObs.observation.marketContext,
      participatingStrategies: corrStrategies,
      evaluation: evalDemo,
      candleTime: comboObs.observation.candleTime,
    });
    const firstLearn = engine.learnFromSettledTrade({
      userKey: TEST_USER,
      tradeId: 'trade_win_1',
      outcome: 'WIN',
      profit: 8.5,
    });
    const dupLearn = engine.learnFromSettledTrade({
      userKey: TEST_USER,
      tradeId: 'trade_win_1',
      outcome: 'WIN',
      profit: 8.5,
    });
    assert.equal(firstLearn, true);
    assert.equal(dupLearn, false, 'Duplicate settlement for same tradeId must be ignored');

    // Feed 10 LOSS trades to confirm unfavorable pattern gets blocked automatically
    for (let i = 0; i < 10; i += 1) {
      const tid = `trade_loss_${i}`;
      const ev = engine.evaluateCandidate({
        userKey: TEST_USER,
        accountMode: 'PRACTICE',
        asset: 'GBPUSD',
        timeframeSeconds: 60,
        durationMinutes: 1,
        direction: 'CALL',
        technicalScore: 90,
        participatingStrategies: corrStrategies,
        dataFresh: true,
        scenario: comboObs.scenario,
        combination: comboObs.combination,
        observationId: comboObs.observation.id,
        similarityScore: 0.95,
      });
      engine.bindTradeToEvaluation({
        userKey: TEST_USER,
        tradeId: tid,
        asset: 'GBPUSD',
        timeframeSeconds: 60,
        durationMinutes: 1,
        direction: 'CALL',
        marketContext: comboObs.observation.marketContext,
        participatingStrategies: corrStrategies,
        evaluation: ev,
        candleTime: series[40 + i].from,
      });
      engine.learnFromSettledTrade({
        userKey: TEST_USER,
        tradeId: tid,
        outcome: 'LOSS',
        profit: -10,
      });
    }
    // Add 1 EQUAL draw
    engine.bindTradeToEvaluation({
      userKey: TEST_USER,
      tradeId: 'trade_eq_1',
      asset: 'GBPUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'CALL',
      marketContext: comboObs.observation.marketContext,
      participatingStrategies: corrStrategies,
      evaluation: evalDemo,
      candleTime: series[55].from,
    });
    engine.learnFromSettledTrade({
      userKey: TEST_USER,
      tradeId: 'trade_eq_1',
      outcome: 'EQUAL',
      profit: 0,
    });

    const reloadedScenario = listAiScenarios(TEST_USER, { asset: 'GBPUSD' }).find((s) => s.id === comboObs.scenario.id)!;
    assert.equal(reloadedScenario.wins, 1);
    assert.equal(reloadedScenario.losses, 10);
    assert.equal(reloadedScenario.draws, 1);

    const blockedAfterLosses = engine.evaluateCandidate({
      userKey: TEST_USER,
      accountMode: 'PRACTICE',
      asset: 'GBPUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'CALL',
      technicalScore: 95,
      participatingStrategies: corrStrategies,
      dataFresh: true,
      scenario: reloadedScenario,
      combination: comboObs.combination,
      observationId: comboObs.observation.id,
      similarityScore: 0.94,
    });
    assert.equal(blockedAfterLosses.allowed, false, 'Known unfavorable pattern (n>=10, <42% WR) must be blocked');
    assert.equal(blockedAfterLosses.decision, 'REJECTED');
    console.log('PASS [6] Idempotent WIN/LOSS/EQUAL learning & automatic unfavorable pattern blocking');
    passed += 1;

    // 7. Walk-forward historical training (75/25 split, zero double counting)
    const trainUser = `${TEST_USER}_hist`;
    clearUserEngineDataForTest(trainUser);
    try {
      const histCandles = makeCandleSeries(120, 1700100000);
      const histRes = engine.trainFromHistoricalCandles({
        userKey: trainUser,
        asset: 'EURJPY',
        marketCategory: 'MERCADO_ABERTO',
        timeframeSeconds: 60,
        durationMinutes: 1,
        candles: histCandles,
      });
      assert.ok(histRes.processedObservations > 0);
      assert.ok(histRes.trainSamples > 0 && histRes.valSamples > 0);
      const histScenarios = listAiScenarios(trainUser, { asset: 'EURJPY' });
      const sumObsW = histScenarios.reduce((a, s) => a + s.observedWins, 0);
      const sumObsL = histScenarios.reduce((a, s) => a + s.observedLosses, 0);
      assert.equal(
        sumObsW + sumObsL,
        histRes.trainSamples + histRes.valSamples,
        `Exact observed outcome count expected (got ${sumObsW + sumObsL} vs ${histRes.trainSamples + histRes.valSamples})`,
      );
      assert.equal(histRes.modelVersion.source, 'HISTORICAL_TRAINING');
      console.log('PASS [7] Walk-forward historical training (75/25 split, exact zero double-count)');
      passed += 1;
    } finally {
      clearUserEngineDataForTest(trainUser);
    }

    // 8. Fresh engine instance reads persisted SQLite state
    const freshEngine = new GuanyAiEngine();
    const dash = freshEngine.buildAiDashboardSnapshot(TEST_USER);
    const counts = getAiCounts(TEST_USER);
    assert.equal(dash.learning.totalObservations, counts.totalObservations);
    assert.equal(dash.performance.executedWins, 1);
    assert.equal(dash.performance.executedLosses, 10);
    assert.equal(dash.performance.executedDraws, 1);
    assert.ok(dash.performance.cumulativeProfit < 0);
    console.log('PASS [8] SQLite persistence across fresh engine instances');
    passed += 1;

    // 9. Model rollback creates ROLLBACK version and preserves active model
    const rolled = freshEngine.rollbackToModelVersion(TEST_USER, 1);
    assert.equal(rolled.source, 'ROLLBACK');
    assert.equal(rolled.isActive, true);
    assert.equal(freshEngine.buildAiDashboardSnapshot(TEST_USER).learning.activeModelVersion, rolled.version);
    console.log('PASS [9] Model rollback versioning');
    passed += 1;

    // 10. Dashboard snapshot contains all 4 sections with consistent real data
    assert.ok(dash.learning.catalogedScenarios >= 2);
    assert.ok(dash.performance.byStrategy.length > 0);
    assert.ok(dash.discoveries.bestCombinations.length >= 1);
    assert.ok(dash.decisions.length >= 4);
    console.log('PASS [10] Full GUANY AI dashboard snapshot consistency');
    passed += 1;

    // 11. Scenario imagination & zero look-ahead resolution when next candle closes
    const imaginedObs = freshEngine.observeAndLearn({
      userKey: TEST_USER,
      asset: 'USDJPY',
      marketCategory: 'MERCADO_ABERTO',
      timeframeSeconds: 60,
      durationMinutes: 1,
      candles: series.slice(0, 45),
      participatingStrategies: ['SUPORTE_RESISTENCIA'],
      potentialDirection: 'CALL',
      decision: 'AUTHORIZED',
    });
    assert.ok(imaginedObs && imaginedObs.imaginedScenarios.length === 4);
    assert.ok(imaginedObs.imaginedScenarios.every((s) => s.isCertainty === false && s.status === 'IMAGINADO'));

    // Next candle closes -> previously imagined scenarios resolve without look-ahead
    freshEngine.observeAndLearn({
      userKey: TEST_USER,
      asset: 'USDJPY',
      marketCategory: 'MERCADO_ABERTO',
      timeframeSeconds: 60,
      durationMinutes: 1,
      candles: series.slice(0, 47),
      participatingStrategies: ['SUPORTE_RESISTENCIA'],
      potentialDirection: 'CALL',
      decision: 'HOLD',
      rejectionReason: 'Aguardando confirmação na zona',
    });
    const resolvedImg = listAiImaginedScenarios(TEST_USER, 20).filter((im) => im.asset === 'USDJPY' && im.candleTime === series[43].from);
    assert.ok(resolvedImg.length === 4);
    assert.ok(resolvedImg.some((im) => im.status !== 'IMAGINADO'), 'Imagined scenarios must resolve once subsequent candle closes');
    console.log('PASS [11] Scenario imagination & zero look-ahead hypothesis resolution');
    passed += 1;

    // 12. Pre / During / Post live trade tracking + MFE/MAE + lessons learned
    const evalForLive = freshEngine.evaluateCandidate({
      userKey: TEST_USER,
      accountMode: 'PRACTICE',
      asset: 'USDJPY',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'CALL',
      technicalScore: 91,
      participatingStrategies: ['SUPORTE_RESISTENCIA'],
      dataFresh: true,
      scenario: imaginedObs.scenario,
      observationId: imaginedObs.observation.id,
      similarityScore: 0.92,
    });
    freshEngine.bindTradeToEvaluation({
      userKey: TEST_USER,
      tradeId: 'trade_live_track_1',
      asset: 'USDJPY',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'CALL',
      marketContext: imaginedObs.observation.marketContext,
      participatingStrategies: ['SUPORTE_RESISTENCIA'],
      evaluation: evalForLive,
      entryPrice: 150.100,
      imaginedScenarioIds: imaginedObs.imaginedScenarios.map((i) => i.id),
      entryConditions: ['Rejeição inferior na região de suporte'],
      invalidationConditions: ['Fecho abaixo da região'],
    });
    freshEngine.trackOpenTradeProgress({
      userKey: TEST_USER,
      tradeId: 'trade_live_track_1',
      currentPrice: 150.145,
      entryPrice: 150.100,
      nowMs: Date.now() - 10_000,
    });
    freshEngine.trackOpenTradeProgress({
      userKey: TEST_USER,
      tradeId: 'trade_live_track_1',
      currentPrice: 150.080,
      entryPrice: 150.100,
      nowMs: Date.now(),
    });
    freshEngine.learnFromSettledTrade({
      userKey: TEST_USER,
      tradeId: 'trade_live_track_1',
      outcome: 'LOSS',
      profit: -10,
    });
    const tracked = getAiLiveTradeTracking('trade_live_track_1');
    assert.ok(tracked && tracked.closedAt !== null);
    assert.ok(tracked.maxFavorableExcursion >= 0.044);
    assert.ok(tracked.maxAdverseExcursion >= 0.019);
    assert.ok(tracked.checkpoints.length >= 2);
    assert.ok(tracked.whatFailed.length > 0 && tracked.lessonSummary);
    console.log('PASS [12] Live trade pre/during/post tracking (MFE/MAE/checkpoints/lessons)');
    passed += 1;

    // 13. Independent strategy persistent memory, versioning & 10-step consultKnowledgeBase
    const srMem = getAiStrategyMemory(TEST_USER, 'SUPORTE_RESISTENCIA');
    assert.ok(srMem && srMem.executedTrades >= 1 && srMem.losses >= 1);
    assert.ok(srMem.learnedLessons.length >= 1);
    assert.ok(listAiKnowledgeVersions(TEST_USER, 20).length >= 1);
    const consult = freshEngine.consultKnowledgeBase({
      userKey: TEST_USER,
      asset: 'USDJPY',
      marketCategory: 'MERCADO_ABERTO',
      timeframeSeconds: 60,
      durationMinutes: 1,
      candles: series.slice(0, 48),
      activeStrategy: 'SUPORTE_RESISTENCIA',
    });
    assert.ok(consult.priceReading.length > 0);
    assert.ok(consult.imaginedScenarios.length === 4);
    assert.ok(consult.confirmations.length > 0 && consult.invalidations.length > 0);
    console.log('PASS [13] Individual strategy persistent memory, versioning & knowledge consultation');
    passed += 1;

    // 14. Real SQLite hot backup (VACUUM INTO) & DB health reporting across restarts
    const tmpBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'guany-ai-bk-'));
    try {
      const backup = freshEngine.createDatabaseBackup(TEST_USER, tmpBackupDir);
      assert.equal(backup.status, 'OK');
      assert.ok(backup.sizeBytes > 0 && fs.existsSync(backup.filePath));
      const postDash = new GuanyAiEngine().buildAiDashboardSnapshot(TEST_USER);
      assert.equal(postDash.databaseHealth.available, true);
      assert.equal(postDash.databaseHealth.status, 'SAUDAVEL');
      assert.equal(postDash.databaseHealth.lastBackupStatus, 'OK');
      assert.ok(postDash.backups.length >= 1);
      assert.ok(postDash.learning.accumulatedExperiences > 0);
      assert.ok(postDash.learning.activeStrategyMemoriesCount >= 1);
      console.log('PASS [14] Real SQLite hot backup (VACUUM INTO) & DB health recovery');
      passed += 1;
    } finally {
      fs.rmSync(tmpBackupDir, { recursive: true, force: true });
    }

    // 15. Taught strategies in REAL mode are NEVER blocked solely for being EXPERIMENTAL (n < 15)
    const expObs = freshEngine.observeAndLearn({
      userKey: TEST_USER,
      environment: 'REAL',
      asset: 'AUDUSD',
      marketCategory: 'MERCADO_ABERTO',
      timeframeSeconds: 60,
      durationMinutes: 1,
      candles: series.slice(0, 38),
      participatingStrategies: ['MHI'],
      potentialDirection: 'CALL',
      decision: 'AUTHORIZED',
    });
    assert.ok(expObs);
    const evalTaughtReal = freshEngine.evaluateCandidate({
      userKey: TEST_USER,
      accountMode: 'REAL',
      environment: 'REAL',
      asset: 'AUDUSD',
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'CALL',
      technicalScore: 76,
      participatingStrategies: ['MHI'],
      primaryStrategyId: 'MHI',
      isTaughtStrategySignal: true,
      dataFresh: true,
      scenario: expObs.scenario,
      observationId: expObs.observation.id,
      similarityScore: 0.92,
    });
    assert.equal(evalTaughtReal.allowed, true, 'Taught strategy signal must execute in REAL mode even with small sample');
    console.log('PASS [15] Taught strategies respected in REAL mode regardless of EXPERIMENTAL sample size');
    passed += 1;

    // 16. Proven-failing (strategy + asset + timeframe) with >= 12 losses (<38% WR) IS shielded
    const shieldAsset = 'NZDUSD';
    for (let i = 0; i < 12; i += 1) {
      const outcome = i < 2 ? 'WIN' : 'LOSS';
      const tid = `shield_loss_${i}`;
      const ev = freshEngine.evaluateCandidate({
        userKey: TEST_USER,
        accountMode: 'REAL',
        environment: 'REAL',
        asset: shieldAsset,
        timeframeSeconds: 60,
        durationMinutes: 1,
        direction: 'PUT',
        technicalScore: 82,
        participatingStrategies: ['PRIMEIRO_REGISTO'],
        primaryStrategyId: 'PRIMEIRO_REGISTO',
        isTaughtStrategySignal: true,
        dataFresh: true,
        observationId: expObs.observation.id,
        similarityScore: 0.9,
      });
      freshEngine.bindTradeToEvaluation({
        userKey: TEST_USER,
        environment: 'REAL',
        tradeId: tid,
        asset: shieldAsset,
        timeframeSeconds: 60,
        durationMinutes: 1,
        direction: 'PUT',
        marketContext: 'TENDENCIA',
        participatingStrategies: ['PRIMEIRO_REGISTO'],
        evaluation: ev,
        candleTime: series[20 + i].from,
      });
      freshEngine.learnFromSettledTrade({
        userKey: TEST_USER,
        tradeId: tid,
        outcome,
        profit: outcome === 'WIN' ? 8 : -10,
      });
    }
    const shieldedEval = freshEngine.evaluateCandidate({
      userKey: TEST_USER,
      accountMode: 'REAL',
      environment: 'REAL',
      asset: shieldAsset,
      timeframeSeconds: 60,
      durationMinutes: 1,
      direction: 'PUT',
      technicalScore: 84,
      participatingStrategies: ['PRIMEIRO_REGISTO'],
      primaryStrategyId: 'PRIMEIRO_REGISTO',
      isTaughtStrategySignal: true,
      dataFresh: true,
      observationId: expObs.observation.id,
      similarityScore: 0.9,
    });
    assert.equal(shieldedEval.allowed, false, 'Proven-failing strategy+asset+timeframe (2W/10L, 16.7%) must be shielded');
    assert.equal(shieldedEval.decision, 'REJECTED');
    console.log('PASS [16] Proven-failing strategy+asset+timeframe context shield');
    passed += 1;

    // 17. Adaptive accuracy adjustment favors winning strategy over losing strategy in CentralMultiStrategyManager
    for (let i = 0; i < 8; i += 1) {
      const tid = `win_strat_${i}`;
      const ev = freshEngine.evaluateCandidate({
        userKey: TEST_USER,
        accountMode: 'REAL',
        environment: 'REAL',
        asset: shieldAsset,
        timeframeSeconds: 60,
        durationMinutes: 1,
        direction: 'CALL',
        technicalScore: 79,
        participatingStrategies: ['MHI'],
        primaryStrategyId: 'MHI',
        isTaughtStrategySignal: true,
        dataFresh: true,
        observationId: expObs.observation.id,
        similarityScore: 0.9,
      });
      freshEngine.bindTradeToEvaluation({
        userKey: TEST_USER,
        environment: 'REAL',
        tradeId: tid,
        asset: shieldAsset,
        timeframeSeconds: 60,
        durationMinutes: 1,
        direction: 'CALL',
        marketContext: 'TENDENCIA',
        participatingStrategies: ['MHI'],
        evaluation: ev,
        candleTime: series[50 + i].from,
      });
      freshEngine.learnFromSettledTrade({
        userKey: TEST_USER,
        tradeId: tid,
        outcome: 'WIN',
        profit: 8.5,
      });
    }
    const adjWinner = freshEngine.getStrategyAdaptiveScoreAdjustment({
      userKey: TEST_USER,
      strategyId: 'MHI',
      asset: shieldAsset,
      timeframeSeconds: 60,
      environment: 'REAL',
    });
    const adjLoser = freshEngine.getStrategyAdaptiveScoreAdjustment({
      userKey: TEST_USER,
      strategyId: 'PRIMEIRO_REGISTO',
      asset: shieldAsset,
      timeframeSeconds: 60,
      environment: 'REAL',
    });
    assert.ok(adjWinner > 0, `Expected positive adaptive adjustment for 100% MHI, got ${adjWinner}`);
    assert.ok(adjLoser < 0, `Expected negative adaptive adjustment for 16.7% PRIMEIRO_REGISTO, got ${adjLoser}`);

    const centralMgr = new CentralMultiStrategyManager();
    const mgrDecision = centralMgr.evaluateSignalsForExecution({
      userKey: TEST_USER,
      accountMode: 'REAL',
      signals: [
        {
          strategyId: 'PRIMEIRO_REGISTO',
          strategyName: 'Primeiro Registo',
          asset: shieldAsset,
          timeframeSeconds: 60,
          durationMinutes: 1,
          direction: 'PUT',
          score: 84,
          authorized: true,
          rationale: 'Sinal estático alto porém histórico fraco',
          closedCandleTime: series[65].from,
          opportunityType: 'PROXIMA_VELA',
          timestamp: Date.now(),
        },
        {
          strategyId: 'MHI',
          strategyName: 'MHI',
          asset: shieldAsset,
          timeframeSeconds: 60,
          durationMinutes: 1,
          direction: 'CALL',
          score: 79,
          authorized: true,
          rationale: 'Sinal MHI vencedor no histórico recente',
          closedCandleTime: series[65].from,
          opportunityType: 'PROXIMA_VELA',
          timestamp: Date.now(),
        },
      ],
      riskConfig: {
        maxSimultaneousTrades: 3,
        stopLossUsd: 100,
        takeProfitUsd: 100,
        minBalanceUsd: 1,
        minPayoutPercent: 75,
        currentBalanceUsd: 500,
        sessionProfitUsd: 0,
        openTradesCount: 0,
        openPositionsPerAsset: {},
      },
      strategyAdaptiveAdjustments: {
        PRIMEIRO_REGISTO: adjLoser,
        MHI: adjWinner,
      },
    });
    assert.equal(mgrDecision.action, 'EXECUTAR');
    assert.equal(mgrDecision.selectedSignal?.strategyId, 'MHI', 'Manager must rank high-win-rate strategy ahead of lower-win-rate candidate');
    assert.equal(mgrDecision.selectedSignal?.score, 79, 'Base strategy score must remain authentic');
    console.log('PASS [17] Adaptive strategy accuracy ranking & CentralMultiStrategyManager selection');
    passed += 1;

    // 18. Dynamic feature weight adaptation & counterfactual DEGRADING -> EXPERIMENTAL regime recovery
    const latestModel = listAiModelVersions(TEST_USER, 10).find((m) => m.isActive)!;
    const weightsChanged = Object.entries(latestModel.weights).some(([k, v]) => {
      const def =
        k === 'bodyRatio'
          ? 1.2
          : k === 'momentumSlope'
            ? 1.1
            : k === 'freeSpaceNorm'
              ? 1.0
              : null;
      return def !== null && Math.abs(v - def) > 0.001;
    });
    assert.ok(weightsChanged, 'Active model feature weights should adapt dynamically after settled trades');

    // Counterfactual recovery test on a DEGRADING scenario
    const recScenario = {
      ...expObs.scenario,
      id: `scn_recov_${Date.now()}`,
      asset: 'USDCAD',
      status: 'DEGRADING' as const,
      isDegrading: true,
      wins: 2,
      losses: 8,
      executedTrades: 10,
      winRatePercent: 20,
    };
    upsertAiScenario(TEST_USER, recScenario);
    const upCandles: Candle[] = Array.from({ length: 14 }, (_, idx) => {
      const open = Number((1.3 + idx * 0.0005).toFixed(5));
      const close = Number((open + 0.00045).toFixed(5));
      return {
        from: 1700500000 + idx * 60,
        to: 1700500060 + idx * 60,
        open,
        close,
        min: Number((open - 0.0001).toFixed(5)),
        max: Number((close + 0.0001).toFixed(5)),
        volume: 120,
      };
    });
    for (let i = 0; i < 6; i += 1) {
      upsertAiObservation(TEST_USER, {
        ...expObs.observation,
        id: `obs_recov_${i}_${Date.now()}`,
        environment: 'REAL',
        asset: 'USDCAD',
        candleTime: upCandles[i].from,
        close: upCandles[i].close,
        potentialDirection: 'CALL',
        decision: 'REJECTED',
        outcome: 'UNTRADED',
        observedOutcome: null,
        scenarioId: recScenario.id,
        observedAt: Date.now(),
      });
    }
    // Trigger counterfactual resolution on closed rising candles -> 6/6 WIN recovers DEGRADING -> EXPERIMENTAL
    freshEngine.observeAndLearn({
      userKey: TEST_USER,
      environment: 'REAL',
      asset: 'USDCAD',
      marketCategory: 'MERCADO_ABERTO',
      timeframeSeconds: 60,
      durationMinutes: 1,
      candles: upCandles,
      decision: 'HOLD',
    });
    const recoveredSc = listAiScenarios(TEST_USER, { environment: 'REAL', asset: 'USDCAD' }).find(
      (s) => s.id === recScenario.id,
    )!;
    assert.equal(recoveredSc.status, 'EXPERIMENTAL', 'DEGRADING scenario with >=4/6 counterfactual wins should recover to EXPERIMENTAL');
    assert.equal(recoveredSc.isDegrading, false);
    console.log('PASS [18] Dynamic feature weight adaptation & counterfactual regime recovery');
    passed += 1;

    console.log(`\nALL ${passed}/18 GUANY AI TESTS PASSED!`);
  } finally {
    clearUserEngineDataForTest(TEST_USER);
  }
}

run();
process.exit(0);
