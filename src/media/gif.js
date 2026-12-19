/**
 * Animated GIF encoding with the options of Flash's GIF publish settings, aiming for the best
 * quality a GIF can hold:
 *
 *   palette        'adaptive' (built for the frames), 'web' (the 216 web-safe colors),
 *                  'websnap' (adaptive, with colors near web-safe ones snapped to them) or
 *                  'custom' (customPalette, for example from an Adobe .act file: readAct())
 *   colors         the most colors per palette, 2 to 256
 *   shared         one palette for every frame (setPalette) instead of one per frame
 *   dither         'none', 'ordered' (8x8 Bayer) or 'diffusion' (Floyd-Steinberg, serpentine)
 *   ditherSolids   when false, flat areas of one color are never dithered
 *   transparent    pixels with alpha below `threshold` become transparent; partly transparent
 *                  pixels above it are blended onto `matte`
 *   interlace      rows stored interlaced
 *   optimizeColors drop palette entries no pixel uses
 *   optimizeFrames store only the part of each frame that changed (unchanged pixels are
 *                  transparent) and merge identical frames; lossless
 *   loop           0 = forever, n = play n times
 *
 * Adaptive palettes come from Wu's color quantizer, refined with k-means. Art with few colors
 * (flat fills) gets its exact colors.
 */

/* --- palettes --- */

export const WEB_SAFE = (() => {
	const p = [];
	for (let r = 0; r < 6; ++r) for (let g = 0; g < 6; ++g) for (let b = 0; b < 6; ++b) p.push([r * 51, g * 51, b * 51]);
	return p;
})();

/** Colors from an Adobe Color Table (.act) file. */
export function readAct(bytes) {
	if (bytes.length < 768) throw new Error('An .act color table is 768 or 772 bytes');
	let n = 256;
	if (bytes.length >= 772) n = ((bytes[768] << 8) | bytes[769]) || 256;
	const p = [];
	for (let i = 0; i < Math.min(256, n); ++i) p.push([bytes[i * 3], bytes[i * 3 + 1], bytes[i * 3 + 2]]);
	return p;
}

const S = 33; // Wu's histogram: 32 levels per channel, plus a zero border
const at = (r, g, b) => (r * S + g) * S + b;

/** Collects the colors of one or more frames, then makes a palette of them. */
export class ColorHistogram {
	constructor() {
		this.wt = new Float64Array(S * S * S); this.mr = new Float64Array(S * S * S); this.mg = new Float64Array(S * S * S);
		this.mb = new Float64Array(S * S * S); this.m2 = new Float64Array(S * S * S);
		this.exact = new Map(); // color -> count, while there are few distinct colors
		this.total = 0;
	}

	/** Adds the pixels of rgba for which use(i) is true (all when use is null). */
	add(rgba, use) {
		const { wt, mr, mg, mb, m2 } = this;
		const n = rgba.length >> 2;
		for (let i = 0; i < n; ++i) {
			if (use && !use[i]) continue;
			const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
			const k = at((r >> 3) + 1, (g >> 3) + 1, (b >> 3) + 1);
			wt[k]++; mr[k] += r; mg[k] += g; mb[k] += b; m2[k] += r * r + g * g + b * b;
			if (this.exact) {
				const c = (r << 16) | (g << 8) | b;
				this.exact.set(c, (this.exact.get(c) || 0) + 1);
				if (this.exact.size > 4096) this.exact = null;
			}
			this.total++;
		}
		return this;
	}

	/** Up to k colors: exact when there are no more than k, otherwise Wu's cuts refined by k-means. */
	palette(k) {
		if (!this.total) return [[0, 0, 0]];
		if (this.exact && this.exact.size <= k) return Array.from(this.exact.keys()).map(c => [c >> 16, (c >> 8) & 255, c & 255]);
		const pal = wu(this, k);
		return this.exact ? refine(pal, this.exact) : pal;
	}
}

