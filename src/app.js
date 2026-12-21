/**
 * Flanvas Studio: wires the editor together (menus, tools, keyboard, files, preview, sharing).
 */
import { FLANVAS, loadRuntime } from './runtime.js';
import { Store, recentDocs, forget } from './editor/store.js';
import * as M from './model.js';
import * as G from './geom.js';
import { compile } from './compile.js';
import { importSwf } from './import-swf.js';
import { importPage } from './import-page.js';
import { buildPlayerHtml, RUNTIME_FILES } from './player-html.js';
import { toCode } from './codegen.js';
import { SAMPLES, ERAS } from './samples.js';
import { TUTORIALS } from './tutorials.js';
import { normalize } from './normalize.js';
import { toAuthor, applyOps, restoreKept } from './author.js';
import { ClaudeLink } from './claude-link.js';
import { exportMedia, STILL } from './media/export.js';
import { Panels } from './editor/layout.js';
import { readAct } from './media/gif.js';
import { escapeHtml } from './editor/timeline-view.js';

const $ = (s, el = document) => el.querySelector(s);

await loadRuntime();
const [{ StageView }, { TimelineView }, { LibraryPanel, PropertiesPanel, ScriptPanel, restyle }, collab] = await Promise.all([
	import('./editor/stage-view.js'), import('./editor/timeline-view.js'), import('./editor/panels.js'), import('./collab.js')
]);

const store = new Store();
const listeners = new Map();
const ui = {
	on(ev, fn) { (listeners.get(ev) || listeners.set(ev, []).get(ev)).push(fn); },
	emit(ev, d) { for (const fn of listeners.get(ev) || []) fn(d); },
	rendered() { ui.emit('rendered'); },
	toast, menu,
	enterTimeline(id) {
		if (!store.timelines.get(id)) return;
		ui.stopPlaying();
		const path = store.state.path || [];
		store.state.path = path.concat(store.state.timeline);
		switchTimeline(id);
	},
	exitTimeline(to) {
		const path = store.state.path || [];
		if (!path.length) return;
		const i = to === undefined ? path.length - 1 : path.indexOf(to);
		const target = path[i];
		store.state.path = path.slice(0, i);
		switchTimeline(target);
	},
	togglePlay, stopPlaying, preview, focusScript: () => script.focus(), showPanel,
	cursorMoved(p) { if (room) room.share(Object.assign({}, collab.me(), p || {}, { frame: store.state.frame })); },
	titleChanged() { document.title = (store.meta.get('title') || 'Untitled') + ' · Flanvas Studio'; $('#doc-title').textContent = store.meta.get('title') || 'Untitled'; }
};

function switchTimeline(id) {
	store.state.timeline = id;
	store.state.layerId = null;
	store.ensureLayer();
	store.set({ timeline: id, frame: 0, selection: [], layerId: store.state.layerId });
	breadcrumbs();
}

const stage = ui.stage = new StageView(store, $('#stage'), ui);
const timeline = new TimelineView(store, $('#timeline'), ui);
new LibraryPanel(store, $('#library'), ui);
new PropertiesPanel(store, $('#properties'), ui);
const script = new ScriptPanel(store, $('#script'), ui);
let room = null;

/* ------------------------------------------------------------------------------------------ */
/* actions                                                                                    */

const actions = ui.actions = {
	insertFrame() { store.transact((Y) => M.insertFrame(Y, store.layer(), store.state.frame)); },
	removeFrame() { store.transact((Y) => M.removeFrame(Y, store.layer(), store.state.frame)); },
	insertKeyframe(blank) { if (store.layer()) store.transact((Y) => M.insertKeyframe(Y, store.layer(), store.state.frame, blank)); store.set({}); },
	clearKeyframe() { store.transact((Y) => M.clearKeyframe(Y, store.layer(), store.state.frame)); },
	tween(kind) {
		const layer = store.layer();
		if (!layer) return;
		store.transact((Y) => {
			const a = M.activeKeyframe(layer, store.state.frame);
			if (!a) return;
			a.kf.set('tween', kind);
			if (kind === 'none') return;
			const kfs = layer.get('keyframes');
			if (a.index + 1 >= kfs.length) {
				// a tween needs somewhere to go: add an end keyframe
				const start = a.kf.get('frame');
				let end = layer.get('frames') - 1;
				if (end <= start) end = Math.max(store.state.frame, start + 23);
				M.insertKeyframe(Y, layer, end, false);
			}
		});
		if (kind === 'shape') {
			const a = M.activeKeyframe(layer, store.state.frame);
			const shapes = Array.from(a.kf.get('elements').values()).filter(e => (store.chars.get(e.char) || {}).type === 'shape');
			if (!shapes.length) toast('Shape tweens work on drawn shapes (not symbols)');
		}
		store.set({});
	},
	deleteSelection() {
		const items = stage.selectedItems();
		if (!items.length) return;
		store.transact(() => {
			for (const it of items) {
				const a = M.activeKeyframe(store.layer(it.layerId), store.state.frame);
				if (a) a.kf.get('elements').delete(it.elementId);
			}
		});
		store.select([]);
	},
	selectAll() {
		store.select(stage.instances.filter(i => stage.selectable(i)).map(i => i.elementId));
	},
	nudge(dx, dy) {
		const items = stage.selectedItems();
		if (items.length) stage.commitMatrices(items, m => [m[0], m[1], m[2], m[3], m[4] + dx, m[5] + dy]);
	},
	arrange(front) {
		const items = stage.selectedItems();
		if (!items.length) return;
		store.transact(() => {
			for (const it of items) {
				const a = M.activeKeyframe(store.layer(it.layerId), store.state.frame);
				const els = a.kf.get('elements');
				const zs = Array.from(els.values()).map(e => e.z || 0);
				const el = els.get(it.elementId);
				els.set(el.id, Object.assign({}, el, { z: front ? Math.max(...zs) + 1 : Math.min(...zs) - 1 }));
			}
		});
	},
	copy(cut) {
		const items = stage.selectedItems();
		if (!items.length) return;
		const els = items.map(it => stage.elementOf(it)).filter(Boolean);
		const chars = {};
		const collect = (id) => {
			if (chars[id] || !store.chars.get(id)) return;
			chars[id] = store.chars.get(id);
			const tl = store.timelines.get(id);
			if (tl) { chars[id] = Object.assign({}, chars[id], { timeline: tl.toJSON() }); for (const l of tl.toJSON().layers) for (const k of l.keyframes) for (const e of Object.values(k.elements)) collect(e.char); }
		};
		for (const e of els) collect(e.char);
		clipboard = { els, chars, doc: store.docId };
		try { localStorage.setItem('flanvas-studio:clipboard', JSON.stringify(clipboard)); } catch (e) { /* too big */ }
		if (cut) actions.deleteSelection();
	},
	paste(inPlace) {
		let clip = clipboard;
		try { clip = JSON.parse(localStorage.getItem('flanvas-studio:clipboard')) || clip; } catch (e) { /* use memory */ }
		if (!clip || !stage.canDraw()) return;
		const ids = store.transact((Y) => {
			if (clip.doc !== store.docId) {
				for (const [id, ch] of Object.entries(clip.chars)) {
					if (store.chars.has(id)) continue;
					const { timeline: tl, ...rest } = ch;
					store.chars.set(id, rest);
					if (tl) store.timelines.set(id, M.toYTimeline(Y, tl));
				}
			}
			const kf = M.editableKeyframe(Y, store.layer(), store.state.frame);
			let z = M.nextZ(kf);
			const off = inPlace || clip.doc !== store.docId ? 0 : 10;
			return clip.els.map(e => {
				const n = Object.assign({}, e, { id: M.uid('e'), z: z++, matrix: [...e.matrix.slice(0, 4), e.matrix[4] + off, e.matrix[5] + off] });
				const ch = store.chars.get(n.char);
				if (ch && ch.inline) { const c = M.uid('s'); store.chars.set(c, ch); n.char = c; }
				M.setElement(kf, n);
				return n.id;
			});
		});
		store.select(ids);
	},
	duplicate() { actions.copy(false); actions.paste(false); },
	convertToSymbol() {
		const items = stage.selectedItems();
		if (!items.length) { toast('Select something on the stage first'); return; }
		const name = prompt('Symbol name', 'Symbol ' + (Array.from(store.chars.values()).filter(c => c.type === 'symbol').length + 1));
		if (!name) return;
		const b = stage.selectionBounds();
		const cx = Math.round(b.x + b.w / 2), cy = Math.round(b.y + b.h / 2);
		const ordered = stage.instances.filter(i => items.includes(i));
		const id = store.transact((Y) => {
			const els = {};
			ordered.forEach((it, z) => {
				const a = M.activeKeyframe(store.layer(it.layerId), store.state.frame);
				const el = a.kf.get('elements').get(it.elementId);
				a.kf.get('elements').delete(it.elementId);
				els[el.id] = Object.assign({}, el, { z, matrix: [...el.matrix.slice(0, 4), el.matrix[4] - cx, el.matrix[5] - cy] });
			});
			const sid = M.uid('sym');
			store.chars.set(sid, { type: 'symbol', kind: 'movieclip', name });
			store.timelines.set(sid, M.toYTimeline(Y, { layers: [M.plainLayer('Layer 1', 1, [M.plainKeyframe(0, els)])] }));
			const kf = M.editableKeyframe(Y, store.layer(ordered[ordered.length - 1].layerId), store.state.frame);
			const e = { id: M.uid('e'), char: sid, z: M.nextZ(kf), matrix: [1, 0, 0, 1, cx, cy] };
			M.setElement(kf, e);
			return e.id;
		});
		store.select([id]);
		toast(`Made symbol “${name}”. Double-click it to edit its own timeline.`);
	},
	duplicateSymbol(id) {
		store.transact((Y) => {
			const sid = M.uid('sym');
			const ch = store.chars.get(id);
			store.chars.set(sid, Object.assign({}, ch, { name: ch.name + ' copy', linkage: undefined }));
			store.timelines.set(sid, M.toYTimeline(Y, JSON.parse(JSON.stringify(store.timelines.get(id).toJSON()))));
		});
	},
	deleteChar(id) {
		const used = [];
		for (const [tid, tl] of Object.entries(M.toPlain(store.ydoc).timelines)) for (const l of tl.layers) for (const k of l.keyframes) for (const e of Object.values(k.elements)) if (e.char === id) used.push(tid);
		if (used.length && !confirm(`This is used ${used.length} time(s). Delete it and remove those instances?`)) return;
		store.transact(() => {
			for (const tl of store.timelines.values()) for (const l of tl.get('layers').toArray()) for (const k of l.get('keyframes').toArray()) {
				for (const [eid, e] of Array.from(k.get('elements').entries())) if (e.char === id) k.get('elements').delete(eid);
			}
			store.chars.delete(id);
			store.timelines.delete(id);
		});
		if (store.state.timeline === id || (store.state.path || []).includes(id)) { store.state.path = []; switchTimeline('main'); }
	},
	placeChar(id, x, y) {
		if (!stage.canDraw()) return;
		const ch = store.chars.get(id);
		if (x === undefined) { x = store.meta.get('width') / 2; y = store.meta.get('height') / 2; if (store.state.timeline !== 'main') x = y = 0; }
		let mx = x, my = y;
		if (ch.type === 'bitmap') { mx -= ch.width / 2; my -= ch.height / 2; }
		const eid = store.transact((Y) => {
			const kf = M.editableKeyframe(Y, store.layer(), store.state.frame);
			const e = { id: M.uid('e'), char: id, z: M.nextZ(kf), matrix: [1, 0, 0, 1, Math.round(mx), Math.round(my)] };
			M.setElement(kf, e);
			return e.id;
		});
		store.set({ tool: 'select' });
		store.select([eid]);
	},
	async addImage(file, x, y) {
		const bytes = new Uint8Array(await file.arrayBuffer());
		const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('not an image')); i.src = URL.createObjectURL(file); });
		const id = M.uid('bmp');
		store.transact(() => store.chars.set(id, { type: 'bitmap', name: file.name, width: img.naturalWidth, height: img.naturalHeight, image: { mime: file.type || 'image/png', data: { $b64: toB64(bytes) } } }));
		actions.placeChar(id, x, y);
	}
};
let clipboard = null;

