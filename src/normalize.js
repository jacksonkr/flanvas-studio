/**
 * Turns a hand-written (or LLM-written) document into a complete Flanvas Studio document.
 *
 * The stored format (see model.js) is strict: every shape has bounds, every element a matrix,
 * every keyframe an id. Writers can instead use the friendlier forms described in llms.txt:
 *
 *   - colors as "#rgb", "#rrggbb", "#rrggbbaa", "rgb(...)", "rgba(...)" or a few names
 *   - shapes as SVG path data (any SVG path syntax) or primitives: rect, circle, ellipse,
 *     polygon, polyline, star; each path entry may have both a fill and a stroke
 *   - gradient fills: {type: "linear" | "radial", colors: [...], alphas?, ratios?, angle?}
 *   - elements with x, y, rotation, scale / scaleX / scaleY, alpha instead of matrices,
 *     shapes written inline on the element, and symbols referred to by name
 *   - "layers" and "symbols" at the top level instead of "timelines" and "chars"
 *   - ids, z, layer lengths and other defaults left out
 *
 * normalize(input) returns {doc, notes}; notes describe what was assumed or fixed.
 * Mistakes that can't be fixed throw one Error listing all of them.
 */
import { uid, IDENTITY } from './model.js';
import { makeShape, formatPath, shapeBounds, lerpShapes } from './geom.js';

const NAMED = {
	black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', lime: '#00ff00', blue: '#0000ff',
	yellow: '#ffff00', orange: '#ffa500', purple: '#800080', pink: '#ffc0cb', gray: '#808080', grey: '#808080',
	brown: '#a52a2a', cyan: '#00ffff', magenta: '#ff00ff', navy: '#000080', teal: '#008080', gold: '#ffd700',
	silver: '#c0c0c0', maroon: '#800000', olive: '#808000', skyblue: '#87ceeb', transparent: '#00000000'
};

const GEOMETRY = ['paths', 'shape', 'd', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'star'];
const STYLE = ['fill', 'stroke', 'strokeWidth', 'line'];
const ELEMENT_KEYS = new Set(['id', 'name', 'char', 'symbol', 'x', 'y', 'scale', 'scaleX', 'scaleY', 'rotation', 'alpha', 'matrix', 'cxform', 'filters', 'blend', 'ratio', 'clipActions', 'visible', 'z', ...GEOMETRY, ...STYLE]);

