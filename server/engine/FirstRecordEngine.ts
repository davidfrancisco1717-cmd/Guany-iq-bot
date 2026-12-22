import type {
  Candle,
  EbookCandleReading,
  EbookCommandCandleInfo,
  EbookDefenseLevel,
  EbookDeinstallTransferInfo,
  EbookFinalRateCandleInfo,
  EbookLotSegment,
  EbookMultiPositionInfo,
  EbookNewPositionInfo,
  EbookNovaAltaBaixaInfo,
  EbookPeranteLoteInfo,
  EbookPressureInfo,
  EbookStrengthCandleInfo,
  FirstRecordItem,
  FirstRecordReturnAnalysis,
  FirstRecordSnapshot,
  PendingWickLiquidityItem,
  TradeDirection,
} from '../../shared/types.ts';

function getDirection(c: Candle, dojiTol: number): 'VERDE' | 'VERMELHA' | 'DOJI' {
  const diff = c.close - c.open;
  if (Math.abs(diff) <= dojiTol) return 'DOJI';
  return diff > 0 ? 'VERDE' : 'VERMELHA';
}

function findPriorDirectional(
  candles: Candle[],
  index: number,
  dojiTol: number,
): 'VERDE' | 'VERMELHA' | null {
  for (let k = index - 1; k >= Math.max(0, index - 2); k--) {
    const dir = getDirection(candles[k], dojiTol);
    if (dir !== 'DOJI') return dir;
  }
  return null;
}

function fmt(val: number): string {
  return val < 5 ? val.toFixed(5) : val < 200 ? val.toFixed(3) : val.toFixed(2);
}

/**
 * Etapa 1: Identificação do Primeiro Registo (apenas candles fechados).
 * Considera Cenário A (Reversão com pavio) e Cenário B (Reversão sem pavio acompanhada na construção do lote).
 */
