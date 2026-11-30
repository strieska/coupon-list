const express = require('express');
const path = require('path');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { createStore } = require('./storage');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const store = createStore(process.env.DATA_DIR || path.join(__dirname, 'data'));

const RATE_LIMIT_WINDOW_MS = 10_000;
const RATE_LIMIT_MAX_REQUESTS = 30;
const rateLimitMap = new Map();
const UNDO_WINDOW_MS = 5_000;

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

function atomic(handler) {
  return (req, res) => {
    let status = 200;
    const response = {
      status(code) { status = code; return this; },
      json(body) { return body; }
    };
    // Send success only after SQLite has committed the mutation.
    const body = store.transaction(() => handler(req, response));
    return res.status(status).json(body);
  };
}

function atomicManagement(handler) {
  return atomic((req, res) => requireManagementAccess(req, res, () => handler(req, res)));
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (Array.isArray(forwarded)) {
    return forwarded[0] || req.ip;
  }
  if (typeof forwarded === 'string') {
    return forwarded.split(',')[0].trim() || req.ip;
  }
  return req.ip || 'unknown';
}

function enforceRateLimit(req, res, next) {
  const key = getClientIp(req);
  const now = Date.now();
  const bucket = rateLimitMap.get(key) || { windowStart: now, count: 0 };

  if (now - bucket.windowStart > RATE_LIMIT_WINDOW_MS) {
    bucket.windowStart = now;
    bucket.count = 0;
  }

  bucket.count += 1;
  rateLimitMap.set(key, bucket);

  if (bucket.count > RATE_LIMIT_MAX_REQUESTS) {
    return res.status(429).json({ error: 'Rate limit exceeded. Please wait a moment and try again.' });
  }

  return next();
}

function randomListId() {
  return crypto.randomUUID();
}

function randomManagementKey() {
  return crypto.randomBytes(24).toString('hex');
}

function cloneCoupon(coupon, index) {
  return {
    id: coupon.id || `coupon-${index + 1}`,
    title: String(coupon.title ?? '').trim(),
    description: String(coupon.description ?? '').trim(),
    status: coupon.status || 'available'
  };
}

function normalizeCoupons(rawCoupons, mode) {
  const input = Array.isArray(rawCoupons)
    ? rawCoupons
    : rawCoupons && Array.isArray(rawCoupons.coupons)
      ? rawCoupons.coupons
      : [];

  const cleanCoupons = input
    .map((entry, index) => {
      const title = String(entry?.title ?? '').trim();
      const description = String(entry?.description ?? '').trim();
      if (!title && !description) {
        return null;
      }

      return {
        id: `coupon-${index + 1}`,
        title,
        description,
        status: mode === 'sequential' ? (index === 0 ? 'active' : 'locked') : 'available'
      };
    })
    .filter(Boolean);

  return cleanCoupons;
}

function parseRawCoupons(input) {
  if (Array.isArray(input)) {
    return input;
  }

  if (typeof input === 'string') {
    try {
      const parsed = JSON.parse(input);
      if (Array.isArray(parsed)) {
        return parsed;
      }
    } catch (error) {
      // fall through to line-based parsing
    }

    const lines = input
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    return lines.map((line) => {
      const parts = line.split('|');
      if (parts.length >= 2) {
        return {
          title: parts[0].trim(),
          description: parts.slice(1).join('|').trim()
        };
      }
      return { title: line, description: '' };
    });
  }

  if (input && Array.isArray(input.coupons)) {
    return input.coupons;
  }

  return [];
}

function setSequentialState(list) {
  const coupons = list.coupons || [];
  for (const coupon of coupons) {
    if (coupon.status === 'active' || coupon.status === 'locked') {
      coupon.status = 'locked';
    }
  }

  const firstLocked = coupons.find((coupon) => coupon.status === 'locked');
  if (firstLocked) {
    firstLocked.status = 'active';
  }
}

function getPublicListPayload(list) {
  const remainingMs = list.undo ? list.undo.expiresAt - Date.now() : 0;
  return {
    id: list.id,
    mode: list.mode,
    title: list.title || 'Coupon chain',
    christmasDesign: list.christmasDesign === true,
    createdAt: list.createdAt,
    undo: remainingMs > 0 ? {
      id: list.undo.id,
      action: list.undo.action,
      remainingMs
    } : null,
    coupons: (list.coupons || []).map((coupon) => ({
      id: coupon.id,
      title: coupon.title,
      description: coupon.description,
      status: coupon.status
    }))
  };
}

