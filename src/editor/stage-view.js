/**
 * The stage: draws the current frame of the timeline being edited with Flanvas, and handles
 * the tools on a transparent overlay canvas above it.
 */
import * as M from '../model.js';
import * as G from '../geom.js';
import { compile } from '../compile.js';

const HANDLE = 5;

export class StageView {
	constructor(store, el, ui) {
		this.store = store;
		this.ui = ui;
		this.el = el;
		this.F = window.flanvas;
		this.view = { zoom: 1, ox: 40, oy: 40 };
		this.instances = [];   // [{depth, layerId, elementId, obj}] for the current frame
		this.drag = null;
		this.remote = new Map(); // peerId -> {x, y, timeline, name, color}
		this.movie = null;

		this.canvas = el.querySelector('canvas.render');
		this.overlay = el.querySelector('canvas.overlay');
		this.octx = this.overlay.getContext('2d');
		const F = this.F;
		this.stage = F.stage;
		this.stage.frameRate = 0.01; // nothing plays here; we render on demand
		this.viewport = new F.Sprite();
		this.paper = new F.Shape();
		this.content = new F.Sprite();
		this.viewport.addChild(this.paper);
		this.viewport.addChild(this.content);

		new ResizeObserver(() => this.resize()).observe(el);
		this.overlay.addEventListener('pointerdown', (e) => this.down(e));
		this.overlay.addEventListener('pointermove', (e) => this.move(e));
		this.overlay.addEventListener('pointerup', (e) => this.up(e));
		this.overlay.addEventListener('pointercancel', (e) => this.up(e));
		this.overlay.addEventListener('dblclick', (e) => this.dblclick(e));
		this.overlay.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
		this.overlay.addEventListener('pointerleave', () => this.ui.cursorMoved(null));

		this.dirty = true;
		store.on('docchange', () => { this.dirty = true; this.schedule(); });
		store.on('state', (p) => {
			if ('timeline' in p) this.dirty = true;
			if ('timeline' in p || 'frame' in p) this.schedule();
			else this.drawOverlay();
			if ('timeline' in p) this.fit();
		});
		store.on('docready', () => { this.dirty = true; this.fit(); this.schedule(); });
	}

	resize() {
		const w = this.el.clientWidth, h = this.el.clientHeight;
		this.overlay.width = w * devicePixelRatio; this.overlay.height = h * devicePixelRatio;
		this.overlay.style.width = w + 'px'; this.overlay.style.height = h + 'px';
		this.canvas.setAttribute('width', w); this.canvas.setAttribute('height', h);
		this.canvas.style.width = w + 'px'; this.canvas.style.height = h + 'px';
		if (this.stage.canvas !== this.canvas) {
			this.stage.canvas = this.canvas;
			this.stage.frameRate = 0.01;
			this.stage.color = 0x3a3a3c;
			this.stage.addChild(this.viewport);
			this.dirty = true; // a document that loaded before the canvas was ready hasn't been drawn
			this.schedule();
		} else { this.stage.stageWidth = w; this.stage.stageHeight = h; }
		if (!this.fitted && this.store.isReady()) this.fit();
		this.applyView();
	}

	/* --- view transform: screen = doc * zoom + offset --- */

	get origin() { // where the edited timeline's (0, 0) sits on the paper
		if (this.store.state.timeline === 'main' || !this.store.isReady()) return [0, 0];
		return [this.store.meta.get('width') / 2, this.store.meta.get('height') / 2];
	}
	fit() {
		if (!this.store.isReady() || !this.el.clientWidth) return;
		const w = this.store.meta.get('width'), h = this.store.meta.get('height');
		const zoom = Math.min(1, (this.el.clientWidth - 60) / w, (this.el.clientHeight - 60) / h);
		this.view = { zoom: Math.max(0.05, zoom), ox: (this.el.clientWidth - w * zoom) / 2, oy: (this.el.clientHeight - h * zoom) / 2 };
		this.fitted = true;
		this.applyView();
		this.store.set({ zoom: this.view.zoom });
	}
	setZoom(z, cx = this.el.clientWidth / 2, cy = this.el.clientHeight / 2) {
		z = Math.max(0.05, Math.min(32, z));
		const [dx, dy] = this.toPaper(cx, cy);
		this.view.zoom = z;
		this.view.ox = cx - dx * z; this.view.oy = cy - dy * z;
		this.applyView();
		this.store.set({ zoom: z });
	}
	applyView() {
		const { zoom, ox, oy } = this.view;
		this.viewport.x = ox; this.viewport.y = oy;
		this.viewport.scaleX = this.viewport.scaleY = zoom;
		this.render();
	}
	/** screen -> paper (document stage) coordinates */
	toPaper(sx, sy) { return [(sx - this.view.ox) / this.view.zoom, (sy - this.view.oy) / this.view.zoom]; }
	/** screen -> coordinates of the timeline being edited */
	toLocal(sx, sy) { const [x, y] = this.toPaper(sx, sy); const [o, p] = this.origin; return [x - o, y - p]; }
	fromLocal(x, y) { const [o, p] = this.origin; return [(x + o) * this.view.zoom + this.view.ox, (y + p) * this.view.zoom + this.view.oy]; }

