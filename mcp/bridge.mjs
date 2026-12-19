/**
 * The local connection to Flanvas Studio: a WebSocket server on 127.0.0.1 that the Studio page
 * connects to (see src/claude-link.js in Studio). Studio carries out the requests sent here on
 * the open document and answers them.
 *
 * Only browser pages from Studio's own address, or from localhost, may connect: a browser
 * always sends the page's Origin, so other web sites the user visits can't use this.
 */
import { WebSocketServer } from 'ws';
import { EventEmitter } from 'node:events';

export const PORTS = [7428, 7429, 7430, 7431, 7432, 7433, 7434, 7435, 7436, 7437];
const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export class Bridge extends EventEmitter {
	constructor({ origins = [], dir = '', version = '' } = {}) {
		super();
		this.origins = new Set(origins);
		this.dir = dir;
		this.version = version;
		this.client = null; // {ws, doc, url}
		this.pending = new Map();
		this.seq = 0;
	}

	allowed(origin) { return !!origin && (this.origins.has(origin) || LOCAL.test(origin)); }

	/** Listens on the first free port of `ports`. */
	async listen(ports = PORTS) {
		for (const port of ports) {
			try {
				await new Promise((resolve, reject) => {
					const wss = new WebSocketServer({
						host: '127.0.0.1', port, maxPayload: 64 * 1024 * 1024,
						verifyClient: (info) => this.allowed(info.origin)
					});
					wss.once('listening', () => { this.wss = wss; resolve(); });
					wss.once('error', reject);
				});
				this.port = port;
				this.wss.on('connection', (ws) => this.accept(ws));
				return port;
			} catch (e) {
				if (e.code !== 'EADDRINUSE') throw e;
			}
		}
		throw new Error('No free port for the Studio connection (tried ' + ports[0] + '–' + ports[ports.length - 1] + ')');
	}

	accept(ws) {
		ws.send(JSON.stringify({ type: 'welcome', server: 'flanvas-mcp', protocol: 1, version: this.version, dir: this.dir }));
		let me = null;
		ws.on('message', (raw) => {
			let m;
			try { m = JSON.parse(raw); } catch (e) { return; }
			if (m.type === 'hello') {
				if (this.client && this.client.ws !== ws) {
					try { this.client.ws.send(JSON.stringify({ type: 'replaced' })); this.client.ws.close(); } catch (e) { /* gone */ }
				}
				me = this.client = { ws, doc: m.doc || null, url: m.url || '' };
				this.emit('connected', me);
			} else if (m.type === 'doc' && me) {
				me.doc = m.doc || null;
			} else if (m.type === 'response') {
				const p = this.pending.get(m.id);
				if (!p) return;
				this.pending.delete(m.id);
				clearTimeout(p.timer);
				if (m.ok) p.resolve(m.value); else p.reject(new Error(m.error || 'Studio could not do that'));
			}
		});
		ws.on('close', () => {
			if (this.client !== me || !me) return;
			this.client = null;
			for (const [id, p] of this.pending) {
				if (p.ws !== ws) continue;
				clearTimeout(p.timer);
				p.reject(new Error('Studio disconnected (the page was closed or reloaded)'));
				this.pending.delete(id);
			}
			this.emit('disconnected');
		});
	}

	get connected() { return !!this.client; }

	/** Waits up to ms for Studio to connect. */
	waitForClient(ms) {
		if (this.client) return Promise.resolve(true);
		return new Promise((resolve) => {
			const done = (v) => { clearTimeout(timer); this.off('connected', on); resolve(v); };
			const on = () => done(true);
			const timer = setTimeout(() => done(false), ms);
			this.on('connected', on);
		});
	}

	request(cmd, args = {}, ms = 30000) {
		const c = this.client;
		if (!c) return Promise.reject(new Error('Studio is not connected'));
		const id = ++this.seq;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Studio did not answer "' + cmd + '" within ' + Math.round(ms / 1000) + ' seconds')); }, ms);
			this.pending.set(id, { resolve, reject, timer, ws: c.ws });
			c.ws.send(JSON.stringify({ type: 'request', id, cmd, args }));
		});
	}

	close() {
		for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('closing')); }
		this.pending.clear();
		if (this.wss) { for (const ws of this.wss.clients) ws.terminate(); this.wss.close(); }
	}
}
