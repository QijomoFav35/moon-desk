const ROI_FEE_CURVE = [
  { movePct: 0.05, feePct: 64.0 },
  { movePct: 0.1, feePct: 52.49 },
  { movePct: 0.2, feePct: 39.05 },
  { movePct: 0.4, feePct: 29.01 },
  { movePct: 0.5, feePct: 26.58 },
  { movePct: 1.0, feePct: 21.22 },
  { movePct: 1.9, feePct: 18.39 },
  { movePct: 2.0, feePct: 18.23 },
  { movePct: 5.0, feePct: 16.5 },
  { movePct: 10.0, feePct: 15.67 },
  { movePct: 25.0, feePct: 15.1 },
];

/**
 * @param {number} underlyingMovePct
 */
export function estimateRoiFeePct(underlyingMovePct) {
  const absMove = Math.abs(underlyingMovePct);
  if (absMove <= ROI_FEE_CURVE[0].movePct) return ROI_FEE_CURVE[0].feePct;
  const last = ROI_FEE_CURVE[ROI_FEE_CURVE.length - 1];
  if (absMove >= last.movePct) return last.feePct;

  for (let i = 0; i < ROI_FEE_CURVE.length - 1; i++) {
    const a = ROI_FEE_CURVE[i];
    const b = ROI_FEE_CURVE[i + 1];
    if (absMove >= a.movePct && absMove <= b.movePct) {
      const t =
        (Math.log(absMove) - Math.log(a.movePct)) /
        (Math.log(b.movePct) - Math.log(a.movePct));
      return Number((a.feePct + t * (b.feePct - a.feePct)).toFixed(2));
    }
  }
  return 21.22;
}

/**
 * @param {{entryPrice:number,direction:'UP'|'DOWN',wagerUsd:number,leverage:number,stopMovePct:number,targetMovePct:number}} input
 */
export function calculatePosition({
  entryPrice,
  direction,
  wagerUsd,
  leverage,
  stopMovePct,
  targetMovePct,
}) {
  if (!entryPrice || !wagerUsd || !leverage) return null;

  const isUp = direction === 'UP';
  const bustMovePct = 100 / leverage;
  const openFeeUsd = Number((wagerUsd * 0.01).toFixed(2));
  const effectiveStopPct = Math.min(Math.abs(stopMovePct), bustMovePct * 0.85);
  const absTargetPct = Math.abs(targetMovePct);

  const bustPrice = isUp
    ? entryPrice * (1 - bustMovePct / 100)
    : entryPrice * (1 + bustMovePct / 100);

  const autoLossPrice = isUp
    ? entryPrice * (1 - effectiveStopPct / 100)
    : entryPrice * (1 + effectiveStopPct / 100);

  const autoProfitPrice = isUp
    ? entryPrice * (1 + absTargetPct / 100)
    : entryPrice * (1 - absTargetPct / 100);

  const grossProfitUsd = wagerUsd * leverage * (absTargetPct / 100);
  const grossLossUsd = Math.min(
    wagerUsd,
    wagerUsd * leverage * (effectiveStopPct / 100)
  );

  const roiFeePct = estimateRoiFeePct(absTargetPct);
  const roiFeeUsd = grossProfitUsd * (roiFeePct / 100);
  const netWinUsd = Number((grossProfitUsd - roiFeeUsd - openFeeUsd).toFixed(2));
  const netLossUsd = Number((grossLossUsd + openFeeUsd).toFixed(2));

  const netRR = netLossUsd > 0 ? Number((netWinUsd / netLossUsd).toFixed(2)) : 0;
  const breakEvenWinRate =
    netWinUsd + netLossUsd > 0
      ? Number(((netLossUsd / (netWinUsd + netLossUsd)) * 100).toFixed(1))
      : 100;

  return {
    wagerUsd,
    leverage,
    notionalUsd: Number((wagerUsd * leverage).toFixed(2)),
    openFeeUsd,
    bustMovePct: Number(bustMovePct.toFixed(2)),
    bustPrice,
    stopMovePct: Number(effectiveStopPct.toFixed(2)),
    targetMovePct: Number(absTargetPct.toFixed(2)),
    autoLossPrice,
    autoProfitPrice,
    autoLossUsd: Number(grossLossUsd.toFixed(2)),
    autoProfitUsd: Number(grossProfitUsd.toFixed(2)),
    roiFeePct,
    roiFeeUsd: Number(roiFeeUsd.toFixed(2)),
    netWinUsd,
    netLossUsd,
    netRR,
    breakEvenWinRate,
  };
}
