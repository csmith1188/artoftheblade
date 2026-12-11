const crypto = require('crypto');

function stripTrailingSlash(value) {
  return String(value || '').replace(/\/+$/, '');
}

const USERS_MANAGE_SCOPE = 'global.users.manage';
const ANONYMOUS_CLIENT_HEADER = 'X-Anonymous-Client-Id';
const ANONYMOUS_CLIENT_ID_RE = /^[a-f0-9]{32}$/;

let missingConfigLogged = false;

/**
 * Formbar rate-limits anonymous callers by this id (32 hex chars).
 * Generate one up front so invalid API keys surface as auth errors instead of HTTP 428.
 * @returns {string}
 */
function createAnonymousClientId() {
  return crypto.randomBytes(16).toString('hex');
}

/**
 * @param {string|null|undefined} value
 * @returns {string|null}
 */
function normalizeAnonymousClientId(value) {
  const trimmed = String(value || '').trim();
  return ANONYMOUS_CLIENT_ID_RE.test(trimmed) ? trimmed : null;
}

/** Cached Formbar anonymous client id. */
let anonymousClientId =
  normalizeAnonymousClientId(process.env.FORMBAR_ANONYMOUS_CLIENT_ID) ||
  createAnonymousClientId();

/**
 * @param {Object} [overrides]
 * @returns {{ apiUrl: string, apiKey: string, itemId: number|null, fetchImpl: typeof fetch, anonymousClientId: string|null }}
 */
function getConfig(overrides = {}) {
  const itemRaw = overrides.itemId ?? process.env.FORMBAR_BLADE_CHEST_ITEM_ID;
  const parsedItemId = itemRaw === '' || itemRaw == null ? null : Number(itemRaw);

  return {
    apiUrl: stripTrailingSlash(
      overrides.apiUrl ??
        process.env.FORMBAR_API_URL ??
        'https://formbarapi.yorktechapps.com'
    ),
    apiKey: overrides.apiKey ?? process.env.API_KEY ?? '',
    itemId: Number.isInteger(parsedItemId) && parsedItemId > 0 ? parsedItemId : null,
    fetchImpl: overrides.fetchImpl ?? globalThis.fetch.bind(globalThis),
    anonymousClientId:
      overrides.anonymousClientId !== undefined
        ? overrides.anonymousClientId
        : anonymousClientId,
  };
}

/**
 * @param {string|null} value
 */
function setAnonymousClientId(value) {
  const normalized = normalizeAnonymousClientId(value);
  anonymousClientId = normalized || createAnonymousClientId();
}

/**
 * @returns {string|null}
 */
function getAnonymousClientId() {
  return anonymousClientId;
}

/**
 * @param {ReturnType<typeof getConfig>} config
 * @returns {boolean}
 */
function isConfigured(config) {
  return Boolean(
    config.apiUrl &&
      config.apiKey &&
      config.apiKey !== 'your_api_key' &&
      config.itemId != null
  );
}

function logMissingConfigOnce() {
  if (missingConfigLogged) return;
  missingConfigLogged = true;
  console.warn(
    'Formbar Blade Chest sync skipped: set FORMBAR_API_URL, API_KEY, and FORMBAR_BLADE_CHEST_ITEM_ID'
  );
}

/**
 * Read Formbar anonymous client id from response headers if present.
 * @param {{ headers?: { get?: (name: string) => string|null } }} response
 * @returns {string|null}
 */
function readAnonymousClientId(response) {
  if (!response?.headers || typeof response.headers.get !== 'function') {
    return null;
  }
  return response.headers.get(ANONYMOUS_CLIENT_HEADER) || null;
}

/**
 * @param {string} pathName
 * @param {RequestInit & { body?: object }} [options]
 * @param {Object} [overrides]
 */
