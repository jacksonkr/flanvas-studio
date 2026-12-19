/**
 * Exports a document as media: animated GIF, video (MP4 / WebM), PNG sequence, sprite sheet,
 * or a still PNG / JPEG.
 *
 * Frames come from the movie playing in a hidden player (player-html.js, capture mode) that
 * only moves when asked, drawn at the export size, with frame scripts running as they would
 * for a viewer. exportMedia(doc, options, {runtime, onProgress, signal}) returns
 * {name, bytes, mime, info}.
 */
import { buildPlayerHtml } from '../player-html.js';
import { GifEncoder, ColorHistogram, delays } from './gif.js';
import { zip } from './zip.js';
import { toLottie } from '../lottie.js';

export const FORMATS = {
	lottie: { label: 'Lottie (plays natively on iOS, Android, web)', ext: 'json', mime: 'application/json' },
	gif: { label: 'Animated GIF', ext: 'gif', mime: 'image/gif' },
	mp4: { label: 'Video: MP4 (H.264)', ext: 'mp4', mime: 'video/mp4' },
	webm: { label: 'Video: WebM (VP9)', ext: 'webm', mime: 'video/webm' },
	'png-sequence': { label: 'PNG sequence (.zip)', ext: 'zip', mime: 'application/zip' },
	'sprite-sheet': { label: 'Sprite sheet: PNG + JSON (.zip)', ext: 'zip', mime: 'application/zip' },
	png: { label: 'Image: PNG', ext: 'png', mime: 'image/png' },
	jpeg: { label: 'Image: JPEG', ext: 'jpg', mime: 'image/jpeg' }
};
export const STILL = new Set(['png', 'jpeg']);

export const DEFAULTS = {
	format: 'gif',
	scale: 1, width: null, height: null,
	from: 0, to: null, fps: null, loops: 1, frame: 0,
	background: 'movie', // 'movie' | 'transparent' | '#rrggbb'
	// GIF (Flash's GIF publish settings)
	playback: 'animated', loop: 0, palette: 'adaptive', colors: 256, shared: false, customPalette: null,
	dither: 'diffusion', ditherSolids: true, threshold: 128, matte: null, interlace: false,
	optimizeColors: true, optimizeFrames: true, removeGradients: false,
	// video
	quality: 'high', // 'standard' | 'high' | 'max'
	// JPEG
	jpegQuality: 0.92,
	// sprite sheet
	columns: 0, padding: 2
};

