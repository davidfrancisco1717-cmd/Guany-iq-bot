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
  MarketCycleType,
  PendingWickLiquidityItem,
} from '../../shared/types.ts';

function candleDir(c: Candle, dojiTol: number): 'VERDE' | 'VERMELHA' | 'DOJI' {
  const diff = c.close - c.open;
  if (Math.abs(diff) <= dojiTol) return 'DOJI';
  return diff > 0 ? 'VERDE' : 'VERMELHA';
}

function wickMetrics(c: Candle) {
  const totalRange = Math.max(1e-9, c.max - c.min);
  const bodySize = Math.abs(c.close - c.open);
  const upperWickSize = Math.max(0, c.max - Math.max(c.open, c.close));
  const lowerWickSize = Math.max(0, Math.min(c.open, c.close) - c.min);
  return {
    totalRange,
    bodySize,
    upperWickSize,
    lowerWickSize,
    bodyPercent: Number(((bodySize / totalRange) * 100).toFixed(1)),
    upperWickPercent: Number(((upperWickSize / totalRange) * 100).toFixed(1)),
    lowerWickPercent: Number(((lowerWickSize / totalRange) * 100).toFixed(1)),
  };
}

/**
 * Módulo 22: Utiliza apenas candles fechados para confirmar padrões.
 * Se o último candle ainda estiver em formação (serverTimestampSec < last.to - 2), é excluído da confirmação.
 */
export function resolveClosedCandles(
  candles: Candle[],
  serverTimestampSec?: number,
): { closedCandles: Candle[]; formingCandleExcluded: boolean } {
  const sorted = [...candles].sort((a, b) => a.from - b.from);
  if (sorted.length < 2) {
    return { closedCandles: sorted, formingCandleExcluded: false };
  }
  if (serverTimestampSec !== undefined) {
    const last = sorted[sorted.length - 1];
    if (last.to > 0 && serverTimestampSec < last.to - 2) {
      return { closedCandles: sorted.slice(0, -1), formingCandleExcluded: true };
    }
  }
  return { closedCandles: sorted, formingCandleExcluded: false };
}

/**
 * Módulos 6 e 7: Lotes (Comprador, Vendedor, Solitário, Único, Microlote),
 * Divisões (Comando / Final de Taxa) e Defesas (máx. 3 rompimentos).
 */
