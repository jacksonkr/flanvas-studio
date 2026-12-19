/**
 * Compiles a plain Flanvas Studio document into a flanvas-swf movie that the Flanvas player
 * runs: layers and keyframes become per-frame placement ops, tweens are expanded frame by
 * frame, keyframe scripts become ['js', code] actions.
 *
 *   const { movie, layout } = compile(plain, { includeHidden: false, scripts: true });
 *   FlanvasSWF.revive(movie)  // restore binary data, then new flanvas.swf.SWFMovie(movie)
 *
 * layout[timelineId](frame) lists {depth, layerId, elementId} for what shows on that frame,
 * which the editor uses to map display objects back to elements.
 */
import { lerpMatrix, lerpCxform, ease, lerpShapes } from './geom.js';

const IDENTITY_M = [1, 0, 0, 1, 0, 0];

export function compile(doc, opts = {}) {
	const { includeHidden = false, scripts = true, actions = true } = opts;
	const chars = {};
	const symbols = {};
	for (const [id, ch] of Object.entries(doc.chars || {})) {
		if (ch.type === 'symbol') continue;
		chars[id] = ch;
		if (ch.linkage) symbols[ch.linkage] = id;
	}
	const layout = {};
	const ctx = { doc, chars, includeHidden, actions, scripts: actions && scripts && !(doc.meta && doc.meta.page) };
	for (const [id, tl] of Object.entries(doc.timelines || {})) {
		const out = compileTimeline(tl, ctx);
		layout[id] = out.layout;
		if (id === 'main') continue;
		const sym = doc.chars[id] || {};
		chars[id] = { type: 'sprite', name: sym.name, frameCount: out.frames.length, frames: out.frames };
		if (sym.linkage) symbols[sym.linkage] = id;
	}
	const main = compileTimeline(doc.timelines.main, ctx);
	const meta = doc.meta || {};
	const movie = {
		format: 'flanvas-swf', formatVersion: 1,
		swfVersion: meta.swfVersion || 8,
		x: meta.offsetX || 0, y: meta.offsetY || 0,
		width: meta.width || 550, height: meta.height || 400,
		frameRate: meta.fps || 24, frameCount: main.frames.length,
		backgroundColor: meta.background || [255, 255, 255],
		as3: false, characters: chars, symbols,
		timeline: { frames: main.frames },
		initActions: meta.initActions || [],
		warnings: []
	};
	return { movie, layout };
}

/** Bottom-to-top layer order; a mask layer goes just below the layers it masks. */
function stackOrder(layers) {
	const order = [];
	for (let i = layers.length - 1; i >= 0; --i) {
		const l = layers[i];
		if (l.type === 'mask' && l.maskCount > 0) {
			const n = Math.min(l.maskCount, order.length);
			const entry = { layer: l, masked: order.slice(order.length - n) };
			order.splice(order.length - n, 0, entry);
		} else order.push({ layer: l });
	}
	return order;
}

function activeIndex(kfs, f) {
	let k = -1;
	for (let i = 0; i < kfs.length; ++i) { if (kfs[i].frame <= f) k = i; else break; }
	return k;
}

function sortedElements(kf) {
	return Object.values(kf.elements || {}).sort((a, b) => (a.z || 0) - (b.z || 0) || (a.id < b.id ? -1 : 1));
}