function wu(h, K) {
	const wt = h.wt.slice(), mr = h.mr.slice(), mg = h.mg.slice(), mb = h.mb.slice(), m2 = h.m2.slice();
	// cumulative moments: each cell holds the sum over [1..r][1..g][1..b]
	const area = new Float64Array(S * 5);
	for (let r = 1; r < S; ++r) {
		area.fill(0);
		for (let g = 1; g < S; ++g) {
			let lw = 0, lr = 0, lg = 0, lb = 0, l2 = 0;
			for (let b = 1; b < S; ++b) {
				const i = at(r, g, b), j = i - S * S;
				lw += wt[i]; lr += mr[i]; lg += mg[i]; lb += mb[i]; l2 += m2[i];
				area[b] += lw; area[S + b] += lr; area[2 * S + b] += lg; area[3 * S + b] += lb; area[4 * S + b] += l2;
				wt[i] = wt[j] + area[b]; mr[i] = mr[j] + area[S + b]; mg[i] = mg[j] + area[2 * S + b];
				mb[i] = mb[j] + area[3 * S + b]; m2[i] = m2[j] + area[4 * S + b];
			}
		}
	}
	const vol = (c, m) => m[at(c.r1, c.g1, c.b1)] - m[at(c.r1, c.g1, c.b0)] - m[at(c.r1, c.g0, c.b1)] + m[at(c.r1, c.g0, c.b0)]
		- m[at(c.r0, c.g1, c.b1)] + m[at(c.r0, c.g1, c.b0)] + m[at(c.r0, c.g0, c.b1)] - m[at(c.r0, c.g0, c.b0)];
	const bottom = (c, d, m) => d === 0 ? -m[at(c.r0, c.g1, c.b1)] + m[at(c.r0, c.g1, c.b0)] + m[at(c.r0, c.g0, c.b1)] - m[at(c.r0, c.g0, c.b0)]
		: d === 1 ? -m[at(c.r1, c.g0, c.b1)] + m[at(c.r1, c.g0, c.b0)] + m[at(c.r0, c.g0, c.b1)] - m[at(c.r0, c.g0, c.b0)]
			: -m[at(c.r1, c.g1, c.b0)] + m[at(c.r1, c.g0, c.b0)] + m[at(c.r0, c.g1, c.b0)] - m[at(c.r0, c.g0, c.b0)];
	const top = (c, d, p, m) => d === 0 ? m[at(p, c.g1, c.b1)] - m[at(p, c.g1, c.b0)] - m[at(p, c.g0, c.b1)] + m[at(p, c.g0, c.b0)]
		: d === 1 ? m[at(c.r1, p, c.b1)] - m[at(c.r1, p, c.b0)] - m[at(c.r0, p, c.b1)] + m[at(c.r0, p, c.b0)]
			: m[at(c.r1, c.g1, p)] - m[at(c.r1, c.g0, p)] - m[at(c.r0, c.g1, p)] + m[at(c.r0, c.g0, p)];
	const variance = (c) => {
		const dr = vol(c, mr), dg = vol(c, mg), db = vol(c, mb), w = vol(c, wt);
		return w ? vol(c, m2) - (dr * dr + dg * dg + db * db) / w : 0;
	};
	const maximize = (c, d, first, last, W) => {
		const br = bottom(c, d, mr), bg = bottom(c, d, mg), bb = bottom(c, d, mb), bw = bottom(c, d, wt);
		let max = 0, cut = -1;
		for (let i = first; i < last; ++i) {
			let hr = br + top(c, d, i, mr), hg = bg + top(c, d, i, mg), hb = bb + top(c, d, i, mb), hw = bw + top(c, d, i, wt);
			if (!hw) continue;
			let t = (hr * hr + hg * hg + hb * hb) / hw;
			hr = W.r - hr; hg = W.g - hg; hb = W.b - hb; hw = W.w - hw;
			if (!hw) continue;
			t += (hr * hr + hg * hg + hb * hb) / hw;
			if (t > max) { max = t; cut = i; }
		}
		return [max, cut];
	};
	const cutBox = (a, b) => {
		const W = { r: vol(a, mr), g: vol(a, mg), b: vol(a, mb), w: vol(a, wt) };
		const [maxr, cr] = maximize(a, 0, a.r0 + 1, a.r1, W);
		const [maxg, cg] = maximize(a, 1, a.g0 + 1, a.g1, W);
		const [maxb, cb] = maximize(a, 2, a.b0 + 1, a.b1, W);
		let d;
		if (maxr >= maxg && maxr >= maxb) { d = 0; if (cr < 0) return false; }
		else if (maxg >= maxr && maxg >= maxb) d = 1;
		else d = 2;
		Object.assign(b, { r1: a.r1, g1: a.g1, b1: a.b1 });
		if (d === 0) { b.r0 = a.r1 = cr; b.g0 = a.g0; b.b0 = a.b0; }
		else if (d === 1) { b.g0 = a.g1 = cg; b.r0 = a.r0; b.b0 = a.b0; }
		else { b.b0 = a.b1 = cb; b.r0 = a.r0; b.g0 = a.g0; }
		return true;
	};
	const size = (c) => (c.r1 - c.r0) * (c.g1 - c.g0) * (c.b1 - c.b0);
	const boxes = [{ r0: 0, g0: 0, b0: 0, r1: 32, g1: 32, b1: 32 }];
	const vv = [0];
	let next = 0;
	for (let i = 1; i < K; ++i) {
		boxes[i] = {};
		if (cutBox(boxes[next], boxes[i])) {
			vv[next] = size(boxes[next]) > 1 ? variance(boxes[next]) : 0;
			vv[i] = size(boxes[i]) > 1 ? variance(boxes[i]) : 0;
		} else { vv[next] = 0; boxes.pop(); --i; }
		next = 0;
		for (let j = 1; j <= i; ++j) if (vv[j] > vv[next]) next = j;
		if (vv[next] <= 0) break;
	}
	const out = [];
	for (const c of boxes) {
		const w = vol(c, wt);
		if (w > 0) out.push([Math.round(vol(c, mr) / w), Math.round(vol(c, mg) / w), Math.round(vol(c, mb) / w)]);
	}
	return out;
}

