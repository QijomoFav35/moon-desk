import React from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  ClipboardPlus,
  PauseCircle,
  ShieldAlert,
} from 'lucide-react';
import { fmtPrice } from '../utils/format';

export default function SetupPanel({
  asset,
  opportunity,
  wager,
  setWager,
  leverageOverride,
  setLeverageOverride,
  activeSetup,
  onLogPaperTrade,
}) {
  if (!opportunity || !activeSetup) {
    return (
      <div className="panel">
        <div className="panel-title">Opportunity Engine</div>
        <div className="empty-state">Waiting for live market data on {asset.symbol}...</div>
      </div>
    );
  }

  const isUp = opportunity.direction === 'UP';
  const isDown = opportunity.direction === 'DOWN';
  const isStandAside = opportunity.direction === 'STAND_ASIDE';
  const recommendedLev = opportunity.setup?.leverage ?? 15;
  const currentLev = leverageOverride ?? recommendedLev;
  const levTooHigh = currentLev > recommendedLev * 1.5;

  return (
    <div className="panel">
      <div className="panel-header">
        <div className="panel-title">Moon.com Setup Engine</div>
        <span className="badge badge-blue mono">
          Confidence {opportunity.confidence}%
        </span>
      </div>

      {opportunity.guardrailWarning && (
        <div className="guardrail-box">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>{opportunity.guardrailWarning}</span>
        </div>
      )}

      {/* Primary Action Callout */}
      <div className="setup-hero">
        <div>
          <div className="metric-label">Recommended Action</div>
          <div
            className={`setup-direction ${
              isUp ? 'text-bull' : isDown ? 'text-bear' : 'text-amber'
            }`}
          >
            {isUp && <ArrowUpRight size={20} />}
            {isDown && <ArrowDownRight size={20} />}
            {isStandAside && <PauseCircle size={20} />}
            {isUp ? 'Open Up' : isDown ? 'Open Down' : 'Stand Aside'}
          </div>
          {isStandAside && (
            <div style={{ fontSize: 11, color: 'var(--ink-secondary)', marginTop: 2 }}>
              Previewing {opportunity.previewDirection} math below for study only
            </div>
          )}
        </div>
        <div style={{ textAlign: 'right' }}>
          <div className="metric-label">Safe Leverage</div>
          <div className="mono" style={{ fontSize: 20, fontWeight: 700 }}>
            {currentLev}x
          </div>
          <div className="metric-label">Engine rec: {recommendedLev}x</div>
        </div>
      </div>

      {/* Interactive Wager & Leverage Controls */}
      <div className="controls-row">
        <div className="field">
          <label>
            <span>Wager ($)</span>
            <span className="mono text-muted">1% open fee</span>
          </label>
          <input
            type="number"
            min={5}
            max={100000}
            step={10}
            value={wager}
            onChange={(e) => setWager(Math.max(1, Number(e.target.value) || 1))}
          />
        </div>
        <div className="field">
          <label>
            <span>Leverage (x)</span>
            {leverageOverride !== null && (
              <button
                type="button"
                className="btn-sm"
                style={{ padding: '0 6px', fontSize: 10 }}
                onClick={() => setLeverageOverride(null)}
              >
                Reset ({recommendedLev}x)
              </button>
            )}
          </label>
          <input
            type="number"
            min={1}
            max={1000}
            step={5}
            value={currentLev}
            onChange={(e) =>
              setLeverageOverride(Math.max(1, Math.min(1000, Number(e.target.value) || 1)))
            }
          />
        </div>
      </div>

      {levTooHigh && (
        <div className="guardrail-box" style={{ marginBottom: 10 }}>
          <ShieldAlert size={15} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            {currentLev}x puts your Bust Price only{' '}
            <strong>{activeSetup.bustMovePct}%</strong> away — normal short-term noise can
            liquidate this trade. Engine recommends <strong>{recommendedLev}x</strong>.
          </span>
        </div>
      )}

      {/* Exact Moon.com Bet Slip Values */}
      <div className="setup-kv-grid mono">
        <div className="kv-box">
          <div className="kv-label">Entry Reference</div>
          <div className="kv-value">{fmtPrice(asset.price, asset.symbol)}</div>
        </div>
        <div className="kv-box">
          <div className="kv-label">Bust Price ({activeSetup.bustMovePct}%)</div>
          <div className="kv-value text-amber">
            {fmtPrice(activeSetup.bustPrice, asset.symbol)}
          </div>
        </div>
        <div className="kv-box">
          <div className="kv-label">
            Auto Profit (+{activeSetup.targetMovePct}%)
          </div>
          <div className="kv-value text-bull">
            ${activeSetup.autoProfitUsd} · {fmtPrice(activeSetup.autoProfitPrice, asset.symbol)}
          </div>
        </div>
        <div className="kv-box">
          <div className="kv-label">
            Auto Loss (-{activeSetup.stopMovePct}%)
          </div>
          <div className="kv-value text-bear">
            ${activeSetup.autoLossUsd} · {fmtPrice(activeSetup.autoLossPrice, asset.symbol)}
          </div>
        </div>
      </div>

      {/* Moon Fee Reality Check */}
      <div className="fee-box mono">
        <div className="fee-row">
          <span className="text-muted">Moon Open Fee (1% wager)</span>
          <span>-${activeSetup.openFeeUsd.toFixed(2)}</span>
        </div>
        <div className="fee-row">
          <span className="text-muted">
            Dynamic ROI Fee (~{activeSetup.roiFeePct}% of profit)
          </span>
          <span className={activeSetup.roiFeePct > 25 ? 'text-amber' : ''}>
            -${activeSetup.roiFeeUsd.toFixed(2)}
          </span>
        </div>
        <div
          className="fee-row"
          style={{ paddingTop: 5, borderTop: '1px solid var(--border)', fontWeight: 600 }}
        >
          <span>Net Win / Net Loss</span>
          <span>
            <span className="text-bull">+${activeSetup.netWinUsd}</span> /{' '}
            <span className="text-bear">-${activeSetup.netLossUsd}</span>
          </span>
        </div>
        <div className="fee-row">
          <span className="text-muted">Net R:R · Break-even Win Rate</span>
          <span>
            <strong>1 : {activeSetup.netRR}</strong> ·{' '}
            <strong>{activeSetup.breakEvenWinRate}%</strong>
          </span>
        </div>
        <div className="fee-row">
          <span className="text-muted">Max Hold Window</span>
          <span>&lt; 7.5 hours (avoids 8h+ fee)</span>
        </div>
      </div>

      {/* Confluence Reasons */}
      {opportunity.reasons?.length > 0 && (
        <ul className="reasons-list">
          {opportunity.reasons.map((r, idx) => (
            <li key={idx}>
              <CheckCircle2 size={14} className="text-bull" style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{r}</span>
            </li>
          ))}
        </ul>
      )}

      {/* Risk Notes */}
      {opportunity.risks?.length > 0 && (
        <ul className="reasons-list">
          {opportunity.risks.map((r, idx) => (
            <li key={idx}>
              <AlertTriangle size={14} className="text-amber" style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{r}</span>
            </li>
          ))}
        </ul>
      )}

      <button
        type="button"
        className={`btn-primary ${
          isUp ? 'btn-bull' : isDown ? 'btn-bear' : 'btn-neutral'
        }`}
        onClick={onLogPaperTrade}
      >
        <ClipboardPlus size={16} />
        {isStandAside
          ? `Log ${opportunity.previewDirection} Paper Test Anyway`
          : `Log ${opportunity.direction} Paper Trade (${currentLev}x)`}
      </button>
    </div>
  );
}
