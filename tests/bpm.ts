import { readFileSync, readdirSync } from 'node:fs';
import { detectBpm } from '../src/editor/audio/bpm-detect';

const dirs = process.argv.slice(2);
if (dirs.length === 0) {
  // Synthetic 128 BPM 4/4 kick pulse train for standalone regression verification.
  const sampleRate = 44100;
  const seconds = 20;
  const bpm = 128;
  const period = 60 / bpm;
  const samples = new Float32Array(sampleRate * seconds);
  for (let beat = 0; beat * period < seconds - 0.1; beat++) {
    const start = Math.round(beat * period * sampleRate);
    const len = Math.min(samples.length - start, Math.round(0.06 * sampleRate));
    for (let i = 0; i < len; i++) {
      const env = Math.exp(-i / (0.012 * sampleRate));
      samples[start + i] = env * Math.sin((2 * Math.PI * 90 * i) / sampleRate);
    }
  }
  const result = detectBpm([samples], sampleRate);
  const ok = Math.abs(result.bpm - bpm) <= 0.5;
  if (!ok) {
    console.error(`FAIL synthetic BPM detection: expected ~${String(bpm)}, got ${String(result.bpm)}`);
    process.exit(1);
  }
  console.log(`1/1 checks passed (detected ${String(result.bpm)} BPM)`);
} else {
  const { OggVorbisDecoder } = (await import('@wasm-audio-decoders/ogg-vorbis' as string)) as {
    OggVorbisDecoder: new () => { ready: Promise<void>; decodeFile(data: Uint8Array): Promise<{ channelData: Float32Array[]; sampleRate: number }>; free(): void };
  };
  for (const dir of dirs) {
    const files = readdirSync(dir);
    const song = files.find((name) => /\.(ogg|egg)$/i.test(name));
    const infoName = files.find((name) => name.toLowerCase() === 'info.dat')!;
    const info = JSON.parse(readFileSync(`${dir}/${infoName}`, 'utf8'));
    if (song === undefined) continue;
    const decoder = new OggVorbisDecoder();
    await decoder.ready;
    const decoded = await decoder.decodeFile(new Uint8Array(readFileSync(`${dir}/${song}`)));
    const t0 = performance.now();
    const result = detectBpm(decoded.channelData, decoded.sampleRate);
    console.log(dir.split('/').at(-1), 'info', info._beatsPerMinute ?? info.audio?.bpm, 'offset', info._songTimeOffset, '→', JSON.stringify({ ...result, firstBeat: result.firstBeat.toFixed(3) }), `${(performance.now() - t0).toFixed(0)} ms`);
    decoder.free();
  }
}
