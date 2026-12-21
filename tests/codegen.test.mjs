import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { P, F } from './helpers.mjs';
import { TUTORIALS } from '../src/tutorials.js';
import { compile } from '../src/compile.js';
import { normalize } from '../src/normalize.js';
import { toCode } from '../src/codegen.js';
import { parsePath } from '../src/geom.js';

/**
 * What is drawn on a frame: every visible leaf (shape, picture) in paint order, with its matrix
 * and alpha on the stage, and for shapes the paths and colors drawn. Masks themselves aren't
 * drawn, so they're left out; what they mask stays in.
 */
function picture() {
	const out = [];
	const walk = (o, alpha) => {
		if (!o.visible || o._maskOwner || o._clipDepth) return;
		const a = alpha * o.alpha;
		if (o._children && !(o instanceof F.Loader)) { for (const c of o._children) walk(c, a); return; }
		const m = o.transform.concatenatedMatrix;
		out.push({ m: [m.a, m.b, m.c, m.d, m.tx, m.ty], a, ct: colorOf(o), g: o.graphics ? drawing(o.graphics) : o.constructor.name });
	};
	for (const c of F.stage._children) walk(c, 1);
	return out;
}
function colorOf(o) { const c = o.transform.concatenatedColorTransform; return [c.redMultiplier, c.greenMultiplier, c.blueMultiplier, c.redOffset, c.greenOffset, c.blueOffset]; }

/** A graphics' items as [style, points]: closing a path and drawing a line back to its start count the same
 * (and closing where the path already is draws nothing). */
function drawing(g) {
	return g._items.map(it => {
		const st = it.fill || it.line.fill;
		const style = [it.fill ? 'fill' : 'line', st.type, st.r, st.g, st.b, st.a, it.line ? it.line.width : 0, st.stops || null, st.matrix ? [st.matrix.a, st.matrix.b, st.matrix.c, st.matrix.d, st.matrix.tx, st.matrix.ty] : null];
		const cmds = it.d !== null ? parsePath(it.d) : it.cmds.map(c => c.slice());
		const pts = [];
		let start = null;
		cmds.forEach((c, i) => {
			if (c[0] === 'M') { if (cmds[i + 1] && cmds[i + 1][0] !== 'M' && cmds[i + 1][0] !== 'Z') { start = [c[1], c[2]]; pts.push('M', c[1], c[2]); } return; }
			if (c[0] === 'Z') { if (start && (pts[pts.length - 2] !== start[0] || pts[pts.length - 1] !== start[1])) pts.push('L', start[0], start[1]); return; }
			pts.push(c[0], ...c.slice(1));
		});
		return [style, pts];
	});
}

function close(a, b, where) {
	// a shape tween's colors may be whole numbers in code (0xRRGGBB): one step of 255 is invisible; gradient matrices are
	// tiny numbers, so they must match closely
	const tol = /\.g\.\d+\.0\.[234]$/.test(where) || /\.g\.\d+\.0\.7\.\d+\.[123]$/.test(where) ? 1 : /\.g\.\d+\.0\.8\.[0-3]$/.test(where) ? 1e-5 : 0.02;
	if (typeof a === 'number' && typeof b === 'number') { assert.ok(Math.abs(a - b) < tol, where + ': ' + a + ' vs ' + b); return; }
	if (Array.isArray(a) || (a && typeof a === 'object')) {
		assert.ok(b && typeof b === 'object', where + ': ' + JSON.stringify(a) + ' vs ' + JSON.stringify(b));
		const keys = Object.keys(a);
		assert.strictEqual(Object.keys(b).length, keys.length, where + ': ' + JSON.stringify(a).slice(0, 300) + ' vs ' + JSON.stringify(b).slice(0, 300));
		for (const k of keys) close(a[k], b[k], where + '.' + k);
		return;
	}
	assert.strictEqual(a, b, where);
}

