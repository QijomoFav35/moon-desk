import React, { useState } from 'react';
import { AlertTriangle, Radar, RefreshCw } from 'lucide-react';
import { fmtTime } from '../utils/format';

export default function MarketRadarPanel({
  marketRadar,
  briefEngines,
  onSelectSymbol,
}) {
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState(null);
  const anyConfigured = Boolean(briefEngines?.primary || briefEngines?.secondary);

  const handleManualScan = async () => {
    setScanning(true);
    setError(null);
    try {
      const res = await fetch('/api/market-radar', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || data.error) {
        setError(data.error || `Scan failed (${res.status})`);
      }
    } catch (e) {
      setError(e.message || 'Scan request failed');
    } finally {
      setScanning(false);
    }
  };

  const r = marketRadar?.radar;

  return (
    <section className="radar-wrap">
      <div className="section-head">
        <div className="section-title">
          <Radar size={14} className="text-amber" /> Cross-Market Desk Radar
          {r?.marketRegime && (
            <span className="badge badge-neutral">{r.marketRegime}</span>
          )}
        </div>
        <div className="header-meta mono" style={{ gap: 12 }}>
          <span className="section-sub">
            {marketRadar?.scannedAt
              ? `Auto-scans every 10m · Last ${fmtTime(marketRadar.scannedAt)}`
              : 'Auto-scans all markets every 10m'}
          </span>
          <button
            type="button"
            className="btn-sm"
            disabled={scanning || !anyConfigured}
            onClick={handleManualScan}
          >
            <RefreshCw
              size={11}
              className={scanning ? 'spin' : ''}
              style={{ marginRight: 5, verticalAlign: -1 }}
            />
            {scanning ? 'Scanning...' : 'Scan All Markets'}
          </button>
        </div>
      </div>

      {error && (
        <div className="guardrail-strip">
          <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>{error}</span>
        </div>
      )}

      {!anyConfigured ? (
        <div className="empty-state" style={{ padding: '6px 0' }}>
          Configure PRIMARY_BRIEF_* or SECONDARY_BRIEF_* in Render Environment Variables to
          activate automated 10-minute cross-market scans.
        </div>
      ) : !r ? (
        <div className="empty-state" style={{ padding: '6px 0' }}>
          First automated cross-market scan runs ~35s after server boot — or click &ldquo;Scan
          All Markets&rdquo; now.
        </div>
      ) : (
        <div className="radar-body">
          <p className="radar-summary">{r.summary}</p>

          <div className="radar-cols">
            <div>
              <div className="metric-label" style={{ marginBottom: 6 }}>
                Standout Moves &amp; Positioning Shifts
              </div>
              {Array.isArray(r.standoutMoves) && r.standoutMoves.length > 0 ? (
                <div className="radar-moves">
                  {r.standoutMoves.map((m, i) => (
                    <button
                      type="button"
                      key={`${m.symbol}-${i}`}
                      className="radar-move-row"
                      onClick={() => m.symbol && onSelectSymbol(m.symbol)}
                    >
                      <div className="radar-move-top mono">
                        <strong>{m.symbol}</strong>
                        <span
                          className={`badge ${
                            m.bias === 'LONG'
                              ? 'badge-bull'
                              : m.bias === 'SHORT'
                              ? 'badge-bear'
                              : 'badge-amber'
                          }`}
                        >
                          {m.bias}
                        </span>
                        <span
                          className={`badge ${
                            m.urgency === 'HIGH' ? 'badge-amber' : 'badge-neutral'
                          }`}
                        >
                          {m.urgency}
                        </span>
                        <span className="text-muted" style={{ marginLeft: 'auto', fontSize: 11 }}>
                          {m.keyLevel}
                        </span>
                      </div>
                      <div className="radar-move-trigger">{m.trigger}</div>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="empty-state" style={{ padding: '4px 0' }}>
                  No standout directional moves detected across the 5 markets right now.
                </div>
              )}
            </div>

            <div>
              <div className="metric-label text-amber" style={{ marginBottom: 6 }}>
                Traps &amp; Chop to Avoid
              </div>
              {Array.isArray(r.trapsToAvoid) && r.trapsToAvoid.length > 0 ? (
                <ul className="brief-list">
                  {r.trapsToAvoid.map((t, i) => (
                    <li key={i}>{t}</li>
                  ))}
                </ul>
              ) : (
                <div className="empty-state" style={{ padding: '4px 0' }}>
                  No acute traps flagged.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
