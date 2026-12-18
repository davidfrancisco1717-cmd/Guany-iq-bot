import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { getBrokerLabel } from '../../shared/market.ts';
import type {
  BrokerId,
  Candle,
  IndicatorSnapshot,
  LogicaDoPrecoSnapshot,
  PriceActionSnapshot,
} from '../../shared/types.ts';
import { useBrokerTheme } from '../context/ThemeContext.tsx';
import { DEFAULT_VISUAL_PREFS, type TerminalVisualPrefs } from '../types/navigation.ts';

interface CandlestickChartProps {
  asset: string;
  broker?: BrokerId;
  candles: Candle[];
  indicators?: IndicatorSnapshot;
  priceAction?: PriceActionSnapshot;
  logicaDoPreco?: LogicaDoPrecoSnapshot;
  visualPrefs?: TerminalVisualPrefs;
}

function computeEmaSeries(closes: number[], period: number): number[] {
  if (closes.length === 0) return [];
  const k = 2 / (period + 1);
  const res = [closes[0]];
  for (let i = 1; i < closes.length; i++) {
    res.push(closes[i] * k + res[i - 1] * (1 - k));
  }
  return res;
}

function computeBbSeries(closes: number[], period = 20, mult = 2) {
  const upper: (number | null)[] = [];
  const lower: (number | null)[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < period - 1) {
      upper.push(null);
      lower.push(null);
      continue;
    }
    const slice = closes.slice(i - period + 1, i + 1);
    const mean = slice.reduce((a, b) => a + b, 0) / period;
    const std = Math.sqrt(slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period);
    upper.push(mean + mult * std);
    lower.push(mean - mult * std);
  }
  return { upper, lower };
}

