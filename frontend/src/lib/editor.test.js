import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createEditor, toM12, fromM12 } from './editor.js';

const BED = 256;

// 3MF core spec: row vectors, x' = x*m[0] + y*m[3] + z*m[6] + m[9]
const apply3mf = (m, [x, y, z]) => [0, 1, 2].map((i) => x * m[i] + y * m[3 + i] + z * m[6 + i] + m[9 + i]);

// footprint of a placed object, computed from what is sent to the backend
function extent(m, size) {
  const pts = [...Array(8).keys()].map((i) => apply3mf(m, size.map((s, a) => ((i >> a) & 1 ? s : 0))));
  const axis = (a, f) => f(...pts.map((p) => p[a]));
  return { min: [0, 1, 2].map((a) => axis(a, Math.min)), max: [0, 1, 2].map((a) => axis(a, Math.max)) };
}

function assertPlaced(list, size) {
  const boxes = list.map((e) => extent(e.m, size));
  boxes.forEach((a, i) => {
    assert.ok(a.min[0] >= 0 && a.min[1] >= 0 && a.max[0] <= BED && a.max[1] <= BED, `object ${i} off the bed`);
    assert.ok(Math.abs(a.min[2]) < 1e-4, `object ${i} not on the bed surface`);
    for (const b of boxes.slice(i + 1)) {
      const apart = Math.max(b.min[0] - a.max[0], a.min[0] - b.max[0], b.min[1] - a.max[1], a.min[1] - b.max[1]);
      assert.ok(apart >= 1, `copies overlap or touch (${apart} mm apart)`);
    }
  });
}

// unrotated, unscaled placement at x, y, z
const at = (x, y, z = 0) => ({ src: 0, m: [1, 0, 0, 0, 1, 0, 0, 0, 1, x, y, z] });

// box with one corner at the origin, so the expected footprint is easy to state
function setup(size = [30, 20, 10]) {
  const g = new THREE.BoxGeometry(...size);
  g.translate(size[0] / 2, size[1] / 2, size[2] / 2);
  const root = new THREE.Group(); // turned and shifted like in ModelView
  root.rotation.x = -Math.PI / 2;
  root.position.set(-BED / 2, 0, BED / 2);
  root.updateMatrixWorld(true);
  const state = {};
  const editor = createEditor(THREE, {
    root,
    bed: BED,
    dom: { addEventListener() {}, removeEventListener() {} },
    sources: [{ src: 0, object: new THREE.Mesh(g, new THREE.MeshBasicMaterial()) }],
    initial: [{ src: 0, m: new THREE.Matrix4().makeTranslation(100, 100, 0) }],
    onchange: (e) => Object.assign(state, e),
  });
  editor.setEnabled(true); // editing mode: the only object is selected
  return { editor, state, root };
}

test('transforms are written in 3MF order and read back unchanged', () => {
  const m = new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(10, 20, 30);
  // a quarter turn takes +x to +y, then the shift applies
  assert.deepEqual(apply3mf(toM12(m), [1, 0, 0]).map(Math.round), [10, 21, 30]);
  assert.deepEqual(toM12(fromM12(THREE, toM12(m))), toM12(m));
  // rounding must keep the fractions
  const a = toM12(new THREE.Matrix4().makeRotationZ(Math.PI / 6).setPosition(10.25, 0, 0));
  assert.ok(Math.abs(a[0] - 0.866) < 1e-3, `cos 30 degrees, got ${a[0]}`);
  assert.equal(a[9], 10.25);
});

test('an unchanged plate sends no edit; moving off the bed is flagged', () => {
  const { editor, state } = setup();
  editor.center();
  editor.moveTo(115, 110); // back to where it started
  assert.equal(state.edit, null);
  editor.moveTo(250, 100);
  assert.equal(state.outside, true);
  assert.deepEqual(extent(state.edit[0].m, [30, 20, 10]).min.map(Math.round), [235, 90, 0]);
});

test('rotating and resizing keep the object standing on the bed', () => {
  const { editor, state } = setup();
  editor.rotate('x', 90);
  assertPlaced(state.edit, [30, 20, 10]);
  assert.equal(Math.round(state.info.h), 20);
  editor.resize('z', 50);
  assert.deepEqual([state.info.w, state.info.d, state.info.h].map(Math.round), [30, 10, 50]);
  editor.scale(0); // nonsense input changes nothing
  editor.resize('z', -5);
  assert.equal(Math.round(state.info.h), 50);
  assertPlaced(state.edit, [30, 20, 10]);
});

