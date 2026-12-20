import { StatusBar } from 'expo-status-bar';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  PanResponder,
  PermissionsAndroid,
  Platform,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Mount } from './src/mount';
import { SIDEREAL_DEG_PER_SEC } from './src/protocol';
import { DEFAULT_HOST, resetUdp, udpTransport } from './src/udpTransport';

// Night-vision palette: red on black only.
const C = {
  bg: '#000000',
  panel: '#140000',
  line: '#3a0000',
  dim: '#7a1010',
  text: '#ff3b3b',
  bright: '#ff5555',
  hot: '#ff1a1a',
};

const SPEEDS = [
  { label: '8x', mult: 8 },
  { label: '32x', mult: 32 },
  { label: '128x', mult: 128 },
  { label: '400x', mult: 400 },
  { label: '800x', mult: 800 },
];

const DEAD_ZONE = 0.12;
const JOY_R = 120;
const KNOB_R = 42;

/** Stick deflection (-1..1) -> speed. Squared curve = fine control near the center. */
function curve(v: number, maxDegS: number): number {
  const a = Math.abs(v);
  if (a < DEAD_ZONE) return 0;
  const t = Math.min(1, (a - DEAD_ZONE) / (1 - DEAD_ZONE));
  const q = Math.round(t * t * 40) / 40; // quantize so tiny finger wobble doesn't spam the mount
  return q === 0 ? 0 : Math.sign(v) * q * maxDegS;
}

type ConnState = 'off' | 'connecting' | 'on' | 'error';

function Joystick(props: {
  enabled: boolean;
  onMove: (x: number, y: number) => void;
  onRelease: () => void;
}) {
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const cb = useRef(props);
  cb.current = props;

  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => cb.current.enabled,
      onMoveShouldSetPanResponder: () => cb.current.enabled,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => setKnob({ x: 0, y: 0 }),
      onPanResponderMove: (_, g) => {
        let x = g.dx;
        let y = g.dy;
        const d = Math.hypot(x, y);
        if (d > JOY_R) {
          x *= JOY_R / d;
          y *= JOY_R / d;
        }
        setKnob({ x, y });
        cb.current.onMove(x / JOY_R, -y / JOY_R);
      },
      onPanResponderRelease: () => {
        setKnob({ x: 0, y: 0 });
        cb.current.onRelease();
      },
      onPanResponderTerminate: () => {
        setKnob({ x: 0, y: 0 });
        cb.current.onRelease();
      },
    }),
  ).current;

  return (
    <View
      {...responder.panHandlers}
      style={[styles.joyBase, !props.enabled && { opacity: 0.35 }]}
    >
      <View style={styles.joyCrossH} />
      <View style={styles.joyCrossV} />
      <View style={styles.joyDead} />
      <View
        style={[styles.knob, { transform: [{ translateX: knob.x }, { translateY: knob.y }] }]}
      />
      <Text style={[styles.joyLabel, { top: 8 }]}>ALT +</Text>
      <Text style={[styles.joyLabel, { bottom: 8 }]}>ALT −</Text>
      <Text style={[styles.joyLabel, { left: 10, top: JOY_R + KNOB_R / 2 - 8 }]}>AZ −</Text>
      <Text style={[styles.joyLabel, { right: 10, top: JOY_R + KNOB_R / 2 - 8 }]}>AZ +</Text>
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <Controller />
    </SafeAreaProvider>
  );
}

