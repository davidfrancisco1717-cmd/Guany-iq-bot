import type {
  Candle,
  ContextWeaknessExhaustionSnapshot,
  ContextualDecisionClassification,
  EbookCommandCandleInfo,
  EbookDefenseLevel,
  MarketCategory,
} from '../../shared/types.ts';

function getCandleBody(c: Candle): number {
  return Math.abs(c.close - c.open);
}

function getCandleRange(c: Candle): number {
  return Math.max(1e-9, c.max - c.min);
}

function getUpperWick(c: Candle): number {
  return Math.max(0, c.max - Math.max(c.open, c.close));
}

function getLowerWick(c: Candle): number {
  return Math.max(0, Math.min(c.open, c.close) - c.min);
}

function detectSwings(candles: Candle[]): {
  highs: Array<{ idx: number; price: number }>;
  lows: Array<{ idx: number; price: number }>;
  trendStructure: 'HH_HL' | 'LH_LL' | 'LATERAL' | 'MISTA';
} {
  const window = candles.slice(-36);
  const highs: Array<{ idx: number; price: number }> = [];
  const lows: Array<{ idx: number; price: number }> = [];

  for (let i = 2; i < window.length - 2; i += 1) {
    const c = window[i];
    if (c.max >= window[i - 1].max && c.max >= window[i - 2].max && c.max >= window[i + 1].max && c.max >= window[i + 2].max) {
      highs.push({ idx: i, price: c.max });
    }
    if (c.min <= window[i - 1].min && c.min <= window[i - 2].min && c.min <= window[i + 1].min && c.min <= window[i + 2].min) {
      lows.push({ idx: i, price: c.min });
    }
  }

  let trendStructure: 'HH_HL' | 'LH_LL' | 'LATERAL' | 'MISTA' = 'LATERAL';
  if (highs.length >= 2 && lows.length >= 2) {
    const h1 = highs[highs.length - 2].price;
    const h2 = highs[highs.length - 1].price;
    const l1 = lows[lows.length - 2].price;
    const l2 = lows[lows.length - 1].price;
    if (h2 > h1 && l2 > l1) {
      trendStructure = 'HH_HL';
    } else if (h2 < h1 && l2 < l1) {
      trendStructure = 'LH_LL';
    } else if (Math.abs(h2 - h1) <= (h1 * 0.0012 || 1e-4) && Math.abs(l2 - l1) <= (l1 * 0.0012 || 1e-4)) {
      trendStructure = 'LATERAL';
    } else {
      trendStructure = 'MISTA';
    }
  }

  return { highs, lows, trendStructure };
}

