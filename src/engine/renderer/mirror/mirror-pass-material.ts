// SPDX-License-Identifier: GPL-2.0-only
// Derived from ChroViewer (GPL-2.0-only, © Umbranoxio), modified for Lumatic
import { ShaderMaterial, type IUniform } from 'three';

export class MirrorPassMaterial extends ShaderMaterial {
  declare uniforms: ShaderMaterial['uniforms'] & { _MirrorPass: IUniform<number> };
}
