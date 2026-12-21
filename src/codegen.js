/**
 * Turns a Flanvas Studio document into plain Flanvas code: no timeline data, no Studio, no
 * converter, just ActionScript 3 style JavaScript that runs on flanvas.js. It is the old Flash
 * "Copy Motion as ActionScript 3.0" idea applied to a whole movie:
 *
 *   shapes        drawing functions (beginFill, moveTo, curveTo, ...)
 *   shape tweens  drawing functions of t (0..1) that blend the two shapes' numbers
 *   symbols       classes: MovieClips whose frames are described in code
 *   motion        each object's keyframes, as a list of {frame, x, y, rotation, ...}
 *   masks         a Sprite holding the masked layers, its .mask a Sprite holding the mask layer
 *   frame scripts functions registered on their frame, with stop() and friends as in Flash
 *
 *   const { code, html, warnings } = toCode(plainDoc, { flanvasSrc: 'flanvas.js' });
 *
 * code is the script alone (load flanvas.js and set stage.canvas first; it ends by calling
 * start()); html is a page that plays it. The result
 * plays the same frames as compile() + the SWF player (tests/codegen.test.mjs checks that).
 */
import { decompose, parsePath, lerpShapes } from './geom.js';

const IDENT = [1, 0, 0, 1, 0, 0];
const RESERVED = new Set(['Main', 'Timeline', 'MovieEvents', 'Shape', 'Sprite', 'MovieClip', 'Loader', 'Matrix',
	'ColorTransform', 'Bitmap', 'BitmapData', 'TextField', 'Stage', 'Event', 'Object', 'Array', 'Math', 'String', 'Number']);

