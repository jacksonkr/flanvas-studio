/**
 * Converts a plain Flanvas Studio document into Lottie JSON (the Bodymovin format), which
 * lottie-ios, lottie-android, lottie-react-native, Flutter's lottie and lottie-web play
 * natively, as vectors.
 *
 *   const { json, warnings, markers, info } = toLottie(plainDoc, { background: true });
 *
 * How the document maps:
 *   - each element on a layer, for as long as it stays the same object, is one Lottie layer
 *     (shapes are shape layers, symbol instances precomp layers, bitmaps image layers);
 *   - motion tweens are transform keyframes. Flash's ease (-100..100) is a quadratic curve,
 *     which a Lottie cubic bezier reproduces exactly, so tweens match frame for frame;
 *   - shape tweens are path keyframes (shapes drawn with the same commands, as in Studio);
 *   - symbols are precompositions whose time is remapped so they loop on their own, from
 *     when each instance appears, as movie clips do;
 *   - mask layers are alpha track mattes; frame labels are markers (play(fromMarker:) in apps);
 *   - alpha is layer opacity; color effects on shapes are baked into their colors.
 * Frame scripts, filters and SWF-only content (text, buttons, morph shapes) have no Lottie
 * equivalent: they are left out and listed in `warnings`.
 */
import { parsePath, lerpShapes, shapeBounds, apply, lerpMatrix, lerpCxform, ease as flashEase } from './geom.js';

const HALF = 819.2; // half the 1638.4 px gradient square
const IDENTITY = [1, 0, 0, 1, 0, 0];
const HOLD = undefined; // a sample without an ease holds its value until the next one

