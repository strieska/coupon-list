const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/create.js'), 'utf8');

function setup({ clipboard = { writeText: async () => {} }, payload = {}, downloadError = false } = {}) {
  const elements = new Map();
  const drawings = [];
  const downloads = [];
  const colors = [];
  const context = {
    createLinearGradient: () => ({ addColorStop: (_, color) => colors.push(color) }),
    fillRect() {},
    strokeRect() {},
    fillText: (text) => drawings.push(text),
    measureText: (text) => ({ width: text.length * 40 }),
    drawImage: (image) => drawings.push(image.src)
  };
  function element() {
    const classes = new Set();
    return {
      textContent: '',
      href: '',
      src: '',
      disabled: false,
      listeners: {},
      classList: {
        add: (value) => classes.add(value),
        remove: (value) => classes.delete(value),
        contains: (value) => classes.has(value)
      },
      addEventListener(event, callback) { this.listeners[event] = callback; },
      decode: async () => {},
      click() { downloads.push({ href: this.href, download: this.download }); },
      remove() {}
    };
  }
  const document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id);
    },
    createElement(tag) {
      if (tag !== 'canvas') return element();
      return {
        getContext: () => context,
        toDataURL: (type) => {
          assert.equal(type, 'image/png');
          if (downloadError) throw new Error('Image export failed.');
          return 'data:image/png;base64,test';
        }
      };
    },
    body: { appendChild() {} }
  };
  const response = {
    title: 'Winter treats',
    christmasDesign: false,
    redeemLink: 'https://coupons.example/l/public-id',
    managementLink: 'https://coupons.example/l/public-id/manage?key=private-secret',
    qrCode: 'data:image/png;base64,redeem-qr',
    ...payload
  };
  vm.runInNewContext(source, {
    document,
    CouponEditor: class {
      getCoupons() { return [{ title: 'Coffee', description: '' }]; }
    },
    navigator: { clipboard },
    FormData: class {
      get(name) { return name === 'title' ? response.title : 'Coffee'; }
      has() { return response.christmasDesign; }
    },
    fetch: async () => ({ ok: true, json: async () => response })
  });
  const get = (id) => document.getElementById(id);
  return {
    get, drawings, downloads, colors, response,
    create: () => get('create-form').listeners.submit({ preventDefault() {} }),
    click: (id) => get(id).listeners.click()
  };
}

test('copies the exact redeem and management URLs with distinct feedback', async () => {
  const copied = [];
  const app = setup({ clipboard: { writeText: async (text) => copied.push(text) } });
  await app.create();
  await app.click('copy-redeem-link');
  assert.equal(app.get('sharing-status').textContent, 'Redeem link copied.');
  await app.click('copy-manage-link');
  assert.deepEqual(copied, [app.response.redeemLink, app.response.managementLink]);
  assert.equal(app.get('sharing-status').textContent, 'Private management link copied.');
});

for (const [label, clipboard] of [
  ['unavailable', null],
  ['denied', { writeText: async () => { throw new Error('Permission denied'); } }]
]) {
  test(`clipboard ${label}: shows manual-copy guidance without hiding links`, async () => {
    const app = setup({ clipboard });
    await app.create();
    await app.click('copy-redeem-link');
    assert.match(app.get('error-box').textContent, /copy it manually/);
    assert.equal(app.get('error-box').classList.contains('hidden'), false);
    assert.equal(app.get('result').classList.contains('hidden'), false);
    assert.equal(app.get('redeem-link').href, app.response.redeemLink);
    assert.equal(app.get('sharing-status').textContent, '');
  });
}

for (const christmasDesign of [false, true]) {
  test(`downloads a gift card with the saved theme (${christmasDesign}) and only public content`, async () => {
    const title = '<Winter & gifts> ' + 'W'.repeat(64);
    const app = setup({ payload: { title, christmasDesign } });
    await app.create();
    await app.click('download-gift-card');
    assert.deepEqual(app.downloads, [{
      href: 'data:image/png;base64,test',
      download: 'coupon-gift-card.png'
    }]);
    assert.equal(app.drawings.slice(1, 5).join(''), title);
    assert.ok(app.drawings.includes(app.response.qrCode));
    assert.ok(!app.drawings.join('').includes('private-secret'));
    assert.deepEqual(app.colors, christmasDesign ? ['#8e2635', '#173c2c'] : ['#0e3357', '#0d7a75']);
    assert.equal(app.get('download-gift-card').disabled, false);
    assert.equal(app.get('sharing-status').textContent, 'Gift card download started.');
  });
}

test('failed image export leaves sharing controls usable and reports the error', async () => {
  const app = setup({ downloadError: true });
  await app.create();
  await app.click('download-gift-card');
  assert.match(app.get('error-box').textContent, /Image export failed/);
  assert.equal(app.get('result').classList.contains('hidden'), false);
  assert.equal(app.get('download-gift-card').disabled, false);
  assert.equal(app.downloads.length, 0);
});