export function identifyFirstRecords(
  closedCandles: Candle[],
  atr: number,
): {
  activeRecord: FirstRecordItem | null;
  historicalRecords: FirstRecordItem[];
  statusLabel: string;
} {
  if (closedCandles.length < 5) {
    return {
      activeRecord: null,
      historicalRecords: [],
      statusLabel: 'Primeiro Registo não confirmado',
    };
  }

  const window = closedCandles.slice(-50);
  const safeAtr = Math.max(atr, 1e-6);
  const dojiTol = Math.max(safeAtr * 0.04, 1e-7);
  const wickTol = Math.max(safeAtr * 0.05, 1e-7);
  const moveTol = Math.max(safeAtr * 0.25, 1e-6);
  const touchTol = Math.max(safeAtr * 0.12, 1e-6);
  const breakTol = Math.max(safeAtr * 0.06, 1e-7);

  const detected: Array<FirstRecordItem & { brokenAtIdx: number | null; testedAtIdx: number | null }> = [];
  const lastPrice = window[window.length - 1].close;

  for (let i = 1; i < window.length; i++) {
    const c = window[i];
    const dir = getDirection(c, dojiTol);
    if (dir === 'DOJI') continue;

    const prevDir = findPriorDirectional(window, i, dojiTol);
    if (!prevDir || prevDir === dir) continue;

    const recordDir: 'COMPRA' | 'VENDA' = dir === 'VERDE' ? 'COMPRA' : 'VENDA';
    const openPrice = c.open;

    // Cenário A: Reversão com pavio de defesa na própria vela de reversão
    const reversalWickSize =
      recordDir === 'COMPRA' ? Math.max(0, c.open - c.min) : Math.max(0, c.max - c.open);

    let scenario: 'REVERSAO_COM_PAVIO' | 'REVERSAO_SEM_PAVIO' = 'REVERSAO_COM_PAVIO';
    let confirmed = false;
    let wickCandleIdx: number | null = null;
    let regionLow = openPrice;
    let regionHigh = openPrice;

    if (reversalWickSize > wickTol) {
      scenario = 'REVERSAO_COM_PAVIO';
      confirmed = true;
      wickCandleIdx = i;
      if (recordDir === 'COMPRA') {
        regionLow = c.min;
        regionHigh = openPrice;
      } else {
        regionLow = openPrice;
        regionHigh = c.max;
      }
    } else {
      // Cenário B: Reversão fechou sem pavio contrário — acompanhar construção do lote nas velas seguintes
      scenario = 'REVERSAO_SEM_PAVIO';
      for (let j = i + 1; j < window.length; j++) {
        const nextC = window[j];
        const nextDir = getDirection(nextC, dojiTol);
        if (nextDir !== 'DOJI' && nextDir !== dir) {
          // Lote encerrou por reversão contrária antes de formar o Primeiro Registo
          break;
        }
        const lotWickSize =
          recordDir === 'COMPRA'
            ? Math.max(0, Math.min(nextC.open, nextC.close) - nextC.min)
            : Math.max(0, nextC.max - Math.max(nextC.open, nextC.close));

        if (lotWickSize > wickTol) {
          confirmed = true;
          wickCandleIdx = j;
          if (recordDir === 'COMPRA') {
            regionLow = Math.min(openPrice, nextC.min);
            regionHigh = Math.max(openPrice, Math.min(nextC.open, nextC.close));
          } else {
            regionLow = Math.min(openPrice, Math.max(nextC.open, nextC.close));
            regionHigh = Math.max(openPrice, nextC.max);
          }
          break;
        }
      }
    }

    // Avaliar ciclo de vida (EM_FORMACAO, CONFIRMADO, TESTADO, ROMPIDO) até ao último candle fechado
    let state: FirstRecordItem['state'] = confirmed ? 'CONFIRMADO' : 'EM_FORMACAO';
    let brokenAtIdx: number | null = null;
    let testedAtIdx: number | null = null;

    if (confirmed && wickCandleIdx !== null) {
      let movedAway = false;
      let tested = false;
      let broken = false;

      for (let k = wickCandleIdx + 1; k < window.length; k++) {
        const ck = window[k];
        if (recordDir === 'COMPRA') {
          if (ck.close < regionLow - breakTol) {
            broken = true;
            brokenAtIdx = k;
            break;
          }
          if (ck.max >= regionHigh + moveTol || ck.close >= regionHigh + moveTol * 0.7) {
            movedAway = true;
          }
          if (movedAway && ck.min <= regionHigh + touchTol) {
            tested = true;
            testedAtIdx = k;
          }
        } else {
          if (ck.close > regionHigh + breakTol) {
            broken = true;
            brokenAtIdx = k;
            break;
          }
          if (ck.min <= regionLow - moveTol || ck.close <= regionLow - moveTol * 0.7) {
            movedAway = true;
          }
          if (movedAway && ck.max >= regionLow - touchTol) {
            tested = true;
            testedAtIdx = k;
          }
        }
      }

      if (broken) state = 'ROMPIDO';
      else if (tested) state = 'TESTADO';
      else state = 'CONFIRMADO';
    }

    detected.push({
      id: `fr-${recordDir}-${c.from}`,
      direction: recordDir,
      scenario,
      state,
      confirmed,
      openPrice,
      regionLow,
      regionHigh,
      formationCandleTime: c.from,
      wickCandleTime: wickCandleIdx !== null ? window[wickCandleIdx].from : null,
      candlesSinceFormation: window.length - 1 - i,
      brokenAtIdx,
      testedAtIdx,
    });
  }

  if (detected.length === 0) {
    return {
      activeRecord: null,
      historicalRecords: [],
      statusLabel: 'Primeiro Registo não confirmado',
    };
  }

  // Prioridade de seleção do Primeiro Registo ativo:
  // 1) Registo TESTADO recentemente (não rompido) próximo do preço atual
  // 2) Registo recém-ROMPIDO no último candle fechado (para alertar invalidação imediata)
  // 3) Registo não rompido mais recente (CONFIRMADO ou EM_FORMACAO)
  const testedNearby = detected.filter(
    (r) =>
      r.confirmed &&
      r.state === 'TESTADO' &&
      r.testedAtIdx !== null &&
      r.testedAtIdx >= window.length - 3 &&
      Math.abs(lastPrice - (r.regionLow + r.regionHigh) / 2) <= safeAtr * 2.5,
  );
  const brokenNow = detected.filter(
    (r) => r.state === 'ROMPIDO' && r.brokenAtIdx === window.length - 1 && r.candlesSinceFormation <= 18,
  );
  const recentNonBroken = detected.filter((r) => r.state !== 'ROMPIDO' && r.candlesSinceFormation <= 25);

  const chosen =
    testedNearby.length > 0
      ? testedNearby[testedNearby.length - 1]
      : brokenNow.length > 0
      ? brokenNow[brokenNow.length - 1]
      : recentNonBroken.length > 0
      ? recentNonBroken[recentNonBroken.length - 1]
      : detected[detected.length - 1];

  const stripMeta = ({ brokenAtIdx: _b, testedAtIdx: _t, ...item }: (typeof detected)[number]): FirstRecordItem => item;
  const activeRecord = stripMeta(chosen);
  const historicalRecords = detected.map(stripMeta);

  const statusLabel = activeRecord.confirmed
    ? activeRecord.direction === 'COMPRA'
      ? 'Primeiro Registo de Compra'
      : 'Primeiro Registo de Venda'
    : 'Primeiro Registo não confirmado';

  return {
    activeRecord,
    historicalRecords,
    statusLabel,
  };
}

