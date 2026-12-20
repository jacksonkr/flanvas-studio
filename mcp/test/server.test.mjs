import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = 7528;

/** A stand-in for the Studio page: connects like src/claude-link.js does and answers requests. */
function fakeStudio(origin, commands, port = PORT) {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket('ws://127.0.0.1:' + port, { origin });
		const page = { ws, requests: [], welcome: null, closed: false, messages: [] };
		ws.on('error', reject);
		ws.on('unexpected-response', (req, res) => reject(new Error('refused: ' + res.statusCode)));
		ws.on('close', () => { page.closed = true; });
		ws.on('message', async (raw) => {
			const m = JSON.parse(raw);
			page.messages.push(m);
			if (m.type === 'welcome') {
				page.welcome = m;
				ws.send(JSON.stringify({ type: 'hello', app: 'flanvas-studio', protocol: 1, doc: { id: 'd1', title: 'Test' } }));
				setTimeout(() => resolve(page), 50);
			} else if (m.type === 'request') {
				page.requests.push(m);
				try { ws.send(JSON.stringify({ type: 'response', id: m.id, ok: true, value: await commands[m.cmd](m.args) })); } catch (e) { ws.send(JSON.stringify({ type: 'response', id: m.id, ok: false, error: e.message })); }
			}
		});
	});
}

test('the MCP server relays tools to Studio and writes files', async (t) => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flanvas-mcp-'));
	const client = new Client({ name: 'test', version: '1' });
	await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(here, '..', 'server.mjs'), '--port', String(PORT), '--no-open', '--dir', dir], stderr: 'ignore' }));
	t.after(async () => { await client.close(); fs.rmSync(dir, { recursive: true, force: true }); });

	const { tools } = await client.listTools();
	const names = tools.map(x => x.name);
	for (const n of ['format_guide', 'open_studio', 'new_document', 'get_document', 'edit_document', 'render_frames', 'run_movie', 'save_document', 'export_html', 'open_file']) assert.ok(names.includes(n), n);

	const guide = await client.callTool({ name: 'format_guide', arguments: {} });
	assert.match(guide.content[0].text, /Flanvas Studio/);

	const before = await client.callTool({ name: 'studio_status', arguments: {} });
	assert.strictEqual(JSON.parse(before.content[0].text).connected, false);
	const notYet = await client.callTool({ name: 'get_document', arguments: {} });
	assert.ok(notYet.isError);
	assert.match(notYet.content[0].text, /not connected.*claude=7528/s);

	await assert.rejects(fakeStudio('https://evil.example', {}), /refused: 401/, 'other web sites are turned away');

	const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
	const page = await fakeStudio('https://jacksonkr.github.io', {
		status: () => ({ document: { id: 'd1', title: 'Test' } }),
		get_document: (a) => ({ title: 'Test', layers: [], shapes: a.include_shapes }),
		edit_document: (a) => { if (a.ops[0].op === 'bad') throw new Error('ops[0] (bad): unknown op'); return { notes: [] }; },
		render: (a) => ({ image: png, frames: a.frames.map(f => ({ frame: f, mainFrame: f, playing: true })), logs: ['log: hi'], events: [{ name: 'done', data: { n: 1 } }] }),
		save: () => ({ name: 'test.flanvas.json', text: '{"format":"flanvas-studio"}' }),
		export: (a) => ({ name: a.kind === 'app' ? 'test.app.html' : 'test.html', html: '<!DOCTYPE html>' }),
		open_json: (a) => ({ document: { id: 'd2', title: a.title }, got: a.json })
	});
	assert.strictEqual(page.welcome.server, 'flanvas-mcp');
	assert.strictEqual(page.welcome.dir, dir);

	const status = JSON.parse((await client.callTool({ name: 'studio_status', arguments: {} })).content[0].text);
	assert.strictEqual(status.connected, true);
	assert.deepStrictEqual(status.document, { id: 'd1', title: 'Test' });

	const got = JSON.parse((await client.callTool({ name: 'get_document', arguments: { include_shapes: false } })).content[0].text);
	assert.strictEqual(got.shapes, false);

	const bad = await client.callTool({ name: 'edit_document', arguments: { ops: [{ op: 'bad' }] } });
	assert.ok(bad.isError);
	assert.match(bad.content[0].text, /unknown op/);

	const shot = await client.callTool({ name: 'render_frames', arguments: { frames: [0, 12] } });
	assert.strictEqual(shot.content[1].type, 'image');
	assert.strictEqual(shot.content[1].data, png);
	assert.match(shot.content[0].text, /Frames 0, 12\nconsole log: hi\nevent done \{"n":1\}/);

	await client.callTool({ name: 'save_document', arguments: {} });
	assert.strictEqual(fs.readFileSync(path.join(dir, 'test.flanvas.json'), 'utf8'), '{"format":"flanvas-studio"}');
	await client.callTool({ name: 'export_html', arguments: { kind: 'app', path: 'out/intro' } });
	assert.strictEqual(fs.readFileSync(path.join(dir, 'out', 'intro.html'), 'utf8'), '<!DOCTYPE html>');

	fs.writeFileSync(path.join(dir, 'wave.flanvas.json'), '{"title":"Wave","layers":[]}');
	const opened = JSON.parse((await client.callTool({ name: 'open_file', arguments: { path: 'wave.flanvas.json' } })).content[0].text);
	assert.deepStrictEqual(opened, { document: { id: 'd2', title: 'wave' }, got: { title: 'Wave', layers: [] } });

	// a second Studio tab takes over; the first is told
	const second = await fakeStudio('http://localhost:8765', { status: () => ({ document: { id: 'd9', title: 'Other' } }) });
	await new Promise(r => setTimeout(r, 100));
	assert.ok(page.messages.some(m => m.type === 'replaced'));
	assert.ok(page.closed);
	const now = JSON.parse((await client.callTool({ name: 'studio_status', arguments: {} })).content[0].text);
	assert.strictEqual(now.document.id, 'd9');
	second.ws.close();
});

