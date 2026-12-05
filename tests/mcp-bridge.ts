import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';

let checks = 0;
let failures = 0;
const check = (ok: boolean, name: string, actual: string) => {
  checks++;
  if (!ok) {
    failures++;
    console.log('FAIL', name, actual.slice(0, 200));
  }
};

const script = path.join(process.cwd(), 'scripts', 'lumatic-mcp.mjs');
const rpcCalls: { method: string; params: Record<string, unknown> }[] = [];
const stub = http.createServer((request, response) => {
  let body = '';
  request.on('data', (chunk: Buffer) => {
    body += chunk.toString('utf8');
  });
  request.on('end', () => {
    if (request.method === 'POST' && request.url === '/rpc') {
      const parsed = JSON.parse(body || '{}') as { method?: string; params?: Record<string, unknown> };
      rpcCalls.push({ method: String(parsed.method ?? ''), params: parsed.params ?? {} });
      if (parsed.method === 'scene.objects' && parsed.params?.action === 'fail_test') {
        response.writeHead(400, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: 'simulated RPC error' }));
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ ok: true, rpcMethod: parsed.method, params: parsed.params, stub: true }));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ beat: 42.5, playing: false, stub: true }));
  });
});

function main() {
  return new Promise<void>((resolve) => {
    stub.listen(0, '127.0.0.1', () => resolve());
  }).then(async () => {
    const address = stub.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;

    const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [script], {
      env: { ...process.env, LUMATIC_AUTOMATION_PORT: String(port) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const responses = new Map<number, unknown>();
    let stdoutBuffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdoutBuffer += chunk;
      let newline = stdoutBuffer.indexOf('\n');
      while (newline >= 0) {
        const line = stdoutBuffer.slice(0, newline).trim();
        stdoutBuffer = stdoutBuffer.slice(newline + 1);
        if (line !== '') {
          const message = JSON.parse(line) as { id?: number };
          if (message.id !== undefined) responses.set(message.id, message);
        }
        newline = stdoutBuffer.indexOf('\n');
      }
    });
    const send = (message: unknown) => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const response = (id: number) => responses.get(id) as { result?: Record<string, unknown>; error?: { message: string } } | undefined;

    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'lumatic_state', arguments: {} } });
    send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'lumatic_seek', arguments: { beat: 12.5 } } });
    send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'lumatic_logs', arguments: { after: 3 } } });
    send({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'lumatic_query', arguments: { from: 10, to: 20, track: 'circle' } } });
    send({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'lumatic_scene', arguments: {} } });
    send({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'lumatic_capture', arguments: { count: 2 } } });
    send({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'lumatic_diff', arguments: { a: 'a.png', b: 'b.png' } } });
    send({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'lumatic_scene_objects', arguments: { action: 'add', groupName: 'Arch', objects: [{ shape: 'Cube', position: [0, 2, 12], scale: [1, 4, 1] }] } } });
    send({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'lumatic_lights_effects', arguments: { action: 'add', kind: 'wave', type: 1, start: 0, end: 8 } } });
    send({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'lumatic_scene_motions', arguments: { action: 'add', target: 'grp:g1', kind: 'audio', eqMode: 'eq', start: 0, end: 16 } } });
    send({ jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'lumatic_batch', arguments: { steps: [{ method: 'mode', params: { mode: 'scene' } }, { method: 'camera', params: { action: 'reset' } }] } } });
    send({ jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'lumatic_scene_objects', arguments: { action: 'fail_test' } } });

    await sleep(2000);
    const init = response(1) as { result?: { serverInfo?: { name?: string } } } | undefined;
    check(init?.result?.serverInfo?.name === 'lumatic', 'initialize answers with the server info', JSON.stringify(init?.result ?? {}));
    const tools = response(2) as { result?: { tools?: { name: string }[] } } | undefined;
    const names = (tools?.result?.tools ?? []).map((tool) => tool.name).join(',');
    check(
      [
        'lumatic_state', 'lumatic_seek', 'lumatic_screenshot', 'lumatic_open', 'lumatic_preview', 'lumatic_difficulty', 'lumatic_difficulties', 'lumatic_logs', 'lumatic_query', 'lumatic_scene', 'lumatic_capture', 'lumatic_diff',
        'lumatic_mode', 'lumatic_camera', 'lumatic_audio_analyze', 'lumatic_bookmarks', 'lumatic_save', 'lumatic_history', 'lumatic_check',
        'lumatic_lights_overview', 'lumatic_lights_layers', 'lumatic_lights_palette', 'lumatic_lights_groups', 'lumatic_lights_clips', 'lumatic_lights_effects', 'lumatic_lights_rings_lasers', 'lumatic_lights_transform',
        'lumatic_scene_overview', 'lumatic_scene_materials', 'lumatic_scene_objects', 'lumatic_scene_groups', 'lumatic_scene_environment', 'lumatic_scene_layers', 'lumatic_scene_keyframes', 'lumatic_scene_motions', 'lumatic_scene_presets',
        'lumatic_notes', 'lumatic_batch',
      ].every((name) => names.includes(name)),
      'tools/list exposes all 40 automation and authoring tools',
      names,
    );
    const state = response(3) as { result?: { content?: { text?: string }[] } } | undefined;
    const stateText = state?.result?.content?.[0]?.text ?? '';
    check(stateText.includes('"beat": 42.5'), 'lumatic_state proxies the editor HTTP server', stateText);
    const seek = response(4) as { result?: { content?: { text?: string }[] } } | undefined;
    check((seek?.result?.content?.[0]?.text ?? '').includes('"beat": 42.5'), 'lumatic_seek returns the resulting state', seek?.result?.content?.[0]?.text ?? '');
    for (const [id, name] of [
      [5, 'lumatic_logs'],
      [6, 'lumatic_query'],
      [7, 'lumatic_scene'],
      [9, 'lumatic_diff'],
    ] as const) {
      const answer = response(id) as { result?: { content?: { text?: string }[] } } | undefined;
      check((answer?.result?.content?.[0]?.text ?? '').includes('stub'), `${name} proxies to the automation server`, answer?.result?.content?.[0]?.text ?? 'no answer');
    }
    const capture = response(8) as { result?: { content?: { text?: string }[] }; error?: { message: string } } | undefined;
    const captureText = capture?.result?.content?.[0]?.text ?? '';
    check(
      captureText.includes('"stub": true') && capture?.error === undefined,
      'lumatic_capture returns a valid response when the server omits frame data',
      captureText || capture?.error?.message || 'no answer',
    );
    for (const [id, expectedMethod] of [
      [10, 'scene.objects'],
      [11, 'lights.effects'],
      [12, 'scene.motions'],
      [13, 'batch'],
    ] as const) {
      const answer = response(id) as { result?: { isError?: boolean; content?: { text?: string }[] } } | undefined;
      const text = answer?.result?.content?.[0]?.text ?? '';
      check(answer?.result?.isError === false && text.includes(`"rpcMethod": "${expectedMethod}"`), `RPC tool #${id} routes to POST /rpc (${expectedMethod})`, text);
    }
    const rpcErr = response(14) as { result?: { isError?: boolean; content?: { text?: string }[] } } | undefined;
    check(
      rpcErr?.result?.isError === true && (rpcErr.result.content?.[0]?.text ?? '').includes('simulated RPC error'),
      'RPC HTTP 400 surfaces clean MCP isError message',
      JSON.stringify(rpcErr?.result ?? {}),
    );

    child.kill();
    stub.close();
    console.log(`${String(checks - failures)}/${String(checks)} checks passed`);
    if (failures > 0) process.exit(1);
  });
}

void main();