export function toLottie(doc, opts = {}) {
	if (doc.meta && doc.meta.page) throw new Error('This document is a code-only page (its script draws everything), so it can\'t become a Lottie animation. Export HTML instead.');
	const meta = doc.meta || {};
	const W = Math.round(meta.width || 550), H = Math.round(meta.height || 400), fps = meta.fps || 24;
	const ctx = { doc, fps, assets: [], symbolAssets: new Map(), images: new Map(), warnings: new Map(), bounds: new Map(), comps: 0, map: [] };
	const len = timelineLength(doc.timelines.main);
	ctx.mainLen = len;
	const layers = finalize(ctx, buildTimeline(ctx, doc.timelines.main, len, { x: 0, y: 0, w: W, h: H }, true), { x: 0, y: 0, w: W, h: H }, len);
	if (opts.background !== false && Array.isArray(meta.background)) {
		layers.push({ ddd: 0, ind: layers.length + 1, ty: 1, nm: 'Background', sr: 1, ks: transformStatic(), ao: 0, sc: hex(meta.background), sw: W, sh: H, ip: 0, op: len, st: 0, bm: 0 });
	}
	const markers = labelMarkers(doc.timelines.main, len);
	let scripts = 0, stops = false;
	for (const tl of Object.values(doc.timelines)) for (const l of tl.layers || []) for (const k of l.keyframes || []) {
		if (k.script && k.script.trim()) { scripts++; if (tl === doc.timelines.main && /\bstop\s*\(/.test(k.script)) stops = true; }
		if (k.actions && k.actions.length) scripts++;
	}
	if (scripts) warn(ctx, 'scripts', scripts + ' frame script' + (scripts > 1 ? 's were' : ' was') + ' left out: Lottie has no code. Frame labels became markers, so the app can play sections by name and react to taps itself.');
	const json = {
		v: '5.7.4', fr: fps, ip: 0, op: len, w: W, h: H, nm: meta.title || 'Flanvas animation', ddd: 0,
		assets: ctx.assets, layers,
		markers: markers.map(m => ({ tm: m.frame, cm: m.name, dr: m.duration }))
	};
	const warnings = Array.from(ctx.warnings.values()).map(w => w.count > 1 && !w.counted ? w.text + ' (' + w.count + ' times)' : w.text);
	return {
		json, warnings, markers,
		info: { width: W, height: H, fps, frames: len, seconds: Math.round(len / fps * 100) / 100, loop: !stops, layers: countLayers(json) },
		layerMap: ctx.map // main composition layer index -> {layerId, elementId}, for tests and tools
	};
}

/* --- timelines --- */

function timelineLength(tl) { return Math.max(1, ...(tl.layers || []).map(l => l.frames || 1)); }

function sortedElements(kf) {
	return Object.values(kf.elements || {}).sort((a, b) => (a.z || 0) - (b.z || 0) || (a.id < b.id ? -1 : 1));
}

/** The element on the next keyframe that a tween goes to (as compile.js matches them). */
function partner(kf, nk, e) {
	const to = (nk.elements || {})[e.id];
	if (to) return to;
	const a = Object.keys(kf.elements || {}), b = Object.keys(nk.elements || {});
	return a.length === 1 && b.length === 1 ? nk.elements[b[0]] : null;
}

/** Lottie layers (top first, not yet numbered) for a timeline, inside a box of its coordinates. */
function buildTimeline(ctx, tl, len, box, main, span) {
	const shown = (tl.layers || []).filter(l => l.type !== 'guide' && l.visible !== false);
	// bottom to top, a mask layer taking the layers just below it (as compile.js stacks them)
	const groups = [];
	for (let i = shown.length - 1; i >= 0; --i) {
		const l = shown[i];
		if (l.type === 'mask') {
			const n = Math.min(l.maskCount === undefined ? 1 : l.maskCount, groups.length);
			groups.push({ mask: l, masked: groups.splice(groups.length - n, n) });
		} else groups.push({ layer: l });
	}
	const out = [];
	for (const g of groups.reverse()) out.push(...buildGroup(ctx, g, len, box, main, span));
	return out;
}

function buildGroup(ctx, g, len, box, main, span) {
	if (g.layer) return layerRuns(ctx, g.layer, len, main, span).map(run => runLayer(ctx, run)).filter(Boolean);
	const masked = [];
	for (const m of g.masked.slice().reverse()) masked.push(...buildGroup(ctx, m, len, box, main, span));
	if (!g.masked.length) return []; // a mask over nothing shows nothing
	const matte = layerRuns(ctx, g.mask, len, main, span).map(run => runLayer(ctx, run)).filter(Boolean);
	if (!matte.length || !masked.length) return [];
	const one = (list) => list.length === 1 && !list[0].td && !list[0].tt ? list[0] : wrap(ctx, list, span || len, box);
	const m = one(matte), c = one(masked);
	m.td = 1;
	c.tt = 1;
	return [m, c];
}

/** Puts layers in a precomposition the size of the box, so one layer can take (or be) a matte. */
function wrap(ctx, layers, len, box) {
	const id = 'comp_' + (++ctx.comps);
	ctx.assets.push({ id, nm: 'Masked', layers: finalize(ctx, layers, box, len) });
	return { ddd: 0, ty: 0, nm: 'Masked', refId: id, sr: 1, ks: transformStatic(), ao: 0, w: Math.ceil(box.w), h: Math.ceil(box.h), ip: 0, op: len, st: 0, bm: 0, _wrapper: true };
}

/** Numbers the layers; a null layer shifts the box's corner to (0, 0) when needed. */
function finalize(ctx, layers, box, len) {
	const out = [];
	let nul = 0;
	if (box.x || box.y) {
		nul = 1;
		out.push({ ddd: 0, ind: 1, ty: 3, nm: 'Origin', sr: 1, ks: transformStatic([-box.x, -box.y]), ao: 0, ip: 0, op: len, st: 0, bm: 0 });
	}
	for (const l of layers) {
		l.ind = out.length + 1;
		if (nul && !l._wrapper) l.parent = 1;
		delete l._wrapper;
		out.push(l);
	}
	// the null layer must not sit between a matte and its layer: keep it last
	if (nul) { const n = out.shift(); out.push(n); }
	return out;
}

/**
 * The element runs of a layer: an element, by id, for as long as it stays the same object
 * (the same shape or symbol, or a shape tweening into another). Each becomes one Lottie layer.
 */
function layerRuns(ctx, l, len, main, span) {
	const end = Math.min(l.frames || 1, len);
	const kfs = (l.keyframes || []).filter(k => k.frame < end).sort((a, b) => a.frame - b.frame);
	const runs = [];
	let open = new Map();
	const close = (run) => { if (run.pendingTo) { run.samples.push(run.pendingTo); run.pendingTo = null; } };
	kfs.forEach((kf, ki) => {
		const nk = kfs[ki + 1] || null;
		const spanEnd = nk ? nk.frame : end;
		const tweening = kf.tween && kf.tween !== 'none' && nk;
		const next = new Map();
		const order = [];
		for (const e of sortedElements(kf)) {
			let run = open.get(e.id);
			if (run && !(run.char === e.char || run.morphTo === e.char)) run = null;
			if (run) run.pendingTo = null;
			else { run = { id: e.id, layer: l, start: kf.frame, samples: [], z: e.z || 0, main }; runs.push(run); }
			const sample = { t: kf.frame, el: e, char: e.char };
			run.samples.push(sample);
			run.char = e.char; run.morphTo = null; run.end = spanEnd;
			if (tweening) {
				const to = partner(kf, nk, e);
				if (to && kf.tween === 'motion' && to.char === e.char) {
					sample.ease = kf.ease || 0;
					run.pendingTo = { t: nk.frame, el: to, char: e.char };
				} else if (to && kf.tween === 'shape' && to.char !== e.char && lerpShapes(ctx.doc.chars[e.char], ctx.doc.chars[to.char], 0.5)) {
					sample.ease = kf.ease || 0;
					run.pendingTo = { t: nk.frame, el: to, char: to.char };
					run.morphTo = to.char;
				} else if (to && kf.tween === 'shape' && to.char === e.char) {
					sample.ease = kf.ease || 0; // the same shape: only its matrix moves
					run.pendingTo = { t: nk.frame, el: to, char: e.char };
				}
			}
			next.set(e.id, run);
			order.push(run);
		}
		for (const [id, run] of open) if (next.get(id) !== run) close(run);
		open = next;
		run_order_check(ctx, l, order);
	});
	for (const run of open.values()) close(run);
	// front first: by depth when each first appears
	runs.sort((a, b) => b.z - a.z || (a.id < b.id ? 1 : -1));
	return span ? unroll(runs, len, span) : runs;
}

/**
 * A symbol's timeline laid out loop after loop for `span` frames, so that clips inside it keep
 * their own clocks as in Flash: what is placed on its first frame and stays to its last frame
 * lives on across its loops (one long layer); everything else comes back with each loop.
 */
function unroll(runs, len, span) {
	const copies = Math.ceil(span / len), out = [];
	const shift = (s, k) => Object.assign({}, s, { t: s.t + k * len });
	for (const run of runs) {
		if (run.start === 0 && run.end === len) {
			const samples = [];
			for (let k = 0; k < copies; ++k) samples.push(...run.samples.filter(s => s.t < len).map(s => shift(s, k)));
			out.push(Object.assign({}, run, { samples, end: span }));
			continue;
		}
		for (let k = 0; k < copies && run.start + k * len < span; ++k) {
			out.push(Object.assign({}, run, { start: run.start + k * len, end: Math.min(span, run.end + k * len), samples: run.samples.map(s => shift(s, k)) }));
		}
	}
	return out;
}

function run_order_check(ctx, l, order) {
	for (let i = 1; i < order.length; ++i) {
		if (order[i].z < order[i - 1].z) { warn(ctx, 'order:' + l.id, 'Layer "' + (l.name || '') + '": objects change stacking order between keyframes; the order where each first appears is used.'); return; }
	}
}

/* --- one element run -> one Lottie layer --- */

function runLayer(ctx, run) {
	const ch = ctx.doc.chars[run.samples[0].char];
	if (!ch) return null;
	const base = { ddd: 0, nm: run.samples[0].el.name || run.id, sr: 1, ao: 0, ip: run.start, op: run.end, st: 0, bm: blendMode(ctx, run.samples[0].el) };
	for (const s of run.samples) {
		if (s.el.filters && s.el.filters.length) warn(ctx, 'filters', 'Filters (blur, glow, drop shadow) were left out.');
	}
	let layer;
	if (ch.type === 'shape') {
		layer = Object.assign(base, { ty: 4, ks: transform(ctx, run.samples), shapes: shapeItems(ctx, run.samples) });
	} else if (ch.type === 'symbol') {
		const asset = symbolAsset(ctx, run.samples[0].char);
		if (!asset) return null;
		layer = Object.assign(base, { ty: 0, refId: asset.id, w: asset.box.w, h: asset.box.h, ks: transform(ctx, run.samples, [-asset.box.x, -asset.box.y]), tm: asset.span ? clock(run, ctx.fps) : timeRemap(run, asset.len, ctx.fps) });
		if (run.samples.some(s => tinted(s.el.cxform))) warn(ctx, 'tint', 'Color effects (tint, brightness) on symbol instances were left out; their alpha is kept.');
	} else if (ch.type === 'bitmap') {
		const id = imageAsset(ctx, run.samples[0].char, ch);
		if (!id) return null;
		layer = Object.assign(base, { ty: 2, refId: id, ks: transform(ctx, run.samples) });
		if (run.samples.some(s => tinted(s.el.cxform))) warn(ctx, 'tint-bitmap', 'Color effects on images were left out; their alpha is kept.');
	} else {
		const kind = { text: 'static text', edittext: 'text fields', button: 'buttons', morph: 'imported shape tweens', sound: 'sounds', font: 'fonts', sprite: 'imported movie clips' }[ch.type] || ch.type;
		warn(ctx, 'type:' + ch.type, 'Some ' + kind + ' (from an imported SWF) were left out: Lottie can\'t hold them. Redraw them as shapes to keep them.');
		return null;
	}
	if (run.main) ctx.map.push({ layer, layerId: run.layer.id, elementId: run.id });
	return layer;
}

function blendMode(ctx, el) {
	if (!el.blend || el.blend === 'normal') return 0;
	const bm = { multiply: 1, screen: 2, overlay: 3, darken: 4, lighten: 5, difference: 10, hardlight: 8, add: 16 }[el.blend];
	warn(ctx, 'blend', 'Blend modes are supported differently by each Lottie player; check them on the device.');
	return bm || 0;
}

/* --- transforms --- */

const easeOut = (e) => ({ x: [1 / 3], y: [(1 + e) / 3] });
const easeIn = (e) => ({ x: [2 / 3], y: [(2 + e) / 3] });

/**
 * A Lottie property from values at keyframes. A sample with `ease` tweens to the next one
 * (Flash's quadratic ease as an exact cubic bezier), otherwise it holds.
 */
function prop(samples, values, { spatial = false, dims = 1 } = {}) {
	const same = values.every(v => JSON.stringify(v) === JSON.stringify(values[0]));
	if (same) return { a: 0, k: values[0] };
	const k = [];
	samples.forEach((s, i) => {
		const kf = { t: s.t, s: Array.isArray(values[i]) && !isShape(values[i]) ? values[i] : [values[i]] };
		if (i < samples.length - 1) {
			if (s.ease === HOLD) kf.h = 1;
			else {
				const e = Math.max(-100, Math.min(100, s.ease)) / 100;
				const o = easeOut(e), n = easeIn(e);
				if (spatial) { kf.o = { x: o.x[0], y: o.y[0] }; kf.i = { x: n.x[0], y: n.y[0] }; kf.to = [0, 0]; kf.ti = [0, 0]; }
				else if (dims > 1) { kf.o = { x: Array(dims).fill(o.x[0]), y: Array(dims).fill(o.y[0]) }; kf.i = { x: Array(dims).fill(n.x[0]), y: Array(dims).fill(n.y[0]) }; }
				else { kf.o = o; kf.i = n; }
			}
		}
		k.push(kf);
	});
	return { a: 1, k };
}
const isShape = (v) => v && v.length && typeof v[0] === 'object';

const r4 = (v) => Math.round(v * 1e4) / 1e4;
const r2 = (v) => Math.round(v * 100) / 100;

/**
 * Flash matrices as Lottie transforms. Lottie applies scale, then skew, then rotation:
 * a matrix with axis angles rx (x axis) and ry (y axis) is rotation rx, skew ry - rx
 * (scale y by cos of it), as decompose() in geom.js splits it.
 */
function decomposeAll(samples) {
	let prx = null, pry = null;
	return samples.map(s => {
		const m = s.el.matrix || IDENTITY;
		const sx = Math.hypot(m[0], m[1]), sy = Math.hypot(m[2], m[3]);
		let rx = Math.atan2(m[1], m[0]), ry = Math.atan2(-m[2], m[3]);
		// turn the shortest way between keyframes, as Flash's tweens do
		if (prx !== null) { rx = prx + wrapAngle(rx - prx); ry = pry + wrapAngle(ry - pry); }
		prx = rx; pry = ry;
		const d = ry - rx;
		const skew = Math.atan(Math.tan(d)); // the shear repeats every 180 degrees
		return { x: m[4], y: m[5], sx: sx * 100, sy: sy * Math.cos(d) * 100, r: rx * 180 / Math.PI, sk: skew * 180 / Math.PI };
	});
}
/**
 * Flash tweens the angles of the x and y axes separately; Lottie tweens rotation and skew.
 * They agree unless the skew changes, so those tweens get a keyframe on every frame.
 */
function bakeSkewTweens(samples) {
	const out = [];
	samples.forEach((s, i) => {
		const n = samples[i + 1];
		if (s.ease === HOLD || !n || n.t - s.t < 2) { out.push(s); return; }
		const a = s.el.matrix || IDENTITY, b = n.el.matrix || IDENTITY;
		const turn = (m) => [Math.atan2(m[1], m[0]), Math.atan2(-m[2], m[3])];
		const [ax, ay] = turn(a), [bx, by] = turn(b);
		if (Math.abs(wrapAngle(by - ay) - wrapAngle(bx - ax)) < 1e-4) { out.push(s); return; }
		for (let f = s.t; f < n.t; ++f) {
			const t = flashEase((f - s.t) / (n.t - s.t), s.ease);
			out.push({ t: f, ease: 0, el: { matrix: lerpMatrix(a, b, t), cxform: lerpCxform(s.el.cxform, n.el.cxform, t) } });
		}
	});
	return out;
}
function wrapAngle(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }

function transform(ctx, samples, anchor = [0, 0]) {
	samples = bakeSkewTweens(samples);
	const d = decomposeAll(samples);
	const ks = {
		o: prop(samples, samples.map(s => r2(Math.max(0, Math.min(1, alphaOf(ctx, s.el.cxform))) * 100))),
		r: prop(samples, d.map(v => r4(v.r))),
		p: prop(samples, d.map(v => [r4(v.x), r4(v.y)]), { spatial: true }),
		a: { a: 0, k: [r4(anchor[0]), r4(anchor[1])] },
		s: prop(samples, d.map(v => [r4(v.sx), r4(v.sy)]), { dims: 2 })
	};
	if (d.some(v => Math.abs(v.sk) > 1e-3)) { ks.sk = prop(samples, d.map(v => r4(v.sk))); ks.sa = { a: 0, k: 0 }; }
	return ks;
}

function transformStatic(p = [0, 0]) {
	return { o: { a: 0, k: 100 }, r: { a: 0, k: 0 }, p: { a: 0, k: p }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] } };
}

