import React from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Check,
  ClipboardPlus,
  Minus,
  ShieldAlert,
} from 'lucide-react';
import { fmtPrice, fmtUsd } from '../utils/format';

const WAGER_PRESETS = [25, 50, 100, 250];

export default function SetupPanel({
  asset,
  opportunity,
  wager,
  setWager,
  leverageOverride,
  setLeverageOverride,
  targetOverride,
  setTargetOverride,
  stopOverride,
  setStopOverride,
  activeSetup,
  onLogPaperTrade,
}) {
  if (!opportunity || !activeSetup) {
    return (
      <div className="section-block">
        <div className="section-title">Setup Calculator</div>
        <div className="empty-state">Waiting for live data on {asset.symbol}...</div>
      </div>
    );
  }

  const isUp = opportunity.direction === 'UP';
  const isDown = opportunity.direction === 'DOWN';
  const isStandAside = opportunity.direction === 'STAND_ASIDE';
  const highConviction = Boolean(opportunity.alertEligible);
  const recommendedLev = opportunity.setup?.leverage ?? 15;
  const currentLev = leverageOverride ?? recommendedLev;
  const levTooHigh = currentLev > recommendedLev * 1.5;

  const defaultTarget = opportunity.setup?.targetMovePct ?? 1.5;
  const defaultStop = opportunity.setup?.stopMovePct ?? 0.6;
  const currentTarget = targetOverride ?? defaultTarget;
  const currentStop = stopOverride ?? defaultStop;
  const hasCustomLevels = targetOverride !== null || stopOverride !== null;

  return (
    <div className="section-block">
      <div className="section-head">
        <div className="section-title">
          Moon.com Setup
          {opportunity.alertEligible && <span className="badge badge-bull">ALL GATES PASS</span>}
        </div>
        <span className="mono section-sub">{opportunity.strategyName}</span>
      </div>

      {opportunity.filterGates?.length > 0 && (
        <div className="gate-grid mono">
          {opportunity.filterGates.map((g) => (
            <div className={`gate-item ${g.pass ? 'pass' : 'fail'}`} key={g.id}>
              <span>{g.pass ? '✓' : '×'}</span>
              <span>{g.label}</span>
            </div>
          ))}
        </div>
      )}

      {opportunity.guardrailWarning && (
        <div className="guardrail-strip">
          <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>{opportunity.guardrailWarning}</span>
        </div>
      )}

      <div className="setup-summary">
        <div>
          <div className="metric-label">Status</div>
          <div
            className={`setup-direction ${
              highConviction && isUp
                ? 'text-bull'
                : highConviction && isDown
                ? 'text-bear'
                : 'text-muted'
            }`}
          >
            {highConviction && isUp && <ArrowUpRight size={19} />}
            {highConviction && isDown && <ArrowDownRight size={19} />}
            {!highConviction && <Minus size={18} />}
            {highConviction && isUp
              ? `LONG (${opportunity.confidence}%)`
              : highConviction && isDown
              ? `SHORT (${opportunity.confidence}%)`
              : 'FLAT — No Trade'}
          </div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div className="metric-label">Leverage</div>
          <div className="mono" style={{ fontSize: 18, fontWeight: 700 }}>
            {currentLev}x
          </div>
          <div className="metric-label">Suggested {recommendedLev}x</div>
        </div>
      </div>

      <div className="controls-row">
        <div className="field">
          <label>
            <span>Wager ($)</span>
            <span className="mono text-muted">1% open</span>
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
                Reset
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
              setLeverageOverride(
                Math.max(1, Math.min(1000, Number(e.target.value) || 1))
              )
            }
          />
        </div>
      </div>

      <div className="preset-row">
        {WAGER_PRESETS.map((amt) => (
          <button
            key={amt}
            type="button"
            className={`preset-btn ${wager === amt ? 'active' : ''}`}
            onClick={() => setWager(amt)}
          >
            ${amt}
          </button>
        ))}
      </div>

      {/* Editable Target % and Stop % (moves live chart lines + recalculates ROI fee) */}
      <div className="controls-row" style={{ marginBottom: 12 }}>
        <div className="field">
          <label>
            <span>Target (%)</span>
            <span className="mono text-bull">TP</span>
          </label>
          <input
            type="number"
            min={0.1}
            max={25}
            step={0.1}
            value={currentTarget}
            onChange={(e) =>
              setTargetOverride(Math.max(0.1, Math.min(25, Number(e.target.value) || 0.1)))
            }
          />
        </div>
        <div className="field">
          <label>
            <span>Stop (%)</span>
            {hasCustomLevels ? (
              <button
                type="button"
                className="btn-sm"
                style={{ padding: '0 6px', fontSize: 10 }}
                onClick={() => {
                  setTargetOverride(null);
                  setStopOverride(null);
                }}
              >
                Reset ATR
              </button>
            ) : (
              <span className="mono text-bear">SL</span>
            )}
          </label>
          <input
            type="number"
            min={0.1}
            max={20}
            step={0.05}
            value={currentStop}
            onChange={(e) =>
              setStopOverride(Math.max(0.05, Math.min(20, Number(e.target.value) || 0.1)))
            }
          />
        </div>
      </div>

      {levTooHigh && (
        <div className="guardrail-strip">
          <ShieldAlert size={14} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            {currentLev}x sets Bust only <strong>{activeSetup.bustMovePct}%</strong> away.
            Suggested cap is <strong>{recommendedLev}x</strong>.
          </span>
        </div>
      )}

      {/* Flat Terminal Key-Value Ledger */}
      <div className="kv-table mono">
        <div className="kv-line">
          <span className="text-muted">Entry</span>
          <span>{fmtPrice(asset.price)}</span>
        </div>
        <div className="kv-line">
          <span className="text-muted">Auto Profit (+{activeSetup.targetMovePct}%)</span>
          <span className="text-bull">
            {fmtUsd(activeSetup.autoProfitUsd)} ({fmtPrice(activeSetup.autoProfitPrice)})
          </span>
        </div>
        <div className="kv-line">
          <span className="text-muted">Auto Loss (-{activeSetup.stopMovePct}%)</span>
          <span className="text-bear">
            {fmtUsd(activeSetup.autoLossUsd)} ({fmtPrice(activeSetup.autoLossPrice)})
          </span>
        </div>
        <div className="kv-line">
          <span className="text-muted">Bust Price ({activeSetup.bustMovePct}%)</span>
          <span className="text-amber">{fmtPrice(activeSetup.bustPrice)}</span>
        </div>
        <div className="kv-line">
          <span className="text-muted">
            Moon Fees (1% open + {activeSetup.roiFeePct}% ROI)
          </span>
          <span>-{fmtUsd(activeSetup.openFeeUsd + activeSetup.roiFeeUsd)}</span>
        </div>
        <div className="kv-line strong">
          <span>Net Win / Net Loss</span>
          <span>
            <span className="text-bull">{fmtUsd(activeSetup.netWinUsd, true)}</span> /{' '}
            <span className="text-bear">{fmtUsd(-activeSetup.netLossUsd)}</span>
          </span>
        </div>
        <div className="kv-line">
          <span className="text-muted">Net R:R / Break-even</span>
          <span>
            1:{activeSetup.netRR} ({activeSetup.breakEvenWinRate}% win)
          </span>
        </div>
      </div>

      {opportunity.reasons?.length > 0 && (
        <ul className="reasons-list">
          {opportunity.reasons.slice(0, 4).map((r, idx) => (
            <li key={idx}>
              <Check size={13} className="text-bull" style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{r}</span>
            </li>
          ))}
        </ul>
      )}

      <button
        type="button"
        className={`btn-primary ${
          highConviction && isUp
            ? 'btn-bull'
            : highConviction && isDown
            ? 'btn-bear'
            : 'btn-neutral'
        }`}
        onClick={onLogPaperTrade}
      >
        <ClipboardPlus size={15} />
        {isStandAside
          ? `Log ${opportunity.previewDirection} Paper Test`
          : `Log ${opportunity.direction} Paper Trade (${currentLev}x)`}
      </button>
    </div>
  );
}
