# Virtuoso Control — fase 1

App Android para mover un Sky-Watcher Virtuoso GTi 150P por Wi-Fi, sin SynScan.
Habla directo con el controlador de motores (UDP 11880, protocolo Sky-Watcher).

## Qué hace

- Joystick proporcional: cuanto más lo empujás, más rápido va. La curva es cuadrática, así que cerca del centro es muy fino.
- Velocidad máxima elegible: 8x, 32x, 128x, 400x, 800x sidereal (800x ≈ 3,3°/s).
- Soltás el joystick y el telescopio frena. Si la app pasa a segundo plano, también frena.
- STOP de emergencia: frenado instantáneo de los dos ejes.
- Lectura de los encoders de Az y Alt (el cero es donde estaba el tubo al encender el telescopio, no el norte real).
- Interfaz toda en rojo para no arruinarte la visión nocturna, y la pantalla no se apaga mientras estás conectado.
- Invertir Az / Alt, por si alguna dirección te queda al revés.

Por qué responde mejor que SynScan: los cambios de velocidad se mandan "en caliente" (un solo comando `I`) sin frenar el motor. Solo se frena cuando cambiás de sentido, y a baja velocidad ese frenado es instantáneo.

## Qué NO hace (todavía)

- No sigue objetos (tracking). Cuando soltás, el telescopio queda quieto y el cielo se mueve.
- No hace GoTo ni alineación. Eso es la fase 2.
- No usar al mismo tiempo que SynScan: cerrá SynScan antes de conectar.

## Generar el APK (una sola vez)

Usa un módulo nativo propio (`modules/sw-udp`, en Kotlin), así que **no anda en Expo Go**: hace falta un build.

Opción A: en la nube con EAS (no hace falta Android Studio)

```bash
npm install
npx eas-cli@latest login
npm run build:apk        # = eas build -p android --profile preview
```

Al final te da un link para descargar el APK e instalarlo en el celu.

Opción B: local, con Android Studio/SDK y el celu por USB

```bash
npm install
npx expo run:android
```

## Uso

1. Prendé el telescopio y conectá el celu al Wi-Fi `SynScan_xxxx`. Si Android avisa "sin internet", elegí **mantener conexión**.
2. Abrí la app y tocá **Conectar** (IP por defecto 192.168.4.1).
3. Mové con el joystick. Elegí 8x o 32x para centrar fino en el ocular y 400x u 800x para moverte rápido.

## Probar sin telescopio

```bash
npm run mock    # controlador falso en UDP 11880
npm test        # tests de la lógica de movimiento contra el falso
```

Para usar la app contra el mock: conectá el celu y la PC a la misma red y poné la IP de la PC en la app.

## Si no conecta

- ¿Está SynScan abierta? Cerrala del todo (también de segundo plano).
- ¿El celu sigue en el Wi-Fi del telescopio? Algunos Android se van solos a los datos móviles si la red no tiene internet. La app ata el socket al Wi-Fi, pero si el sistema desconectó la red, no hay nada que hacer.
- Android 17+: la app pide permiso de "red local". Si lo rechazaste, habilitalo en Ajustes → Apps → Virtuoso Control → Permisos (dispositivos cercanos / red local).

## Estructura

- `src/protocol.ts`: codificación del protocolo (hex invertido, estados, períodos)
- `src/mount.ts`: lógica de control (cola de comandos, "el último gana", cambios de sentido seguros)
- `modules/sw-udp`: módulo nativo Android: UDP pedido/respuesta, atado al Wi-Fi
- `App.tsx`: interfaz
- `tools/`: controlador falso y tests
