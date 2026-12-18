import { logStepFailure } from '../safeError.js';

const STORAGE_KEY_ALERTS = 'phase5_alert_outcomes_v1';
const STORAGE_KEY_CONFIG = 'phase5_bot_config_v1';

function fmtPx(v) {
  if (v == null || Number.isNaN(Number(v))) return '—';
  const n = Number(v);
  const digits = Math.abs(n) < 5 ? 4 : 2;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

function fmtExpiryUtc(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

export function formatTradeAlertMessage(alert) {
  const dir = alert.direction.toUpperCase();
  const whyLines = (alert.reasons || []).map((r) => `• ${r}`).join('\n');
  return [
    `<b>[${dir}] ${alert.asset} · ${alert.timeframe}</b>`,
    `<b>Why:</b>\n${whyLines}`,
    `<b>Entry:</b> ${fmtPx(alert.entry)}  |  <b>Stop:</b> ${fmtPx(alert.stop)}  |  <b>Target:</b> ${fmtPx(alert.target)} · <b>R:R 1:${alert.rewardRisk}</b>`,
    `<b>Suggested max leverage:</b> ${alert.suggestedMaxLeverage}x (liq beyond stop w/ buffer) · Risk ${alert.riskPct}% ($${alert.riskUsd} → $${Number(alert.positionUsd || 0).toLocaleString()} size)`,
    `<b>Backtest:</b> ${alert.backtest.winRate}% win rate · ${alert.backtest.expectancyR >= 0 ? '+' : ''}${alert.backtest.expectancyR}R expectancy (${alert.timeframe} ${alert.pattern})`,
    `<b>Expires:</b> ${fmtExpiryUtc(alert.expiresAt)}`,
  ].join('\n');
}

export function formatHeadsUpMessage(alert) {
  const dirTag = alert.direction && alert.direction !== 'none' ? ` (${alert.direction.toUpperCase()})` : '';
  const whyLines = (alert.reasons || []).map((r) => `• ${r}`).join('\n');
  return [
    `<b>[HEADS-UP] ${alert.asset}${dirTag}</b>`,
    `<b>Why:</b>\n${whyLines}`,
    alert.eventRisk ? `<i>Note: Scheduled high-impact event risk window active.</i>` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function parseMuteDurationMs(arg = '1h') {
  const m = String(arg).trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(m|min|h|hr|d)?$/);
  if (!m) return 60 * 60 * 1000;
  const val = parseFloat(m[1]);
  const unit = m[2] || 'h';
  if (unit.startsWith('m')) return Math.round(val * 60 * 1000);
  if (unit.startsWith('d')) return Math.round(val * 24 * 3600 * 1000);
  return Math.round(val * 3600 * 1000);
}

export class DeskTelegramBot {
  constructor({ store = null, defaultWatchlist = ['BTC', 'ETH', 'SOL', 'NVDA', 'PLTR', 'AMD', 'META', 'TSLA', 'XAU/USD'] } = {}) {
    this.store = store;
    this.pgPool = null;
    this.config = {
      watchlist: [...defaultWatchlist],
      riskPct: 1,
      accountSize: 1000,
      cooldownHours: 4,
      mutedUntil: 0,
      allowDuringEventRisk: false,
      lastDailySummaryDate: null,
    };
    this.alerts = [];
    this.cooldowns = new Map(); // "ASSET:direction" -> ts
    this.updateOffset = 0;
    this.pollTimer = null;
    this.summaryTimer = null;
  }

  isConfigured() {
    return Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
  }

  async init() {
    if (process.env.DATABASE_URL) {
      try {
        const { default: pg } = await import('pg');
        this.pgPool = new pg.Pool({
          connectionString: process.env.DATABASE_URL,
          ssl: process.env.DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false },
        });
        await this.pgPool.query(`
          CREATE TABLE IF NOT EXISTS desk_alert_log (
            id TEXT PRIMARY KEY,
            type TEXT NOT NULL,
            asset TEXT NOT NULL,
            direction TEXT NOT NULL,
            timeframe TEXT,
            pattern TEXT,
            entry DOUBLE PRECISION,
            stop DOUBLE PRECISION,
            target DOUBLE PRECISION,
            reward_risk DOUBLE PRECISION,
            status TEXT NOT NULL DEFAULT 'open',
            exit_price DOUBLE PRECISION,
            result_r DOUBLE PRECISION,
            created_at TIMESTAMPTZ NOT NULL,
            resolved_at TIMESTAMPTZ,
            payload JSONB
          )
        `);
        const res = await this.pgPool.query(
          `SELECT * FROM desk_alert_log ORDER BY created_at DESC LIMIT 300`
        );
        this.alerts = res.rows.map((r) => ({
          ...(r.payload || {}),
          id: r.id,
          type: r.type,
          asset: r.asset,
          direction: r.direction,
          status: r.status,
          exitPrice: r.exit_price != null ? Number(r.exit_price) : null,
          resultR: r.result_r != null ? Number(r.result_r) : null,
          createdAt: new Date(r.created_at).toISOString(),
          resolvedAt: r.resolved_at ? new Date(r.resolved_at).toISOString() : null,
        }));
      } catch (err) {
        logStepFailure('DeskTelegramBot', 'postgres init (falling back to store)', err);
        this.pgPool = null;
      }
    }

    if (this.store) {
      const savedCfg = await this.store.load(STORAGE_KEY_CONFIG);
      if (savedCfg && typeof savedCfg === 'object') {
        this.config = { ...this.config, ...savedCfg };
      }
      if (!this.pgPool) {
        const savedAlerts = await this.store.load(STORAGE_KEY_ALERTS);
        if (Array.isArray(savedAlerts)) this.alerts = savedAlerts.slice(0, 300);
      }
    }
  }

  async _saveConfig() {
    if (this.store) await this.store.save(STORAGE_KEY_CONFIG, this.config);
  }

  async _persistAlert(rec) {
    if (this.pgPool) {
      try {
        await this.pgPool.query(
          `INSERT INTO desk_alert_log
            (id, type, asset, direction, timeframe, pattern, entry, stop, target, reward_risk, status, exit_price, result_r, created_at, resolved_at, payload)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
           ON CONFLICT (id) DO UPDATE SET
             status = EXCLUDED.status,
             exit_price = EXCLUDED.exit_price,
             result_r = EXCLUDED.result_r,
             resolved_at = EXCLUDED.resolved_at`,
          [
            rec.id,
            rec.type,
            rec.asset,
            rec.direction,
            rec.timeframe || null,
            rec.pattern || null,
            rec.entry ?? null,
            rec.stop ?? null,
            rec.target ?? null,
            rec.rewardRisk ?? null,
            rec.status,
            rec.exitPrice ?? null,
            rec.resultR ?? null,
            rec.createdAt,
            rec.resolvedAt || null,
            JSON.stringify(rec),
          ]
        );
        return;
      } catch (err) {
        logStepFailure('DeskTelegramBot', 'postgres upsert', err);
      }
    }
    if (this.store) {
      await this.store.save(STORAGE_KEY_ALERTS, this.alerts.slice(0, 300));
    }
  }

  async sendMessage(text, chatIdOverride = null) {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = chatIdOverride || process.env.TELEGRAM_CHAT_ID;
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

  /**
   * Enforces mute + 4h per-asset/direction cooldown, logs the alert to DB, and sends via Telegram.
   */
  async dispatchAlert(alert, { force = false } = {}) {
    if (!alert) return { sent: false, reason: 'empty_alert' };
    const now = Date.now();

    if (!force && this.config.mutedUntil > now) {
      return { sent: false, reason: 'muted' };
    }

    const cdKey = `${alert.asset}:${alert.direction}:${alert.type}`;
    const cdMs = (this.config.cooldownHours || 4) * 3600 * 1000;
    const lastTs = this.cooldowns.get(cdKey) || 0;
    if (!force && now - lastTs < cdMs) {
      return { sent: false, reason: 'cooldown' };
    }

    const text =
      alert.type === 'TRADE_ALERT'
        ? formatTradeAlertMessage(alert)
        : formatHeadsUpMessage(alert);

    const record = {
      ...alert,
      status: alert.type === 'TRADE_ALERT' ? 'open' : 'logged',
      exitPrice: null,
      resultR: null,
      resolvedAt: null,
    };

    this.cooldowns.set(cdKey, now);
    this.alerts.unshift(record);
    if (this.alerts.length > 300) this.alerts.length = 300;
    await this._persistAlert(record);

    if (this.isConfigured()) {
      await this.sendMessage(text);
      return { sent: true, text, record };
    }
    return { sent: false, reason: 'telegram_not_configured', text, record };
  }

  /**
   * Evaluates open TRADE_ALERT records against live prices and marks hit_target / stopped_out / expired.
   */
  async evaluateOpenAlerts(priceMap = {}, nowTs = Date.now()) {
    let updated = 0;
    for (const rec of this.alerts) {
      if (rec.type !== 'TRADE_ALERT' || rec.status !== 'open') continue;
      const livePx = priceMap[rec.asset];
      const expired = rec.expiresAt && nowTs >= Date.parse(rec.expiresAt);
      const isLong = rec.direction === 'long';
      const risk = Math.abs(rec.entry - rec.stop);

      let newStatus = null;
      let exitPrice = null;

      if (livePx && livePx > 0) {
        if ((isLong && livePx <= rec.stop) || (!isLong && livePx >= rec.stop)) {
          newStatus = 'stopped_out';
          exitPrice = rec.stop;
        } else if ((isLong && livePx >= rec.target) || (!isLong && livePx <= rec.target)) {
          newStatus = 'hit_target';
          exitPrice = rec.target;
        }
      }
      if (!newStatus && expired) {
        newStatus = 'expired';
        exitPrice = livePx && livePx > 0 ? livePx : rec.entry;
      }

      if (newStatus) {
        const rawDiff = isLong ? exitPrice - rec.entry : rec.entry - exitPrice;
        const resultR = risk > 0 ? Number((rawDiff / risk).toFixed(2)) : 0;
        rec.status = newStatus;
        rec.exitPrice = exitPrice;
        rec.resultR = resultR;
        rec.resolvedAt = new Date(nowTs).toISOString();
        await this._persistAlert(rec);
        updated += 1;

        if (this.isConfigured()) {
          const label =
            newStatus === 'hit_target'
              ? 'TARGET HIT'
              : newStatus === 'stopped_out'
              ? 'STOPPED OUT'
              : 'EXPIRED';
          this.sendMessage(
            `<b>[${label}] ${rec.asset} ${rec.direction.toUpperCase()}</b>\nExit: ${fmtPx(exitPrice)} (Entry ${fmtPx(rec.entry)}) · Result: <b>${resultR >= 0 ? '+' : ''}${resultR}R</b>`
          ).catch(() => {});
        }
      }
    }
    return updated;
  }

  /**
   * Handles interactive Telegram bot commands:
   * /status, /watchlist add <SYM>, /watchlist remove <SYM>, /mute <1h|off>, /risk <1>
   */
  async handleCommand(rawText, enabledCount = 0) {
    const text = String(rawText || '').trim();
    const parts = text.split(/\s+/);
    const cmd = (parts[0] || '').toLowerCase();

    if (cmd === '/status') {
      const open = this.alerts.filter((a) => a.type === 'TRADE_ALERT' && a.status === 'open').length;
      const muted =
        this.config.mutedUntil > Date.now()
          ? `Muted until ${fmtExpiryUtc(new Date(this.config.mutedUntil).toISOString())}`
          : 'Active';
      return [
        `<b>Moon Desk Bot Status</b>`,
        `State: <b>${muted}</b>`,
        `Risk per trade: <b>${this.config.riskPct}%</b> ($${((this.config.accountSize * this.config.riskPct) / 100).toFixed(2)})`,
        `Cooldown: <b>${this.config.cooldownHours}h</b> per asset/direction`,
        `Backtest-enabled setups: <b>${enabledCount}</b>`,
        `Open tracked alerts: <b>${open}</b>`,
        `Watchlist (${this.config.watchlist.length}): ${this.config.watchlist.join(', ')}`,
      ].join('\n');
    }

    if (cmd === '/watchlist') {
      const action = (parts[1] || '').toLowerCase();
      const sym = (parts[2] || '').toUpperCase();
      if (action === 'add' && sym) {
        if (!this.config.watchlist.includes(sym)) {
          this.config.watchlist.push(sym);
          await this._saveConfig();
        }
        return `Added <b>${sym}</b>. Watchlist: ${this.config.watchlist.join(', ')}`;
      }
      if (action === 'remove' && sym) {
        this.config.watchlist = this.config.watchlist.filter((s) => s !== sym);
        await this._saveConfig();
        return `Removed <b>${sym}</b>. Watchlist: ${this.config.watchlist.join(', ')}`;
      }
      return `Usage: <code>/watchlist add SOL</code> or <code>/watchlist remove TSLA</code>`;
    }

    if (cmd === '/mute') {
      const arg = (parts[1] || '1h').toLowerCase();
      if (arg === 'off' || arg === '0') {
        this.config.mutedUntil = 0;
        await this._saveConfig();
        return `Alerts <b>unmuted</b>.`;
      }
      const ms = parseMuteDurationMs(arg);
      this.config.mutedUntil = Date.now() + ms;
      await this._saveConfig();
      return `Alerts muted for <b>${arg}</b> (until ${fmtExpiryUtc(new Date(this.config.mutedUntil).toISOString())}).`;
    }

    if (cmd === '/risk') {
      const val = parseFloat(parts[1]);
      if (!Number.isFinite(val) || val < 0.1 || val > 10) {
        return `Usage: <code>/risk 1</code> (between 0.1 and 10%)`;
      }
      this.config.riskPct = Number(val.toFixed(2));
      await this._saveConfig();
      return `Risk per trade updated to <b>${this.config.riskPct}%</b>.`;
    }

    return `Commands: <code>/status</code>, <code>/watchlist add|remove SYM</code>, <code>/mute 1h</code>, <code>/risk 1</code>`;
  }

  buildDailySummary(nowTs = Date.now()) {
    const cutoff = nowTs - 24 * 3600 * 1000;
    const recent = this.alerts.filter((a) => Date.parse(a.createdAt) >= cutoff);
    const trades = recent.filter((a) => a.type === 'TRADE_ALERT');
    const headsUp = recent.filter((a) => a.type === 'HEADS_UP');
    const closed = trades.filter((a) => a.status !== 'open');
    const wins = closed.filter((a) => a.status === 'hit_target').length;
    const losses = closed.filter((a) => a.status === 'stopped_out').length;
    const expired = closed.filter((a) => a.status === 'expired').length;
    const netR = Number(closed.reduce((s, a) => s + (Number(a.resultR) || 0), 0).toFixed(2));
    const winRate = closed.length > 0 ? `${Math.round((wins / closed.length) * 100)}%` : '—';

    return [
      `<b>Moon Desk — Daily Summary (Last 24h)</b>`,
      `Trade Alerts: <b>${trades.length}</b>  |  Heads-Up Alerts: <b>${headsUp.length}</b>`,
      `Outcomes: <b>${wins}</b> Hit Target · <b>${losses}</b> Stopped Out · <b>${expired}</b> Expired`,
      `Target Win Rate: <b>${winRate}</b>  |  Net R: <b>${netR >= 0 ? '+' : ''}${netR}R</b>`,
    ].join('\n');
  }

  startPolling(getEnabledCount = () => 0) {
    if (!this.isConfigured()) return;

    // Poll Telegram inbound commands every 5s (restricted to authorized TELEGRAM_CHAT_ID)
    this.pollTimer = setInterval(async () => {
      try {
        const token = process.env.TELEGRAM_BOT_TOKEN;
        const allowedChat = String(process.env.TELEGRAM_CHAT_ID);
        const url = `https://api.telegram.org/bot${encodeURIComponent(token)}/getUpdates?offset=${this.updateOffset}&timeout=0`;
        const res = await fetch(url);
        if (!res.ok) return;
        const json = await res.json();
        for (const u of json?.result || []) {
          this.updateOffset = Math.max(this.updateOffset, u.update_id + 1);
          const msg = u.message;
          if (!msg?.text || String(msg.chat?.id) !== allowedChat) continue;
          if (!msg.text.startsWith('/')) continue;
          const reply = await this.handleCommand(msg.text, getEnabledCount());
          await this.sendMessage(reply, allowedChat);
        }
      } catch {
        // Silent retry on transient network hiccup
      }
    }, 5000);

    // Daily summary check every 60s (fires once daily at 21:00 UTC)
    this.summaryTimer = setInterval(async () => {
      try {
        const now = new Date();
        const dateKey = now.toISOString().slice(0, 10);
        if (now.getUTCHours() === 21 && now.getUTCMinutes() < 5 && this.config.lastDailySummaryDate !== dateKey) {
          this.config.lastDailySummaryDate = dateKey;
          await this._saveConfig();
          await this.sendMessage(this.buildDailySummary(Date.now()));
        }
      } catch (err) {
        logStepFailure('DeskTelegramBot', 'daily summary', err);
      }
    }, 60 * 1000);
  }

  stop() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.summaryTimer) clearInterval(this.summaryTimer);
  }
}
