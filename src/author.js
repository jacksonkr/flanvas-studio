/**
 * The document as an AI assistant reads and edits it (through the Flanvas MCP server).
 *
 * toAuthor(plain) turns a stored document (model.js) into the friendly form of llms.txt:
 * symbols by name, elements with x/y/rotation/scale/alpha, keyframes as arrays. It goes back
 * through normalize() unchanged, keeping every id, so editing it and writing it back only
 * changes what was edited.
 *
 * applyOps(view, ops) makes small edits to that form (see OPS below), so an assistant can
 * change one element without sending the whole document.
 *
 * Big characters (bitmaps, fonts, imported text) and, on request, shapes are left out as
 * {type, keep: true}; restoreKept() puts them back from the stored document before saving.
 */

const BIG = 4000; // characters longer than this (as JSON) are left out unless they are shapes

const round = (v, p = 1e4) => Math.round(v * p) / p;
const hex2 = (n) => ('0' + Math.max(0, Math.min(255, Math.round(n))).toString(16)).slice(-2);

export function toAuthor(plain, { shapes = true } = {}) {
	const m = plain.meta || {};
	const view = {
		title: m.title || 'Untitled', width: m.width, height: m.height, fps: m.fps,
		background: Array.isArray(m.background) ? '#' + m.background.slice(0, 3).map(hex2).join('') : m.background
	};
	const extra = {};
	for (const [k, v] of Object.entries(m)) if (!['title', 'width', 'height', 'fps', 'background'].includes(k)) extra[k] = v;
	if (Object.keys(extra).length) view.meta = extra;

	const symbols = {}, chars = {};
	const names = new Map(); // symbol id -> name to refer to it by (when names are unique)
	const count = {};
	for (const ch of Object.values(plain.chars || {})) if (ch && ch.type === 'symbol') count[ch.name] = (count[ch.name] || 0) + 1;
	for (const [id, ch] of Object.entries(plain.chars || {})) {
		if (!ch) continue;
		if (ch.type === 'symbol') {
			const name = count[ch.name] === 1 && !(plain.chars[ch.name] && ch.name !== id) ? ch.name : id;
			names.set(id, name);
			symbols[name] = Object.assign({ id }, ch.kind && ch.kind !== 'movieclip' ? { kind: ch.kind } : {}, ch.linkage ? { linkage: ch.linkage } : {});
		} else if (ch.type === 'shape' && shapes) chars[id] = ch;
		else if (ch.type === 'shape') chars[id] = { type: 'shape', keep: true, bounds: ch.bounds };
		else chars[id] = JSON.stringify(ch).length > BIG ? { type: ch.type, keep: true } : ch;
	}
	if (Object.keys(chars).length) view.chars = chars;
	const layers = (tl) => (tl ? tl.layers : []).map(l => authorLayer(l, names));
	for (const [name, s] of Object.entries(symbols)) s.layers = layers(plain.timelines[s.id]);
	if (Object.keys(symbols).length) view.symbols = symbols;
	view.layers = layers(plain.timelines.main);
	return view;
}

function authorLayer(l, names) {
	const out = { id: l.id, name: l.name };
	if (l.type && l.type !== 'normal') out.type = l.type;
	if (l.type === 'mask') out.maskCount = l.maskCount || 1;
	if (l.visible === false) out.visible = false;
	if (l.locked) out.locked = true;
	out.frames = l.frames;
	out.keyframes = (l.keyframes || []).map(k => {
		const o = { frame: k.frame, id: k.id };
		if (k.tween && k.tween !== 'none') { o.tween = k.tween; if (k.ease) o.ease = k.ease; }
		if (k.label) o.label = k.label;
		if (k.script) o.script = k.script;
		for (const x of ['actions', 'sounds']) if (k[x] !== undefined) o[x] = k[x];
		o.elements = Object.values(k.elements || {}).sort((a, b) => (a.z || 0) - (b.z || 0)).map(e => authorElement(e, names));
		return o;
	});
	return out;
}

function authorElement(e, names) {
	const o = { id: e.id };
	if (names.has(e.char)) o.symbol = names.get(e.char); else o.char = e.char;
	if (e.name) o.name = e.name;
	Object.assign(o, decompose(e.matrix || [1, 0, 0, 1, 0, 0]));
	const c = e.cxform;
	if (c && c.length === 8 && c[0] === 1 && c[1] === 1 && c[2] === 1 && !c[4] && !c[5] && !c[6] && !c[7]) { if (c[3] !== 1) o.alpha = round(c[3]); }
	else if (c) o.cxform = c;
	for (const k of ['filters', 'blend', 'ratio', 'clipActions']) if (e[k] !== undefined) o[k] = e[k];
	if (e.visible === false) o.visible = false;
	return o;
}

