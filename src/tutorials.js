/**
 * Starter documents that show how Flanvas Studio works: each one is an ordinary document,
 * built here with the same helpers the editor uses, so it can be opened, changed and saved.
 * A "Read me" layer holds notes as comments in its frame 1 script (select it and open Actions).
 */
import { emptyPlain, plainLayer, plainKeyframe, uid } from './model.js';
import { makeShape, rectPath, ovalPath, offsetPath, formatPath, hexToFill } from './geom.js';

/* --- building blocks --- */

const fill = (hex, d, alpha = 1) => ({ fill: hexToFill(hex, alpha), d });
const line = (hex, width, d, closed = true) => ({
	line: { width, fill: hexToFill(hex), caps: 'round', joints: 'round', miterLimit: 3, scaleMode: 'normal', noClose: !closed }, d
});
const centered = (d, w, h) => offsetPath(d, -w / 2, -h / 2);
const box = (w, h) => centered(rectPath(w, h), w, h);
const circle = (r) => centered(ovalPath(r * 2, r * 2), r * 2, r * 2);

/** A square drawn with the same commands as ovalPath, so the two can shape-tween into each other. */
function squareLikeOval(size) {
	const h = size / 2;
	const at = (i) => {
		const a = i * Math.PI / 4;
		const c = Math.round(Math.cos(a)), s = Math.round(Math.sin(a));
		return i % 2 ? [h * Math.sign(Math.cos(a)), h * Math.sign(Math.sin(a))] : [h * c, h * s];
	};
	const cmds = [['M', ...at(0)]];
	for (let i = 0; i < 8; ++i) {
		const [x0, y0] = at(i), [x1, y1] = at(i + 1);
		cmds.push(['Q', (x0 + x1) / 2, (y0 + y1) / 2, x1, y1]);
	}
	cmds.push(['Z']);
	return formatPath(cmds);
}

function star(points, outer, inner) {
	const cmds = [];
	for (let i = 0; i < points * 2; ++i) {
		const r = i % 2 ? inner : outer, a = -Math.PI / 2 + i * Math.PI / points;
		cmds.push([i ? 'L' : 'M', Math.round(r * Math.cos(a) * 100) / 100, Math.round(r * Math.sin(a) * 100) / 100]);
	}
	cmds.push(['Z']);
	return formatPath(cmds);
}

/** [a, b, c, d, tx, ty] for a position, rotation (degrees) and scale. */
function at(x, y, { rotation = 0, scale = 1, scaleX = scale, scaleY = scale } = {}) {
	const r = rotation * Math.PI / 180, cos = Math.cos(r), sin = Math.sin(r);
	const round = (v) => Math.round(v * 1e6) / 1e6;
	return [round(scaleX * cos), round(scaleX * sin), round(-scaleY * sin), round(scaleY * cos), x, y];
}

function start(meta) {
	const doc = emptyPlain(meta);
	doc.timelines.main.layers = [];
	return doc;
}
function shapeChar(doc, paths) {
	const id = uid('s');
	doc.chars[id] = makeShape(paths);
	return id;
}
function symbol(doc, name, layers) {
	const id = uid('sym');
	doc.chars[id] = { type: 'symbol', kind: 'movieclip', name };
	doc.timelines[id] = { layers };
	return id;
}
/** One element (the same instance across keyframes keeps its id, which is what a motion tween follows). */
function el(id, char, matrix, extra = {}) { return Object.assign({ id, char, z: 0, matrix }, extra); }
function key(frame, elements = [], opts = {}) {
	const k = plainKeyframe(frame, Object.fromEntries(elements.map((e, z) => [e.id, Object.assign({}, e, { z })])));
	return Object.assign(k, opts);
}
function layer(name, frames, keyframes, opts = {}) {
	return Object.assign(plainLayer(name, frames, keyframes), opts);
}
function readMe(frames, text) {
	const script = text.trim().split('\n').flatMap(l => wrap(l.trim(), 46)).map(l => ('// ' + l).trimEnd()).join('\n');
	return layer('Read me', frames, [key(0, [], { script })], { locked: true });
}

/** Word-wraps a line so notes fit the Actions panel; "- " bullets get a hanging indent. */
function wrap(text, width) {
	const indent = text.startsWith('- ') ? '  ' : '';
	const out = [];
	let cur = '';
	for (const word of text.split(' ')) {
		if (cur && (cur + ' ' + word).length > width) { out.push(cur); cur = indent + word; } else cur = cur ? cur + ' ' + word : word;
	}
	out.push(cur);
	return out;
}

/* --- the tutorials --- */

