import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../index.mjs', import.meta.url), 'utf8');
const start = source.indexOf(' function watchViewport()');
const end = source.indexOf(' function receive(', start);
assert.ok(start > 0 && end > start);
const attach = new Function('frame', 'ResizeObserver',
 `let restoreViewport; ${source.slice(start, end)} watchViewport(); return restoreViewport;`);

test('restore the panned graph after a zero-size layout, leaving ordinary scrolling alone', () => {
 let resize, scroll, disconnected = false;
 class Observer {
  constructor(callback) { resize = callback; }
  observe(element) { assert.equal(element, stage); }
  disconnect() { disconnected = true; }
 }
 let matrix = { a: 2, d: 2, e: 192, f: 48 };
 const layer = { getScreenCTM: () => matrix };
 const stage = {
  clientWidth: 820, clientHeight: 652, scrollLeft: 826, scrollTop: 638,
  getBoundingClientRect: () => ({ left: 232, top: 68 }),
  querySelector: () => layer,
  addEventListener(name, callback) { assert.equal(name, 'scroll'); scroll = callback; },
  removeEventListener(name, callback) { assert.equal(callback, scroll); scroll = null; }
 };
 const dispose = attach({contentDocument: {querySelector: () => stage}}, Observer);
 resize();
 matrix.e -= 20;
 stage.scrollLeft += 20;
 scroll();
 assert.equal(stage.scrollLeft, 846);
 stage.clientWidth = stage.clientHeight = 0;
 resize();
 scroll();
 Object.assign(stage, {clientWidth:820, clientHeight:652, scrollLeft:320, scrollTop:449});
 matrix.e = 232-320;
 matrix.f = 68-449;
 resize();
 assert.deepEqual([stage.scrollLeft,stage.scrollTop], [60,20]);
 dispose();
 assert.ok(disconnected);
 assert.equal(scroll, null);
});
