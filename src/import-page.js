/**
 * Opens a Flanvas JavaScript page (like the demos in Flanvas/examples) as a document.
 *
 * The page's inline script becomes the frame 1 script, its other scripts (Tweener, charting...)
 * are kept as libraries, and its markup (the canvas elements the code looks up) is kept so the
 * preview can run the code exactly as the page did. Anything drawn on the timeline plays on
 * top of what the code draws.
 */
import { emptyPlain } from './model.js';

const RUNTIME = /(^|\/)src\/(flanvas|swf\/(parser|player|avm1))\.js$/;

export function importPage(html, url) {
	const dom = new DOMParser().parseFromString(html, 'text/html');
	const libs = [];
	const code = [];
	for (const s of dom.querySelectorAll('script')) {
		const src = s.getAttribute('src');
		if (src) {
			const abs = new URL(src, url).href;
			if (!RUNTIME.test(new URL(abs).pathname)) libs.push(abs);
		} else if (s.textContent.trim()) code.push(dedent(s.textContent));
		s.remove();
	}
	const canvas = dom.querySelector('canvas');
	const width = canvas ? +canvas.getAttribute('width') || 550 : 550;
	const height = canvas ? +canvas.getAttribute('height') || 400 : 400;
	const title = (dom.title || url.split('/').pop()).replace(/^Flanvas\s*-\s*/i, '');
	const doc = emptyPlain({ width: Math.min(width, 2000), height: Math.min(height, 2000), title });
	doc.meta.page = { base: url, libs, body: dom.body ? dom.body.innerHTML.trim() : '', style: Array.from(dom.querySelectorAll('style')).map(s => s.textContent).join('\n') };
	const layer = doc.timelines.main.layers[0];
	layer.name = 'Script';
	layer.keyframes[0].script = code.join('\n\n');
	return doc;
}

function dedent(text) {
	const lines = text.replace(/^\s*\n/, '').replace(/\s+$/, '').split('\n');
	const indent = Math.min(...lines.filter(l => l.trim()).map(l => l.match(/^\s*/)[0].length));
	return lines.map(l => l.slice(indent)).join('\n');
}
