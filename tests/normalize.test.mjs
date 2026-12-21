import test from 'node:test';
import assert from 'node:assert';
import { P, trace } from './helpers.mjs';
import { normalize, svgPathToAbsolute, parseColor } from '../src/normalize.js';
import { compile } from '../src/compile.js';
import { parsePath } from '../src/geom.js';

const play = (doc, n) => trace(P.revive(compile(JSON.parse(JSON.stringify(doc)), { scripts: true }).movie), n, { scripts: true });

test('a short hand-written document becomes a full one that plays', () => {
	const { doc, notes } = normalize({
		title: 'Bouncing ball', width: 400, height: 300, background: '#102030',
		layers: [
			{ name: 'Ball', keyframes: [
				{ frame: 0, tween: 'motion', ease: 50, elements: [{ circle: { r: 20 }, fill: 'orange', stroke: '#fff', strokeWidth: 3, x: 50, y: 50 }] },
				{ frame: 23, elements: [{ circle: { r: 20 }, fill: 'orange', stroke: '#fff', strokeWidth: 3, x: 350, y: 250, rotation: 90, alpha: 0.5 }] }
			] }
		]
	});
	assert.deepStrictEqual(notes, []);
	assert.deepStrictEqual(doc.meta, { width: 400, height: 300, fps: 24, background: [16, 32, 48], title: 'Bouncing ball' });
	const layer = doc.timelines.main.layers[0];
	assert.strictEqual(layer.frames, 24);
	const [a, b] = layer.keyframes.map(k => Object.values(k.elements)[0]);
	assert.strictEqual(a.id, b.id, 'the same element on both keyframes, so it tweens');
	assert.strictEqual(a.char, b.char, 'identical inline shapes share one character');
	assert.deepStrictEqual(doc.chars[a.char].paths.map(p => Object.keys(p)[0]), ['fill', 'line']);
	assert.deepStrictEqual(b.cxform, [1, 1, 1, 0.5, 0, 0, 0, 0]);
	const frames = play(doc, 24).map(f => JSON.parse(f).k[0].m);
	assert.deepStrictEqual(frames[0].slice(0, 2), [50, 50]);
	assert.deepStrictEqual(frames[23].slice(0, 2), [350, 250]);
	assert.ok(frames[12][0] > 200, 'ease out: past halfway at the midpoint');
});

test('symbols by name, nested timelines, masks and scripts', () => {
	const { doc } = normalize({
		symbols: {
			Wheel: { layers: [{ keyframes: [
				{ frame: 0, tween: 'motion', elements: [{ id: 't', rect: { x: -10, y: -10, width: 20, height: 20, radius: 4 }, fill: '#333' }] },
				{ frame: 11, elements: [{ id: 't', rect: { x: -10, y: -10, width: 20, height: 20, radius: 4 }, fill: '#333', rotation: 330 }] }
			] }] }
		},
		layers: [
			{ name: 'Actions', keyframes: [{ frame: 0, script: ["movie.emit('hello');"] }] },
			{ name: 'Mask', type: 'mask', elements: [{ circle: { cx: 100, cy: 100, r: 80 } }] },
			{ name: 'Wheels', frames: 30, elements: [{ symbol: 'Wheel', name: 'front', x: 60, y: 100 }, { symbol: 'Wheel', name: 'back', x: 140, y: 100, scale: 1.5 }] }
		]
	});
	assert.strictEqual(doc.chars.Wheel.type, 'symbol');
	const [actions, mask, wheels] = doc.timelines.main.layers;
	assert.strictEqual(actions.keyframes[0].script, "movie.emit('hello');");
	assert.strictEqual(mask.maskCount, 1);
	assert.strictEqual(wheels.frames, 30);
	const { movie } = compile(doc, { scripts: true });
	assert.strictEqual(movie.characters.Wheel.frameCount, 12);
	const placed = movie.timeline.frames[0].ops.filter(o => o.op === 'place');
	assert.ok(placed.some(o => o.clipDepth), 'the mask clips');
	assert.deepStrictEqual(placed.filter(o => o.name).map(o => o.name).sort(), ['back', 'front']);
});

test('SVG path data in any syntax becomes absolute M/L/Q/C/Z', () => {
	assert.strictEqual(svgPathToAbsolute('M10 10 h20 v20 H10 z'), 'M10 10L30 10L30 30L10 30Z');
	assert.strictEqual(svgPathToAbsolute('m0,0 l10-5 10,5'), 'M0 0L10 -5L20 0');
	assert.strictEqual(svgPathToAbsolute('M0 0 q10 10 20 0 t20 0'), 'M0 0Q10 10 20 0Q30 -10 40 0');
	assert.strictEqual(svgPathToAbsolute('M0 0 C0 10 10 10 10 0 s10 -10 20 0'), 'M0 0C0 10 10 10 10 0C10 -10 20 -10 30 0');
	// a half circle arc from (0,0) to (20,0): ends exactly there and bulges to y = ±10
	const arc = parsePath(svgPathToAbsolute('M0 0 A10 10 0 0 1 20 0'));
	assert.ok(arc.slice(1).every(c => c[0] === 'C'));
	assert.deepStrictEqual(arc[arc.length - 1].slice(-2), [20, 0]);
	assert.ok(Math.abs(Math.abs(arc[1][6]) - 10) < 0.5, "the first quarter ends at the top of the circle");
	assert.strictEqual(parsePath(svgPathToAbsolute('M0 0a5 5 0 01 10 0')).length, 3, 'arc flags without separators');
});