export async function exportMedia(doc, options, { runtime, onProgress = () => {}, signal } = {}) {
	const o = Object.assign({}, DEFAULTS, options);
	const fmt = FORMATS[o.format];
	if (!fmt) throw new Error('Unknown format "' + o.format + '"; use one of ' + Object.keys(FORMATS).join(', '));
	if (doc.meta.page) throw new Error('This document is a code-only page (its script draws everything), so it can only be exported as HTML.');
	if (o.removeGradients) doc = withoutGradients(doc);
	if (o.format === 'lottie') return lottieExport(doc, o, onProgress);
	const W0 = doc.meta.width, H0 = doc.meta.height, movieFps = doc.meta.fps || 24;
	let w = +o.width || 0, h = +o.height || 0;
	if (!w && !h) { w = W0 * (+o.scale || 1); h = H0 * (+o.scale || 1); }
	else if (!h) h = w * H0 / W0;
	else if (!w) w = h * W0 / H0;
	w = Math.max(1, Math.min(8192, Math.round(w))); h = Math.max(1, Math.min(8192, Math.round(h)));
	if (o.format === 'mp4' || o.format === 'webm') { w -= w % 2; h -= h % 2; w = Math.max(2, w); h = Math.max(2, h); }
	const transparent = o.background === 'transparent' && o.format !== 'mp4' && o.format !== 'jpeg';
	const color = /^#[0-9a-f]{6}$/i.test(o.background) ? parseInt(o.background.slice(1), 16) : undefined;
	const bg = color !== undefined ? color : rgbInt(doc.meta.background);
	const slug = (doc.meta.title || 'movie').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'movie';
	const total = timelineLength(doc);

	// which movie frames to take
	const from = Math.max(0, Math.min(total - 1, o.from | 0));
	const to = Math.max(from, Math.min(total - 1, o.to === null || o.to === undefined || o.to === '' ? total - 1 : o.to | 0));
	let fps = +o.fps || movieFps;
	if (o.format === 'gif') fps = Math.min(fps, 50); // browsers slow down GIFs faster than 50 fps
	const loops = o.format === 'mp4' || o.format === 'webm' ? Math.max(1, Math.min(100, o.loops | 0 || 1)) : 1;
	const span = to - from + 1;
	const perLoop = Math.max(1, Math.round(span * fps / movieFps));
	let frames = [];
	if (STILL.has(o.format) || (o.format === 'gif' && o.playback === 'static')) frames = [Math.max(0, Math.min(total - 1, o.frame | 0))];
	else for (let l = 0; l < loops; ++l) for (let k = 0; k < perLoop; ++k) frames.push(l * total + from + Math.min(span - 1, Math.floor(k * movieFps / fps + 1e-9)));

	const open = () => openFrames(doc, { runtime, width: w, height: h, transparent, color });
	const step = (i, n, what) => { if (signal && signal.aborted) throw new DOMException('Export cancelled', 'AbortError'); onProgress(i / n, what); };
	const info = { width: w, height: h, frames: frames.length, fps: STILL.has(o.format) ? null : fps, seconds: STILL.has(o.format) ? null : round2(frames.length / fps) };
	let bytes, name = slug + '.' + fmt.ext;

	if (o.format === 'gif') {
		const gifTransparent = o.background === 'transparent';
		const enc = new GifEncoder({
			width: w, height: h, palette: o.palette, colors: o.colors, customPalette: o.customPalette, dither: o.dither, ditherSolids: o.ditherSolids,
			transparent: gifTransparent, threshold: o.threshold, matte: hexRgb(o.matte) || intRgb(bg), interlace: o.interlace,
			optimizeColors: o.optimizeColors, optimizeFrames: o.optimizeFrames, loop: frames.length > 1 ? o.loop | 0 : 1
		});
		if (o.shared && frames.length > 1 && (o.palette === 'adaptive' || o.palette === 'websnap')) { // one palette made from every frame
			const hist = new ColorHistogram(), src = await open();
			try {
				for (let i = 0; i < frames.length; ++i) { step(i, frames.length * 2, 'Reading colors'); const f = await src.frame(frames[i]); hist.add(f.data, opaque(f.data, gifTransparent ? o.threshold : 0)); }
			} finally { src.close(); }
			enc.setPalette(hist.palette(gifTransparent || o.optimizeFrames ? Math.max(2, o.colors - 1) : o.colors));
		} // web and custom palettes are always one shared palette
		const d = delays(frames.length, fps);
		const src = await open();
		const base = o.shared && frames.length > 1 ? frames.length : 0, n = base + frames.length;
		try {
			for (let i = 0; i < frames.length; ++i) { step(base + i, n, 'Encoding frames'); enc.addFrame((await src.frame(frames[i])).data, d[i]); await idle(); }
		} finally { src.close(); }
		bytes = enc.finish();
	} else if (o.format === 'mp4' || o.format === 'webm') {
		bytes = await encodeVideo(o, { w, h, fps, frames, transparent, open, step });
	} else if (o.format === 'png' || o.format === 'jpeg') {
		const src = await open();
		try { step(0, 1, 'Drawing'); bytes = await imageBytes(await src.frame(frames[0]), fmt.mime, o.jpegQuality, o.format === 'jpeg' ? bg : null); } finally { src.close(); }
		if (frames[0]) name = slug + '-frame' + (frames[0] + 1) + '.' + fmt.ext;
	} else {
		const src = await open(), images = [];
		try {
			for (let i = 0; i < frames.length; ++i) { step(i, frames.length, 'Drawing frames'); images.push(await src.frame(frames[i])); }
		} finally { src.close(); }
		const pad = String(frames.length).length < 4 ? 4 : String(frames.length).length;
		const frameName = (i) => slug + '_' + String(i).padStart(pad, '0') + '.png';
		if (o.format === 'png-sequence') {
			const files = [];
			for (let i = 0; i < images.length; ++i) { step(i, images.length, 'Compressing PNGs'); files.push({ name: slug + '/' + frameName(i + 1), data: await imageBytes(images[i], 'image/png') }); }
			bytes = zip(files);
		} else {
			const sheet = await spriteSheet(images, { slug, frameName, fps, columns: o.columns | 0, padding: Math.max(0, o.padding | 0), labels: labelRanges(doc, frames, total), step });
			bytes = zip([{ name: slug + '.png', data: sheet.png }, { name: slug + '.json', data: JSON.stringify(sheet.json, null, 1) }]);
			Object.assign(info, { sheet: sheet.json.meta.size, animations: Object.keys(sheet.json.animations) });
		}
	}
	onProgress(1, 'Done');
	info.bytes = bytes.length;
	return { name, bytes, mime: fmt.mime, info };
}