export function toCode(doc, opts = {}) {
	if (doc.meta && doc.meta.page) throw new Error('This document is already a code-only page: its script is the code. Open the Actions tab to read it.');
	const meta = doc.meta || {};
	const ctx = {
		doc, warnings: new Map(), draw: new Map(), drawNames: new Set(), drawings: [], classes: new Map(),
		classOrder: [], morphs: new Map()
	};
	// classes first (names only), so instances can refer to any symbol
	const timelineIds = Object.keys(doc.timelines || {}).filter(id => id !== 'main' && doc.chars[id] && doc.chars[id].type === 'symbol');
	const used = new Set();
	for (const id of timelineIds) {
		let name = pascal(doc.chars[id].name || doc.chars[id].linkage || 'Symbol') || 'Symbol';
		if (RESERVED.has(name) || /^[0-9]/.test(name)) name += 'Symbol';
		let n = name, i = 2;
		while (used.has(n)) n = name + i++;
		used.add(n);
		ctx.classes.set(id, n);
	}
	const bodies = [];
	ctx.includeHidden = opts.includeHidden !== false; // as in Flash, hidden layers play unless told otherwise
	for (const id of timelineIds) bodies.push(timelineClass(ctx, doc.timelines[id], ctx.classes.get(id), doc.chars[id].name || id));
	bodies.push(timelineClass(ctx, doc.timelines.main, 'Main', 'the main timeline'));

	const title = meta.title || 'Untitled';
	const W = meta.width || 550, H = meta.height || 400, fps = meta.fps || 24;
	const bg = Array.isArray(meta.background) ? hexColor(meta.background) : '0xffffff';
	const defs = [
		`/*\n * ${commentSafe(title)}: exported from Flanvas Studio as plain Flanvas code.\n *\n` +
		` * Load flanvas.js first. Each symbol is a class, each shape a drawing function and each\n` +
		` * object's motion a list of keyframes, so nothing here needs Studio or the timeline\n` +
		` * format: edit it like any ActionScript. Frames in place() and script() count from 0;\n` +
		` * gotoAndPlay(n) counts from 1, as in Flash.\n */`,
		HELPER,
		ctx.drawings.length ? '/* ---- drawings ---- */\n\n' + ctx.drawings.join('\n\n') : '',
		'/* ---- timelines ---- */\n\n' + bodies.join('\n\n'),
		`/* ---- start ---- */\n\nvar movie = new MovieEvents(); // movie.emit(name, data) in scripts; movie.on(name, fn) for the page\nvar root = null;\n\n/** Plays the movie on the stage: set stage.canvas first. */\nfunction start() {\n\tstage.frameRate = ${fps};\n\tstage.color = ${bg};\n\troot = new Main();\n\tstage.addChild(root);\n\troot.begin();\n}`
	].filter(Boolean).join('\n\n');
	const code = defs + '\n\nstart();\n';

	const warnings = Array.from(ctx.warnings.values()).map(w => w.count > 1 ? w.text + ' (' + w.count + ' times)' : w.text);
	const src = opts.flanvasSrc || 'flanvas.js';
	const runtime = opts.flanvasInline ? `<script>\n${scriptSafe(opts.flanvasInline)}\n</script>` : `<script src="${esc(src)}"></script>`;
	const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
	html, body { margin: 0; height: 100%; background: #222; }
	body { display: flex; align-items: center; justify-content: center; }
	canvas { display: block; max-width: 100%; max-height: 100%; }
</style>
${runtime}
</head>
<body>
<canvas id="stage" width="${W}" height="${H}"></canvas>
<script>
${scriptSafe(defs)}

window.onload = function () {
	stage.canvas = document.getElementById('stage');
	start();
};
</script>
</body>
</html>
`;
	return { code, html, warnings, info: { width: W, height: H, fps, classes: ctx.classOrder.length, drawings: ctx.drawings.length } };
}

/* --- the helper every export starts with --- */

const HELPER = `/* ---- Timeline: a MovieClip whose frames are written in code ---- */

var MovieClip = flanvas.MovieClip, Sprite = flanvas.Sprite, Shape = flanvas.Shape, Matrix = flanvas.Matrix,
	ColorTransform = flanvas.ColorTransform, Loader = flanvas.Loader, URLRequest = flanvas.URLRequest;

class Timeline extends MovieClip {
	/** frames: how many; labels: {name: frame (from 0)} */
	constructor(frames, labels) {
		var list = [];
		for (var i = 0; i < frames; i++) list.push({});
		for (var name in labels || {}) list[labels[name]].label = name;
		super({ frames: list });
		this.tracks = [];
		this.scripts = {};
		this.groups = [];
		this.born = [];
		this.depths = new Map();
		this.depthCount = 0;
	}

	/**
	 * An object on this timeline from its first key's frame to until (inclusive). make() creates
	 * it each time it comes on. keys: [{frame, x, y, scaleX, scaleY, rotation, skewX, skewY,
	 * alpha, color, filters, blendMode, visible, draw, tween, ease}], each one changing what it
	 * names; tween: true moves it smoothly to the next key, ease -100 (in) .. 100 (out).
	 */
	place(make, keys, options) {
		options = options || {};
		var state = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, skewX: null, skewY: null, color: null, alpha: 1,
			filters: null, blendMode: 'normal', visible: true, draw: null };
		var full = keys.map(function (k) {
			state = Object.assign({}, state, { tween: false, ease: 0 }, k);
			if ('rotation' in k) { state.skewX = state.skewY = null; }
			return state;
		});
		this.tracks.push({ make: make, keys: keys, full: full, until: options.until, name: options.name, into: options.into || this, depth: ++this.depthCount, obj: null });
	}

	/** A Sprite that stays on this timeline, for masking: group.mask = maskGroup */
	group(into) {
		var g = new Sprite();
		this.insert(g, into || this, ++this.depthCount);
		this.groups.push(g);
		return g;
	}

	script(frame, fn) { (this.scripts[frame] || (this.scripts[frame] = [])).push(fn); }

	/** Call at the end of the constructor, once everything is placed. */
	ready() {
		for (var f = 0; f < this.totalFrames; f++) this.addFrameScript(f, this.enter.bind(this, f));
		this.show(0);
	}

	/** Runs frame 1's scripts; the timeline that places this one calls it, and so does the start code for root. */
	begin() { this.runScripts(0); this.startBorn(); }

	enter(f) { this.show(f); this.runScripts(f); this.startBorn(); }

	startBorn() { var list = this.born; this.born = []; list.forEach(function (t) { t.begin(); }); }

	runScripts(f) {
		var self = this;
		var fns = ['stop', 'play', 'gotoAndPlay', 'gotoAndStop', 'nextFrame', 'prevFrame'].map(function (k) { return self[k].bind(self); });
		(this.scripts[f] || []).forEach(function (fn) {
			try { fn.apply(self, fns); } catch (e) { console.error('frame ' + (f + 1) + ' script:', e); }
		});
	}

	getChildByName(name) {
		var found = super.getChildByName(name);
		for (var i = 0; !found && i < this.groups.length; i++) found = this.groups[i].getChildByName(name);
		return found;
	}

	insert(obj, into, depth) {
		this.depths.set(obj, depth);
		var i = 0, n = into.numChildren;
		while (i < n && !(this.depths.get(into.getChildAt(i)) > depth)) i++;
		into.addChildAt(obj, i);
	}

	show(f) {
		for (var i = 0; i < this.tracks.length; i++) {
			var t = this.tracks[i];
			if (f < t.keys[0].frame || f > t.until) {
				if (t.obj) { if (t.obj.parent) t.obj.parent.removeChild(t.obj); this.depths.delete(t.obj); t.obj = null; }
				continue;
			}
			if (!t.obj) {
				t.obj = t.make();
				t.shown = {};
				if (t.name) t.obj.name = t.name;
				this.insert(t.obj, t.into, t.depth);
				if (t.obj instanceof Timeline) this.born.push(t.obj);
			}
			this.pose(t, f);
		}
	}

	pose(t, f) {
		var k = 0;
		while (k + 1 < t.keys.length && t.keys[k + 1].frame <= f) k++;
		var a = t.full[k], b = t.full[k + 1], p = 0;
		if (a.tween && b) p = ease((f - t.keys[k].frame) / (t.keys[k + 1].frame - t.keys[k].frame), a.ease || 0);
		var o = t.obj, s = t.shown;
		var m = matrixOf(a);
		if (p > 0) m = blendMatrix(m, matrixOf(b), p);
		if (!s.m || m.some(function (v, i) { return v !== s.m[i]; })) { o.transform.matrix = new Matrix(m[0], m[1], m[2], m[3], m[4], m[5]); s.m = m; }
		var c = colorOf(a);
		// a motion tween blends the color too; a shape tween keeps it
		if (p > 0 && !(a.draw && a.draw.length > 1)) { var cb = colorOf(b); c = c.map(function (v, i) { return v + (cb[i] - v) * p; }); }
		if (!s.c || c.some(function (v, i) { return v !== s.c[i]; })) { o.transform.colorTransform = new ColorTransform(c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]); s.c = c; }
		if (s.filters !== a.filters) { o.filters = a.filters || []; s.filters = a.filters; }
		if (s.blendMode !== a.blendMode) { o.blendMode = a.blendMode; s.blendMode = a.blendMode; }
		if (s.visible !== a.visible) { o.visible = a.visible; s.visible = a.visible; }
		var dp = a.tween && b ? p : 0;
		if (a.draw && (s.draw !== a.draw || s.p !== dp)) { o.graphics.clear(); a.draw(o.graphics, dp); s.draw = a.draw; s.p = dp; }
	}
}