export function detectLotsAndDefenses(
  closedCandles: Candle[],
  atr: number,
): {
  lots: EbookLotSegment[];
  microlots: EbookLotSegment[];
  buyerDefenses: EbookDefenseLevel[];
  sellerDefenses: EbookDefenseLevel[];
} {
  const window = closedCandles.slice(-28);
  if (window.length < 3) {
    return { lots: [], microlots: [], buyerDefenses: [], sellerDefenses: [] };
  }

  const dojiTol = Math.max(atr * 0.04, 1e-7);
  const cmdWickTol = Math.max(atr * 0.05, 1e-7);
  const trapTol = Math.max(atr * 0.14, 1e-6);

  const isEbookCommand = (c: Candle): 'ALTA' | 'BAIXA' | 'NENHUM' => {
    const m = wickMetrics(c);
    if (c.close > c.open && (m.lowerWickSize <= cmdWickTol || m.lowerWickPercent <= 4) && m.bodyPercent >= 45) {
      return 'ALTA';
    }
    if (c.close < c.open && (m.upperWickSize <= cmdWickTol || m.upperWickPercent <= 4) && m.bodyPercent >= 45) {
      return 'BAIXA';
    }
    return 'NENHUM';
  };

  const isFinalRateLike = (c: Candle, prev?: Candle): boolean => {
    if (!prev) return false;
    const m = wickMetrics(c);
    const prevDir = candleDir(prev, dojiTol);
    const curDir = candleDir(c, dojiTol);
    // Exhaustion/small body closing inside range or finishing a directional leg
    return (m.bodyPercent <= 45 && curDir !== 'DOJI' && curDir === prevDir) || curDir === 'DOJI';
  };

  const rawLots: Array<{
    candles: Candle[];
    side: 'COMPRA' | 'VENDA';
    divisionBy: 'VELA_DE_COMANDO' | 'FINAL_DE_TAXA' | 'NENHUM';
    closedBy: 'REVERSAO' | 'FINAL_DE_TAXA' | 'VELA_DE_COMANDO' | 'ATIVO';
  }> = [];

  let currentSide: 'COMPRA' | 'VENDA' | null = null;
  let currentGroup: Candle[] = [];
  let divBy: 'VELA_DE_COMANDO' | 'FINAL_DE_TAXA' | 'NENHUM' = 'NENHUM';

  for (let i = 0; i < window.length; i++) {
    const c = window[i];
    const dir = candleDir(c, dojiTol);
    const side: 'COMPRA' | 'VENDA' | null = dir === 'VERDE' ? 'COMPRA' : dir === 'VERMELHA' ? 'VENDA' : null;
    if (!side) {
      if (currentGroup.length > 0) {
        rawLots.push({ candles: currentGroup, side: currentSide!, divisionBy: divBy, closedBy: 'FINAL_DE_TAXA' });
        currentGroup = [];
        currentSide = null;
        divBy = 'FINAL_DE_TAXA';
      }
      continue;
    }

    const cmd = isEbookCommand(c);
    const prev = i > 0 ? window[i - 1] : undefined;

    if (currentSide === null) {
      currentSide = side;
      currentGroup = [c];
    } else if (side === currentSide) {
      // Check if an internal Command Candle splits the lot
      if (cmd !== 'NENHUM' && currentGroup.length >= 2) {
        rawLots.push({ candles: currentGroup, side: currentSide, divisionBy: divBy, closedBy: 'VELA_DE_COMANDO' });
        currentGroup = [c];
        divBy = 'VELA_DE_COMANDO';
      } else {
        currentGroup.push(c);
      }
    } else {
      // Reversal closes previous lot
      const closedBy: 'REVERSAO' | 'FINAL_DE_TAXA' = isFinalRateLike(currentGroup[currentGroup.length - 1], prev)
        ? 'FINAL_DE_TAXA'
        : 'REVERSAO';
      rawLots.push({ candles: currentGroup, side: currentSide, divisionBy: divBy, closedBy });
      currentSide = side;
      currentGroup = [c];
      divBy = 'NENHUM';
    }
  }
  if (currentGroup.length > 0 && currentSide) {
    rawLots.push({ candles: currentGroup, side: currentSide, divisionBy: divBy, closedBy: 'ATIVO' });
  }

  const lastClosed = window[window.length - 1];
  const price = lastClosed.close;

  const lots: EbookLotSegment[] = rawLots.map((g, idx) => {
    const first = g.candles[0];
    const last = g.candles[g.candles.length - 1];
    const highLevel = Math.max(...g.candles.map((x) => x.max));
    const lowLevel = Math.min(...g.candles.map((x) => x.min));
    const count = g.candles.length;

    const prevLot = idx > 0 ? rawLots[idx - 1] : null;
    const nextLot = idx < rawLots.length - 1 ? rawLots[idx + 1] : null;
    let kind: EbookLotSegment['kind'] = g.side === 'COMPRA' ? 'LOTE_COMPRADOR' : 'LOTE_VENDEDOR';
    if (count === 1) {
      kind = prevLot && nextLot && prevLot.side === nextLot.side ? 'LOTE_UNICO' : 'LOTE_SOLITARIO';
    } else if (count === 2) {
      kind = 'MICROLOTE';
    }

    let priceRelation: EbookLotSegment['priceRelation'] = 'FORA_DOMINIO';
    if (
      Math.abs(lastClosed.close - first.open) <= trapTol ||
      Math.abs(lastClosed.max - highLevel) <= trapTol ||
      Math.abs(lastClosed.min - lowLevel) <= trapTol
    ) {
      priceRelation = 'TRAVAMENTO';
    } else if (
      (g.side === 'COMPRA' && lastClosed.close > highLevel) ||
      (g.side === 'VENDA' && lastClosed.close < lowLevel)
    ) {
      priceRelation = 'ROMPIMENTO';
    } else if (lastClosed.close >= lowLevel && lastClosed.close <= highLevel) {
      const aligned =
        (g.side === 'COMPRA' && lastClosed.close >= lastClosed.open) ||
        (g.side === 'VENDA' && lastClosed.close <= lastClosed.open);
      priceRelation = aligned ? 'CONEXAO' : 'DENTRO_DOMINIO';
    }

    return {
      id: `lot-${idx}-${first.from}`,
      kind,
      side: g.side,
      startTime: first.from,
      endTime: last.from,
      candleCount: count,
      openLevel: first.open,
      closeLevel: last.close,
      highLevel,
      lowLevel,
      divisionBy: g.divisionBy,
      closedBy: g.closedBy,
      priceRelation,
    };
  });

  // Extract defenses at reversals (open of 1st candle of reversed lot + extreme wick)
  const buyerDefenses: EbookDefenseLevel[] = [];
  const sellerDefenses: EbookDefenseLevel[] = [];

  for (let i = 1; i < rawLots.length; i++) {
    const prevLot = rawLots[i - 1];
    const curLot = rawLots[i];
    if (prevLot.side === curLot.side) continue;

    const firstCur = curLot.candles[0];
    const lastPrev = prevLot.candles[prevLot.candles.length - 1];
    const startIdx = window.findIndex((c) => c.from === firstCur.from);

    if (curLot.side === 'COMPRA') {
      const extreme = Math.min(lastPrev.min, firstCur.min);
      let breakouts = 0;
      for (let j = startIdx + 1; j < window.length; j++) {
        if (window[j - 1].close >= extreme && window[j].close < extreme) {
          breakouts += 1;
        }
      }
      const expired = breakouts >= 3;
      let interaction: EbookDefenseLevel['interaction'] = 'DISTANTE';
      if (Math.abs(lastClosed.min - extreme) <= trapTol || Math.abs(lastClosed.close - firstCur.open) <= trapTol) {
        interaction = 'TRAVAMENTO';
      } else if (lastClosed.close < extreme) {
        interaction = lastClosed.open >= extreme ? 'ROMPIMENTO' : 'ABAIXO_ACIMA';
      } else if (lastClosed.min <= firstCur.open + trapTol && lastClosed.close >= firstCur.open) {
        interaction = 'CONEXAO';
      }
      buyerDefenses.push({
        id: `bdef-${firstCur.from}`,
        side: 'COMPRADORA',
        openPrice: firstCur.open,
        extremePrice: extreme,
        candleTime: firstCur.from,
        breakouts,
        expired,
        interaction,
        distanceFromPriceAtr: Number((Math.abs(price - firstCur.open) / Math.max(atr, 1e-9)).toFixed(2)),
      });
    } else {
      const extreme = Math.max(lastPrev.max, firstCur.max);
      let breakouts = 0;
      for (let j = startIdx + 1; j < window.length; j++) {
        if (window[j - 1].close <= extreme && window[j].close > extreme) {
          breakouts += 1;
        }
      }
      const expired = breakouts >= 3;
      let interaction: EbookDefenseLevel['interaction'] = 'DISTANTE';
      if (Math.abs(lastClosed.max - extreme) <= trapTol || Math.abs(lastClosed.close - firstCur.open) <= trapTol) {
        interaction = 'TRAVAMENTO';
      } else if (lastClosed.close > extreme) {
        interaction = lastClosed.open <= extreme ? 'ROMPIMENTO' : 'ABAIXO_ACIMA';
      } else if (lastClosed.max >= firstCur.open - trapTol && lastClosed.close <= firstCur.open) {
        interaction = 'CONEXAO';
      }
      sellerDefenses.push({
        id: `sdef-${firstCur.from}`,
        side: 'VENDEDORA',
        openPrice: firstCur.open,
        extremePrice: extreme,
        candleTime: firstCur.from,
        breakouts,
        expired,
        interaction,
        distanceFromPriceAtr: Number((Math.abs(price - firstCur.open) / Math.max(atr, 1e-9)).toFixed(2)),
      });
    }
  }

  // Prioritize active (non-expired) and closest in height & recency
  const sortDef = (a: EbookDefenseLevel, b: EbookDefenseLevel) =>
    Number(a.expired) - Number(b.expired) || a.distanceFromPriceAtr - b.distanceFromPriceAtr || b.candleTime - a.candleTime;

  const microlots = lots.filter((l) => l.kind === 'MICROLOTE');
  return {
    lots: lots.slice(-6),
    microlots: microlots.slice(-4),
    buyerDefenses: buyerDefenses.sort(sortDef).slice(0, 5),
    sellerDefenses: sellerDefenses.sort(sortDef).slice(0, 5),
  };
}

/**
 * Módulo 1: Leitura de Candles (cores separadas + papel dos pavios vs lotes/defesas).
 */
