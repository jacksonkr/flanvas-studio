/**
 * Editor state: the shared Yjs document plus this user's view of it (what timeline is being
 * edited, the playhead, the selection, the tool and colors). Views subscribe with on().
 */
import { Y, IndexeddbPersistence } from '../../vendor/collab-libs.js';
import * as M from '../model.js';

export class Store {
	constructor() {
		this.listeners = new Map();
		this.state = {
			timeline: 'main', frame: 0, layerId: null, selection: [], tool: 'select',
			fill: '#3a86ff', fillOn: true, stroke: '#1d1d1f', strokeOn: true, strokeWidth: 2,
			zoom: 1, playing: false
		};
		this.ydoc = null;
	}

	on(event, fn) {
		if (!this.listeners.has(event)) this.listeners.set(event, new Set());
		this.listeners.get(event).add(fn);
		return () => this.listeners.get(event).delete(fn);
	}
	emit(event, data) { for (const fn of this.listeners.get(event) || []) fn(data); }

	set(patch) {
		Object.assign(this.state, patch);
		this.emit('state', patch);
	}

	/** Opens (or creates) the document with this id, stored in this browser. */
	async open(docId, initial) {
		if (this.persistence) { await this.persistence.destroy(); this.persistence = null; }
		if (this.ydoc) this.ydoc.destroy();
		this.docId = docId;
		const ydoc = this.ydoc = new Y.Doc();
		this.persistence = new IndexeddbPersistence('flanvas-studio:' + docId, ydoc);
		await this.persistence.whenSynced;
		if (initial) M.loadPlain(Y, ydoc, initial, 'import');
		this.undo = null;
		ydoc.on('update', (u, origin) => {
			if (this.isReady()) {
				// someone else may have deleted the symbol or layer this user is working in
				if (!this.timelines.get(this.state.timeline)) { this.state.path = []; Object.assign(this.state, { timeline: 'main', frame: 0, selection: [] }); }
				if (!this.layer()) { this.state.layerId = null; this.ensureLayer(); this.set({ timeline: this.state.timeline, layerId: this.state.layerId }); }
			}
			this.emit('docchange', { origin });
		});
		if (M.isReady(ydoc)) this.ready();
		else {
			// a shared document arriving from peers
			const wait = () => { if (M.isReady(ydoc)) { ydoc.off('update', wait); this.ready(); } };
			ydoc.on('update', wait);
		}
		return ydoc;
	}

	ready() {
		const root = this.ydoc.getMap('doc');
		this.undo = new Y.UndoManager([root], { trackedOrigins: new Set([M.LOCAL]), captureTimeout: 400 });
		this.undo.on('stack-item-added', () => this.emit('undo'));
		this.undo.on('stack-item-popped', () => this.emit('undo'));
		Object.assign(this.state, { timeline: 'main', frame: 0, selection: [], layerId: null });
		this.ensureLayer();
		this.set({ timeline: 'main', layerId: this.state.layerId });
		remember(this.docId, this.meta.get('title'));
		this.emit('docready');
	}

	get Y() { return Y; }
	get root() { return this.ydoc.getMap('doc'); }
	get meta() { return this.root.get('meta'); }
	get chars() { return this.root.get('chars'); }
	get timelines() { return this.root.get('timelines'); }
	get timeline() { return this.timelines.get(this.state.timeline) || this.timelines.get('main'); }
	get layers() { return this.timeline.get('layers'); }
	isReady() { return this.ydoc && M.isReady(this.ydoc); }

	/** Runs edits as one undoable step. */
	transact(fn) { let r; this.ydoc.transact(() => { r = fn(Y); }, M.LOCAL); return r; }

	layer(id = this.state.layerId) {
		const layers = this.layers;
		for (let i = 0; i < layers.length; ++i) if (layers.get(i).get('id') === id) return layers.get(i);
		return null;
	}
	ensureLayer() {
		if (!this.isReady()) return;
		const layers = this.layers;
		if (!this.layer() && layers.length) {
			const usable = layers.toArray().find(l => !l.get('locked') && l.get('type') !== 'mask') || layers.get(0);
			this.state.layerId = usable.get('id');
		}
	}

	/** Elements showing at the playhead: [{layer, kf, element}] (bottom layer first). */
	visibleElements() {
		const out = [];
		const layers = this.layers.toArray().reverse();
		for (const layer of layers) {
			if (!layer.get('visible') || this.state.frame >= layer.get('frames')) continue;
			const a = M.activeKeyframe(layer, this.state.frame);
			if (!a) continue;
			for (const e of a.kf.get('elements').values()) out.push({ layer, kf: a.kf, element: e });
		}
		return out;
	}

	select(ids) { this.set({ selection: ids }); }
}

/* --- documents this browser knows about --- */

const RECENT = 'flanvas-studio:recent';
export function recentDocs() {
	try { return JSON.parse(localStorage.getItem(RECENT)) || []; } catch (e) { return []; }
}
export function remember(id, title) {
	const list = recentDocs().filter(d => d.id !== id);
	list.unshift({ id, title: title || 'Untitled', at: Date.now() });
	localStorage.setItem(RECENT, JSON.stringify(list.slice(0, 30)));
}
export function forget(id) {
	localStorage.setItem(RECENT, JSON.stringify(recentDocs().filter(d => d.id !== id)));
}
