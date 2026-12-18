import React, { useState } from 'react';
import { EXCHANGES } from '../utils/exchanges';

const ALL_ASSETS = [
  { id: 'BTC', label: 'BTC (Bitcoin)' },
  { id: 'ETH', label: 'ETH (Ethereum)' },
  { id: 'SOL', label: 'SOL (Solana)' },
  { id: 'XRP', label: 'XRP (Ripple)' },
  { id: 'NVDA', label: 'NVDA (Nvidia)' },
  { id: 'PLTR', label: 'PLTR (Palantir)' },
  { id: 'AMD', label: 'AMD (AMD Inc.)' },
  { id: 'META', label: 'META (Meta Platforms)' },
  { id: 'TSLA', label: 'TSLA (Tesla)' },
  { id: 'XAU/USD', label: 'XAU/USD (Gold)' },
  { id: 'XAG/USD', label: 'XAG/USD (Silver)' },
];

const RISK_OPTIONS = [0.5, 1, 2];

export default function OnboardingModal({ prefs, onSave, onClose, isFirstVisit }) {
  const [assets, setAssets] = useState(prefs.assets || ['BTC', 'SOL', 'NVDA', 'XAU/USD']);
  const [riskPct, setRiskPct] = useState(prefs.riskPct || 1);
  const [accountSize, setAccountSize] = useState(prefs.accountSize || 1000);
  const [exchange, setExchange] = useState(prefs.exchange || 'moon');

  const toggleAsset = (id) => {
    setAssets((prev) => {
      if (prev.includes(id)) {
        return prev.length > 1 ? prev.filter((a) => a !== id) : prev;
      }
      return [...prev, id];
    });
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    onSave({
      assets,
      riskPct,
      accountSize: Math.max(10, Number(accountSize) || 1000),
      exchange,
      onboarded: true,
    });
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Desk setup">
      <form className="modal-card" onSubmit={handleSubmit}>
        <div className="modal-head">
          <div>
            <h2>{isFirstVisit ? 'Set up your desk in 10 seconds' : 'Desk preferences'}</h2>
            <p className="section-sub">
              Saved only in your browser. No sign-up, no wallet, no exchange keys.
            </p>
          </div>
          {!isFirstVisit && (
            <button type="button" className="btn-sm" onClick={onClose}>
              Close
            </button>
          )}
        </div>

        {/* Question 1: Coins / Markets */}
        <div className="modal-section">
          <label className="modal-label">1. Which markets do you want to follow?</label>
          <div className="chip-grid">
            {ALL_ASSETS.map((item) => {
              const active = assets.includes(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`choice-chip ${active ? 'active' : ''}`}
                  onClick={() => toggleAsset(item.id)}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Question 2: Risk per trade + Account size */}
        <div className="modal-section">
          <label className="modal-label">2. How much do you risk per trade?</label>
          <div className="chip-grid">
            {RISK_OPTIONS.map((r) => (
              <button
                key={r}
                type="button"
                className={`choice-chip mono ${riskPct === r ? 'active' : ''}`}
                onClick={() => setRiskPct(r)}
              >
                {r}% risk
              </button>
            ))}
          </div>
          <div className="field" style={{ marginTop: 10 }}>
            <label htmlFor="account-size-input">
              <span>Account size (USD)</span>
              <span className="mono text-muted">
                ${((Number(accountSize) || 0) * (riskPct / 100)).toFixed(2)} max risk/trade
              </span>
            </label>
            <input
              id="account-size-input"
              type="number"
              min={10}
              max={10000000}
              step="any"
              value={accountSize}
              onChange={(e) => setAccountSize(e.target.value)}
            />
          </div>
        </div>

        {/* Question 3: Exchange */}
        <div className="modal-section">
          <label className="modal-label">3. Which exchange do you trade on?</label>
          <div className="chip-grid">
            {EXCHANGES.map((ex) => (
              <button
                key={ex.id}
                type="button"
                className={`choice-chip ${exchange === ex.id ? 'active' : ''}`}
                onClick={() => setExchange(ex.id)}
              >
                {ex.label}
              </button>
            ))}
          </div>
        </div>

        <button type="submit" className="opp-btn-primary long" style={{ width: '100%' }}>
          {isFirstVisit ? 'Show my opportunities' : 'Save preferences'}
        </button>
      </form>
    </div>
  );
}
