import { NativeModule, requireNativeModule } from 'expo';

declare class SwUdpModule extends NativeModule<{}> {
  /** Sends one datagram and resolves with the first reply, or null on timeout. */
  request(host: string, port: number, payload: string, timeoutMs: number): Promise<string | null>;
  /** Closes the socket so the next request opens a fresh one. */
  reset(): Promise<void>;
}

export default requireNativeModule<SwUdpModule>('SwUdp');
