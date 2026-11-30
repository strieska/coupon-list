const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createStore } = require('../storage');

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coupon-sqlite-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('legacy migration preserves all fields and never reimports deleted lists', (t) => {
  const dir = directory(t);
  const list = {
    id: 'list-id', redeemId: 'old-redeem-id', managementKey: 'secret',
    title: 'Gifts', mode: 'sequential', christmasDesign: true,
    createdAt: '2026-01-01', coupons: [{ id: 'coupon-1', title: 'Coffee', status: 'redeemed' }],
    undo: { id: 'undo-id', statuses: ['active'], expiresAt: Date.now() + 5000 }
  };
  const original = JSON.stringify([list]);
  fs.writeFileSync(path.join(dir, 'lists.json'), original);
  let store = createStore(dir);
  try {
    assert.deepEqual(store.get(list.redeemId), list);
    store.delete(list.id);
  } finally { store.close(); }
  store = createStore(dir);
  try {
    assert.equal(store.get(list.id), undefined);
    assert.equal(fs.readFileSync(path.join(dir, 'lists.json'), 'utf8'), original);
  } finally { store.close(); }
});

test('invalid migration rolls back completely and can be retried after repair', (t) => {
  const dir = directory(t);
  const list = { id: 'valid', managementKey: 'secret', coupons: [] };
  const file = path.join(dir, 'lists.json');
  fs.writeFileSync(file, JSON.stringify([list, { id: 'invalid' }]));
  assert.throws(() => createStore(dir), /Invalid list/);
  fs.writeFileSync(file, JSON.stringify([list]));
  const store = createStore(dir);
  try {
    assert.deepEqual(store.get('valid'), list);
    assert.throws(() => store.transaction(() => {
      store.delete('valid');
      throw new Error('Cancel update');
    }), /Cancel update/);
    assert.deepEqual(store.get('valid'), list);
  } finally { store.close(); }
});

test('two server processes preserve concurrent redemptions and reject duplicate actions', async (t) => {
  const dir = directory(t);
  const children = [];
  t.after(async () => {
    await Promise.all(children.map(async (child) => {
      if (child.exitCode === null) {
        const exited = once(child, 'exit');
        child.kill();
        await exited;
      }
    }));
  });
  async function start() {
    const child = spawn(process.execPath, ['-e', `
      const express = require('express');
      const http = require('node:http');
      express.application.listen = function() {
        return http.createServer(this).listen(0, '127.0.0.1', function() {
          process.send(this.address().port);
        });
      };
      require('./server');
    `], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, DATA_DIR: dir },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    });
    children.push(child);
    const port = await Promise.race([
      once(child, 'message').then(([port]) => port),
      once(child, 'exit').then(([code]) => { throw new Error(`Test server exited: ${code}`); })
    ]);
    return async (url, body) => {
      const response = await fetch(`http://127.0.0.1:${port}${url}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      return { status: response.status, body: await response.json() };
    };
  }
  const first = await start();
  const second = await start();
  const parallelLists = await Promise.all(Array.from({ length: 6 }, (_, index) =>
    (index % 2 ? first : second)('/api/lists', { coupons: [{ title: `List ${index}` }] })
  ));
  for (const result of parallelLists) {
    assert.equal(result.status, 201);
    assert.equal((await second(`/api/lists/${result.body.id}`)).status, 200);
  }
  const created = await first('/api/lists', {
    mode: 'open',
    coupons: Array.from({ length: 10 }, (_, index) => ({ title: `Gift ${index}` }))
  });
  assert.equal(created.status, 201);
  const url = `/api/lists/${created.body.id}`;
  const results = await Promise.all(Array.from({ length: 10 }, (_, index) =>
    (index % 2 ? first : second)(`${url}/coupons/coupon-${index + 1}/redeem`, {})
  ));
  assert.ok(results.every((result) => result.status === 200));
  assert.ok((await first(url)).body.coupons.every((coupon) => coupon.status === 'redeemed'));

  const sequential = await first('/api/lists', { coupons: [{ title: 'One' }, { title: 'Two' }] });
  const actionUrl = `/api/lists/${sequential.body.id}/coupons/coupon-1/redeem`;
  const duplicates = await Promise.all([first(actionUrl, {}), second(actionUrl, {})]);
  assert.deepEqual(duplicates.map((result) => result.status).sort(), [200, 409]);
  const state = (await second(`/api/lists/${sequential.body.id}`)).body;
  assert.deepEqual(state.coupons.map((coupon) => coupon.status), ['redeemed', 'active']);
});
