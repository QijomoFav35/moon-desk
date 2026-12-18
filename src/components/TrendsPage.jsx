import React, { useEffect, useState } from 'react';
import { ArrowLeft, RefreshCw, TrendingUp } from 'lucide-react';
import { fmtTime } from '../utils/format';

const FILTER_TABS = [
  'ALL',
  'ACTIVE',
  'BTC',
  'ETH',
  'SOL',
  'XRP',
  'NVDA',
  'PLTR',
  'AMD',
  'META',
  'TSLA',
  'XAU/USD',
  'XAG/USD',
];

export default function TrendsPage({ onBack }) {
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/trends');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setData(await res.json());
    } catch (e) {
      setError(e.message || 'Could not load trends');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    const id = setInterval(load, 60000);
    return () => clearInterval(id);
  }, []);

  const allTrends = data?.trends || [];
  const filtered = allTrends.filter((t) => {
    if (filter === 'ALL') return true;
    if (filter === 'ACTIVE') return t.activeNow;
    return t.asset === filter;
  });

  return (
    <div className="page-container" style={{ maxWidth: 880, margin: '0 auto' }}>
      <div className="section-head" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button type="button" className="btn-sm" onClick={onBack}>
            <ArrowLeft size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
            Back to Desk
          </button>
          <div>
            <h2 style={{ fontSize: 18, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 7 }}>
              <TrendingUp size={17} /> Live Statistical Trends
            </h2>
            <p className="section-sub">
              Historical hit rates computed directly from real daily and hourly market data — no invented numbers.
            </p>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {data?.updatedAt && (
            <span className="section-sub mono">Updated {fmtTime(data.updatedAt)}</span>
          )}
          <button type="button" className="btn-sm" onClick={load} disabled={loading}>
            <RefreshCw
              size={11}
              className={loading ? 'spin' : ''}
              style={{ marginRight: 5, verticalAlign: -1 }}
            />
            Refresh
          </button>
        </div>
      </div>

      {/* Sports-trends style filter chips */}
      <div className="chip-grid" style={{ marginBottom: 18 }}>
        {FILTER_TABS.map((tab) => {
          const label =
            tab === 'ALL'
              ? `All (${allTrends.length})`
              : tab === 'ACTIVE'
              ? `Active now (${data?.activeCount ?? 0})`
              : tab;
          return (
            <button
              key={tab}
              type="button"
              className={`choice-chip mono ${filter === tab ? 'active' : ''}`}
              onClick={() => setFilter(tab)}
            >
              {label}
            </button>
          );
        })}
      </div>

      {error && <div className="guardrail-strip">{error}</div>}

      {loading && !data ? (
        <div className="empty-state">Computing live historical trends across all 5 markets...</div>
      ) : filtered.length === 0 ? (
        <div className="empty-state" style={{ padding: '28px 12px', border: '1px solid var(--border)', borderRadius: 6 }}>
          No statistical trends match this filter right now.
        </div>
      ) : (
        <div className="feed-list">
          {filtered.map((t) => {
            const borderCls =
              t.direction === 'long'
                ? 'opp-long'
                : t.direction === 'short'
                ? 'opp-short'
                : '';
            return (
              <article key={t.id} className={`opp-card trend-card ${borderCls}`}>
                <div className="trend-layout">
                  <div className="trend-stat-col mono">
                    <span
                      className={`trend-hit-rate ${
                        t.direction === 'long'
                          ? 'text-bull'
                          : t.direction === 'short'
                          ? 'text-bear'
                          : ''
                      }`}
                    >
                      {t.hitRate}%
                    </span>
                    <span className="trend-sample">
                      {t.hits} of {t.sampleSize}
                    </span>
                    {t.avgMovePct != null && (
                      <span
                        className={`trend-avg ${
                          t.avgMovePct >= 0 ? 'text-bull' : 'text-bear'
                        }`}
                      >
                        Avg {t.avgMovePct >= 0 ? '+' : ''}
                        {t.avgMovePct}%
                      </span>
                    )}
                  </div>

                  <div className="trend-copy-col">
                    <div className="trend-tags">
                      <strong className="trend-asset">{t.asset}</strong>
                      <span className="badge badge-neutral">{t.category}</span>
                      {t.activeNow && (
                        <span
                          className={`badge ${
                            t.direction === 'long' ? 'badge-bull' : 'badge-bear'
                          }`}
                        >
                          LIVE NOW
                        </span>
                      )}
                      <span className="section-sub mono" style={{ marginLeft: 'auto' }}>
                        {t.windowLabel}
                      </span>
                    </div>
                    <p className="trend-headline">{t.headline}</p>
                    <p className="opp-signal-reason">{t.detail}</p>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