/** Classic Flash tween easing: -100 (start slow) .. 100 (end slow). */
function ease(t, amount) {
	var e = Math.max(-100, Math.min(100, amount)) / 100;
	if (!e) return t;
	var curved = e < 0 ? t * t : 1 - (1 - t) * (1 - t);
	return t + (curved - t) * Math.abs(e);
}
function matrixOf(s) {
	var rx = (s.skewY !== null ? s.skewY : s.rotation) * Math.PI / 180;
	var ry = (s.skewX !== null ? s.skewX : s.rotation) * Math.PI / 180;
	return [s.scaleX * Math.cos(rx), s.scaleX * Math.sin(rx), -s.scaleY * Math.sin(ry), s.scaleY * Math.cos(ry), s.x, s.y];
}
function colorOf(s) {
	var c = s.color ? s.color.slice() : [1, 1, 1, 1, 0, 0, 0, 0];
	c[3] *= s.alpha;
	return c;
}
/** Moves position, scale and angles (the short way round), as Flash's classic tweens do. */
function blendMatrix(m, n, p) {
	function parts(m) { return [m[4], m[5], Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]), Math.atan2(m[1], m[0]), Math.atan2(-m[2], m[3])]; }
	function turn(a, b) { var d = b - a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return a + d * p; }
	var a = parts(m), b = parts(n);
	var x = a[0] + (b[0] - a[0]) * p, y = a[1] + (b[1] - a[1]) * p, sx = a[2] + (b[2] - a[2]) * p, sy = a[3] + (b[3] - a[3]) * p;
	var rx = turn(a[4], b[4]), ry = turn(a[5], b[5]);
	return [sx * Math.cos(rx), sx * Math.sin(rx), -sy * Math.sin(ry), sy * Math.cos(ry), x, y];
}
/** For shape tweens: a number, or a 0xRRGGBB color, part way from a to b. */
function mix(a, b, p) { return a + (b - a) * p; }
function mixColor(a, b, p) {
	var r = mix(a >> 16 & 255, b >> 16 & 255, p), g = mix(a >> 8 & 255, b >> 8 & 255, p), bl = mix(a & 255, b & 255, p);
	return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(bl);
}
/** A picture, loaded the ActionScript way. */
function picture(src) { var l = new Loader(); l.load(new URLRequest(src)); return l; }