/* ------------------------------------------------------------------------------------------ */
/* toolbar                                                                                    */

const TOOLS = [['select', 'V', 'Select / transform (V)'], ['rect', 'R', 'Rectangle (R)'], ['oval', 'O', 'Oval (O)'], ['line', 'N', 'Line (N)'], ['pencil', 'Y', 'Pencil (Y)'], ['hand', 'H', 'Hand (H) — or hold Space']];
const TOOL_ICON = { select: '➚', rect: '▭', oval: '◯', line: '╲', pencil: '✎', hand: '✋' };
$('#tools').innerHTML = TOOLS.map(([t, k, title]) => `<button data-tool="${t}" title="${title}">${TOOL_ICON[t]}</button>`).join('') + `
	<div class="sep"></div>
	<label class="swatch" title="Stroke color"><input type="color" id="stroke-color"><span>Stroke</span></label>
	<button id="stroke-on" class="mini" title="Stroke on / off"></button>
	<input id="stroke-width" type="number" min="0.5" max="100" step="0.5" title="Stroke width">
	<label class="swatch" title="Fill color"><input type="color" id="fill-color"><span>Fill</span></label>
	<button id="fill-on" class="mini" title="Fill on / off"></button>
	<div class="sep"></div>
	<button data-zoom="in" title="Zoom in (Ctrl +)">＋</button><button data-zoom="fit" title="Fit (Ctrl 0)" id="zoom-label">100%</button><button data-zoom="out" title="Zoom out (Ctrl −)">－</button>`;
for (const b of document.querySelectorAll('[data-tool]')) b.onclick = () => store.set({ tool: b.dataset.tool });
for (const b of document.querySelectorAll('[data-zoom]')) b.onclick = () => zoom(b.dataset.zoom);
function zoom(how) { if (how === 'fit') stage.fit(); else stage.setZoom(stage.view.zoom * (how === 'in' ? 1.25 : 0.8)); }
const restyleSelection = (key, v) => {
	const items = stage.selectedItems();
	if (!items.length) return;
	store.transact(() => { for (const it of items) { const el = stage.elementOf(it); if (el) restyle(store, el.char, key, v); } });
};
$('#fill-color').oninput = (e) => { store.set({ fill: e.target.value }); restyleSelection('fill', e.target.value); };
$('#stroke-color').oninput = (e) => { store.set({ stroke: e.target.value }); restyleSelection('stroke', e.target.value); };
$('#stroke-width').onchange = (e) => { const v = parseFloat(e.target.value); if (v > 0) { store.set({ strokeWidth: v }); restyleSelection('strokeWidth', v); } };
$('#stroke-width').onkeydown = (e) => e.stopPropagation();
$('#fill-on').onclick = () => store.set({ fillOn: !store.state.fillOn });
$('#stroke-on').onclick = () => store.set({ strokeOn: !store.state.strokeOn });
function syncToolbar() {
	const s = store.state;
	for (const b of document.querySelectorAll('[data-tool]')) b.classList.toggle('active', b.dataset.tool === s.tool);
	$('#fill-color').value = s.fill; $('#stroke-color').value = s.stroke; $('#stroke-width').value = s.strokeWidth;
	$('#fill-on').textContent = s.fillOn ? 'on' : 'off'; $('#fill-on').classList.toggle('off', !s.fillOn);
	$('#stroke-on').textContent = s.strokeOn ? 'on' : 'off'; $('#stroke-on').classList.toggle('off', !s.strokeOn);
	$('#zoom-label').textContent = Math.round(stage.view.zoom * 100) + '%';
	$('#btn-play').textContent = s.playing ? '■ Stop' : '▶ Play';
	$('#timeline [data-act=play]').textContent = s.playing ? '■' : '▶';
}
store.on('state', syncToolbar);
syncToolbar();

function breadcrumbs() {
	const path = (store.state.path || []).concat(store.state.timeline);
	$('#crumbs').innerHTML = path.map((id, i) => {
		const name = id === 'main' ? 'Scene 1' : (store.chars.get(id) || {}).name || id;
		return i < path.length - 1 ? `<a href="#" data-tl="${escapeHtml(id)}">${escapeHtml(name)}</a> › ` : `<b>${escapeHtml(name)}</b>`;
	}).join('');
	for (const a of document.querySelectorAll('#crumbs a')) a.onclick = (e) => { e.preventDefault(); ui.exitTimeline(a.dataset.tl); };
}

/* ------------------------------------------------------------------------------------------ */
/* menus                                                                                      */

