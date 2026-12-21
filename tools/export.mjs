#!/usr/bin/env node
/**
 * Exports a Flanvas Studio document without the editor, to one self-contained HTML file or to
 * Lottie JSON (when <out> ends in .json):
 *
 *   node tools/export.mjs <document> <out.html> [--app]
 *   node tools/export.mjs <document> <out.json> [--transparent]
 *   node tools/export.mjs <document> <out.js | out.html> --code
 *
 * <document> is a .flanvas.json file (what File > Save copy writes, or what an LLM writes by
 * following docs/llm-guide.md), or tutorial:<id> for a built-in tutorial.
 * --app makes the version for iOS/Android web views and iframes (fills the view, with the
 * flanvasBridge control API), like File > Export for apps.
 * A .json output is Lottie, for lottie-ios, lottie-android, React Native, Flutter and
 * lottie-web (see integrate.md); --transparent leaves out the background.
 * --code writes the animation as plain Flanvas code (ActionScript 3 style JavaScript: drawing
 * functions, a class per symbol, keyframes in code) that needs only flanvas.js: a .js file is the
 * code alone, an .html file a page with flanvas.js inside (or, with --flanvas <src>, one that
 * loads it from there).
 * The Flanvas runtime is read from ../Flanvas or FLANVAS_DIR.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlayerHtml, RUNTIME_FILES } from '../src/player-html.js';
import { TUTORIALS } from '../src/tutorials.js';
import { normalize } from '../src/normalize.js';
import { toLottie } from '../src/lottie.js';
import { toCode } from '../src/codegen.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const app = args.includes('--app');
const flanvasAt = args.indexOf('--flanvas');
const flanvasSrc = flanvasAt >= 0 ? args.splice(flanvasAt, 2)[1] : null;
const [src, out] = args.filter(a => !a.startsWith('--'));
if (!src || !out) {
	console.error('usage: node tools/export.mjs <document.flanvas.json | tutorial:id> <out.html> [--app]\n       node tools/export.mjs <document.flanvas.json | tutorial:id> <out.json> [--transparent]   (Lottie)\n       node tools/export.mjs <document.flanvas.json | tutorial:id> <out.js | out.html> --code   (plain Flanvas code)');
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

if (args.includes('--code') || out.toLowerCase().endsWith('.js')) {
	const asPage = !out.toLowerCase().endsWith('.js');
	const r = toCode(JSON.parse(JSON.stringify(fixed)), asPage ? (flanvasSrc ? { flanvasSrc } : { flanvasInline: fs.readFileSync(path.join(flanvasDir, 'src/flanvas.js'), 'utf8') }) : {});
	fs.writeFileSync(out, asPage ? r.html : r.code);
	for (const w of r.warnings) console.warn('left out: ' + w);
	console.log('wrote ' + out + ' (plain Flanvas code, ' + r.info.classes + ' timeline class' + (r.info.classes === 1 ? '' : 'es') + ', ' + r.info.drawings + ' drawing' + (r.info.drawings === 1 ? '' : 's') + (asPage ? '' : '; load flanvas.js before it and set stage.canvas') + ')');
	process.exit(0);
}

if (out.toLowerCase().endsWith('.json')) {
	const r = toLottie(JSON.parse(JSON.stringify(fixed)), { background: !args.includes('--transparent') });
	fs.writeFileSync(out, JSON.stringify(r.json));
	for (const w of r.warnings) console.warn('left out: ' + w);
	console.log('wrote ' + out + ' (Lottie, ' + r.info.width + 'x' + r.info.height + ', ' + r.info.frames + ' frames at ' + r.info.fps + ' fps' + (r.info.loop ? '' : ', play once') + ')');
	if (r.markers.length) console.log('markers: ' + r.markers.map(m => m.name + ' ' + m.frame + '-' + (m.frame + m.duration - 1)).join(', '));
	process.exit(0);
}

const inline = Object.fromEntries(RUNTIME_FILES.map(f => [f, fs.readFileSync(path.join(flanvasDir, f), 'utf8')]));
fs.writeFileSync(out, buildPlayerHtml(fixed, { runtime: { inline }, embed: app }));
console.log('wrote ' + out);
