import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { TUTORIALS } from '../src/tutorials.js';
import { compile } from '../src/compile.js';
import { normalize } from '../src/normalize.js';
import { toLottie, subpaths } from '../src/lottie.js';
import { lerpShapes } from '../src/geom.js';

/* A small Lottie evaluator (lottie-web's rules) for what the exporter writes. */
function bez(x1, y1, x2, y2, x) {
	let lo = 0, hi = 1, u = x;
	for (let i = 0; i < 60; ++i) {
		u = (lo + hi) / 2;
		const bx = 3 * (1 - u) * (1 - u) * u * x1 + 3 * (1 - u) * u * u * x2 + u * u * u;
		if (bx < x) lo = u; else hi = u;
	}
	return 3 * (1 - u) * (1 - u) * u * y1 + 3 * (1 - u) * u * u * y2 + u * u * u;
}
const first = (v) => Array.isArray(v) ? v[0] : v;
const lerp = (a, b, t) => typeof a === 'number' ? a + (b - a) * t : Array.isArray(a) ? a.map((v, i) => lerp(v, b[i], t)) : Object.fromEntries(Object.entries(a).map(([k, v]) => [k, typeof v === 'boolean' ? v : lerp(v, b[k], t)]));
function value(p, f) {
	if (!p.a) return p.k;
	const k = p.k;
	let i = 0;
	while (i + 1 < k.length && k[i + 1].t <= f) ++i;
	const unwrap = (s) => Array.isArray(s) && s.length === 1 ? s[0] : s;
	if (i === k.length - 1 || f < k[0].t || k[i].h) return unwrap(k[f < k[0].t ? 0 : i].s);
	const x = (f - k[i].t) / (k[i + 1].t - k[i].t);
	const t = bez(first(k[i].o.x), first(k[i].o.y), first(k[i].i.x), first(k[i].i.y), x);
	return unwrap(lerp(k[i].s, k[i + 1].s, t));
}
/** Column-vector matrix [a, b, c, d, tx, ty] of a layer transform: T(p) R(r) Skew S T(-a). */
function matrixOf(ks, f) {
	const [px, py] = value(ks.p, f), [ax, ay] = value(ks.a, f), [sx, sy] = value(ks.s, f).map(v => v / 100);
	const r = value(ks.r, f) * Math.PI / 180, sk = ks.sk ? value(ks.sk, f) * Math.PI / 180 : 0;
	const k = -Math.tan(sk);
	// S, then shear x += k y, then rotate
	const m = [sx, 0, k * sy, sy];
	const c = Math.cos(r), s = Math.sin(r);
	const a = c * m[0] - s * m[1], b = s * m[0] + c * m[1], cc = c * m[2] - s * m[3], d = s * m[2] + c * m[3];
	return [a, b, cc, d, px - (a * ax + cc * ay), py - (b * ax + d * ay)];
}

/** What compile() shows: depth -> matrix, char and alpha on each frame. */
function compiled(doc, len) {
	const { movie, layout } = compile(doc, { includeHidden: false, scripts: false });
	const state = new Map(), out = [];
	for (let f = 0; f < len; ++f) {
		for (const op of movie.timeline.frames[f].ops) {
			if (op.op === 'remove') state.delete(op.depth);
			else state.set(op.depth, { matrix: op.matrix, char: op.id, alpha: op.cxform ? op.cxform[3] : (op.move && state.get(op.depth) ? state.get(op.depth).alpha : 1) });
		}
		out.push(layout.main(f).map(e => Object.assign({ layerId: e.layerId, elementId: e.elementId }, state.get(e.depth))));
	}
	return out;
}

