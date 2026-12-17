/**
 * The Flanvas Studio document, stored in a Yjs doc so several people can edit it at once.
 *
 *   doc (Y.Map)
 *     meta       Y.Map   width, height, fps, background [r,g,b], title, swfVersion, page, initActions
 *     chars      Y.Map   id -> character (plain JSON, replaced as a whole when edited)
 *                        shapes, bitmaps, fonts, text and buttons use the flanvas-swf format;
 *                        editor symbols are {type: 'symbol', kind, name, linkage}
 *     timelines  Y.Map   'main' or a symbol id -> Y.Map {layers: Y.Array}
 *       layer      Y.Map   id, name, type ('normal' | 'mask' | 'guide'), maskCount, visible, locked,
 *                          frames (length), keyframes: Y.Array (sorted by frame)
 *         keyframe Y.Map   id, frame (0-based), tween ('none' | 'motion' | 'shape'), ease (-100..100),
 *                          label, script (Y.Text, JavaScript), actions (imported AVM1, read-only),
 *                          sounds, elements: Y.Map id -> element
 *           element        {id, char, z, matrix: [a, b, c, d, tx, ty], cxform?, name?, filters?,
 *                           blend?, visible?, ratio?, clipActions?}
 *
 * Binary data inside characters is kept in the flanvas-swf JSON form ({$b64: "..."}); compile()
 * output goes through FlanvasSWF.revive() before it is played.
 *
 * Plain JSON (doc.toJSON()) has the same shape with Y types turned into objects and strings,
 * and is what compile() and the importers work with.
 */

export const FORMAT = 'flanvas-studio';
export const FORMAT_VERSION = 1;
export const LOCAL = 'local'; // transaction origin for this user's edits (undo tracks these)

let counter = 0;
export function uid(prefix = '') {
	return prefix + Math.random().toString(36).slice(2, 8) + (counter++).toString(36);
}

export const IDENTITY = [1, 0, 0, 1, 0, 0];

export function emptyPlain({ width = 550, height = 400, fps = 24, background = [255, 255, 255], title = 'Untitled' } = {}) {
	return {
		meta: { width, height, fps, background, title },
		chars: {},
		timelines: { main: { layers: [plainLayer('Layer 1', 1)] } }
	};
}

export function plainLayer(name, frames = 1, keyframes) {
	return {
		id: uid('L'), name, type: 'normal', visible: true, locked: false, frames,
		keyframes: keyframes || [plainKeyframe(0)]
	};
}

export function plainKeyframe(frame, elements = {}) {
	return { id: uid('K'), frame, tween: 'none', ease: 0, label: '', script: '', elements };
}

/* --- plain JSON <-> Yjs --- */

function toYKeyframe(Y, k) {
	const m = new Y.Map();
	for (const [key, v] of Object.entries(k)) {
		if (key === 'script') m.set('script', new Y.Text(v || ''));
		else if (key === 'elements') {
			const els = new Y.Map();
			for (const [id, e] of Object.entries(v || {})) els.set(id, e);
			m.set('elements', els);
		} else m.set(key, v);
	}
	// (has() doesn't see values set on a Y.Map that isn't in a document yet)
	if (!('script' in k)) m.set('script', new Y.Text(''));
	if (!('elements' in k)) m.set('elements', new Y.Map());
	return m;
}

export function toYLayer(Y, l) {
	const m = new Y.Map();
	for (const [key, v] of Object.entries(l)) {
		if (key === 'keyframes') {
			const arr = new Y.Array();
			arr.push(v.map(k => toYKeyframe(Y, k)));
			m.set('keyframes', arr);
		} else m.set(key, v);
	}
	return m;
}

export function toYTimeline(Y, tl) {
	const m = new Y.Map();
	const layers = new Y.Array();
	layers.push(tl.layers.map(l => toYLayer(Y, l)));
	m.set('layers', layers);
	return m;
}

/** Replaces the contents of a Yjs doc with a plain document. */
export function loadPlain(Y, ydoc, plain, origin = LOCAL) {
	const root = ydoc.getMap('doc');
	ydoc.transact(() => {
		for (const k of Array.from(root.keys())) root.delete(k);
		const meta = new Y.Map();
		for (const [k, v] of Object.entries(plain.meta)) meta.set(k, v);
		root.set('meta', meta);
		const chars = new Y.Map();
		for (const [id, ch] of Object.entries(plain.chars)) chars.set(id, ch);
		root.set('chars', chars);
		const tls = new Y.Map();
		for (const [id, tl] of Object.entries(plain.timelines)) tls.set(id, toYTimeline(Y, tl));
		root.set('timelines', tls);
		root.set('format', FORMAT);
		root.set('formatVersion', FORMAT_VERSION);
	}, origin);
	return root;
}

export function isReady(ydoc) { return ydoc.getMap('doc').has('timelines'); }