export function analyzeEbookCandleReading(
  closedCandles: Candle[],
  lots: EbookLotSegment[],
  buyerDefenses: EbookDefenseLevel[],
  sellerDefenses: EbookDefenseLevel[],
  atr: number,
): EbookCandleReading {
  const c = closedCandles[closedCandles.length - 1];
  const dojiTol = Math.max(atr * 0.04, 1e-7);
  const direction = candleDir(c, dojiTol);
  const m = wickMetrics(c);

  const upperWickMeaning =
    direction === 'VERDE'
      ? 'Percurso comprador até à máxima (pressão de venda empurrou da máxima)'
      : direction === 'VERMELHA'
      ? 'Especulação compradora até à máxima (vendedores retomaram o controlo)'
      : 'Disputa equilibrada na parte superior (pressão de baixa)';

  const lowerWickMeaning =
    direction === 'VERDE'
      ? 'Especulação vendedora até à mínima (compradores venceram a disputa)'
      : direction === 'VERMELHA'
      ? 'Percurso vendedor até à mínima (pressão de compra defendeu a mínima)'
      : 'Disputa equilibrada na parte inferior (pressão de alta)';

  const activeBuyer = buyerDefenses.find((d) => !d.expired);
  const activeSeller = sellerDefenses.find((d) => !d.expired);
  const lastLot = lots[lots.length - 1];

  const relParts: string[] = [];
  if (lastLot) {
    relParts.push(`${lastLot.kind} (${lastLot.priceRelation})`);
  }
  if (activeBuyer && activeBuyer.interaction !== 'DISTANTE') {
    relParts.push(`Defesa compradora: ${activeBuyer.interaction}`);
  }
  if (activeSeller && activeSeller.interaction !== 'DISTANTE') {
    relParts.push(`Defesa vendedora: ${activeSeller.interaction}`);
  }

  return {
    candleTime: c.from,
    isClosed: true,
    open: c.open,
    close: c.close,
    max: c.max,
    min: c.min,
    bodySize: m.bodySize,
    totalRange: m.totalRange,
    upperWickSize: m.upperWickSize,
    lowerWickSize: m.lowerWickSize,
    upperWickPercent: m.upperWickPercent,
    lowerWickPercent: m.lowerWickPercent,
    bodyPercent: m.bodyPercent,
    direction,
    upperWickMeaning,
    lowerWickMeaning,
    contextRelation:
      relParts.length > 0
        ? relParts.join(' · ')
        : 'Candle sem contacto imediato com defesas ou lotes marcados',
  };
}

/**
 * Módulo 2: Velas de Comando segundo o ebook (abertura na mínima/máxima, sem pavio contrário).
 */
export function detectEbookCommandCandle(
  closedCandles: Candle[],
  lots: EbookLotSegment[],
  atr: number,
): EbookCommandCandleInfo {
  const cmdWickTol = Math.max(atr * 0.05, 1e-7);
  const trapTol = Math.max(atr * 0.14, 1e-6);
  const recentStart = Math.max(0, closedCandles.length - 5);

  let foundIdx = -1;
  let dir: 'ALTA' | 'BAIXA' | 'NENHUM' = 'NENHUM';

  for (let i = closedCandles.length - 1; i >= recentStart; i--) {
    const c = closedCandles[i];
    const m = wickMetrics(c);
    if (c.close > c.open && (m.lowerWickSize <= cmdWickTol || m.lowerWickPercent <= 4) && m.bodyPercent >= 45) {
      foundIdx = i;
      dir = 'ALTA';
      break;
    }
    if (c.close < c.open && (m.upperWickSize <= cmdWickTol || m.upperWickPercent <= 4) && m.bodyPercent >= 45) {
      foundIdx = i;
      dir = 'BAIXA';
      break;
    }
  }

  if (foundIdx === -1 || dir === 'NENHUM') {
    return {
      detected: false,
      direction: 'NENHUM',
      candleTime: null,
      domainOpen: null,
      domainHigh: null,
      domainLow: null,
      dividedLot: false,
      priceBehavior: 'NENHUM',
      breakoutCount: 0,
      expired: false,
      note: 'Sem Vela de Comando (abertura sem pavio contrário) nas últimas 5 velas fechadas.',
    };
  }

  const cmd = closedCandles[foundIdx];
  const last = closedCandles[closedCandles.length - 1];
  const domainLow = Math.min(cmd.open, cmd.close);
  const domainHigh = Math.max(cmd.open, cmd.close);

  let breakoutCount = 0;
  for (let j = foundIdx + 1; j < closedCandles.length; j++) {
    const prev = closedCandles[j - 1];
    const cur = closedCandles[j];
    if ((prev.close >= cmd.open && cur.close < cmd.open) || (prev.close <= cmd.open && cur.close > cmd.open)) {
      breakoutCount += 1;
    }
  }
  const expired = breakoutCount >= 3;
  const dividedLot = lots.some((l) => l.divisionBy === 'VELA_DE_COMANDO' && l.startTime === cmd.from);

  let priceBehavior: EbookCommandCandleInfo['priceBehavior'] = 'AGUARDAR_REACAO';
  if (foundIdx < closedCandles.length - 1) {
    const trappedAtOpen =
      Math.abs(last.close - cmd.open) <= trapTol ||
      Math.abs(last.min - cmd.open) <= trapTol ||
      Math.abs(last.max - cmd.open) <= trapTol;
    const insideDomain = last.close >= domainLow && last.close <= domainHigh;
    if (trappedAtOpen) {
      priceBehavior = 'TRAVAMENTO_NO_DOMINIO';
    } else if (
      (dir === 'ALTA' && (insideDomain || last.close > domainHigh) && last.close >= last.open) ||
      (dir === 'BAIXA' && (insideDomain || last.close < domainLow) && last.close <= last.open)
    ) {
      priceBehavior = 'CONTINUIDADE_NO_DOMINIO';
    } else {
      priceBehavior = 'TRAVAMENTO_NO_DOMINIO';
    }
  }

  const note = expired
    ? `Vela de Comando de ${dir} expirada (${breakoutCount} rompimentos >= 3).`
    : `Vela de Comando de ${dir} ativa com domínio em ${cmd.open.toFixed(5)} (${priceBehavior}).`;

  return {
    detected: true,
    direction: dir,
    candleTime: cmd.from,
    domainOpen: cmd.open,
    domainHigh,
    domainLow,
    dividedLot,
    priceBehavior,
    breakoutCount,
    expired,
    note,
  };
}

/**
 * Módulo 3: Vela Final de Taxa (fecha preço anterior / encerra lote; próxima vela é nova posição).
 */