function Controller() {
  const [host, setHost] = useState(DEFAULT_HOST);
  const [conn, setConn] = useState<ConnState>('off');
  const [message, setMessage] = useState('Conectá el celu al Wi-Fi SynScan_xxxx y cerrá la app SynScan.');
  const [version, setVersion] = useState('');
  const [speedIdx, setSpeedIdx] = useState(2);
  const [invAz, setInvAz] = useState(false);
  const [invAlt, setInvAlt] = useState(false);
  const [pos, setPos] = useState<{ 1: number; 2: number } | null>(null);
  const [rates, setRates] = useState({ az: 0, alt: 0 });

  const mountRef = useRef<Mount | null>(null);
  const activeRef = useRef(false);
  const failRef = useRef(0);

  const maxDegS = SPEEDS[speedIdx].mult * SIDEREAL_DEG_PER_SEC;

  const connect = useCallback(async () => {
    setConn('connecting');
    setMessage('Conectando…');
    try {
      if (Platform.OS === 'android' && Number(Platform.Version) >= 37) {
        // Android 17+ gates local network traffic behind this runtime permission.
        await PermissionsAndroid.request('android.permission.ACCESS_LOCAL_NETWORK' as never);
      }
      await resetUdp();
      const m = new Mount(udpTransport(host.trim()));
      m.onError = (e) => setMessage(`⚠ ${e.message}`);
      await m.connect();
      mountRef.current = m;
      failRef.current = 0;
      setVersion(m.version);
      setConn('on');
      setMessage('Listo. Arrastrá el joystick. Soltar = frena.');
      activateKeepAwakeAsync('mount').catch(() => undefined);
    } catch (e) {
      mountRef.current = null;
      setConn('error');
      setMessage(`No conecta: ${(e as Error).message}`);
    }
  }, [host]);

  const disconnect = useCallback(async () => {
    const m = mountRef.current;
    mountRef.current = null;
    setConn('off');
    setPos(null);
    deactivateKeepAwake('mount').catch(() => undefined);
    await m?.stopAll().catch(() => undefined);
    setMessage('Desconectado.');
  }, []);

  const onMove = useCallback(
    (x: number, y: number) => {
      const m = mountRef.current;
      if (!m) return;
      activeRef.current = true;
      const az = curve(x, maxDegS) * (invAz ? -1 : 1);
      const alt = curve(y, maxDegS) * (invAlt ? -1 : 1);
      setRates({ az, alt });
      m.setRate(1, az);
      m.setRate(2, alt);
    },
    [maxDegS, invAz, invAlt],
  );

  const onRelease = useCallback(() => {
    activeRef.current = false;
    setRates({ az: 0, alt: 0 });
    mountRef.current?.stopAll().catch(() => undefined);
  }, []);

  const emergency = useCallback(() => {
    activeRef.current = false;
    setRates({ az: 0, alt: 0 });
    mountRef.current?.stopAll(true).catch(() => undefined);
    setMessage('STOP.');
  }, []);

  // Read encoder positions while idle; notice if the link dies.
  useEffect(() => {
    if (conn !== 'on') return;
    const id = setInterval(async () => {
      const m = mountRef.current;
      if (!m || activeRef.current || m.busy) return;
      try {
        setPos(await m.positions());
        failRef.current = 0;
      } catch {
        failRef.current += 1;
        if (failRef.current >= 3) {
          setConn('error');
          setMessage('Se perdió la conexión con el telescopio.');
        }
      }
    }, 500);
    return () => clearInterval(id);
  }, [conn]);

  // Never leave the scope moving if the app goes to background.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') {
        activeRef.current = false;
        mountRef.current?.stopAll().catch(() => undefined);
      }
    });
    return () => sub.remove();
  }, []);

  const connected = conn === 'on';

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar style="light" />

      <View style={styles.header}>
        <Text style={styles.title}>Virtuoso GTi</Text>
        <Text style={styles.sub}>
          {connected ? `Conectado · MC ${version}` : conn === 'connecting' ? 'Conectando…' : 'Sin conexión'}
        </Text>
      </View>

      <View style={styles.row}>
        <TextInput
          value={host}
          onChangeText={setHost}
          editable={!connected}
          style={styles.input}
          keyboardType="numbers-and-punctuation"
          autoCapitalize="none"
          placeholderTextColor={C.dim}
        />
        <Pressable
          onPress={connected ? disconnect : connect}
          disabled={conn === 'connecting'}
          style={({ pressed }) => [styles.btn, pressed && styles.pressed]}
        >
          <Text style={styles.btnText}>{connected ? 'Desconectar' : 'Conectar'}</Text>
        </Pressable>
      </View>

      <Text style={styles.msg}>{message}</Text>

      <View style={styles.readout}>
        <View style={styles.cell}>
          <Text style={styles.cellLabel}>Eje Az</Text>
          <Text style={styles.cellValue}>{pos ? `${pos[1].toFixed(2)}°` : '—'}</Text>
          <Text style={styles.cellRate}>{(rates.az * 3600).toFixed(0)}″/s</Text>
        </View>
        <View style={styles.cell}>
          <Text style={styles.cellLabel}>Eje Alt</Text>
          <Text style={styles.cellValue}>{pos ? `${pos[2].toFixed(2)}°` : '—'}</Text>
          <Text style={styles.cellRate}>{(rates.alt * 3600).toFixed(0)}″/s</Text>
        </View>
      </View>

      <View style={styles.joyWrap}>
        <Joystick enabled={connected} onMove={onMove} onRelease={onRelease} />
      </View>

      <Text style={styles.section}>Velocidad máxima del joystick</Text>
      <View style={styles.speeds}>
        {SPEEDS.map((s, i) => (
          <Pressable
            key={s.label}
            onPress={() => setSpeedIdx(i)}
            style={[styles.chip, i === speedIdx && styles.chipOn]}
          >
            <Text style={[styles.chipText, i === speedIdx && styles.chipTextOn]}>{s.label}</Text>
          </Pressable>
        ))}
      </View>

      <View style={styles.toggles}>
        <View style={styles.toggle}>
          <Text style={styles.toggleText}>Invertir Az</Text>
          <Switch value={invAz} onValueChange={setInvAz} trackColor={{ false: C.line, true: C.dim }} thumbColor={C.text} />
        </View>
        <View style={styles.toggle}>
          <Text style={styles.toggleText}>Invertir Alt</Text>
          <Switch value={invAlt} onValueChange={setInvAlt} trackColor={{ false: C.line, true: C.dim }} thumbColor={C.text} />
        </View>
      </View>

      <Pressable
        onPress={emergency}
        disabled={!connected}
        style={({ pressed }) => [styles.stop, pressed && styles.pressed, !connected && { opacity: 0.35 }]}
      >
        <Text style={styles.stopText}>STOP</Text>
      </Pressable>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg, paddingHorizontal: 16, paddingTop: 8 },
  header: { marginBottom: 10 },
  title: { color: C.bright, fontSize: 24, fontWeight: '700' },
  sub: { color: C.dim, fontSize: 14, marginTop: 2 },
  row: { flexDirection: 'row', gap: 8 },
  input: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.panel,
    color: C.text,
    borderRadius: 8,
    paddingHorizontal: 12,
    fontSize: 16,
  },
  btn: {
    flexShrink: 0,
    borderWidth: 1,
    borderColor: C.dim,
    borderRadius: 8,
    paddingHorizontal: 16,
    justifyContent: 'center',
    backgroundColor: C.panel,
  },
  btnText: { color: C.bright, fontSize: 16, fontWeight: '600' },
  pressed: { opacity: 0.6 },
  msg: { color: C.dim, fontSize: 13, marginVertical: 10, minHeight: 34 },
  readout: { flexDirection: 'row', gap: 10 },
  cell: {
    flex: 1,
    backgroundColor: C.panel,
    borderColor: C.line,
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    alignItems: 'center',
  },
  cellLabel: { color: C.dim, fontSize: 12 },
  cellValue: { color: C.bright, fontSize: 26, fontVariant: ['tabular-nums'], fontWeight: '600' },
  cellRate: { color: C.dim, fontSize: 12, fontVariant: ['tabular-nums'] },
  joyWrap: { alignItems: 'center', marginVertical: 18 },
  joyBase: {
    width: JOY_R * 2 + KNOB_R,
    height: JOY_R * 2 + KNOB_R,
    borderRadius: JOY_R + KNOB_R / 2,
    borderWidth: 2,
    borderColor: C.line,
    backgroundColor: C.panel,
    alignItems: 'center',
    justifyContent: 'center',
  },
  joyCrossH: { position: 'absolute', height: 1, width: '80%', backgroundColor: C.line },
  joyCrossV: { position: 'absolute', width: 1, height: '80%', backgroundColor: C.line },
  joyDead: {
    position: 'absolute',
    width: JOY_R * 2 * DEAD_ZONE + KNOB_R * 2,
    height: JOY_R * 2 * DEAD_ZONE + KNOB_R * 2,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: C.line,
    borderStyle: 'dashed',
  },
  knob: {
    width: KNOB_R * 2,
    height: KNOB_R * 2,
    borderRadius: KNOB_R,
    backgroundColor: '#3d0000',
    borderWidth: 2,
    borderColor: C.text,
  },
  joyLabel: { position: 'absolute', color: C.dim, fontSize: 11, fontWeight: '600' },
  section: { color: C.dim, fontSize: 12, marginBottom: 6 },
  speeds: { flexDirection: 'row', gap: 6 },
  chip: {
    flex: 1,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
    backgroundColor: C.panel,
  },
  chipOn: { borderColor: C.text, backgroundColor: '#2a0000' },
  chipText: { color: C.dim, fontSize: 15, fontWeight: '600' },
  chipTextOn: { color: C.bright },
  toggles: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 12 },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  toggleText: { color: C.dim, fontSize: 14 },
  stop: {
    marginTop: 'auto',
    marginBottom: 18,
    backgroundColor: '#2a0000',
    borderColor: C.hot,
    borderWidth: 2,
    borderRadius: 14,
    paddingVertical: 18,
    alignItems: 'center',
  },
  stopText: { color: C.hot, fontSize: 26, fontWeight: '800', letterSpacing: 4 },
});
