import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import * as THREE from 'three';
import { createPainter, packLayer, packTrees, KEEP, TREE } from './painter.js';
import { decodeTree, maxState, forLeaves } from './paintTree.js';

// 10 mm cube, not indexed like an STL; the camera looks straight down at it
function cube(x = 0) {
  const g = new THREE.BoxGeometry(10, 10, 10).toNonIndexed();
  g.translate(x, 0, 0);
  return g;
}

function topTriangles(g) {
  const p = g.attributes.position.array;
  return [...Array(p.length / 9).keys()].filter((t) => [2, 5, 8].every((i) => p[t * 9 + i] === 5));
}

function setup(...geos) {
  const root = new THREE.Group();
  for (const g of geos) root.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial()));
  root.updateMatrixWorld(true);
  const camera = new THREE.OrthographicCamera(-20, 20, 20, -20, 0.1, 100);
  camera.position.set(0, 0, 50);
  camera.updateMatrixWorld(true);
  const on = {};
  const dom = {
    addEventListener: (name, fn) => (on[name] = fn),
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
  };
  const meshes = [...root.children];
  const painter = createPainter(THREE, { sources: [{ object: root }], objects: () => meshes, camera, dom, controls: {}, root });
  painter.setEnabled(true);
  // x, y in mm on the top face
  const click = (x, y, button = 0) => {
    const e = { pointerId: 1, button, pointerType: 'mouse', clientX: (x + 20) * 10, clientY: (20 - y) * 10 };
    on.pointerdown(e);
    on.pointerup(e);
  };
  return { painter, click };
}

const painted = (arr) => [...arr.keys()].filter((i) => arr[i] !== KEEP);

test('fill paints one flat face and leaves the rest of the file untouched', () => {
  const g = cube();
  const top = topTriangles(g);
  const { painter, click } = setup(g);
  painter.setTool('fill');
  painter.setState(2);
  click(1, 2);
  const [item] = painter.data();
  assert.deepEqual([item.key, item.n], ['mesh', 12]);
  assert.deepEqual(painted(item.color), top);
  assert.ok(top.every((t) => item.color[t] === 2));
  assert.equal(item.supports, undefined);
  assert.equal(painter.usedColors(), 2);

  painter.setTool('erase');
  painter.setRadius(8); // covers the whole face
  click(0, 0);
  const erased = painter.data()[0].color; // removed paint is sent as 0, not as "keep"
  assert.deepEqual(painted(erased), top);
  assert.ok(top.every((t) => erased[t] === 0));
  painter.undo();
  painter.undo();
  assert.deepEqual(painter.data(), []);
});

test('several meshes of one STL are numbered one after the other', () => {
  const second = cube(8);
  const top = topTriangles(second);
  const { painter, click } = setup(cube(-8), second);
  painter.setTool('fill');
  click(8, 1);
  const [item] = painter.data();
  assert.equal(item.n, 24);
  assert.deepEqual(painted(item.color), top.map((t) => t + 12));
});

test('a small brush splits triangles and the result survives restore and packing', async () => {
  const g = cube();
  const top = topTriangles(g);
  const p = g.attributes.position.array.slice(); // the painter replaces the geometry buffers
  const first = setup(g);
  first.painter.setState(3);
  first.painter.setRadius(1);
  first.click(2, -1);
  const [item] = first.painter.data();
  const trees = item.trees.color;
  assert.ok(trees.size > 0);
  for (const [t, node] of trees) {
    assert.ok(top.includes(t), 'only the face under the brush');
    assert.equal(item.color[t], TREE);
    assert.equal(maxState(node), 3);
  }
  assert.ok(painted(item.color).every((t) => trees.has(t)), 'a 1 mm brush fills no whole triangle');
  let area = 0;
  for (const [t, node] of trees) {
    forLeaves(node, ...[0, 3, 6].map((i) => [...p.slice(t * 9 + i, t * 9 + i + 3)]), (state, a, b, c) => {
      if (state !== 3) return;
      const mid = [0, 1].map((i) => (a[i] + b[i] + c[i]) / 3);
      assert.ok(Math.hypot(mid[0] - 2, mid[1] + 1) <= 1.01, 'paint outside the brush');
      area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
    });
  }
  assert.ok(area > 2 && area < 4.5, `about the brush circle (3.14 mm2), got ${area}`);
  assert.equal(first.painter.usedColors(), 3);

  // the middle of the face lies on the edge its two triangles share, so packing gets more than one tree
  const middle = setup(cube());
  middle.painter.setState(3);
  middle.painter.setRadius(1);
  middle.click(0, 0);
  const two = middle.painter.data()[0].trees.color;
  assert.ok(two.size > 1);
  const lines = gunzipSync(Buffer.from(await packTrees(two), 'base64')).toString().trim().split('\n');
  assert.equal(lines.length, two.size);
  assert.deepEqual(new Map(lines.map((l) => l.split(' ')).map(([t, code]) => [Number(t), decodeTree(code)])), two);

  const second = setup(cube());
  second.painter.restore(first.painter.data());
  assert.deepEqual(second.painter.data(), first.painter.data());
});

