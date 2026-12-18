import { netMove, resolveSignal } from '../shared/risk.js';
import { logStepFailure } from './safeError.js';

const STORAGE_KEY = 'moon_desk_track_record_v1';
const MAX_RECORDS = 500;

export class TrackRecordService {
  constructor(store) {
    this.store = store;
    this.records = [];
    this.pgPool = null;
    this.storageMode = store ? store.getMode() : 'memory';
  }

  async init() {
    // Optional Postgres support when DATABASE_URL is configured (e.g., Render Postgres / Neon / Supabase)
    if (process.env.DATABASE_URL) {
      try {
        const { default: pg } = await import('pg');
        this.pgPool = new pg.Pool({
          connectionString: process.env.DATABASE_URL,
          ssl: process.env.DATABASE_URL.includes('localhost')
            ? false
            : { rejectUnauthorized: false },
        });
        await this.pgPool.query(`
          CREATE TABLE IF NOT EXISTS setups_track_record (
            id TEXT PRIMARY KEY,
            asset TEXT NOT NULL,
            direction TEXT NOT NULL,
            confidence TEXT NOT NULL,
            reason TEXT NOT NULL,
            entry DOUBLE PRECISION NOT NULL,
            stop DOUBLE PRECISION NOT NULL,
            target DOUBLE PRECISION NOT NULL,
            expires_at TIMESTAMPTZ NOT NULL,
            created_at TIMESTAMPTZ NOT NULL,
            status TEXT NOT NULL DEFAULT 'open',
            resolved_at TIMESTAMPTZ,
            exit_price DOUBLE PRECISION,
            return_pct DOUBLE PRECISION
          )
        `);
        await this.pgPool.query('ALTER TABLE setups_track_record ADD COLUMN IF NOT EXISTS evidence JSONB');
        const res = await this.pgPool.query(
          `SELECT * FROM setups_track_record ORDER BY created_at DESC LIMIT $1`,
          [MAX_RECORDS]
        );
        this.records = res.rows.map((r) => ({
          id: r.id,
          evidence: r.evidence,
          asset: r.asset,
          direction: r.direction,
          confidence: r.confidence,
          reason: r.reason,
          entry: Number(r.entry),
          stop: Number(r.stop),
          target: Number(r.target),
          expiresAt: new Date(r.expires_at).toISOString(),
          createdAt: new Date(r.created_at).toISOString(),
          status: r.status,
          resolvedAt: r.resolved_at ? new Date(r.resolved_at).toISOString() : null,
          exitPrice: r.exit_price != null ? Number(r.exit_price) : null,
          returnPct: r.return_pct != null ? Number(r.return_pct) : null,
        }));
        this.storageMode = 'postgres';
        console.log(`[TrackRecord] Loaded ${this.records.length} setups from Postgres`);
        return;
      } catch (err) {
        logStepFailure('TrackRecord', 'postgres init (falling back to StateStore)', err);
        this.pgPool = null;
      }
    }

    if (this.store) {
      const saved = await this.store.load(STORAGE_KEY);
      if (Array.isArray(saved)) {
        this.records = saved.slice(0, MAX_RECORDS);
      }
      this.storageMode = this.store.getMode();
    }
  }

  async _persistRecord(rec) {
    if (this.pgPool) {
      try {
        await this.pgPool.query(
          `INSERT INTO setups_track_record
            (id, asset, direction, confidence, reason, entry, stop, target, expires_at, created_at, status, resolved_at, exit_price, evidence, return_pct)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
           ON CONFLICT (id) DO UPDATE SET
             status = EXCLUDED.status,
             resolved_at = EXCLUDED.resolved_at,
             exit_price = EXCLUDED.exit_price,
             evidence = EXCLUDED.evidence, return_pct = EXCLUDED.return_pct`,
          [
            rec.id,
            rec.asset,
            rec.direction,
            rec.confidence,
            rec.reason,
            rec.entry,
            rec.stop,
            rec.target,
            rec.expiresAt,
            rec.createdAt,
            rec.status,
            rec.resolvedAt,
            rec.exitPrice,
            rec.evidence || null,
            rec.returnPct,
          ]
        );
        return;
      } catch (err) {
        logStepFailure('TrackRecord', 'postgres upsert', err);
      }
    }

    if (this.store) {
      await this.store.save(STORAGE_KEY, this.records.slice(0, MAX_RECORDS));
    }
  }