/** Events between scripts and the page: movie.emit('done', data) / movie.on('done', fn). */
class MovieEvents {
	constructor() { this.handlers = {}; this.unheard = []; }
	on(name, fn) {
		(this.handlers[name] || (this.handlers[name] = [])).push(fn);
		var self = this;
		this.unheard = this.unheard.filter(function (e) { if (name !== '*' && e.name !== name) return true; self.call(fn, name, e.name, e.data); return false; });
		return this;
	}
	emit(name, data) {
		var named = this.handlers[name] || [], any = this.handlers['*'] || [];
		if (!named.length && !any.length) { this.unheard.push({ name: name, data: data }); return; }
		var self = this;
		named.forEach(function (fn) { self.call(fn, name, name, data); });
		any.forEach(function (fn) { self.call(fn, '*', name, data); });
	}
	call(fn, as, name, data) { try { if (as === '*') fn(name, data); else fn(data, name); } catch (e) { console.error(e); } }
}`;

/* --- timelines --- */

function timelineClass(ctx, tl, className, about) {
	ctx.classOrder.push(className);
	ctx.current = className;
	const all = tl.layers || [];
	const shown = all.filter(l => l.type !== 'guide' && (ctx.includeHidden || l.visible !== false));
	const length = Math.max(1, ...all.map(l => l.frames || 1));
	const labels = {}, scripts = [];
	for (let f = 0; f < length; ++f) {
		for (const l of all) {
			if (f >= (l.frames || 1)) continue;
			const kf = (l.keyframes || []).find(k => k.frame === f);
			if (!kf) continue;
			if (kf.label) labels[kf.label] = f;
			if (kf.script && kf.script.trim()) scripts.push([f, kf.script]);
			if (kf.actions && kf.actions.length) warn(ctx, 'avm1', 'ActionScript 1/2 from an imported SWF was left out: only JavaScript frame scripts carry over.');
			if (kf.sounds && kf.sounds.length) warn(ctx, 'sound', 'Sounds were left out.');
		}
	}
	const lines = [];
	const out = (s) => lines.push('\t\t' + s);
	const tree = stackTree(shown);
	let groups = 0;
	const emit = (entries, into) => {
		for (const entry of entries) {
			if (entry.layer) { emitLayer(ctx, entry.layer, length, into, out); continue; }
			const n = ++groups;
			out(`// mask: "${commentSafe(entry.mask.name || 'Mask')}" shows ${entry.masked.map(e => '"' + commentSafe(layerName(e)) + '"').join(', ')} only where it has shapes`);
			out(`var mask${n} = this.group(${into});`);
			out(`var masked${n} = this.group(${into});`);
			out(`masked${n}.mask = mask${n};`);
			emitLayer(ctx, entry.mask, length, 'mask' + n, out);
			emit(entry.masked, 'masked' + n);
		}
	};
	emit(tree, 'this');
	for (const [f, code] of scripts) {
		const freeCalls = /(^|[^.\w$])(stop|play|gotoAndPlay|gotoAndStop|nextFrame|prevFrame)\s*\(/.test(code);
		out(`this.script(${f}, function (${freeCalls ? 'stop, play, gotoAndPlay, gotoAndStop, nextFrame, prevFrame' : ''}) {`);
		for (const line of code.replace(/\s+$/, '').split('\n')) lines.push('\t\t\t' + line);
		out('});');
	}
	out('this.ready();');
	const labelText = Object.keys(labels).length ? ', ' + JSON.stringify(labels).replace(/,/g, ', ').replace(/:/g, ': ') : '';
	return `/** ${commentSafe(about)}: ${length} frame${length === 1 ? '' : 's'} */\nclass ${className} extends Timeline {\n\tconstructor() {\n\t\tsuper(${length}${labelText});\n${lines.join('\n')}\n\t}\n}`;
}

function layerName(entry) { return entry.layer ? entry.layer.name || 'Layer' : entry.mask.name || 'Mask'; }

/** Bottom-to-top entries; a mask layer with what it masks (as compile.js stacks them). */
function stackTree(layers) {
	const order = [];
	for (let i = layers.length - 1; i >= 0; --i) {
		const l = layers[i];
		if (l.type === 'mask' && l.maskCount > 0) {
			const n = Math.min(l.maskCount, order.length);
			if (!n) continue; // masks nothing: shows nothing
			order.push({ mask: l, masked: order.splice(order.length - n, n) });
		} else order.push({ layer: l });
	}
	return order;
}

function sortedElements(kf) {
	return Object.values(kf.elements || {}).sort((a, b) => (a.z || 0) - (b.z || 0) || (a.id < b.id ? -1 : 1));
}

/**
 * One layer's objects. An object lasts while the timeline would keep the same instance: the same
 * element (id and character) in the same stacking place, or a shape tweening into the next shape.
 */
