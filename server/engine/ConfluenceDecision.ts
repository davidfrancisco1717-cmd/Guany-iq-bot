import type {
  Candle,
  EbookDecisionStage,
  LogicaDoPrecoSnapshot,
  MarketCategory,
  TradeDirection,
} from '../../shared/types.ts';
import { evaluateContextualWeaknessExhaustion } from './ContextualWeaknessEngine.ts';
import {
  confirmAndDecideDoublePosition,
  identifyDoublePosition,
} from './DoublePositionEngine.ts';
import { evaluateFirstRecord } from './FirstRecordEngine.ts';
import {
  analyzeEbookCandleReading,
  classifyEbookMarketCycle,
  detectDeinstallationAndTransfer,
  detectEbookCommandCandle,
  detectFinalRateCandle,
  detectLotsAndDefenses,
  detectNewPosition,
  detectNovaAltaBaixa,
  detectNovaAltaBaixaPeranteLote,
  detectPendingWickLiquidity,
  detectPressures,
  detectStrengthCandle,
  detectTriplePosition,
  resolveClosedCandles,
} from './LogicaDoPrecoEngine.ts';

/**
 * Módulos 17 e 18: Motor de Confluências e Sistema de Decisão CALL / PUT — A Lógica do Preço.
 * Combina os 16 conceitos sobre candles fechados sem nunca disparar por padrão isolado.
 */
