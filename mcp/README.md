# flanvas-mcp

Lets Claude (or any AI assistant that supports MCP) work directly in [Flanvas Studio](https://jacksonkr.github.io/flanvas-studio/about.html), the free, browser-based Flash-style animation editor. Ask for a scene and Claude builds it in Studio while you watch. It checks its work frame by frame, then saves and exports it for the web, iOS and Android. You can edit alongside it, and Ctrl+Z undoes its changes.

## Set up

It needs [Node.js](https://nodejs.org/) 18 or newer.

**Claude Code**

```
claude mcp add flanvas -- npx -y flanvas-mcp
```

**Claude Desktop:** Settings › Developer › Edit Config, and add the server to `mcpServers`:

```json
{
  "mcpServers": {
    "flanvas": { "command": "npx", "args": ["-y", "flanvas-mcp", "--dir", "/path/to/save/files"] }
  }
}
```

Then ask, for example: *"Open Flanvas Studio and make a 5-second logo intro for my app, then export it for iOS."* Claude opens Studio in your browser and connects. If the browser asks whether the page may reach apps on your device, allow it. If Studio is already open, press **✳ Claude** › Connect (in Studio's File menu: *Work with Claude*).

## What Claude can do

| Tool | |
|---|---|
| `format_guide` | The document format ([llms.txt](https://jacksonkr.github.io/flanvas-studio/llms.txt)) |
| `open_studio`, `studio_status` | Open Studio and connect; see what's open |
| `list_documents`, `open_document` | The documents saved in your browser |
| `new_document`, `get_document`, `replace_document`, `edit_document` | Make and change animations: layers, keyframes, tweens, shapes, symbols, frame scripts |
| `render_frames` | Look at frames (several come back as one contact sheet) |
| `run_movie` | Play it with its scripts; get console output, errors and events |
| `show_frame` | Move your playhead to point something out |
| `save_document`, `export_html`, `open_file` | `.flanvas.json` files; HTML for web pages and apps; the animation as plain Flanvas code (`kind: "code"`) |
| `export_media` | Lottie (native vector playback in iOS, Android, React Native, Flutter and web apps), animated GIF (with Flash's GIF options), MP4/WebM video, PNG sequence, sprite sheet, PNG/JPEG still. Lottie can also be made from a saved `.flanvas.json` (`file`) without Studio open |
| `integration_guide` | How to put the export into the user's project: where the file goes, the package to add, the code that plays it |

## How it works

The server talks to Claude over stdio. It also listens on `127.0.0.1` (port 7428, or the next free one), and the Studio page connects to it with a WebSocket. Studio carries out each request on the open document as your own edit, which is why you see it live and can undo it. Nothing goes through any other server.

Only pages from Studio's address (or `localhost`) may connect. Browsers always say which page is connecting, so other web sites can't use it.

## Options

```
flanvas-mcp [--dir PATH] [--port N] [--studio URL] [--no-open] [--browser NAME]
```

- `--dir`: where saved and exported files go. The default is the current folder, or `Documents/Flanvas` when the current folder is a system folder (Claude Desktop starts servers in one).
- `--port`: the first port to try (default 7428).
- `--studio`: Studio's address, for example `http://localhost:8765/flanvas-studio/` when you run Studio yourself. The environment variable `FLANVAS_STUDIO_URL` works too.
- `--no-open`: never open the browser.
- `--browser`: which browser opens Studio: `default`, or a name or path. Normally Chrome, Edge or Brave when one is installed, because Firefox and Safari don't let the Studio page connect to the server on your computer.

## Developing

Run it from this folder with `node server.mjs`, and `npm test`. Studio's side is `src/claude-link.js` and the `claudeCommands` in `src/app.js`.

MIT license.