function detectDoubleExtremity(
  candles: Candle[],
  atr: number,
  tolerance: number,
): ContextWeaknessExhaustionSnapshot['doubleExtremity'] {
  const window = candles.slice(-30);
  if (window.length < 10) {
    return {
      detected: false,
      pattern: 'NENHUM',
      stage: 'INATIVO',
      firstExtremityPrice: null,
      reactionAwayAtr: null,
      secondExtremityPrice: null,
      rejectionConfirmed: false,
      structureShiftConfirmed: false,
      note: 'Histórico insuficiente para avaliar Fundo/Topo Duplo.',
    };
  }

  const lastIdx = window.length - 1;
  const last = window[lastIdx];
  const prev = window[lastIdx - 1];
  const atrSafe = Math.max(atr, 1e-7);

  // Check Fundo Duplo (Double Bottom)
  let firstBottomIdx = -1;
  let firstBottomPrice = Infinity;
  for (let i = 2; i <= window.length - 5; i += 1) {
    if (window[i].min < firstBottomPrice) {
      firstBottomPrice = window[i].min;
      firstBottomIdx = i;
    }
  }
  if (firstBottomIdx >= 0 && firstBottomIdx <= window.length - 5) {
    const middleSlice = window.slice(firstBottomIdx + 1, window.length - 2);
    const necklinePeak = middleSlice.length > 0 ? Math.max(...middleSlice.map((c) => c.max)) : firstBottomPrice;
    const reactionAwayAtr = (necklinePeak - firstBottomPrice) / atrSafe;
    const recentLowSlice = window.slice(-3);
    const secondTestMin = Math.min(...recentLowSlice.map((c) => c.min));
    const distFromFirst = Math.abs(secondTestMin - firstBottomPrice);
    const brokeDownInvalidated = recentLowSlice.some((c) => c.close < firstBottomPrice - tolerance * 1.4);
    const testedNearFirst =
      distFromFirst <= tolerance * 2.2 ||
      (brokeDownInvalidated &&
        recentLowSlice.some((c) => c.max >= firstBottomPrice - tolerance * 1.5 && c.min <= firstBottomPrice + tolerance * 2.2));

    if (reactionAwayAtr >= 0.85 && testedNearFirst) {
      if (brokeDownInvalidated) {
        return {
          detected: true,
          pattern: 'FUNDO_DUPLO',
          stage: 'INATIVO',
          firstExtremityPrice: firstBottomPrice,
          reactionAwayAtr: Number(reactionAwayAtr.toFixed(2)),
          secondExtremityPrice: secondTestMin,
          rejectionConfirmed: false,
          structureShiftConfirmed: false,
          note: 'Fundo Duplo invalidado por rompimento real com corpo abaixo da primeira extremidade.',
        };
      }
      const lowerWick = getLowerWick(last);
      const prevLowerWick = getLowerWick(prev);
      const rejectionConfirmed =
        lowerWick >= getCandleRange(last) * 0.28 ||
        prevLowerWick >= getCandleRange(prev) * 0.3 ||
        (last.close > last.open && secondTestMin <= firstBottomPrice + tolerance * 1.8);
      const structureShiftConfirmed =
        rejectionConfirmed &&
        last.close > last.open &&
        last.close > Math.max(prev.open, prev.close) &&
        getCandleBody(last) >= atrSafe * 0.22;

      return {
        detected: true,
        pattern: 'FUNDO_DUPLO',
        stage: structureShiftConfirmed
          ? 'CONFIRMACAO_ROMPIMENTO'
          : rejectionConfirmed
            ? 'REJEICAO_ATUAL'
            : 'RETORNO_TESTE',
        firstExtremityPrice: firstBottomPrice,
        reactionAwayAtr: Number(reactionAwayAtr.toFixed(2)),
        secondExtremityPrice: secondTestMin,
        rejectionConfirmed,
        structureShiftConfirmed,
        note: structureShiftConfirmed
          ? 'Fundo Duplo confirmado: 1º fundo + afastamento real + reteste com rejeição + quebra estrutural compradora.'
          : 'Fundo Duplo em teste: aguardar confirmação estrutural compradora além da reação inicial.',
      };
    }
  }

  // Check Topo Duplo (Double Top)
  let firstTopIdx = -1;
  let firstTopPrice = -Infinity;
  for (let i = 2; i <= window.length - 5; i += 1) {
    if (window[i].max > firstTopPrice) {
      firstTopPrice = window[i].max;
      firstTopIdx = i;
    }
  }
  if (firstTopIdx >= 0 && firstTopIdx <= window.length - 5) {
    const middleSlice = window.slice(firstTopIdx + 1, window.length - 2);
    const valleyLow = middleSlice.length > 0 ? Math.min(...middleSlice.map((c) => c.min)) : firstTopPrice;
    const reactionAwayAtr = (firstTopPrice - valleyLow) / atrSafe;
    const recentHighSlice = window.slice(-3);
    const secondTestMax = Math.max(...recentHighSlice.map((c) => c.max));
    const distFromFirst = Math.abs(secondTestMax - firstTopPrice);
    const brokeUpInvalidated = recentHighSlice.some((c) => c.close > firstTopPrice + tolerance * 1.4);
    const testedNearFirst =
      distFromFirst <= tolerance * 2.2 ||
      (brokeUpInvalidated &&
        recentHighSlice.some((c) => c.min <= firstTopPrice + tolerance * 1.5 && c.max >= firstTopPrice - tolerance * 2.2));

    if (reactionAwayAtr >= 0.85 && testedNearFirst) {
      if (brokeUpInvalidated) {
        return {
          detected: true,
          pattern: 'TOPO_DUPLO',
          stage: 'INATIVO',
          firstExtremityPrice: firstTopPrice,
          reactionAwayAtr: Number(reactionAwayAtr.toFixed(2)),
          secondExtremityPrice: secondTestMax,
          rejectionConfirmed: false,
          structureShiftConfirmed: false,
          note: 'Topo Duplo invalidado por rompimento real com corpo acima da primeira extremidade.',
        };
      }
      const upperWick = getUpperWick(last);
      const prevUpperWick = getUpperWick(prev);
      const rejectionConfirmed =
        upperWick >= getCandleRange(last) * 0.28 ||
        prevUpperWick >= getCandleRange(prev) * 0.3 ||
        (last.close < last.open && secondTestMax >= firstTopPrice - tolerance * 1.8);
      const structureShiftConfirmed =
        rejectionConfirmed &&
        last.close < last.open &&
        last.close < Math.min(prev.open, prev.close) &&
        getCandleBody(last) >= atrSafe * 0.22;

      return {
        detected: true,
        pattern: 'TOPO_DUPLO',
        stage: structureShiftConfirmed
          ? 'CONFIRMACAO_ROMPIMENTO'
          : rejectionConfirmed
            ? 'REJEICAO_ATUAL'
            : 'RETORNO_TESTE',
        firstExtremityPrice: firstTopPrice,
        reactionAwayAtr: Number(reactionAwayAtr.toFixed(2)),
        secondExtremityPrice: secondTestMax,
        rejectionConfirmed,
        structureShiftConfirmed,
        note: structureShiftConfirmed
          ? 'Topo Duplo confirmado: 1º topo + afastamento real + reteste com rejeição + quebra estrutural vendedora.'
          : 'Topo Duplo em teste: aguardar confirmação estrutural vendedora além da reação inicial.',
      };
    }
  }

  return {
    detected: false,
    pattern: 'NENHUM',
    stage: 'INATIVO',
    firstExtremityPrice: null,
    reactionAwayAtr: null,
    secondExtremityPrice: null,
    rejectionConfirmed: false,
    structureShiftConfirmed: false,
    note: 'Sem Fundo Duplo ou Topo Duplo estruturado no contexto atual.',
  };
}

