import React, { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';

export default function HowItWorksPage({ onBack, onOpenTrackRecord }) {
  const [signals, setSignals] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch('/api/signals/catalog')
      .then((r) => r.json())
      .then((d) => setSignals(d?.signals || []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="page-container" style={{ maxWidth: 820, margin: '0 auto' }}>
      <div className="section-head" style={{ marginBottom: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button type="button" className="btn-sm" onClick={onBack}>
            <ArrowLeft size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
            Back to Desk
          </button>
          <div>
            <h2 style={{ fontSize: 18, fontWeight: 700 }}>How Moon Desk Works</h2>
            <p className="section-sub">
              Plain-English guide to every signal, data source, update schedule, and safety check.
            </p>
          </div>
        </div>
      </div>

      <div className="feed-list" style={{ gap: 18 }}>
        <section className="opp-card">
          <h3 style={{ fontSize: 16, fontWeight: 700 }}>1. One simple question</h3>
          <p className="opp-signal-reason" style={{ fontSize: 14.5, lineHeight: 1.6 }}>
            Instead of making you read ten charts at once, Moon Desk checks independent market
            signals in the background and tells you if there is a setup worth considering right
            now — or if it is better to wait.
          </p>
          <p className="opp-signal-reason" style={{ fontSize: 14.5, lineHeight: 1.6 }}>
            Every published <strong>Long</strong> or <strong>Short</strong> setup must have
            agreeing signals, a clear <strong>stop</strong> (where the idea is wrong), a{' '}
            <strong>target</strong>, and an <strong>expiry time</strong>. If a sensible stop
            cannot be calculated, no setup is published.
          </p>
        </section>

        <section className="opp-card">
          <h3 style={{ fontSize: 16, fontWeight: 700 }}>2. Signals we combine</h3>
          {loading ? (
            <div className="empty-state">Loading active signal modules...</div>
          ) : (
            <div className="opp-signals-list">
              {signals.map((sig) => (
                <div className="opp-signal-row" key={sig.id}>
                  <div className="opp-signal-head">
                    <strong style={{ fontSize: 14, color: 'var(--ink-primary)' }}>
                      {sig.name}
                    </strong>
                    <span className="mono opp-signal-src">{sig.updateInterval}</span>
                  </div>
                  <p className="opp-signal-reason">{sig.description}</p>
                  <div className="section-sub mono" style={{ marginTop: 2 }}>
                    Sources: {(sig.sources || []).join(' · ')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="opp-card">
          <h3 style={{ fontSize: 16, fontWeight: 700 }}>3. Red &ldquo;Avoid&rdquo; warnings</h3>
          <p className="opp-signal-reason" style={{ fontSize: 14.5, lineHeight: 1.6 }}>
            Sometimes the best trade is no trade. When a stock market is closed, prices disagree
            across exchanges, order-book walls are flashing and disappearing, or volume spikes
            without moving price cleanly, Moon Desk shows a red <strong>Avoid</strong> card with
            no trade levels.
          </p>
        </section>

        <section className="opp-card">
          <h3 style={{ fontSize: 16, fontWeight: 700 }}>4. Public Track Record &amp; Caching</h3>
          <p className="opp-signal-reason" style={{ fontSize: 14.5, lineHeight: 1.6 }}>
            All market data is fetched on a server schedule and served from cache so every
            visitor gets fast updates without hitting rate limits. Every published Long or Short
            setup is saved automatically and scored against live prices as{' '}
            <strong>Hit target</strong>, <strong>Stopped out</strong>, or{' '}
            <strong>Expired</strong>.
          </p>
          <div>
            <button type="button" className="btn-sm" onClick={onOpenTrackRecord}>
              View Public Track Record
            </button>
          </div>
        </section>

        <section className="opp-card">
          <h3 style={{ fontSize: 16, fontWeight: 700 }}>5. Safety &amp; Privacy</h3>
          <p className="opp-signal-reason" style={{ fontSize: 14.5, lineHeight: 1.6 }}>
            Moon Desk never asks for your funds, wallet connection, private keys, or exchange API
            keys. Your coin filter, risk %, and exchange preference are stored only in your own
            browser. Not financial advice — setups can and do lose money.
          </p>
        </section>
      </div>
    </div>
  );
}
