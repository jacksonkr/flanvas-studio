#!/usr/bin/env node
/**
 * flanvas-mcp: an MCP server that lets Claude (or any MCP client) work in Flanvas Studio.
 *
 * It talks to the client over stdio and to Studio, open in the user's browser, over a local
 * WebSocket (bridge.mjs). Studio does the work on the open document, so the user sees every
 * change live and can undo it.
 *
 *   flanvas-mcp [--dir PATH] [--port N] [--studio URL] [--no-open]
 *
 *   --dir     where saved and exported files go (default: the current folder, or
 *             Documents/Flanvas when the current folder is a system folder)
 *   --port    the first port to try for Studio's connection (default 7428)
 *   --studio  Studio's address (default https://jacksonkr.github.io/flanvas-studio/)
 *   --no-open never open the browser; the user opens Studio and presses Connect
 *   --browser the browser to open Studio in: "default", or a browser's name or path (default:
 *             Chrome, Edge or Brave when one is installed, since Firefox and Safari don't let
 *             the page connect to this server)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { Bridge, PORTS } from './bridge.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));

function arg(name, def) {
	const i = process.argv.indexOf('--' + name);
	return i > 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : def;
}
const STUDIO = new URL(arg('studio', process.env.FLANVAS_STUDIO_URL || 'https://jacksonkr.github.io/flanvas-studio/'));
const NO_OPEN = process.argv.includes('--no-open');
const FIRST_PORT = +arg('port', 0) || PORTS[0];
const DIR = path.resolve(arg('dir', process.env.FLANVAS_MCP_DIR || defaultDir()));

function defaultDir() {
	const cwd = process.cwd();
	const unsuitable = cwd === path.parse(cwd).root || /system32|program files|[\\/]appdata[\\/]|[\\/]applications[\\/]/i.test(cwd);
	return unsuitable ? path.join(os.homedir(), 'Documents', 'Flanvas') : cwd;
}
const log = (...a) => console.error('[flanvas-mcp]', ...a);

const bridge = new Bridge({ origins: [STUDIO.origin], dir: DIR, version: pkg.version });
const port = await bridge.listen(Array.from({ length: 10 }, (_, i) => FIRST_PORT + i));
log('waiting for Flanvas Studio on ws://127.0.0.1:' + port + '; files go to ' + DIR);
bridge.on('connected', (c) => log('Studio connected' + (c.doc ? ': ' + c.doc.title : '')));
bridge.on('disconnected', () => log('Studio disconnected'));

const studioLink = (docId) => {
	const u = new URL(STUDIO.href);
	u.searchParams.set('claude', String(port));
	if (docId) u.hash = 'doc=' + encodeURIComponent(docId);
	return u.href;
};

/**
 * The browser to open Studio in. Studio is an https page and this server is on ws://127.0.0.1:
 * Chromium browsers allow that connection, Firefox and Safari refuse it, so prefer Chromium
 * over the user's default browser when one is installed.
 */
