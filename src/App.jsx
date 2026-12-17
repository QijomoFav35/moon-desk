import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, BellOff, Send, X } from 'lucide-react';
import PriceChart from './components/PriceChart';
import SharpFlowPanel from './components/SharpFlowPanel';
import WhaleAndBook from './components/WhaleAndBook';
import SetupPanel from './components/SetupPanel';
import DeskBriefPanel from './components/DeskBriefPanel';
import MarketRadarPanel from './components/MarketRadarPanel';
import NewsFeed from './components/NewsFeed';
import PaperJournal, { computeLivePaperPnl } from './components/PaperJournal';
import ReceiptBanner from './components/ReceiptBanner';
import { calculatePosition, fmtCompactUsd, fmtPrice, fmtUsd } from './utils/format';
import {
  fireBrowserNotification,
  playDeskChime,
  requestAlertPermission,
} from './utils/alerts';

const TICKER_ORDER = ['NVDA', 'TSLA', 'SOL', 'BTC', 'XAU/USD'];
const JOURNAL_STORAGE_KEY = 'moon_trade_desk_paper_trades_v1';
const SNAPSHOT_CACHE_KEY = 'moon_desk_snapshot_cache_v1';
const ALERT_COOLDOWN_MS = 5 * 60 * 1000;

export default function App() {
  const [snapshot, setSnapshot] = useState(() => {
    try {
      const cached = sessionStorage.getItem(SNAPSHOT_CACHE_KEY);
      return cached ? JSON.parse(cached) : null;
    } catch {
      return null;
    }
  });
  const [wsConnected, setWsConnected] = useState(false);
  const [selectedSymbol, setSelectedSymbol] = useState('BTC');
  const [wager, setWager] = useState(100);
  const [leverageOverride, setLeverageOverride] = useState(null);
  const [targetOverride, setTargetOverride] = useState(null);
  const [stopOverride, setStopOverride] = useState(null);
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [activeAlert, setActiveAlert] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [tgStatus, setTgStatus] = useState(null);
  const [nyClock, setNyClock] = useState('');
  const lastAlertTsRef = useRef({});
  const seenWhaleIdsRef = useRef(new Set());

  const [trades, setTrades] = useState(() => {
    try {
      const saved = localStorage.getItem(JOURNAL_STORAGE_KEY);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    const tick = () => {
      try {
        setNyClock(
          new Date().toLocaleTimeString('en-US', {
            timeZone: 'America/New_York',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
          })
        );
      } catch {
        setNyClock('');
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(JOURNAL_STORAGE_KEY, JSON.stringify(trades));
    } catch {
      // ignore
    }
  }, [trades]);

  useEffect(() => {
    if (!snapshot) return;
    try {
      sessionStorage.setItem(SNAPSHOT_CACHE_KEY, JSON.stringify(snapshot));
    } catch {
      // ignore quota errors
    }
  }, [snapshot]);

  useEffect(() => {
    let ws;
    let reconnectTimer;
    let alive = true;

    fetch('/api/snapshot')
      .then((r) => r.json())
      .then((d) => {
        if (alive) setSnapshot(d);
      })
      .catch(() => {});

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onopen = () => alive && setWsConnected(true);
      ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(ev.data);
          if (alive) setSnapshot(parsed);
        } catch {
          // ignore
        }
      };
      ws.onclose = () => {
        if (!alive) return;
        setWsConnected(false);
        reconnectTimer = setTimeout(connect, 2500);
      };
      ws.onerror = () => ws.close();
    };

    connect();
    return () => {
      alive = false;
      clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, []);

  // High-conviction & whale alert watcher
  useEffect(() => {
    if (!alertsEnabled || !snapshot?.opportunities || !snapshot?.assets) return;
    const now = Date.now();

    for (const sym of TICKER_ORDER) {
      const opp = snapshot.opportunities[sym];
      const asset = snapshot.assets[sym];
      if (!opp || !asset) continue;

      // 1. Backtest-validated 4D strategy setup
      if (opp.alertEligible) {
        const key = `sig:${sym}:${opp.direction}`;
        if (!lastAlertTsRef.current[key] || now - lastAlertTsRef.current[key] > ALERT_COOLDOWN_MS) {
          lastAlertTsRef.current[key] = now;
          const msg = `${sym} ${opp.direction} [${opp.strategyName}] @ ${fmtPrice(asset.price)}`;
          playDeskChime('signal');
          fireBrowserNotification(`Moon Desk: ${sym} ${opp.direction}`, msg);
          setActiveAlert({ sym, msg, ts: now });
          break;
        }
      }

      // 2. Major fresh whale print
      const latestWhale = asset.whales?.[0];
      if (latestWhale && !seenWhaleIdsRef.current.has(latestWhale.id)) {
        seenWhaleIdsRef.current.add(latestWhale.id);
        const isMajor =
          (sym === 'BTC' && latestWhale.usdValue >= 150000) ||
          (sym === 'SOL' && latestWhale.usdValue >= 50000);
        if (isMajor && now - latestWhale.ts < 60000) {
          const msg = `${sym} ${latestWhale.side} whale print ${fmtCompactUsd(latestWhale.usdValue)} @ ${fmtPrice(latestWhale.price)}`;
          playDeskChime('whale');
          fireBrowserNotification(`Moon Desk Whale: ${sym}`, msg);
          setActiveAlert({ sym, msg, ts: now });
          break;
        }
      }
    }
  }, [alertsEnabled, snapshot]);

  // Auto-settle open paper trades on TP, SL, or Bust
  useEffect(() => {
    if (!snapshot?.assets) return;
    setTrades((prev) => {
      let changed = false;
      const next = prev.map((t) => {
        if (t.status !== 'OPEN') return t;
        const livePrice = snapshot.assets[t.symbol]?.price;
        if (!livePrice) return t;

        const isUp = t.direction === 'UP';
        const hitBust = isUp ? livePrice <= t.bustPrice : livePrice >= t.bustPrice;
        const hitSL = isUp ? livePrice <= t.autoLossPrice : livePrice >= t.autoLossPrice;
        const hitTP = isUp ? livePrice >= t.autoProfitPrice : livePrice <= t.autoProfitPrice;

        if (hitBust || hitSL || hitTP) {
          changed = true;
          const exitPrice = hitBust
            ? t.bustPrice
            : hitTP
            ? t.autoProfitPrice
            : t.autoLossPrice;
          const status = hitBust ? 'BUSTED' : hitTP ? 'HIT TP' : 'HIT SL';
          const { netPnl } = computeLivePaperPnl(t, exitPrice);
          return {
            ...t,
            status,
            exitPrice,
            closedAt: Date.now(),
            realizedNetPnl: netPnl,
          };
        }
        return t;
      });
      return changed ? next : prev;
    });
  }, [snapshot]);

  const currentAsset = snapshot?.assets?.[selectedSymbol];
  const currentOpp = snapshot?.opportunities?.[selectedSymbol];

  const topOpportunity = useMemo(() => {
    if (!snapshot?.opportunities || !snapshot?.assets) return null;
    let best = null;
    for (const sym of TICKER_ORDER) {
      const opp = snapshot.opportunities[sym];
      const a = snapshot.assets[sym];
      if (!opp || !a?.price || !opp.alertEligible) continue;
      if (!best || opp.confidence > best.opp.confidence) {
        best = { sym, opp, asset: a };
      }
    }
    return best;
  }, [snapshot]);

  const handleTestTelegram = async () => {
    setTgStatus('Sending...');
    try {
      const res = await fetch('/api/telegram/test', { method: 'POST' });
      const data = await res.json();
      if (data.ok) {
        setTgStatus('Sent');
        setReceipt({
          title: 'Telegram Verified',
          summary: 'Test alert delivered to your configured chat',
          detail: '24/7 opportunity & exit monitor active',
        });
      } else {
        setTgStatus(data.error || 'Failed');
      }
    } catch {
      setTgStatus('Failed');
    }
    setTimeout(() => setTgStatus(null), 4000);
  };

  const activeSetup = useMemo(() => {
    if (!currentAsset?.price || !currentOpp?.setup) return null;
    const dir =
      currentOpp.direction === 'STAND_ASIDE'
        ? currentOpp.previewDirection
        : currentOpp.direction;
    const lev = leverageOverride ?? currentOpp.setup.leverage;
    const targetPct = targetOverride ?? currentOpp.setup.targetMovePct;
    const stopPct = stopOverride ?? currentOpp.setup.stopMovePct;
    return calculatePosition({
      entryPrice: currentAsset.price,
      direction: dir,
      wagerUsd: wager,
      leverage: lev,
      stopMovePct: stopPct,
      targetMovePct: targetPct,
    });
  }, [currentAsset?.price, currentOpp, wager, leverageOverride, targetOverride, stopOverride]);

  const handleSelectSymbol = (sym) => {
    setSelectedSymbol(sym);
    setLeverageOverride(null);
    setTargetOverride(null);
    setStopOverride(null);
  };

  const handleToggleAlerts = async () => {
    if (!alertsEnabled) {
      await requestAlertPermission();
      // Seed seen whales so enabling doesn't fire historical prints
      if (snapshot?.assets) {
        for (const a of Object.values(snapshot.assets)) {
          for (const w of a.whales || []) seenWhaleIdsRef.current.add(w.id);
        }
      }
      playDeskChime('signal');
      setAlertsEnabled(true);
    } else {
      setAlertsEnabled(false);
    }
  };

  const handleLogPaperTrade = () => {
    if (!currentAsset?.price || !currentOpp || !activeSetup) return;
    const dir =
      currentOpp.direction === 'STAND_ASIDE'
        ? currentOpp.previewDirection
        : currentOpp.direction;

    const newTrade = {
      id: `${selectedSymbol}-${Date.now()}`,
      symbol: selectedSymbol,
      direction: dir,
      wagerUsd: activeSetup.wagerUsd,
      leverage: activeSetup.leverage,
      entryPrice: currentAsset.price,
      autoProfitPrice: activeSetup.autoProfitPrice,
      autoLossPrice: activeSetup.autoLossPrice,
      bustPrice: activeSetup.bustPrice,
      openedAt: Date.now(),
      status: 'OPEN',
      exitPrice: null,
      realizedNetPnl: null,
    };
    setTrades((prev) => [newTrade, ...prev]);
    setReceipt({
      title: 'Paper Trade Logged',
      summary: `${selectedSymbol} ${dir} ${fmtUsd(activeSetup.wagerUsd)} @ ${activeSetup.leverage}x`,
      detail: `Entry ${fmtPrice(currentAsset.price)} · TP ${fmtPrice(activeSetup.autoProfitPrice)} · SL ${fmtPrice(activeSetup.autoLossPrice)}`,
    });
  };

  const handleCloseTrade = (id, exitPrice, status = 'CLOSED') => {
    setTrades((prev) =>
      prev.map((t) => {
        if (t.id !== id || t.status !== 'OPEN') return t;
        const { netPnl } = computeLivePaperPnl(t, exitPrice);
        return {
          ...t,
          status,
          exitPrice,
          closedAt: Date.now(),
          realizedNetPnl: netPnl,
        };
      })
    );
  };

  const fg = snapshot?.globalSentiment;

  return (
    <div className="desk-shell">
      <header className="desk-header">
        <div className="desk-brand">
          <h1>Moon Desk</h1>
        </div>
        <div className="header-meta mono">
          {nyClock && <span className="meta-item">NY {nyClock} ET</span>}
          {snapshot?.benchmarks?.QQQ?.price != null && (
            <span className="meta-item">
              QQQ{' '}
              <strong
                className={
                  snapshot.benchmarks.QQQ.changePct >= 0 ? 'text-bull' : 'text-bear'
                }
              >
                {snapshot.benchmarks.QQQ.changePct >= 0 ? '+' : ''}
                {snapshot.benchmarks.QQQ.changePct.toFixed(2)}%
              </strong>
            </span>
          )}
          {snapshot?.benchmarks?.DXY?.price != null && (
            <span className="meta-item">
              DXY{' '}
              <strong
                className={
                  snapshot.benchmarks.DXY.changePct >= 0 ? 'text-bull' : 'text-bear'
                }
              >
                {snapshot.benchmarks.DXY.changePct >= 0 ? '+' : ''}
                {snapshot.benchmarks.DXY.changePct.toFixed(2)}%
              </strong>
            </span>
          )}
          {fg?.fearGreedValue != null && (
            <span className="meta-item">
              Fear &amp; Greed{' '}
              <strong
                className={
                  fg.fearGreedValue >= 55
                    ? 'text-bull'
                    : fg.fearGreedValue <= 40
                    ? 'text-bear'
                    : 'text-amber'
                }
              >
                {fg.fearGreedValue}
              </strong>
            </span>
          )}
          {snapshot?.telegram?.configured && (
            <button
              type="button"
              className="btn-sm"
              onClick={handleTestTelegram}
              title="Send a test alert to your configured Telegram chat"
            >
              <Send size={11} style={{ marginRight: 5, verticalAlign: -1 }} />
              {tgStatus || 'Test Telegram'}
            </button>
          )}
          <button
            type="button"
            className={`btn-sm ${alertsEnabled ? 'alert-active' : ''}`}
            onClick={handleToggleAlerts}
            title="Chime and notify on >=65% signals or major whale prints"
          >
            {alertsEnabled ? (
              <>
                <Bell size={12} style={{ marginRight: 5, verticalAlign: -1 }} />
                Alerts On
              </>
            ) : (
              <>
                <BellOff size={12} style={{ marginRight: 5, verticalAlign: -1 }} />
                Alerts Off
              </>
            )}
          </button>
          <span className="meta-item">
            <span className={`pulse-dot ${wsConnected ? '' : 'offline'}`} />
            {wsConnected
              ? `${snapshot?.cryptoProvider === 'coinbase' ? 'Coinbase' : 'Binance'} + Yahoo`
              : 'Reconnecting'}
          </span>
        </div>
      </header>

      <ReceiptBanner receipt={receipt} onDismiss={() => setReceipt(null)} />

      {activeAlert && (
        <div className="alert-banner mono">
          <button
            type="button"
            className="alert-link"
            onClick={() => handleSelectSymbol(activeAlert.sym)}
          >
            ALERT: {activeAlert.msg}
          </button>
          <button
            type="button"
            className="btn-sm"
            style={{ border: 'none', padding: 2 }}
            onClick={() => setActiveAlert(null)}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {topOpportunity && (
        <div className="top-opp-bar mono">
          <div className="top-opp-left">
            <span className="text-muted">TOP SETUP</span>
            <span
              className={`badge ${
                topOpportunity.opp.direction === 'UP' ? 'badge-bull' : 'badge-bear'
              }`}
            >
              {topOpportunity.sym} {topOpportunity.opp.direction}{' '}
              {topOpportunity.opp.confidence}%
            </span>
            <span>
              Entry {fmtPrice(topOpportunity.asset.price)} / {topOpportunity.opp.setup?.leverage}x
              / Exit {fmtPrice(topOpportunity.opp.setup?.autoProfitPrice)} / Stop{' '}
              {fmtPrice(topOpportunity.opp.setup?.autoLossPrice)}
            </span>
          </div>
          {selectedSymbol !== topOpportunity.sym && (
            <button
              type="button"
              className="btn-sm"
              onClick={() => handleSelectSymbol(topOpportunity.sym)}
            >
              Open {topOpportunity.sym}
            </button>
          )}
        </div>
      )}

      <section className="ticker-strip">
        {TICKER_ORDER.map((sym) => {
          const a = snapshot?.assets?.[sym];
          const opp = snapshot?.opportunities?.[sym];
          const isActive = sym === selectedSymbol;
          const eligible = Boolean(opp?.alertEligible);
          const dir = eligible ? opp.direction : 'FLAT';
          const overnight = opp?.overnightSharpLean;
          return (
            <button
              type="button"
              key={sym}
              className={`ticker-tile ${isActive ? 'active' : ''}`}
              onClick={() => handleSelectSymbol(sym)}
            >
              <div className="ticker-top">
                <span className="ticker-symbol">{sym}</span>
                <span
                  className={`badge ${
                    dir === 'UP'
                      ? 'badge-bull'
                      : dir === 'DOWN'
                      ? 'badge-bear'
                      : overnight
                      ? 'badge-amber'
                      : 'badge-neutral'
                  }`}
                >
                  {dir === 'UP'
                    ? `LONG ${opp.confidence}%`
                    : dir === 'DOWN'
                    ? `SHORT ${opp.confidence}%`
                    : overnight
                    ? `SHARPS ${overnight.side}`
                    : 'FLAT'}
                </span>
              </div>
              <div className="ticker-price-row mono">
                <span className="ticker-price">{fmtPrice(a?.price)}</span>
                <span
                  className={`ticker-change ${
                    (a?.changePct ?? 0) >= 0 ? 'text-bull' : 'text-bear'
                  }`}
                >
                  {(a?.changePct ?? 0) >= 0 ? '+' : ''}
                  {(a?.changePct ?? 0).toFixed(2)}%
                </span>
              </div>
              <div className="ticker-bottom">
                <span>{a?.assetClass || '—'}</span>
                <span>{a?.marketState || 'Loading'}</span>
              </div>
            </button>
          );
        })}
      </section>

      {currentAsset ? (
        <main className="desk-grid">
          <div className="left-col">
            <PriceChart
              asset={currentAsset}
              opportunity={currentOpp}
              customSetup={activeSetup}
            />
            <SharpFlowPanel asset={currentAsset} opportunity={currentOpp} />
            <WhaleAndBook asset={currentAsset} opportunity={currentOpp} />
            <NewsFeed asset={currentAsset} />
          </div>
          <div className="right-col">
            <SetupPanel
              asset={currentAsset}
              opportunity={currentOpp}
              wager={wager}
              setWager={setWager}
              leverageOverride={leverageOverride}
              setLeverageOverride={setLeverageOverride}
              targetOverride={targetOverride}
              setTargetOverride={setTargetOverride}
              stopOverride={stopOverride}
              setStopOverride={setStopOverride}
              activeSetup={activeSetup}
              onLogPaperTrade={handleLogPaperTrade}
            />
            <DeskBriefPanel
              asset={currentAsset}
              briefEngines={snapshot?.briefEngines}
              wager={wager}
              leverage={leverageOverride ?? currentOpp?.setup?.leverage ?? 15}
            />
          </div>
        </main>
      ) : (
        <div className="section-block empty-state">Connecting to live streams...</div>
      )}

      <MarketRadarPanel
        marketRadar={snapshot?.marketRadar}
        briefEngines={snapshot?.briefEngines}
        onSelectSymbol={handleSelectSymbol}
      />

      <PaperJournal
        trades={trades}
        assets={snapshot?.assets}
        onCloseTrade={handleCloseTrade}
        onClearTrades={() => setTrades([])}
      />
    </div>
  );
}