export function normalize(input) {
	const notes = [];
	const errors = [];
	if (!input || typeof input !== 'object') throw new Error('A document must be a JSON object');
	let src = input.format === 'flanvas-studio' && input.document ? input.document : input;
	src = JSON.parse(JSON.stringify(src));

	const meta = Object.assign({ width: 550, height: 400, fps: 24, background: [255, 255, 255], title: 'Untitled' }, src.meta || {});
	for (const k of ['width', 'height', 'fps']) if (src[k] !== undefined && (src.meta || {})[k] === undefined) meta[k] = src[k];
	if (src.title && !(src.meta || {}).title) meta.title = src.title;
	if (src.background !== undefined && (src.meta || {}).background === undefined) meta.background = src.background;
	if (!Array.isArray(meta.background)) {
		const c = parseColor(meta.background);
		if (c) meta.background = [c.r, c.g, c.b]; else { errors.push('meta.background: not a color: ' + JSON.stringify(meta.background)); meta.background = [255, 255, 255]; }
	}
	for (const k of ['width', 'height', 'fps']) {
		meta[k] = +meta[k];
		if (!(meta[k] > 0)) { errors.push('meta.' + k + ' must be a positive number'); meta[k] = k === 'fps' ? 24 : 100; }
	}

	const doc = { meta, chars: {}, timelines: {} };
	const shapeIds = new Map(); // shape JSON -> id, so identical inline shapes share one character
	const addShape = (paths, where, wantId) => {
		const shape = makeShape(paths);
		const key = JSON.stringify(shape.paths);
		if (!wantId && shapeIds.has(key)) return shapeIds.get(key);
		const id = wantId || uid('s');
		doc.chars[id] = shape;
		if (!shapeIds.has(key)) shapeIds.set(key, id);
		return id;
	};

	// characters
	const srcChars = src.chars || src.characters || {};
	const symbolNames = new Map();
	for (const [id, ch] of Object.entries(srcChars)) {
		if (!ch || typeof ch !== 'object') { errors.push('chars.' + id + ': not an object'); continue; }
		if (ch.type === 'symbol' || (!ch.type && (ch.layers || ch.timeline))) {
			doc.chars[id] = { type: 'symbol', kind: ch.kind || 'movieclip', name: ch.name || id };
			if (ch.linkage) doc.chars[id].linkage = ch.linkage;
			symbolNames.set(doc.chars[id].name, id);
			if (ch.layers && !(src.timelines || {})[id]) (src.timelines || (src.timelines = {}))[id] = { layers: ch.layers };
		} else if (ch.type === 'shape' && ch.bounds && Array.isArray(ch.paths)) {
			doc.chars[id] = ch; // already in the stored form (saved or imported documents)
			shapeIds.set(JSON.stringify(ch.paths), id);
		} else if (ch.paths || ch.type === 'shape' || ch.d || ch.rect || ch.circle || ch.ellipse || ch.polygon || ch.polyline || ch.star) {
			addShape(normalizePaths(ch.paths || [ch], 'chars.' + id, errors, notes), 'chars.' + id, id);
		} else {
			doc.chars[id] = ch; // bitmaps, fonts, text and buttons in the flanvas-swf format
		}
	}
	for (const [name, s] of Object.entries(src.symbols || {})) {
		const id = s.id || name;
		if (doc.chars[id]) { errors.push('symbols.' + name + ': the id "' + id + '" is already used'); continue; }
		doc.chars[id] = { type: 'symbol', kind: s.kind || 'movieclip', name: s.name || name };
		if (s.linkage) doc.chars[id].linkage = s.linkage;
		symbolNames.set(doc.chars[id].name, id);
		(src.timelines || (src.timelines = {}))[id] = { layers: s.layers || [] };
	}

	// timelines
	const timelines = Object.assign({}, src.timelines || {});
	if (src.layers) {
		if (timelines.main) errors.push('Give the main timeline as "layers" or as timelines.main, not both');
		else timelines.main = { layers: src.layers };
	}
	if (!timelines.main) errors.push('The document has no main timeline (add "layers", or timelines.main.layers)');
	const charRef = (e, where) => {
		const ref = e.char !== undefined ? e.char : e.symbol;
		if (ref === undefined) return null;
		if (doc.chars[ref]) return ref;
		if (symbolNames.has(ref)) return symbolNames.get(ref);
		errors.push(where + ': no character or symbol named "' + ref + '"');
		return null;
	};

	for (const [tlId, tl] of Object.entries(timelines)) {
		if (tlId !== 'main' && !doc.chars[tlId]) { doc.chars[tlId] = { type: 'symbol', kind: 'movieclip', name: tlId }; notes.push('timelines.' + tlId + ': added a symbol for it'); }
		const layersIn = Array.isArray(tl) ? tl : tl && tl.layers;
		if (!Array.isArray(layersIn) || !layersIn.length) { errors.push('timelines.' + tlId + ': needs a "layers" array with at least one layer'); continue; }
		const layers = layersIn.map((l, li) => {
			const where = (tlId === 'main' ? 'layers' : 'timelines.' + tlId + '.layers') + '[' + li + ']' + (l && l.name ? ' "' + l.name + '"' : '');
			const layer = {
				id: l.id || uid('L'), name: l.name || 'Layer ' + (layersIn.length - li),
				type: l.type === 'mask' || l.type === 'guide' ? l.type : 'normal',
				visible: l.visible !== false, locked: !!l.locked, frames: 1, keyframes: []
			};
			if (l.type && !['normal', 'mask', 'guide'].includes(l.type)) errors.push(where + ': type must be "normal", "mask" or "guide"');
			if (layer.type === 'mask') layer.maskCount = Math.max(1, +(l.maskCount || l.masks || 1));
			const kfsIn = Array.isArray(l.keyframes) ? l.keyframes : (l.elements ? [{ frame: 0, elements: l.elements }] : [{ frame: 0 }]);
			const seen = new Set();
			for (const [ki, k] of kfsIn.entries()) {
				const kw = where + '.keyframes[' + ki + ']';
				const frame = k.frame === undefined ? (ki === 0 ? 0 : NaN) : +k.frame;
				if (!Number.isInteger(frame) || frame < 0) { errors.push(kw + ': "frame" must be a whole number from 0 (frames count from 0)'); continue; }
				if (seen.has(frame)) { errors.push(kw + ': two keyframes on frame ' + frame); continue; }
				seen.add(frame);
				let tween = k.tween === true ? 'motion' : (k.tween || 'none');
				if (!['none', 'motion', 'shape'].includes(tween)) { errors.push(kw + ': tween must be "motion", "shape" or "none"'); tween = 'none'; }
				const kf = { id: k.id || uid('K'), frame, tween, ease: clampNum(k.ease, -100, 100, 0), label: k.label || '', script: Array.isArray(k.script) ? k.script.join('\n') : (k.script || ''), elements: {} };
				if (k.actions) kf.actions = k.actions;
				if (k.sounds) kf.sounds = k.sounds;
				const els = Array.isArray(k.elements) ? k.elements : Object.entries(k.elements || {}).map(([id, e]) => Object.assign({ id }, e));
				els.forEach((e, z) => {
					const ew = kw + '.elements[' + z + ']';
					if (!e || typeof e !== 'object') { errors.push(ew + ': not an object'); return; }
					let char = charRef(e, ew);
					const unused = char ? GEOMETRY.concat(STYLE).filter(x => e[x] !== undefined) : [];
					if (unused.length) notes.push(ew + ': ignored ' + unused.join(', ') + ' because the element uses ' + (e.symbol !== undefined ? 'the symbol "' + e.symbol + '"' : 'the character "' + e.char + '"') + '. To change how it looks, draw the whole shape on the element instead, or redraw the character');
					const unknown = Object.keys(e).filter(x => !ELEMENT_KEYS.has(x));
					if (unknown.length) notes.push(ew + ': ignored unknown field' + (unknown.length > 1 ? 's ' : ' ') + unknown.join(', '));
					if (!char && (e.paths || e.shape || e.d || e.rect || e.circle || e.ellipse || e.polygon || e.polyline || e.star)) {
						const def = e.shape || e;
						char = addShape(normalizePaths(def.paths || [pickPath(def)], ew, errors, notes));
					}
					if (!char) { if (e.char === undefined && e.symbol === undefined) errors.push(ew + ': needs "symbol", "char", or a shape ("paths", "rect", "circle", ...)'); return; }
					// the same id across a layer's keyframes is what a motion tween follows: default it by position
					const id = String(e.id || e.name || layer.id + '_' + z);
					const el = { id, char, z, matrix: Array.isArray(e.matrix) && e.matrix.length === 6 ? e.matrix.map(Number) : matrixOf(e) };
					const alpha = e.alpha !== undefined ? clampNum(e.alpha, 0, 1, 1) : undefined;
					if (e.cxform) el.cxform = e.cxform;
					else if (alpha !== undefined && alpha !== 1) el.cxform = [1, 1, 1, alpha, 0, 0, 0, 0];
					if (e.name) el.name = String(e.name);
					for (const k2 of ['filters', 'blend', 'ratio', 'clipActions']) if (e[k2] !== undefined) el[k2] = e[k2];
					if (e.visible === false) el.visible = false;
					if (kf.elements[id]) errors.push(ew + ': two elements with the id "' + id + '" on one keyframe');
					kf.elements[id] = el;
				});
				layer.keyframes.push(kf);
			}
			layer.keyframes.sort((a, b) => a.frame - b.frame);
			const last = layer.keyframes.length ? layer.keyframes[layer.keyframes.length - 1].frame : 0;
			const frames = l.frames !== undefined ? +l.frames : last + 1;
			if (!(frames > last)) notes.push(where + ': "frames" was ' + l.frames + ' but a keyframe is on frame ' + last + ', so the layer is ' + (last + 1) + ' frames long');
			layer.frames = Math.max(Number.isInteger(frames) ? frames : last + 1, last + 1);
			if (l.frames === undefined) layer.auto = true; // stretched to the timeline's length below
			if (!layer.keyframes.length || layer.keyframes[0].frame !== 0) {
				layer.keyframes.unshift({ id: uid('K'), frame: 0, tween: 'none', ease: 0, label: '', script: '', elements: {} });
			}
			for (let i = 0; i < layer.keyframes.length; ++i) {
				const k = layer.keyframes[i], n = layer.keyframes[i + 1];
				if (k.tween === 'none') continue;
				if (!n) { notes.push(where + ': the keyframe on frame ' + k.frame + ' has a tween but no keyframe after it to tween to'); continue; }
				if (k.tween === 'motion') {
					for (const e of Object.values(k.elements)) {
						const m = n.elements[e.id];
						if (m && m.char !== e.char) notes.push(where + ': element "' + e.id + '" is a different shape or symbol on frame ' + n.frame + ' than on frame ' + k.frame + ', so the motion tween can\'t move it (it jumps). Keep the shape the same and change scale or alpha; to change its color or form, use a shape tween');
					}
				}
				if (k.tween === 'shape') {
					const a = Object.values(k.elements), b = Object.values(n.elements);
					if (a.length !== 1 || b.length !== 1 || !lerpShapes(doc.chars[a[0].char], doc.chars[b[0].char], 0.5)) {
						notes.push(where + ': the shape tween from frame ' + k.frame + ' needs one shape on each keyframe, drawn with the same commands (same number and kind of points); it will jump instead of morphing');
					}
				}
			}
			return layer;
		});
		const length = Math.max(1, ...layers.map(l => l.frames));
		for (const l of layers) { if (l.auto) l.frames = length; delete l.auto; }
		doc.timelines[tlId] = { layers };
	}
	for (const [id, ch] of Object.entries(doc.chars)) if (ch.type === 'symbol' && !doc.timelines[id]) { doc.timelines[id] = { layers: [{ id: uid('L'), name: 'Layer 1', type: 'normal', visible: true, locked: false, frames: 1, keyframes: [{ id: uid('K'), frame: 0, tween: 'none', ease: 0, label: '', script: '', elements: {} }] }] }; notes.push('symbol "' + ch.name + '" had no timeline; it is empty'); }

	if (errors.length) {
		const e = new Error('The document has ' + errors.length + ' problem' + (errors.length > 1 ? 's' : '') + ':\n- ' + errors.join('\n- '));
		e.problems = errors;
		throw e;
	}
	return { doc, notes };
}