function chromium() {
	const want = arg('--browser', '');
	if (want === 'default') return null;
	if (want) return process.platform === 'darwin' && !want.includes('/') ? { app: want } : { exe: want };
	if (process.platform === 'darwin') {
		for (const app of ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium', 'Arc', 'Vivaldi'])
			for (const dir of ['/Applications', path.join(os.homedir(), 'Applications')]) if (fs.existsSync(path.join(dir, app + '.app'))) return { app };
		return null;
	}
	if (process.platform === 'win32') {
		const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
		for (const rel of ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'])
			for (const r of roots) { const f = path.join(r, rel); if (fs.existsSync(f)) return { exe: f }; }
		return null;
	}
	for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser']) {
		const r = spawnSync('which', [name], { encoding: 'utf8' });
		if (r.status === 0 && r.stdout.trim()) return { exe: r.stdout.trim() };
	}
	return null;
}

function openBrowser(url) {
	const b = chromium();
	const [cmd, args] = b && b.app ? ['open', ['-a', b.app, url]]
		: b && b.exe ? [b.exe, [url]]
		: process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
		: process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
	log('opening Studio in ' + (b ? b.app || b.exe : 'the default browser') + ': ' + url);
	try { spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref(); return true; } catch (e) { log('could not open a browser:', e.message); return false; }
}

let opened = false;
async function openStudio(docId) {
	if (bridge.connected) return true;
	if (!NO_OPEN) { opened = openBrowser(studioLink(docId)) || opened; }
	return bridge.waitForClient(NO_OPEN ? 5000 : 30000);
}

const notConnected = () => 'Flanvas Studio is not connected, so the tools that build, render and export animations can\'t run yet. '
	+ 'Stop here and ask the user to open ' + studioLink() + ' in Chrome, Edge or Brave'
	+ (NO_OPEN ? ' (or press Connect in Studio\'s "✳ Claude" dialog)' : '')
	+ ', and to allow it if the browser asks whether the page may reach apps on this device. '
	+ 'When they say it is open, call open_studio and carry on. Don\'t look for another way to make the animation (such as cloning repositories or writing Lottie by hand): nothing else checks the result. '
	+ 'A .flanvas.json the user already has can still become Lottie without Studio: export_media with format "lottie" and file.';

/** Sends a command to Studio, opening Studio first if this session never has. */
async function studio(cmd, args, ms) {
	if (!bridge.connected) {
		const ok = opened || NO_OPEN ? await bridge.waitForClient(4000) : await openStudio();
		if (!ok) throw new Error(notConnected());
	}
	return bridge.request(cmd, args, ms);
}

const text = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 1) }] });
const failed = (e) => ({ isError: true, content: [{ type: 'text', text: e && e.message ? e.message : String(e) }] });
const tool = (fn) => async (args) => { try { return await fn(args || {}); } catch (e) { return failed(e); } };

/** A path inside DIR (or absolute), with the extension it must have. */
function filePath(p, ext, fallback) {
	let f = p ? String(p) : fallback;
	if (!f.toLowerCase().endsWith(ext)) f += ext;
	return path.resolve(DIR, f);
}

/** The document checker and Lottie converter, run here without Studio (copied into lib/ when the package is packed). */
async function converter() {
	for (const dir of ['./lib/', '../src/']) {
		try {
			const [{ toLottie }, { normalize }] = await Promise.all([import(dir + 'lottie.js'), import(dir + 'normalize.js')]);
			return { toLottie, normalize };
		} catch (e) { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; }
	}
	throw new Error('The Lottie converter is missing from this install of flanvas-mcp; export with Studio connected instead.');
}

/** Converts a saved .flanvas.json to Lottie here, the way Studio's export does. */
async function lottieFromFile(file, background) {
	const src = path.resolve(DIR, String(file));
	let json;
	try { json = JSON.parse(fs.readFileSync(src, 'utf8')); } catch (e) { throw new Error('Could not read ' + src + ': ' + e.message); }
	const { toLottie, normalize } = await converter();
	const { doc, notes } = normalize(json.format === 'flanvas-studio' ? json.document : json);
	if (/^#[0-9a-f]{6}$/i.test(background || '')) {
		const h = background.slice(1);
		doc.meta = Object.assign({}, doc.meta, { background: [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)) });
	}
	const r = toLottie(doc, { background: background !== 'transparent' });
	const base64 = Buffer.from(JSON.stringify(r.json)).toString('base64');
	const slug = (doc.meta.title || path.basename(src).replace(/\.flanvas\.json$|\.json$/i, '')).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'movie';
	return { name: slug + '.json', base64, mime: 'application/json', notes, info: Object.assign(r.info, { markers: r.markers, warnings: r.warnings }) };
}

function guide() { return bundled('llms.txt'); }
function bundled(name) {
	for (const f of [path.join(here, name), path.join(here, '..', name)]) {
		try { return fs.readFileSync(f, 'utf8'); } catch (e) { /* next */ }
	}
	return null;
}

