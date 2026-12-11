function normalizeUrlBase(url, fallback) {
  const raw = String(url || '').trim();
  if (!raw) return fallback;
  return raw.replace(/\/+$/, '');
}

const port = Number(process.env.PORT) || 3000;
const sessionSecret = String(process.env.SESSION_SECRET || 'your_secret_key').trim();
const formbarClientUrl = normalizeUrlBase(
  process.env.FORMBAR_CLIENT_URL || process.env.AUTH_URL,
  'https://formbeta.yorktechapps.com'
);
const formbarApiUrl = normalizeUrlBase(
  process.env.FORMBAR_API_URL,
  'https://formbarapi.yorktechapps.com'
);
const thisUrl = String(process.env.THIS_URL || `http://localhost:${port}/login`).trim();
const apiKey = String(process.env.API_KEY || '').trim();
const quizbankUrl = normalizeUrlBase(process.env.QUIZBANK_URL, 'http://localhost:3000');
const defaultUrlPick = String(process.env.DEFAULT_URL_PICK || '').trim();

/**
 * Parse FORMBAR_SPECIAL_ITEM_IDS JSON map: { "striker-red": 12, ... }
 * @returns {Record<string, number>}
 */
function parseSpecialItemIds() {
  const raw = String(process.env.FORMBAR_SPECIAL_ITEM_IDS || '').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    /** @type {Record<string, number>} */
    const out = {};
    for (const [key, value] of Object.entries(parsed)) {
      const id = Number(value);
      if (key && Number.isInteger(id) && id > 0) {
        out[String(key)] = id;
      }
    }
    return out;
  } catch {
    console.warn('FORMBAR_SPECIAL_ITEM_IDS is not valid JSON; ignoring');
    return {};
  }
}

const formbarSpecialItemIds = parseSpecialItemIds();

module.exports = {
  port,
  sessionSecret,
  formbarClientUrl,
  formbarApiUrl,
  /** Alias used by Formbar REST helpers (same host as inventory API). */
  authUrl: formbarApiUrl,
  thisUrl,
  apiKey,
  quizbankUrl,
  defaultUrlPick,
  formbarSpecialItemIds,
};