/* --- elements --- */

function matrixOf(e) {
	const x = +e.x || 0, y = +e.y || 0;
	const s = e.scale !== undefined ? +e.scale : 1;
	const sx = e.scaleX !== undefined ? +e.scaleX : s, sy = e.scaleY !== undefined ? +e.scaleY : s;
	const r = (+e.rotation || 0) * Math.PI / 180;
	if (!x && !y && sx === 1 && sy === 1 && !r) return IDENTITY.slice();
	const round = (v) => Math.round(v * 1e6) / 1e6;
	return [round(sx * Math.cos(r)), round(sx * Math.sin(r)), round(-sy * Math.sin(r)), round(sy * Math.cos(r)), x, y];
}

function clampNum(v, lo, hi, def) {
	const n = +v;
	return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : def;
}

/* --- shapes --- */

function pickPath(def) {
	const out = {};
	for (const k of ['d', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'star', 'fill', 'stroke', 'strokeWidth', 'line']) if (def[k] !== undefined) out[k] = def[k];
	return out;
}

/** Path entries in the stored form: one fill or one line each, absolute M/L/Q/C/Z path data. */
export function normalizePaths(list, where, errors, notes) {
	const out = [];
	(Array.isArray(list) ? list : [list]).forEach((p, i) => {
		const w = where + '.paths[' + i + ']';
		if (!p || typeof p !== 'object') { errors.push(w + ': not an object'); return; }
		let d;
		try { d = geometry(p); } catch (e) { errors.push(w + ': ' + e.message); return; }
		if (!d) { errors.push(w + ': needs "d" (SVG path data) or one of rect, circle, ellipse, polygon, polyline, star'); return; }
		const closed = /z\s*$/i.test(d.trim());
		const bounds = shapeBounds([{ d }]);
		// fill
		let fill = p.fill;
		if (fill === undefined && !p.line && p.stroke === undefined) fill = '#000000';
		if (fill !== undefined && fill !== null && fill !== 'none' && fill !== false) {
			const f = fillStyle(fill, bounds, w + '.fill', errors);
			if (f) out.push({ fill: f, d });
		}
		// line
		if (p.line && typeof p.line === 'object' && p.line.fill && p.line.fill.type) {
			out.push({ line: Object.assign({ width: 1, caps: 'round', joints: 'round', miterLimit: 3, scaleMode: 'normal' }, p.line, { noClose: !closed }), d });
		} else if ((p.stroke !== undefined && p.stroke !== 'none' && p.stroke !== null) || p.line) {
			const s = p.line || {};
			const color = p.stroke !== undefined ? p.stroke : s.color;
			const f = typeof color === 'object' && color ? fillStyle(color, bounds, w + '.stroke', errors) : fillStyle(color || '#000000', bounds, w + '.stroke', errors);
			const width = +(p.strokeWidth !== undefined ? p.strokeWidth : (s.width !== undefined ? s.width : 1));
			if (f) out.push({ line: { width: width > 0 ? width : 1, fill: f, caps: s.caps || p.caps || 'round', joints: s.joints || p.joints || 'round', miterLimit: 3, scaleMode: 'normal', noClose: !closed }, d });
		}
	});
	if (!out.length && !errors.length) notes.push(where + ': a shape with nothing to draw');
	return out;
}

