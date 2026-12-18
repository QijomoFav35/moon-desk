import React from 'react';
import { Crosshair } from 'lucide-react';
import { fmtCompactUsd, fmtPrice } from '../utils/format';

export default function SharpFlowPanel({ asset, opportunity }) {
  const hl = asset?.hyperliquid;
  if (!hl) return null;

  const totalSharpUsd = (hl.sharpLongUsd || 0) + (hl.sharpShortUsd || 0);
  const longPct =
    totalSharpUsd > 0 ? Math.round((hl.sharpLongUsd / totalSharpUsd) * 100) : 50;
  const shortPct = 100 - longPct;
  const overnight = opportunity?.overnightSharpLean;
  const ind = opportunity?.indicators || {};

  const regimeClass =
    ind.oiRegime === 'COILED_BUILDUP' || ind.oiRegime === 'SHORT_COVERING'
      ? 'badge-amber'
      : ind.oiRegime === 'FRESH_LONGS'
      ? 'badge-bull'
      : ind.oiRegime === 'FRESH_SHORTS'
      ? 'badge-bear'
      : 'badge-neutral';

  return (
    <div className="section-block">
      <div className="section-head">
        <div className="section-title">
          <Crosshair size={14} className="text-amber" /> Tracked positioning · Hyperliquid
          <span className="badge badge-neutral mono">{hl.coin}</span>
          {ind.oiRegimeLabel && (
            <span className={`badge ${regimeClass}`}>{ind.oiRegimeLabel}</span>
          )}
          {ind.fundingSqueeze && (
            <span className="badge badge-amber">
              {ind.fundingSqueeze === 'LONG_SQUEEZE_RISK' ? 'Long Squeeze Risk' : 'Short Squeeze Fuel'}
            </span>
          )}
        </div>
        <span className="section-sub mono">
          {ind.rsBenchmark
            ? `RS 1h: ${ind.rsAlpha1h >= 0 ? '+' : ''}${ind.rsAlpha1h ?? 0}% vs ${ind.rsBenchmark}`
            : hl.sharpsScanned > 0
            ? `${hl.sharpsScanned} wallets`
            : 'Scanning...'}
        </span>
      </div>

      {overnight && (
        <div className="guardrail-strip mono">
          <span>
            <strong>OVERNIGHT SHARP LEAN ({asset.symbol}):</strong> Top Hyperliquid traders
            leaning <strong>{overnight.side}</strong> ({overnight.leanPct > 0 ? '+' : ''}
            {overnight.leanPct.toFixed(0)}%, net {fmtCompactUsd(overnight.netUsd)}
            {overnight.overnightGapPct != null
              ? `, perp gap ${overnight.overnightGapPct >= 0 ? '+' : ''}${overnight.overnightGapPct}%`
              : ''}
            {overnight.overnightGapType === 'GAP_CONTINUATION'
              ? ' — Gap-Continuation Watch'
              : ''}
            ). Watch 9:30 AM ET open — do not trade off-hours oracle on Moon.com.
          </span>
        </div>
      )}

      {/* Perp Open Interest, Funding & Basis Row */}
      <div className="metrics-row" style={{ marginTop: 0, paddingTop: 0, borderTop: 'none', marginBottom: 12 }}>
        <div className="metric-cell">
          <span className="metric-label">Perp Open Interest</span>
          <span className="metric-val mono">{fmtCompactUsd(hl.oiUsd)}</span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">OI Delta (1h)</span>
          <span
            className={`metric-val mono ${
              (hl.oiDelta1hUsd || 0) > 0
                ? 'text-bull'
                : (hl.oiDelta1hUsd || 0) < 0
                ? 'text-bear'
                : 'text-muted'
            }`}
          >
            {(hl.oiDelta1hUsd || 0) > 0 ? '+' : ''}
            {fmtCompactUsd(hl.oiDelta1hUsd || 0)}
          </span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">Sharp Net (4h Δ)</span>
          <span
            className={`metric-val mono ${
              (hl.sharpNetDelta4hUsd || 0) > 0
                ? 'text-bull'
                : (hl.sharpNetDelta4hUsd || 0) < 0
                ? 'text-bear'
                : 'text-muted'
            }`}
          >
            {(hl.sharpNetDelta4hUsd || 0) > 0 ? '+' : ''}
            {fmtCompactUsd(hl.sharpNetDelta4hUsd || 0)}
          </span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">Funding (Ann.)</span>
          <span
            className={`metric-val mono ${
              (hl.fundingAnnPct || 0) > 20
                ? 'text-amber'
                : (hl.fundingAnnPct || 0) < 0
                ? 'text-bear'
                : ''
            }`}
          >
            {hl.fundingAnnPct != null ? `${hl.fundingAnnPct}%` : '—'}
          </span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">Mark / Oracle Basis</span>
          <span
            className={`metric-val mono ${
              (hl.basisPct || 0) > 0
                ? 'text-bull'
                : (hl.basisPct || 0) < 0
                ? 'text-bear'
                : 'text-muted'
            }`}
          >
            {hl.basisPct != null
              ? `${hl.basisPct >= 0 ? '+' : ''}${hl.basisPct.toFixed(3)}%`
              : '—'}
          </span>
        </div>
      </div>

      {/* Sharp Long vs Short Bar */}
      <div className="kv-line mono" style={{ borderBottom: 'none', padding: 0 }}>
        <span className="text-bull">
          Tracked long {longPct}% ({fmtCompactUsd(hl.sharpLongUsd)} · {hl.sharpLongCount}w)
        </span>
        <span className="text-bear">
          Tracked short {shortPct}% ({fmtCompactUsd(hl.sharpShortUsd)} · {hl.sharpShortCount}w)
        </span>
      </div>
      <div className="imbalance-bar">
        <div className="imbalance-bid" style={{ width: `${longPct}%` }} />
        <div className="imbalance-ask" />
      </div>

      {/* Top Sharp Positions */}
      {hl.topPositions?.length > 0 ? (
        <div className="sharp-pos-list mono">
          {hl.topPositions.map((p, idx) => (
            <div className="sharp-pos-row" key={`${p.wallet}-${idx}`}>
              <span className={`badge ${p.side === 'LONG' ? 'badge-bull' : 'badge-bear'}`}>
                {p.side}
              </span>
              <span className="text-muted">{p.wallet}</span>
              <span style={{ fontWeight: 600 }}>{fmtCompactUsd(p.usdValue)}</span>
              <span className="text-muted">Entry {fmtPrice(p.entryPx)}</span>
              <span className={p.unrealizedPnl >= 0 ? 'text-bull' : 'text-bear'}>
                uPnL {p.unrealizedPnl >= 0 ? '+' : ''}
                {fmtCompactUsd(p.unrealizedPnl)}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty-state" style={{ padding: '6px 0' }}>
          {hl.sharpsScanned > 0
            ? `No tracked top-35 sharp wallets currently hold >=$5K open on ${hl.coin}.`
            : 'Indexing top Hyperliquid trader positions...'}
        </div>
      )}
    </div>
  );
}