const server = new McpServer({ name: 'flanvas', version: pkg.version }, {
	instructions: `Flanvas Studio is a Flash-style animation editor that runs in the user's browser; its movies play on web pages and in iOS and Android apps. These tools build and edit animations in it directly: the user watches your changes happen live, can edit alongside you, and can undo your changes with Ctrl+Z.

How to work:
1. Read format_guide once: it describes the document format (layers, keyframes, tweens, shapes, symbols, scripts). Frames count from 0 in documents and in these tools.
2. Studio opens and connects by itself on the first tool that needs it (open_studio does it explicitly). If it doesn't connect, stop and ask the user to open it, as the error says, then carry on; don't try to make the animation another way.
3. Make a new animation with new_document. To change the open one, call get_document, then edit_document for targeted changes (it keeps everything else, including the user's own edits) or replace_document to rewrite it. Read the document again before editing if the user may have changed it.
4. Look at your work: render_frames with a few frames (for example [0, 24, 48]) shows them as one picture. Fix what looks wrong. run_movie plays it with scripts and reports console output and events.
5. When the user wants files: save_document writes the .flanvas.json, export_html writes a web page, (kind "app") a movie for iOS/Android apps and iframes, or (kind "code") the animation as plain Flanvas code, and export_media writes Lottie JSON (native vector playback in iOS, Android, React Native, Flutter and web apps), an animated GIF, MP4/WebM video, PNG sequence, sprite sheet or still image.
6. When the animation is for the user's own app or site: read integration_guide, look at the project to see what it is (Xcode, Gradle, package.json, pubspec.yaml), export Lottie straight into the right folder with export_media's path (an absolute path when the project isn't the working folder), add the player package and the code that plays it, and tell the user what you changed. Use frame labels for sections the app plays by name, and say what the export reports as left out.
Aim for polished results: a considered palette, eased motion, and a layout that uses the whole stage.`
});

const doc = z.record(z.string(), z.any());

server.registerTool('format_guide', {
	title: 'Flanvas document format',
	description: 'The guide to the Flanvas Studio document format (llms.txt). Read it before writing or editing documents.',
	annotations: { readOnlyHint: true }
}, tool(async () => {
	const g = guide();
	if (g) return text(g);
	const r = await fetch(new URL('llms.txt', STUDIO)).catch(() => null);
	if (r && r.ok) return text(await r.text());
	throw new Error('The format guide is not available; it is at ' + new URL('llms.txt', STUDIO).href);
}));

server.registerTool('open_studio', {
	title: 'Open Flanvas Studio',
	description: 'Opens Flanvas Studio in the user\'s browser (optionally on a document id from list_documents) and waits for it to connect. Does nothing if Studio is already connected.',
	inputSchema: { document_id: z.string().optional().describe('A document to open') }
}, tool(async ({ document_id }) => {
	if (bridge.connected) {
		if (document_id) return text(await bridge.request('open_document', { id: document_id }));
		return text({ connected: true, document: bridge.client.doc });
	}
	if (!(await openStudio(document_id))) throw new Error(notConnected());
	return text({ connected: true, document: bridge.client.doc, files: DIR });
}));

server.registerTool('studio_status', {
	title: 'Studio status',
	description: 'Whether Studio is connected, which document is open, where files are saved, and the link that opens Studio.',
	annotations: { readOnlyHint: true }
}, tool(async () => {
	const s = { connected: bridge.connected, link: studioLink(), files: DIR };
	if (bridge.connected) Object.assign(s, await bridge.request('status'));
	return text(s);
}));

server.registerTool('list_documents', {
	title: 'List documents',
	description: 'The documents saved in Studio in the user\'s browser, most recent first.',
	annotations: { readOnlyHint: true }
}, tool(async () => text(await studio('list_documents'))));

server.registerTool('open_document', {
	title: 'Open a document',
	description: 'Opens one of the documents from list_documents in Studio.',
	inputSchema: { id: z.string() }
}, tool(async ({ id }) => text(await studio('open_document', { id }))));

