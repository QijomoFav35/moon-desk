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

  return (
    <div className="micro-grid">
      {/* Orderbook & Orderflow Imbalance */}
      <div className="panel">
        <div className="panel-header">
          <div className="panel-title">
            <Activity size={15} /> Orderbook & Flow Pressure
          </div>
          <span className="panel-sub">{ob.source || 'Live Feed'}</span>
        </div>

        <div className="fee-row mono" style={{ fontSize: 12 }}>
          <span className="text-bull">
            Buy / Bid {bidPct}% ({fmtCompactUsd(ob.bidTotalUsd)})
          </span>
          <span className="text-bear">
            Sell / Ask {askPct}% ({fmtCompactUsd(ob.askTotalUsd)})
          </span>
        </div>

        <div className="imbalance-bar">
          <div className="imbalance-bid" style={{ width: `${bidPct}%` }} />
          <div className="imbalance-ask" />
        </div>

        {ob.bids && ob.bids.length > 0 ? (
          <div className="ob-table mono">
            <div>
              <div className="metric-label" style={{ marginBottom: 4 }}>
                Top Bids (Support)
              </div>
              {ob.bids.slice(0, 7).map((b, i) => (
                <div className="ob-row" key={i}>
                  <div
                    className="ob-fill bid"
                    style={{ width: `${Math.min(100, (b.usd / maxBookUsd) * 100)}%` }}
                  />
                  <span className="text-bull">{fmtPrice(b.price, asset.symbol)}</span>
                  <span className="text-muted">{fmtCompactUsd(b.usd)}</span>
                </div>
              ))}
            </div>
            <div>
              <div className="metric-label" style={{ marginBottom: 4 }}>
                Top Asks (Resistance)
              </div>
              {ob.asks.slice(0, 7).map((a, i) => (
                <div className="ob-row" key={i}>
                  <div
                    className="ob-fill ask"
                    style={{ width: `${Math.min(100, (a.usd / maxBookUsd) * 100)}%` }}
                  />
                  <span className="text-bear">{fmtPrice(a.price, asset.symbol)}</span>
                  <span className="text-muted">{fmtCompactUsd(a.usd)}</span>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="empty-state" style={{ paddingTop: 14 }}>
            Equities do not expose free public L2 orderbooks — pressure above is computed
            live from the last 10 five-minute buy vs. sell dollar volume bars.
          </div>
        )}
      </div>

      {/* Live Whale & Institutional Tape */}
      <div className="panel">
        <div className="panel-header">
          <div className="panel-title">
            <Waves size={15} className="text-amber" /> Whale & Sweep Radar
          </div>
          <span className="mono" style={{ fontSize: 12 }}>
            <span className="text-bull">+{fmtCompactUsd(ind.whaleBuyUsd || 0)}</span> /{' '}
            <span className="text-bear">-{fmtCompactUsd(ind.whaleSellUsd || 0)}</span>
          </span>
        </div>

        {whales.length === 0 ? (
          <div className="empty-state">
            Listening for large aggressor prints and abnormal institutional volume sweeps
            (RVOL &gt;= 1.85x) on {asset.symbol}...
          </div>
        ) : (
          <div className="whale-list">
            {whales.slice(0, 14).map((w) => (
              <div className="whale-row mono" key={w.id}>
                <span className={`badge ${w.side === 'BUY' ? 'badge-bull' : 'badge-bear'}`}>
                  {w.side}
                </span>
                <span style={{ fontFamily: 'var(--font-sans)', color: 'var(--ink-secondary)' }}>
                  {w.tag} · {fmtPrice(w.price, asset.symbol)}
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