export function detectFinalRateCandle(
  closedCandles: Candle[],
  lots: EbookLotSegment[],
  buyerDefenses: EbookDefenseLevel[],
  sellerDefenses: EbookDefenseLevel[],
  atr: number,
): EbookFinalRateCandleInfo {
  const last = closedCandles[closedCandles.length - 1];
  const prev = closedCandles[closedCandles.length - 2];
  const prev2 = closedCandles[closedCandles.length - 3];
  const dojiTol = Math.max(atr * 0.04, 1e-7);

  const lastDir = candleDir(last, dojiTol);
  const prevDir = candleDir(prev, dojiTol);
  const prev2Dir = candleDir(prev2, dojiTol);
  const mLast = wickMetrics(last);
  const mPrev = wickMetrics(prev);

  // Final de taxa: candle de fechamento de lote/exaustão após movimento ou candle curto com rejeição na extremidade
  const isLastFinal =
    (lastDir !== 'DOJI' && lastDir === prevDir && lastDir === prev2Dir && mLast.bodyPercent <= 52 && mLast.bodySize <= mPrev.bodySize * 0.65) ||
    (mLast.bodyPercent <= 40 && mLast.bodySize < atr * 0.65);

  const target = isLastFinal ? last : prev;
  const targetDir = isLastFinal ? lastDir : prevDir;
  const targetPrev = isLastFinal ? prev : prev2;
  const targetM = wickMetrics(target);

  const prevWasExhaustion =
    !isLastFinal &&
    targetDir !== 'DOJI' &&
    targetDir === candleDir(targetPrev, dojiTol) &&
    targetM.bodyPercent <= 52 &&
    targetM.bodySize <= wickMetrics(targetPrev).bodySize * 0.65;

  if (!isLastFinal && !prevWasExhaustion) {
    return {
      detected: false,
      side: 'NENHUM',
      candleTime: null,
      openLevel: null,
      relevantWickTip: null,
      closedInsideDomain: 'NENHUM',
      nextCandleIsNewPosition: false,
      blockedOppositePressureOrDefense: false,
      note: 'Nenhuma Vela Final de Taxa identificada nos últimos 2 candles fechados.',
    };
  }

  const side: EbookFinalRateCandleInfo['side'] =
    targetDir === 'VERDE' ? 'COMPRA' : targetDir === 'VERMELHA' ? 'VENDA' : 'NENHUM';
  const relevantWickTip = side === 'COMPRA' ? target.max : side === 'VENDA' ? target.min : target.max;

  const matchingBuyLot = lots.find(
    (l) => l.side === 'COMPRA' && l.endTime < target.from && target.close >= l.lowLevel && target.close <= l.highLevel,
  );
  const matchingSellLot = lots.find(
    (l) => l.side === 'VENDA' && l.endTime < target.from && target.close >= l.lowLevel && target.close <= l.highLevel,
  );
  const closedInsideDomain: EbookFinalRateCandleInfo['closedInsideDomain'] = matchingBuyLot
    ? 'COMPRADOR'
    : matchingSellLot
    ? 'VENDEDOR'
    : 'NENHUM';

  const trappedDefense =
    buyerDefenses.some((d) => !d.expired && d.interaction === 'TRAVAMENTO') ||
    sellerDefenses.some((d) => !d.expired && d.interaction === 'TRAVAMENTO');

  const note = isLastFinal
    ? `Vela Final de Taxa (${side}) fechou o movimento anterior em ${target.close.toFixed(5)}; a próxima vela abrirá nova posição (não operar automaticamente).`
    : `Vela anterior marcou Final de Taxa (${side}); vela atual atua como nova posição em domínio ${closedInsideDomain}.`;

  return {
    detected: true,
    side,
    candleTime: target.from,
    openLevel: target.open,
    relevantWickTip,
    closedInsideDomain,
    nextCandleIsNewPosition: true,
    blockedOppositePressureOrDefense: trappedDefense,
    note,
  };
}

/**
 * Módulo 4: Nova Alta e Nova Baixa (primeiro registo + superação máxima/mínima + fechamento além + conexão).
 */
export function detectNovaAltaBaixa(
  closedCandles: Candle[],
  lots: EbookLotSegment[],
  buyerDefenses: EbookDefenseLevel[],
  sellerDefenses: EbookDefenseLevel[],
  atr: number,
): EbookNovaAltaBaixaInfo {
  const last = closedCandles[closedCandles.length - 1];
  const prev = closedCandles[closedCandles.length - 2];
  const dojiTol = Math.max(atr * 0.04, 1e-7);

  const lastDir = candleDir(last, dojiTol);
  const prevDir = candleDir(prev, dojiTol);
  const mLast = wickMetrics(last);

  const priorBearLot = [...lots].reverse().find((l) => l.side === 'VENDA' && l.endTime < last.from);
  const priorBullLot = [...lots].reverse().find((l) => l.side === 'COMPRA' && l.endTime < last.from);

  // Nova Alta: prev comprador + last supera máxima de prev + fecha acima de prev.close + novo pavio superior
  if (prevDir === 'VERDE' && lastDir === 'VERDE' && last.max > prev.max && last.close > prev.close && mLast.upperWickSize > 0) {
    const insideOpposite = Boolean(priorBearLot && last.close <= priorBearLot.highLevel && last.close >= priorBearLot.lowLevel);
    const trapped = sellerDefenses.some((d) => !d.expired && d.interaction === 'TRAVAMENTO');
    const connected = Boolean(
      (priorBullLot && priorBullLot.priceRelation === 'CONEXAO') ||
        buyerDefenses.some((d) => !d.expired && d.interaction === 'CONEXAO'),
    );
    const classification = insideOpposite || trapped ? 'NOVA_ALTA_FRACA' : 'NOVA_ALTA_FORTE';
    return {
      classification,
      firstRecordOpen: prev.open,
      newExtremeWick: last.max,
      connectedWithDomain: connected,
      trappedInDefense: trapped,
      insideOppositeCandleDomain: insideOpposite,
      note:
        classification === 'NOVA_ALTA_FRACA'
          ? 'Nova Alta Fraca: superou máxima anterior mas fechou dentro de domínio vendedor ou travada em defesa.'
          : 'Nova Alta Forte: fechamento acima do primeiro registo comprador com novo pavio superior.',
    };
  }

  // Nova Baixa: prev vendedor + last supera mínima de prev + fecha abaixo de prev.close + novo pavio inferior
  if (prevDir === 'VERMELHA' && lastDir === 'VERMELHA' && last.min < prev.min && last.close < prev.close && mLast.lowerWickSize > 0) {
    const insideOpposite = Boolean(priorBullLot && last.close >= priorBullLot.lowLevel && last.close <= priorBullLot.highLevel);
    const trapped = buyerDefenses.some((d) => !d.expired && d.interaction === 'TRAVAMENTO');
    const connected = Boolean(
      (priorBearLot && priorBearLot.priceRelation === 'CONEXAO') ||
        sellerDefenses.some((d) => !d.expired && d.interaction === 'CONEXAO'),
    );
    const classification = insideOpposite || trapped ? 'NOVA_BAIXA_FRACA' : 'NOVA_BAIXA_FORTE';
    return {
      classification,
      firstRecordOpen: prev.open,
      newExtremeWick: last.min,
      connectedWithDomain: connected,
      trappedInDefense: trapped,
      insideOppositeCandleDomain: insideOpposite,
      note:
        classification === 'NOVA_BAIXA_FRACA'
          ? 'Nova Baixa Fraca: superou mínima anterior mas permanece dentro de domínio comprador ou travada em defesa.'
          : 'Nova Baixa Forte: fechamento abaixo do primeiro registo vendedor com novo pavio inferior.',
    };
  }

  return {
    classification: 'NENHUM',
    firstRecordOpen: null,
    newExtremeWick: null,
    connectedWithDomain: false,
    trappedInDefense: false,
    insideOppositeCandleDomain: false,
    note: 'Sem sequência de Nova Alta ou Nova Baixa no fecho atual.',
  };
}

/**
 * Módulo 5: Nova Alta e Nova Baixa Perante o Lote.
 * Exige rompimento com o CORPO + presença de PAVIO oposto no candle rompeador (não confundir com Comando).
 */
