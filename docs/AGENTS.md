# Lumatic — Agent Instructions (MCP Map & Lightshow Authoring)

This file is shipped with **Lumatic** so AI agents (Claude, Gemini, Codex, Cursor, Antigravity, etc.) know how to author Beat Saber maps, lighting shows, custom Chroma/Noodle scenes, and notes through Lumatic's MCP bridge — accurately, safely, and without inventing nonexistent tools or corrupting map files.

---

## 1. Connecting to Lumatic via MCP

1. Start the Lumatic desktop app with the local automation server enabled (localhost `127.0.0.1` only, disabled by default):
   ```bash
   Lumatic.exe --automation
   # optional custom port (default: 9315)
   Lumatic.exe --automation --automation-port=9400
   ```
2. Register the bundled zero-dependency stdio MCP bridge (`mcp/lumatic-mcp.mjs` next to `Lumatic.exe`, or `scripts/lumatic-mcp.mjs` in a source checkout) in your MCP client (requires Node.js 18+):
   ```json
   {
     "mcpServers": {
       "lumatic": {
         "command": "node",
         "args": ["<path-to-Lumatic>/mcp/lumatic-mcp.mjs"]
       }
     }
   }
   ```
   If using a custom port, set `LUMATIC_AUTOMATION_PORT=9400` in the MCP server's environment.
3. **Register once as a persistent MCP server** (do not spawn a new `node lumatic-mcp.mjs` process per tool call). All MCP tools return pure JSON (errors use `{ "ok": false, "code": "...", "error": "..." }`).

---

## 2. Hard Rules — Do Not Invent or Corrupt

1. **Use ONLY the MCP tools listed in Section 3.** Never invent tool names, parameters, shaders, or Beat Saber event IDs. Always discover actual light types, Light IDs (with 3D `[x,y,z]` positions!), ring systems, and environment objects from `lumatic_lights_overview` and `lumatic_scene_overview` first.
2. **Always save before switching difficulties or opening another map!** Call `lumatic_save` before `lumatic_difficulty` / `lumatic_open`, or pass `onDirty: "save"`. If `dirty: true` and `onDirty` is omitted, Lumatic safely refuses with `DIRTY_UNSAVED` instead of silently discarding work or blocking on a UI confirm dialog. Use `lumatic_backups` (`list` / `restore`) if you ever need to recover an autosave.
3. **Never edit `.dat`, `Info.dat`, or `.lumatic.json` directly on disk while Lumatic is open.** Always mutate the map through MCP tools and finish with `lumatic_save`. Direct file edits bypass Lumatic's project model, undo stack, mod-requirement writer, and can cause events to disassemble or fail to load in Beat Saber.
4. **Never fabricate audio, BPM changes, or unrequested content.**
   - Do **not** place notes, bombs, or walls unless the user explicitly asks for note mapping.
   - Do **not** add mid-song BPM changes just to place denser notes or faster effects — use fractional beat grid steps (`1/4`, `1/8`, `1/16`, triplets) instead. Mid-song BPM changes desync the beat grid if the song itself does not change tempo.
5. **Respect Beat Saber mod boundaries:**
   - **Vanilla (no mods):** whole-group scheme-color light clips (`ids: null`, `left`/`right`/`white`) and vanilla-compatible effects (`strobe` with `pattern: "all"`, `sound` with `soundMode: "level", soundDelay: 0`).
   - **Chroma:** per-Light-ID clips, custom light groups, custom RGB/HSV colors, multi-lamp effects (`wave`, `fill`, `gradient`, `twinkle`, `fire`, `sound` EQ/meter, `gls`), ring/laser controls, and Scene shapes/materials/environment edits/fog.
   - **Noodle Extensions:** `SceneGroup` pivot rigs (`AssignTrackParent`), object parent links, player movement, and free-grid note placement.
   - Lumatic writes the required/suggested mods into `Info.dat` automatically on `lumatic_save`.
6. **AI Provenance & BeatSaver disclosure:** Lumatic automatically records MCP edits (`notes`, `lights`, `scene`) in `Info.dat` metadata. Never remove or falsify AI attribution markers. Remind the user that BeatSaver requires declaring AI-generated notes when uploading.
7. **Verify visually before claiming success.** Never assume lighting or 3D geometry looks right from JSON alone — inspect key beats with `lumatic_contact_sheet` (preferred: one call for multiple beats!) or `lumatic_seek(beat + 0.01)` + `lumatic_screenshot(target: "preview")`, and run `lumatic_check`.

---

## 2.5. Important Tool Semantics (Avoid Common Traps)

