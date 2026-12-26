# tentacle-sensors

The iPhone's Bluetooth sensor module (docs/feat/mobile-sensors.md, slice S4).

- `ios/SensorHub.swift` — the app's ONE `CBCentralManager`, on the main queue
  (the one owner of its state). State restoration only when the bundle declares
  `bluetooth-central` (read at run time).
- `ios/HrsDriver.swift` — the standard Heart Rate Service driver (0x180D/0x2A37,
  battery 0x180F/0x2A19). The Polar SDK driver is S7.
- `ios/SensorCore/` — Foundation-only parsers and the bounded batcher, tested on
  macOS by `bun run test:swift` (`native-tests/PushCoreTests`, fixture
  `test/fixtures/hrm-2a37-v1.json`).
- `ios/TentacleSensorsAppDelegate.swift` — recreates the central at launch for a
  restoration.
- `app.plugin.js` — the single writer of `NSBluetoothAlwaysUsageDescription` and
  of the `bluetooth-central` background mode, which it writes only when
  `SENSORS_SHIPPABLE` is true (S6) or `TENTACLE_SENSORS_DEV=1` at prebuild.

JS: `src/sensor-native.ts` (the port), `src/sensor-native-expo.ts` (the one
native import), `src/sensor-bridge.ts` (pure mapping to `@tentacle/core`).

A dev build for the device checks: `TENTACLE_SENSORS_DEV=1 bunx expo prebuild -p ios`.