export function detectNovaAltaBaixaPeranteLote(
  closedCandles: Candle[],
  lots: EbookLotSegment[],
  cmdInfo: EbookCommandCandleInfo,
  atr: number,
): EbookPeranteLoteInfo {
  const last = closedCandles[closedCandles.length - 1];
  const m = wickMetrics(last);
  const wickReq = Math.max(atr * 0.04, 1e-7);
  const trapTol = Math.max(atr * 0.14, 1e-6);

  // Exclude if current candle is a Command Candle (which lacks opposite wick) or expired command
  const lastIsCommand = cmdInfo.detected && cmdInfo.candleTime === last.from;

  const priorSellLot = [...lots].reverse().find((l) => l.side === 'VENDA' && l.endTime < last.from);
  if (priorSellLot && last.close > last.open) {
    const marked = priorSellLot.highLevel;
    const brokeWithBody = last.open <= marked && last.close > marked;
    const hasLowerWick = m.lowerWickSize > wickReq || m.lowerWickPercent > 4;
    if (Math.abs(last.close - marked) <= trapTol) {
      return {
        classification: 'TRAVADO_NO_LOTE',
        markedLevel: marked,
        brokenWithBody: false,
        hasRequiredOppositeWick: hasLowerWick,
        closedBeyondMarked: false,
        strengthLabel: 'Travado no topo do lote vendedor',
        note: `Preço travou exatamente na máxima do lote vendedor (${marked.toFixed(5)}).`,
      };
    }
    if (!lastIsCommand && brokeWithBody && hasLowerWick) {
      return {
        classification: 'NOVA_ALTA_PERANTE_LOTE',
        markedLevel: marked,
        brokenWithBody: true,
        hasRequiredOppositeWick: true,
        closedBeyondMarked: true,
        strengthLabel: m.bodyPercent >= 60 ? 'Rompimento Forte Perante o Lote' : 'Rompimento Moderado Perante o Lote',
        note: `Corpo rompeu a máxima do lote vendedor (${marked.toFixed(5)}) com pavio inferior presente.`,
      };
    }
  }

  const priorBuyLot = [...lots].reverse().find((l) => l.side === 'COMPRA' && l.endTime < last.from);
  if (priorBuyLot && last.close < last.open) {
    const marked = priorBuyLot.lowLevel;
    const brokeWithBody = last.open >= marked && last.close < marked;
    const hasUpperWick = m.upperWickSize > wickReq || m.upperWickPercent > 4;
    if (Math.abs(last.close - marked) <= trapTol) {
      return {
        classification: 'TRAVADO_NO_LOTE',
        markedLevel: marked,
        brokenWithBody: false,
        hasRequiredOppositeWick: hasUpperWick,
        closedBeyondMarked: false,
        strengthLabel: 'Travado no fundo do lote comprador',
        note: `Preço travou exatamente na mínima do lote comprador (${marked.toFixed(5)}).`,
      };
    }
    if (!lastIsCommand && brokeWithBody && hasUpperWick) {
      return {
        classification: 'NOVA_BAIXA_PERANTE_LOTE',
        markedLevel: marked,
        brokenWithBody: true,
        hasRequiredOppositeWick: true,
        closedBeyondMarked: true,
        strengthLabel: m.bodyPercent >= 60 ? 'Rompimento Forte Perante o Lote' : 'Rompimento Moderado Perante o Lote',
        note: `Corpo rompeu a mínima do lote comprador (${marked.toFixed(5)}) com pavio superior presente.`,
      };
    }
  }

  return {
    classification: 'NENHUM',
    markedLevel: null,
    brokenWithBody: false,
    hasRequiredOppositeWick: false,
    closedBeyondMarked: false,
    strengthLabel: 'Sem rompimento perante lote',
    note: 'Sem Nova Alta ou Nova Baixa Perante o Lote confirmada pelo corpo.',
  };
}

/**
 * Módulo 8: Novas Posições (após reversão, após divisão de lote ou após rompimento efetivo fora do lote).
 */
export function detectNewPosition(
  closedCandles: Candle[],
  lots: EbookLotSegment[],
  cmdInfo: EbookCommandCandleInfo,
  finalRateInfo: EbookFinalRateCandleInfo,
  atr: number,
): EbookNewPositionInfo {
  const last = closedCandles[closedCandles.length - 1];
  const prev = closedCandles[closedCandles.length - 2];
  const dojiTol = Math.max(atr * 0.04, 1e-7);

  const lastDir = candleDir(last, dojiTol);
  const prevDir = candleDir(prev, dojiTol);

  // 1. Após divisão de lote (Comando ou 1ª vela após Final de Taxa)
  if ((cmdInfo.detected && cmdInfo.candleTime === last.from) || (finalRateInfo.detected && finalRateInfo.candleTime === prev.from)) {
    return {
      detected: true,
      trigger: 'APOS_DIVISAO_LOTE',
      openLevel: last.open,
      highLevel: last.max,
      lowLevel: last.min,
      closedOutsideLot: true,
      note: 'Nova posição formada após divisão de lote (Vela de Comando ou candle seguinte ao Final de Taxa).',
    };
  }

  // 2. Após rompimento efetivo de lote (fechamento fora do lote anterior)
  const priorLot = [...lots].reverse().find((l) => l.endTime < prev.from);
  if (priorLot) {
    const prevClosedOut =
      (prevDir === 'VERDE' && prev.close > priorLot.highLevel) ||
      (prevDir === 'VERMELHA' && prev.close < priorLot.lowLevel);
    if (prevClosedOut) {
      return {
        detected: true,
        trigger: 'APOS_ROMPIMENTO_LOTE',
        openLevel: last.open,
        highLevel: last.max,
        lowLevel: last.min,
        closedOutsideLot: true,
        note: 'Nova posição confirmada após fechamento efetivo do candle anterior fora do domínio do lote.',
      };
    }
  }

  // 3. Após reversão
  if (lastDir !== 'DOJI' && prevDir !== 'DOJI' && lastDir !== prevDir) {
    return {
      detected: true,
      trigger: 'APOS_REVERSAO',
      openLevel: last.open,
      highLevel: last.max,
      lowLevel: last.min,
      closedOutsideLot: false,
      note: `Nova posição após reversão (${prevDir} -> ${lastDir}), domínio marcado na abertura ${last.open.toFixed(5)}.`,
    };
  }

  return {
    detected: false,
    trigger: 'NENHUM',
    openLevel: null,
    highLevel: null,
    lowLevel: null,
    closedOutsideLot: false,
    note: 'Sem abertura de nova posição no candle atual.',
  };
}

/**
 * Módulo 10: Tripla Posição (3 velas consecutivas da mesma cor com 2ª e 3ª fechando no pavio da 1ª).
 * Nota: A identificação e análise completa da Dupla Posição (Módulo 9) reside em DoublePositionEngine.ts.
 */
