const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const express = require('express');

const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');

async function setup(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'coupon-undo-'));
  let now = Date.now();
  let server;
  const testExpress = Object.assign(() => {
    const app = express();
    app.listen = (_, callback) => http.createServer(app).listen(0, '127.0.0.1', callback);
    return app;
  }, express);
  async function start() {
    server = vm.runInNewContext(source, {
      require: (name) => name === 'express' ? testExpress : name === './storage' ? require('../storage') : require(name),
      __dirname: directory,
      process: { env: {} },
      console: { log() {} },
      Date: class extends Date {
        static now() { return now; }
      }
    });
    await once(server, 'listening');
  }
  async function stop() {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
  t.after(async () => {
    try {
      if (server?.listening) await stop();
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  await start();
  async function request(url, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() };
  }
  return {
    request,
    advance: (milliseconds) => { now += milliseconds; },
    restart: async () => { await stop(); await start(); },
    create: async (mode = 'sequential', count = 2) => {
      const result = await request('/api/lists', {
        mode,
        coupons: Array.from({ length: count }, (_, index) => ({ title: `Gift ${index + 1}` }))
      });
      assert.equal(result.status, 201);
      return result.body;
    }
  };
}

for (const [mode, action] of [['sequential', 'redeem'], ['sequential', 'skip'], ['open', 'redeem']]) {
  test(`undo restores ${mode} ${action}, survives restart, and cannot be replayed`, async (t) => {
    const app = await setup(t);
    const list = await app.create(mode);
    const url = `/api/lists/${list.id}`;
    const before = (await app.request(url)).body;
    const changed = await app.request(`${url}/coupons/coupon-1/${action}`, {});
    assert.equal(changed.status, 200);
    assert.equal(changed.body.coupons[0].status, action === 'skip' ? 'skipped' : 'redeemed');
    assert.equal(changed.body.coupons[1].status, mode === 'sequential' ? 'active' : 'available');
    assert.equal(changed.body.undo.remainingMs, 5000);
    assert.deepEqual(Object.keys(changed.body.undo).sort(), ['action', 'id', 'remainingMs']);
    await app.restart();
    const reloaded = (await app.request(url)).body;
    assert.equal(reloaded.undo.id, changed.body.undo.id);
    const undone = await app.request(`${url}/undo`, { undoId: reloaded.undo.id });
    assert.equal(undone.status, 200);
    assert.deepEqual(undone.body.coupons, before.coupons);
    assert.equal(undone.body.undo, null);
    assert.deepEqual((await app.request(url)).body.coupons, before.coupons);
    assert.equal((await app.request(`${url}/undo`, { undoId: reloaded.undo.id })).status, 409);
  });
}

test('undo succeeds just before five seconds and is rejected exactly at expiry', async (t) => {
  const app = await setup(t);
  const list = await app.create('sequential', 1);
  const url = `/api/lists/${list.id}`;
  const first = (await app.request(`${url}/coupons/coupon-1/redeem`, {})).body;
  app.advance(4999);
  assert.equal((await app.request(url)).body.undo.remainingMs, 1);
  assert.equal((await app.request(`${url}/undo`, { undoId: first.undo.id })).status, 200);
  const second = (await app.request(`${url}/coupons/coupon-1/redeem`, {})).body;
  app.advance(5000);
  const expired = await app.request(`${url}/undo`, { undoId: second.undo.id });
  assert.equal(expired.status, 409);
  const current = (await app.request(url)).body;
  assert.equal(current.coupons[0].status, 'redeemed');
  assert.equal(current.undo, null);
});

test('a newer action invalidates an older undo without losing earlier progress', async (t) => {
  const app = await setup(t);
  const list = await app.create();
  const url = `/api/lists/${list.id}`;
  const first = (await app.request(`${url}/coupons/coupon-1/redeem`, {})).body;
  const second = (await app.request(`${url}/coupons/coupon-2/skip`, {})).body;
  assert.equal((await app.request(`${url}/undo`, { undoId: first.undo.id })).status, 409);
  const undone = (await app.request(`${url}/undo`, { undoId: second.undo.id })).body;
  assert.deepEqual(undone.coupons.map((coupon) => coupon.status), ['redeemed', 'active']);
});

test('management edits invalidate undo, and missing or unrelated tokens cannot change a list', async (t) => {
  const app = await setup(t);
  const list = await app.create();
  const otherList = await app.create();
  const url = `/api/lists/${list.id}`;
  const action = (await app.request(`${url}/coupons/coupon-1/redeem`, {})).body;
  assert.equal((await app.request(`${url}/undo`, {})).status, 409);
  assert.equal((await app.request(`/api/lists/${otherList.id}/undo`, { undoId: action.undo.id })).status, 409);
  const edited = await app.request(`${url}?key=${list.managementKey}`, {
    coupons: [{ title: 'Replacement' }]
  }, 'PUT');
  assert.equal(edited.status, 200);
  assert.equal(edited.body.undo, null);
  assert.equal((await app.request(`${url}/undo`, { undoId: action.undo.id })).status, 409);
  assert.equal((await app.request(url)).body.coupons[0].title, 'Replacement');
  assert.equal((await app.request('/api/lists/missing/undo', { undoId: action.undo.id })).status, 404);
});