/**
 * Etapa 2: Marcação no gráfico (preserva registos históricos para não desaparecerem em novas velas).
 */
export function markFirstRecordOnChart(records: FirstRecordItem[]): FirstRecordItem[] {
  return [...records].sort((a, b) => a.formationCandleTime - b.formationCandleTime).slice(-12);
}

/**
 * Etapa 3: Acompanhamento do afastamento e regresso do preço à região marcada (7 verificações).
 */
export function trackPriceReturnToFirstRecord(
  record: FirstRecordItem | null,
  closedCandles: Candle[],
  atr: number,
): FirstRecordReturnAnalysis {
  if (!record || closedCandles.length < 2) {
    return {
      movedAway: false,
      returnedToRegion: false,
      returnMoveDirection: 'NENHUM',
      trappedInRegion: false,
      defenseDetected: false,
      brokenRegion: false,
      recoveryOrContinuation: false,
      oppositeStrengthLost: false,
      simpleTouchOnly: false,
      distanceToRegionPrice: 0,
      distanceToRegionAtr: 0,
      summary: 'Sem Primeiro Registo ativo para acompanhar o regresso do preço.',
    };
  }

  const last = closedCandles[closedCandles.length - 1];
  const prev = closedCandles[closedCandles.length - 2];
  const safeAtr = Math.max(atr, 1e-6);
  const dojiTol = Math.max(safeAtr * 0.04, 1e-7);
  const moveTol = Math.max(safeAtr * 0.25, 1e-6);
  const touchTol = Math.max(safeAtr * 0.12, 1e-6);
  const trapTol = Math.max(safeAtr * 0.12, 1e-6);
  const breakTol = Math.max(safeAtr * 0.06, 1e-7);
  const wickRejectTol = Math.max(safeAtr * 0.08, 1e-7);

  const distPrice =
    last.close > record.regionHigh
      ? last.close - record.regionHigh
      : last.close < record.regionLow
      ? record.regionLow - last.close
      : 0;
  const distAtr = Number((distPrice / safeAtr).toFixed(2));

  if (!record.confirmed) {
    return {
      movedAway: false,
      returnedToRegion: false,
      returnMoveDirection: 'NENHUM',
      trappedInRegion: false,
      defenseDetected: false,
      brokenRegion: false,
      recoveryOrContinuation: false,
      oppositeStrengthLost: false,
      simpleTouchOnly: false,
      distanceToRegionPrice: Number(distPrice.toFixed(6)),
      distanceToRegionAtr: distAtr,
      summary: 'Primeiro Registo em formação/incompleto sem região de pavio confirmada.',
    };
  }

  const refTime = record.wickCandleTime ?? record.formationCandleTime;
  const after = closedCandles.filter((c) => c.from > refTime);

  if (after.length === 0) {
    return {
      movedAway: false,
      returnedToRegion: false,
      returnMoveDirection: 'NENHUM',
      trappedInRegion: false,
      defenseDetected: false,
      brokenRegion: false,
      recoveryOrContinuation: false,
      oppositeStrengthLost: false,
      simpleTouchOnly: false,
      distanceToRegionPrice: Number(distPrice.toFixed(6)),
      distanceToRegionAtr: distAtr,
      summary: 'Primeiro Registo recém-confirmado; a aguardar afastamento do preço.',
    };
  }

  let movedAway = false;
  let awayIdx = -1;
  for (let i = 0; i < after.length; i++) {
    const c = after[i];
    if (record.direction === 'COMPRA') {
      if (c.max >= record.regionHigh + moveTol || c.close >= record.regionHigh + moveTol * 0.7) {
        movedAway = true;
        awayIdx = i;
        break;
      }
    } else {
      if (c.min <= record.regionLow - moveTol || c.close <= record.regionLow - moveTol * 0.7) {
        movedAway = true;
        awayIdx = i;
        break;
      }
    }
  }

  let returnedToRegion = false;
  let returnStartIdx = -1;
  let brokenRegion = record.state === 'ROMPIDO';

  if (movedAway && awayIdx >= 0) {
    for (let i = awayIdx + 1; i < after.length; i++) {
      const c = after[i];
      if (record.direction === 'COMPRA') {
        if (c.close < record.regionLow - breakTol) {
          brokenRegion = true;
        }
        if (c.min <= record.regionHigh + touchTol) {
          returnedToRegion = true;
          if (returnStartIdx === -1) returnStartIdx = i;
        }
      } else {
        if (c.close > record.regionHigh + breakTol) {
          brokenRegion = true;
        }
        if (c.max >= record.regionLow - touchTol) {
          returnedToRegion = true;
          if (returnStartIdx === -1) returnStartIdx = i;
        }
      }
    }
  } else {
    // Mesmo antes de afastamento amplo, verificar rompimento direto
    for (const c of after) {
      if (
        (record.direction === 'COMPRA' && c.close < record.regionLow - breakTol) ||
        (record.direction === 'VENDA' && c.close > record.regionHigh + breakTol)
      ) {
        brokenRegion = true;
        break;
      }
    }
  }

  // Analisar natureza do movimento de regresso
  let returnMoveDirection: FirstRecordReturnAnalysis['returnMoveDirection'] = 'NENHUM';
  const returnLeg =
    returnedToRegion && returnStartIdx >= 0 ? after.slice(Math.max(awayIdx + 1, returnStartIdx - 1)) : [];

  if (returnLeg.length > 0) {
    const bullCount = returnLeg.filter((c) => getDirection(c, dojiTol) === 'VERDE').length;
    const bearCount = returnLeg.filter((c) => getDirection(c, dojiTol) === 'VERMELHA').length;
    if (bearCount > bullCount) returnMoveDirection = 'MOVIMENTO_VENDEDOR';
    else if (bullCount > bearCount) returnMoveDirection = 'MOVIMENTO_COMPRADOR';
    else returnMoveDirection = 'MISTO';
  }

  const trappedInRegion =
    Math.abs(last.close - record.openPrice) <= trapTol ||
    Math.abs(last.close - record.regionLow) <= trapTol ||
    Math.abs(last.close - record.regionHigh) <= trapTol;

  // Defesa da posição original & perda de força oposta & recuperação
  let defenseDetected = false;
  let oppositeStrengthLost = false;
  let recoveryOrContinuation = false;

  if (returnedToRegion && !brokenRegion && returnLeg.length > 0) {
    const lastDir = getDirection(last, dojiTol);
    const prevDir = getDirection(prev, dojiTol);
    const lastLowerWick = Math.min(last.open, last.close) - last.min;
    const lastUpperWick = last.max - Math.max(last.open, last.close);
    const prevLowerWick = Math.min(prev.open, prev.close) - prev.min;
    const prevUpperWick = prev.max - Math.max(prev.open, prev.close);

    if (record.direction === 'COMPRA') {
      const testedInRecent =
        last.min <= record.regionHigh + touchTol || prev.min <= record.regionHigh + touchTol;
      const heldAboveLow = last.close >= record.regionLow && prev.close >= record.regionLow;
      const hasBullRejection =
        (testedInRecent && lastLowerWick > wickRejectTol) ||
        (prev.min <= record.regionHigh + touchTol && prevLowerWick > wickRejectTol);
      defenseDetected = Boolean(testedInRecent && heldAboveLow && (hasBullRejection || lastDir === 'VERDE'));

      const sellers = returnLeg.filter((c) => c.close < c.open);
      const lastSeller = sellers[sellers.length - 1];
      const prevSeller = sellers.length >= 2 ? sellers[sellers.length - 2] : null;
      const smallerSellerBody =
        lastSeller && prevSeller
          ? Math.abs(lastSeller.close - lastSeller.open) < Math.abs(prevSeller.close - prevSeller.open)
          : false;
      oppositeStrengthLost = Boolean(
        lastDir === 'VERDE' ||
          smallerSellerBody ||
          (lastSeller && Math.min(lastSeller.open, lastSeller.close) - lastSeller.min > wickRejectTol),
      );

      recoveryOrContinuation = Boolean(
        lastDir === 'VERDE' &&
          last.close > record.openPrice &&
          (last.close >= record.regionHigh || (prevDir === 'VERMELHA' && last.close > (prev.open + prev.close) / 2)),
      );
    } else {
      const testedInRecent =
        last.max >= record.regionLow - touchTol || prev.max >= record.regionLow - touchTol;
      const heldBelowHigh = last.close <= record.regionHigh && prev.close <= record.regionHigh;
      const hasBearRejection =
        (testedInRecent && lastUpperWick > wickRejectTol) ||
        (prev.max >= record.regionLow - touchTol && prevUpperWick > wickRejectTol);
      defenseDetected = Boolean(testedInRecent && heldBelowHigh && (hasBearRejection || lastDir === 'VERMELHA'));

      const buyers = returnLeg.filter((c) => c.close > c.open);
      const lastBuyer = buyers[buyers.length - 1];
      const prevBuyer = buyers.length >= 2 ? buyers[buyers.length - 2] : null;
      const smallerBuyerBody =
        lastBuyer && prevBuyer
          ? Math.abs(lastBuyer.close - lastBuyer.open) < Math.abs(prevBuyer.close - prevBuyer.open)
          : false;
      oppositeStrengthLost = Boolean(
        lastDir === 'VERMELHA' ||
          smallerBuyerBody ||
          (lastBuyer && lastBuyer.max - Math.max(lastBuyer.open, lastBuyer.close) > wickRejectTol),
      );

      recoveryOrContinuation = Boolean(
        lastDir === 'VERMELHA' &&
          last.close < record.openPrice &&
          (last.close <= record.regionLow || (prevDir === 'VERDE' && last.close < (prev.open + prev.close) / 2)),
      );
    }
  }

  const simpleTouchOnly = Boolean(
    returnedToRegion && !brokenRegion && (!defenseDetected || !recoveryOrContinuation),
  );

  let summary = '';
  if (brokenRegion) {
    summary = `Região do Primeiro Registo (${fmt(record.regionLow)}–${fmt(record.regionHigh)}) foi rompida por fechamento de corpo.`;
  } else if (!movedAway) {
    summary = 'Preço ainda não se afastou suficientemente da região marcada.';
  } else if (!returnedToRegion) {
    summary = `Preço afastou-se e encontra-se a ${distAtr.toFixed(2)}x range da região sem regresso até ao momento.`;
  } else if (simpleTouchOnly) {
    summary = 'Regresso identificado à região do Primeiro Registo, porém apenas por toque sem confirmação completa de defesa e recuperação.';
  } else {
    summary = `Regresso confirmado (${returnMoveDirection}) com defesa da posição original e recuperação ativa em ${fmt(record.openPrice)}.`;
  }

  return {
    movedAway,
    returnedToRegion,
    returnMoveDirection,
    trappedInRegion,
    defenseDetected,
    brokenRegion,
    recoveryOrContinuation,
    oppositeStrengthLost,
    simpleTouchOnly,
    distanceToRegionPrice: Number(distPrice.toFixed(6)),
    distanceToRegionAtr: distAtr,
    summary,
  };
}