function quietly(fn) {
	const errors = [], log = console.log, err = console.error;
	console.log = () => {};
	console.error = (...a) => errors.push(a.join(' '));
	try { return fn(); } finally { console.log = log; console.error = err; if (errors.length) throw new Error(errors.join('\n')); }
}

function viaPlayer(doc, frames, before) {
	return quietly(() => {
		const { movie: data } = compile(JSON.parse(JSON.stringify(doc)), { includeHidden: true, scripts: true });
		const movie = new F.swf.SWFMovie(P.revive(data));
		movie.scripts = true;
		F.stage.removeChildren();
		F.stage.addChild(movie.createRoot());
		F._internal.drainActions();
		if (before) before();
		const out = [];
		for (let i = 0; i < frames; ++i) { out.push(picture()); F.stage._tick(); }
		movie.dispose();
		F.stage.removeChildren();
		return out;
	});
}

function viaCode(doc, frames, before) {
	return quietly(() => {
		const { code } = toCode(JSON.parse(JSON.stringify(doc)));
		F.stage.removeChildren();
		new Function('flanvas', 'stage', code)(F, F.stage);
		if (before) before();
		const out = [];
		for (let i = 0; i < frames; ++i) { out.push(picture()); F.stage._tick(); }
		F.stage.removeChildren();
		return out;
	});
}

function same(doc, frames, before) {
	const a = viaPlayer(doc, frames, before), b = viaCode(doc, frames, before);
	for (let i = 0; i < frames; ++i) close(b[i], a[i], 'frame ' + i);
	return a;
}

for (const [id, make] of Object.entries(TUTORIALS)) {
	test('code export draws what the player draws, frame by frame: tutorial ' + id, () => {
		const frames = same(make(), 100);
		assert.ok(frames[0].length > 0, 'something is drawn');
	});
}

for (const file of ['rocket', 'like-button', 'loading-dots', 'logo-reveal', 'walkthrough/sunrise-1-draft', 'walkthrough/sunrise-2-edited']) {
	test('code export draws what the player draws: samples/' + file, () => {
		const json = JSON.parse(fs.readFileSync(new URL('../samples/' + file + '.flanvas.json', import.meta.url), 'utf8'));
		const { doc } = normalize(json.format === 'flanvas-studio' ? json.document : json);
		same(doc, 120);
	});
}

test('code export: the like button pops when clicked, as in the player', () => {
	const json = JSON.parse(fs.readFileSync(new URL('../samples/like-button.flanvas.json', import.meta.url), 'utf8'));
	const { doc } = normalize(json.document || json);
	const frames = same(doc, 40, () => F.stage.getChildAt(0).getChildByName('heart').dispatchEvent(new F.MouseEvent('click')));
	assert.notDeepStrictEqual(frames[0], frames[8], 'it pops');
});

test('the walkthrough\'s code page is the code export of step 2', () => {
	const json = JSON.parse(fs.readFileSync(new URL('../samples/walkthrough/sunrise-2-edited.flanvas.json', import.meta.url), 'utf8'));
	const { doc } = normalize(json.document || json);
	const page = fs.readFileSync(new URL('../samples/walkthrough/sunrise-3-code.html', import.meta.url), 'utf8');
	assert.strictEqual(page, toCode(doc, { flanvasSrc: '../../../Flanvas/src/flanvas.js' }).html, 'regenerate it: node tools/export.mjs samples/walkthrough/sunrise-2-edited.flanvas.json samples/walkthrough/sunrise-3-code.html --code --flanvas ../../../Flanvas/src/flanvas.js');
});

