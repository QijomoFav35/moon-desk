import { analyzeChartStructure } from '../chartStructure.js';

export const structureSignal = {
  id: 'chart_structure',
  name: '4H/1H Chart Structure & Confirmation',
  description:
    'Automates institutional chart patterns across 4H, 1H, and 5m candles: Liquidity Sweeps + CHoCH, Break of Structure (BOS) on body close, Fair Value Gap (FVG) & Order Block retests, with structural stops and opposing liquidity targets.',
  updateInterval: 'Every 15 seconds',
  sources: ['4H / 1H / 5m Market Structure (BOS, CHoCH, FVG, Liquidity)'],

  evaluate({ asset }) {
    if (!asset?.symbol || !asset?.price) return null;
    const analysis = analyzeChartStructure(asset);
    const s = analysis?.setup;

    // Only emit an actionable vote when the pattern has actually PASSED confirmation.
    // Unconfirmed patterns remain in the "Waiting for Confirmation" stalking list.
    if (!s || s.status !== 'CONFIRMED') return null;

    return {
      asset: asset.symbol,
      signalId: this.id,
      direction: s.direction,
      score: s.score,
      reason: s.summary,
      sources: [`${s.pattern} (${s.timeframe})`],
      timestamp: Date.now(),
      meta: {
        pattern: s.pattern,
        timeframe: s.timeframe,
        htfBias4h: analysis.htfBias4h,
        htfBias1h: analysis.htfBias1h,
        confirmationRule: s.confirmationRule,
        structuralStop: s.stop,
        structuralTarget: s.target,
        structuralRR: s.rr,
        levels: analysis.levels,
      },
    };
  },
};