/** A few rounds of k-means over the exact colors. */
function refine(pal, exact) {
	const colors = Array.from(exact.entries());
	for (let round = 0; round < 4; ++round) {
		const sums = pal.map(() => [0, 0, 0, 0]);
		for (const [c, n] of colors) {
			const i = nearestIn(pal, c >> 16, (c >> 8) & 255, c & 255);
			const s = sums[i]; s[0] += (c >> 16) * n; s[1] += ((c >> 8) & 255) * n; s[2] += (c & 255) * n; s[3] += n;
		}
		pal = pal.map((p, i) => sums[i][3] ? [Math.round(sums[i][0] / sums[i][3]), Math.round(sums[i][1] / sums[i][3]), Math.round(sums[i][2] / sums[i][3])] : p);
	}
	return pal;
}

// distance weighted for how the eye sees: green counts most, blue least
const dist = (p, r, g, b) => { const dr = p[0] - r, dg = p[1] - g, db = p[2] - b; return 2 * dr * dr + 4 * dg * dg + 3 * db * db; };
function nearestIn(pal, r, g, b) {
	let best = 0, bd = Infinity;
	for (let i = 0; i < pal.length; ++i) { const d = dist(pal[i], r, g, b); if (d < bd) { bd = d; best = i; if (!d) break; } }
	return best;
}

/** Adaptive colors close to web-safe ones become web-safe. */
export function snapToWeb(pal, tolerance = 13) {
	const out = [], seen = new Set();
	for (const p of pal) {
		const w = p.map(v => Math.round(v / 51) * 51);
		const q = p.every((v, i) => Math.abs(v - w[i]) <= tolerance) ? w : p;
		const key = q.join();
		if (!seen.has(key)) { seen.add(key); out.push(q); }
	}
	return out;
}

/* --- frames --- */

