// Sky-Watcher motor controller protocol (the one the Virtuoso GTi speaks over UDP 11880).
// Commands look like ":<cmd><axis><data>\r". Replies are "=<data>\r" or "!<code>\r".
// Numbers travel as hex with the byte order reversed: 0x123456 -> "563412".

export type AxisId = 1 | 2; // 1 = azimuth, 2 = altitude on an alt-az mount

export const SIDEREAL_DEG_PER_SEC = 360 / 86164.0905;
export const POSITION_OFFSET = 0x800000;

export const ERROR_NAMES: Record<number, string> = {
  0: 'Comando desconocido',
  1: 'Largo de comando inválido',
  2: 'El motor no está detenido',
  3: 'Carácter inválido',
  4: 'Controlador no inicializado',
  5: 'Driver dormido',
  7: 'Entrenamiento PEC en curso',
  8: 'Sin datos PEC válidos',
};

export class MountError extends Error {
  constructor(message: string, public code?: number) {
    super(message);
  }
}

export function encodeHex(value: number, digits: 2 | 6): string {
  const hex = Math.round(value).toString(16).toUpperCase().padStart(digits, '0');
  if (hex.length > digits) throw new RangeError(`${value} no entra en ${digits} dígitos hex`);
  let out = '';
  for (let i = digits; i > 0; i -= 2) out += hex.slice(i - 2, i);
  return out;
}

export function decodeHex(data: string): number {
  let hex = '';
  for (let i = data.length; i > 0; i -= 2) hex += data.slice(Math.max(0, i - 2), i);
  return parseInt(hex, 16);
}

export function buildCommand(cmd: string, axis: 1 | 2 | 3, data = ''): string {
  return `:${cmd}${axis}${data}\r`;
}

/** Returns the data part of a "=" reply, throws on "!" replies. */
export function parseReply(reply: string): string {
  const body = reply.replace(/\r$/, '');
  if (body.startsWith('=')) return body.slice(1);
  if (body.startsWith('!')) {
    const code = parseInt(body.slice(1), 16);
    throw new MountError(ERROR_NAMES[code] ?? `Error ${body}`, code);
  }
  throw new MountError(`Respuesta inesperada: ${JSON.stringify(reply)}`);
}

export interface AxisStatus {
  tracking: boolean; // speed mode (vs goto)
  ccw: boolean;
  fast: boolean;
  running: boolean;
  blocked: boolean;
}

/** Status reply is 3 hex digits. */
export function decodeStatus(data: string): AxisStatus {
  const a = parseInt(data[0], 16);
  const b = parseInt(data[1], 16);
  return {
    tracking: (a & 1) !== 0,
    ccw: (a & 2) !== 0,
    fast: (a & 4) !== 0,
    running: (b & 1) !== 0,
    blocked: (b & 2) !== 0,
  };
}

/**
 * Motion mode for speed slewing: first digit "1" = speed (tracking) mode, low-speed
 * timing. Motor boards 3.xx drive one step per timer interrupt, so this mode covers the
 * whole speed range. Second digit: 0 = forward, 1 = reverse.
 */
export function slewModeData(reverse: boolean): string {
  return `1${reverse ? 1 : 0}`;
}

/** T1 preset for a given speed: timer ticks between steps. */
export function stepPeriod(degPerSec: number, countsPerRev: number, timerFreq: number): number {
  const countsPerSec = (Math.abs(degPerSec) * countsPerRev) / 360;
  if (countsPerSec <= 0) return 0xffffff;
  return Math.min(0xffffff, Math.max(1, Math.round(timerFreq / countsPerSec)));
}