function basics() {
	const doc = start({ title: 'Start here: drawing and the stage', background: [250, 248, 240] });
	const sky = shapeChar(doc, [fill('#9fd3f5', rectPath(550, 260))]);
	const grass = shapeChar(doc, [fill('#7cc36b', rectPath(550, 140))]);
	const sun = shapeChar(doc, [fill('#ffd23f', circle(40)), line('#f2a900', 4, circle(40))]);
	const house = shapeChar(doc, [fill('#e4572e', box(120, 90)), line('#7a2a12', 3, box(120, 90))]);
	const roof = shapeChar(doc, [fill('#4b3f72', 'M-75 0L0 -55L75 0Z')]);
	const door = shapeChar(doc, [fill('#7a2a12', box(28, 46))]);
	const path = shapeChar(doc, [line('#c9a66b', 6, 'M0 0Q40 40 10 80Q-20 120 30 140', false)]);
	doc.timelines.main.layers = [
		readMe(1, `
			Welcome to Flanvas Studio! This scene is made of plain drawn shapes on two layers.
			Try it:
			- V selects. Click a shape, drag it, or use the corner handles to scale and rotate.
			- R draws rectangles, O ovals, N lines and Y pencil strokes. Hold Shift for squares and circles.
			- Set colors in the toolbar on the left before drawing, or select a shape and change them in Properties.
			- The eye and lock icons in the timeline hide or lock a whole layer.
			- Ctrl+Z undoes, and your work is saved in this browser automatically.
			- Share (top right) gives you a link: anyone who opens it edits this document with you live.
			Next: open the "Motion tween" sample.`),
		layer('House', 1, [key(0, [
			el('path', path, at(270, 280)),
			el('house', house, at(250, 235)),
			el('roof', roof, at(250, 190)),
			el('door', door, at(270, 257))
		])]),
		layer('Background', 1, [key(0, [
			el('sky', sky, at(0, 0)),
			el('grass', grass, at(0, 260)),
			el('sun', sun, at(460, 70))
		])], { locked: true })
	];
	return doc;
}

function motionTween() {
	const doc = start({ title: 'Motion tween', fps: 24 });
	const ball = shapeChar(doc, [fill('#3a86ff', circle(22))]);
	const ball2 = shapeChar(doc, [fill('#ff006e', circle(22))]);
	const square = shapeChar(doc, [fill('#8338ec', box(60, 60))]);
	const F = 48;
	doc.timelines.main.layers = [
		readMe(F, `
			A motion tween moves, turns, scales or fades one thing between two keyframes.
			Each layer here has a keyframe at frame 1 and another at frame 48, and the first keyframe has Tween: Motion.
			- Press Enter to play in the editor, or drag the red playhead.
			- Click a keyframe (a dot in the timeline) to see its Tween and Ease settings in Properties.
			  Ease goes from -100 (start slowly) to 100 (end slowly).
			- To make your own: draw something, convert it to a symbol (F8) if you like,
			  click a later frame and press F6 to add a keyframe, move the object there,
			  then right-click a frame in between and choose "Create motion tween".
			Next: open the "Shape tween" sample.`),
		layer('Linear', F, [
			key(0, [el('a', ball, at(50, 80))], { tween: 'motion' }),
			key(F - 1, [el('a', ball, at(500, 80))])
		]),
		layer('Ease out', F, [
			key(0, [el('b', ball2, at(50, 160))], { tween: 'motion', ease: 100 }),
			key(F - 1, [el('b', ball2, at(500, 160))])
		]),
		layer('Turn, grow and fade', F, [
			key(0, [el('c', square, at(90, 300, { scale: 0.6 }))], { tween: 'motion', ease: -50 }),
			key(F - 1, [el('c', square, at(460, 300, { rotation: 170, scale: 1.6 }), { cxform: [1, 1, 1, 0.15, 0, 0, 0, 0] })])
		])
	];
	return doc;
}

function shapeTween() {
	const doc = start({ title: 'Shape tween' });
	const sq = shapeChar(doc, [fill('#fb5607', squareLikeOval(140))]);
	const ci = shapeChar(doc, [fill('#3a86ff', circle(70))]);
	const sq2 = shapeChar(doc, [fill('#06d6a0', squareLikeOval(140))]);
	const F = 61;
	doc.timelines.main.layers = [
		readMe(F, `
			A shape tween morphs one drawn shape into another, including its colors.
			Here an orange square becomes a blue circle and then a green square.
			- Press Enter to play it, or step through frames with , and .
			- Shape tweens work on drawn shapes, not symbols. They need shapes drawn the same way
			  (the same number of points), like a rectangle into a rectangle or an oval into an oval.
			- To make your own: draw a shape, press F6 at a later frame, change the shape's colors
			  or size there, then right-click in between and choose "Create shape tween".`),
		layer('Morph', F, [
			key(0, [el('m', sq, at(275, 200))], { tween: 'shape' }),
			key(30, [el('m', ci, at(275, 200))], { tween: 'shape', ease: 60 }),
			key(60, [el('m', sq2, at(275, 200, { rotation: 45 }))])
		])
	];
	return doc;
}

