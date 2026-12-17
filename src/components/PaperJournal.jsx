import React, { useMemo } from 'react';
import { BookOpen, Download, Trash2 } from 'lucide-react';
import { estimateRoiFeePct, fmtPrice, fmtTime, fmtUsd } from '../utils/format';

export function computeLivePaperPnl(trade, livePrice) {
  if (!livePrice || !trade.entryPrice) return { netPnl: 0, movePct: 0 };
  const rawMovePct = ((livePrice - trade.entryPrice) / trade.entryPrice) * 100;
  const signedMovePct = trade.direction === 'UP' ? rawMovePct : -rawMovePct;
  const openFee = trade.wagerUsd * 0.01;
  const grossPnl = trade.wagerUsd * trade.leverage * (signedMovePct / 100);

  if (grossPnl <= -trade.wagerUsd) {
    return { netPnl: Number((-trade.wagerUsd - openFee).toFixed(2)), movePct: signedMovePct };
  }
  if (grossPnl > 0) {
    const roiFeePct = estimateRoiFeePct(Math.abs(signedMovePct));
    const netPnl = grossPnl * (1 - roiFeePct / 100) - openFee;
    return { netPnl: Number(netPnl.toFixed(2)), movePct: signedMovePct };
  }
  return { netPnl: Number((grossPnl - openFee).toFixed(2)), movePct: signedMovePct };
}