	/* --- rebuilding the picture --- */

	schedule() {
		if (this.pending) return;
		this.pending = true;
		requestAnimationFrame(() => { this.pending = false; this.rebuild().catch(e => console.error(e)); });
	}

	async rebuild() {
		const store = this.store;
		if (!store.isReady() || !this.stage.canvas) return;
		if (!this.dirty && this.clip && this.layout) { this.showFrame(); return; } // only the playhead moved
		this.dirty = false;
		const plain = M.toPlain(store.ydoc);
		const { movie: data, layout } = compile(plain, { includeHidden: false, scripts: false, actions: false });
		const tlId = plain.timelines[store.state.timeline] ? store.state.timeline : 'main';
		// revive() works in place, so characters are copied first (they belong to the Yjs doc);
		// copies are kept per stored object so unchanged bitmaps aren't decoded again
		const revived = this.revived || (this.revived = new WeakMap());
		for (const id of Object.keys(data.characters)) {
			const ch = data.characters[id];
			if (!plain.chars[id] || plain.chars[id] !== ch) continue; // made by compile()
			const stored = this.store.chars.get(id) || ch;
			let r = revived.get(stored);
			if (!r) { r = window.FlanvasSWF.revive(structuredClone(ch)); revived.set(stored, r); }
			data.characters[id] = r;
		}
		const movie = new this.F.swf.SWFMovie(data);
		movie._avm = null; // never run scripts while editing
		if (this.movie) for (const id in this.movie.bitmaps) if (this.movie.data.characters[id] === data.characters[id]) movie.bitmaps[id] = this.movie.bitmaps[id];
		const token = this.token = {};
		await movie.prepare();
		if (token !== this.token) return;
		this.movie = movie;

		// paper (the document's stage area)
		const g = this.paper.graphics;
		g.clear();
		const bg = plain.meta.background || [255, 255, 255];
		g.beginFill((bg[0] << 16) | (bg[1] << 8) | bg[2]);
		g.drawRect(0, 0, plain.meta.width, plain.meta.height);
		g.endFill();
		if (tlId !== 'main') { g.beginFill(0xffffff, 0.5); g.drawRect(0, 0, plain.meta.width, plain.meta.height); g.endFill(); }

		this.content.removeChildren();
		const clip = tlId === 'main' ? movie.createRoot() : movie.instantiate(tlId);
		if (!clip) return;
		const [ox, oy] = this.origin;
		clip.x = ox - (tlId === 'main' ? data.x : 0); clip.y = oy - (tlId === 'main' ? data.y : 0);
		this.content.addChild(clip);
		this.clip = clip;
		this.layout = layout[tlId];
		this.showFrame();
	}

	showFrame() {
		const clip = this.clip;
		const frame = Math.min(this.store.state.frame, (clip.totalFrames || 1) - 1);
		if (clip.gotoAndStop && clip.currentFrame !== frame + 1) clip.gotoAndStop(frame + 1);
		this.instances = this.layout(frame).map(item => Object.assign({ obj: clip._instances ? clip._instances.get(item.depth) : null }, item)).filter(i => i.obj);
		this.pruneSelection();
		this.render();
		this.ui.rendered();
	}

	render() {
		if (this.stage.canvas) this.stage.render();
		this.drawOverlay();
	}

	pruneSelection() {
		const ids = new Set(this.instances.map(i => i.elementId));
		const sel = this.store.state.selection.filter(id => ids.has(id));
		if (sel.length !== this.store.state.selection.length) this.store.select(sel);
	}

	/* --- picking --- */

