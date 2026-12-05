import test from 'node:test';
import assert from 'node:assert/strict';
import { boxInContainer, containRect, monAnchor } from '../web/src/geometry.ts';

test('object-fit: contain content rectangle', () => {
  assert.deepEqual(containRect(800, 500, 2560, 1600), { x: 0, y: 0, width: 800, height: 500 });
  assert.deepEqual(containRect(400, 500, 2560, 1600), { x: 0, y: 125, width: 400, height: 250 }); // letterboxed
  assert.deepEqual(containRect(1000, 500, 2560, 1600), { x: 100, y: 0, width: 800, height: 500 }); // pillarboxed
  assert.deepEqual(containRect(0, 500, 2560, 1600), { x: 0, y: 0, width: 0, height: 0 });
});

test('normalized boxes map into the content rectangle', () => {
  assert.deepEqual(boxInContainer({ x: 0.5, y: 0.25, w: 0.1, h: 0.2 }, containRect(400, 500, 2560, 1600)), { x: 200, y: 187.5, width: 40, height: 50 });
});

test('Mon stays inside the viewport and off the target', () => {
  const mon = 100, height = mon * (534 / 495);
  for (const target of [{ x: 5, y: 5, width: 60, height: 20 }, { x: 730, y: 470, width: 60, height: 20 }, { x: 380, y: 240, width: 40, height: 20 }, { x: 10, y: 20, width: 100, height: 460 }]) {
    const feet = monAnchor(target, 800, 500, mon, 56);
    const body = { left: feet.x - mon / 2, right: feet.x + mon / 2, top: feet.y - height, bottom: feet.y };
    assert.ok(body.left >= -0.01 && body.right <= 800.01 && body.top >= -0.01 && body.bottom <= 500.01, JSON.stringify({ target, body }));
    const overlaps = body.left < target.x + target.width && body.right > target.x && body.top < target.y + target.height && body.bottom > target.y;
    assert.equal(overlaps, false, JSON.stringify({ target, body }));
  }
});
