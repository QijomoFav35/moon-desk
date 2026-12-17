import React from 'react';
import { BookOpen, Trash2 } from 'lucide-react';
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

export default function PaperJournal({ trades, assets, onCloseTrade, onClearTrades }) {
  const closed = trades.filter((t) => t.status !== 'OPEN');
  const wins = closed.filter((t) => (t.realizedNetPnl ?? 0) > 0);
  const winRate = closed.length > 0 ? `${((wins.length / closed.length) * 100).toFixed(1)}%` : '—';
  const totalRealized = closed.reduce((s, t) => s + (t.realizedNetPnl || 0), 0);
  const expectancy = closed.length > 0 ? totalRealized / closed.length : 0;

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
            <button type="button" className="btn-sm" onClick={onClearTrades}>
              <Trash2 size={11} style={{ marginRight: 4, verticalAlign: -1 }} />
              Clear
            </button>
          )}
        </div>
      </div>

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