export function evaluateLogicaDoPreco(params: {
  candles: Candle[];
  atr: number;
  timeframeSeconds: number;
  durationMinutes: number;
  marketState: string;
  dataFresh: boolean;
  volatilityState: 'IDEAL' | 'BAIXA' | 'EXTREMA';
  minConfidence: number;
  serverTimestampSec?: number;
  marketCategory?: MarketCategory;
}): LogicaDoPrecoSnapshot {
  const {
    candles,
    atr,
    timeframeSeconds,
    durationMinutes,
    marketState,
    dataFresh,
    volatilityState,
    minConfidence,
    serverTimestampSec,
    marketCategory = 'MERCADO_ABERTO',
  } = params;

  const { closedCandles, formingCandleExcluded } = resolveClosedCandles(candles, serverTimestampSec);
  const lastClosed = closedCandles[closedCandles.length - 1];

  // Run all independent ebook modules strictly on closedCandles
  const { lots, microlots, buyerDefenses, sellerDefenses } = detectLotsAndDefenses(closedCandles, atr);
  const candleReading = analyzeEbookCandleReading(closedCandles, lots, buyerDefenses, sellerDefenses, atr);
  const commandCandleEbook = detectEbookCommandCandle(closedCandles, lots, atr);
  const finalRateCandle = detectFinalRateCandle(closedCandles, lots, buyerDefenses, sellerDefenses, atr);
  const novaAltaBaixa = detectNovaAltaBaixa(closedCandles, lots, buyerDefenses, sellerDefenses, atr);
  const peranteLote = detectNovaAltaBaixaPeranteLote(closedCandles, lots, commandCandleEbook, atr);
  const newPosition = detectNewPosition(closedCandles, lots, commandCandleEbook, finalRateCandle, atr);
  const pendingWickLiquidity = detectPendingWickLiquidity(closedCandles, atr);
  const doublePositionId = identifyDoublePosition(
    closedCandles,
    lots,
    microlots,
    buyerDefenses,
    sellerDefenses,
    pendingWickLiquidity,
    atr,
  );
  const doublePosition = doublePositionId.summary;
  const triplePosition = detectTriplePosition(
    closedCandles,
    lots,
    buyerDefenses,
    sellerDefenses,
    pendingWickLiquidity,
    atr,
  );
  const pressures = detectPressures(closedCandles, buyerDefenses, sellerDefenses, atr);
  const strengthCandle = detectStrengthCandle(closedCandles, lots, doublePosition, atr);
  const deinstallTransfer = detectDeinstallationAndTransfer(
    closedCandles,
    buyerDefenses,
    sellerDefenses,
    pressures,
    lots,
    atr,
  );
  const { marketCycle, marketCycleLabel } = classifyEbookMarketCycle(closedCandles, marketState, atr);

  const expirationCompatible =
    volatilityState === 'IDEAL' && durationMinutes >= 1 && durationMinutes <= 60;

  const firstRecord = evaluateFirstRecord(closedCandles, atr, {
    lastClosedCandleTime: lastClosed.from,
    candleReading,
    commandCandleEbook,
    finalRateCandle,
    novaAltaBaixa,
    peranteLote,
    activeLots: lots,
    microlots,
    buyerDefenses,
    sellerDefenses,
    newPosition,
    doublePosition,
    triplePosition,
    pressures,
    strengthCandle,
    deinstallTransfer,
    pendingWickLiquidity,
    dataFresh,
    expirationCompatible,
  });

  const doublePositionDetail = confirmAndDecideDoublePosition(
    doublePositionId,
    {
      candleReading,
      commandCandleEbook,
      finalRateCandle,
      novaAltaBaixa,
      peranteLote,
      activeLots: lots,
      microlots,
      buyerDefenses,
      sellerDefenses,
      newPosition,
      triplePosition,
      pressures,
      strengthCandle,
      deinstallTransfer,
      pendingWickLiquidity,
      firstRecord,
      dataFresh,
      expirationCompatible,
    },
    formingCandleExcluded,
  );

  // Module 17: Build directional confluences & conflicts across all 15 checkpoints
  const confluencesBull: string[] = [];
  const confluencesBear: string[] = [];
  const conflicts: string[] = [];

  let bullScore = 0;
  let bearScore = 0;

  // 1. Vela de Comando (domínio não expirado)
  if (commandCandleEbook.detected && !commandCandleEbook.expired) {
    if (commandCandleEbook.direction === 'ALTA') {
      if (commandCandleEbook.priceBehavior === 'TRAVAMENTO_NO_DOMINIO') {
        conflicts.push('Travamento no domínio da Vela de Comando de alta indica possível reversão/indecisão.');
      } else {
        confluencesBull.push(
          `Vela de Comando de alta ativa (domínio ${commandCandleEbook.domainOpen?.toFixed(5) ?? '—'})`,
        );
        bullScore += 18;
      }
    } else if (commandCandleEbook.direction === 'BAIXA') {
      if (commandCandleEbook.priceBehavior === 'TRAVAMENTO_NO_DOMINIO') {
        conflicts.push('Travamento no domínio da Vela de Comando de baixa indica possível reversão/indecisão.');
      } else {
        confluencesBear.push(
          `Vela de Comando de baixa ativa (domínio ${commandCandleEbook.domainOpen?.toFixed(5) ?? '—'})`,
        );
        bearScore += 18;
      }
    }
  } else if (commandCandleEbook.expired) {
    // Comando anterior expirado é apenas nota informativa de contexto; não bloqueia outras confluências válidas.
  }

  // 2. Vela Final de Taxa
  const finalRateIsCurrentClosed =
    finalRateCandle.detected && finalRateCandle.candleTime === lastClosed.from;
  if (finalRateIsCurrentClosed) {
    conflicts.push(
      `Vela Final de Taxa (${finalRateCandle.side}) encerrou o movimento atual — aguardar confirmação da nova posição na vela seguinte.`,
    );
  } else if (finalRateCandle.detected && !finalRateCandle.blockedOppositePressureOrDefense) {
    if (finalRateCandle.closedInsideDomain === 'COMPRADOR' && candleReading.direction === 'VERDE') {
      confluencesBull.push('Nova posição após Final de Taxa dentro de domínio comprador sem travamento');
      bullScore += 12;
    } else if (finalRateCandle.closedInsideDomain === 'VENDEDOR' && candleReading.direction === 'VERMELHA') {
      confluencesBear.push('Nova posição após Final de Taxa dentro de domínio vendedor sem travamento');
      bearScore += 12;
    }
  }

  // 3. Nova Alta / Nova Baixa
  if (novaAltaBaixa.classification === 'NOVA_ALTA_FORTE') {
    confluencesBull.push('Nova Alta Forte confirmada acima do primeiro registo comprador');
    bullScore += 16;
  } else if (novaAltaBaixa.classification === 'NOVA_ALTA_FRACA') {
    confluencesBull.push('Nova Alta Fraca (ainda em domínio vendedor anterior — exige confirmação extra)');
    bullScore += 6;
  } else if (novaAltaBaixa.classification === 'NOVA_BAIXA_FORTE') {
    confluencesBear.push('Nova Baixa Forte confirmada abaixo do primeiro registo vendedor');
    bearScore += 16;
  } else if (novaAltaBaixa.classification === 'NOVA_BAIXA_FRACA') {
    confluencesBear.push('Nova Baixa Fraca (ainda em domínio comprador anterior — exige confirmação extra)');
    bearScore += 6;
  }

  // 4. Nova Alta / Baixa Perante o Lote
  if (peranteLote.classification === 'NOVA_ALTA_PERANTE_LOTE') {
    confluencesBull.push('Nova Alta Perante o Lote: corpo rompeu máxima do lote vendedor com pavio inferior');
    bullScore += 18;
  } else if (peranteLote.classification === 'NOVA_BAIXA_PERANTE_LOTE') {
    confluencesBear.push('Nova Baixa Perante o Lote: corpo rompeu mínima do lote comprador com pavio superior');
    bearScore += 18;
  } else if (peranteLote.classification === 'TRAVADO_NO_LOTE') {
    conflicts.push(peranteLote.note);
  }

  // 5. Defesas & Lotes (conexão vs rompimento vs travamento)
  const bullConnectedLot = lots.some((l) => l.side === 'COMPRA' && (l.priceRelation === 'CONEXAO' || l.priceRelation === 'ROMPIMENTO'));
  const bearConnectedLot = lots.some((l) => l.side === 'VENDA' && (l.priceRelation === 'CONEXAO' || l.priceRelation === 'ROMPIMENTO'));
  const bullDefenseConnect = buyerDefenses.some((d) => !d.expired && d.interaction === 'CONEXAO');
  const sellerDefenseBroken = sellerDefenses.some((d) => !d.expired && d.interaction === 'ROMPIMENTO');
  const sellerDefenseConnect = sellerDefenses.some((d) => !d.expired && d.interaction === 'CONEXAO');
  const buyerDefenseBroken = buyerDefenses.some((d) => !d.expired && d.interaction === 'ROMPIMENTO');

  if (bullConnectedLot) {
    confluencesBull.push('Conexão/rompimento favorável em lote comprador');
    bullScore += 12;
  }
  if (bullDefenseConnect || sellerDefenseBroken) {
    confluencesBull.push(
      sellerDefenseBroken ? 'Rompimento de defesa vendedora ativa' : 'Conexão com defesa compradora ativa',
    );
    bullScore += 14;
  }

  if (bearConnectedLot) {
    confluencesBear.push('Conexão/rompimento favorável em lote vendedor');
    bearScore += 12;
  }
  if (sellerDefenseConnect || buyerDefenseBroken) {
    confluencesBear.push(
      buyerDefenseBroken ? 'Rompimento de defesa compradora ativa' : 'Conexão com defesa vendedora ativa',
    );
    bearScore += 14;
  }

  const trappedBuyerDef = buyerDefenses.find((d) => !d.expired && d.interaction === 'TRAVAMENTO');
  const trappedSellerDef = sellerDefenses.find((d) => !d.expired && d.interaction === 'TRAVAMENTO');
  if (trappedBuyerDef && candleReading.direction === 'VERMELHA') {
    conflicts.push(`Travamento na defesa compradora (${trappedBuyerDef.openPrice.toFixed(5)}) impede venda imediata.`);
  }
  if (trappedSellerDef && candleReading.direction === 'VERDE') {
    conflicts.push(`Travamento na defesa vendedora (${trappedSellerDef.openPrice.toFixed(5)}) impede compra imediata.`);
  }

  // 6. Dupla e Tripla Posição (Motor DoublePositionEngine integrado — nunca gatilho isolado)
  if (doublePositionDetail.identified) {
    if (doublePositionDetail.decision === 'CALL') {
      confluencesBull.push(
        `Dupla Posição de compra confirmada (${doublePositionDetail.defenseIdentified}) — ${doublePositionDetail.nextCandleReading}`,
      );
      bullScore += 15;
    } else if (doublePositionDetail.decision === 'PUT') {
      confluencesBear.push(
        `Dupla Posição de venda confirmada (${doublePositionDetail.defenseIdentified}) — ${doublePositionDetail.nextCandleReading}`,
      );
      bearScore += 15;
    } else if (doublePositionDetail.scenario === 'INDECISAO' || doublePositionDetail.contradictions.length > 0) {
      conflicts.push(doublePositionDetail.contradictions[0] || doublePositionDetail.explanation);
    } else if (
      doublePositionDetail.scenario === 'CONTINUIDADE_ALTA' ||
      doublePositionDetail.scenario === 'REVERSAO_PARA_CALL'
    ) {
      confluencesBull.push(`Dupla Posição (${doublePositionDetail.nextCandleReading}) aguardando mais confluências`);
      bullScore += 6;
    } else if (
      doublePositionDetail.scenario === 'CONTINUIDADE_BAIXA' ||
      doublePositionDetail.scenario === 'REVERSAO_PARA_PUT'
    ) {
      confluencesBear.push(`Dupla Posição (${doublePositionDetail.nextCandleReading}) aguardando mais confluências`);
      bearScore += 6;
    }
  }
  if (triplePosition.detected) {
    if (triplePosition.classification.includes('Indecisão') || triplePosition.classification.includes('reversão')) {
      conflicts.push(triplePosition.note);
    } else if (triplePosition.classification.includes('alta')) {
      confluencesBull.push(triplePosition.classification);
      bullScore += 7;
    } else if (triplePosition.classification.includes('baixa')) {
      confluencesBear.push(triplePosition.classification);
      bearScore += 7;
    }
  }

  // 7. Pressões (Alta/Baixa e Nova Alta/Nova Baixa)
  if (pressures.indecisionByConflictOrTrap) {
    conflicts.push(`Pressão com indecisão/travamento: ${pressures.summary}`);
  } else {
    if (pressures.altaDetected || pressures.novaAltaDetected) {
      confluencesBull.push(
        pressures.novaAltaDetected ? 'Pressão de Nova Alta sem travamento' : 'Pressão de Alta nos pavios',
      );
      bullScore += pressures.brokeDomainOrDefense ? 14 : 10;
    }
    if (pressures.baixaDetected || pressures.novaBaixaDetected) {
      confluencesBear.push(
        pressures.novaBaixaDetected ? 'Pressão de Nova Baixa sem travamento' : 'Pressão de Baixa nos pavios',
      );
      bearScore += pressures.brokeDomainOrDefense ? 14 : 10;
    }
  }

  // 8. Velas de Força
  if (strengthCandle.nearOppositeStrengthTrap) {
    conflicts.push(strengthCandle.note);
  } else if (strengthCandle.detected) {
    if (
      strengthCandle.kind === 'FORCA_COMPRADORA' ||
      (candleReading.direction === 'VERDE' && strengthCandle.closedBeyondRelevantPosition)
    ) {
      confluencesBull.push(`Vela de Força compradora (${strengthCandle.kind})`);
      bullScore += 15;
    } else if (
      strengthCandle.kind === 'FORCA_VENDEDORA' ||
      (candleReading.direction === 'VERMELHA' && strengthCandle.closedBeyondRelevantPosition)
    ) {
      confluencesBear.push(`Vela de Força vendedora (${strengthCandle.kind})`);
      bearScore += 15;
    }
  }

  // 9. Desinstalação e Transferência
  if (deinstallTransfer.deinstallationDetected) {
    if (deinstallTransfer.deinstallationBias === 'COMPRA') {
      confluencesBull.push(deinstallTransfer.deinstallationNote);
      bullScore += 10;
    } else if (deinstallTransfer.deinstallationBias === 'VENDA') {
      confluencesBear.push(deinstallTransfer.deinstallationNote);
      bearScore += 10;
    }
  }
  if (deinstallTransfer.transferDetected) {
    if (deinstallTransfer.transferDirection === 'COMPRADORA') {
      confluencesBull.push(deinstallTransfer.transferNote);
      bullScore += 12 + Math.min(6, deinstallTransfer.transferConfluences.length * 2);
    } else if (deinstallTransfer.transferDirection === 'VENDEDORA') {
      confluencesBear.push(deinstallTransfer.transferNote);
      bearScore += 12 + Math.min(6, deinstallTransfer.transferConfluences.length * 2);
    }
  }

  // 10. Liquidez pendente dos pavios (alvo próximo não fechado)
  const openBuyWick = pendingWickLiquidity.find((w) => w.side === 'COMPRA_PAVIO_SUP' && !w.closedByPrice);
  const openSellWick = pendingWickLiquidity.find((w) => w.side === 'VENDA_PAVIO_INF' && !w.closedByPrice);
  if (openBuyWick && openBuyWick.distanceAtr >= 0.2 && openBuyWick.distanceAtr <= 2.5) {
    confluencesBull.push(`Liquidez pendente compradora (pavio sup. em ${openBuyWick.price.toFixed(5)})`);
    bullScore += 8;
  }
  if (openSellWick && openSellWick.distanceAtr >= 0.2 && openSellWick.distanceAtr <= 2.5) {
    confluencesBear.push(`Liquidez pendente vendedora (pavio inf. em ${openSellWick.price.toFixed(5)})`);
    bearScore += 8;
  }

  // 11. Padrão de Primeiro Registo (FirstRecordEngine integrado)
  if (firstRecord.decision === 'CALL') {
    confluencesBull.push(firstRecord.decisionLabel);
    bullScore += 22;
  } else if (firstRecord.decision === 'PUT') {
    confluencesBear.push(firstRecord.decisionLabel);
    bearScore += 22;
  } else if (firstRecord.identified && firstRecord.activeRecord) {
    if (firstRecord.activeRecord.state === 'TESTADO' && firstRecord.returnAnalysis.simpleTouchOnly) {
      // Toque simples no Primeiro Registo sem confirmação não gera pontuação nem bloqueia outros sinais independentes.
    } else if (firstRecord.activeRecord.direction === 'COMPRA' && firstRecord.returnAnalysis.defenseDetected) {
      confluencesBull.push(`Defesa compradora no Primeiro Registo (${firstRecord.activeRecord.openPrice.toFixed(5)})`);
      bullScore += 8;
    } else if (firstRecord.activeRecord.direction === 'VENDA' && firstRecord.returnAnalysis.defenseDetected) {
      confluencesBear.push(`Defesa vendedora no Primeiro Registo (${firstRecord.activeRecord.openPrice.toFixed(5)})`);
      bearScore += 8;
    }
  }

  // Cycle alignment check (apenas bloqueia se houver baixa liquidez / acumulação de dojis sem rejeição)
  if (
    marketCycle === 'ACUMULADO_DOJI' &&
    !deinstallTransfer.deinstallationDetected &&
    !deinstallTransfer.transferDetected &&
    peranteLote.classification === 'NENHUM'
  ) {
    conflicts.push(`${marketCycleLabel}: excesso de dojis e indecisão sem rompimento/defesa confirmada.`);
  }

  // Simultaneous directional clash
  if (confluencesBull.length >= 2 && confluencesBear.length >= 2 && Math.abs(bullScore - bearScore) < 16) {
    conflicts.push('Confluências compradoras e vendedoras simultâneas — cenário contraditório.');
  }

  // Expiration & timing compatibility (Módulo 18 & págs. 1–5)
  if (!dataFresh) {
    conflicts.unshift('Dados de candles atrasados ou incompletos — operações bloqueadas.');
  } else if (volatilityState !== 'IDEAL') {
    conflicts.push(`Volatilidade ${volatilityState} desfavorável para leitura limpa de pavios.`);
  } else if (!expirationCompatible) {
    conflicts.push(`Expiração de ${durationMinutes}m incompatível com período gráfico de ${timeframeSeconds / 60}m.`);
  }

  const peakWindow = timeframeSeconds === 60 ? 'primeiros 15s (M1)' : 'primeiros 2m30–3m (M5)';
  const timingNote =
    marketCycle === 'CORRECAO_LATERAL' || marketCycle === 'CONSOLIDADO' || marketCycle === 'ACUMULADO_DOJI'
      ? `Ciclo lateral: priorizar abertura/pico de vela nos ${peakWindow} junto às defesas.`
      : `Ciclo ${marketCycleLabel}: entrada preferencial na abertura da próxima vela (${durationMinutes}m) se sem travamento.`;

  const preContextSide: 'CALL' | 'PUT' | 'AGUARDAR' =
    bullScore > bearScore ? 'CALL' : bearScore > bullScore ? 'PUT' : 'AGUARDAR';
  const contextWeaknessExhaustion = evaluateContextualWeaknessExhaustion({
    closedCandles,
    atr,
    marketCategory,
    commandCandleEbook,
    buyerDefenses,
    sellerDefenses,
    proposedDirection: preContextSide,
  });

  // Contextual rules: require confirmation for exhaustion/double top/bottom, reject isolated candles & tight space
  if (contextWeaknessExhaustion.doubleExtremity.detected) {
    if (contextWeaknessExhaustion.doubleExtremity.structureShiftConfirmed) {
      if (contextWeaknessExhaustion.doubleExtremity.pattern === 'FUNDO_DUPLO') {
        confluencesBull.push(contextWeaknessExhaustion.doubleExtremity.note);
        bullScore += 18;
      } else if (contextWeaknessExhaustion.doubleExtremity.pattern === 'TOPO_DUPLO') {
        confluencesBear.push(contextWeaknessExhaustion.doubleExtremity.note);
        bearScore += 18;
      }
    } else if (contextWeaknessExhaustion.doubleExtremity.stage === 'INATIVO') {
      conflicts.push(contextWeaknessExhaustion.doubleExtremity.note);
    }
  }
  if (contextWeaknessExhaustion.confirmation.confirmed) {
    if (contextWeaknessExhaustion.confirmation.direction === 'CALL') {
      confluencesBull.push(`Confirmação estrutural após fraqueza/exaustão: ${contextWeaknessExhaustion.confirmation.reasons[0] || 'força compradora'}`);
      bullScore += 14;
    } else if (contextWeaknessExhaustion.confirmation.direction === 'PUT') {
      confluencesBear.push(`Confirmação estrutural após fraqueza/exaustão: ${contextWeaknessExhaustion.confirmation.reasons[0] || 'força vendedora'}`);
      bearScore += 14;
    }
  }
  if (contextWeaknessExhaustion.classification === 'ESPAÇO_INSUFICIENTE') {
    conflicts.push(`Espaço insuficiente até à próxima zona de rejeição (${contextWeaknessExhaustion.chartContext.freeSpaceRatioAtr}x range).`);
  }

  const dominantSide: 'CALL' | 'PUT' | null =
    bullScore > bearScore ? 'CALL' : bearScore > bullScore ? 'PUT' : null;
  const dominantScore = Math.min(100, Math.max(bullScore, bearScore));
  const dominantConfluences = dominantSide === 'CALL' ? confluencesBull : confluencesBear;

  let decisionStage: EbookDecisionStage = 'AUSENCIA_OPORTUNIDADE';
  let decision: TradeDirection | 'AGUARDAR' = 'AGUARDAR';

  if (
    dataFresh &&
    expirationCompatible &&
    conflicts.length === 0 &&
    dominantSide !== null &&
    dominantConfluences.length >= 2
  ) {
    decisionStage = 'ENTRADA';
    decision = dominantSide;
  } else if (dominantConfluences.length >= 2 && conflicts.length === 0) {
    decisionStage = 'OPORTUNIDADE';
  } else if (dominantConfluences.length >= 2) {
    decisionStage = 'CONFIRMACAO';
  } else if (
    pressures.altaDetected ||
    pressures.baixaDetected ||
    doublePosition.detected ||
    triplePosition.detected ||
    deinstallTransfer.deinstallationDetected ||
    finalRateCandle.detected
  ) {
    decisionStage = 'INFORMACAO';
  }

  // Plain-Portuguese explanation (Module 20 exact style)
  let explanation = '';
  if (decision === 'CALL' || decision === 'PUT') {
    explanation = `Confluência ${decision} confirmada (${dominantScore}/100) em ${marketCycleLabel}: ${dominantConfluences.slice(0, 3).join('; ')}. Sem conflitos ou travamentos contrários. Decisão: ${decision}.`;
  } else if (conflicts.length > 0 && (pressures.altaDetected || pressures.baixaDetected)) {
    const pText = pressures.baixaDetected
      ? 'Identificada pressão de baixa. O pavio inferior ultrapassou a mínima anterior.'
      : 'Identificada pressão de alta. O pavio superior ultrapassou a máxima anterior.';
    explanation = `${pText} Entretanto, ${conflicts[0]} Decisão: AGUARDAR.`;
  } else if (dominantConfluences.length > 0) {
    explanation = `Sinal parcial (${dominantStageLabel(decisionStage)}): ${dominantConfluences[0]}. Aguardar conexão completa com lote/defesa sem contradições. Decisão: AGUARDAR.`;
  } else {
    explanation = `${conflicts[0] || 'Sem confluência suficiente entre velas fechadas, lotes e defesas.'} Decisão: AGUARDAR.`;
  }

  return {
    analyzedClosedCandlesCount: closedCandles.length,
    lastClosedCandleTime: lastClosed.from,
    formingCandleExcluded,
    marketCycle,
    marketCycleLabel,
    candleReading,
    commandCandleEbook,
    finalRateCandle,
    novaAltaBaixa,
    peranteLote,
    activeLots: lots,
    microlots,
    buyerDefenses,
    sellerDefenses,
    newPosition,
    doublePosition,
    doublePositionDetail,
    triplePosition,
    pressures,
    strengthCandle,
    deinstallTransfer,
    pendingWickLiquidity,
    firstRecord,
    confluencesBull,
    confluencesBear,
    conflicts,
    decisionStage,
    decision,
    confidenceScore: dominantScore,
    expirationCompatible,
    timingNote,
    explanation,
    contextWeaknessExhaustion,
  };
}

function dominantStageLabel(stage: EbookDecisionStage): string {
  switch (stage) {
    case 'INFORMACAO':
      return 'Informação inicial';
    case 'CONFIRMACAO':
      return 'Em confirmação';
    case 'OPORTUNIDADE':
      return 'Oportunidade em formação';
    case 'ENTRADA':
      return 'Entrada validada';
    default:
      return 'Ausência de oportunidade';
  }
}