const BAYER = (() => {
	const m = [[0]];
	let n = 1;
	let a = m;
	while (n < 8) {
		const b = [];
		for (let y = 0; y < n * 2; ++y) { b[y] = []; for (let x = 0; x < n * 2; ++x) { const v = a[y % n][x % n] * 4; b[y][x] = v + [0, 2, 3, 1][(y >= n ? 2 : 0) + (x >= n ? 1 : 0)]; } }
		a = b; n *= 2;
	}
	return Float32Array.from(a.flat(), v => (v + 0.5) / 64 - 0.5);
})();

/**
 * Maps a region of pixels to palette indices. use[i] false = leave transparent (index tIndex).
 * Returns indices for the region w x h at (x0, y0) of an image `width` wide.
 */
function mapPixels(rgb, width, x0, y0, w, h, pal, use, tIndex, o) {
	const out = new Uint8Array(w * h);
	const cache = new Map();
	const near = (r, g, b) => {
		const key = (r << 16) | (g << 8) | b;
		let i = cache.get(key);
		if (i === undefined) { i = nearestIn(pal, r, g, b); cache.set(key, i); }
		return i;
	};
	const solid = (i, x, y) => { // the same color as its neighbors (inside the region)
		const c = rgb[i];
		return (x <= x0 || rgb[i - 1] === c) && (x >= x0 + w - 1 || rgb[i + 1] === c) && (y <= y0 || rgb[i - width] === c) && (y >= y0 + h - 1 || rgb[i + width] === c);
	};
	if (o.dither === 'diffusion') {
		let cur = new Float32Array((w + 2) * 3), nxt = new Float32Array((w + 2) * 3);
		for (let y = 0; y < h; ++y) {
			const rtl = y & 1;
			for (let s = 0; s < w; ++s) {
				const x = rtl ? w - 1 - s : s;
				const i = (y0 + y) * width + x0 + x;
				if (use && !use[i]) { out[y * w + x] = tIndex; continue; }
				const c = rgb[i], e = (x + 1) * 3;
				const plain = !o.ditherSolids && solid(i, x0 + x, y0 + y);
				const r = plain ? c >> 16 : clamp((c >> 16) + cur[e]), g = plain ? (c >> 8) & 255 : clamp(((c >> 8) & 255) + cur[e + 1]), b = plain ? c & 255 : clamp((c & 255) + cur[e + 2]);
				const k = near(r, g, b);
				out[y * w + x] = k;
				if (plain) continue;
				const p = pal[k], er = r - p[0], eg = g - p[1], eb = b - p[2];
				const f = rtl ? -3 : 3; // forward along the row
				spread(cur, e + f, er, eg, eb, 7 / 16);
				spread(nxt, e - f, er, eg, eb, 3 / 16);
				spread(nxt, e, er, eg, eb, 5 / 16);
				spread(nxt, e + f, er, eg, eb, 1 / 16);
			}
			[cur, nxt] = [nxt, cur]; nxt.fill(0);
		}
		return out;
	}
	// ordered: Knoll's pattern dithering. Each color gets a set of palette colors that average to
	// it, sorted by brightness; the 8x8 Bayer matrix picks one of them for each pixel.
	const ordered = o.dither === 'ordered', N = 16, sets = new Map();
	const setFor = (c) => {
		let s = sets.get(c);
		if (s) return s;
		const r = c >> 16, g = (c >> 8) & 255, b = c & 255;
		let er = 0, eg = 0, eb = 0;
		s = new Uint8Array(N);
		for (let k = 0; k < N; ++k) {
			const v = near(clamp(r + er), clamp(g + eg), clamp(b + eb));
			s[k] = v;
			const p = pal[v]; er += r - p[0]; eg += g - p[1]; eb += b - p[2];
		}
		const lum = (v) => pal[v][0] * 299 + pal[v][1] * 587 + pal[v][2] * 114;
		s.sort((a, b) => lum(a) - lum(b));
		sets.set(c, s);
		return s;
	};
	for (let y = 0; y < h; ++y) {
		for (let x = 0; x < w; ++x) {
			const i = (y0 + y) * width + x0 + x;
			if (use && !use[i]) { out[y * w + x] = tIndex; continue; }
			const c = rgb[i];
			if (!ordered || (!o.ditherSolids && solid(i, x0 + x, y0 + y))) { out[y * w + x] = near(c >> 16, (c >> 8) & 255, c & 255); continue; }
			out[y * w + x] = setFor(c)[Math.min(N - 1, Math.floor((BAYER[((y0 + y) & 7) * 8 + ((x0 + x) & 7)] + 0.5) * N))];
		}
	}
	return out;
}
const clamp = (v) => v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
function spread(buf, j, r, g, b, f) { buf[j] += r * f; buf[j + 1] += g * f; buf[j + 2] += b * f; }