server.registerTool('new_document', {
	title: 'New document',
	description: 'Creates a new document in Studio from a document in the format of format_guide, and opens it. Returns notes about anything that was assumed; mistakes come back as an error listing each problem.',
	inputSchema: { document: doc.describe('The whole document: {title, width, height, fps, background, symbols?, layers}') }
}, tool(async ({ document }) => text(await studio('new_document', { document }))));

server.registerTool('get_document', {
	title: 'Read the open document',
	description: 'The document open in Studio, in the format of format_guide, with every id. Shapes are stored as path data; pass include_shapes: false to leave them out (as {"keep": true}) when you only need the structure. Characters too big to show (images, fonts) are also {"keep": true}; leave those as they are and they are kept when you write the document back.',
	inputSchema: { include_shapes: z.boolean().optional() },
	annotations: { readOnlyHint: true }
}, tool(async ({ include_shapes }) => text(await studio('get_document', { include_shapes }))));

server.registerTool('replace_document', {
	title: 'Replace the open document',
	description: 'Replaces the open document with this one (one undoable step for the user). Keep the ids of what stays the same. Use edit_document for small changes.',
	inputSchema: { document: doc }
}, tool(async ({ document }) => text(await studio('replace_document', { document }))));

server.registerTool('edit_document', {
	title: 'Edit the open document',
	description: `Applies small edits to the open document, in order, as one undoable step. Layers are named by name or id; "timeline" is a symbol name (the main timeline by default); frames count from 0. Elements, keyframes and layers are written as in format_guide. Ops:
- {op: "set_document", title?, width?, height?, fps?, background?}
- {op: "add_layer", layer: {name, keyframes, ...}, index? (0 = top, the default), timeline?}
- {op: "update_layer", layer, set: {name?, type?, maskCount?, visible?, locked?, frames?}, timeline?}
- {op: "replace_layer", layer, with: {whole layer}, timeline?}
- {op: "remove_layer", layer, timeline?}
- {op: "set_keyframe", layer, frame, keyframe: {tween?, ease?, label?, script?, elements?}, timeline?} creates the keyframe (copying the elements before it, like F6) or changes the given fields
- {op: "remove_keyframe", layer, frame, timeline?}
- {op: "set_element", layer, frame, element: {id, ...}, timeline?} adds the element, or changes the given fields of the element with that id (creating the keyframe if needed)
- {op: "remove_element", layer, frame, id, timeline?}
- {op: "set_symbol", name, layers?, linkage?, kind?} creates a symbol or changes the given fields
- {op: "remove_symbol", name} removes it and every element that uses it
- {op: "set_shape", id, shape: {paths | d | rect | circle | ...}} creates or redraws a shape character that elements use with "char": id`,
	inputSchema: { ops: z.array(z.object({ op: z.string() }).passthrough()).min(1) }
}, tool(async ({ ops }) => text(await studio('edit_document', { ops }))));

server.registerTool('render_frames', {
	title: 'Look at frames',
	description: 'Pictures of the open document\'s main timeline. Several frames come back as one contact sheet, labeled. mode "playback" (the default) shows what a viewer sees at that frame, with nested symbols animating and frame scripts running; "timeline" jumps straight to each frame.',
	inputSchema: {
		frames: z.array(z.number().int().min(0)).max(16).optional().describe('0-based frames; the frame the user is on by default'),
		mode: z.enum(['playback', 'timeline']).optional(),
		scale: z.number().min(0.1).max(2).optional().describe('1 = the stage size (default)')
	},
	annotations: { readOnlyHint: true }
}, tool(async (a) => {
	const r = await studio('render', a, 60000);
	const notes = r.frames.filter(f => f.mainFrame !== f.frame).map(f => 'frame ' + f.frame + ': the main timeline is on frame ' + f.mainFrame + (f.playing ? '' : ' (a script stopped it)'));
	const extra = [...notes, ...r.logs.map(l => 'console ' + l), ...r.events.map(e => 'event ' + e.name + ' ' + JSON.stringify(e.data ?? null))];
	return { content: [{ type: 'text', text: 'Frames ' + r.frames.map(f => f.frame).join(', ') + (extra.length ? '\n' + extra.join('\n') : '') }, { type: 'image', data: r.image, mimeType: 'image/png' }] };
}));

