/**
 * A minimal ZIP writer. Files are stored, not compressed: PNGs are compressed already.
 * zip([{name, data: Uint8Array | string}]) -> Uint8Array
 */

const CRC = (() => {
	const t = new Uint32Array(256);
	for (let n = 0; n < 256; ++n) { let c = n; for (let k = 0; k < 8; ++k) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
	return t;
})();
export function crc32(d) {
	let c = 0xffffffff;
	for (let i = 0; i < d.length; ++i) c = CRC[(c ^ d[i]) & 255] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

export function zip(files, date = new Date()) {
	const enc = new TextEncoder();
	const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
	const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
	const parts = [], central = [];
	let offset = 0;
	for (const f of files) {
		const name = enc.encode(f.name);
		const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
		const crc = crc32(data);
		const local = new DataView(new ArrayBuffer(30));
		local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); // UTF-8 names
		local.setUint16(8, 0, true); local.setUint16(10, time, true); local.setUint16(12, day, true);
		local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
		local.setUint16(26, name.length, true); local.setUint16(28, 0, true);
		parts.push(new Uint8Array(local.buffer), name, data);
		const c = new DataView(new ArrayBuffer(46));
		c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
		c.setUint16(10, 0, true); c.setUint16(12, time, true); c.setUint16(14, day, true);
		c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
		c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
		central.push(new Uint8Array(c.buffer), name);
		offset += 30 + name.length + data.length;
	}
	const size = central.reduce((s, p) => s + p.length, 0);
	const end = new DataView(new ArrayBuffer(22));
	end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
	end.setUint32(12, size, true); end.setUint32(16, offset, true);
	const all = [...parts, ...central, new Uint8Array(end.buffer)];
	const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
	let p = 0;
	for (const a of all) { out.set(a, p); p += a.length; }
	return out;
}