/* --- the file --- */

export class GifEncoder {
	constructor(opts) {
		this.o = Object.assign({
			palette: 'adaptive', colors: 256, shared: false, customPalette: null, dither: 'diffusion', ditherSolids: true,
			transparent: false, threshold: 128, matte: [255, 255, 255], interlace: false, optimizeColors: true, optimizeFrames: true, loop: 0
		}, opts);
		const o = this.o;
		this.width = Math.max(1, Math.round(o.width)); this.height = Math.max(1, Math.round(o.height));
		o.colors = Math.max(2, Math.min(256, Math.round(o.colors)));
		this.out = new Bytes();
		this.frames = 0;
		this.pending = null; // the last frame, held back in case the next one is identical
		this.prev = null; // the last frame's pixels (0xRRGGBB, -1 = transparent)
		this.sharedPalette = o.palette === 'web' ? WEB_SAFE : o.palette === 'custom' ? fixedPalette(o.customPalette) : null;
	}

	/** One palette for every frame (from a ColorHistogram of all of them). */
	setPalette(pal) { this.sharedPalette = this.o.palette === 'websnap' ? snapToWeb(pal) : pal; this.sharedTable = null; }

	/** The global color table: the shared palette, plus a transparent slot when frames need one. */
	shared() {
		if (this.sharedTable) return this.sharedTable;
		const o = this.o, slot = o.transparent || o.optimizeFrames;
		const pal = this.sharedPalette.slice(0, slot ? Math.min(255, o.colors - 1) : o.colors);
		this.sharedT = slot ? pal.length : -1;
		this.sharedTable = slot ? pal.concat([[0, 0, 0]]) : pal;
		this.sharedColors = pal;
		return this.sharedTable;
	}

