import React, { useEffect, useState } from 'react';
import { AlertTriangle, FileText, KeyRound, RefreshCw, Zap } from 'lucide-react';
import { fmtTime } from '../utils/format';

export default function DeskBriefPanel({ asset, briefEngines, wager, leverage }) {
  const [engine, setEngine] = useState('auto');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    setResult(null);
    setError(null);
  }, [asset?.symbol]);

  const anyConfigured = Boolean(briefEngines?.primary || briefEngines?.secondary);

  const runBrief = async (forceRefresh = false) => {
    if (!asset?.symbol) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/desk-brief', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: asset.symbol,
          wagerUsd: wager,
          leverage,
          engine,
          forceRefresh,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        setError(data.error || `Request failed (${res.status})`);
      } else {
        setResult(data);
      }
    } catch (e) {
      setError(e.message || 'Could not reach desk brief endpoint');
    } finally {
      setLoading(false);
    }
  };

  const brief = result?.analysis;
  const verdictClass =
    brief?.verdict === 'UP'
      ? 'badge-bull'
      : brief?.verdict === 'DOWN'
      ? 'badge-bear'
      : 'badge-amber';

  return (
    <div className="section-block">
      <div className="section-head">
        <div className="section-title">
          <FileText size={14} /> Desk Brief
        </div>
        <div className="tf-group">
          {[
            ['auto', 'Auto'],
            ['primary', 'Primary'],
            ['secondary', 'Fallback'],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`tf-btn ${engine === key ? 'active' : ''}`}
              onClick={() => setEngine(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {!anyConfigured && (
        <div className="guardrail-strip">
          <KeyRound size={14} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            Configure <code>PRIMARY_BRIEF_*</code> or <code>SECONDARY_BRIEF_*</code> in Render
            Environment Variables to enable live briefs.
          </span>
        </div>
      )}

      <button
        type="button"
        className="btn-primary btn-neutral"
        disabled={loading || !anyConfigured}
        onClick={() => runBrief(Boolean(result))}
      >
        {loading ? (
          <>
            <RefreshCw size={14} className="spin" /> Analyzing {asset.symbol}...
          </>
        ) : (
          <>
            <Zap size={14} />{' '}
            {result ? `Refresh ${asset.symbol} Brief` : `Generate ${asset.symbol} Brief`}
          </>
        )}
      </button>

      {error && (
        <div className="guardrail-strip" style={{ marginTop: 10 }}>
          <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>{error}</span>
        </div>
      )}

      {brief && (
        <div className="brief-output">
          <div className="brief-verdict-row">
            <span className={`badge ${verdictClass}`}>
              {brief.verdict?.replace('_', ' ')}
            </span>
            <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>
              {brief.conviction}% conviction
            </span>
            {result.generatedAt && (
              <span className="text-muted mono" style={{ fontSize: 11, marginLeft: 'auto' }}>
                {fmtTime(result.generatedAt)}
              </span>
            )}
          </div>

          <div className="brief-headline">{brief.headline}</div>
          <p className="brief-body">{brief.thesis}</p>

          {brief.whaleAndSentimentRead && (
            <div className="brief-note">
              <div className="brief-note-title">Flow &amp; Sentiment</div>
              <p className="brief-body">{brief.whaleAndSentimentRead}</p>
            </div>
          )}

          {brief.executionPlan && (
            <div className="brief-note">
              <div className="brief-note-title">Execution</div>
              <p className="brief-body">{brief.executionPlan}</p>
            </div>
          )}

          {brief.invalidationRule && (
            <div className="brief-note">
              <div className="brief-note-title">Invalidation</div>
              <p className="brief-body">{brief.invalidationRule}</p>
            </div>
          )}

          {Array.isArray(brief.redFlags) && brief.redFlags.length > 0 && (
            <div className="brief-note warn">
              <div className="brief-note-title text-amber">Risks</div>
              <ul className="brief-list">
                {brief.redFlags.map((flag, i) => (
                  <li key={i}>{flag}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