- **Keyframe `easing`:** applies to the segment **arriving into** that keyframe, NOT leaving it.
- **Keyframe holding:** a keyframe value holds until the next keyframe; for an instant snap-back, place a 2-key step.
- **Hiding `Glowing` objects:** `alpha: 0` does **not** hide `Glowing`-shader objects in the 3D preview — animate `scale: [0, 0, 0]` to hide them cleanly.
- **`set_fog`:** places a fog keyframe at the current playhead beat (not a static global override); fog in preview is approximate.
- **`fadeOut` on clips:** fades out over the **last `fadeOut` beats** of the clip (when `endMode: "fade"`).
- **`lumatic_lights_effects` `update`:** **merges** provided `params` into existing params (replaces `gls` only if `gls` is passed). Be careful with long `fire` effects — per-lamp `fire` can emit thousands of clips.
- **Ring poses:** prefer `mode: "event"` over legacy `mode: "tracks"` (legacy `tracks` auto-splits into per-pose blocks on load).
- **`lumatic_query`:** reads the **saved** `.dat` file on disk — call `lumatic_save` first to query freshly edited events.
- **Boundary screenshots:** seeking to an exact beat boundary may show the previous state — seek to `beat + 0.01`, or use `lumatic_contact_sheet` (which offsets by `+0.01` automatically).
- **Sharing a lightshow across difficulties:** build the show once, then copy it cleanly to other difficulties with `lumatic_copy_show` instead of rebuilding it twice.

---

## 3. Available MCP Tools (Complete Reference)

### Session, Playback, Camera & Inspection
| Tool | Purpose |
|---|---|
| `lumatic_state` | Current map, difficulty, playhead beat, playing state, detached 3D window state |
| `lumatic_open` | Open a Beat Saber map folder |
| `lumatic_difficulties` / `lumatic_difficulty` | List difficulties and switch active difficulty |
| `lumatic_seek` | Move playhead to a specific beat |
| `lumatic_play` / `lumatic_pause` | Start or pause playback |
| `lumatic_preview` | Detach or re-attach the 3D preview window |
| `lumatic_mode` | Switch tabs (`lights` / `notes` / `scene`), toggle Workbench/Render preview, grid step, playback speed |
| `lumatic_camera` | `get` / `set` / `lookAt` / `focus` / `reset` / `fov` for the 3D preview camera |
| `lumatic_screenshot` | Capture PNG screenshot of `editor` or `preview` window (use `beat + 0.01` on boundaries) |
| `lumatic_contact_sheet` | Capture a single beat-labeled PNG contact sheet across up to 24 beats in one call |
| `lumatic_capture` / `lumatic_diff` | Capture beat-tagged frame sequences (`fromBeat`, `play`, `autoPause`, `async: true` + `action: "status"`) and compute pixel diffs |
| `lumatic_logs` | Read renderer console logs / runtime errors |
| `lumatic_query` | Inspect **saved** `.dat` events, Chroma `AnimateTrack`, and `AssignTrackParent` in a beat window |
| `lumatic_scene` | Inspect live Chroma geometry visibility and world positions at the current beat |

### Audio Analysis, Project Management, Backups & Validation
| Tool | Purpose |
|---|---|
| `lumatic_audio_analyze` | Analyze song BPM, duration, 3-band energy (bass/mid/high), and beat onsets |
| `lumatic_bookmarks` | Add, edit, or list song section bookmarks (Intro, Verse, Drop, etc.) |
| `lumatic_check` | Run Beat Saber map checks, scene/Quest load checks, baked `eventCounts`, plus dry-run `candidate` note validation and `ignoreRules` |
| `lumatic_backups` | List (`list`, cheap index read) or restore (`restore`, with `dryRun` and `onDirty`/`force`) autosaves without UI dialogs |
| `lumatic_copy_show` | Copy lighting (and optionally Scene/bookmarks) from one difficulty to another in the same map (checks environment match) |
| `lumatic_history` | Undo / redo |
| `lumatic_save` | Save `.dat`, `Info.dat` (mods & provenance), and `.lumatic.json` project file |
| `lumatic_batch` | Execute a sequence of RPC tool calls in one atomic batch |

### Lighting (Timeline-First)
| Tool | Purpose |
|---|---|
| `lumatic_lights_overview` | Inspect available light types, Light IDs, groups, ring systems, and existing clips/effects |
| `lumatic_lights_layers` | Manage lighting layers |
| `lumatic_lights_palette` | Inspect and edit map color scheme and Color Boost palette |
| `lumatic_lights_groups` | Create/edit Light ID groups, nested subgroups, and templates (`ring`, `laser`, `movingLasers`, `ordered`) |
| `lumatic_lights_clips` | Batch add, edit, or remove light clips |
| `lumatic_lights_effects` | Add/edit procedural effects (`wave`, `fill`, `strobe`, `gradient`, `twinkle`, `fire`, `sound`, `gls`) and presets |
| `lumatic_lights_rings_lasers` | Author ring rotation/zoom poses, continuous spin/zoom, steps, glitch, and Chroma laser controls |
| `lumatic_lights_transform` | Mirror, duplicate, shift, or retime lighting selections |

