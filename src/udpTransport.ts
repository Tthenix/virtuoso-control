import SwUdp from '../modules/sw-udp/src/SwUdpModule';
import type { Transport } from './mount';

export const DEFAULT_HOST = '192.168.4.1';
export const DEFAULT_PORT = 11880;

export function udpTransport(host: string, port = DEFAULT_PORT): Transport {
  return {
    request: (payload, timeoutMs) => SwUdp.request(host, port, payload, timeoutMs),
  };
}

export function resetUdp(): Promise<void> {
  return SwUdp.reset();
}
