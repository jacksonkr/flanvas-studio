# vendor/

`collab-libs.js` and `media-libs.js` are prebuilt ES module bundles, so the editor needs no build step. `collab-libs.js` bundles:

| Package | Version | License |
| --- | --- | --- |
| [yjs](https://github.com/yjs/yjs) | 13.6.33 | MIT, Copyright (c) 2023 Kevin Jahns |
| [lib0](https://github.com/dmonad/lib0) (yjs dependency) | 0.2.121 | MIT, Copyright (c) 2019 Kevin Jahns |
| [y-indexeddb](https://github.com/yjs/y-indexeddb) | 9.0.12 | MIT, Copyright (c) 2014 Kevin Jahns |
| [trystero](https://github.com/dmotz/trystero) (Nostr strategy) | 0.27.0 | MIT, Copyright (c) 2021 Dan Motzenbecker |
| @trystero-p2p/torrent, @trystero-p2p/core | 0.27.0 | MIT, Copyright (c) 2021 Dan Motzenbecker |
| [@noble/secp256k1](https://github.com/paulmillr/noble-secp256k1) (Nostr signing) | 3.3.0 | MIT, Copyright (c) 2019 Paul Miller |

`lottie_light.min.js` is [lottie-web](https://github.com/airbnb/lottie-web) 5.13.0 (MIT, Copyright (c) 2015 Bodymovin), unchanged; it plays Lottie exports in the export dialog.

`media-libs.js` (loaded only when exporting video) bundles:

| Package | Version | License |
| --- | --- | --- |
| [mp4-muxer](https://github.com/Vanilagy/mp4-muxer) | 5.2.2 | MIT, Copyright (c) 2023 Vanilagy |
| [webm-muxer](https://github.com/Vanilagy/webm-muxer) | 5.1.4 | MIT, Copyright (c) 2023 Vanilagy |

Each is distributed under the MIT License; see the projects' repositories for the full text.

To rebuild (for example after updating a version), run `tools/build-vendor.sh`.
