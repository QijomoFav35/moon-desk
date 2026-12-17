import React from 'react';
import { BookOpen, Trash2 } from 'lucide-react';
import { estimateRoiFeePct, fmtPrice, fmtTime } from '../utils/format';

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

export default function PaperJournal({ trades, assets, onCloseTrade, onClearTrades }) {
  const closed = trades.filter((t) => t.status !== 'OPEN');
  const wins = closed.filter((t) => (t.realizedNetPnl ?? 0) > 0);
  const winRate = closed.length > 0 ? ((wins.length / closed.length) * 100).toFixed(1) : '—';
  const totalRealized = closed.reduce((s, t) => s + (t.realizedNetPnl || 0), 0);
  const expectancy = closed.length > 0 ? totalRealized / closed.length : 0;

  return (
    <div className="panel">
      <div className="panel-header">
        <div className="panel-title">
          <BookOpen size={15} /> Paper-Trade Journal (Moon.com Fee-Adjusted)
        </div>
        <div className="journal-stats mono">
          <span>
            Trades: <strong>{trades.length}</strong> ({closed.length} closed)
          </span>
          <span>
            Win Rate: <strong>{winRate}%</strong>
          </span>
          <span>
            Realized Net:{' '}
            <strong className={totalRealized >= 0 ? 'text-bull' : 'text-bear'}>
              {totalRealized >= 0 ? '+' : ''}${totalRealized.toFixed(2)}
            </strong>
          </span>
          <span>
            EV / Trade:{' '}
            <strong className={expectancy >= 0 ? 'text-bull' : 'text-bear'}>
              {expectancy >= 0 ? '+' : ''}${expectancy.toFixed(2)}
            </strong>
          </span>
          {trades.length > 0 && (
            <button type="button" className="btn-sm" onClick={onClearTrades}>
              <Trash2 size={11} style={{ marginRight: 4, verticalAlign: -1 }} />
              Reset Log
            </button>
          )}
        </div>
      </div>

      {trades.length === 0 ? (
        <div className="empty-state">
          No paper trades logged yet. Select any of the 5 candidate tickers above and click
          &ldquo;Log Paper Trade&rdquo; to track live P&amp;L with Moon.com&rsquo;s exact open
          and dynamic ROI fees.
        </div>
      ) : (
        <div className="journal-table-wrap">
          <table className="journal-table mono">
            <thead>
              <tr>
                <th>Time</th>
                <th>Ticker</th>
                <th>Dir</th>
                <th>Wager / Lev</th>
                <th>Entry</th>
                <th>Live / Exit</th>
                <th>TP / SL</th>
                <th>Net P&amp;L (after fees)</th>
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
                      ${t.wagerUsd} @ {t.leverage}x
                    </td>
                    <td>{fmtPrice(t.entryPrice, t.symbol)}</td>
                    <td>{fmtPrice(isOpen ? livePrice : t.exitPrice, t.symbol)}</td>
                    <td className="text-muted">
                      {fmtPrice(t.autoProfitPrice, t.symbol)} /{' '}
                      {fmtPrice(t.autoLossPrice, t.symbol)}
                    </td>
                    <td
                      style={{ fontWeight: 600 }}
                      className={displayPnl >= 0 ? 'text-bull' : 'text-bear'}
                    >
                      {displayPnl >= 0 ? '+' : ''}${displayPnl.toFixed(2)}
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          t.status === 'OPEN'
                            ? 'badge-blue'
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
                          Close Now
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
    </div>
  );
}