function alphaOf(ctx, cx) {
	if (!cx) return 1;
	if (cx[7]) warn(ctx, 'alpha-offset', 'Alpha offsets in color effects were left out (alpha multipliers are kept).');
	return cx[3];
}
const tinted = (cx) => cx && (cx[0] !== 1 || cx[1] !== 1 || cx[2] !== 1 || cx[4] || cx[5] || cx[6]);

/* --- shapes --- */

function shapeItems(ctx, samples) {
	const first = ctx.doc.chars[samples[0].char];
	const shapes = samples.map(s => ctx.doc.chars[s.char] || first);
	const groups = first.paths.map((p, pi) => {
		const items = [];
		const subs = shapes.map(sh => subpaths(sh.paths[pi] ? sh.paths[pi].d : p.d, !p.line));
		for (let j = 0; j < subs[0].length; ++j) {
			items.push({ ty: 'sh', nm: 'Path', ks: prop(samples, subs.map(list => list[j] || list[0]).map(sp => sp)) });
		}
		const style = p.fill ? fillItem(ctx, samples, shapes.map(sh => (sh.paths[pi] || p).fill), false) : lineItem(ctx, samples, shapes.map(sh => (sh.paths[pi] || p).line));
		if (!style) return null;
		items.push(style);
		items.push({ ty: 'tr', p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 }, sk: { a: 0, k: 0 }, sa: { a: 0, k: 0 }, nm: 'Transform' });
		return { ty: 'gr', nm: p.fill ? 'Fill' : 'Stroke', it: items };
	}).filter(Boolean);
	return groups.reverse(); // Lottie lists the frontmost first
}

