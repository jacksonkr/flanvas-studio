/** Everything in Flanvas/examples, so each demo opens in the editor. Paths are relative to the Flanvas checkout. */
export const SAMPLES = [
	{ group: 'SWF movies (converted from Flash)', items: [
		['ActionScript 2 demo (buttons, drag, scripts)', 'examples/swf/as2-demo.swf'],
		['Masks', 'examples/swf/masks.swf'],
		['Shape morph', 'examples/swf/morph.swf'],
		['Linear gradients', 'examples/swf/gradients.swf'],
		['Radial gradients', 'examples/swf/radial-gradients.swf'],
		['Drop shadow filter', 'examples/swf/drop-shadow.swf'],
		['Glow filter', 'examples/swf/glow.swf']
	] },
	{ group: 'Drawing', items: [
		['Draw a box', 'examples/displayObject-offset.html'],
		['Color groups', 'examples/draw-box.html'],
		['Nested children', 'examples/draw-child.html'],
		['Lines', 'examples/draw-lines.html'],
		['Charting', 'examples/charting.html']
	] },
	{ group: 'Display objects', items: [
		['Rotation', 'examples/displayObject-rotation.html'],
		['Tweening (Tweener)', 'examples/displayObject-tween.html'],
		['globalToLocal', 'examples/displayObject-globalToLocal.html'],
		['localToGlobal', 'examples/displayObject-localToGlobal.html'],
		['ColorTransform.color', 'examples/colorTransform-color.html'],
		['DropShadowFilter', 'examples/filters-dropShadowFilter.html'],
		['Dragging sprites', 'examples/sprite-drag.html']
	] },
	{ group: 'Images and loading', items: [
		['Image', 'examples/image.html'],
		['Image alpha', 'examples/image-alpha.html'],
		['Image scale', 'examples/image-scale.html'],
		['Loader', 'examples/loader.html'],
		['Loader: SVG', 'examples/loader-svg.html'],
		['Dragging loaded images', 'examples/loader-drag.html']
	] },
	{ group: 'Text, input and classes', items: [
		['TextField', 'examples/textField.html'],
		['Keyboard input', 'examples/keydown.html'],
		['Custom class', 'examples/custom-class.html'],
		['Polymorphism', 'examples/polymorphism.html']
	] }
];
