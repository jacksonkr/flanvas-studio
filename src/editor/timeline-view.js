/** The timeline: layer list on the left, frames drawn on a canvas on the right. */
import * as M from '../model.js';

const CELL = 10, ROW = 22, HEAD = 20;

export class TimelineView {
	constructor(store, el, ui) {
		this.store = store;
		this.ui = ui;
		this.el = el;
		this.layersEl = el.querySelector('.tl-layers');
		this.framesEl = el.querySelector('.tl-frames');
		this.canvas = this.framesEl.querySelector('canvas');
		this.ctx = this.canvas.getContext('2d');
		this.scrollX = 0;
		this.drag = null;

		el.querySelector('[data-act=add-layer]').onclick = () => this.addLayer();
		el.querySelector('[data-act=del-layer]').onclick = () => this.deleteLayer();
		el.querySelector('[data-act=play]').onclick = () => this.ui.togglePlay();
		el.querySelector('[data-act=first]').onclick = () => this.store.set({ frame: 0 });
		el.querySelector('[data-act=prev]').onclick = () => this.step(-1);
		el.querySelector('[data-act=next]').onclick = () => this.step(1);
		el.querySelector('[data-act=last]').onclick = () => this.store.set({ frame: M.timelineLength(this.store.timeline) - 1 });

		this.canvas.addEventListener('pointerdown', (e) => this.down(e));
		this.canvas.addEventListener('pointermove', (e) => this.move(e));
		this.canvas.addEventListener('pointerup', () => this.up());
		this.canvas.addEventListener('contextmenu', (e) => this.context(e));
		this.canvas.addEventListener('dblclick', (e) => this.dblclickFrame(e));
		this.framesEl.addEventListener('scroll', () => { this.layersEl.scrollTop = this.framesEl.scrollTop; this.draw(); });
		new ResizeObserver(() => this.draw()).observe(this.framesEl);

		store.on('docchange', () => this.schedule());
		store.on('docready', () => this.schedule());
		store.on('state', (p) => { if ('frame' in p || 'layerId' in p || 'timeline' in p) this.schedule(); });
	}

	schedule() {
		if (this.pending) return;
		this.pending = true;
		requestAnimationFrame(() => { this.pending = false; this.renderLayers(); this.draw(); });
	}

	step(d) {
		const len = M.timelineLength(this.store.timeline);
		this.store.set({ frame: (this.store.state.frame + d + len) % len });
	}

	/* --- layer list --- */

	renderLayers() {
		const store = this.store;
		if (!store.isReady()) return;
		store.ensureLayer();
		const layers = store.layers.toArray();
		const html = [`<div class="tl-head-spacer"></div>`];
		layers.forEach((l, i) => {
			const id = l.get('id');
			const type = l.get('type');
			const indent = this.isMasked(layers, i) ? ' masked' : '';
			const icon = type === 'mask' ? '◩' : type === 'guide' ? '⌖' : '▤';
			html.push(`<div class="tl-layer${id === store.state.layerId ? ' active' : ''}${indent}" data-id="${id}" draggable="true">
				<span class="tl-icon" title="${type} layer">${icon}</span>
				<span class="tl-name" title="Double-click to rename">${escapeHtml(l.get('name'))}</span>
				<button class="tl-toggle${l.get('visible') ? '' : ' off'}" data-toggle="visible" title="Show / hide">${l.get('visible') ? '👁' : '–'}</button>
				<button class="tl-toggle${l.get('locked') ? ' on' : ''}" data-toggle="locked" title="Lock / unlock">${l.get('locked') ? '🔒' : '·'}</button>
			</div>`);
		});
		this.layersEl.innerHTML = html.join('');
		for (const row of this.layersEl.querySelectorAll('.tl-layer')) {
			const id = row.dataset.id;
			row.onpointerdown = (e) => { if (!e.target.dataset.toggle) store.set({ layerId: id }); };
			row.ondblclick = (e) => { if (e.target.classList.contains('tl-name')) this.rename(id, e.target); };
			row.oncontextmenu = (e) => { e.preventDefault(); this.layerMenu(id, e); };
			for (const b of row.querySelectorAll('[data-toggle]')) b.onclick = (e) => {
				const key = b.dataset.toggle;
				const all = e.altKey;
				store.transact(() => {
					const layer = store.layer(id);
					const v = !layer.get(key);
					for (const l of all ? store.layers.toArray() : [layer]) l.set(key, v);
				});
			};
			row.ondragstart = (e) => { e.dataTransfer.setData('text/flanvas-layer', id); e.dataTransfer.effectAllowed = 'move'; };
			row.ondragover = (e) => { if (e.dataTransfer.types.includes('text/flanvas-layer')) { e.preventDefault(); row.classList.add('drop'); } };
			row.ondragleave = () => row.classList.remove('drop');
			row.ondrop = (e) => {
				e.preventDefault(); row.classList.remove('drop');
				const from = e.dataTransfer.getData('text/flanvas-layer');
				if (from && from !== id) this.moveLayer(from, id);
			};
		}
		this.layersEl.scrollTop = this.framesEl.scrollTop;
	}