/**
 * Path data (absolute M L Q C Z) as Lottie paths: vertices with in and out tangents relative
 * to them. Fills close every subpath; strokes only those ending in Z.
 */
export function subpaths(d, fill) {
	const out = [];
	let cur = null, px = 0, py = 0;
	const begin = (x, y) => { cur = { i: [[0, 0]], o: [[0, 0]], v: [[r4(x), r4(y)]], c: fill }; out.push(cur); px = x; py = y; };
	for (const c of parsePath(d)) {
		const k = c[0];
		if (k === 'M') { begin(c[1], c[2]); continue; }
		if (k === 'Z') { if (cur) cur.c = true; cur = null; continue; }
		if (!cur) begin(px, py);
		const last = cur.v.length - 1;
		if (k === 'L') {
			cur.v.push([r4(c[1]), r4(c[2])]); cur.i.push([0, 0]); cur.o.push([0, 0]);
			px = c[1]; py = c[2];
		} else if (k === 'Q') { // a quadratic as a cubic: controls 2/3 of the way to the control point
			const [qx, qy, x, y] = c.slice(1);
			cur.o[last] = [r4((qx - px) * 2 / 3), r4((qy - py) * 2 / 3)];
			cur.v.push([r4(x), r4(y)]); cur.i.push([r4((qx - x) * 2 / 3), r4((qy - y) * 2 / 3)]); cur.o.push([0, 0]);
			px = x; py = y;
		} else if (k === 'C') {
			const [x1, y1, x2, y2, x, y] = c.slice(1);
			cur.o[last] = [r4(x1 - px), r4(y1 - py)];
			cur.v.push([r4(x), r4(y)]); cur.i.push([r4(x2 - x), r4(y2 - y)]); cur.o.push([0, 0]);
			px = x; py = y;
		}
	}
	return out.filter(s => s.v.length > 1);
}

