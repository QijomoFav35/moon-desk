import React from 'react';
import { Newspaper } from 'lucide-react';
import { fmtShortTime } from '../utils/format';

export default function NewsFeed({ asset }) {
  const news = asset?.news || [];

  return (
    <div className="section-block">
      <div className="section-head">
        <div className="section-title">
          <Newspaper size={14} /> {asset.symbol} Headlines
        </div>
      </div>

      {news.length === 0 ? (
        <div className="empty-state">Fetching headlines for {asset.symbol}...</div>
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
              <span className="news-title-text">{n.title}</span>
              <span className="news-meta mono">
                {n.publisher} · {fmtShortTime(n.ts)}
              </span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