test('code export: motion and shape tweens, skew, color, masks, ranks and a partner tween', () => {
	const { doc } = normalize({
		width: 300, height: 200, fps: 24,
		symbols: { Spin: { layers: [{ keyframes: [
			{ frame: 0, tween: 'motion', elements: [{ id: 's', rect: [-10, -10, 20, 20], fill: '#c33' }] },
			{ frame: 5, elements: [{ id: 's', rect: [-10, -10, 20, 20], fill: '#c33', rotation: 150 }] }
		] }] } },
		layers: [
			{ name: 'Mask', type: 'mask', keyframes: [
				{ frame: 0, tween: 'motion', ease: 60, elements: [{ id: 'm', circle: { r: 40 }, x: 40, y: 100 }] },
				{ frame: 20, elements: [{ id: 'm', circle: { r: 40 }, x: 260, y: 100 }] }
			] },
			{ name: 'Under mask', keyframes: [{ frame: 0, elements: [{ id: 'bg', rect: [0, 0, 300, 200], fill: '#fc0' }, { symbol: 'Spin', id: 'sp', x: 150, y: 100 }] }] },
			{ name: 'Morph', keyframes: [
				{ frame: 0, tween: 'shape', ease: -50, elements: [{ id: 'a', rect: [0, 0, 40, 40], fill: '#06c' }] },
				{ frame: 10, tween: 'shape', elements: [{ id: 'a', rect: [0, 0, 80, 20], fill: '#c06', x: 10 }] },
				{ frame: 18, elements: [{ id: 'a', rect: [0, 0, 20, 60], fill: '#0c6' }] }
			] },
			{ name: 'Partner', keyframes: [
				{ frame: 0, tween: 'motion', elements: [{ id: 'p1', symbol: 'Spin', x: 20, y: 20, alpha: 0.2 }] },
				{ frame: 12, tween: 'motion', elements: [{ id: 'p2', symbol: 'Spin', x: 200, y: 40, scaleX: -1, rotation: 30 }] },
				{ frame: 24, elements: [{ id: 'p2', symbol: 'Spin', x: 100, y: 150, scale: 2, alpha: 1 }] }
			] }
		]
	});
	same(doc, 60);
});

test('code export keeps scripts and labels working, and is readable', () => {
	const { doc } = normalize({
		width: 200, height: 100,
		layers: [
			{ name: 'Actions', keyframes: [{ frame: 0, script: 'movie.emit("start", this.totalFrames);' }, { frame: 9, label: 'end', script: 'stop(); movie.emit("end", this.currentLabel);' }] },
			{ name: 'Ball', keyframes: [
				{ frame: 0, tween: 'motion', elements: [{ id: 'b', name: 'ball', circle: { r: 10 }, fill: '#f60', x: 10, y: 50 }] },
				{ frame: 9, elements: [{ id: 'b', name: 'ball', circle: { r: 10 }, fill: '#f60', x: 190, y: 50 }] }
			] }
		]
	});
	const { code, html, warnings } = toCode(doc, { flanvasSrc: '../Flanvas/src/flanvas.js' });
	assert.deepStrictEqual(warnings, []);
	assert.match(code, /function drawBall\(g\) \{\n\tg\.beginFill\(0xff6600\);/);
	assert.match(code, /class Main extends Timeline \{\n\tconstructor\(\) \{\n\t\tsuper\(10, \{"end": 9\}\);/);
	assert.match(code, /this\.script\(9, function \(stop, play, gotoAndPlay, gotoAndStop, nextFrame, prevFrame\) \{\n\t\t\tstop\(\);/);
	assert.match(html, /<script src="\.\.\/Flanvas\/src\/flanvas\.js"><\/script>/);
	const heard = [];
	quietly(() => {
		F.stage.removeChildren();
		const movie = new Function('flanvas', 'stage', code + '\nreturn movie;')(F, F.stage);
		movie.on('*', (name, data) => heard.push([name, data]));
		for (let i = 0; i < 15; ++i) F.stage._tick();
		const root = F.stage.getChildAt(0);
		assert.strictEqual(root.currentFrame, 10);
		assert.strictEqual(root.getChildByName('ball').x, 190);
		root.gotoAndStop(1);
		assert.strictEqual(root.getChildByName('ball').x, 10);
		F.stage.removeChildren();
	});
	// going back to frame 1 runs its script again, as in Flash
	assert.deepStrictEqual(heard, [['start', 10], ['end', 'end'], ['start', 10]]);
});