const COLOR = (f, cx) => {
	let r = f.r, g = f.g, b = f.b;
	if (cx) { r = r * cx[0] + cx[4]; g = g * cx[1] + cx[5]; b = b * cx[2] + cx[6]; }
	return [r4(clamp255(r) / 255), r4(clamp255(g) / 255), r4(clamp255(b) / 255), 1];
};
const clamp255 = (v) => Math.max(0, Math.min(255, v));

function fillItem(ctx, samples, fills, stroke, extra) {
	const f0 = fills[0];
	if (!f0) return null;
	const cxs = samples.map(s => s.el.cxform);
	if (f0.type === 'solid') {
		const item = { ty: stroke ? 'st' : 'fl', nm: stroke ? 'Stroke' : 'Fill', c: prop(samples, fills.map((f, i) => COLOR(f, cxs[i]))), o: prop(samples, fills.map(f => r2((f.a === undefined ? 1 : f.a) * 100))) };
		if (!stroke) item.r = 2; // even-odd, as Flanvas fills
		return Object.assign(item, extra || {});
	}
	if (f0.type === 'linear' || f0.type === 'radial') {
		const m0 = f0.matrix || IDENTITY;
		if (f0.type === 'radial' && Math.abs(Math.hypot(m0[0], m0[1]) - Math.hypot(m0[2], m0[3])) > 0.5) warn(ctx, 'ellipse-gradient', 'Stretched (elliptical) radial gradients became circular ones.');
		if (f0.spread && f0.spread !== 'pad') warn(ctx, 'spread', 'Repeating and reflected gradients became padded ones.');
		const stopsOf = (f, cx) => {
			const colors = [], alphas = [];
			for (const s of f.stops) { const c = COLOR({ r: s[1], g: s[2], b: s[3] }, cx); colors.push(r4(s[0]), c[0], c[1], c[2]); alphas.push(r4(s[0]), r4(s[4] === undefined ? 1 : s[4])); }
			return colors.concat(alphas);
		};
		const start = fills.map(f => { const m = f.matrix || IDENTITY; return f.type === 'radial' ? apply(m, 0, 0).map(r4) : apply(m, -HALF, 0).map(r4); });
		const end = fills.map(f => apply(f.matrix || IDENTITY, HALF, 0).map(r4));
		const item = {
			ty: stroke ? 'gs' : 'gf', nm: 'Gradient', o: { a: 0, k: 100 },
			g: { p: f0.stops.length, k: prop(samples, fills.map((f, i) => stopsOf(f, cxs[i])), { dims: 1 }) },
			s: prop(samples, start, { dims: 2 }), e: prop(samples, end, { dims: 2 }),
			t: f0.type === 'radial' ? 2 : 1
		};
		if (f0.type === 'radial') { item.h = { a: 0, k: 0 }; item.a = { a: 0, k: 0 }; }
		if (!stroke) item.r = 2;
		return Object.assign(item, extra || {});
	}
	warn(ctx, 'bitmap-fill', 'Image (bitmap) fills inside shapes were left out.');
	return null;
}

