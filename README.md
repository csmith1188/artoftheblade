# Art of the Blade

Formbar multiplayer spinning top arena — build tops and fight them.

## Setup

1. Copy `.env.example` to `.env` and fill in values.
2. Install dependencies and initialize the database:

```bash
npm install
npm run init-db
npm start
```

Open [http://localhost:3000](http://localhost:3000). Unauthenticated users are sent through Formbar OAuth.

## Formbar RC configuration

Formbar is split into a web client and an API/socket server. Third-party apps use the [legacy OAuth redirect flow](https://github.com/csmith1188/Formbar.js/blob/RC/wiki/Formbar%20Passport%20(Oauth%20Login).md).

| Variable | Purpose | Production example |
| --- | --- | --- |
| `FORMBAR_CLIENT_URL` | Host for `/oauth?redirectURL=...` | `https://formbeta.yorktechapps.com` |
| `FORMBAR_API_URL` | REST `/api/v1` + Socket.IO | `https://formbarapi.yorktechapps.com` |
| `THIS_URL` | OAuth callback on this app | `http://localhost:3000/login` |
| `API_KEY` | Formbar user API key (Manager recommended) | from Formbar profile / API |
| `FORMBAR_BLADE_CHEST_ITEM_ID` | Formbar `item_registry.id` for Blade Chest | from registration SQL |

`AUTH_URL` is still accepted as an alias for `FORMBAR_CLIENT_URL`.

Local Formbar.js usually runs the API at `http://localhost:420` and the client at `http://localhost:5173`.

### Verify login

1. Visit `/login` — you should land on the Formbar client OAuth page.
2. After signing in, Formbar redirects back with `?token=` and this app validates it via `GET /api/v1/user/me`.
3. Server logs should show `Connected to Formbar API` when `API_KEY` is set.

## Blade Chests (Formbar inventory)

Formbar inventory is the **only** chest balance. Local `users.chests` is legacy and kept at `0` after migration.

### 1. Register the item on Formbar

Run [`scripts/register-blade-chest.sql`](scripts/register-blade-chest.sql) against the Formbar database, then set:

```env
FORMBAR_BLADE_CHEST_ITEM_ID=<returned id>
```

### 2. API key permissions

`API_KEY` must be a **current Formbar RC** user API key for a **Manager** account (scope `global.users.manage`) so the server can grant/remove Blade Chests for any player.

Regenerate the key on Formbar (profile / API key UI against `formbarapi`), then update `.env`. Legacy keys from older Formbar installs are rejected with `Invalid API key provided`.

On startup, the app checks `/api/v1/user/me`. Socket.IO logging `Connected to Formbar API` only means the transport connected — it does **not** prove the REST API key is valid.

### 3. When chests change

| Game event | Formbar action |
| --- | --- |
| New user (starter 3 chests) | `POST` quantity 3 |
| PvP match win | `POST` quantity 1 |
| Bot round win | `POST` quantity 1 |
| Successful chest open | `DELETE` quantity 1 |

Failed Formbar calls are logged and stored in `formbar_chest_events` for retry. Duplicate source keys are ignored so retries do not double-apply.

### 4. One-time migration (local → Formbar)

If players still have chests in the local SQLite `users.chests` column, move them to Formbar then clear local:

```bash
npm run migrate-local-chests-to-formbar
```

### 5. Retry failed Formbar events

```bash
npm run reconcile-formbar-chests
```

### Tests

```bash
npm test
```
