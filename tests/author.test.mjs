import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { P, trace, FLANVAS_DIR } from './helpers.mjs';
import { toAuthor, applyOps, restoreKept, decompose } from '../src/author.js';
import { normalize } from '../src/normalize.js';
import { compile } from '../src/compile.js';
import { importSwf } from '../src/import-swf.js';
import { TUTORIALS } from '../src/tutorials.js';

const play = (doc, n) => trace(P.revive(compile(JSON.parse(JSON.stringify(doc)), { scripts: true }).movie), n, { scripts: true });
const back = (view, plain) => normalize(restoreKept(JSON.parse(JSON.stringify(view)), plain)).doc;

test('matrices become x, y, rotation and scale when they can', () => {
	assert.deepStrictEqual(decompose([1, 0, 0, 1, 10, 20]), { x: 10, y: 20 });
	const r = Math.PI / 6;
	assert.deepStrictEqual(decompose([2 * Math.cos(r), 2 * Math.sin(r), -3 * Math.sin(r), 3 * Math.cos(r), 5, 6]), { x: 5, y: 6, rotation: 30, scaleX: 2, scaleY: 3 });
	assert.deepStrictEqual(decompose([-1, 0, 0, 1, 0, 0]), { x: 0, y: 0, rotation: 180, scaleX: 1, scaleY: -1 });
	assert.deepStrictEqual(decompose([1, 0, 0.5, 1, 0, 0]), { matrix: [1, 0, 0.5, 1, 0, 0] }, 'skew keeps the matrix');
});

test('tutorials survive the trip to the readable form and back, ids and all', () => {
	for (const [name, make] of Object.entries(TUTORIALS)) {
		const original = make();
		const view = toAuthor(original);
		assert.ok(!JSON.stringify(view).includes('"matrix"'), name + ': no matrices for plain transforms');
		const doc = back(view, original);
		assert.deepStrictEqual(play(doc, 40), play(original, 40), name);
		assert.deepStrictEqual(doc.timelines.main.layers.map(l => l.id), original.timelines.main.layers.map(l => l.id), name + ': layer ids kept');
		assert.deepStrictEqual(Object.keys(doc.chars).sort(), Object.keys(original.chars).sort(), name + ': character ids kept');
	}
});

test('imported Flash movies survive it too, with big characters left out and put back', async () => {
	const dir = path.join(FLANVAS_DIR, 'examples/swf');
	for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.swf'))) {
		const original = JSON.parse(JSON.stringify(importSwf(await P.parse(fs.readFileSync(path.join(dir, f))), P, f)));
		const view = toAuthor(original, { shapes: false });
		for (const ch of Object.values(view.chars || {})) assert.ok(ch.keep || JSON.stringify(ch).length <= 4000, f);
		const doc = back(view, original);
		assert.deepStrictEqual(play(doc, 30), play(original, 30), f);
	}
});

test('small edits', () => {
	const original = TUTORIALS['motion-tween']();
	const view = toAuthor(original);
	const layer = view.layers.find(l => l.keyframes.some(k => k.tween === 'motion'));
	const el = layer.keyframes[0].elements[0];
	applyOps(view, [
		{ op: 'set_document', title: 'Edited', background: '#000' },
		{ op: 'set_element', layer: layer.name, frame: 0, element: { id: el.id, x: 123, alpha: 0.5 } },
		{ op: 'add_layer', layer: { name: 'Sun', keyframes: [{ frame: 0, elements: [{ id: 'sun', circle: { r: 30 }, fill: 'gold', x: 500, y: 60 }] }] } },
		{ op: 'set_keyframe', layer: 'Sun', frame: 10, keyframe: { label: 'noon' } },
		{ op: 'set_element', layer: 'Sun', frame: 10, element: { id: 'sun', y: 40 } },
		{ op: 'set_symbol', name: 'Dot', layers: [{ keyframes: [{ elements: [{ circle: { r: 4 }, fill: 'red' }] }] }] },
		{ op: 'set_element', layer: 'Sun', frame: 0, element: { id: 'dot', symbol: 'Dot', x: 10, y: 10 } }
	]);
	const doc = back(view, original);
	assert.strictEqual(doc.meta.title, 'Edited');
	assert.deepStrictEqual(doc.meta.background, [0, 0, 0]);
	const main = doc.timelines.main.layers;
	assert.strictEqual(main[0].name, 'Sun', 'new layers go on top');
	assert.deepStrictEqual(main[0].keyframes.map(k => [k.frame, k.label, Object.keys(k.elements).join()]), [[0, '', 'sun,dot'], [10, 'noon', 'sun']]);
	assert.strictEqual(main[0].keyframes[1].elements.sun.matrix[5], 40, 'a new keyframe copies the elements before it, then the edit applies');
	const edited = main.find(l => l.id === layer.id).keyframes[0].elements[el.id];
	assert.strictEqual(edited.matrix[4], 123);
	assert.deepStrictEqual(edited.cxform, [1, 1, 1, 0.5, 0, 0, 0, 0]);
	assert.ok(Object.values(doc.chars).some(c => c.type === 'symbol' && c.name === 'Dot'));
	assert.ok(play(doc, 12).length === 12);

	const v2 = toAuthor(doc);
	applyOps(v2, [{ op: 'remove_symbol', name: 'Dot' }, { op: 'remove_element', layer: 'Sun', frame: 10, id: 'sun' }, { op: 'remove_layer', layer: layer.name }]);
	const d2 = back(v2, doc);
	assert.ok(!Object.values(d2.chars).some(c => c.name === 'Dot'));
	assert.deepStrictEqual(Object.keys(d2.timelines.main.layers[0].keyframes[1].elements), []);
	assert.ok(!d2.timelines.main.layers.some(l => l.id === layer.id));
});

test('edit mistakes say which op and what exists', () => {
	const view = toAuthor(TUTORIALS['start-here']());
	assert.throws(() => applyOps(view, [{ op: 'set_document' }, { op: 'remove_layer', layer: 'Nope' }]), /^Error: ops\[1\] \(remove_layer\): no layer "Nope" \(layers: /);
	assert.throws(() => applyOps(view, [{ op: 'paint' }]), /unknown op; use one of set_document/);
	assert.throws(() => applyOps(view, [{ op: 'remove_keyframe', layer: view.layers[0].name, frame: 999 }]), /has no keyframe on frame 999 \(keyframes: /);
});

test('set_element: a new look needs the whole shape', () => {
	const original = normalize({ layers: [{ name: 'L', elements: [{ id: 'a', circle: { r: 30 }, fill: 'red', x: 10 }] }] }).doc;
	const view = toAuthor(original);
	assert.throws(() => applyOps(view, [{ op: 'set_element', layer: 'L', frame: 0, element: { id: 'a', fill: 'blue' } }]), /uses the shape character .*so fill can't change on their own/);
	applyOps(view, [{ op: 'set_element', layer: 'L', frame: 0, element: { id: 'a', circle: { r: 30 }, fill: 'blue' } }]);
	const doc = back(view, original);
	const el = doc.timelines.main.layers[0].keyframes[0].elements.a;
	assert.strictEqual(el.matrix[4], 10, 'keeps its position');
	assert.deepStrictEqual(doc.chars[el.char].paths[0].fill, { type: 'solid', r: 0, g: 0, b: 255, a: 1 });
});
