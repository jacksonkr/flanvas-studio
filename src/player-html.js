/**
 * Builds a standalone HTML page that plays a document with the Flanvas runtime: used for the
 * sandboxed preview and for "Export HTML".
 *
 *   runtime: {links: absoluteBaseUrl}  -> <script src> tags pointing at a Flanvas checkout
 *            {inline: {file: source}}  -> the runtime is pasted into the page (one file, works offline)
 */
import { compile } from './compile.js';

export const RUNTIME_FILES = ['src/flanvas.js', 'src/swf/parser.js', 'src/swf/avm1.js', 'src/swf/player.js', 'src/control.js'];

const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const scriptSafe = (s) => String(s).replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');

function hasContent(doc) {
	for (const tl of Object.values(doc.timelines)) for (const l of tl.layers) for (const k of l.keyframes) {
		if (Object.keys(k.elements || {}).length) return true;
	}
	return false;
}

/**
 * embed: the movie fills the window, scaled to fit (for apps' web views and iframes), and
 * window.flanvasBridge lets the host control it (see Flanvas src/control.js). Add #transparent
 * to the page's URL to drop the background color.
 */
export function buildPlayerHtml(doc, { runtime, preview = false, embed = false }) {
	const { movie } = compile(doc, { includeHidden: true, scripts: true });
	const json = scriptSafe(JSON.stringify(movie).replace(/</g, '\\u003c'));
	const page = doc.meta.page;
	const runtimeTags = runtime.inline
		? RUNTIME_FILES.map(f => `<script>\n${scriptSafe(runtime.inline[f])}\n</script>`).join('\n')
		: RUNTIME_FILES.map(f => `<script src="${esc(new URL(f, runtime.links).href)}"></script>`).join('\n');
	const bridge = preview ? `<script>
(function () {
	function send(kind, args) {
		try { parent.postMessage({ flanvasStudio: 'log', kind: kind, text: Array.prototype.map.call(args, function (a) {
			if (a && a.stack) return String(a.stack); if (typeof a === 'object') { try { return JSON.stringify(a); } catch (e) {} } return String(a); }).join(' ') }, '*'); } catch (e) {}
	}
	['log', 'info', 'warn', 'error'].forEach(function (k) { var o = console[k]; console[k] = function () { send(k, arguments); o.apply(console, arguments); }; });
	addEventListener('error', function (e) { send('error', [e.message + (e.lineno ? ' (line ' + e.lineno + ')' : '')]); });
})();
</script>` : '';
	const w = doc.meta.width, h = doc.meta.height;
	const title = esc(doc.meta.title || 'Flanvas movie');
	if (page) {
		return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>${title}</title>
<base href="${esc(page.base)}">
${bridge}
<style>${page.style || ''}</style>
${runtimeTags}
${page.libs.map(src => `<script src="${esc(src)}"></script>`).join('\n')}
<script>
${scriptSafe(doc.timelines.main.layers.flatMap(l => l.keyframes).map(k => k.script || '').filter(Boolean).join('\n\n'))}
</script>
</head>
<body>
${page.body}
${hasContent(doc) ? `<script>
addEventListener('load', function () { setTimeout(function () {
	var data = FlanvasSWF.revive(${json});
	var movie = new flanvas.swf.SWFMovie(data);
	movie.scripts = true;
	movie.prepare().then(function () { flanvas.stage.addChild(movie.createRoot()); });
}); });
</script>` : ''}
</body>
</html>
`;
	}
	if (embed) {
		return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<title>${title}</title>
<style>
	html, body { margin: 0; height: 100%; overflow: hidden; background: transparent; -webkit-user-select: none; user-select: none; -webkit-tap-highlight-color: transparent; }
	body { display: flex; align-items: center; justify-content: center; }
	canvas { display: block; }
</style>
${runtimeTags}
</head>
<body>
<canvas id="stage" width="${w}" height="${h}"></canvas>
<script>
(function () {
	var canvas = document.getElementById('stage');
	var transparent = /(^|[#&])transparent\b/.test(location.hash);
	function fit() {
		var s = Math.min(innerWidth / ${w}, innerHeight / ${h});
		if (s > 0) flanvas.stage.setDisplaySize(Math.floor(${w} * s), Math.floor(${h} * s));
	}
	flanvas.swf.play(FlanvasSWF.revive(${json}), canvas, { scripts: true, fit: false, quiet: true }).then(function (handle) {
		if (transparent) flanvas.stage.color = null;
		else document.body.style.background = canvas.style.background = '#' + ('00000' + (handle.movie.backgroundColor || 0).toString(16)).slice(-6);
		fit();
		addEventListener('resize', fit);
		window.flanvasMovie = flanvas.control(handle);
		flanvas.bridge(window.flanvasMovie);
	}).catch(function (e) {
		console.error(e);
		try { (window.flanvasBridge ? flanvasBridge.send : function () {})({ type: 'error', message: String(e) }); } catch (x) {}
	});
})();
</script>
</body>
</html>
`;
	}
	return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>${title}</title>
${bridge}
<style>
	html, body { margin: 0; height: 100%; background: ${preview ? '#2b2b2b' : '#222'}; }
	body { display: flex; align-items: center; justify-content: center; }
	canvas { display: block; max-width: 100%; max-height: 100%; }
</style>
${runtimeTags}
</head>
<body>
<canvas id="stage" width="${w}" height="${h}"></canvas>
<script>
flanvas.swf.play(FlanvasSWF.revive(${json}), document.getElementById('stage'), { scripts: true, fit: false })
	.then(function (handle) { window.flanvasMovie = flanvas.control(handle); flanvas.bridge(window.flanvasMovie); })
	.catch(function (e) { console.error(e); });
</script>
</body>
</html>
`;
}
