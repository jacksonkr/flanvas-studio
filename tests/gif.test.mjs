import test from 'node:test';
import assert from 'node:assert';
import { GifEncoder, ColorHistogram, WEB_SAFE, readAct, delays } from '../src/media/gif.js';

/** A small, independent GIF decoder: frames as they appear on screen (0xRRGGBB, -1 transparent). */
function decode(bytes) {
	let p = 0;
	const u8 = () => bytes[p++], u16 = () => { const v = bytes[p] | (bytes[p + 1] << 8); p += 2; return v; };
	const sig = String.fromCharCode(...bytes.slice(0, 6)); p = 6;
	assert.strictEqual(sig, 'GIF89a');
	const W = u16(), H = u16(), flags = u8(); p += 2;
	const table = (bits) => { const t = []; for (let i = 0; i < 1 << bits; ++i) { t.push((bytes[p] << 16) | (bytes[p + 1] << 8) | bytes[p + 2]); p += 3; } return t; };
	const global = flags & 0x80 ? table((flags & 7) + 1) : null;
	const screen = new Int32Array(W * H).fill(-1);
	const frames = [];
	let gce = null, loop = null, info = { global: !!global, locals: [], interlaced: [] };
	for (;;) {
		const b = u8();
		if (b === 0x3b) break;
		if (b === 0x21) {
			const label = u8();
			if (label === 0xf9) { u8(); const f = u8(); gce = { dispose: (f >> 2) & 7, t: f & 1 ? -1 : null, delay: u16() }; const ti = u8(); if (f & 1) gce.t = ti; u8(); continue; }
			const blocks = []; for (let n = u8(); n; n = u8()) { blocks.push(bytes.slice(p, p + n)); p += n; }
			if (label === 0xff && String.fromCharCode(...blocks[0]) === 'NETSCAPE2.0') loop = blocks[1][1] | (blocks[1][2] << 8);
			continue;
		}
		assert.strictEqual(b, 0x2c, 'image descriptor');
		const x = u16(), y = u16(), w = u16(), h = u16(), f = u8();
		const t = f & 0x80 ? table((f & 7) + 1) : global;
		info.locals.push(!!(f & 0x80)); info.interlaced.push(!!(f & 0x40));
		const min = u8();
		const data = []; for (let n = u8(); n; n = u8()) { for (let i = 0; i < n; ++i) data.push(bytes[p + i]); p += n; }
		let idx = lzwDecode(data, min, w * h);
		if (f & 0x40) { const rows = []; for (const [s, st] of [[0, 8], [4, 8], [2, 4], [1, 2]]) for (let r = s; r < h; r += st) rows.push(r); const o = new Uint8Array(w * h); rows.forEach((r, i) => o.set(idx.subarray(i * w, i * w + w), r * w)); idx = o; }
		const before = screen.slice();
		for (let j = 0; j < h; ++j) for (let i = 0; i < w; ++i) { const v = idx[j * w + i]; if (gce && gce.t === v) continue; screen[(y + j) * W + x + i] = t[v]; }
		frames.push({ delay: gce ? gce.delay : 0, pixels: screen.slice(), colors: t.length });
		if (gce && gce.dispose === 2) for (let j = 0; j < h; ++j) for (let i = 0; i < w; ++i) screen[(y + j) * W + x + i] = -1;
		if (gce && gce.dispose === 3) screen.set(before);
		gce = null;
	}
	return { width: W, height: H, loop, frames, info };
}

function lzwDecode(data, min, count) {
	const out = new Uint8Array(count);
	const clear = 1 << min, eoi = clear + 1;
	let size = min + 1, dict = [], prev = null, n = 0, bit = 0;
	const reset = () => { dict = []; for (let i = 0; i < clear; ++i) dict[i] = [i]; dict[clear] = []; dict[eoi] = []; size = min + 1; prev = null; };
	reset();
	for (;;) {
		let code = 0;
		for (let i = 0; i < size; ++i, ++bit) code |= ((data[bit >> 3] >> (bit & 7)) & 1) << i;
		if (code === clear) { reset(); continue; }
		if (code === eoi || bit > data.length * 8) break;
		let entry;
		if (code < dict.length) entry = dict[code];
		else if (code === dict.length && prev) entry = prev.concat([prev[0]]);
		else throw new Error('bad LZW code ' + code);
		for (const v of entry) out[n++] = v;
		if (prev) { dict.push(prev.concat([entry[0]])); if (dict.length === 1 << size && size < 12) ++size; }
		prev = entry;
	}
	assert.strictEqual(n, count, 'pixel count');
	return out;
}

