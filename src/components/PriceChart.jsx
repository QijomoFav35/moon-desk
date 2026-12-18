import React, { useEffect, useMemo, useRef, useState } from 'react';
import { fmtCompactUsd, fmtPrice, fmtShortTime } from '../utils/format';

function computeEMA(values, period) {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const res = [values[0]];
  for (let i = 1; i < values.length; i++) {
    res.push(values[i] * k + res[i - 1] * (1 - k));
  }
  return res;
}

import {groupBars,candleAt} from '../chartTime';

const TF_OPTIONS = [
  { key: '5m', group: 1 },
  { key: '15m', group: 3 },
  { key: '30m', group: 6 },
  { key: '1h', group: 12 },
];

export default function PriceChart({ asset, opportunity, customSetup, preview, linked = false }) {
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const [timeframe, setTimeframe] = useState('5m');
  const [width, resize] = useState(0);
  const [visibleCount, setVisibleCount] = useState(48);
  const [panOffset, setPanOffset] = useState(0); // bars back from live edge
  const [yScalePad, setYScalePad] = useState(0.09);
  const [showEma, setShowEma] = useState(true);
  const [showVwap, setShowVwap] = useState(true);
  const [showStructure, setShowStructure] = useState(true);
  const dragRef = useRef({ active: false, startX: 0, startPan: 0 });
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !window.ResizeObserver) return;
    const observer = new ResizeObserver(([entry]) => resize(entry.contentRect.width));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);
  const channel = useRef(null);
  const [hoverTime, setHoverTime] = useState(null);
  useEffect(()=>{
    if (!linked || !window.BroadcastChannel) return;
    const bus = new BroadcastChannel('desk-chart-time');
    channel.current = bus;
    bus.onmessage = e => setHoverTime(Number.isFinite(e.data) ? e.data : null);
    return ()=>{bus.postMessage(null);bus.close();channel.current=null;};
  },[linked]);
  const point = time => {
    setHoverTime(time);
    channel.current?.postMessage(time);
  };

  const allCandles = useMemo(() => {
    if (timeframe === '1h' && asset?.candles1h?.length) {
      return asset.candles1h;
    }
    const tf = TF_OPTIONS.find((t) => t.key === timeframe) || TF_OPTIONS[0];
    return groupBars(asset?.candles || [], tf.group);
  }, [asset?.candles, asset?.candles1h, timeframe]);

  const candles = useMemo(() => {
    if (!allCandles.length) return [];
    const count = Math.max(15, Math.min(allCandles.length, visibleCount));
    const maxPan = Math.max(0, allCandles.length - count);
    const clampedPan = Math.max(0, Math.min(maxPan, panOffset));
    const end = allCandles.length - clampedPan;
    const start = Math.max(0, end - count);
    return allCandles.slice(start, end);
  }, [allCandles, visibleCount, panOffset]);
  const hoverIdx = candleAt(candles,hoverTime,TF_OPTIONS.find(t=>t.key===timeframe).group*300000);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !candles.length) return;
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    ctx.scale(dpr, dpr);

    const w = rect.width;
    const h = rect.height;
    const pad = { top: 14, right: 123, bottom: 26, left: 8 };
    const plotW = w - pad.left - pad.right;
    const volH = 44;
    const priceH = h - pad.top - pad.bottom - volH - 8;

    ctx.clearRect(0, 0, w, h);

    const closes = candles.map((c) => c.close);
    const ema9 = computeEMA(closes, 9);
    const ema21 = computeEMA(closes, 21);

    let minP = Infinity;
    let maxP = -Infinity;
    for (const c of candles) {
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
    }

    const setup = customSetup;
    if (setup) {
      for (const lv of [setup.autoProfitPrice, setup.autoLossPrice]) {
        if (lv && lv > 0 && Math.abs(lv - asset.price) / asset.price < 0.05) {
          minP = Math.min(minP, lv);
          maxP = Math.max(maxP, lv);
        }
      }
    }

    const range = maxP - minP || asset.price * 0.01 || 1;
    minP -= range * yScalePad;
    maxP += range * yScalePad;

    const yFor = (p) => pad.top + ((maxP - p) / (maxP - minP)) * priceH;
    const xStep = plotW / Math.max(1, candles.length);

    // Track occupied Y positions on the right axis so tags never collide
    const placedTags = [];
    const reserveTagY = (rawY) => {
      let y = Math.max(pad.top + 9, Math.min(pad.top + priceH - 9, rawY));
      for (let attempt = 0; attempt < 6; attempt++) {
        const clash = placedTags.find((py) => Math.abs(py - y) < 18);
        if (clash == null) break;
        y += y >= clash ? 18 : -18;
      }
      placedTags.push(y);
      return y;
    };

    // Prepare priority right-axis tags first (live price, TP, SL)
    const activeTags = [];
    if (asset.price >= minP && asset.price <= maxP) {
      activeTags.push({
        rawY: yFor(asset.price),
        text: fmtPrice(asset.price),
        bg: '#f0f2f5',
        fg: '#090a0c',
      });
    }
    if (setup) {
      if (setup.autoProfitPrice >= minP && setup.autoProfitPrice <= maxP) {
        activeTags.push({
          rawY: yFor(setup.autoProfitPrice),
          text: `${preview?"SIM ":""}TP ${fmtPrice(setup.autoProfitPrice)}`,
          bg: preview ? '#485975' : '#067561',
          fg: '#ffffff',
          lineColor: preview ? '#91a0b5' : '#38d6aa',
        });
      }
      if (setup.autoLossPrice >= minP && setup.autoLossPrice <= maxP) {
        activeTags.push({
          rawY: yFor(setup.autoLossPrice),
          text: `${preview?"SIM ":""}SL ${fmtPrice(setup.autoLossPrice)}`,
          bg: preview ? '#485975' : '#ba303d',
          fg: '#ffffff',
          lineColor: preview ? '#91a0b5' : '#ff7380',
        });
      }
    }

    // Reserve priority tag coordinates
    for (const tag of activeTags) {
      tag.y = reserveTagY(tag.rawY);
    }

    // Gridlines (skip grey text label if it would collide with a priority tag)
    ctx.strokeStyle = 'rgba(32, 36, 44, 0.8)';
    ctx.lineWidth = 1;
    ctx.font = '11px "IBM Plex Mono", monospace';
    ctx.fillStyle = getComputedStyle(canvas).getPropertyValue('--ink-muted');
    ctx.textAlign = 'left';

    const gridSteps = 4;
    for (let i = 0; i <= gridSteps; i++) {
      const p = minP + ((maxP - minP) * i) / gridSteps;
      const y = yFor(p);
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(w - pad.right, y);
      ctx.stroke();

      const collides = placedTags.some((ty) => Math.abs(ty - y) < 16);
      if (!collides) {
        ctx.fillText(fmtPrice(p), w - pad.right + 6, y + 3.5);
      }
    }

    // Volume histogram in bottom band
    const volBaseY = h - pad.bottom;
    const validVols = candles.map((c) => c.volume || 0).filter((v) => v > 0);
    const sortedV = [...validVols].sort((a, b) => a - b);
    const p95Vol = sortedV[Math.floor(sortedV.length * 0.92)] || 1;
    const barW = Math.max(2, Math.min(8, xStep * 0.62));

    candles.forEach((c, i) => {
      const cx = pad.left + i * xStep + xStep / 2;
      const vRatio = Math.min(1, (c.volume || 0) / p95Vol);
      const bh = Math.max(1, vRatio * volH);
      ctx.fillStyle =
        c.close >= c.open ? 'rgba(8, 153, 129, 0.28)' : 'rgba(242, 54, 69, 0.28)';
      ctx.fillRect(cx - barW / 2, volBaseY - bh, barW, bh);
    });

    // Candles
    const styles = getComputedStyle(canvas);
    const upColor = styles.getPropertyValue('--bull').trim();
    const downColor = styles.getPropertyValue('--bear').trim();
    candles.forEach((c, i) => {
      const cx = pad.left + i * xStep + xStep / 2;
      const isUp = c.close >= c.open;
      const color = isUp ? upColor : downColor;
      const yHigh = yFor(c.high);
      const yLow = yFor(c.low);
      const yOpen = yFor(c.open);
      const yClose = yFor(c.close);

      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, yHigh);
      ctx.lineTo(cx, yLow);
      ctx.stroke();

      ctx.fillStyle = color;
      const top = Math.min(yOpen, yClose);
      const height = Math.max(1.5, Math.abs(yClose - yOpen));
      ctx.fillRect(cx - barW / 2, top, barW, height);
    });

    // EMA curves
    const drawCurve = (arr, color, width = 1.25) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      arr.forEach((val, i) => {
        const cx = pad.left + i * xStep + xStep / 2;
        const y = yFor(val);
        if (i === 0) ctx.moveTo(cx, y);
        else ctx.lineTo(cx, y);
      });
      ctx.stroke();
    };

    drawCurve(ema9, '#c7cdd6', 1.2);
    drawCurve(ema21, '#e5a93b', 1.2);

    // Session VWAP dashed line
    const vwap = opportunity?.indicators?.vwap;
    if (vwap && vwap >= minP && vwap <= maxP) {
      const yV = yFor(vwap);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = '#7e8794';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.left, yV);
      ctx.lineTo(w - pad.right, yV);
      ctx.stroke();
      ctx.restore();
    }

    // 30m Opening Range High/Low subtle reference lines for equities
    for (const [orbVal, orbLbl] of [
      [asset.orbHigh, 'ORB H'],
      [asset.orbLow, 'ORB L'],
    ]) {
      if (orbVal && orbVal >= minP && orbVal <= maxP) {
        const yO = yFor(orbVal);
        ctx.save();
        ctx.setLineDash([2, 4]);
        ctx.strokeStyle = 'rgba(229, 169, 59, 0.55)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(pad.left, yO);
        ctx.lineTo(w - pad.right, yO);
        ctx.stroke();
        ctx.fillStyle = '#e5a93b';
        ctx.font = '11px "IBM Plex Mono", monospace';
        ctx.fillText(orbLbl, pad.left + 4, yO - 3);
        ctx.restore();
      }
    }

    // Automated Chart Structure Drawings: Unmitigated FVGs, Order Blocks, and Liquidity Pools
    const struct = showStructure ? asset.structure : null;
    if (struct) {
      // 1. Fair Value Gap (FVG) shaded bands
      const plotW = w - pad.left - pad.right;
      for (const fvg of struct.zones?.fvgs || []) {
        if (fvg.top < minP || fvg.bottom > maxP) continue;
        const yTop = yFor(Math.min(maxP, fvg.top));
        const yBot = yFor(Math.max(minP, fvg.bottom));
        const isBull = fvg.type === 'BULL_FVG';
        ctx.save();
        ctx.fillStyle = isBull ? 'rgba(8, 153, 129, 0.14)' : 'rgba(242, 54, 69, 0.14)';
        ctx.fillRect(pad.left, yTop, plotW, Math.max(3, yBot - yTop));
        ctx.fillStyle = isBull ? '#089981' : '#f23645';
        ctx.font = '11px "IBM Plex Mono", monospace';
        ctx.fillText(isBull ? 'Bull FVG' : 'Bear FVG', pad.left + 4, yTop + 10);
        ctx.restore();
      }

      // 2. Liquidity Pool lines (EQH / EQL / PDH / PDL)
      const liqLines = [
        [struct.levels?.eqh, 'EQH LIQ', '#f23645'],
        [struct.levels?.eql, 'EQL LIQ', '#089981'],
        [struct.levels?.pdh, 'PDH', 'rgba(242, 54, 69, 0.7)'],
        [struct.levels?.pdl, 'PDL', 'rgba(8, 153, 129, 0.7)'],
      ];
      for (const [lvl, lbl, color] of liqLines) {
        if (!lvl || lvl < minP || lvl > maxP) continue;
        const yL = yFor(lvl);
        ctx.save();
        ctx.setLineDash([2, 3]);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(pad.left, yL);
        ctx.lineTo(w - pad.right, yL);
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.font = '11px "IBM Plex Mono", monospace';
        ctx.fillText(`${lbl} $${lvl}`, pad.left + 58, yL - 3);
        ctx.restore();
      }
    }

    // Horizontal setup lines & non-overlapping axis badges
    for (const tag of activeTags) {
      if (tag.lineColor) {
        ctx.save();
        ctx.setLineDash(preview ? [4, 4] : []);
        ctx.strokeStyle = tag.lineColor;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(pad.left, tag.rawY);
        ctx.lineTo(w - pad.right, tag.rawY);
        ctx.stroke();
        ctx.restore();
      }
      ctx.fillStyle = tag.bg;
      ctx.fillRect(w - pad.right + 2, tag.y - 8, pad.right - 4, 16);
      ctx.fillStyle = tag.fg;
      ctx.font = '600 11px "IBM Plex Mono", monospace';
      ctx.fillText(tag.text, w - pad.right + 5, tag.y + 3, pad.right - 9);
    }

    // X-axis timestamps (5 evenly spaced)
    ctx.fillStyle = getComputedStyle(canvas).getPropertyValue('--ink-muted');
    ctx.font = '11px "IBM Plex Mono", monospace';
    ctx.textAlign = 'center';
    const xLabelCount = Math.min(Math.max(2,Math.floor(plotW/76)),5,candles.length);
    for (let i = 0; i < xLabelCount; i++) {
      const idx = Math.floor((i * (candles.length - 1)) / Math.max(1, xLabelCount - 1));
      const cx = pad.left + idx * xStep + xStep / 2;
      ctx.fillText(fmtShortTime(candles[idx].ts), Math.max(cx,34), h - 7);
    }

    // Hover crosshair
    if (hoverIdx != null && candles[hoverIdx]) {
      const hc = candles[hoverIdx];
      const cx = pad.left + hoverIdx * xStep + xStep / 2;
      const cy = yFor(hc.close);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(240, 242, 245, 0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, pad.top);
      ctx.lineTo(cx, volBaseY);
      ctx.moveTo(pad.left, cy);
      ctx.lineTo(w - pad.right, cy);
      ctx.stroke();
      ctx.restore();
    }
  }, [asset, candles, opportunity, customSetup, preview, hoverIdx, width, yScalePad, showEma, showVwap, showStructure]);

  const allCandlesLenRef = useRef(0);
  allCandlesLenRef.current = allCandles.length;

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e) => {
      const total = allCandlesLenRef.current;
      if (!total) return;
      e.preventDefault();
      if (e.shiftKey) {
        setYScalePad((p) =>
          Math.max(0.02, Math.min(0.45, Number((p + (e.deltaY > 0 ? 0.03 : -0.03)).toFixed(2))))
        );
        return;
      }
      const delta = e.deltaY > 0 ? 6 : -6;
      setVisibleCount((c) => Math.max(15, Math.min(Math.max(48, total), c + delta)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const handleMouseDown = (e) => {
    dragRef.current = { active: true, startX: e.clientX, startPan: panOffset };
  };

  const handleMouseUp = () => {
    dragRef.current.active = false;
  };

  const handleMouseMove = (e) => {
    const canvas = canvasRef.current;
    if (!canvas || !candles.length) return;
    const rect = canvas.getBoundingClientRect();
    const plotW = Math.max(1, rect.width - 131);

    if (dragRef.current.active) {
      const dx = e.clientX - dragRef.current.startX;
      const barPx = plotW / Math.max(1, candles.length);
      const shiftBars = Math.round(dx / Math.max(4, barPx));
      const maxPan = Math.max(0, allCandles.length - Math.min(allCandles.length, visibleCount));
      setPanOffset(Math.max(0, Math.min(maxPan, dragRef.current.startPan + shiftBars)));
      return;
    }

    const x = e.clientX - rect.left - 8;
    if (x < 0 || x > plotW) {
      point(null);
      return;
    }
    const idx = Math.min(
      candles.length - 1,
      Math.max(0, Math.floor((x / plotW) * candles.length))
    );
    point(candles[idx].ts);
  };

  const ind = opportunity?.indicators || {};
  const inspected = hoverIdx != null ? candles[hoverIdx] : candles[candles.length - 1];

  return (
    <div className="section-block">
      <div className="section-head">
        <div className="chart-toolbar">
          <div className="section-title">
            {asset.symbol}
            <span className="badge badge-neutral">{asset.marketState}</span>
          </div>
          <div className="tf-group">
            {TF_OPTIONS.map((t) => (
              <button
                key={t.key}
                type="button"
                className={`tf-btn ${timeframe === t.key ? 'active' : ''}`}
                onClick={() => {
                  setTimeframe(t.key);
                  setPanOffset(0);
                }}
              >
                {t.key}
              </button>
            ))}
            <button
              type="button"
              className={`tf-btn ${showStructure ? 'active' : ''}`}
              onClick={() => setShowStructure((v) => !v)}
              title="Toggle FVG & Liquidity overlays"
            >
              Zones
            </button>
            {(panOffset > 0 || visibleCount !== 48 || yScalePad !== 0.09) && (
              <button
                type="button"
                className="tf-btn"
                onClick={() => {
                  setVisibleCount(48);
                  setPanOffset(0);
                  setYScalePad(0.09);
                }}
              >
                Reset
              </button>
            )}
          </div>
        </div>
        <div className="mono" style={{ fontSize: 27, fontWeight: 600, letterSpacing: '-0.02em' }}>
          {fmtPrice(asset.price)}{' '}
          <span
            style={{ fontSize: 12.5 }}
            className={asset.changePct >= 0 ? 'text-bull' : 'text-bear'}
          >
            {asset.price && asset.changePct >= 0 ? '+' : ''}
            {asset.price ? asset.changePct.toFixed(2)+'%' : '—'}
          </span>
        </div>
      </div>

      {/* Hover OHLCV Readout */}
      <div className="ohlc-readout mono">
        {inspected ? (
          <>
            <span>{fmtShortTime(inspected.ts)}</span>
            <span>O {fmtPrice(inspected.open)}</span>
            <span>H {fmtPrice(inspected.high)}</span>
            <span>L {fmtPrice(inspected.low)}</span>
            <span className={inspected.close >= inspected.open ? 'text-bull' : 'text-bear'}>
              C {fmtPrice(inspected.close)}
            </span>
            {inspected.volume > 0 && (
              <span>Vol {fmtCompactUsd(inspected.volume * inspected.close)}</span>
            )}
          </>
        ) : (
          <span>Loading candles...</span>
        )}
      </div>

      <div
        ref={wrapRef}
        className="chart-canvas-wrap"
        style={{ cursor: dragRef.current.active ? 'grabbing' : 'crosshair' }}
        onMouseDown={handleMouseDown}
        onMouseUp={handleMouseUp}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => {
          dragRef.current.active = false;
          point(null);
        }}
      >
        <canvas ref={canvasRef} />
      </div>

      <div className="chart-legend">
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: '#c7cdd6' }} /> EMA 9
        </span>
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: '#e5a93b' }} /> EMA 21
        </span>
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: '#7e8794' }} /> VWAP
        </span>
        {customSetup && <span className="legend-item">{preview?'Scenario · ':''}Take profit / Stop loss</span>}
      </div>

      <div className="metrics-row">
        <div className="metric-cell">
          <span className="metric-label">Session VWAP</span>
          <span className="metric-val mono">
            {fmtPrice(ind.vwap)}{' '}
            <span className={ind.vwapDiffPct >= 0 ? 'text-bull' : 'text-bear'}>
              ({ind.vwapDiffPct >= 0 ? '+' : ''}
              {ind.vwapDiffPct ?? 0}%)
            </span>
          </span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">RSI (14)</span>
          <span
            className={`metric-val mono ${
              ind.rsi > 70 || ind.rsi < 30 ? 'text-amber' : ''
            }`}
          >
            {ind.rsi ?? '—'}
          </span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">5m ATR</span>
          <span className="metric-val mono">
            {ind.atrPct != null ? `${ind.atrPct}%` : '—'}
          </span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">1h Trend</span>
          <span
            className={`metric-val ${
              ind.htfTrend === 'BULLISH'
                ? 'text-bull'
                : ind.htfTrend === 'BEARISH'
                ? 'text-bear'
                : 'text-muted'
            }`}
          >
            {ind.htfTrend === 'BULLISH'
              ? 'Uptrend'
              : ind.htfTrend === 'BEARISH'
              ? 'Downtrend'
              : 'Neutral'}
          </span>
        </div>
        {(() => {
          const isCrypto = asset.assetClass === 'Crypto';
          const fundingVal = ind.fundingRatePct ?? asset.hyperliquid?.funding1hPct ?? null;
          const valStr = isCrypto
            ? fundingVal != null
              ? `${fundingVal}%`
              : null
            : asset.rvol != null
            ? `${asset.rvol}x`
            : null;
          if (!valStr) return null;
          return (
            <div className="metric-cell">
              <span className="metric-label">{isCrypto ? 'Funding (1h)' : 'Session RVOL'}</span>
              <span className="metric-val mono">{valStr}</span>
            </div>
          );
        })()}
      </div>
    </div>
  );
}
