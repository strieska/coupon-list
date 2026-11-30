const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/coupon-editor.js'), 'utf8');
const Editor = vm.runInNewContext(`${source}\nCouponEditor;`);
const plain = (value) => JSON.parse(JSON.stringify(value));

test('bulk import accepts JSON arrays, wrapped arrays, and formatted lines in order', () => {
  const coupons = [{ title: '<Coffee>', description: 'Milk | sugar' }, { title: 'Movie' }];
  assert.deepEqual(plain(Editor.parseImport(JSON.stringify(coupons))), coupons);
  assert.deepEqual(plain(Editor.parseImport(JSON.stringify({ coupons }))), coupons);
  assert.deepEqual(plain(Editor.parseImport(' Coffee | Milk | sugar\n\n Movie ')), [
    { title: 'Coffee', description: 'Milk | sugar' }, { title: 'Movie', description: '' }
  ]);
});

test('malformed and empty imports are rejected before editor contents are replaced', () => {
  for (const input of ['', '[]', '{}', '[bad json', '[null]', '[{"title":42}]', '[{"title":"  "}]']) {
    assert.throws(() => Editor.parseImport(input), /Provide|Invalid|Each/);
  }
});
