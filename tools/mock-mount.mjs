// Fake Virtuoso GTi motor controller on UDP, for testing without the telescope.
// Usage: node tools/mock-mount.mjs [port]   (default 11880)
// It rejects mode changes while an axis is moving, like the real controller does.
import dgram from 'node:dgram';

const CPR = 3628800;
const TMR = 62500;
const port = Number(process.argv[2] ?? 11880);

const enc = (v, d = 6) => {
  const h = v.toString(16).toUpperCase().padStart(d, '0');
  let o = '';
  for (let i = d; i > 0; i -= 2) o += h.slice(i - 2, i);
  return o;
};
const dec = (s) => {
  let h = '';
  for (let i = s.length; i > 0; i -= 2) h += s.slice(Math.max(0, i - 2), i);
  return parseInt(h, 16);
};

const axes = {
  1: { pos: 0, speed: 0, running: false, reverse: false, period: 0xffffff, stopAt: 0 },
  2: { pos: 0, speed: 0, running: false, reverse: false, period: 0xffffff, stopAt: 0 },
};
let last = Date.now();
function tick() {
  const now = Date.now();
  const dt = (now - last) / 1000;
  last = now;
  for (const a of Object.values(axes)) {
    if (!a.running) continue;
    a.pos += (a.reverse ? -1 : 1) * a.speed * dt;
    if (a.stopAt && now >= a.stopAt) { a.running = false; a.speed = 0; a.stopAt = 0; }
  }
}

export const log = [];
function handle(msg) {
  tick();
  const m = /^:([A-Za-z])([123])([0-9A-F]*)\r$/.exec(msg);
  if (!m) return '!3\r';
  const [, cmd, ch, data] = m;
  const ids = ch === '3' ? [1, 2] : [Number(ch)];
  const a = axes[ids[0]];
  switch (cmd) {
    case 'e': return '=0351CF\r';
    case 'a': return `=${enc(CPR)}\r`;
    case 'b': return `=${enc(TMR)}\r`;
    case 'g': return '=10\r';
    case 'F': return '=\r';
    case 'j': return `=${enc(Math.round(a.pos) + 0x800000)}\r`;
    case 'f': {
      const d1 = 1 | (a.reverse ? 2 : 0);
      const d2 = a.running ? 1 : 0;
      return `=${d1}${d2}1\r`;
    }
    case 'G':
      if (ids.some((i) => axes[i].running)) return '!2\r';
      ids.forEach((i) => (axes[i].reverse = data[1] === '1'));
      return '=\r';
    case 'I': {
      const p = dec(data);
      ids.forEach((i) => { axes[i].period = p; if (axes[i].running && !axes[i].stopAt) axes[i].speed = TMR / p; });
      return '=\r';
    }
    case 'J':
      ids.forEach((i) => { const x = axes[i]; x.running = true; x.stopAt = 0; x.speed = TMR / x.period; });
      return '=\r';
    case 'K':
      ids.forEach((i) => { const x = axes[i]; if (x.running && !x.stopAt) x.stopAt = Date.now() + 250; });
      return '=\r';
    case 'L':
      ids.forEach((i) => { const x = axes[i]; x.running = false; x.speed = 0; x.stopAt = 0; });
      return '=\r';
    default: return '!0\r';
  }
}

export function start(p = port) {
  setInterval(tick, 10).unref();
  const sock = dgram.createSocket('udp4');
  sock.on('message', (buf, rinfo) => {
    const msg = buf.toString('ascii');
    const reply = handle(msg);
    log.push([msg.trim(), reply.trim()]);
    setTimeout(() => sock.send(reply, rinfo.port, rinfo.address), 5);
  });
  sock.bind(p, () => console.log(`mock mount on udp ${p}`));
  return { sock, axes, log };
}

if (import.meta.url === `file://${process.argv[1]}`) start();
