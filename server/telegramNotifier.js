const SIGNAL_COOLDOWN_MS = 20 * 60 * 1000;
const MIN_HOLD_BEFORE_FLIP_MS = 3 * 60 * 1000;
const MAX_HOLD_WARN_MS = 7.2 * 60 * 60 * 1000;

function fmtP(val) {
  if (val == null || Number.isNaN(val)) return '—';
  return `$${Number(val).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export class TelegramWatcher {
  constructor() {
    this.activeSignals = new Map();
    this.lastAlertTs = new Map();
  }

  isConfigured() {
    return Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
  }

  async sendMessage(text) {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;
    if (!token || !chatId) {
      throw new Error('TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are not configured');
    }

    const url = `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Telegram HTTP ${res.status}: ${body.slice(0, 180)}`);
    }
    return res.json();
  }

  async sendTestMessage() {
    const minConf = Number(process.env.ALERT_MIN_CONFIDENCE) || 65;
    const text = [
      '<b>Moon Desk — Telegram Connected</b>',
      `Watching: NVDA, TSLA, SOL, BTC, XAU/USD`,
      `Trigger threshold: &gt;=${minConf}% confidence with 1h trend filter`,
      `You will receive entry setups, Auto Profit/Loss targets, and early exit alerts here.`,
    ].join('\n');
    return this.sendMessage(text);
  }

  async evaluateTick(assets, opportunities) {
    if (!this.isConfigured()) return;
    const now = Date.now();
    const minConf = Number(process.env.ALERT_MIN_CONFIDENCE) || 65;

    for (const [sym, opp] of Object.entries(opportunities)) {
      const asset = assets[sym];
      if (!asset?.price || !opp?.setup) continue;

      // 1. Check active tracked setup for Target Hit, Stop Hit, Flip, or 8h Hold Warning
      const active = this.activeSignals.get(sym);
      if (active) {
        const isUp = active.direction === 'UP';
        const price = asset.price;
        const hitTP = isUp ? price >= active.autoProfitPrice : price <= active.autoProfitPrice;
        const hitSL = isUp ? price <= active.autoLossPrice : price >= active.autoLossPrice;
        const flipped =
          now - active.openedAt >= MIN_HOLD_BEFORE_FLIP_MS &&
          opp.direction !== 'STAND_ASIDE' &&
          opp.direction !== active.direction &&
          opp.confidence >= 55;
        const holdWarning = now - active.openedAt >= MAX_HOLD_WARN_MS;

        if (hitTP) {
          this.activeSignals.delete(sym);
          this._safeSend(
            [
              `<b>TARGET HIT: ${sym} ${active.direction}</b>`,
              `Exit reached: <b>${fmtP(price)}</b> (target ${fmtP(active.autoProfitPrice)})`,
              `Entry was ${fmtP(active.entryPrice)} @ ${active.leverage}x`,
            ].join('\n')
          );
          continue;
        }

        if (hitSL) {
          this.activeSignals.delete(sym);
          this._safeSend(
            [
              `<b>STOP HIT: ${sym} ${active.direction}</b>`,
              `Price hit stop: <b>${fmtP(price)}</b> (SL ${fmtP(active.autoLossPrice)})`,
              `Entry was ${fmtP(active.entryPrice)} @ ${active.leverage}x`,
            ].join('\n')
          );
          continue;
        }

        if (flipped) {
          this.activeSignals.delete(sym);
          this._safeSend(
            [
              `<b>EARLY EXIT WARNING: ${sym}</b>`,
              `Momentum flipped to <b>${opp.direction}</b> (${opp.confidence}%) at <b>${fmtP(price)}</b>.`,
              `Original ${active.direction} entry was ${fmtP(active.entryPrice)} — consider closing early.`,
            ].join('\n')
          );
          continue;
        }

        if (holdWarning) {
          this.activeSignals.delete(sym);
          this._safeSend(
            [
              `<b>HOLD LIMIT WARNING: ${sym} ${active.direction}</b>`,
              `Setup has been open ~7.2h (current price ${fmtP(price)}).`,
              `Close before 8h to avoid Moon.com holding fees.`,
            ].join('\n')
          );
          continue;
        }
        continue;
      }

      // 2. Check for new backtest-validated 4D strategy opportunity
      if (!opp.alertEligible) continue;
      if (opp.direction === 'STAND_ASIDE') continue;
      if (opp.confidence < minConf) continue;

      const lastTs = this.lastAlertTs.get(sym) || 0;
      if (now - lastTs < SIGNAL_COOLDOWN_MS) continue;

      this.lastAlertTs.set(sym, now);
      const s = opp.setup;
      this.activeSignals.set(sym, {
        symbol: sym,
        direction: opp.direction,
        entryPrice: asset.price,
        leverage: s.leverage,
        autoProfitPrice: s.autoProfitPrice,
        autoLossPrice: s.autoLossPrice,
        openedAt: now,
      });

      const dirLabel = opp.direction === 'UP' ? 'LONG (UP)' : 'SHORT (DOWN)';
      const topReasons = (opp.reasons || []).slice(0, 3).map((r) => `• ${r}`).join('\n');

      this._safeSend(
        [
          `<b>${sym} — ${dirLabel} (${opp.confidence}% conf)</b>`,
          `Strategy: <b>${opp.strategyName || '4D Strategy'}</b>`,
          `Entry: <b>${fmtP(asset.price)}</b>  |  Leverage: <b>${s.leverage}x</b>`,
          `Exit (Auto Profit): <b>${fmtP(s.autoProfitPrice)}</b> (+${s.targetMovePct}%)`,
          `Stop (Auto Loss): <b>${fmtP(s.autoLossPrice)}</b> (-${s.stopMovePct}%)`,
          `Bust Price: ${fmtP(s.bustPrice)} (${s.bustMovePct}%)`,
          `Net R:R: <b>1:${s.netRR}</b> (after 1% open + ${s.roiFeePct}% ROI fee)`,
          `Hold limit: &lt; 7.5h`,
          topReasons ? `\n${topReasons}` : '',
        ]
          .filter(Boolean)
          .join('\n')
      );
    }
  }

  sendRadarAlerts(urgentMoves, marketRegime) {
    if (!this.isConfigured() || !Array.isArray(urgentMoves)) return;
    const now = Date.now();
    const RADAR_COOLDOWN_MS = 30 * 60 * 1000;

    for (const m of urgentMoves) {
      if (!m?.symbol) continue;
      const key = `radar:${m.symbol}:${m.bias}`;
      const last = this.lastAlertTs.get(key) || 0;
      if (now - last < RADAR_COOLDOWN_MS) continue;
      this.lastAlertTs.set(key, now);

      this._safeSend(
        [
          `<b>DESK RADAR [HIGH]: ${m.symbol} — ${m.bias}</b>`,
          `Regime: ${marketRegime || 'Active'}`,
          `Trigger: ${m.trigger}`,
          `Key Level: <b>${m.keyLevel}</b>`,
        ].join('\n')
      );
    }
  }

  _safeSend(text) {
    this.sendMessage(text).catch((err) => {
      console.error('[Telegram] Send failed:', err.message);
    });
  }

  getStatus() {
    return {
      configured: this.isConfigured(),
      activeTrackedSignals: Array.from(this.activeSignals.keys()),
    };
  }
}