server.registerTool('run_movie', {
	title: 'Run the movie',
	description: 'Plays the open document from the start for some seconds with its scripts, and reports console output, errors and movie.emit events, with a picture of where it ended.',
	inputSchema: { seconds: z.number().min(0.1).max(60).optional().describe('default 3'), scale: z.number().min(0.1).max(2).optional() },
	annotations: { readOnlyHint: true }
}, tool(async (a) => {
	const r = await studio('run', a, 60000);
	const f = r.frames[0];
	const lines = ['Ended on main timeline frame ' + f.mainFrame + (f.playing ? ' (playing)' : ' (stopped)') + ' after ' + f.frame + ' frames.',
		r.logs.length ? 'Console:\n' + r.logs.join('\n') : 'Console: nothing.',
		r.events.length ? 'Events:\n' + r.events.map(e => e.name + ' ' + JSON.stringify(e.data ?? null)).join('\n') : 'Events: none.'];
	return { content: [{ type: 'text', text: lines.join('\n') }, { type: 'image', data: r.image, mimeType: 'image/png' }] };
}));

server.registerTool('show_frame', {
	title: 'Show a frame to the user',
	description: 'Moves the user\'s playhead in Studio to a frame of the main timeline, to point something out.',
	inputSchema: { frame: z.number().int().min(0) }
}, tool(async ({ frame }) => text(await studio('show_frame', { frame }))));

server.registerTool('save_document', {
	title: 'Save to a file',
	description: 'Saves the open document as a .flanvas.json file (it reopens in Studio with File › Open, or with open_file). Relative paths are in the files folder that studio_status shows. Studio also keeps every document in the browser automatically.',
	inputSchema: { path: z.string().optional().describe('File to write: relative to the working folder (studio_status shows it) or absolute; the document title by default') }
}, tool(async ({ path: p }) => {
	const r = await studio('save');
	const f = filePath(p, '.flanvas.json', r.name);
	fs.mkdirSync(path.dirname(f), { recursive: true });
	fs.writeFileSync(f, r.text);
	return text('Saved ' + f);
}));

server.registerTool('export_html', {
	title: 'Export HTML',
	description: 'Exports the open document as one self-contained HTML file that plays offline. kind "web" (default) is a page; "app" fills its view and can be controlled by the host, for iOS and Android apps (FlanvasView from flanvas-ios / flanvas-android) and iframes; "code" turns the timeline into plain Flanvas code (ActionScript 3 style JavaScript: a drawing function per shape, a class per symbol, each object\'s keyframes in code, frame scripts kept) that needs only flanvas.js, for when the user wants to own and edit the animation as code. With kind "code", a path ending in .js writes the script alone (load flanvas.js first and set stage.canvas); otherwise a page with flanvas.js inside.',
	inputSchema: { kind: z.enum(['web', 'app', 'code']).optional(), path: z.string().optional().describe('File to write: relative to the working folder or absolute, e.g. straight into the user\'s project') }
}, tool(async ({ kind = 'web', path: p }) => {
	const r = await studio('export', { kind }, 60000);
	const jsOnly = kind === 'code' && /\.js$/i.test(p || '');
	const f = filePath(p, jsOnly ? '.js' : '.html', r.name);
	fs.mkdirSync(path.dirname(f), { recursive: true });
	fs.writeFileSync(f, jsOnly ? r.code : r.html);
	if (kind === 'code') return text('Wrote ' + f + ' as plain Flanvas code (' + r.info.classes + ' timeline class' + (r.info.classes === 1 ? '' : 'es') + ', ' + r.info.drawings + ' drawing function' + (r.info.drawings === 1 ? '' : 's') + ').'
		+ (r.warnings.length ? '\nLeft out: ' + r.warnings.join(' ') : '')
		+ '\nIt no longer needs Studio or the .flanvas.json: edits made in code don\'t go back to the document, so keep the document if the user may want to change the animation in Studio again.');
	return text('Wrote ' + f + (kind === 'app' ? '\nIn an app: add it to the bundle/assets and show it with FlanvasView; control it with gotoAndPlay, stop, set and on (see github.com/jacksonkr/flanvas-ios and flanvas-android).' : ''));
}));

