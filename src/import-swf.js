/**
 * Turns a parsed SWF (FlanvasSWF.parse output) into a plain Flanvas Studio document.
 *
 * Shapes, bitmaps, fonts, text, buttons and sounds stay as library characters. Each movie clip
 * becomes a symbol with its own timeline; every depth on a timeline becomes a layer, and a
 * keyframe starts wherever what's at that depth changes. Frame labels, sounds and compiled
 * ActionScript go on an "Actions" layer (the scripts keep running; they can't be edited).
 */
import { uid, plainLayer, plainKeyframe } from './model.js';

/** @param P the FlanvasSWF parser module (for serialize) */
export function importSwf(movie, P, title = 'Imported movie') {
	const data = JSON.parse(P.serialize(movie)); // binary data as {$b64}
	const doc = {
		meta: {
			title, width: data.width, height: data.height, fps: data.frameRate,
			background: data.backgroundColor || [255, 255, 255], swfVersion: data.swfVersion,
			offsetX: data.x || 0, offsetY: data.y || 0,
			initActions: data.initActions || [], importWarnings: data.warnings || []
		},
		chars: {},
		timelines: {}
	};
	const linkage = {};
	for (const [name, id] of Object.entries(data.symbols || {})) linkage[id] = name;
	for (const [id, ch] of Object.entries(data.characters)) {
		if (ch.type === 'sprite') {
			doc.chars[id] = { type: 'symbol', kind: 'movieclip', name: linkage[id] || 'Symbol ' + id, linkage: linkage[id] };
			doc.timelines[id] = convertTimeline(ch.frames, ch.frameCount || ch.frames.length);
		} else {
			doc.chars[id] = linkage[id] ? Object.assign({}, ch, { linkage: linkage[id] }) : ch;
			if (!doc.chars[id].name) doc.chars[id].name = defaultName(ch, id);
		}
	}
	const main = data.timeline.frames;
	if (data.sceneLabels) for (const [frame, name] of data.sceneLabels) if (main[frame - 1] && !main[frame - 1].label) main[frame - 1].label = name;
	doc.timelines.main = convertTimeline(main, data.frameCount || main.length);
	return doc;
}

function defaultName(ch, id) {
	const kind = { shape: 'Shape', morph: 'Shape tween', bitmap: 'Bitmap', font: 'Font', text: 'Text', edittext: 'Text field', button: 'Button', sound: 'Sound' }[ch.type] || ch.type;
	return kind + ' ' + id;
}

const PROPS = ['matrix', 'cxform', 'name', 'filters', 'blend', 'visible', 'ratio', 'clipDepth', 'clipActions'];

function convertTimeline(frames, count) {
	count = Math.max(1, count || frames.length);
	// replay the placement ops
	const state = new Map();
	const snapshots = [];
	for (let f = 0; f < count; ++f) {
		const fr = frames[f] || {};
		for (const op of fr.ops || []) {
			if (op.op === 'remove') { state.delete(op.depth); continue; }
			let rec = state.get(op.depth);
			if (!op.move || !rec) {
				if (op.id === undefined || op.id === null) continue;
				rec = { id: op.id, placeFrame: f };
			} else {
				rec = Object.assign({}, rec);
				if (op.id !== undefined && op.id !== null && op.id !== rec.id) { rec.id = op.id; rec.placeFrame = f; }
			}
			for (const k of PROPS) if (op[k] !== undefined) rec[k] = op[k];
			state.set(op.depth, rec);
		}
		snapshots.push(new Map(state));
	}
	const depths = new Set();
	for (const s of snapshots) for (const d of s.keys()) depths.add(d);
	const sorted = Array.from(depths).sort((a, b) => b - a); // top first

	const layers = [];
	const byDepth = new Map();
	for (const depth of sorted) {
		const keyframes = [];
		let last = null;
		for (let f = 0; f < count; ++f) {
			const rec = snapshots[f].get(depth);
			const key = rec ? JSON.stringify(rec) : '';
			if (f === 0 || key !== last) {
				const elements = {};
				if (rec) {
					const e = { id: 'd' + depth + '_' + rec.placeFrame, char: String(rec.id), z: 0, matrix: rec.matrix || [1, 0, 0, 1, 0, 0] };
					for (const k of PROPS) if (k !== 'matrix' && k !== 'clipDepth' && rec[k] !== undefined) e[k] = rec[k];
					elements[e.id] = e;
				}
				keyframes.push(plainKeyframe(f, elements));
				last = key;
			}
		}
		let name = 'Depth ' + depth, clipDepth = 0;
		for (const s of snapshots) {
			const rec = s.get(depth);
			if (rec && rec.name) name = rec.name;
			if (rec && rec.clipDepth) clipDepth = Math.max(clipDepth, rec.clipDepth);
		}
		const layer = plainLayer(name, count, keyframes);
		layer.depth = depth;
		if (clipDepth) { layer.type = 'mask'; layer.clipDepth = clipDepth; }
		layers.push(layer);
		byDepth.set(depth, layer);
	}
	// a mask sits above the layers it masks (as in Flash), which are the depths it clips
	for (const mask of layers.filter(l => l.type === 'mask')) {
		const masked = layers.filter(l => l.depth > mask.depth && l.depth <= mask.clipDepth);
		mask.maskCount = masked.length;
		if (!masked.length) continue;
		layers.splice(layers.indexOf(mask), 1);
		const top = Math.min(...masked.map(l => layers.indexOf(l)));
		layers.splice(top, 0, mask);
	}
	for (const l of layers) { delete l.depth; delete l.clipDepth; }

	// labels, sounds and scripts
	const actionFrames = [];
	for (let f = 0; f < count; ++f) {
		const fr = frames[f] || {};
		if (fr.label || (fr.actions && fr.actions.length) || (fr.sounds && fr.sounds.length)) actionFrames.push(f);
	}
	if (actionFrames.length) {
		const keyframes = [];
		if (actionFrames[0] !== 0) keyframes.push(plainKeyframe(0));
		for (const f of actionFrames) {
			const fr = frames[f];
			const k = plainKeyframe(f);
			if (fr.label) k.label = fr.label;
			if (fr.actions && fr.actions.length) k.actions = fr.actions;
			if (fr.sounds && fr.sounds.length) k.sounds = fr.sounds;
			keyframes.push(k);
		}
		layers.unshift(Object.assign(plainLayer('Actions', count, keyframes), { id: uid('L') }));
	}
	if (!layers.length) layers.push(plainLayer('Layer 1', count));
	return { layers };
}
