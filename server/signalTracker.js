import crypto from 'crypto';

/**
 * Tracks persistent setup state, directional transitions, competing hypotheses,
 * invalidation history, and confirmation-candle countdown per asset.
 */
export class SignalStabilityTracker {
  constructor() {
    this.stateByAsset = new Map();
  }

  update(asset, structure, nowMs = Date.now()) {
    const sym = asset?.symbol;
    if (!sym) return null;

    const prev = this.stateByAsset.get(sym) || {
      setupId: null,
      direction: null,
      pattern: null,
      firstSeenAt: nowMs,
      previousDirection: null,
      lastChangeAt: null,
      lastChangeReason: null,
      transitions: [],
      invalidationHistory: [],
    };

    const candidates = structure?.candidates || (structure?.setup ? [structure.setup] : []);
    const primary = candidates[0] || null;
    const alt = primary
      ? candidates.find((c) => c.direction !== primary.direction) || null
      : null;

    const curDir = primary?.direction || null;
    const curPattern = primary?.pattern || null;
    const hasConflict = Boolean(primary && alt);

    // Detect directional or pattern transitions
    if (curDir !== prev.direction || curPattern !== prev.pattern) {
      let reason = 'No active candidate';
      if (prev.direction && !curDir) {
        reason = `Previous ${prev.direction} candidate (${prev.pattern || 'structure'}) invalidated on 5m close`;
        prev.invalidationHistory.unshift({
          ts: nowMs,
          direction: prev.direction,
          pattern: prev.pattern,
          reason,
        });
        if (prev.invalidationHistory.length > 8) prev.invalidationHistory.length = 8;
      } else if (!prev.direction && curDir) {
        reason = `New ${curDir} candidate detected (${curPattern})`;
      } else if (prev.direction && curDir && prev.direction !== curDir) {
        reason = `5m structure shifted from ${prev.direction} to ${curDir} (${curPattern})`;
      } else if (curPattern !== prev.pattern) {
        reason = `Pattern updated from ${prev.pattern} to ${curPattern}`;
      }

      if (prev.direction) prev.previousDirection = prev.direction;
      prev.direction = curDir;
      prev.pattern = curPattern;
      prev.firstSeenAt = nowMs;
      prev.lastChangeAt = nowMs;
      prev.lastChangeReason = reason;
      prev.setupId = curDir
        ? `sig-${sym.replace('/', '')}-${crypto
            .createHash('sha1')
            .update(`${sym}:${curDir}:${curPattern}:${nowMs}`)
            .digest('hex')
            .slice(0, 8)}`
        : null;

      prev.transitions.push({ ts: nowMs, direction: curDir, pattern: curPattern, reason });
    }

    // Keep transitions within the last 60 minutes
    const cutoff = nowMs - 60 * 60 * 1000;
    prev.transitions = prev.transitions.filter((t) => t.ts >= cutoff);
    this.stateByAsset.set(sym, prev);

    // Trigger distance % from current price to confirmation trigger
    const price = asset?.price || 0;
    const triggerPx = primary?.triggerPrice || null;
    const triggerDistancePct =
      price > 0 && triggerPx
        ? Number(((Math.abs(triggerPx - price) / price) * 100).toFixed(2))
        : null;

    // Next 5m confirmation candle close countdown (seconds)
    const periodMs = 5 * 60 * 1000;
    const confirmationCountdownSec = Math.max(
      1,
      Math.ceil((periodMs - (nowMs % periodMs)) / 1000)
    );

    // Stability score: 100 when steady with 0 flips in 1h, drops on rapid flips or conflict
    const stabilityScore = Math.max(
      0,
      Math.min(100, 100 - Math.max(0, prev.transitions.length - 1) * 22 - (hasConflict ? 25 : 0))
    );

    return {
      setupId: prev.setupId,
      ageMs: Math.max(0, nowMs - prev.firstSeenAt),
      previousDirection: prev.previousDirection,
      lastChangeAt: prev.lastChangeAt,
      lastChangeReason: prev.lastChangeReason,
      transitionsIn1h: prev.transitions.length,
      stabilityScore,
      hasConflict,
      primaryHypothesis: primary
        ? {
            direction: primary.direction,
            pattern: primary.pattern,
            status: primary.status,
            triggerPrice: primary.triggerPrice,
          }
        : null,
      alternativeHypothesis: alt
        ? {
            direction: alt.direction,
            pattern: alt.pattern,
            status: alt.status,
            triggerPrice: alt.triggerPrice,
          }
        : null,
      triggerDistancePct,
      confirmationCountdownSec,
      invalidationHistory: prev.invalidationHistory.slice(0, 3),
    };
  }
}