export function CandlestickChart({
  asset,
  broker = 'IQ_OPTION',
  candles,
  indicators,
  priceAction,
  logicaDoPreco,
  visualPrefs = DEFAULT_VISUAL_PREFS,
}: CandlestickChartProps) {
  const { theme } = useBrokerTheme();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [dimensions, setDimensions] = useState({ width: 800, height: 390 });

  // Zoom (visible candle count: 24 to 120) & historical pan offset (candles from latest)
  const [visibleCount, setVisibleCount] = useState<number>(64);
  const [panOffset, setPanOffset] = useState<number>(0);
  const [showLegend, setShowLegend] = useState<boolean>(false);
  const dragStartRef = useRef<{ x: number; startOffset: number } | null>(null);

  useEffect(() => {
    setPanOffset(0);
    setHoverIndex(null);
  }, [asset]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(290, Math.floor(entry.contentRect.width));
        const h = w < 640 ? 295 : 400;
        setDimensions({ width: w, height: h });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const maxOffset = Math.max(0, candles.length - Math.min(visibleCount, candles.length));
  const clampedOffset = Math.max(0, Math.min(panOffset, maxOffset));

  const visibleSlice = useMemo(() => {
    if (candles.length === 0) return { startIdx: 0, list: [] as Candle[] };
    const endIdx = Math.max(0, candles.length - clampedOffset);
    const startIdx = Math.max(0, endIdx - visibleCount);
    return { startIdx, list: candles.slice(startIdx, endIdx) };
  }, [candles, clampedOffset, visibleCount]);

  const visibleCandles = visibleSlice.list;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = dimensions.width * dpr;
    canvas.height = dimensions.height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const w = dimensions.width;
    const h = dimensions.height;
    const padLeft = 10;
    const padRight = w < 480 ? 64 : 76;
    const padTop = 20;
    const padBottom = 28;
    const plotW = Math.max(40, w - padLeft - padRight);
    const plotH = Math.max(40, h - padTop - padBottom);

    // Broker-themed deep canvas background
    ctx.fillStyle = theme.bgCanvas;
    ctx.fillRect(0, 0, w, h);

    if (visibleCandles.length === 0) {
      ctx.fillStyle = theme.textSecondary;
      ctx.font = '13px "DM Sans", sans-serif';
      ctx.textAlign = 'center';
      const brokerName = getBrokerLabel(broker);
      ctx.fillText(`A aguardar velas reais de ${asset} (${brokerName})...`, w / 2, h / 2);
      return;
    }

    const allCloses = candles.map((c) => c.close);
    const fullEma9 = computeEmaSeries(allCloses, 9);
    const fullEma21 = computeEmaSeries(allCloses, 21);
    const fullBb = computeBbSeries(allCloses, 20, 2);

    const sliceStart = visibleSlice.startIdx;
    const ema9 = fullEma9.slice(sliceStart, sliceStart + visibleCandles.length);
    const ema21 = fullEma21.slice(sliceStart, sliceStart + visibleCandles.length);
    const bbUpper = fullBb.upper.slice(sliceStart, sliceStart + visibleCandles.length);
    const bbLower = fullBb.lower.slice(sliceStart, sliceStart + visibleCandles.length);

    let minPrice = Math.min(...visibleCandles.map((c) => c.min));
    let maxPrice = Math.max(...visibleCandles.map((c) => c.max));
    if (visualPrefs.showAuxIndicatorsOnChart) {
      for (let i = 0; i < visibleCandles.length; i++) {
        if (bbUpper[i] !== null) maxPrice = Math.max(maxPrice, bbUpper[i]!);
        if (bbLower[i] !== null) minPrice = Math.min(minPrice, bbLower[i]!);
      }
    }
    if (indicators?.supportLevel) minPrice = Math.min(minPrice, indicators.supportLevel);
    if (indicators?.resistanceLevel) maxPrice = Math.max(maxPrice, indicators.resistanceLevel);

    const priceRange = Math.max(1e-6, maxPrice - minPrice);
    minPrice -= priceRange * 0.07;
    maxPrice += priceRange * 0.07;
    const fullRange = maxPrice - minPrice;

    const yFor = (price: number) => padTop + ((maxPrice - price) / fullRange) * plotH;
    const stepX = plotW / visibleCandles.length;
    const bodyW = Math.max(3, Math.min(14, stepX * 0.64));
    const decimals = maxPrice < 5 ? 5 : maxPrice < 200 ? 3 : 2;

    // Grid lines
    ctx.strokeStyle = theme.borderMuted;
    ctx.lineWidth = 1;
    ctx.font = '10.5px "JetBrains Mono", monospace';
    ctx.fillStyle = theme.textMuted;
    ctx.textAlign = 'left';

    const gridRows = 5;
    for (let i = 0; i <= gridRows; i++) {
      const y = padTop + (plotH / gridRows) * i;
      const p = maxPrice - (fullRange / gridRows) * i;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(w - padRight, y);
      ctx.stroke();
      ctx.fillText(p.toFixed(decimals), w - padRight + 6, y + 4);
    }

    // SMC Order Blocks & Fair Value Gaps & BSL/SSL
    if (visualPrefs.showSmcZonesOnChart && priceAction) {
      for (const ob of priceAction.orderBlocks.slice(-3)) {
        const yTop = Math.max(padTop, yFor(ob.high));
        const yBot = Math.min(h - padBottom, yFor(ob.low));
        if (yBot <= yTop) continue;
        ctx.fillStyle =
          ob.type === 'BULLISH_OB' ? 'rgba(0, 255, 136, 0.08)' : 'rgba(255, 70, 85, 0.08)';
        ctx.fillRect(padLeft, yTop, plotW, yBot - yTop);
        ctx.fillStyle = ob.type === 'BULLISH_OB' ? '#00FF88' : '#FF4655';
        ctx.font = '600 9px "JetBrains Mono", monospace';
        ctx.fillText(ob.type === 'BULLISH_OB' ? 'OB+' : 'OB-', padLeft + 6, yTop + 10);
      }

      for (const fvg of priceAction.fairValueGaps.slice(-2)) {
        const yTop = Math.max(padTop, yFor(fvg.top));
        const yBot = Math.min(h - padBottom, yFor(fvg.bottom));
        if (yBot <= yTop) continue;
        ctx.fillStyle = 'rgba(245, 196, 81, 0.07)';
        ctx.fillRect(padLeft, yTop, plotW, yBot - yTop);
        ctx.fillStyle = '#F5C451';
        ctx.font = '600 9px "JetBrains Mono", monospace';
        ctx.fillText('FVG', padLeft + 34, yTop + 10);
      }

      ctx.save();
      ctx.setLineDash([3, 3]);
      if (priceAction.nearestBSL !== null) {
        const bslY = yFor(priceAction.nearestBSL);
        if (bslY >= padTop && bslY <= h - padBottom) {
          ctx.strokeStyle = 'rgba(245, 196, 81, 0.45)';
          ctx.beginPath();
          ctx.moveTo(padLeft, bslY);
          ctx.lineTo(w - padRight, bslY);
          ctx.stroke();
          ctx.fillStyle = '#F5C451';
          ctx.font = '600 9px "JetBrains Mono", monospace';
          ctx.fillText('BSL', padLeft + 6, bslY - 3);
        }
      }
      if (priceAction.nearestSSL !== null) {
        const sslY = yFor(priceAction.nearestSSL);
        if (sslY >= padTop && sslY <= h - padBottom) {
          ctx.strokeStyle = 'rgba(245, 196, 81, 0.45)';
          ctx.beginPath();
          ctx.moveTo(padLeft, sslY);
          ctx.lineTo(w - padRight, sslY);
          ctx.stroke();
          ctx.fillStyle = '#F5C451';
          ctx.font = '600 9px "JetBrains Mono", monospace';
          ctx.fillText('SSL', padLeft + 6, sslY + 10);
        }
      }
      ctx.restore();
    }

    // Support & Resistance levels
    if (indicators) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      const resY = yFor(indicators.resistanceLevel);
      if (resY >= padTop && resY <= h - padBottom) {
        ctx.strokeStyle = 'rgba(255, 77, 90, 0.35)';
        ctx.beginPath();
        ctx.moveTo(padLeft, resY);
        ctx.lineTo(w - padRight, resY);
        ctx.stroke();
      }
      const supY = yFor(indicators.supportLevel);
      if (supY >= padTop && supY <= h - padBottom) {
        ctx.strokeStyle = 'rgba(0, 214, 143, 0.35)';
        ctx.beginPath();
        ctx.moveTo(padLeft, supY);
        ctx.lineTo(w - padRight, supY);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Lógica do Preço: Defenses, Lots (Opening lines), Pending Wick Liquidity, Primeiro Registo, Dupla & Tripla Posição
    if (logicaDoPreco) {
      ctx.save();
      ctx.font = '600 9px "JetBrains Mono", monospace';

      if (visualPrefs.showDefensesAndLotsOnChart) {
        ctx.textAlign = 'right';
        // Buyer Defenses
        for (const def of logicaDoPreco.buyerDefenses.filter((d) => !d.expired).slice(0, 3)) {
          const dy = yFor(def.extremePrice);
          if (dy >= padTop && dy <= h - padBottom) {
            ctx.setLineDash([5, 3]);
            ctx.strokeStyle = 'rgba(0, 214, 143, 0.72)';
            ctx.beginPath();
            ctx.moveTo(padLeft, dy);
            ctx.lineTo(w - padRight, dy);
            ctx.stroke();
            ctx.fillStyle = '#00D68F';
            ctx.fillText(`DEF COMPRA (${def.breakouts}/3)`, w - padRight - 6, dy - 3);
          }
        }

        // Seller Defenses
        for (const def of logicaDoPreco.sellerDefenses.filter((d) => !d.expired).slice(0, 3)) {
          const dy = yFor(def.extremePrice);
          if (dy >= padTop && dy <= h - padBottom) {
            ctx.setLineDash([5, 3]);
            ctx.strokeStyle = 'rgba(255, 77, 90, 0.72)';
            ctx.beginPath();
            ctx.moveTo(padLeft, dy);
            ctx.lineTo(w - padRight, dy);
            ctx.stroke();
            ctx.fillStyle = '#FF4D5A';
            ctx.fillText(`DEF VENDA (${def.breakouts}/3)`, w - padRight - 6, dy + 10);
          }
        }

        // Pending Wick Liquidity (Marcação de pavios)
        for (const liq of logicaDoPreco.pendingWickLiquidity.filter((item) => !item.closedByPrice).slice(0, 2)) {
          const ly = yFor(liq.price);
          if (ly >= padTop && ly <= h - padBottom) {
            ctx.setLineDash([2, 3]);
            ctx.strokeStyle = 'rgba(245, 196, 81, 0.78)';
            ctx.beginPath();
            ctx.moveTo(padLeft, ly);
            ctx.lineTo(w - padRight, ly);
            ctx.stroke();
            ctx.fillStyle = '#F5C451';
            ctx.fillText(`PAVIO #${liq.rank}`, w - padRight - 6, ly - 3);
          }
        }

        // Active Lots (Linhas de abertura e regiões de lotes)
        for (const lot of logicaDoPreco.activeLots.slice(-3)) {
          const startIdx = visibleCandles.findIndex((c) => c.from >= lot.startTime);
          const endIdx = visibleCandles.findIndex((c) => c.from >= lot.endTime);
          const lxStart = startIdx >= 0 ? padLeft + startIdx * stepX : padLeft;
          const lxEnd = endIdx >= 0 ? padLeft + (endIdx + 1) * stepX : w - padRight;

          const lotOpenY = yFor(lot.openLevel);
          if (lotOpenY >= padTop && lotOpenY <= h - padBottom) {
            ctx.setLineDash([6, 4]);
            ctx.strokeStyle =
              lot.side === 'COMPRA' ? 'rgba(0, 168, 107, 0.55)' : 'rgba(255, 77, 90, 0.55)';
            ctx.beginPath();
            ctx.moveTo(lxStart, lotOpenY);
            ctx.lineTo(w - padRight, lotOpenY);
            ctx.stroke();
            ctx.textAlign = 'left';
            ctx.fillStyle = lot.side === 'COMPRA' ? '#00A86B' : '#FF4D5A';
            ctx.fillText(
              `ABERT. LOTE ${lot.side === 'COMPRA' ? 'C' : 'V'} (${lot.candleCount}v)`,
              Math.min(w - padRight - 135, lxStart + 4),
              lot.side === 'COMPRA' ? lotOpenY + 10 : lotOpenY - 3,
            );
          }

          // Subtle lot region shading
          const yHigh = Math.max(padTop, yFor(lot.highLevel));
          const yLow = Math.min(h - padBottom, yFor(lot.lowLevel));
          if (yLow > yHigh && lxEnd > lxStart) {
            ctx.fillStyle =
              lot.side === 'COMPRA' ? 'rgba(0, 214, 143, 0.03)' : 'rgba(255, 77, 90, 0.03)';
            ctx.fillRect(lxStart, yHigh, Math.max(stepX, lxEnd - lxStart), yLow - yHigh);
          }
        }
      }

      // Primeiro Registo regions & opening line
      if (visualPrefs.showFirstRecordOnChart && logicaDoPreco.firstRecord?.historicalRecords.length > 0) {
        const activeId = logicaDoPreco.firstRecord.activeRecord?.id ?? null;
        const stateTextMap: Record<string, string> = {
          EM_FORMACAO: 'FORMAÇÃO',
          CONFIRMADO: 'CONFIRMADO',
          TESTADO: 'TESTADO',
          ROMPIDO: 'ROMPIDO',
        };

        for (const rec of logicaDoPreco.firstRecord.historicalRecords.slice(-5)) {
          const isActive = rec.id === activeId;
          const isBuy = rec.direction === 'COMPRA';
          const isBroken = rec.state === 'ROMPIDO';

          const formIdx = visibleCandles.findIndex((c) => c.from >= rec.formationCandleTime);
          if (formIdx < 0 && rec.formationCandleTime > visibleCandles[visibleCandles.length - 1].from) {
            continue;
          }
          const startX = formIdx >= 0 ? padLeft + formIdx * stepX : padLeft;
          const yTop = Math.max(padTop, Math.min(h - padBottom, yFor(rec.regionHigh)));
          const yBot = Math.max(padTop, Math.min(h - padBottom, yFor(rec.regionLow)));
          const yOpen = yFor(rec.openPrice);

          if (yBot > yTop) {
            ctx.fillStyle = isBroken
              ? 'rgba(140, 155, 146, 0.05)'
              : isBuy
              ? isActive
                ? 'rgba(0, 214, 143, 0.14)'
                : 'rgba(0, 214, 143, 0.06)'
              : isActive
              ? 'rgba(255, 77, 90, 0.14)'
              : 'rgba(255, 77, 90, 0.06)';
            ctx.fillRect(startX, yTop, w - padRight - startX, yBot - yTop);
          }

          if (yOpen >= padTop && yOpen <= h - padBottom) {
            ctx.setLineDash(isActive && !isBroken ? [] : [4, 3]);
            ctx.lineWidth = isActive ? 1.5 : 1;
            ctx.strokeStyle = isBroken
              ? 'rgba(140, 155, 146, 0.45)'
              : isBuy
              ? isActive
                ? '#00D68F'
                : 'rgba(0, 214, 143, 0.45)'
              : isActive
              ? '#FF4D5A'
              : 'rgba(255, 77, 90, 0.45)';
            ctx.beginPath();
            ctx.moveTo(startX, yOpen);
            ctx.lineTo(w - padRight, yOpen);
            ctx.stroke();

            if (isActive) {
              ctx.fillStyle = isBroken ? '#8C9B92' : isBuy ? '#00D68F' : '#FF4D5A';
              ctx.textAlign = 'left';
              ctx.fillText(
                `1ºR ${isBuy ? 'COMPRA' : 'VENDA'} · ${stateTextMap[rec.state] || rec.state}`,
                Math.min(w - padRight - 145, startX + 6),
                isBuy ? yOpen - 4 : yOpen + 10,
              );
            }
          }

          if (formIdx >= 0) {
            const fc = visibleCandles[formIdx];
            const fcx = padLeft + formIdx * stepX + stepX / 2;
            const fy = isBuy
              ? Math.min(h - padBottom - 4, yFor(fc.min) + 12)
              : Math.max(padTop + 10, yFor(fc.max) - 5);
            ctx.fillStyle = isBroken ? '#8C9B92' : isBuy ? '#00D68F' : '#FF4D5A';
            ctx.textAlign = 'center';
            ctx.fillText('1R', fcx, fy);
          }
        }
      }

      // Dupla Posição visual box & tag
      if (
        visualPrefs.showDoubleTripleOnChart &&
        logicaDoPreco.doublePositionDetail?.identified &&
        logicaDoPreco.doublePositionDetail.firstCandle &&
        logicaDoPreco.doublePositionDetail.secondCandle
      ) {
        const dp = logicaDoPreco.doublePositionDetail;
        const idx1 = visibleCandles.findIndex((c) => c.from === dp.firstCandle!.time);
        const idx2 = visibleCandles.findIndex((c) => c.from === dp.secondCandle!.time);
        if (idx1 >= 0 && idx2 >= 0) {
          const x1 = padLeft + idx1 * stepX + 1;
          const x2 = padLeft + (idx2 + 1) * stepX - 1;
          const boxTop = Math.max(padTop, yFor(Math.max(dp.firstCandle!.max, dp.secondCandle!.max)) - 3);
          const boxBot = Math.min(h - padBottom, yFor(Math.min(dp.firstCandle!.min, dp.secondCandle!.min)) + 3);
          const dpColor = dp.type === 'COMPRA' ? '#00D68F' : '#FF4D5A';
          ctx.setLineDash([2, 2]);
          ctx.strokeStyle = dpColor;
          ctx.lineWidth = 1.2;
          ctx.strokeRect(x1, boxTop, Math.max(stepX * 2, x2 - x1), Math.max(12, boxBot - boxTop));
          ctx.textAlign = 'center';
          ctx.fillStyle = dpColor;
          ctx.fillText('DP', (x1 + x2) / 2, Math.max(padTop + 9, boxTop - 3));
        }
      }

      // Tripla Posição marker near latest closed candles
      if (visualPrefs.showDoubleTripleOnChart && logicaDoPreco.triplePosition.detected) {
        const lastIdx = visibleCandles.findIndex((c) => c.from === logicaDoPreco.lastClosedCandleTime);
        if (lastIdx >= 2) {
          const x1 = padLeft + (lastIdx - 2) * stepX + 1;
          const x2 = padLeft + (lastIdx + 1) * stepX - 1;
          const slice3 = visibleCandles.slice(lastIdx - 2, lastIdx + 1);
          const top3 = Math.max(padTop, yFor(Math.max(...slice3.map((c) => c.max))) - 4);
          const bot3 = Math.min(h - padBottom, yFor(Math.min(...slice3.map((c) => c.min))) + 4);
          ctx.setLineDash([3, 2]);
          ctx.strokeStyle = '#F5C451';
          ctx.lineWidth = 1.2;
          ctx.strokeRect(x1, top3, Math.max(stepX * 3, x2 - x1), Math.max(12, bot3 - top3));
          ctx.textAlign = 'center';
          ctx.fillStyle = '#F5C451';
          ctx.fillText('TP', (x1 + x2) / 2, Math.min(h - padBottom - 4, bot3 + 10));
        }
      }

      ctx.restore();
    }

    // Auxiliary Indicators (BB + EMA 9 / EMA 21)
    if (visualPrefs.showAuxIndicatorsOnChart) {
      ctx.strokeStyle = 'rgba(0, 168, 107, 0.22)';
      ctx.lineWidth = 1;
      for (const band of [bbUpper, bbLower]) {
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < band.length; i++) {
          const val = band[i];
          if (val === null) continue;
          const x = padLeft + i * stepX + stepX / 2;
          const y = yFor(val);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
      }
    }

    // Candlesticks (#00FF88 up, #FF4655 down)
    for (let i = 0; i < visibleCandles.length; i++) {
      const c = visibleCandles[i];
      const cx = padLeft + i * stepX + stepX / 2;
      const isUp = c.close >= c.open;
      const color = isUp ? '#00FF88' : '#FF4655';

      const yHigh = yFor(c.max);
      const yLow = yFor(c.min);
      const yOpen = yFor(c.open);
      const yClose = yFor(c.close);

      ctx.strokeStyle = color;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(cx, yHigh);
      ctx.lineTo(cx, yLow);
      ctx.stroke();

      ctx.fillStyle = color;
      const top = Math.min(yOpen, yClose);
      const height = Math.max(1.5, Math.abs(yClose - yOpen));
      ctx.fillRect(cx - bodyW / 2, top, bodyW, height);
    }

    if (visualPrefs.showAuxIndicatorsOnChart) {
      const drawLine = (series: number[], stroke: string) => {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        for (let i = 0; i < series.length; i++) {
          const x = padLeft + i * stepX + stepX / 2;
          const y = yFor(series[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      };
      drawLine(ema9, 'rgba(0, 245, 160, 0.65)');
      drawLine(ema21, 'rgba(245, 196, 81, 0.72)');
    }

    // Current price line (always latest candle close in view or live latest candle)
    const liveLast = candles[candles.length - 1];
    const lastY = yFor(liveLast.close);
    if (lastY >= padTop && lastY <= h - padBottom) {
      ctx.strokeStyle = theme.accentNeon;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(padLeft, lastY);
      ctx.lineTo(w - padRight, lastY);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = theme.buttonStartBg;
      ctx.fillRect(w - padRight + 2, lastY - 9, padRight - 6, 18);
      ctx.fillStyle = theme.buttonStartText;
      ctx.font = '700 10.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(liveLast.close.toFixed(decimals), w - padRight + 6, lastY + 4);
    }

    // X-axis timestamps
    ctx.fillStyle = theme.textMuted;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    const labelStep = Math.max(1, Math.floor(visibleCandles.length / 5));
    for (let i = 0; i < visibleCandles.length; i += labelStep) {
      const c = visibleCandles[i];
      const cx = padLeft + i * stepX + stepX / 2;
      const t = new Date(c.from * 1000).toLocaleTimeString('pt-PT', {
        hour: '2-digit',
        minute: '2-digit',
      });
      ctx.fillText(t, cx, h - 8);
    }

    // Crosshair hover highlight
    if (hoverIndex !== null && visibleCandles[hoverIndex]) {
      const hc = visibleCandles[hoverIndex];
      const cx = padLeft + hoverIndex * stepX + stepX / 2;
      const hy = yFor(hc.close);
      ctx.save();
      ctx.strokeStyle = 'rgba(242, 247, 244, 0.25)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(cx, padTop);
      ctx.lineTo(cx, h - padBottom);
      ctx.moveTo(padLeft, hy);
      ctx.lineTo(w - padRight, hy);
      ctx.stroke();
      ctx.restore();
    }
  }, [
    asset,
    broker,
    candles,
    dimensions,
    hoverIndex,
    indicators,
    logicaDoPreco,
    priceAction,
    theme,
    visibleCandles,
    visibleSlice.startIdx,
    visualPrefs,
  ]);

  const hoveredCandle = hoverIndex !== null ? visibleCandles[hoverIndex] : null;
  const decimals = (candles[candles.length - 1]?.close ?? 1) < 5 ? 5 : 2;

  return (
    <div ref={containerRef} className="w-full relative select-none">
      {/* Chart Toolbar: Zoom, History Pan, Legend Toggle, OHLC */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 border-b border-[var(--theme-border-muted)] bg-[var(--theme-bg-panel)] text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono font-semibold text-[var(--theme-text-primary)] mr-1">{asset}</span>

          <button
            type="button"
            onClick={() => setVisibleCount((c) => Math.max(24, c - 12))}
            aria-label="Aumentar zoom do gráfico"
            title="Zoom +"
            className="min-w-[32px] min-h-[32px] px-2 rounded border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-primary)] hover:border-[var(--theme-accent-border)] flex items-center justify-center"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setVisibleCount((c) => Math.min(120, c + 12))}
            aria-label="Reduzir zoom do gráfico"
            title="Zoom -"
            className="min-w-[32px] min-h-[32px] px-2 rounded border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-primary)] hover:border-[var(--theme-accent-border)] flex items-center justify-center"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={clampedOffset >= maxOffset}
            onClick={() => setPanOffset((p) => Math.min(maxOffset, p + 12))}
            aria-label="Recuar no histórico"
            title="Recuar histórico"
            className="min-w-[32px] min-h-[32px] px-2 rounded border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-primary)] disabled:opacity-35 hover:border-[var(--theme-accent-border)] flex items-center justify-center"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={clampedOffset <= 0}
            onClick={() => setPanOffset((p) => Math.max(0, p - 12))}
            aria-label="Avançar no histórico"
            title="Avançar histórico"
            className="min-w-[32px] min-h-[32px] px-2 rounded border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-primary)] disabled:opacity-35 hover:border-[var(--theme-accent-border)] flex items-center justify-center"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
          {clampedOffset > 0 && (
            <button
              type="button"
              onClick={() => setPanOffset(0)}
              style={{
                borderColor: theme.borderAccent,
                backgroundColor: theme.accentSoft,
                color: theme.textAccent,
              }}
              className="min-h-[32px] px-2.5 rounded border font-mono text-[11px] flex items-center gap-1"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Tempo Real</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowLegend((s) => !s)}
            className="min-h-[32px] px-2.5 rounded border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)] text-[11px] font-medium"
          >
            {showLegend ? 'Ocultar Legendas' : 'Legendas'}
          </button>
        </div>

        {hoveredCandle ? (
          <div className="font-mono text-[11px] text-[var(--theme-text-primary)] flex flex-wrap items-center gap-2.5 tabular-nums">
            <span className="text-[var(--theme-text-secondary)]">
              {new Date(hoveredCandle.from * 1000).toLocaleTimeString('pt-PT', {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
            <span>A: {hoveredCandle.open.toFixed(decimals)}</span>
            <span>M: {hoveredCandle.max.toFixed(decimals)}</span>
            <span>m: {hoveredCandle.min.toFixed(decimals)}</span>
            <span>F: {hoveredCandle.close.toFixed(decimals)}</span>
          </div>
        ) : (
          <span className="font-mono text-[11px] text-[var(--theme-text-secondary)] tabular-nums">
            {visibleCandles.length} velas · {clampedOffset === 0 ? 'Ao vivo' : `-${clampedOffset} velas`}
          </span>
        )}
      </div>

      {showLegend && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-3 sm:px-4 py-2 border-b border-[var(--theme-border-muted)] bg-[var(--theme-bg-canvas)] text-[11px] text-[var(--theme-text-secondary)]">
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-[#00FF88] inline-block" />
            Defesa Compra / 1º Registo (1R) / Dupla Posição (DP)
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-[#FF4655] inline-block" />
            Defesa Venda / Lote Vendedor / 1R Venda
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-[#F5C451] inline-block" />
            Pavio Pendente / Tripla Posição (TP) / Liquidez
          </span>
          {visualPrefs.showAuxIndicatorsOnChart && (
            <span className="flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-[#00F5A0]/70 inline-block" />
              EMA 9 &amp; EMA 21 (Aux)
            </span>
          )}
        </div>
      )}

      <canvas
        ref={canvasRef}
        style={{ width: dimensions.width, height: dimensions.height }}
        className="block w-full cursor-crosshair touch-pan-y"
        onWheel={(e) => {
          if (candles.length === 0) return;
          if (Math.abs(e.deltaY) > 0) {
            setVisibleCount((prev) =>
              e.deltaY < 0 ? Math.max(24, prev - 6) : Math.min(120, prev + 6),
            );
          }
        }}
        onPointerDown={(e) => {
          dragStartRef.current = { x: e.clientX, startOffset: clampedOffset };
        }}
        onPointerUp={() => {
          dragStartRef.current = null;
        }}
        onPointerLeave={() => {
          dragStartRef.current = null;
          setHoverIndex(null);
        }}
        onPointerMove={(e) => {
          if (visibleCandles.length === 0) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const padR = rect.width < 480 ? 64 : 76;
          const plotW = Math.max(1, rect.width - 10 - padR);

          if (dragStartRef.current && e.buttons === 1) {
            const dx = e.clientX - dragStartRef.current.x;
            const candleShift = Math.round((dx / plotW) * visibleCandles.length);
            const nextOffset = Math.max(0, Math.min(maxOffset, dragStartRef.current.startOffset + candleShift));
            setPanOffset(nextOffset);
          }

          const x = e.clientX - rect.left - 10;
          const idx = Math.floor((x / plotW) * visibleCandles.length);
          if (idx >= 0 && idx < visibleCandles.length) {
            setHoverIndex(idx);
          } else {
            setHoverIndex(null);
          }
        }}
      />
    </div>
  );
}