export function detectTriplePosition(
  closedCandles: Candle[],
  lots: EbookLotSegment[],
  buyerDefenses: EbookDefenseLevel[],
  sellerDefenses: EbookDefenseLevel[],
  pendingWicks: PendingWickLiquidityItem[],
  atr: number,
): EbookMultiPositionInfo {
  let triplePosition: EbookMultiPositionInfo = {
    detected: false,
    classification: 'Nenhuma',
    secondWickHigh: null,
    secondWickLow: null,
    brokeDefense: false,
    connectedWithLot: false,
    pendingLiquidityAligned: false,
    note: 'Sem Tripla Posição ativa.',
  };

  if (closedCandles.length < 3) {
    return triplePosition;
  }

  const c1 = closedCandles[closedCandles.length - 3];
  const c2 = closedCandles[closedCandles.length - 2];
  const c3 = closedCandles[closedCandles.length - 1];
  const dojiTol = Math.max(atr * 0.04, 1e-7);

  const d1 = candleDir(c1, dojiTol);
  const d2 = candleDir(c2, dojiTol);
  const d3 = candleDir(c3, dojiTol);

  const inWickOf = (candle: Candle, ref: Candle): boolean => {
    const upperTop = ref.max;
    const upperBot = Math.max(ref.open, ref.close);
    const lowerTop = Math.min(ref.open, ref.close);
    const lowerBot = ref.min;
    return (
      (candle.close > upperBot && candle.close <= upperTop) ||
      (candle.close >= lowerBot && candle.close < lowerTop)
    );
  };

  if (d1 !== 'DOJI' && d1 === d2 && d2 === d3 && inWickOf(c2, c1) && inWickOf(c3, c1)) {
    const m3 = wickMetrics(c3);
    const brokeDefense =
      d1 === 'VERDE'
        ? sellerDefenses.some((d) => !d.expired && c3.max > d.extremePrice)
        : buyerDefenses.some((d) => !d.expired && c3.min < d.extremePrice);
    const connectedWithLot = lots.some((l) => l.priceRelation === 'CONEXAO');
    const pendingAligned =
      d1 === 'VERDE'
        ? pendingWicks.some((w) => w.side === 'COMPRA_PAVIO_SUP' && !w.closedByPrice)
        : pendingWicks.some((w) => w.side === 'VENDA_PAVIO_INF' && !w.closedByPrice);

    let classification = 'Tripla posição de indecisão';
    if (d1 === 'VERDE') {
      if (m3.upperWickPercent >= 35 && !brokeDefense) classification = 'Tripla posição de reversão';
      else if (brokeDefense || (m3.upperWickPercent >= 20 && pendingAligned)) classification = 'Tripla posição com interesse de alta';
      else if (m3.lowerWickPercent > m3.upperWickPercent) classification = 'Tripla posição com interesse de baixa';
    } else {
      if (m3.lowerWickPercent >= 35 && !brokeDefense) classification = 'Tripla posição de reversão';
      else if (brokeDefense || (m3.lowerWickPercent >= 20 && pendingAligned)) classification = 'Tripla posição com interesse de baixa';
      else if (m3.upperWickPercent > m3.lowerWickPercent) classification = 'Tripla posição com interesse de alta';
    }

    triplePosition = {
      detected: true,
      classification,
      secondWickHigh: c3.max,
      secondWickLow: c3.min,
      brokeDefense,
      connectedWithLot,
      pendingLiquidityAligned: pendingAligned,
      note: `${classification}: 3 velas ${d1} com 2ª e 3ª fechadas no pavio da 1ª (não é gatilho isolado).`,
    };
  }

  return triplePosition;
}

/**
 * Módulos 11 e 12: Pressão de Alta/Baixa e Pressão de Nova Alta/Nova Baixa.
 */
export function detectPressures(
  closedCandles: Candle[],
  buyerDefenses: EbookDefenseLevel[],
  sellerDefenses: EbookDefenseLevel[],
  atr: number,
): EbookPressureInfo {
  const last = closedCandles[closedCandles.length - 1];
  const prev = closedCandles[closedCandles.length - 2];
  const dojiTol = Math.max(atr * 0.04, 1e-7);
  const trapTol = Math.max(atr * 0.14, 1e-6);

  const lastDir = candleDir(last, dojiTol);
  const prevDir = candleDir(prev, dojiTol);

  // Módulo 11 definitions:
  // Pressão de Alta: pavio de máxima de uma vela VERMELHA supera a máxima da vela anterior
  const altaDetected = lastDir === 'VERMELHA' && last.max > prev.max + trapTol * 0.3;
  // Pressão de Baixa: pavio de mínima de uma vela VERDE supera a mínima da vela anterior
  const baixaDetected = lastDir === 'VERDE' && last.min < prev.min - trapTol * 0.3;

  // Módulo 12 definitions (apenas em cenário de reversão):
  const isReversalToBuy = lastDir === 'VERDE' && prevDir === 'VERMELHA';
  const isReversalToSell = lastDir === 'VERMELHA' && prevDir === 'VERDE';

  const novaAltaDetected =
    isReversalToBuy && (last.max > prev.open + trapTol * 0.25 || last.max > prev.max + trapTol * 0.25);
  const novaBaixaDetected =
    isReversalToSell && (last.min < prev.open - trapTol * 0.25 || last.min < prev.min - trapTol * 0.25);

  const trappedOnPreviousPosition =
    Math.abs(last.max - prev.max) <= trapTol ||
    Math.abs(last.min - prev.min) <= trapTol ||
    Math.abs(last.close - prev.open) <= trapTol ||
    buyerDefenses.some((d) => !d.expired && d.interaction === 'TRAVAMENTO') ||
    sellerDefenses.some((d) => !d.expired && d.interaction === 'TRAVAMENTO');

  const brokeDomainOrDefense =
    (altaDetected && sellerDefenses.some((d) => !d.expired && last.max > d.extremePrice + trapTol)) ||
    (baixaDetected && buyerDefenses.some((d) => !d.expired && last.min < d.extremePrice - trapTol)) ||
    (novaAltaDetected && sellerDefenses.some((d) => !d.expired && last.max > d.extremePrice + trapTol)) ||
    (novaBaixaDetected && buyerDefenses.some((d) => !d.expired && last.min < d.extremePrice - trapTol));

  // Indecisão se houver sinais simultâneos opostos (ex: Pressão de Nova Alta + Pressão de Baixa, ou Alta + Baixa) ou travamento
  const indecisionByConflictOrTrap =
    (altaDetected && baixaDetected) ||
    (novaAltaDetected && baixaDetected) ||
    (novaBaixaDetected && altaDetected) ||
    trappedOnPreviousPosition;

  const tags: string[] = [];
  if (altaDetected) tags.push('Pressão de Alta');
  if (baixaDetected) tags.push('Pressão de Baixa');
  if (novaAltaDetected) tags.push('Pressão de Nova Alta');
  if (novaBaixaDetected) tags.push('Pressão de Nova Baixa');
  if (indecisionByConflictOrTrap) tags.push('Indecisão por conflito/travamento');

  return {
    altaDetected,
    baixaDetected,
    novaAltaDetected,
    novaBaixaDetected,
    indecisionByConflictOrTrap,
    brokeDomainOrDefense,
    trappedOnPreviousPosition,
    summary: tags.length > 0 ? tags.join(' · ') : 'Sem pressão direcional destacada nos pavios.',
  };
}

/**
 * Módulo 13: Velas de Força (definidas pelo fechamento rompendo completamente posicionamento/lote, não pelo tamanho).
 */