const EXT = { lottie: '.json', gif: '.gif', mp4: '.mp4', webm: '.webm', 'png-sequence': '.zip', 'sprite-sheet': '.zip', png: '.png', jpeg: '.jpg' };
server.registerTool('export_media', {
	title: 'Export Lottie, GIF, video or images',
	description: 'Renders the open document to a file: Lottie JSON (format "lottie": vectors that lottie-ios, lottie-android, lottie-react-native, Flutter lottie and lottie-web play natively; labels become markers; reports what it left out), an animated GIF (with Flash\'s GIF publish options), MP4 (H.264) or WebM (VP9, can be transparent) video, a PNG sequence or sprite sheet (PNG + TexturePacker JSON, with an animation per frame label) in a .zip, or a PNG/JPEG still. Frames are drawn as vectors at the requested size, with frame scripts running. Defaults give the best quality. Frames are counted from 0.',
	inputSchema: {
		format: z.enum(['lottie', 'gif', 'mp4', 'webm', 'png-sequence', 'sprite-sheet', 'png', 'jpeg']),
		file: z.string().optional().describe('Lottie only: convert this saved .flanvas.json instead of the open document. Works without Studio, e.g. to re-export a design file the user keeps in their project'),
		path: z.string().optional().describe('File to write: relative to the working folder (studio_status shows it) or absolute. For an app, write straight into the project, e.g. app/src/main/res/raw/loader.json'),
		width: z.number().int().positive().optional().describe('Pixels; with only one of width/height the other keeps the proportions'),
		height: z.number().int().positive().optional(),
		scale: z.number().positive().optional().describe('Instead of width/height: 2 = twice the movie size'),
		from: z.number().int().min(0).optional().describe('First frame of the main timeline (default 0)'),
		to: z.number().int().min(0).optional().describe('Last frame (default: the end)'),
		frame: z.number().int().min(0).optional().describe('For png/jpeg and a static GIF: which frame'),
		fps: z.number().positive().optional().describe('Frame rate (default the movie\'s; GIFs at most 50)'),
		loops: z.number().int().min(1).optional().describe('Video: play the movie this many times'),
		background: z.string().optional().describe('"movie" (default), "transparent" (lottie, gif, webm, png, png-sequence, sprite-sheet; usual for Lottie in apps) or "#rrggbb"'),
		gif: z.object({
			playback: z.enum(['animated', 'static']).optional(),
			loop: z.number().int().min(0).optional().describe('0 = loop forever (default), n = play n times'),
			palette: z.enum(['adaptive', 'websnap', 'web']).optional().describe('adaptive (default): best colors for the frames; web: the 216 web-safe colors'),
			colors: z.number().int().min(2).max(256).optional(),
			shared: z.boolean().optional().describe('One palette for all frames (default: a palette per frame, which looks best)'),
			dither: z.enum(['diffusion', 'ordered', 'none']).optional(),
			ditherSolids: z.boolean().optional(),
			interlace: z.boolean().optional(),
			optimizeColors: z.boolean().optional(),
			optimizeFrames: z.boolean().optional().describe('Store only what changes between frames (lossless; default true)'),
			removeGradients: z.boolean().optional(),
			threshold: z.number().int().min(1).max(255).optional().describe('Transparent GIFs: alpha below this is transparent'),
			matte: z.string().optional().describe('Transparent GIFs: "#rrggbb" that soft edges are blended onto')
		}).optional(),
		quality: z.enum(['standard', 'high', 'max']).optional().describe('Video bitrate'),
		jpegQuality: z.number().min(0.01).max(1).optional(),
		columns: z.number().int().min(0).optional().describe('Sprite sheet columns (0 = automatic)'),
		padding: z.number().int().min(0).optional().describe('Sprite sheet pixels between frames')
	}
}, tool(async ({ format, file, path: p, gif, ...rest }) => {
	const options = Object.assign({}, rest, gif || {});
	if (file && format !== 'lottie') throw new Error('Only Lottie can be exported from a file without Studio. For ' + format + ', open the document in Studio (open_file) and export it from there.');
	const r = file ? await lottieFromFile(file, options.background) : await studio('export_media', { format, options }, 600000);
	const f = filePath(p, EXT[format], r.name);
	fs.mkdirSync(path.dirname(f), { recursive: true });
	const bytes = Buffer.from(r.base64, 'base64');
	fs.writeFileSync(f, bytes);
	const i = r.info;
	const lines = ['Wrote ' + f + ' (' + (bytes.length / 1024).toFixed(1) + ' KB)', i.width + 'x' + i.height + (i.frames > 1 ? ', ' + i.frames + ' frames, ' + i.seconds + ' s at ' + i.fps + ' fps' : '')];
	if (i.animations) lines.push('Sprite sheet ' + i.sheet.w + 'x' + i.sheet.h + ', animations: ' + i.animations.join(', '));
	if (format === 'lottie') {
		lines[1] = i.width + 'x' + i.height + ', ' + i.frames + ' frames, ' + i.seconds + ' s at ' + i.fps + ' fps, ' + (i.loop ? 'loops' : 'play once (a frame script stops it)') + ', ' + i.layers + ' layers';
		lines.push(i.markers.length ? 'Markers: ' + i.markers.map(m => m.name + ' (frames ' + m.frame + '-' + (m.frame + m.duration - 1) + ')').join(', ') : 'No markers (add frame labels to play sections by name).');
		if (i.warnings.length) lines.push('Left out of the Lottie file:\n- ' + i.warnings.join('\n- '));
		if (r.notes && r.notes.length) lines.push('Fixed in the document while converting:\n- ' + r.notes.join('\n- '));
		if (file) lines.push('Converted without Studio, so nothing was rendered to check it: when Studio is available, open the file there (open_file) and look at it with render_frames.');
		lines.push('To use it in an app, see integration_guide.');
	}
	const content = [{ type: 'text', text: lines.join('\n') }];
	if ((format === 'png' || format === 'jpeg') && bytes.length < 1.5e6) content.push({ type: 'image', data: r.base64, mimeType: r.mime });
	return { content };
}));

