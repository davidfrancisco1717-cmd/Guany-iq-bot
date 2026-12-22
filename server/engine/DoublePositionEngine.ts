import type {
  Candle,
  DoublePositionCandleSummary,
  DoublePositionDetailSnapshot,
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
  FirstRecordSnapshot,
  PendingWickLiquidityItem,
  TradeDirection,
} from '../../shared/types.ts';

export interface DoublePositionContext {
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
  triplePosition: EbookMultiPositionInfo;
  pressures: EbookPressureInfo;
  strengthCandle: EbookStrengthCandleInfo;
  deinstallTransfer: EbookDeinstallTransferInfo;
  pendingWickLiquidity: PendingWickLiquidityItem[];
  firstRecord: FirstRecordSnapshot;
  dataFresh: boolean;
  expirationCompatible: boolean;
}

export interface DoublePositionIdentificationResult {
  identified: boolean;
  type: 'COMPRA' | 'VENDA' | 'NENHUM';
  firstCandle: DoublePositionCandleSummary | null;
  secondCandle: DoublePositionCandleSummary | null;
  secondCandleClosedInFirstWick: 'PAVIO_SUPERIOR' | 'PAVIO_INFERIOR' | 'NENHUM';
  upperWickReading: string;
  lowerWickReading: string;
  upperWickExceededFirst: boolean;
  lowerWickExceededFirst: boolean;
  brokeDefense: 'COMPRADORA' | 'VENDEDORA' | 'NENHUM';
  trappedInDefense: 'CORPO' | 'PAVIO' | 'AMBOS' | 'NENHUM';
  buyerInterest: boolean;
  sellerInterest: boolean;
  hasIdentifiableDefense: boolean;
  defenseIdentified: string;
  relevantLiquidity: string;
  preliminaryScenario:
    | 'CONTINUIDADE_ALTA'
    | 'REVERSAO_PARA_PUT'
    | 'CONTINUIDADE_BAIXA'
    | 'REVERSAO_PARA_CALL'
    | 'INDECISAO'
    | 'NENHUM';
  summary: EbookMultiPositionInfo;
  internalReason: string;
}

function fmtPrice(val: number): string {
  return val < 5 ? val.toFixed(5) : val < 200 ? val.toFixed(3) : val.toFixed(2);
}

function getCandleDirection(c: Candle, dojiTol: number): 'VERDE' | 'VERMELHA' | 'DOJI' {
  const diff = c.close - c.open;
  if (Math.abs(diff) <= dojiTol) return 'DOJI';
  return diff > 0 ? 'VERDE' : 'VERMELHA';
}

function toSummary(c: Candle): DoublePositionCandleSummary {
  return {
    time: c.from,
    open: c.open,
    close: c.close,
    min: c.min,
    max: c.max,
  };
}

function calcWickStats(c: Candle) {
  const totalRange = Math.max(1e-9, c.max - c.min);
  const bodySize = Math.abs(c.close - c.open);
  const upperWickSize = Math.max(0, c.max - Math.max(c.open, c.close));
  const lowerWickSize = Math.max(0, Math.min(c.open, c.close) - c.min);
  return {
    totalRange,
    bodySize,
    upperWickSize,
    lowerWickSize,
    bodyPercent: (bodySize / totalRange) * 100,
    upperWickPercent: (upperWickSize / totalRange) * 100,
    lowerWickPercent: (lowerWickSize / totalRange) * 100,
  };
}

interface DefenseReference {
  side: 'COMPRADORA' | 'VENDEDORA';
  label: string;
  levels: number[];
  extreme: number;
  openPrice: number;
}

function collectActiveDefenses(
  c1: Candle,
  c2: Candle,
  lots: EbookLotSegment[],
  microlots: EbookLotSegment[],
  buyerDefenses: EbookDefenseLevel[],
  sellerDefenses: EbookDefenseLevel[],
): DefenseReference[] {
  const refs: DefenseReference[] = [];
  const earliestCurrent = c1.from;

  for (const d of buyerDefenses) {
    if (d.expired || d.candleTime >= c2.from) continue;
    refs.push({
      side: 'COMPRADORA',
      label: `Defesa compradora (${fmtPrice(d.extremePrice)} / abert. ${fmtPrice(d.openPrice)})`,
      levels: [d.extremePrice, d.openPrice],
      extreme: d.extremePrice,
      openPrice: d.openPrice,
    });
  }

  for (const d of sellerDefenses) {
    if (d.expired || d.candleTime >= c2.from) continue;
    refs.push({
      side: 'VENDEDORA',
      label: `Defesa vendedora (${fmtPrice(d.extremePrice)} / abert. ${fmtPrice(d.openPrice)})`,
      levels: [d.extremePrice, d.openPrice],
      extreme: d.extremePrice,
      openPrice: d.openPrice,
    });
  }

  // Incluir também defesas de lotes solitários, microlotes e aberturas/extremos de lotes anteriores
  const allLots = [...lots, ...microlots];
  for (const lot of allLots) {
    if (lot.endTime >= earliestCurrent) continue;
    if (lot.side === 'COMPRA') {
      refs.push({
        side: 'COMPRADORA',
        label: `${lot.kind} comprador (${fmtPrice(lot.lowLevel)} – ${fmtPrice(lot.openLevel)})`,
        levels: [lot.lowLevel, lot.openLevel],
        extreme: lot.lowLevel,
        openPrice: lot.openLevel,
      });
    } else {
      refs.push({
        side: 'VENDEDORA',
        label: `${lot.kind} vendedor (${fmtPrice(lot.openLevel)} – ${fmtPrice(lot.highLevel)})`,
        levels: [lot.highLevel, lot.openLevel],
        extreme: lot.highLevel,
        openPrice: lot.openLevel,
      });
    }
  }

  return refs;
}

/**
 * Etapa 1 e 2 do Motor de Dupla Posição (somente velas fechadas):
 * - Identifica Dupla Posição de Compra (2 velas VERDES consecutivas + 2ª fecha dentro do pavio da 1ª)
 *   e Dupla Posição de Venda (2 velas VERMELHAS consecutivas + 2ª fecha dentro do pavio da 1ª).
 * - Interpreta pavio superior e inferior da 2ª vela, superação dos pavios da 1ª,
 *   rompimentos/travamentos em defesas dos lotes e liquidez pendente.
 */
