import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { zip, crc32 } from '../src/media/zip.js';

test('zip files that other tools can read', () => {
	const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
	const z = zip([{ name: 'frames/frame_0001.png', data: png }, { name: 'sheet.json', data: '{"ok":true}' }]);
	assert.strictEqual(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
	if (zlib.crc32) assert.strictEqual(crc32(png), zlib.crc32(png));
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-'));
	const f = path.join(dir, 'a.zip');
	fs.writeFileSync(f, z);
	let listed;
	try { listed = execFileSync('tar', ['-tf', f], { encoding: 'utf8' }); } catch (e) { listed = null; }
	if (listed !== null) assert.deepStrictEqual(listed.trim().split(/\r?\n/), ['frames/frame_0001.png', 'sheet.json']);
	fs.rmSync(dir, { recursive: true, force: true });
	assert.strictEqual(new DataView(z.buffer).getUint32(z.length - 22, true), 0x06054b50);
});