export function detectStrengthCandle(
  closedCandles: Candle[],
  lots: EbookLotSegment[],
  doublePos: EbookMultiPositionInfo,
  atr: number,
): EbookStrengthCandleInfo {
  const last = closedCandles[closedCandles.length - 1];
  const prev = closedCandles[closedCandles.length - 2];
  const dojiTol = Math.max(atr * 0.04, 1e-7);

  const lastDir = candleDir(last, dojiTol);
  const prevDir = candleDir(prev, dojiTol);

  const priorBearLot = [...lots].reverse().find((l) => l.side === 'VENDA' && l.endTime < last.from);
  const priorBullLot = [...lots].reverse().find((l) => l.side === 'COMPRA' && l.endTime < last.from);

  // Bullish strength candle: body close breaks prior seller lot OR engulfs reversal
  const bullBreaksLot = Boolean(priorBearLot && lastDir === 'VERDE' && last.close > priorBearLot.highLevel);
  const bearBreaksLot = Boolean(priorBullLot && lastDir === 'VERMELHA' && last.close < priorBullLot.lowLevel);
  const bullEngulfReversal =
    lastDir === 'VERDE' && prevDir === 'VERMELHA' && last.close > prev.max && last.open <= prev.close;
  const bearEngulfReversal =
    lastDir === 'VERMELHA' && prevDir === 'VERDE' && last.close < prev.min && last.open >= prev.close;

  const afterDoublePos = Boolean(
    doublePos.detected &&
      ((lastDir === 'VERDE' && doublePos.secondWickHigh !== null && last.close > doublePos.secondWickHigh) ||
        (lastDir === 'VERMELHA' && doublePos.secondWickLow !== null && last.close < doublePos.secondWickLow)),
  );

  // Check if previous candle was a strength candle and last failed continuation
  const prevWasBullForce = Boolean(
    priorBearLot && prevDir === 'VERDE' && prev.close > priorBearLot.highLevel,
  );
  const prevWasBearForce = Boolean(
    priorBullLot && prevDir === 'VERMELHA' && prev.close < priorBullLot.lowLevel,
  );

  const failedBullContinuation = prevWasBullForce && lastDir === 'VERMELHA';
  const failedBearContinuation = prevWasBearForce && lastDir === 'VERDE';

  if (failedBullContinuation || failedBearContinuation) {
    return {
      detected: false,
      kind: 'NENHUM',
      closedBeyondRelevantPosition: false,
      continuationConfirmed: false,
      nearOppositeStrengthTrap: true,
      note: failedBullContinuation
        ? 'Vela de força compradora anterior falhou em dar continuidade — sinal de fraqueza compradora / possível interesse vendedor.'
        : 'Vela de força vendedora anterior falhou em dar continuidade — sinal de fraqueza vendedora / possível interesse comprador.',
    };
  }

  let kind: EbookStrengthCandleInfo['kind'] = 'NENHUM';
  if (afterDoublePos) kind = 'APOS_DUPLA_POSICAO';
  else if (bullBreaksLot || bearBreaksLot) kind = 'APOS_ROMPIMENTO_LOTE';
  else if (bullEngulfReversal || bearEngulfReversal) kind = 'ENGOLFO_REVERSAO';

  if (kind === 'NENHUM') {
    // Fallback strictly only if body closed beyond previous 3 candles extremes
    const prev3High = Math.max(...closedCandles.slice(-4, -1).map((c) => c.max));
    const prev3Low = Math.min(...closedCandles.slice(-4, -1).map((c) => c.min));
    if (lastDir === 'VERDE' && last.close > prev3High) kind = 'FORCA_COMPRADORA';
    else if (lastDir === 'VERMELHA' && last.close < prev3Low) kind = 'FORCA_VENDEDORA';
  }

  const detected = kind !== 'NENHUM';
  return {
    detected,
    kind,
    closedBeyondRelevantPosition: detected,
    continuationConfirmed: detected && (lastDir === prevDir || bullEngulfReversal || bearEngulfReversal),
    nearOppositeStrengthTrap: false,
    note: detected
      ? `Vela de Força (${kind}) confirmada pelo fechamento do corpo além do posicionamento relevante.`
      : 'Sem Vela de Força (rompimento efetivo por fechamento do corpo) no fecho atual.',
  };
}

/**
 * Módulos 14 e 15: Desinstalação (travamento com simetria em defesa) e Transferência (pullback com travamento).
 */
export function detectDeinstallationAndTransfer(
  closedCandles: Candle[],
  buyerDefenses: EbookDefenseLevel[],
  sellerDefenses: EbookDefenseLevel[],
  pressures: EbookPressureInfo,
  lots: EbookLotSegment[],
  atr: number,
): EbookDeinstallTransferInfo {
  const last = closedCandles[closedCandles.length - 1];
  const prev = closedCandles[closedCandles.length - 2];
  const symTol = Math.max(atr * 0.14, 1e-6);
  const dojiTol = Math.max(atr * 0.04, 1e-7);

  const lastDir = candleDir(last, dojiTol);
  const prevDir = candleDir(prev, dojiTol);

  // Desinstalação (Módulo 14): simetria nas pontas/corpos travando em defesa
  const topSymmetry = Math.abs(last.max - prev.max) <= symTol;
  const botSymmetry = Math.abs(last.min - prev.min) <= symTol;
  const sellerTrap = sellerDefenses.find((d) => !d.expired && (d.interaction === 'TRAVAMENTO' || Math.abs(last.max - d.extremePrice) <= symTol));
  const buyerTrap = buyerDefenses.find((d) => !d.expired && (d.interaction === 'TRAVAMENTO' || Math.abs(last.min - d.extremePrice) <= symTol));

  let deinstallationDetected = false;
  let deinstallationLocation: EbookDeinstallTransferInfo['deinstallationLocation'] = 'NENHUM';
  let deinstallationBias: EbookDeinstallTransferInfo['deinstallationBias'] = 'NENHUM';
  let deinstallationNote = 'Sem Desinstalação por travamento/simetria detetada.';

  if (topSymmetry && sellerTrap && lastDir === 'VERMELHA') {
    deinstallationDetected = true;
    deinstallationLocation = 'TOPO';
    deinstallationBias = 'VENDA';
    deinstallationNote = `Desinstalação no TOPO (${last.max.toFixed(5)}): simetria de máximas com travamento na defesa vendedora — vendedores assumem.`;
  } else if (botSymmetry && buyerTrap && lastDir === 'VERDE') {
    deinstallationDetected = true;
    deinstallationLocation = 'FUNDO';
    deinstallationBias = 'COMPRA';
    deinstallationNote = `Desinstalação no FUNDO (${last.min.toFixed(5)}): simetria de mínimas com travamento na defesa compradora — compradores assumem.`;
  }

  // Transferência (Módulo 15): defesa rompida anteriormente [2], pullback [3] trava com simetria sem romper
  let transferDetected = false;
  let transferDirection: EbookDeinstallTransferInfo['transferDirection'] = 'NENHUM';
  const transferConfluences: string[] = [];
  let transferNote = 'Sem Transferência entre posicionamentos detetada.';

  const brokenThenPulledBuyer = sellerDefenses.find(
    (d) => !d.expired && d.breakouts >= 1 && last.min <= d.extremePrice + symTol && last.close >= d.extremePrice - symTol * 0.5 && lastDir === 'VERDE',
  );
  const brokenThenPulledSeller = buyerDefenses.find(
    (d) => !d.expired && d.breakouts >= 1 && last.max >= d.extremePrice - symTol && last.close <= d.extremePrice + symTol * 0.5 && lastDir === 'VERMELHA',
  );

  if (brokenThenPulledBuyer) {
    transferDetected = true;
    transferDirection = 'COMPRADORA';
    if (pressures.altaDetected || pressures.novaAltaDetected) transferConfluences.push('Pressão compradora');
    if (lots.some((l) => l.side === 'COMPRA' && l.priceRelation === 'CONEXAO')) transferConfluences.push('Conexão com lote comprador');
    if (prevDir === 'VERMELHA' && last.close > prev.open) transferConfluences.push('Engolfo/superação da vela anterior');
    transferNote = `Transferência Compradora: pullback travou em ${brokenThenPulledBuyer.extremePrice.toFixed(5)} sem romper — compradores assumem o nível.`;
  } else if (brokenThenPulledSeller) {
    transferDetected = true;
    transferDirection = 'VENDEDORA';
    if (pressures.baixaDetected || pressures.novaBaixaDetected) transferConfluences.push('Pressão vendedora');
    if (lots.some((l) => l.side === 'VENDA' && l.priceRelation === 'CONEXAO')) transferConfluences.push('Conexão com lote vendedor');
    if (prevDir === 'VERDE' && last.close < prev.open) transferConfluences.push('Engolfo/superação da vela anterior');
    transferNote = `Transferência Vendedora: pullback travou em ${brokenThenPulledSeller.extremePrice.toFixed(5)} sem romper — vendedores assumem o nível.`;
  }

  return {
    deinstallationDetected,
    deinstallationLocation,
    deinstallationBias,
    deinstallationNote,
    transferDetected,
    transferDirection,
    transferConfluences,
    transferNote,
  };
}

