/**
 * The link between Studio and Claude (or any AI assistant that runs the Flanvas MCP server,
 * the flanvas-mcp package in this repository's mcp/ folder).
 *
 * The MCP server runs on the user's own computer and listens on 127.0.0.1. This page connects
 * to it with a WebSocket; nothing goes through any other server. The server sends requests
 * ({type: 'request', id, cmd, args}); Studio carries them out on the open document, as the
 * user's own edits (so Ctrl+Z undoes them, and people editing together see them), and answers
 * ({type: 'response', id, ok, value | error}).
 *
 * The server only accepts pages from Studio's own address (or localhost), so other web sites
 * can't use it.
 */

export const PORTS = [7428, 7429, 7430, 7431, 7432, 7433, 7434, 7435, 7436, 7437];
const KEY = 'flanvas-studio:claude';
const PROTOCOL = 1;

/**
 * Browsers ask the user before a page on the web may connect to the user's own computer
 * (Chrome's "local network access"). While that question is open the connection just waits,
 * so it must not be cut short. Pages served from localhost aren't asked.
 */
/**
 * Chromium browsers (Chrome, Edge, Brave, Opera) let an https page connect to ws://127.0.0.1;
 * Firefox and Safari treat that as mixed content and refuse, usually without saying so.
 */
const LOCAL_PAGE = typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
const CHROMIUM = typeof navigator !== 'undefined' && !!(navigator.userAgentData && navigator.userAgentData.brands
	&& navigator.userAgentData.brands.some(b => /Chromium/.test(b.brand)));
export const canReachLocal = () => LOCAL_PAGE || CHROMIUM || (typeof location !== 'undefined' && location.protocol === 'http:');

async function localAccess() {
	if (!navigator.permissions || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return null;
	for (const name of ['local-network-access', 'loopback-network']) {
		try { return await navigator.permissions.query({ name }); } catch (e) { /* not this browser */ }
	}
	return null;
}

export class ClaudeLink {
	/**
	 * @param commands {name: async (args) => value}
	 * @param current  () => {id, title} of the open document, or null
	 * @param onState  (state, info) with state 'off' | 'connecting' | 'connected' | 'waiting' | 'replaced'
	 *                 | 'permission' (the browser is asking the user) | 'blocked' (the user said no)
 *                 | 'unsupported' (this browser won't let the page connect: use a Chromium browser)
	 */
	constructor(commands, current, onState) {
		this.commands = commands;
		this.current = current;
		this.onState = onState;
		this.ws = null;
		this.want = false;
		this.port = null;
		this.state = 'off';
		this.info = null;
	}

	/** Port from ?claude=PORT, or the one this tab used before a reload. */
	static remembered() {
		const q = new URLSearchParams(location.search).get('claude');
		if (q !== null) return +q || PORTS[0];
		const s = sessionStorage.getItem(KEY);
		return s ? +s || PORTS[0] : null;
	}

	start(port) {
		this.want = true;
		clearTimeout(this.timer);
		if (this.ws) return;
		this.attempt(port ? [port, ...PORTS.filter(p => p !== port)] : PORTS);
	}

	stop() {
		this.want = false;
		clearTimeout(this.timer);
		sessionStorage.removeItem(KEY);
		const ws = this.ws;
		this.ws = null;
		if (ws) ws.close();
		this.set('off');
	}

	set(state) { this.state = state; this.onState(state, this.info); }

	async attempt(ports) {
		const access = await localAccess();
		if (access && !this.watching) {
			this.watching = true; // when the user answers, try again straight away
			access.addEventListener('change', () => { if (this.want && !this.ws) { clearTimeout(this.timer); this.attempt(this.port ? [this.port] : PORTS); } });
		}
		if (!this.want || this.ws) return;
		// once a connection has worked the browser has allowed it, whatever the permission still says
		const asking = access && access.state === 'prompt' && !this.connectedOnce;
		if (access && access.state === 'denied') { this.set('blocked'); return; }
		if (asking) this.set('permission');
		else if (this.state !== 'waiting') this.set('connecting');
		let i = 0;
		const next = () => {
			if (!this.want || this.ws) return;
			if (i >= ports.length) {
				// a browser that never lets the page through looks just like no server running; say
				// which it probably is (it keeps trying, in case it is the server after all)
				this.set(canReachLocal() ? 'waiting' : 'unsupported');
				const again = this.port ? [this.port, ...PORTS.filter(p => p !== this.port)] : PORTS;
				this.timer = setTimeout(() => this.attempt(again), 3000);
				return;
			}
			const port = ports[i++];
			let ws;
			try { ws = new WebSocket('ws://127.0.0.1:' + port); } catch (e) {
				if (e && e.name === 'SecurityError') { this.set('unsupported'); return; } // refused outright
				next(); return;
			}
			let welcomed = false;
			const giveUp = setTimeout(() => { if (!welcomed) ws.close(); }, asking ? 600000 : 2500);
			ws.onmessage = (e) => {
				let m;
				try { m = JSON.parse(e.data); } catch (err) { return; }
				if (!welcomed) {
					if (m.type !== 'welcome' || m.server !== 'flanvas-mcp') { ws.close(); return; }
					welcomed = true;
					clearTimeout(giveUp);
					this.ws = ws; this.port = port; this.info = m; this.connectedOnce = true;
					sessionStorage.setItem(KEY, String(port));
					this.send({ type: 'hello', app: 'flanvas-studio', protocol: PROTOCOL, url: location.href, doc: this.current() });
					this.set('connected');
					return;
				}
				this.message(m);
			};
			ws.onclose = () => {
				clearTimeout(giveUp);
				if (!welcomed) { next(); return; }
				if (this.ws !== ws) return;
				this.ws = null;
				if (this.want) { this.set(canReachLocal() ? 'waiting' : 'unsupported'); this.timer = setTimeout(() => this.attempt([port, ...PORTS.filter(p => p !== port)]), 2000); }
			};
		};
		next();
	}

	send(m) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); }

	/** Tells the server which document is open now. */
	docChanged() { this.send({ type: 'doc', doc: this.current() }); }

	async message(m) {
		if (m.type === 'replaced') { this.want = false; this.ws = null; sessionStorage.removeItem(KEY); this.set('replaced'); return; }
		if (m.type !== 'request') return;
		let reply;
		try {
			const fn = Object.prototype.hasOwnProperty.call(this.commands, m.cmd) ? this.commands[m.cmd] : null;
			if (!fn) throw new Error('This Studio page does not know "' + m.cmd + '". Reload it to get the latest version.');
			reply = { type: 'response', id: m.id, ok: true, value: await fn(m.args || {}) };
		} catch (e) {
			reply = { type: 'response', id: m.id, ok: false, error: e && e.message ? e.message : String(e) };
		}
		this.send(reply);
	}
}
