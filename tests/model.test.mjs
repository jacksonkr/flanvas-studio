import test from 'node:test';
import assert from 'node:assert';
import * as M from '../src/model.js';
import { Y } from '../vendor/collab-libs.js';
import { compile } from '../src/compile.js';

const plain = () => {
	const d = M.emptyPlain();
	d.chars.s1 = { type: 'shape', inline: true, bounds: { x: 0, y: 0, width: 10, height: 10 }, paths: [{ fill: { type: 'solid', r: 255, g: 0, b: 0, a: 1 }, d: 'M0 0L10 0L10 10L0 10Z' }] };
	d.timelines.main.layers[0].keyframes[0].elements.e1 = { id: 'e1', char: 's1', z: 0, matrix: [1, 0, 0, 1, 0, 0] };
	d.timelines.main.layers[0].keyframes[0].script = 'this.stop();';
	return d;
};

test('a document survives the trip into Yjs and back', () => {
	const doc = new Y.Doc();
	const p = plain();
	M.loadPlain(Y, doc, p);
	assert.deepStrictEqual(M.toPlain(doc).timelines, p.timelines);
	assert.deepStrictEqual(M.toPlain(doc).chars, p.chars);
});

test('two documents converge through updates', () => {
	const a = new Y.Doc(), b = new Y.Doc();
	a.on('update', (u) => Y.applyUpdate(b, u));
	M.loadPlain(Y, a, plain());
	a.transact(() => M.insertKeyframe(Y, M.getLayers(a, 'main').get(0), 9, false));
	assert.deepStrictEqual(M.toPlain(b), M.toPlain(a));
	assert.strictEqual(M.getLayers(b, 'main').get(0).get('frames'), 10);
});

test('motion tween interpolates between keyframes', () => {
	const doc = new Y.Doc();
	M.loadPlain(Y, doc, plain());
	const layer = M.getLayers(doc, 'main').get(0);
	doc.transact(() => {
		const k = M.insertKeyframe(Y, layer, 10, false);
		k.get('elements').set('e1', { id: 'e1', char: 's1', z: 0, matrix: [1, 0, 0, 1, 100, 0] });
		M.keyframeAt(layer, 0).kf.set('tween', 'motion');
	});
	const { movie } = compile(M.toPlain(doc));
	assert.strictEqual(movie.frameCount, 11);
	const moveAt = (f) => movie.timeline.frames[f].ops.find(o => o.op === 'place').matrix[4];
	assert.strictEqual(movie.timeline.frames[0].ops[0].move, false);
	assert.ok(Math.abs(moveAt(5) - 50) < 1e-9);
	assert.strictEqual(moveAt(10), 100);
	assert.deepStrictEqual(movie.timeline.frames[0].actions, [['js', 'this.stop();']]);
});

test('shape tween makes in-between shapes', () => {
	const doc = new Y.Doc();
	const p = plain();
	p.chars.s2 = { type: 'shape', inline: true, bounds: { x: 0, y: 0, width: 20, height: 20 }, paths: [{ fill: { type: 'solid', r: 0, g: 0, b: 255, a: 1 }, d: 'M0 0L20 0L20 20L0 20Z' }] };
	M.loadPlain(Y, doc, p);
	const layer = M.getLayers(doc, 'main').get(0);
	doc.transact(() => {
		const k = M.insertKeyframe(Y, layer, 4, true);
		k.get('elements').set('e1', { id: 'e1', char: 's2', z: 0, matrix: [1, 0, 0, 1, 0, 0] });
		M.keyframeAt(layer, 0).kf.set('tween', 'shape');
	});
	const { movie } = compile(M.toPlain(doc));
	const mid = movie.timeline.frames[2].ops.find(o => o.op === 'place');
	const ch = movie.characters[mid.id];
	assert.strictEqual(ch.paths[0].d, 'M0 0L15 0L15 15L0 15Z');
	assert.strictEqual(Math.round(ch.paths[0].fill.r), 128);
});

test('frames can be inserted and removed', () => {
	const doc = new Y.Doc();
	M.loadPlain(Y, doc, plain());
	const layer = M.getLayers(doc, 'main').get(0);
	doc.transact(() => { M.insertKeyframe(Y, layer, 5, true); M.insertFrame(Y, layer, 2); });
	assert.deepStrictEqual(layer.get('keyframes').toArray().map(k => k.get('frame')), [0, 6]);
	doc.transact(() => M.removeFrame(Y, layer, 6));
	assert.deepStrictEqual(layer.get('keyframes').toArray().map(k => k.get('frame')), [0]);
	assert.strictEqual(layer.get('frames'), 6);
});
