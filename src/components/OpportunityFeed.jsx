import React, { useState } from 'react';
import { ChevronDown, ChevronUp, ExternalLink, Check, ShieldAlert } from 'lucide-react';
import { fmtPrice } from '../utils/format';
import {
  calcPositionSizing,
  formatTimeRemaining,
  getExchangeLabel,
  getExchangeUrl,
} from '../utils/exchanges';
import PriceChart from './PriceChart';

function ConfidenceLabel({ level }) {
  const text =
    level === 'high'
      ? 'High confidence'
      : level === 'medium'
      ? 'Medium confidence'
      : 'Low confidence';
  return <span className="opp-conf-badge">{text}</span>;
}

export default function OpportunityFeed({
  setups,
  assets,
  opportunities,
  upcomingEvents,
  upcomingCatalysts,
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
  const [showBrief, setShowBrief] = useState(false);
  const [showCatalysts, setShowCatalysts] = useState(false);

  const followed = new Set(prefs.assets || ['BTC', 'SOL', 'NVDA', 'TSLA', 'XAU/USD']);
  const visible = (setups || []).filter((s) => followed.has(s.asset));
  const visibleCatalysts = (upcomingCatalysts || []).filter((c) => followed.has(c.asset));
  const visibleStalking = (stalkingSetups || []).filter((st) => followed.has(st.asset));
  const actionable = visible.filter((s) => s.direction === 'long' || s.direction === 'short');
  const warnings = visible.filter((s) => s.direction === 'avoid');
  const closedMarketWarnings = warnings.filter((s) =>
    (s.reason || '').startsWith('US stock markets are ')
  );
  const otherWarnings = warnings.filter(
    (s) => !(s.reason || '').startsWith('US stock markets are ')
  );
  const openMyTrades = (myTrades?.trades || []).filter((t) => t.status === 'open');
  const trackedSetupIds = new Set(openMyTrades.map((t) => t.setupId).filter(Boolean));
  const nearEvents = (upcomingEvents || []).filter(
    (ev) => ev.minsAway <= 48 * 60 && (ev.scope === 'ALL' || followed.has(ev.scope))
  );

  const exchangeLabel = getExchangeLabel(prefs.exchange);

  return (
    <div className="feed-container">
      {/* Compact preference strip showing active coin filter & sizing */}
      <div className="prefs-summary-bar mono">
        <span>
          Following{' '}
          <strong>
            {(prefs.assets || []).length > 6
              ? `${prefs.assets.length} markets`
              : (prefs.assets || []).join(', ')}
          </strong>{' '}
          · {prefs.riskPct}% risk on ${Number(prefs.accountSize || 1000).toLocaleString()} ·{' '}
          {exchangeLabel}
        </span>
        {onEditPrefs && (
          <button type="button" className="btn-sm" onClick={onEditPrefs}>
            Edit
          </button>
        )}
      </div>

      {stale && (
        <div className="guardrail-strip mono">
          <span>
            Stale data — one or more upstream feeds are temporarily delayed or rate-limited.
            Showing last cached values while reconnecting.
          </span>
        </div>
      )}

      {/* Upcoming Macro / Earnings Event Guard */}
      {nearEvents.length > 0 && (
        <div className="event-guard-strip mono">
          <ShieldAlert size={14} />
          <span>
            <strong>Event Watch:</strong>{' '}
            {nearEvents
              .slice(0, 2)
              .map((ev) => {
                const when =
                  ev.minsAway > 60
                    ? `in ${Math.round(ev.minsAway / 60)}h`
                    : ev.minsAway > 0
                    ? `in ${ev.minsAway}m`
                    : 'active now';
                return `${ev.title} (${when})`;
              })
              .join(' · ')}
          </span>
        </div>
      )}

      {/* Personal Active Trades Strip ("I'm In") */}
      {openMyTrades.length > 0 && (
        <div className="my-trades-box">
          <div className="my-trades-head">
            <span className="my-trades-title">My Active Trades ({openMyTrades.length})</span>
            <span className="mono text-muted" style={{ fontSize: 11 }}>
              Telegram alerts active for target, stop &amp; thesis flips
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
                      Entry {fmtPrice(t.entry)} · Now {fmtPrice(t.livePrice || t.entry)}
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

      {/* Overnight Sharp-Money & Pre-Market Brief (Collapsible) */}
      {preMarketBrief?.topMover && (
        <div className="premarket-strip">
          <button
            type="button"
            className="premarket-toggle"
            onClick={() => setShowBrief((v) => !v)}
          >
            <span className="premarket-summary">
              <strong>Overnight Sharp Brief</strong> ({preMarketBrief.nyTime}): Top lean{' '}
              <span className="mono">
                <strong>{preMarketBrief.topMover.symbol}</strong> {preMarketBrief.topMover.sharpSide}{' '}
                ({preMarketBrief.topMover.sharpLeanPct}%)
              </span>
            </span>
            {showBrief ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
          {showBrief && (
            <div className="premarket-body mono">
              {(preMarketBrief.items || []).map((item) => (
                <div key={item.symbol} className="premarket-row">
                  <span>
                    <strong>{item.symbol}</strong> {fmtPrice(item.price)} (
                    {item.gapPct >= 0 ? '+' : ''}
                    {item.gapPct}%)
                  </span>
                  <span>
                    Sharps:{' '}
                    <strong
                      className={
                        item.sharpSide === 'LONG'
                          ? 'text-bull'
                          : item.sharpSide === 'SHORT'
                          ? 'text-bear'
                          : ''
                      }
                    >
                      {item.sharpSide} {item.sharpLeanPct}%
                    </strong>
                    {item.modelVote ? ` · Model: ${item.modelVote.direction.toUpperCase()}` : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Anticipatory Catalyst Radar (Macro Lead-Lag, Gamma Walls, Squeezes, Sweeps, News/Price) */}
      {(visibleCatalysts.length > 0 || benchmarks?.VIX?.price || benchmarks?.US10Y?.price) && (
        <div className="premarket-strip">
          <button
            type="button"
            className="premarket-toggle"
            onClick={() => setShowCatalysts((v) => !v)}
          >
            <span className="premarket-summary">
              <strong>Catalyst Radar</strong>:{' '}
              {visibleCatalysts.length > 0 ? (
                <span className="mono">
                  <strong>{visibleCatalysts.length}</strong> brewing (
                  {visibleCatalysts
                    .slice(0, 2)
                    .map((c) => `${c.asset} ${c.catalyst}`)
                    .join(' · ')}
                  )
                </span>
              ) : (
                <span className="mono text-muted">Macro pulse &amp; options walls live</span>
              )}
            </span>
            {showCatalysts ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
          {showCatalysts && (
            <div className="premarket-body">
              {/* Macro Lead-Lag Pulse */}
              {benchmarks && (
                <div className="premarket-row mono" style={{ paddingBottom: 6, borderBottom: '1px solid var(--border)' }}>
                  <span>
                    {benchmarks.VIX?.price ? `VIX ${benchmarks.VIX.price.toFixed(1)} (${benchmarks.VIX.ret1h >= 0 ? '+' : ''}${benchmarks.VIX.ret1h}% 1h)` : ''}
                    {benchmarks.US10Y?.price ? ` · US10Y ${benchmarks.US10Y.price.toFixed(2)}%` : ''}
                    {benchmarks.DXY?.price ? ` · DXY ${benchmarks.DXY.price.toFixed(2)}` : ''}
                    {benchmarks.SMH?.price ? ` · SMH ${benchmarks.SMH.ret1h >= 0 ? '+' : ''}${benchmarks.SMH.ret1h}%` : ''}
                    {benchmarks.ETH_BTC?.price ? ` · ETH/BTC ${benchmarks.ETH_BTC.ret1h >= 0 ? '+' : ''}${benchmarks.ETH_BTC.ret1h}%` : ''}
                  </span>
                </div>
              )}

              {/* Active Anticipatory Catalysts */}
              {visibleCatalysts.map((c, idx) => (
                <div key={`${c.asset}-${c.catalyst}-${idx}`} className="premarket-row">
                  <span>
                    <strong className="mono">{c.asset}</strong>{' '}
                    <span className={`opp-dir-pill small ${c.direction === 'long' ? 'long' : 'short'}`}>
                      {c.catalyst}
                    </span>{' '}
                    <span className="text-muted" style={{ fontSize: 12 }}>{c.reason}</span>
                  </span>
                </div>
              ))}

              {/* Options Gamma Walls for followed stocks */}
              {optionsFlow && Object.values(optionsFlow).filter((o) => followed.has(o.symbol)).length > 0 && (
                <div className="mono" style={{ fontSize: 11, color: 'var(--ink-secondary)', paddingTop: 4 }}>
                  <strong>Options Walls:</strong>{' '}
                  {Object.values(optionsFlow)
                    .filter((o) => followed.has(o.symbol))
                    .map(
                      (o) =>
                        `${o.symbol} (Call $${o.callWall || '—'} / Put $${o.putFloor || '—'} · P/C ${o.putCallVolRatio ?? '—'})`
                    )
                    .join(' · ')}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {loading ? (
        <div className="feed-empty-hero">
          <h2>Loading live market data...</h2>
          <p>Fetching latest prices, order-book pressure, and big-wallet positioning.</p>
        </div>
      ) : actionable.length === 0 ? (
        <div className="feed-empty-hero">
          <h2>Nothing worth doing right now</h2>
          <p>
            No high-quality long or short setups pass all safety checks for your selected
            markets right now. Check back soon or enable alerts to get notified automatically.
          </p>
        </div>
      ) : null}

      {/* Actionable Opportunity Cards (Long / Short) */}
      {actionable.length > 0 && (
        <div className="feed-list">
          {actionable.map((s) => {
            const isLong = s.direction === 'long';
            const isExpanded = expandedId === s.id;
            const sizing = calcPositionSizing({
              entry: s.entry,
              stop: s.stop,
              accountSize: prefs.accountSize,
              riskPct: prefs.riskPct,
            });
            const assetObj = assets?.[s.asset];
            const oppObj = opportunities?.[s.asset];

            return (
              <article
                key={s.id}
                className={`opp-card ${isLong ? 'opp-long' : 'opp-short'}`}
              >
                <div className="opp-card-top">
                  <div className="opp-asset-row">
                    <span className="opp-asset">{s.asset}</span>
                    <span className={`opp-dir-pill ${isLong ? 'long' : 'short'}`}>
                      {isLong ? 'Long' : 'Short'}
                    </span>
                    {s.pattern && (
                      <span className="opp-conf-badge">{s.pattern}</span>
                    )}
                  </div>
                  <ConfidenceLabel level={s.confidence} />
                </div>

                {(s.htfBias || s.confirmationRule) && (
                  <div className="opp-fee-strip mono" style={{ marginTop: 0, marginBottom: 8 }}>
                    {s.htfBias && <strong>{s.htfBias}</strong>}
                    {s.htfBias && s.confirmationRule ? ' · ' : ''}
                    {s.confirmationRule}
                  </div>
                )}

                <p className="opp-reason">{s.reason}</p>

                <div className="opp-levels mono">
                  <div className="opp-level-cell">
                    <span className="opp-level-label">Entry</span>
                    <span className="opp-level-val">{fmtPrice(s.entry)}</span>
                  </div>
                  <div className="opp-level-cell">
                    <span className="opp-level-label">Stop</span>
                    <span className="opp-level-val opp-stop-val">{fmtPrice(s.stop)}</span>
                  </div>
                  <div className="opp-level-cell">
                    <span className="opp-level-label">Target</span>
                    <span className="opp-level-val opp-target-val">{fmtPrice(s.target)}</span>
                  </div>
                  <div className="opp-level-cell">
                    <span className="opp-level-label">Expires</span>
                    <span className="opp-level-val">
                      {formatTimeRemaining(s.expiresAt, nowMs)}
                    </span>
                  </div>
                </div>

                {sizing && (() => {
                  const estRiskUsd = Math.round(
                    (Number(prefs.accountSize || 1000) * Number(prefs.riskPct || 1)) / 100
                  );
                  const targetMovePct =
                    s.entry > 0 ? Math.abs((s.target - s.entry) / s.entry) : 0;
                  const estNetTargetUsd = s.feeCheck?.netRR
                    ? Math.round(estRiskUsd * s.feeCheck.netRR)
                    : Math.round(sizing.positionUsd * targetMovePct);
                  return (
                    <div className="opp-sizing">
                      Risking <strong>{prefs.riskPct}%</strong> (<strong>-${estRiskUsd}</strong>) of{' '}
                      <strong>${Number(prefs.accountSize).toLocaleString()}</strong> →{' '}
                      {isLong ? 'buy' : 'short'}{' '}
                      <strong>${sizing.positionUsd.toLocaleString()} worth</strong>{' '}
                      {estNetTargetUsd > 0 && (
                        <span className="text-bull mono">
                          (Est. net target +${estNetTargetUsd}
                          {s.feeCheck?.netRR ? ' after fees' : ''})
                        </span>
                      )}
                    </div>
                  );
                })()}

                {s.feeCheck && (
                  <div className="opp-fee-strip mono">
                    Max leverage ceiling: <strong>{s.feeCheck.safeMaxLeverage}x</strong> · Bust{' '}
                    <strong>{fmtPrice(s.feeCheck.bustPrice)}</strong> · Net R:R{' '}
                    <strong>1:{s.feeCheck.netRR}</strong> after fees
                  </div>
                )}

                {(s.buyPlan || s.exitPlan) && (
                  <div className="opp-plan-box">
                    {s.buyPlan && (
                      <div>
                        <strong>When to {isLong ? 'buy' : 'sell'}:</strong> {s.buyPlan}
                      </div>
                    )}
                    {s.exitPlan && (
                      <div>
                        <strong>When to exit:</strong> {s.exitPlan}
                      </div>
                    )}
                  </div>
                )}

                <div className="opp-actions">
                  <a
                    href={getExchangeUrl(prefs.exchange, s.asset)}
                    target="_blank"
                    rel="noreferrer"
                    className={`opp-btn-primary ${isLong ? 'long' : 'short'}`}
                  >
                    Open on {exchangeLabel}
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
                        "I'm in"
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    className="opp-btn-secondary"
                    onClick={() => setExpandedId(isExpanded ? null : s.id)}
                  >
                    Why?
                    {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                  </button>
                </div>

                {isExpanded && (
                  <div className="opp-why-drawer">
                    {s.liquidationZones &&
                      (s.liquidationZones.nearestLongLiq ||
                        s.liquidationZones.nearestShortLiq ||
                        s.liquidationZones.stopAdjustedReason) && (
                        <div className="opp-liq-note mono">
                          {s.liquidationZones.stopAdjustedReason && (
                            <div>{s.liquidationZones.stopAdjustedReason}</div>
                          )}
                          <div>
                            Liq clusters:{' '}
                            {s.liquidationZones.nearestLongLiq
                              ? `Longs ${fmtPrice(s.liquidationZones.nearestLongLiq)}`
                              : 'Longs —'}{' '}
                            ·{' '}
                            {s.liquidationZones.nearestShortLiq
                              ? `Shorts ${fmtPrice(s.liquidationZones.nearestShortLiq)}`
                              : 'Shorts —'}
                          </div>
                        </div>
                      )}
                    <div className="opp-why-title">Signals behind this setup</div>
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
                            <span className="mono opp-signal-score">{sig.score}/100</span>
                            <span className="opp-signal-src">
                              {(sig.sources || [])[0] || sig.signalId}
                            </span>
                          </div>
                          <p className="opp-signal-reason">{sig.reason}</p>
                        </div>
                      ))}
                    </div>
                    {assetObj && (
                      <div className="opp-mini-chart">
                        <PriceChart
                          asset={assetObj}
                          opportunity={oppObj}
                          customSetup={{
                            autoProfitPrice: s.target,
                            autoLossPrice: s.stop,
                          }}
                        />
                      </div>
                    )}
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => onOpenPro(s.asset)}
                    >
                      Open full Pro view for {s.asset}
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Waiting for Confirmation (Stalking — Do Not Enter Yet) */}
      {visibleStalking.length > 0 && (
        <div className="feed-warnings" style={{ marginTop: 18 }}>
          <div className="feed-section-label">
            Waiting for confirmation (stalking — do not enter yet)
          </div>
          <div className="feed-list">
            {visibleStalking.map((st) => (
              <article key={`stalk-${st.asset}-${st.pattern}`} className="opp-card">
                <div className="opp-card-top">
                  <div className="opp-asset-row">
                    <span className="opp-asset">{st.asset}</span>
                    <span className="opp-conf-badge">
                      {st.direction === 'long' ? 'Watch Long' : 'Watch Short'} · {st.pattern}
                    </span>
                  </div>
                  <span className="mono text-muted" style={{ fontSize: 11 }}>
                    4H {st.htfBias4h} · 1H {st.htfBias1h}
                  </span>
                </div>
                <p className="opp-reason">{st.summary}</p>
                <div className="opp-fee-strip mono">
                  <strong>Confirmation needed:</strong> {st.confirmationRule} · Planned Stop{' '}
                  <strong>{fmtPrice(st.stop)}</strong> · Target{' '}
                  <strong>{fmtPrice(st.target)}</strong> (1:{st.rr})
                </div>
              </article>
            ))}
          </div>
        </div>
      )}

      {/* Avoid Warnings (Red, no trade levels — group closed US stocks into one compact card) */}
      {warnings.length > 0 && (
        <div className="feed-warnings">
          <div className="feed-section-label">Markets to avoid right now</div>
          <div className="feed-list">
            {closedMarketWarnings.length > 1 && (() => {
              const first = closedMarketWarnings[0];
              const isExpanded = expandedId === 'closed-us-stocks';
              return (
                <article key="closed-us-stocks" className="opp-card opp-avoid">
                  <div className="opp-card-top">
                    <div className="opp-asset-row">
                      <span className="opp-asset">
                        {closedMarketWarnings.map((w) => w.asset).join(' · ')}
                      </span>
                      <span className="opp-dir-pill short">Avoid</span>
                    </div>
                    <span className="mono opp-expiry-inline">
                      {formatTimeRemaining(first.expiresAt, nowMs)}
                    </span>
                  </div>

                  <p className="opp-reason">{first.reason}</p>

                  <div className="opp-actions">
                    <button
                      type="button"
                      className="opp-btn-secondary"
                      onClick={() =>
                        setExpandedId(isExpanded ? null : 'closed-us-stocks')
                      }
                    >
                      Details ({closedMarketWarnings.length} stocks)
                      {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="opp-why-drawer">
                      <div className="opp-signals-list">
                        {closedMarketWarnings.map((w) => (
                          <div className="opp-signal-row" key={w.id}>
                            <div className="opp-signal-head">
                              <strong>{w.asset}</strong>
                              <span className="opp-signal-src">
                                {assets?.[w.asset]?.price ? fmtPrice(assets[w.asset].price) : '—'}
                              </span>
                            </div>
                            <p className="opp-signal-reason">
                              {(w.signalsUsed || [])
                                .filter((sig) => sig.signalId !== 'macro_guard')
                                .map((sig) => `${sig.direction.toUpperCase()} (${sig.score}/100): ${sig.reason}`)
                                .join(' · ') || w.reason}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </article>
              );
            })()}
            {(closedMarketWarnings.length === 1 ? [...closedMarketWarnings, ...otherWarnings] : otherWarnings).map((s) => {
              const isExpanded = expandedId === s.id;
              const assetObj = assets?.[s.asset];
              const oppObj = opportunities?.[s.asset];

              return (
                <article key={s.id} className="opp-card opp-avoid">
                  <div className="opp-card-top">
                    <div className="opp-asset-row">
                      <span className="opp-asset">{s.asset}</span>
                      <span className="opp-dir-pill short">Avoid</span>
                    </div>
                    <span className="mono opp-expiry-inline">
                      {formatTimeRemaining(s.expiresAt, nowMs)}
                    </span>
                  </div>

                  <p className="opp-reason">{s.reason}</p>

                  <div className="opp-actions">
                    <button
                      type="button"
                      className="opp-btn-secondary"
                      onClick={() => setExpandedId(isExpanded ? null : s.id)}
                    >
                      Why?
                      {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="opp-why-drawer">
                      <div className="opp-why-title">Signals behind this warning</div>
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
                              <span className="mono opp-signal-score">{sig.score}/100</span>
                              <span className="opp-signal-src">
                                {(sig.sources || [])[0] || sig.signalId}
                              </span>
                            </div>
                            <p className="opp-signal-reason">{sig.reason}</p>
                          </div>
                        ))}
                      </div>
                      {assetObj && (
                        <div className="opp-mini-chart">
                          <PriceChart asset={assetObj} opportunity={oppObj} />
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
