// SPDX-License-Identifier: GPL-2.0-only
import { language } from '../i18n';

/** What the event types are called on the timeline (the classic names; the environment decides
 *  what each group actually is, ChroMapper names them the same way). */
const LIGHT_NAMES: Record<number, string> = {
  0: 'Back lasers',
  1: 'Ring lights',
  2: 'Left lasers',
  3: 'Right lasers',
  4: 'Center lights',
  6: 'Extra light 6',
  7: 'Extra light 7',
  10: 'Extra light 10',
  11: 'Extra light 11',
};

const OTHER_NAMES: Record<number, string> = {
  5: 'Color boost',
  8: 'Ring rotation',
  9: 'Ring zoom',
  12: 'Left laser speed',
  13: 'Right laser speed',
  14: 'Rotation (early)',
  15: 'Rotation (late)',
  16: 'Utility 16',
  17: 'Utility 17',
  18: 'Utility 18',
  19: 'Utility 19',
  40: 'Special 40',
  41: 'Special 41',
  42: 'Special 42',
  43: 'Special 43',
  100: 'BPM change',
};

/** The environment's own names for its light groups (as its data has them), said in Russian. */
const TRACK_NAMES: Record<string, string> = {
  "Above Track X": "Above Track X",
  "Aurora 1": "Aurora 1",
  "Aurora 2": "Aurora 2",
  "Buildings": "Buildings",
  "Door Light": "Door Light",
  "Gate 1": "Gate 1",
  "Gate 2": "Gate 2",
  "Gate 3": "Gate 3",
  "Gate 4": "Gate 4",
  "Gate 5": "Gate 5",
  "Inner Laser Left": "Inner Laser Left",
  "Inner Laser Right": "Inner Laser Right",
  "Lane Lights": "Lane Lights",
  "Lane Lights Bottom": "Lane Lights Bottom",
  "Lane Lights Top": "Lane Lights Top",
  "Logo": "Logo",
  "Perpendicular External Ring Lasers": "Perpendicular External Ring Lasers",
  "Ring Emitter Lights": "Ring Emitter Lights",
  "Runway Left": "Runway Left",
  "Runway Right": "Runway Right",
  "Runway": "Runway",
  "Sky Lasers": "Sky Lasers",
  "Spike Tip Lights": "Spike Tip Lights",
  "Spike Mid Lights": "Spike Mid Lights",
  "Spike Left Lights": "Spike Left Lights",
  "Spike Right Lights": "Spike Right Lights",
  "Under Track": "Under Track",
  "Under Track Pillars": "Under Track Pillars",
  "Under Track X": "Under Track X",
  "Under Track Lights": "Under Track Lights",
  "Water 1": "Water 1",
  "Water 2": "Water 2",
  "Water 3": "Water 3",
  "Water 4": "Water 4",
  "Wide Goal and Ceiling Lights": "Wide Goal and Ceiling Lights",
  "Wide Lights": "Wide Lights",
  "Area Lights": "Area Lights",
  "Big Ring Lights": "Big Ring Lights",
  "Ceiling Lasers": "Ceiling Lasers",
  "Ceiling Lights": "Ceiling Lights",
  "Close Lights": "Close Lights",
  "Internal Ring Lights": "Internal Ring Lights",
  "Large Woven Ring Lights": "Large Woven Ring Lights",
  "Moon": "Moon",
  "Ring Lights": "Ring lights",
  "Ring and Wide Lights": "Ring and Wide Lights",
  "Top Lanes and 1st Ring Set": "Top Lanes and 1st Ring Set",
  "Vertical Pillar Lights": "Vertical Pillar Lights",
  "Bottom Laser and Left Tower": "Bottom Laser and Left Tower",
  "Left Flags": "Left Flags",
  "Left Lasers": "Left lasers",
  "Left Lasers and Galaxy": "Left Lasers and Galaxy",
  "Left Lasers and Left Lane Light": "Left Lasers and Left Lane Light",
  "Left Lasers and Lights": "Left Lasers and Lights",
  "Left Parallel Ring Lights": "Left Parallel Ring Lights",
  "Left Ring": "Left Ring",
  "Left Sun Beams": "Left Sun Beams",
  "Outer Laser Left": "Outer Laser Left",
  "Outer Laser Right": "Outer Laser Right",
  "Tower 1 Lights": "Tower 1 Lights",
  "Tower 2 Lights": "Tower 2 Lights",
  "Tower 3 Lights": "Tower 3 Lights",
  "Tower 4 Lights": "Tower 4 Lights",
  "Tower 5 Lights": "Tower 5 Lights",
  "Tower 6 Lights": "Tower 6 Lights",
  "Right Flags": "Right Flags",
  "Right Lasers": "Right lasers",
  "Right Lasers and Galaxy": "Right Lasers and Galaxy",
  "Right Lasers and Lashers": "Right Lasers and Lashers",
  "Right Lasers and Lights": "Right Lasers and Lights",
  "Right Lasers and Right Lane Light": "Right Lasers and Right Lane Light",
  "Right Parallel Ring Lights": "Right Parallel Ring Lights",
  "Right Ring": "Right Ring",
  "Right Sun Beams": "Right Sun Beams",
  "Top Laser and Right Tower": "Top Laser and Right Tower",
  "Bottom Lanes and 2nd Ring Set": "Bottom Lanes and 2nd Ring Set",
  "Chevron": "Chevron",
  "Distant Lasers and Spike Top Lights": "Distant Lasers and Spike Top Lights",
  "LP Logo": "LP Logo",
  "Lane + Castle Interior": "Lane + Castle Interior",
  "Lane and Above Track X Lights": "Lane and Above Track X Lights",
  "Lane and Chevron Lights": "Lane and Chevron Lights",
  "Lane and Field Lights": "Lane and Field Lights",
  "Lane and Grenade Lights": "Lane and Grenade Lights",
  "Lane and Small Goal Lights": "Lane and Small Goal Lights",
  "Lane and Under Track X Lights": "Lane and Under Track X Lights",
  "Lane and Wide Lights": "Lane and Wide Lights",
  "Lane and Window Lights": "Lane and Window Lights",
  "Player Place": "Player platform",
  "Player Place & Spectrogram": "Player Place & Spectrogram",
  "PlayerPlace": "Player platform",
  "Sun": "Sun",
  "Top Square": "Top Square",
  "Ambient": "Ambient",
  "Extra 1": "Extra 1",
  "Extra 2": "Extra 2",
  "Left Panel": "Left Panel",
  "Right Panel": "Right Panel",
  "Cherry Left": "Cherry Left",
  "Left Bottom Lasers": "Left Bottom Lasers",
  "Right Bottom Lasers": "Right Bottom Lasers",
  "Z": "Z",
};