/**
 * Módulo 16: Liquidez dos Pavios segundo o ebook (pavios pendentes superiores de verdes / inferiores de vermelhas).
 */
export function detectPendingWickLiquidity(
  closedCandles: Candle[],
  atr: number,
): PendingWickLiquidityItem[] {
  const window = closedCandles.slice(-22);
  if (window.length < 3) return [];

  const dojiTol = Math.max(atr * 0.04, 1e-7);
  const last = window[window.length - 1];
  const price = last.close;

  const buyWicks: PendingWickLiquidityItem[] = [];
  const sellWicks: PendingWickLiquidityItem[] = [];

  for (let i = 0; i < window.length - 1; i++) {
    const c = window[i];
    const dir = candleDir(c, dojiTol);
    const m = wickMetrics(c);

    if (dir === 'VERDE' && m.upperWickSize > dojiTol) {
      let closedAfter = false;
      let newBehavior = false;
      for (let j = i + 1; j < window.length; j++) {
        if (window[j].close >= c.max) {
          closedAfter = true;
          if (j === window.length - 1 || window[j].close < window[j].open) {
            newBehavior = true;
          }
          break;
        }
      }
      if (!closedAfter || i >= window.length - 3) {
        buyWicks.push({
          side: 'COMPRA_PAVIO_SUP',
          price: c.max,
          candleTime: c.from,
          rank: 1,
          closedByPrice: closedAfter,
          newBehaviorAfterClose: newBehavior,
          distanceAtr: Number((Math.abs(c.max - price) / Math.max(atr, 1e-9)).toFixed(2)),
        });
      }
    }

    if (dir === 'VERMELHA' && m.lowerWickSize > dojiTol) {
      let closedAfter = false;
      let newBehavior = false;
      for (let j = i + 1; j < window.length; j++) {
        if (window[j].close <= c.min) {
          closedAfter = true;
          if (j === window.length - 1 || window[j].close > window[j].open) {
            newBehavior = true;
          }
          break;
        }
      }
      if (!closedAfter || i >= window.length - 3) {
        sellWicks.push({
          side: 'VENDA_PAVIO_INF',
          price: c.min,
          candleTime: c.from,
          rank: 1,
          closedByPrice: closedAfter,
          newBehaviorAfterClose: newBehavior,
          distanceAtr: Number((Math.abs(price - c.min) / Math.max(atr, 1e-9)).toFixed(2)),
        });
      }
    }
  }

  const pickTop2 = (arr: PendingWickLiquidityItem[]) =>
    arr
      .sort((a, b) => Number(a.closedByPrice) - Number(b.closedByPrice) || a.distanceAtr - b.distanceAtr || b.candleTime - a.candleTime)
      .slice(0, 2)
      .map((item, idx) => ({ ...item, rank: (idx + 1) as 1 | 2 }));

  return [...pickTop2(buyWicks), ...pickTop2(sellWicks)];
}

/**
 * Classificação de Ciclo do Mercado segundo págs. 1–7 do ebook.
 */
export function classifyEbookMarketCycle(
  closedCandles: Candle[],
  marketState: string,
  atr: number,
): { marketCycle: MarketCycleType; marketCycleLabel: string } {
  const recent = closedCandles.slice(-8);
  const dojiTol = Math.max(atr * 0.05, 1e-7);
  const dojiCount = recent.filter((c) => candleDir(c, dojiTol) === 'DOJI' || wickMetrics(c).bodyPercent < 25).length;

  const last = closedCandles[closedCandles.length - 1];
  const prev = closedCandles[closedCandles.length - 2];
  const lastIsBull = last.close >= last.open;
  const prevIsBull = prev.close >= prev.open;

  if (marketState === 'CONSOLIDAÇÃO') {
    if (dojiCount >= 3) {
      return { marketCycle: 'ACUMULADO_DOJI', marketCycleLabel: 'Ciclo Acumulado em Lateralização (Doji)' };
    }
    return { marketCycle: 'CONSOLIDADO', marketCycleLabel: 'Ciclo Consolidado ou Lateralizado' };
  }
  if (marketState === 'TENDÊNCIA DE ALTA') {
    if (!lastIsBull || !prevIsBull) {
      return { marketCycle: 'CORRECAO_TENDENCIA_ALTA', marketCycleLabel: 'Ciclo de Correção em Tendência de Alta' };
    }
    return { marketCycle: 'TENDENCIAL_ALTA', marketCycleLabel: 'Ciclo Tendencial de Alta' };
  }
  if (marketState === 'TENDÊNCIA DE BAIXA') {
    if (lastIsBull || prevIsBull) {
      return { marketCycle: 'CORRECAO_TENDENCIA_BAIXA', marketCycleLabel: 'Ciclo de Correção em Tendência de Baixa' };
    }
    return { marketCycle: 'TENDENCIAL_BAIXA', marketCycleLabel: 'Ciclo Tendencial de Baixa' };
  }
  return { marketCycle: 'CORRECAO_LATERAL', marketCycleLabel: 'Ciclo de Correção Lateral / Transição' };
}
