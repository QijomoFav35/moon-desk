import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, BellOff, Moon, Send, SlidersHorizontal, Sun, X } from 'lucide-react';
import Terminal from './components/Terminal';
import { decisions, quality } from '../shared/risk';
import { portfolio } from '../shared/analytics';
import { computeLivePaperPnl } from './components/PaperJournal';
import ReceiptBanner from './components/ReceiptBanner';
import TrackRecordPage from './components/TrackRecordPage';
import HowItWorksPage from './components/HowItWorksPage';
import TrendsPage from './components/TrendsPage';
import AlertLogPage from './components/AlertLogPage';
import FastMoneyPage from './components/FastMoneyPage';
import OpportunityFeed from './components/OpportunityFeed';
import OnboardingModal from './components/OnboardingModal';
import { fmtPrice, fmtUsd } from './utils/format';
import { getExchangeLabel } from './utils/exchanges';
import {
  fireBrowserNotification,
  playDeskChime,
  requestAlertPermission,
} from './utils/alerts';

const TICKER_ORDER = [
  'BTC',
  'ETH',
  'SOL',
  'XRP',
  'NVDA',
  'PLTR',
  'AMD',
  'META',
  'TSLA',
  'XAU/USD',
  'XAG/USD',
];
const JOURNAL_STORAGE_KEY = 'moon_trade_desk_paper_trades_v1';
const SNAPSHOT_CACHE_KEY = 'moon_desk_snapshot_cache_v1';
const PREFS_STORAGE_KEY = 'moon_desk_prefs_v1';
const ALERT_COOLDOWN_MS = 5 * 60 * 1000;

const DEFAULT_PREFS = {
  assets: TICKER_ORDER,
  riskPct: 1,
  accountSize: 1000,
  exchange: 'moon',
  theme: 'dark',
  proMode: false,
  onboarded: false,
};

function getOneWordMood(fgVal) {
  if (fgVal == null) return 'Neutral';
  if (fgVal <= 25) return 'Fearful';
  if (fgVal <= 44) return 'Cautious';
  if (fgVal <= 56) return 'Neutral';
  if (fgVal <= 74) return 'Optimistic';
  return 'Greedy';
}