/** x, y, rotation, scaleX, scaleY when the matrix has no skew; the matrix itself otherwise. */
export function decompose(m) {
	const [a, b, c, d, tx, ty] = m;
	const sx = Math.hypot(a, b);
	const r = Math.atan2(b, a);
	const sy = sx ? (a * d - b * c) / sx : Math.hypot(c, d);
	const ok = sx > 1e-9 && Math.abs(c + sy * Math.sin(r)) < 1e-6 && Math.abs(d - sy * Math.cos(r)) < 1e-6;
	if (!ok) return { matrix: m.slice() };
	const o = { x: round(tx), y: round(ty) };
	const deg = round(r * 180 / Math.PI);
	if (deg) o.rotation = deg;
	if (Math.abs(sx - sy) < 1e-6) { if (Math.abs(sx - 1) > 1e-6) o.scale = round(sx); }
	else { o.scaleX = round(sx); o.scaleY = round(sy); }
	return o;
}

/** Puts characters left out as {keep: true} back, from the stored document. */
export function restoreKept(view, plain) {
	for (const [id, ch] of Object.entries(view.chars || {})) {
		if (!ch || !ch.keep) continue;
		if (!plain.chars || !plain.chars[id]) throw new Error('chars.' + id + ' says "keep": true, but the open document has no character "' + id + '"');
		view.chars[id] = plain.chars[id];
	}
	return view;
}

/* --- small edits --- */

export const OPS = {
	set_document: 'title, width, height, fps, background',
	add_layer: 'layer: {name, keyframes, ...}; optional timeline (a symbol name; the main timeline by default), index (0 = top, the default)',
	update_layer: 'layer (name or id), set: {name, type, maskCount, visible, locked, frames}',
	replace_layer: 'layer (name or id), with: a whole layer',
	remove_layer: 'layer (name or id)',
	set_keyframe: 'layer, frame (0-based), keyframe: {tween, ease, label, script, elements}; creates the keyframe (copying the elements before it) or changes the fields given',
	remove_keyframe: 'layer, frame',
	set_element: 'layer, frame, element: {id, ...}; adds the element to the keyframe on that frame, or changes the fields given on the element with that id',
	remove_element: 'layer, frame, id',
	set_symbol: 'name, and any of layers, linkage, kind; creates the symbol or changes the fields given',
	remove_symbol: 'name (and every element that uses it)',
	set_shape: 'id, shape: {paths | d | rect | circle | ...}; creates or redraws a shape character that elements use with "char": id'
};

