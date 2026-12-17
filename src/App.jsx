import React, { useEffect, useMemo, useState } from 'react';
import PriceChart from './components/PriceChart';
import WhaleAndBook from './components/WhaleAndBook';
import SetupPanel from './components/SetupPanel';
import DeskBriefPanel from './components/DeskBriefPanel';
import NewsFeed from './components/NewsFeed';
import PaperJournal, { computeLivePaperPnl } from './components/PaperJournal';
import { calculatePosition, fmtPrice } from './utils/format';

const TICKER_ORDER = ['NVDA', 'TSLA', 'SOL', 'BTC', 'XAU/USD'];
const JOURNAL_STORAGE_KEY = 'moon_trade_desk_paper_trades_v1';

export default function App() {
  const [snapshot, setSnapshot] = useState(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [selectedSymbol, setSelectedSymbol] = useState('BTC');
  const [wager, setWager] = useState(100);
  const [leverageOverride, setLeverageOverride] = useState(null);
  const [nyClock, setNyClock] = useState('');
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

  const activeSetup = useMemo(() => {
    if (!currentAsset?.price || !currentOpp?.setup) return null;
    const dir =
      currentOpp.direction === 'STAND_ASIDE'
        ? currentOpp.previewDirection
        : currentOpp.direction;
    const lev = leverageOverride ?? currentOpp.setup.leverage;
    return calculatePosition({
      entryPrice: currentAsset.price,
      direction: dir,
      wagerUsd: wager,
      leverage: lev,
      stopMovePct: currentOpp.setup.stopMovePct,
      targetMovePct: currentOpp.setup.targetMovePct,
    });
  }, [currentAsset?.price, currentOpp, wager, leverageOverride]);

  const handleSelectSymbol = (sym) => {
    setSelectedSymbol(sym);
    setLeverageOverride(null);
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
          <span className="meta-item">
            <span className={`pulse-dot ${wsConnected ? '' : 'offline'}`} />
            {wsConnected
              ? `${snapshot?.cryptoProvider === 'coinbase' ? 'Coinbase' : 'Binance'} + Yahoo`
              : 'Reconnecting'}
          </span>
        </div>
      </header>

      <section className="ticker-strip">
        {TICKER_ORDER.map((sym) => {
          const a = snapshot?.assets?.[sym];
          const opp = snapshot?.opportunities?.[sym];
          const isActive = sym === selectedSymbol;
          const dir = opp?.direction || 'STAND_ASIDE';
          const strong = dir !== 'STAND_ASIDE' && (opp?.confidence ?? 0) >= 55;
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
                    strong && dir === 'UP'
                      ? 'badge-bull'
                      : strong && dir === 'DOWN'
                      ? 'badge-bear'
                      : 'badge-neutral'
                  }`}
                >
                  {dir === 'STAND_ASIDE' ? 'Wait' : `${dir} ${opp?.confidence ?? 0}%`}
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

      <PaperJournal
        trades={trades}
        assets={snapshot?.assets}
        onCloseTrade={handleCloseTrade}
        onClearTrades={() => setTrades([])}
      />
    </div>
  );
}