function recordUndo(list, action) {
  list.undo = {
    id: crypto.randomUUID(),
    action,
    expiresAt: Date.now() + UNDO_WINDOW_MS,
    statuses: list.coupons.map((coupon) => coupon.status)
  };
}

function findListById(listId) {
  return store.get(listId);
}

function requireManagementAccess(req, res, next) {
  const listId = req.params.listId;
  const providedKey = String(req.query.key || req.headers['x-management-key'] || '');
  const found = store.get(listId);
  const list = found?.id === listId ? found : undefined;

  if (!list) {
    return res.status(404).json({ error: 'List not found.' });
  }

  if (providedKey !== list.managementKey) {
    return res.status(401).json({ error: 'Invalid management key.' });
  }

  req.list = list;
  return next();
}

function getBaseUrl(req) {
  const forwardedProto = req.headers['x-forwarded-proto'];
  const protocol = typeof forwardedProto === 'string' ? forwardedProto.split(',')[0].trim() : req.protocol;
  return `${protocol}://${req.get('host')}`;
}

async function createQRDataUrl(url) {
  return QRCode.toDataURL(url, { margin: 1, width: 170 });
}

app.get('/health', (req, res) => {
  res.json({ ok: true, service: 'coupon-list-app' });
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/new', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'create.html'));
});

app.get('/l/:listId', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'list.html'));
});

app.get('/l/:listId/manage', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'manage.html'));
});

app.post('/api/lists', async (req, res) => {
  try {
    const rawBody = req.body || {};
    const rawCoupons = parseRawCoupons(rawBody.coupons ?? rawBody);
    const requestedMode = String(rawBody.mode || 'sequential').toLowerCase();
    const mode = requestedMode === 'open' ? 'open' : 'sequential';

    if (rawBody.christmasDesign !== undefined && typeof rawBody.christmasDesign !== 'boolean') {
      return res.status(400).json({ error: 'Christmas design must be a boolean.' });
    }

    if (!Array.isArray(rawCoupons) || rawCoupons.length === 0) {
      return res.status(400).json({ error: 'Provide at least one coupon.' });
    }

    const coupons = normalizeCoupons(rawCoupons, mode);
    if (coupons.length === 0) {
      return res.status(400).json({ error: 'Provide valid coupon data.' });
    }

    const list = {
      id: randomListId(),
      redeemId: randomListId(),
      managementKey: randomManagementKey(),
      title: String(rawBody.title || 'Coupon chain').trim() || 'Coupon chain',
      mode,
      christmasDesign: rawBody.christmasDesign === true,
      createdAt: new Date().toISOString(),
      coupons
    };

    const baseUrl = getBaseUrl(req);
    const redeemLink = `${baseUrl}/l/${list.id}`;
    const managementLink = `${baseUrl}/l/${list.id}/manage?key=${list.managementKey}`;
    const qrCode = await createQRDataUrl(redeemLink);
    store.insert(list);

    return res.status(201).json({
      id: list.id,
      redeemId: list.id,
      mode: list.mode,
      title: list.title,
      christmasDesign: list.christmasDesign,
      redeemLink,
      managementLink,
      qrCode,
      managementKey: list.managementKey
    });
  } catch (error) {
    console.error('Unable to create list:', error);
    return res.status(500).json({ error: 'Unable to create list.' });
  }
});

app.get('/api/lists/:listId', enforceRateLimit, (req, res) => {
  const list = findListById(req.params.listId);
  if (!list) {
    return res.status(404).json({ error: 'List not found.' });
  }

  return res.json(getPublicListPayload(list));
});

app.get('/api/lists/:listId/manage', enforceRateLimit, requireManagementAccess, (req, res) => {
  return res.json(getPublicListPayload(req.list));
});

