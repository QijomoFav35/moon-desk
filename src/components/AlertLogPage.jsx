import React, { useEffect, useState } from 'react';
import { ArrowLeft, Bell, BellOff, RefreshCw, Play, FlaskConical } from 'lucide-react';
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

function statusMeta(status) {
  if (status === 'hit_target') return { label: 'Hit Target', cls: 'badge-bull' };
  if (status === 'stopped_out') return { label: 'Stopped Out', cls: 'badge-bear' };
  if (status === 'expired') return { label: 'Expired', cls: 'badge-neutral' };
  if (status === 'open') return { label: 'Open', cls: 'badge-amber' };
  return { label: 'Logged', cls: 'badge-neutral' };
}

export default function AlertLogPage({ onBack }) {
  const [data, setData] = useState(null);
  const [ack, setAck] = useState(() => {
    try { return JSON.parse(localStorage.getItem('desk_ack') || '[]'); } catch { return []; }
  });
  const acknowledge = id => {
    const next = [id, ...ack].slice(0,300);
    setAck(next);
    try { localStorage.setItem('desk_ack',JSON.stringify(next)); } catch { /* Session only */ }
  };
  const [filter, setFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState(null);
  const [error, setError] = useState(null);

  const load = async () => {
    setError(null);
    try {
      const res = await fetch('/api/v2/status');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setData(await res.json());
    } catch (e) {
      setError(e.message || 'Could not load alert log');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    const id = setInterval(load, 15000);
    const onWake = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    window.addEventListener('online', onWake);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
      window.removeEventListener('online', onWake);
    };
  }, []);

  const handleScan = async () => {
    setBusyAction('scan');
    try {
      const res = await fetch('/api/v2/scan', { method: 'POST' });
      const json = await res.json();
      if (json?.status) setData(json.status);
    } catch (e) {
      setError(e.message || 'Scan failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTestAlerts = async () => {
    setBusyAction('test');
    try {
      const res = await fetch('/api/v2/test-alerts', { method: 'POST' });
      const json = await res.json();
      if (json?.status) setData(json.status);
      else await load();
    } catch (e) {
      setError(e.message || 'Could not log test alerts');
    } finally {
      setBusyAction(null);
    }
  };

  const handleUpdateConfig = async (patch) => {
    setBusyAction('config');
    try {
      const res = await fetch('/api/v2/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const json = await res.json();
      if (json?.status) setData(json.status);
    } catch (e) {
      setError(e.message || 'Config update failed');
    } finally {
      setBusyAction(null);
    }
  };

  const alerts = data?.recentAlerts || [];
  const tradeAlerts = alerts.filter((a) => a.type === 'TRADE_ALERT');
  const headsUpAlerts = alerts.filter((a) => a.type === 'HEADS_UP');
  const openCount = tradeAlerts.filter((a) => a.status === 'open').length;
  const closedTrades = tradeAlerts.filter((a) => a.status !== 'open');
  const wins = closedTrades.filter((a) => a.status === 'hit_target').length;
  const grossR = Number(
    closedTrades.reduce((sum, a) => sum + (Number(a.resultR) || 0), 0).toFixed(2)
  );

  const isMuted = Boolean(data?.botConfig?.mutedUntil && data.botConfig.mutedUntil > Date.now());
  const riskPct = data?.botConfig?.riskPct ?? 1;

  const visible = alerts.filter((a) => {
    if (filter === 'TRADE') return a.type === 'TRADE_ALERT';
    if (filter === 'HEADS_UP') return a.type === 'HEADS_UP';
    if (filter === 'OPEN') return a.status === 'open';
    return true;
  });

  return (
    <div className="page-container" style={{ maxWidth: 960, margin: '0 auto' }}>
      <div className="section-head" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button type="button" className="btn-sm" onClick={onBack}>
            <ArrowLeft size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
            Back to Desk
          </button>
          <div>
            <h2 style={{ fontSize: 18, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 7 }}>
              <Bell size={17} /> Live 4-Module Alert Log
            </h2>
            <p className="section-sub">
              Logs every Trade Alert (backtest-enabled chart + whale/news confirmation) and Heads-Up alert as they arrive, with automatic outcome tracking.
            </p>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn-sm"
            onClick={handleScan}
            disabled={busyAction === 'scan'}
          >
            <Play size={11} style={{ marginRight: 4, verticalAlign: -1 }} />
            {busyAction === 'scan' ? 'Scanning...' : 'Scan Now'}
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={handleTestAlerts}
            disabled={busyAction === 'test'}
          >
            <FlaskConical size={11} style={{ marginRight: 4, verticalAlign: -1 }} />
            {busyAction === 'test' ? 'Logging...' : 'Log Test Alert'}
          </button>
          <button type="button" className="btn-sm" onClick={load} disabled={loading}>
            <RefreshCw size={11} className={loading ? 'spin' : ''} style={{ marginRight: 4, verticalAlign: -1 }} />
            Refresh
          </button>
        </div>
      </div>

      {error && <div className="guardrail-strip">{error}</div>}

      {/* Engine Controls & Totals */}
      <div className="tr-totals-grid mono">
        <div className="tr-stat">
          <span className="metric-label">Enabled OOS Rules</span>
          <span className="tr-stat-val">{data?.enabledSetupsCount ?? 0}</span>
        </div>
        <div className="tr-stat">
          <span className="metric-label">Trade Alerts</span>
          <span className="tr-stat-val">{tradeAlerts.length}</span>
        </div>
        <div className="tr-stat">
          <span className="metric-label">Heads-Up</span>
          <span className="tr-stat-val">{headsUpAlerts.length}</span>
        </div>
        <div className="tr-stat">
          <span className="metric-label">Open Trades</span>
          <span className="tr-stat-val text-amber">{openCount}</span>
        </div>
        <div className="tr-stat">
          <span className="metric-label">Target Hits</span>
          <span className="tr-stat-val text-bull">{wins}</span>
        </div>
        <div className="tr-stat">
          <span className="metric-label">Closed gross R</span>
          <span className={`tr-stat-val ${grossR >= 0 ? 'text-bull' : 'text-bear'}`}>
            {closedTrades.length > 0 ? `${grossR >= 0 ? '+' : ''}${grossR}R` : '—'}
          </span>
        </div>
      </div>

      {/* Filter & Risk/Mute Bar */}
      <div
        className="prefs-summary-bar mono"
        style={{ marginBottom: 16, flexWrap: 'wrap', gap: 10 }}
      >
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {[
            ['ALL', `All (${alerts.length})`],
            ['TRADE', `Trade Alerts (${tradeAlerts.length})`],
            ['HEADS_UP', `Heads-Up (${headsUpAlerts.length})`],
            ['OPEN', `Open (${openCount})`],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`btn-sm ${filter === key ? 'active' : ''}`}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span className="text-muted">Risk:</span>
          {[0.5, 1, 2].map((r) => (
            <button
              key={r}
              type="button"
              className={`btn-sm ${riskPct === r ? 'active' : ''}`}
              onClick={() => handleUpdateConfig({ riskPct: r })}
              disabled={busyAction === 'config'}
            >
              {r}%
            </button>
          ))}
          <button
            type="button"
            className={`btn-sm ${isMuted ? 'active' : ''}`}
            onClick={() => handleUpdateConfig({ muted: !isMuted })}
            disabled={busyAction === 'config'}
          >
            {isMuted ? (
              <>
                <BellOff size={11} style={{ marginRight: 4, verticalAlign: -1 }} />
                Paused
              </>
            ) : (
              <>
                <Bell size={11} style={{ marginRight: 4, verticalAlign: -1 }} />
                Logging Live
              </>
            )}
          </button>
        </div>
      </div>

      {/* Live Alerts Feed */}
      {loading && !data ? (
        <div className="empty-state">Loading alert log...</div>
      ) : visible.length === 0 ? (
        <div
          className="feed-empty-hero"
          style={{ marginTop: 8 }}
        >
          <h2>No alerts logged yet</h2>
          <p>
            The 4-module engine scans every 5 minutes and logs a <strong>Trade Alert</strong> only when a backtest-enabled chart pattern confirms alongside a Whale Cluster or High-Impact News (importance ≥ 4), or a <strong>Heads-Up</strong> for standalone whale clusters / importance-5 news. Click <strong>Log Test Alert</strong> above to preview real formatted entries right now.
          </p>
        </div>
      ) : (
        <div className="feed-list">
          {visible.map((a) => {
            const isTrade = a.type === 'TRADE_ALERT';
            const isLong = a.direction === 'long';
            const badge = statusMeta(a.status);
            return (
              <article
                key={a.id}
                className={`play-card ${
                  isTrade ? (isLong ? 'play-long' : 'play-short') : ''
                }`}
              >
                <div className="play-card-top">
                  <div className="play-title-group">
                    <span
                      className={`play-action-tag ${
                        isTrade ? (isLong ? 'long' : 'short') : ''
                      }`}
                    >
                      {isTrade
                        ? `[${a.direction.toUpperCase()}] TRADE ALERT`
                        : `[HEADS-UP]${a.direction && a.direction !== 'none' ? ` ${a.direction.toUpperCase()}` : ''}`}
                    </span>
                    <span className="play-asset">{a.asset}</span>
                    {a.timeframe && <span className="play-htf mono">{a.timeframe}</span>}
                    {a.pattern && <span className="play-driver-badge">{a.pattern}</span>}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <button type="button" className="btn-sm" disabled={ack.includes(a.id)} onClick={()=>acknowledge(a.id)}>
                      {ack.includes(a.id)?'Acknowledged':'Acknowledge'}
                    </button>
                    <span className={`badge ${badge.cls}`}>{badge.label}</span>
                    <span className="mono text-muted" style={{ fontSize: 11 }}>
                      {fmtDateTime(a.createdAt)}
                    </span>
                  </div>
                </div>

                <div className="play-story">
                  <div className="play-story-label">WHY</div>
                  {(a.reasons || []).map((r, i) => (
                    <p key={i} className="play-reason" style={{ fontSize: 14 }}>
                      • {r}
                    </p>
                  ))}
                </div>

                {isTrade && (
                  <>
                    <div className="play-levels mono">
                      <div className="play-level-box">
                        <span className="play-level-lbl">Entry</span>
                        <span className="play-level-val">{fmtPrice(a.entry)}</span>
                      </div>
                      <div className="play-level-box">
                        <span className="play-level-lbl">Stop</span>
                        <span className="play-level-val text-bear">{fmtPrice(a.stop)}</span>
                      </div>
                      <div className="play-level-box">
                        <span className="play-level-lbl">Target</span>
                        <span className="play-level-val text-bull">{fmtPrice(a.target)}</span>
                      </div>
                      <div className="play-level-box">
                        <span className="play-level-lbl">Gross R:R / outcome</span>
                        <span className="play-level-val">
                          1:{a.rewardRisk}
                          {a.resultR != null && (
                            <span className={a.resultR >= 0 ? 'text-bull' : 'text-bear'}>
                              {' '}
                              ({a.resultR >= 0 ? '+' : ''}
                              {a.resultR}R)
                            </span>
                          )}
                        </span>
                      </div>
                    </div>

                    <div className="play-sizing-bar mono">
                      <span>
                        Suggested max leverage: <strong>{a.suggestedMaxLeverage}x</strong> · Risk{' '}
                        <strong>{a.riskPct}%</strong> (${a.riskUsd} → $
                        {Number(a.positionUsd || 0).toLocaleString()} size)
                      </span>
                      {a.backtest && (
                        <span className="text-muted">
                          Backtest: <strong>{a.backtest.winRate}%</strong> win ·{' '}
                          <strong>
                            {a.backtest.expectancyR >= 0 ? '+' : ''}
                            {a.backtest.expectancyR}R
                          </strong>{' '}
                          expectancy · Expires {fmtDateTime(a.expiresAt)}
                        </span>
                      )}
                    </div>
                  </>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