function emitLayer(ctx, l, length, into, out) {
	const end = Math.min(l.frames || 1, length);
	const kfs = (l.keyframes || []).filter(k => k.frame < end).sort((a, b) => a.frame - b.frame);
	const runs = [];
	let open = [];
	kfs.forEach((kf, ki) => {
		const pk = kfs[ki - 1], nk = kfs[ki + 1];
		const until = (nk ? nk.frame : end) - 1;
		const els = sortedElements(kf);
		const nkSorted = nk ? sortedElements(nk) : [];
		const next = [];
		els.forEach((e, rank) => {
			let run = open.find(r => r.rank === rank && r.last.id === e.id && (r.last.char === e.char || r.morphInto === e));
			if (!run) { run = { rank, keys: [], first: e, layer: l }; runs.push(run); }
			run.keys.push({ frame: kf.frame, e, kf });
			run.until = until;
			run.last = e;
			run.morphInto = null;
			run.targetAfter = null;
			// a tween to the next keyframe
			const tweening = kf.tween && kf.tween !== 'none' && nk && nk.frame < end;
			if (tweening) {
				const to = (nk.elements || {})[e.id] || (Object.keys(kf.elements || {}).length === 1 && Object.keys(nk.elements || {}).length === 1 ? Object.values(nk.elements)[0] : null);
				const stays = to && to.id === e.id && nkSorted.indexOf(to) === rank;
				if (to && kf.tween === 'motion' && to.char === e.char) {
					run.keys[run.keys.length - 1].tween = true;
					if (!stays) run.targetAfter = { frame: nk.frame, e: to };
				} else if (to && kf.tween === 'shape' && morphable(ctx, e.char, to.char)) {
					run.keys[run.keys.length - 1].tween = true;
					run.keys[run.keys.length - 1].morphTo = to.char;
					if (stays) run.morphInto = to;
					else run.targetAfter = { frame: nk.frame, e: to };
				}
			}
			next.push(run);
		});
		// a target the tween reaches on the next keyframe, held by a different instance there
		for (const run of next) if (run.targetAfter) run.keys.push({ frame: run.targetAfter.frame, e: run.targetAfter.e, after: true });
		open = next.filter(r => !r.targetAfter);
	});
	if (!runs.length) return;
	out(`// layer "${commentSafe(l.name || 'Layer')}"${l.type === 'mask' ? ' (the mask)' : ''}`);
	for (const run of runs) emitRun(ctx, run, into, out);
}

function morphable(ctx, a, b) {
	const A = ctx.doc.chars[a], B = ctx.doc.chars[b];
	return !!(A && B && lerpShapes(A, B, 0.5));
}

function emitRun(ctx, run, into, out) {
	const e0 = run.first;
	const ch = ctx.doc.chars[e0.char];
	let make;
	const isShape = ch && ch.type === 'shape';
	if (!ch) { warn(ctx, 'missing', 'An element whose character is missing was left out.'); return; }
	if (isShape) make = '() => new Shape()';
	else if (ch.type === 'symbol') {
		const cls = ctx.classes.get(e0.char);
		if (!cls) { warn(ctx, 'symbol', 'A symbol without a timeline was left out.'); return; }
		make = `() => new ${cls}()`;
	} else if (ch.type === 'bitmap' && ch.image && ch.image.data) {
		const b64 = typeof ch.image.data === 'string' ? ch.image.data : ch.image.data.$b64;
		make = `() => picture('data:${ch.image.mime || 'image/png'};base64,${b64}')`;
	} else { warn(ctx, 'type:' + ch.type, 'Imported ' + ch.type + ' characters were left out: only shapes, symbols and pictures carry over.'); return; }

	if (run.keys.some(k => k.e.ratio !== undefined || k.e.clipActions)) warn(ctx, 'clip', 'Imported SWF clip actions and morph ratios were left out.');
	const keys = [];
	let prev = DEFAULTS;
	run.keys.forEach((k, i) => {
		const st = keyState(ctx, k, isShape, run);
		// write each angle as the one before it plus the short way round (240, not -120): the same
		// turn the tween makes, in the numbers a person would write
		for (const key of ['rotation', 'skewX', 'skewY']) {
			if (typeof st[key] !== 'number' || typeof prev[key] !== 'number') continue;
			let d = st[key] - prev[key];
			while (d > 180) d -= 360;
			while (d < -180) d += 360;
			st[key] = r2(prev[key] + d);
		}
		const parts = [`frame: ${k.frame}`];
		const differs = (key) => JSON.stringify(code(prev[key])) !== JSON.stringify(code(st[key]));
		for (const key of ['x', 'y', 'scaleX', 'scaleY']) if ((i === 0 && (key === 'x' || key === 'y')) || differs(key)) parts.push(`${key}: ${code(st[key])}`);
		if (st.skewX !== null) {
			if (prev.skewX === null || differs('skewX') || differs('skewY')) parts.push(`skewX: ${st.skewX}`, `skewY: ${st.skewY}`);
		} else if (prev.skewX !== null || differs('rotation')) parts.push(`rotation: ${st.rotation}`);
		for (const key of ['alpha', 'color', 'filters', 'blendMode', 'visible', 'draw']) if (differs(key)) parts.push(`${key}: ${code(st[key])}`);
		if (k.tween) { parts.push('tween: true'); if (k.kf.ease) parts.push(`ease: ${k.kf.ease}`); }
		keys.push(`{ ${parts.join(', ')} }`);
		prev = st;
	});
	const options = [`until: ${run.until}`];
	if (e0.name) options.push(`name: ${JSON.stringify(e0.name)}`);
	if (into !== 'this') options.push(`into: ${into}`);
	const head = `this.place(${make}, [`;
	if (keys.length === 1) out(`${head}${keys[0]}], { ${options.join(', ')} });`);
	else {
		out(head);
		keys.forEach((k, i) => out('\t' + k + (i < keys.length - 1 ? ',' : '')));
		out(`], { ${options.join(', ')} });`);
	}
}

