import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  FileSearch,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { fmtTime } from '../utils/format';

export default function DeskBriefPanel({
  asset,
  briefEngines,
  wager,
  leverage,
}) {
  const [engine, setEngine] = useState('auto');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    setResult(null);
    setError(null);
  }, [asset?.symbol]);

  const hasPrimary = Boolean(briefEngines?.primary);
  const hasSecondary = Boolean(briefEngines?.secondary);
  const anyConfigured = hasPrimary || hasSecondary;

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
    <div className="panel">
      <div className="panel-header">
        <div className="panel-title">
          <FileSearch size={15} className="text-blue" /> Desk Brief
        </div>
        <div className="provider-pills">
          {[
            ['auto', 'Auto'],
            ['primary', 'Primary'],
            ['secondary', 'Fallback'],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`pill-btn ${engine === key ? 'active' : ''}`}
              onClick={() => setEngine(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="brief-key-status">
        <span className={`badge ${hasPrimary ? 'badge-bull' : 'badge-neutral'}`}>
          Primary: {hasPrimary ? 'Ready' : 'Not Set'}
        </span>
        <span className={`badge ${hasSecondary ? 'badge-bull' : 'badge-neutral'}`}>
          Fallback: {hasSecondary ? 'Ready' : 'Not Set'}
        </span>
        {result?.engine && (
          <span className="text-muted mono" style={{ fontSize: 11, marginLeft: 'auto' }}>
            Source: {result.engine}
          </span>
        )}
      </div>

      {!anyConfigured && (
        <div className="guardrail-box" style={{ marginTop: 10 }}>
          <KeyRound size={15} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            Set <code>PRIMARY_BRIEF_*</code> or <code>SECONDARY_BRIEF_*</code> in{' '}
            <code>.env</code> (or Render Environment Variables) to generate live market briefs.
          </span>
        </div>
      )}

      <div style={{ marginTop: 10, display: 'flex', gap: 8 }}>
        <button
          type="button"
          className="btn-primary btn-neutral"
          disabled={loading || !anyConfigured}
          onClick={() => runBrief(Boolean(result))}
        >
          {loading ? (
            <>
              <RefreshCw size={14} className="spin" /> Generating {asset.symbol} brief...
            </>
          ) : (
            <>
              <Zap size={14} />{' '}
              {result ? `Refresh ${asset.symbol} Brief` : `Generate ${asset.symbol} Brief`}
            </>
          )}
        </button>
      </div>

      {error && (
        <div className="guardrail-box" style={{ marginTop: 10 }}>
          <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>{error}</span>
        </div>
      )}

      {brief && (
        <div className="brief-output">
          <div className="brief-verdict-row">
            <span className={`badge ${verdictClass}`} style={{ fontSize: 12, padding: '3px 9px' }}>
              Verdict: {brief.verdict?.replace('_', ' ')}
            </span>
            <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>
              Conviction: {brief.conviction}%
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
            <div className="brief-block">
              <div className="brief-block-title">Whale &amp; Sentiment Read</div>
              <p className="brief-body">{brief.whaleAndSentimentRead}</p>
            </div>
          )}

          {brief.executionPlan && (
            <div className="brief-block">
              <div className="brief-block-title">Execution Discipline</div>
              <p className="brief-body">{brief.executionPlan}</p>
            </div>
          )}

          {brief.invalidationRule && (
            <div className="brief-block">
              <div className="brief-block-title">
                <ShieldCheck size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
                Invalidation Rule
              </div>
              <p className="brief-body">{brief.invalidationRule}</p>
            </div>
          )}

          {Array.isArray(brief.redFlags) && brief.redFlags.length > 0 && (
            <div className="brief-block">
              <div className="brief-block-title text-amber">Red Flags</div>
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