app.put('/api/lists/:listId', enforceRateLimit, atomicManagement((req, res) => {
  const list = req.list;
  const rawBody = req.body || {};
  const mode = String(rawBody.mode || list.mode || 'sequential').toLowerCase() === 'open' ? 'open' : 'sequential';
  const parsedCoupons = parseRawCoupons(rawBody.coupons ?? rawBody);
  if (!Array.isArray(parsedCoupons) || parsedCoupons.length === 0) {
    return res.status(400).json({ error: 'Provide at least one coupon.' });
  }

  const coupons = normalizeCoupons(parsedCoupons, mode);
  if (coupons.length === 0) {
    return res.status(400).json({ error: 'Provide valid coupon data.' });
  }
  list.mode = mode;
  list.title = String(rawBody.title || list.title || 'Coupon chain').trim() || 'Coupon chain';
  list.coupons = coupons;
  delete list.undo;

  store.save(list);
  return res.json(getPublicListPayload(list));
}));

app.delete('/api/lists/:listId', enforceRateLimit, atomicManagement((req, res) => {
  store.delete(req.list.id);
  return res.json({ success: true });
}));

app.post('/api/lists/:listId/undo', enforceRateLimit, atomic((req, res) => {
  const list = store.get(req.params.listId);
  if (!list) {
    return res.status(404).json({ error: 'List not found.' });
  }

  if (!list.undo || list.undo.id !== req.body?.undoId || list.undo.expiresAt <= Date.now()) {
    return res.status(409).json({ error: 'This action can no longer be undone. Refresh the list to see its current state.' });
  }

  list.coupons.forEach((coupon, index) => {
    coupon.status = list.undo.statuses[index];
  });
  delete list.undo;
  store.save(list);
  return res.json(getPublicListPayload(list));
}));

app.post('/api/lists/:listId/coupons/:couponId/redeem', enforceRateLimit, atomic((req, res) => {
  const list = findListById(req.params.listId);
  if (!list) {
    return res.status(404).json({ error: 'List not found.' });
  }

  const coupon = list.coupons.find((entry) => entry.id === req.params.couponId);
  if (!coupon) {
    return res.status(404).json({ error: 'Coupon not found.' });
  }

  if (list.mode === 'sequential') {
    if (coupon.status !== 'active') {
      return res.status(409).json({ error: 'Only the active coupon can be redeemed.' });
    }
    recordUndo(list, 'redeem');
    coupon.status = 'redeemed';
    const next = list.coupons.find((entry) => entry.status === 'locked');
    if (next) {
      next.status = 'active';
    }
    list.coupons.forEach((entry) => {
      if (entry.id !== coupon.id && entry.status === 'active' && entry.id !== next?.id) {
        entry.status = 'locked';
      }
    });
  } else {
    if (coupon.status === 'redeemed') {
      return res.status(409).json({ error: 'Coupon already redeemed.' });
    }
    recordUndo(list, 'redeem');
    coupon.status = 'redeemed';
  }

  store.save(list);

  return res.json(getPublicListPayload(list));
}));

app.post('/api/lists/:listId/coupons/:couponId/skip', enforceRateLimit, atomic((req, res) => {
  const list = findListById(req.params.listId);
  if (!list) {
    return res.status(404).json({ error: 'List not found.' });
  }

  if (list.mode !== 'sequential') {
    return res.status(400).json({ error: 'Skipping is only available in sequential mode.' });
  }

  const coupon = list.coupons.find((entry) => entry.id === req.params.couponId);
  if (!coupon) {
    return res.status(404).json({ error: 'Coupon not found.' });
  }

  if (coupon.status !== 'active') {
    return res.status(409).json({ error: 'Only the active coupon can be skipped.' });
  }

  recordUndo(list, 'skip');
  coupon.status = 'skipped';
  list.coupons.forEach((entry) => {
    if (entry.status === 'active' && entry.id !== coupon.id) {
      entry.status = 'locked';
    }
  });

  const next = list.coupons.find((entry) => entry.status === 'locked');
  if (next) {
    next.status = 'active';
  }

  store.save(list);

  return res.json(getPublicListPayload(list));
}));

app.get('*', (req, res) => {
  res.status(404).send('Not found');
});

app.use((error, req, res, next) => {
  console.error('Request failed:', error);
  if (res.headersSent) return next(error);
  res.status(500).json({ error: 'Unable to complete the request. Please try again.' });
});

const server = app.listen(PORT, () => {
  console.log(`Coupon list app listening on http://localhost:${PORT}`);
});
server.on('close', () => store.close());
