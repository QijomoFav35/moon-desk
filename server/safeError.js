/**
 * Strips API keys, bearer tokens, bot tokens, and query secrets from error messages
 * so background job failures can be logged safely without leaking credentials.
 */
export function sanitizeError(err) {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  return raw
    .replace(/(key|token|apikey|api_key|secret)=([^&\s]+)/gi, '$1=[REDACTED]')
    .replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/https?:\/\/[^\s]+/g, (url) => {
      try {
        const u = new URL(url);
        return `${u.origin}${u.pathname}`;
      } catch {
        return '[URL]';
      }
    })
    .slice(0, 240);
}

export function logStepFailure(scope, step, err) {
  const msg = sanitizeError(err);
  console.error(`[${scope}] ${step} failed: ${msg}`);
  return msg;
}