export function toPlain(ydoc) { return ydoc.getMap('doc').toJSON(); }

/* --- helpers on the Yjs structure --- */

export function getTimeline(ydoc, id) { return ydoc.getMap('doc').get('timelines').get(id); }
export function getLayers(ydoc, tlId) { return getTimeline(ydoc, tlId).get('layers'); }
export function findLayer(ydoc, tlId, layerId) {
	const layers = getLayers(ydoc, tlId);
	for (let i = 0; i < layers.length; ++i) if (layers.get(i).get('id') === layerId) return { layer: layers.get(i), index: i };
	return null;
}

/** The keyframe that is showing at a frame (the last one at or before it). */
export function activeKeyframe(layer, frame) {
	const kfs = layer.get('keyframes');
	let found = null, index = -1;
	for (let i = 0; i < kfs.length; ++i) {
		const k = kfs.get(i);
		if (k.get('frame') <= frame) { found = k; index = i; } else break;
	}
	return found ? { kf: found, index } : null;
}

export function keyframeAt(layer, frame) {
	const a = activeKeyframe(layer, frame);
	return a && a.kf.get('frame') === frame ? a : null;
}

function insertSorted(Y, layer, kf) {
	const kfs = layer.get('keyframes');
	let i = 0;
	while (i < kfs.length && kfs.get(i).get('frame') < kf.frame) i++;
	kfs.insert(i, [toYKeyframe(Y, kf)]);
	return kfs.get(i);
}

export function timelineLength(tl) {
	let n = 1;
	const layers = tl.get ? tl.get('layers').toArray() : tl.layers;
	for (const l of layers) n = Math.max(n, l.get ? l.get('frames') : l.frames);
	return n;
}

/* --- timeline edits (call inside a transaction) --- */

function ensureFrames(layer, frame) { if (layer.get('frames') <= frame) layer.set('frames', frame + 1); }

/** F5: insert a frame (or extend the layer to this frame). */
export function insertFrame(Y, layer, frame) {
	if (frame >= layer.get('frames')) { ensureFrames(layer, frame); return; }
	const kfs = layer.get('keyframes');
	for (let i = 0; i < kfs.length; ++i) { const k = kfs.get(i); if (k.get('frame') > frame) k.set('frame', k.get('frame') + 1); }
	layer.set('frames', layer.get('frames') + 1);
}

/** Shift+F5: remove a frame. */
export function removeFrame(Y, layer, frame) {
	const frames = layer.get('frames');
	if (frame >= frames || frames <= 1) return;
	const kfs = layer.get('keyframes');
	const at = keyframeAt(layer, frame);
	const nextStart = (() => { for (let i = 0; i < kfs.length; ++i) if (kfs.get(i).get('frame') > frame) return kfs.get(i).get('frame'); return frames; })();
	if (at && nextStart === frame + 1) kfs.delete(at.index, 1); // a one-frame span disappears
	for (let i = 0; i < kfs.length; ++i) { const k = kfs.get(i); if (k.get('frame') > frame) k.set('frame', k.get('frame') - 1); }
	if (kfs.length && kfs.get(0).get('frame') !== 0) kfs.get(0).set('frame', 0);
	layer.set('frames', frames - 1);
}

function copyElements(kf) {
	const out = {};
	if (kf) for (const [id, e] of kf.get('elements').entries()) out[id] = JSON.parse(JSON.stringify(e));
	return out;
}

/** F6 (keep content) or F7 (blank): add a keyframe. */
export function insertKeyframe(Y, layer, frame, blank = false) {
	if (keyframeAt(layer, frame)) return keyframeAt(layer, frame).kf;
	ensureFrames(layer, frame);
	const prev = activeKeyframe(layer, frame);
	return insertSorted(Y, layer, plainKeyframe(frame, blank ? {} : copyElements(prev && prev.kf)));
}

/** Shift+F6: turn a keyframe back into a plain frame. */
export function clearKeyframe(Y, layer, frame) {
	const at = keyframeAt(layer, frame);
	if (at && frame > 0) layer.get('keyframes').delete(at.index, 1);
}

/** The keyframe to edit at a frame, extending the layer if the frame is past its end. */
export function editableKeyframe(Y, layer, frame) {
	ensureFrames(layer, frame);
	return activeKeyframe(layer, frame).kf;
}

export function addLayer(Y, ydoc, tlId, name, index = 0) {
	const layers = getLayers(ydoc, tlId);
	const len = timelineLength(getTimeline(ydoc, tlId));
	const l = toYLayer(Y, plainLayer(name, len));
	layers.insert(index, [l]);
	return l;
}

export function nextZ(kf) {
	let z = 0;
	for (const e of kf.get('elements').values()) z = Math.max(z, (e.z || 0) + 1);
	return z;
}

export function setElement(kf, e) { kf.get('elements').set(e.id, e); }
