# Lumatic

**A standalone Beat Saber map, lighting, and Chroma environment editor — for Windows desktop and desktop Chromium browsers (with offline support).**

Lumatic brings a timeline-first lighting workflow, Beat Saber beatmap editing and validation, a 3D Chroma/Noodle scene editor, and optional MCP automation into one application. Create and arrange lighting effects against the music, organize environment lights by Light ID, edit notes and obstacles with MapCheck-aligned rules, and preview your work in a live 3D scene.

[![The Lumatic lighting workspace with a timeline and live 3D preview](docs/images/lumatic-showreel-poster.jpg)](docs/images/lumatic-showreel-poster.jpg)

*The lighting workspace with the timeline, Light ID groups, and live 3D preview. Click any screenshot to view it at full size.*

## Why Lumatic?

Lumatic is built around a simple idea: complex Beat Saber lighting should be easier to create, understand, and edit.

Instead of relying on a 3D timeline where the mapper constantly moves around the environment, Lumatic uses a flat, layered timeline inspired by video and motion-graphics editors. The 3D viewport remains available for visual feedback and scene editing, while the timeline is the main workspace for arranging and shaping a lightshow.

Lumatic is built on the [ChroViewer](https://github.com/Umbranoxio/chroviewer) rendering and beatmap foundation by **Umbranox**, with editor workflows developed specifically for Beat Saber mapping and lighting.

## Features

### Lighting timeline

- **Timeline-first workflow.** Place, move, trim, copy, and arrange lighting clips directly against the song.
- **Vanilla & Chroma support.** Vanilla-compatible effects (`Strobe`, `Two-color strobe`, `Pulse`, `Light by loudness`) work out of the box without mods; Chroma-only effects are visually marked in the library and prompt for confirmation before adding Chroma features to a map.
- **Procedural, editable effects.** Create waves, fills, strobes, gradients, flicker, pulses, twinkles, fire/vibrato, and audio-reactive effects (`Equaliser`, `Level meter`, `Light by loudness`, `Wave to the sound`) that remain adjustable after placement.
- **Layered lighting.** Put effects on separate layers so overlapping patterns combine cleanly.
- **Light ID organization.** Select individual environment lights and organize them into groups, nested subgroups, and predefined rig templates.
- **Visual group identification.** Selecting a group or individual Light ID highlights its lights in the 3D preview.
- **Reusable structures and presets.** Save group layouts, effect presets, and selected map regions as templates.
- **Live 3D preview.** Scrub or play the song and see lighting, rings, and environment changes in real time (with a detachable 3D preview window on desktop).

[![Lighting clips on the timeline with effect parameters and a live 3D preview](docs/images/02-lighting-timeline.png)](docs/images/02-lighting-timeline.png)

### GLS, rings, and lasers

- Create and edit Group Lighting System (GLS) groups and events.
- Configure supported filters, distribution, timing, brightness, transitions, and easing.
- Edit ring poses, continuous spin/zoom, steps, and audio/grid glitches.
- Build rotating laser speed, step, and sway patterns with dedicated controls.
- Preview supported lighting and environment animation in 3D.

### Audio and timing tools

- Import common audio formats, including MP3, WAV, FLAC, OGG, and M4A.
- Read song and map metadata.
- Estimate BPM and the first beat, refine the beat grid, and guard against accidental mid-song BPM desyncs.
- Listen with metronome clicks, event clicks, and note hit sounds (configurable for the Notes tab only or across all modes).
- Inspect audio using a spectrogram and frequency-band analysis.
- Prepare map audio as Ogg Vorbis (via WebAssembly `libogg`/`libvorbis`) and add leading silence when needed.

[![Map properties, BPM settings, beat grid, and audio controls](docs/images/04-audio-tools.png)](docs/images/04-audio-tools.png)

### Beatmap editing and MapCheck validation

- Edit notes, bombs, walls, arcs, and chains synchronized to the song timeline; arcs automatically follow attached notes when moved or rotated.
- Create and manage difficulties across **Standard**, **One Saber**, **No Arrows**, **Lightshow**, **Lawless**, and **Legacy** modes (90°/360° creation is not yet supported).
- Use note-generation helpers and split long walls into strobe segments with configurable spacing or density.
- **MapCheck-aligned validation:** includes a **MapCheck Default** profile (adapting [BeatSaber-MapCheck](https://github.com/KivalEvan/BeatSaber-MapCheck) parity, hitbox, vision block, and arc rules) alongside **Lumatic + extras** (including audio-measured beat-grid drift detection `beatSync`), with a grouped collapsible issue list and click-to-jump navigation.

Mapping checks draw on guidance from the Beat Saber Mapping Wiki (BSMG), BeatLeader, ScoreSaber, and BeatSaber-MapCheck. They help catch common issues; they do not guarantee ranking approval.

[![Notes, obstacles, and mapping checks on the timeline and in the 3D preview](docs/images/05-mapping-workspace.png)](docs/images/05-mapping-workspace.png)

### 3D environment editor (Alpha)

Lumatic includes a dedicated Scene workspace for Chroma and Noodle Extensions environment modifications (with explicit mod confirmation gates before applying mod-dependent changes):

- Browse, search, and select objects in the scene hierarchy or 3D viewport, with Blender-style Workbench or rendered lighting preview.
- Move, rotate, and scale objects with transform gizmos, grid snapping, and separate Scene timeline layers.
- Hide, duplicate, and restore stock scene objects; configure `BloomFog`.
- Create custom primitive geometry (`Cube`, `Sphere`, `Cylinder`, `Capsule`, `Plane`, `Quad`, `Triangle`), materials, and custom Chroma lights.
- Arrange objects in editable arrays (`row`, `circle`, `grid`, `line`, `scatter`) and group/pivot rigs (`AssignTrackParent`).
- Animate object transforms, material properties, and procedural motions (including a 96-mel audio Equalizer motion) with keyframes, curves, and easing.
- Validate scenes for missing objects, obstructed play space, Light ID conflicts, unused materials, and Quest performance load.
- Import and export supported Chroma environment files.

### Game environment support (Alpha)

- Browse built-in environments and ready-made custom Chroma environments bundled with Lumatic (subject to their individual terms and attribution requirements; Lumatic automatically adds the environment author to `Info.dat` `_contributors` and reminds you to credit them on BeatSaver export).
- Point the Windows desktop app to a local Beat Saber installation to inspect and convert additional game environments into your local Lumatic data folder.

Lumatic does not distribute a copy of Beat Saber or bundle game files. The optional game-environment converter requires Python, UnityPy, and Pillow; see [scripts/game-environments.py](scripts/game-environments.py).

### Web editor, offline support, and Meta Quest

- **Desktop Chromium web version:** open and save Beat Saber map folders directly on disk using the File System Access API (Chrome, Edge, Opera, Vivaldi over HTTPS/localhost), with **offline caching** via Service Worker for the editor shell and bundled environments.
- **Windows desktop app:** adds a built-in map browser, detachable 3D preview window for a second monitor, local game-environment conversion, automatic updates, crash recovery autosaves, and **Meta Quest** deployment over USB or Wi-Fi (ADB).
- **BeatSaver packaging:** packs clean BeatSaver-ready `.zip` archives with upfront checks for missing files, required/suggested mods, custom-environment author credits, and AI/MCP provenance disclosure.

### MCP automation and AI provenance

- The desktop app includes an opt-in local automation server (`Lumatic.exe --automation`, bound to `127.0.0.1`) and a zero-dependency stdio MCP bridge ([scripts/lumatic-mcp.mjs](scripts/lumatic-mcp.mjs), bundled as `mcp/lumatic-mcp.mjs` alongside `AGENTS.md` in desktop builds).
- Compatible AI agents can inspect maps, analyze audio, author lighting/scenes/notes, run dry-run `lumatic_check` validations, copy lightshows across difficulties, and inspect contact sheets — see [docs/automation-mcp.md](docs/automation-mcp.md) and [docs/AGENTS.md](docs/AGENTS.md).
- Whenever a map is created or edited through MCP tools, Lumatic automatically records AI assistance per domain (`notes`, `lights`, `scene`) in `Info.dat` (including an `AI-assist` entry in `_contributors`) and warns before BeatSaver export so BeatSaver's AI-mapping disclosure rules are respected.

## Beat Saber formats and mod ecosystem

| Format or mod | Current role |
|---|---|
| Beat Saber v2 | Supported map format. |
| Beat Saber v3 | Supported map format and primary target for modern lighting workflows. |
| Beat Saber v4 | Can be opened/viewed; complete editing and writing support is not implemented yet. |
| Chroma | Custom lighting, Light IDs, environment modifications, materials, and related map data. |
| Noodle Extensions | Supported track relationships (`AssignTrackParent`), pivot rigs, player motion, and free-grid placements. |
| Heck / GLS | Group Lighting System and related lighting workflows. |

Maps that use mod-dependent features still require the corresponding mods in Beat Saber. Lumatic writes required/suggested mods to `Info.dat`, but does not install mods into the game.

## Technology

| Area | Technology |
|---|---|
| Desktop runtime | [Electron](https://www.electronjs.org/) |
| Application language | [TypeScript](https://www.typescriptlang.org/) |
| Renderer & site build | [Vite](https://vite.dev/) |
| 3D rendering | [Three.js](https://threejs.org/) |
| Rendering and beatmap foundation | [ChroViewer](https://github.com/Umbranoxio/chroviewer) (Umbranox) |
| Map-checking reference algorithms | [BeatSaber-MapCheck](https://github.com/KivalEvan/BeatSaber-MapCheck) (KivalEvan) |
| Electron bundling | esbuild |
| Windows packaging | electron-builder, Inno Setup |
| Audio encoding | Web Audio API and WebAssembly Ogg Vorbis (`wasm-media-encoders`) |
| Game environment conversion | Python, UnityPy, Pillow |
| Quest communication | Android Debug Bridge (ADB) |

Other direct dependencies include `troika-three-text`, `zod`, `fflate`, `lzma-web`, `better-result`, and `use-intl`. Full dependency and asset notices (including `Sofia Sans` under SIL OFL 1.1) are maintained in `package.json` and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Getting started

### Download or use in the browser

- **Windows desktop app:** download the latest installer or zip build from [GitHub Releases](https://github.com/Yougurton/Lumatic/releases). The online installer downloads the official Electron runtime during installation rather than bundling it into the application payload (see [docs/online-installer.md](docs/online-installer.md)).
- **Web editor:** available on the Lumatic website in desktop Chromium browsers (Chrome, Edge, Opera, Vivaldi).

### Run from source

**Requirements**

- Node.js 22+ and npm.
- Git.
- Windows is the currently configured desktop packaging target.
- Python, UnityPy, and Pillow are needed only for the optional game-environment conversion workflow.

Clone the repository and install dependencies:

```powershell
git clone https://github.com/Yougurton/Lumatic.git
cd Lumatic
npm ci
```

Start the Vite development server (serves pages from `pages/`):

```powershell
npm run dev
```

Build and launch the Electron desktop application:

```powershell
npm run build
npm start
```

### Useful commands

| Command | Description |
|---|---|
| `npm run dev` | Start the Vite development server. |
| `npm run typecheck` | Run the TypeScript type checker (`tsc --noEmit`). |
| `npm run build` | Build the renderer/website (`dist/`) and Electron bundles (`dist-electron/`). |
| `npm start` | Build and launch the desktop application with Electron. |
| `npm run notices` | Regenerate `THIRD_PARTY_NOTICES.md` from installed packages and bundled assets. |
| `npm run dist:app` | Build the app-only Windows distribution payload. |
| `npm run dist:win` | Build the standalone Windows zip and run distribution verification. |
| `npm run dist:win:online` | Build the app payload and Windows online installer (Inno Setup). |
| `npm run verify:dist` | Verify packaging, license files, and forbidden-package exclusions. |
| `npm run release:check` | Check release readiness (clean tree and exact version tag). |
| `npm run dist:source` | Create a release source archive. |

For the complete Windows installer and release process, see [docs/online-installer.md](docs/online-installer.md).

## Project structure

```text
electron/       Electron main process, preload bridge, local automation HTTP server,
                file access, updates, map library, ADB / Quest integration
pages/          HTML entry points for the editor, detached 3D preview, and website
                (built to dist/*.html by Vite)
src/editor/     Editor core (editor.ts, model.ts, platform.ts, automation-api.ts, updates.ts)
  i18n/         Editor localization (index.ts, en.ts, ru.ts — drop new locales here)
  lighting/     Lighting timeline, effects, bake, rings, lasers, GLS, box-groups, presets
  notes/        Note/wall/arc/chain placement, note timeline, MapCheck validation
  scene/        3D Scene editor, Chroma environment mods, animations, custom environments
  audio/        Audio tools, OGG worker, BPM/onset detection, spectrogram, sound effects
  map/          Map I/O, difficulties, properties/colors, BeatSaver/Quest export, AI provenance
  preview/      3D preview viewport, fly camera, detached Electron preview bridge
  ui/           Shared dialogs, menus, color/easing pickers, settings, hotkeys
src/engine/     3D renderer and Beat Saber environment / lighting / Noodle engine
src/web/        Public website, i18n, mobile gate, and offline Service Worker
src/shared/     Shared data (e.g. Boosty supporters list)
public/         Static assets, website font (Sofia Sans), built-in & Chroma environments
docs/           User/agent docs (AGENTS.md, automation-mcp.md, online-installer.md)
licenses/       Third-party license texts (libogg, libvorbis, BeatSaber-MapCheck)
scripts/        MCP stdio bridge, notices generator, game-env converter, release scripts
tests/          Automated unit and integration tests
```

The Electron main process mediates filesystem access through a preload API; the renderer does not receive unrestricted Node.js access.

## Current limitations

- Beat Saber v4 maps can be opened, but complete v4 editing and writing support is not yet available.
- Creating 90° and 360° beatmap characteristics is not supported yet.
- Some Chroma environment materials, fog, and shaders are approximations in the 3D preview; verify important scenes in Beat Saber itself.
- The web editor requires a desktop Chromium browser over HTTPS/localhost (File System Access API) and is not supported on phones.
- Lumatic is in beta (`0.2.0-beta`). Keep backups of your maps while testing.

## Credits and third-party content

- **Umbranox** — [ChroViewer](https://github.com/Umbranoxio/chroviewer) (GPL-2.0-only), which provides the 3D rendering and beatmap/environment foundation, including community-recreated environment presets originating from [ChroMapper](https://github.com/Caeden117/ChroMapper) (GPL-2.0).
- **KivalEvan** — [BeatSaber-MapCheck](https://github.com/KivalEvan/BeatSaber-MapCheck) (MIT), whose Beat Saber map-checking rules and pattern-analysis algorithms Lumatic's map checker adapts.
- **Bundled Chroma environments:** MadChase ([ChaseEnvs](https://github.com/MadChase/ChaseEnvs), MIT), Phøenix ([BSCEL](https://github.com/Phoenix-BS/BSCEL), MIT), Lonely ([Lonely's Chroma Environments](https://github.com/LonelyCen/Chroma-Environments); BTS Witch Edit — Fatalution).
- **Website typeface:** [Sofia Sans](https://github.com/lettersoup/Sofia-Sans) (SIL Open Font License 1.1).

Complete attribution and license texts are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), `public/custom-envs/licenses/`, and `licenses/`. Beat Saber and its game assets belong to their respective rights holders; Lumatic is an independent community project not affiliated with or endorsed by Beat Games.

## Community, feedback, and support

- **Discord:** [discord.gg/72eXkyKQB7](https://discord.gg/72eXkyKQB7) — questions, updates, and mapping/lighting discussion.
- **Bug reports & feature requests:** [GitHub Issues](https://github.com/Yougurton/Lumatic/issues) (please include Lumatic version, OS/browser, Beat Saber environment, steps to reproduce, and logs or a minimal example — do not upload copyrighted Beat Saber game files).
- **Support development:** [Boosty (boosty.to/yougurton)](https://boosty.to/yougurton).

## AI-Assisted Development Disclosure

Lumatic is developed with substantial assistance from AI coding tools, including **Gemini**, **Claude**, and **KimiCode**. AI assistance is a significant part of the development workflow for implementation, refactoring, testing, localization, and documentation.

- **Human direction and validation:** the project maintainer defines Lumatic's goals, design direction, feature priorities, and tests workflows directly in the editor and Beat Saber.
- **Review limitations:** AI-generated code can contain bugs or incomplete edge cases. Automated tests and manual checks are used, but cannot guarantee every issue has been found.
- **AI map-authoring transparency:** Lumatic supports optional MCP AI-agent workflows and automatically records AI/MCP involvement in `Info.dat` metadata, reminding mappers of BeatSaver's AI-notes disclosure requirements before export.

## License

Copyright © Yougurton

Lumatic is licensed under **GNU General Public License v2.0 only (GPL-2.0-only)**. See [LICENSE](LICENSE) for the full license text.

Third-party libraries, fonts, and bundled assets keep their own licenses and terms; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
