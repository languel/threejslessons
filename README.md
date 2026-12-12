# Three.js for body and sound

Ten small, readable three.js programs, from a spinning cube to a body you can play and paint with. Each page has the live scene, controls, the key code highlighted, and a code view of the whole commented source. It exports three ways (see `tutorial-export.html`): one HTML file with everything inside, a `.zip` of plain ES modules with an import map to a CDN, or, for a real project, npm and a bundler.

| | |
|---|---|
| 00 | A spinning cube: the whole program |
| 01 | Anatomy of a scene: scene, camera, objects, materials, light |
| 02 | A body in the scene: MediaPipe landmarks live, from clips, or recorded |
| 03 | Pinboard: person mask and monocular depth drive a pin screen |
| 04 | The body in metres: depth and pose fused into one metric space |
| 05 | Laser harp: beams at measured distances, fingertips pluck notes (after Jean-Michel Jarre) |
| 06 | Body drum: pads on your own body (after Laurie Anderson) |
| 07 | Triadic costumes, with motion cleaning for performance (after Oskar Schlemmer) |
| 08 | One line: a face or figure drawn without lifting the pen (after Picasso) |
| 09 | Paint marks: points on the body leave strokes in space (after Ghostcatching) |
| ⇩ | Tutorial: one file you can double-click |
| ♪ | [Strings in the Air](airstrings.html): standalone hand-tracked Karplus–Strong strings and struck pads in Web Audio ([× Magenta 3 RT version](airstrings-mrt3.html)) |

## Online

**https://languel.github.io/threejslessons/** is every lesson, running in your browser. The deploy workflow fetches the models while building (they are still not stored in the repository) and publishes them with the pages, so lessons 02 to 09 work there too, with the webcam, a Mediathèque film, or a recording.

What GitHub Pages cannot do, and what to do instead:

| | On Pages | To get it |
|---|---|---|
| Recording a take to `data/` | not possible (a static host cannot write files); the recorder downloads a file instead | clone and run `npm start`, where `serve.py` saves recordings |
| Faster depth (lessons 03 to 05) | works, but single-threaded: Pages cannot send the `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` headers the multi-threaded wasm needs | clone and run `npm start`, or any server that sends them |
| Webcam | works (Pages is HTTPS, which browsers require) | |
| Opening a lesson by double-click (`file://`) | not applicable | use **⇩ html + models** in the code drawer to make a file that runs offline |
| The studio's three.js boards | separate: they live in Artist–Model Studio | |

## Run

```
npm run models     # once: MediaPipe + depth models (about 145 MB, git-ignored)
npm start          # http://localhost:5199/
npm test           # the pure-logic modules (harp, body drum, motion, one-line, painter)
```