export function identifyDoublePosition(
  closedCandles: Candle[],
  lots: EbookLotSegment[],
  microlots: EbookLotSegment[],
  buyerDefenses: EbookDefenseLevel[],
  sellerDefenses: EbookDefenseLevel[],
  pendingWicks: PendingWickLiquidityItem[],
  atr: number,
): DoublePositionIdentificationResult {
  const emptySummary: EbookMultiPositionInfo = {
    detected: false,
    classification: 'Nenhuma',
    secondWickHigh: null,
    secondWickLow: null,
    brokeDefense: false,
    connectedWithLot: false,
    pendingLiquidityAligned: false,
    note: 'Sem Dupla Posição ativa.',
  };

  if (closedCandles.length < 2) {
    return {
      identified: false,
      type: 'NENHUM',
      firstCandle: null,
      secondCandle: null,
      secondCandleClosedInFirstWick: 'NENHUM',
      upperWickReading: 'Histórico insuficiente de velas fechadas.',
      lowerWickReading: 'Histórico insuficiente de velas fechadas.',
      upperWickExceededFirst: false,
      lowerWickExceededFirst: false,
      brokeDefense: 'NENHUM',
      trappedInDefense: 'NENHUM',
      buyerInterest: false,
      sellerInterest: false,
      hasIdentifiableDefense: false,
      defenseIdentified: 'Nenhuma defesa identificável.',
      relevantLiquidity: 'Sem liquidez relevante identificada.',
      preliminaryScenario: 'NENHUM',
      summary: emptySummary,
      internalReason: 'São necessárias pelo menos 2 velas fechadas para avaliar Dupla Posição.',
    };
  }

  const c1 = closedCandles[closedCandles.length - 2];
  const c2 = closedCandles[closedCandles.length - 1];
  const safeAtr = Math.max(atr, Math.abs(c1.max - c1.min), 1e-6);
  const dojiTol = Math.max(safeAtr * 0.04, 1e-7);
  const wickTol = Math.max(safeAtr * 0.03, 1e-7);
  const breakTol = Math.max(safeAtr * 0.03, 1e-7);
  const trapTol = Math.max(safeAtr * 0.14, 1e-6);
  const eps = Math.max(safeAtr * 0.005, 1e-8);

  const d1 = getCandleDirection(c1, dojiTol);
  const d2 = getCandleDirection(c2, dojiTol);

  if (d1 === 'DOJI' || d2 === 'DOJI' || d1 !== d2) {
    return {
      identified: false,
      type: 'NENHUM',
      firstCandle: toSummary(c1),
      secondCandle: toSummary(c2),
      secondCandleClosedInFirstWick: 'NENHUM',
      upperWickReading: 'Padrão inexistente: velas não são consecutivas da mesma direção.',
      lowerWickReading: 'Padrão inexistente: velas não são consecutivas da mesma direção.',
      upperWickExceededFirst: false,
      lowerWickExceededFirst: false,
      brokeDefense: 'NENHUM',
      trappedInDefense: 'NENHUM',
      buyerInterest: false,
      sellerInterest: false,
      hasIdentifiableDefense: false,
      defenseIdentified: 'Não aplicável sem Dupla Posição.',
      relevantLiquidity: 'Não aplicável.',
      preliminaryScenario: 'NENHUM',
      summary: emptySummary,
      internalReason: `Velas fechadas (${d1} -> ${d2}) não formam par consecutivo da mesma cor.`,
    };
  }

  const dpType: 'COMPRA' | 'VENDA' = d1 === 'VERDE' ? 'COMPRA' : 'VENDA';

  // Regra de identificação: fechamento da 2ª vela dentro do pavio da 1ª
  const c1BodyTop = Math.max(c1.open, c1.close);
  const c1BodyBot = Math.min(c1.open, c1.close);
  const c1UpperSize = Math.max(0, c1.max - c1BodyTop);
  const c1LowerSize = Math.max(0, c1BodyBot - c1.min);

  const closedInUpperWick =
    c1UpperSize > wickTol &&
    c2.close > c1BodyTop + eps &&
    c2.close <= c1.max + eps;

  const closedInLowerWick =
    c1LowerSize > wickTol &&
    c2.close >= c1.min - eps &&
    c2.close < c1BodyBot - eps;

  let secondCandleClosedInFirstWick: 'PAVIO_SUPERIOR' | 'PAVIO_INFERIOR' | 'NENHUM' = 'NENHUM';
  if (closedInUpperWick) secondCandleClosedInFirstWick = 'PAVIO_SUPERIOR';
  else if (closedInLowerWick) secondCandleClosedInFirstWick = 'PAVIO_INFERIOR';

  if (secondCandleClosedInFirstWick === 'NENHUM') {
    return {
      identified: false,
      type: 'NENHUM',
      firstCandle: toSummary(c1),
      secondCandle: toSummary(c2),
      secondCandleClosedInFirstWick: 'NENHUM',
      upperWickReading: 'Segunda vela fechou fora dos pavios da primeira vela.',
      lowerWickReading: 'Segunda vela fechou fora dos pavios da primeira vela.',
      upperWickExceededFirst: c2.max > c1.max + wickTol,
      lowerWickExceededFirst: c2.min < c1.min - wickTol,
      brokeDefense: 'NENHUM',
      trappedInDefense: 'NENHUM',
      buyerInterest: false,
      sellerInterest: false,
      hasIdentifiableDefense: false,
      defenseIdentified: 'Não aplicável (fechamento fora do pavio da primeira vela).',
      relevantLiquidity: 'Sem validação de Dupla Posição.',
      preliminaryScenario: 'NENHUM',
      summary: emptySummary,
      internalReason: `Duas velas ${d1} consecutivas, porém fechamento da 2ª (${fmtPrice(c2.close)}) ficou fora dos pavios da 1ª (${fmtPrice(c1.min)}–${fmtPrice(c1BodyBot)} / ${fmtPrice(c1BodyTop)}–${fmtPrice(c1.max)}).`,
    };
  }

  // Leitura minuciosa dos pavios da 2ª vela
  const m2 = calcWickStats(c2);
  const upperWickExceededFirst = c2.max > c1.max + wickTol;
  const lowerWickExceededFirst = c2.min < c1.min - wickTol;

  // Defesas e lotes ativos
  const defenseRefs = collectActiveDefenses(c1, c2, lots, microlots, buyerDefenses, sellerDefenses);

  let brokeDefense: 'COMPRADORA' | 'VENDEDORA' | 'NENHUM' = 'NENHUM';
  let brokeDefenseLabel = '';
  for (const ref of defenseRefs) {
    if (ref.side === 'VENDEDORA') {
      const level = ref.extreme;
      const startedBelowOrInside = c2.open <= level + breakTol || c1.close <= level + breakTol;
      const pushedAbove = c2.max > level + breakTol || c2.close > level + breakTol;
      // Garante que a defesa estava próxima e relevante ao movimento
      const nearMovement = Math.abs(level - c1.max) <= safeAtr * 2.5 || (level >= c2.min && level <= c2.max);
      if (startedBelowOrInside && pushedAbove && nearMovement) {
        brokeDefense = 'VENDEDORA';
        brokeDefenseLabel = ref.label;
        break;
      }
    }
  }
  if (brokeDefense === 'NENHUM') {
    for (const ref of defenseRefs) {
      if (ref.side === 'COMPRADORA') {
        const level = ref.extreme;
        const startedAboveOrInside = c2.open >= level - breakTol || c1.close >= level - breakTol;
        const pushedBelow = c2.min < level - breakTol || c2.close < level - breakTol;
        const nearMovement = Math.abs(level - c1.min) <= safeAtr * 2.5 || (level >= c2.min && level <= c2.max);
        if (startedAboveOrInside && pushedBelow && nearMovement) {
          brokeDefense = 'COMPRADORA';
          brokeDefenseLabel = ref.label;
          break;
        }
      }
    }
  }

  // Travamento em defesa (corpo, pavio ou ambos)
  let bodyTrap = false;
  let wickTrap = false;
  const trappedLabels: string[] = [];
  const connectedLabels: string[] = [];

  for (const ref of defenseRefs) {
    for (const lvl of ref.levels) {
      const closeHit = Math.abs(c2.close - lvl) <= trapTol;
      const wickHit =
        (m2.upperWickSize > wickTol && Math.abs(c2.max - lvl) <= trapTol) ||
        (m2.lowerWickSize > wickTol && Math.abs(c2.min - lvl) <= trapTol);

      // Se rompeu claramente além do nível, não conta como travamento nesse mesmo nível
      const clearlyBrokenUp = dpType === 'COMPRA' && ref.side === 'VENDEDORA' && c2.close > lvl + trapTol;
      const clearlyBrokenDown = dpType === 'VENDA' && ref.side === 'COMPRADORA' && c2.close < lvl - trapTol;

      if (!clearlyBrokenUp && !clearlyBrokenDown) {
        if (closeHit) {
          bodyTrap = true;
          trappedLabels.push(`${ref.label} [corpo em ${fmtPrice(lvl)}]`);
        }
        if (wickHit) {
          wickTrap = true;
          trappedLabels.push(`${ref.label} [pavio em ${fmtPrice(lvl)}]`);
        }
      }

      const openNear = Math.abs(c2.open - lvl) <= trapTol * 1.4 || Math.abs(c1.open - lvl) <= trapTol * 1.4;
      const rangeNear = lvl >= c2.min - trapTol && lvl <= c2.max + trapTol;
      if (openNear || rangeNear) {
        connectedLabels.push(ref.label);
      }
    }
  }

  let trappedInDefense: 'CORPO' | 'PAVIO' | 'AMBOS' | 'NENHUM' = 'NENHUM';
  if (bodyTrap && wickTrap) trappedInDefense = 'AMBOS';
  else if (bodyTrap) trappedInDefense = 'CORPO';
  else if (wickTrap) trappedInDefense = 'PAVIO';

  // Verifica conexão com lote também pela relação já calculada
  const connectedLot = lots.find(
    (l) => l.endTime < c1.from && (l.priceRelation === 'CONEXAO' || l.priceRelation === 'ROMPIMENTO' || l.priceRelation === 'TRAVAMENTO'),
  );
  if (connectedLot) {
    connectedLabels.push(`${connectedLot.kind} (${connectedLot.priceRelation})`);
  }

  const hasIdentifiableDefense =
    brokeDefense !== 'NENHUM' ||
    trappedInDefense !== 'NENHUM' ||
    connectedLabels.length > 0;

  let defenseIdentified = 'Nenhuma defesa identificável na região atual';
  if (brokeDefense !== 'NENHUM' && trappedInDefense !== 'NENHUM') {
    defenseIdentified = `Rompeu ${brokeDefenseLabel}, porém travou em ${trappedLabels[0]}`;
  } else if (brokeDefense !== 'NENHUM') {
    defenseIdentified = `Rompimento de ${brokeDefenseLabel}`;
  } else if (trappedInDefense !== 'NENHUM') {
    defenseIdentified = `Travamento (${trappedInDefense}) em ${trappedLabels[0]}`;
  } else if (connectedLabels.length > 0) {
    defenseIdentified = `Conexão com ${connectedLabels[0]}`;
  }

  // Liquidez relevante dos pavios
  const openBuyLiquidity = pendingWicks.find((w) => w.side === 'COMPRA_PAVIO_SUP' && !w.closedByPrice);
  const openSellLiquidity = pendingWicks.find((w) => w.side === 'VENDA_PAVIO_INF' && !w.closedByPrice);
  let relevantLiquidity = 'Sem alvo de pavio pendente próximo';
  let pendingLiquidityAligned = false;

  if (dpType === 'COMPRA') {
    if (openBuyLiquidity && openBuyLiquidity.distanceAtr <= 3.0) {
      relevantLiquidity = `Liquidez pendente compradora acima em ${fmtPrice(openBuyLiquidity.price)} (${openBuyLiquidity.distanceAtr.toFixed(2)}x range)`;
      pendingLiquidityAligned = true;
    } else if (c2.max < c1.max - wickTol) {
      relevantLiquidity = `Liquidez imediata na ponta do pavio superior da 1ª vela (${fmtPrice(c1.max)}) a ser buscada`;
      pendingLiquidityAligned = true;
    } else if (openSellLiquidity && openSellLiquidity.distanceAtr <= 2.2) {
      relevantLiquidity = `Atenção: liquidez vendedora aberta abaixo em ${fmtPrice(openSellLiquidity.price)}`;
    }
  } else {
    if (openSellLiquidity && openSellLiquidity.distanceAtr <= 3.0) {
      relevantLiquidity = `Liquidez pendente vendedora abaixo em ${fmtPrice(openSellLiquidity.price)} (${openSellLiquidity.distanceAtr.toFixed(2)}x range)`;
      pendingLiquidityAligned = true;
    } else if (c2.min > c1.min + wickTol) {
      relevantLiquidity = `Liquidez imediata na ponta do pavio inferior da 1ª vela (${fmtPrice(c1.min)}) a ser buscada`;
      pendingLiquidityAligned = true;
    } else if (openBuyLiquidity && openBuyLiquidity.distanceAtr <= 2.2) {
      relevantLiquidity = `Atenção: liquidez compradora aberta acima em ${fmtPrice(openBuyLiquidity.price)}`;
    }
  }

  // Interpretação dos pavios da 2ª vela & interesse comprador/vendedor
  let upperWickReading = '';
  let lowerWickReading = '';
  let buyerInterest = false;
  let sellerInterest = false;
  let preliminaryScenario: DoublePositionIdentificationResult['preliminaryScenario'] = 'INDECISAO';

  const hasUpperWick2 = m2.upperWickSize > wickTol;
  const hasLowerWick2 = m2.lowerWickSize > wickTol;

  if (dpType === 'COMPRA') {
    const strongUpperRejection =
      (m2.upperWickPercent >= 42 || m2.upperWickSize >= m2.bodySize * 1.15) &&
      brokeDefense !== 'VENDEDORA';
    const clearUpperPush =
      hasUpperWick2 &&
      !strongUpperRejection &&
      (brokeDefense === 'VENDEDORA' ||
        upperWickExceededFirst ||
        pendingLiquidityAligned ||
        m2.upperWickPercent >= 12);

    const strongLowerSellPressure =
      hasLowerWick2 && (lowerWickExceededFirst || m2.lowerWickPercent >= 32 || brokeDefense === 'COMPRADORA');

    // Descrição pavio superior
    if (!hasUpperWick2) {
      upperWickReading = 'Sem pavio superior relevante na 2ª vela (fechamento cheio na máxima).';
    } else if (strongUpperRejection) {
      upperWickReading = `Pavio superior amplo (${m2.upperWickPercent.toFixed(1)}%) rejeitou região superior sem romper defesa — forte presença vendedora/rejeição compradora.`;
    } else if (brokeDefense === 'VENDEDORA') {
      upperWickReading = `Pavio superior (${m2.upperWickPercent.toFixed(1)}%) rompeu defesa vendedora e superou referência — forte interesse comprador na continuidade.`;
    } else if (upperWickExceededFirst) {
      upperWickReading = `Pavio superior (${m2.upperWickPercent.toFixed(1)}%) superou a máxima da 1ª vela, mostrando interesse comprador de avanço.`;
    } else {
      upperWickReading = `Pavio superior moderado (${m2.upperWickPercent.toFixed(1)}%) dentro do pavio da 1ª vela, mantendo espaço de liquidez compradora até ${fmtPrice(c1.max)}.`;
    }

    // Descrição pavio inferior
    if (!hasLowerWick2) {
      lowerWickReading = 'Sem pavio inferior relevante na 2ª vela (pressão vendedora ausente na base).';
    } else if (lowerWickExceededFirst) {
      lowerWickReading = `Pavio inferior (${m2.lowerWickPercent.toFixed(1)}%) superou a mínima da 1ª vela, revelando forte pressão/interesse vendedor na base.`;
    } else if (m2.lowerWickPercent >= 32) {
      lowerWickReading = `Pavio inferior expressivo (${m2.lowerWickPercent.toFixed(1)}%) indica entrada de vendedores disputando a região.`;
    } else {
      lowerWickReading = `Pavio inferior curto (${m2.lowerWickPercent.toFixed(1)}%), sem quebra de domínio comprador.`;
    }

    const twoSidedDispute =
      hasUpperWick2 &&
      hasLowerWick2 &&
      m2.upperWickPercent >= 28 &&
      m2.lowerWickPercent >= 28 &&
      m2.bodyPercent <= 44;

    // Classificação de interesse & cenário
    if (twoSidedDispute) {
      buyerInterest = true;
      sellerInterest = true;
      preliminaryScenario = 'INDECISAO';
    } else if (strongUpperRejection) {
      sellerInterest = true;
      buyerInterest = false;
      preliminaryScenario = 'REVERSAO_PARA_PUT';
    } else if (strongLowerSellPressure && (clearUpperPush || m2.bodyPercent >= 45)) {
      buyerInterest = clearUpperPush;
      sellerInterest = true;
      preliminaryScenario = 'INDECISAO';
    } else if (strongLowerSellPressure) {
      sellerInterest = true;
      buyerInterest = false;
      preliminaryScenario = 'REVERSAO_PARA_PUT';
    } else if (trappedInDefense !== 'NENHUM' && brokeDefense !== 'VENDEDORA') {
      buyerInterest = clearUpperPush;
      sellerInterest = trappedLabels.some((t) => t.includes('VENDEDORA'));
      preliminaryScenario = sellerInterest && buyerInterest ? 'INDECISAO' : sellerInterest ? 'REVERSAO_PARA_PUT' : 'INDECISAO';
    } else if (clearUpperPush || (m2.bodyPercent >= 55 && !hasLowerWick2)) {
      buyerInterest = true;
      sellerInterest = false;
      preliminaryScenario = 'CONTINUIDADE_ALTA';
    } else {
      preliminaryScenario = 'INDECISAO';
    }
  } else {
    // dpType === 'VENDA'
    const strongLowerRejection =
      (m2.lowerWickPercent >= 42 || m2.lowerWickSize >= m2.bodySize * 1.15) &&
      brokeDefense !== 'COMPRADORA';
    const clearLowerPush =
      hasLowerWick2 &&
      !strongLowerRejection &&
      (brokeDefense === 'COMPRADORA' ||
        lowerWickExceededFirst ||
        pendingLiquidityAligned ||
        m2.lowerWickPercent >= 12);

    const strongUpperBuyPressure =
      hasUpperWick2 && (upperWickExceededFirst || m2.upperWickPercent >= 32 || brokeDefense === 'VENDEDORA');

    // Descrição pavio inferior
    if (!hasLowerWick2) {
      lowerWickReading = 'Sem pavio inferior relevante na 2ª vela (fechamento cheio na mínima).';
    } else if (strongLowerRejection) {
      lowerWickReading = `Pavio inferior amplo (${m2.lowerWickPercent.toFixed(1)}%) rejeitou região inferior sem romper defesa — interesse comprador/exaustão vendedora.`;
    } else if (brokeDefense === 'COMPRADORA') {
      lowerWickReading = `Pavio inferior (${m2.lowerWickPercent.toFixed(1)}%) rompeu defesa compradora — forte interesse vendedor na continuidade de baixa.`;
    } else if (lowerWickExceededFirst) {
      lowerWickReading = `Pavio inferior (${m2.lowerWickPercent.toFixed(1)}%) superou a mínima da 1ª vela, demonstrando pressão vendedora ativa.`;
    } else {
      lowerWickReading = `Pavio inferior moderado (${m2.lowerWickPercent.toFixed(1)}%) dentro do pavio da 1ª vela, mantendo liquidez vendedora até ${fmtPrice(c1.min)}.`;
    }

    // Descrição pavio superior
    if (!hasUpperWick2) {
      upperWickReading = 'Sem pavio superior relevante na 2ª vela (pressão compradora ausente no topo).';
    } else if (upperWickExceededFirst) {
      upperWickReading = `Pavio superior (${m2.upperWickPercent.toFixed(1)}%) superou a máxima da 1ª vela, indicando forte pressão/interesse comprador.`;
    } else if (m2.upperWickPercent >= 32) {
      upperWickReading = `Pavio superior expressivo (${m2.upperWickPercent.toFixed(1)}%) mostra defesa compradora reagindo contra a queda.`;
    } else {
      upperWickReading = `Pavio superior curto (${m2.upperWickPercent.toFixed(1)}%), sem anular o domínio vendedor.`;
    }

    const twoSidedDispute =
      hasUpperWick2 &&
      hasLowerWick2 &&
      m2.upperWickPercent >= 28 &&
      m2.lowerWickPercent >= 28 &&
      m2.bodyPercent <= 44;

    if (twoSidedDispute) {
      buyerInterest = true;
      sellerInterest = true;
      preliminaryScenario = 'INDECISAO';
    } else if (strongLowerRejection) {
      buyerInterest = true;
      sellerInterest = false;
      preliminaryScenario = 'REVERSAO_PARA_CALL';
    } else if (strongUpperBuyPressure && (clearLowerPush || m2.bodyPercent >= 45)) {
      sellerInterest = clearLowerPush;
      buyerInterest = true;
      preliminaryScenario = 'INDECISAO';
    } else if (strongUpperBuyPressure) {
      buyerInterest = true;
      sellerInterest = false;
      preliminaryScenario = 'REVERSAO_PARA_CALL';
    } else if (trappedInDefense !== 'NENHUM' && brokeDefense !== 'COMPRADORA') {
      sellerInterest = clearLowerPush;
      buyerInterest = trappedLabels.some((t) => t.includes('COMPRADORA'));
      preliminaryScenario = buyerInterest && sellerInterest ? 'INDECISAO' : buyerInterest ? 'REVERSAO_PARA_CALL' : 'INDECISAO';
    } else if (clearLowerPush || (m2.bodyPercent >= 55 && !hasUpperWick2)) {
      sellerInterest = true;
      buyerInterest = false;
      preliminaryScenario = 'CONTINUIDADE_BAIXA';
    } else {
      preliminaryScenario = 'INDECISAO';
    }
  }

  let classification = 'Dupla posição de indecisão';
  if (preliminaryScenario === 'CONTINUIDADE_ALTA') classification = 'Dupla posição de compra com interesse comprador';
  else if (preliminaryScenario === 'CONTINUIDADE_BAIXA') classification = 'Dupla posição de venda com interesse vendedor';
  else if (preliminaryScenario === 'REVERSAO_PARA_PUT') classification = 'Dupla posição de compra com sinal de reversão (PUT)';
  else if (preliminaryScenario === 'REVERSAO_PARA_CALL') classification = 'Dupla posição de venda com sinal de reversão (CALL)';

  return {
    identified: true,
    type: dpType,
    firstCandle: toSummary(c1),
    secondCandle: toSummary(c2),
    secondCandleClosedInFirstWick,
    upperWickReading,
    lowerWickReading,
    upperWickExceededFirst,
    lowerWickExceededFirst,
    brokeDefense,
    trappedInDefense,
    buyerInterest,
    sellerInterest,
    hasIdentifiableDefense,
    defenseIdentified,
    relevantLiquidity,
    preliminaryScenario,
    summary: {
      detected: true,
      classification,
      secondWickHigh: c2.max,
      secondWickLow: c2.min,
      brokeDefense: brokeDefense !== 'NENHUM',
      connectedWithLot: connectedLabels.length > 0,
      pendingLiquidityAligned,
      note: `${classification} (fechamento no ${secondCandleClosedInFirstWick === 'PAVIO_SUPERIOR' ? 'pavio superior' : 'pavio inferior'} da 1ª vela; requer validação de defesa e confluências).`,
    },
    internalReason: `${classification}. ${defenseIdentified}.`,
  };
}