const W = 64, H = 40;
function frame(fn) {
	const a = new Uint8ClampedArray(W * H * 4);
	for (let y = 0; y < H; ++y) for (let x = 0; x < W; ++x) { const [r, g, b, al = 255] = fn(x, y); a.set([r, g, b, al], (y * W + x) * 4); }
	return a;
}
const rgbOf = (a) => Int32Array.from({ length: a.length / 4 }, (_, i) => a[i * 4 + 3] === 0 ? -1 : (a[i * 4] << 16) | (a[i * 4 + 1] << 8) | a[i * 4 + 2]);
const blockError = (a, b) => { // error of 4x4 averages
	let s = 0, n = 0;
	for (let by = 0; by + 4 <= H; by += 4) for (let bx = 0; bx + 4 <= W; bx += 4) for (const sh of [16, 8, 0]) {
		let da = 0, db = 0;
		for (let y = by; y < by + 4; ++y) for (let x = bx; x < bx + 4; ++x) { da += (a[y * W + x] >> sh) & 255; db += (b[y * W + x] >> sh) & 255; }
		s += Math.abs(da - db) / 16; ++n;
	}
	return s / n;
};
const meanError = (a, b) => { let s = 0; for (let i = 0; i < a.length; ++i) { for (const sh of [16, 8, 0]) s += Math.abs(((a[i] >> sh) & 255) - ((b[i] >> sh) & 255)); } return s / a.length / 3; };

test('flat art keeps its exact colors, frame by frame, with only the changes stored', () => {
	const box = (bx) => frame((x, y) => x >= bx && x < bx + 10 && y >= 10 && y < 20 ? [230, 57, 70] : y > 30 ? [29, 53, 87] : [241, 250, 238]);
	const src = [box(0), box(8), box(8), box(16)];
	const enc = new GifEncoder({ width: W, height: H, dither: 'diffusion' });
	for (const f of src) enc.addFrame(f, 4);
	const gif = decode(enc.finish());
	assert.strictEqual(gif.loop, 0, 'loops forever');
	assert.deepStrictEqual(gif.frames.map(f => f.delay), [4, 8, 4], 'the repeated frame is merged into the one before');
	assert.deepStrictEqual(Array.from(gif.frames[0].pixels), Array.from(rgbOf(src[0])));
	assert.deepStrictEqual(Array.from(gif.frames[1].pixels), Array.from(rgbOf(src[1])));
	assert.deepStrictEqual(Array.from(gif.frames[2].pixels), Array.from(rgbOf(src[3])));
});

test('gradients: every dither mode stays close; interlacing changes nothing on screen', () => {
	const g = frame((x, y) => [x * 4, y * 6, 255 - x * 3]);
	const errs = {};
	for (const dither of ['none', 'ordered', 'diffusion']) {
		const a = new GifEncoder({ width: W, height: H, dither, colors: 64 }); a.addFrame(g, 4);
		const b = new GifEncoder({ width: W, height: H, dither, colors: 64, interlace: true }); b.addFrame(g, 4);
		const ga = decode(a.finish()), gb = decode(b.finish());
		assert.ok(gb.info.interlaced[0]);
		assert.deepStrictEqual(Array.from(gb.frames[0].pixels), Array.from(ga.frames[0].pixels), dither + ': interlaced matches');
		assert.ok(ga.frames[0].colors <= 64);
		errs[dither] = { pixel: meanError(ga.frames[0].pixels, rgbOf(g)), area: blockError(ga.frames[0].pixels, rgbOf(g)) };
	}
	// a 64-color grid palette is off by 15.9 on average here; Wu + k-means less than half that
	assert.ok(errs.none.pixel < 8, 'palette error ' + errs.none.pixel.toFixed(2));
	// dithering trades per-pixel error for accuracy over small areas, which is what the eye sees
	for (const k of ['ordered', 'diffusion']) assert.ok(errs[k].area < errs.none.area, k + ' is closer over 4x4 areas: ' + JSON.stringify(errs));
});