No model files are stored in this repository. `npm run models` fetches them (`fetch-mediapipe.sh`); the index page lists each file, where it goes and where it comes from, with a dot for whether it is present. Lessons 00 and 01 need nothing. Everything runs on your machine; nothing leaves it. Any static server works if it sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` (the depth model is faster with them); `serve.py` does.

three.js (r186) is vendored in `vendor/` so the pages run without a bundler or a network. `PLAN.md` holds the lesson conventions and the per-lesson findings.

## Sources

Webcam, public-domain films from the [Mediathèque](https://languel.github.io/mediatheque/), or recorded landmarks (no camera needed). Includes Demenÿ's « Je vous aime » (1891, a close-up of a face, for lesson 08) and a photograph of Hugo Ball in his cardboard costume (1916, for the costumes in lesson 07: the pose model cannot see a body inside a cylinder, so the picture comes with a pose written by hand).

## With Artist–Model Studio

[Artist–Model Studio](https://github.com/languel/artistmodelstudio) has a three.js board kind: a board whose code is a three.js sketch (an ES module that imports `three` and common addons), running live beside p5.js and studio-script boards. The sketches in these lessons are written to move there: `lib/` holds the reusable parts.

## Strings in the Air (and Magenta 3 RT)

`airstrings.html` is a standalone Web Audio + MediaPipe physical-modeling instrument (camera, mouse, or silent films) with zero backend dependencies.

Key features in the right-hand **Studio** panel:
- **Physical modeling tabs**: separate tabs for **Strings** (Karplus–Strong waveguide with per-string presets, damping, comb, body resonance, and **Muted / helper lines**), **Pads** (modal synthesis with world percussion presets—**Tapan (Balkan)**, **Dumbek / Darbuka**, **Tabla**, **Djembe (African)**, **Talking Drum**, **Frame Drum / Bendir**, Taiko, Conga, Marimba, Vibes, Glass, Bell, Gong—inheriting the last-used preset, **Cmd + drag** pad resizing, and **Real-drum surface** for tap-anywhere hits, acoustic dotted-ring rim slap zone, and 2nd-hand resting palm mute / pitch bend), **Balls** (kinetic bouncing exciters & clap synth), and **Vocal** (glottal + 4-formant vocal tract synth with a 2D vowel pad and presets).
- **Per-element pitch & presets**: click any string or pad (or pick it in **Editing**) to set its own preset, **Pitch from** (`height`, `length`, `size`, or `constant`), **Base octave** (`-2`–`8`, standard MIDI `C-2`–`G8`), **Base pitch** (`0`–`11`), and **Pitch range** (centered at `1/3` screen length for string length, screen center for height, normal radius for pad size).
- **Body, skeleton & string attachments**: drag & hold (~`0.65s`) any string endpoint or pad near body landmarks (**Heart / chest**, **Nose**, **Left/Right ear**, **Left/Right shoulder**, **Left/Right wrist**), anywhere along skeleton lines (**Clavicles**, **Biceps**, **Forearms**, **Torso sides**, **Hips**), or onto another string / muted helper line to snap and follow your body live. Multiple strings can share the same anchor.
- **Plucking & interaction (`Play` tab)**: choose **Cross string (bend = depth)**, **90° Arch (open & fist silent)**, **Cross + state change**, **Finger curl in place**, or **Cross + curl**, with quick-feel presets (`Open`, `Light`, `90° Arch`, `Strict`), Left/Right **Active hands**, cooldown down to `2ms`, optional **Bend → strength**, **Tune preview** (`Edit mode only` / `Always` / `Off`), and adjustable **Hush fade**.
- **Two-hand gestures & editing**:
  - **Thumbs touching opposite pinky tips**: smoothly damps all active voices over **Hush fade** while letting reverb tails ring out naturally.
  - **Pinch + fist** (opposite ends of a string, or both over a pad): timed delete; unpinching both hands exits Edit Mode automatically.
  - **FREEZE (`F`)**: freezes the camera frame and tracked landmarks so you can strike a pose and build/snap strings around it with the mouse.
  - **Right-click** canvas for context menu (select, mute/helper, detach, delete, add, flush), **`Delete`/`Backspace`** to remove the selected item, **`Ctrl + double-click`** to delete.
- **Dynamic Maps (`Maps` tab)**: route live face and hand signals (mouth, brows, smile, eyes closed, head tilt, hand spread/height/speed, pinch closed fingers, clap) to filter, reverb, vibrato, sustain, string/pad/ball/vocal parameters, or **Throw ball**.
- **Themes, Waveform Vis, Video & Post Effects (`Style` tab)**: 9 ready-made themes (`Rainbow`, `Spectrum (red → UV)`, `Monochrome`, `Fire`, `Ice`, `Northern Lights`, `Geo / Earth`, `Cyberpunk`, `Pastel Ink`), **Pitch class (C–B)** vs **Octave spectrum** color mapping, 12 custom per-note color swatches, **Waveform Vis** (`String spatial freq`, `String wobble amp`, `String vib trails`, `String wave halo`, `Pad spatial freq`, `Pad wobble amp`, `Pad sound rings`), **Video style** (`Live mirror`, `Off`, `Threshold / dim`, `Outline / edges`, and customizable **Stippled blue-noise** with color, size, density, size ∝ density, transparent bg, and **Mask to silhouette**), **Show note labels**, and optional **Post Effects** (`Neon glow` on strings & pads, `Motion trails`, `Vignette`, `Scanlines`).
- **Sound Mixer (`Mixer` tab)**: 6 dedicated Web Audio buses (**Strings**, **Pads**, **Balls / Clap**, **Vocal**, **Reverb Return**, **Master Out**) with Mute (`M`), Solo (`S`), level faders, and live peak level meters.
- **Tracking & performance (`Setup` tab)**: independent **Hands**, **Face** (nose & ears), **Body** (clean body skeleton without duplicate face/hand lines), and **Silhouette** toggles (plus 1-click **Silhouette only**), and a live **FPS / frame / tracking ms** monitor.

`airstrings-mrt3.html` adds a live **Magenta 3 RT** accompaniment panel. To enable the AI bandmate locally (requires Apple Silicon + a `magenta-realtime` Python environment):

```
python3 mrt3_bridge.py --host 127.0.0.1 --port 8787
```

Then open `airstrings-mrt3.html` (via `npm start` or directly from `http://127.0.0.1:8787/airstrings-mrt3.html`) and click **Connect & Jam**. You can also attach the floating HUD to any Web Audio lesson or page with `import('http://127.0.0.1:8787/mrt3-overlay.js')`.