	selectable(item) {
		const layer = this.store.layer(item.layerId);
		return layer && !layer.get('locked') && layer.get('visible');
	}
	hit(sx, sy) {
		for (let i = this.instances.length - 1; i >= 0; --i) {
			const it = this.instances[i];
			if (!this.selectable(it)) continue;
			try { if (it.obj.hitTestPoint(sx, sy, true)) return it; } catch (e) { /* ignore */ }
		}
		return null;
	}
	/** Axis-aligned bounds of an instance in timeline coordinates. */
	boundsOf(it) {
		const b = it.obj.getBounds(this.clip);
		return { x: b.x, y: b.y, w: b.width, h: b.height };
	}
	selectedItems() {
		const sel = new Set(this.store.state.selection);
		return this.instances.filter(i => sel.has(i.elementId));
	}
	selectionBounds() {
		const items = this.selectedItems();
		if (!items.length) return null;
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
		for (const it of items) {
			const b = this.boundsOf(it);
			x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
		}
		return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
	}
	handles(b) {
		const [x0, y0] = this.fromLocal(b.x, b.y), [x1, y1] = this.fromLocal(b.x + b.w, b.y + b.h);
		const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
		return [
			{ k: 'nw', x: x0, y: y0, ax: 'se' }, { k: 'n', x: mx, y: y0, ax: 's' }, { k: 'ne', x: x1, y: y0, ax: 'sw' },
			{ k: 'e', x: x1, y: my, ax: 'w' }, { k: 'se', x: x1, y: y1, ax: 'nw' }, { k: 's', x: mx, y: y1, ax: 'n' },
			{ k: 'sw', x: x0, y: y1, ax: 'ne' }, { k: 'w', x: x0, y: my, ax: 'e' },
			{ k: 'rot', x: mx, y: y0 - 22 }
		];
	}

	/* --- pointer handling --- */

	pos(e) { const r = this.overlay.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

	down(e) {
		if (!this.store.isReady() || e.button === 2) return;
		this.overlay.setPointerCapture(e.pointerId);
		const [sx, sy] = this.pos(e);
		const tool = this.spaceDown || e.button === 1 ? 'hand' : this.store.state.tool;
		const [lx, ly] = this.toLocal(sx, sy);
		if (tool === 'hand') { this.drag = { kind: 'pan', sx, sy, ox: this.view.ox, oy: this.view.oy }; return; }
		if (this.store.state.playing) this.ui.stopPlaying();
		if (tool === 'select') {
			const b = this.selectionBounds();
			if (b) {
				const h = this.handles(b).find(h => Math.abs(h.x - sx) <= HANDLE + 2 && Math.abs(h.y - sy) <= HANDLE + 2);
				if (h) { this.startTransform(h, b, lx, ly); return; }
			}
			const it = this.hit(sx, sy);
			if (it) {
				let sel = this.store.state.selection.slice();
				if (e.shiftKey) sel = sel.includes(it.elementId) ? sel.filter(id => id !== it.elementId) : sel.concat(it.elementId);
				else if (!sel.includes(it.elementId)) sel = [it.elementId];
				this.store.select(sel);
				if (sel.includes(it.elementId)) this.drag = { kind: 'move', lx, ly, dx: 0, dy: 0, items: this.selectedItems().map(i => ({ it: i, m: i.obj.transform.matrix })) };
				if (!e.shiftKey) this.store.set({ layerId: it.layerId });
			} else {
				if (!e.shiftKey) this.store.select([]);
				this.drag = { kind: 'marquee', x0: lx, y0: ly, x1: lx, y1: ly, base: e.shiftKey ? this.store.state.selection.slice() : [] };
			}
			return;
		}
		if (!this.canDraw()) { this.drag = null; return; }
		if (tool === 'pencil') { this.drag = { kind: 'pencil', points: [[lx, ly]] }; return; }
		this.drag = { kind: tool, x0: lx, y0: ly, x1: lx, y1: ly };
	}

	move(e) {
		const [sx, sy] = this.pos(e);
		const [lx, ly] = this.toLocal(sx, sy);
		this.ui.cursorMoved({ x: lx, y: ly, timeline: this.store.state.timeline });
		const d = this.drag;
		if (!d) { this.updateCursor(sx, sy); return; }
		if (d.kind === 'pan') { this.view.ox = d.ox + sx - d.sx; this.view.oy = d.oy + sy - d.sy; this.applyView(); return; }
		if (d.kind === 'move') {
			d.dx = lx - d.lx; d.dy = ly - d.ly;
			if (e.shiftKey) { if (Math.abs(d.dx) > Math.abs(d.dy)) d.dy = 0; else d.dx = 0; }
			for (const { it, m } of d.items) { const n = m.clone(); n.tx += d.dx; n.ty += d.dy; it.obj.transform.matrix = n; }
			this.render();
			return;
		}
		if (d.kind === 'scale' || d.kind === 'rotate') { this.updateTransform(d, lx, ly, e.shiftKey); return; }
		if (d.kind === 'pencil') { d.points.push([lx, ly]); this.drawOverlay(); return; }
		d.x1 = lx; d.y1 = ly;
		if (e.shiftKey && (d.kind === 'rect' || d.kind === 'oval')) {
			const s = Math.max(Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
			d.x1 = d.x0 + Math.sign(d.x1 - d.x0 || 1) * s; d.y1 = d.y0 + Math.sign(d.y1 - d.y0 || 1) * s;
		}
		if (e.shiftKey && d.kind === 'line') {
			const a = Math.round(Math.atan2(d.y1 - d.y0, d.x1 - d.x0) / (Math.PI / 4)) * Math.PI / 4, len = Math.hypot(d.x1 - d.x0, d.y1 - d.y0);
			d.x1 = d.x0 + Math.cos(a) * len; d.y1 = d.y0 + Math.sin(a) * len;
		}
		if (d.kind === 'marquee') this.marqueeSelect(d);
		this.drawOverlay();
	}

	up(e) {
		const d = this.drag;
		this.drag = null;
		if (!d) return;
		if (d.kind === 'move') {
			if (Math.abs(d.dx) + Math.abs(d.dy) > 0) this.commitMatrices(d.items.map(({ it }) => it), (m) => [m[0], m[1], m[2], m[3], m[4] + d.dx, m[5] + d.dy]);
		} else if (d.kind === 'scale' || d.kind === 'rotate') {
			if (d.final) this.commitMatrices(d.items.map(({ it }) => it), (m) => G.multiply(m, d.final));
		} else if (d.kind === 'rect' || d.kind === 'oval') {
			const x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1), w = Math.abs(d.x1 - d.x0), h = Math.abs(d.y1 - d.y0);
			if (w >= 1 && h >= 1) this.addShape(d.kind === 'rect' ? G.rectPath(w, h) : G.ovalPath(w, h), x, y, true);
		} else if (d.kind === 'line') {
			const x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1);
			if (Math.hypot(d.x1 - d.x0, d.y1 - d.y0) >= 1) this.addShape(`M${d.x0 - x} ${d.y0 - y}L${d.x1 - x} ${d.y1 - y}`, x, y, false);
		} else if (d.kind === 'pencil') {
			if (d.points.length > 1) {
				const x = Math.min(...d.points.map(p => p[0])), y = Math.min(...d.points.map(p => p[1]));
				this.addShape(G.smoothPath(d.points.map(([px, py]) => [px - x, py - y]), 1 / this.view.zoom + 0.5), x, y, false);
			}
		}
		this.drawOverlay();
	}