test('colors', () => {
	assert.deepStrictEqual(parseColor('#f80'), { r: 255, g: 136, b: 0, a: 1 });
	assert.deepStrictEqual(parseColor('#ff880080'), { r: 255, g: 136, b: 0, a: 128 / 255 });
	assert.deepStrictEqual(parseColor('rgba(1, 2, 3, 0.5)'), { r: 1, g: 2, b: 3, a: 0.5 });
	assert.deepStrictEqual(parseColor('white'), { r: 255, g: 255, b: 255, a: 1 });
	assert.strictEqual(parseColor('blurple'), null);
	const { doc } = normalize({ layers: [{ elements: [{ rect: [0, 0, 100, 50], fill: { type: 'linear', colors: ['#000', '#fff'], angle: 90 } }] }] });
	const f = Object.values(doc.chars)[0].paths[0].fill;
	assert.strictEqual(f.type, 'linear');
	assert.deepStrictEqual(f.stops.map(s => s[0]), [0, 1]);
	assert.deepStrictEqual(f.matrix.slice(4), [50, 25]);
});

test('mistakes are reported together, with where they are', () => {
	assert.throws(() => normalize({ layers: [
		{ name: 'A', keyframes: [{ frame: 0, elements: [{ symbol: 'Nope' }] }, { frame: 0 }, { frame: -2 }] },
		{ name: 'B', elements: [{ fill: '#123', circle: { r: 0 } }, { rect: [0, 0, 5, 5], fill: 'blurple' }] }
	] }), (e) => {
		assert.match(e.message, /5 problems/);
		assert.match(e.message, /layers\[0\] "A"\.keyframes\[0\]\.elements\[0\]: no character or symbol named "Nope"/);
		assert.match(e.message, /two keyframes on frame 0/);
		assert.match(e.message, /frames count from 0/);
		assert.match(e.message, /circle needs r greater than 0/);
		return true;
	});
	assert.throws(() => normalize({ layers: [{ elements: [{ rect: [0, 0, 5, 5], fill: 'blurple' }] }] }), /not a color: "blurple"/);
	assert.throws(() => normalize({ title: 'x' }), /no main timeline/);
});

test('notes for things that were assumed', () => {
	const { notes } = normalize({ layers: [{ keyframes: [
		{ frame: 0, tween: 'shape', elements: [{ rect: [0, 0, 10, 10] }] },
		{ frame: 10, elements: [{ circle: { r: 5 } }] }
	] }] });
	assert.ok(notes.some(n => /will jump instead of morphing/.test(n)));
});

test('a saved Studio document passes through unchanged in meaning', async () => {
	const { TUTORIALS } = await import('../src/tutorials.js');
	for (const make of Object.values(TUTORIALS)) {
		const original = make();
		const { doc } = normalize({ format: 'flanvas-studio', formatVersion: 1, document: original });
		assert.deepStrictEqual(play(doc, 30), play(original, 30));
	}
});

test('the document samples open and play', async () => {
	const fs = await import('node:fs');
	const { SAMPLES } = await import('../src/samples.js');
	const files = SAMPLES.flatMap(g => g.items).map(i => i[1]).filter(p => p.startsWith('studio:'));
	assert.ok(files.length);
	for (const p of files) {
		const { doc, notes } = normalize(JSON.parse(fs.readFileSync(new URL('../' + p.slice(7), import.meta.url), 'utf8')));
		assert.deepStrictEqual(notes, [], p);
		const frames = play(doc, 30);
		// the like button waits for a click on frame 1 (the code export test clicks it)
		if (!/like-button/.test(p)) assert.notStrictEqual(frames[0], frames[29], p + ' moves');
	}
});

test('a motion tween between different shapes gets a note', () => {
	const { notes } = normalize({ layers: [{ name: 'Sun', keyframes: [
		{ frame: 0, tween: 'motion', elements: [{ id: 'sun', circle: { r: 40 }, fill: '#ff9f1c', y: 300 }] },
		{ frame: 47, elements: [{ id: 'sun', circle: { r: 40 }, fill: '#ffd166', y: 110 }] }
	] }] });
	assert.strictEqual(notes.length, 1);
	assert.match(notes[0], /layers\[0\] "Sun": element "sun" is a different shape or symbol on frame 47 than on frame 0/);
});

test('layers without a length last as long as the timeline', () => {
	const { doc } = normalize({ layers: [
		{ name: 'Ball', keyframes: [{ frame: 0, elements: [{ circle: { r: 5 }, fill: 'red' }] }, { frame: 30 }] },
		{ name: 'Short', frames: 10, keyframes: [{ frame: 0 }] },
		{ name: 'Sky', keyframes: [{ frame: 0, elements: [{ rect: [0, 0, 550, 400], fill: 'skyblue' }] }] }
	] });
	assert.deepStrictEqual(doc.timelines.main.layers.map(l => l.frames), [31, 10, 31]);
});

test('a vertical linear gradient spans the height', () => {
	const { doc } = normalize({ layers: [{ elements: [{ rect: { x: 0, y: 0, width: 800, height: 450 }, fill: { type: 'linear', colors: ['#000', '#fff'], angle: 90 } }] }] });
	const m = Object.values(doc.chars)[0].paths[0].fill.matrix;
	assert.ok(Math.abs(Math.hypot(m[0], m[1]) * 1638.4 - 450) < 1e-6, 'length along the gradient is the height');
});

test('fields that do nothing get a note', () => {
	const { notes } = normalize({ chars: { dot: { circle: { r: 3 }, fill: 'red' } }, layers: [{ name: 'L', elements: [{ id: 'a', char: 'dot', fill: 'blue', colour: 'x' }] }] });
	assert.match(notes.join('\n'), /ignored fill because the element uses the character "dot"/);
	assert.match(notes.join('\n'), /ignored unknown field colour/);
});