	/** Adds a frame: RGBA pixels, shown for `delay` hundredths of a second. */
	addFrame(rgba, delay) {
		const o = this.o, W = this.width, H = this.height, n = W * H;
		if (rgba.length < n * 4) throw new Error('A frame needs ' + (n * 4) + ' bytes of RGBA');
		// flatten to 0xRRGGBB, -1 for transparent
		const rgb = new Int32Array(n);
		const [mr, mg, mb] = o.matte;
		for (let i = 0; i < n; ++i) {
			const a = rgba[i * 4 + 3];
			if (o.transparent && a < o.threshold) { rgb[i] = -1; continue; }
			let r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
			if (a < 255) { const f = a / 255; r = Math.round(r * f + mr * (1 - f)); g = Math.round(g * f + mg * (1 - f)); b = Math.round(b * f + mb * (1 - f)); }
			rgb[i] = (r << 16) | (g << 8) | b;
		}
		// what changed since the last frame
		let x0 = 0, y0 = 0, x1 = W - 1, y1 = H - 1, use = null;
		const diff = o.optimizeFrames && !o.transparent && this.prev;
		if (diff) {
			x0 = W; y0 = H; x1 = -1; y1 = -1;
			use = new Uint8Array(n);
			for (let y = 0; y < H; ++y) for (let x = 0; x < W; ++x) {
				const i = y * W + x;
				if (rgb[i] !== this.prev[i]) { use[i] = 1; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
			}
			if (x1 < 0) { if (this.pending) this.pending.delay += delay; return; } // identical: show the last one longer
		} else if (o.transparent) {
			use = new Uint8Array(n);
			for (let i = 0; i < n; ++i) use[i] = rgb[i] >= 0 ? 1 : 0;
		}
		const w = x1 - x0 + 1, h = y1 - y0 + 1;
		// palette
		const needT = !!use;
		if (this.sharedPalette) {
			const table = this.shared();
			const idx = mapPixels(rgb, W, x0, y0, w, h, this.sharedColors, use, this.sharedT, o);
			if (diff || !this.prev) this.prev = diff ? mergeSource(this.prev, rgb, use) : rgb;
			this.flush();
			this.pending = { x: x0, y: y0, w, h, table, idx, t: needT ? this.sharedT : -1, delay, dispose: o.transparent ? 2 : 1 };
			return;
		}
		let pal;
		{
			const region = new Uint8ClampedArray(w * h * 4), mask = use ? new Uint8Array(w * h) : null;
			for (let y = 0; y < h; ++y) for (let x = 0; x < w; ++x) {
				const i = (y0 + y) * W + x0 + x, j = y * w + x, c = rgb[i];
				region[j * 4] = c >> 16; region[j * 4 + 1] = (c >> 8) & 255; region[j * 4 + 2] = c & 255;
				if (mask) mask[j] = use[i];
			}
			pal = new ColorHistogram().add(region, mask).palette(o.colors - (needT ? 1 : 0));
			if (o.palette === 'websnap') pal = snapToWeb(pal);
		}
		const tIndex = pal.length;
		let idx = mapPixels(rgb, W, x0, y0, w, h, pal, use, tIndex, o);
		let table = needT ? pal.concat([[0, 0, 0]]) : pal.slice();
		let t = needT ? tIndex : -1;
		if (o.optimizeColors) {
			const used = new Uint8Array(table.length);
			for (let i = 0; i < idx.length; ++i) used[idx[i]] = 1;
			const remap = new Int16Array(table.length).fill(-1), compact = [];
			for (let i = 0; i < table.length; ++i) if (used[i]) { remap[i] = compact.length; compact.push(table[i]); }
			if (compact.length < table.length) {
				idx = idx.map(v => remap[v]);
				t = t >= 0 && used[t] ? remap[t] : -1;
				table = compact;
			}
		}
		// diff compares the next frame's source with this one's (unchanged pixels stay as shown)
		if (diff || !this.prev) this.prev = diff ? mergeSource(this.prev, rgb, use) : rgb;
		this.flush();
		this.pending = { x: x0, y: y0, w, h, table, idx, t, delay, dispose: o.transparent ? 2 : 1 };
	}

	flush() {
		const f = this.pending;
		if (!f) return;
		this.pending = null;
		const o = this.o, out = this.out;
		if (!this.frames++) this.header();
		const local = f.table !== this.globalTable;
		// graphic control extension: disposal, transparency, delay
		out.bytes([0x21, 0xf9, 4, (f.dispose << 2) | (f.t >= 0 ? 1 : 0)]);
		out.u16(Math.max(0, Math.min(65535, Math.round(f.delay))));
		out.bytes([f.t >= 0 ? f.t : 0, 0]);
		// image descriptor
		const bits = tableBits(f.table.length);
		out.bytes([0x2c]); out.u16(f.x); out.u16(f.y); out.u16(f.w); out.u16(f.h);
		out.bytes([(local ? 0x80 | (bits - 1) : 0) | (o.interlace ? 0x40 : 0)]);
		if (local) writeTable(out, f.table, bits);
		const rows = o.interlace ? interlaced(f.idx, f.w, f.h) : f.idx;
		lzw(out, rows, Math.max(2, local ? bits : tableBits(this.globalTable.length)));
	}

	header() {
		const o = this.o, out = this.out;
		out.ascii('GIF89a');
		out.u16(this.width); out.u16(this.height);
		this.globalTable = this.sharedPalette ? this.shared() : null;
		if (this.globalTable) { const bits = tableBits(this.globalTable.length); out.bytes([0x80 | 0x70 | (bits - 1), 0, 0]); writeTable(out, this.globalTable, bits); }
		else out.bytes([0x70, 0, 0]);
		if (o.loop !== 1) { // NETSCAPE2.0: how many more times to play (0 = forever)
			out.bytes([0x21, 0xff, 11]); out.ascii('NETSCAPE2.0'); out.bytes([3, 1]);
			out.u16(o.loop > 1 ? Math.min(65535, o.loop - 1) : 0); out.bytes([0]);
		}
	}

	/** The finished file. */
	finish() {
		this.flush();
		if (!this.frames) throw new Error('A GIF needs at least one frame');
		this.out.bytes([0x3b]);
		return this.out.done();
	}
}

/** With a shared palette, every frame uses the global table (plus a transparent slot when needed). */
function fixedPalette(p) {
	if (!Array.isArray(p) || !p.length) throw new Error('The custom palette has no colors');
	return p.slice(0, 256).map(c => [c[0] | 0, c[1] | 0, c[2] | 0]);
}

function mergeSource(prev, rgb, use) {
	for (let i = 0; i < rgb.length; ++i) if (use[i]) prev[i] = rgb[i];
	return prev;
}

const tableBits = (n) => { let b = 1; while ((1 << b) < n) ++b; return b; };
function writeTable(out, table, bits) {
	for (let i = 0; i < 1 << bits; ++i) { const c = table[i] || [0, 0, 0]; out.bytes([c[0], c[1], c[2]]); }
}

function interlaced(idx, w, h) {
	const out = new Uint8Array(idx.length);
	let row = 0;
	for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) {
		for (let y = start; y < h; y += step) out.set(idx.subarray(y * w, y * w + w), (row++) * w);
	}
	return out;
}