async function formbarFetch(pathName, options = {}, overrides = {}) {
  const config = getConfig(overrides);
  if (!isConfigured(config)) {
    logMissingConfigOnce();
    const err = new Error('Formbar Blade Chest sync is not configured');
    err.code = 'FORMBAR_SYNC_UNCONFIGURED';
    throw err;
  }

  const url = `${config.apiUrl}${pathName.startsWith('/') ? pathName : `/${pathName}`}`;

  let body = options.body;
  const jsonBody =
    body != null && typeof body === 'object' && !(body instanceof Buffer)
      ? JSON.stringify(body)
      : body;

  /**
   * @param {string|null} clientId
   */
  async function sendOnce(clientId) {
    const headers = {
      api: config.apiKey,
      Accept: 'application/json',
      ...(jsonBody != null ? { 'Content-Type': 'application/json' } : {}),
      ...(clientId ? { [ANONYMOUS_CLIENT_HEADER]: clientId } : {}),
      ...(options.headers || {}),
    };

    const response = await config.fetchImpl(url, {
      ...options,
      headers,
      body: jsonBody,
    });

    let payload = null;
    const text = await response.text();
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = { raw: text };
      }
    }

    return { response, payload };
  }

  // Prefer a valid cached/override id; otherwise mint one Formbar will accept.
  let clientId =
    normalizeAnonymousClientId(config.anonymousClientId) || createAnonymousClientId();
  if (clientId !== anonymousClientId) {
    setAnonymousClientId(clientId);
    clientId = anonymousClientId;
  }

  let { response, payload } = await sendOnce(clientId);

  const responseClientId = normalizeAnonymousClientId(readAnonymousClientId(response));
  if (responseClientId && responseClientId !== anonymousClientId) {
    setAnonymousClientId(responseClientId);
  }

  // If Formbar still demands its own issued id (HTTP 428), retry once with it.
  if (!response.ok && response.status === 428 && responseClientId) {
    clientId = responseClientId;
    ({ response, payload } = await sendOnce(clientId));
    const retriedClientId = normalizeAnonymousClientId(readAnonymousClientId(response));
    if (retriedClientId) {
      setAnonymousClientId(retriedClientId);
    }
  }

  if (!response.ok) {
    const message =
      payload?.error?.message ||
      payload?.message ||
      (typeof payload?.error === 'string' ? payload.error : null) ||
      `Formbar API ${response.status} ${response.statusText}`;
    const err = new Error(message);
    err.status = response.status;
    err.payload = payload;
    throw err;
  }

  return payload;
}

/**
 * @param {number|string} formbarUserId
 * @param {number} [quantity]
 * @param {Object} [overrides]
 */
async function grantBladeChest(formbarUserId, quantity = 1, overrides = {}) {
  const config = getConfig(overrides);
  const qty = Number(quantity);
  if (!formbarUserId || !Number.isInteger(qty) || qty <= 0) {
    throw new Error('Invalid grantBladeChest arguments');
  }

  return formbarFetch(
    `/api/v1/user/${formbarUserId}/inventory/${config.itemId}`,
    {
      method: 'POST',
      body: { quantity: qty },
    },
    overrides
  );
}

/**
 * @param {number|string} formbarUserId
 * @param {number} [quantity]
 * @param {Object} [overrides]
 */
async function consumeBladeChest(formbarUserId, quantity = 1, overrides = {}) {
  const config = getConfig(overrides);
  const qty = Number(quantity);
  if (!formbarUserId || !Number.isInteger(qty) || qty <= 0) {
    throw new Error('Invalid consumeBladeChest arguments');
  }

  return formbarFetch(
    `/api/v1/user/${formbarUserId}/inventory/${config.itemId}`,
    {
      method: 'DELETE',
      body: { quantity: qty },
    },
    overrides
  );
}

/**
 * @param {number|string} formbarUserId
 * @param {Object} [overrides]
 * @returns {Promise<number>}
 */
async function getBladeChestQuantity(formbarUserId, overrides = {}) {
  const config = getConfig(overrides);
  if (!formbarUserId) return 0;

  const payload = await formbarFetch(
    `/api/v1/user/${formbarUserId}/inventory/`,
    { method: 'GET' },
    overrides
  );

  const items = Array.isArray(payload?.data) ? payload.data : [];
  let total = 0;
  for (const item of items) {
    if (Number(item.id) === Number(config.itemId) || item.name === 'Blade Chest') {
      total += Number(item.quantity) || 0;
    }
  }
  return total;
}

/**
 * List raw Formbar inventory rows for a user.
 * @param {number|string} formbarUserId
 * @param {Object} [overrides]
 * @returns {Promise<Array<{ id: number, name?: string, quantity?: number }>>}
 */
async function listUserInventory(formbarUserId, overrides = {}) {
  if (!formbarUserId) return [];
  const payload = await formbarFetch(
    `/api/v1/user/${formbarUserId}/inventory/`,
    { method: 'GET' },
    overrides
  );
  return Array.isArray(payload?.data) ? payload.data : [];
}

