// Loads the Flanvas runtime (a sibling checkout, ../Flanvas, or FLANVAS_DIR) into Node.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FLANVAS_DIR = process.env.FLANVAS_DIR || path.resolve(here, '..', '..', 'Flanvas');
const require = createRequire(import.meta.url);
require(path.join(FLANVAS_DIR, 'src/flanvas.js'));
export const P = globalThis.FlanvasSWF = require(path.join(FLANVAS_DIR, 'src/swf/parser.js'));
globalThis.FlanvasAVM1 = require(path.join(FLANVAS_DIR, 'src/swf/avm1.js'));
require(path.join(FLANVAS_DIR, 'src/swf/player.js'));
export const F = globalThis.flanvas;
F.stage.render = () => {};

/** Plays movie data for n frames and records the display tree of each frame. */
export function trace(data, n, { scripts = false } = {}) {
	const movie = new F.swf.SWFMovie(data);
	if (scripts) movie.scripts = true;
	if (movie.avm) movie.avm.onTrace = () => {};
	F.stage.removeChildren();
	const root = movie.createRoot();
	F.stage.addChild(root);
	F._internal.drainActions();
	const out = [];
	const snap = (o) => ({
		c: o._charId !== undefined ? String(o._charId).split('~')[0] : o.constructor.name,
		m: [o.x, o.y, o.scaleX, o.scaleY, o.rotation].map(v => Math.round(v * 100) / 100),
		a: Math.round(o.alpha * 100), v: o.visible, f: o.currentFrame,
		k: o._children ? o._children.map(snap) : undefined
	});
	for (let i = 0; i < n; ++i) {
		out.push(JSON.stringify(snap(root)));
		F.stage._tick();
	}
	movie.dispose();
	F.stage.removeChildren();
	return out;
}