/**
 * Etapas 3 e 4 do Motor de Dupla Posição:
 * Integra a identificação e leitura dos pavios com todos os conceitos de A Lógica do Preço
 * (Primeiro Registo, Vela de Comando, Final de Taxa, Nova Alta/Baixa, Perante o Lote,
 * Lotes/Defesas, Pressões, Velas de Força, Desinstalação/Transferência e Liquidez Pendente),
 * aplicando rigorosamente as regras de bloqueio e confluência.
 */
export function confirmAndDecideDoublePosition(
  id: DoublePositionIdentificationResult,
  ctx: DoublePositionContext,
  formingCandleExcluded = false,
): DoublePositionDetailSnapshot {
  if (!id.identified || !id.firstCandle || !id.secondCandle) {
    return {
      identified: false,
      type: 'NENHUM',
      state: 'NAO_CONFIRMADO',
      scenario: 'NENHUM',
      firstCandle: id.firstCandle,
      secondCandle: id.secondCandle,
      secondCandleClosedInFirstWick: id.secondCandleClosedInFirstWick,
      upperWickReading: id.upperWickReading,
      lowerWickReading: id.lowerWickReading,
      upperWickExceededFirst: id.upperWickExceededFirst,
      lowerWickExceededFirst: id.lowerWickExceededFirst,
      brokeDefense: id.brokeDefense,
      trappedInDefense: id.trappedInDefense,
      buyerInterest: false,
      sellerInterest: false,
      defenseIdentified: id.defenseIdentified,
      relevantLiquidity: id.relevantLiquidity,
      confluencesFound: [],
      contradictions: [id.internalReason],
      nextCandleReading: 'AGUARDAR',
      decision: 'AGUARDAR',
      explanation: `${id.internalReason}${formingCandleExcluded ? ' Vela em formação excluída da confirmação.' : ''} Decisão: AGUARDAR.`,
    };
  }

  const confluencesFound: string[] = [];
  const contradictions: string[] = [];
  let scenario = id.preliminaryScenario;
  const c2Time = id.secondCandle.time;

  // Bloqueios globais de integridade e metodologia
  if (!ctx.dataFresh) {
    contradictions.push('Dados de mercado atrasados ou incompletos.');
  }
  if (!ctx.expirationCompatible) {
    contradictions.push('Expiração ou volatilidade incompatível com o período gráfico.');
  }
  if (!id.hasIdentifiableDefense) {
    contradictions.push('Sem defesa identificável de lote/posicionamento para validar a Dupla Posição.');
  }
  if (ctx.finalRateCandle.detected && ctx.finalRateCandle.candleTime === c2Time) {
    contradictions.push('Vela Final de Taxa encerrou o movimento na segunda vela — aguardar nova posição.');
  }
  if (ctx.triplePosition.detected) {
    contradictions.push(`Tripla Posição ativa (${ctx.triplePosition.classification}) indica região congestionada/indecisa.`);
  }
  if (ctx.pressures.indecisionByConflictOrTrap) {
    contradictions.push(`Conflito ou travamento nas pressões dos pavios (${ctx.pressures.summary}).`);
  }

  // Avaliação direcional conforme o cenário
  if (scenario === 'CONTINUIDADE_ALTA') {
    if (id.brokeDefense === 'VENDEDORA') confluencesFound.push('Rompimento de defesa vendedora na 2ª vela');
    if (id.upperWickExceededFirst) confluencesFound.push('Pavio superior da 2ª vela superou a máxima da 1ª');
    if (id.summary.pendingLiquidityAligned) confluencesFound.push(id.relevantLiquidity);

    if (ctx.commandCandleEbook.detected && !ctx.commandCandleEbook.expired && ctx.commandCandleEbook.direction === 'ALTA') {
      confluencesFound.push('Domínio de Vela de Comando de alta ativo');
    }
    if (ctx.novaAltaBaixa.classification === 'NOVA_ALTA_FORTE') {
      confluencesFound.push('Nova Alta Forte confirmada');
    } else if (ctx.novaAltaBaixa.classification === 'NOVA_ALTA_FRACA') {
      confluencesFound.push('Nova Alta Fraca alinhada com avanço comprador');
    }
    if (ctx.peranteLote.classification === 'NOVA_ALTA_PERANTE_LOTE') {
      confluencesFound.push('Nova Alta Perante o Lote confirmada');
    }
    if (ctx.newPosition.detected) {
      confluencesFound.push(`Nova posição ativa (${ctx.newPosition.trigger})`);
    }
    if (ctx.pressures.altaDetected || ctx.pressures.novaAltaDetected) {
      confluencesFound.push('Pressão de alta alinhada nos pavios');
    }
    if (ctx.strengthCandle.detected && (ctx.strengthCandle.kind === 'FORCA_COMPRADORA' || ctx.strengthCandle.kind === 'APOS_DUPLA_POSICAO')) {
      confluencesFound.push(`Vela de força compradora (${ctx.strengthCandle.kind})`);
    }
    if (ctx.deinstallTransfer.transferDetected && ctx.deinstallTransfer.transferDirection === 'COMPRADORA') {
      confluencesFound.push('Transferência compradora confirmada');
    }
    if (ctx.firstRecord.identified && ctx.firstRecord.activeRecord?.direction === 'COMPRA') {
      if (ctx.firstRecord.decision === 'CALL' || ctx.firstRecord.returnAnalysis.defenseDetected) {
        confluencesFound.push('Primeiro Registo de compra com defesa confirmada');
      }
    }

    // Contradições contra continuação de compra
    if (id.trappedInDefense !== 'NENHUM' && id.brokeDefense !== 'VENDEDORA') {
      contradictions.push(`2ª vela travada (${id.trappedInDefense}) em defesa na região — risco de reversão.`);
    }
    if (ctx.pressures.baixaDetected || ctx.pressures.novaBaixaDetected) {
      contradictions.push('Pressão de baixa contrária detectada nos pavios.');
    }
    if (ctx.peranteLote.classification === 'TRAVADO_NO_LOTE' || ctx.peranteLote.classification === 'NOVA_BAIXA_PERANTE_LOTE') {
      contradictions.push(`Conflito Perante o Lote (${ctx.peranteLote.classification}).`);
    }
    if (ctx.firstRecord.decision === 'PUT') {
      contradictions.push('Primeiro Registo aponta confluência contrária (PUT).');
    }
    if (ctx.deinstallTransfer.deinstallationDetected && ctx.deinstallTransfer.deinstallationBias === 'VENDA') {
      contradictions.push('Desinstalação vendedora no topo contradiz continuação de compra.');
    }
    if (ctx.strengthCandle.nearOppositeStrengthTrap) {
      contradictions.push('Travamento próximo a vela de força contrária.');
    }
  } else if (scenario === 'CONTINUIDADE_BAIXA') {
    if (id.brokeDefense === 'COMPRADORA') confluencesFound.push('Rompimento de defesa compradora na 2ª vela');
    if (id.lowerWickExceededFirst) confluencesFound.push('Pavio inferior da 2ª vela superou a mínima da 1ª');
    if (id.summary.pendingLiquidityAligned) confluencesFound.push(id.relevantLiquidity);

    if (ctx.commandCandleEbook.detected && !ctx.commandCandleEbook.expired && ctx.commandCandleEbook.direction === 'BAIXA') {
      confluencesFound.push('Domínio de Vela de Comando de baixa ativo');
    }
    if (ctx.novaAltaBaixa.classification === 'NOVA_BAIXA_FORTE') {
      confluencesFound.push('Nova Baixa Forte confirmada');
    } else if (ctx.novaAltaBaixa.classification === 'NOVA_BAIXA_FRACA') {
      confluencesFound.push('Nova Baixa Fraca alinhada com avanço vendedor');
    }
    if (ctx.peranteLote.classification === 'NOVA_BAIXA_PERANTE_LOTE') {
      confluencesFound.push('Nova Baixa Perante o Lote confirmada');
    }
    if (ctx.newPosition.detected) {
      confluencesFound.push(`Nova posição ativa (${ctx.newPosition.trigger})`);
    }
    if (ctx.pressures.baixaDetected || ctx.pressures.novaBaixaDetected) {
      confluencesFound.push('Pressão de baixa alinhada nos pavios');
    }
    if (ctx.strengthCandle.detected && (ctx.strengthCandle.kind === 'FORCA_VENDEDORA' || ctx.strengthCandle.kind === 'APOS_DUPLA_POSICAO')) {
      confluencesFound.push(`Vela de força vendedora (${ctx.strengthCandle.kind})`);
    }
    if (ctx.deinstallTransfer.transferDetected && ctx.deinstallTransfer.transferDirection === 'VENDEDORA') {
      confluencesFound.push('Transferência vendedora confirmada');
    }
    if (ctx.firstRecord.identified && ctx.firstRecord.activeRecord?.direction === 'VENDA') {
      if (ctx.firstRecord.decision === 'PUT' || ctx.firstRecord.returnAnalysis.defenseDetected) {
        confluencesFound.push('Primeiro Registo de venda com defesa confirmada');
      }
    }

    // Contradições contra continuação de venda
    if (id.trappedInDefense !== 'NENHUM' && id.brokeDefense !== 'COMPRADORA') {
      contradictions.push(`2ª vela travada (${id.trappedInDefense}) em defesa na região — risco de reversão.`);
    }
    if (ctx.pressures.altaDetected || ctx.pressures.novaAltaDetected) {
      contradictions.push('Pressão de alta contrária detectada nos pavios.');
    }
    if (ctx.peranteLote.classification === 'TRAVADO_NO_LOTE' || ctx.peranteLote.classification === 'NOVA_ALTA_PERANTE_LOTE') {
      contradictions.push(`Conflito Perante o Lote (${ctx.peranteLote.classification}).`);
    }
    if (ctx.firstRecord.decision === 'CALL') {
      contradictions.push('Primeiro Registo aponta confluência contrária (CALL).');
    }
    if (ctx.deinstallTransfer.deinstallationDetected && ctx.deinstallTransfer.deinstallationBias === 'COMPRA') {
      contradictions.push('Desinstalação compradora no fundo contradiz continuação de venda.');
    }
    if (ctx.strengthCandle.nearOppositeStrengthTrap) {
      contradictions.push('Travamento próximo a vela de força contrária.');
    }
  } else if (scenario === 'REVERSAO_PARA_PUT') {
    if (id.sellerInterest) confluencesFound.push('Rejeição no pavio da 2ª vela aponta interesse vendedor');
    if (id.trappedInDefense !== 'NENHUM') confluencesFound.push(`Travamento (${id.trappedInDefense}) em defesa vendedora`);
    if (ctx.deinstallTransfer.deinstallationDetected && ctx.deinstallTransfer.deinstallationBias === 'VENDA') {
      confluencesFound.push('Desinstalação vendedora no topo confirma exaustão compradora');
    }
    if (ctx.deinstallTransfer.transferDetected && ctx.deinstallTransfer.transferDirection === 'VENDEDORA') {
      confluencesFound.push('Transferência de vendedores confirmada');
    }
    if (ctx.pressures.baixaDetected || ctx.pressures.novaBaixaDetected) {
      confluencesFound.push('Pressão de baixa nos pavios');
    }
    if (ctx.firstRecord.decision === 'PUT' || (ctx.firstRecord.activeRecord?.direction === 'VENDA' && ctx.firstRecord.returnAnalysis.defenseDetected)) {
      confluencesFound.push('Primeiro Registo de venda defendido');
    }
    if (ctx.commandCandleEbook.detected && !ctx.commandCandleEbook.expired && ctx.commandCandleEbook.direction === 'BAIXA') {
      confluencesFound.push('Domínio de Comando de baixa acima');
    }

    if (id.brokeDefense === 'VENDEDORA') {
      contradictions.push('Defesa vendedora foi rompida — contradiz cenário de reversão para PUT.');
    }
    if (ctx.pressures.altaDetected || ctx.pressures.novaAltaDetected) {
      contradictions.push('Pressão compradora ainda ativa contradiz reversão imediata para PUT.');
    }
  } else if (scenario === 'REVERSAO_PARA_CALL') {
    if (id.buyerInterest) confluencesFound.push('Rejeição no pavio da 2ª vela aponta interesse comprador');
    if (id.trappedInDefense !== 'NENHUM') confluencesFound.push(`Travamento (${id.trappedInDefense}) em defesa compradora`);
    if (ctx.deinstallTransfer.deinstallationDetected && ctx.deinstallTransfer.deinstallationBias === 'COMPRA') {
      confluencesFound.push('Desinstalação compradora no fundo confirma exaustão vendedora');
    }
    if (ctx.deinstallTransfer.transferDetected && ctx.deinstallTransfer.transferDirection === 'COMPRADORA') {
      confluencesFound.push('Transferência de compradores confirmada');
    }
    if (ctx.pressures.altaDetected || ctx.pressures.novaAltaDetected) {
      confluencesFound.push('Pressão de alta nos pavios');
    }
    if (ctx.firstRecord.decision === 'CALL' || (ctx.firstRecord.activeRecord?.direction === 'COMPRA' && ctx.firstRecord.returnAnalysis.defenseDetected)) {
      confluencesFound.push('Primeiro Registo de compra defendido');
    }
    if (ctx.commandCandleEbook.detected && !ctx.commandCandleEbook.expired && ctx.commandCandleEbook.direction === 'ALTA') {
      confluencesFound.push('Domínio de Comando de alta abaixo');
    }

    if (id.brokeDefense === 'COMPRADORA') {
      contradictions.push('Defesa compradora foi rompida — contradiz cenário de reversão para CALL.');
    }
    if (ctx.pressures.baixaDetected || ctx.pressures.novaBaixaDetected) {
      contradictions.push('Pressão vendedora ainda ativa contradiz reversão imediata para CALL.');
    }
  } else {
    // INDECISAO
    contradictions.push('Leitura dos pavios da 2ª vela demonstra indecisão ou disputa simultânea entre compradores e vendedores.');
  }

  // Se houver contradições diretas de indecisão em cenário de continuidade, manter transparência
  let nextCandleReading = 'AGUARDAR';
  let decision: TradeDirection | 'AGUARDAR' = 'AGUARDAR';

  if (scenario === 'CONTINUIDADE_ALTA') {
    nextCandleReading = 'CALL NA PRÓXIMA VELA';
    if (contradictions.length === 0 && id.hasIdentifiableDefense && id.buyerInterest && !id.sellerInterest && confluencesFound.length >= 2) {
      decision = 'CALL';
    }
  } else if (scenario === 'CONTINUIDADE_BAIXA') {
    nextCandleReading = 'PUT NA PRÓXIMA VELA';
    if (contradictions.length === 0 && id.hasIdentifiableDefense && id.sellerInterest && !id.buyerInterest && confluencesFound.length >= 2) {
      decision = 'PUT';
    }
  } else if (scenario === 'REVERSAO_PARA_PUT') {
    nextCandleReading = 'PROCURAR CONFLUÊNCIAS PARA PUT';
    if (contradictions.length === 0 && id.hasIdentifiableDefense && id.sellerInterest && confluencesFound.length >= 3) {
      decision = 'PUT';
    }
  } else if (scenario === 'REVERSAO_PARA_CALL') {
    nextCandleReading = 'PROCURAR CONFLUÊNCIAS PARA CALL';
    if (contradictions.length === 0 && id.hasIdentifiableDefense && id.buyerInterest && confluencesFound.length >= 3) {
      decision = 'CALL';
    }
  } else {
    nextCandleReading = 'AGUARDAR';
    decision = 'AGUARDAR';
  }

  // Explicação clara e objetiva em português
  const tipoTxt = id.type === 'COMPRA' ? 'Dupla Posição de compra' : 'Dupla Posição de venda';
  const wickTxt =
    id.secondCandleClosedInFirstWick === 'PAVIO_SUPERIOR' ? 'pavio superior' : 'pavio inferior';

  let explanation = '';
  if (decision === 'CALL' || decision === 'PUT') {
    explanation = `${tipoTxt} confirmada com fechamento da 2ª vela no ${wickTxt} da 1ª (${fmtPrice(id.secondCandle.close)}), ${id.defenseIdentified.toLowerCase()}, alinhada com ${confluencesFound.slice(0, 3).join('; ')}. Leitura: ${nextCandleReading}. Decisão: ${decision}.`;
  } else if (contradictions.length > 0) {
    explanation = `${tipoTxt} identificada (${wickTxt}), leitura: ${nextCandleReading}, porém bloqueada: ${contradictions[0]} Decisão: AGUARDAR.`;
  } else {
    explanation = `${tipoTxt} identificada (${wickTxt}), leitura: ${nextCandleReading}, mas apenas ${confluencesFound.length} confluência(s) encontrada(s) — insuficiente para entrada segura sem confirmação adicional. Decisão: AGUARDAR.`;
  }

  return {
    identified: true,
    type: id.type,
    state: 'CONFIRMADO',
    scenario,
    firstCandle: id.firstCandle,
    secondCandle: id.secondCandle,
    secondCandleClosedInFirstWick: id.secondCandleClosedInFirstWick,
    upperWickReading: id.upperWickReading,
    lowerWickReading: id.lowerWickReading,
    upperWickExceededFirst: id.upperWickExceededFirst,
    lowerWickExceededFirst: id.lowerWickExceededFirst,
    brokeDefense: id.brokeDefense,
    trappedInDefense: id.trappedInDefense,
    buyerInterest: id.buyerInterest,
    sellerInterest: id.sellerInterest,
    defenseIdentified: id.defenseIdentified,
    relevantLiquidity: id.relevantLiquidity,
    confluencesFound,
    contradictions,
    nextCandleReading,
    decision,
    explanation,
  };
}

/**
 * Função de conveniência para uso direto ou testes unitários isolados,
 * aplicando filtragem estrita de velas fechadas quando serverTimestampSec é informado.
 */
export function evaluateDoublePosition(params: {
  closedCandles: Candle[];
  atr: number;
  ctx: DoublePositionContext;
  formingCandleExcluded?: boolean;
}): {
  identification: DoublePositionIdentificationResult;
  detail: DoublePositionDetailSnapshot;
} {
  const identification = identifyDoublePosition(
    params.closedCandles,
    params.ctx.activeLots,
    params.ctx.microlots,
    params.ctx.buyerDefenses,
    params.ctx.sellerDefenses,
    params.ctx.pendingWickLiquidity,
    params.atr,
  );
  const detail = confirmAndDecideDoublePosition(
    identification,
    params.ctx,
    params.formingCandleExcluded ?? false,
  );
  return { identification, detail };
}