function EquityCurve({ closedTrades }) {
  const points = useMemo(() => {
    const ordered = [...closedTrades].reverse();
    let equity = 0;
    const pts = [0];
    for (const t of ordered) {
      equity = Number((equity + (t.realizedNetPnl || 0)).toFixed(2));
      pts.push(equity);
    }
    return pts;
  }, [closedTrades]);

  if (points.length < 2) return null;

  const w = 420;
  const h = 64;
  const pad = 6;
  const min = Math.min(0, ...points);
  const max = Math.max(0, ...points);
  const span = max - min || 1;
  const yFor = (v) => pad + ((max - v) / span) * (h - pad * 2);
  const xFor = (i) => pad + (i / (points.length - 1)) * (w - pad * 2);

  const pathD = points
    .map((v, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i).toFixed(1)} ${yFor(v).toFixed(1)}`)
    .join(' ');
  const lastVal = points[points.length - 1];
  const stroke = lastVal >= 0 ? '#14b89a' : '#f23645';
  const zeroY = yFor(0);

  return (
    <div className="equity-curve-box">
      <span className="metric-label">Cumulative Net Equity</span>
      <svg viewBox={`0 0 ${w} ${h}`} className="equity-svg" preserveAspectRatio="none">
        <line
          x1={pad}
          y1={zeroY}
          x2={w - pad}
          y2={zeroY}
          stroke="#2e3440"
          strokeDasharray="3 3"
          strokeWidth="1"
        />
        <path d={pathD} fill="none" stroke={stroke} strokeWidth="1.75" />
      </svg>
    </div>
  );
}

export default function PaperJournal({ trades, assets, onCloseTrade, onClearTrades }) {
  const closed = trades.filter((t) => t.status !== 'OPEN');
  const wins = closed.filter((t) => (t.realizedNetPnl ?? 0) > 0);
  const winRate =
    closed.length > 0 ? `${((wins.length / closed.length) * 100).toFixed(1)}%` : '—';
  const totalRealized = closed.reduce((s, t) => s + (t.realizedNetPnl || 0), 0);
  const expectancy = closed.length > 0 ? totalRealized / closed.length : 0;

  const tickerBreakdown = useMemo(() => {
    const map = {};
    for (const t of closed) {
      if (!map[t.symbol]) map[t.symbol] = { wins: 0, losses: 0, pnl: 0 };
      const pnl = t.realizedNetPnl || 0;
      if (pnl > 0) map[t.symbol].wins += 1;
      else map[t.symbol].losses += 1;
      map[t.symbol].pnl += pnl;
    }
    return Object.entries(map);
  }, [closed]);

  const handleExportCsv = () => {
    if (!trades.length) return;
    const headers = [
      'OpenedAt',
      'ClosedAt',
      'Ticker',
      'Direction',
      'WagerUSD',
      'Leverage',
      'EntryPrice',
      'ExitPrice',
      'AutoProfitPrice',
      'AutoLossPrice',
      'BustPrice',
      'NetPnlUSD',
      'Status',
    ];
    const rows = trades.map((t) => [
      new Date(t.openedAt).toISOString(),
      t.closedAt ? new Date(t.closedAt).toISOString() : '',
      t.symbol,
      t.direction,
      t.wagerUsd,
      t.leverage,
      t.entryPrice,
      t.exitPrice ?? '',
      t.autoProfitPrice,
      t.autoLossPrice,
      t.bustPrice,
      t.realizedNetPnl ?? '',
      t.status,
    ]);
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `moon-desk-journal-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="journal-wrap">
      <div className="section-head">
        <div className="section-title">
          <BookOpen size={14} /> Paper Journal
        </div>
        <div className="journal-stats mono">
          <span>
            Trades <strong>{trades.length}</strong> ({closed.length} closed)
          </span>
          <span>
            Win Rate <strong>{winRate}</strong>
          </span>
          <span>
            Realized{' '}
            <strong className={totalRealized >= 0 ? 'text-bull' : 'text-bear'}>
              {fmtUsd(totalRealized, true)}
            </strong>
          </span>
          <span>
            EV/Trade{' '}
            <strong className={expectancy >= 0 ? 'text-bull' : 'text-bear'}>
              {fmtUsd(expectancy, true)}
            </strong>
          </span>
          {trades.length > 0 && (
            <>
              <button type="button" className="btn-sm" onClick={handleExportCsv}>
                <Download size={11} style={{ marginRight: 4, verticalAlign: -1 }} />
                Export CSV
              </button>
              <button type="button" className="btn-sm" onClick={onClearTrades}>
                <Trash2 size={11} style={{ marginRight: 4, verticalAlign: -1 }} />
                Clear
              </button>
            </>
          )}
        </div>
      </div>

      {(closed.length >= 2 || tickerBreakdown.length > 0) && (
        <div className="journal-analytics">
          <EquityCurve closedTrades={closed} />
          {tickerBreakdown.length > 0 && (
            <div className="ticker-breakdown mono">
              {tickerBreakdown.map(([sym, stats]) => (
                <div className="breakdown-chip" key={sym}>
                  <strong>{sym}</strong>
                  <span className="text-muted">
                    {stats.wins}W/{stats.losses}L
                  </span>
                  <span className={stats.pnl >= 0 ? 'text-bull' : 'text-bear'}>
                    {fmtUsd(stats.pnl, true)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {trades.length === 0 ? (
        <div className="empty-state">
          No paper positions logged. Use the Setup panel on the right to log fee-adjusted
          paper trades and track live realized expectancy.
        </div>
      ) : (
        <div className="journal-table-wrap">
          <table className="journal-table mono">
            <thead>
              <tr>
                <th>Time</th>
                <th>Ticker</th>
                <th>Side</th>
                <th>Size</th>
                <th>Entry</th>
                <th>Mark / Exit</th>
                <th>TP / SL</th>
                <th>Net P&amp;L</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {trades.map((t) => {
                const livePrice = assets?.[t.symbol]?.price;
                const isOpen = t.status === 'OPEN';
                const liveCalc = isOpen ? computeLivePaperPnl(t, livePrice) : null;
                const displayPnl = isOpen ? liveCalc.netPnl : t.realizedNetPnl;

                return (
                  <tr key={t.id}>
                    <td className="text-muted">{fmtTime(t.openedAt)}</td>
                    <td style={{ fontWeight: 600 }}>{t.symbol}</td>
                    <td>
                      <span
                        className={`badge ${
                          t.direction === 'UP' ? 'badge-bull' : 'badge-bear'
                        }`}
                      >
                        {t.direction}
                      </span>
                    </td>
                    <td>
                      {fmtUsd(t.wagerUsd)} @ {t.leverage}x
                    </td>
                    <td>{fmtPrice(t.entryPrice)}</td>
                    <td>{fmtPrice(isOpen ? livePrice : t.exitPrice)}</td>
                    <td className="text-muted">
                      {fmtPrice(t.autoProfitPrice)} / {fmtPrice(t.autoLossPrice)}
                    </td>
                    <td
                      style={{ fontWeight: 600 }}
                      className={displayPnl >= 0 ? 'text-bull' : 'text-bear'}
                    >
                      {fmtUsd(displayPnl, true)}
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          t.status === 'OPEN'
                            ? 'badge-neutral'
                            : t.status === 'HIT TP'
                            ? 'badge-bull'
                            : t.status === 'BUSTED' || t.status === 'HIT SL'
                            ? 'badge-bear'
                            : 'badge-neutral'
                        }`}
                      >
                        {t.status}
                      </span>
                    </td>
                    <td>
                      {isOpen && livePrice && (
                        <button
                          type="button"
                          className="btn-sm"
                          onClick={() => onCloseTrade(t.id, livePrice, 'CLOSED')}
                        >
                          Close
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