function lineItem(ctx, samples, lines) {
	const l0 = lines[0];
	if (!l0 || !l0.fill) return null;
	const extra = {
		w: prop(samples, lines.map(l => r4(l.width || 1))),
		lc: { none: 1, round: 2, square: 3 }[l0.caps] || 2,
		lj: { miter: 1, round: 2, bevel: 3 }[l0.joints] || 2,
		ml: l0.miterLimit || 3
	};
	if (l0.scaleMode === 'none') warn(ctx, 'hairline', 'Strokes that don\'t scale (hairlines) scale with their shape in Lottie.');
	return fillItem(ctx, samples, lines.map(l => l.fill), true, extra);
}

/* --- symbols --- */

function symbolAsset(ctx, id) {
	if (ctx.symbolAssets.has(id)) return ctx.symbolAssets.get(id);
	const tl = ctx.doc.timelines[id];
	if (!tl) return null;
	ctx.symbolAssets.set(id, null); // a symbol inside itself shows nothing
	const len = timelineLength(tl);
	const b = charBox(ctx, id);
	const box = { x: Math.floor(b.x), y: Math.floor(b.y), w: Math.max(1, Math.ceil(b.x + b.w) - Math.floor(b.x)), h: Math.max(1, Math.ceil(b.y + b.h) - Math.floor(b.y)) };
	const asset = { id: 'sym_' + id, nm: (ctx.doc.chars[id] && ctx.doc.chars[id].name) || id, layers: null };
	// clips inside clips: lay the timeline out for the whole movie (see unroll) unless that's huge
	let span = 0;
	if (hasClock(ctx, id)) {
		const elements = (tl.layers || []).reduce((n, l) => n + (l.keyframes || []).reduce((m, k) => m + Object.keys(k.elements || {}).length, 0), 0);
		if (len === 1 || elements * Math.ceil(ctx.mainLen / len) <= 3000) span = ctx.mainLen;
		else warn(ctx, 'clock:' + id, 'Movie clips inside "' + asset.nm + '" restart each time it loops (keeping their own timing would make the file too big).');
	}
	const result = { id: asset.id, box, len, span };
	ctx.symbolAssets.set(id, result);
	asset.layers = finalize(ctx, buildTimeline(ctx, tl, len, box, false, span || 0), box, span || len);
	ctx.assets.push(asset);
	return result;
}

