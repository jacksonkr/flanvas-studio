/** Library, Properties and Actions (script) panels. */
import * as M from '../model.js';
import * as G from '../geom.js';
import { escapeHtml } from './timeline-view.js';

const KIND_ICON = { symbol: '◆', bitmap: '▣', sound: '♪', font: 'A', text: 'T', edittext: 'I', button: '◉', morph: '⬠', shape: '◇' };

export class LibraryPanel {
	constructor(store, el, ui) {
		this.store = store; this.ui = ui; this.el = el;
		this.list = el.querySelector('.lib-list');
		store.on('docchange', () => this.schedule());
		store.on('docready', () => this.schedule());
		store.on('state', (p) => { if ('timeline' in p) this.schedule(); });
	}
	schedule() {
		if (this.pending) return;
		this.pending = true;
		requestAnimationFrame(() => { this.pending = false; this.render(); });
	}
	items() {
		const out = [];
		for (const [id, ch] of this.store.chars.entries()) {
			if (ch.inline || ch.type === 'shape' && !ch.name) continue;
			out.push({ id, ch });
		}
		const rank = (c) => c.type === 'symbol' ? 0 : c.type === 'bitmap' ? 1 : 2;
		return out.sort((a, b) => rank(a.ch) - rank(b.ch) || String(a.ch.name || a.id).localeCompare(String(b.ch.name || b.id), undefined, { numeric: true }));
	}
	render() {
		if (!this.store.isReady()) return;
		const items = this.items();
		this.el.querySelector('.lib-count').textContent = items.length + (items.length === 1 ? ' item' : ' items');
		if (!items.length) { this.list.innerHTML = `<div class="empty">Select shapes and press F8 to make a symbol, or drop an image on the stage.</div>`; return; }
		this.list.innerHTML = items.map(({ id, ch }) => {
			const kind = ch.type === 'symbol' ? ch.kind : ch.type;
			return `<div class="lib-item${this.store.state.timeline === id ? ' active' : ''}" draggable="true" data-id="${escapeHtml(id)}" title="Drag onto the stage${ch.type === 'symbol' ? '; double-click to edit' : ''}">
				<span class="lib-icon">${KIND_ICON[ch.type] || '•'}</span><span class="lib-name">${escapeHtml(ch.name || id)}</span><span class="lib-kind">${escapeHtml(kind)}${ch.linkage ? ' · ' + escapeHtml(ch.linkage) : ''}</span></div>`;
		}).join('');
		for (const row of this.list.querySelectorAll('.lib-item')) {
			const id = row.dataset.id;
			row.ondragstart = (e) => { e.dataTransfer.setData('text/flanvas-char', id); e.dataTransfer.effectAllowed = 'copy'; };
			row.ondblclick = () => { if (this.store.chars.get(id).type === 'symbol') this.ui.enterTimeline(id); };
			row.oncontextmenu = (e) => {
				e.preventDefault();
				const ch = this.store.chars.get(id);
				this.ui.menu(e.clientX, e.clientY, [
					['Rename…', () => { const n = prompt('Name', ch.name || id); if (n) this.update(id, { name: n }); }],
					...(ch.type === 'symbol' ? [['Edit symbol', () => this.ui.enterTimeline(id)],
						['Linkage name (for code)…', () => { const n = prompt('Linkage name (used with attachMovie / symbol lookup)', ch.linkage || ''); if (n !== null) this.update(id, { linkage: n || undefined }); }],
						['Duplicate', () => this.ui.actions.duplicateSymbol(id)]] : []),
					['Add to stage', () => this.ui.actions.placeChar(id)],
					['Delete', () => this.ui.actions.deleteChar(id)]
				]);
			};
		}
	}
	update(id, patch) {
		this.store.transact(() => this.store.chars.set(id, Object.assign({}, this.store.chars.get(id), patch)));
	}
}

/* ------------------------------------------------------------------------------------------ */

export class PropertiesPanel {
	constructor(store, el, ui) {
		this.store = store; this.ui = ui; this.el = el;
		store.on('docchange', () => this.schedule());
		store.on('docready', () => this.schedule());
		store.on('state', () => this.schedule());
		ui.on('rendered', () => this.schedule());
	}
	schedule() {
		if (this.pending) return;
		this.pending = true;
		requestAnimationFrame(() => { this.pending = false; this.render(); });
	}
	render() {
		const store = this.store;
		if (!store.isReady()) return;
		if (this.el.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && document.activeElement.type !== 'color') return; // don't clobber typing
		const items = this.ui.stage.selectedItems();
		const parts = [];
		if (items.length) parts.push(this.elementSection(items));
		parts.push(this.frameSection());
		if (!items.length) parts.push(this.docSection());
		this.el.innerHTML = parts.join('');
		this.bind();
	}

