# Afterimage

Plays your music, shows your pictures, and turns both into visuals. The picture you pick (or the song's cover) drives every scene and the colours of the whole app.

Everything is written from scratch in plain HTML, CSS and JavaScript: no libraries, no build step, no server, and nothing leaves your computer.

## Start

Double-click `Afterimage.cmd`. It opens the app in its own window using Chrome or Edge. Opening `index.html` in either browser works too.

Then add a music folder with **+**, drop files or folders into the window, or press **Try the demo**.

## Good to know

- **After each start** the browser asks once per folder whether the app may read it again. Press **Reconnect** or just press play, then **Allow**. The list, song details, last song and settings are remembered.
- **Single files** you drop in play right away and stay until you close the app. Folders are remembered.
- **Big folders on a hard disk** can take several minutes the first time. The browser checks every file and can't open a song until it is done. After that the folder is remembered. If it took more than a few seconds, new songs only appear when you press **Look for changes** (the round arrow) in the folder menu.
- **Downloads, Documents and Desktop** can't be added as a whole, because browsers protect them. Add a folder inside them, or drop the files themselves.
- **Songs that don't show up:** Chrome and Edge skip files whose names contain invisible characters, such as zero-width spaces, which downloaded files sometimes have. Rename the file, or drop it into the window by itself.
- **Brave** can't remember folders, and folders can't be dropped into it. Use **+** each time, or use Chrome or Edge.
- **Formats:** MP3, M4A, AAC, FLAC, OGG, Opus, WAV, and the sound of MP4, MOV, MKV and WebM videos. JPG, PNG, GIF, WebP, AVIF, BMP and SVG.

## Scenes

Bars, Ring, Scope, Orbit, Ridges, Kaleido, Melt, Dust and Spectrogram, on keys 1 to 9. Bars and Spectrogram have a real frequency scale; Scope and Orbit draw the actual sound wave.

## Keys

| Key | Does |
| --- | --- |
| Space | Play or pause |
| N / P | Next or previous song |
| ← / → | Back or forward 5 seconds (previous or next picture in picture view) |
| ↑ / ↓, M | Volume, mute |
| S, R | Shuffle, repeat |
| 1 to 9 | Choose a scene |
| V | Switch between visuals and picture |
| [ / ] | Previous or next picture |
| F, H | Full screen, hide the side panels |
| / | Search |
| ? | All shortcuts |

## Code

| File | Job |
| --- | --- |
| `js/main.js` | Connects everything to the page |
| `js/library.js`, `js/store.js` | Folders, scanning, search and sorting; what is remembered |
| `js/player.js` | Play order, transport, and the tap the visuals listen to |
| `js/tags.js` | Reads titles, covers and lengths from music files |
| `js/dsp.js` | Fourier transform, loudness per pitch, beat detection |
| `js/color.js`, `js/pictures.js` | Palettes from pictures, thumbnails, drawn covers |
| `js/stage.js`, `js/scenes.js`, `js/gl.js` | The WebGL visuals |
| `js/waveform.js`, `js/viewer.js`, `js/list.js` | Seek bar, picture viewer, fast long lists |
| `js/demo.js` | Composes the demo song and draws its pictures |

To add a scene, add an entry to `SCENES` in `js/scenes.js`. Run the tests with `node --test tests/`.

## Licence

MIT, see [LICENSE](LICENSE).