function symbols() {
	const doc = start({ title: 'Symbols: a car with spinning wheels', background: [235, 244, 250] });
	const tyre = shapeChar(doc, [fill('#222222', circle(22)), fill('#bbbbbb', circle(9)), line('#888888', 3, 'M0 -20L0 20', false), line('#888888', 3, 'M-20 0L20 0', false)]);
	const W = 24;
	const wheel = symbol(doc, 'Wheel', [layer('Tyre', W, [
		key(0, [el('t', tyre, at(0, 0))], { tween: 'motion' }),
		key(8, [el('t', tyre, at(0, 0, { rotation: 120 }))], { tween: 'motion' }),
		key(16, [el('t', tyre, at(0, 0, { rotation: 240 }))], { tween: 'motion' }),
		key(W - 1, [el('t', tyre, at(0, 0, { rotation: 345 }))])
	])]);
	const body = shapeChar(doc, [fill('#e63946', 'M-90 10L-90 -20L-50 -22L-25 -50L40 -50L65 -22L90 -18L90 10Z'), fill('#a8dadc', 'M-20 -44L35 -44L52 -24L-38 -24Z')]);
	const car = symbol(doc, 'Car', [
		layer('Wheels', 1, [key(0, [el('w1', wheel, at(-55, 12)), el('w2', wheel, at(55, 12))])]),
		layer('Body', 1, [key(0, [el('b', body, at(0, 0))])])
	]);
	const road = shapeChar(doc, [fill('#555555', rectPath(550, 80)), line('#ffffff', 4, 'M0 40L550 40', false)]);
	const F = 72;
	doc.timelines.main.layers = [
		readMe(F, `
			A symbol is a reusable object with its own timeline. Here "Wheel" spins on its own timeline,
			"Car" contains two Wheel instances, and the main timeline drives the Car across the road.
			- Double-click the car to edit the Car symbol, then double-click a wheel to edit Wheel.
			  The path at the top of the stage shows where you are; press Esc to go back out.
			- The Library tab lists every symbol. Drag one onto the stage to place another instance.
			- Edit a symbol once and every instance changes.
			- To make your own: select shapes and press F8 (Convert to symbol).`),
		layer('Car', F, [
			key(0, [el('car', car, at(-110, 290))], { tween: 'motion' }),
			key(F - 1, [el('car', car, at(660, 290))])
		]),
		layer('Road', F, [key(0, [el('road', road, at(0, 300))])], { locked: true })
	];
	return doc;
}

function masks() {
	const doc = start({ title: 'Mask layer: a spotlight', background: [20, 20, 30] });
	const colors = ['#ff595e', '#ffca3a', '#8ac926', '#1982c4', '#6a4c93'];
	const stripes = shapeChar(doc, colors.map((c, i) => fill(c, offsetPath(rectPath(110, 400), i * 110, 0))));
	const label = shapeChar(doc, [line('#ffffff', 10, 'M120 200L230 200M275 140L275 260M320 200L430 200', false)]);
	const spot = shapeChar(doc, [fill('#ffffff', circle(80))]);
	const F = 60;
	const mask = layer('Spotlight (mask)', F, [
		key(0, [el('s', spot, at(90, 120))], { tween: 'motion', ease: 50 }),
		key(30, [el('s', spot, at(460, 280))], { tween: 'motion', ease: 50 }),
		key(F - 1, [el('s', spot, at(90, 120))])
	], { type: 'mask', maskCount: 2 });
	doc.timelines.main.layers = [
		readMe(F, `
			A mask layer shows the layers under it only where the mask has shapes.
			The circle on "Spotlight (mask)" moves around, and only the stripes and lines under it show.
			- Press Enter to play it, or drag the playhead.
			- To move the spotlight, click the circle on frame 1, 31 or 60 and drag it. Lock the layers below so you don't grab the stripes.
			- Right-click a layer name to turn masking on or off and to choose how many layers below it are masked.`),
		mask,
		layer('Lines', F, [key(0, [el('l', label, at(0, 0))])]),
		layer('Stripes', F, [key(0, [el('st', stripes, at(0, 0))])])
	];
	return doc;
}