function geometry(p) {
	if (typeof p.d === 'string') return svgPathToAbsolute(p.d);
	const r2 = (v) => Math.round(v * 100) / 100;
	if (p.rect) {
		const r = Array.isArray(p.rect) ? { x: p.rect[0], y: p.rect[1], width: p.rect[2], height: p.rect[3] } : p.rect;
		const x = +r.x || 0, y = +r.y || 0, w = +r.width, h = +r.height;
		if (!(w > 0 && h > 0)) throw new Error('rect needs a positive width and height');
		const rad = Math.min(+r.radius || 0, w / 2, h / 2);
		if (!rad) return `M${r2(x)} ${r2(y)}L${r2(x + w)} ${r2(y)}L${r2(x + w)} ${r2(y + h)}L${r2(x)} ${r2(y + h)}L${r2(x)} ${r2(y)}Z`;
		return formatPath([['M', x + rad, y], ['L', x + w - rad, y], ['Q', x + w, y, x + w, y + rad], ['L', x + w, y + h - rad], ['Q', x + w, y + h, x + w - rad, y + h],
			['L', x + rad, y + h], ['Q', x, y + h, x, y + h - rad], ['L', x, y + rad], ['Q', x, y, x + rad, y], ['Z']]);
	}
	if (p.circle || p.ellipse) {
		const c = p.circle || p.ellipse;
		const cx = +c.cx || +c.x || 0, cy = +c.cy || +c.y || 0;
		const rx = +(c.rx !== undefined ? c.rx : c.r), ry = +(c.ry !== undefined ? c.ry : c.r);
		if (!(rx > 0 && ry > 0)) throw new Error((p.circle ? 'circle needs r' : 'ellipse needs rx and ry') + ' greater than 0');
		// the same 8 quadratic segments as the editor's oval tool, so ovals shape-tween into each other
		const k = 1 / Math.cos(Math.PI / 8);
		const cmds = [['M', cx + rx, cy]];
		for (let s = 0; s < 8; ++s) {
			const a1 = (s + 1) * Math.PI / 4, am = (s + 0.5) * Math.PI / 4;
			cmds.push(['Q', cx + rx * k * Math.cos(am), cy + ry * k * Math.sin(am), cx + rx * Math.cos(a1), cy + ry * Math.sin(a1)]);
		}
		cmds.push(['Z']);
		return formatPath(cmds);
	}
	if (p.polygon || p.polyline) {
		const pts = p.polygon || p.polyline;
		if (!Array.isArray(pts) || pts.length < 2 || !pts.every(q => Array.isArray(q) && q.length >= 2)) throw new Error('polygon/polyline needs a list of [x, y] points');
		return formatPath([['M', +pts[0][0], +pts[0][1]], ...pts.slice(1).map(q => ['L', +q[0], +q[1]]), ...(p.polygon ? [['L', +pts[0][0], +pts[0][1]], ['Z']] : [])]);
	}
	if (p.star) {
		const s = p.star;
		const n = Math.max(3, Math.round(+s.points || 5)), outer = +s.outer || +s.r || 50, inner = +s.inner || outer * 0.45;
		const cx = +s.cx || 0, cy = +s.cy || 0;
		const cmds = [];
		for (let i = 0; i < n * 2; ++i) {
			const r = i % 2 ? inner : outer, a = -Math.PI / 2 + i * Math.PI / n;
			cmds.push([i ? 'L' : 'M', cx + r * Math.cos(a), cy + r * Math.sin(a)]);
		}
		cmds.push(['L', cmds[0][1], cmds[0][2]], ['Z']);
		return formatPath(cmds);
	}
	return null;
}

