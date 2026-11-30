# Coupon List App

This app supports multiple isolated coupon lists, each with a redeem-only share link and a separate private management link. Lists can run in either `sequential` or `open` mode.

## Run locally

### Node.js

Requires Node.js 22.13 or newer (Node.js 24 LTS recommended) for built-in SQLite support.

```bash
npm install
npm start
```

Then browse to:

- http://localhost:3000/
- http://localhost:3000/new

### Docker

```bash
docker compose up --build
```

Then browse to http://localhost:3000/new to create a list.

## Main routes

- `/new` — create a new list
- `/l/:listId` — public redeem page
- `/l/:listId/manage?key=:secret` — creator management page

## Creation flow

Open `/new`, add coupons using the title and description fields, choose a mode, and submit. Use **Add coupon**, **Remove**, **Move up**, and **Move down** to arrange the list. The server returns:

- redeem link
- private management link
- QR code image for the redeem link

The title is shown on the public redeem page and can be changed later from the management page.
Optionally select **Use Christmas design** to give the redeem page a festive color scheme. Existing lists and new lists without this option keep the standard design.

### Visual editor and bulk import

The creation and management pages share the same visual coupon editor. Reordering moves the complete coupon, including its description. Empty coupons must be filled in or removed before saving.

Expand **Bulk import** to paste a JSON array, a JSON object with a `coupons` array, or one `Title | Description` per line. You can also load a `.json` or `.txt` file. Select **Import coupons** to replace the current editor contents, then make any changes using the fields. Invalid imports leave the existing fields unchanged.

Management saves still replace the list's coupons and reset redemption progress and Undo, as before; the editor displays a reminder.

### Sharing a created list

- Use **Copy redeem link** to copy the link for the recipient.
- Use **Copy private management link** to save your editing link privately. Do not send it to the recipient.
- Use **Download gift card** to save a PNG containing the list title and redemption QR code. The card matches the selected standard or Christmas design and never includes the management link.
- If clipboard access is unavailable or denied (for example, on a non-HTTPS deployment), copy the visible link manually. The links remain available if copying or downloading fails.

Gift cards are generated in your browser without an external image service.

## Undoing a coupon action

After redeeming or skipping a coupon, an **Undo** button and countdown appear for five seconds. Undo restores the previous coupon states, including re-locking the next coupon in sequential mode. It also works after redeeming the final coupon.

Only the most recent action on a list can be undone. Another coupon action or a management edit replaces/cancels the previous undo opportunity. Refreshing the page does not restart the countdown. The server enforces the deadline, so actions cannot be undone after it expires.

## Tests

```bash
npm test
```

Tests cover bulk import validation, SQLite migration and rollback, concurrent requests from separate server processes, sharing controls and gift cards, plus Undo state restoration, persistence, and expiry.

## API reference

### Create list

```http
POST /api/lists
Content-Type: application/json
```

Body example:

```json
{
  "mode": "sequential",
  "title": "Birthday treats",
  "christmasDesign": false,
  "coupons": [
    { "title": "Free coffee", "description": "Complimentary coffee for one person." },
    { "title": "Movie night", "description": "Two tickets for a weekend screening." }
  ]
}
```

Response example:

```json
{
  "id": "b622d4d1-7f5a-456f-b846-fb22a26d1a3d",
  "redeemId": "b622d4d1-7f5a-456f-b846-fb22a26d1a3d",
  "mode": "sequential",
  "redeemLink": "http://localhost:3000/l/b622d4d1-7f5a-456f-b846-fb22a26d1a3d",
  "managementLink": "http://localhost:3000/l/b622d4d1-7f5a-456f-b846-fb22a26d1a3d/manage?key=abc123",
  "qrCode": "data:image/png;base64,...",
  "managementKey": "abc123"
}
```

### Fetch public list

```http
GET /api/lists/:listId
```

Returns the current list state for rendering the share page.
The `christmasDesign` boolean indicates whether the festive design is enabled; it defaults to `false` for older lists.

### Fetch list in management mode

```http
GET /api/lists/:listId/manage?key=:secret
```

Requires the management key.

### Edit/replace list

```http
PUT /api/lists/:listId?key=:secret
Content-Type: application/json
```

Body example:

```json
{
  "mode": "open",
  "title": "Weekend surprises",
  "coupons": [
    { "title": "Free coffee", "description": "Complimentary coffee for one person." },
    { "title": "Dinner for two", "description": "A two-person dinner voucher." }
  ]
}
```

### Delete list

```http
DELETE /api/lists/:listId?key=:secret
```

### Redeem a coupon in a list

```http
POST /api/lists/:listId/coupons/:couponId/redeem
```

For `open` mode, any visible coupon can be redeemed independently.

For `sequential` mode, only the active coupon can be redeemed.

### Skip a coupon in a list

```http
POST /api/lists/:listId/coupons/:couponId/skip
```

Only valid in `sequential` mode and only for the active coupon.

### Undo the latest coupon action

Redeem/skip responses and list fetches include `undo: { "id": "...", "action": "redeem", "remainingMs": 5000 }` while undo is available, or `undo: null` otherwise. `remainingMs` is the time left at response generation, not a new undo window.

```http
POST /api/lists/:listId/undo
Content-Type: application/json

{"undoId": "<id from the undo object>"}
```

Returns the restored list state. Returns `409` if the token is missing, outdated, already used, or expired; `404` if the list does not exist. The undo window is five seconds from the original action, and only the latest action is eligible.

## Example curl calls

Create a list:

```bash
curl -X POST http://localhost:3000/api/lists \
  -H "Content-Type: application/json" \
  -d '{
    "mode": "sequential",
    "coupons": [
      {"title":"Free coffee","description":"Complimentary coffee for one person."},
      {"title":"Movie night","description":"Two tickets for a weekend screening."}
    ]
  }'
```

Delete a list:

```bash
curl -X DELETE "http://localhost:3000/api/lists/<list-id>?key=<management-key>"
```

Replace the coupons in a list:

```bash
curl -X PUT "http://localhost:3000/api/lists/<list-id>?key=<management-key>" \
  -H "Content-Type: application/json" \
  -d '{
    "mode": "open",
    "coupons": [
      {"title":"Free lunch","description":"A lunch gift voucher."},
      {"title":"Spa pass","description":"One weekday spa session."}
    ]
  }'
```

Fetch a public list:

```bash
curl http://localhost:3000/api/lists/<list-id>
```

## Storage and migration

- List data is stored in `data/lists.sqlite` using SQLite WAL mode, durable commits, and a five-second busy timeout. Read/modify/write operations (including authorization, redemption, skipping, Undo, and management changes) run in transactions to prevent lost updates across processes.
- On the first startup, existing `data/lists.json` is imported in one transaction. IDs, management keys, coupon states, themes, and pending Undo data are preserved. The original JSON file is not modified. Invalid migration data stops startup rather than silently discarding lists.
- Migration is recorded in SQLite and never repeated, so deleted lists are not resurrected from the old JSON file. After migration, SQLite is the source of truth; do not edit the old JSON file expecting changes to take effect.
- Back up the data directory before upgrading. For a simple consistent backup, stop all app processes and copy the data directory, including any SQLite `-wal` and `-shm` files. Alternatively use SQLite's online backup API.
- `DATA_DIR` overrides the default data directory. Docker continues to mount `./data` at `/app/data`; the image uses Node.js 24. Store SQLite on a local disk shared by processes on the same host, not a network filesystem or independent replicas.

## Notes

- Management keys are kept separate from the redeem IDs; the redeem link cannot delete or edit the list.
- Rate limiting is intentionally basic and lightweight for local/self-hosted use.