/** The environment open now: what it calls each light group (event type). */
let environmentTracks = new Map<number, string>();

/** The environment's own names of its light groups (its data's event tracks). */
export function setEnvironmentTracks(tracks: readonly { name: string; type: number }[] | undefined) {
  environmentTracks = new Map((tracks ?? []).map((track) => [track.type, track.name]));
}

/** What a light group really is in this environment (its own name, in the editor's language), or
 *  null where it has none. */
export function environmentGroupName(type: number): string | null {
  const name = environmentTracks.get(type);
  if (name === undefined) return null;
  return language() === 'en' ? name : (TRACK_NAMES[name] ?? name);
}

/** A light group's name on the timeline: what the environment calls it, else the classic name. */
export function lightGroupName(type: number) {
  return environmentGroupName(type) ?? LIGHT_NAMES[type] ?? `Lights ${String(type)}`;
}

/** The classic name of a light group (the same in every environment). */
export function classicGroupName(type: number) {
  return LIGHT_NAMES[type] ?? `Lights ${String(type)}`;
}

export function otherEventName(type: number) {
  return OTHER_NAMES[type] ?? `Events ${String(type)}`;
}

/** A colour per light group for the mini map and the headers. */
export function groupHue(type: number) {
  const hues: Record<number, number> = { 0: 200, 1: 280, 2: 340, 3: 30, 4: 120, 6: 60, 7: 170, 10: 250, 11: 90 };
  return hues[type] ?? (type * 47) % 360;
}
