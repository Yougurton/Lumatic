// SPDX-License-Identifier: GPL-2.0-only
// Derived from ChroViewer (GPL-2.0-only, © Umbranoxio), modified for Lumatic
// The original ChroViewer env.ts wires up @t3-oss/env-core validation for every source
// (BeatSaver/ScoreSaber/BeatLeader/Ludus) plus the "enabled sources" setting. This is a
// deliberately tiny stand-in exposing just the one BeatSaver URL,
// which is all sources/beatsaver/provider.ts actually reads.
export const env = {
  VITE_BEATSAVER_API_URL: 'https://api.beatsaver.com',
};