/** Lottie: vectors at any size, so no frames to draw; the warnings say what was left out. */
function lottieExport(doc, o, onProgress) {
	onProgress(0, 'Converting');
	if (/^#[0-9a-f]{6}$/i.test(o.background)) doc = Object.assign({}, doc, { meta: Object.assign({}, doc.meta, { background: hexRgb(o.background) }) });
	const r = toLottie(doc, { background: o.background !== 'transparent' });
	const bytes = new TextEncoder().encode(JSON.stringify(r.json));
	const slug = (doc.meta.title || 'movie').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'movie';
	onProgress(1, 'Done');
	return { name: slug + '.json', bytes, mime: 'application/json', json: r.json, info: Object.assign(r.info, { markers: r.markers, warnings: r.warnings, bytes: bytes.length }) };
}

/* --- the hidden player --- */

let seq = 0;
/** The movie in a hidden player that hands out frames, in order, at width x height. */
export function openFrames(doc, { runtime, width, height, transparent, color }) {
	const html = buildPlayerHtml(doc, { runtime: { links: runtime }, preview: true, capture: true });
	const f = document.createElement('iframe');
	f.setAttribute('sandbox', 'allow-scripts');
	f.setAttribute('aria-hidden', 'true');
	f.style.cssText = `position:fixed;left:-20000px;top:0;width:${doc.meta.width}px;height:${doc.meta.height}px;border:0;`;
	const waiting = new Map();
	let ready, failed;
	const started = new Promise((res, rej) => { ready = res; failed = rej; });
	const onMessage = (e) => {
		if (e.source !== f.contentWindow) return;
		const d = e.data || {};
		if (d.flanvasStudio === 'ready') ready();
		else if (d.flanvasStudio === 'failed') failed(new Error('The movie failed to start: ' + d.error));
		else if (d.flanvasStudio === 'reply' && waiting.has(d.id)) { const w = waiting.get(d.id); waiting.delete(d.id); d.ok ? w.resolve(d) : w.reject(new Error(d.error)); }
	};
	addEventListener('message', onMessage);
	const ask = (msg) => new Promise((resolve, reject) => { const id = ++seq; waiting.set(id, { resolve, reject }); f.contentWindow.postMessage(Object.assign({}, msg, { id }), '*'); });
	const close = () => { removeEventListener('message', onMessage); f.remove(); for (const w of waiting.values()) w.reject(new Error('closed')); waiting.clear(); };
	f.srcdoc = html;
	document.body.appendChild(f);
	const timer = setTimeout(() => failed(new Error('The movie did not start within 20 seconds.')), 20000);
	return started.then(() => ask({ flanvasStudio: 'stream', width, height, transparent: !!transparent, color })).then((r) => {
		clearTimeout(timer);
		return {
			totalFrames: r.totalFrames,
			frame: (n) => ask({ flanvasStudio: 'stream-frame', frame: n }).then(d => ({ data: new Uint8ClampedArray(d.data), width: d.width, height: d.height, mainFrame: d.mainFrame, playing: d.playing })),
			close
		};
	}, (e) => { clearTimeout(timer); close(); throw e; });
}

/* --- video --- */

const BITS = { standard: 0.08, high: 0.16, max: 0.32 }; // bits per pixel per frame
async function encodeVideo(o, { w, h, fps, frames, transparent, open, step }) {
	const webm = o.format === 'webm', alpha = webm && transparent;
	if (typeof VideoEncoder === 'undefined') return recordVideo(o, { w, h, fps, frames, alpha, open, step });
	const lib = await import('../../vendor/media-libs.js');
	const bitrate = Math.max(500000, Math.round(w * h * fps * (BITS[o.quality] || BITS.high)));
	const candidates = webm ? [['vp09.00.41.08', 'V_VP9'], ['vp8', 'V_VP8']] : [['avc1.640033', 'avc'], ['avc1.4d0033', 'avc'], ['avc1.42003e', 'avc']];
	let config = null, muxCodec;
	for (const [codec, mux] of candidates) {
		const c = { codec, width: w, height: h, bitrate, framerate: fps, latencyMode: 'quality' };
		if (alpha) c.alpha = 'keep';
		if (!webm) c.avc = { format: 'avc' };
		try { if ((await VideoEncoder.isConfigSupported(c)).supported) { config = c; muxCodec = mux; break; } } catch (e) { /* next */ }
	}
	if (!config && typeof MediaRecorder !== 'undefined') return recordVideo(o, { w, h, fps, frames, alpha, open, step });
	if (!config) throw new Error('This browser can\'t encode ' + (webm ? 'WebM' : 'MP4 (H.264)') + ' video at ' + w + 'x' + h + '. Try ' + (webm ? 'MP4' : 'WebM') + ' or a smaller size.');
	const muxer = webm
		? new lib.WebMMuxer({ target: new lib.WebMTarget(), video: { codec: muxCodec, width: w, height: h, frameRate: fps, alpha }, firstTimestampBehavior: 'offset' })
		: new lib.Mp4Muxer({ target: new lib.Mp4Target(), video: { codec: muxCodec, width: w, height: h, frameRate: fps }, fastStart: 'in-memory', firstTimestampBehavior: 'offset' });
	let failure = null;
	const encoder = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => { failure = e; } });
	encoder.configure(config);
	const src = await open();
	const keyEvery = Math.max(1, Math.round(fps * 2));
	try {
		for (let i = 0; i < frames.length; ++i) {
			step(i, frames.length, 'Encoding video');
			if (failure) throw failure;
			const f = await src.frame(frames[i]);
			const vf = new VideoFrame(f.data, { format: alpha ? 'RGBA' : 'RGBX', codedWidth: f.width, codedHeight: f.height, timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) });
			encoder.encode(vf, { keyFrame: i % keyEvery === 0 });
			vf.close();
			while (encoder.encodeQueueSize > 6) await new Promise(r => setTimeout(r, 5));
		}
		await encoder.flush();
		if (failure) throw failure;
	} finally { src.close(); if (encoder.state !== 'closed') encoder.close(); }
	muxer.finalize();
	return new Uint8Array(muxer.target.buffer);
}

