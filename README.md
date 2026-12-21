# Flanvas Studio

**Custom animations for web and mobile apps. Drafted by AI, perfected by you.**

Describe an animation to ChatGPT, Claude, Gemini or any AI assistant, open what it makes in Flanvas Studio, and adjust every shape, tween and script by hand in a Flash-style editor. Then ship it as **Lottie**, which iOS, Android, React Native, Flutter and the web play natively as vectors, or as one HTML file with the Flanvas player when it needs scripts. With the Flanvas MCP server, Claude does the whole trip: builds the animation in Studio, exports it into your project and writes the code that plays it.

- **Editor:** https://jacksonkr.github.io/flanvas-studio/
- **How it works, with a live demo:** https://jacksonkr.github.io/flanvas-studio/about.html
- **Format guide for AI assistants:** [llms.txt](llms.txt) (also served at https://jacksonkr.github.io/flanvas-studio/llms.txt)
- **Apps:** [flanvas-ios](https://github.com/jacksonkr/flanvas-ios) (Swift Package) and [flanvas-android](https://github.com/jacksonkr/flanvas-android) (Kotlin)

It's free to run and free to use: no accounts, no build step, and no server of its own. It runs entirely in the browser on [Flanvas](https://github.com/jacksonkr/Flanvas), a JavaScript and canvas take on ActionScript's display list.

## Making an animation with AI

1. In Studio, click **✦ Create with AI** and press **Copy the prompt**. Paste it into any assistant: it asks you to describe the animation, then answers with code. (The prompt carries the format guide. To have it change what you're working on, tick *Change the open document* first.)
2. Paste the assistant's whole answer into the box; it opens straight away. If something's wrong, Studio lists the problems and **Copy a fix-it message** gives you a reply for the assistant. For changes, keep chatting and paste the new answer.
3. Refine it by hand, then export it.

Assistants and agents that work with files can skip the editor: write a `.flanvas.json` document following [llms.txt](llms.txt) and check and export it with

```
node tools/export.mjs animation.flanvas.json animation.html          # a web page
node tools/export.mjs animation.flanvas.json animation.app.html --app  # for apps and iframes
node tools/export.mjs animation.flanvas.json animation.json --transparent  # Lottie, for native apps
node tools/export.mjs animation.flanvas.json animation.js --code    # plain Flanvas code (see below)
```

The format is forgiving where writers tend to slip: shapes can be SVG path data (any SVG path syntax) or primitives (`rect`, `circle`, `ellipse`, `polygon`, `polyline`, `star`), colors any CSS hex, `rgb()` or basic name, and elements take `x`, `y`, `rotation`, `scale` and `alpha` instead of matrices. Mistakes come back as one list saying where each one is (`src/normalize.js`).

## Working with Claude in Studio

With the Flanvas MCP server ([mcp/](mcp/), `flanvas-mcp` on npm), Claude works directly in Studio. It builds whole scenes while you watch, looks at its own frames to fix what's off, and saves and exports files for you. Your edits and Claude's go into the same document, and Ctrl+Z undoes Claude's changes.

```
claude mcp add flanvas -- npx -y flanvas-mcp
```

For Claude Desktop, see [mcp/README.md](mcp/README.md). Then ask Claude for an animation; it opens Studio and connects (or use File › Work with Claude › Connect). The server runs on your computer and Studio connects to it on `127.0.0.1`, so nothing goes through anyone else's server.

## Lottie: native playback in apps

**File › Export Lottie, GIF, video or images › Lottie** converts the movie to Lottie JSON, the vector format that [lottie-ios](https://github.com/airbnb/lottie-ios), [lottie-android](https://github.com/airbnb/lottie-android), lottie-react-native, Flutter's `lottie` and lottie-web play natively. Shapes, gradients, strokes, motion and shape tweens (eases included, exactly), symbols that loop on their own, masks, alpha and images carry over; frame labels become markers so app code can play sections by name. Frame scripts, filters and text from imported SWFs can't, and the export lists anything it left out. The dialog plays the result with lottie-web, which renders as the native players do.

The tests play every sample both ways (the Flanvas player and the exported Lottie) and compare them frame by frame. [integrate.md](integrate.md) shows how to add the file to iOS, Android, web, React Native and Flutter projects, and is what Claude follows through the MCP server.

## From timeline to code

**File › Export as code** turns the timeline into plain Flanvas code, the way Flash's "Copy Motion as ActionScript 3.0" did for one tween, but for the whole movie. Every shape becomes a drawing function (`beginFill`, `moveTo`, `curveTo`, ...), every shape tween a drawing function of `t`, every symbol a class, and each object's motion a short list of keyframes; masks become `mask` sprites and frame scripts keep working (`stop()`, labels, `movie.emit`). The result needs only `flanvas.js`: no timeline data, no player, no Studio. Use it when you want to own the animation as code, to change it by hand, drive it from game logic, or ship it without the editor.

```js
class Rocket extends Timeline {
	constructor() {
		super(1);
		this.place(() => new Flame(), [{ frame: 0, x: 0, y: 30 }], { until: 0 });
		this.place(() => new Shape(), [{ frame: 0, x: 0, y: 0, draw: drawBody }], { until: 0 });
		this.ready();
	}
}
```

The start screen's **From a prompt to a timeline to code** samples show the whole trip: an animation Claude built through the MCP server, the same document after timeline edits (a keyframe moved, eases changed, a layer added), and its code export.

The tests play every tutorial and sample both ways (the timeline through the player, and the generated code) and compare what is drawn on every frame.

## GIF, video and image export

The same dialog draws the movie frame by frame, as vectors at the size you choose (so 2x and 4x exports stay sharp), with frame scripts running:

- **Animated GIF**, with Flash's GIF publish settings: size, frame range and rate, loop forever or N times, static or animated, palette (Adaptive, Web snap adaptive, Web 216, or a custom `.act` color table), max colors, dither (Diffusion, Ordered or None), dither solids, interlace, optimize colors, remove gradients, and transparency with an alpha threshold and edge matte. For the best quality it builds a palette per frame (Wu's quantizer with k-means refinement), dithers in serpentine Floyd-Steinberg, stores only what changed between frames, and keeps timing exact despite GIF's 1/100 s delays.
- **Video:** MP4 (H.264) and WebM (VP9), encoded in the browser with WebCodecs. WebM can be transparent (recorded in real time where WebCodecs can't encode alpha).
- **PNG sequence** in a .zip, and **sprite sheets** (PNG + TexturePacker JSON Hash for Phaser, PixiJS, Cocos and others; each frame label becomes an animation).
- **PNG or JPEG** of one frame.

Animations with no stage content (code-only pages) export as HTML only.

## Using animations in web pages and apps

**File > Export for apps** writes one self-contained HTML file that fills its view, plays offline, and exposes a control API (Flanvas `src/control.js`):

- `gotoAndPlay(frameOrLabel, path)`, `gotoAndStop`, `play(path)`, `stop(path)`, where path is a dotted list of instance names (`"car.frontWheel"`), or empty for the main timeline
- `set(path, {x: 10, alpha: 0.5})`, `get(path, "x")`, `call(path, "method", ...args)`, `info(path)`
- events: a frame script calls `movie.emit("finished", data)` and the host hears it with `on("finished", handler)`

In a page, `iframe.contentWindow.flanvasMovie` is the controller (and cross-origin pages get `{flanvas: message}` events through `postMessage`). In apps, use `FlanvasView` from [flanvas-ios](https://github.com/jacksonkr/flanvas-ios) or [flanvas-android](https://github.com/jacksonkr/flanvas-android).

## What it does

- **Drawing:** rectangle, oval, line and pencil tools, with fill and stroke colors and stroke width. Select, move, scale and rotate with handles (Shift constrains), nudge with the arrow keys, and drop images onto the stage.
- **Timeline:** layers (show/hide, lock, reorder by dragging, mask and guide layers), frames and keyframes (F5, F6, F7, Shift+F5, Shift+F6), drag keyframes to move them, frame labels, and play in the editor.
- **Tweens:** classic motion tweens (position, scale, rotation, skew, alpha) with easing, and shape tweens between drawn shapes.
- **Symbols:** convert a selection to a movie clip symbol (F8), double-click to edit its own timeline, a library panel to drag symbols, images and imported assets onto the stage, and linkage names for code.
- **Scripts:** each keyframe has a JavaScript frame script (F9) that runs when the playhead enters the frame, with `this` as the timeline and `flanvas`, `stage` and `root` in scope. **Preview** (Ctrl+Enter) runs the movie with its scripts in a sandboxed frame and shows its console.
- **Collaboration:** **Share** gives you a link. Everyone who opens it edits the same document live, with each other's pointers on the stage. Undo only undoes your own changes.
- **Files:** documents save in your browser automatically (IndexedDB). You can save a copy as `.flanvas.json`, export a single-file HTML page that plays the movie anywhere, export for apps (see above), export GIF, MP4/WebM video, PNG sequences, sprite sheets and stills (see above), or export the compiled movie (the `flanvas-swf` JSON format the Flanvas player reads).

### Opening Flash files and the Flanvas demos

- **SWF files** open as editable documents, via File → Open or by dropping them on the window. Every depth becomes a layer, a keyframe starts wherever something changes, movie clips become symbols, and masks become mask layers. Shapes, morph shapes, bitmaps, text, fonts, buttons and sounds come in as library items. Compiled ActionScript 1/2 keeps running (Flanvas interprets it) but can't be edited. Converting the 133 SWFs in the test corpus and playing them back gives identical results frame by frame.
- **Learn by example:** the **Learn Flanvas Studio** samples are starter documents covering drawing, motion and shape tweens, symbols, masks, frame scripts with labels, and interactive buttons. Each has a *Read me* layer whose frame 1 script holds notes (open the Actions tab).
- **The Flanvas demos:** the converted SWFs open as editable layers and symbols. Samples marked **code only** (the JavaScript demo pages and the ActionScript 2 demo) draw everything from code, so their stage is empty in the editor: their code is frame 1's script, they keep their libraries (such as Tweener), and they run in Preview. Anything you draw on the timeline plays on top.

You can link straight to a sample: `…/flanvas-studio/#sample=masks.swf` or `#sample=charting.html`, or a tutorial: `#sample=tutorial:motion-tween`.

## How collaboration works without a server

- **Introductions:** browsers find each other through [Trystero](https://github.com/dmotz/trystero), which passes WebRTC connection details through public [Nostr](https://nostr.com/) relays and, as a second route, public BitTorrent WebSocket trackers. Both routes are free and run by other people. The room key encrypts this exchange.
- **Editing:** after that, browsers connect directly (WebRTC data channels, encrypted). The document is a [Yjs](https://yjs.dev/) CRDT, so simultaneous edits merge without conflicts and anyone can go offline and rejoin.
- **The link:** the room id and key are in the `#fragment`, which browsers never send to any server. Anyone with the link can edit, so share it only with people you trust.
- **Limits:**
  - At least one person who has the document must be online for a newcomer to receive it. Everyone keeps a full copy in their own browser.
  - Connections use public STUN servers and no TURN relay, so some strict corporate or mobile networks can't connect directly.

## Running it locally

It's plain HTML and ES modules. Check out this repo next to a Flanvas checkout:

```
git/
  Flanvas/          https://github.com/jacksonkr/Flanvas
  flanvas-studio/   this repo
```

Then run `npm start` (Node, no install needed) and open http://localhost:8765/flanvas-studio/. The editor loads the Flanvas runtime from `../Flanvas/`, which is also how GitHub Pages serves the two repos side by side. To use a different copy, add `?flanvas=<url-of-a-Flanvas-checkout>`.

`npm test` runs the Node tests:
- the document model, tweens and frame editing;
- sync between two peers over an in-memory network;
- SWF import round trips. Set `EXTRA_SWFS` to a list of `.swf` paths to round-trip more files.

## Layout

| Path | What |
| --- | --- |
| `src/model.js` | The document schema in Yjs, and timeline edits (frames, keyframes, layers) |
| `src/compile.js` | Document → `flanvas-swf` movie: layers to depths, tweens expanded per frame, scripts to actions |
| `src/import-swf.js` | Parsed SWF → document |
| `src/import-page.js` | Flanvas JavaScript page → document |
| `src/player-html.js` | Standalone player page, for Preview and Export HTML |
| `src/collab.js` | Trystero rooms, Yjs sync, presence |
| `src/editor/` | Stage, timeline and panels |
| `src/app.js` | Menus, tools, keyboard shortcuts, files, sharing |
| `vendor/` | Prebuilt bundle of Yjs, y-indexeddb and Trystero (see `vendor/README.md`) |

## Not yet

- Editing points and curves of existing shapes (shapes can be moved, transformed and recolored, not reshaped).
- Gradient fills in the drawing tools (imported gradients work).
- Text and button authoring (imported ones work).
- Sound authoring (imported sounds play).
- Editing imported ActionScript.
- Onion skinning.

License: MIT