export interface LogicContextForFirstRecord {
  lastClosedCandleTime: number;
  candleReading: EbookCandleReading;
  commandCandleEbook: EbookCommandCandleInfo;
  finalRateCandle: EbookFinalRateCandleInfo;
  novaAltaBaixa: EbookNovaAltaBaixaInfo;
  peranteLote: EbookPeranteLoteInfo;
  activeLots: EbookLotSegment[];
  microlots: EbookLotSegment[];
  buyerDefenses: EbookDefenseLevel[];
  sellerDefenses: EbookDefenseLevel[];
  newPosition: EbookNewPositionInfo;
  doublePosition: EbookMultiPositionInfo;
  triplePosition: EbookMultiPositionInfo;
  pressures: EbookPressureInfo;
  strengthCandle: EbookStrengthCandleInfo;
  deinstallTransfer: EbookDeinstallTransferInfo;
  pendingWickLiquidity: PendingWickLiquidityItem[];
  dataFresh: boolean;
  expirationCompatible: boolean;
}

/**
 * Etapa 4: Integração e confirmação do Primeiro Registo com todos os módulos de A Lógica do Preço.
 */
export function confirmFirstRecordWithLogicOfPrice(
  record: FirstRecordItem | null,
  returnAnalysis: FirstRecordReturnAnalysis,
  ctx: LogicContextForFirstRecord,
): {
  directionalPressure: string;
  confluencesFound: string[];
  contradictions: string[];
} {
  const pressureTags: string[] = [];
  if (ctx.pressures.altaDetected) pressureTags.push('Pressão de Alta');
  if (ctx.pressures.baixaDetected) pressureTags.push('Pressão de Baixa');
  if (ctx.pressures.novaAltaDetected) pressureTags.push('Pressão de Nova Alta');
  if (ctx.pressures.novaBaixaDetected) pressureTags.push('Pressão de Nova Baixa');
  const directionalPressure = pressureTags.length > 0 ? pressureTags.join(' · ') : 'Nenhuma pressão destacada';

  const confluencesFound: string[] = [];
  const contradictions: string[] = [];

  if (!ctx.dataFresh) {
    contradictions.push('Dados de velas desatualizados ou incompletos.');
  }
  if (!ctx.expirationCompatible) {
    contradictions.push('Expiração incompatível com o período gráfico ou volatilidade.');
  }
  if (!record) {
    contradictions.push('Nenhum Primeiro Registo identificado nas velas fechadas.');
    return { directionalPressure, confluencesFound, contradictions };
  }
  if (!record.confirmed) {
    contradictions.push('Primeiro Registo não confirmado (reversão sem pavio ainda sem construção completa do lote).');
    return { directionalPressure, confluencesFound, contradictions };
  }
  if (returnAnalysis.brokenRegion || record.state === 'ROMPIDO') {
    contradictions.push('Primeiro Registo foi rompido por fechamento de corpo além da defesa.');
  }

  // Bloqueio por Vela Final de Taxa ativa no último candle fechado
  if (ctx.finalRateCandle.detected && ctx.finalRateCandle.candleTime === ctx.lastClosedCandleTime) {
    contradictions.push(
      `Vela Final de Taxa (${ctx.finalRateCandle.side}) no último candle fechado impede entrada imediata.`,
    );
  }

  if (ctx.pressures.indecisionByConflictOrTrap) {
    contradictions.push('Indecisão por conflito simultâneo de pressões ou travamento.');
  }

  if (record.direction === 'COMPRA') {
    if (returnAnalysis.defenseDetected) {
      confluencesFound.push('Defesa compradora na região do Primeiro Registo');
    }
    if (ctx.buyerDefenses.some((d) => !d.expired && d.interaction === 'CONEXAO')) {
      confluencesFound.push('Conexão com defesa compradora ativa (≤3 rompimentos)');
    }
    if (ctx.pressures.altaDetected || ctx.pressures.novaAltaDetected) {
      confluencesFound.push(ctx.pressures.novaAltaDetected ? 'Pressão de Nova Alta' : 'Pressão de Alta nos pavios');
    }
    if (ctx.candleReading.direction === 'VERDE' && ctx.candleReading.lowerWickPercent >= 10) {
      confluencesFound.push('Leitura do candle verde com absorção compradora no pavio inferior');
    }
    if (ctx.commandCandleEbook.detected && !ctx.commandCandleEbook.expired && ctx.commandCandleEbook.direction === 'ALTA') {
      confluencesFound.push('Vela de Comando de alta ativa no domínio');
    }
    if (ctx.novaAltaBaixa.classification === 'NOVA_ALTA_FORTE' || ctx.peranteLote.classification === 'NOVA_ALTA_PERANTE_LOTE') {
      confluencesFound.push('Nova Alta / Rompimento Perante o Lote comprador');
    }
    if (ctx.activeLots.some((l) => l.side === 'COMPRA' && (l.priceRelation === 'CONEXAO' || l.priceRelation === 'ROMPIMENTO'))) {
      confluencesFound.push('Conexão/rompimento com lote comprador');
    }
    if (ctx.newPosition.detected && ctx.candleReading.direction === 'VERDE') {
      confluencesFound.push(`Nova posição compradora (${ctx.newPosition.trigger})`);
    }
    if (ctx.doublePosition.detected && ctx.doublePosition.classification.includes('comprador')) {
      confluencesFound.push(ctx.doublePosition.classification);
    }
    if (ctx.triplePosition.detected && ctx.triplePosition.classification.includes('alta')) {
      confluencesFound.push(ctx.triplePosition.classification);
    }
    if (ctx.strengthCandle.detected && ctx.candleReading.direction === 'VERDE') {
      confluencesFound.push(`Vela de Força compradora (${ctx.strengthCandle.kind})`);
    }
    if (ctx.deinstallTransfer.deinstallationDetected && ctx.deinstallTransfer.deinstallationBias === 'COMPRA') {
      confluencesFound.push('Desinstalação compradora no fundo');
    }
    if (ctx.deinstallTransfer.transferDetected && ctx.deinstallTransfer.transferDirection === 'COMPRADORA') {
      confluencesFound.push('Transferência compradora confirmada');
    }
    if (ctx.pendingWickLiquidity.some((w) => w.side === 'COMPRA_PAVIO_SUP' && !w.closedByPrice)) {
      confluencesFound.push('Liquidez compradora pendente em pavio superior');
    }

    // Contradições para CALL
    if (ctx.pressures.baixaDetected || ctx.pressures.novaBaixaDetected) {
      contradictions.push('Pressão vendedora contrária ativa nos pavios.');
    }
    if (ctx.sellerDefenses.some((d) => !d.expired && d.interaction === 'TRAVAMENTO')) {
      contradictions.push('Preço travado em defesa vendedora superior.');
    }
    if (ctx.strengthCandle.nearOppositeStrengthTrap) {
      contradictions.push('Falha de continuidade em vela de força anterior.');
    }
  } else {
    // VENDA
    if (returnAnalysis.defenseDetected) {
      confluencesFound.push('Defesa vendedora na região do Primeiro Registo');
    }
    if (ctx.sellerDefenses.some((d) => !d.expired && d.interaction === 'CONEXAO')) {
      confluencesFound.push('Conexão com defesa vendedora ativa (≤3 rompimentos)');
    }
    if (ctx.pressures.baixaDetected || ctx.pressures.novaBaixaDetected) {
      confluencesFound.push(ctx.pressures.novaBaixaDetected ? 'Pressão de Nova Baixa' : 'Pressão de Baixa nos pavios');
    }
    if (ctx.candleReading.direction === 'VERMELHA' && ctx.candleReading.upperWickPercent >= 10) {
      confluencesFound.push('Leitura do candle vermelho com rejeição vendedora no pavio superior');
    }
    if (ctx.commandCandleEbook.detected && !ctx.commandCandleEbook.expired && ctx.commandCandleEbook.direction === 'BAIXA') {
      confluencesFound.push('Vela de Comando de baixa ativa no domínio');
    }
    if (ctx.novaAltaBaixa.classification === 'NOVA_BAIXA_FORTE' || ctx.peranteLote.classification === 'NOVA_BAIXA_PERANTE_LOTE') {
      confluencesFound.push('Nova Baixa / Rompimento Perante o Lote vendedor');
    }
    if (ctx.activeLots.some((l) => l.side === 'VENDA' && (l.priceRelation === 'CONEXAO' || l.priceRelation === 'ROMPIMENTO'))) {
      confluencesFound.push('Conexão/rompimento com lote vendedor');
    }
    if (ctx.newPosition.detected && ctx.candleReading.direction === 'VERMELHA') {
      confluencesFound.push(`Nova posição vendedora (${ctx.newPosition.trigger})`);
    }
    if (ctx.doublePosition.detected && ctx.doublePosition.classification.includes('vendedor')) {
      confluencesFound.push(ctx.doublePosition.classification);
    }
    if (ctx.triplePosition.detected && ctx.triplePosition.classification.includes('baixa')) {
      confluencesFound.push(ctx.triplePosition.classification);
    }
    if (ctx.strengthCandle.detected && ctx.candleReading.direction === 'VERMELHA') {
      confluencesFound.push(`Vela de Força vendedora (${ctx.strengthCandle.kind})`);
    }
    if (ctx.deinstallTransfer.deinstallationDetected && ctx.deinstallTransfer.deinstallationBias === 'VENDA') {
      confluencesFound.push('Desinstalação vendedora no topo');
    }
    if (ctx.deinstallTransfer.transferDetected && ctx.deinstallTransfer.transferDirection === 'VENDEDORA') {
      confluencesFound.push('Transferência vendedora confirmada');
    }
    if (ctx.pendingWickLiquidity.some((w) => w.side === 'VENDA_PAVIO_INF' && !w.closedByPrice)) {
      confluencesFound.push('Liquidez vendedora pendente em pavio inferior');
    }

    // Contradições para PUT
    if (ctx.pressures.altaDetected || ctx.pressures.novaAltaDetected) {
      contradictions.push('Pressão compradora contrária ativa nos pavios.');
    }
    if (ctx.buyerDefenses.some((d) => !d.expired && d.interaction === 'TRAVAMENTO')) {
      contradictions.push('Preço travado em defesa compradora inferior.');
    }
    if (ctx.strengthCandle.nearOppositeStrengthTrap) {
      contradictions.push('Falha de continuidade em vela de força anterior.');
    }
  }

  return {
    directionalPressure,
    confluencesFound,
    contradictions,
  };
}

