import { Scanner } from './Terminal';
import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Check,
  ShieldAlert,
  Flame,
  Activity,
} from 'lucide-react';
import { fmtPrice } from '../utils/format';
import {

  formatTimeRemaining,
  getExchangeLabel,
  getExchangeUrl,
} from '../utils/exchanges';
import PriceChart from './PriceChart';

function timeAgo(ts) {
  if (!ts) return '';
  const mins = Math.max(1, Math.round((Date.now() - ts) / 60000));
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

class ChartErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="empty-state mono" style={{ padding: 14, fontSize: 12 }}>
          Chart temporarily unavailable — signals and levels remain active below.
        </div>
      );
    }
    return this.props.children;
  }
}

export default function OpportunityFeed({
  setups,
  assets,
  opportunities,
  upcomingEvents,
  upcomingCatalysts,
  catalystPulse,
  benchmarks,
  optionsFlow,
  preMarketBrief,
  preMove,
  scalps,
  myTrades,
  prefs,
  nowMs,
  loading,
  stale,
  onEditPrefs,
  onOpenPro,
  rows,
  onTrackTrade,
  onCloseMyTrade,
}) {
  const [expandedId, setExpandedId] = useState(null);
  const [intelTab, setIntelTab] = useState('catalysts');
  const [catAssetFilter, setCatAssetFilter] = useState('ALL');
  const [showAllCats, setShowAllCats] = useState(false);

  const followed = new Set(prefs.assets || ['BTC', 'SOL', 'NVDA', 'TSLA', 'XAU/USD']);
  const visible = (setups || []).filter((s) => followed.has(s.asset));
  const actionable = visible.filter((s) => s.direction === 'long' || s.direction === 'short');
  const warnings = visible.filter((s) => s.direction === 'avoid');
  const closedMarketWarnings = warnings.filter((s) =>
    (s.reason || '').startsWith('US stock markets are ')
  );
  const otherWarnings = warnings.filter(
    (s) => !(s.reason || '').startsWith('US stock markets are ')
  );

  const visibleStalking = rows.filter(r=>r.status==='Forming');
  const visibleCatalysts = (upcomingCatalysts || []).filter((c) => followed.has(c.asset));
  const openMyTrades = (myTrades?.trades || []).filter((t) => t.status === 'open');
  const trackedSetupIds = new Set(openMyTrades.map((t) => t.setupId).filter(Boolean));
  const nearEvents = (upcomingEvents || []).filter(
    (ev) => ev.minsAway <= 48 * 60 && (ev.scope === 'ALL' || followed.has(ev.scope))
  );

  const pulseItems = (catalystPulse?.catalysts || []).filter(
    (item) => item.assets?.includes('MACRO') || item.assets?.some((a) => followed.has(a))
  );
  const unusualFlows = (catalystPulse?.unusualFlows || []).filter((f) => followed.has(f.asset));

  const exchangeLabel = getExchangeLabel(prefs.exchange);
  const riskUsd = (prefs.accountSize * prefs.riskPct / 100).toFixed(2);

  return (
    <div className="feed-container">
      {/* Slim 1-line Desk Context Header */}
      <div className="desk-context-strip">
        <div className="desk-context-left">
          <span className="desk-kicker">TODAY&apos;S PLAYBOOK</span>
          <span className="desk-summary-counts mono">
            {actionable.length} ready · {visibleStalking.length} forming · {pulseItems.length}{' '}
            catalysts
          </span>
        </div>
        <div className="desk-context-right mono">
          <span>
            {prefs.assets?.length || 5} markets · ${riskUsd} risk ({prefs.riskPct}%) · {exchangeLabel}
          </span>
          {onEditPrefs && (
            <button type="button" className="btn-sm" onClick={onEditPrefs}>
              Edit
            </button>
          )}
        </div>
      </div>

      {stale && (
        <div className="guardrail-strip mono">
          <span>
            Some feeds are delayed or unavailable. Check quote status by market.
          </span>
        </div>
      )}

      {/* High-Impact Upcoming Event Warning (Only when within 48h) */}
      {nearEvents.length > 0 && (
        <div className="event-guard-strip mono">
          <ShieldAlert size={15} />
          <span>
            <strong>Macro / Earnings Alert:</strong>{' '}
            {nearEvents
              .slice(0, 2)
              .map((ev) => {
                const when =
                  ev.minsAway > 60
                    ? `in ${Math.round(ev.minsAway / 60)}h`
                    : ev.minsAway > 0
                    ? `in ${ev.minsAway}m`
                    : 'live now';
                return `${ev.title} (${when})`;
              })
              .join(' · ')}
          </span>
        </div>
      )}

      {/* Active Personal Trades ("I'm In") */}
      {openMyTrades.length > 0 && (
        <div className="my-trades-box">
          <div className="my-trades-head">
            <span className="my-trades-title">Your Open Trades ({openMyTrades.length})</span>
            <span className="mono text-muted" style={{ fontSize: 11 }}>
              Watching Target, Stop &amp; Flow Flips
            </span>
          </div>
          <div className="my-trades-list">
            {openMyTrades.map((t) => {
              const isPos = (t.pnlPct || 0) >= 0;
              return (
                <div key={t.id} className="my-trade-row mono">
                  <div className="my-trade-left">
                    <strong>{t.asset}</strong>
                    <span className={`opp-dir-pill small ${t.direction === 'long' ? 'long' : 'short'}`}>
                      {t.direction}
                    </span>
                    <span className={isPos ? 'text-bull' : 'text-bear'}>
                      {isPos ? '+' : ''}
                      {(t.pnlPct || 0).toFixed(2)}%
                    </span>
                    <span className="text-muted">
                      Entry {fmtPrice(t.entry)} → Now {fmtPrice(t.livePrice || t.entry)}
                    </span>
                    {t.thesisFlipWarned && (
                      <span className="opp-dir-pill small short">Flow Flipped</span>
                    )}
                  </div>
                  {onCloseMyTrade && (
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => onCloseMyTrade(t.id)}
                    >
                      Close
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ZONE 1: ACTIONABLE TRADE SETUPS (Ready Now) */}
      <section className="play-section">
        <div className="play-section-head">
          <h2>Confirmed setups</h2>
          <span className="play-section-sub">
            Published signals within the configured risk budget.
          </span>
        </div>

        {loading ? (
          <div className="feed-empty-hero">
            <h2>Scanning live charts &amp; catalysts...</h2>
            <p>Checking 4H/1H structure, deal news, options walls, and positioning.</p>
          </div>
        ) : actionable.length === 0 ? (
          <p className="idle">No setups meet the entry and risk criteria.</p>
        ) : (
          <div className="feed-list">
            {actionable.map((s, idx) => {
              const isLong = s.direction === 'long';
              const isExpanded = expandedId === s.id;
              const sizing = rows.find(r=>r.symbol===s.asset)?.plan;
              const estNetTargetUsd = sizing?.netWinUsd;
              const assetObj = assets?.[s.asset];
              const oppObj = opportunities?.[s.asset];
              const setupTag = s.pattern || (s.signalsUsed?.[0]?.sources?.[0] || 'Confirmed Setup');

              return (
                <article
                  key={s.id}
                  className={`play-card ${isLong ? 'play-long' : 'play-short'} ${
                    idx === 0 ? 'play-featured' : ''
                  }`}
                >
                  <div className="play-card-top">
                    <div className="play-title-group">
                      <span className={`play-action-tag ${isLong ? 'long' : 'short'}`}>
                        {isLong ? 'BUY / LONG' : 'SELL / SHORT'}
                      </span>
                      <span className="play-asset">{s.asset}</span>
                      {s.htfBias && <span className="play-htf mono">{s.htfBias}</span>}
                    </div>
                    <span className="play-driver-badge">{setupTag}</span>
                  </div>

                  {/* Step A: Why this move is happening */}
                  <div className="play-story">
                    <div className="play-story-label">WHY THIS MOVE</div>
                    <p className="play-reason">{s.reason}</p>
                    {s.catalystHeadline && (
                      <a
                        href={s.catalystHeadline.link}
                        target="_blank"
                        rel="noreferrer"
                        className="play-catalyst-link"
                      >
                        <Flame size={13} />
                        <span className="play-cat-tag">{s.catalystHeadline.tag}</span>
                        <span>{s.catalystHeadline.title}</span>
                      </a>
                    )}
                  </div>

                  {/* Step B: Exact Trade Plan */}
                  <div className="play-levels mono">
                    <div className="play-level-box">
                      <span className="play-level-lbl">Entry Zone</span>
                      <span className="play-level-val">{fmtPrice(s.entry)}</span>
                    </div>
                    <div className="play-level-box">
                      <span className="play-level-lbl">Stop Loss</span>
                      <span className="play-level-val text-bear">{fmtPrice(s.stop)}</span>
                    </div>
                    <div className="play-level-box">
                      <span className="play-level-lbl">Take Profit</span>
                      <span className="play-level-val text-bull">{fmtPrice(s.target)}</span>
                    </div>
                    <div className="play-level-box">
                      <span className="play-level-lbl">Run Window</span>
                      <span className="play-level-val">
                        {formatTimeRemaining(s.expiresAt, nowMs)}
                      </span>
                    </div>
                  </div>

                  {/* Step C: Dollar Risk & Reward Summary */}
                  {sizing && (
                    <div className="play-sizing-bar mono">
                      <span>
                        Size: <strong>${sizing.positionUsd.toLocaleString()}</strong> · Risk{' '}
                    <strong className="text-bear">-${sizing.netLossUsd}</strong> → Net target{' '}
                        <strong className="text-bull">+${estNetTargetUsd}</strong>
                      </span>
                      {s.feeCheck && (
                        <span className="text-muted">
                          Moon model · {sizing.leverage}× · Gross 1:{sizing.grossRR} · Net 1:{sizing.netRR}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Step D: Clear Action Buttons */}
                  <div className="opp-actions">
                    <a
                      href={getExchangeUrl(prefs.exchange, s.asset)}
                      target="_blank"
                      rel="noreferrer"
                      className={`opp-btn-primary ${isLong ? 'long' : 'short'}`}
                    >
                      Trade on {exchangeLabel}
                      <ExternalLink size={14} />
                    </a>
                    {onTrackTrade && (
                      <button
                        type="button"
                        className="opp-btn-secondary"
                        disabled={trackedSetupIds.has(s.id)}
                        onClick={() => onTrackTrade(s, sizing)}
                      >
                        {trackedSetupIds.has(s.id) ? (
                          <>
                            <Check size={14} /> Tracking
                          </>
                        ) : (
                          'Track My Trade'
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      className="opp-btn-secondary"
                      onClick={() => setExpandedId(isExpanded ? null : s.id)}
                    >
                      Chart &amp; Proof
                      {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="opp-why-drawer">
                      {s.confirmationRule && (
                        <div className="opp-liq-note mono">
                          <strong>Confirmation:</strong> {s.confirmationRule}
                        </div>
                      )}
                      {assetObj && (
                        <div className="opp-mini-chart">
                          <ChartErrorBoundary>
                            <PriceChart
                              asset={assetObj}
                              opportunity={oppObj}
                              customSetup={{
                                autoProfitPrice: s.target,
                                autoLossPrice: s.stop,
                              }}
                            />
                          </ChartErrorBoundary>
                        </div>
                      )}
                      <div className="opp-why-title" style={{ marginTop: 10 }}>
                        Signals agreeing on this play
                      </div>
                      <div className="opp-signals-list">
                        {(s.signalsUsed || []).map((sig, i) => (
                          <div className="opp-signal-row" key={`${sig.signalId}-${i}`}>
                            <div className="opp-signal-head">
                              <span
                                className={`opp-dir-pill small ${
                                  sig.direction === 'long' ? 'long' : 'short'
                                }`}
                              >
                                {sig.direction}
                              </span>
                              <span className="opp-signal-src">
                                {(sig.sources || [])[0] || sig.signalId}
                              </span>
                            </div>
                            <p className="opp-signal-reason">{sig.reason}</p>
                          </div>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="btn-sm"
                        style={{ marginTop: 8 }}
                        onClick={() => onOpenPro(s.asset)}
                      >
                        Open full Pro Terminal for {s.asset}
                      </button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* ZONE 1B: PRE-MOVE & OVERNIGHT PERP LEAN (Flow-First, Before the Breakout) */}
      {(() => {
        const pmSetups = (preMove?.setups || []).filter((s) => followed.has(s.asset));
        const overnightEq = (preMove?.overnightEquities || []).filter((e) => followed.has(e.symbol));
        const showOvernight = preMove?.isEquityAfterHours && overnightEq.length > 0;
        if (!pmSetups.length && !showOvernight) return null;
        return (
          <section className="play-section">
            <div className="play-section-head">
              <h2>
                {showOvernight ? 'Overnight perp lean & pre-move radar' : 'Pre-move & stealth accumulation'}
              </h2>
              <span className="play-section-sub">
                Tracks sharp positioning, venue OI expansion, and coiled range before a breakout candle closes.
              </span>
            </div>

            {pmSetups.length > 0 && (
              <div className="feed-list" style={{ marginBottom: showOvernight ? 12 : 0 }}>
                {pmSetups.map((pm) => {
                  const isLong = pm.direction === 'long';
                  return (
                    <article
                      key={pm.id}
                      className={`play-card ${isLong ? 'play-long' : 'play-short'}`}
                    >
                      <div className="play-card-top">
                        <div className="play-title-group">
                          <span className={`play-action-tag ${isLong ? 'long' : 'short'}`}>
                            {isLong ? 'PRE-MOVE LONG' : 'PRE-MOVE SHORT'}
                          </span>
                          <span className="play-asset">{pm.asset}</span>
                          <span className="play-htf mono">Score {pm.score}/100 · {pm.rewardRisk}R</span>
                        </div>
                        <span className="play-driver-badge">
                          {pm.stealthPreNews
                            ? 'Stealth · 0 breaking news'
                            : pm.mode === 'OVERNIGHT_PERP'
                            ? '24/7 Overnight Perp'
                            : 'Coiled Accumulation'}
                        </span>
                      </div>
                      <p className="play-reason" style={{ margin: '6px 0 8px' }}>
                        {pm.reason}
                        {pm.optionsNote ? ` ${pm.optionsNote}.` : ''}
                      </p>
                      <div className="play-levels mono">
                        <div className="play-level-box">
                          <span className="play-level-lbl">Reference Entry</span>
                          <span className="play-level-val">{fmtPrice(pm.entry)}</span>
                        </div>
                        <div className="play-level-box">
                          <span className="play-level-lbl">Invalidation Stop</span>
                          <span className="play-level-val text-bear">{fmtPrice(pm.stop)}</span>
                        </div>
                        <div className="play-level-box">
                          <span className="play-level-lbl">Target Zone</span>
                          <span className="play-level-val text-bull">{fmtPrice(pm.target)}</span>
                        </div>
                        <div className="play-level-box">
                          <span className="play-level-lbl">Window</span>
                          <span className="play-level-val">
                            {formatTimeRemaining(pm.expiresAt, nowMs)}
                          </span>
                        </div>
                      </div>
                      <div className="opp-actions" style={{ marginTop: 8 }}>
                        <a
                          href={getExchangeUrl(prefs.exchange, pm.asset)}
                          target="_blank"
                          rel="noreferrer"
                          className={`opp-btn-primary ${isLong ? 'long' : 'short'}`}
                        >
                          Open on {exchangeLabel}
                          <ExternalLink size={14} />
                        </a>
                        <button
                          type="button"
                          className="opp-btn-secondary"
                          onClick={() => onOpenPro(pm.asset)}
                        >
                          Inspect in Pro
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {showOvernight && (
              <div className="intel-card" style={{ padding: '10px 12px' }}>
                <div className="play-story-label" style={{ marginBottom: 6 }}>
                  24/7 EQUITY PERPS (CASH MARKET CLOSED · RANKED BY SHARP CONVICTION)
                </div>
                <div className="premarket-body mono" style={{ border: 'none', padding: 0, fontSize: 12 }}>
                  {overnightEq.map((eq) => {
                    const deltaAbs = Math.abs(eq.sharpNetDelta4hUsd || 0);
                    const deltaStr =
                      deltaAbs >= 1e6
                        ? `${eq.sharpNetDelta4hUsd >= 0 ? '+' : '-'}$${(deltaAbs / 1e6).toFixed(2)}M`
                        : `${eq.sharpNetDelta4hUsd >= 0 ? '+' : '-'}$${Math.round(deltaAbs / 1000)}k`;
                    return (
                      <div
                        key={eq.symbol}
                        className="premarket-row"
                        style={{ cursor: 'pointer' }}
                        onClick={() => onOpenPro(eq.symbol)}
                      >
                        <span>
                          <strong>{eq.symbol}</strong> {fmtPrice(eq.livePx)}{' '}
                          {eq.overnightBasisPct != null && (
                            <span className={eq.overnightBasisPct >= 0 ? 'text-bull' : 'text-bear'}>
                              ({eq.overnightBasisPct >= 0 ? '+' : ''}
                              {eq.overnightBasisPct}% vs close)
                            </span>
                          )}
                        </span>
                        <span>
                          4h Sharps{' '}
                          <strong
                            className={
                              eq.sharpNetDelta4hUsd > 0
                                ? 'text-bull'
                                : eq.sharpNetDelta4hUsd < 0
                                ? 'text-bear'
                                : 'text-muted'
                            }
                          >
                            {deltaStr}
                          </strong>{' '}
                          · OI {eq.oiDelta4hPct >= 0 ? '+' : ''}
                          {eq.oiDelta4hPct}% ·{' '}
                          <span className="text-muted">{eq.statusLabel}</span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        );
      })()}

      {/* ZONE 1C: MOON-FEE-AWARE INTRADAY SCALPS (5m Trigger, >=1.0% Target, Net R:R >= 1.6) */}
      {(() => {
        const activeScalps = (scalps?.setups || []).filter((sc) => followed.has(sc.asset));
        if (!activeScalps.length) return null;
        return (
          <section className="play-section">
            <div className="play-section-head">
              <h2>Intraday scalps (Moon fee-cleared)</h2>
              <span className="play-section-sub">
                5m setups requiring ≥1.0% target &amp; ≥1.6 Net R:R after Moon open + gain fees · 75m expiry.
              </span>
            </div>
            <div className="feed-list">
              {activeScalps.map((sc) => {
                const isLong = sc.direction === 'long';
                return (
                  <article key={sc.id} className={`play-card ${isLong ? 'play-long' : 'play-short'}`}>
                    <div className="play-card-top">
                      <div className="play-title-group">
                        <span className={`play-action-tag ${isLong ? 'long' : 'short'}`}>
                          {isLong ? 'SCALP LONG' : 'SCALP SHORT'}
                        </span>
                        <span className="play-asset">{sc.asset}</span>
                        <span className="play-htf mono">
                          Net {sc.netRR}R · Max {sc.suggestedMaxLeverage}×
                        </span>
                      </div>
                      <span className="play-driver-badge">{sc.pattern}</span>
                    </div>
                    <p className="play-reason" style={{ margin: '6px 0 8px' }}>
                      {sc.reason}
                    </p>
                    <div className="play-levels mono">
                      <div className="play-level-box">
                        <span className="play-level-lbl">Entry</span>
                        <span className="play-level-val">{fmtPrice(sc.entry)}</span>
                      </div>
                      <div className="play-level-box">
                        <span className="play-level-lbl">Tight Stop ({sc.stopPct}%)</span>
                        <span className="play-level-val text-bear">{fmtPrice(sc.stop)}</span>
                      </div>
                      <div className="play-level-box">
                        <span className="play-level-lbl">Target (+{sc.targetPct}%)</span>
                        <span className="play-level-val text-bull">{fmtPrice(sc.target)}</span>
                      </div>
                      <div className="play-level-box">
                        <span className="play-level-lbl">Expiry</span>
                        <span className="play-level-val">
                          {formatTimeRemaining(sc.expiresAt, nowMs)}
                        </span>
                      </div>
                    </div>
                    <div className="opp-actions" style={{ marginTop: 8 }}>
                      <a
                        href={getExchangeUrl(prefs.exchange, sc.asset)}
                        target="_blank"
                        rel="noreferrer"
                        className={`opp-btn-primary ${isLong ? 'long' : 'short'}`}
                      >
                        Scalp on {exchangeLabel}
                        <ExternalLink size={14} />
                      </a>
                      <button
                        type="button"
                        className="opp-btn-secondary"
                        onClick={() => onOpenPro(sc.asset)}
                      >
                        Inspect 5m Chart
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        );
      })()}

      <section className="play-section"><div className="play-section-head">
        <h2>Market scanner</h2><span className="play-section-sub">Moon fee model · checks are independent diagnostics · select for details</span>
      </div><Scanner rows={rows} select={onOpenPro}/></section>

      {/* ZONE 3: ONE CLEAN TABBED MARKET INTEL CARD (Zero Stacked Clutter) */}
      <section className="play-section">
        <div className="intel-card">
          <div className="intel-tabs">
            <button
              type="button"
              className={`intel-tab ${intelTab === 'catalysts' ? 'active' : ''}`}
              onClick={() => setIntelTab('catalysts')}
            >
              <Flame size={13} /> Catalysts &amp; Deals ({pulseItems.length})
            </button>
            <button
              type="button"
              className={`intel-tab ${intelTab === 'macro' ? 'active' : ''}`}
              onClick={() => setIntelTab('macro')}
            >
              <Activity size={13} /> Macro &amp; Smart Flow
            </button>
            <button
              type="button"
              className={`intel-tab ${intelTab === 'avoid' ? 'active' : ''}`}
              onClick={() => setIntelTab('avoid')}
            >
              <ShieldAlert size={13} /> Restricted ({warnings.length})
            </button>
          </div>

          <div className="intel-body">
            {intelTab === 'catalysts' && (
              <div className="intel-list">
                {unusualFlows.length > 0 && (
                  <div className="unusual-flow-box">
                    <div className="play-story-label">UNUSUAL 4H ACCUMULATION (PRE-NEWS FLOW)</div>
                    {unusualFlows.slice(0, 4).map((f) => (
                      <div key={`uf-${f.asset}`} className="unusual-flow-row mono">
                        <span
                          className={`opp-dir-pill small ${f.direction === 'long' ? 'long' : 'short'}`}
                        >
                          {f.asset} {f.side}
                        </span>
                        <span>{f.summary}</span>
                      </div>
                    ))}
                  </div>
                )}

                {visibleCatalysts.length > 0 && (
                  <div className="unusual-flow-box">
                    <div className="play-story-label">BREWING MARKET DIVERGENCES</div>
                    {visibleCatalysts.slice(0, 4).map((c, idx) => (
                      <div key={`cat-${c.asset}-${idx}`} className="unusual-flow-row">
                        <span
                          className={`opp-dir-pill small ${c.direction === 'long' ? 'long' : 'short'}`}
                        >
                          {c.asset} · {c.catalyst}
                        </span>
                        <span style={{ fontSize: 12 }}>{c.reason}</span>
                      </div>
                    ))}
                  </div>
                )}

                {pulseItems.length === 0 ? (
                  <p className="text-muted" style={{ fontSize: 13 }}>
                    Loading live deal flow, macro announcements, and forum chatter...
                  </p>
                ) : (() => {
                  const filteredPulse = pulseItems.filter(
                    (it) => catAssetFilter === 'ALL' || (it.assets || []).includes(catAssetFilter)
                  );
                  const shown = showAllCats ? filteredPulse : filteredPulse.slice(0, 5);
                  return (
                    <>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <select
                          aria-label="Filter catalysts by market"
                          className="btn-sm mono"
                          value={catAssetFilter}
                          onChange={(e) => setCatAssetFilter(e.target.value)}
                        >
                          <option value="ALL">All markets ({pulseItems.length})</option>
                          <option value="MACRO">Macro only</option>
                          {[...followed].map((sym) => (
                            <option key={sym} value={sym}>
                              {sym}
                            </option>
                          ))}
                        </select>
                        {filteredPulse.length > 5 && (
                          <button
                            type="button"
                            className="btn-sm"
                            onClick={() => setShowAllCats((v) => !v)}
                          >
                            {showAllCats ? 'Show fewer' : `Show more (${filteredPulse.length})`}
                          </button>
                        )}
                      </div>
                      {shown.map((item) => (
                        <a
                          key={item.id}
                          href={item.link}
                          target="_blank"
                          rel="noreferrer"
                          className="intel-news-row"
                        >
                          <div className="intel-news-meta mono">
                            <span className="intel-asset-pill">
                              {item.assets.slice(0, 2).join(', ')}
                            </span>
                            <span
                              className={`intel-tone-pill ${
                                item.tone === 'bullish'
                                  ? 'bull'
                                  : item.tone === 'bearish'
                                  ? 'bear'
                                  : ''
                              }`}
                            >
                              {item.tag}
                            </span>
                            <span className="text-muted">
                              {item.publisher} · {timeAgo(item.ts)}
                            </span>
                          </div>
                          <div className="intel-news-title">{item.title}</div>
                        </a>
                      ))}
                    </>
                  );
                })()}
              </div>
            )}

            {intelTab === 'macro' && (
              <div className="intel-list mono" style={{ fontSize: 12 }}>
                {benchmarks && (
                  <div className="macro-pill-grid">
                    {benchmarks.VIX?.price && (
                      <div className="macro-pill">
                        <span className="text-muted">VIX</span>
                        <strong>{benchmarks.VIX.price.toFixed(1)}</strong>
                      </div>
                    )}
                    {benchmarks.US10Y?.price && (
                      <div className="macro-pill">
                        <span className="text-muted">US 10Y</span>
                        <strong>{benchmarks.US10Y.price.toFixed(2)}%</strong>
                      </div>
                    )}
                    {benchmarks.DXY?.price && (
                      <div className="macro-pill">
                        <span className="text-muted">DXY</span>
                        <strong>{benchmarks.DXY.price.toFixed(2)}</strong>
                      </div>
                    )}
                    {benchmarks.SMH?.price && (
                      <div className="macro-pill">
                        <span className="text-muted">SMH (Semis)</span>
                        <strong>${benchmarks.SMH.price.toFixed(2)}</strong>
                      </div>
                    )}
                    {benchmarks.ETH_BTC?.price && (
                      <div className="macro-pill">
                        <span className="text-muted">ETH/BTC</span>
                        <strong>{benchmarks.ETH_BTC.price}</strong>
                      </div>
                    )}
                  </div>
                )}

                {optionsFlow && Object.keys(optionsFlow).length > 0 && (
                  <div style={{ marginTop: 8 }}>
                    <div className="play-story-label">OPTIONS GAMMA WALLS (NEAREST EXPIRY)</div>
                    <div className="premarket-body" style={{ border: 'none', padding: '4px 0' }}>
                      {Object.values(optionsFlow)
                        .filter((o) => followed.has(o.symbol))
                        .map((o) => (
                          <div key={o.symbol} className="premarket-row">
                            <strong>{o.symbol}</strong>
                            <span>
                              Call Wall <strong>${o.callWall || '—'}</strong> · Put Floor{' '}
                              <strong>${o.putFloor || '—'}</strong> · P/C{' '}
                              <strong>{o.putCallVolRatio ?? '—'}</strong>
                            </span>
                          </div>
                        ))}
                    </div>
                  </div>
                )}

                {preMarketBrief?.items?.length > 0 && (
                  <div style={{ marginTop: 8 }}>
                    <div className="play-story-label">
                      OVERNIGHT POSITIONING ({preMarketBrief.nyTime})
                    </div>
                    <div className="premarket-body" style={{ border: 'none', padding: '4px 0' }}>
                      {preMarketBrief.items
                        .filter((item) => followed.has(item.symbol))
                        .map((item) => (
                          <div key={item.symbol} className="premarket-row">
                            <span>
                              <strong>{item.symbol}</strong> {fmtPrice(item.price)} (
                              {item.gapPct >= 0 ? '+' : ''}
                              {item.gapPct}%)
                            </span>
                            <span
                              className={
                                item.sharpSide === 'LONG'
                                  ? 'text-bull'
                                  : item.sharpSide === 'SHORT'
                                  ? 'text-bear'
                                  : 'text-muted'
                              }
                            >
                              {item.sharpSide === 'NEUTRAL'
                                ? 'NEUTRAL (thin sample)'
                                : `${item.sharpSide} ${item.sharpLeanPct}%`}
                            </span>
                          </div>
                        ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {intelTab === 'avoid' && (
              <div className="intel-list">
                {warnings.length === 0 ? (
                  <p className="text-muted" style={{ fontSize: 13 }}>
                    No markets are currently blocked by closed hours or event risk.
                  </p>
                ) : (
                  <>
                    {closedMarketWarnings.length > 0 && (
                      <div className="avoid-compact-row">
                        <div className="avoid-compact-head">
                          <strong>
                            {closedMarketWarnings.map((w) => w.asset).join(' · ')}
                          </strong>
                          <span className="mono text-muted" style={{ fontSize: 11 }}>
                            Opens in{' '}
                            {formatTimeRemaining(closedMarketWarnings[0].expiresAt, nowMs).replace(
                              /\s+left$/,
                              ''
                            )}
                          </span>
                        </div>
                        <p className="text-muted" style={{ fontSize: 13, margin: 0 }}>
                          {closedMarketWarnings[0].reason}
                        </p>
                      </div>
                    )}
                    {otherWarnings.map((w) => (
                      <div key={w.id} className="avoid-compact-row">
                        <div className="avoid-compact-head">
                          <strong>{w.asset}</strong>
                          <span className="opp-dir-pill small short">Avoid</span>
                        </div>
                        <p className="text-muted" style={{ fontSize: 13, margin: 0 }}>
                          {w.reason}
                        </p>
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