function scripts() {
	const doc = start({ title: 'Frame scripts and labels' });
	const ball = shapeChar(doc, [fill('#ff9f1c', circle(30)), line('#c76d00', 3, circle(30))]);
	const floor = shapeChar(doc, [fill('#2ec4b6', rectPath(550, 30))]);
	const F = 60;
	doc.timelines.main.layers = [
		layer('Actions', F, [
			key(0, [], { label: 'intro', script: `// Frame scripts are JavaScript. They run in Preview (Ctrl+Enter) and in exported HTML.
// "this" is the timeline the script is on (here, the main movie).
console.log('Frame 1: the ball drops in.');` }),
			key(20, [], { label: 'bounce', script: `console.log('Frame 21: the "bounce" label. The ball bounces from here on.');` }),
			key(F - 1, [], { script: `// Jump back to a label instead of starting over from frame 1.
this.gotoAndPlay('bounce');` })
		]),
		readMe(F, `
			Keyframes can carry a label and a script.
			- The Actions layer has scripts on frames 1, 21 and 60, and labels "intro" and "bounce".
			  Click one of its keyframes and open the Actions tab (F9) to read or change its script.
			- Press Ctrl+Enter to preview: the console under the movie shows each console.log.
			  The last frame jumps back to the "bounce" label, so the drop only plays once.
			- Scripts can use the Flanvas API, which follows ActionScript 3: stop(), play(),
			  gotoAndPlay('label'), getChildByName('name'), addEventListener('click', ...) and so on.
			- Scripts don't run when you press Enter in the editor, only in Preview and exports.`),
		layer('Ball', F, [
			key(0, [el('b', ball, at(275, -40))], { tween: 'motion', ease: -100 }),
			key(20, [el('b', ball, at(275, 340))], { tween: 'motion', ease: 100 }),
			key(40, [el('b', ball, at(275, 160, { scaleX: 0.9, scaleY: 1.1 }))], { tween: 'motion', ease: -100 }),
			key(F - 1, [el('b', ball, at(275, 340))])
		]),
		layer('Floor', F, [key(0, [el('f', floor, at(0, 370))])], { locked: true })
	];
	return doc;
}

function interactive() {
	const doc = start({ title: 'Interactive: buttons that control a symbol', background: [30, 34, 48] });
	const starShape = shapeChar(doc, [fill('#ffd23f', star(5, 70, 30)), line('#f29e00', 4, star(5, 70, 30))]);
	const S = 24;
	const spinner = symbol(doc, 'Star', [layer('Star', S, [
		key(0, [el('s', starShape, at(0, 0))], { tween: 'motion' }),
		key(12, [el('s', starShape, at(0, 0, { rotation: 180 }))], { tween: 'motion' }),
		key(S - 1, [el('s', starShape, at(0, 0, { rotation: 345 }))])
	])]);
	const button = (color, glyph) => {
		const face = shapeChar(doc, [fill(color, box(110, 44)), line('#ffffff', 2, box(110, 44)), fill('#ffffff', glyph)]);
		return symbol(doc, color === '#2a9d8f' ? 'Play button' : 'Stop button', [layer('Face', 1, [key(0, [el('f', face, at(0, 0))])])]);
	};
	const playBtn = button('#2a9d8f', 'M-8 -12L14 0L-8 12Z');
	const stopBtn = button('#e76f51', 'M-11 -11L11 -11L11 11L-11 11Z');
	doc.timelines.main.layers = [
		layer('Actions', 1, [key(0, [], { script: `// Runs once, when the movie starts (in Preview or an exported page).
// Instances are found by the name set in Properties > Instance name.
const star = this.getChildByName('star');
const playButton = this.getChildByName('playButton');
const stopButton = this.getChildByName('stopButton');

star.stop();
for (const b of [playButton, stopButton]) b.buttonMode = true; // hand cursor

playButton.addEventListener('click', () => { star.play(); console.log('play'); });
stopButton.addEventListener('click', () => { star.stop(); console.log('stop at frame ' + star.currentFrame); });

// Click the star itself to make it bigger, and tell the page or app hosting the movie.
star.buttonMode = true;
star.addEventListener('click', () => {
  star.scaleX = star.scaleY = star.scaleX >= 1.6 ? 1 : star.scaleX + 0.2;
  movie.emit('starTapped', { scale: star.scaleX }); // an iOS/Android app gets this event
});` })]),
		readMe(1, `
			Scripts and symbols together: the frame 1 script on "Actions" finds the three symbol instances
			by name and adds click handlers to them.
			- Press Ctrl+Enter, then click Play, Stop and the star.
			- Select the star or a button and look at "Instance name" in Properties: that is the name the script uses.
			- Change the script (Actions tab) and preview again to try your own ideas.
			- movie.emit() sends an event to whatever hosts the movie: a web page, or an iOS or Android app using FlanvasView (File > Export for apps).`),
		layer('Controls', 1, [key(0, [
			el('pb', playBtn, at(205, 340), { name: 'playButton' }),
			el('sb', stopBtn, at(345, 340), { name: 'stopButton' }),
			el('st', spinner, at(275, 170), { name: 'star' })
		])])
	];
	return doc;
}

export const TUTORIALS = {
	'start-here': basics,
	'motion-tween': motionTween,
	'shape-tween': shapeTween,
	symbols,
	masks,
	scripts,
	interactive
};