/**
 * Etapa 5: Sistema de decisão final do Primeiro Registo (CALL / PUT / AGUARDAR).
 */
export function decideFirstRecordEntry(params: {
  record: FirstRecordItem | null;
  returnAnalysis: FirstRecordReturnAnalysis;
  confluencesFound: string[];
  contradictions: string[];
  pressures: EbookPressureInfo;
}): {
  decision: TradeDirection | 'AGUARDAR';
  decisionLabel: string;
  decisionReason: string;
} {
  const { record, returnAnalysis, confluencesFound, contradictions, pressures } = params;

  if (!record || !record.confirmed) {
    return {
      decision: 'AGUARDAR',
      decisionLabel: 'AGUARDAR',
      decisionReason:
        contradictions[0] ||
        'Primeiro Registo não confirmado ou em formação incompleta nas velas fechadas. Decisão: AGUARDAR.',
    };
  }

  if (returnAnalysis.brokenRegion || record.state === 'ROMPIDO') {
    return {
      decision: 'AGUARDAR',
      decisionLabel: 'AGUARDAR',
      decisionReason: `Primeiro Registo de ${record.direction} rompido com fechamento de corpo além de ${
        record.direction === 'COMPRA' ? fmt(record.regionLow) : fmt(record.regionHigh)
      }. Decisão: AGUARDAR.`,
    };
  }

  if (contradictions.length > 0) {
    return {
      decision: 'AGUARDAR',
      decisionLabel: 'AGUARDAR',
      decisionReason: `Sinais contraditórios impedem entrada no Primeiro Registo de ${record.direction}: ${contradictions[0]} Decisão: AGUARDAR.`,
    };
  }

  if (!returnAnalysis.movedAway) {
    return {
      decision: 'AGUARDAR',
      decisionLabel: 'AGUARDAR',
      decisionReason: `Primeiro Registo de ${record.direction} confirmado na abertura ${fmt(record.openPrice)}, a aguardar afastamento e posterior regresso do preço.`,
    };
  }

  if (!returnAnalysis.returnedToRegion) {
    return {
      decision: 'AGUARDAR',
      decisionLabel: 'AGUARDAR',
      decisionReason: `Preço afastou-se do Primeiro Registo de ${record.direction} (${returnAnalysis.distanceToRegionAtr.toFixed(2)}x range); aguardar regresso à região ${fmt(record.regionLow)}–${fmt(record.regionHigh)}.`,
    };
  }

  if (returnAnalysis.simpleTouchOnly || !returnAnalysis.defenseDetected || !returnAnalysis.recoveryOrContinuation) {
    return {
      decision: 'AGUARDAR',
      decisionLabel: 'AGUARDAR',
      decisionReason:
        'Regresso identificado à região do Primeiro Registo, mas trata-se apenas de toque sem confirmação suficiente de defesa e recuperação (regra de segurança: não entrar por toque simples).',
    };
  }

  if (record.direction === 'COMPRA') {
    const hasBullPressure =
      pressures.altaDetected ||
      pressures.novaAltaDetected ||
      confluencesFound.some((c) => c.includes('absorção compradora') || c.includes('Pressão'));
    if (returnAnalysis.oppositeStrengthLost && hasBullPressure && confluencesFound.length >= 2) {
      return {
        decision: 'CALL',
        decisionLabel: 'CALL — Primeiro Registo confirmado',
        decisionReason: `CALL — Primeiro Registo confirmado: abertura ${fmt(record.openPrice)}, regresso à região ${fmt(record.regionLow)}–${fmt(record.regionHigh)}, perda de força vendedora, defesa compradora e recuperação com confluências (${confluencesFound.slice(0, 3).join('; ')}).`,
      };
    }
    return {
      decision: 'AGUARDAR',
      decisionLabel: 'AGUARDAR',
      decisionReason:
        'Primeiro Registo de compra testado, mas faltam confluências suficientes de pressão de alta e perda de força vendedora. Decisão: AGUARDAR.',
    };
  }

  // VENDA -> PUT
  const hasBearPressure =
    pressures.baixaDetected ||
    pressures.novaBaixaDetected ||
    confluencesFound.some((c) => c.includes('rejeição vendedora') || c.includes('Pressão'));
  if (returnAnalysis.oppositeStrengthLost && hasBearPressure && confluencesFound.length >= 2) {
    return {
      decision: 'PUT',
      decisionLabel: 'PUT — Primeiro Registo confirmado',
      decisionReason: `PUT — Primeiro Registo confirmado: abertura ${fmt(record.openPrice)}, regresso à região ${fmt(record.regionLow)}–${fmt(record.regionHigh)}, perda de força compradora, defesa vendedora e recuperação com confluências (${confluencesFound.slice(0, 3).join('; ')}).`,
    };
  }

  return {
    decision: 'AGUARDAR',
    decisionLabel: 'AGUARDAR',
    decisionReason:
      'Primeiro Registo de venda testado, mas faltam confluências suficientes de pressão de baixa e perda de força compradora. Decisão: AGUARDAR.',
  };
}

/**
 * Orquestrador completo do módulo FirstRecordEngine.
 */
export function evaluateFirstRecord(
  closedCandles: Candle[],
  atr: number,
  ctx: LogicContextForFirstRecord,
): FirstRecordSnapshot {
  const { activeRecord, historicalRecords, statusLabel } = identifyFirstRecords(closedCandles, atr);
  const markedHistory = markFirstRecordOnChart(historicalRecords);
  const returnAnalysis = trackPriceReturnToFirstRecord(activeRecord, closedCandles, atr);
  const { directionalPressure, confluencesFound, contradictions } =
    confirmFirstRecordWithLogicOfPrice(activeRecord, returnAnalysis, ctx);
  const { decision, decisionLabel, decisionReason } = decideFirstRecordEntry({
    record: activeRecord,
    returnAnalysis,
    confluencesFound,
    contradictions,
    pressures: ctx.pressures,
  });

  return {
    identified: Boolean(activeRecord && activeRecord.confirmed),
    statusLabel,
    activeRecord,
    historicalRecords: markedHistory,
    returnAnalysis,
    directionalPressure,
    confluencesFound,
    contradictions,
    decision,
    decisionLabel,
    decisionReason,
  };
}