	isMasked(layers, i) {
		for (let j = i - 1; j >= 0; --j) {
			const l = layers[j];
			if (l.get('type') === 'mask') return i - j <= (l.get('maskCount') || 0);
		}
		return false;
	}

	rename(id, span) {
		const input = document.createElement('input');
		input.value = span.textContent;
		input.className = 'tl-rename';
		span.replaceWith(input);
		input.focus(); input.select();
		const done = (save) => {
			if (save && input.value.trim()) this.store.transact(() => this.store.layer(id).set('name', input.value.trim()));
			this.renderLayers();
		};
		input.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); };
		input.onblur = () => done(true);
	}

	addLayer() {
		const store = this.store;
		const layers = store.layers.toArray();
		const index = Math.max(0, layers.findIndex(l => l.get('id') === store.state.layerId));
		let n = layers.length + 1;
		while (layers.some(l => l.get('name') === 'Layer ' + n)) n++;
		const l = store.transact((Y) => M.addLayer(Y, store.ydoc, store.state.timeline, 'Layer ' + n, index));
		store.set({ layerId: l.get('id') });
	}

	deleteLayer(id = this.store.state.layerId) {
		const store = this.store;
		if (store.layers.length <= 1) { this.ui.toast('A timeline needs at least one layer'); return; }
		const found = M.findLayer(store.ydoc, store.state.timeline, id);
		if (!found) return;
		store.transact(() => store.layers.delete(found.index, 1));
		store.state.layerId = null;
		store.ensureLayer();
		store.set({ selection: [], layerId: store.state.layerId });
	}

	moveLayer(fromId, toId) {
		const store = this.store;
		store.transact((Y) => {
			const from = M.findLayer(store.ydoc, store.state.timeline, fromId);
			const plain = from.layer.toJSON();
			store.layers.delete(from.index, 1);
			const to = M.findLayer(store.ydoc, store.state.timeline, toId);
			store.layers.insert(to.index + (from.index <= to.index ? 1 : 0), [M.toYLayer(Y, plain)]);
		});
	}

	layerMenu(id, e) {
		const store = this.store;
		const layer = store.layer(id);
		const type = layer.get('type');
		const set = (fn) => () => store.transact(fn);
		this.ui.menu(e.clientX, e.clientY, [
			['Rename', () => { const span = this.layersEl.querySelector(`[data-id="${id}"] .tl-name`); if (span) this.rename(id, span); }],
			['Insert layer', () => { store.set({ layerId: id }); this.addLayer(); }],
			['Delete layer', () => this.deleteLayer(id)],
			null,
			[(type === 'mask' ? '✓ ' : '') + 'Mask (masks the layer below)', set(() => {
				if (type === 'mask') { layer.set('type', 'normal'); layer.set('maskCount', 0); } else { layer.set('type', 'mask'); layer.set('maskCount', Math.max(1, layer.get('maskCount') || 0)); }
			})],
			...(type === 'mask' ? [['Mask one more layer', set(() => layer.set('maskCount', (layer.get('maskCount') || 0) + 1))],
				['Mask one fewer layer', set(() => layer.set('maskCount', Math.max(0, (layer.get('maskCount') || 0) - 1)))]] : []),
			[(type === 'guide' ? '✓ ' : '') + 'Guide (not exported)', set(() => layer.set('type', type === 'guide' ? 'normal' : 'guide'))],
			null,
			['Show only this layer', set(() => { for (const l of store.layers.toArray()) l.set('visible', l === layer); })],
			['Show all layers', set(() => { for (const l of store.layers.toArray()) l.set('visible', true); })]
		]);
	}

	/* --- frames --- */

	cellAt(e) {
		const r = this.canvas.getBoundingClientRect();
		const x = e.clientX - r.left + this.scrollX, y = e.clientY - r.top;
		const layers = this.store.layers.toArray();
		const row = Math.floor((y - HEAD + this.framesEl.scrollTop) / ROW);
		return { frame: Math.max(0, Math.floor(x / CELL)), layer: y < HEAD ? null : layers[row] || null, head: y < HEAD };
	}

	down(e) {
		if (!this.store.isReady() || e.button === 2) return;
		this.canvas.setPointerCapture(e.pointerId);
		if (this.store.state.playing) this.ui.stopPlaying();
		const c = this.cellAt(e);
		if (c.head || !c.layer) { this.drag = { kind: 'scrub' }; this.store.set({ frame: c.frame }); return; }
		const kf = M.keyframeAt(c.layer, c.frame);
		this.store.set({ frame: c.frame, layerId: c.layer.get('id'), selection: [] });
		if (kf && c.frame > 0) this.drag = { kind: 'key', layer: c.layer, from: c.frame, to: c.frame };
		else this.drag = { kind: 'scrub', row: true };
	}
	move(e) {
		const d = this.drag;
		if (!d) return;
		const c = this.cellAt(e);
		if (d.kind === 'scrub') { if (c.frame !== this.store.state.frame) this.store.set({ frame: c.frame }); }
		else if (d.kind === 'key') { d.to = Math.max(1, c.frame); this.draw(); }
	}
	up() {
		const d = this.drag;
		this.drag = null;
		if (d && d.kind === 'key' && d.to !== d.from) {
			const layer = d.layer;
			if (M.keyframeAt(layer, d.to)) { this.ui.toast('There is already a keyframe there'); this.draw(); return; }
			this.store.transact((Y) => {
				const at = M.keyframeAt(layer, d.from);
				const plain = at.kf.toJSON();
				layer.get('keyframes').delete(at.index, 1);
				plain.frame = d.to;
				const kf = M.insertKeyframe(Y, layer, d.to, true);
				for (const [k, v] of Object.entries(plain)) {
					if (k === 'frame' || k === 'id') continue;
					if (k === 'script') kf.get('script').insert(0, v);
					else if (k === 'elements') for (const [id, el] of Object.entries(v)) kf.get('elements').set(id, el);
					else kf.set(k, v);
				}
			});
			this.store.set({ frame: d.to });
		}
		this.draw();
	}

	dblclickFrame(e) {
		const c = this.cellAt(e);
		if (c.layer && M.keyframeAt(c.layer, c.frame)) this.ui.focusScript();
	}

	context(e) {
		e.preventDefault();
		const c = this.cellAt(e);
		if (!c.layer) return;
		this.store.set({ frame: c.frame, layerId: c.layer.get('id') });
		const a = this.ui.actions;
		const active = M.activeKeyframe(c.layer, c.frame);
		const tween = active ? active.kf.get('tween') : 'none';
		this.ui.menu(e.clientX, e.clientY, [
			['Create motion tween', () => a.tween('motion'), tween === 'motion'],
			['Create shape tween', () => a.tween('shape'), tween === 'shape'],
			['Remove tween', () => a.tween('none'), tween === 'none'],
			null,
			['Insert frame  (F5)', () => a.insertFrame()],
			['Remove frame  (Shift+F5)', () => a.removeFrame()],
			null,
			['Insert keyframe  (F6)', () => a.insertKeyframe(false)],
			['Insert blank keyframe  (F7)', () => a.insertKeyframe(true)],
			['Clear keyframe  (Shift+F6)', () => a.clearKeyframe()],
			null,
			['Actions…', () => this.ui.focusScript()]
		]);
	}

	draw() {
		const store = this.store;
		const w = this.framesEl.clientWidth, h = this.framesEl.clientHeight;
		const dpr = devicePixelRatio;
		if (!store.isReady() || !w) return;
		const layers = store.layers.toArray();
		const len = M.timelineLength(store.timeline);
		const visibleFrames = Math.ceil(w / CELL) + 1;
		// keep the playhead in view
		const px = store.state.frame * CELL;
		if (store.state.frame !== this.lastFrame) {
			this.lastFrame = store.state.frame;
			if (px < this.scrollX) this.scrollX = Math.max(0, px - CELL * 5);
			else if (px + CELL > this.scrollX + w) this.scrollX = px + CELL * 10 - w;
		}
		this.scrollX = Math.max(0, Math.round(this.scrollX / CELL) * CELL);

		const fullH = HEAD + layers.length * ROW;
		this.canvas.style.height = Math.max(h, fullH) + 'px';
		this.canvas.style.width = w + 'px';
		this.canvas.width = w * dpr; this.canvas.height = Math.max(h, fullH) * dpr;
		const ctx = this.ctx;
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		const css = getComputedStyle(document.documentElement);
		const col = (n) => css.getPropertyValue(n).trim();
		ctx.fillStyle = col('--panel'); ctx.fillRect(0, 0, w, Math.max(h, fullH));
		const first = Math.floor(this.scrollX / CELL);
		ctx.save();
		ctx.translate(-this.scrollX, 0);

		// header
		ctx.font = '10px system-ui, sans-serif';
		ctx.fillStyle = col('--panel-2'); ctx.fillRect(this.scrollX, 0, w, HEAD);
		for (let f = first; f < first + visibleFrames; ++f) {
			const x = f * CELL;
			ctx.fillStyle = col('--line');
			ctx.fillRect(x, HEAD - (f % 5 === 4 ? 6 : 3), 1, f % 5 === 4 ? 6 : 3);
			if (f === 0 || f % 5 === 4) { ctx.fillStyle = col('--muted'); ctx.fillText(String(f + 1), x + 1, 11); }
		}

		layers.forEach((layer, i) => {
			const y = HEAD + i * ROW;
			const frames = layer.get('frames');
			const active = layer.get('id') === store.state.layerId;
			ctx.fillStyle = active ? col('--row-active') : col('--panel');
			ctx.fillRect(this.scrollX, y, w, ROW);
			// empty cells
			for (let f = first; f < first + visibleFrames; ++f) {
				const x = f * CELL;
				if (f >= frames) { ctx.fillStyle = col('--line-soft'); ctx.fillRect(x + CELL - 1, y, 1, ROW - 1); }
				else if (f % 5 === 4) { ctx.fillStyle = col('--cell-5'); ctx.fillRect(x, y, CELL, ROW - 1); }
			}
			// spans
			const kfs = layer.get('keyframes').toArray();
			kfs.forEach((kf, k) => {
				const start = kf.get('frame');
				const end = Math.min(frames, k + 1 < kfs.length ? kfs[k + 1].get('frame') : frames);
				if (end <= first || start > first + visibleFrames) return;
				const x0 = start * CELL, x1 = end * CELL;
				const filled = kf.get('elements').size > 0;
				const tween = kf.get('tween');
				const tweened = tween && tween !== 'none' && k + 1 < kfs.length && kfs[k + 1].get('frame') < frames;
				ctx.fillStyle = tweened ? (tween === 'motion' ? col('--tween-motion') : col('--tween-shape')) : filled ? col('--span') : col('--span-empty');
				ctx.fillRect(x0, y + 1, x1 - x0, ROW - 3);
				ctx.strokeStyle = col('--span-edge'); ctx.lineWidth = 1;
				ctx.strokeRect(x0 + 0.5, y + 1.5, x1 - x0 - 1, ROW - 4);
				if (tweened && x1 - x0 > CELL * 2) {
					ctx.strokeStyle = col('--fg'); ctx.beginPath();
					ctx.moveTo(x0 + CELL, y + ROW / 2); ctx.lineTo(x1 - CELL, y + ROW / 2);
					ctx.lineTo(x1 - CELL - 4, y + ROW / 2 - 3); ctx.moveTo(x1 - CELL, y + ROW / 2); ctx.lineTo(x1 - CELL - 4, y + ROW / 2 + 3);
					ctx.stroke();
				} else if (!tweened && end - start > 1) {
					ctx.fillStyle = col('--fg'); ctx.fillRect(x1 - CELL + 2, y + 7, CELL - 5, ROW - 15); // end-of-span marker
				}
				// the keyframe dot
				ctx.beginPath();
				ctx.arc(x0 + CELL / 2, y + ROW - 7, 3, 0, Math.PI * 2);
				ctx.fillStyle = col('--fg'); ctx.strokeStyle = col('--fg');
				if (filled) ctx.fill(); else { ctx.fillStyle = col('--panel'); ctx.fill(); ctx.stroke(); }
				// script / label markers
				const hasScript = kf.get('script').length > 0 || (kf.get('actions') && kf.get('actions').length);
				if (hasScript) { ctx.fillStyle = col('--accent'); ctx.font = 'bold 10px system-ui, sans-serif'; ctx.fillText('a', x0 + 2, y + 10); }
				const label = kf.get('label');
				if (label && x1 - x0 > CELL * 2) {
					ctx.fillStyle = col('--label'); ctx.font = '10px system-ui, sans-serif';
					ctx.fillText('⚑ ' + label, x0 + CELL + 1, y + 10, x1 - x0 - CELL - 2);
				}
				if (kf.get('sounds') && kf.get('sounds').length) { ctx.fillStyle = col('--muted'); ctx.fillText('♪', x0 + CELL + 1, y + ROW - 4); }
			});
			ctx.fillStyle = col('--line-soft'); ctx.fillRect(this.scrollX, y + ROW - 1, w, 1);
		});
		// keyframe being dragged
		if (this.drag && this.drag.kind === 'key') {
			const i = layers.indexOf(this.drag.layer);
			ctx.strokeStyle = col('--accent'); ctx.lineWidth = 2;
			ctx.strokeRect(this.drag.to * CELL + 1, HEAD + i * ROW + 1, CELL - 2, ROW - 3);
		}
		// playhead
		const x = store.state.frame * CELL;
		ctx.fillStyle = 'rgba(255, 70, 70, 0.25)'; ctx.fillRect(x, HEAD, CELL, Math.max(h, fullH));
		ctx.fillStyle = '#ff4646'; ctx.fillRect(x, 0, CELL, HEAD - 2); ctx.fillRect(x + CELL / 2 - 0.5, HEAD, 1, Math.max(h, fullH));
		ctx.restore();
		this.el.querySelector('.tl-status').textContent = `Frame ${store.state.frame + 1} / ${len}  ·  ${store.meta.get('fps')} fps  ·  ${(store.state.frame / store.meta.get('fps')).toFixed(2)}s`;
		this.framesEl.onwheel = (e) => { if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) { e.preventDefault(); this.scrollX = Math.max(0, this.scrollX + (e.deltaX || e.deltaY)); this.draw(); } };
	}
}

export function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
