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
export function buildPlayerHtml(doc, { runtime, preview = false, embed = false, capture = false }) {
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
${capture ? CAPTURE : ''}
<script>
flanvas.swf.play(FlanvasSWF.revive(${json}), document.getElementById('stage'), { scripts: true, fit: false })
	.then(function (handle) { window.flanvasMovie = flanvas.control(handle); flanvas.bridge(window.flanvasMovie);${capture ? ' studioCapture(handle);' : ''} })
	.catch(function (e) { console.error(e);${capture ? " parent.postMessage({ flanvasStudio: 'failed', error: String(e && e.stack || e) }, '*');" : ''} });
</script>
</body>
</html>
`;
}

/**
 * capture: the movie doesn't play by itself. Studio (and through it, Claude) steps it and takes
 * pictures: {flanvasStudio: 'capture', id, frames: [0-based], mode: 'playback' | 'timeline', scale}
 * replies with one PNG (a contact sheet when there are several frames), and
 * {flanvasStudio: 'run', id, frames: n} plays n frames and replies with a picture of the last one.
 * For exports, {flanvasStudio: 'stream', id, width, height, transparent} draws the movie at that
 * size from then on, and each {flanvasStudio: 'stream-frame', id, frame} (frames counted from the
 * start, only forward) replies with that frame's RGBA pixels.
 */
const CAPTURE = `<script>
flanvas.stage._running = true; // stops the stage's own clock: frames advance only when asked
function studioCapture(handle) {
	var root = handle.root, canvas = document.getElementById('stage'), ticks = 0, stream = null, streamCtx = null;
	var W = parseFloat(canvas.style.width) || canvas.width, H = parseFloat(canvas.style.height) || canvas.height;
	function state(f) { return { frame: f, mainFrame: root.currentFrame - 1, playing: !!root.isPlaying }; }
	function sheet(shots, scale) {
		var w = Math.max(1, Math.round(W * scale)), h = Math.max(1, Math.round(H * scale));
		var many = shots.length > 1, cols = many ? Math.min(4, shots.length) : 1, rows = Math.ceil(shots.length / cols);
		var lab = many ? 18 : 0, gap = many ? 6 : 0;
		var out = document.createElement('canvas');
		out.width = cols * w + (cols - 1) * gap; out.height = rows * (h + lab) + (rows - 1) * gap;
		var c = out.getContext('2d');
		if (many) { c.fillStyle = '#ffffff'; c.fillRect(0, 0, out.width, out.height); }
		shots.forEach(function (s, i) {
			var x = (i % cols) * (w + gap), y = Math.floor(i / cols) * (h + lab + gap);
			c.drawImage(s.img, x, y + lab, w, h);
			if (many) { c.fillStyle = '#333'; c.font = '12px sans-serif'; c.fillText('frame ' + s.frame + (s.mainFrame !== s.frame ? ' (main timeline on ' + s.mainFrame + ')' : ''), x + 2, y + 13); }
		});
		return out.toDataURL('image/png');
	}
	function shot(f) {
		var img = document.createElement('canvas');
		img.width = canvas.width; img.height = canvas.height;
		img.getContext('2d').drawImage(canvas, 0, 0);
		return Object.assign(state(f), { img: img });
	}
	addEventListener('message', function (e) {
		var d = e.data;
		if (!d || e.source !== parent || ['capture', 'run', 'stream', 'stream-frame'].indexOf(d.flanvasStudio) < 0) return;
		function reply(o, transfer) { o.flanvasStudio = 'reply'; o.id = d.id; parent.postMessage(o, '*', transfer || []); }
		try {
			if (d.flanvasStudio === 'stream') {
				// draw the vectors at the export size (not a scaled-up picture)
				var dpr = window.devicePixelRatio || 1;
				flanvas.stage.setDisplaySize(d.width / dpr, d.height / dpr);
				if (d.transparent) flanvas.stage.color = null;
				else if (d.color !== undefined && d.color !== null) flanvas.stage.color = d.color;
				stream = document.createElement('canvas');
				stream.width = d.width; stream.height = d.height;
				streamCtx = stream.getContext('2d', { willReadFrequently: true });
				streamCtx.imageSmoothingQuality = 'high';
				flanvas.stage.render();
				reply({ ok: true, totalFrames: root.totalFrames, fps: flanvas.stage.frameRate });
				return;
			}
			if (d.flanvasStudio === 'stream-frame') {
				if (d.frame < ticks) throw new Error('frames must be asked for in order');
				while (ticks < d.frame) { flanvas.stage._tick(); ++ticks; }
				flanvas.stage.render();
				streamCtx.clearRect(0, 0, stream.width, stream.height);
				streamCtx.drawImage(canvas, 0, 0, stream.width, stream.height);
				var px = streamCtx.getImageData(0, 0, stream.width, stream.height);
				reply({ ok: true, width: px.width, height: px.height, data: px.data.buffer, mainFrame: root.currentFrame - 1, playing: !!root.isPlaying }, [px.data.buffer]);
				return;
			}
			var scale = Math.max(0.1, Math.min(2, +d.scale || 1));
			var shots = [];
			if (d.flanvasStudio === 'run') {
				for (var i = 0; i < d.frames; ++i) { flanvas.stage._tick(); ++ticks; }
				flanvas.stage.render();
				shots.push(shot(ticks));
			} else {
				// playback can only move forward, so frames are taken in time order and laid out as asked
				var taken = {};
				d.frames.slice().sort(function (a, b) { return a - b; }).forEach(function (f) {
					if (taken[f]) return;
					if (d.mode === 'timeline') { root.gotoAndStop(f + 1); flanvas.stage.render(); }
					else { while (ticks < f) { flanvas.stage._tick(); ++ticks; } flanvas.stage.render(); }
					taken[f] = shot(f);
				});
				d.frames.forEach(function (f) { shots.push(taken[f]); });
			}
			reply({ ok: true, image: sheet(shots, scale), frames: shots.map(function (s) { return { frame: s.frame, mainFrame: s.mainFrame, playing: s.playing }; }) });
		} catch (err) { reply({ ok: false, error: String(err && err.stack || err) }); }
	});
	flanvas.stage.render();
	parent.postMessage({ flanvasStudio: 'ready' }, '*');
}
</script>`;