function lzw(out, idx, minCode) {
	out.bytes([minCode]);
	const clear = 1 << minCode, eoi = clear + 1;
	let size = minCode + 1, next = eoi + 1;
	let table = new Map();
	let acc = 0, nbits = 0;
	const block = new Uint8Array(255);
	let bl = 0;
	const byte = (b) => { block[bl++] = b; if (bl === 255) { out.bytes([255]); out.bytes(block); bl = 0; } };
	const emit = (code) => { acc |= code << nbits; nbits += size; while (nbits >= 8) { byte(acc & 255); acc >>>= 8; nbits -= 8; } };
	emit(clear);
	let prefix = idx[0];
	for (let i = 1; i < idx.length; ++i) {
		const k = idx[i];
		const key = (prefix << 8) | k;
		const code = table.get(key);
		if (code !== undefined) { prefix = code; continue; }
		emit(prefix);
		if (next === 4096) { emit(clear); table = new Map(); next = eoi + 1; size = minCode + 1; }
		else { if (next >= (1 << size)) ++size; table.set(key, next++); }
		prefix = k;
	}
	emit(prefix);
	emit(eoi);
	if (nbits > 0) byte(acc & 255);
	if (bl) { out.bytes([bl]); out.bytes(block.subarray(0, bl)); }
	out.bytes([0]);
}

class Bytes {
	constructor() { this.buf = new Uint8Array(1 << 16); this.n = 0; }
	grow(k) { if (this.n + k <= this.buf.length) return; let s = this.buf.length * 2; while (s < this.n + k) s *= 2; const b = new Uint8Array(s); b.set(this.buf.subarray(0, this.n)); this.buf = b; }
	bytes(a) { this.grow(a.length); this.buf.set(a, this.n); this.n += a.length; }
	u16(v) { this.bytes([v & 255, (v >> 8) & 255]); }
	ascii(s) { this.bytes(Array.from(s, c => c.charCodeAt(0))); }
	done() { return this.buf.slice(0, this.n); }
}

/** GIF delays are in hundredths of a second: these keep the average pace exact (24 fps: 4, 4, 5, ...). */
export function delays(count, fps) {
	const out = [];
	for (let i = 0; i < count; ++i) out.push(Math.round((i + 1) * 100 / fps) - Math.round(i * 100 / fps));
	return out;
}