test('duplicated and arranged copies neither overlap nor leave the bed', () => {
  const { editor, state } = setup();
  editor.duplicate(7);
  assert.equal(state.edit.length, 8);
  assertPlaced(state.edit, [30, 20, 10]);
  editor.rotate('z', 30);
  editor.arrange();
  assert.equal(state.outside, false);
  assertPlaced(state.edit, [30, 20, 10]);
});

test('filling spreads the requested number of copies over plates', () => {
  const { editor, state } = setup();
  const r = editor.fill(100);
  assert.equal(r.plates.reduce((a, b) => a + b), 100);
  assert.ok(r.plates.length > 1);
  assert.equal(state.edit.length, r.plates[0]);
  assert.deepEqual(state.extra.map((p) => p.length), r.plates.slice(1));
  for (const plate of [state.edit, ...state.extra]) assertPlaced(plate, [30, 20, 10]);
});

test('filling with an object larger than the bed does nothing', () => {
  const { editor } = setup([300, 20, 10]);
  assert.equal(editor.fill(4), null);
  assert.equal(editor.current().length, 1);
});

test('the last object cannot be removed; restoring skips unknown sources', () => {
  const { editor } = setup();
  editor.remove();
  assert.equal(editor.current().length, 1);
  editor.restore([at(5, 6), { ...at(5, 6), src: 7 }]);
  assert.deepEqual(editor.current(), [at(5, 6)]);
});

test('remove deletes the selected copy and no other', () => {
  const { editor, root } = setup();
  editor.duplicate(2); // the newest copy is selected
  const before = editor.current();
  const kept = editor.objects().slice(0, 2);
  editor.remove();
  assert.deepEqual(editor.current(), before.slice(0, 2));
  assert.deepEqual(root.children.filter((o) => o.isMesh && o.userData.src === 0), kept); // also gone from view
});

test('rotation turns counter-clockwise about the chosen bed axis', () => {
  // right-hand rule, +90 degrees: [axis, a direction of the object, where it must point afterwards]
  for (const [axis, from, to] of [['x', [0, 1, 0], [0, 0, 1]], ['y', [0, 0, 1], [1, 0, 0]], ['z', [1, 0, 0], [0, 1, 0]]]) {
    const { editor } = setup();
    editor.rotate(axis, 90);
    const { m } = editor.current()[0];
    const zero = apply3mf(m, [0, 0, 0]);
    assert.deepEqual(apply3mf(m, from).map((v, i) => Math.round(v - zero[i]) + 0), to, axis);
  }
});

test('centring moves all objects together to the middle of the bed', () => {
  const { editor } = setup();
  editor.restore([at(0, 0), at(100, 40)]); // together 130 x 60 mm
  editor.center();
  assert.deepEqual(editor.current(), [at(63, 98), at(163, 138)]);
});

test('anything reaching past an edge or the height limit is flagged', () => {
  const { editor, state } = setup(); // 30 x 20 x 10 mm
  for (const [x, y, outside] of [[0, 0, false], [226, 236, false], [-1, 0, true], [0, -1, true], [227, 0, true], [0, 237, true]]) {
    editor.restore([at(x, y)]);
    assert.equal(state.outside, outside, `at ${x}, ${y}`);
  }
  editor.restore([at(0, 0)]);
  editor.resize('z', BED + 1);
  assert.equal(state.outside, true);
});

test('scaling is relative to the original size and limited to 1 - 5000 %', () => {
  const { editor, state } = setup();
  for (const [percent, width] of [[200, 60], [50, 15], [0.5, 0.3], [1e9, 1500]]) {
    editor.scale(percent);
    assert.ok(Math.abs(state.info.w - width) < 1e-3, `${percent} % gives ${state.info.w}`);
  }
});

test('copies stop at what the backend accepts: 100 per plate, 1 + 50 plates', () => {
  const { editor, state } = setup([2, 2, 2]);
  editor.duplicate(150);
  assert.equal(editor.current().length, 100);
  const r = editor.fill(100_000);
  assert.deepEqual(r.plates, Array(51).fill(100));
  assert.equal(state.extra.length, 50);
});