/**
 * The fallback: MediaRecorder, which (in Chrome) keeps transparency in WebM that WebCodecs can't
 * encode yet. It records in real time, so frames are handed over on the movie's clock.
 */
async function recordVideo(o, { w, h, fps, frames, alpha, open, step }) {
	if (typeof MediaRecorder === 'undefined') throw new Error('This browser can\'t encode video. Export a GIF or PNG sequence instead.');
	const types = o.format === 'webm' ? ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'] : ['video/mp4;codecs=avc1.640033', 'video/mp4;codecs=avc1', 'video/mp4'];
	const mimeType = types.find(t => MediaRecorder.isTypeSupported(t));
	if (!mimeType) throw new Error('This browser can\'t record ' + (o.format === 'webm' ? 'WebM' : 'MP4') + ' video' + (alpha ? ' with transparency' : '') + '. Try the other video format, or a PNG sequence.');
	const c = document.createElement('canvas');
	c.width = w; c.height = h;
	const ctx = c.getContext('2d', { alpha });
	const stream = c.captureStream(0), track = stream.getVideoTracks()[0];
	const bitrate = Math.max(1000000, Math.round(w * h * fps * (BITS[o.quality] || BITS.high) * 1.5));
	const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: bitrate }), parts = [];
	rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
	const src = await open();
	try {
		let next = src.frame(frames[0]);
		rec.start(1000);
		const t0 = performance.now(), dt = 1000 / fps;
		for (let i = 0; i < frames.length; ++i) {
			step(i, frames.length, 'Recording video (in real time)');
			const f = await next;
			if (i + 1 < frames.length) next = src.frame(frames[i + 1]);
			const wait = t0 + i * dt - performance.now();
			if (wait > 0) await new Promise(r => setTimeout(r, wait));
			ctx.putImageData(new ImageData(f.data, f.width, f.height), 0, 0);
			track.requestFrame();
		}
		const end = t0 + frames.length * dt - performance.now();
		if (end > 0) await new Promise(r => setTimeout(r, end));
		await new Promise(r => { rec.onstop = r; rec.stop(); });
	} finally { src.close(); track.stop(); if (rec.state !== 'inactive') rec.stop(); }
	return new Uint8Array(await new Blob(parts).arrayBuffer());
}

/* --- images --- */

async function imageBytes(f, mime, quality, matte) {
	const c = document.createElement('canvas');
	c.width = f.width; c.height = f.height;
	const ctx = c.getContext('2d');
	if (matte !== null && matte !== undefined) { ctx.fillStyle = '#' + ('00000' + matte.toString(16)).slice(-6); ctx.fillRect(0, 0, c.width, c.height); }
	const tmp = document.createElement('canvas');
	tmp.width = f.width; tmp.height = f.height;
	tmp.getContext('2d').putImageData(new ImageData(f.data, f.width, f.height), 0, 0);
	ctx.drawImage(tmp, 0, 0);
	const blob = await new Promise(r => c.toBlob(r, mime, quality));
	return new Uint8Array(await blob.arrayBuffer());
}