const r2 = (v) => Math.round(v * 100) / 100;
const r4 = (v) => Math.round(v * 10000) / 10000;
const r6 = (v) => Math.round(v * 1e6) / 1e6;
const deg = (rad) => { let d = r2(rad * 180 / Math.PI); if (Object.is(d, -0)) d = 0; return d; };

/** What the helper starts from (see Timeline.place). */
const DEFAULTS = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, skewX: null, skewY: null, alpha: 1, color: null, filters: null, blendMode: { code: '"normal"' }, visible: true, draw: null };
const code = (v) => v && v.code ? v.code : v;

/** Everything a key says about its element, in code form. */
function keyState(ctx, k, isShape, run) {
	const e = k.e, s = Object.assign({}, DEFAULTS);
	const d = decompose(e.matrix || IDENT);
	s.x = r2(d.x); s.y = r2(d.y);
	s.scaleX = r4(d.sx); s.scaleY = r4(d.sy);
	const rx = deg(d.rx), ry = deg(d.ry);
	if (Math.abs(rx - ry) < 0.01) s.rotation = rx;
	else { s.skewX = ry; s.skewY = rx; }
	const c = e.cxform;
	if (c) {
		const onlyAlpha = c[0] === 1 && c[1] === 1 && c[2] === 1 && !c[4] && !c[5] && !c[6] && !c[7];
		if (onlyAlpha) s.alpha = r4(c[3]);
		else s.color = { code: `[${c.map(r4).join(', ')}]` };
	}
	if (e.filters && e.filters.length) {
		const f = filtersCode(ctx, e.filters);
		if (f) s.filters = { code: f };
	}
	if (e.blend && e.blend !== 'normal') s.blendMode = { code: JSON.stringify(e.blend) };
	if (e.visible === false) s.visible = false;
	if (isShape) s.draw = { code: k.morphTo ? morphFunction(ctx, e.char, k.morphTo, run.layer) : drawFunction(ctx, e.char, run.layer, e) };
	return s;
}

function filtersCode(ctx, list) {
	const out = [];
	for (const f of list) {
		const q = f.quality || 1, col = f.color ? colorHex(f.color) : '0x000000', a = f.color ? r4(f.color[3]) : 1;
		if (f.type === 'dropShadow') out.push(`new flanvas.DropShadowFilter(${r2(f.distance)}, ${r2(f.angle)}, ${col}, ${a}, ${r2(f.blurX)}, ${r2(f.blurY)}, ${r2(f.strength)}, ${q}${f.inner || f.knockout ? `, ${!!f.inner}, ${!!f.knockout}` : ''})`);
		else if (f.type === 'glow') out.push(`new flanvas.GlowFilter(${col}, ${a}, ${r2(f.blurX)}, ${r2(f.blurY)}, ${r2(f.strength)}, ${q}${f.inner || f.knockout ? `, ${!!f.inner}, ${!!f.knockout}` : ''})`);
		else if (f.type === 'blur') out.push(`new flanvas.BlurFilter(${r2(f.blurX)}, ${r2(f.blurY)}, ${q})`);
		else if (f.type === 'colorMatrix') out.push(`new flanvas.ColorMatrixFilter([${f.matrix.map(r4).join(', ')}])`);
		else warn(ctx, 'filter:' + f.type, 'A ' + f.type + ' filter was left out.');
	}
	return out.length ? `[${out.join(', ')}]` : null;
}

/* --- drawings --- */

