/**
 * The workspace layout: resizable, collapsible panels, as in Flash: drag the bars between the stage, the timeline,
 * the side panel and the layer list; double-click a bar to collapse or restore. Sizes are kept
 * in localStorage.
 *
 *   const panels = new Panels(); panels.toggle('timeline'); panels.reset();
 */
const KEY = 'flanvas-studio:panels';
const DEFAULTS = { timeline: 200, side: 290, layers: 220, timelineHidden: false, sideHidden: false };
const TL_BAR = 30; // the timeline's button row: what stays when it is collapsed

export class Panels {
	constructor(root = document) {
		this.$ = (s) => root.querySelector(s);
		this.timeline = this.$('#timeline');
		this.side = this.$('#side');
		this.layers = this.$('.tl-layers');
		this.s = Object.assign({}, DEFAULTS);
		try { Object.assign(this.s, JSON.parse(localStorage.getItem(KEY)) || {}); } catch (e) { /* defaults */ }

		this.bar(this.timeline, 'before', 'row', 'timeline', 'Drag to resize the timeline; double-click to collapse it');
		this.bar(this.side, 'before', 'col', 'side', 'Drag to resize the panels; double-click to hide them');
		this.bar(this.layers, 'after', 'col', 'layers', 'Drag to resize the layer names');
		this.apply();
		addEventListener('resize', () => this.apply());
	}

	/** A drag bar next to el. */
	bar(el, where, dir, name, title) {
		const b = document.createElement('div');
		b.className = 'splitter ' + dir;
		b.dataset.split = name;
		b.title = title;
		b.setAttribute('role', 'separator');
		b.setAttribute('aria-orientation', dir === 'row' ? 'horizontal' : 'vertical');
		b.tabIndex = 0;
		el.insertAdjacentElement(where === 'before' ? 'beforebegin' : 'afterend', b);
		b.addEventListener('pointerdown', (e) => {
			if (e.button !== 0) return;
			e.preventDefault();
			b.setPointerCapture(e.pointerId);
			b.classList.add('dragging');
			document.body.classList.add(dir === 'row' ? 'resizing-row' : 'resizing-col');
			const start = dir === 'row' ? e.clientY : e.clientX;
			const from = this.size(name);
			const move = (m) => {
				const d = (dir === 'row' ? m.clientY : m.clientX) - start;
				// the timeline and side panel grow toward the stage; the layer list away from it
				this.set(name, name === 'layers' ? from + d : from - d, true);
			};
			const up = () => {
				b.releasePointerCapture(e.pointerId);
				b.classList.remove('dragging');
				document.body.classList.remove('resizing-row', 'resizing-col');
				b.removeEventListener('pointermove', move);
				b.removeEventListener('pointerup', up);
				b.removeEventListener('pointercancel', up);
				this.save();
			};
			b.addEventListener('pointermove', move);
			b.addEventListener('pointerup', up);
			b.addEventListener('pointercancel', up);
		});
		b.addEventListener('dblclick', () => { if (name !== 'layers') this.toggle(name); });
		b.addEventListener('keydown', (e) => { // arrow keys resize, Enter collapses
			const step = e.shiftKey ? 40 : 10;
			const grow = { row: { ArrowUp: 1, ArrowDown: -1 }, col: { ArrowLeft: 1, ArrowRight: -1 } }[dir][e.key];
			if (grow) { e.preventDefault(); this.set(name, this.size(name) + grow * step * (name === 'layers' ? -1 : 1)); }
			else if (e.key === 'Enter' && name !== 'layers') { e.preventDefault(); this.toggle(name); }
		});
	}

	size(name) {
		if (name === 'timeline' && this.s.timelineHidden) return TL_BAR;
		if (name === 'side' && this.s.sideHidden) return 0;
		return this.s[name];
	}

	/** Sets a size; dragging a collapsed panel open (or nearly shut) shows (or collapses) it. */
	set(name, v, dragging) {
		v = Math.round(v);
		if (name === 'timeline') {
			this.s.timelineHidden = v < TL_BAR + 30;
			if (!this.s.timelineHidden) this.s.timeline = v;
		} else if (name === 'side') {
			this.s.sideHidden = v < 120;
			if (!this.s.sideHidden) this.s.side = v;
		} else this.s.layers = v;
		this.apply();
		if (!dragging) this.save();
	}

	toggle(name) {
		const k = name + 'Hidden';
		this.s[k] = !this.s[k];
		this.apply();
		this.save();
	}

	/** Shows one panel (and its area, if it was hidden). */
	show(name) {
		const k = name + 'Hidden';
		if (this.s[k]) { this.s[k] = false; this.apply(); this.save(); }
	}

	isHidden(name) { return !!this.s[name + 'Hidden']; }

	/** F4 in Flash: hide every panel, or bring them back. */
	toggleAll() {
		const hide = !(this.s.timelineHidden && this.s.sideHidden);
		this.s.timelineHidden = this.s.sideHidden = hide;
		this.apply();
		this.save();
	}

	reset() {
		this.s = Object.assign({}, DEFAULTS);
		this.apply();
		this.save();
	}

	/** Puts the sizes on the page, kept within what fits the window. */
	apply() {
		const s = this.s, W = innerWidth, H = innerHeight;
		s.side = clamp(s.side, 200, Math.max(200, W - 420));
		s.timeline = clamp(s.timeline, TL_BAR + 30, Math.max(TL_BAR + 30, H - 200));
		s.layers = clamp(s.layers, 100, Math.max(100, Math.min(600, (W - (s.sideHidden ? 0 : s.side)) * 0.6)));
		this.timeline.style.height = (s.timelineHidden ? TL_BAR : s.timeline) + 'px';
		this.timeline.classList.toggle('collapsed', s.timelineHidden);
		this.side.style.width = s.side + 'px';
		this.side.hidden = s.sideHidden;
		this.layers.style.width = s.layers + 'px';
	}

	save() { try { localStorage.setItem(KEY, JSON.stringify(this.s)); } catch (e) { /* private mode */ } }
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, +v || lo));
