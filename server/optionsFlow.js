import { logStepFailure } from './safeError.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
const STOCK_TICKERS = ['NVDA', 'PLTR', 'AMD', 'META', 'TSLA'];
const REFRESH_MS = 15 * 60 * 1000;

export class OptionsFlowService {
  constructor() {
    this.cookie = null;
    this.crumb = null;
    this.data = {};
    this.timer = null;
  }

  start() {
    this.refreshAll().catch((err) => logStepFailure('OptionsFlow', 'initial refresh', err));
    this.timer = setInterval(() => {
      this.refreshAll().catch((err) => logStepFailure('OptionsFlow', 'scheduled refresh', err));
    }, REFRESH_MS);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  async _ensureSession(force = false) {
    if (!force && this.cookie && this.crumb) return true;
    try {
      const r1 = await fetch('https://fc.yahoo.com', {
        headers: { 'User-Agent': UA },
        redirect: 'manual',
      });
      const rawCookies = r1.headers.getSetCookie
        ? r1.headers.getSetCookie()
        : [r1.headers.get('set-cookie')].filter(Boolean);
      const cookie = rawCookies.map((c) => c.split(';')[0]).join('; ');
      if (!cookie) return false;

      const r2 = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', {
        headers: { 'User-Agent': UA, Cookie: cookie },
      });
      if (!r2.ok) return false;
      const crumb = (await r2.text()).trim();
      if (!crumb) return false;

      this.cookie = cookie;
      this.crumb = crumb;
      return true;
    } catch (err) {
      logStepFailure('OptionsFlow', 'session crumb', err);
      return false;
    }
  }

  async _fetchOne(sym) {
    const ok = await this._ensureSession(false);
    if (!ok) return;

    const url = `https://query1.finance.yahoo.com/v7/finance/options/${encodeURIComponent(
      sym
    )}?crumb=${encodeURIComponent(this.crumb)}`;

    let res = await fetch(url, {
      headers: { 'User-Agent': UA, Cookie: this.cookie },
    });

    if (res.status === 401) {
      const refreshed = await this._ensureSession(true);
      if (!refreshed) return;
      res = await fetch(
        `https://query1.finance.yahoo.com/v7/finance/options/${encodeURIComponent(
          sym
        )}?crumb=${encodeURIComponent(this.crumb)}`,
        { headers: { 'User-Agent': UA, Cookie: this.cookie } }
      );
    }

    if (!res.ok) return;
    const json = await res.json();
    const result = json?.optionChain?.result?.[0];
    const opt = result?.options?.[0];
    const spot = result?.quote?.regularMarketPrice || result?.quote?.postMarketPrice || 0;
    if (!opt || !spot) return;

    const calls = opt.calls || [];
    const puts = opt.puts || [];

    let callVol = 0;
    let putVol = 0;
    let callOi = 0;
    let putOi = 0;
    let callWall = null;
    let callWallOi = 0;
    let putFloor = null;
    let putFloorOi = 0;
    let nearestAtmIv = null;
    let minAtmDist = Infinity;

    for (const c of calls) {
      const vol = c.volume || 0;
      const oi = c.openInterest || 0;
      const strike = c.strike || 0;
      callVol += vol;
      callOi += oi;
      // Call wall: largest OI strike within 0%..+15% above spot
      if (strike >= spot * 0.995 && strike <= spot * 1.15 && oi > callWallOi) {
        callWallOi = oi;
        callWall = strike;
      }
      const dist = Math.abs(strike - spot);
      if (dist < minAtmDist && c.impliedVolatility > 0) {
        minAtmDist = dist;
        nearestAtmIv = Number((c.impliedVolatility * 100).toFixed(1));
      }
    }

    for (const p of puts) {
      const vol = p.volume || 0;
      const oi = p.openInterest || 0;
      const strike = p.strike || 0;
      putVol += vol;
      putOi += oi;
      // Put floor: largest OI strike within -15%..0% below spot
      if (strike <= spot * 1.005 && strike >= spot * 0.85 && oi > putFloorOi) {
        putFloorOi = oi;
        putFloor = strike;
      }
    }

    const putCallVolRatio = callVol > 0 ? Number((putVol / callVol).toFixed(2)) : null;
    const putCallOiRatio = callOi > 0 ? Number((putOi / callOi).toFixed(2)) : null;
    const expIso = opt.expirationDate
      ? new Date(opt.expirationDate * 1000).toISOString().slice(0, 10)
      : null;

    this.data[sym] = {
      symbol: sym,
      spot,
      expirationDate: expIso,
      callWall,
      callWallOi,
      putFloor,
      putFloorOi,
      callVol,
      putVol,
      putCallVolRatio,
      putCallOiRatio,
      atmIvPct: nearestAtmIv,
      updatedAt: Date.now(),
    };
  }

  async refreshAll() {
    for (const sym of STOCK_TICKERS) {
      try {
        await this._fetchOne(sym);
      } catch (err) {
        logStepFailure('OptionsFlow', `fetch(${sym})`, err);
      }
    }
  }

  getForSymbol(sym) {
    return this.data[sym] || null;
  }

  getAll() {
    return this.data;
  }
}
