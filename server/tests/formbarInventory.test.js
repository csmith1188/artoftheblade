const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const formbarInventory = require('../formbarInventory');

describe('formbarInventory', () => {
  const prevEnv = { ...process.env };

  beforeEach(() => {
    process.env.FORMBAR_API_URL = 'https://formbar.test';
    process.env.API_KEY = 'test-api-key';
    process.env.FORMBAR_BLADE_CHEST_ITEM_ID = '42';
    formbarInventory.setAnonymousClientId(null);
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in prevEnv)) delete process.env[key];
    }
    Object.assign(process.env, prevEnv);
    formbarInventory.setAnonymousClientId(null);
  });

  it('computeReconcileDelta returns local minus remote', () => {
    assert.equal(formbarInventory.computeReconcileDelta(5, 2), 3);
    assert.equal(formbarInventory.computeReconcileDelta(1, 4), -3);
    assert.equal(formbarInventory.computeReconcileDelta(3, 3), 0);
  });

  function okResponse(body) {
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: () => null },
      text: async () => JSON.stringify(body),
    };
  }

  it('grantBladeChest POSTs quantity with api header', async () => {
    /** @type {RequestInit|null} */
    let captured = null;
    let capturedUrl = '';

    const fetchImpl = async (url, options) => {
      capturedUrl = String(url);
      captured = options;
      return okResponse({
        success: true,
        data: { userId: 7, itemId: 42, quantity: 1 },
      });
    };

    await formbarInventory.grantBladeChest(7, 1, { fetchImpl });

    assert.equal(capturedUrl, 'https://formbar.test/api/v1/user/7/inventory/42');
    assert.equal(captured?.method, 'POST');
    assert.equal(captured?.headers?.api, 'test-api-key');
    assert.equal(captured?.body, JSON.stringify({ quantity: 1 }));
  });

  it('sends a valid X-Anonymous-Client-Id on requests', async () => {
    /** @type {Record<string, string>|null} */
    let capturedHeaders = null;

    const fetchImpl = async (_url, options) => {
      capturedHeaders = options.headers;
      return okResponse({
        success: true,
        data: { scopes: { global: ['global.users.manage'] } },
      });
    };

    formbarInventory.setAnonymousClientId(null);
    const ok = await formbarInventory.verifyInventoryPermissions({ fetchImpl });

    assert.equal(ok, true);
    assert.match(capturedHeaders?.['X-Anonymous-Client-Id'] || '', /^[a-f0-9]{32}$/);
  });

  it('retries once when Formbar returns 428 with its own client id', async () => {
    const calls = [];
    const serverIssuedId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

    const fetchImpl = async (_url, options) => {
      calls.push(options.headers);
      if (options.headers?.['X-Anonymous-Client-Id'] !== serverIssuedId) {
        return {
          ok: false,
          status: 428,
          statusText: 'Precondition Required',
          headers: {
            get: (name) =>
              name.toLowerCase() === 'x-anonymous-client-id' ? serverIssuedId : null,
          },
          text: async () =>
            JSON.stringify({
              error: {
                message:
                  'The X-Anonymous-Client-Id header is required. Retry the request with the value provided in this response.',
              },
            }),
        };
      }

      return okResponse({
        success: true,
        data: { scopes: { global: ['global.users.manage'] } },
      });
    };

    const ok = await formbarInventory.verifyInventoryPermissions({
      fetchImpl,
      anonymousClientId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    });

    assert.equal(ok, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[1]['X-Anonymous-Client-Id'], serverIssuedId);
    assert.equal(formbarInventory.getAnonymousClientId(), serverIssuedId);
  });

  it('consumeBladeChest DELETEs quantity with api header', async () => {
    /** @type {RequestInit|null} */
    let captured = null;
    let capturedUrl = '';

    const fetchImpl = async (url, options) => {
      capturedUrl = String(url);
      captured = options;
      return okResponse({ success: true, data: {} });
    };

    await formbarInventory.consumeBladeChest(9, 1, { fetchImpl });

    assert.equal(capturedUrl, 'https://formbar.test/api/v1/user/9/inventory/42');
    assert.equal(captured?.method, 'DELETE');
    assert.equal(captured?.headers?.api, 'test-api-key');
    assert.equal(captured?.body, JSON.stringify({ quantity: 1 }));
  });

  it('getBladeChestQuantity sums matching item rows', async () => {
    const fetchImpl = async () =>
      okResponse({
        success: true,
        data: [
          { id: 42, name: 'Blade Chest', quantity: 2 },
          { id: 99, name: 'Other', quantity: 5 },
          { id: 42, name: 'Blade Chest', quantity: 1 },
        ],
      });

    const qty = await formbarInventory.getBladeChestQuantity(3, { fetchImpl });
    assert.equal(qty, 3);
  });

  it('applyReconcileDelta grants when local is ahead', async () => {
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push({ url: String(url), method: options.method, body: options.body });
      if (String(url).endsWith('/inventory/')) {
        return okResponse({
          success: true,
          data: [{ id: 42, name: 'Blade Chest', quantity: 1 }],
        });
      }
      return okResponse({ success: true, data: {} });
    };

    const result = await formbarInventory.applyReconcileDelta(
      { formbarUserId: 5, localChests: 4 },
      { fetchImpl }
    );

    assert.equal(result.delta, 3);
    assert.equal(result.remote, 1);
    assert.equal(calls[1].method, 'POST');
    assert.equal(calls[1].body, JSON.stringify({ quantity: 3 }));
  });

  it('verifyInventoryPermissions warns without manage scope', async () => {
    const fetchImpl = async () =>
      okResponse({
        success: true,
        data: { scopes: { global: ['global.pools.manage'] } },
      });

    const ok = await formbarInventory.verifyInventoryPermissions({ fetchImpl });
    assert.equal(ok, false);
  });

  it('verifyInventoryPermissions succeeds with manage scope', async () => {
    const fetchImpl = async () =>
      okResponse({
        success: true,
        data: { scopes: { global: ['global.users.manage'] } },
      });

    const ok = await formbarInventory.verifyInventoryPermissions({ fetchImpl });
    assert.equal(ok, true);
  });
});
