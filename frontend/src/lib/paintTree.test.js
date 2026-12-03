import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeTree, encodeTree, splitVerts, collapse, mapStates, maxState, dominant, leafCount } from './paintTree.js';
import { decodePaint } from './threemf.js';

// Slicer notation, the same strings the backend tests use (backend/tests/test_scene.py)
const LEAVES = [[1, '4'], [2, '8'], [3, '0C'], [4, '1C'], [16, 'DC']];
// four children 1, 2, 0, 4: OrcaSlicer stores them last first (TriangleSelector::serialize) and writes the
// 4-bit values back to front (FacetsAnnotation::get_triangle_as_string)
const SPLIT = { c: 3, k: [1, 2, 0, 4] };

test('paint codes match the slicer notation in both directions', () => {
  for (const [state, code] of LEAVES) {
    assert.equal(encodeTree(state), code);
    assert.equal(decodeTree(code), state);
    assert.equal(decodePaint(code), state);
  }
  assert.deepEqual(decodeTree('4801C3'), SPLIT);
  assert.equal(encodeTree(SPLIT), '4801C3');
  assert.equal(encodeTree(0), '');
  assert.equal(decodeTree(''), 0);
});

test('nested trees survive saving and loading, for every kind of split', () => {
  // c = number of split sides | special side << 2
  for (const c of [1, 5, 9, 2, 6, 10, 3]) {
    const kids = Array.from({ length: (c & 3) + 1 }, (_, i) => i * 5);
    const node = { c, k: [{ c: 1, k: [16, 3] }, ...kids.slice(1)] };
    assert.deepEqual(decodeTree(encodeTree(node)), node);
  }
});

test('damaged paint codes are rejected instead of guessed', () => {
  for (const bad of ['3', '4801C', '4801C33', 'G', 'C']) assert.throws(() => decodeTree(bad), /paint/, bad);
  // complete trees, so only the rule under test can reject them: one- or two-side split with special side 3
  for (const bad of ['48D', '048E']) assert.throws(() => decodeTree(bad), /paint/, bad);
  const deep = (levels) => encodeTree(Array.from({ length: levels }).reduce((node) => ({ c: 1, k: [node, 1] }), 2));
  assert.doesNotThrow(() => decodeTree(deep(24))); // the same limit as the backend's tree_states
  assert.throws(() => decodeTree(deep(25)), /paint/);
});

// Expected children worked out by hand from TriangleSelector::perform_split in OrcaSlicer
// (src/libslic3r/TriangleSelector.cpp): corners rotate to start at the special side, then children are listed in its order.
// A, B, C are the corners; D, E, F the midpoints of AB, BC, CA. Code = split sides | special side << 2.
const P = { A: [0, 0, 0], B: [8, 0, 0], C: [2, 6, 0], D: [4, 0, 0], E: [5, 3, 0], F: [1, 3, 0] };
const CHILDREN = {
  1: 'ABE ECA', 5: 'BCF FAB', 9: 'CAD DBC',
  2: 'ADF DBF BCF', 6: 'BED ECD CAD', 10: 'CFE FAE ABE',
  3: 'ADF DBE ECF DEF',
};

test('split triangles list their children in the order the slicer uses', () => {
  for (const [code, kids] of Object.entries(CHILDREN)) {
    const expected = kids.split(' ').map((k) => [...k].map((n) => P[n]));
    assert.deepEqual(splitVerts(Number(code), P.A, P.B, P.C), expected, `split ${code}`);
  }
});

test('recolouring, merging and summarising a split triangle', () => {
  const node = { c: 3, k: [{ c: 1, k: [2, 2] }, 1, 1, 1] };
  assert.equal(leafCount(node), 5);
  assert.equal(maxState(node), 2);
  assert.equal(dominant(node), 1);
  assert.equal(dominant({ c: 1, k: [1, { c: 3, k: [2, 2, 2, 3] }] }), 1); // by area, not by number of leaves
  assert.equal(mapStates(node, (s) => (s === 2 ? 1 : s)), 1); // all one colour: a single leaf again
  assert.deepEqual(collapse(node), { c: 3, k: [2, 1, 1, 1] });
  assert.equal(node.k[0].c, 1); // the input is left alone (undo relies on it)
});
