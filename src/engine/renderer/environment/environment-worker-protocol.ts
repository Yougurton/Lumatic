// SPDX-License-Identifier: GPL-2.0-only
// Derived from ChroViewer (GPL-2.0-only, © Umbranoxio), modified for Lumatic
import type { EnvironmentData } from './types';

export interface EnvironmentWorkerRequest {
  id: string;
  url: string;
}

export type EnvironmentWorkerResponse = { ok: true; data: EnvironmentData } | { ok: false; error: string };
