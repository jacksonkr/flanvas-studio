import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { P, trace, FLANVAS_DIR } from './helpers.mjs';
import { importSwf } from '../src/import-swf.js';
import { compile } from '../src/compile.js';

const dir = path.join(FLANVAS_DIR, 'examples/swf');
const samples = fs.readdirSync(dir).filter(f => f.endsWith('.swf'));
const extra = (process.env.EXTRA_SWFS || '').split(path.delimiter).filter(Boolean);

for (const file of [...samples.map(f => path.join(dir, f)), ...extra]) {
	test('import + compile plays like the original: ' + path.basename(file), async () => {
		const original = await P.parse(fs.readFileSync(file));
		const frames = Math.min(60, Math.max(4, original.frameCount * 2));
		const expected = trace(original, frames);
		const doc = importSwf(await P.parse(fs.readFileSync(file)), P, path.basename(file));
		const json = JSON.parse(JSON.stringify(doc)); // a document survives JSON (and so Yjs)
		const { movie } = compile(json);
		const got = trace(P.revive(movie), frames);
		for (let i = 0; i < frames; ++i) assert.strictEqual(got[i], expected[i], 'frame ' + (i + 1));
	});
}