/* --- colors and fills --- */

export function parseColor(c, alpha) {
	if (c === undefined || c === null) return null;
	if (typeof c === 'number') return { r: (c >> 16) & 255, g: (c >> 8) & 255, b: c & 255, a: alpha === undefined ? 1 : alpha };
	if (Array.isArray(c)) return { r: +c[0], g: +c[1], b: +c[2], a: c[3] !== undefined ? +c[3] : (alpha === undefined ? 1 : alpha) };
	if (typeof c === 'object') return c.color !== undefined ? parseColor(c.color, c.alpha !== undefined ? +c.alpha : alpha) : (c.r !== undefined ? { r: +c.r, g: +c.g, b: +c.b, a: c.a !== undefined ? +c.a : 1 } : null);
	let s = String(c).trim().toLowerCase();
	if (NAMED[s]) s = NAMED[s];
	let m = s.match(/^#([0-9a-f]{3,8})$/);
	if (m) {
		let h = m[1];
		if (h.length === 3 || h.length === 4) h = h.split('').map(x => x + x).join('');
		if (h.length !== 6 && h.length !== 8) return null;
		const n = parseInt(h.slice(0, 6), 16);
		const a = h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1;
		return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: alpha !== undefined ? alpha * a : a };
	}
	m = s.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/);
	if (m) {
		let a = m[4] === undefined ? 1 : (m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4]);
		if (alpha !== undefined) a *= alpha;
		return { r: +m[1], g: +m[2], b: +m[3], a };
	}
	return null;
}

