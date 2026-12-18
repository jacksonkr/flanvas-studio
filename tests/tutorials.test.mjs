import test from 'node:test';
import assert from 'node:assert';
import { P, F, trace } from './helpers.mjs';
import { TUTORIALS } from '../src/tutorials.js';
import { SAMPLES } from '../src/samples.js';
import { compile } from '../src/compile.js';
import { lerpShapes } from '../src/geom.js';

function play(doc, frames) {
	const json = JSON.parse(JSON.stringify(doc)); // as stored (and synced) documents are
	const { movie } = compile(json, { includeHidden: true, scripts: true });
	return trace(P.revive(movie), frames, { scripts: true });
}

for (const [id, make] of Object.entries(TUTORIALS)) {
	test('tutorial plays with its scripts: ' + id, () => {
		const errors = [];
		const err = console.error, log = console.log;
		console.error = (...a) => errors.push(a.join(' '));
		console.log = () => {};
		try {
			const frames = play(make(), 80);
			assert.strictEqual(frames.length, 80);
			assert.ok(frames.some((f, i) => i && f !== frames[0]) || id === 'start-here' || id === 'interactive', 'something moves');
		} finally { console.error = err; console.log = log; }
		assert.deepStrictEqual(errors, []);
	});
}

test('every tutorial is listed on the start screen, and every listed tutorial exists', () => {
	const listed = SAMPLES.flatMap(g => g.items).map(i => i[1]).filter(p => p.startsWith('tutorial:')).map(p => p.slice(9));
	assert.deepStrictEqual(listed.sort(), Object.keys(TUTORIALS).sort());
});

test('shape tween sample morphs (its shapes have matching structure)', () => {
	const doc = TUTORIALS['shape-tween']();
	const kfs = doc.timelines.main.layers.find(l => l.name === 'Morph').keyframes;
	const char = (k) => doc.chars[Object.values(k.elements)[0].char];
	assert.ok(lerpShapes(char(kfs[0]), char(kfs[1]), 0.5));
	assert.ok(lerpShapes(char(kfs[1]), char(kfs[2]), 0.5));
});

test('interactive sample: buttons control the star', () => {
	const { movie } = compile(JSON.parse(JSON.stringify(TUTORIALS.interactive())), { scripts: true });
	const m = new F.swf.SWFMovie(P.revive(movie));
	m.scripts = true;
	const log = [];
	const out = console.log;
	console.log = (...a) => log.push(a.join(' '));
	try {
		F.stage.removeChildren();
		const root = m.createRoot();
		F.stage.addChild(root);
		F._internal.drainActions();
		for (let i = 0; i < 5; ++i) F.stage._tick();
		const star = root.getChildByName('star');
		const before = star.currentFrame;
		F.stage._tick();
		assert.strictEqual(star.currentFrame, before, 'star starts stopped');
		root.getChildByName('playButton').dispatchEvent(new F.MouseEvent('click'));
		F.stage._tick(); F.stage._tick();
		assert.notStrictEqual(star.currentFrame, before, 'play starts it');
		root.getChildByName('stopButton').dispatchEvent(new F.MouseEvent('click'));
		const stopped = star.currentFrame;
		F.stage._tick();
		assert.strictEqual(star.currentFrame, stopped, 'stop stops it');
		assert.deepStrictEqual(log.filter(l => l === 'play').length, 1, 'the frame 1 script ran once');
	} finally {
		console.log = out;
		m.dispose();
		F.stage.removeChildren();
	}
});