/** A layer's name, or its symbol's when the layer still has a default name like "Layer 1". */
function baseName(ctx, layer) {
	const n = layer.name || '';
	if (n && !/^layer\s*\d*$/i.test(n)) return n;
	return ctx.current === 'Main' ? (n || 'Shape') : ctx.current;
}

function uniqueDrawName(ctx, base) {
	let name = 'draw' + (pascal(base) || 'Shape');
	let n = name, i = 2;
	while (ctx.drawNames.has(n)) n = name + i++;
	ctx.drawNames.add(n);
	return n;
}

function drawFunction(ctx, charId, layer, e) {
	if (ctx.draw.has(charId)) return ctx.draw.get(charId);
	const ch = ctx.doc.chars[charId];
	const name = uniqueDrawName(ctx, e.name || ch.name || baseName(ctx, layer));
	ctx.draw.set(charId, name);
	const body = [];
	for (const p of ch.paths || []) body.push(...pathCode(ctx, p, null, null));
	ctx.drawings.push(`function ${name}(g) {\n${body.map(l => '\t' + l).join('\n')}\n}`);
	return name;
}

function morphFunction(ctx, a, b, layer) {
	const key = a + '>' + b;
	if (ctx.morphs.has(key)) return ctx.morphs.get(key);
	const A = ctx.doc.chars[a], B = ctx.doc.chars[b];
	const name = uniqueDrawName(ctx, (A.name || baseName(ctx, layer)) + 'Morph');
	ctx.morphs.set(key, name);
	const body = [];
	A.paths.forEach((p, i) => body.push(...pathCode(ctx, p, B.paths[i], 't')));
	ctx.drawings.push(`/** "${commentSafe(baseName(ctx, layer))}" turning into its next shape: t goes from 0 to 1 */\nfunction ${name}(g, t) {\n${body.map(l => '\t' + l).join('\n')}\n}`);
	return name;
}

/** Graphics calls for one path; with q and t, numbers that differ become mix(a, b, t). */
function pathCode(ctx, p, q, t) {
	const num = (a, b, round = r2) => (q && b !== undefined && round(a) !== round(b)) ? `mix(${round(a)}, ${round(b)}, ${t})` : String(round(a));
	const lines = [];
	if (p.fill) {
		const f = fillCode(ctx, p.fill, q && q.fill, t, num);
		if (!f) return lines;
		lines.push(f);
	} else if (p.line) {
		const ql = q && q.line;
		const lf = p.line.fill || { type: 'solid', r: 0, g: 0, b: 0, a: 1 };
		const width = Array.isArray(p.line.width) ? p.line.width[0] : p.line.width;
		const qw = ql ? (Array.isArray(ql.width) ? ql.width[0] : ql.width) : undefined;
		const extra = [];
		const caps = p.line.caps || 'round', joints = p.line.joints || 'round', miter = p.line.miterLimit || 3, scaleMode = p.line.scaleMode || 'normal';
		if (caps !== 'round' || joints !== 'round' || miter !== 3 || scaleMode !== 'normal') extra.push('false', JSON.stringify(scaleMode), JSON.stringify(caps), JSON.stringify(joints), String(miter));
		if (lf.type === 'solid') {
			const col = q && ql && ql.fill && ql.fill.type === 'solid' && colorHex(rgb(lf)) !== colorHex(rgb(ql.fill)) ? `mixColor(${colorHex(rgb(lf))}, ${colorHex(rgb(ql.fill))}, ${t})` : colorHex(rgb(lf));
			const alpha = num(lf.a === undefined ? 1 : lf.a, ql && ql.fill ? (ql.fill.a === undefined ? 1 : ql.fill.a) : undefined);
			lines.push(`g.lineStyle(${num(width, qw)}, ${col}${alpha !== '1' || extra.length ? ', ' + alpha : ''}${extra.length ? ', ' + extra.join(', ') : ''});`);
		} else if (lf.type === 'linear' || lf.type === 'radial') {
			lines.push(`g.lineStyle(${num(width, qw)}${extra.length ? ', 0, 1, ' + extra.join(', ') : ''});`);
			lines.push(gradientCall(ctx, 'lineGradientStyle', lf, ql && ql.fill, t, num));
		} else { warn(ctx, 'bitmapLine', 'Bitmap-filled lines were left out.'); return []; }
	} else return lines;
	const ca = parsePath(p.d), cb = q ? parsePath(q.d) : null;
	let sx = 0, sy = 0, sxb = 0, syb = 0, cx = 0, cy = 0, cxb = 0, cyb = 0;
	ca.forEach((c, i) => {
		const d = cb && cb[i];
		const n = (j) => num(c[j], d ? d[j] : undefined);
		const at = c[0] === 'Z' ? null : [c[c.length - 2], c[c.length - 1], d ? d[d.length - 2] : 0, d ? d[d.length - 1] : 0];
		// closing where the path already is draws nothing
		if (c[0] === 'Z' && cx === sx && cy === sy && (!d || (cxb === sxb && cyb === syb))) return;
		if (at) [cx, cy, cxb, cyb] = at;
		switch (c[0]) {
			case 'M': lines.push(`g.moveTo(${n(1)}, ${n(2)});`); sx = c[1]; sy = c[2]; if (d) { sxb = d[1]; syb = d[2]; } break;
			case 'L': lines.push(`g.lineTo(${n(1)}, ${n(2)});`); break;
			case 'Q': lines.push(`g.curveTo(${n(1)}, ${n(2)}, ${n(3)}, ${n(4)});`); break;
			case 'C': lines.push(`g.cubicCurveTo(${n(1)}, ${n(2)}, ${n(3)}, ${n(4)}, ${n(5)}, ${n(6)});`); break;
			case 'Z': lines.push(`g.lineTo(${num(sx, d ? sxb : undefined)}, ${num(sy, d ? syb : undefined)});`); break;
		}
	});
	lines.push(p.fill ? 'g.endFill();' : 'g.lineStyle();');
	return lines;
}

