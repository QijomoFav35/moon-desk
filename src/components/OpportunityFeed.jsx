import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Check,
  ShieldAlert,
  Flame,
  Clock,
  Activity,
} from 'lucide-react';
import { fmtPrice } from '../utils/format';
import {
  calcPositionSizing,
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
  stalkingSetups,
  benchmarks,
  optionsFlow,
  preMarketBrief,
  myTrades,
  prefs,
  nowMs,
  loading,
  stale,
  onEditPrefs,
  onOpenPro,
  onTrackTrade,
  onCloseMyTrade,
}) {
  const [expandedId, setExpandedId] = useState(null);
  const [intelTab, setIntelTab] = useState('catalysts');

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

  const actionableAssets = new Set(actionable.map((a) => a.asset));
  const visibleStalking = (stalkingSetups || []).filter(
    (st) => followed.has(st.asset) && !actionableAssets.has(st.asset)
  );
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
  const riskUsd = Math.round(
    (Number(prefs.accountSize || 1000) * Number(prefs.riskPct || 1)) / 100
  );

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
            Live data temporarily delayed — showing cached values while reconnecting.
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
          <h2>1. Ready to Trade Now</h2>
          <span className="play-section-sub">
            Only confirmed setups with a real stop loss, target, and after-fee edge.
          </span>
        </div>

        {loading ? (
          <div className="feed-empty-hero">
            <h2>Scanning live charts &amp; catalysts...</h2>
            <p>Checking 4H/1H structure, deal news, options walls, and positioning.</p>
          </div>
        ) : actionable.length === 0 ? (
          <div className="feed-empty-hero">
            <h2>No confirmed play right now — stay patient</h2>
            <p>
              Nothing passes both chart confirmation and fee-adjusted risk checks right now.
              Check <strong>Forming Next</strong> below for setups waiting on a trigger candle.
            </p>
          </div>
        ) : (
          <div className="feed-list">
            {actionable.map((s, idx) => {
              const isLong = s.direction === 'long';
              const isExpanded = expandedId === s.id;
              const sizing = calcPositionSizing({
                entry: s.entry,
                stop: s.stop,
                accountSize: prefs.accountSize,
                riskPct: prefs.riskPct,
              });
              const estNetTargetUsd = s.feeCheck?.netRR
                ? Math.round(riskUsd * s.feeCheck.netRR)
                : sizing && s.entry > 0
                ? Math.round(sizing.positionUsd * Math.abs((s.target - s.entry) / s.entry))
                : 0;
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
                        <strong className="text-bear">-${riskUsd}</strong> → Net Target{' '}
                        <strong className="text-bull">+${estNetTargetUsd}</strong>
                      </span>
                      {s.feeCheck && (
                        <span className="text-muted">
                          Max {s.feeCheck.safeMaxLeverage}x · Net 1:{s.feeCheck.netRR} after fees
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

      {/* ZONE 2: FORMING NEXT (Waiting for Confirmation — Do Not Enter Yet) */}
      {visibleStalking.length > 0 && (
        <section className="play-section">
          <div className="play-section-head">
            <h2>
              <Clock size={16} style={{ verticalAlign: -2, marginRight: 6 }} />
              2. Forming Next — Wait for Confirmation
            </h2>
            <span className="play-section-sub">
              Real chart patterns spotted. Do NOT enter until the trigger candle closes.
            </span>
          </div>
          <div className="stalk-grid">
            {visibleStalking.map((st) => (
              <article key={`stalk-${st.asset}-${st.pattern}`} className="stalk-card">
                <div className="stalk-top">
                  <div className="play-title-group">
                    <span className="play-asset" style={{ fontSize: 16 }}>
                      {st.asset}
                    </span>
                    <span
                      className={`opp-dir-pill small ${st.direction === 'long' ? 'long' : 'short'}`}
                    >
                      Watch {st.direction === 'long' ? 'Long' : 'Short'}
                    </span>
                  </div>
                  <span className="mono text-muted" style={{ fontSize: 11 }}>
                    4H {st.htfBias4h} · 1H {st.htfBias1h}
                  </span>
                </div>
                <div className="stalk-pattern">{st.pattern}</div>
                <p className="stalk-desc">{st.confirmationRule}</p>
                <div className="stalk-levels mono">
                  <span>Stop {fmtPrice(st.stop)}</span>
                  <span>Target {fmtPrice(st.target)}</span>
                  <span>R:R 1:{st.rr}</span>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {/* ZONE 3: ONE CLEAN TABBED MARKET INTEL CARD (Zero Stacked Clutter) */}
      <section className="play-section">
        <div className="intel-card">
          <div className="intel-tabs">
            <button
              type="button"
              className={`intel-tab ${intelTab === 'catalysts' ? 'active' : ''}`}
              onClick={() => setIntelTab('catalysts')}
            >
              <Flame size={13} /> Catalysts &amp; Deals ({Math.min(10, pulseItems.length)})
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
              <ShieldAlert size={13} /> Closed / Avoid ({warnings.length})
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
                ) : (
                  pulseItems.slice(0, 10).map((item) => (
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
                  ))
                )}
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