/** Whether a symbol holds clips that play by themselves (so its own looping can't reset them). */
function hasClock(ctx, id, seen = new Set()) {
	if (seen.has(id)) return false;
	seen.add(id);
	for (const l of (ctx.doc.timelines[id] || {}).layers || []) for (const k of l.keyframes || []) for (const e of Object.values(k.elements || {})) {
		const ch = ctx.doc.chars[e.char];
		if (ch && ch.type === 'symbol' && ctx.doc.timelines[e.char] && (timelineLength(ctx.doc.timelines[e.char]) > 1 || hasClock(ctx, e.char, seen))) return true;
	}
	return false;
}

/** Time since the instance appeared: for symbols laid out by unroll(). */
function clock(run, fps) {
	if (run.end - run.start <= 1) return { a: 0, k: 0 };
	return { a: 1, k: [{ t: run.start, s: [0], o: { x: [0], y: [0] }, i: { x: [1], y: [1] } }, { t: run.end, s: [r4((run.end - run.start) / fps)] }] };
}

/**
 * Plays a symbol's own timeline from when its instance appears, looping, as Flash movie clips
 * do: time remapping that climbs through the symbol's frames and jumps back to its start.
 */
function timeRemap(run, len, fps) {
	if (len <= 1) return { a: 0, k: 0 };
	const k = [];
	for (let s = run.start; s < run.end; s += len) {
		k.push({ t: s, s: [0], o: { x: [0], y: [0] }, i: { x: [1], y: [1] } });
		k.push({ t: s + len - 1, s: [r4((len - 1) / fps)], h: 1 });
	}
	k.push({ t: run.start + Math.ceil((run.end - run.start) / len) * len, s: [0] });
	return { a: 1, k };
}

