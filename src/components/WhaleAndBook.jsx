import React from 'react';
import { Activity, Waves } from 'lucide-react';
import { fmtCompactUsd, fmtPrice, fmtTime } from '../utils/format';

export default function WhaleAndBook({ asset, opportunity }) {
  const ob = asset.orderbook || {};
  const bidPct =
    ob.bidTotalUsd + ob.askTotalUsd > 0
      ? Math.round((ob.bidTotalUsd / (ob.bidTotalUsd + ob.askTotalUsd)) * 100)
      : 50;
  const askPct = 100 - bidPct;
  const maxBookUsd = Math.max(
    1,
    ...(ob.bids || []).map((b) => b.usd),
    ...(ob.asks || []).map((a) => a.usd)
  );

  const ind = opportunity?.indicators || {};
  const whales = asset.whales || [];
  const hasBook = ob.bids && ob.bids.length > 0;

  return (
    <div className="micro-grid">
      {/* Left: Orderbook (Crypto/Gold) or Session Range & Flow (Equities) */}
      <div className="micro-pane">
        <div className="section-head">
          <div className="section-title">
            <Activity size={14} /> {hasBook ? 'Orderbook Depth' : 'Session Flow & Range'}
          </div>
          <span className="section-sub">{ob.source || 'Live'}</span>
        </div>

        <div className="kv-line mono" style={{ borderBottom: 'none', padding: 0 }}>
          <span className="text-bull">
            {hasBook ? 'Bids' : 'Buy Flow'} {bidPct}% ({fmtCompactUsd(ob.bidTotalUsd)})
          </span>
          <span className="text-bear">
            {hasBook ? 'Asks' : 'Sell Flow'} {askPct}% ({fmtCompactUsd(ob.askTotalUsd)})
          </span>
        </div>

        <div className="imbalance-bar">
          <div className="imbalance-bid" style={{ width: `${bidPct}%` }} />
          <div className="imbalance-ask" />
        </div>

        {hasBook ? (
          <div className="ob-table mono">
            <div>
              <div className="metric-label" style={{ marginBottom: 4 }}>
                Top Bids
              </div>
              {ob.bids.slice(0, 7).map((b, i) => (
                <div className="ob-row" key={i}>
                  <div
                    className="ob-fill bid"
                    style={{ width: `${Math.min(100, (b.usd / maxBookUsd) * 100)}%` }}
                  />
                  <span className="text-bull">{fmtPrice(b.price)}</span>
                  <span className="text-muted">{fmtCompactUsd(b.usd)}</span>
                </div>
              ))}
            </div>
            <div>
              <div className="metric-label" style={{ marginBottom: 4 }}>
                Top Asks
              </div>
              {ob.asks.slice(0, 7).map((a, i) => (
                <div className="ob-row" key={i}>
                  <div
                    className="ob-fill ask"
                    style={{ width: `${Math.min(100, (a.usd / maxBookUsd) * 100)}%` }}
                  />
                  <span className="text-bear">{fmtPrice(a.price)}</span>
                  <span className="text-muted">{fmtCompactUsd(a.usd)}</span>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="equity-stats-grid mono">
            <div className="metric-cell">
              <span className="metric-label">Session Open</span>
              <span className="metric-val">{fmtPrice(asset.sessionOpen)}</span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Relative Volume</span>
              <span className="metric-val">
                {asset.rvol != null ? `${asset.rvol}x median` : '—'}
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Day High</span>
              <span className="metric-val text-bull">{fmtPrice(asset.high24h)}</span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Day Low</span>
              <span className="metric-val text-bear">{fmtPrice(asset.low24h)}</span>
            </div>
          </div>
        )}
      </div>

      {/* Right: Whale Prints & Volume Sweeps */}
      <div className="micro-pane">
        <div className="section-head">
          <div className="section-title">
            <Waves size={14} className="text-amber" /> Large Prints &amp; Sweeps
          </div>
          <span className="mono" style={{ fontSize: 11.5 }}>
            <span className="text-bull">+{fmtCompactUsd(ind.whaleBuyUsd || 0)}</span> /{' '}
            <span className="text-bear">-{fmtCompactUsd(ind.whaleSellUsd || 0)}</span>
          </span>
        </div>

        {whales.length === 0 ? (
          <div className="empty-state">
            Monitoring for large prints and &gt;=2.0x volume sweeps on {asset.symbol}...
          </div>
        ) : (
          <div className="whale-list">
            {whales.slice(0, 12).map((w) => (
              <div className="whale-row mono" key={w.id}>
                <span className={`badge ${w.side === 'BUY' ? 'badge-bull' : 'badge-bear'}`}>
                  {w.side}
                </span>
                <span style={{ fontFamily: 'var(--font-sans)', color: 'var(--ink-secondary)' }}>
                  {w.tag} @ {fmtPrice(w.price)}
                </span>
                <span style={{ fontWeight: 600 }}>{fmtCompactUsd(w.usdValue)}</span>
                <span className="text-muted" style={{ fontSize: 11 }}>
                  {fmtTime(w.ts)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