test('transparency: an alpha threshold, and soft edges blended onto the matte', () => {
	const f = frame((x) => x < 20 ? [255, 0, 0, 0] : x < 40 ? [255, 0, 0, 100] : [255, 0, 0, 200]);
	const enc = new GifEncoder({ width: W, height: H, transparent: true, threshold: 128, matte: [0, 0, 255], dither: 'none' });
	enc.addFrame(f, 10);
	const px = decode(enc.finish()).frames[0].pixels;
	assert.strictEqual(px[5], -1);
	assert.strictEqual(px[30], -1, 'alpha 100 is under the threshold');
	assert.strictEqual(px[50], ((200) << 16) | (0 << 8) | 55, 'alpha 200 blended onto blue');
});

test('shared palettes: web-safe colors in one global table', () => {
	const enc = new GifEncoder({ width: W, height: H, palette: 'web', dither: 'diffusion', loop: 3 });
	enc.addFrame(frame((x, y) => [x * 4, y * 6, 128]), 5);
	enc.addFrame(frame((x, y) => [255 - x * 4, y * 6, 60]), 5);
	const gif = decode(enc.finish());
	assert.strictEqual(gif.loop, 2, 'play 3 times = repeat twice');
	assert.ok(gif.info.global && gif.info.locals.every(l => !l));
	const web = new Set(WEB_SAFE.map(([r, g, b]) => (r << 16) | (g << 8) | b));
	for (const f of gif.frames) for (const v of f.pixels) assert.ok(v === -1 || web.has(v));
	const once = new GifEncoder({ width: W, height: H, loop: 1 }); once.addFrame(frame(() => [1, 2, 3]), 1);
	assert.strictEqual(decode(once.finish()).loop, null, 'play once: no loop block');
});

test('one adaptive palette for every frame', () => {
	const frames = [frame((x) => [x * 4, 0, 0]), frame((x) => [0, x * 4, 0])];
	const h = new ColorHistogram(); for (const f of frames) h.add(f);
	const enc = new GifEncoder({ width: W, height: H, shared: true, colors: 32 });
	enc.setPalette(h.palette(31));
	for (const f of frames) enc.addFrame(f, 5);
	const gif = decode(enc.finish());
	assert.ok(gif.info.global && gif.info.locals.every(l => !l));
	assert.ok(meanError(gif.frames[1].pixels, rgbOf(frames[1])) < 8);
});

test('LZW with a full code table (many colors, big frame)', () => {
	const big = 200, rnd = (s => () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)(7);
	const pal = Array.from({ length: 256 }, (_, i) => [i, (i * 7) & 255, (i * 13) & 255]);
	const a = new Uint8ClampedArray(big * big * 4);
	for (let i = 0; i < big * big; ++i) { const c = pal[Math.floor(rnd() * 256)]; a.set([c[0], c[1], c[2], 255], i * 4); }
	const enc = new GifEncoder({ width: big, height: big, palette: 'custom', customPalette: pal, dither: 'none', optimizeFrames: false });
	enc.addFrame(a, 1);
	assert.deepStrictEqual(Array.from(decode(enc.finish()).frames[0].pixels), Array.from(rgbOf(a)));
});

test('delays keep the pace; .act palettes', () => {
	const d = delays(24, 24);
	assert.strictEqual(d.reduce((a, b) => a + b), 100);
	assert.ok(d.every(v => v === 4 || v === 5));
	const act = new Uint8Array(772); act.set([1, 2, 3, 4, 5, 6]); act[769] = 2;
	assert.deepStrictEqual(readAct(act), [[1, 2, 3], [4, 5, 6]]);
});
