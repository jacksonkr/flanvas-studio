#!/usr/bin/env node
/**
 * Exports a Flanvas Studio document to a single, self-contained HTML file, without the editor:
 *
 *   node tools/export.mjs <document> <out.html> [--app]
 *
 * <document> is a .flanvas.json file (what File > Save copy writes, or what an LLM writes by
 * following docs/llm-guide.md), or tutorial:<id> for a built-in tutorial.
 * --app makes the version for iOS/Android web views and iframes (fills the view, with the
 * flanvasBridge control API), like File > Export for apps.
 * The Flanvas runtime is read from ../Flanvas or FLANVAS_DIR.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlayerHtml, RUNTIME_FILES } from '../src/player-html.js';
import { TUTORIALS } from '../src/tutorials.js';
import { normalize } from '../src/normalize.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const app = args.includes('--app');
const [src, out] = args.filter(a => !a.startsWith('--'));
if (!src || !out) {
	console.error('usage: node tools/export.mjs <document.flanvas.json | tutorial:id> <out.html> [--app]');
	process.exit(2);
}

let doc;
if (src.startsWith('tutorial:')) {
	const make = TUTORIALS[src.slice(9)];
	if (!make) { console.error('No tutorial "' + src.slice(9) + '". Tutorials: ' + Object.keys(TUTORIALS).join(', ')); process.exit(2); }
	doc = make();
} else {
	const json = JSON.parse(fs.readFileSync(src, 'utf8'));
	doc = json.format === 'flanvas-studio' ? json.document : json;
}
const { doc: fixed, notes } = normalize(doc);
for (const n of notes) console.warn('note: ' + n);

const flanvasDir = process.env.FLANVAS_DIR || path.resolve(here, '..', '..', 'Flanvas');
const inline = Object.fromEntries(RUNTIME_FILES.map(f => [f, fs.readFileSync(path.join(flanvasDir, f), 'utf8')]));
fs.writeFileSync(out, buildPlayerHtml(fixed, { runtime: { inline }, embed: app }));
console.log('wrote ' + out);