function fillStyle(f, bounds, where, errors) {
	if (f && typeof f === 'object' && !Array.isArray(f)) {
		if (f.type === 'solid' && f.r !== undefined) return f;
		if ((f.type === 'linear' || f.type === 'radial') && Array.isArray(f.stops) && Array.isArray(f.matrix)) return f; // stored form
		if (f.type === 'linear' || f.type === 'radial' || f.gradient) {
			const type = f.gradient || f.type;
			const colors = f.colors || [];
			if (colors.length < 2) { errors.push(where + ': a gradient needs at least two colors'); return null; }
			const stops = [];
			for (let i = 0; i < colors.length; ++i) {
				const c = parseColor(colors[i], f.alphas && f.alphas[i] !== undefined ? +f.alphas[i] : undefined);
				if (!c) { errors.push(where + ': not a color: ' + JSON.stringify(colors[i])); return null; }
				const ratio = f.ratios && f.ratios[i] !== undefined ? +f.ratios[i] : i / (colors.length - 1);
				stops.push([Math.max(0, Math.min(1, ratio > 1 ? ratio / 255 : ratio)), c.r, c.g, c.b, c.a]);
			}
			const box = f.box ? (Array.isArray(f.box) ? { x: f.box[0], y: f.box[1], width: f.box[2], height: f.box[3] } : f.box) : bounds;
			const w = +box.width || 1, h = +box.height || 1, rot = (+f.angle || 0) * Math.PI / 180;
			const c = Math.cos(rot), s = Math.sin(rot);
			// a linear gradient runs across the whole box in its direction: at 90° that's the height
			const along = type === 'radial' ? w : Math.abs(w * c) + Math.abs(h * s);
			const across = type === 'radial' ? h : Math.abs(w * s) + Math.abs(h * c);
			const matrix = [along / 1638.4 * c, along / 1638.4 * s, -across / 1638.4 * s, across / 1638.4 * c, (+box.x || 0) + w / 2, (+box.y || 0) + h / 2];
			return { type: type === 'radial' ? 'radial' : 'linear', matrix, stops, spread: 'pad', interp: 'rgb', focal: +f.focal || 0 };
		}
	}
	const c = parseColor(f);
	if (!c) { errors.push(where + ': not a color: ' + JSON.stringify(f)); return null; }
	return { type: 'solid', r: c.r, g: c.g, b: c.b, a: c.a };
}

