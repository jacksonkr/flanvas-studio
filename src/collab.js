/**
 * Real-time collaboration with no server of our own.
 *
 * Browsers find each other through Trystero, which uses public Nostr relays (and public
 * BitTorrent trackers as a second route) only to swap WebRTC connection details; after that,
 * edits go directly between browsers, end-to-end encrypted by WebRTC. The room id and key
 * live in the link's #fragment, which browsers never send to any server, and the key also
 * encrypts the introductions (Trystero's room password).
 *
 * Sync: on connect each side sends its Yjs state vector; the other replies with what's
 * missing. After that every local update is broadcast. Presence (pointer, name, color) is a
 * small separate message.
 */
import { Y, joinNostrRoom, joinTorrentRoom } from '../vendor/collab-libs.js';

const APP_ID = 'flanvas-studio-v1';
const ICE = { iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }] };

const COLORS = ['#e4572e', '#29a19c', '#f3a712', '#7b4fd6', '#2f80ff', '#d6336c', '#3fa34d', '#ff7f11'];
const ADJ = ['Swift', 'Quiet', 'Bright', 'Bold', 'Lucky', 'Clever', 'Sunny', 'Brave', 'Calm', 'Witty'];
const NOUN = ['Fox', 'Otter', 'Heron', 'Lynx', 'Panda', 'Falcon', 'Badger', 'Koala', 'Gecko', 'Moose'];

export function me() {
	let p;
	try { p = JSON.parse(localStorage.getItem('flanvas-studio:me')); } catch (e) { /* new */ }
	if (!p || !p.name) {
		const r = (a) => a[Math.floor(Math.random() * a.length)];
		p = { name: r(ADJ) + ' ' + r(NOUN), color: r(COLORS) };
		localStorage.setItem('flanvas-studio:me', JSON.stringify(p));
	}
	return p;
}
export function setMyName(name) {
	const p = me(); p.name = name.slice(0, 32);
	localStorage.setItem('flanvas-studio:me', JSON.stringify(p));
}

export function randomKey(bytes = 16) {
	const a = crypto.getRandomValues(new Uint8Array(bytes));
	return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export class Collab {
	/**
	 * @param ydoc     the shared document
	 * @param room     {id, key, routes?: [[name, joinRoom]]} (routes are for tests)
	 * @param handlers {onPeers(list), onPresence(peerId, data|null), onStatus(text)}
	 */
	constructor(ydoc, room, handlers) {
		this.ydoc = ydoc;
		this.room = room;
		this.h = handlers;
		this.peers = new Map(); // peerId -> presence
		// the same browser tab can be connected twice (once per route); it's one person
		this.clientId = randomKey(9);
		this.rooms = [];
		this.connections = new Map(); // peerId -> number of routes connected
		const config = (extra) => Object.assign({ appId: APP_ID, password: room.key, rtcConfig: ICE }, extra);
		const routes = room.routes || [['nostr', joinNostrRoom], ['torrent', joinTorrentRoom]];
		for (const [name, join] of routes) {
			try { this.attach(join(config(), room.id), name); } catch (e) { console.warn('[collab] ' + name + ' unavailable:', e); }
		}
		this.onUpdate = (update, origin) => { if (origin !== this) this.broadcast(update); };
		ydoc.on('update', this.onUpdate);
		this.status();
	}

	attach(r, route) {
		const [sendSV, getSV] = action(r, 'sv');
		const [sendUp, getUp] = action(r, 'up');
		const [sendHi, getHi] = action(r, 'hi');
		const entry = { r, route, sendSV, sendUp, sendHi };
		this.rooms.push(entry);
		r.onPeerJoin((peerId) => {
			peerId = typeof peerId === 'object' ? peerId.peerId : peerId;
			this.connections.set(peerId, (this.connections.get(peerId) || 0) + 1);
			sendSV(Y.encodeStateVector(this.ydoc), peerId);
			if (this.presence) sendHi(this.presence, peerId);
			this.status();
		});
		r.onPeerLeave((peerId) => {
			peerId = typeof peerId === 'object' ? peerId.peerId : peerId;
			const n = (this.connections.get(peerId) || 1) - 1;
			if (n <= 0) {
				const p = this.peers.get(peerId);
				this.connections.delete(peerId); this.peers.delete(peerId);
				const who = p ? p.client : peerId;
				if (!Array.from(this.peers.values()).some(q => q.client === who)) this.h.onPresence(who, null);
			}
			else this.connections.set(peerId, n);
			this.status();
		});
		getSV((sv, peerId) => {
			const update = Y.encodeStateAsUpdate(this.ydoc, toBytes(sv));
			sendUp(update, peerId);
		});
		getUp((u, peerId) => {
			try { Y.applyUpdate(this.ydoc, toBytes(u), this); } catch (e) { console.warn('[collab] bad update from', peerId, e); }
		});
		getHi((p, peerId) => {
			if (!p || typeof p !== 'object') return;
			const clean = {
				name: String(p.name || 'Guest').slice(0, 32), color: /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : '#888888',
				x: +p.x, y: +p.y, timeline: String(p.timeline || 'main'), frame: p.frame | 0,
				client: String(p.client || peerId).slice(0, 40)
			};
			if (!isFinite(clean.x) || !isFinite(clean.y)) delete clean.x;
			this.peers.set(peerId, clean);
			this.h.onPresence(clean.client, clean);
			this.status();
		});
	}

	broadcast(update) {
		for (const e of this.rooms) { try { e.sendUp(update); } catch (err) { /* route down */ } }
	}

	/** Shares this user's pointer and playhead (throttled). */
	share(presence) {
		this.presence = Object.assign({}, presence, { client: this.clientId });
		if (this.timer) return;
		this.timer = setTimeout(() => {
			this.timer = null;
			for (const e of this.rooms) { try { e.sendHi(this.presence); } catch (err) { /* route down */ } }
		}, 60);
	}

	status() {
		const people = new Map();
		for (const id of this.connections.keys()) {
			const p = this.peers.get(id);
			const key = p ? p.client : id;
			if (!people.has(key) || p) people.set(key, Object.assign({ id: key }, p || { name: 'Connecting…', color: '#888888' }));
		}
		const n = people.size;
		this.h.onPeers(Array.from(people.values()));
		this.h.onStatus(n ? `Live · ${n + 1} people` : 'Live · waiting for others');
	}

	leave() {
		this.ydoc.off('update', this.onUpdate);
		for (const e of this.rooms) { try { e.r.leave(); } catch (err) { /* ignore */ } }
		this.rooms = [];
	}
}

function action(room, name) {
	const a = room.makeAction(name);
	if (Array.isArray(a)) return a; // older Trystero API: [send, receive]
	const send = (data, target) => {
		const p = a.send(data, target ? { target } : undefined);
		if (p && p.catch) p.catch(e => console.warn('[collab] send failed:', e));
	};
	return [send, (fn) => a.onMessage((data, ctx) => fn(data, ctx && typeof ctx === 'object' ? ctx.peerId : ctx))];
}

function toBytes(d) {
	if (d instanceof Uint8Array) return d;
	if (d instanceof ArrayBuffer) return new Uint8Array(d);
	if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
	if (Array.isArray(d)) return Uint8Array.from(d);
	if (d && typeof d === 'object') return Uint8Array.from(Object.values(d));
	throw new Error('unexpected payload');
}