export function applyOps(view, ops) {
	if (!Array.isArray(ops)) throw new Error('ops must be an array');
	ops.forEach((op, i) => {
		const fail = (msg) => { throw new Error('ops[' + i + '] (' + (op && op.op) + '): ' + msg); };
		if (!op || typeof op !== 'object' || !OPS[op.op]) fail('unknown op; use one of ' + Object.keys(OPS).join(', '));
		try { apply(view, op, fail); } catch (e) { if (/^ops\[/.test(e.message)) throw e; fail(e.message); }
	});
	return view;
}

function apply(view, op, fail) {
	const layersOf = () => {
		if (!op.timeline || op.timeline === 'main') return view.layers || (view.layers = []);
		const s = (view.symbols || {})[op.timeline] || Object.values(view.symbols || {}).find(x => x.id === op.timeline);
		if (!s) fail('no symbol named "' + op.timeline + '"');
		return s.layers || (s.layers = []);
	};
	const findLayer = (layers) => {
		if (op.layer === undefined) fail('needs "layer" (a layer name or id)');
		const hit = layers.filter(l => l.id === op.layer);
		const byName = hit.length ? hit : layers.filter(l => l.name === op.layer);
		if (byName.length > 1) fail('more than one layer is named "' + op.layer + '"; use its id');
		if (!byName.length) fail('no layer "' + op.layer + '" (layers: ' + layers.map(l => l.name).join(', ') + ')');
		return byName[0];
	};
	const frameOf = () => {
		const f = +op.frame;
		if (!Number.isInteger(f) || f < 0) fail('"frame" must be a whole number from 0');
		return f;
	};
	const keyAt = (layer, f, create) => {
		layer.keyframes = layer.keyframes || [];
		let k = layer.keyframes.find(x => x.frame === f);
		if (!k && create) {
			const before = layer.keyframes.filter(x => x.frame < f).sort((a, b) => b.frame - a.frame)[0];
			k = { frame: f, elements: before ? JSON.parse(JSON.stringify(before.elements || [])) : [] };
			layer.keyframes.push(k);
			layer.keyframes.sort((a, b) => a.frame - b.frame);
			if (!(layer.frames > f)) layer.frames = f + 1;
		}
		if (!k) fail('layer "' + layer.name + '" has no keyframe on frame ' + f + ' (keyframes: ' + layer.keyframes.map(x => x.frame).join(', ') + ')');
		return k;
	};
	switch (op.op) {
		case 'set_document':
			for (const k of ['title', 'width', 'height', 'fps', 'background']) if (op[k] !== undefined) view[k] = op[k];
			break;
		case 'add_layer': {
			if (!op.layer || typeof op.layer !== 'object') fail('needs "layer": {name, keyframes}');
			const layers = layersOf();
			layers.splice(Math.max(0, Math.min(layers.length, op.index | 0)), 0, op.layer);
			break;
		}
		case 'update_layer': Object.assign(findLayer(layersOf()), op.set || {}); break;
		case 'replace_layer': {
			const layers = layersOf(), l = findLayer(layers);
			if (!op.with || typeof op.with !== 'object') fail('needs "with": the whole layer');
			layers[layers.indexOf(l)] = Object.assign({ id: l.id }, op.with);
			break;
		}
		case 'remove_layer': { const layers = layersOf(); layers.splice(layers.indexOf(findLayer(layers)), 1); break; }
		case 'set_keyframe': {
			const k = keyAt(findLayer(layersOf()), frameOf(), true);
			Object.assign(k, op.keyframe || {}, { frame: k.frame });
			break;
		}
		case 'remove_keyframe': {
			const l = findLayer(layersOf()), k = keyAt(l, frameOf(), false);
			l.keyframes.splice(l.keyframes.indexOf(k), 1);
			break;
		}
		case 'set_element': {
			const e = op.element;
			if (!e || typeof e !== 'object' || e.id === undefined) fail('needs "element" with an "id"');
			const k = keyAt(findLayer(layersOf()), frameOf(), true);
			const els = Array.isArray(k.elements) ? k.elements : (k.elements = Object.entries(k.elements || {}).map(([id, x]) => Object.assign({ id }, x)));
			const old = els.find(x => String(x.id) === String(e.id));
			if (!old) { els.push(e); break; }
			if (old.matrix && ['rotation', 'scale', 'scaleX', 'scaleY'].some(p => e[p] !== undefined)) {
				Object.assign(old, { x: old.matrix[4], y: old.matrix[5] }); // the skew is dropped
				delete old.matrix;
			}
			if (old.matrix && (e.x !== undefined || e.y !== undefined)) { if (e.x !== undefined) old.matrix[4] = +e.x; if (e.y !== undefined) old.matrix[5] = +e.y; delete e.x; delete e.y; }
			if (e.scale !== undefined) { delete old.scaleX; delete old.scaleY; }
			if (e.scaleX !== undefined || e.scaleY !== undefined) { if (old.scale !== undefined) { old.scaleX = old.scaleY = old.scale; delete old.scale; } }
			const geometry = ['paths', 'shape', 'd', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'star'].filter(p => e[p] !== undefined);
			const style = ['fill', 'stroke', 'strokeWidth'].filter(p => e[p] !== undefined);
			if (geometry.length) { delete old.char; delete old.symbol; for (const p of ['paths', 'shape', 'd', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'star', 'fill', 'stroke', 'strokeWidth']) delete old[p]; }
			else if (style.length && (old.char !== undefined || old.symbol !== undefined)) {
				fail('element "' + e.id + '" uses ' + (old.symbol !== undefined ? 'the symbol "' + old.symbol + '"' : 'the shape character "' + old.char + '"') + ', so ' + style.join(' and ') + ' can\'t change on their own. Give the whole shape on the element (for example {"id": "' + e.id + '", "circle": {"r": 30}, "fill": "#f80"}), or redraw the character for every element that uses it with set_shape');
			}
			if (e.symbol !== undefined) delete old.char;
			if (e.char !== undefined) delete old.symbol;
			Object.assign(old, e);
			break;
		}
		case 'remove_element': {
			const k = keyAt(findLayer(layersOf()), frameOf(), false);
			const els = Array.isArray(k.elements) ? k.elements : Object.entries(k.elements || {}).map(([id, x]) => Object.assign({ id }, x));
			const i = els.findIndex(x => String(x.id) === String(op.id));
			if (i < 0) fail('no element "' + op.id + '" on frame ' + k.frame + ' (elements: ' + els.map(x => x.id).join(', ') + ')');
			els.splice(i, 1);
			k.elements = els;
			break;
		}
		case 'set_symbol': {
			if (!op.name) fail('needs "name"');
			const syms = view.symbols || (view.symbols = {});
			const s = syms[op.name] || (syms[op.name] = { layers: [{ name: 'Layer 1', keyframes: [{ frame: 0, elements: [] }] }] });
			for (const k of ['layers', 'linkage', 'kind']) if (op[k] !== undefined) s[k] = op[k];
			break;
		}
		case 'remove_symbol': {
			const syms = view.symbols || {};
			const s = syms[op.name];
			if (!s) fail('no symbol named "' + op.name + '"');
			delete syms[op.name];
			const uses = (e) => e.symbol === op.name || (s.id && e.char === s.id);
			const strip = (layers) => { for (const l of layers || []) for (const k of l.keyframes || []) if (Array.isArray(k.elements)) k.elements = k.elements.filter(e => !uses(e)); };
			strip(view.layers);
			for (const o of Object.values(syms)) strip(o.layers);
			break;
		}
		case 'set_shape': {
			if (!op.id || !op.shape || typeof op.shape !== 'object') fail('needs "id" and "shape"');
			(view.chars || (view.chars = {}))[op.id] = op.shape;
			break;
		}
	}
}