function check(name, doc) {
	const len = Math.max(...doc.timelines.main.layers.map(l => l.frames || 1));
	const { json, layerMap } = toLottie(doc);
	JSON.parse(JSON.stringify(json));
	const expect = compiled(doc, len);
	let compared = 0;
	for (let f = 0; f < len; ++f) {
		for (const e of expect[f]) {
			const ch = doc.chars[String(e.char).split('~')[0]];
			if (!ch || !['shape', 'symbol', 'bitmap'].includes(ch.type)) continue;
			const live = layerMap.filter(m => m.layerId === e.layerId && m.elementId === e.elementId && m.layer.ip <= f && f < m.layer.op);
			assert.strictEqual(live.length, 1, `${name} frame ${f}: element ${e.elementId} has ${live.length} Lottie layers`);
			let m = matrixOf(live[0].layer.ks, f);
			if (live[0].layer.ty === 0) { // a symbol: its precomposition puts the symbol's origin at the anchor
				const origin = json.assets.find(a => a.id === live[0].layer.refId).layers.find(l => l.ty === 3);
				if (origin) { const [ox, oy] = origin.ks.p.k; m = [m[0], m[1], m[2], m[3], m[4] + m[0] * ox + m[2] * oy, m[5] + m[1] * ox + m[3] * oy]; }
			}
			const want = e.matrix;
			for (let i = 0; i < 6; ++i) assert.ok(Math.abs(m[i] - want[i]) < (i < 4 ? 2e-3 : 0.02), `${name} frame ${f} ${e.elementId}: matrix ${m.map(v => v.toFixed(3))} vs ${want.map(v => v.toFixed(3))}`);
			const o = value(live[0].layer.ks.o, f);
			assert.ok(Math.abs(o / 100 - e.alpha) < 0.006, `${name} frame ${f} ${e.elementId}: opacity ${o} vs ${e.alpha}`);
			compared++;
		}
		// and nothing extra shows
		const shown = layerMap.filter(m => m.layer.ip <= f && f < m.layer.op).length;
		const want = expect[f].filter(e => { const ch = doc.chars[String(e.char).split('~')[0]]; return ch && ['shape', 'symbol', 'bitmap'].includes(ch.type); }).length;
		assert.strictEqual(shown, want, `${name} frame ${f}: ${shown} layers showing, ${want} elements`);
	}
	return compared;
}

const docs = Object.entries(TUTORIALS).map(([id, make]) => [id, JSON.parse(JSON.stringify(make()))]);
const rocket = normalize(JSON.parse(fs.readFileSync(new URL('../samples/rocket.flanvas.json', import.meta.url), 'utf8')));
docs.push(['rocket', rocket.doc || rocket]);

for (const [id, doc] of docs) {
	test('Lottie export moves like the movie: ' + id, () => {
		if (doc.meta.page) { assert.throws(() => toLottie(doc), /code-only/); return; }
		assert.ok(check(id, doc) > 0);
	});
}

test('every transform: skew, flips, rotation past 180 and eases, frame by frame', () => {
	const r = normalize({
		width: 200, height: 200, fps: 10,
		layers: [{ name: 'L', keyframes: [
			{ frame: 0, tween: 'motion', ease: -100, elements: [{ id: 'a', rect: [-10, -5, 20, 10], fill: '#f00', x: 10, y: 20, rotation: 170, scaleX: -1.5, scaleY: 0.5, alpha: 0.2 }] },
			{ frame: 9, tween: 'motion', ease: 60, elements: [{ id: 'a', rect: [-10, -5, 20, 10], fill: '#f00', x: 150, y: 90, rotation: -170, scaleX: 2, scaleY: -1 }] },
			{ frame: 19, elements: [{ id: 'a', rect: [-10, -5, 20, 10], fill: '#f00', matrix: [1, 0.4, -0.7, 1.2, 40, 40] }] }
		], frames: 30 }]
	});
	const doc = r.doc || r;
	assert.ok(check('transforms', doc) >= 30);
});

test('shape tweens are path keyframes that match the morph', () => {
	const doc = JSON.parse(JSON.stringify(TUTORIALS['shape-tween']()));
	const { json } = toLottie(doc);
	const layer = json.layers.find(l => l.ty === 4 && l.shapes.some(g => g.it.some(i => i.ty === 'sh' && i.ks.a)));
	assert.ok(layer, 'an animated path');
	const kfs = doc.timelines.main.layers.find(l => l.name === 'Morph').keyframes;
	const a = doc.chars[Object.values(kfs[0].elements)[0].char], b = doc.chars[Object.values(kfs[1].elements)[0].char];
	const f = Math.round((kfs[0].frame + kfs[1].frame) / 2), t = (f - kfs[0].frame) / (kfs[1].frame - kfs[0].frame);
	const mid = lerpShapes(a, b, require_ease(t, kfs[0].ease));
	const want = subpaths(mid.paths[0].d, true)[0];
	const group = layer.shapes[layer.shapes.length - 1];
	const got = value(group.it.find(i => i.ty === 'sh').ks, f);
	for (let i = 0; i < want.v.length; ++i) for (let j = 0; j < 2; ++j) assert.ok(Math.abs(got.v[i][j] - want.v[i][j]) < 0.05, `vertex ${i}: ${got.v[i]} vs ${want.v[i]}`);
});
function require_ease(t, amount) { const e = (amount || 0) / 100; const c = e < 0 ? t * t : 1 - (1 - t) * (1 - t); return t + (c - t) * Math.abs(e); }

