import React, { useEffect, useState } from 'react';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { fmtPrice } from '../utils/format';

function fmtDateTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function outcomeBadge(status) {
  if (status === 'hit_target') return { label: 'Hit target', cls: 'badge-bull' };
  if (status === 'stopped_out') return { label: 'Stopped out', cls: 'badge-bear' };
  if (status === 'expired') return { label: 'Expired', cls: 'badge-neutral' };
  return { label: 'Open', cls: 'badge-amber' };
}

export default function TrackRecordPage({ onBack }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/track-record');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      setData(json);
    } catch (e) {
      setError(e.message || 'Could not load track record');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    const id = setInterval(load, 20000);
    return () => clearInterval(id);
  }, []);

  const totals = data?.totals || {
    total: 0,
    open: 0,
    wins: 0,
    losses: 0,
    expired: 0,
    winRate: null,
  };
  const setups = data?.setups || [];

  return (
    <div className="page-container">
      <div className="section-head" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button type="button" className="btn-sm" onClick={onBack}>
            <ArrowLeft size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
            Back to Desk
          </button>
          <div>
            <h2 style={{ fontSize: 17, fontWeight: 700 }}>Public Track Record</h2>
            <p className="section-sub">
              Every published long and short setup is recorded automatically and evaluated against live prices.
            </p>
          </div>
        </div>
        <button type="button" className="btn-sm" onClick={load} disabled={loading}>
          <RefreshCw
            size={11}
            className={loading ? 'spin' : ''}
            style={{ marginRight: 5, verticalAlign: -1 }}
          />
          Refresh
        </button>
      </div>

      {error && <div className="guardrail-strip">{error}</div>}

      {/* Real stored totals only */}
      <div className="tr-totals-grid mono">
        <div className="tr-stat">
          <span className="metric-label">Published</span>
          <span className="tr-stat-val">{totals.total}</span>
        </div>
        <div className="tr-stat">
          <span className="metric-label">Open</span>
          <span className="tr-stat-val text-amber">{totals.open}</span>
        </div>
        <div className="tr-stat">
          <span className="metric-label">Hit Target</span>
          <span className="tr-stat-val text-bull">{totals.wins}</span>
        </div>
        <div className="tr-stat">
          <span className="metric-label">Stopped Out</span>
          <span className="tr-stat-val text-bear">{totals.losses}</span>
        </div>
        <div className="tr-stat">
          <span className="metric-label">Expired</span>
          <span className="tr-stat-val text-muted">{totals.expired}</span>
        </div>
        <div className="tr-stat">
          <span className="metric-label">Positive gross closes</span>
          <span className="tr-stat-val">
            {totals.directionalWinRate != null
              ? `${totals.directionalWinRate}%`

              : '—'}
          </span>
        </div>
      </div>

      {/* P0 Diagnostic Publication Funnel */}
      {data?.funnel && (
        <div
          className="pane"
          style={{ marginBottom: 16, padding: '12px 14px', border: '1px solid var(--border)', borderRadius: 6 }}
        >
          <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
            Diagnostic Signal Publication Funnel (Live 4-Module Engine)
          </div>
          <div className="tr-totals-grid mono" style={{ marginBottom: 8 }}>
            <div className="tr-stat">
              <span className="metric-label">Markets Scanned</span>
              <span className="tr-stat-val">{data.funnel.marketsEvaluated}</span>
            </div>
            <div className="tr-stat">
              <span className="metric-label">Patterns Found</span>
              <span className="tr-stat-val">{data.funnel.patternsDetected}</span>
            </div>
            <div className="tr-stat">
              <span className="metric-label">OOS Qualified</span>
              <span className="tr-stat-val">{data.funnel.historicalQualified}</span>
            </div>
            <div className="tr-stat">
              <span className="metric-label">Flow/News Match</span>
              <span className="tr-stat-val">{data.funnel.positioningOrNewsConfirmed}</span>
            </div>
            <div className="tr-stat">
              <span className="metric-label">Risk Approved</span>
              <span className="tr-stat-val">{data.funnel.riskApproved}</span>
            </div>
            <div className="tr-stat">
              <span className="metric-label">Published</span>
              <span className="tr-stat-val">{data.funnel.signalsPublished}</span>
            </div>
          </div>
          {data.funnel.rejections?.length > 0 && (
            <div className="mono text-muted" style={{ fontSize: 11.5 }}>
              Latest filter reasons:{' '}
              {data.funnel.rejections
                .slice(0, 4)
                .map((r) => `${r.asset}: ${r.reason}`)
                .join(' · ')}
            </div>
          )}
        </div>
      )}

      {loading && !data ? (
        <div className="empty-state">Loading stored setups...</div>
      ) : setups.length === 0 ? (
        <div className="empty-state" style={{ padding: '32px 12px', border: '1px solid var(--border)', borderRadius: 4 }}>
          No setups have been published yet. Whenever the engine publishes a qualifying long or
          short setup, it will be stored here and marked automatically as hit target, stopped
          out, or expired.
        </div>
      ) : (
        <div className="journal-table-wrap">
          <table className="journal-table mono">
            <thead>
              <tr>
                <th>Published</th>
                <th>Asset</th>
                <th>Direction</th>
                <th>Strategy</th>
                <th>Entry</th>
                <th>Stop</th>
                <th>Target</th>
                <th>Exit</th>
                <th>Gross move</th><th>Net move</th>
                <th>Outcome</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {setups.map((s) => {
                const badge = outcomeBadge(s.status);
                return (
                  <tr key={s.id}>
                    <td className="text-muted">{fmtDateTime(s.createdAt)}</td>
                    <td style={{ fontWeight: 600 }}>{s.asset}</td>
                    <td>
                      <span
                        className={`badge ${
                          s.direction === 'long' ? 'badge-bull' : 'badge-bear'
                        }`}
                      >
                        {s.direction}
                      </span>
                    </td>
                    <td>{s.evidence?.pattern || 'Legacy'}</td>
                    <td>{fmtPrice(s.entry)}</td>
                    <td className="text-bear">{fmtPrice(s.stop)}</td>
                    <td className="text-bull">{fmtPrice(s.target)}</td>
                    <td>{s.exitPrice != null ? fmtPrice(s.exitPrice) : '—'}</td>
                    <td
                      className={
                        s.returnPct == null
                          ? 'text-muted'
                          : s.returnPct >= 0
                          ? 'text-bull'
                          : 'text-bear'
                      }
                    >
                      {s.returnPct != null
                        ? `${s.returnPct >= 0 ? '+' : ''}${s.returnPct}%`
                        : '—'}
                    </td>
                  <td>{s.evidence?.netPct == null ? '—' : s.evidence.netPct+'%'}</td>
                    <td>
                      <span className={`badge ${badge.cls}`}>{badge.label}</span>
                    </td>
                    <td
                      style={{
                        fontFamily: 'var(--font-sans)',
                        whiteSpace: 'normal',
                        minWidth: 220,
                        color: 'var(--ink-secondary)',
                      }}
                    >
                      {s.reason}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