/**
 * Sum quantities for specific Formbar item registry ids (no name fallback).
 * @param {number|string} formbarUserId
 * @param {Iterable<number|string>} itemIds
 * @param {Object} [overrides]
 * @returns {Promise<Record<string, number>>} map of itemId string → quantity
 */
async function getItemQuantitiesByIds(formbarUserId, itemIds, overrides = {}) {
  /** @type {Record<string, number>} */
  const wanted = {};
  for (const id of itemIds || []) {
    const n = Number(id);
    if (Number.isInteger(n) && n > 0) wanted[String(n)] = 0;
  }
  if (!formbarUserId || !Object.keys(wanted).length) return wanted;

  const items = await listUserInventory(formbarUserId, overrides);
  for (const item of items) {
    const key = String(item.id);
    if (Object.prototype.hasOwnProperty.call(wanted, key)) {
      wanted[key] += Number(item.quantity) || 0;
    }
  }
  return wanted;
}

/**
 * Grant an arbitrary Formbar item by registry id.
 * @param {number|string} formbarUserId
 * @param {number|string} itemId
 * @param {number} [quantity]
 * @param {Object} [overrides]
 */
async function grantItem(formbarUserId, itemId, quantity = 1, overrides = {}) {
  return grantBladeChest(formbarUserId, quantity, { ...overrides, itemId });
}

/**
 * Compute how many Blade Chests to grant (positive) or consume (negative)
 * so Formbar matches the local authoritative count.
 * @param {number} localChests
 * @param {number} remoteChests
 * @returns {number}
 */
function computeReconcileDelta(localChests, remoteChests) {
  return Number(localChests || 0) - Number(remoteChests || 0);
}

/**
 * @param {{ formbarUserId: number|string, localChests: number }} params
 * @param {Object} [overrides]
 * @returns {Promise<{ ok: boolean, delta: number, remote: number }>}
 */
async function applyReconcileDelta({ formbarUserId, localChests }, overrides = {}) {
  const remote = await getBladeChestQuantity(formbarUserId, overrides);
  const delta = computeReconcileDelta(localChests, remote);

  if (delta > 0) {
    await grantBladeChest(formbarUserId, delta, overrides);
  } else if (delta < 0) {
    await consumeBladeChest(formbarUserId, Math.abs(delta), overrides);
  }

  return { ok: true, delta, remote };
}

/**
 * Verify the configured API key can manage user inventories.
 * @param {Object} [overrides]
 * @returns {Promise<boolean>}
 */
async function verifyInventoryPermissions(overrides = {}) {
  const config = getConfig(overrides);
  if (!isConfigured(config)) {
    logMissingConfigOnce();
    return false;
  }

  try {
    const payload = await formbarFetch('/api/v1/user/me', { method: 'GET' }, overrides);
    const scopes = payload?.data?.scopes?.global || [];
    const hasManage = Array.isArray(scopes) && scopes.includes(USERS_MANAGE_SCOPE);
    if (!hasManage) {
      console.warn(
        `Formbar API_KEY lacks ${USERS_MANAGE_SCOPE}; Blade Chest inventory sync will fail until a Manager key is configured`
      );
      return false;
    }
    console.log('Formbar Blade Chest sync: API key has inventory manage permission');
    return true;
  } catch (err) {
    const message = String(err.message || err);
    if (/invalid api key/i.test(message)) {
      console.warn(
        'Formbar Blade Chest sync: API_KEY was rejected by Formbar HTTP auth. ' +
          'Regenerate a Manager API key on Formbar RC (formbarapi) and update API_KEY in .env. ' +
          'Note: Socket.IO "Connected to Formbar API" does not prove the key is valid for REST inventory calls.'
      );
    } else {
      console.warn('Formbar Blade Chest sync: could not verify API permissions:', message);
    }
    return false;
  }
}

module.exports = {
  USERS_MANAGE_SCOPE,
  ANONYMOUS_CLIENT_HEADER,
  getConfig,
  isConfigured,
  getAnonymousClientId,
  setAnonymousClientId,
  formbarFetch,
  grantBladeChest,
  consumeBladeChest,
  getBladeChestQuantity,
  listUserInventory,
  getItemQuantitiesByIds,
  grantItem,
  computeReconcileDelta,
  applyReconcileDelta,
  verifyInventoryPermissions,
};
