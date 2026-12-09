#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-only
// Lumatic MCP bridge: exposes the running Lumatic editor (started with --automation) as MCP tools.
// Dependency-free: MCP speaks newline-delimited JSON-RPC 2.0 over stdio, which is implemented
// here by hand; the editor side is the local HTTP server from electron/automation.ts.

import http from 'node:http';

const port = Number(process.env.LUMATIC_AUTOMATION_PORT ?? 9315);
const base = `http://127.0.0.1:${port}`;

/** Map of MCP tool name -> renderer RPC method name (served via POST /rpc). */
const RPC_TOOLS = {
  lumatic_mode: 'mode',
  lumatic_camera: 'camera',
  lumatic_audio_analyze: 'audio.analyze',
  lumatic_bookmarks: 'bookmarks',
  lumatic_save: 'save',
  lumatic_history: 'history',
  lumatic_check: 'check',
  lumatic_backups: 'backups',
  lumatic_copy_show: 'copy_show',
  lumatic_lights_overview: 'lights.overview',
  lumatic_lights_layers: 'lights.layers',
  lumatic_lights_palette: 'lights.palette',
  lumatic_lights_groups: 'lights.groups',
  lumatic_lights_clips: 'lights.clips',
  lumatic_lights_effects: 'lights.effects',
  lumatic_lights_rings_lasers: 'lights.rings_lasers',
  lumatic_lights_transform: 'lights.transform',
  lumatic_scene_overview: 'scene.overview',
  lumatic_scene_materials: 'scene.materials',
  lumatic_scene_objects: 'scene.objects',
  lumatic_scene_groups: 'scene.groups',
  lumatic_scene_environment: 'scene.environment',
  lumatic_scene_layers: 'scene.layers',
  lumatic_scene_keyframes: 'scene.keyframes',
  lumatic_scene_motions: 'scene.motions',
  lumatic_scene_presets: 'scene.presets',
  lumatic_notes: 'notes',
  lumatic_batch: 'batch',
};

