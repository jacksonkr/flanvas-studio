/**
 * The samples on the start screen.
 *
 *   tutorial:<id>        a starter document built by tutorials.js
 *   studio:<path>        a document file in this repo (samples/)
 *   examples/...         a file in the Flanvas checkout: a SWF, or a JavaScript demo page
 *
 * "Code only" samples draw everything from their script, so their stage is empty in the editor:
 * open the Actions tab to read the code and press Preview (Ctrl+Enter) to run it.
 * Each item is [title, path, description?].
 */
export const SAMPLES = [
	{ group: 'Learn Flanvas Studio', items: [
		['Start here: drawing and the stage', 'tutorial:start-here', 'Tools, layers, colors and sharing'],
		['Motion tween', 'tutorial:motion-tween', 'Move, turn, scale and fade with easing'],
		['Shape tween', 'tutorial:shape-tween', 'Morph a square into a circle'],
		['Symbols', 'tutorial:symbols', 'A car whose wheels spin on their own timeline'],
		['Mask layer', 'tutorial:masks', 'A moving spotlight'],
		['Frame scripts and labels', 'tutorial:scripts', 'console.log, labels and gotoAndPlay'],
		['Interactive buttons', 'tutorial:interactive', 'Click handlers on named symbol instances']
	] },
	{ group: 'Made with AI', items: [
		['Rocket launch', 'studio:samples/rocket.flanvas.json', 'Written by an AI assistant from llms.txt: symbols, a shape-tweened flame, labels and events']
	] },
	{ group: 'Converted from Flash (SWF)', items: [
		['Masks', 'examples/swf/masks.swf'],
		['Shape morph', 'examples/swf/morph.swf'],
		['Linear gradients', 'examples/swf/gradients.swf'],
		['Radial gradients', 'examples/swf/radial-gradients.swf'],
		['Drop shadow filter', 'examples/swf/drop-shadow.swf'],
		['Glow filter', 'examples/swf/glow.swf']
	] },
	{ group: 'Code only: drawing', code: true, items: [
		['Draw a box', 'examples/displayObject-offset.html'],
		['Color groups', 'examples/draw-box.html'],
		['Nested children', 'examples/draw-child.html'],
		['Lines', 'examples/draw-lines.html'],
		['Charting', 'examples/charting.html']
	] },
	{ group: 'Code only: display objects', code: true, items: [
		['Rotation', 'examples/displayObject-rotation.html'],
		['Tweening (Tweener)', 'examples/displayObject-tween.html'],
		['globalToLocal', 'examples/displayObject-globalToLocal.html'],
		['localToGlobal', 'examples/displayObject-localToGlobal.html'],
		['ColorTransform.color', 'examples/colorTransform-color.html'],
		['DropShadowFilter', 'examples/filters-dropShadowFilter.html'],
		['Dragging sprites', 'examples/sprite-drag.html']
	] },
	{ group: 'Code only: images and loading', code: true, items: [
		['Image', 'examples/image.html'],
		['Image alpha', 'examples/image-alpha.html'],
		['Image scale', 'examples/image-scale.html'],
		['Loader', 'examples/loader.html'],
		['Loader: SVG', 'examples/loader-svg.html'],
		['Dragging loaded images', 'examples/loader-drag.html']
	] },
	{ group: 'Code only: text, input and classes', code: true, items: [
		['TextField', 'examples/textField.html'],
		['Keyboard input', 'examples/keydown.html'],
		['Custom class', 'examples/custom-class.html'],
		['Polymorphism', 'examples/polymorphism.html'],
		['ActionScript 2 demo (buttons, drag)', 'examples/swf/as2-demo.swf', 'Compiled ActionScript 2 builds the scene']
	] }
];