/** A box around everything a character can draw (any frame, any rotation in between). */
function charBox(ctx, id, depth = 0) {
	if (ctx.bounds.has(id)) return ctx.bounds.get(id);
	const ch = ctx.doc.chars[id];
	let box = { x: 0, y: 0, w: 0, h: 0 };
	if (ch && ch.type === 'shape') box = shapeBounds(ch.paths || []);
	else if (ch && ch.type === 'bitmap') box = { x: 0, y: 0, w: ch.width || 0, h: ch.height || 0 };
	else if (ch && ch.type === 'symbol' && ctx.doc.timelines[id] && depth < 20) {
		ctx.bounds.set(id, { x: 0, y: 0, w: 0, h: 0 });
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
		for (const l of ctx.doc.timelines[id].layers || []) for (const k of l.keyframes || []) for (const e of Object.values(k.elements || {})) {
			const b = charBox(ctx, e.char, depth + 1);
			const m = e.matrix || IDENTITY;
			// any rotation of the child around its origin fits in this circle
			let r = 0;
			for (const [px, py] of [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]]) r = Math.max(r, Math.hypot(m[0] * px + m[2] * py, m[1] * px + m[3] * py));
			x0 = Math.min(x0, m[4] - r); y0 = Math.min(y0, m[5] - r); x1 = Math.max(x1, m[4] + r); y1 = Math.max(y1, m[5] + r);
		}
		if (x0 !== Infinity) box = { x: x0 - 2, y: y0 - 2, w: x1 - x0 + 4, h: y1 - y0 + 4 };
	}
	if (box.width !== undefined) box = { x: box.x, y: box.y, w: box.width, h: box.height };
	ctx.bounds.set(id, box);
	return box;
}

/* --- images --- */

function imageAsset(ctx, id, ch) {
	if (ctx.images.has(id)) return ctx.images.get(id);
	const img = ch.image;
	const data = img && (typeof img.data === 'string' ? img.data : img.data && img.data.$b64);
	if (!data) {
		warn(ctx, 'raw-bitmap', 'Some images from an imported SWF (lossless bitmaps) were left out. Import them again as PNG files to keep them.');
		ctx.images.set(id, null);
		return null;
	}
	const aid = 'img_' + id;
	ctx.assets.push({ id: aid, w: ch.width, h: ch.height, u: '', p: 'data:' + (img.mime || 'image/png') + ';base64,' + data, e: 1 });
	ctx.images.set(id, aid);
	return aid;
}

/* --- markers, warnings, helpers --- */

function labelMarkers(tl, len) {
	const at = new Map();
	for (const l of tl.layers || []) for (const k of l.keyframes || []) if (k.label && k.frame < (l.frames || 1) && !at.has(k.frame)) at.set(k.frame, k.label);
	const list = Array.from(at.entries()).sort((a, b) => a[0] - b[0]);
	return list.map(([frame, name], i) => ({ name, frame, duration: (i + 1 < list.length ? list[i + 1][0] : len) - frame }));
}

function warn(ctx, key, text) {
	const w = ctx.warnings.get(key);
	if (w) w.count++;
	else ctx.warnings.set(key, { text, count: 1, counted: key === 'scripts' || key.startsWith('order:') || key === 'blend' || key.startsWith('type:') });
}

function hex(rgb) { return '#' + rgb.slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, '0')).join(''); }

function countLayers(json) {
	let n = json.layers.length;
	for (const a of json.assets) if (a.layers) n += a.layers.length;
	return n;
}
