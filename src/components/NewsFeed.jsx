import React from 'react';
import { ExternalLink, Newspaper } from 'lucide-react';
import { fmtTime } from '../utils/format';

export default function NewsFeed({ asset }) {
  const news = asset?.news || [];

  return (
    <div className="panel">
      <div className="panel-header">
        <div className="panel-title">
          <Newspaper size={15} /> {asset.symbol} Live News Wire
        </div>
        <span className="panel-sub">Included in Desk Brief context</span>
      </div>

      {news.length === 0 ? (
        <div className="empty-state">Fetching latest headlines for {asset.symbol}...</div>
      ) : (
        <div className="news-list">
          {news.map((n) => (
            <a
              key={n.id}
              href={n.link}
              target="_blank"
              rel="noreferrer"
              className="news-item"
            >
              <div className="news-title">
                <span>{n.title}</span>
                <ExternalLink size={12} style={{ flexShrink: 0, opacity: 0.6 }} />
              </div>
              <div className="news-meta mono">
                <span>{n.publisher}</span>
                <span>{fmtTime(n.ts)}</span>
              </div>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
