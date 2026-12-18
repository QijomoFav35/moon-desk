import { trendSignal } from './trendSignal.js';
import { whaleFlowSignal } from './whaleFlowSignal.js';
import { sentimentSignal } from './sentimentSignal.js';
import { macroSignal } from './macroSignal.js';
import { stockModelSignal } from './stockModelSignal.js';
import { eventGuardSignal } from './eventGuardSignal.js';
import { catalystContextSignal } from './catalystContextSignal.js';
import { structureSignal } from './structureSignal.js';

/**
 * Signal Registry:
 * Adding a new signal only requires adding a module here that returns:
 * { asset, signalId, direction: "long" | "short" | "avoid", score: 0-100, reason, sources: [], timestamp }
 */
export const SIGNAL_MODULES = [
  eventGuardSignal,
  structureSignal,
  catalystContextSignal,
  trendSignal,
  whaleFlowSignal,
  sentimentSignal,
  macroSignal,
  stockModelSignal,
];

export function runAllSignals(ctx) {
  const outputs = [];
  for (const mod of SIGNAL_MODULES) {
    try {
      const result = mod.evaluate(ctx);
      if (result && result.asset && result.direction && typeof result.score === 'number') {
        outputs.push(result);
      }
    } catch (err) {
      console.error(`[Signals] ${mod.id} failed for ${ctx?.asset?.symbol}: ${err.message}`);
    }
  }
  return outputs;
}

export function getSignalCatalog() {
  return SIGNAL_MODULES.map((m) => ({
    id: m.id,
    name: m.name,
    description: m.description,
    updateInterval: m.updateInterval,
    sources: m.sources,
  }));
}
