import React, { useState } from 'react';
import { ChevronDown, ChevronUp, ExternalLink } from 'lucide-react';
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
  prefs,
  nowMs,
  loading,
  stale,
  onEditPrefs,
  onOpenPro,
}) {
  const [expandedId, setExpandedId] = useState(null);

  const followed = new Set(prefs.assets || ['BTC', 'SOL', 'NVDA', 'TSLA', 'XAU/USD']);
  const visible = (setups || []).filter((s) => followed.has(s.asset));
  const actionable = visible.filter((s) => s.direction === 'long' || s.direction === 'short');
  const warnings = visible.filter((s) => s.direction === 'avoid');

  const exchangeLabel = getExchangeLabel(prefs.exchange);

  return (
    <div className="feed-container">
      {/* Compact preference strip showing active coin filter & sizing */}
      <div className="prefs-summary-bar mono">
        <span>
          Following <strong>{(prefs.assets || []).join(', ')}</strong> · {prefs.riskPct}% risk on $
          {Number(prefs.accountSize || 1000).toLocaleString()} · {exchangeLabel}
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
                  </div>
                  <ConfidenceLabel level={s.confidence} />
                </div>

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

                {sizing && (
                  <div className="opp-sizing">
                    Risking <strong>{prefs.riskPct}%</strong> of{' '}
                    <strong>${Number(prefs.accountSize).toLocaleString()}</strong> →{' '}
                    {isLong ? 'buy' : 'short'}{' '}
                    <strong>${sizing.positionUsd.toLocaleString()} worth</strong>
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

      {/* Avoid Warnings (Red, no trade levels) */}
      {warnings.length > 0 && (
        <div className="feed-warnings">
          <div className="feed-section-label">Markets to avoid right now</div>
          <div className="feed-list">
            {warnings.map((s) => {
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