/* --- SVG path data to absolute M/L/Q/C/Z --- */

export function svgPathToAbsolute(d) {
	const tokens = String(d).match(/[a-df-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || [];
	const out = [];
	let i = 0, cmd = null, x = 0, y = 0, sx = 0, sy = 0, lastC = null, lastQ = null;
	const num = () => {
		if (i >= tokens.length || /^[a-z]$/i.test(tokens[i])) throw new Error('path data "' + String(d).slice(0, 40) + '…": ' + cmd + ' is missing numbers');
		return +tokens[i++];
	};
	const flag = () => {
		// arc flags may be written without separators ("a10 10 0 01 20 0")
		const t = tokens[i];
		if (t === '0' || t === '1') { i++; return +t; }
		if (/^[01]/.test(t)) { tokens[i] = t.slice(1); return +t[0]; }
		return num() ? 1 : 0;
	};
	while (i < tokens.length) {
		if (/^[a-z]$/i.test(tokens[i])) cmd = tokens[i++];
		else if (!cmd) throw new Error('path data must start with M');
		const rel = cmd === cmd.toLowerCase() && cmd.toLowerCase() !== 'z';
		const ox = rel ? x : 0, oy = rel ? y : 0;
		const C = cmd.toUpperCase();
		let nextC = null, nextQ = null;
		switch (C) {
			case 'M': x = ox + num(); y = oy + num(); sx = x; sy = y; out.push(['M', x, y]); cmd = rel ? 'l' : 'L'; break;
			case 'L': x = ox + num(); y = oy + num(); out.push(['L', x, y]); break;
			case 'H': x = ox + num(); out.push(['L', x, y]); break;
			case 'V': y = oy + num(); out.push(['L', x, y]); break;
			case 'Q': { const cx = ox + num(), cy = oy + num(); x = ox + num(); y = oy + num(); out.push(['Q', cx, cy, x, y]); nextQ = [cx, cy]; break; }
			case 'T': { const [cx, cy] = lastQ ? [2 * x - lastQ[0], 2 * y - lastQ[1]] : [x, y]; x = ox + num(); y = oy + num(); out.push(['Q', cx, cy, x, y]); nextQ = [cx, cy]; break; }
			case 'C': { const c1x = ox + num(), c1y = oy + num(), c2x = ox + num(), c2y = oy + num(); x = ox + num(); y = oy + num(); out.push(['C', c1x, c1y, c2x, c2y, x, y]); nextC = [c2x, c2y]; break; }
			case 'S': { const [c1x, c1y] = lastC ? [2 * x - lastC[0], 2 * y - lastC[1]] : [x, y]; const c2x = ox + num(), c2y = oy + num(); x = ox + num(); y = oy + num(); out.push(['C', c1x, c1y, c2x, c2y, x, y]); nextC = [c2x, c2y]; break; }
			case 'A': {
				const rx = Math.abs(num()), ry = Math.abs(num()), rot = num(), large = flag(), sweep = flag();
				const ex = ox + num(), ey = oy + num();
				for (const c of arcToCubics(x, y, rx, ry, rot, large, sweep, ex, ey)) out.push(c);
				x = ex; y = ey; break;
			}
			case 'Z': out.push(['Z']); x = sx; y = sy; cmd = null; break;
			default: throw new Error('unknown path command "' + cmd + '"');
		}
		lastC = nextC; lastQ = nextQ;
	}
	if (!out.length || out[0][0] !== 'M') throw new Error('path data must start with M');
	return formatPath(out);
}

function arcToCubics(x1, y1, rx, ry, angle, large, sweep, x2, y2) {
	if (!rx || !ry) return [['L', x2, y2]];
	if (x1 === x2 && y1 === y2) return [];
	const phi = angle * Math.PI / 180, cos = Math.cos(phi), sin = Math.sin(phi);
	const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
	const x1p = cos * dx + sin * dy, y1p = -sin * dx + cos * dy;
	const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
	if (lambda > 1) { rx *= Math.sqrt(lambda); ry *= Math.sqrt(lambda); }
	const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
	const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
	let coef = Math.sqrt(Math.max(0, num / den));
	if (large === sweep) coef = -coef;
	const cxp = coef * rx * y1p / ry, cyp = -coef * ry * x1p / rx;
	const cx = cos * cxp - sin * cyp + (x1 + x2) / 2, cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
	const ang = (ux, uy, vx, vy) => { const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy); return a; };
	let t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
	let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
	if (!sweep && dt > 0) dt -= 2 * Math.PI; else if (sweep && dt < 0) dt += 2 * Math.PI;
	const segs = Math.ceil(Math.abs(dt) / (Math.PI / 2));
	const delta = dt / segs, k = 4 / 3 * Math.tan(delta / 4);
	const point = (t) => [cx + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin, cy + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos];
	const deriv = (t) => [-rx * Math.sin(t) * cos - ry * Math.cos(t) * sin, -rx * Math.sin(t) * sin + ry * Math.cos(t) * cos];
	const out = [];
	for (let s = 0; s < segs; ++s) {
		const a = t1 + s * delta, b = a + delta;
		const [ax, ay] = point(a), [bx, by] = point(b), [dax, day] = deriv(a), [dbx, dby] = deriv(b);
		out.push(['C', ax + k * dax, ay + k * day, bx - k * dbx, by - k * dby, s === segs - 1 ? x2 : bx, s === segs - 1 ? y2 : by]);
	}
	return out;
}
