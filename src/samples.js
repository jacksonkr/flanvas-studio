/**
 * The samples on the start screen.
 *
 *   tutorial:<id>        a starter document built by tutorials.js
 *   studio:<path>        a document file in this repo (samples/)
 *   page:<path>          a code page in this repo (samples/), opened like the code-only demos
 *   examples/...         a file in the Flanvas checkout: a SWF, or a JavaScript demo page
 *
 * "Code only" samples draw everything from their script, so their stage is empty in the editor:
 * open the Actions tab to read the code and press Preview (Ctrl+Enter) to run it.
 * Each item is [title, path, description?]. era says which half of the screen a group is in:
 * "modern" (made since Flanvas Studio, 2026) or "original" (the Flanvas demos of 2010-2017).
 */
export const SAMPLES = [
	{ era: 'modern', group: 'Learn Flanvas Studio', items: [
		['Start here: drawing and the stage', 'tutorial:start-here', 'Tools, layers, colors and sharing'],
		['Motion tween', 'tutorial:motion-tween', 'Move, turn, scale and fade with easing'],
		['Shape tween', 'tutorial:shape-tween', 'Morph a square into a circle'],
		['Symbols', 'tutorial:symbols', 'A car whose wheels spin on their own timeline'],
		['Mask layer', 'tutorial:masks', 'A moving spotlight'],
		['Frame scripts and labels', 'tutorial:scripts', 'console.log, labels and gotoAndPlay'],
		['Interactive buttons', 'tutorial:interactive', 'Click handlers on named symbol instances']
	] },
	{ era: 'modern', group: 'From a prompt to a timeline to code', items: [
		['1. Claude\'s draft', 'studio:samples/walkthrough/sunrise-1-draft.flanvas.json', 'Built by Claude through the Flanvas MCP server from one prompt: a sunrise'],
		['2. After timeline edits', 'studio:samples/walkthrough/sunrise-2-edited.flanvas.json', 'Sun retimed to frame 40 with a stronger ease and a pop, sky retimed, a second cloud added'],
		['3. As plain code', 'page:samples/walkthrough/sunrise-3-code.html', 'File › Export as code: drawing functions, a class per symbol, keyframes in code']
	] },
	{ era: 'modern', group: 'Made with AI', items: [
		['Like button', 'studio:samples/like-button.flanvas.json', 'Click the heart: a pop, a burst symbol and labels for idle, pop and liked'],
		['Loading dots', 'studio:samples/loading-dots.flanvas.json', 'A looping loader for apps; exports cleanly to Lottie'],
		['Logo reveal', 'studio:samples/logo-reveal.flanvas.json', 'Two masks: a wipe that reveals the wordmark, then a shine inside the letters'],
		['Rocket launch', 'studio:samples/rocket.flanvas.json', 'Written by an AI assistant from llms.txt: symbols, a shape-tweened flame, labels and events']
	] },
	{ era: 'modern', group: 'Converted from Flash (SWF)', items: [
		['Masks', 'examples/swf/masks.swf'],
		['Shape morph', 'examples/swf/morph.swf'],
		['Linear gradients', 'examples/swf/gradients.swf'],
		['Radial gradients', 'examples/swf/radial-gradients.swf'],
		['Drop shadow filter', 'examples/swf/drop-shadow.swf'],
		['Glow filter', 'examples/swf/glow.swf'],
		['ActionScript 2 demo (buttons, drag)', 'examples/swf/as2-demo.swf', 'Compiled ActionScript 2 builds the scene']
	] },
	{ era: 'original', group: 'Drawing', code: true, items: [
		['Draw a box', 'examples/displayObject-offset.html'],
		['Color groups', 'examples/draw-box.html'],
		['Nested children', 'examples/draw-child.html'],
		['Lines', 'examples/draw-lines.html'],
		['Charting', 'examples/charting.html']
	] },
	{ era: 'original', group: 'Display objects', code: true, items: [
		['Rotation', 'examples/displayObject-rotation.html'],
		['Tweening (Tweener)', 'examples/displayObject-tween.html'],
		['globalToLocal', 'examples/displayObject-globalToLocal.html'],
		['localToGlobal', 'examples/displayObject-localToGlobal.html'],
		['ColorTransform.color', 'examples/colorTransform-color.html'],
		['DropShadowFilter', 'examples/filters-dropShadowFilter.html'],
		['Dragging sprites', 'examples/sprite-drag.html']
	] },
	{ era: 'original', group: 'Images and loading', code: true, items: [
		['Image', 'examples/image.html'],
		['Image alpha', 'examples/image-alpha.html'],
		['Image scale', 'examples/image-scale.html'],
		['Loader', 'examples/loader.html'],
		['Loader: SVG', 'examples/loader-svg.html'],
		['Dragging loaded images', 'examples/loader-drag.html']
	] },
	{ era: 'original', group: 'Text, input and classes', code: true, items: [
		['TextField', 'examples/textField.html'],
		['Keyboard input', 'examples/keydown.html'],
		['Custom class', 'examples/custom-class.html'],
		['Polymorphism', 'examples/polymorphism.html']
	] }
];

/** The two halves of the start screen. */
export const ERAS = {
	modern: { title: 'Modern', about: 'Made since Flanvas Studio began (2026): tutorials, AI-made animations, a prompt-to-code walkthrough, and Flash movies run through the SWF converter.' },
	original: { title: 'Original', about: 'The Flanvas demos from 2010 to 2017, written by hand in ActionScript-style JavaScript before there was an editor. Each one is code only: its stage is empty in the editor, so read the script in Actions and press Preview to run it.' }
};