const MENUS = {
	File: () => [
		['New document', () => newDoc()],
		['Open file… (.swf, .html, .flanvas.json)', () => pickFile()],
		['Open sample…', () => showWelcome('samples')],
		['Create with AI…', () => showAi()],
		['Work with Claude (connect)…', () => showClaude()],
		['Recent documents…', () => showWelcome('recent')],
		null,
		['Save a copy to file  (Ctrl+S)', () => saveFile()],
		['Export HTML page', () => exportHtml()],
		['Export for apps (iOS, Android, iframe)', () => exportHtml(true)],
		['Export as code (page)', () => exportCode(false)],
		['Export as code (.js only)', () => exportCode(true)],
		['Export Lottie, GIF, video or images…', () => showMedia()],
		['Export movie JSON (flanvas-swf)', () => exportMovie()],
		null,
		['Import image to stage…', () => pickFile('image/*', (f) => actions.addImage(f))]
	],
	Edit: () => [
		['Undo  (Ctrl+Z)', () => store.undo && store.undo.undo(), false, !store.undo || !store.undo.canUndo()],
		['Redo  (Ctrl+Shift+Z)', () => store.undo && store.undo.redo(), false, !store.undo || !store.undo.canRedo()],
		null,
		['Cut  (Ctrl+X)', () => actions.copy(true)], ['Copy  (Ctrl+C)', () => actions.copy(false)],
		['Paste  (Ctrl+V)', () => actions.paste(false)], ['Paste in place  (Ctrl+Shift+V)', () => actions.paste(true)],
		['Duplicate  (Ctrl+D)', () => actions.duplicate()], ['Delete  (Del)', () => actions.deleteSelection()],
		null,
		['Select all  (Ctrl+A)', () => actions.selectAll()]
	],
	Modify: () => [
		['Convert to symbol  (F8)', () => actions.convertToSymbol()],
		['Bring to front', () => actions.arrange(true)], ['Send to back', () => actions.arrange(false)],
		null,
		['Insert frame  (F5)', () => actions.insertFrame()], ['Remove frame  (Shift+F5)', () => actions.removeFrame()],
		['Insert keyframe  (F6)', () => actions.insertKeyframe(false)], ['Insert blank keyframe  (F7)', () => actions.insertKeyframe(true)],
		['Clear keyframe  (Shift+F6)', () => actions.clearKeyframe()],
		['Create motion tween', () => actions.tween('motion')], ['Create shape tween', () => actions.tween('shape')], ['Remove tween', () => actions.tween('none')]
	],
	Window: () => [
		['Timeline', () => panels.toggle('timeline'), !panels.isHidden('timeline')],
		['Properties', () => openPanel('properties'), !panels.isHidden('side') && isPanel('properties')],
		['Library', () => openPanel('library'), !panels.isHidden('side') && isPanel('library')],
		['Actions', () => openPanel('script'), !panels.isHidden('side') && isPanel('script')],
		null,
		['Hide panels  (F4)', () => panels.toggleAll(), panels.isHidden('timeline') && panels.isHidden('side')],
		['Reset panel layout', () => panels.reset()]
	],
	Help: () => [
		['Keyboard shortcuts', () => showHelp()],
		['About Flanvas Studio', () => showHelp(true)],
		['Using it with AI, on the web and in apps', () => window.open('about.html', '_blank', 'noopener')],
		['Format guide for AI assistants (llms.txt)', () => window.open('llms.txt', '_blank', 'noopener')],
		['Flanvas Studio on GitHub', () => window.open('https://github.com/jacksonkr/flanvas-studio', '_blank', 'noopener')]
	]
};
$('#menubar').innerHTML = Object.keys(MENUS).map(m => `<button data-menu="${m}">${m}</button>`).join('');
for (const b of document.querySelectorAll('[data-menu]')) b.onclick = () => { const r = b.getBoundingClientRect(); menu(r.left, r.bottom, MENUS[b.dataset.menu]()); };
$('#btn-play').onclick = () => togglePlay();
$('#btn-preview').onclick = () => preview();
$('#btn-share').onclick = () => share();
$('#btn-ai').onclick = () => showAi();

function menu(x, y, items) {
	closeMenu();
	const el = document.createElement('div');
	el.className = 'menu';
	el.innerHTML = items.map((it, i) => it ? `<button data-i="${i}"${it[2] ? ' class="checked"' : ''}${it[3] ? ' disabled' : ''}>${escapeHtml(it[0])}</button>` : '<hr>').join('');
	document.body.appendChild(el);
	const r = el.getBoundingClientRect();
	el.style.left = Math.min(x, innerWidth - r.width - 4) + 'px';
	el.style.top = Math.min(y, innerHeight - r.height - 4) + 'px';
	for (const b of el.querySelectorAll('button')) b.onclick = () => { closeMenu(); items[+b.dataset.i][1](); };
	setTimeout(() => addEventListener('pointerdown', outside, true));
	function outside(e) { if (!el.contains(e.target)) closeMenu(); }
	closeMenu.current = () => { el.remove(); removeEventListener('pointerdown', outside, true); };
}
function closeMenu() { if (closeMenu.current) { closeMenu.current(); closeMenu.current = null; } }

function toast(text, ms = 3200) {
	const el = document.createElement('div');
	el.className = 'toast';
	el.textContent = text;
	$('#toasts').appendChild(el);
	setTimeout(() => el.classList.add('gone'), ms);
	setTimeout(() => el.remove(), ms + 400);
}

function showPanel(name) {
	for (const t of document.querySelectorAll('[data-panel]')) t.classList.toggle('active', t.dataset.panel === name);
	for (const p of document.querySelectorAll('.panel')) p.classList.toggle('hidden', p.id !== name);
}
for (const t of document.querySelectorAll('[data-panel]')) t.onclick = () => showPanel(t.dataset.panel);
const panels = new Panels();
const isPanel = (name) => !$('#' + name).classList.contains('hidden');
function openPanel(name) {
	// like Flash's Window menu: choosing the panel that is showing hides the panels
	if (!panels.isHidden('side') && isPanel(name)) { panels.toggle('side'); return; }
	panels.show('side');
	showPanel(name);
}

/* ------------------------------------------------------------------------------------------ */
/* playing in the editor                                                                      */

let playTimer = null;
function togglePlay() { if (store.state.playing) stopPlaying(); else startPlaying(); }
function startPlaying() {
	if (!store.isReady()) return;
	store.set({ playing: true, selection: [] });
	let last = performance.now(), acc = 0;
	const tick = (now) => {
		if (!store.state.playing) return;
		acc += now - last; last = now;
		const step = 1000 / (store.meta.get('fps') || 24);
		if (acc >= step) {
			acc %= step;
			const len = M.timelineLength(store.timeline);
			store.set({ frame: (store.state.frame + 1) % len });
		}
		playTimer = requestAnimationFrame(tick);
	};
	playTimer = requestAnimationFrame(tick);
}
function stopPlaying() { if (playTimer) cancelAnimationFrame(playTimer); playTimer = null; if (store.state.playing) store.set({ playing: false }); }

/* ------------------------------------------------------------------------------------------ */
/* preview and export                                                                         */

function preview() {
	if (!store.isReady()) return;
	stopPlaying();
	const doc = M.toPlain(store.ydoc);
	const html = buildPlayerHtml(doc, { runtime: { links: FLANVAS.href }, preview: true });
	const dlg = $('#preview');
	const frame = dlg.querySelector('iframe');
	const page = doc.meta.page;
	const w = page ? Math.min(innerWidth - 120, Math.max(640, doc.meta.width)) : doc.meta.width;
	const h = page ? Math.min(innerHeight - 200, Math.max(480, doc.meta.height)) : doc.meta.height;
	const scale = Math.min(1, (innerWidth - 120) / w, (innerHeight - 200) / h);
	frame.style.width = Math.round(w * scale) + 'px';
	frame.style.height = Math.round(h * scale) + 'px';
	frame.style.background = page ? '#fff' : '';
	dlg.querySelector('.console').innerHTML = '';
	dlg.querySelector('h2').textContent = 'Preview: ' + (doc.meta.title || 'Untitled');
	frame.srcdoc = html;
	if (!dlg.open) dlg.showModal();
}
$('#preview [data-act=close]').onclick = () => { $('#preview').close(); };
$('#preview').addEventListener('close', () => { $('#preview iframe').srcdoc = ''; });
$('#preview [data-act=restart]').onclick = () => preview();
addEventListener('message', (e) => {
	const d = e.data;
	if (!d || d.flanvasStudio !== 'log' || e.source !== $('#preview iframe').contentWindow) return;
	const line = document.createElement('div');
	line.className = 'log-' + d.kind;
	line.textContent = String(d.text).slice(0, 2000);
	const c = $('#preview .console');
	c.appendChild(line);
	while (c.childNodes.length > 200) c.firstChild.remove();
	c.scrollTop = c.scrollHeight;
});