function fillCode(ctx, f, g2, t, num) {
	if (f.type === 'solid') {
		const col = g2 && g2.type === 'solid' && colorHex(rgb(f)) !== colorHex(rgb(g2)) ? `mixColor(${colorHex(rgb(f))}, ${colorHex(rgb(g2))}, ${t})` : colorHex(rgb(f));
		const alpha = num(f.a === undefined ? 1 : f.a, g2 && g2.type === 'solid' ? (g2.a === undefined ? 1 : g2.a) : undefined);
		return `g.beginFill(${col}${alpha !== '1' ? ', ' + alpha : ''});`;
	}
	if (f.type === 'linear' || f.type === 'radial') return gradientCall(ctx, 'beginGradientFill', f, g2, t, num);
	warn(ctx, 'bitmapFill', 'Bitmap fills were left out.');
	return null;
}

function gradientCall(ctx, fn, f, g2, t, num) {
	const same = g2 && g2.type === f.type && g2.stops && g2.stops.length === f.stops.length && g2.matrix;
	const stops = f.stops || [];
	const colors = stops.map((s, i) => {
		const a = colorHex([s[1], s[2], s[3]]);
		if (!same) return a;
		const b = colorHex([g2.stops[i][1], g2.stops[i][2], g2.stops[i][3]]);
		return a === b ? a : `mixColor(${a}, ${b}, ${t})`;
	});
	const alphas = stops.map((s, i) => num(s[4] === undefined ? 1 : s[4], same ? (g2.stops[i][4] === undefined ? 1 : g2.stops[i][4]) : undefined));
	const ratios = stops.map((s, i) => num(s[0] * 255, same ? g2.stops[i][0] * 255 : undefined));
	const m = f.matrix || IDENT;
	const matrix = m.map((v, i) => same ? num(v, g2.matrix[i], i < 4 ? r6 : r2) : String(i < 4 ? r6(v) : r2(v)));
	const extra = [];
	const spread = f.spread || 'pad', interp = f.interp || 'rgb', focal = f.focal || 0;
	if (spread !== 'pad' || interp !== 'rgb' || focal) extra.push(JSON.stringify(spread), JSON.stringify(interp), String(focal));
	return `g.${fn}(${JSON.stringify(f.type)}, [${colors.join(', ')}], [${alphas.join(', ')}], [${ratios.join(', ')}], new Matrix(${matrix.join(', ')})${extra.length ? ', ' + extra.join(', ') : ''});`;
}

/* --- small helpers --- */

function rgb(f) { return [f.r, f.g, f.b]; }
function colorHex(c) { return '0x' + c.slice(0, 3).map(v => ('0' + Math.max(0, Math.min(255, Math.round(v))).toString(16)).slice(-2)).join(''); }
function hexColor(c) { return colorHex(c); }
function pascal(s) {
	return String(s).replace(/[^A-Za-z0-9]+(.)?/g, (m, c) => c ? c.toUpperCase() : '').replace(/^./, c => c.toUpperCase());
}
function warn(ctx, key, text) {
	const w = ctx.warnings.get(key);
	if (w) w.count++; else ctx.warnings.set(key, { text, count: 1 });
}
function commentSafe(s) { return String(s).replace(/\*\//g, '* /').replace(/[\r\n]+/g, ' '); }
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const scriptSafe = (s) => String(s).replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