const TOOLS = [
  // --- Existing inspection, navigation & capture tools (14) ---
  {
    name: 'lumatic_state',
    description: 'Lumatic editor state: open map, difficulty, environment, current beat, BPM, durationBeats, playing, preview detached, active mode (lights/notes/scene), workbench shading, snap grid, active layers, camera pose, and object counts.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'lumatic_seek',
    description: 'Seek the editor to a beat and return the new state.',
    inputSchema: {
      type: 'object',
      properties: { beat: { type: 'number', description: 'Song position in beats (BPM-time).' } },
      required: ['beat'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_play',
    description: 'Start playback.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'lumatic_pause',
    description: 'Pause playback.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'lumatic_open',
    description: 'Open a map folder (awaits load completion). IMPORTANT: if the current difficulty has unsaved changes (dirty: true), returns error code DIRTY_UNSAVED unless onDirty: "save" or onDirty: "discard" / force: true is passed — never blocks on a confirm dialog.',
    inputSchema: {
      type: 'object',
      properties: {
        folder: { type: 'string', description: 'Absolute path to the map folder (with Info.dat).' },
        onDirty: { type: 'string', enum: ['error', 'save', 'discard'], description: 'Behavior when current difficulty has unsaved changes (default: error -> DIRTY_UNSAVED).' },
        force: { type: 'boolean', description: 'Alias for onDirty: "discard".' },
      },
      required: ['folder'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_difficulties',
    description: 'List the open map difficulties (key, label, environment).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'lumatic_difficulty',
    description: 'Switch the open map to a difficulty by key (see lumatic_difficulties) and return the new state. IMPORTANT: call lumatic_save first or pass onDirty: "save" — if dirty and onDirty is omitted, returns error code DIRTY_UNSAVED instead of discarding unsaved work.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Difficulty key, e.g. Standard/ExpertPlus/ExpertPlusStandard.dat.' },
        onDirty: { type: 'string', enum: ['error', 'save', 'discard'], description: 'Behavior when current difficulty has unsaved changes (default: error -> DIRTY_UNSAVED).' },
        force: { type: 'boolean', description: 'Alias for onDirty: "discard".' },
      },
      required: ['key'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_preview',
    description: 'Detach (true) or re-attach (false) the 3D preview window.',
    inputSchema: {
      type: 'object',
      properties: { detach: { type: 'boolean' } },
      required: ['detach'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_screenshot',
    description: 'PNG screenshot of the editor window or of the detached 3D preview window. Tip: seeking to an exact beat boundary may show the prior state; seek to beat + 0.01 (or use lumatic_contact_sheet) to see events starting on that beat.',
    inputSchema: {
      type: 'object',
      properties: { target: { type: 'string', enum: ['editor', 'preview'], description: 'Defaults to editor.' } },
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_logs',
    description: 'The editor page console log ring buffer (renderer logs never reach the process stdout). Returns entries newer than `after` (a seq from a previous call); clear: true resets the buffer. Each entry carries the beat it was logged at.',
    inputSchema: {
      type: 'object',
      properties: {
        after: { type: 'number', description: 'Only entries with seq > after. 0 = everything kept.' },
        clear: { type: 'boolean', description: 'Drop the buffered entries after reading.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_query',
    description: 'Query the SAVED difficulty .dat on disk over a beat window: Chroma animations (AnimateTrack), basic light events, and parent assignments. Note: reads the saved file on disk, not unsaved in-memory edits — call lumatic_save first.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'number', description: 'Beat window start (inclusive).' },
        to: { type: 'number', description: 'Beat window end (inclusive).' },
        track: { type: 'string', description: 'Track name substring filter (case-insensitive), e.g. "circle".' },
        kind: { type: 'string', enum: ['all', 'animation', 'event', 'parent'], description: 'Defaults to all.' },
      },
      required: ['from', 'to'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_scene',
    description: 'Per-track visibility snapshot of the map\'s Chroma geometry at the current state: visible/parked counts and a world position sample of the first visible target. Sorted by visible count (parked-only tracks are summarized, not listed).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'lumatic_capture',
    description: 'Capture a series of screenshots (PNG + raw frames) with exact beat timestamps per frame, latency-compensated intervals, optional one-shot seek+play+autoPause, and optional async mode (async: true -> poll with action: "status", jobId) to avoid 30s timeouts.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['capture', 'status'], description: 'Defaults to capture; use status with jobId to poll an async capture.' },
        jobId: { type: 'string', description: 'For action: "status": jobId returned by an async capture.' },
        count: { type: 'number', description: 'Frames to capture. 1–60, default 8.' },
        intervalMs: { type: 'number', description: 'Target spacing between frame starts in ms (latency-compensated). 30–5000, default 250.' },
        target: { type: 'string', enum: ['editor', 'preview'], description: 'Defaults to editor.' },
        fromBeat: { type: 'number', description: 'Optional beat to seek to before starting capture.' },
        play: { type: 'boolean', description: 'Start playback before capturing (default false).' },
        autoPause: { type: 'boolean', description: 'Automatically pause playback when capture finishes (default true).' },
        async: { type: 'boolean', description: 'Run capture in background and return jobId immediately (recommended for long series).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_contact_sheet',
    description: 'Capture a single labeled contact-sheet PNG across a list of beats in one call (seeks each beat + beatOffset, renders, composites into a grid with beat labels). Much faster than calling lumatic_seek + lumatic_screenshot repeatedly.',
    inputSchema: {
      type: 'object',
      properties: {
        beats: { type: 'array', items: { type: 'number' }, description: 'List of beats to capture (1–24 beats).' },
        target: { type: 'string', enum: ['preview', 'editor'], description: 'Defaults to preview.' },
        cols: { type: 'number', description: 'Grid columns (1–6, default 3).' },
        thumbWidth: { type: 'number', description: 'Width of each tile in px (200–960, default 480).' },
        beatOffset: { type: 'number', description: 'Small offset added to each beat so boundary events are active (default 0.01).' },
      },
      required: ['beats'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_diff',
    description: 'Compare two captures from lumatic_capture by file name: mean abs diff (0-255 scale per pixel), changed pixel count/ratio and the changed-region bounding box.',
    inputSchema: {
      type: 'object',
      properties: {
        a: { type: 'string', description: 'File name of the first capture (from lumatic_capture files).' },
        b: { type: 'string', description: 'File name of the second capture.' },
      },
      required: ['a', 'b'],
      additionalProperties: false,
    },
  },

  // --- Editor mode, camera, audio analysis, bookmarks, save, history, validation ---
  {
    name: 'lumatic_mode',
    description: 'Switch editor workspace mode (lights/notes/scene), toggle Blender-style Workbench shading or live map light events in Scene mode, set snap grid, playback speed, or scene timeline filter.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['lights', 'notes', 'scene'], description: 'Editor tab to switch to.' },
        workbench: { type: 'boolean', description: 'In Scene mode: true = uniform studio Workbench light, false = rendered preview.' },
        workbenchLightEvents: { type: 'boolean', description: 'In Workbench mode: true = show map lighting events, false = dim all lamps to 0.2.' },
        snap: { type: 'number', description: 'Grid snap step in beats (e.g. 0.25 = 1/4, 0.125 = 1/8, 1 = 1 beat).' },
        rate: { type: 'number', description: 'Playback speed multiplier (e.g. 1.0, 0.5).' },
        sceneFilter: { type: 'string', enum: ['animated', 'selected', 'all'], description: 'Scene timeline row filter.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_camera',
    description: 'Control the 3D viewport camera to inspect 3D models, scenes, and lightshows from any angle. Uses Three.js world coordinates (note: in Beat Saber / Three.js, forward along the track is -Z; Chroma +Z maps to Three.js -Z).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['get', 'set', 'focus', 'reset'], description: 'Camera action (default: get).' },
        position: { type: 'array', items: { type: 'number' }, description: '[x, y, z] camera position in Three.js world space.' },
        lookAt: { type: 'array', items: { type: 'number' }, description: '[x, y, z] world point to aim the camera at (computes yaw/pitch automatically).' },
        yaw: { type: 'number', description: 'Horizontal yaw in radians (ignored if lookAt is provided).' },
        pitch: { type: 'number', description: 'Vertical pitch in radians (ignored if lookAt is provided).' },
        target: { type: 'string', description: 'For focus: scene target key such as "o:<uid>" or "grp:<id>" (converted to Three.js space automatically).' },
        center: { type: 'array', items: { type: 'number' }, description: 'For focus: [x, y, z] bounding sphere center in Three.js space.' },
        radius: { type: 'number', description: 'For focus: framing radius in meters (default 4).' },
        fov: { type: 'number', description: 'Optional horizontal FOV in degrees (30–130).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_audio_analyze',
    description: 'Analyze the open song for musical lighting/animation authoring: returns BPM, duration in beats, bookmarks, 3-band spectral energy (bass/mid/high in 0..1) sampled over [from, to], and detected rhythmic onset beats.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'number', description: 'Start beat (default 0).' },
        to: { type: 'number', description: 'End beat (default from + 64).' },
        step: { type: 'number', description: 'Sampling step in beats (default 0.5, min 0.125).' },
        lowHz: { type: 'number', description: 'Onset detector low frequency Hz (default 40).' },
        highHz: { type: 'number', description: 'Onset detector high frequency Hz (default 250 for kick/bass).' },
        sensitivity: { type: 'number', description: 'Onset sensitivity 0..1 (default 0.55).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_bookmarks',
    description: 'List, add, update, or delete song section bookmarks.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'update', 'delete'] },
        id: { type: 'string', description: 'Bookmark id for update/delete.' },
        beat: { type: 'number', description: 'Beat position for add/update.' },
        name: { type: 'string', description: 'Section name (e.g. "Drop 1", "Chorus").' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_save',
    description: 'Save the open difficulty to disk (bakes lights, rings, Chroma/Noodle EnvironmentMods, notes, bookmarks, and updates Info.dat requirements/suggestions).',
    inputSchema: {
      type: 'object',
      properties: {
        environment: { type: 'string', description: 'Optional environment override name when saving.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_history',
    description: 'Undo or redo the last editing step (for lights/scene or notes).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['undo', 'redo'] },
        scope: { type: 'string', enum: ['auto', 'lights', 'notes'], description: 'Default: auto (uses active editor tab).' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_check',
    description: 'Run map validation (BSMG/BL/SS/MapCheck), Scene/Quest load check, and baked eventCounters (basicByType, customByType, tracks). Supports dry-run validation via `candidate` (notes/bombs/walls/arcs/chains; checksLighting: false) without mutating the map, and `ignoreRules` (for Expert/Expert+, agents may ignore rapidCrossover, shradoAngle, visualClutter with consistent arrow->dot order, and armTangle).',
    inputSchema: {
      type: 'object',
      properties: {
        candidate: { type: 'object', description: 'Optional dry-run candidate { notes?, bombs?, walls?, arcs?, chains? } checked in-memory without writing to the map.' },
        difficultyKey: { type: 'string', description: 'Optional difficulty key whose NJS/offset is used for candidate dry-run checks (defaults to currently open difficulty).' },
        ignoreRules: { type: 'array', items: { type: 'string' }, description: 'Optional rule IDs to exclude from results (e.g. ["rapidCrossover","shradoAngle","visualClutter","armTangle"] on Expert/Expert+).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_backups',
    description: 'List or restore autosave snapshots from "Lumatic backups/autosave" for the current difficulty without UI dialogs. `list` is lightweight (reads index only); `restore` supports `dryRun: true` and `onDirty`/`force`.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'restore'] },
        slot: { type: 'number', description: 'For restore: slot number from list (defaults to latest).' },
        dryRun: { type: 'boolean', description: 'For restore: inspect snapshot counts without modifying disk or reloading.' },
        onDirty: { type: 'string', enum: ['error', 'save', 'discard'], description: 'Behavior when current difficulty has unsaved changes (default: error -> DIRTY_UNSAVED).' },
        force: { type: 'boolean', description: 'Alias for onDirty: "discard".' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_copy_show',
    description: 'Copy lighting (clips, effects, groups, ringBlocks, non-BPM raw events, replacedTypes, rowOrder, lightLayers, bookmarks, confirmedMods) and optionally Scene (environmentMods, sceneLayers) from one difficulty to another in the same map. Refuses on environment mismatch unless forceEnvironment: true. If toKey differs from the open difficulty, switches to toKey (respecting onDirty/force) and applies the copy.',
    inputSchema: {
      type: 'object',
      properties: {
        fromKey: { type: 'string', description: 'Source difficulty key (from lumatic_difficulties).' },
        toKey: { type: 'string', description: 'Target difficulty key (defaults to currently open difficulty).' },
        includeLights: { type: 'boolean', description: 'Copy lighting show (default true).' },
        includeScene: { type: 'boolean', description: 'Copy Scene environmentMods & sceneLayers (default false).' },
        includeBookmarks: { type: 'boolean', description: 'Copy bookmarks (default true).' },
        forceEnvironment: { type: 'boolean', description: 'Allow copying even when source and target environments differ (default false).' },
        onDirty: { type: 'string', enum: ['error', 'save', 'discard'], description: 'Dirty-guard when switching to toKey (default: error -> DIRTY_UNSAVED).' },
        force: { type: 'boolean', description: 'Alias for onDirty: "discard".' },
        save: { type: 'boolean', description: 'Immediately save target difficulty after copying (default false).' },
      },
      required: ['fromKey'],
      additionalProperties: false,
    },
  },

  // --- Lighting authoring tools ---
  {
    name: 'lumatic_lights_overview',
    description: 'Get the full lighting structure of the open map: all light event types, Light IDs with 3D world positions [x,y,z] (`lights`), custom light groups & nested subgroups, active/available layers, color scheme & palette, ring systems, effect kinds, and built-in effect cards.',
    inputSchema: {
      type: 'object',
      properties: {
        includePositions: { type: 'boolean', description: 'Include 3D [x,y,z] positions for each Light ID (default true).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_lights_layers',
    description: 'Manage lighting timeline layers (list, create new layer, or focus a specific layer N / "all"). Higher layers override lower layers when baked.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'set_active', 'create'] },
        layer: { description: 'For set_active: layer number (0, 1, ...) or null/"all" to show all layers.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_lights_palette',
    description: 'Read or modify the map color scheme (left/right/white + boost + notes/walls), custom swatch palette, and Color Boost events (type 5). Colors accept [r,g,b] (0..1 or 0..255) or "#rrggbb".',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['get', 'set_palette', 'set_map_colors', 'boost_list', 'boost_add', 'boost_delete'] },
        colors: { description: 'For set_palette: array of colors. For set_map_colors: object {left,right,white,leftBoost,rightBoost,whiteBoost,notes,leftNote,rightNote,obstacle} or null to reset.' },
        beat: { type: 'number', description: 'For boost_add: beat position.' },
        on: { type: 'boolean', description: 'For boost_add: true = boost palette on, false = boost off.' },
        id: { type: 'string', description: 'For boost_delete: event id.' },
        ids: { type: 'array', items: { type: 'string' }, description: 'For boost_delete: list of event ids.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_lights_groups',
    description: 'Create and organize light groups and nested subgroups (by event type + light IDs, arbitrary light lists, nested items, or built-in environment presets: ring/laser/movingLasers/ordered).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'rename', 'delete', 'add_lights', 'remove_lights', 'set_takes_lights', 'sort'] },
        id: { type: 'string', description: 'Target group id.' },
        parentId: { type: 'string', description: 'For create: parent light group id to create a nested subgroup.' },
        name: { type: 'string', description: 'Group name.' },
        preset: { type: 'string', enum: ['ring', 'laser', 'movingLasers', 'ordered'], description: 'For create: build group automatically from environment geometry.' },
        mode: { type: 'string', description: 'Preset sub-mode: "rings"|"lines" for ring; "pairs"|"sides" for laser/movingLasers.' },
        axis: { type: 'string', enum: ['x', 'y', 'z'], description: 'Sort axis for ordered preset.' },
        type: { type: 'number', description: 'Event type (0=BackLasers, 1=RingLights, 2=LeftLasers, 3=RightLasers, 4=CenterLights, etc.).' },
        leftType: { type: 'number', description: 'For laser preset: left event type (default 2).' },
        rightType: { type: ['number', 'null'], description: 'For laser preset: right event type (default 3, or null).' },
        ids: { type: 'array', items: { type: 'number' }, description: 'Light IDs of `type` (omit for all lights of that type).' },
        lights: { type: 'array', items: { type: 'object' }, description: 'Array of {type, id} light refs.' },
        items: { type: 'array', items: { type: 'object' }, description: 'Nested GroupItems: {kind:"light",type,id} or {kind:"group",name,items:[...]}.' },
        takesLights: { type: 'boolean', description: 'Whether the group takes its lights out of the base environment type row.' },
        keepItems: { type: 'boolean', description: 'For delete: move subgroup items up to parent.' },
        by: { type: 'string', enum: ['id', 'x', 'y', 'z', 'reverse'], description: 'For sort: sort key.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_lights_clips',
    description: 'List, batch-add, update, or delete LightClips on any event type, Light IDs, or light group/subgroup. Color accepts "left"|"right"|"white"|"#rrggbb"|[r,g,b]|{ref,rgb,brightness}. Note: fadeOut fades out over the LAST `fadeOut` beats of the clip (when endMode="fade").',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'update', 'delete'] },
        from: { type: 'number', description: 'Filter/delete start beat.' },
        to: { type: 'number', description: 'Filter/delete end beat.' },
        limit: { type: 'number', description: 'Max clips returned for list (default 200).' },
        includeEffectChildren: { type: 'boolean', description: 'For list: include clips generated by effects (default false).' },
        id: { type: 'string' },
        ids: { type: 'array', description: 'For update/delete: array of clip IDs (string[]). For single-clip add: array of Light IDs (number[]).' },
        clips: {
          type: 'array',
          description: 'For batch add: array of clip specs {type?, ids?, groupId?, start, end, color?, brightness?, endColor?, hsv?, startMode?:"on"|"flash"|"fade"|"fadeIn", fadeIn?, endMode?:"off"|"fade"|"stay", fadeOut?, layer?}.',
          items: { type: 'object' },
        },
        type: { type: 'number' },
        groupId: { type: 'string', description: 'Light group or subgroup id.' },
        start: { type: 'number' },
        end: { type: 'number' },
        color: { description: '"left"|"right"|"white"|"#rrggbb"|[r,g,b]|{ref,rgb,brightness}' },
        brightness: { type: 'number' },
        endColor: { description: 'Gradient end color (or null).' },
        hsv: { type: 'boolean' },
        startMode: { type: 'string', enum: ['on', 'flash', 'fade', 'fadeIn'] },
        endMode: { type: 'string', enum: ['off', 'fade', 'stay'] },
        fadeIn: { type: 'number' },
        fadeOut: { type: 'number' },
        layer: { type: 'number' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_lights_effects',
    description: 'Create, inspect, edit, explode, or delete procedural lighting effects (wave, fill, strobe, gradient, twinkle, fire/vibrato, sound equalizer/meter/level, custom GLS boxes) and insert lighting presets. Notes: `update` MERGES provided `params` into existing params (and replaces `gls` if passed); `fire` with per-lamp pattern can generate thousands of clips on long spans — keep spans concise or use `pattern: "all"`.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'update', 'delete', 'explode', 'presets_list', 'preset_insert'] },
        id: { type: 'string', description: 'Effect or preset id.' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Effect ids for delete.' },
        presetId: { type: 'string', description: 'Preset id or name for preset_insert.' },
        at: { type: 'number', description: 'Beat to insert preset at.' },
        name: { type: 'string' },
        cardId: { type: 'string', description: 'Optional built-in card id from lumatic_lights_overview.effectCards.' },
        kind: { type: 'string', enum: ['wave', 'fill', 'strobe', 'gradient', 'twinkle', 'fire', 'sound', 'gls'] },
        groupId: { type: 'string', description: 'Target light group or subgroup id.' },
        type: { type: 'number', description: 'Or target base event type.' },
        rowKey: { type: 'string', description: 'Or exact timeline row key.' },
        start: { type: 'number' },
        end: { type: 'number' },
        layer: { type: 'number' },
        params: {
          type: 'object',
          description: 'Effect parameters: color, color2, hsv, startMode, endMode, fadeIn, fadeOut, pulse, spacing, repeats, direction (forward|backward|outward|inward|pingpong), rate, duty, pattern (all|alternate|sequence), density, seed, shape (rise|fall|steady), floor, tremor, wobble (flame|vibrato), vibratoLag, vibratoHue, hueShift, hueStep, hueBy, soundMode (eq|meter|level), gain, lowHz, highHz, soundStep, release, soundDelay, peakFall, peakColor.',
        },
        gls: { type: 'object', description: 'Custom GLS GlsData ({ boxes: [...] }) for kind="gls".' },
        addGlsBox: { type: 'string', enum: ['color', 'rotation'], description: 'For update on a GLS effect: append a new color or rotation box.' },
      },
      required: ['action'],
      additionalProperties: true,
    },
  },
  {
    name: 'lumatic_lights_rings_lasers',
    description: 'Author ring rotation poses/spins/steps/glitches, ring zoom poses/spins, and rotating laser speed/steps/sway blocks. Note: for rotation_pose, prefer `mode: "event"` (`mode: "tracks"` is a legacy multi-pose container that auto-splits into per-pose blocks on load).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'update', 'delete'] },
        id: { type: 'string' },
        ids: { type: 'array', items: { type: 'string' } },
        name: { type: 'string' },
        kind: { type: 'string', enum: ['rotation_pose', 'rotation_spin', 'rotation_steps', 'rotation_glitch', 'zoom_pose', 'zoom_spin', 'lasers'] },
        system: { type: 'string', description: 'Ring system name (empty string = all ring systems).' },
        mode: { type: 'string', enum: ['event', 'tracks'], description: 'event = Chroma ring events; tracks = per-ring AnimateTrack.' },
        start: { type: 'number' },
        end: { type: 'number' },
        shape: { type: 'string', enum: ['same', 'spiral', 'wave', 'alternate', 'random', 'manual'] },
        angle: { type: 'number' },
        step: { type: 'number' },
        duration: { type: 'number' },
        easing: { type: 'string' },
        way: { type: 'string', enum: ['short', 'cw', 'ccw'] },
        loops: { type: 'number' },
        delay: { type: 'number' },
        reverse: { type: 'boolean' },
        relative: { type: 'boolean' },
        poses: { type: 'array', items: { type: 'object' } },
        spin: { type: 'object', description: '{speed, twist, zoom:"drift"|"breathe", rate, to, period, rampIn, rampOut}' },
        steps: { type: 'object', description: '{fromAngle, toAngle, fromStep, toStep, steps, every, turn}' },
        glitch: { type: 'object' },
        lasers: { type: 'object', description: '{sides:"left"|"right"|"both", mode:"spin"|"steps"|"sway", speed, direction:0|1|"random", from:"row"|"place"|"random", length, end:"keep"|"freeze"|"reset", angle, steps, every, turn, fromRow}' },
        sides: { type: 'string', enum: ['left', 'right', 'both'] },
        laserMode: { type: 'string', enum: ['spin', 'steps', 'sway'] },
        speed: { type: 'number' },
        twist: { type: 'number' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_lights_transform',
    description: 'Bulk-transform selected light clips/effects (by ids or beat range [from, to]): mirror sides, mirror in time, duplicate to another beat, or adjust brightness/hue/saturation/time.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['mirror_sides', 'mirror_time', 'duplicate', 'adjust'] },
        ids: { type: 'array', items: { type: 'string' } },
        from: { type: 'number' },
        to: { type: 'number' },
        layer: { type: 'number' },
        mode: { type: 'string', enum: ['both', 'side', 'color'], description: 'For mirror_sides.' },
        at: { type: 'number', description: 'For duplicate: exact target beat.' },
        offsetBeats: { type: 'number', description: 'For duplicate: beat offset from earliest selected item (default 4).' },
        brightness: { type: 'number', description: 'For adjust: brightness multiplier.' },
        hue: { type: 'number', description: 'For adjust: hue rotation in degrees.' },
        saturation: { type: 'number', description: 'For adjust: saturation multiplier.' },
        scale: { type: 'number', description: 'For adjust: duration scale.' },
        shift: { type: 'number', description: 'For adjust: beat shift.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },

  // --- Scene & 3D primitive modeling tools ---
  {
    name: 'lumatic_scene_overview',
    description: 'Get the full Scene inventory: all custom primitive objects & copies, materials, scene groups & nested subgroups (with pivots and NE rigs), parent links, scene layers, fog, player risky flag, hidden parts, active tracks, and supported shapes/shaders/arrays/motions.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'lumatic_scene_materials',
    description: 'List, create/update (single or batch), or delete Chroma scene materials. Shaders: Standard, Glowing, OpaqueLight, TransparentLight, BaseWater, BTSPillar, BillieWater, WaterfallMirror, InterscopeConcrete, InterscopeCar.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'set', 'delete'] },
        name: { type: 'string', description: 'Material name for single set/delete.' },
        names: { type: 'array', items: { type: 'string' }, description: 'Material names for batch delete.' },
        rename: { type: 'string', description: 'Optional new name when updating.' },
        shader: { type: 'string', enum: ['Standard', 'Glowing', 'OpaqueLight', 'TransparentLight', 'BaseWater', 'BTSPillar', 'BillieWater', 'WaterfallMirror', 'InterscopeConcrete', 'InterscopeCar'] },
        color: { description: '[r,g,b,a] (0..1) or "#rrggbb".' },
        track: { type: 'string', description: 'Optional Chroma track name for material color animation.' },
        keywords: { type: 'array', items: { type: 'string' } },
        materials: { type: 'object', description: 'Batch map of { MaterialName: { shader, color, track?, keywords? } }.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_scene_objects',
    description: 'Build 3D models and structures from primitives (Cube, Sphere, Cylinder, Capsule, Plane, Quad, Triangle) or game-object copies! Supports batch creation of multiple parts with inline materials, colors, shaders, Chroma lights (auto-assigning free Light IDs), procedural arrays (row, circle, grid, line, scatter), and auto-grouping into a SceneGroup/Pivot-Rig in a single call. Coordinates are Chroma world meters: X = right(+), Y = up(+), Z = forward(+) along the Beat Saber track (player stands at [0,0,0], track runs from z=0 toward z=+20..+60).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'update', 'delete', 'detach_array'] },
        materials: { type: 'object', description: 'Optional materials map { Name: { shader, color } } created alongside added objects.' },
        objects: {
          type: 'array',
          description: 'Batch array of object specs. For add: {uid?, name, kind?:"shape"|"copy", shape?:"Cube"|"Sphere"|"Cylinder"|"Capsule"|"Plane"|"Quad"|"Triangle", position:[x,y,z], rotation:[rx,ry,rz], scale:[sx,sy,sz], material?, color?, shader?, collision?, light?:true|{type,id?}, tube?:{alpha?,bloom?}, array?:{kind:"row" (count,step:[x,y,z],turn:[rx,ry,rz],grow?:number) | "circle" (count,axis:0|1|2,centre:[x,y,z],angle?:number,face?:boolean) | "grid" (counts:[nx,ny,nz],steps:[x,y,z]) | "line" (count,end:[x,y,z],bend?:[x,y,z]) | "scatter" (count,size:[x,y,z],turn?:number,sizeFrom?:number,sizeTo?:number,seed?:number)}, source? (for copy)}. For update: {uid, ...fields}.',
          items: { type: 'object' },
        },
        groupName: { type: 'string', description: 'For add: automatically create a SceneGroup containing all newly added objects.' },
        groupId: { type: 'string', description: 'For add: automatically append newly added objects to an existing SceneGroup.' },
        parentId: { type: 'string', description: 'When creating groupName: parent SceneGroup id for nesting.' },
        groupColor: { type: 'string', description: 'Group badge hex color.' },
        pivot: { description: 'Group pivot: "center" | "origin" | [x, y, z].' },
        rig: { type: 'boolean', description: 'Enable Noodle AssignTrackParent pivot-rig on the created group.' },
        uid: { type: 'string', description: 'Single object uid for update/delete/detach_array.' },
        uids: { type: 'array', items: { type: 'string' }, description: 'Multiple object uids for delete/detach_array.' },
      },
      required: ['action'],
      additionalProperties: true,
    },
  },
  {
    name: 'lumatic_scene_groups',
    description: 'Create and manage Scene groups and nested subgroups: set pivot anchors, enable Noodle Pivot-Rigs (AssignTrackParent), split groups (sides/alternate/halves/chunks), mirror-duplicate a group with fresh mirrored 3D geometry + animations, auto-group by template, or link child-to-parent objects.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'update', 'delete', 'ungroup', 'move', 'split', 'duplicate', 'from_template', 'set_link'] },
        id: { type: 'string', description: 'Group id (with or without "grp:" prefix).' },
        name: { type: 'string' },
        parentId: { type: ['string', 'null'], description: 'Parent group id (or null for root).' },
        beforeId: { type: ['string', 'null'] },
        insertAfter: { type: 'boolean' },
        members: { type: 'array', items: { type: 'string' }, description: 'Target keys like "o:<uid>", "o:<uid>#2", or "g:<nodeIndex>".' },
        membersMode: { type: 'string', enum: ['replace', 'add', 'remove'] },
        color: { type: 'string' },
        pivot: { description: '"center" | "origin" | [x, y, z].' },
        rig: { type: 'boolean', description: 'True enables Noodle AssignTrackParent rig on lumaticRig_<id>.' },
        mode: { type: 'string', enum: ['sides', 'alternate', 'halves', 'chunks'], description: 'For split.' },
        mirror: { type: 'boolean', description: 'For duplicate: true mirrors geometry, arrays, pivots, keyframes, and motion directions across X=0.' },
        template: { type: 'string', enum: ['byName', 'sides', 'shapes', 'lamps'], description: 'For from_template.' },
        child: { type: 'string', description: 'For set_link: child target key.' },
        children: { type: 'array', items: { type: 'string' }, description: 'For set_link: multiple child target keys.' },
        parent: { type: ['string', 'null'], description: 'For set_link: parent target key or null to unlink.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_scene_environment',
    description: 'Inspect and modify the Beat Saber environment itself: search native game objects, move/rotate/scale/hide game objects, hide root environment parts (track, rings, buildings), configure BloomFog (attenuation, offset, startY, height), toggle player tracking (AssignPlayerToTrack), or apply an environment preset. Note: set_fog places a fog keyframe at the current playhead beat (not a static global override) and fog is approximated in the 3D preview.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list_game_objects', 'edit_game_object', 'list_parts', 'hide_parts', 'set_fog', 'set_player', 'apply_preset'] },
        search: { type: 'string', description: 'For list_game_objects: case-insensitive substring filter on name or Chroma ID.' },
        limit: { type: 'number', description: 'Max game objects returned (default 60, max 200).' },
        target: { type: 'string', description: 'For edit_game_object: "g:<index>" or exact Chroma ID.' },
        chromaId: { type: 'string' },
        position: { type: 'array', items: { type: 'number' } },
        rotation: { type: 'array', items: { type: 'number' } },
        scale: { type: 'array', items: { type: 'number' } },
        hidden: { description: 'Boolean for edit_game_object, or string[] of part names for hide_parts.' },
        space: { type: 'string', enum: ['world', 'local'] },
        tube: { type: 'object', description: '{alpha?, bloom?}' },
        reset: { type: 'boolean', description: 'Reset game object edit or reset fog to environment defaults.' },
        attenuation: { type: 'number', description: 'Fog attenuation (e.g. 0.0005).' },
        offset: { type: 'number', description: 'Fog start offset.' },
        startY: { type: 'number', description: 'Height fog start Y.' },
        height: { type: 'number', description: 'Height fog thickness.' },
        risky: { type: 'boolean', description: 'For set_player: enable AssignPlayerToTrack.' },
        presetId: { type: 'string', description: 'For apply_preset: preset id from list_parts.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },

  // --- Scene Animation, Equalizer & Presets ---
  {
    name: 'lumatic_scene_layers',
    description: 'Manage Scene timeline layers (list, create, set_active N or "all"). Scene layers separate effects cleanly on the timeline and combine additively in 3D.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'set_active', 'create'] },
        layer: { description: 'Layer number (0, 1, ...) or null/"all".' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_scene_keyframes',
    description: 'List, batch-set, or delete animation keyframes on any Scene target ("o:<uid>", "o:<uid>#2", "grp:<id>", "g:<idx>", "m:<material>", "fog", "player"). Channels: position, rotation, scale, color, attenuation, offset, startY, height, alpha, bloom. SEMANTICS: (1) `easing` on a keyframe applies to the segment ARRIVING into that keyframe (not leaving it); (2) a keyframe value holds until the next keyframe (for an instant snap-back, set a 2-key step); (3) `alpha: 0` does NOT hide Glowing-shader objects in preview — use `scale: [0,0,0]` to hide.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'set', 'delete'] },
        target: { type: 'string' },
        keyframes: {
          type: 'array',
          description: 'For batch set: array of { part, beat, value (number[] or number), easing?, spline?:boolean, runs?:number }.',
          items: { type: 'object' },
        },
        part: { type: 'string', enum: ['position', 'rotation', 'scale', 'color', 'attenuation', 'offset', 'startY', 'height', 'alpha', 'bloom'] },
        beat: { type: 'number' },
        value: { description: 'Array [x,y,z] / [r,g,b,a] or scalar number.' },
        easing: { type: 'string', description: 'e.g. easeLinear, easeInOutQuad, easeInOutSine, easeOutCubic, easeOutBack, easeOutElastic, easeOutBounce, easeStep.' },
        spline: { type: 'boolean', description: 'Enable Catmull-Rom spline smoothing for this channel.' },
        runs: { type: 'number', description: 'Repeat count for this channel.' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Keyframe ids for delete.' },
        from: { type: 'number', description: 'For delete: start beat.' },
        to: { type: 'number', description: 'For delete: end beat.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'lumatic_scene_motions',
    description: 'List, batch-add, update, delete, copy, move, or bake procedural Scene animations & 96-mel Equalizer! Kinds: transform, visibility, bob, orbit, swing, spin, pulse, shake, audio (96-mel Equalizer: eqMode "eq"|"meter"|"level"|"band", eqAnchorBase, eqLowHz, eqHighHz, eqGain, eqRelease, eqStep, eqDelay), parent (temporary AssignTrackParent), follow, depends. Supports MoGraph cascades across groups/arrays (order, spread, falloff, aroundPivot) and timeline layers.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'update', 'delete', 'copy', 'move', 'bake'] },
        id: { type: 'string' },
        ids: { type: 'array', items: { type: 'string' } },
        target: { type: 'string', description: 'Scene target key ("grp:<id>", "o:<uid>", "o:<uid>#2", "g:<idx>").' },
        at: { type: 'number', description: 'For copy: destination beat.' },
        motions: {
          type: 'array',
          description: 'For batch add: array of motion specs { target, kind, start, end?, axis?, period?, size?, reverse?, part?, deltaPos?, deltaRot?, deltaScale?, easing?, pingPong?, repeat?, visMode?, visStyle?, decay?, seed?, eqMode?, eqAnchorBase?, eqGain?, eqLowHz?, eqHighHz?, eqRelease?, eqStep?, eqDelay?, parentTarget?, order?, spread?, falloff?, aroundPivot?, layer? }.',
          items: { type: 'object' },
        },
        kind: { type: 'string', enum: ['transform', 'visibility', 'bob', 'orbit', 'swing', 'spin', 'pulse', 'shake', 'audio', 'parent', 'follow', 'depends'] },
        start: { type: 'number' },
        end: { type: 'number' },
        axis: { type: 'number', description: '0=X, 1=Y, 2=Z, 3=All axes.' },
        period: { type: 'number' },
        size: { type: 'number' },
        reverse: { type: 'boolean' },
        part: { type: 'string', enum: ['position', 'rotation', 'scale'] },
        deltaPos: { type: 'array', items: { type: 'number' } },
        deltaRot: { type: 'array', items: { type: 'number' } },
        deltaScale: { type: 'array', items: { type: 'number' } },
        easing: { type: 'string' },
        pingPong: { type: 'boolean' },
        repeat: { type: 'number' },
        visMode: { type: 'string', enum: ['appear', 'disappear', 'showOnly'] },
        visStyle: { type: 'string', enum: ['pop', 'rise', 'drop', 'instant'] },
        decay: { type: 'number' },
        seed: { type: 'number' },
        eqMode: { type: 'string', enum: ['eq', 'meter', 'level', 'band'] },
        eqAnchorBase: { type: 'boolean' },
        eqGain: { type: 'number' },
        eqLowHz: { type: 'number' },
        eqHighHz: { type: 'number' },
        eqRelease: { type: 'number' },
        eqStep: { type: 'number' },
        eqDelay: { type: 'number' },
        parentTarget: { type: 'string' },
        order: { type: 'string', enum: ['tree', 'leftToRight', 'rightToLeft', 'nearToFar', 'farToNear', 'bottomToTop', 'topToBottom', 'centerOut', 'outsideIn', 'random'] },
        spread: { type: 'number' },
        falloff: { type: 'number' },
        aroundPivot: { type: 'boolean' },
        layer: { type: 'number' },
      },
      required: ['action'],
      additionalProperties: true,
    },
  },
  {
    name: 'lumatic_scene_presets',
    description: 'List, apply, create, capture from selection, or delete Scene animation effect cards (14 built-in cards + custom reusable composite presets).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'apply', 'create', 'capture', 'delete'] },
        id: { type: 'string', description: 'Built-in card id or custom preset id/name.' },
        target: { type: 'string', description: 'For apply/capture: Scene target key ("grp:<id>", "o:<uid>").' },
        start: { type: 'number', description: 'For apply: start beat.' },
        end: { type: 'number', description: 'For apply: end beat (scales preset duration).' },
        name: { type: 'string', description: 'For create/capture: preset name.' },
        duration: { type: 'number', description: 'For create: base duration in beats.' },
        motions: { type: 'array', items: { type: 'object' }, description: 'For create: relative motion layers starting at beat 0.' },
        deltaKeys: { type: 'object', description: 'For create: relative delta keyframes { position?: [{t, delta, easing?}], rotation?: [...], scale?: [...] }.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },

  // --- Notes, Walls, Bombs, Arcs, Chains ---
  {
    name: 'lumatic_notes',
    description: 'List, batch-add, delete, or strobe-split Beat Saber notes, bombs, walls, arcs, and chains.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'delete', 'strobe_walls'] },
        kind: { type: 'string', enum: ['all', 'notes', 'bombs', 'walls', 'arcs', 'chains'] },
        from: { type: 'number' },
        to: { type: 'number' },
        limit: { type: 'number' },
        notes: { type: 'array', items: { type: 'object' }, description: '[{b, x:0..3, y:0..2, c:0|1, d:0..8, a?:0, customData?}]' },
        bombs: { type: 'array', items: { type: 'object' }, description: '[{b, x:0..3, y:0..2, customData?}]' },
        walls: { type: 'array', items: { type: 'object' }, description: '[{b, x:0..3, y:0..2, d:duration, w:1..4, h:1..5, customData?}]' },
        arcs: { type: 'array', items: { type: 'object' } },
        chains: { type: 'array', items: { type: 'object' } },
        id: { type: 'string', description: 'Wall id for strobe_walls.' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Ids for delete or strobe_walls.' },
        until: { type: 'number', description: 'For strobe_walls: end beat (default wall end).' },
        step: { type: 'number', description: 'For strobe_walls: spacing in beats (e.g. 0.25).' },
        fill: { type: 'number', description: 'For strobe_walls: wall length fraction of step (0.05..1, default 0.5).' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },

  // --- Batch execution ---
  {
    name: 'lumatic_batch',
    description: 'Execute a sequence of Lumatic RPC actions in a single round-trip (e.g. create materials -> build a multi-primitive 3D model -> create groups -> add Equalizer & orbit motions -> add lighting effects -> position camera). Each step uses the short RPC method name (e.g. "scene.materials", "scene.objects", "scene.groups", "scene.motions", "scene.keyframes", "lights.groups", "lights.clips", "lights.effects", "lights.rings_lasers", "camera", "mode", "save").',
    inputSchema: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              method: { type: 'string' },
              params: { type: 'object' },
            },
            required: ['method'],
          },
        },
        continueOnError: { type: 'boolean', description: 'Default false (abort on first failing step).' },
      },
      required: ['steps'],
      additionalProperties: false,
    },
  },
];

function request(path, { method = 'GET', body, timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request(
      url,
      {
        method,
        headers: payload === null ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
        timeout,
      },
      (response) => {
        let data = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          data += chunk;
        });
        response.on('end', () => {
          let parsed;
          try {
            parsed = JSON.parse(data);
          } catch {
            reject(new Error(`invalid JSON from Lumatic (HTTP ${String(response.statusCode ?? '?')}): ${data.slice(0, 200)}`));
            return;
          }
          if ((response.statusCode ?? 200) >= 400) {
            const msg = parsed !== null && typeof parsed === 'object' && 'error' in parsed ? String(parsed.error) : `HTTP ${String(response.statusCode)}`;
            const code = parsed !== null && typeof parsed === 'object' && 'code' in parsed && typeof parsed.code === 'string' ? parsed.code : `HTTP_${String(response.statusCode)}`;
            const err = Object.assign(new Error(msg), { code, status: response.statusCode });
            reject(err);
            return;
          }
          resolve(parsed);
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(
        Object.assign(
          new Error(
            `Lumatic did not answer in ${Math.round(timeout / 1000)} seconds on ${base}. Possible causes: a modal dialog is blocking the editor window, a long capture exceeded timeout (use async: true on lumatic_capture), or Lumatic was started without --automation / on a different port.`,
          ),
          { code: 'TIMEOUT' },
        ),
      );
    });
    req.on('error', (error) => reject(error));
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function callTool(name, args) {
  if (Object.prototype.hasOwnProperty.call(RPC_TOOLS, name)) {
    const method = RPC_TOOLS[name];
    const result = await request('/rpc', { method: 'POST', body: { method, params: args ?? {} } });
    return { text: JSON.stringify(result, null, 2) };
  }
  switch (name) {
    case 'lumatic_state':
      return { text: JSON.stringify(await request('/state'), null, 2) };
    case 'lumatic_seek': {
      const state = await request('/seek', { method: 'POST', body: { beat: Number(args.beat) } });
      return { text: JSON.stringify(state, null, 2) };
    }
    case 'lumatic_play':
      return { text: JSON.stringify(await request('/play', { method: 'POST', body: {} }), null, 2) };
    case 'lumatic_pause':
      return { text: JSON.stringify(await request('/pause', { method: 'POST', body: {} }), null, 2) };
    case 'lumatic_open': {
      const result = await request('/open', {
        method: 'POST',
        body: {
          folder: String(args.folder),
          ...(typeof args.onDirty === 'string' ? { onDirty: args.onDirty } : {}),
          ...(args.force === true ? { force: true } : {}),
        },
        timeout: 60000,
      });
      return { text: JSON.stringify(result, null, 2) };
    }
    case 'lumatic_difficulties':
      return { text: JSON.stringify(await request('/difficulties'), null, 2) };
    case 'lumatic_difficulty': {
      const result = await request('/difficulty', {
        method: 'POST',
        body: {
          key: String(args.key),
          ...(typeof args.onDirty === 'string' ? { onDirty: args.onDirty } : {}),
          ...(args.force === true ? { force: true } : {}),
        },
        timeout: 60000,
      });
      return { text: JSON.stringify(result, null, 2) };
    }
    case 'lumatic_preview':
      return { text: JSON.stringify(await request('/preview', { method: 'POST', body: { detach: args.detach === true } }), null, 2) };
    case 'lumatic_screenshot': {
      const target = args.target === 'preview' ? 'preview' : 'editor';
      const shot = await request(`/screenshot?target=${target}`);
      return {
        content: [
          { type: 'image', data: shot.base64, mimeType: 'image/png' },
          { type: 'text', text: JSON.stringify({ ok: true, target, format: shot.format, base64Length: shot.base64.length }) },
        ],
      };
    }
    case 'lumatic_logs': {
      const params = new URLSearchParams();
      if (args.after !== undefined) params.set('after', String(Number(args.after)));
      if (args.clear === true) params.set('clear', '1');
      const suffix = params.toString() === '' ? '' : `?${params.toString()}`;
      return { text: JSON.stringify(await request(`/logs${suffix}`), null, 2) };
    }
    case 'lumatic_query': {
      const params = new URLSearchParams();
      params.set('from', String(Number(args.from)));
      params.set('to', String(Number(args.to)));
      if (typeof args.track === 'string' && args.track !== '') params.set('track', args.track);
      if (typeof args.kind === 'string' && args.kind !== '' && args.kind !== 'all') params.set('kind', args.kind);
      return { text: JSON.stringify(await request(`/query?${params.toString()}`), null, 2) };
    }
    case 'lumatic_scene':
      return { text: JSON.stringify(await request('/scene'), null, 2) };
    case 'lumatic_capture': {
      if (args.action === 'status' || (typeof args.jobId === 'string' && args.jobId !== '')) {
        const res = await request(`/capture-status?jobId=${encodeURIComponent(String(args.jobId ?? ''))}`);
        return { text: JSON.stringify(res, null, 2) };
      }
      const result = await request('/capture', {
        method: 'POST',
        body: {
          count: args.count === undefined ? 8 : Number(args.count),
          intervalMs: args.intervalMs === undefined ? 250 : Number(args.intervalMs),
          target: args.target === 'preview' ? 'preview' : 'editor',
          ...(args.fromBeat !== undefined ? { fromBeat: Number(args.fromBeat) } : {}),
          ...(args.play === true ? { play: true } : {}),
          ...(args.autoPause !== undefined ? { autoPause: args.autoPause !== false } : {}),
          ...(args.async === true ? { async: true } : {}),
        },
        timeout: args.async === true ? 30000 : 90000,
      });
      return { text: JSON.stringify(result, null, 2) };
    }
    case 'lumatic_contact_sheet': {
      const sheet = await request('/contact-sheet', {
        method: 'POST',
        body: {
          beats: Array.isArray(args.beats) ? args.beats : [],
          target: args.target === 'editor' ? 'editor' : 'preview',
          ...(args.cols !== undefined ? { cols: Number(args.cols) } : {}),
          ...(args.thumbWidth !== undefined ? { thumbWidth: Number(args.thumbWidth) } : {}),
          ...(args.beatOffset !== undefined ? { beatOffset: Number(args.beatOffset) } : {}),
        },
        timeout: 90000,
      });
      const { base64, ...meta } = sheet;
      return {
        content: [
          { type: 'image', data: base64, mimeType: 'image/png' },
          { type: 'text', text: JSON.stringify(meta, null, 2) },
        ],
      };
    }
    case 'lumatic_diff':
      return { text: JSON.stringify(await request('/diff', { method: 'POST', body: { a: String(args.a), b: String(args.b) } }), null, 2) };
    default:
      throw Object.assign(new Error(`unknown tool: ${name}`), { code: 'UNKNOWN_TOOL' });
  }
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf('\n');
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (line !== '') handleMessage(JSON.parse(line));
    newline = buffer.indexOf('\n');
  }
});
process.stdin.on('end', () => process.exit(0));

function handleMessage(message) {
  if (message === null || typeof message !== 'object' || message.id === undefined) return; // notification
  const { id, method, params } = message;
  void (async () => {
    try {
      switch (method) {
        case 'initialize':
          send({
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05',
              capabilities: { tools: {} },
              serverInfo: { name: 'lumatic', title: 'Lumatic full authoring & automation bridge', version: '0.2.1-beta' },
            },
          });
          return;
        case 'notifications/initialized':
          return;
        case 'ping':
          send({ jsonrpc: '2.0', id, result: {} });
          return;
        case 'tools/list':
          send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
          return;
        case 'tools/call': {
          const name = String(params?.name ?? '');
          const args = params?.arguments ?? {};
          try {
            const result = await callTool(name, args);
            send({ jsonrpc: '2.0', id, result: { content: result.content ?? [{ type: 'text', text: result.text }], isError: false } });
          } catch (error) {
            const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'ERROR';
            const message = error instanceof Error ? error.message : String(error);
            send({
              jsonrpc: '2.0',
              id,
              result: { content: [{ type: 'text', text: JSON.stringify({ ok: false, code, error: message }) }], isError: true },
            });
          }
          return;
        }
        default:
          send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${String(method)}` } });
      }
    } catch (error) {
      send({ jsonrpc: '2.0', id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } });
    }
  })();
}
