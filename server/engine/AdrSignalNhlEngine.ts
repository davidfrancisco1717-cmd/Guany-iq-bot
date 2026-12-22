import type { Candle } from '../../shared/types.ts';

export interface AdrSignalNhlResult {
  signal: 'CALL' | 'PUT' | 'HOLD';
  rule: string;
  scoreBonus: number;
  matched: boolean;
  details: {
    ruleName: string;
    isUpA: boolean;
    isUpB: boolean;
    reversal: boolean;
  };
}

export function evaluateAdrSignalNhl(candles: Candle[]): AdrSignalNhlResult {
  if (!Array.isArray(candles) || candles.length < 2) {
    return {
      signal: 'HOLD',
      rule: 'NONE',
      scoreBonus: 0,
      matched: false,
      details: { ruleName: 'INSUFFICIENT_CANDLES', isUpA: false, isUpB: false, reversal: false },
    };
  }

  const ps_a = candles[candles.length - 2]; // position a (index 1 from end)
  const ps_b = candles[candles.length - 1]; // position b (index 0 from end)

  const isUp = (c: Candle) => c.close > c.open;
  const isDown = (c: Candle) => c.close < c.open;
  const getTop = (c: Candle) => Math.max(c.open, c.close);
  const getBottom = (c: Candle) => Math.min(c.open, c.close);
  const hasWickTop = (c: Candle) => c.max > getTop(c);
  const hasWickBottom = (c: Candle) => c.min < getBottom(c);

  const getCandlePoint = (c: Candle) => {
    return {
      p1: c.max,
      p2: getTop(c),
      p3: getBottom(c),
      p4: c.min,
    };
  };

  const a = getCandlePoint(ps_a);
  const b = getCandlePoint(ps_b);

  const upA = isUp(ps_a);
  const downA = isDown(ps_a);
  const upB = isUp(ps_b);
  const downB = isDown(ps_b);

  let show_na1 = false;
  let show_na2 = false;
  let show_na3 = false;
  let show_na4 = false;
  let show_na5 = false;

  let show_nb1 = false;
  let show_nb2 = false;
  let show_nb3 = false;
  let show_nb4 = false;
  let show_nb5 = false;

  // UP => (a = b) => continuation
  if (upA && upB) {
    show_na1 = hasWickTop(ps_a) && hasWickTop(ps_b) && hasWickBottom(ps_b) && b.p2 > a.p1 && b.p1 > b.p2;
  }
  // UP => (a <> b) => reversal
  else if (downA && upB) {
    show_na2 = hasWickBottom(ps_a) && hasWickBottom(ps_b) && hasWickTop(ps_b) && b.p2 > a.p1 && b.p1 > b.p2 && b.p4 > a.p4;
    show_na3 = hasWickBottom(ps_a) && Math.abs(b.p3 - b.p4) <= 1e-9 && hasWickTop(ps_b) && b.p1 > a.p1 && b.p2 < a.p2;
    show_na4 = hasWickBottom(ps_a) && hasWickBottom(ps_b) && hasWickTop(ps_b) && b.p2 > a.p2 && b.p2 < a.p1 && b.p1 > a.p1 && b.p1 > b.p2 && b.p4 > a.p4;
    show_na5 = hasWickBottom(ps_a) && hasWickBottom(ps_b) && hasWickTop(ps_b) && b.p1 > a.p1 && b.p2 < a.p2 && b.p4 > a.p4;
  }

  // DOWN => (a = b) => continuation
  if (downA && downB) {
    show_nb1 = hasWickBottom(ps_a) && hasWickBottom(ps_b) && hasWickTop(ps_b) && b.p3 < a.p4 && b.p4 < b.p3;
  }
  // DOWN => (a <> b) => reversal
  else if (upA && downB) {
    show_nb2 = hasWickTop(ps_a) && hasWickTop(ps_b) && hasWickBottom(ps_b) && b.p3 < a.p4 && b.p4 < b.p3 && b.p1 < a.p1;
    show_nb3 = hasWickTop(ps_a) && Math.abs(b.p2 - b.p1) <= 1e-9 && hasWickBottom(ps_b) && b.p4 < a.p4 && b.p3 > a.p3;
    show_nb4 = hasWickTop(ps_a) && hasWickTop(ps_b) && hasWickBottom(ps_b) && b.p3 < a.p3 && b.p3 > a.p4 && b.p4 < a.p4 && b.p4 < b.p3 && b.p1 < a.p1;
    show_nb5 = hasWickTop(ps_a) && hasWickTop(ps_b) && hasWickBottom(ps_b) && b.p4 < a.p4 && b.p3 > a.p3 && b.p1 < a.p1;
  }

  let matched = false;
  let ruleName = 'NONE';
  let signal: 'CALL' | 'PUT' | 'HOLD' = 'HOLD';

  if (show_na1) { matched = true; ruleName = 'NA1 (UP Cont)'; signal = 'CALL'; }
  else if (show_na2) { matched = true; ruleName = 'NA2 (UP Rev)'; signal = 'CALL'; }
  else if (show_na3) { matched = true; ruleName = 'NA3 (UP Rev)'; signal = 'CALL'; }
  else if (show_na4) { matched = true; ruleName = 'NA4 (UP Rev)'; signal = 'CALL'; }
  else if (show_na5) { matched = true; ruleName = 'NA5 (UP Rev)'; signal = 'CALL'; }
  else if (show_nb1) { matched = true; ruleName = 'NB1 (DOWN Cont)'; signal = 'PUT'; }
  else if (show_nb2) { matched = true; ruleName = 'NB2 (DOWN Rev)'; signal = 'PUT'; }
  else if (show_nb3) { matched = true; ruleName = 'NB3 (DOWN Rev)'; signal = 'PUT'; }
  else if (show_nb4) { matched = true; ruleName = 'NB4 (DOWN Rev)'; signal = 'PUT'; }
  else if (show_nb5) { matched = true; ruleName = 'NB5 (DOWN Rev)'; signal = 'PUT'; }

  return {
    signal,
    rule: ruleName,
    scoreBonus: matched ? 14 : 0,
    matched,
    details: {
      ruleName,
      isUpA: upA,
      isUpB: upB,
      reversal: (downA && upB) || (upA && downB),
    },
  };
}