function compileTimeline(tl, ctx) {
	const all = tl.layers || [];
	const shown = all.filter(l => l.type !== 'guide' && (ctx.includeHidden || l.visible !== false));
	const length = Math.max(1, ...all.map(l => l.frames || 1));
	const order = stackOrder(shown);
	// depth ranges: each layer gets as many depths as its fullest keyframe
	let next = 1;
	for (const entry of order) {
		let n = 1;
		for (const k of entry.layer.keyframes) n = Math.max(n, Object.keys(k.elements || {}).length);
		entry.base = next;
		next += n;
		entry.end = next - 1;
	}
	for (const entry of order) if (entry.masked) entry.clipDepth = entry.masked.length ? entry.masked[entry.masked.length - 1].end : entry.end;

	const frames = [];
	const frameLayouts = [];
	let prev = new Map(); // depth -> {key, state}
	for (let f = 0; f < length; ++f) {
		const cur = new Map();
		const lay = [];
		for (const entry of order) {
			const l = entry.layer;
			if (f >= (l.frames || 1)) continue;
			const kfs = l.keyframes;
			const ki = activeIndex(kfs, f);
			if (ki < 0) continue;
			const kf = kfs[ki], nk = kfs[ki + 1];
			const tweening = kf.tween !== 'none' && kf.tween && nk && nk.frame < (l.frames || 1);
			const t = tweening ? ease((f - kf.frame) / (nk.frame - kf.frame), kf.ease) : 0;
			sortedElements(kf).forEach((e, r) => {
				const depth = entry.base + r;
				let matrix = e.matrix || IDENTITY_M, cxform = e.cxform, char = e.char;
				if (tweening && t > 0) {
					const to = (nk.elements || {})[e.id] || (Object.keys(kf.elements).length === 1 && Object.keys(nk.elements || {}).length === 1 ? Object.values(nk.elements)[0] : null);
					if (to) {
						if (kf.tween === 'motion' && to.char === e.char) {
							matrix = lerpMatrix(matrix, to.matrix || IDENTITY_M, t);
							cxform = lerpCxform(e.cxform, to.cxform, t);
						} else if (kf.tween === 'shape') {
							const tc = shapeTween(ctx, e.char, to.char, t);
							if (tc) { char = tc; matrix = lerpMatrix(matrix, to.matrix || IDENTITY_M, t); }
						}
					}
				}
				const state = { id: char, matrix, cxform, name: e.name, filters: e.filters, blend: e.blend, visible: e.visible, ratio: e.ratio, clipActions: e.clipActions };
				if (entry.masked) state.clipDepth = entry.clipDepth;
				cur.set(depth, { key: e.id + '|' + char, state });
				lay.push({ depth, layerId: l.id, elementId: e.id, keyframeId: kf.id });
			});
		}
		// placement ops relative to the previous frame
		const ops = [];
		for (const depth of prev.keys()) if (!cur.has(depth)) ops.push({ op: 'remove', depth });
		for (const [depth, c] of cur) {
			const p = prev.get(depth);
			const s = c.state;
			if (!p || p.key !== c.key) {
				if (p) ops.push({ op: 'remove', depth });
				ops.push(placeOp(depth, s, false));
			} else if (JSON.stringify(p.state) !== JSON.stringify(s)) {
				const op = placeOp(depth, s, true);
				// a move keeps the old color transform unless it gives one: going back to none
				// (the end of a fade to full opacity) has to say so
				if (!s.cxform && p.state.cxform) op.cxform = [1, 1, 1, 1, 0, 0, 0, 0];
				ops.push(op);
			}
		}
		prev = cur;
		const frame = { ops };
		// labels, scripts and sounds come from keyframes that start here, on any layer
		const actions = [];
		for (const l of all) {
			if (f >= (l.frames || 1)) continue;
			const kf = l.keyframes.find(k => k.frame === f);
			if (!kf) continue;
			if (kf.label) frame.label = kf.label;
			if (kf.actions && ctx.actions) actions.push(...kf.actions);
			if (ctx.scripts && kf.script && kf.script.trim()) actions.push(['js', kf.script]);
			if (kf.sounds) (frame.sounds || (frame.sounds = [])).push(...kf.sounds);
		}
		if (actions.length) frame.actions = actions;
		frames.push(frame);
		frameLayouts.push(lay);
	}
	return { frames, layout: (f) => frameLayouts[f] || [] };
}

function placeOp(depth, s, move) {
	const op = { op: 'place', depth, move, id: s.id, matrix: s.matrix };
	if (s.cxform) op.cxform = s.cxform;
	if (s.name) op.name = s.name;
	if (s.filters) op.filters = s.filters;
	if (s.blend) op.blend = s.blend;
	if (s.visible === false) op.visible = false;
	if (s.ratio !== undefined) op.ratio = s.ratio;
	if (s.clipDepth) op.clipDepth = s.clipDepth;
	if (s.clipActions && !move) op.clipActions = s.clipActions;
	return op;
}

function shapeTween(ctx, a, b, t) {
	const step = Math.round(t * 1000);
	const id = `${a}~${b}@${step}`;
	if (ctx.chars[id]) return id;
	const shape = lerpShapes(ctx.doc.chars[a], ctx.doc.chars[b], step / 1000);
	if (!shape) return null;
	ctx.chars[id] = shape;
	return id;
}
