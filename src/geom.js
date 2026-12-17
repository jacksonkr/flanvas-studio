/** Matrices ([a, b, c, d, tx, ty], as in Flash), path data and shape helpers. */

export function multiply(m, n) { // m then n (apply m first)
	return [
		m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
		m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
		m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]
	];
}
export function invert(m) {
	const det = m[0] * m[3] - m[1] * m[2] || 1e-12;
	return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det,
		(m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}
export function apply(m, x, y) { return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; }
export const translate = (x, y) => [1, 0, 0, 1, x, y];
export const scale = (sx, sy) => [sx, 0, 0, sy, 0, 0];
export const rotate = (r) => [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];

/** Flash-style decomposition: position, scale, and separate x/y axis angles (skew). */
export function decompose(m) {
	const sx = Math.hypot(m[0], m[1]), sy = Math.hypot(m[2], m[3]);
	const rx = Math.atan2(m[1], m[0]), ry = Math.atan2(-m[2], m[3]);
	return { x: m[4], y: m[5], sx, sy, rx, ry };
}
export function compose(d) {
	return [d.sx * Math.cos(d.rx), d.sx * Math.sin(d.rx), -d.sy * Math.sin(d.ry), d.sy * Math.cos(d.ry), d.x, d.y];
}
function lerpAngle(a, b, t) {
	let d = b - a;
	while (d > Math.PI) d -= 2 * Math.PI;
	while (d < -Math.PI) d += 2 * Math.PI;
	return a + d * t;
}
export function lerpMatrix(m, n, t) {
	const a = decompose(m), b = decompose(n);
	return compose({
		x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t,
		sx: a.sx + (b.sx - a.sx) * t, sy: a.sy + (b.sy - a.sy) * t,
		rx: lerpAngle(a.rx, b.rx, t), ry: lerpAngle(a.ry, b.ry, t)
	});
}
const CT_IDENTITY = [1, 1, 1, 1, 0, 0, 0, 0];
export function lerpCxform(a, b, t) {
	if (!a && !b) return undefined;
	a = a || CT_IDENTITY; b = b || CT_IDENTITY;
	return a.map((v, i) => v + (b[i] - v) * t);
}

/** Flash classic-tween easing: -100 (ease in) .. 100 (ease out). */
export function ease(t, amount) {
	const e = Math.max(-100, Math.min(100, amount || 0)) / 100;
	if (!e) return t;
	const curved = e < 0 ? t * t : 1 - (1 - t) * (1 - t);
	return t + (curved - t) * Math.abs(e);
}

/* --- path data ("M x y L x y Q cx cy x y Z") --- */

export function parsePath(d) {
	const out = [];
	const re = /([MLQCZ])|(-?\d*\.?\d+(?:e[-+]?\d+)?)/gi;
	let m, cmd = null;
	while ((m = re.exec(d))) {
		if (m[1]) { cmd = [m[1].toUpperCase()]; out.push(cmd); } else if (cmd) cmd.push(+m[2]);
	}
	return out;
}
export function formatPath(cmds) {
	const n = (v) => +v.toFixed(2);
	return cmds.map(c => c[0] + c.slice(1).map(n).join(' ')).join('');
}
export function pathPoints(d) {
	const pts = [];
	for (const c of parsePath(d)) for (let i = 1; i + 1 < c.length; i += 2) pts.push([c[i], c[i + 1]]);
	return pts;
}

/** Bounds of a shape character's paths (control points included, which is a safe superset). */
export function shapeBounds(paths) {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const p of paths) {
		const half = p.line ? (p.line.width || 1) / 2 : 0;
		for (const [x, y] of pathPoints(p.d)) {
			x0 = Math.min(x0, x - half); y0 = Math.min(y0, y - half);
			x1 = Math.max(x1, x + half); y1 = Math.max(y1, y + half);
		}
	}
	if (x0 === Infinity) return { x: 0, y: 0, width: 0, height: 0 };
	return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function makeShape(paths) { return { type: 'shape', inline: true, paths, bounds: shapeBounds(paths) }; }

function signature(paths) {
	return paths.map(p => (p.fill ? 'f' + (p.fill.type || '') : 'l') + ':' + parsePath(p.d).map(c => c[0] + (c.length - 1)).join('')).join('|');
}
function lerpColor(a, b, t) {
	const out = Object.assign({}, a);
	for (const k of ['r', 'g', 'b', 'a']) if (typeof a[k] === 'number' && typeof b[k] === 'number') out[k] = a[k] + (b[k] - a[k]) * t;
	return out;
}
function lerpFill(a, b, t) {
	if (!a || !b || a.type !== b.type) return a;
	if (a.type === 'solid') return lerpColor(a, b, t);
	if (a.stops && b.stops && a.stops.length === b.stops.length && a.matrix && b.matrix) {
		return Object.assign({}, a, {
			matrix: a.matrix.map((v, i) => v + (b.matrix[i] - v) * t),
			stops: a.stops.map((s, i) => s.map((v, j) => v + (b.stops[i][j] - v) * t))
		});
	}
	return a;
}

/** Shape tween: interpolates two shapes with the same structure; otherwise null. */
export function lerpShapes(a, b, t) {
	if (!a || !b || a.type !== 'shape' || b.type !== 'shape' || signature(a.paths) !== signature(b.paths)) return null;
	const paths = a.paths.map((p, i) => {
		const q = b.paths[i];
		const ca = parsePath(p.d), cb = parsePath(q.d);
		const d = formatPath(ca.map((c, j) => [c[0], ...c.slice(1).map((v, k) => v + (cb[j][k + 1] - v) * t)]));
		const out = { d };
		if (p.fill) out.fill = lerpFill(p.fill, q.fill, t);
		if (p.line) out.line = Object.assign({}, p.line, { width: p.line.width + ((q.line ? q.line.width : p.line.width) - p.line.width) * t, fill: lerpFill(p.line.fill, q.line && q.line.fill, t) });
		return out;
	});
	return makeShape(paths);
}

/* --- shapes drawn with the tools (local coordinates) --- */

export function rectPath(w, h) { return `M0 0L${w} 0L${w} ${h}L0 ${h}L0 0Z`; }
export function ovalPath(w, h) {
	const rx = w / 2, ry = h / 2, k = 1 / Math.cos(Math.PI / 8);
	const cmds = [['M', w, ry]];
	for (let s = 0; s < 8; ++s) {
		const a1 = (s + 1) * Math.PI / 4, am = (s + 0.5) * Math.PI / 4;
		cmds.push(['Q', rx + rx * k * Math.cos(am), ry + ry * k * Math.sin(am), rx + rx * Math.cos(a1), ry + ry * Math.sin(a1)]);
	}
	cmds.push(['Z']);
	return formatPath(cmds);
}
/** Freehand: simplify the points, then smooth with quadratic curves through midpoints. */
export function smoothPath(points, tolerance = 1.5) {
	const pts = simplify(points, tolerance);
	if (pts.length < 2) return pts.length ? `M${pts[0][0]} ${pts[0][1]}L${pts[0][0] + 0.01} ${pts[0][1]}` : '';
	const cmds = [['M', pts[0][0], pts[0][1]]];
	for (let i = 1; i < pts.length - 1; ++i) {
		const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
		cmds.push(['Q', pts[i][0], pts[i][1], mx, my]);
	}
	const last = pts[pts.length - 1];
	cmds.push(['L', last[0], last[1]]);
	return formatPath(cmds);
}
function simplify(pts, tol) {
	if (pts.length < 3) return pts;
	const keep = new Uint8Array(pts.length);
	keep[0] = keep[pts.length - 1] = 1;
	const stack = [[0, pts.length - 1]];
	while (stack.length) {
		const [a, b] = stack.pop();
		let best = -1, dist = tol;
		const [x1, y1] = pts[a], [x2, y2] = pts[b];
		const len = Math.hypot(x2 - x1, y2 - y1) || 1;
		for (let i = a + 1; i < b; ++i) {
			const d = Math.abs((x2 - x1) * (y1 - pts[i][1]) - (x1 - pts[i][0]) * (y2 - y1)) / len;
			if (d > dist) { dist = d; best = i; }
		}
		if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
	}
	return pts.filter((_, i) => keep[i]);
}
/** Moves path data by (dx, dy). */
export function offsetPath(d, dx, dy) {
	return formatPath(parsePath(d).map(c => [c[0], ...c.slice(1).map((v, i) => v + (i % 2 ? dy : dx))]));
}

export function hexToFill(hex, alpha = 1) {
	const n = parseInt(hex.replace('#', ''), 16);
	return { type: 'solid', r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: alpha };
}
export function fillToHex(f) {
	if (!f || f.type !== 'solid') return null;
	return '#' + [f.r, f.g, f.b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
}
