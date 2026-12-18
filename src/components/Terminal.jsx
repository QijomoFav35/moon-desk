import React, { useEffect, useRef, useState } from 'react';
import { fmtUsd as usd, fmtPrice as px } from '../utils/format';
import { sizePlan, evaluatePortfolioRisk } from '../../shared/risk';
import {
  correlation,
  study,
  strategyLifecycle,
  bootstrapStats,
  portfolioVaR,
  inverseVolWeights,
  capacityModel,
  transactionCostAttribution,
} from '../../shared/analytics';
import PriceChart from './PriceChart';
import SharpFlowPanel from './SharpFlowPanel';
import WhaleAndBook from './WhaleAndBook';
import NewsFeed from './NewsFeed';
import DeskBriefPanel from './DeskBriefPanel';
import MarketRadarPanel from './MarketRadarPanel';
import PaperJournal from './PaperJournal';

const fixed = (n) => (Number.isFinite(n) ? n.toFixed(2) : '—');
const rank = ['Confirmed', 'Forming', 'Waiting', 'Blocked'];
const PATTERN_LABELS = {
  liquidity_sweep: 'Liquidity Sweep',
  bos: 'Break of Structure',
  double_top_bottom: 'Double Top / Bottom',
  range_flag_breakout: 'Range / Flag Breakout',
};
const formatPattern = (p) => PATTERN_LABELS[p] || p || '—';
const formatAgeShort = (ms) => {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const m = Math.floor(ms / 60000);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
};
function Facts({ items }) {
  return (
    <dl className="facts">
      {Object.entries(items).map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}
function Age({ time, now }) {
  if (time > now + 5000) return 'Clock skew';
  return time ? Math.max(0, Math.floor((now - time) / 1000)) + 's' : 'Unknown';
}

export function Scanner({ rows, select, selected }) {
  const [key, sort] = useState('status');
  const [reverse, flip] = useState(false);
  const cols = {
    symbol: 'Market',
    status: 'State',
    bias: 'Bias',
    price: 'Last',
    move: 'Change',
    trigDelta: 'Trigger Δ',
    passed: 'Checks',
    rr: 'Net R:R',
    flowLabel: 'Flow',
    ageMs: 'Age',
    blocker: 'Blocker',
  };
  const data = rows.map((r) => {
    const tel = r.asset?.signalTelemetry;
    const hlLean = r.asset?.hyperliquid?.sharpLeanPct || 0;
    const flowAligned =
      (r.bias === 'long' && hlLean >= 18) || (r.bias === 'short' && hlLean <= -18);
    const flowOpposed =
      (r.bias === 'long' && hlLean <= -18) || (r.bias === 'short' && hlLean >= 18);
    const flowLabel = flowAligned ? 'Aligned' : flowOpposed ? 'Opposed' : Math.abs(hlLean) >= 18 ? 'Mixed' : 'Neutral';
    const blocker =
      r.status === 'Blocked'
        ? r.reason || 'Restricted'
        : r.status === 'Forming'
        ? tel?.hasConflict
          ? 'Conflict'
          : '5m close'
        : r.status === 'Waiting'
        ? 'No trigger'
        : 'Eligible';
    return {
      ...r,
      price: r.asset.price,
      move: r.asset.changePct,
      trigDelta: tel?.triggerDistancePct ?? null,
      rr: r.plan?.netRR,
      flowLabel,
      ageMs: tel?.ageMs ?? 0,
      blocker,
    };
  });
  const value = (r) => (key === 'status' ? rank.indexOf(r.status) : (r[key] ?? ''));
  data.sort(
    (a, b) =>
      (reverse ? -1 : 1) *
        (typeof value(a) === 'number' && typeof value(b) === 'number'
          ? value(a) - value(b)
          : String(value(a)).localeCompare(String(value(b)), 'en', { numeric: true })) ||
      b.passed - a.passed,
  );
  return (
    <div className="scanner-wrap">
      <div className="scanner desktop-scanner">
        <table>
          <thead>
            <tr>
              {Object.entries(cols).map(([k, label]) => (
                <th key={k}>
                  <button
                    onClick={() => {
                      flip(k === key ? !reverse : false);
                      sort(k);
                    }}
                  >
                    {label}
                    {k === key && (reverse ? ' ↓' : ' ↑')}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.map((r) => (
              <tr
                key={r.symbol}
                className={selected === r.symbol ? 'selected-row' : ''}
                onClick={() => select(r.symbol)}
              >
                <td>
                  <button type="button">{r.symbol}</button>
                </td>
                <td className={'state ' + r.status}>{r.status}</td>
                <td>{r.bias}</td>
                <td>{px(r.price)}</td>
                <td className={r.move < 0 ? 'text-bear' : 'text-bull'}>
                  {r.price ? fixed(r.move) + '%' : '—'}
                </td>
                <td>{r.trigDelta != null ? r.trigDelta.toFixed(2) + '%' : '—'}</td>
                <td>
                  {r.passed}/{r.gates.length}
                </td>
                <td className={r.status === 'Blocked' ? 'dimmed-rr' : ''}>
                  {r.status === 'Blocked' ? '—' : fixed(r.rr)}
                </td>
                <td>{r.flowLabel}</td>
                <td>{formatAgeShort(r.ageMs)}</td>
                <td className="blocker-cell" title={r.blocker}>
                  {r.blocker.length > 26 ? r.blocker.slice(0, 26) + '…' : r.blocker}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* P1: Dedicated Zero-Horizontal-Scroll Mobile Opportunity Cards (<= 720px) */}
      <div className="mobile-scanner-cards">
        {data.map((r) => (
          <button
            type="button"
            key={'m-' + r.symbol}
            className={`mobile-opp-row ${selected === r.symbol ? 'selected-row' : ''}`}
            onClick={() => select(r.symbol)}
          >
            <div className="mobile-opp-top">
              <div className="mobile-opp-left">
                <strong>{r.symbol}</strong>
                <span className={'state ' + r.status}>{r.status}</span>
              </div>
              <div className="mobile-opp-right mono">
                <span>{px(r.price)}</span>
                <span className={r.move < 0 ? 'text-bear' : 'text-bull'}>
                  {r.price ? (r.move >= 0 ? '+' : '') + fixed(r.move) + '%' : '—'}
                </span>
              </div>
            </div>
            <div className="mobile-opp-meta mono">
              <span>{String(r.bias).toUpperCase()}</span>
              <span>
                {r.passed}/{r.gates.length} checks
              </span>
              <span className={r.status === 'Blocked' ? 'dimmed-rr' : ''}>
                {r.status === 'Blocked' ? 'Blocked' : r.rr ? fixed(r.rr) + 'R' : '—'}
              </span>
              <span>{r.blocker.length > 22 ? r.blocker.slice(0, 22) + '…' : r.blocker}</span>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

function Research({ performance, bps }) {
  const [rules, saveRules] = useState([]);
  const [funnel, saveFunnel] = useState(null);
  const [records, set] = useState(null);
  const [error, fail] = useState(false);
  const [id, pick] = useState('');
  const [pattern, filter] = useState('');
  const [regime, byRegime] = useState('');
  const [step, seek] = useState(null);
  const [revision, reload] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    fail(false);
    fetch('/api/v2/status', { signal: ctrl.signal })
      .then((r) => r.json())
      .then((d) => {
        saveRules(d.enabledSetups || []);
        if (d.funnel) saveFunnel(d.funnel);
      })
      .catch(() => saveRules([]));
    fetch('/api/track-record', { signal: ctrl.signal })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((r) => {
        set(r.setups);
        if (r.funnel) saveFunnel(r.funnel);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) fail(true);
      });
    return () => ctrl.abort();
  }, [revision]);
  const list = (records || []).filter(
    (r) => (!pattern || r.evidence?.pattern === pattern) && (!regime || r.evidence?.regime === regime),
  );
  const record = list.find((r) => r.id === id) || list[0];
  const sample = study(list, bps);
  const evidence = record?.evidence;
  const bars = evidence?.bars || [];
  const series = bars.slice(0, step ?? bars.length);
  const high = Math.max(...series.map((b) => b.high)),
    low = Math.min(...series.map((b) => b.low));
  return (
    <section className="pane">
      <div className="tools">
        <h2>{performance ? 'Forward performance' : 'Decision replay'}</h2>
        <select
          aria-label="Strategy"
          value={pattern}
          onChange={(e) => {
            filter(e.target.value);
            seek(null);
          }}
        >
          <option value="">All strategies</option>
          {[...new Set(records?.map((r) => r.evidence?.pattern).filter(Boolean))].map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <select
          aria-label="Four-hour regime"
          value={regime}
          onChange={(e) => {
            byRegime(e.target.value);
            seek(null);
          }}
        >
          <option value="">All 4h regimes</option>
          {[...new Set(records?.map((r) => r.evidence?.regime).filter(Boolean))].map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
        <button onClick={() => reload(revision + 1)}>Refresh</button>
      </div>
      {!performance && rules.length > 0 && (
        <details open>
          <summary>Configured strategy samples · {rules.length}</summary>
          <p>
            Historical selection results. Revalidate after changes to bar timing or fees. These samples
            are separate from forward performance.
          </p>
          <div className="scanner">
            <table>
              <thead>
                <tr>
                  {[
                    'Asset',
                    'Window',
                    'Pattern',
                    'Lifecycle',
                    'Train n',
                    'Holdout n',
                    'OOS Mean R',
                    'Drawdown R',
                  ].map((v, i) => (
                    <th key={i}>{v}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rules.map((r) => {
                  const lc = strategyLifecycle(r);
                  return (
                    <tr key={r.asset + r.timeframe + r.pattern}>
                      <td>{r.asset}</td>
                      <td>{r.timeframe}</td>
                      <td>{formatPattern(r.pattern)}</td>
                      <td className={lc.color === 'bull' ? 'text-bull' : lc.color === 'bear' ? 'text-bear' : 'text-amber'}>
                        {lc.label}
                      </td>
                      <td>{r.inSample?.trades}</td>
                      <td>{r.outOfSample?.trades}</td>
                      <td>{fixed(r.outOfSample?.avgR)}</td>
                      <td>{fixed(r.outOfSample?.maxDrawdownR)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {performance && funnel && (
        <details open>
          <summary>Diagnostic Publication Funnel (Live Engine)</summary>
          <Facts
            items={{
              'Markets evaluated': funnel.marketsEvaluated,
              'Patterns detected': funnel.patternsDetected,
              'Historical qualified': funnel.historicalQualified,
              'Positioning / news confirmed': funnel.positioningOrNewsConfirmed,
              'Data quality passed': funnel.dataQualityPassed,
              'Risk approved': funnel.riskApproved,
              'Signals published': funnel.signalsPublished,
              'Outcomes evaluated': funnel.outcomesEvaluated,
            }}
          />
          {funnel.rejections?.length > 0 && (
            <div style={{ marginTop: 8 }}>
              {funnel.rejections.map((rej, idx) => (
                <p key={rej.asset + idx} className="mono" style={{ fontSize: 12 }}>
                  <strong>{rej.asset}</strong> · {rej.reason}
                </p>
              ))}
            </div>
          )}
        </details>
      )}
      {error ? (
        <p role="alert">Record unavailable. Retry refresh.</p>
      ) : !records ? (
        <p>Loading observations…</p>
      ) : !record ? (
        <p>
          No published decisions in this sample. Statistics require resolved observations with recorded
          costs.
        </p>
      ) : performance ? (
        <>
          <Facts
            items={{
              Published: list.length,
              'Priced with costs': sample.n,
              'Mean net R': fixed(sample.mean),
              'Profit factor': fixed(sample.factor),
              'Drawdown · R': fixed(sample.dd),
              'Sharpe · trade': fixed(sample.sharpe),
              'Sortino · trade': fixed(sample.sortino),
              '95% mean ± R': fixed(sample.interval),
              'Mean +10 bps cost': fixed(study(list, bps + 10).mean),
            }}
          />
          <p>
            Equal risk per decision. Ratios use individual trades, zero hurdle, no annualization.
            Approximate interval assumes independent observations and requires 30 trades. Missing prices
            and legacy records without leverage are excluded.
          </p>
        </>
      ) : (
        <>
          <select
            aria-label="Decision"
            value={record.id}
            onChange={(e) => {
              pick(e.target.value);
              seek(null);
            }}
          >
            {list.map((r) => (
              <option key={r.id} value={r.id}>
                {r.asset} · {r.direction} · {r.createdAt}
              </option>
            ))}
          </select>
          <p>{record.reason}</p>
          <Facts
            items={{
              Version: evidence?.version,
              Entry: px(record.entry),
              Stop: px(record.stop),
              Target: px(record.target),
              'Tracked long': usd(evidence?.positioning?.long),
              'Tracked short': usd(evidence?.positioning?.short),
              'OOS count': evidence?.backtest?.oosTrades,
              'OOS mean R': evidence?.backtest?.expectancyR,
            }}
          />
          {series.length ? (
            <>
              <p>
                Snapshot captured {new Date(evidence.capturedAt).toISOString()} · last bar may be partial
              </p>
              <svg viewBox="0 0 720 140" role="img" aria-label="Closing prices available at capture">
                <polyline
                  stroke="var(--accent)"
                  strokeWidth="2"
                  fill="none"
                  points={series
                    .map(
                      (b, i) =>
                        (i * 718) / Math.max(1, bars.length - 1) +
                        ',' +
                        (135 - (130 * (b.close - low)) / (high - low || 1)),
                    )
                    .join(' ')}
                />
              </svg>
              <input
                type="range"
                aria-label="Replay bars"
                min="1"
                max={bars.length}
                value={series.length}
                onChange={(e) => seek(+e.target.value)}
              />
              <p>
                {new Date(series.at(-1).ts).toISOString()} · {px(series.at(-1).close)}
              </p>
              {evidence.gates?.map((g) => (
                <p key={g.id}>
                  {g.pass ? 'Pass' : 'Fail'} · {g.label}
                </p>
              ))}
            </>
          ) : (
            <p>No snapshot stored for this decision.</p>
          )}
          <details key={record.id}>
            <summary>Reveal outcome</summary>
            <p>
              {record.status} · Exit {px(record.exitPrice)} · Gross {fixed(record.returnPct)}% · Net{' '}
              {fixed(evidence?.netPct)}%{' '}
              {evidence?.ambiguous && '· Both levels touched, stop assumed first'}
            </p>
          </details>
        </>
      )}
    </section>
  );
}

export default function Terminal({
  rows,
  snapshot,
  prefs,
  update,
  selected,
  select,
  book,
  now,
  log,
  journal,
}) {
  const [layoutName, nameLayout] = useState('');
  const [page, go] = useState(prefs.workspace || 'Markets');
  const [tab, show] = useState(prefs.tab || 'Scanner');
  const [scenario, preview] = useState(null);
  const [query, search] = useState('');
  const input = useRef();
  const [shock, stress] = useState(-3);
  const current = rows.find((r) => r.symbol === selected) || rows[0];
  const choose = (sym) => {
    select(sym);
    update((p) => ({ ...p, workspace: 'Markets', symbol: sym }));
    preview(null);
    go('Markets');
    search('');
  };
  useEffect(() => {
    const key = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
      if (e.key === '/' && input.current) {
        e.preventDefault();
        input.current?.focus();
      }
      if (e.key === 'Escape') preview(null);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  if (!current) return <p className="pane">Waiting for market data…</p>;
  const { symbol, asset, signal, status, reason, gates, passed, feed } = current;
  const opp = snapshot.opportunities?.[symbol];
  const valid = status === 'Confirmed';
  const custom = scenario?.symbol === symbol ? scenario : null;
  const plan = custom ? sizePlan(custom, prefs, book.available, custom) : valid ? current.plan : null;
  const cleanQuery = query.replace(/^\/+/, '').trim().toUpperCase();
  const match = rows.filter((r) => r.symbol.includes(cleanQuery));
  const preMoveRows = snapshot.preMove?.rows || [];
  const scalpRows = snapshot.scalps?.rows || [];
  const panes = {
    Scanner: <Scanner rows={rows} select={choose} selected={symbol} />,
    Scalps: (
      <div className="pane">
        <div className="tools" style={{ justifyContent: 'space-between' }}>
          <h3>Moon-Fee-Aware 5m Scalp Scanner</h3>
          <span className="mono" style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
            Hard floor: ≥1.0% target · 0.35%–0.70% stop · ≥1.6 Net R:R after Moon open &amp; gain fees
          </span>
        </div>
        <div className="scanner">
          <table>
            <thead>
              <tr>
                <th>Market</th>
                <th>State</th>
                <th>Pattern</th>
                <th>Entry</th>
                <th>Stop</th>
                <th>Target</th>
                <th>Net R:R</th>
                <th>RSI (14)</th>
                <th>Book</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {scalpRows.map((sc) => (
                <tr
                  key={sc.symbol}
                  className={symbol === sc.symbol ? 'selected-row' : ''}
                  onClick={() => choose(sc.symbol)}
                >
                  <td>
                    <button type="button">{sc.symbol}</button>
                  </td>
                  <td className={sc.qualified ? 'state Confirmed' : ''}>{sc.statusLabel}</td>
                  <td>{sc.setup?.pattern || '—'}</td>
                  <td>{sc.setup ? px(sc.setup.entry) : px(sc.price)}</td>
                  <td className="text-bear">{sc.setup ? px(sc.setup.stop) : '—'}</td>
                  <td className="text-bull">{sc.setup ? px(sc.setup.target) : '—'}</td>
                  <td>{sc.setup ? `${sc.setup.netRR}R` : '—'}</td>
                  <td>{sc.rsi ?? '—'}</td>
                  <td>{sc.bookRatio != null ? `${sc.bookRatio}x` : '—'}</td>
                  <td className="blocker-cell" title={sc.detail}>
                    {sc.detail?.length > 42 ? sc.detail.slice(0, 42) + '…' : sc.detail}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    ),
    'Pre-Move': (
      <div className="pane">
        <div className="tools" style={{ justifyContent: 'space-between' }}>
          <h3>Pre-Move &amp; Stealth Accumulation Radar</h3>
          <span className="mono" style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
            {snapshot.preMove?.isEquityAfterHours
              ? 'US Cash Closed · 24/7 Equity Perps Active'
              : 'Live 4h Positioning, OI Expansion & Volatility Compression'}
          </span>
        </div>
        <div className="scanner">
          <table>
            <thead>
              <tr>
                <th>Market</th>
                <th>Status</th>
                <th>Bias</th>
                <th>Score</th>
                <th>4h Move</th>
                <th>4h OI Δ</th>
                <th>4h Sharp Δ</th>
                <th>Basis</th>
                <th>Coil</th>
                <th>News (4h)</th>
              </tr>
            </thead>
            <tbody>
              {preMoveRows.map((pm) => {
                const absDelta = Math.abs(pm.sharpNetDelta4hUsd || 0);
                const sharpStr =
                  absDelta >= 1e6
                    ? `${pm.sharpNetDelta4hUsd >= 0 ? '+' : '-'}$${(absDelta / 1e6).toFixed(2)}M`
                    : absDelta >= 1000
                    ? `${pm.sharpNetDelta4hUsd >= 0 ? '+' : '-'}$${Math.round(absDelta / 1000)}k`
                    : '$0';
                const basisVal =
                  pm.isAfterHoursEquity && pm.overnightBasisPct != null
                    ? pm.overnightBasisPct
                    : pm.basisPct;
                return (
                  <tr
                    key={pm.symbol}
                    className={symbol === pm.symbol ? 'selected-row' : ''}
                    onClick={() => choose(pm.symbol)}
                  >
                    <td>
                      <button type="button">{pm.symbol}</button>
                    </td>
                    <td className={pm.qualified ? 'state Confirmed' : ''}>{pm.statusLabel}</td>
                    <td>{pm.direction === 'none' ? '—' : pm.direction}</td>
                    <td>{pm.score}/100</td>
                    <td className={pm.move4hPct < 0 ? 'text-bear' : 'text-bull'}>
                      {pm.move4hPct >= 0 ? '+' : ''}
                      {pm.move4hPct}%
                    </td>
                    <td className={pm.oiDelta4hPct > 0 ? 'text-bull' : ''}>
                      {pm.oiDelta4hPct >= 0 ? '+' : ''}
                      {pm.oiDelta4hPct}%
                    </td>
                    <td
                      className={
                        pm.sharpNetDelta4hUsd > 0
                          ? 'text-bull'
                          : pm.sharpNetDelta4hUsd < 0
                          ? 'text-bear'
                          : ''
                      }
                    >
                      {sharpStr}
                    </td>
                    <td>
                      {basisVal != null ? `${basisVal >= 0 ? '+' : ''}${basisVal}%` : '—'}
                    </td>
                    <td>
                      {pm.compression?.ratio != null
                        ? `${pm.compression.ratio}x${pm.compression.isCoiled ? ' (Coiled)' : ''}`
                        : '—'}
                    </td>
                    <td>{pm.recentNewsCount === 0 ? '0 (Stealth)' : pm.recentNewsCount}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    ),
    Positioning: <SharpFlowPanel asset={asset} opportunity={opp} />,
    Depth: <WhaleAndBook asset={asset} opportunity={opp} />,
    News: <NewsFeed asset={asset} />,
    Radar: (
      <MarketRadarPanel
        marketRadar={snapshot.marketRadar}
        briefEngines={snapshot.briefEngines}
        onSelectSymbol={choose}
      />
    ),
    Brief: (
      <DeskBriefPanel
        asset={asset}
        briefEngines={snapshot.briefEngines}
        wager={plan?.wagerUsd}
        leverage={plan?.leverage}
      />
    ),
    Journal: <PaperJournal {...journal} />,
  };
  const set = (patch) => update((p) => ({ ...p, ...patch }));
  const start = () => {
    const direction = signal?.direction || 'long';
    const sign = direction === 'long' ? 1 : -1;
    preview({
      symbol,
      direction,
      entry: signal?.entry || asset.price,
      stop: signal?.stop || asset.price * (1 - sign * 0.01),
      target: signal?.target || asset.price * (1 + sign * 0.02),
      leverage: current.plan?.leverage || 1,
    });
  };
  return (
    <div
      className={'terminal ' + (prefs.compact ? 'compact' : '')}
      style={{ '--rail': (prefs.rail || 224) + 'px', '--detail': (prefs.detail || 338) + 'px' }}
    >
      <nav className="tools">
        {['Markets', 'Research', 'Risk', 'Performance'].map((p) => (
          <button
            key={p}
            aria-pressed={page === p}
            onClick={() => {
              go(p);
              set({ workspace: p });
            }}
          >
            {p}
          </button>
        ))}
        <time>{new Date(now + (asset.clockOffsetMs || 0)).toISOString().slice(11, 19)} UTC</time>
        <details>
          <summary>Layout</summary>
          <div className="layout-menu">
            <label>
              Watchlist{' '}
              <input
                type="range"
                min="185"
                max="300"
                value={prefs.rail || 224}
                onChange={(e) => set({ rail: +e.target.value })}
              />
            </label>
            <label>
              Decision{' '}
              <input
                type="range"
                min="300"
                max="420"
                value={prefs.detail || 338}
                onChange={(e) => set({ detail: +e.target.value })}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={!!prefs.compact}
                onChange={() => set({ compact: !prefs.compact })}
              />{' '}
              Compact rows
            </label>
            <label>
              <input
                type="checkbox"
                checked={!!prefs.linked}
                onChange={() => set({ linked: !prefs.linked })}
              />{' '}
              Link crosshairs across windows
            </label>
            <label>
              Layout name{' '}
              <input value={layoutName} maxLength={28} onChange={(e) => nameLayout(e.target.value)} />
            </label>
            <button
              disabled={!layoutName.trim()}
              onClick={() => {
                const layout = {
                  rail: prefs.rail,
                  detail: prefs.detail,
                  compact: prefs.compact,
                  linked: prefs.linked,
                  symbol,
                  tab,
                };
                set({ layouts: { ...prefs.layouts, [layoutName.trim()]: layout } });
                nameLayout('');
              }}
            >
              Save layout
            </button>
            {Object.entries(prefs.layouts || {}).map(([name, layout]) => (
              <div key={name} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                <button
                  type="button"
                  style={{ flex: 1 }}
                  onClick={() => {
                    set({
                      rail: layout.rail,
                      detail: layout.detail,
                      compact: layout.compact,
                      linked: layout.linked,
                    });
                    choose(layout.symbol);
                    show(layout.tab);
                    set({ tab: layout.tab });
                  }}
                >
                  {name}
                </button>
                <button
                  type="button"
                  aria-label={`Delete layout ${name}`}
                  title="Delete layout"
                  onClick={() => {
                    const next = { ...(prefs.layouts || {}) };
                    delete next[name];
                    set({ layouts: next });
                  }}
                >
                  ×
                </button>
              </div>
            ))}
            <button
              onClick={() =>
                window.open(
                  location.origin + '/?market=' + encodeURIComponent(symbol),
                  '_blank',
                  'noopener',
                )
              }
            >
              Open separate view
            </button>
          </div>
        </details>
      </nav>
      <Facts
        items={{
          'Paper net': usd(book.net),
          'Open P&L': usd(book.floating),
          'Risk at stops': usd(book.risk),
          'Per trade': usd((prefs.accountSize * prefs.riskPct) / 100),
          Confirmed: rows.filter((r) => r.status === 'Confirmed').length,
          'Live quotes': rows.filter((r) => r.feed === 'live').length + '/' + rows.length,
        }}
      />
      {page === 'Markets' ? (
        <>
          <div className="workstation">
            <aside className="watch pane">
              <input
                ref={input}
                placeholder="Find symbol   /"
                aria-label="Find symbol"
                value={query}
                onChange={(e) => search(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && match.length) choose(match[0].symbol);
                  if (e.key === 'Escape') {
                    search('');
                    input.current.blur();
                  }
                }}
              />
              {match.map((r) => (
                <button
                  key={r.symbol}
                  aria-pressed={symbol === r.symbol}
                  onClick={() => choose(r.symbol)}
                >
                  <b>{r.symbol}</b>
                  <span>{px(r.asset.price)}</span>
                  <small>{r.status}</small>
                  <span className={r.asset.changePct < 0 ? 'text-bear' : 'text-bull'}>
                    {r.asset.price ? fixed(r.asset.changePct) + '%' : '—'}
                  </span>
                </button>
              ))}
            </aside>
            <div className="plot">
              <PriceChart
                key={symbol}
                linked={prefs.linked}
                asset={asset}
                opportunity={opp}
                customSetup={plan}
                preview={!!custom}
              />
              <div className="pane">
                <h3>Data health · {feed}</h3>
                {!!asset.clockOffsetMs && (
                  <p>
                    Source clock adjustment {Math.round(asset.clockOffsetMs / 1000)}s · verified by two
                    exchanges
                  </p>
                )}
                <Facts
                  items={{
                    'Quote age': <Age time={asset.priceObservedAt} now={now} />,
                    Received: <Age time={asset.priceReceivedAt} now={now} />,
                    [asset.orderbook?.source || 'Depth']: (
                      <Age time={asset.orderbook?.receivedAt} now={now} />
                    ),
                    Positioning: <Age time={asset.hyperliquid?.updatedAt} now={now} />,
                  }}
                />
              </div>
            </div>
            <aside className="pane decision">
              <h3>{symbol} · Decision</h3>
              <h2 className={'state ' + status}>
                {status} · {current.bias}
              </h2>
              {asset.signalTelemetry?.hasConflict && (
                <div className="conflict-box mono">
                  <div><strong>CONFLICT DETECTED</strong> · Execution Blocked</div>
                  <div>
                    Primary: {asset.signalTelemetry.primaryHypothesis?.direction?.toUpperCase()} ·{' '}
                    {formatPattern(asset.signalTelemetry.primaryHypothesis?.pattern)}
                  </div>
                  <div>
                    Alternative: {asset.signalTelemetry.alternativeHypothesis?.direction?.toUpperCase()} ·{' '}
                    {formatPattern(asset.signalTelemetry.alternativeHypothesis?.pattern)}
                  </div>
                  {asset.signalTelemetry.lastChangeReason && (
                    <div>Last change: {asset.signalTelemetry.lastChangeReason}</div>
                  )}
                </div>
              )}
              <p>{reason || signal?.confirmationRule || 'Waiting for a qualifying strategy signal.'}</p>
              {signal && (
                <p>
                  {formatPattern(signal.pattern)} · Invalidation {px(signal.stop)}
                </p>
              )}
              {asset.signalTelemetry && (
                <Facts
                  items={{
                    'Setup age': formatAgeShort(asset.signalTelemetry.ageMs),
                    '5m close': `${asset.signalTelemetry.confirmationCountdownSec}s`,
                    Stability: `${asset.signalTelemetry.stabilityScore}/100`,
                    '1h flips': asset.signalTelemetry.transitionsIn1h,
                  }}
                />
              )}
              <details>
                <summary>
                  Independent checks · {passed}/{gates.length}
                </summary>
                <p>
                  Diagnostics only. Published setups use chart confirmation and aligned positioning or
                  news.
                </p>
                {gates.map((g) => (
                  <p key={g.id}>
                    {g.pass ? '✓' : '×'} {g.label}
                  </p>
                ))}
              </details>
              <h3>{custom ? 'Hypothetical scenario' : 'Risk model'} · Moon fees</h3>
              {custom && (
                <>
                  <select
                    aria-label="Scenario direction"
                    value={custom.direction}
                    onChange={(e) =>
                      preview({
                        ...custom,
                        direction: e.target.value,
                        stop: 2 * custom.entry - custom.stop,
                        target: 2 * custom.entry - custom.target,
                      })
                    }
                  >
                    <option value="long">Long</option>
                    <option value="short">Short</option>
                  </select>
                  {['entry', 'stop', 'target', 'leverage', 'margin'].map((k) => (
                    <label key={k}>
                      {k}
                      <input
                        type="number"
                        min="0"
                        step="any"
                        placeholder="Auto"
                        value={custom[k] ?? ''}
                        onChange={(e) =>
                          preview({
                            ...custom,
                            [k]: e.target.value === '' ? undefined : +e.target.value,
                          })
                        }
                      />
                    </label>
                  ))}
                </>
              )}
              {plan ? (
                <>
                  <Facts
                    items={{
                      Entry: px(plan.entry),
                      Stop: px(plan.stop),
                      Target: px(plan.target),
                      Margin: usd(plan.wagerUsd),
                      Leverage: plan.leverage + '×',
                      'Est. liquidation': px(plan.bustPrice),
                      'Gross R:R': fixed(plan.grossRR),
                      'Net R:R': fixed(plan.netRR),
                      'Net reward': usd(plan.netWinUsd),
                      'Modeled loss': usd(plan.netLossUsd),
                    }}
                  />
                  {!plan.allowed && (
                    <p role="alert">
                      {plan.netLossUsd > plan.budget
                        ? 'Exceeds risk budget by ' + usd(plan.netLossUsd - plan.budget)
                        : 'Insufficient margin or nonpositive reward.'}
                      <button
                        onClick={() => preview({ ...custom, margin: undefined, leverage: undefined })}
                      >
                        Recalculate within budget
                      </button>
                    </p>
                  )}
                  {!custom && valid && plan.allowed && (
                    <button className="primary" onClick={() => log(symbol, plan)}>
                      Log paper setup
                    </button>
                  )}
                </>
              ) : (
                <p>
                  {custom
                    ? 'Check direction, stop distance, margin and leverage.'
                    : 'No active levels. Preview a scenario to model risk.'}
                </p>
              )}
              <button onClick={() => (custom ? preview(null) : start())}>
                {custom ? 'Exit preview' : 'Preview scenario'}
              </button>
              <p>
                1% opening fee on margin, variable gain fee, {prefs.slippageBps || 0} bps round-trip
                slippage. Estimates exclude funding and gaps.
              </p>
            </aside>
          </div>
          <div className="tools">
            {Object.keys(panes).map((t) => (
              <button
                key={t}
                aria-pressed={tab === t}
                onClick={() => {
                  show(t);
                  set({ tab: t });
                }}
              >
                {t}
              </button>
            ))}
          </div>
          {panes[tab]}
        </>
      ) : page === 'Risk' ? (
        (() => {
          const portLimits = evaluatePortfolioRisk(null, prefs, book);
          const varStats = portfolioVaR(journal?.trades || [], snapshot?.assets);
          const invWeights = inverseVolWeights(snapshot?.assets);
          const capTable = capacityModel(asset);
          const tca = transactionCostAttribution(journal?.trades || []);
          return (
            <section className="pane">
              <div className="tools" style={{ justifyContent: 'space-between' }}>
                <h2>Portfolio Risk &amp; Governance</h2>
                <button
                  type="button"
                  className={prefs.riskHalted ? 'btn-sm alert-active' : 'btn-sm'}
                  onClick={() => set({ riskHalted: !prefs.riskHalted })}
                >
                  {prefs.riskHalted ? 'EMERGENCY HALT ACTIVE (Resume)' : 'Emergency Halt'}
                </button>
              </div>
              <Facts
                items={{
                  'Account equity': usd(portLimits.equity),
                  'Portfolio risk budget': `${usd(portLimits.portfolioBudgetUsd)} (${portLimits.maxPortfolioRiskPct}%)`,
                  'Open risk at stops': usd(portLimits.openRiskUsd),
                  'Remaining risk budget': usd(portLimits.remainingRiskUsd),
                  'Free margin': usd(book.available),
                  'Closed drawdown': usd(book.drawdown),
                  '4h Parametric VaR (95%)': usd(varStats.var95Usd),
                  '4h Expected Shortfall': usd(varStats.cvar95Usd),
                }}
              />
              <div className="tools" style={{ flexWrap: 'wrap', gap: 12 }}>
                <label>
                  Max portfolio risk (%){' '}
                  <input
                    type="number"
                    min="0.5"
                    max="25"
                    step="0.5"
                    value={prefs.maxPortfolioRiskPct ?? 3}
                    onChange={(e) => set({ maxPortfolioRiskPct: Math.max(0.5, +e.target.value) })}
                  />
                </label>
                <label>
                  Daily loss limit (%){' '}
                  <input
                    type="number"
                    min="0.5"
                    max="20"
                    step="0.5"
                    value={prefs.dailyLossLimitPct ?? 3}
                    onChange={(e) => set({ dailyLossLimitPct: Math.max(0.5, +e.target.value) })}
                  />
                </label>
                <label>
                  Stress move {shock}%{' '}
                  <input
                    type="range"
                    min="-20"
                    max="20"
                    value={shock}
                    onChange={(e) => stress(+e.target.value)}
                  />
                </label>
                <label>
                  Round-trip slippage (bps){' '}
                  <input
                    type="number"
                    min="0"
                    max="1000"
                    value={prefs.slippageBps || 0}
                    onChange={(e) =>
                      set({ slippageBps: Math.min(1000, Math.max(0, +e.target.value)) })
                    }
                  />
                </label>
              </div>
              <p>
                Parametric VaR/CVaR scales aligned 5m log-return sigma to a 4h horizon (assumes normal tails;
                simultaneous gaps can exceed modeled limits).
              </p>

              <h3>Transaction Cost Attribution (Closed Paper Trades · n={tca.n})</h3>
              <Facts
                items={{
                  'Gross P&L': usd(tca.grossPnlUsd),
                  'Open fees (1%)': usd(-tca.openFeesUsd),
                  'Variable ROI fees': usd(-tca.roiFeesUsd),
                  'Modeled slippage': usd(-tca.slippageUsd),
                  'Net realized P&L': usd(tca.netPnlUsd),
                }}
              />

              {capTable.length > 0 && (
                <>
                  <h3>Capacity &amp; Market Impact · {symbol}</h3>
                  <Facts
                    items={Object.fromEntries(
                      capTable.map((c) => [
                        usd(c.sizeUsd),
                        `${c.impactBps} bps (${c.rating})`,
                      ])
                    )}
                  />
                </>
              )}

              {invWeights.length > 0 && (
                <>
                  <h3>Inverse-Volatility Portfolio Weights</h3>
                  <p className="mono" style={{ fontSize: 12 }}>
                    {invWeights
                      .map((w) => `${w.symbol} ${w.weightPct}%`)
                      .join(' · ')}
                  </p>
                </>
              )}

              <h3>Correlation with {symbol} · aligned 5m returns</h3>
              {rows
                .filter((r) => r.symbol !== symbol)
                .map((r) => {
                  const c = correlation(asset.candles, r.asset.candles);
                  return (
                    <p key={r.symbol}>
                      {r.symbol}　{c ? fixed(c.value) + ' · ' + c.n + ' pairs' : 'Insufficient overlap'}
                    </p>
                  );
                })}
              <PaperJournal {...journal} />
            </section>
          );
        })()
      ) : (
        <Research performance={page === 'Performance'} bps={prefs.slippageBps || 0} />
      )}
    </div>
  );
}
