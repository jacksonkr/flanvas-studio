/**
 * Where the Flanvas runtime lives. By default it's the Flanvas checkout next to this one, which
 * is how GitHub Pages serves them (user.github.io/Flanvas/ and user.github.io/flanvas-studio/)
 * and how `npm start` serves them locally. Override with ?flanvas=<url>.
 */
import { RUNTIME_FILES } from './player-html.js';

const param = new URLSearchParams(location.search).get('flanvas');
export const FLANVAS = new URL(param ? param.replace(/\/?$/, '/') : '../Flanvas/', location.href);

function script(src) {
	return new Promise((resolve, reject) => {
		const s = document.createElement('script');
		s.src = src;
		s.onload = resolve;
		s.onerror = () => reject(new Error('Could not load ' + src));
		document.head.appendChild(s);
	});
}

export async function loadRuntime() {
	for (const f of RUNTIME_FILES) await script(new URL(f, FLANVAS).href);
	if (!window.flanvas || !window.FlanvasSWF || !window.flanvas.swf) throw new Error('The Flanvas runtime did not load from ' + FLANVAS.href);
}