	dblclick(e) {
		const [sx, sy] = this.pos(e);
		const it = this.hit(sx, sy);
		if (it) {
			const el = this.elementOf(it);
			const ch = el && this.store.chars.get(el.char);
			if (ch && ch.type === 'symbol') { this.ui.enterTimeline(el.char); return; }
		} else if (this.store.state.timeline !== 'main') this.ui.exitTimeline();
	}

	wheel(e) {
		e.preventDefault();
		const [sx, sy] = this.pos(e);
		if (e.ctrlKey || e.metaKey) this.setZoom(this.view.zoom * Math.exp(-e.deltaY * 0.0025), sx, sy);
		else { this.view.ox -= e.deltaX; this.view.oy -= e.deltaY; this.applyView(); }
	}

	updateCursor(sx, sy) {
		const tool = this.spaceDown ? 'hand' : this.store.state.tool;
		let c = { hand: 'grab', select: 'default' }[tool] || 'crosshair';
		if (tool === 'select') {
			const b = this.selectionBounds();
			const h = b && this.handles(b).find(h => Math.abs(h.x - sx) <= HANDLE + 2 && Math.abs(h.y - sy) <= HANDLE + 2);
			if (h) c = h.k === 'rot' ? 'alias' : { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' }[h.k];
			else if (this.hit(sx, sy)) c = 'move';
		}
		this.overlay.style.cursor = c;
	}

	/* --- transforms --- */

	startTransform(h, b, lx, ly) {
		const items = this.selectedItems().map(i => ({ it: i, m: i.obj.transform.matrix }));
		const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
		if (h.k === 'rot') { this.drag = { kind: 'rotate', items, cx, cy, a0: Math.atan2(ly - cy, lx - cx) }; return; }
		const pt = (k) => [k.includes('w') ? b.x : k.includes('e') ? b.x + b.w : cx, k.includes('n') ? b.y : k.includes('s') ? b.y + b.h : cy];
		const [ax, ay] = pt(h.ax), [hx, hy] = pt(h.k);
		this.drag = { kind: 'scale', items, ax, ay, hx, hy, k: h.k };
	}
	updateTransform(d, lx, ly, shift) {
		let t;
		if (d.kind === 'rotate') {
			let a = Math.atan2(ly - d.cy, lx - d.cx) - d.a0;
			if (shift) a = Math.round(a / (Math.PI / 12)) * Math.PI / 12;
			t = G.multiply(G.multiply(G.translate(-d.cx, -d.cy), G.rotate(a)), G.translate(d.cx, d.cy));
		} else {
			let sx = d.k === 'n' || d.k === 's' ? 1 : (lx - d.ax) / ((d.hx - d.ax) || 1);
			let sy = d.k === 'e' || d.k === 'w' ? 1 : (ly - d.ay) / ((d.hy - d.ay) || 1);
			if (shift && d.k.length === 2) sx = sy = Math.max(Math.abs(sx), Math.abs(sy)) * Math.sign(sx || 1);
			if (Math.abs(sx) < 0.01) sx = 0.01 * Math.sign(sx || 1);
			if (Math.abs(sy) < 0.01) sy = 0.01 * Math.sign(sy || 1);
			t = G.multiply(G.multiply(G.translate(-d.ax, -d.ay), G.scale(sx, sy)), G.translate(d.ax, d.ay));
		}
		d.final = t;
		const FM = this.F.Matrix;
		for (const { it, m } of d.items) {
			const r = G.multiply([m.a, m.b, m.c, m.d, m.tx, m.ty], t);
			it.obj.transform.matrix = new FM(r[0], r[1], r[2], r[3], r[4], r[5]);
		}
		this.render();
	}

	elementOf(it) {
		const layer = this.store.layer(it.layerId);
		if (!layer) return null;
		const a = M.activeKeyframe(layer, this.store.state.frame);
		return a ? a.kf.get('elements').get(it.elementId) : null;
	}

	commitMatrices(items, fn) {
		this.store.transact(() => {
			for (const it of items) {
				const layer = this.store.layer(it.layerId);
				const a = layer && M.activeKeyframe(layer, this.store.state.frame);
				const el = a && a.kf.get('elements').get(it.elementId);
				if (!el) continue;
				const m = fn(el.matrix || M.IDENTITY);
				a.kf.get('elements').set(el.id, Object.assign({}, el, { matrix: m.map(v => Math.round(v * 10000) / 10000) }));
			}
		});
	}

	marqueeSelect(d) {
		const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1), y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1);
		const ids = new Set(d.base);
		for (const it of this.instances) {
			if (!this.selectable(it)) continue;
			const b = this.boundsOf(it);
			if (b.x < x1 && b.x + b.w > x0 && b.y < y1 && b.y + b.h > y0) ids.add(it.elementId);
		}
		const sel = Array.from(ids);
		if (sel.join() !== this.store.state.selection.join()) this.store.select(sel);
	}

	/* --- drawing new shapes --- */

	canDraw() {
		const layer = this.store.layer();
		if (!layer) { this.ui.toast('Add a layer first'); return false; }
		if (layer.get('locked')) { this.ui.toast('This layer is locked'); return false; }
		if (!layer.get('visible')) { this.ui.toast('This layer is hidden'); return false; }
		return true;
	}

	shapeStyle(closed) {
		const s = this.store.state;
		const paths = [];
		if (closed && s.fillOn) paths.push({ fill: G.hexToFill(s.fill) });
		if (s.strokeOn || !closed) paths.push({ line: { width: s.strokeWidth, fill: G.hexToFill(s.stroke), caps: 'round', joints: 'round', miterLimit: 3, scaleMode: 'normal', noClose: !closed } });
		return paths;
	}

	addShape(d, x, y, closed) {
		const paths = this.shapeStyle(closed).map(p => Object.assign({ d }, p));
		if (!paths.length) return;
		const store = this.store;
		const id = store.transact((Y) => {
			const layer = store.layer();
			const kf = M.editableKeyframe(Y, layer, store.state.frame);
			const charId = M.uid('s');
			store.chars.set(charId, G.makeShape(paths));
			const e = { id: M.uid('e'), char: charId, z: M.nextZ(kf), matrix: [1, 0, 0, 1, Math.round(x * 100) / 100, Math.round(y * 100) / 100] };
			M.setElement(kf, e);
			return e.id;
		});
		store.select([id]);
	}

	/* --- overlay --- */

	drawOverlay() {
		const ctx = this.octx;
		if (!ctx) return;
		const dpr = devicePixelRatio;
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
		if (!this.store.isReady()) return;
		// symbol registration point
		if (this.store.state.timeline !== 'main') {
			const [x, y] = this.fromLocal(0, 0);
			ctx.strokeStyle = '#000'; ctx.lineWidth = 1;
			ctx.beginPath(); ctx.moveTo(x - 6, y + 0.5); ctx.lineTo(x + 6, y + 0.5); ctx.moveTo(x + 0.5, y - 6); ctx.lineTo(x + 0.5, y + 6); ctx.stroke();
		}
		// selection
		const items = this.selectedItems();
		ctx.strokeStyle = '#2f80ff'; ctx.lineWidth = 1;
		for (const it of items) {
			const b = this.boundsOf(it);
			const [x0, y0] = this.fromLocal(b.x, b.y), [x1, y1] = this.fromLocal(b.x + b.w, b.y + b.h);
			ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(x1 - x0), Math.round(y1 - y0));
		}
		const b = this.selectionBounds();
		if (b && this.store.state.tool === 'select' && !(this.drag && this.drag.kind === 'move')) {
			const hs = this.handles(b);
			const top = hs.find(h => h.k === 'n'), rot = hs.find(h => h.k === 'rot');
			ctx.beginPath(); ctx.moveTo(top.x, top.y); ctx.lineTo(rot.x, rot.y); ctx.stroke();
			for (const h of hs) {
				ctx.fillStyle = '#fff';
				ctx.beginPath();
				if (h.k === 'rot') ctx.arc(h.x, h.y, HANDLE, 0, Math.PI * 2); else ctx.rect(h.x - HANDLE + 0.5, h.y - HANDLE + 0.5, HANDLE * 2, HANDLE * 2);
				ctx.fill(); ctx.stroke();
			}
		}
		// tool previews
		const d = this.drag;
		if (d) {
			ctx.strokeStyle = '#2f80ff'; ctx.setLineDash([]);
			if (d.kind === 'marquee') {
				const [x0, y0] = this.fromLocal(d.x0, d.y0), [x1, y1] = this.fromLocal(d.x1, d.y1);
				ctx.setLineDash([4, 3]); ctx.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0, y1 - y0); ctx.setLineDash([]);
			} else if (d.kind === 'rect' || d.kind === 'oval' || d.kind === 'line') {
				const [x0, y0] = this.fromLocal(d.x0, d.y0), [x1, y1] = this.fromLocal(d.x1, d.y1);
				const s = this.store.state;
				ctx.lineWidth = Math.max(1, s.strokeWidth * this.view.zoom);
				ctx.strokeStyle = s.strokeOn || d.kind === 'line' ? s.stroke : '#2f80ff';
				ctx.fillStyle = s.fill + '99';
				ctx.beginPath();
				if (d.kind === 'rect') ctx.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
				else if (d.kind === 'oval') ctx.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, Math.PI * 2);
				else { ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); }
				if (d.kind !== 'line' && s.fillOn) ctx.fill();
				ctx.stroke();
			} else if (d.kind === 'pencil') {
				ctx.lineWidth = Math.max(1, this.store.state.strokeWidth * this.view.zoom);
				ctx.strokeStyle = this.store.state.stroke; ctx.lineCap = ctx.lineJoin = 'round';
				ctx.beginPath();
				d.points.forEach(([x, y], i) => { const [px, py] = this.fromLocal(x, y); if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); });
				ctx.stroke();
			}
		}
		// collaborators' pointers
		for (const r of this.remote.values()) {
			if (r.timeline !== this.store.state.timeline || r.x === undefined) continue;
			const [x, y] = this.fromLocal(r.x, r.y);
			ctx.fillStyle = r.color;
			ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 11, y + 4); ctx.lineTo(x + 4, y + 11); ctx.closePath(); ctx.fill();
			ctx.font = '11px system-ui, sans-serif';
			const w = ctx.measureText(r.name).width + 8;
			ctx.fillRect(x + 10, y + 12, w, 16);
			ctx.fillStyle = '#fff'; ctx.fillText(r.name, x + 14, y + 24);
		}
	}
}
