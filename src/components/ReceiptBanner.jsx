import React from 'react';
import { CheckCircle2, X } from 'lucide-react';

export default function ReceiptBanner({ receipt, onDismiss }) {
  if (!receipt) return null;

  return (
    <div className="receipt-bar mono" role="status" aria-live="polite">
      <div className="receipt-content">
        <CheckCircle2 size={14} className="text-bull" style={{ flexShrink: 0 }} />
        <strong>{receipt.title}</strong>
        <span>{receipt.summary}</span>
        {receipt.detail && <span className="text-muted">{receipt.detail}</span>}
      </div>
      <button
        type="button"
        className="btn-sm"
        style={{ border: 'none', minHeight: 24, padding: '2px 6px' }}
        onClick={onDismiss}
        aria-label="Dismiss receipt"
      >
        <X size={13} />
      </button>
    </div>
  );
}