export default function App() {
  const [route, setRoute] = useState(() => window.location.pathname || '/');
  const [prefs, setPrefs] = useState(() => {
    try {
      const saved = localStorage.getItem(PREFS_STORAGE_KEY);
      return saved ? { ...DEFAULT_PREFS, ...JSON.parse(saved) } : DEFAULT_PREFS;
    } catch {
      return DEFAULT_PREFS;
    }
  });
  const [clientMs, setNowMs] = useState(() => Date.now());
  const [snapshot, setSnapshot] = useState(() => {
    try {
      const cached = sessionStorage.getItem(SNAPSHOT_CACHE_KEY);
      if (!cached) return null;
      const saved = JSON.parse(cached);
      return Date.now() - saved.receivedOnClient < 90000 && saved.receivedOnClient <= Date.now() ? saved : null;
    } catch {
      return null;
    }
  });
  const nowMs = snapshot?.receivedOnClient
    ? snapshot.ts + Math.max(0,clientMs - snapshot.receivedOnClient)
    : clientMs;
  const [wsConnected, setWsConnected] = useState(false);
  const [selectedSymbol, setSelectedSymbol] = useState(() =>
    new URLSearchParams(location.search).get('market') || prefs.symbol || 'BTC');
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [activeAlert, setActiveAlert] = useState(null);
  const [receipt, setReceipt] = useState(null);
  useEffect(() => {
    if (!receipt) return;
    const timer = setTimeout(()=>setReceipt(null),6000);
    return ()=>clearTimeout(timer);
  },[receipt]);
  const [tgStatus, setTgStatus] = useState(null);
  const [showPrefsModal, setShowPrefsModal] = useState(false);
  const [nyClock, setNyClock] = useState('');
  const alertedSetupIdsRef = useRef(new Set());

  const [trades, setTrades] = useState(() => {
    try {
      const saved = localStorage.getItem(JOURNAL_STORAGE_KEY);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    const onPop = () => setRoute(window.location.pathname || '/');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = (to) => {
    if (window.location.pathname !== to) {
      window.history.pushState({}, '', to);
    }
    setRoute(to);
    window.scrollTo(0, 0);
  };

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', prefs.theme || 'dark');
    try {
      localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // ignore
    }
  }, [prefs]);

  useEffect(() => {
    const tick = () => {
      setNowMs(Date.now());
      try {
        setNyClock(
          new Date(Date.now() + (snapshot?.assets?.BTC?.clockOffsetMs || 0) + (snapshot?.ts - snapshot?.receivedOnClient || 0)).toLocaleTimeString('en-US', {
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
  }, [snapshot?.assets?.BTC?.clockOffsetMs, Boolean(snapshot?.receivedOnClient)]);

  useEffect(() => {
    const onStorage = e => {
      if (e.key !== JOURNAL_STORAGE_KEY || !e.newValue) return;
      try {
        const next = JSON.parse(e.newValue);
        if (Array.isArray(next)) setTrades(next);
      } catch { /* Ignore malformed storage events. */ }
    };
    window.addEventListener('storage',onStorage);
    return ()=>window.removeEventListener('storage',onStorage);
  },[]);

  useEffect(() => {
    try {
      const serialized = JSON.stringify(trades);
      if (localStorage.getItem(JOURNAL_STORAGE_KEY) !== serialized) {
        localStorage.setItem(JOURNAL_STORAGE_KEY,serialized);
      }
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
    let lastWsMsgTs = Date.now();

    const fetchLatestSnapshot = () => {
      fetch('/api/snapshot', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (alive && d) setSnapshot(old => old?.ts > d.ts ? old : {...d,receivedOnClient:Date.now()});
        })
        .catch(() => {});
    };

    const connect = () => {
      if (!alive) return;
      clearTimeout(reconnectTimer);
      try {
        if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
          ws.close();
        }
      } catch {
        // ignore
      }
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onopen = () => {
        if (!alive) return;
        lastWsMsgTs = Date.now();
        setWsConnected(true);
      };
      ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(ev.data);
          lastWsMsgTs = Date.now();
          if (alive) setSnapshot(old => old?.ts > parsed.ts ? old : {...parsed,receivedOnClient:Date.now()});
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

    // Initial load + live WebSocket
    fetchLatestSnapshot();
    connect();

    // Background auto-refresh safety net (every 15s) + silent-WS stall watchdog
    const bgRefreshId = setInterval(() => {
      if (!alive) return;
      fetchLatestSnapshot();
      if (Date.now() - lastWsMsgTs > 15000) {
        connect();
      }
    }, 15000);

    // Instant refresh when user switches back to tab, wakes device, or regains network
    const handleWake = () => {
      if (!alive) return;
      if (document.visibilityState === 'visible') {
        fetchLatestSnapshot();
        if (!ws || ws.readyState !== WebSocket.OPEN || Date.now() - lastWsMsgTs > 10000) {
          connect();
        }
      }
    };

    document.addEventListener('visibilitychange', handleWake);
    window.addEventListener('focus', handleWake);
    window.addEventListener('online', handleWake);

    return () => {
      alive = false;
      clearTimeout(reconnectTimer);
      clearInterval(bgRefreshId);
      document.removeEventListener('visibilitychange', handleWake);
      window.removeEventListener('focus', handleWake);
      window.removeEventListener('online', handleWake);
      if (ws) ws.close();
    };
  }, []);

  const book = useMemo(()=>portfolio(trades, snapshot?.assets, prefs.accountSize, nowMs), [trades,snapshot,prefs.accountSize,nowMs]);
  const rows = useMemo(()=>decisions(snapshot,nowMs,prefs,book.available,book)
    .filter(r=>prefs.assets.includes(r.symbol)),[snapshot,nowMs,prefs,book]);
  const confirmed = rows.filter(r=>r.status==='Confirmed').map(r=>r.signal);
  useEffect(() => {
    if (!alertsEnabled || !Array.isArray(snapshot?.setups)) return;
    const followed = new Set(prefs.assets || TICKER_ORDER);

    for (const s of confirmed) {
      if (!followed.has(s.asset)) continue;
      if (s.direction !== 'long' && s.direction !== 'short') continue;
      if (s.confidence !== 'high') continue;
      if (alertedSetupIdsRef.current.has(s.id)) continue;

      alertedSetupIdsRef.current.add(s.id);
      const dirLabel = s.direction === 'long' ? 'Long' : 'Short';
      const msg = `${s.asset} ${dirLabel} (Confirmed) — Entry ${fmtPrice(s.entry)}, Stop ${fmtPrice(s.stop)}, Target ${fmtPrice(s.target)}`;
      playDeskChime('signal');
      fireBrowserNotification(`Moon Desk: ${s.asset} ${dirLabel}`, `${s.reason} (${msg})`);
      setActiveAlert({ id:s.id, sym: s.asset, msg, ts: Date.now() });
      break;
    }
  }, [alertsEnabled, rows]);

  // Auto-settle open paper trades on TP, SL, or Bust
  useEffect(() => {
    if (!snapshot?.assets) return;
    setTrades((prev) => {
      let changed = false;
      const next = prev.map((t) => {
        if (t.status !== 'OPEN') return t;
        const livePrice = snapshot.assets[t.symbol]?.price;
        if (!livePrice || ['stale','missing','clock skew'].includes(quality(snapshot.assets[t.symbol],nowMs))) return t;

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



  const handleSelectSymbol = (sym) => {
    if (sym) setSelectedSymbol(sym);
  };

  const handleToggleAlerts = async () => {
    if (!alertsEnabled) {
      await requestAlertPermission();
      if (Array.isArray(snapshot?.setups)) {
        for (const s of snapshot.setups) alertedSetupIdsRef.current.add(s.id);
      }
      playDeskChime('signal');
      setAlertsEnabled(true);
    } else {
      setAlertsEnabled(false);
    }
  };

  const handleLogPaperTrade = (selectedSymbol,activeSetup) => {
    const row = rows.find(r=>r.symbol===selectedSymbol);
    if (row?.status !== 'Confirmed' || !activeSetup.allowed || activeSetup !== row.plan) return;
    const dir = activeSetup.direction === 'long' ? 'UP' : 'DOWN';
    const newTrade = {
      id: `${selectedSymbol}-${Date.now()}`,
      symbol: selectedSymbol,
      direction: dir,
      wagerUsd: activeSetup.wagerUsd,
      leverage: activeSetup.leverage,
      entryPrice: activeSetup.entry,
      maxLoss: activeSetup.netLossUsd,
      slippageBps: activeSetup.slippageBps,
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
      detail: `Entry ${fmtPrice(activeSetup.entry)} · TP ${fmtPrice(activeSetup.autoProfitPrice)} · SL ${fmtPrice(activeSetup.autoLossPrice)}`,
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
  const moodWord = getOneWordMood(fg?.fearGreedValue);
  const updatedSecAgo = snapshot?.ts
    ? Math.max(0, Math.floor((nowMs - snapshot.ts) / 1000))
    : null;

  return (
    <div className="desk-shell">
      <header className="desk-header">
        <div className="desk-brand">
          <button
            type="button"
            className="brand-link"
            onClick={() => navigate('/')}
          >
            <h1>Moon Desk</h1>
          </button>
          <span className="mood-pill">
            <span className={`pulse-dot ${wsConnected ? '' : 'offline'}`} />
            {moodWord}
          </span>
          <span className="updated-ago mono">
            {updatedSecAgo != null ? `Snapshot ${updatedSecAgo}s ago` : 'connecting...'}
          </span>
        </div>
        <div className="header-meta mono">
          {prefs.proMode && nyClock && <span className="meta-item">NY {nyClock} ET</span>}
          {prefs.proMode && snapshot?.benchmarks?.QQQ?.price != null && (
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
          {prefs.proMode && snapshot?.benchmarks?.DXY?.price != null && (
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
          {prefs.proMode && snapshot?.telegram?.configured && (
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
            title="Notify on new high-confidence setups"
          >
            {alertsEnabled ? (
              <>
                <Bell size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
                Alerts on
              </>
            ) : (
              <>
                <BellOff size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
                Alerts
              </>
            )}
          </button>
          <button
            type="button"
            className={`btn-sm ${route === '/fast-money' ? 'alert-active' : ''}`}
            onClick={() => navigate(route === '/fast-money' ? '/' : '/fast-money')}
          >
            Fast Money
          </button>
          <button
            type="button"
            className={`btn-sm ${route === '/alerts' ? 'alert-active' : ''}`}
            onClick={() => navigate(route === '/alerts' ? '/' : '/alerts')}
          >
            Alert Log
          </button>
          <button
            type="button"
            className={`btn-sm ${route === '/trends' ? 'alert-active' : ''}`}
            onClick={() => navigate(route === '/trends' ? '/' : '/trends')}
          >
            Trends
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() => setShowPrefsModal(true)}
            title="Choose followed markets, risk %, and exchange"
          >
            <SlidersHorizontal size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
            Prefs
          </button>
          <button
            type="button"
            className={`btn-sm ${prefs.proMode ? 'alert-active' : ''}`}
            onClick={() => setPrefs((p) => ({ ...p, proMode: !p.proMode }))}
          >
            {prefs.proMode ? 'Simple view' : 'Pro mode'}
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() =>
              setPrefs((p) => ({ ...p, theme: p.theme === 'dark' ? 'light' : 'dark' }))
            }
            aria-label="Toggle light or dark mode"
          >
            {prefs.theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
          </button>
        </div>
      </header>

      {route === '/track-record' ? (
        <TrackRecordPage onBack={() => navigate('/')} />
      ) : route === '/fast-money' ? (
        <FastMoneyPage fastMoney={snapshot?.fastMoney} onBack={() => navigate('/')} />
      ) : route === '/alerts' ? (
        <AlertLogPage onBack={() => navigate('/')} />
      ) : route === '/trends' ? (
        <TrendsPage onBack={() => navigate('/')} />
      ) : route === '/how-it-works' ? (
        <HowItWorksPage
          onBack={() => navigate('/')}
          onOpenTrackRecord={() => navigate('/track-record')}
        />
      ) : !prefs.proMode ? (
        <>
          <ReceiptBanner receipt={receipt} onDismiss={() => setReceipt(null)} />
          <OpportunityFeed
            rows={rows}
            setups={[...confirmed,...(snapshot?.setups||[]).filter(s=>s.direction==='avoid')]}
            assets={snapshot?.assets}
            opportunities={snapshot?.opportunities}
            upcomingEvents={snapshot?.upcomingEvents || []}
            upcomingCatalysts={snapshot?.upcomingCatalysts || []}
            catalystPulse={snapshot?.catalystPulse || null}

            benchmarks={snapshot?.benchmarks || null}
            optionsFlow={snapshot?.optionsFlow || null}
            preMarketBrief={snapshot?.preMarketBrief || null}
            preMove={snapshot?.preMove || null}
            scalps={snapshot?.scalps || null}
            myTrades={snapshot?.myTrades || null}
            prefs={prefs}
            nowMs={nowMs}
            loading={!snapshot}
            stale={Boolean(snapshot?.stale)}
            onEditPrefs={() => setShowPrefsModal(true)}
            onTrackTrade={async (setup, sizing) => {
              try {
                const res = await fetch('/api/my-trades', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    setupId: setup.id,
                    asset: setup.asset,
                    direction: setup.direction,
                    entry: setup.entry,
                    stop: setup.stop,
                    target: setup.target,
                    leverage: sizing.leverage,
                    wagerUsd: sizing.wagerUsd,
                  }),
                });
                const json = await res.json();
                if (json?.ok && json.summary) {
                  setSnapshot((prev) => (prev ? { ...prev, myTrades: json.summary } : prev));
                  setReceipt({
                    title: 'Trade Tracked',
                    summary: `${setup.asset} ${setup.direction.toUpperCase()} @ ${fmtPrice(setup.entry)}`,
                    detail: `Watching Target ${fmtPrice(setup.target)}, Stop ${fmtPrice(setup.stop)}, and flow flips`,
                  });
                }
              } catch {
                // ignore
              }
            }}
            onCloseMyTrade={async (id) => {
              try {
                const res = await fetch(`/api/my-trades/${encodeURIComponent(id)}/close`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                });
                const json = await res.json();
                if (json?.ok && json.summary) {
                  setSnapshot((prev) => (prev ? { ...prev, myTrades: json.summary } : prev));
                }
              } catch {
                // ignore
              }
            }}
            onOpenPro={(sym) => {
              handleSelectSymbol(sym);
              setPrefs((p) => ({ ...p, proMode: true, workspace:'Markets',symbol:sym }));
            }}
          />
        </>
      ) : (
        <>
          <ReceiptBanner receipt={receipt} onDismiss={() => setReceipt(null)} />

          {activeAlert && confirmed.some(s=>s.id===activeAlert.id) && (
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

          <Terminal rows={rows} snapshot={snapshot} book={book} selected={selectedSymbol}
            select={handleSelectSymbol} now={nowMs} prefs={prefs} update={setPrefs}
            log={handleLogPaperTrade} journal={{trades,assets:snapshot?.assets,
              onCloseTrade:handleCloseTrade,onClearTrades:()=>setTrades([])}}/>
        </>
      )}

      {(!prefs.onboarded || showPrefsModal) && route === '/' && (
        <OnboardingModal
          prefs={prefs}
          isFirstVisit={!prefs.onboarded}
          onClose={() => setShowPrefsModal(false)}
          onSave={(next) => {
            setPrefs((p) => ({ ...p, ...next }));
            setShowPrefsModal(false);
            setReceipt({
              title: 'Preferences Saved',
              summary:
                next.assets.length > 6
                  ? `Following ${next.assets.length} markets`
                  : `Following ${next.assets.join(', ')}`,
              detail: `${next.riskPct}% risk on $${Number(next.accountSize).toLocaleString()} · ${getExchangeLabel(next.exchange)}`,
            });
          }}
        />
      )}

      <footer className="desk-footer">
        <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="footer-link"
            onClick={() => navigate('/alerts')}
          >
            Alert Log
          </button>
          <button
            type="button"
            className="footer-link"
            onClick={() => navigate('/trends')}
          >
            Trends
          </button>
          <button
            type="button"
            className="footer-link"
            onClick={() => navigate('/track-record')}
          >
            Track record
          </button>
          <button
            type="button"
            className="footer-link"
            onClick={() => navigate('/how-it-works')}
          >
            How it works
          </button>
        </div>
        <span className="text-muted">
          Not financial advice. Setups can and do lose money.
        </span>
      </footer>
    </div>
  );
}
