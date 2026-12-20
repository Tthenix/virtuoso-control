// Drives the real Mount class against the mock controller over UDP.
// Run: npx tsx tools/test-mount.ts
import dgram from 'node:dgram';
import assert from 'node:assert/strict';
// @ts-ignore plain JS helper
import { start } from './mock-mount.mjs';
import { Mount, Transport } from '../src/mount';
import { decodeHex, encodeHex, stepPeriod } from '../src/protocol';

const PORT = 11999;
const mock = start(PORT);

function nodeTransport(): Transport {
  const sock = dgram.createSocket('udp4');
  let waiter: ((s: string) => void) | null = null;
  sock.on('message', (b) => { const w = waiter; waiter = null; w?.(b.toString('ascii')); });
  return {
    request: (payload, timeoutMs) =>
      new Promise((resolve) => {
        const t = setTimeout(() => { waiter = null; resolve(null); }, timeoutMs);
        waiter = (s) => { clearTimeout(t); resolve(s); };
        sock.send(payload, PORT, '127.0.0.1');
      }),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errors: Error[] = [];

(async () => {
  // Encoding sanity
  assert.equal(encodeHex(0x123456, 6), '563412');
  assert.equal(decodeHex('563412'), 0x123456);
  assert.equal(stepPeriod(1, 3628800, 62500), Math.round(62500 / 10080));

  const m = new Mount(nodeTransport());
  m.onError = (e) => errors.push(e);
  await m.connect();
  assert.equal(m.version, '3.51.CF');
  assert.equal(m.countsPerRev[1], 3628800);

  mock.log.length = 0;
  m.setRate(1, 1.0);
  await sleep(150);
  assert.ok(mock.axes[1].running, 'eje 1 en movimiento');
  assert.equal(mock.axes[1].reverse, false);

  // Speed change in the same direction: only an I command, no stop.
  mock.log.length = 0;
  m.setRate(1, 2.0);
  await sleep(100);
  assert.deepEqual(mock.log.map((l: string[]) => l[0][1]), ['I']);

  // Reverse: stop, wait, new mode, start.
  m.setRate(1, -0.5);
  await sleep(700);
  assert.ok(mock.axes[1].running && mock.axes[1].reverse, 'eje 1 invertido');

  // Both axes + release
  m.setRate(2, 0.2);
  await sleep(150);
  assert.ok(mock.axes[2].running);
  await m.stopAll();
  await sleep(400);
  assert.ok(!mock.axes[1].running && !mock.axes[2].running, 'todo detenido');

  // Emergency stop while moving fast
  m.setRate(1, 3);
  m.setRate(2, -3);
  await sleep(150);
  await m.stopAll(true);
  await sleep(50);
  assert.ok(!mock.axes[1].running && !mock.axes[2].running, 'STOP de emergencia');

  // Rapid joystick jitter must never produce controller errors
  for (let i = 0; i < 60; i++) {
    m.setRate(1, Math.sin(i / 3) * 2);
    m.setRate(2, Math.cos(i / 4) * 1.5);
    await sleep(15);
  }
  await m.stopAll();
  await sleep(800);
  const pos = await m.positions();
  const allLog = mock.log as string[][];
  const bad = allLog.filter((l) => l[1].startsWith('!'));
  assert.equal(bad.length, 0, `errores del controlador: ${JSON.stringify(bad)}`);
  assert.equal(errors.length, 0, `errores: ${errors.map((e) => e.message)}`);
  assert.ok(!mock.axes[1].running && !mock.axes[2].running, 'quieto al final');
  console.log('posiciones', pos, 'comandos en jitter:', allLog.length);
  console.log('OK: todas las pruebas pasaron');
  process.exit(0);
})().catch((e) => { console.error('FALLO:', e); process.exit(1); });