  /**
   * Records newly published directional setups (deduplicating by signal ID).
   * Avoid warnings are not recorded as trade outcomes.
   */
  async ingestSetups(setups, assets = {}, opportunities = {}) {
    if (!Array.isArray(setups)) return;
    let changed = false;

    for (const s of setups) {
      if (!s || (s.direction !== 'long' && s.direction !== 'short')) continue;
      if (s.entry == null || s.stop == null || s.target == null || !s.expiresAt) continue;

      const alreadyExists = this.records.some(r => r.id === s.id);
      if (alreadyExists) continue;

      const rec = {
        id: s.id,
        evidence: {
          capturedAt: Date.now(), version: s.strategyVersion || 'legacy',
          leverage: s.feeCheck?.safeMaxLeverage || null,
          pattern: s.pattern, backtest: s.backtest, modules: s.signalsUsed,
          gates: opportunities[s.asset]?.filterGates,
          positioning: {openInterest:assets[s.asset]?.hyperliquid?.openInterestUsd,
            long:assets[s.asset]?.hyperliquid?.sharpLongUsd,short:assets[s.asset]?.hyperliquid?.sharpShortUsd},
          regime: assets[s.asset]?.structure?.htfBias4h,
          sourceTs: assets[s.asset]?.priceSourceTs,
          price: assets[s.asset]?.price, observedAt: assets[s.asset]?.priceObservedAt,
          bars: assets[s.asset]?.candles?.slice(-60).map(b => ({...b})),
        },
        asset: s.asset,
        direction: s.direction,
        confidence: s.confidence,
        reason: s.reason,
        entry: s.entry,
        stop: s.stop,
        target: s.target,
        expiresAt: s.expiresAt,
        createdAt: s.createdAt || new Date().toISOString(),
        status: 'open',
        resolvedAt: null,
        exitPrice: null,
        returnPct: null,
      };

      this.records.unshift(rec);
      if (this.records.length > MAX_RECORDS) this.records.length = MAX_RECORDS;
      await this._persistRecord(rec);
      changed = true;
    }

    return changed;
  }

  /**
   * Checks all open setups against live market prices and marks each as:
   * hit_target | stopped_out | expired
   */
  async evaluateOpenSetups(assets) {
    const now = Date.now();
    let updated = 0;

    for (const rec of this.records) {
      if (rec.status !== 'open') continue;
      const result = resolveSignal(rec, assets?.[rec.asset], now);
      if (result) {
        rec.status = result.status;
        rec.resolvedAt = new Date(now).toISOString();
        rec.exitPrice = result.exitPrice;
        const move = result.exitPrice == null ? null :
          (rec.direction === 'long' ? 1 : -1) * (result.exitPrice - rec.entry) / rec.entry;
        rec.returnPct = move == null ? null : Number((100 * move).toFixed(4));
        const leverage = rec.evidence?.leverage;
        rec.evidence = {...rec.evidence, source: result.source, ambiguous: result.ambiguous,
          netPct: move == null || !leverage ? null : Number((100 * netMove(move, leverage)).toFixed(5))};
        await this._persistRecord(rec);
        updated += 1;
      }
    }

    return updated;
  }

  getSummary() {
    const total = this.records.length;
    const open = this.records.filter((r) => r.status === 'open').length;
    const wins = this.records.filter((r) => r.status === 'hit_target').length;
    const losses = this.records.filter((r) => r.status === 'stopped_out').length;
    const expired = this.records.filter((r) => r.status === 'expired').length;
    const closed = this.records.filter((r) => r.status !== 'open' && r.returnPct != null);
    const profitableClosed = closed.filter((r) => (r.returnPct ?? 0) > 0).length;
    const decided = wins + losses;
    const winRate = decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : null;
    const directionalWinRate =
      closed.length > 0 ? Number(((profitableClosed / closed.length) * 100).toFixed(1)) : null;
    const avgReturnPct =
      closed.length > 0
        ? Number(
            (
              closed.reduce((sum, r) => sum + (Number(r.returnPct) || 0), 0) / closed.length
            ).toFixed(2)
          )
        : null;

    return {
      storageMode: this.storageMode,
      totals: {
        total,
        open,
        wins,
        losses,
        expired,
        profitableClosed,
        winRate,
        directionalWinRate,
        avgReturnPct,
      },
      setups: this.records,
    };
  }
}