test('painting already in a 3MF is not rewritten unless the user changes it', () => {
  const g = cube();
  g.userData.key = '3D/Objects/object_1.model#1';
  const color = new Uint8Array(12).fill(4);
  g.userData.paint = { color, supports: new Uint8Array(12), seam: new Uint8Array(12), codes: {} };
  const top = topTriangles(g);
  const { painter, click } = setup(g);
  assert.deepEqual(painter.data(), []);
  assert.equal(painter.usedColors(), 4);
  painter.setLayer('supports');
  painter.setTool('fill');
  painter.setState(2);
  click(0, 1);
  const [item] = painter.data();
  assert.equal(item.key, '3D/Objects/object_1.model#1');
  assert.equal(item.color, undefined);
  assert.deepEqual(painted(item.supports), top);
  painter.remapColors({ 4: 2 }); // renumbered file paint has to be sent too
  assert.deepEqual(painter.data()[0].color, new Uint8Array(12).fill(2));
});

test('saved paint for another mesh is ignored; indexed meshes cannot be painted', () => {
  const { painter } = setup(cube());
  const color = new Uint8Array(8).fill(1);
  painter.restore([{ key: 'mesh', n: 8, color }, { key: 'other', n: 12, color: new Uint8Array(12) }]);
  assert.deepEqual(painter.data(), []);
  assert.equal(setup(new THREE.BoxGeometry(10, 10, 10)).painter.available, false);
});

test('undo brings back split triangles exactly', () => {
  const { painter, click } = setup(cube());
  painter.setState(3);
  painter.setRadius(1);
  click(2, -1);
  const before = structuredClone(painter.data());
  painter.setState(2);
  click(2.5, -1);
  assert.notDeepEqual(painter.data(), before);
  painter.undo();
  assert.deepEqual(painter.data(), before);
});

test('undo takes back a fill and a cleared layer', () => {
  const { painter, click } = setup(cube());
  painter.setTool('fill');
  painter.setState(2);
  click(1, 2);
  const before = painter.data();
  painter.setState(3);
  click(1, 2);
  painter.undo();
  assert.deepEqual(painter.data(), before);
  painter.clear('color');
  painter.undo();
  assert.deepEqual(painter.data(), before);
});

test('nothing is painted while painting is off or with the right mouse button', () => {
  const { painter, click } = setup(cube());
  painter.setTool('fill');
  painter.setState(2);
  click(1, 2, 2);
  assert.deepEqual(painter.data(), []);
  painter.setEnabled(false);
  click(1, 2);
  assert.deepEqual(painter.data(), []);
});

test('recolouring reaches split triangles', () => {
  const { painter, click } = setup(cube());
  painter.setState(3);
  painter.setRadius(1);
  click(2, -1);
  painter.remapColors({ 3: 2 });
  assert.equal(painter.usedColors(), 2);
});

test('a stroke that changes nothing does not use up an undo step', () => {
  const { painter, click } = setup(cube());
  painter.setTool('fill');
  painter.setState(2);
  click(1, 2);
  click(1, 2);
  painter.undo();
  assert.deepEqual(painter.data(), []);
});

test('restoring leaves "keep" triangles alone; recolour and clear are sent', () => {
  const { painter } = setup(cube());
  const only = (t, v) => new Uint8Array(12).fill(KEEP).fill(v, t, t + 1);
  painter.restore([{ key: 'mesh', n: 12, color: only(3, 2) }]);
  painter.restore([{ key: 'mesh', n: 12, color: only(5, 4) }]);
  assert.deepEqual(painter.data()[0].color, only(3, 2).fill(4, 5, 6));
  painter.remapColors({ 4: 3 });
  assert.deepEqual(painter.data()[0].color, only(3, 2).fill(3, 5, 6));
  painter.clear('color');
  assert.deepEqual(painter.data()[0].color, new Uint8Array(12));
});

test('split painting from a 3MF is read from its code; a damaged code is ignored', () => {
  for (const [code, highest] of [['4801C3', 4], ['4801C', 1]]) {
    const g = cube();
    g.userData.key = '3D/Objects/object_1.model#1';
    const layers = { color: new Uint8Array(12).fill(1), supports: new Uint8Array(12), seam: new Uint8Array(12) };
    g.userData.paint = { ...layers, codes: { color: new Map([[0, code]]) } };
    const { painter } = setup(g);
    assert.equal(painter.usedColors(), highest, code);
    assert.deepEqual(painter.data(), []);
  }
});

test('large layers are packed without losing a byte', async () => {
  const bytes = new Uint8Array(200_000);
  let x = 1;
  for (let i = 0; i < bytes.length; i++) bytes[i] = x = (x * 75) % 65537; // hardly compressible
  assert.deepEqual(new Uint8Array(gunzipSync(Buffer.from(await packLayer(bytes), 'base64'))), bytes);
});