test('labels become markers; scripts and stop() are reported', () => {
	const { json, warnings, info } = toLottie(rocket.doc || rocket);
	assert.ok(json.markers.length >= 2);
	for (const m of json.markers) assert.ok(typeof m.cm === 'string' && m.dr > 0);
	assert.ok(warnings.some(w => /script/.test(w)));
	assert.strictEqual(typeof info.loop, 'boolean');
});

test('symbols loop on their own from when they appear', () => {
	const r = normalize({
		fps: 10, symbols: { Spin: { layers: [{ name: 's', keyframes: [
			{ frame: 0, tween: 'motion', elements: [{ id: 'b', rect: [-5, -5, 10, 10], fill: '#00f' }] },
			{ frame: 3, elements: [{ id: 'b', rect: [-5, -5, 10, 10], fill: '#00f', rotation: 90 }] }
		], frames: 4 }] } },
		layers: [{ name: 'L', frames: 20, keyframes: [{ frame: 0, elements: [] }, { frame: 5, elements: [{ id: 'i', symbol: 'Spin', x: 50, y: 50 }] }] }]
	});
	const { json } = toLottie(r.doc || r);
	const inst = json.layers.find(l => l.ty === 0);
	assert.strictEqual(inst.ip, 5);
	for (const [f, inner] of [[5, 0], [6, 1], [8, 3], [9, 0], [12, 3], [13, 0]]) assert.ok(Math.abs(value(inst.tm, f) * 10 - inner) < 1e-6, `frame ${f}: inner ${value(inst.tm, f) * 10}`);
	const asset = json.assets.find(a => a.id === inst.refId);
	assert.ok(asset.layers.length >= 1 && inst.w > 0 && inst.h > 0);
});

test('masks become track mattes', () => {
	const doc = JSON.parse(JSON.stringify(TUTORIALS['mask-layer'] ? TUTORIALS['mask-layer']() : TUTORIALS[Object.keys(TUTORIALS).find(k => /mask/.test(k))]()));
	const { json } = toLottie(doc);
	const all = [json.layers, ...json.assets.filter(a => a.layers).map(a => a.layers)];
	const pairs = all.flatMap(ls => ls.map((l, i) => [l, ls[i + 1]]).filter(([l]) => l.td));
	assert.ok(pairs.length >= 1);
	for (const [m, c] of pairs) assert.ok(c && c.tt === 1, 'the layer after a matte uses it');
});

test('quadratics become cubic tangents; strokes close only with Z', () => {
	const [s] = subpaths('M0 0Q10 10 20 0L20 20', false);
	assert.deepStrictEqual(s.v, [[0, 0], [20, 0], [20, 20]]);
	assert.deepStrictEqual(s.o[0].map(v => +v.toFixed(3)), [6.667, 6.667]);
	assert.deepStrictEqual(s.i[1].map(v => +v.toFixed(3)), [-6.667, 6.667]);
	assert.strictEqual(s.c, false);
	assert.strictEqual(subpaths('M0 0L1 1L0 1Z', false)[0].c, true);
	assert.strictEqual(subpaths('M0 0L1 1L0 1', true)[0].c, true);
});

test('clips inside a one-frame symbol keep playing (their own clocks)', () => {
	const r = normalize({
		fps: 10, symbols: {
			Flicker: { layers: [{ name: 'f', keyframes: [
				{ frame: 0, elements: [{ id: 'a', rect: [0, 0, 4, 4], fill: '#f80' }] },
				{ frame: 1, elements: [{ id: 'a', rect: [0, 0, 4, 8], fill: '#f80' }] }], frames: 2 }] },
			Ship: { layers: [{ name: 's', keyframes: [{ frame: 0, elements: [{ id: 'fl', symbol: 'Flicker' }] }] }] }
		},
		layers: [{ name: 'L', frames: 10, keyframes: [{ frame: 0, elements: [{ id: 'ship', symbol: 'Ship', x: 20, y: 20 }] }] }]
	});
	const { json } = toLottie(r.doc || r);
	const ship = json.layers.find(l => l.ty === 0);
	const shipAsset = json.assets.find(a => a.id === ship.refId);
	const flicker = shipAsset.layers.find(l => l.ty === 0);
	for (const f of [0, 1, 2, 5, 9]) {
		const inner = value(flicker.tm, Math.round(value(ship.tm, f) * 10 * 1e6) / 1e6) * 10;
		assert.ok(Math.abs(inner - f % 2) < 1e-6, `frame ${f}: the flicker shows its frame ${inner}`);
	}
});
