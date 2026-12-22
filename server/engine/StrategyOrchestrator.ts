import type {
  Candle,
  CommandCandleAnalysis,
  ConcreteStrategyId,
  DecisionCheckItem,
  IndicatorSnapshot,
  LogicaDoPrecoSnapshot,
  MhiSnapshot,
  PriceActionSnapshot,
  StrategyCandidateResult,
  StrategyId,
  TradeDirection,
} from '../../shared/types.ts';
import { formatTimeframeLabel } from './MhiStrategy.ts';

export function evaluateAllStrategies(params: {
  candles: Candle[];
  priceAction: PriceActionSnapshot;
  priceActionDirection: TradeDirection | 'AGUARDAR';
  priceActionScore: number;
  indicators: IndicatorSnapshot;
  commandCandle: CommandCandleAnalysis;
  logicaDoPreco: LogicaDoPrecoSnapshot;
  mhi: MhiSnapshot;
  dataFresh: boolean;
  minConfidence: number;
  timeframeSeconds: number;
  durationMinutes: number;
  preferredStrategy?: StrategyId;
  strategyMemoryBonus?: Partial<Record<ConcreteStrategyId, number>>;
}): {
  selected: StrategyCandidateResult;
  candidates: StrategyCandidateResult[];
  decisionChecks11: DecisionCheckItem[];
  internalModulesUsed: string[];
  finalDirection: TradeDirection | 'AGUARDAR';
  finalConfidence: number;
  confirmedIndicators: string[];
  rejectionReasons: string[];
} {
  const {
    candles,
    priceAction,
    priceActionDirection,
    priceActionScore,
    indicators,
    commandCandle,
    logicaDoPreco,
    mhi,
    dataFresh,
    minConfidence,
    timeframeSeconds,
    durationMinutes,
    strategyMemoryBonus = {},
  } = params;

  const last = candles[candles.length - 1];
  const price = last.close;
  const paReport = priceAction.moduleReport;
  const volOk = indicators.volatilityState === 'IDEAL';
  const marketHazardBlocked = Boolean(paReport && !paReport.marketFilterPassed);
  const finalRateBlocking =
    logicaDoPreco.finalRateCandle.detected &&
    logicaDoPreco.finalRateCandle.candleTime === logicaDoPreco.lastClosedCandleTime;
  const tfMinutes = Math.max(1, Math.round(timeframeSeconds / 60));
  const shortTermModuleCompatible =
    durationMinutes >= 1 &&
    durationMinutes <= Math.max(15, tfMinutes * 3) &&
    (paReport ? paReport.expirationCompatible : true);
  const longHorizonModuleCompatible =
    [1, 5, 15, 30, 60].includes(durationMinutes) &&
    (paReport ? paReport.expirationCompatible : true);

  const candidates: StrategyCandidateResult[] = [];

  // 1. LOGICA_DO_PRECO (núcleo de leitura estrutural, lotes, defesas e Final de Taxa)
  {
    const dec = logicaDoPreco.decision;
    const confList =
      dec === 'CALL'
        ? logicaDoPreco.confluencesBull
        : dec === 'PUT'
          ? logicaDoPreco.confluencesBear
          : logicaDoPreco.confluencesBull.length >= logicaDoPreco.confluencesBear.length
            ? logicaDoPreco.confluencesBull
            : logicaDoPreco.confluencesBear;
    const expOk = longHorizonModuleCompatible && logicaDoPreco.expirationCompatible;
    const valid =
      dataFresh &&
      volOk &&
      expOk &&
      (dec === 'CALL' || dec === 'PUT') &&
      logicaDoPreco.confidenceScore >= minConfidence;
    candidates.push({
      strategyId: 'LOGICA_DO_PRECO',
      strategyName: 'A Lógica do Preço',
      direction: valid ? dec : 'AGUARDAR',
      confidenceScore: logicaDoPreco.confidenceScore,
      valid,
      expirationCompatible: expOk,
      suggestedDurationMinutes: durationMinutes,
      identification: `Ciclo ${logicaDoPreco.marketCycleLabel} · Lotes (${logicaDoPreco.activeLots.length}) · Defesas (${logicaDoPreco.buyerDefenses.length + logicaDoPreco.sellerDefenses.length})`,
      confirmation: confList.slice(0, 2).join(' + ') || 'Aguardar conexão lote/defesa',
      entryCriteria: logicaDoPreco.timingNote,
      invalidationCriteria:
        logicaDoPreco.conflicts[0] || 'Travamento em defesa contrária ou Vela Final de Taxa ativa.',
      riskNote: `Expiração fixa ${durationMinutes}m · Volatilidade ${indicators.volatilityState}`,
      reason: valid ? logicaDoPreco.explanation : (logicaDoPreco.conflicts[0] || logicaDoPreco.explanation),
      confirmCount: confList.length,
    });
  }

  // 2. PRIMEIRO_REGISTO
  {
    const fr = logicaDoPreco.firstRecord;
    const expOk = shortTermModuleCompatible;
    const valid =
      dataFresh &&
      volOk &&
      expOk &&
      !finalRateBlocking &&
      (fr.decision === 'CALL' || fr.decision === 'PUT') &&
      fr.confluencesFound.length >= 2;
    const score = valid
      ? Math.min(95, 68 + fr.confluencesFound.length * 6)
      : fr.identified
        ? 52
        : 20;
    candidates.push({
      strategyId: 'PRIMEIRO_REGISTO',
      strategyName: 'Primeiro Registo',
      direction: valid ? fr.decision : 'AGUARDAR',
      confidenceScore: score,
      valid,
      expirationCompatible: expOk,
      suggestedDurationMinutes: durationMinutes,
      identification: fr.activeRecord
        ? `${fr.statusLabel} (${fr.activeRecord.direction} em ${fr.activeRecord.openPrice.toFixed(5)})`
        : 'Sem Primeiro Registo ativo próximo',
      confirmation: fr.confluencesFound.join(' · ') || fr.returnAnalysis.summary,
      entryCriteria: 'Retorno ao Primeiro Registo com defesa ou recuperação confirmada em vela fechada.',
      invalidationCriteria: !expOk
        ? `Módulo Primeiro Registo ignorado para expiração fixa de ${durationMinutes}m.`
        : fr.contradictions[0] || 'Rompimento limpo da região sem reação defensiva.',
      riskNote: `Distância (range): ${fr.returnAnalysis.distanceToRegionAtr.toFixed(2)}`,
      reason: !expOk
        ? `Primeiro Registo incompatível com expiração fixa de ${durationMinutes}m neste timeframe.`
        : valid
          ? fr.decisionReason
          : (fr.contradictions[0] || fr.returnAnalysis.summary),
      confirmCount: fr.confluencesFound.length,
    });
  }

  // 3. DUPLA_POSICAO
  {
    const dp = logicaDoPreco.doublePositionDetail;
    const expOk = shortTermModuleCompatible;
    const valid =
      dataFresh &&
      volOk &&
      expOk &&
      !finalRateBlocking &&
      (dp.decision === 'CALL' || dp.decision === 'PUT') &&
      dp.confluencesFound.length >= 2;
    const score = valid
      ? Math.min(94, 67 + dp.confluencesFound.length * 6)
      : dp.identified
        ? 50
        : 18;
    candidates.push({
      strategyId: 'DUPLA_POSICAO',
      strategyName: 'Dupla Posição',
      direction: valid ? dp.decision : 'AGUARDAR',
      confidenceScore: score,
      valid,
      expirationCompatible: expOk,
      suggestedDurationMinutes: durationMinutes,
      identification: dp.identified
        ? `Dupla Posição ${dp.type} (${dp.scenario}) · ${dp.defenseIdentified}`
        : 'Sem padrão de Dupla Posição identificado',
      confirmation: dp.confluencesFound.join(' · ') || dp.nextCandleReading,
      entryCriteria: 'Fechamento dentro do pavio anterior com interesse alinhado e quebra/conexão de defesa.',
      invalidationCriteria: !expOk
        ? `Dupla Posição ignorada para expiração fixa de ${durationMinutes}m.`
        : dp.contradictions[0] || 'Travamento em defesa contrária na ponta do pavio.',
      riskNote: dp.relevantLiquidity || 'Liquidez em avaliação',
      reason: !expOk
        ? `Dupla Posição incompatível com expiração fixa de ${durationMinutes}m neste timeframe.`
        : valid
          ? dp.explanation
          : (dp.contradictions[0] || dp.explanation),
      confirmCount: dp.confluencesFound.length,
    });
  }

  // 4. VELA_DE_COMANDO
  {
    const cmdDir = commandCandle.decision;
    const expOk = shortTermModuleCompatible && commandCandle.expirationCompatible;
    const valid =
      dataFresh &&
      volOk &&
      expOk &&
      !finalRateBlocking &&
      (cmdDir === 'CALL' || cmdDir === 'PUT') &&
      commandCandle.confidenceContribution >= minConfidence;
    candidates.push({
      strategyId: 'VELA_DE_COMANDO',
      strategyName: 'Vela de Comando',
      direction: valid ? cmdDir : 'AGUARDAR',
      confidenceScore: commandCandle.confidenceContribution,
      valid,
      expirationCompatible: expOk,
      suggestedDurationMinutes: durationMinutes,
      identification: `${commandCandle.operationModelLabel} · ${commandCandle.metrics.strengthLabel} (${commandCandle.metrics.bodyPercent}%)`,
      confirmation: commandCandle.presentConfirmations.join(' · ') || 'Sem confirmações suficientes',
      entryCriteria: `Entrada fixa em ${durationMinutes}m com corpo dominante e pavio contrário controlado.`,
      invalidationCriteria: !expOk
        ? `Vela de Comando ignorada para expiração fixa de ${durationMinutes}m.`
        : commandCandle.missingConfirmations[0] || 'Contradição estrutural ou exaustão anómala.',
      riskNote: commandCandle.timeframeAssessment,
      reason: !expOk
        ? `Vela de Comando incompatível com expiração fixa de ${durationMinutes}m neste timeframe.`
        : valid
          ? commandCandle.explanation
          : (commandCandle.missingConfirmations[0] || commandCandle.explanation),
      confirmCount: commandCandle.presentConfirmations.length,
    });
  }

  // 5. PRICE_ACTION (módulo Price Action puro em velas fechadas e S&R — sem SMC ou Wyckoff)
  {
    const paExpOk = longHorizonModuleCompatible && (paReport ? paReport.expirationCompatible : true);
    const paValid =
      dataFresh &&
      volOk &&
      !marketHazardBlocked &&
      paExpOk &&
      (priceActionDirection === 'CALL' || priceActionDirection === 'PUT') &&
      (paReport ? paReport.approved : priceActionScore >= minConfidence);
    candidates.push({
      strategyId: 'PRICE_ACTION',
      strategyName: 'Price Action',
      direction: paValid ? priceActionDirection : 'AGUARDAR',
      confidenceScore: priceActionScore,
      valid: paValid,
      expirationCompatible: paExpOk,
      suggestedDurationMinutes: durationMinutes,
      identification: paReport
        ? `${paReport.triggerGroup} · ${paReport.patternIdentified}`
        : `${priceAction.marketState} (${priceAction.structureTag})`,
      confirmation: paReport ? paReport.zoneAnalyzed : priceAction.explanation.testedZone,
      entryCriteria: 'Filtros de mercado limpos + zona S&R + gatilho fechado (Rejeição, Comando ou Rompimento).',
      invalidationCriteria: paReport?.holdReason || 'Zona contrária imediata ou falso rompimento.',
      riskNote: `Posição no range (${priceAction.rangePositionPercent}%)`,
      reason: paReport ? paReport.technicalReason : priceAction.explanation.decisionSummary,
      confirmCount: priceAction.decisionChecks.filter((c) => c.passed).length,
    });
  }

  // 6. MHI — Método da Hora de Início (integrado dentro de A Lógica do Preço e validado contra a expiração fixa)
  {
    const mhiExpOk = shortTermModuleCompatible;
    const mhiValid =
      dataFresh &&
      volOk &&
      mhiExpOk &&
      mhi.valid &&
      mhi.entryWindowOpen &&
      (mhi.direction === 'CALL' || mhi.direction === 'PUT') &&
      mhi.confidenceScore >= minConfidence;
    const mhiConfirmCount = mhiValid
      ? (mhi.alternationType === 'ALTERNANCIA' ? 4 : 3) + (mhi.entryWindowOpen ? 1 : 0)
      : 0;
    candidates.push({
      strategyId: 'MHI',
      strategyName: 'MHI — Método da Hora de Início',
      direction: mhiValid ? mhi.direction : 'AGUARDAR',
      confidenceScore: mhi.confidenceScore,
      valid: mhiValid,
      expirationCompatible: mhiExpOk,
      suggestedDurationMinutes: durationMinutes,
      identification: `Ciclo ${mhi.cycleLabel} · Sequência ${mhi.sequenceLabel}${mhi.sequenceTag ? ` (${mhi.sequenceTag})` : ''}`,
      confirmation: `${mhi.alternationLabel} · ${mhi.validationResult}`,
      entryCriteria: `Leitura das 3 primeiras velas fechadas em ${mhi.timeframeLabel} com janela de entrada ativa (${mhi.entryWindowRemainingSec}s restantes).`,
      invalidationCriteria: !mhiExpOk
        ? `MHI ignorado para expiração fixa de ${durationMinutes}m neste timeframe.`
        : 'Velas de indecisão incompatíveis, ausência de padrão 2x1, lateralização sem confirmação ou janela expirada.',
      riskNote: `Timeframe ${mhi.timeframeLabel} · Expiração fixa ${durationMinutes}m · Volatilidade ${indicators.volatilityState}`,
      reason: mhi.reason,
      confirmCount: mhiConfirmCount,
    });
  }

  // Motor central único: A Lógica do Preço combina e seleciona automaticamente apenas módulos compatíveis com a expiração fixa.
  const rankedCandidates = [...candidates].sort((a, b) => {
    const scoreA =
      (a.valid ? 1000 : 0) +
      (a.expirationCompatible !== false ? 50 : 0) +
      a.confidenceScore +
      Math.max(-6, Math.min(6, strategyMemoryBonus[a.strategyId] ?? 0));
    const scoreB =
      (b.valid ? 1000 : 0) +
      (b.expirationCompatible !== false ? 50 : 0) +
      b.confidenceScore +
      Math.max(-6, Math.min(6, strategyMemoryBonus[b.strategyId] ?? 0));
    return scoreB - scoreA;
  });

  const selected = rankedCandidates[0];

  // Direct contradiction protection: check if valid CALL and valid PUT modules exist simultaneously with narrow score diff
  const validCalls = candidates.filter((c) => c.valid && c.direction === 'CALL');
  const validPuts = candidates.filter((c) => c.valid && c.direction === 'PUT');
  const bestCallScore = validCalls.reduce((m, c) => Math.max(m, c.confidenceScore), 0);
  const bestPutScore = validPuts.reduce((m, c) => Math.max(m, c.confidenceScore), 0);
  const crossStrategyTieConflict =
    validCalls.length > 0 && validPuts.length > 0 && Math.abs(bestCallScore - bestPutScore) < 8;

  const finalDirection: TradeDirection | 'AGUARDAR' =
    selected.valid && !crossStrategyTieConflict && !marketHazardBlocked ? selected.direction : 'AGUARDAR';

  const alignedModules =
    finalDirection !== 'AGUARDAR'
      ? rankedCandidates.filter((c) => c.valid && c.direction === finalDirection)
      : rankedCandidates.filter((c) => c.expirationCompatible !== false);

  const synergyBonus =
    finalDirection !== 'AGUARDAR' && alignedModules.length > 1
      ? Math.min(8, (alignedModules.length - 1) * 3)
      : 0;

  const finalConfidence =
    marketHazardBlocked || crossStrategyTieConflict
      ? Math.min(selected.confidenceScore, 55)
      : Math.min(98, selected.confidenceScore + synergyBonus);

  // Sync Price Action moduleReport internal modules confluence (0..10) & confirmations
  if (paReport) {
    const refDir: TradeDirection | null =
      finalDirection !== 'AGUARDAR'
        ? finalDirection
        : paReport.proposedDirection === 'CALL' || paReport.proposedDirection === 'PUT'
          ? paReport.proposedDirection
          : null;

    const moduleConfirmations: string[] = [];
    for (const mod of candidates) {
      if (mod.strategyId === 'PRICE_ACTION') continue;
      if (mod.valid && (!refDir || mod.direction === refDir)) {
        moduleConfirmations.push(`${mod.strategyName} (${mod.direction} · ${mod.confidenceScore}/100)`);
      }
    }
    if (logicaDoPreco.finalRateCandle.detected && !finalRateBlocking) {
      moduleConfirmations.push('Final de Taxa (sem bloqueio)');
    }
    if (logicaDoPreco.activeLots.length > 0 && logicaDoPreco.decision !== 'AGUARDAR') {
      moduleConfirmations.push(`Lotes & Defesas (${logicaDoPreco.decision})`);
    }

    const confluencePoints =
      moduleConfirmations.length >= 3
        ? 10
        : moduleConfirmations.length === 2
          ? 8
          : moduleConfirmations.length === 1
            ? 5
            : paReport.triggerGroup !== 'NENHUM'
              ? 3
              : 0;

    paReport.otherModulesConfirmations = moduleConfirmations;
    paReport.scoreBreakdown.internalModulesConfluence = confluencePoints;
    const sb = paReport.scoreBreakdown;
    const recomputedTotal = Math.max(
      0,
      Math.min(
        100,
        sb.zoneQuality +
          sb.candleConfirmation +
          sb.marketStructure +
          sb.trendContext +
          sb.riskAndRoom +
          sb.internalModulesConfluence,
      ),
    );
    sb.totalTechnicalQuality = recomputedTotal;
    paReport.technicalQualityScore = recomputedTotal;
  }

  const internalModulesUsedSet = new Set<string>();
  if (finalDirection !== 'AGUARDAR') {
    for (const mod of alignedModules) {
      internalModulesUsedSet.add(mod.strategyName);
    }
    if (logicaDoPreco.finalRateCandle.detected) {
      internalModulesUsedSet.add('Final de Taxa (filtro validado)');
    }
    if (logicaDoPreco.activeLots.length > 0) {
      internalModulesUsedSet.add('Lotes & Defesas');
    }
  } else {
    for (const mod of rankedCandidates.filter((c) => c.expirationCompatible !== false).slice(0, 5)) {
      internalModulesUsedSet.add(mod.strategyName);
    }
    if (finalRateBlocking) {
      internalModulesUsedSet.add('Final de Taxa (proteção ativa)');
    }
  }
  const internalModulesUsed = Array.from(internalModulesUsedSet);

  // Build 11-Question Decision Check
  const decisionChecks11: DecisionCheckItem[] = [
    {
      step: 1,
      question: '1. Os dados de velas estão atualizados e completos?',
      answer: dataFresh ? `${candles.length} velas reais em tempo real` : 'Velas atrasadas ou insuficientes',
      passed: dataFresh,
    },
    {
      step: 2,
      question: '2. O ciclo de A Lógica do Preço e a tendência estão definidos?',
      answer: `${priceAction.marketState} (${priceAction.structureTag}) · ${logicaDoPreco.marketCycleLabel}`,
      passed:
        priceAction.marketState !== 'CONSOLIDAÇÃO' ||
        logicaDoPreco.marketCycle !== 'ACUMULADO_DOJI',
    },
    {
      step: 3,
      question: '3. O preço está numa zona de Suporte/Resistência ou Lote?',
      answer: priceAction.explanation.testedZone,
      passed:
        priceAction.keyZones.length > 0 ||
        logicaDoPreco.activeLots.length > 0,
    },
    {
      step: 4,
      question: '4. Há rejeição de pavios, defesas ou falso rompimento?',
      answer: priceAction.fakeoutDetected
        ? 'Falso rompimento com rejeição em S&R'
        : logicaDoPreco.pendingWickLiquidity.length > 0
          ? `${logicaDoPreco.pendingWickLiquidity.length} pavio(s) e defesas em análise`
          : `Resistência ${priceAction.nearestBSL?.toFixed(5) ?? 'N/D'} / Suporte ${priceAction.nearestSSL?.toFixed(5) ?? 'N/D'}`,
      passed:
        priceAction.fakeoutDetected ||
        logicaDoPreco.pendingWickLiquidity.length > 0 ||
        logicaDoPreco.buyerDefenses.length + logicaDoPreco.sellerDefenses.length > 0,
    },
    {
      step: 5,
      question: '5. A vela de gatilho confirma direção e força?',
      answer: `${priceAction.candleReading.name} (${priceAction.candleReading.bodyPercent}% corpo)`,
      passed:
        priceAction.candleReading.bias !== 'NEUTRO' &&
        !priceAction.candleReading.momentumNote.includes('exaustão'),
    },
    {
      step: 6,
      question: '6. A sequência recente de velas OHLC apoia a direção?',
      answer: (() => {
        const last3 = candles.slice(-3);
        const bull3 = last3.filter((c) => c.close > c.open).length;
        const bear3 = last3.filter((c) => c.close < c.open).length;
        return `Últimas 3 velas: ${bull3} alta / ${bear3} baixa (leitura OHLC pura)`;
      })(),
      passed: (() => {
        const last3 = candles.slice(-3);
        if (last3.length === 0) return false;
        const bull3 = last3.filter((c) => c.close > c.open).length;
        const bear3 = last3.filter((c) => c.close < c.open).length;
        return finalDirection === 'CALL'
          ? bull3 >= 1
          : finalDirection === 'PUT'
            ? bear3 >= 1
            : true;
      })(),
    },
    {
      step: 7,
      question: '7. A estratégia selecionada possui confluências claras?',
      answer: `${selected.strategyName} (${selected.confirmCount} confluências · ${selected.confidenceScore}/100)`,
      passed: selected.valid,
    },
    {
      step: 8,
      question: '8. Existe espaço livre até à próxima zona contrária?',
      answer: `Posição no range ${priceAction.rangePositionPercent}% (${priceAction.premiumDiscountZone})`,
      passed: priceAction.decisionChecks.find((c) => c.step === 8)?.passed ?? false,
    },
    {
      step: 9,
      question: '9. A amplitude recente das velas OHLC está em faixa segura?',
      answer: `Amplitude de mercado: ${indicators.volatilityState}`,
      passed: volOk,
    },
    {
      step: 10,
      question: '10. Timeframe de análise e expiração da corretora estão válidos?',
      answer: `Análise ${formatTimeframeLabel(timeframeSeconds)} · Expiração ${durationMinutes}m`,
      passed: durationMinutes >= 1 && durationMinutes <= 60 && volOk,
    },
    {
      step: 11,
      question: '11. Não há conflito direto entre estratégias ou Final de Taxa?',
      answer: crossStrategyTieConflict
        ? 'Empate conflituoso entre estratégias CALL e PUT'
        : finalRateBlocking && selected.strategyId !== 'LOGICA_DO_PRECO' && selected.strategyId !== 'MHI'
          ? 'Vela Final de Taxa ativa no último candle fechado'
          : `Sem conflito bloqueante (${price.toFixed(5)})`,
      passed:
        !crossStrategyTieConflict &&
        !(finalRateBlocking && selected.strategyId !== 'LOGICA_DO_PRECO' && selected.strategyId !== 'MHI'),
    },
  ];

  const confirmedIndicators: string[] = [];
  const rejectionReasons: string[] = [];

  if (finalDirection !== 'AGUARDAR') {
    confirmedIndicators.push(
      `Estratégia Ativa [${selected.strategyName}]: ${selected.confirmation}`,
      `Identificação: ${selected.identification}`,
    );
    for (const c of decisionChecks11) {
      if (c.passed) confirmedIndicators.push(`${c.question} -> ${c.answer}`);
    }
  } else {
    if (marketHazardBlocked && paReport?.holdReason) {
      rejectionReasons.push(paReport.holdReason);
    } else if (crossStrategyTieConflict) {
      rejectionReasons.push(
        `Conflito equilibrado entre estratégias compradoras (${bestCallScore}/100) e vendedoras (${bestPutScore}/100) — NÃO ENTRAR.`,
      );
    } else if (!dataFresh) {
      rejectionReasons.push('Dados de velas atrasados ou insuficientes para validação.');
    } else if (!volOk) {
      rejectionReasons.push(`Volatilidade ${indicators.volatilityState} fora da faixa ideal.`);
    } else {
      rejectionReasons.push(selected.reason);
      for (const c of decisionChecks11) {
        if (!c.passed) {
          rejectionReasons.push(`${c.question} ${c.answer}`);
        }
      }
    }
  }

  return {
    selected,
    candidates: rankedCandidates,
    decisionChecks11,
    internalModulesUsed,
    finalDirection,
    finalConfidence,
    confirmedIndicators: confirmedIndicators.slice(0, 8),
    rejectionReasons: finalDirection === 'AGUARDAR' ? rejectionReasons.slice(0, 6) : [],
  };
}