### Scene, Primitives, Materials & Animation
| Tool | Purpose |
|---|---|
| `lumatic_scene_overview` | Inspect custom objects, materials, groups, environment overrides, fog, and animations |
| `lumatic_scene_materials` | Create/edit Chroma materials (shaders, colors, track animation) |
| `lumatic_scene_objects` | Batch create/edit primitives (`Cube`, `Sphere`, `Cylinder`, `Capsule`, `Plane`, `Quad`, `Triangle`), arrays (`row`, `circle`, `grid`, `line`, `scatter`), and custom light objects with automatic Light IDs |
| `lumatic_scene_groups` | Organize scene groups, subgroups, pivot rigs (`AssignTrackParent`), mirror copies, and parent links |
| `lumatic_scene_environment` | Hide/transform stock environment objects, configure `BloomFog`, player track, and environment presets |
| `lumatic_scene_layers` | Manage Scene timeline layers |
| `lumatic_scene_keyframes` | Batch author `position` / `rotation` / `scale` / `color` / fog keyframes with easings, splines, and repeats |
| `lumatic_scene_motions` | Author procedural motions (`audio` 96-mel equalizer, `transform`, `visibility`, `bob`, `orbit`, `swing`, `spin`, `pulse`, `shake`, `parent`, `follow`, `depends`) with cascade `order`/`spread`/`falloff` |
| `lumatic_scene_presets` | Apply built-in scene effect presets or capture custom reusable presets |

### Notes & Gameplay Objects
| Tool | Purpose |
|---|---|
| `lumatic_notes` | Add, edit, or delete notes, bombs, walls, arcs, chains, and split long walls (`strobe_walls`) |

---

## 4. Recommended Workflows

### A. Lighting Show Workflow
1. Call `lumatic_state` and `lumatic_audio_analyze` to understand BPM, song length, and energy peaks.
2. Mark musical structure with `lumatic_bookmarks` (Intro, Verse, Pre-Chorus, Drop, Breakdown, Outro).
3. Call `lumatic_lights_overview` to inspect the active environment's exact light types and Light IDs.
4. Set a cohesive color scheme with `lumatic_lights_palette` and organize Light IDs with `lumatic_lights_groups`.
5. Build contrast across sections using `lumatic_lights_effects`, `lumatic_lights_clips`, and `lumatic_lights_rings_lasers` — avoid blasting every light at 100% brightness continuously.
6. Verify key beats with `lumatic_seek` + `lumatic_screenshot(target: "preview")`, run `lumatic_check`, then call `lumatic_save`.

### B. Scene / Custom Environment Workflow
1. Call `lumatic_scene_overview` to inspect stock environment parts and existing objects.
2. Use `lumatic_scene_environment` to clean up stock clutter and set atmospheric `BloomFog`.
3. Create materials (`lumatic_scene_materials`) and build clean geometric structures/arrays/lights (`lumatic_scene_objects`, `lumatic_scene_groups`).
4. Keep the player note corridor unobstructed (`x` in `[-2.5, 2.5]`, `y` in `[0, 3.5]` near `z` in `[0, 15]`) unless intentionally framing around it.
5. Animate with `lumatic_scene_keyframes` or `lumatic_scene_motions` (for audio-reactive bars/structures, use `audio` motion).
6. Check `lumatic_screenshot(target: "preview")` across multiple sections, run `lumatic_check` (watch Quest object/light counts), and finish with `lumatic_save`.

### C. Note Mapping Workflow (Only When Requested)
1. Analyze rhythm and energy with `lumatic_audio_analyze`; keep notes snapped to clean musical divisions (`1/1`–`1/16`, triplets).
2. Maintain valid forehand/backhand parity; avoid handclaps, pre-swing hitbox paths, vision blocks, un-reset double directionals, and notes inside walls.
3. **Expert and Expert+ allowance:** on **Expert** and **Expert+** difficulties, you are allowed to ignore `rapidCrossover`, `shradoAngle`, `visualClutter` (as long as you follow a consistent note-ordering standard — **prefer placing the directional arrow note first, then the dot note**), and `armTangle`, so high-difficulty charts stay expressive and fun rather than overly plain. You can pass `ignoreRules: ["rapidCrossover", "shradoAngle", "visualClutter", "armTangle"]` to `lumatic_check`.
4. You can validate generated candidate patterns before writing them via `lumatic_check({ candidate: { notes, bombs, walls }, difficultyKey })` (dry-run), then write via `lumatic_notes`, run full `lumatic_check` and fix all `error`-level issues before calling `lumatic_save`.

---

## 5. Final Checklist Before Reporting Done

- [ ] `lumatic_check` run and reviewed (0 unaddressed errors).
- [ ] `lumatic_logs` checked for unexpected runtime errors.
- [ ] At least 3 representative beats visually checked via `lumatic_seek` + `lumatic_screenshot(target: "preview")`.
- [ ] `lumatic_save` called so `.dat`, `Info.dat`, and `.lumatic.json` are all up to date on disk.
