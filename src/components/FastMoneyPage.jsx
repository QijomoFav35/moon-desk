import React, { useState } from 'react';
import { ArrowLeft, ExternalLink, Zap } from 'lucide-react';

function fmtPx(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '—';
  if (v < 0.01) return '$' + v.toFixed(6);
  if (v < 1) return '$' + v.toFixed(5);
  if (v < 20) return '$' + v.toFixed(4);
  return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtClock(ts) {
  if (!ts) return '—';
  return new Date(ts).toISOString().slice(11, 19);
}

function fmtCountdown(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export default function FastMoneyPage({ fastMoney, onBack }) {
  const [showMath, setShowMath] = useState(false);
  const tokens = fastMoney?.tokens || [];
  const predictions = fastMoney?.predictions || [];
  const stats = fastMoney?.stats || {};
  const actionable = tokens.filter((t) => t.isActionable);

  return (
    <div className="feed-container" style={{ maxWidth: 1080 }}>
      {/* Clean Top Bar */}
      <div className="desk-context-strip" style={{ marginBottom: 14 }}>
        <div className="desk-context-left" style={{ gap: 10 }}>
          <button type="button" className="btn-sm" onClick={onBack}>
            <ArrowLeft size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
            Back
          </button>
          <span className="desk-kicker" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Zap size={13} /> FAST MONEY · 5-MINUTE HINTS
          </span>
        </div>
        <div className="desk-context-right mono">
          <span>
            Next 5m close: <strong>{fmtClock(fastMoney?.windowEndTs)} UTC</strong> (
            {fmtCountdown(fastMoney?.secondsRemaining)} left)
          </span>
          <button type="button" className="btn-sm" onClick={() => setShowMath((v) => !v)}>
            {showMath ? 'Hide math' : 'Show math'}
          </button>
        </div>
      </div>

      {/* Simple 1-Line Scoreboard */}
      <div className="intel-card" style={{ padding: '11px 14px', marginBottom: 16 }}>
        <div
          className="mono"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            gap: 10,
            fontSize: 12.5,
          }}
        >
          <span>
            <strong>Live 5m Scoreboard:</strong>{' '}
            <span className="text-bull">{stats.wins || 0} wins</span> ·{' '}
            <span className="text-bear">{(stats.losses || 0) + (stats.busted || 0)} losses</span> ·{' '}
            <strong>
              Win Rate: {stats.winRatePct != null ? `${stats.winRatePct}%` : 'Tracking live…'}
            </strong>
          </span>
          <span className="text-muted">
            Built for quick 15×–25× 5-minute trades · Close before the 5m timer ends
          </span>
        </div>
      </div>

      {/* ZONE 1: READY 5-MINUTE PREDICTION HINTS */}
      <section className="play-section">
        <div className="play-section-head">
          <h2>5-minute trade hints ({actionable.length} ready)</h2>
          <span className="play-section-sub">
            Only appears when order book, live buyers/sellers, and 5-minute range rules all line up.
          </span>
        </div>

        {actionable.length === 0 ? (
          <div className="intel-card" style={{ padding: '18px 16px' }}>
            <p style={{ margin: 0, fontSize: 14, fontWeight: 500 }}>
              No clear 5-minute move right now — wait for the next setup.
            </p>
            <p className="text-muted" style={{ margin: '5px 0 0', fontSize: 12.5 }}>
              Scanning HYPE, DOGE, PEPE, SUI, TRUMP, FARTCOIN, PUMP, and WIF live every 2 seconds.
              A card pops up here as soon as a token meets all 4 fast-money rules.
            </p>
          </div>
        ) : (
          <div className="feed-list">
            {actionable.map((t) => {
              const isUp = t.direction === 'UP';
              return (
                <article
                  key={t.symbol}
                  className={`play-card ${isUp ? 'play-long' : 'play-short'}`}
                >
                  <div className="play-card-top">
                    <div className="play-title-group">
                      <span className={`play-action-tag ${isUp ? 'long' : 'short'}`}>
                        {isUp ? 'LONG / UP' : 'SHORT / DOWN'}
                      </span>
                      <span className="play-asset">{t.symbol}</span>
                      <span className="play-htf mono">
                        {t.confidencePct}% odds · Use {t.recommendedLeverage}×
                      </span>
                    </div>
                    <span className="play-driver-badge mono">
                      Close in {fmtCountdown(t.secondsRemaining)}
                    </span>
                  </div>

                  {/* Plain-English Hint */}
                  <p className="play-reason" style={{ margin: '8px 0' }}>
                    {t.hintSummary}
                  </p>

                  {/* 4 Simple Rule Checks */}
                  {Array.isArray(t.rules) && (
                    <div
                      className="mono"
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 8,
                        fontSize: 11.5,
                        marginBottom: 10,
                      }}
                    >
                      {t.rules.map((r) => (
                        <span
                          key={r.id}
                          style={{
                            padding: '3px 7px',
                            borderRadius: 4,
                            background: r.pass ? 'rgba(8, 153, 129, 0.14)' : 'rgba(148, 163, 184, 0.12)',
                            color: r.pass ? 'var(--bull)' : 'var(--ink-muted)',
                          }}
                        >
                          {r.pass ? '✓' : '·'} {r.label}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Simple 5-Minute Plan */}
                  <div className="play-levels mono">
                    <div className="play-level-box">
                      <span className="play-level-lbl">Entry Now</span>
                      <span className="play-level-val">{fmtPx(t.price)}</span>
                    </div>
                    <div className="play-level-box">
                      <span className="play-level-lbl">5m Close-Out Target</span>
                      <span className="play-level-val text-bull">
                        {fmtPx(t.targetPrice)} ({isUp ? '+' : '-'}
                        {t.targetMovePct}%)
                      </span>
                    </div>
                    <div className="play-level-box">
                      <span className="play-level-lbl">Safety Exit</span>
                      <span className="play-level-val text-bear">{fmtPx(t.stopPrice)}</span>
                    </div>
                    <div className="play-level-box">
                      <span className="play-level-lbl">Est. Net on $100 ({t.recommendedLeverage}×)</span>
                      <span className="play-level-val text-bull">
                        +${t.estNetProfitOn100 ?? 0}
                      </span>
                    </div>
                  </div>

                  {showMath && (
                    <div
                      className="play-sizing-bar mono"
                      style={{ marginTop: 8, fontSize: 11.5, flexWrap: 'wrap', gap: 10 }}
                    >
                      <span>
                        OFI 2s/5s/1m: {t.flow?.s2?.ofi ?? 0} / {t.flow?.s5?.ofi ?? 0} / {t.flow?.m1?.ofi ?? 0}
                      </span>
                      <span>L2 OBI(5): {t.book?.obi5 ?? 0}</span>
                      <span>Burst: {t.flow?.burstRatio ?? 1}×</span>
                      <span>Max Lev Ceiling: {t.maxSurvivableLeverage}×</span>
                      <span>Est. Fee: {t.estGainFeePct}%</span>
                    </div>
                  )}

                  <div className="opp-actions" style={{ marginTop: 10 }}>
                    <a
                      href={`https://moon.com/crypto/${t.symbol.toLowerCase()}`}
                      target="_blank"
                      rel="noreferrer"
                      className={`opp-btn-primary ${isUp ? 'long' : 'short'}`}
                    >
                      Open {t.recommendedLeverage}× {isUp ? 'Long' : 'Short'} on Moon.com
                      <ExternalLink size={14} />
                    </a>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* ZONE 2: SIMPLE LIVE WATCHBOARD */}
      <section className="play-section">
        <div className="play-section-head">
          <h2>Fast tokens watchboard</h2>
          <span className="play-section-sub">
            Live 5-minute expected range and plain-English read across all 8 volatile tokens.
          </span>
        </div>
        <div className="scanner">
          <table>
            <thead>
              <tr>
                <th>Token</th>
                <th>5m Hint</th>
                <th>Live Price</th>
                <th>5m Expected Range</th>
                <th>Suggested Lev</th>
                <th>Rules</th>
                <th>Live Read</th>
              </tr>
            </thead>
            <tbody>
              {tokens.map((t) => {
                const isUp = t.direction === 'UP';
                const isDown = t.direction === 'DOWN';
                return (
                  <tr key={t.symbol}>
                    <td>
                      <strong>{t.symbol}</strong>
                    </td>
                    <td className={isUp ? 'text-bull' : isDown ? 'text-bear' : 'text-muted'}>
                      {isUp
                        ? `LONG (${t.confidencePct}%)`
                        : isDown
                        ? `SHORT (${t.confidencePct}%)`
                        : 'WAIT'}
                    </td>
                    <td>{fmtPx(t.price)}</td>
                    <td>
                      {t.rangeLow && t.rangeHigh
                        ? `${fmtPx(t.rangeLow)} – ${fmtPx(t.rangeHigh)}`
                        : '—'}
                    </td>
                    <td>{t.recommendedLeverage ? `${t.recommendedLeverage}×` : '—'}</td>
                    <td>{t.rulesPassed != null ? `${t.rulesPassed}/4` : '—'}</td>
                    <td className="blocker-cell" title={t.hintSummary || ''}>
                      {t.hintSummary
                        ? t.hintSummary.length > 52
                          ? t.hintSummary.slice(0, 52) + '…'
                          : t.hintSummary
                        : 'Scanning live tape…'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* ZONE 3: PAST 5-MINUTE HINTS & RESULTS */}
      <section className="play-section">
        <div className="play-section-head">
          <h2>Recent 5-minute hints &amp; results</h2>
          <span className="play-section-sub">
            Every hint is checked 5 minutes later so you can see real accuracy before betting.
          </span>
        </div>
        {predictions.length === 0 ? (
          <p className="idle">
            No completed 5-minute hints yet. As soon as a token meets all rules at a 5-minute mark, it gets logged and graded here.
          </p>
        ) : (
          <div className="scanner">
            <table>
              <thead>
                <tr>
                  <th>5m Window (UTC)</th>
                  <th>Token</th>
                  <th>Hint</th>
                  <th>Lev</th>
                  <th>Entry</th>
                  <th>5m Close</th>
                  <th>Move</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {predictions.map((p) => (
                  <tr key={p.id}>
                    <td>
                      {fmtClock(p.windowStartTs)} → {fmtClock(p.windowEndTs)}
                    </td>
                    <td>
                      <strong>{p.symbol}</strong>
                    </td>
                    <td className={p.direction === 'UP' ? 'text-bull' : 'text-bear'}>
                      {p.direction === 'UP' ? 'LONG' : 'SHORT'} ({p.confidencePct}%)
                    </td>
                    <td>{p.recommendedLeverage}×</td>
                    <td>{fmtPx(p.entryPrice)}</td>
                    <td>{p.finalPrice ? fmtPx(p.finalPrice) : '—'}</td>
                    <td
                      className={
                        (p.signedMovePct || 0) > 0
                          ? 'text-bull'
                          : (p.signedMovePct || 0) < 0
                          ? 'text-bear'
                          : ''
                      }
                    >
                      {p.signedMovePct != null
                        ? `${p.signedMovePct >= 0 ? '+' : ''}${p.signedMovePct}%`
                        : 'Live'}
                    </td>
                    <td
                      className={
                        p.outcome === 'WIN'
                          ? 'text-bull'
                          : p.outcome === 'LOSS' || p.outcome === 'BUSTED'
                          ? 'text-bear'
                          : 'text-amber'
                      }
                    >
                      {p.status === 'OPEN' ? 'LIVE' : p.outcome === 'WIN' ? 'HIT' : p.outcome}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