/** Frames in a grid, with a TexturePacker "JSON Hash" description (Phaser, PixiJS, Cocos, ...). */
async function spriteSheet(images, { slug, frameName, fps, columns, padding, labels, step }) {
	const fw = images[0].width, fh = images[0].height, n = images.length;
	const cols = columns > 0 ? Math.min(columns, n) : Math.ceil(Math.sqrt(n * fh / fw));
	const rows = Math.ceil(n / cols);
	const W = cols * fw + (cols - 1) * padding, H = rows * fh + (rows - 1) * padding;
	if (W > 16384 || H > 16384) throw new Error('The sheet would be ' + W + 'x' + H + ' pixels. Export fewer frames, a smaller size, or a PNG sequence.');
	const c = document.createElement('canvas');
	c.width = W; c.height = H;
	const ctx = c.getContext('2d');
	const json = { frames: {}, animations: {}, meta: { app: 'https://jacksonkr.github.io/flanvas-studio/', version: '1.0', image: slug + '.png', format: 'RGBA8888', size: { w: W, h: H }, scale: '1', frameRate: fps } };
	const names = [];
	for (let i = 0; i < n; ++i) {
		step(i, n, 'Building the sheet');
		const x = (i % cols) * (fw + padding), y = Math.floor(i / cols) * (fh + padding);
		ctx.putImageData(new ImageData(images[i].data, fw, fh), x, y);
		const name = frameName(i);
		names.push(name);
		json.frames[name] = { frame: { x, y, w: fw, h: fh }, rotated: false, trimmed: false, spriteSourceSize: { x: 0, y: 0, w: fw, h: fh }, sourceSize: { w: fw, h: fh }, duration: Math.round(1000 / fps) };
	}
	json.animations[slug] = names;
	for (const [label, [a, b]] of Object.entries(labels)) json.animations[label] = names.slice(a, b + 1);
	const blob = await new Promise(r => c.toBlob(r, 'image/png'));
	return { png: new Uint8Array(await blob.arrayBuffer()), json };
}

/* --- helpers --- */

function timelineLength(doc) {
	return Math.max(1, ...doc.timelines.main.layers.map(l => l.frames || 1));
}

/** Frame labels on the main timeline, as ranges of exported frames. */
function labelRanges(doc, frames, total) {
	const marks = [];
	for (const l of doc.timelines.main.layers) for (const k of l.keyframes) if (k.label) marks.push([k.frame, k.label]);
	marks.sort((a, b) => a[0] - b[0]);
	const out = {};
	marks.forEach(([f, label], i) => {
		const end = i + 1 < marks.length ? marks[i + 1][0] - 1 : total - 1;
		const idx = frames.map((m, j) => [m % total, j]).filter(([m]) => m >= f && m <= end).map(([, j]) => j);
		if (idx.length && !out[label]) out[label] = [idx[0], idx[idx.length - 1]];
	});
	return out;
}

/** Flash's "Remove gradients": every gradient becomes its first color. */
export function withoutGradients(doc) {
	const d = JSON.parse(JSON.stringify(doc));
	const flat = (f) => f && (f.type === 'linear' || f.type === 'radial') && f.stops && f.stops.length ? { type: 'solid', r: f.stops[0][1], g: f.stops[0][2], b: f.stops[0][3], a: f.stops[0][4] } : f;
	for (const ch of Object.values(d.chars)) {
		if (!ch || ch.type !== 'shape' || !Array.isArray(ch.paths)) continue;
		for (const p of ch.paths) { if (p.fill) p.fill = flat(p.fill); if (p.line && p.line.fill) p.line.fill = flat(p.line.fill); }
	}
	return d;
}

function opaque(rgba, threshold) {
	if (!threshold) return null;
	const m = new Uint8Array(rgba.length >> 2);
	for (let i = 0; i < m.length; ++i) m[i] = rgba[i * 4 + 3] >= threshold ? 1 : 0;
	return m;
}
const rgbInt = (bg) => Array.isArray(bg) ? (bg[0] << 16) | (bg[1] << 8) | bg[2] : 0xffffff;
const intRgb = (v) => [(v >> 16) & 255, (v >> 8) & 255, v & 255];
const hexRgb = (s) => typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s) ? intRgb(parseInt(s.slice(1), 16)) : null;
const round2 = (v) => Math.round(v * 100) / 100;
const idle = () => new Promise(r => setTimeout(r, 0));