	field(label, key, value, attrs = '') {
		return `<label class="prop"><span>${label}</span><input data-key="${key}" value="${escapeHtml(value)}" ${attrs}></label>`;
	}

	elementSection(items) {
		const it = items[0];
		const el = this.ui.stage.elementOf(it);
		if (!el) return '';
		const ch = this.store.chars.get(el.char) || {};
		const b = this.ui.stage.selectionBounds();
		const d = G.decompose(el.matrix || M.IDENTITY);
		const kind = ch.type === 'symbol' ? 'Symbol: ' + (ch.name || el.char) : ch.inline ? 'Shape' : (ch.name || ch.type);
		const alpha = el.cxform ? Math.round(el.cxform[3] * 100) : 100;
		const one = items.length === 1;
		const rows = [`<h3>${items.length > 1 ? items.length + ' objects' : escapeHtml(kind)}</h3>`];
		rows.push(`<div class="prop-grid">`,
			this.field('X', 'x', round(b.x), 'type="number" step="1"'), this.field('Y', 'y', round(b.y), 'type="number" step="1"'),
			this.field('W', 'w', round(b.w), 'type="number" step="1" min="0.1"'), this.field('H', 'h', round(b.h), 'type="number" step="1" min="0.1"'));
		if (one) rows.push(this.field('Rotation°', 'rotation', round(d.rx * 180 / Math.PI), 'type="number" step="1"'), this.field('Alpha %', 'alpha', alpha, 'type="number" min="0" max="100" step="5"'));
		rows.push(`</div>`);
		if (one && ch.type === 'symbol') rows.push(this.field('Instance name', 'name', el.name || '', 'placeholder="for scripts" spellcheck="false"'));
		if (one && ch.inline) {
			const fill = ch.paths.find(p => p.fill), line = ch.paths.find(p => p.line);
			rows.push(`<div class="prop-grid">`);
			if (fill && G.fillToHex(fill.fill)) rows.push(`<label class="prop"><span>Fill</span><input type="color" data-key="fill" value="${G.fillToHex(fill.fill)}"></label>`);
			if (line && G.fillToHex(line.line.fill)) rows.push(`<label class="prop"><span>Stroke</span><input type="color" data-key="stroke" value="${G.fillToHex(line.line.fill)}"></label>`,
				this.field('Stroke width', 'strokeWidth', line.line.width, 'type="number" min="0.1" step="0.5"'));
			rows.push(`</div>`);
		}
		rows.push(`<div class="prop-buttons"><button data-act="symbol">Convert to symbol (F8)</button>
			<button data-act="front">Bring to front</button><button data-act="back">Send to back</button></div>`);
		return `<section>${rows.join('')}</section>`;
	}

	frameSection() {
		const store = this.store;
		const layer = store.layer();
		if (!layer) return '';
		const active = M.activeKeyframe(layer, store.state.frame);
		if (!active || store.state.frame >= layer.get('frames')) return `<section><h3>Frame ${store.state.frame + 1}</h3><div class="empty">Empty frame. Press F6 (keyframe) or F5 (frame).</div></section>`;
		const kf = active.kf;
		const tween = kf.get('tween') || 'none';
		return `<section><h3>Keyframe ${kf.get('frame') + 1} · ${escapeHtml(layer.get('name'))}</h3>
			${this.field('Label', 'label', kf.get('label') || '', 'placeholder="for gotoAndPlay(\'label\')" spellcheck="false"')}
			<label class="prop"><span>Tween</span><select data-key="tween">
				${['none', 'motion', 'shape'].map(t => `<option value="${t}"${t === tween ? ' selected' : ''}>${t === 'none' ? 'None' : t === 'motion' ? 'Motion (classic)' : 'Shape'}</option>`).join('')}
			</select></label>
			${tween !== 'none' ? this.field('Ease (-100 in … 100 out)', 'ease', kf.get('ease') || 0, 'type="range" min="-100" max="100" step="5"') : ''}
		</section>`;
	}

