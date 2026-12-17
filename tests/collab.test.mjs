import test from 'node:test';
import assert from 'node:assert';
import { Y } from '../vendor/collab-libs.js';
import * as M from '../src/model.js';

globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
const { Collab } = await import('../src/collab.js');

/** An in-memory stand-in for a Trystero room shared by everyone who joins it. */
function memoryNetwork() {
	const members = new Map();
	let n = 0;
	return (config, roomId) => {
		const id = 'p' + (++n);
		const me = { handlers: {}, join: [], leave: [] };
		const deliver = (from, name, data, target) => {
			for (const [pid, m] of members) if (pid !== from && (!target || target === pid) && m.handlers[name]) setTimeout(() => m.handlers[name](structuredClone(data), { peerId: from }), 0);
		};
		const room = {
			makeAction: (name) => ({ send: (data, opts) => { deliver(id, name, data, opts && opts.target); return Promise.resolve(); }, onMessage: (fn) => { me.handlers[name] = fn; } }),
			onPeerJoin: (fn) => me.join.push(fn),
			onPeerLeave: (fn) => me.leave.push(fn),
			leave: () => { members.delete(id); for (const m of members.values()) m.leave.forEach(f => f({ peerId: id })); }
		};
		setTimeout(() => { for (const [pid, m] of members) { m.join.forEach(f => f({ peerId: id })); me.join.forEach(f => f({ peerId: pid })); } members.set(id, me); }, 0);
		return room;
	};
}
const settle = () => new Promise(r => setTimeout(r, 30));
const quiet = { onPeers() {}, onPresence() {}, onStatus() {} };

test('a newcomer with an empty document receives it, and edits flow both ways', async () => {
	const join = memoryNetwork();
	const a = new Y.Doc(), b = new Y.Doc();
	M.loadPlain(Y, a, M.emptyPlain({ title: 'Shared' }));
	const ca = new Collab(a, { id: 'r', key: 'k', routes: [['mem', join]] }, quiet);
	const cb = new Collab(b, { id: 'r', key: 'k', routes: [['mem', join]] }, quiet);
	await settle();
	assert.ok(M.isReady(b));
	assert.strictEqual(b.getMap('doc').get('meta').get('title'), 'Shared');
	b.transact(() => M.insertKeyframe(Y, M.getLayers(b, 'main').get(0), 4, true));
	a.transact(() => a.getMap('doc').get('meta').set('fps', 30));
	await settle();
	assert.deepStrictEqual(M.toPlain(a), M.toPlain(b));
	assert.strictEqual(M.getLayers(a, 'main').get(0).get('frames'), 5);
	ca.leave(); cb.leave();
});

test('the same person over two routes counts once', async () => {
	const j1 = memoryNetwork(), j2 = memoryNetwork();
	const a = new Y.Doc(), b = new Y.Doc();
	let peers = [];
	const ca = new Collab(a, { id: 'r', key: 'k', routes: [['one', j1], ['two', j2]] }, Object.assign({}, quiet, { onPeers: (l) => { peers = l; } }));
	const cb = new Collab(b, { id: 'r', key: 'k', routes: [['one', j1], ['two', j2]] }, quiet);
	cb.share({ name: 'Bee', color: '#123456', x: 1, y: 2, timeline: 'main' });
	await new Promise(r => setTimeout(r, 120));
	assert.strictEqual(peers.length, 1);
	assert.strictEqual(peers[0].name, 'Bee');
	ca.leave(); cb.leave();
});