export function evaluateContextualWeaknessExhaustion(params: {
  closedCandles: Candle[];
  atr: number;
  marketCategory?: MarketCategory;
  commandCandleEbook?: EbookCommandCandleInfo;
  buyerDefenses?: EbookDefenseLevel[];
  sellerDefenses?: EbookDefenseLevel[];
  proposedDirection?: 'CALL' | 'PUT' | 'AGUARDAR';
}): ContextWeaknessExhaustionSnapshot {
  const {
    closedCandles,
    atr,
    marketCategory = 'MERCADO_ABERTO',
    commandCandleEbook,
    buyerDefenses = [],
    sellerDefenses = [],
    proposedDirection = 'AGUARDAR',
  } = params;

  const atrSafe = Math.max(atr, 1e-7);
  const tol = Math.max(atrSafe * 0.22, 1e-6);

  if (closedCandles.length < 12) {
    return {
      classification: 'NAO_ENTRAR',
      classificationLabel: 'NÃO ENTRAR (Contexto insuficiente)',
      marketCategory,
      chartContext: {
        trendStructure: 'LATERAL',
        dominantMovement: 'EQUILIBRIO',
        freeSpaceStatus: 'ESPAÇO_INSUFICIENTE',
        freeSpaceRatioAtr: 0,
        nearestOpposingZonePrice: null,
        isolatedSingleCandleRejected: false,
        notes: ['Histórico mínimo de velas fechadas não atingido para contexto.'],
      },
      weakness: {
        detected: false,
        side: 'NENHUM',
        decreasingBodyCount: 0,
        upperRejectionCount: 0,
        lowerRejectionCount: 0,
        failedContinuation: false,
        postCommandShift: false,
        reasons: [],
      },
      exhaustion: {
        probable: false,
        side: 'NENHUM',
        consecutiveLegCount: 0,
        stretchedWithoutProgress: false,
        reasons: [],
      },
      confirmation: {
        confirmed: false,
        direction: 'NENHUM',
        opposingPressure: false,
        structureShift: false,
        newPricePosition: false,
        continuationAfterRejection: false,
        reasons: [],
      },
      doubleExtremity: {
        detected: false,
        pattern: 'NENHUM',
        stage: 'INATIVO',
        firstExtremityPrice: null,
        reactionAwayAtr: null,
        secondExtremityPrice: null,
        rejectionConfirmed: false,
        structureShiftConfirmed: false,
        note: 'Sem dados suficientes.',
      },
      validationStatus: 'EXPERIMENTAL',
      summary: 'NÃO ENTRAR: contexto insuficiente de velas fechadas.',
    };
  }

  const last = closedCandles[closedCandles.length - 1];
  const prev = closedCandles[closedCandles.length - 2];
  const prev2 = closedCandles[closedCandles.length - 3];

  const swings = detectSwings(closedCandles);
  const legSlice = closedCandles.slice(-8);
  const netMove = last.close - legSlice[0].open;
  const dominantMovement: 'ALTA' | 'BAIXA' | 'EQUILIBRIO' =
    netMove > atrSafe * 0.45 ? 'ALTA' : netMove < -atrSafe * 0.45 ? 'BAIXA' : 'EQUILIBRIO';

  // Detect consecutive same-side leg ending on last or prev
  const recent7 = closedCandles.slice(-7);
  const inspectLegSide = (side: 'COMPRA' | 'VENDA'): {
    legCount: number;
    decreasingBodyCount: number;
    stretched: boolean;
  } => {
    let legCount = 0;
    const legCandles: Candle[] = [];
    // Allow final candle to be opposing confirmation if prior leg was stretched
    const startIdx =
      (side === 'COMPRA' && last.close < last.open) || (side === 'VENDA' && last.close > last.open)
        ? recent7.length - 2
        : recent7.length - 1;
    for (let i = startIdx; i >= 0; i -= 1) {
      const c = recent7[i];
      const match = side === 'COMPRA' ? c.close > c.open : c.close < c.open;
      if (!match) break;
      legCount += 1;
      legCandles.unshift(c);
    }
    let decreasingBodyCount = 0;
    for (let i = 1; i < legCandles.length; i += 1) {
      if (getCandleBody(legCandles[i]) < getCandleBody(legCandles[i - 1]) * 0.85) {
        decreasingBodyCount += 1;
      }
    }
    const legSpan =
      legCandles.length >= 2
        ? Math.abs(legCandles[legCandles.length - 1].close - legCandles[0].open)
        : 0;
    const stretched =
      (legCount >= 4 && decreasingBodyCount >= 1) ||
      (legCount >= 3 && legSpan >= atrSafe * 2.1 && decreasingBodyCount >= 1);
    return { legCount, decreasingBodyCount, stretched };
  };

  const buyLeg = inspectLegSide('COMPRA');
  const sellLeg = inspectLegSide('VENDA');

  const last4 = closedCandles.slice(-4);
  const upperRejectionCount = last4.filter((c) => getUpperWick(c) >= getCandleRange(c) * 0.34).length;
  const lowerRejectionCount = last4.filter((c) => getLowerWick(c) >= getCandleRange(c) * 0.34).length;

  // Post-command candle loss of strength / failed continuation
  const postCommandShift =
    Boolean(commandCandleEbook?.detected && commandCandleEbook.candleTime === prev.from) &&
    ((commandCandleEbook?.direction === 'ALTA' && (last.close < prev.close || getUpperWick(last) > getCandleBody(last))) ||
      (commandCandleEbook?.direction === 'BAIXA' && (last.close > prev.close || getLowerWick(last) > getCandleBody(last))));

  const failedContinuationBuy =
    prev.close > prev.open &&
    last.max > prev.max &&
    last.close <= prev.close + tol * 0.25 &&
    getUpperWick(last) >= getCandleRange(last) * 0.32;
  const failedContinuationSell =
    prev.close < prev.open &&
    last.min < prev.min &&
    last.close >= prev.close - tol * 0.25 &&
    getLowerWick(last) >= getCandleRange(last) * 0.32;

  let weaknessSide: 'COMPRA' | 'VENDA' | 'NENHUM' = 'NENHUM';
  const weaknessReasons: string[] = [];
  if (buyLeg.decreasingBodyCount >= 2 || upperRejectionCount >= 2 || failedContinuationBuy || (postCommandShift && commandCandleEbook?.direction === 'ALTA')) {
    weaknessSide = 'COMPRA';
    if (buyLeg.decreasingBodyCount >= 2) weaknessReasons.push('Sequência compradora com corpos progressivamente menores.');
    if (upperRejectionCount >= 2) weaknessReasons.push('Rejeições repetidas nas extremidades superiores.');
    if (failedContinuationBuy) weaknessReasons.push('Falha de continuidade acima da máxima anterior.');
    if (postCommandShift && commandCandleEbook?.direction === 'ALTA') weaknessReasons.push('Mudança de comportamento após Vela de Comando de alta.');
  } else if (sellLeg.decreasingBodyCount >= 2 || lowerRejectionCount >= 2 || failedContinuationSell || (postCommandShift && commandCandleEbook?.direction === 'BAIXA')) {
    weaknessSide = 'VENDA';
    if (sellLeg.decreasingBodyCount >= 2) weaknessReasons.push('Sequência vendedora com corpos progressivamente menores.');
    if (lowerRejectionCount >= 2) weaknessReasons.push('Rejeições repetidas nas extremidades inferiores.');
    if (failedContinuationSell) weaknessReasons.push('Falha de continuidade abaixo da mínima anterior.');
    if (postCommandShift && commandCandleEbook?.direction === 'BAIXA') weaknessReasons.push('Mudança de comportamento após Vela de Comando de baixa.');
  }
  const weaknessDetected = weaknessSide !== 'NENHUM';

  // Exhaustion hypothesis (never direct entry without opposite confirmation)
  let exhaustionSide: 'COMPRA' | 'VENDA' | 'NENHUM' = 'NENHUM';
  const exhaustionReasons: string[] = [];
  if (buyLeg.stretched) {
    exhaustionSide = 'COMPRA';
    exhaustionReasons.push(`Movimento comprador esticado (${buyLeg.legCount} velas) com perda de progresso.`);
  } else if (sellLeg.stretched) {
    exhaustionSide = 'VENDA';
    exhaustionReasons.push(`Movimento vendedor esticado (${sellLeg.legCount} velas) com perda de progresso.`);
  }
  const exhaustionProbable = exhaustionSide !== 'NENHUM';

  // Double Bottom / Double Top validation
  const doubleExtremity = detectDoubleExtremity(closedCandles, atrSafe, tol);

  // Structural Confirmation Criteria (requires opposing force / structure break / new price position / continuation after rejection)
  const lastBody = getCandleBody(last);
  const bullOpposing =
    last.close > last.open &&
    lastBody >= atrSafe * 0.28 &&
    (last.close > prev.max || (prev.close < prev.open && last.close > prev.open));
  const bearOpposing =
    last.close < last.open &&
    lastBody >= atrSafe * 0.28 &&
    (last.close < prev.min || (prev.close > prev.open && last.close < prev.open));

  const bullStructureShift = last.close > Math.max(prev.max, prev2.open) && last.close > last.open;
  const bearStructureShift = last.close < Math.min(prev.min, prev2.open) && last.close < last.open;
  const bullContinuationAfterRej =
    getLowerWick(prev) >= getCandleRange(prev) * 0.32 && last.close > prev.close && last.close > last.open;
  const bearContinuationAfterRej =
    getUpperWick(prev) >= getCandleRange(prev) * 0.32 && last.close < prev.close && last.close < last.open;

  let confirmedDir: 'CALL' | 'PUT' | 'NENHUM' = 'NENHUM';
  const confReasons: string[] = [];
  if (
    (weaknessSide === 'VENDA' || exhaustionSide === 'VENDA' || (doubleExtremity.pattern === 'FUNDO_DUPLO' && doubleExtremity.rejectionConfirmed)) &&
    (bullOpposing || bullStructureShift || bullContinuationAfterRej || doubleExtremity.structureShiftConfirmed)
  ) {
    confirmedDir = 'CALL';
    if (bullOpposing) confReasons.push('Pressão compradora contrária confirmada em vela fechada.');
    if (bullStructureShift) confReasons.push('Quebra de microestrutura / nova posição compradora.');
    if (bullContinuationAfterRej) confReasons.push('Continuação após rejeição na extremidade inferior.');
  } else if (
    (weaknessSide === 'COMPRA' || exhaustionSide === 'COMPRA' || (doubleExtremity.pattern === 'TOPO_DUPLO' && doubleExtremity.rejectionConfirmed)) &&
    (bearOpposing || bearStructureShift || bearContinuationAfterRej || doubleExtremity.structureShiftConfirmed)
  ) {
    confirmedDir = 'PUT';
    if (bearOpposing) confReasons.push('Pressão vendedora contrária confirmada em vela fechada.');
    if (bearStructureShift) confReasons.push('Quebra de microestrutura / nova posição vendedora.');
    if (bearContinuationAfterRej) confReasons.push('Continuação após rejeição na extremidade superior.');
  }

  const evalDir: 'CALL' | 'PUT' | null =
    proposedDirection === 'CALL' || proposedDirection === 'PUT'
      ? proposedDirection
      : confirmedDir !== 'NENHUM'
        ? confirmedDir
        : dominantMovement === 'ALTA'
          ? 'CALL'
          : dominantMovement === 'BAIXA'
            ? 'PUT'
            : null;

  // Compute Free Space to nearest opposing rejection zone
  let nearestOpposingZonePrice: number | null = null;
  let minZoneDist = Infinity;
  if (evalDir === 'CALL') {
    const candidates = [
      ...sellerDefenses.filter((d) => !d.expired).map((d) => d.extremePrice),
      ...swings.highs.map((h) => h.price),
    ].filter((p) => p > last.close);
    for (const p of candidates) {
      const dist = p - last.close;
      if (dist < minZoneDist) {
        minZoneDist = dist;
        nearestOpposingZonePrice = p;
      }
    }
  } else if (evalDir === 'PUT') {
    const candidates = [
      ...buyerDefenses.filter((d) => !d.expired).map((d) => d.extremePrice),
      ...swings.lows.map((l) => l.price),
    ].filter((p) => p < last.close);
    for (const p of candidates) {
      const dist = last.close - p;
      if (dist < minZoneDist) {
        minZoneDist = dist;
        nearestOpposingZonePrice = p;
      }
    }
  }

  const freeSpaceRatioAtr = Number.isFinite(minZoneDist) ? Number((minZoneDist / atrSafe).toFixed(2)) : 3.5;
  const freeSpaceStatus: 'ESPAÇO_LIVRE' | 'ESPAÇO_INSUFICIENTE' | 'ZONA_PROXIMA' =
    freeSpaceRatioAtr < 0.72
      ? 'ESPAÇO_INSUFICIENTE'
      : freeSpaceRatioAtr < 1.25
        ? 'ZONA_PROXIMA'
        : 'ESPAÇO_LIVRE';

  // Reject isolated single candle without multi-candle structure or defense/swing context
  const hasPrevSupportContext =
    Math.abs(last.close - prev.close) > atrSafe * 0.1 ||
    weaknessDetected ||
    doubleExtremity.detected ||
    swings.highs.length > 0 ||
    swings.lows.length > 0;
  const isolatedSingleCandleRejected =
    !hasPrevSupportContext ||
    (lastBody > atrSafe * 1.4 && getCandleBody(prev) < atrSafe * 0.25 && !bullStructureShift && !bearStructureShift);

  let classification: ContextualDecisionClassification = 'NAO_ENTRAR';
  let classificationLabel = 'NÃO ENTRAR';
  if (doubleExtremity.stage === 'INATIVO' && doubleExtremity.detected) {
    classification = 'ESTRUTURA_INVALIDADA';
    classificationLabel = 'ESTRUTURA INVALIDADA';
  } else if (freeSpaceStatus === 'ESPAÇO_INSUFICIENTE' && evalDir !== null) {
    classification = 'ESPAÇO_INSUFICIENTE';
    classificationLabel = 'ESPAÇO INSUFICIENTE';
  } else if (isolatedSingleCandleRejected) {
    classification = 'NAO_ENTRAR';
    classificationLabel = 'NÃO ENTRAR (Vela isolada)';
  } else if (confirmedDir !== 'NENHUM') {
    classification = 'CONFIRMACAO_IDENTIFICADA';
    classificationLabel = `CONFIRMAÇÃO IDENTIFICADA (${confirmedDir})`;
  } else if (exhaustionProbable) {
    classification = 'EXAUSTAO_PROVAVEL';
    classificationLabel = 'EXAUSTÃO PROVÁVEL (Aguardar confirmação)';
  } else if (weaknessDetected) {
    classification = 'FRAQUEZA_IDENTIFICADA';
    classificationLabel = 'FRAQUEZA IDENTIFICADA (Aguardar confirmação)';
  } else if (dominantMovement !== 'EQUILIBRIO' && freeSpaceStatus === 'ESPAÇO_LIVRE') {
    classification = 'CONTEXTO_FAVORAVEL';
    classificationLabel = 'CONTEXTO FAVORÁVEL';
  }

  const notes: string[] = [
    `Estrutura geral: ${swings.trendStructure} (${dominantMovement})`,
    `Espaço livre: ${freeSpaceStatus} (${freeSpaceRatioAtr}x range)`,
  ];
  if (doubleExtremity.detected) notes.push(doubleExtremity.note);

  return {
    classification,
    classificationLabel,
    marketCategory,
    chartContext: {
      trendStructure: swings.trendStructure,
      dominantMovement,
      freeSpaceStatus,
      freeSpaceRatioAtr,
      nearestOpposingZonePrice,
      isolatedSingleCandleRejected,
      notes,
    },
    weakness: {
      detected: weaknessDetected,
      side: weaknessSide,
      decreasingBodyCount: weaknessSide === 'COMPRA' ? buyLeg.decreasingBodyCount : weaknessSide === 'VENDA' ? sellLeg.decreasingBodyCount : 0,
      upperRejectionCount,
      lowerRejectionCount,
      failedContinuation: failedContinuationBuy || failedContinuationSell,
      postCommandShift,
      reasons: weaknessReasons,
    },
    exhaustion: {
      probable: exhaustionProbable,
      side: exhaustionSide,
      consecutiveLegCount: exhaustionSide === 'COMPRA' ? buyLeg.legCount : exhaustionSide === 'VENDA' ? sellLeg.legCount : 0,
      stretchedWithoutProgress: buyLeg.stretched || sellLeg.stretched,
      reasons: exhaustionReasons,
    },
    confirmation: {
      confirmed: confirmedDir !== 'NENHUM',
      direction: confirmedDir,
      opposingPressure: confirmedDir === 'CALL' ? bullOpposing : confirmedDir === 'PUT' ? bearOpposing : false,
      structureShift: confirmedDir === 'CALL' ? bullStructureShift : confirmedDir === 'PUT' ? bearStructureShift : false,
      newPricePosition: confirmedDir === 'CALL' ? last.close > prev.close : confirmedDir === 'PUT' ? last.close < prev.close : false,
      continuationAfterRejection:
        confirmedDir === 'CALL' ? bullContinuationAfterRej : confirmedDir === 'PUT' ? bearContinuationAfterRej : false,
      reasons: confReasons,
    },
    doubleExtremity,
    validationStatus: 'EXPERIMENTAL',
    summary: `${classificationLabel} · ${notes[0]} · ${notes[1]}`,
  };
}
