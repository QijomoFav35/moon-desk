import React from 'react';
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
  const tokens = fastMoney?.tokens || [];
  const predictions = fastMoney?.predictions || [];
  const stats = fastMoney?.stats || {};
  const actionable = tokens.filter((t) => t.isActionable);

  return (
    <div className="feed-container" style={{ maxWidth: 1180 }}>
      <div className="desk-context-strip" style={{ marginBottom: 14 }}>
        <div className="desk-context-left" style={{ gap: 10 }}>
          <button type="button" className="btn-sm" onClick={onBack}>
            <ArrowLeft size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
            Back
          </button>
          <span className="desk-kicker" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Zap size={13} /> FAST MONEY · 5-MINUTE MICROSTRUCTURE DESK
          </span>
        </div>
        <div className="desk-context-right mono">
          <span>
            Window {fmtClock(fastMoney?.windowStartTs)} → {fmtClock(fastMoney?.windowEndTs)} UTC ·{' '}
            <strong>{fmtCountdown(fastMoney?.secondsRemaining)}</strong> left
          </span>
        </div>
      </div>

      {/* Real-time Accuracy & Mathematical Integrity Banner */}
      <div className="intel-card" style={{ padding: '12px 14px', marginBottom: 16 }}>
        <div
          className="mono"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            gap: 12,
            fontSize: 12.5,
          }}
        >
          <span>
            <strong>5m Prediction Ledger:</strong> {stats.resolved || 0} resolved ·{' '}
            <span className="text-bull">{stats.wins || 0} wins</span> ·{' '}
            <span className="text-bear">{stats.losses || 0} losses</span> ·{' '}
            <span className="text-amber">{stats.busted || 0} busted</span> ·{' '}
            <strong>
              Win Rate: {stats.winRatePct != null ? `${stats.winRatePct}%` : 'Collecting live 5m windows…'}
            </strong>
          </span>
          <span className="text-muted">
            Model: 2s/5s/15s/1m OFI · L2 OBI · Stoikov Microprice · Hawkes Burst · VR(5) · BTC 5s Lead
          </span>
        </div>
        <p className="text-muted" style={{ margin: '6px 0 0', fontSize: 12 }}>
          Streams real sub-second trade tape &amp; L2 order books on the 8 highest-volatility live tokens
          (HYPE, DOGE, PEPE, SUI, TRUMP, FARTCOIN, PUMP, WIF). Synthetic RNG assets like TITAN have no real
          order book and are excluded. Leverage is dynamically bounded by live 1-minute ATR noise so 2-second
          wicks don&apos;t liquidate winning calls.
        </p>
      </div>

      {/* ZONE 1: ACTIONABLE 5-MINUTE CALLS */}
      <section className="play-section">
        <div className="play-section-head">
          <h2>Active 5-minute predictions ({actionable.length})</h2>
          <span className="play-section-sub">
            Fires only when calibrated probability ≥ 64%, spread ≤ 12 bps, and live tape flow is active.
          </span>
        </div>

        {actionable.length === 0 ? (
          <p className="idle">
            No token currently clears the ≥64% microstructure probability threshold. Watching 2s/5s/1m tape and L2 books live…
          </p>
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
                        5M {t.direction} ({t.confidencePct}%)
                      </span>
                      <span className="play-asset">{t.symbol}</span>
                      <span className="play-htf mono">
                        z={t.zScore >= 0 ? '+' : ''}
                        {t.zScore} · {t.volatility?.regime} (VR5 {t.volatility?.varianceRatio5})
                      </span>
                    </div>
                    <span className="play-driver-badge mono">
                      {t.safeFor250x
                        ? `250× Ready · Rec ${t.recommendedLeverage}×`
                        : `Rec ${t.recommendedLeverage}× (250× noise risk)`}
                    </span>
                  </div>

                  <div className="play-levels mono" style={{ marginTop: 8 }}>
                    <div className="play-level-box">
                      <span className="play-level-lbl">Live Price</span>
                      <span className="play-level-val">{fmtPx(t.price)}</span>
                    </div>
                    <div className="play-level-box">
                      <span className="play-level-lbl">5m Target (+{t.targetMovePct}%)</span>
                      <span className="play-level-val text-bull">{fmtPx(t.targetPrice)}</span>
                    </div>
                    <div className="play-level-box">
                      <span className="play-level-lbl">
                        Bust ({t.recommendedLeverage}× · -{t.bustDistancePct}%)
                      </span>
                      <span className="play-level-val text-bear">{fmtPx(t.bustPrice)}</span>
                    </div>
                    <div className="play-level-box">
                      <span className="play-level-lbl">Window Ends</span>
                      <span className="play-level-val">
                        {fmtClock(t.windowEndTs)} ({fmtCountdown(t.secondsRemaining)})
                      </span>
                    </div>
                  </div>

                  <div
                    className="play-sizing-bar mono"
                    style={{ marginTop: 8, fontSize: 11.5, flexWrap: 'wrap', gap: 10 }}
                  >
                    <span>
                      OFI 2s/5s/1m:{' '}
                      <strong>
                        {t.flow?.s2?.ofi ?? 0} / {t.flow?.s5?.ofi ?? 0} / {t.flow?.m1?.ofi ?? 0}
                      </strong>
                    </span>
                    <span>
                      L2 OBI(5): <strong>{t.book?.obi5 ?? 0}</strong> · Micro Edge:{' '}
                      <strong>{t.book?.microEdgeBps ?? 0} bps</strong>
                    </span>
                    <span>
                      Hawkes Burst: <strong>{t.flow?.burstRatio ?? 1}×</strong> · BTC Lead:{' '}
                      <strong>{t.btcLead ?? 0}</strong>
                    </span>
                    <span className="text-muted">Est. Moon Gain Fee: {t.estGainFeePct}%</span>
                  </div>

                  <div className="opp-actions" style={{ marginTop: 8 }}>
                    <a
                      href={`https://moon.com/crypto/${t.symbol.toLowerCase()}`}
                      target="_blank"
                      rel="noreferrer"
                      className={`opp-btn-primary ${isUp ? 'long' : 'short'}`}
                    >
                      Open {t.symbol} on Moon.com
                      <ExternalLink size={14} />
                    </a>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* ZONE 2: LIVE 8-TOKEN SUB-SECOND MICROSTRUCTURE MATRIX */}
      <section className="play-section">
        <div className="play-section-head">
          <h2>Live sub-second tape &amp; L2 order book matrix</h2>
          <span className="play-section-sub">
            Updates continuously from Hyperliquid public WebSocket trades &amp; 20-level L2 books.
          </span>
        </div>
        <div className="scanner">
          <table>
            <thead>
              <tr>
                <th>Token</th>
                <th>5m Call</th>
                <th>Prob</th>
                <th>Last</th>
                <th>Rec Lev</th>
                <th>2s OFI</th>
                <th>5s OFI</th>
                <th>1m OFI</th>
                <th>L2 OBI(5)</th>
                <th>Burst</th>
                <th>1m ATR</th>
                <th>250× Bust%</th>
                <th>Regime</th>
              </tr>
            </thead>
            <tbody>
              {tokens.map((t) => (
                <tr key={t.symbol}>
                  <td>
                    <strong>{t.symbol}</strong>
                  </td>
                  <td
                    className={
                      t.direction === 'UP'
                        ? 'text-bull'
                        : t.direction === 'DOWN'
                        ? 'text-bear'
                        : 'text-muted'
                    }
                  >
                    {t.direction}
                  </td>
                  <td>{t.confidencePct ?? 50}%</td>
                  <td>{fmtPx(t.price)}</td>
                  <td>{t.recommendedLeverage ? `${t.recommendedLeverage}×` : '—'}</td>
                  <td className={(t.flow?.s2?.ofi || 0) >= 0 ? 'text-bull' : 'text-bear'}>
                    {t.flow?.s2?.ofi ?? '—'}
                  </td>
                  <td className={(t.flow?.s5?.ofi || 0) >= 0 ? 'text-bull' : 'text-bear'}>
                    {t.flow?.s5?.ofi ?? '—'}
                  </td>
                  <td className={(t.flow?.m1?.ofi || 0) >= 0 ? 'text-bull' : 'text-bear'}>
                    {t.flow?.m1?.ofi ?? '—'}
                  </td>
                  <td className={(t.book?.obi5 || 0) >= 0 ? 'text-bull' : 'text-bear'}>
                    {t.book?.obi5 ?? '—'}
                  </td>
                  <td>{t.flow?.burstRatio != null ? `${t.flow.burstRatio}×` : '—'}</td>
                  <td>{t.volatility?.atr1mPct != null ? `${t.volatility.atr1mPct}%` : '—'}</td>
                  <td className={(t.profile?.wickBust250Pct || 0) >= 25 ? 'text-bear' : 'text-amber'}>
                    {t.profile?.wickBust250Pct != null ? `${t.profile.wickBust250Pct}%` : '—'}
                  </td>
                  <td>{t.volatility?.regime || t.profile?.empiricalRegime || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* ZONE 3: TIMESTAMPED 5-MINUTE PREDICTION LEDGER */}
      <section className="play-section">
        <div className="play-section-head">
          <h2>Timestamped 5-minute prediction ledger</h2>
          <span className="play-section-sub">
            Every locked 5-minute call is automatically graded at window close (including intrabar bust checks).
          </span>
        </div>
        {predictions.length === 0 ? (
          <p className="idle">
            No locked 5-minute predictions yet. The engine locks qualifying ≥64% setups at each 5-minute clock boundary.
          </p>
        ) : (
          <div className="scanner">
            <table>
              <thead>
                <tr>
                  <th>Window (UTC)</th>
                  <th>Token</th>
                  <th>Call</th>
                  <th>Prob</th>
                  <th>Lev</th>
                  <th>Entry</th>
                  <th>Final</th>
                  <th>5m Move</th>
                  <th>Outcome</th>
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
                    <td className={p.direction === 'UP' ? 'text-bull' : 'text-bear'}>{p.direction}</td>
                    <td>{p.confidencePct}%</td>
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
                      {p.status === 'OPEN' ? 'OPEN' : p.outcome}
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