test('a saved document becomes Lottie without Studio, from the source and from the packed lib/', async (t) => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flanvas-mcp-'));
	const lib = path.join(here, '..', 'lib');
	const hadLib = fs.existsSync(lib);
	t.after(() => {
		fs.rmSync(dir, { recursive: true, force: true });
		if (!hadLib) fs.rmSync(lib, { recursive: true, force: true });
	});
	const doc = {
		meta: { width: 200, height: 200, fps: 24, background: [10, 20, 30], title: 'Spinner' },
		chars: { dot: { type: 'shape', paths: [{ d: 'M -10 -10 L 10 -10 L 10 10 L -10 10 Z', fill: { type: 'solid', r: 255, g: 0, b: 0, a: 1 } }] } },
		timelines: { main: { layers: [{ id: 'l1', name: 'Dot', frames: 24, keyframes: [
			{ frame: 0, tween: 'motion', label: 'spin', elements: { e1: { id: 'e1', char: 'dot', z: 0, matrix: [1, 0, 0, 1, 50, 100] } } },
			{ frame: 23, elements: { e1: { id: 'e1', char: 'dot', z: 0, matrix: [1, 0, 0, 1, 150, 100] } } }
		] }] } }
	};
	fs.writeFileSync(path.join(dir, 'spinner.flanvas.json'), JSON.stringify({ format: 'flanvas-studio', document: doc }));

	const run = async (label) => {
		const client = new Client({ name: 'test', version: '1' });
		await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(here, '..', 'server.mjs'), '--port', String(PORT + 10), '--no-open', '--dir', dir], stderr: 'ignore' }));
		try {
			const r = await client.callTool({ name: 'export_media', arguments: { format: 'lottie', file: 'spinner.flanvas.json', path: label + '/spinner.json', background: 'transparent' } });
			assert.ok(!r.isError, r.content[0].text);
			assert.match(r.content[0].text, /200x200, 24 frames/);
			assert.match(r.content[0].text, /Markers: spin/);
			assert.match(r.content[0].text, /without Studio/);
			const lottie = JSON.parse(fs.readFileSync(path.join(dir, label, 'spinner.json'), 'utf8'));
			assert.strictEqual(lottie.w, 200); assert.strictEqual(lottie.op, 24);
			const gif = await client.callTool({ name: 'export_media', arguments: { format: 'gif', file: 'spinner.flanvas.json' } });
			assert.ok(gif.isError); assert.match(gif.content[0].text, /Only Lottie/);
			const noStudio = await client.callTool({ name: 'export_media', arguments: { format: 'lottie' } });
			assert.ok(noStudio.isError); assert.match(noStudio.content[0].text, /Stop here and ask the user/);
		} finally { await client.close(); }
	};
	await run('from-source');
	if (!hadLib) {
		fs.mkdirSync(lib);
		for (const f of ['lottie.js', 'normalize.js', 'geom.js', 'model.js']) fs.copyFileSync(path.join(here, '..', '..', 'src', f), path.join(lib, f));
		await run('from-lib');
	}
});
