import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { logStepFailure } from './safeError.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LOCAL_STATE_PATH = path.resolve(__dirname, '../data/state.json');

/**
 * Persists OI history, 4h Sharp Net history, and latest Desk Radar across restarts/deploys.
 * Uses Upstash Redis REST API when UPSTASH_REDIS_REST_URL & UPSTASH_REDIS_REST_TOKEN are set;
 * falls back to local JSON file storage automatically.
 */
export class StateStore {
  constructor() {
    this.upstashUrl = process.env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, '') || null;
    this.upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN || null;
  }

  getMode() {
    return this.upstashUrl && this.upstashToken ? 'upstash' : 'local-file';
  }

  async load(key) {
    if (this.upstashUrl && this.upstashToken) {
      try {
        const res = await fetch(`${this.upstashUrl}/get/${encodeURIComponent(key)}`, {
          headers: { Authorization: `Bearer ${this.upstashToken}` },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        return json?.result ? JSON.parse(json.result) : null;
      } catch (err) {
        logStepFailure('StateStore', `upstash load(${key})`, err);
        return null;
      }
    }

    try {
      if (!fs.existsSync(LOCAL_STATE_PATH)) return null;
      const all = JSON.parse(fs.readFileSync(LOCAL_STATE_PATH, 'utf8'));
      return all?.[key] ?? null;
    } catch (err) {
      logStepFailure('StateStore', `local load(${key})`, err);
      return null;
    }
  }

  async save(key, value) {
    if (this.upstashUrl && this.upstashToken) {
      try {
        const res = await fetch(`${this.upstashUrl}/set/${encodeURIComponent(key)}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.upstashToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(JSON.stringify(value)),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return true;
      } catch (err) {
        logStepFailure('StateStore', `upstash save(${key})`, err);
        return false;
      }
    }

    try {
      const dir = path.dirname(LOCAL_STATE_PATH);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      let all = {};
      if (fs.existsSync(LOCAL_STATE_PATH)) {
        try {
          all = JSON.parse(fs.readFileSync(LOCAL_STATE_PATH, 'utf8'));
        } catch {
          all = {};
        }
      }
      all[key] = value;
      fs.writeFileSync(LOCAL_STATE_PATH, JSON.stringify(all));
      return true;
    } catch (err) {
      logStepFailure('StateStore', `local save(${key})`, err);
      return false;
    }
  }
}
