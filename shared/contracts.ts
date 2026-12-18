export interface Bar {
  ts: number;
  high: number;
  low: number;
  close: number;
}
export interface Quote {
  price: number | null;
  priceObservedAt?: number;
  priceReceivedAt?: number;
  stale?: boolean;
  candles?: Bar[];
  clockOffsetMs?: number;
  assetClass?: string;
}
export interface Budget {
  accountSize: number;
  riskPct: number;
  slippageBps?: number;
  maxPortfolioRiskPct?: number;
  dailyLossLimitPct?: number;
  maxDrawdownPct?: number;
  riskHalted?: boolean;
}
export interface Levels {
  entry: number;
  stop: number;
  target: number;
  direction: 'long' | 'short';
  feeCheck?: { safeMaxLeverage: number };
  suggestedMaxLeverage?: number;
}
export interface Signal extends Levels {
  asset: string;
  expiresAt: string;
  createdAt: string;
  id: string;
}
export interface Snapshot {
  assets: Record<string, Quote>;
  setups: (Signal | { asset: string; direction: 'avoid'; reason: string })[];
  stalkingSetups?: Array<Levels & { asset: string }>;
  opportunities?: Record<string, { filterGates?: Array<{ pass: boolean; label: string }> }>;
  conflicts?: string[];
}
export interface PaperTrade {
  status: string;
  symbol: string;
  direction: 'UP' | 'DOWN';
  entryPrice: number;
  autoLossPrice: number;
  leverage: number;
  wagerUsd: number;
  maxLoss?: number;
  slippageBps?: number;
  closedAt: number;
  exitPrice?: number | null;
  realizedNetPnl?: number;
}
export interface Outcome extends Signal {
  resolvedAt: string;
  exitPrice: number | null;
  evidence?: { leverage?: number };
}