	docSection() {
		const m = this.store.meta;
		const bg = m.get('background') || [255, 255, 255];
		const hex = '#' + bg.map(v => v.toString(16).padStart(2, '0')).join('');
		const page = m.get('page');
		return `<section><h3>Document</h3>
			${this.field('Title', 'title', m.get('title') || '', 'spellcheck="false"')}
			<div class="prop-grid">
				${this.field('Width', 'width', m.get('width'), 'type="number" min="1" max="4000"')}
				${this.field('Height', 'height', m.get('height'), 'type="number" min="1" max="4000"')}
				${this.field('FPS', 'fps', m.get('fps'), 'type="number" min="1" max="120"')}
				<label class="prop"><span>Background</span><input type="color" data-key="background" value="${hex}"></label>
			</div>
			${page ? `<p class="note">This document is a JavaScript page${page.libs.length ? ' using ' + page.libs.map(l => escapeHtml(l.split('/').pop())).join(', ') : ''}. Its code is in frame 1's script; press <b>Preview</b> to run it.</p>` : ''}
			${(m.get('importWarnings') || []).length ? `<details class="note"><summary>${m.get('importWarnings').length} import notes</summary><ul>${m.get('importWarnings').slice(0, 50).map(w => `<li>${escapeHtml(w)}</li>`).join('')}</ul></details>` : ''}
		</section>`;
	}

	bind() {
		for (const input of this.el.querySelectorAll('[data-key]')) {
			const commit = () => this.apply(input.dataset.key, input.type === 'number' || input.type === 'range' ? parseFloat(input.value) : input.value);
			if (input.tagName === 'SELECT' || input.type === 'color' || input.type === 'range') input.onchange = commit;
			else {
				input.onchange = commit;
				input.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') { commit(); input.blur(); } if (e.key === 'Escape') { input.blur(); this.render(); } };
			}
			if (input.type === 'color' || input.type === 'range') input.oninput = commit;
		}
		for (const b of this.el.querySelectorAll('[data-act]')) b.onclick = () => {
			const a = this.ui.actions;
			if (b.dataset.act === 'symbol') a.convertToSymbol();
			if (b.dataset.act === 'front') a.arrange(true);
			if (b.dataset.act === 'back') a.arrange(false);
		};
	}

	apply(key, v) {
		const store = this.store, stage = this.ui.stage;
		if (typeof v === 'number' && !isFinite(v)) return;
		const meta = store.meta;
		if (['title', 'width', 'height', 'fps', 'background'].includes(key)) {
			store.transact(() => {
				if (key === 'background') meta.set('background', [1, 3, 5].map(i => parseInt(v.slice(i, i + 2), 16)));
				else if (key === 'title') meta.set('title', v);
				else meta.set(key, Math.max(1, Math.round(v)));
			});
			if (key === 'width' || key === 'height') stage.fit();
			if (key === 'title') this.ui.titleChanged();
			return;
		}
		if (['label', 'tween', 'ease'].includes(key)) {
			if (key === 'tween') { this.ui.actions.tween(v); return; }
			store.transact(() => {
				const layer = store.layer();
				const a = M.activeKeyframe(layer, store.state.frame);
				if (a) a.kf.set(key, v);
			});
			return;
		}
		const items = stage.selectedItems();
		if (!items.length) return;
		const b = stage.selectionBounds();
		if (key === 'x' || key === 'y') {
			const dx = key === 'x' ? v - b.x : 0, dy = key === 'y' ? v - b.y : 0;
			stage.commitMatrices(items, m => [m[0], m[1], m[2], m[3], m[4] + dx, m[5] + dy]);
		} else if (key === 'w' || key === 'h') {
			if (v <= 0) return;
			const sx = key === 'w' ? v / (b.w || 1) : 1, sy = key === 'h' ? v / (b.h || 1) : 1;
			const t = G.multiply(G.multiply(G.translate(-b.x, -b.y), G.scale(sx, sy)), G.translate(b.x, b.y));
			stage.commitMatrices(items, m => G.multiply(m, t));
		} else if (key === 'rotation') {
			stage.commitMatrices(items, m => {
				const d = G.decompose(m);
				const r = v * Math.PI / 180;
				const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
				const t = G.multiply(G.multiply(G.translate(-cx, -cy), G.rotate(r - d.rx)), G.translate(cx, cy));
				return G.multiply(m, t);
			});
		} else {
			store.transact(() => {
				for (const it of items) {
					const layer = store.layer(it.layerId);
					const a = M.activeKeyframe(layer, store.state.frame);
					const el = a.kf.get('elements').get(it.elementId);
					if (!el) continue;
					if (key === 'alpha') {
						const cx = (el.cxform || [1, 1, 1, 1, 0, 0, 0, 0]).slice();
						cx[3] = Math.max(0, Math.min(100, v)) / 100;
						a.kf.get('elements').set(el.id, Object.assign({}, el, { cxform: cx }));
					} else if (key === 'name') {
						a.kf.get('elements').set(el.id, Object.assign({}, el, { name: v.trim() || undefined }));
					} else if (key === 'fill' || key === 'stroke' || key === 'strokeWidth') {
						restyle(store, el.char, key, v);
					}
				}
			});
		}
	}
}

/** Changes the fill/stroke of a drawn shape. */
export function restyle(store, charId, key, v) {
	const ch = store.chars.get(charId);
	if (!ch || !ch.inline) return;
	const paths = ch.paths.map(p => {
		if (key === 'fill' && p.fill && p.fill.type === 'solid') return Object.assign({}, p, { fill: Object.assign(G.hexToFill(v), { a: p.fill.a }) });
		if (key === 'stroke' && p.line) return Object.assign({}, p, { line: Object.assign({}, p.line, { fill: Object.assign(G.hexToFill(v), { a: p.line.fill && p.line.fill.a !== undefined ? p.line.fill.a : 1 }) }) });
		if (key === 'strokeWidth' && p.line) return Object.assign({}, p, { line: Object.assign({}, p.line, { width: v }) });
		return p;
	});
	store.chars.set(charId, G.makeShape(paths));
}

const round = (v) => Math.round(v * 10) / 10;

/* ------------------------------------------------------------------------------------------ */

/** The Actions panel: the JavaScript on the selected keyframe, bound to a shared Y.Text. */
export class ScriptPanel {
	constructor(store, el, ui) {
		this.store = store; this.ui = ui; this.el = el;
		this.area = el.querySelector('textarea');
		this.info = el.querySelector('.script-info');
		this.text = null;
		this.area.addEventListener('input', () => this.local());
		this.area.addEventListener('keydown', (e) => {
			e.stopPropagation();
			if (e.key === 'Tab') {
				e.preventDefault();
				const s = this.area.selectionStart, end = this.area.selectionEnd;
				this.area.setRangeText('\t', s, end, 'end');
				this.local();
			}
			if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); this.ui.preview(); }
		});
		store.on('state', (p) => { if ('frame' in p || 'layerId' in p || 'timeline' in p) this.bindKeyframe(); });
		store.on('docchange', () => this.bindKeyframe());
		store.on('docready', () => this.bindKeyframe());
	}

	bindKeyframe() {
		const store = this.store;
		if (!store.isReady()) return;
		const layer = store.layer();
		const at = layer && M.activeKeyframe(layer, store.state.frame);
		const kf = at ? at.kf : null;
		const text = kf ? kf.get('script') : null;
		if (text === this.text) return;
		if (this.text && this.observer) this.text.unobserve(this.observer);
		this.text = text;
		this.kf = kf;
		if (!text) {
			this.area.value = ''; this.area.disabled = true;
			this.info.textContent = 'Select a frame on a layer to add a script.';
			return;
		}
		this.area.disabled = !!layer.get('locked');
		this.area.value = text.toString();
		const where = `Frame ${kf.get('frame') + 1}, ${layer.get('name')}`;
		const avm = (kf.get('actions') || []).filter(a => a[0] === 'avm1').length;
		const page = store.meta.get('page');
		this.info.innerHTML = escapeHtml(where) + (avm ? ` · <span class="warn">plus ${avm} compiled ActionScript block${avm > 1 ? 's' : ''} from the SWF (they run, but can't be edited)</span>` : '')
			+ (page ? ' · runs once when the page loads' : ' · runs each time the playhead enters this frame. <code>this</code> is the timeline; also <code>flanvas</code>, <code>stage</code>, <code>root</code>');
		this.observer = (ev) => {
			if (ev.transaction.local && ev.transaction.origin === M.LOCAL && this.typing) return;
			this.remote(ev.delta);
		};
		text.observe(this.observer);
	}

	/** Applies the textarea's change to the Y.Text as a minimal splice. */
	local() {
		if (!this.text) return;
		const old = this.text.toString(), now = this.area.value;
		let start = 0;
		while (start < old.length && start < now.length && old[start] === now[start]) start++;
		let eo = old.length, en = now.length;
		while (eo > start && en > start && old[eo - 1] === now[en - 1]) { eo--; en--; }
		this.typing = true;
		this.store.transact(() => {
			if (eo > start) this.text.delete(start, eo - start);
			if (en > start) this.text.insert(start, now.slice(start, en));
		});
		this.typing = false;
	}

	/** Applies someone else's change while keeping this user's cursor where it was. */
	remote(delta) {
		let s = this.area.selectionStart, e = this.area.selectionEnd, pos = 0;
		for (const op of delta) {
			if (op.retain) pos += op.retain;
			else if (op.insert) { const n = op.insert.length; if (pos <= s) s += n; if (pos <= e) e += n; pos += n; }
			else if (op.delete) { const n = op.delete; if (pos < s) s -= Math.min(n, s - pos); if (pos < e) e -= Math.min(n, e - pos); }
		}
		this.area.value = this.text.toString();
		if (document.activeElement === this.area) this.area.setSelectionRange(s, e);
	}

	focus() { this.ui.showPanel('script'); this.area.focus(); }
}
