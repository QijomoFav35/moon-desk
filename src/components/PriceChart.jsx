import React, { useEffect, useRef } from 'react';
import { fmtPrice } from '../utils/format';

function computeEMA(values, period) {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const res = [values[0]];
  for (let i = 1; i < values.length; i++) {
    res.push(values[i] * k + res[i - 1] * (1 - k));
  }
  return res;
}

export default function PriceChart({ asset, opportunity, customSetup }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !asset?.candles?.length) return;
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    ctx.scale(dpr, dpr);

    const w = rect.width;
    const h = rect.height;
    const pad = { top: 18, right: 76, bottom: 24, left: 10 };
    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;

    ctx.clearRect(0, 0, w, h);

    const candles = asset.candles.slice(-60);
    const closes = candles.map((c) => c.close);
    const ema9 = computeEMA(closes, 9);
    const ema21 = computeEMA(closes, 21);

    // Compute price bounds including candles and key setup lines (entry, target, stop)
    let minP = Infinity;
    let maxP = -Infinity;
    for (const c of candles) {
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
    }

    const setup = customSetup || opportunity?.setup;
    if (setup) {
      for (const lv of [setup.autoProfitPrice, setup.autoLossPrice]) {
        if (lv && lv > 0) {
          // Only stretch chart up to reasonable distance so candles stay readable
          if (Math.abs(lv - asset.price) / asset.price < 0.06) {
            minP = Math.min(minP, lv);
            maxP = Math.max(maxP, lv);
          }
        }
      }
    }

    const range = maxP - minP || asset.price * 0.01 || 1;
    minP -= range * 0.08;
    maxP += range * 0.08;

    const yFor = (p) => pad.top + ((maxP - p) / (maxP - minP)) * plotH;
    const xStep = plotW / Math.max(1, candles.length);

    // Subtle horizontal gridlines + price axis
    ctx.strokeStyle = 'rgba(37, 50, 69, 0.55)';
    ctx.lineWidth = 1;
    ctx.font = '11px "IBM Plex Mono", monospace';
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'left';

    const gridSteps = 5;
    for (let i = 0; i <= gridSteps; i++) {
      const p = minP + ((maxP - minP) * i) / gridSteps;
      const y = yFor(p);
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(w - pad.right, y);
      ctx.stroke();
      ctx.fillText(fmtPrice(p, asset.symbol), w - pad.right + 6, y + 4);
    }

    // Draw candles
    const bodyW = Math.max(2, Math.min(9, xStep * 0.62));
    candles.forEach((c, i) => {
      const cx = pad.left + i * xStep + xStep / 2;
      const isUp = c.close >= c.open;
      const color = isUp ? '#10b981' : '#ef4444';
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
      ctx.fillRect(cx - bodyW / 2, top, bodyW, height);
    });

    // Helper for overlay lines
    const drawCurve = (arr, color, width = 1.4) => {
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

    drawCurve(ema9, '#38bdf8', 1.4);
    drawCurve(ema21, '#f59e0b', 1.3);

    // VWAP horizontal reference
    const vwap = opportunity?.indicators?.vwap;
    if (vwap && vwap >= minP && vwap <= maxP) {
      const yV = yFor(vwap);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = '#a78bfa';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(pad.left, yV);
      ctx.lineTo(w - pad.right, yV);
      ctx.stroke();
      ctx.restore();
    }

    // Draw Setup Levels (Auto Profit, Auto Loss, Bust)
    const drawLevel = (price, label, color, dashed = true) => {
      if (!price || price < minP || price > maxP) return;
      const y = yFor(price);
      ctx.save();
      if (dashed) ctx.setLineDash([5, 4]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(w - pad.right, y);
      ctx.stroke();
      ctx.restore();

      // Tag on right axis
      ctx.fillStyle = color;
      ctx.fillRect(w - pad.right + 2, y - 9, pad.right - 4, 17);
      ctx.fillStyle = '#0b1017';
      ctx.font = '600 10px "IBM Plex Mono", monospace';
      ctx.fillText(label, w - pad.right + 6, y + 3);
    };

    if (setup) {
      drawLevel(setup.autoProfitPrice, 'TP', '#10b981', true);
      drawLevel(setup.autoLossPrice, 'SL', '#ef4444', true);
      drawLevel(setup.bustPrice, 'BUST', '#f59e0b', true);
    }

    // Live price tag
    if (asset.price >= minP && asset.price <= maxP) {
      const yNow = yFor(asset.price);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(w - pad.right + 2, yNow - 9, pad.right - 4, 18);
      ctx.fillStyle = '#0b1017';
      ctx.font = '600 10px "IBM Plex Mono", monospace';
      ctx.fillText(fmtPrice(asset.price, asset.symbol), w - pad.right + 5, yNow + 3);
    }
  }, [asset, opportunity, customSetup]);

  const ind = opportunity?.indicators || {};

  return (
    <div className="panel">
      <div className="panel-header">
        <div>
          <div className="panel-title">
            {asset.symbol} · 5m Live Structure
            <span className="badge badge-neutral">{asset.marketState}</span>
          </div>
          <div className="panel-sub">{asset.name} — external live price feed with projected Moon.com TP / SL levels</div>
        </div>
        <div className="mono" style={{ fontSize: 20, fontWeight: 700 }}>
          {fmtPrice(asset.price, asset.symbol)}{' '}
          <span
            style={{ fontSize: 13 }}
            className={asset.changePct >= 0 ? 'text-bull' : 'text-bear'}
          >
            {asset.changePct >= 0 ? '+' : ''}
            {asset.changePct}%
          </span>
        </div>
      </div>

      <div className="chart-canvas-wrap">
        <canvas ref={canvasRef} />
      </div>

      <div className="chart-legend">
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: '#38bdf8' }} /> EMA 9
        </span>
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: '#f59e0b' }} /> EMA 21
        </span>
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: '#a78bfa' }} /> Session VWAP
        </span>
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: '#10b981' }} /> Auto Profit (TP)
        </span>
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: '#ef4444' }} /> Auto Loss (SL)
        </span>
      </div>

      <div className="metrics-row">
        <div className="metric-cell">
          <span className="metric-label">Session VWAP</span>
          <span className="metric-val mono">
            {fmtPrice(ind.vwap, asset.symbol)}{' '}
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
              ind.rsi > 70 ? 'text-amber' : ind.rsi < 30 ? 'text-amber' : ''
            }`}
          >
            {ind.rsi ?? '—'}
          </span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">5m ATR Volatility</span>
          <span className="metric-val mono">{ind.atrPct != null ? `${ind.atrPct}%` : '—'}</span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">Desk Sentiment</span>
          <span
            className={`metric-val ${
              opportunity?.sentimentScore >= 57
                ? 'text-bull'
                : opportunity?.sentimentScore <= 43
                ? 'text-bear'
                : 'text-muted'
            }`}
          >
            {opportunity?.sentimentLabel || '—'} ({opportunity?.sentimentScore ?? 50}/100)
          </span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">Funding Rate</span>
          <span className="metric-val mono">
            {ind.fundingRatePct != null ? `${ind.fundingRatePct}%` : 'N/A (Non-Perp)'}
          </span>
        </div>
      </div>
    </div>
  );
}