server.registerTool('integration_guide', {
	title: 'Putting an animation into an app',
	description: 'How to put an exported animation into the user\'s web page or app: which format (Lottie or HTML), where the file goes in iOS, Android, web, React Native and Flutter projects, the package to add, the code that plays it (looping, sections by marker, runtime colors), and how to check it.',
	annotations: { readOnlyHint: true }
}, tool(async () => {
	const g = bundled('integrate.md');
	if (g) return text(g);
	const r = await fetch(new URL('integrate.md', STUDIO)).catch(() => null);
	if (r && r.ok) return text(await r.text());
	throw new Error('The guide is not available; it is at https://github.com/jacksonkr/flanvas-studio/blob/main/integrate.md');
}));

server.registerTool('open_file', {
	title: 'Open a file',
	description: 'Opens a .flanvas.json (or other document .json) file from disk in Studio as a new document.',
	inputSchema: { path: z.string() }
}, tool(async ({ path: p }) => {
	const f = path.resolve(DIR, p);
	if (!/\.json$/i.test(f)) throw new Error('open_file reads .json documents');
	const json = JSON.parse(fs.readFileSync(f, 'utf8'));
	return text(await studio('open_json', { json, title: path.basename(f).replace(/(\.flanvas)?\.json$/i, '') }));
}));

const transport = new StdioServerTransport();
await server.connect(transport);
const quit = () => { bridge.close(); process.exit(0); };
process.stdin.on('close', quit);
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