function slug() { return (store.meta.get('title') || 'untitled').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'untitled'; }
function download(name, text, type) {
	const a = document.createElement('a');
	a.href = URL.createObjectURL(new Blob([text], { type }));
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function saveFile() {
	if (!store.isReady()) return;
	download(slug() + '.flanvas.json', JSON.stringify({ format: M.FORMAT, formatVersion: M.FORMAT_VERSION, document: M.toPlain(store.ydoc) }), 'application/json');
	toast('Saved a copy. Your work is also saved in this browser automatically.');
}
/** One self-contained HTML file: a web page, or (embed) a movie for apps and iframes. */
async function buildExport(embed) {
	const inline = {};
	await Promise.all(RUNTIME_FILES.map(async f => {
		const r = await fetch(new URL(f, FLANVAS)).catch(() => null);
		if (!r || !r.ok) throw new Error('Could not load the Flanvas runtime to embed: ' + f);
		inline[f] = await r.text();
	}));
	const doc = M.toPlain(store.ydoc);
	if (embed && doc.meta.page) throw new Error('Code-only pages export as an HTML page; app export is for timeline movies.');
	return { name: slug() + (embed ? '.app' : '') + '.html', html: buildPlayerHtml(doc, { runtime: { inline }, embed }) };
}
async function exportHtml(embed = false) {
	if (embed && store.meta.get('page')) { toast('Code-only pages export as an HTML page; app export is for timeline movies.'); embed = false; }
	let out;
	try { out = await buildExport(embed); } catch (e) { toast(e.message); return; }
	download(out.name, out.html, 'text/html');
	if (embed) toast('Add this file to your app and show it with FlanvasView (flanvas-ios / flanvas-android). It fills the view and works offline.', 6000);
}
/**
 * The movie as plain Flanvas code (codegen.js): drawing functions, a class per symbol and
 * keyframes in code, needing only flanvas.js. html is a page with flanvas.js inside.
 */
async function buildCodeExport() {
	const doc = M.toPlain(store.ydoc);
	if (doc.meta.page) throw new Error('This is already a code-only page: its script in the Actions tab is the code.');
	const r = await fetch(new URL('src/flanvas.js', FLANVAS)).catch(() => null);
	if (!r || !r.ok) throw new Error('Could not load flanvas.js to embed');
	const out = toCode(doc, { flanvasInline: await r.text() });
	return { name: slug() + '.code.html', jsName: slug() + '.js', html: out.html, code: out.code, warnings: out.warnings, info: out.info };
}
async function exportCode(jsOnly) {
	if (!store.isReady()) return;
	let out;
	try { out = await buildCodeExport(); } catch (e) { toast(e.message); return; }
	if (jsOnly) download(out.jsName, out.code, 'text/javascript');
	else download(out.name, out.html, 'text/html');
	toast((jsOnly ? 'Plain Flanvas code: load flanvas.js first, set stage.canvas, then this script. ' : 'A page that plays the movie from plain Flanvas code (no timeline data). ')
		+ (out.warnings.length ? 'Left out: ' + out.warnings.join(' ') : 'Everything carried over.'), 8000);
}
/* --- export GIF, video, PNG sequence, sprite sheet, images (media/export.js) --- */

const MEDIA_KEY = 'flanvas-studio:media';
const mform = $('#media form');
let mediaResult = null, mediaAbort = null, mediaAct = null, mediaUrl = null;
const hex6 = (c) => '#' + (Array.isArray(c) ? c : [255, 255, 255]).slice(0, 3).map(v => ('0' + (v | 0).toString(16)).slice(-2)).join('');
function mediaVisibility() {
	const f = mform.elements, fmt = f.format.value;
	const animated = !STILL.has(fmt) && fmt !== 'lottie' && !(fmt === 'gif' && f.playback.value === 'static');
	for (const o of f.background.options) o.disabled = !!o.dataset.not && o.dataset.not.split(' ').includes(fmt);
	if (f.background.selectedOptions[0].disabled) f.background.value = 'movie';
	const show = {
		animated, still: !animated && fmt !== 'lottie', lottie: fmt === 'lottie', sized: fmt !== 'lottie', gif: fmt === 'gif', video: fmt === 'mp4' || fmt === 'webm', jpeg: fmt === 'jpeg', sheet: fmt === 'sprite-sheet',
		bgcolor: f.background.value === 'color', loopcount: f.loopMode.value === 'times', act: f.palette.value === 'custom',
		gifalpha: fmt === 'gif' && f.background.value === 'transparent'
	};
	for (const el of $('#media').querySelectorAll('[data-show]')) el.hidden = !show[el.dataset.show];
	$('#media .threshold-value').textContent = f.threshold.value;
	$('#media .jpeg-value').textContent = f.jpegQuality.value;
}
function showMedia() {
	if (!store.isReady()) return;
	stopPlaying();
	const f = mform.elements, doc = M.toPlain(store.ydoc);
	let saved = {};
	try { saved = JSON.parse(localStorage.getItem(MEDIA_KEY)) || {}; } catch (e) { /* none */ }
	for (const [k, v] of Object.entries(saved)) { const el = f[k]; if (!el || !el.name || el.type === 'file') continue; if (el.type === 'checkbox') el.checked = !!v; else el.value = v; }
	const len = Math.max(1, ...doc.timelines.main.layers.map(l => l.frames || 1));
	f.width.value = doc.meta.width; f.height.value = doc.meta.height;
	f.from.value = 1; f.to.value = len; f.fps.value = doc.meta.fps;
	f.frame.value = store.state.timeline === 'main' ? store.state.frame + 1 : 1;
	f.matte.value = hex6(doc.meta.background);
	if (!saved.backgroundColor) f.backgroundColor.value = hex6(doc.meta.background);
	mediaVisibility();
	if (!$('#media').open) $('#media').showModal();
}
function mediaOptions() {
	const f = mform.elements, num = (el) => el.value === '' ? null : +el.value;
	return {
		format: f.format.value, width: num(f.width), height: num(f.height),
		from: Math.max(0, (num(f.from) || 1) - 1), to: num(f.to) === null ? null : num(f.to) - 1, fps: num(f.fps), loops: num(f.loops) || 1,
		frame: Math.max(0, (num(f.frame) || 1) - 1),
		background: f.background.value === 'color' ? f.backgroundColor.value : f.background.value,
		playback: f.playback.value, loop: f.loopMode.value === 'forever' ? 0 : Math.max(1, num(f.loopCount) || 1),
		palette: f.palette.value, colors: num(f.colors) || 256, shared: f.shared.checked, customPalette: mediaAct,
		dither: f.dither.value, ditherSolids: f.ditherSolids.checked, threshold: num(f.threshold), matte: f.matte.value,
		interlace: f.interlace.checked, optimizeColors: f.optimizeColors.checked, optimizeFrames: f.optimizeFrames.checked, removeGradients: f.removeGradients.checked,
		quality: f.quality.value, jpegQuality: (num(f.jpegQuality) || 92) / 100, columns: num(f.columns) || 0, padding: num(f.padding) ?? 2
	};
}
mform.addEventListener('input', (e) => {
	const f = mform.elements, W = store.meta.get('width'), H = store.meta.get('height');
	if (f.keepRatio.checked && e.target === f.width && f.width.value) f.height.value = Math.round(f.width.value * H / W);
	if (f.keepRatio.checked && e.target === f.height && f.height.value) f.width.value = Math.round(f.height.value * W / H);
	mediaVisibility();
});
mform.addEventListener('change', mediaVisibility);
for (const a of $('#media').querySelectorAll('[data-scale]')) a.onclick = (e) => {
	e.preventDefault();
	mform.elements.width.value = Math.round(store.meta.get('width') * a.dataset.scale);
	mform.elements.height.value = Math.round(store.meta.get('height') * a.dataset.scale);
};
mform.elements.act.onchange = async () => {
	const file = mform.elements.act.files[0];
	mediaAct = null;
	$('#media .act-name').textContent = '';
	if (!file) return;
	try { mediaAct = readAct(new Uint8Array(await file.arrayBuffer())); $('#media .act-name').textContent = file.name + ' · ' + mediaAct.length + ' colors'; }
	catch (e) { $('#media .status').textContent = e.message; }
};
const sizeText = (n) => n < 1024 ? n + ' bytes' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(2) + ' MB';
$('#media [data-act=go]').onclick = async () => {
	const dlg = $('#media'), o = mediaOptions();
	if (o.format === 'gif' && o.palette === 'custom' && !mediaAct) { dlg.querySelector('.status').textContent = 'Choose a .act color table first.'; return; }
	const keep = {};
	for (const el of mform.elements) if (el.name && !['width', 'height', 'from', 'to', 'frame', 'fps', 'act', 'matte'].includes(el.name)) keep[el.name] = el.type === 'checkbox' ? el.checked : el.value;
	localStorage.setItem(MEDIA_KEY, JSON.stringify(keep));
	const prog = dlg.querySelector('progress'), status = dlg.querySelector('.status');
	prog.hidden = false; prog.value = 0;
	mediaResult = null;
	dlg.querySelector('.summary').textContent = '';
	dlg.querySelector('.preview').innerHTML = '';
	dlg.querySelector('[data-act=go]').disabled = true;
	dlg.querySelector('[data-act=cancel]').hidden = false;
	dlg.querySelector('[data-act=download]').hidden = true;
	mediaAbort = new AbortController();
	const started = performance.now();
	try {
		const r = await exportMedia(M.toPlain(store.ydoc), o, { runtime: FLANVAS.href, signal: mediaAbort.signal, onProgress: (p, what) => { prog.value = p; status.textContent = what + '… ' + Math.round(p * 100) + '%'; } });
		mediaResult = r;
		if (mediaUrl) URL.revokeObjectURL(mediaUrl);
		mediaUrl = URL.createObjectURL(new Blob([r.bytes], { type: r.mime }));
		const box = dlg.querySelector('.preview');
		if (r.json) await previewLottie(box, r);
		else if (r.mime.startsWith('image/')) box.innerHTML = `<img alt="Exported image" src="${mediaUrl}">`;
		else if (r.mime.startsWith('video/')) box.innerHTML = `<video src="${mediaUrl}" controls autoplay loop muted playsinline></video>`;
		else box.innerHTML = '<ul>' + (r.info.sheet ? `<li>${escapeHtml(r.name.replace(/\.zip$/, ''))}.png: a ${r.info.sheet.w}×${r.info.sheet.h} sheet</li><li>${escapeHtml(r.name.replace(/\.zip$/, ''))}.json: TexturePacker JSON Hash, with animations: ${escapeHtml(r.info.animations.join(', '))}</li>` : `<li>${r.info.frames} PNG files, ${r.info.width}×${r.info.height}</li>`) + '</ul>';
		const i = r.info;
		dlg.querySelector('.summary').textContent = [i.width + '×' + i.height, i.frames > 1 ? i.frames + ' frames' : '', i.seconds ? i.seconds + ' s at ' + i.fps + ' fps' : '', sizeText(r.bytes.length)].filter(Boolean).join(' · ');
		status.textContent = 'Done in ' + ((performance.now() - started) / 1000).toFixed(1) + ' s.';
		dlg.querySelector('[data-act=download]').hidden = false;
	} catch (e) {
		status.textContent = e.name === 'AbortError' ? 'Cancelled.' : e.message;
		if (e.name !== 'AbortError') console.error(e);
	} finally {
		prog.hidden = true;
		dlg.querySelector('[data-act=go]').disabled = false;
		dlg.querySelector('[data-act=cancel]').hidden = true;
	}
};
/** Plays a Lottie export with lottie-web (loaded the first time), and lists what was left out. */
let lottieLib = null, lottieAnim = null;
async function previewLottie(box, r) {
	if (!lottieLib) lottieLib = new Promise((res, rej) => {
		const s = document.createElement('script');
		s.src = 'vendor/lottie_light.min.js';
		s.onload = () => res(window.lottie);
		s.onerror = () => { lottieLib = null; rej(new Error('The Lottie preview player did not load')); };
		document.head.appendChild(s);
	});
	const lottie = await lottieLib;
	if (lottieAnim) lottieAnim.destroy();
	box.innerHTML = '<div class="lottie-stage"></div><div class="lottie-notes"></div>';
	const stage = box.querySelector('.lottie-stage');
	stage.style.aspectRatio = r.info.width + ' / ' + r.info.height;
	lottieAnim = lottie.loadAnimation({ container: stage, renderer: 'svg', loop: true, autoplay: true, animationData: JSON.parse(JSON.stringify(r.json)) });
	const notes = [];
	if (r.info.markers.length) notes.push('<b>Markers</b> (play sections from app code): ' + r.info.markers.map(m => escapeHtml(m.name) + ' (frames ' + m.frame + '–' + (m.frame + m.duration - 1) + ')').join(', '));
	if (!r.info.loop) notes.push('A frame script stops this movie: play it once in the app (loop off).');
	for (const w of r.info.warnings) notes.push('⚠ ' + escapeHtml(w));
	notes.push('Played here by lottie-web, as apps play it. <a href="https://github.com/jacksonkr/flanvas-studio/blob/main/integrate.md" target="_blank" rel="noopener">How to add it to an app</a>');
	box.querySelector('.lottie-notes').innerHTML = notes.map(n => '<p>' + n + '</p>').join('');
}
$('#media [data-act=cancel]').onclick = () => { if (mediaAbort) mediaAbort.abort(); };
$('#media [data-act=download]').onclick = () => { if (mediaResult) download(mediaResult.name, mediaResult.bytes, mediaResult.mime); };
$('#media [data-act=close]').onclick = () => { if (mediaAbort) mediaAbort.abort(); $('#media').close(); };

function exportMovie() {
	const { movie } = compile(M.toPlain(store.ydoc), { includeHidden: true });
	download(slug() + '.flanvas-swf.json', JSON.stringify(movie), 'application/json');
	toast('Play it with flanvas.swf.play(data, canvas, {scripts: true}) after FlanvasSWF.revive(data).');
}

/* ------------------------------------------------------------------------------------------ */
/* documents                                                                                  */

async function openDoc(id, initial) {
	stopPlaying();
	if ($('#preview').open) $('#preview').close(); // it shows the document being left
	if (room) { room.leave(); room = null; stage.remote.clear(); renderPeers([]); }
	$('#waiting').hidden = true;
	store.state.path = [];
	await store.open(id, initial);
	$('#share-status').textContent = '';
	if (!store.isReady()) $('#waiting').hidden = false;
	const key = sharedKey(id);
	if (key) joinRoom(id, key);
	setHash(key ? { room: id, key } : { doc: id });
	claude.docChanged();
}
store.on('docready', () => {
	$('#waiting').hidden = true;
	ui.titleChanged();
	breadcrumbs();
	hideWelcome();
	const m = store.meta;
	if (m.get('page')) toast('This demo is JavaScript code. Press Preview (Ctrl+Enter) to run it; anything you draw plays on top.', 6000);
});
store.on('docchange', () => { if (store.isReady() && $('#doc-title').textContent !== (store.meta.get('title') || 'Untitled')) ui.titleChanged(); });

function newDoc(plain) { return openDoc(M.uid('d'), plain || M.emptyPlain()); }

/** Opens a document file: saved by Studio, or written by hand or by an AI assistant (llms.txt). */
async function openWritten(json, title) {
	let doc = json.format === M.FORMAT ? json.document : null;
	let notes = [];
	if (!doc || !doc.timelines) ({ doc, notes } = normalize(json));
	if (title && (!doc.meta.title || doc.meta.title === 'Untitled')) doc.meta.title = title;
	await newDoc(doc);
	if (notes.length) { console.info('[Flanvas Studio] while opening:\n' + notes.join('\n')); toast(notes.length + ' note' + (notes.length > 1 ? 's' : '') + ' (see the console): ' + notes[0], 6000); }
}

/* --- create with AI: a prompt for any assistant, and its answer pasted back --- */

let llmGuide = null;
async function guideText() {
	if (llmGuide === null) {
		const r = await fetch(new URL('llms.txt', location.href)).catch(() => null);
		llmGuide = r && r.ok ? await r.text() : '(Read the format guide at https://jacksonkr.github.io/flanvas-studio/llms.txt)';
	}
	return llmGuide;
}
function aiDocJson() { return JSON.stringify({ format: M.FORMAT, formatVersion: M.FORMAT_VERSION, document: M.toPlain(store.ydoc) }); }
function showAi() {
	const dlg = $('#ai');
	const inc = dlg.querySelector('.include');
	inc.disabled = !store.isReady();
	if (inc.disabled) inc.checked = false;
	const kb = store.isReady() ? Math.round(aiDocJson().length / 1024) : 0;
	dlg.querySelector('.size').textContent = store.isReady() ? `(“${(M.toPlain(store.ydoc).meta.title || 'Untitled')}”, about ${kb} KB${kb > 150 ? ': large, some assistants may cut it off' : ''})` : '';
	dlg.querySelector('.status').textContent = '';
	hideWelcome();
	if (!dlg.open) dlg.showModal();
	dlg.querySelector('[data-act=copy]').focus();
}
function aiProblems(text, kind) {
	const box = $('#ai .problems');
	box.hidden = !text;
	box.textContent = text || '';
	box.classList.toggle('notes', kind === 'notes');
	$('#ai [data-act=fix]').hidden = kind !== 'errors';
}
async function copyText(text) {
	try { await navigator.clipboard.writeText(text); return true; } catch (e) {
		const t = document.createElement('textarea');
		t.value = text; document.body.appendChild(t); t.select();
		const ok = document.execCommand('copy'); t.remove(); return ok;
	}
}
$('#ai [data-act=close]').onclick = () => $('#ai').close();
$('#ai [data-act=copy]').onclick = async () => {
	const dlg = $('#ai');
	const change = dlg.querySelector('.include').checked && store.isReady();
	const prompt = `You are helping me make an animation for Flanvas Studio, a Flash-style animation editor for the web and mobile apps. Documents are JSON in the format described in the guide at the end of this message.

How this conversation works:
1. Don't write any document yet. ${change ? 'Reply only by asking me what I would like to change in the animation below' : 'Reply only by asking me to describe the animation I want (what is in it, how it moves, how long it is, whether it loops), and suggest two or three short ideas in case I want one'}.
2. When I answer, reply with one complete JSON document in a single \`\`\`json code block, then one sentence telling me to paste the whole answer into Flanvas Studio's "Create with AI" box.
3. If I ask for changes or paste problems that Studio reported, reply with the whole updated document the same way, keeping everything I didn't ask to change, including ids and names.

Make it look polished: a considered color palette, smooth eased motion, and a layout that uses the whole stage.
${change ? `
The animation I have open:
\`\`\`json
${aiDocJson()}
\`\`\`
` : ''}
Format guide (llms.txt):

${await guideText()}`;
	const ok = await copyText(prompt);
	dlg.querySelector('.status').textContent = ok ? 'Copied! Paste it into your assistant.' : 'Could not copy: your browser blocked the clipboard.';
};
$('#ai [data-act=open]').onclick = async () => {
	const dlg = $('#ai');
	const raw = dlg.querySelector('.answer').value;
	const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
	const body = fenced ? fenced[1] : raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1);
	let json;
	try { json = JSON.parse(body); } catch (e) { aiProblems('That isn\'t valid JSON (' + e.message + '). Paste the whole answer, including the { and }.', 'errors'); return; }
	let doc, notes;
	try { ({ doc, notes } = normalize(json)); } catch (e) { aiProblems(e.message, 'errors'); return; }
	if (dlg.querySelector('.include').checked && store.isReady()) store.transact((Y) => M.loadPlain(Y, store.ydoc, doc));
	else await newDoc(doc);
	aiProblems(notes.length ? 'Opened, with notes:\n- ' + notes.join('\n- ') : '', 'notes');
	if (!notes.length) { dlg.close(); dlg.querySelector('.answer').value = ''; toast('Opened “' + (doc.meta.title || 'Untitled') + '”. Press Enter to play it, Ctrl+Enter to preview with scripts.'); }
};
$('#ai .answer').addEventListener('paste', () => setTimeout(() => {
	if ($('#ai .answer').value.includes('{')) $('#ai [data-act=open]').click();
}));
$('#ai [data-act=fix]').onclick = async () => {
	const ok = await copyText('Flanvas Studio could not open that document:\n\n' + $('#ai .problems').textContent + '\n\nFix these and reply with the whole corrected JSON document.');
	$('#ai .status').textContent = ok ? 'Copied the fix-it message: paste it into your assistant.' : '';
};
$('#ai').addEventListener('close', () => { aiProblems(''); if (!store.isReady()) showWelcome(); });

async function openSample(path, title) {
	if (path.startsWith('tutorial:')) {
		const make = TUTORIALS[path.slice(9)];
		if (make) { const doc = make(); doc.meta.title = title; await newDoc(doc); }
		return;
	}
	if (path.startsWith('studio:')) {
		try {
			const res = await fetch(new URL(path.slice(7), location.href));
			if (!res.ok) throw new Error(res.status + ' ' + res.statusText);
			await openWritten(await res.json(), title);
		} catch (e) { toast('Could not open ' + title + ': ' + e.message + '. Try again in a moment.', 5000); console.error(e); if (!store.isReady()) showWelcome('samples'); }
		return;
	}
	// page:<path> is a code page in this repo (samples/), anything else a file in the Flanvas checkout
	const url = path.startsWith('page:') ? new URL(path.slice(5), location.href).href : new URL(path, FLANVAS).href;
	toast('Opening ' + title + '…', 1500);
	try {
		const res = await fetch(url);
		if (!res.ok) throw new Error(res.status + ' ' + res.statusText);
		const doc = path.endsWith('.swf') ? await fromSwf(new Uint8Array(await res.arrayBuffer()), title) : importPage(await res.text(), url);
		doc.meta.title = title;
		await newDoc(doc);
	} catch (e) { toast('Could not open ' + title + ': ' + e.message + '. Try again in a moment.', 5000); console.error(e); if (!store.isReady()) showWelcome('samples'); }
}
async function fromSwf(bytes, title) {
	const P = window.FlanvasSWF;
	const movie = await P.parse(bytes);
	return importSwf(movie, P, title);
}
async function openFile(file) {
	const name = file.name.toLowerCase();
	try {
		if (/\.(png|jpe?g|gif|webp|svg)$/.test(name)) { if (store.isReady()) await actions.addImage(file); return; }
		const title = file.name.replace(/\.(swf|html?|json)$/i, '').replace(/\.(flanvas|flanvas-swf)$/i, '');
		if (name.endsWith('.swf')) { await newDoc(await fromSwf(new Uint8Array(await file.arrayBuffer()), title)); return; }
		const text = await file.text();
		if (/\.html?$/.test(name)) { await newDoc(importPage(text, new URL('examples/' + file.name, FLANVAS).href)); return; }
		const json = JSON.parse(text);
		if (json.format === 'flanvas-swf') { await newDoc(importSwf(window.FlanvasSWF.revive(json), window.FlanvasSWF, title)); return; }
		if (json.format === M.FORMAT || json.layers || json.timelines) { await openWritten(json, title); return; }
		throw new Error('not a Flanvas Studio document, SWF, or flanvas-swf movie');
	} catch (e) { toast('Could not open ' + file.name + ': ' + e.message); console.error(e); }
}
function pickFile(accept = '.swf,.html,.htm,.json,image/*', fn = openFile) {
	const input = document.createElement('input');
	input.type = 'file'; input.accept = accept;
	input.onchange = () => { if (input.files[0]) fn(input.files[0]); };
	input.click();
}

/* --- welcome / open dialog --- */

function showWelcome(tab = 'start') {
	const dlg = $('#welcome');
	const recent = recentDocs();
	dlg.querySelector('.recent').innerHTML = recent.length ? recent.map(d => `<div class="row"><a href="#" data-open="${escapeHtml(d.id)}">${escapeHtml(d.title)}</a>
		<span class="muted">${new Date(d.at).toLocaleString()}${sharedKey(d.id) ? ' · shared' : ''}</span><button class="mini" data-forget="${escapeHtml(d.id)}" title="Remove from this list">✕</button></div>`).join('') : '<p class="muted">Nothing yet.</p>';
	const group = (g) => `<h4>${escapeHtml(g.group)}</h4><div class="grid">${g.items.map(([t, p, about]) => {
		const code = g.code || p.startsWith('page:');
		return `<a href="#" class="sample${code ? ' code' : ''}" data-sample="${escapeHtml(p)}" data-title="${escapeHtml(t)}"><b>${escapeHtml(t)}</b><span>${escapeHtml(about || p.split('/').pop())}</span>${code ? '<i class="badge">code only</i>' : ''}</a>`;
	}).join('')}</div>`;
	dlg.querySelector('.samples').innerHTML = Object.entries(ERAS).map(([era, e]) =>
		`<section class="era era-${era}"><h3>${escapeHtml(e.title)}</h3><p class="muted hint">${escapeHtml(e.about)}</p>${SAMPLES.filter(g => g.era === era).map(group).join('')}</section>`).join('');
	for (const a of dlg.querySelectorAll('[data-open]')) a.onclick = (e) => { e.preventDefault(); openDoc(a.dataset.open); };
	for (const b of dlg.querySelectorAll('[data-forget]')) b.onclick = () => { forget(b.dataset.forget); showWelcome('recent'); };
	for (const a of dlg.querySelectorAll('[data-sample]')) a.onclick = (e) => { e.preventDefault(); openSample(a.dataset.sample, a.dataset.title); };
	dlg.querySelector('[data-act=new]').onclick = () => newDoc();
	dlg.querySelector('[data-act=ai]').onclick = () => showAi();
	dlg.querySelector('[data-act=open]').onclick = () => pickFile();
	dlg.querySelector('[data-act=close]').hidden = !store.isReady();
	dlg.querySelector('[data-act=close]').onclick = hideWelcome;
	for (const t of dlg.querySelectorAll('[data-tab]')) t.onclick = () => showWelcome(t.dataset.tab);
	for (const t of dlg.querySelectorAll('[data-tab]')) t.classList.toggle('active', t.dataset.tab === tab);
	for (const p of dlg.querySelectorAll('[data-pane]')) p.hidden = p.dataset.pane !== tab && !(tab === 'start' && p.dataset.pane === 'recent');
	if (!dlg.open) dlg.showModal();
}
function hideWelcome() { if ($('#welcome').open) $('#welcome').close(); }
$('#welcome').addEventListener('cancel', (e) => { if (!store.isReady()) e.preventDefault(); });

function showHelp(about) {
	const dlg = $('#help');
	dlg.querySelector('.about').hidden = !about;
	dlg.querySelector('.keys').hidden = !!about;
	dlg.showModal();
}
$('#help [data-act=close]').onclick = () => $('#help').close();

/* ------------------------------------------------------------------------------------------ */
/* sharing                                                                                    */

const SHARED = 'flanvas-studio:shared';
function sharedKeys() { try { return JSON.parse(localStorage.getItem(SHARED)) || {}; } catch (e) { return {}; } }
function sharedKey(id) { return sharedKeys()[id]; }
function rememberKey(id, key) { const k = sharedKeys(); k[id] = key; localStorage.setItem(SHARED, JSON.stringify(k)); }

function shareLink(id, key) { return location.origin + location.pathname + '#room=' + encodeURIComponent(id) + '&key=' + encodeURIComponent(key); }
function share() {
	if (!store.isReady()) return;
	let key = sharedKey(store.docId);
	if (!key) { key = collab.randomKey(); rememberKey(store.docId, key); joinRoom(store.docId, key); setHash({ room: store.docId, key }); }
	const link = shareLink(store.docId, key);
	const dlg = $('#share');
	dlg.querySelector('input.link').value = link;
	dlg.querySelector('input.name').value = collab.me().name;
	dlg.showModal();
	dlg.querySelector('input.link').select();
}
$('#share [data-act=copy]').onclick = async () => {
	const input = $('#share input.link');
	try { await navigator.clipboard.writeText(input.value); toast('Link copied'); } catch (e) { input.select(); document.execCommand('copy'); toast('Link copied'); }
};
$('#share [data-act=close]').onclick = () => $('#share').close();
$('#share input.name').onchange = (e) => { collab.setMyName(e.target.value.trim() || collab.me().name); ui.cursorMoved(null); };
$('#share input.name').onkeydown = (e) => e.stopPropagation();

function joinRoom(id, key) {
	if (room) return;
	room = new collab.Collab(store.ydoc, { id, key }, {
		onPeers: renderPeers,
		onPresence: (peerId, p) => { if (p) stage.remote.set(peerId, p); else stage.remote.delete(peerId); stage.drawOverlay(); },
		onStatus: (t) => { $('#share-status').textContent = t; }
	});
	ui.cursorMoved(null);
}
function renderPeers(list) {
	$('#peers').innerHTML = list.map(p => `<span class="peer" style="background:${escapeHtml(p.color)}" title="${escapeHtml(p.name)}${p.frame !== undefined ? ' · frame ' + (p.frame + 1) : ''}">${escapeHtml((p.name || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2))}</span>`).join('');
}

/* ------------------------------------------------------------------------------------------ */
/* location hash: #doc=ID (this browser) or #room=ID&key=KEY (shared)                         */

function setHash(o) {
	const h = '#' + Object.entries(o).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
	if (location.hash !== h) history.replaceState(null, '', h);
}
async function route() {
	const p = new URLSearchParams(location.hash.slice(1));
	if (p.get('room') && p.get('key')) {
		const id = p.get('room');
		if (store.docId === id && room) return;
		rememberKey(id, p.get('key'));
		hideWelcome();
		await openDoc(id);
		return;
	}
	if (p.get('doc')) { if (store.docId !== p.get('doc')) await openDoc(p.get('doc')); return; }
	if (p.get('sample')) {
		const s = SAMPLES.flatMap(g => g.items).find(([, path]) => path === p.get('sample') || path.endsWith('/' + p.get('sample')));
		if (s) { await openSample(s[1], s[0]); return; }
	}
	showWelcome();
}
addEventListener('hashchange', route);

/* ------------------------------------------------------------------------------------------ */
/* keyboard, drag and drop                                                                    */

addEventListener('keydown', (e) => {
	if (e.target.closest('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]')) return;
	const k = e.key, mod = e.ctrlKey || e.metaKey;
	const handled = () => { e.preventDefault(); e.stopPropagation(); };
	if (k === ' ' && !mod) { stage.spaceDown = true; stage.overlay.style.cursor = 'grab'; handled(); return; }
	if (k === 'F4' && !mod) { panels.toggleAll(); handled(); return; }
	if (!store.isReady()) return;
	if (mod) {
		const l = k.toLowerCase();
		if (l === 'z' && !e.shiftKey) { store.undo && store.undo.undo(); handled(); }
		else if ((l === 'z' && e.shiftKey) || l === 'y') { store.undo && store.undo.redo(); handled(); }
		else if (l === 'c') { actions.copy(false); handled(); }
		else if (l === 'x') { actions.copy(true); handled(); }
		else if (l === 'v') { actions.paste(e.shiftKey); handled(); }
		else if (l === 'd') { actions.duplicate(); handled(); }
		else if (l === 'a') { actions.selectAll(); handled(); }
		else if (l === 's') { saveFile(); handled(); }
		else if (k === 'Enter') { preview(); handled(); }
		else if (k === '=' || k === '+') { zoom('in'); handled(); }
		else if (k === '-') { zoom('out'); handled(); }
		else if (k === '0') { zoom('fit'); handled(); }
		return;
	}
	const step = e.shiftKey ? 10 : 1;
	switch (k) {
		case 'F5': e.shiftKey ? actions.removeFrame() : actions.insertFrame(); handled(); break;
		case 'F6': e.shiftKey ? actions.clearKeyframe() : actions.insertKeyframe(false); handled(); break;
		case 'F7': actions.insertKeyframe(true); handled(); break;
		case 'F8': actions.convertToSymbol(); handled(); break;
		case 'F9': script.focus(); handled(); break;
		case 'Enter': togglePlay(); handled(); break;
		case 'Delete': case 'Backspace': actions.deleteSelection(); handled(); break;
		case 'Escape': if (store.state.selection.length) store.select([]); else ui.exitTimeline(); handled(); break;
		case 'ArrowLeft': case 'ArrowRight': case 'ArrowUp': case 'ArrowDown':
			if (store.state.selection.length) actions.nudge(k === 'ArrowLeft' ? -step : k === 'ArrowRight' ? step : 0, k === 'ArrowUp' ? -step : k === 'ArrowDown' ? step : 0);
			else if (k === 'ArrowLeft' || k === 'ArrowRight') timeline.step(k === 'ArrowLeft' ? -1 : 1);
			handled(); break;
		case ',': timeline.step(-1); handled(); break;
		case '.': timeline.step(1); handled(); break;
		default: {
			const t = TOOLS.find(([, key]) => key.toLowerCase() === k.toLowerCase());
			if (t && !e.altKey) { store.set({ tool: t[0] }); handled(); }
		}
	}
}, true);
addEventListener('keyup', (e) => { if (e.key === ' ') { stage.spaceDown = false; stage.overlay.style.cursor = ''; } });

const stageEl = $('#stage');
stageEl.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; stageEl.classList.add('dropping'); });
stageEl.addEventListener('dragleave', () => stageEl.classList.remove('dropping'));
stageEl.addEventListener('drop', async (e) => {
	e.preventDefault();
	stageEl.classList.remove('dropping');
	const r = stage.overlay.getBoundingClientRect();
	const [x, y] = stage.toLocal(e.clientX - r.left, e.clientY - r.top);
	const charId = e.dataTransfer.getData('text/flanvas-char');
	if (charId && store.isReady()) { actions.placeChar(charId, x, y); return; }
	for (const f of e.dataTransfer.files) {
		if (f.type.startsWith('image/') && store.isReady()) await actions.addImage(f, x, y);
		else await openFile(f);
	}
});
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => { e.preventDefault(); if (!stageEl.contains(e.target)) for (const f of e.dataTransfer.files) openFile(f); });

function toB64(bytes) {
	let s = '';
	for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
	return btoa(s);
}

$('#doc-title').onclick = () => {
	if (!store.isReady()) return;
	const t = prompt('Document title', store.meta.get('title') || 'Untitled');
	if (t) { store.transact(() => store.meta.set('title', t)); ui.titleChanged(); }
};
$('#logo').onclick = () => showWelcome();

/* ------------------------------------------------------------------------------------------ */
/* Claude: the Flanvas MCP server on this computer drives Studio (see claude-link.js)          */

const current = () => store.isReady() ? { id: store.docId, title: store.meta.get('title') || 'Untitled' } : null;
function needDoc() { if (!store.isReady()) throw new Error('No document is open in Studio. Use new_document, or open_document with an id from list_documents.'); }
function writeView(view, what) {
	const plain = M.toPlain(store.ydoc);
	const { doc, notes } = normalize(restoreKept(view, plain));
	store.transact((Y) => M.loadPlain(Y, store.ydoc, doc));
	ui.titleChanged();
	toast('Claude ' + what + '. Ctrl+Z undoes it.', 2500);
	return { document: current(), notes };
}

let captures = 0;
/** Plays the document in a hidden frame that only moves when asked, and takes pictures of it. */
function capture(kind, args) {
	needDoc();
	const doc = M.toPlain(store.ydoc);
	if (doc.meta.page) throw new Error('This document is a code-only page (its script draws everything), so it can\'t be captured frame by frame. Open the preview (Ctrl+Enter) to see it.');
	const html = buildPlayerHtml(doc, { runtime: { links: FLANVAS.href }, preview: true, capture: true });
	return new Promise((resolve, reject) => {
		const f = document.createElement('iframe');
		f.setAttribute('sandbox', 'allow-scripts');
		f.setAttribute('aria-hidden', 'true');
		f.style.cssText = `position:fixed;left:-20000px;top:0;width:${doc.meta.width}px;height:${doc.meta.height}px;border:0;`;
		const id = ++captures, logs = [], events = [];
		const timer = setTimeout(() => done(new Error('The movie did not start within 20 seconds.')), 20000);
		const onMessage = (e) => {
			if (e.source !== f.contentWindow) return;
			const d = e.data || {};
			if (d.flanvasStudio === 'log') { if (logs.length < 200) logs.push(d.kind + ': ' + String(d.text).slice(0, 500)); }
			else if (d.flanvas && d.flanvas.type === 'event') { if (events.length < 200) events.push({ name: d.flanvas.name, data: d.flanvas.data }); }
			else if (d.flanvasStudio === 'failed') done(new Error('The movie failed to start: ' + d.error));
			else if (d.flanvasStudio === 'ready') f.contentWindow.postMessage(Object.assign({}, args, { flanvasStudio: kind, id }), '*');
			else if (d.flanvasStudio === 'reply' && d.id === id) done(d.ok ? null : new Error(d.error), d);
		};
		function done(err, d) {
			clearTimeout(timer);
			removeEventListener('message', onMessage);
			f.remove();
			if (err) reject(err);
			else resolve({ image: d.image.replace(/^data:image\/png;base64,/, ''), frames: d.frames, logs, events });
		}
		addEventListener('message', onMessage);
		f.srcdoc = html;
		document.body.appendChild(f);
	});
}

const claudeCommands = {
	status: () => ({ document: current(), timeline: store.state.timeline, frame: store.state.frame, url: location.origin + location.pathname }),
	list_documents: () => recentDocs().map(d => ({ id: d.id, title: d.title, lastOpened: new Date(d.at).toISOString(), shared: !!sharedKey(d.id) })),
	open_document: async ({ id }) => {
		if (!recentDocs().some(d => d.id === id)) throw new Error('No document "' + id + '" in this browser. list_documents shows them.');
		await openDoc(id);
		return { document: current() };
	},
	new_document: async ({ document: d }) => {
		const { doc, notes } = normalize(d);
		await newDoc(doc);
		toast('Claude made “' + (doc.meta.title || 'Untitled') + '”.', 2500);
		return { document: current(), notes };
	},
	get_document: ({ include_shapes = true }) => { needDoc(); return toAuthor(M.toPlain(store.ydoc), { shapes: include_shapes !== false }); },
	replace_document: async ({ document: d }) => {
		if (!store.isReady()) return claudeCommands.new_document({ document: d });
		return writeView(JSON.parse(JSON.stringify(d)), 'changed the document');
	},
	edit_document: ({ ops }) => {
		needDoc();
		const view = applyOps(toAuthor(M.toPlain(store.ydoc)), ops);
		return writeView(view, 'made ' + ops.length + ' edit' + (ops.length === 1 ? '' : 's'));
	},
	render: ({ frames, mode = 'playback', scale = 1 }) => {
		needDoc();
		const list = (Array.isArray(frames) && frames.length ? frames : [store.state.timeline === 'main' ? store.state.frame : 0]).map(Number);
		if (list.length > 16 || list.some(n => !Number.isInteger(n) || n < 0 || n > 100000)) throw new Error('frames: up to 16 whole numbers from 0');
		return capture('capture', { frames: list, mode: mode === 'timeline' ? 'timeline' : 'playback', scale });
	},
	run: ({ seconds = 3, scale = 1 }) => {
		needDoc();
		const n = Math.max(1, Math.min(1200, Math.round((+seconds || 3) * (store.meta.get('fps') || 24))));
		return capture('run', { frames: n, scale });
	},
	show_frame: ({ frame = 0 }) => { needDoc(); if (store.state.timeline !== 'main') ui.exitTimeline('main'); store.set({ frame: Math.max(0, frame | 0), selection: [] }); return { frame: store.state.frame }; },
	save: () => {
		needDoc();
		return { name: slug() + '.flanvas.json', text: JSON.stringify({ format: M.FORMAT, formatVersion: M.FORMAT_VERSION, document: M.toPlain(store.ydoc) }, null, 1) };
	},
	export: ({ kind = 'web' }) => { needDoc(); return kind === 'code' ? buildCodeExport() : buildExport(kind === 'app'); },
	export_media: async ({ format = 'gif', options = {} }) => {
		needDoc();
		toast('Claude is exporting ' + format.toUpperCase() + '…', 2500);
		const r = await exportMedia(M.toPlain(store.ydoc), Object.assign({}, options, { format }), { runtime: FLANVAS.href });
		toast('Claude exported ' + r.name + ' (' + sizeText(r.bytes.length) + ').', 3000);
		return { name: r.name, mime: r.mime, info: r.info, base64: toB64(r.bytes) };
	},
	open_json: async ({ json, title }) => { await openWritten(json, title); return { document: current() }; }
};

const CLAUDE_TEXT = {
	off: 'Not connected.',
	connecting: 'Looking for Claude on this computer…',
	waiting: 'Waiting for Claude. Start Claude with the Flanvas MCP server (setup below); Studio keeps trying while this page is open.',
	connected: 'Connected to Claude.',
	replaced: 'Claude is now working with another Studio tab.',
	permission: 'Your browser is asking whether this page may connect to apps on your computer (look at the top of the window, by the address bar). Choose Allow so Claude can connect.',
	blocked: 'Your browser is blocking this page from connecting to apps on your computer. Click the icon at the left of the address bar, allow "Local network access" (or "Apps on device"), then press Connect.',
	unsupported: 'This browser doesn\'t let web pages connect to apps on your computer (Firefox and Safari don\'t), so Claude can\'t reach Studio here. Open this page in Chrome, Edge or Brave; your link is ' + location.href + '.'
};
const claude = new ClaudeLink(claudeCommands, current, (state, info) => {
	const dlg = $('#claude'), chip = $('#claude-chip');
	chip.hidden = state === 'off';
	chip.className = 'claude-' + state;
	chip.title = CLAUDE_TEXT[state];
	dlg.querySelector('.state').textContent = CLAUDE_TEXT[state] + (state === 'connected' && info && info.dir ? ' Files Claude saves go to ' + info.dir + '.' : '');
	dlg.querySelector('.status-line').className = 'status-line claude-' + state;
	dlg.querySelector('[data-act=connect]').hidden = !['off', 'replaced', 'blocked', 'unsupported'].includes(state);
	dlg.querySelector('[data-act=disconnect]').hidden = ['off', 'replaced', 'blocked', 'unsupported'].includes(state);
	// say so once per tab: reconnecting (a new Claude session, a restarted server) stays quiet
	if (state === 'connected' && !claudeSeen('connected')) toast('Claude is connected to Studio.', 2500);
	if ((state === 'permission' || state === 'blocked' || state === 'unsupported') && !claudeSeen('dialog')) showClaude();
});
function claudeSeen(what) {
	const key = 'flanvas-studio:claude-' + what;
	if (sessionStorage.getItem(key)) return true;
	sessionStorage.setItem(key, '1');
	return false;
}
function showClaude() { if (!$('#claude').open) $('#claude').showModal(); }
$('#claude [data-act=close]').onclick = () => $('#claude').close();
$('#claude [data-act=connect]').onclick = () => claude.start();
$('#claude [data-act=disconnect]').onclick = () => claude.stop();
$('#claude-chip').onclick = () => showClaude();
store.on('docready', () => claude.docChanged());
{
	const port = ClaudeLink.remembered();
	if (port) claude.start(port);
}

document.body.classList.remove('loading');
route();
