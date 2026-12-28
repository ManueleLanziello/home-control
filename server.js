import http from 'node:http';
import crypto from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { DeviceRoleStore, HOME_SENSOR_ROLES, POND_PLUG_ROLES } from './src/device-roles.js';
import { verifyTapoP105 } from '@smarthome/core';
import { createPondPlugRuntime, isPondPlug, POND_PLUG_ADAPTER, runtimeDevice } from './src/pond-plug-runtime.js';
import { createPondController } from './src/pond-safety.js';
import { PondHeatingStore } from './src/pond-heating-store.js';
import { PondHeatingController } from './src/pond-heating-controller.js';
import { pondPlugOwnership, requirePondPlugOwner } from './src/pond-ownership.js';
import { HomeCameraRuntime, OWNED_CAMERA_ADAPTER } from './src/camera-runtime.js';
import { CameraWakeScheduler } from './src/camera-wake-scheduler.js';
import { verifyDewinSensor } from './src/dewin-verifier.js';
import { HardwareRegistryStore, defaultHardwareRegistry, normalizeMac } from './src/hardware-registry.js';
import { createHomeWt200Runtime } from './src/wt200-runtime.js';
import { HomeCiarraRuntime, createHomeCiarraRuntime } from './src/ciarra-runtime.js';
import { HomeStatusRuntime, HOME_ROLES, normalizeThermostat } from './src/home-status.js';
import { connect as connectMqtt } from 'mqtt';
import { HomeZigbeeSensorRuntime, lightLogicalIds } from './src/zigbee-sensor-runtime.js';
import { ZIGBEE_SENSOR_CONFIG } from './config/zigbee-sensors.js';
import { WEATHER_CONFIG } from './config/weather.js';
import { WeatherService } from './src/weather-service.js';
import { AlarmRuntime, normalizeSirenSettings } from './src/alarm-runtime.js';
import { AlarmAuthorization } from './src/alarm-auth.js';
import { AlarmSirenController } from './src/alarm-siren-controller.js';
import { SensorThresholdStore, DEFAULT_DOOR_VOICE } from './src/sensor-threshold-store.js';
import { DoorVoiceAutomation } from './src/door-voice-automation.js';
import { TemperatureVoiceAutomation } from './src/temperature-voice-automation.js';
import { CameraAlarmAutomationStore } from './src/camera-alarm-automation-store.js';
import { CameraAlarmAutomation } from './src/camera-alarm-automation.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_ROOT = path.join(ROOT, 'public');
const ENV_FILE = path.join(ROOT, '.env');
if (existsSync(ENV_FILE)) loadEnvFile(ENV_FILE);
const PORT = Number(process.env.HOME_CONTROL_PORT || process.env.PORT || 3001);
const HOST = process.env.HOME_CONTROL_HOST || '0.0.0.0';
const HARDWARE_FILE = path.join(ROOT, 'data', 'config', 'hardware.json');
const LOCAL_HARDWARE_FILE = path.join(ROOT, 'data', 'config', 'hardware-local.json');
const ROLE_FILE = path.join(ROOT, 'data', 'config', 'device-roles.json');
const ALARM_STATE_FILE = path.join(ROOT, 'data', 'config', 'alarm-state.json');
const SENSOR_THRESHOLDS_FILE = path.join(ROOT, 'data', 'config', 'sensor-thresholds.json');
const CAMERA_ALARM_AUTOMATION_FILE = path.join(ROOT, 'data', 'config', 'camera-alarm-automation.json');
const POND_HEATING_FILE = path.join(ROOT, 'data', 'config', 'pond-heating.json');

const STATIC_FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/thermostat', ['thermostat.html', 'text/html; charset=utf-8']],
  ['/thermostat.html', ['thermostat.html', 'text/html; charset=utf-8']],
  ['/settings', ['settings.html', 'text/html; charset=utf-8']],
  ['/settings.html', ['settings.html', 'text/html; charset=utf-8']],
  ['/settings.js', ['settings.js', 'text/javascript; charset=utf-8']],
  ['/base-path.js', ['base-path.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/floorplan.css', ['floorplan.css', 'text/css; charset=utf-8']],
  ['/js/ciarra-commands.js', ['js/ciarra-commands.js', 'text/javascript; charset=utf-8']],
  ['/js/light-sound.js', ['js/light-sound.js', 'text/javascript; charset=utf-8']],
  ['/sounds/switch.ogg', ['sounds/switch.ogg', 'audio/ogg']],
  ['/js/floorplan.js', ['js/floorplan.js', 'text/javascript; charset=utf-8']],
  ['/js/pond-popup.js', ['js/pond-popup.js', 'text/javascript; charset=utf-8']],
  ['/js/camera-events-popup.js', ['js/camera-events-popup.js', 'text/javascript; charset=utf-8']],
  ['/js/floorplan-clock.js', ['js/floorplan-clock.js', 'text/javascript; charset=utf-8']],
  ['/js/floorplan-config.js', ['js/floorplan-config.js', 'text/javascript; charset=utf-8']],
  ['/js/floorplan-state.js', ['js/floorplan-state.js', 'text/javascript; charset=utf-8']],
  ['/js/sensor-popup.js', ['js/sensor-popup.js', 'text/javascript; charset=utf-8']],
  ['/js/alarm-floorplan.js', ['js/alarm-floorplan.js', 'text/javascript; charset=utf-8']],
  ['/js/alarm-audio.js', ['js/alarm-audio.js', 'text/javascript; charset=utf-8']],
  ['/js/dashboard.js', ['js/dashboard.js', 'text/javascript; charset=utf-8']],
  ['/js/boiler-schedule.js', ['js/boiler-schedule.js', 'text/javascript; charset=utf-8']],
  ['/js/thermostat.js', ['js/thermostat.js', 'text/javascript; charset=utf-8']],
  ['/assets/floorplan/neon-floorplan.svg', ['assets/floorplan/neon-floorplan.svg', 'image/svg+xml']],
  ['/design/LAYER-00.svg', ['../design/LAYER-00.svg', 'image/svg+xml']],
  ['/design/LAYER-01.svg', ['../design/LAYER-01.svg', 'image/svg+xml']],
  ['/pwa.js', ['pwa.js', 'text/javascript; charset=utf-8']],
  ['/service-worker.js', ['service-worker.js', 'text/javascript; charset=utf-8']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json; charset=utf-8']],
  ['/icons/home-control.svg', ['icons/home-control.svg', 'image/svg+xml']],
]);

async function serveStatic(response, pathname) {
  const designName = /^\/design\/([a-zA-Z0-9_-]+\.svg)$/.exec(pathname)?.[1];
  const alarmSound = /^\/sounds\/alarm\/(alarm-(?:disarmed|partial|arming-[123]|armed|blocked|intrusion|active|intrusion-(?:dw[1-8]|pr1)|warning-(?:prefix|and|minute-[123]|seconds-(?:[1-9]|[1-5][0-9])))\.ogg)$/.exec(pathname)?.[1];
  const temperatureSound = /^\/sounds\/alarm\/(temperature-(?:low|room-(?:cucina|camera|salotto|cameretta|laghetto))\.ogg)$/.exec(pathname)?.[1];
  const doorSound = pathname === '/sounds/alarm/door-open-warning.ogg' ? 'door-open-warning.ogg' : null;
  const sound = alarmSound || temperatureSound || doorSound;
  const entry = designName ? [`../design/${designName}`, 'image/svg+xml'] : sound ? [`sounds/alarm/${sound}`, 'audio/ogg'] : STATIC_FILES.get(pathname);
  if (!entry) return false;

  const [fileName, contentType] = entry;
  try {
    const content = await readFile(path.join(PUBLIC_ROOT, fileName));
    response.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(content);
  } catch (error) {
    if (pathname === '/sounds/switch.ogg' && error.code === 'ENOENT') {
      response.writeHead(204, { 'Cache-Control': 'no-store' });
      response.end();
      return true;
    }
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Risorsa non trovata');
  }
  return true;
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  let body = '';
  for await (const chunk of request) body += chunk;
  try { return JSON.parse(body); } catch { return null; }
}

function isSchedulePayload(value) {
  const validPeriod = (period) => Number.isInteger(period?.hour) && Number.isInteger(period?.minute) && Number.isFinite(period?.temperature);
  const validPattern = value?.weekPattern === undefined || ['5+2', '6+1', '7'].includes(value.weekPattern);
  const validNormal = Array.isArray(value?.normalPeriods) && value.normalPeriods.length === 6 && value.normalPeriods.every(validPeriod);
  const restRequired = value?.weekPattern !== '7';
  const validRest = (!restRequired && value?.restDayPeriods === undefined)
    || (Array.isArray(value?.restDayPeriods) && value.restDayPeriods.length === 2 && value.restDayPeriods.every(validPeriod));
  return Boolean(value && validPattern && validNormal && validRest);
}

const HOME_SENSOR_ROLE_LABELS = Object.freeze({
  S1: 'temperature_cucina', S2: 'temperature_camera', S3: null, S4: 'temperature_cameretta', S5: 'temperature_giardino',
});

function dewinRecord(input, id = `dewin-${crypto.randomUUID()}`) {
  const alias = String(input?.alias || '').trim();
  const tuyaDeviceId = String(input?.tuyaDeviceId || '').trim();
  if (!alias || !tuyaDeviceId) throw new Error('Nome e ID Tuya sono obbligatori.');
  return {
    id, alias, model: 'T & H Sensor with external probe', manufacturer: 'Dewin', type: 'Sensore temperatura e umidità',
    protocol: 'tuya-cloud', connectionType: 'cloud', identity: { tuyaDeviceId }, metadata: { adapter: 'dewin-tuya' },
    configurationStatus: 'complete', verificationStatus: 'pending', verifiedAt: null,
  };
}

function cameraRecord(input, id = `camera-${crypto.randomUUID()}`) {
  const alias = String(input?.alias || '').trim(); const ip = String(input?.ip || '').trim(); const mac = String(input?.mac || '').trim();
  if (!alias || !ip) throw new Error('Nome e IP camera sono obbligatori.');
  return { id, alias, model: 'C410', manufacturer: 'TP-Link Tapo', type: 'Telecamera IP', protocol: 'pytapo-https', connectionType: 'lan',
    identity: mac ? { mac } : {}, connection: { ip }, metadata: { adapter: OWNED_CAMERA_ADAPTER },
    configurationStatus: 'complete', verificationStatus: 'pending', verifiedAt: null };
}

async function sendCameraImage(response, imagePath) {
  if (!imagePath) return sendJson(response, 404, { error: 'Nessuna immagine camera disponibile.' });
  const content = await readFile(imagePath);
  response.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': content.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(content);
}
function plugRecord(input, id = `pond-plug-${crypto.randomUUID()}`) {
  const alias = String(input?.alias || '').trim(); const ip = String(input?.ip || '').trim(); const mac = String(input?.mac || '').trim();
  if (!alias || !ip) throw new Error('Nome e IP presa sono obbligatori.');
  if (String(input?.model || 'P105').trim().toUpperCase() !== 'P105') throw new Error('Modello presa non supportato.');
  return { id, alias, model: 'P105', manufacturer: 'TP-Link Tapo', type: 'Presa smart', protocol: 'tpap', connectionType: 'lan', identity: mac ? { mac } : {}, connection: { ip }, metadata: { adapter: POND_PLUG_ADAPTER }, configurationStatus: 'complete', verificationStatus: 'pending', verifiedAt: null };
}
function validatePlugRole(role, id, assignments) {
  if (!['none', ...POND_PLUG_ROLES].includes(role)) throw new Error('Ruolo presa Pond non valido.');
  if (role !== 'none' && Object.entries(assignments).some(([other, assigned]) => other !== id && assigned === role)) {
    const error = new Error('Ruolo già assegnato a un’altra presa.'); error.code = 'POND_ROLE_CONFLICT'; throw error;
  }
}
function validatePlugIdentity(device, devices) {
  const mac = device.identity?.mac ? normalizeMac(device.identity.mac) : null;
  for (const other of devices.filter(item => item.id !== device.id && isPondPlug(item))) {
    if (other.connection?.ip === device.connection.ip) throw new Error('Indirizzo IP già assegnato a un’altra presa.');
    if (mac && other.identity?.mac && normalizeMac(other.identity.mac) === mac) throw new Error('Indirizzo MAC già assegnato a un’altra presa.');
  }
}
export function matchingMac(expected, detected) {
  return normalizeMac(expected) === normalizeMac(detected);
}

function sendCameraRecording(request, response, recording) {
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    Promise.resolve(recording.release?.() || recording.cleanup?.()).catch(() => {});
  };
  const range = request.headers.range;
  let start = 0; let end = recording.size - 1; let status = 200;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2])) {
      release(); response.writeHead(416, { 'Content-Range': `bytes */${recording.size}`, 'Accept-Ranges': 'bytes' }); response.end(); return;
    }
    if (match[1]) start = Number(match[1]); else start = Math.max(0, recording.size - Number(match[2]));
    if (match[2]) end = Math.min(end, Number(match[2]));
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= recording.size) {
      release(); response.writeHead(416, { 'Content-Range': `bytes */${recording.size}`, 'Accept-Ranges': 'bytes' }); response.end(); return;
    }
    status = 206;
  }
  const stream = createReadStream(recording.path, { start, end });
  stream.once('error', () => { release(); if (!response.headersSent) sendJson(response, 503, { error: 'Video non disponibile' }); else response.destroy(); });
  stream.once('close', release);
  request.once('aborted', () => stream.destroy());
  response.once('close', () => { if (!response.writableEnded) stream.destroy(); });
  response.writeHead(status, {
    'Content-Type': 'video/mp4', 'Content-Length': end - start + 1, 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes',
    ...(status === 206 ? { 'Content-Range': `bytes ${start}-${end}/${recording.size}` } : {}),
    'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline',
  });
  stream.pipe(response);
}

export function createHomeControlServer({
  hardwareStore = new HardwareRegistryStore({ filePath: LOCAL_HARDWARE_FILE, sourceFilePath: HARDWARE_FILE, defaults: defaultHardwareRegistry() }),
  roleStore = new DeviceRoleStore({ filePath: ROLE_FILE }),
  thermostatRuntime = null,
  hoodRuntime = null,
  zigbeeRuntime = null,
  createSensorRuntime,
  verifySensor = verifyDewinSensor,
  verifyPlug = verifyTapoP105,
  plugRuntime = null,
  pondOwner = () => pondPlugOwnership(),
  pondHeatingStore = new PondHeatingStore({ filePath: POND_HEATING_FILE }),
  pondHeatingController = null,
  cameraRuntime = null,
  cameraWakeScheduler = null,
  weatherService = null,
  alarmStore = new AlarmRuntime({ filePath: ALARM_STATE_FILE }),
  sensorThresholdStore = new SensorThresholdStore({ filePath: SENSOR_THRESHOLDS_FILE }),
  temperatureVoiceAutomation = null,
  cameraAlarmAutomationStore = new CameraAlarmAutomationStore({ filePath: CAMERA_ALARM_AUTOMATION_FILE }),
  cameraAlarmAutomation = null,
  alarmAuthorization = new AlarmAuthorization(),
  alarmSirenController = null,
} = {}) {
  let activeThermostatRuntime = thermostatRuntime;
  let observedThermostatRuntime = null;
  let homeStatus;
  const thermostatEventClients = new Set();
  const ledbarEventClients = new Set();
  const lightEventClients = new Set();
  const doorContactEventClients = new Set();
  const motionSensorEventClients = new Set();
  const sensorEventClients = new Set();
  const pondEventClients = new Set();
  const temperatureVoiceEventClients = new Set();
  const alarmEventClients = new Set();
  const physicalSirenSettings = settings => ({ soundEnabled: settings.soundEnabled, lightEnabled: settings.lightEnabled, soundType: settings.soundType, volumeLevel: settings.volumeLevel, duration: settings.duration });
  const sirenController = alarmSirenController || new AlarmSirenController({ send: active => zigbeeRuntime?.setSirenActive(active), configure: settings => zigbeeRuntime?.setSirenConfiguration(physicalSirenSettings(settings)), logError: () => {} });
  const publishAlarmEvent = event => {
    const payload = `id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of alarmEventClients) { try { client.write(payload); } catch { alarmEventClients.delete(client); } }
  };
  const publishAlarmSirenState = () => {
    const payload = `event: state\ndata: ${JSON.stringify({ siren: zigbeeRuntime?.readSirenSnapshot?.() || null })}\n\n`;
    for (const client of alarmEventClients) { try { client.write(payload); } catch { alarmEventClients.delete(client); } }
  };
  const publishCameraAutomationState = state => {
    const payload = `event: camera-automation\ndata: ${JSON.stringify(state)}\n\n`;
    for (const client of alarmEventClients) { try { client.write(payload); } catch { alarmEventClients.delete(client); } }
  };
  const unsubscribeAlarm = alarmStore.subscribe(event => {
    publishAlarmEvent(event);
    cameraAutomation.handleAlarmEvent?.();
    if (event.type === 'active') void alarmStore.read().then(snapshot => snapshot.intrusion?.active === true && sirenController.activate(snapshot.sirenSettings));
    else if (['arming', 'partial', 'armed', 'intrusion'].includes(event.type)) void sirenController.stopTest?.();
  });
  const publishLedbarState = () => {
    const payload = `data: ${JSON.stringify(zigbeeRuntime?.readLedbarSnapshot?.() || null)}\n\n`;
    for (const client of ledbarEventClients) {
      try { client.write(payload); } catch { ledbarEventClients.delete(client); }
    }
  };
  const publishLightState = () => {
    const payload = `data: ${JSON.stringify(zigbeeRuntime?.readLightsSnapshot?.() || {})}\n\n`;
    for (const client of lightEventClients) {
      try { client.write(payload); } catch { lightEventClients.delete(client); }
    }
  };
  const publishDoorContactState = () => {
    const payload = `data: ${JSON.stringify(zigbeeRuntime?.readDoorContactSnapshot?.() || {})}\n\n`;
    for (const client of doorContactEventClients) {
      try { client.write(payload); } catch { doorContactEventClients.delete(client); }
    }
  };
  const publishMotionSensorState = () => {
    const payload = `data: ${JSON.stringify(zigbeeRuntime?.readMotionSensorSnapshot?.() || null)}\n\n`;
    for (const client of motionSensorEventClients) {
      try { client.write(payload); } catch { motionSensorEventClients.delete(client); }
    }
  };
  const readSensorEventSnapshot = () => {
    try {
      const snapshots = zigbeeRuntime?.readSnapshot?.() || {};
      return Object.fromEntries(Object.entries(snapshots)
        .filter(([id]) => ['S1', 'S2', 'S4', 'S5'].includes(id))
        .map(([id, sensor]) => [id, {
          temperature: sensor?.temperature ?? null,
          humidity: sensor?.humidity ?? null,
          battery: sensor?.battery ?? null,
          linkQuality: sensor?.linkQuality ?? null,
          name: sensor?.name ?? null,
          model: sensor?.model ?? null,
          manufacturer: sensor?.manufacturer ?? null,
          protocol: sensor?.protocol ?? null,
          online: sensor?.online === true,
          available: sensor?.available === true,
          updatedAt: sensor?.updatedAt ?? null,
          reason: sensor?.reason ?? null,
        }]));
    } catch {
      return {};
    }
  };

  const publishSensorState = () => {
    const payload = `data: ${JSON.stringify(readSensorEventSnapshot())}\n\n`;
    for (const client of sensorEventClients) { try { client.write(payload); } catch { sensorEventClients.delete(client); } }
  };
  const publishThermostatState = (snapshot) => {
    homeStatus?.invalidate();
    const normalized = normalizeThermostat(snapshot);
    void temperatureVoice.observe('S3', { temperature: normalized.thermostat?.currentTemperature, online: normalized.online === true, available: normalized.online === true });
    const payload = `data: ${JSON.stringify(normalized)}\n\n`;
    for (const client of thermostatEventClients) {
      try { client.write(payload); } catch { thermostatEventClients.delete(client); }
    }
  };
  const getThermostatRuntime = () => {
    activeThermostatRuntime ||= createHomeWt200Runtime({
      deviceId: process.env.TUYA_WT200_ID, lanIp: process.env.WT200_LAN_IP, localKey: process.env.WT200_LOCAL_KEY,
    });
    if (observedThermostatRuntime !== activeThermostatRuntime) {
      observedThermostatRuntime = activeThermostatRuntime;
      activeThermostatRuntime.subscribeState?.(publishThermostatState);
    }
    return activeThermostatRuntime;
  };
  let activeHoodRuntime = hoodRuntime;
  const getHoodRuntime = () => activeHoodRuntime ||= new HomeCiarraRuntime({ adapter: null });
  const cameras = cameraRuntime || new HomeCameraRuntime({ hardwareStore, roleStore, root: ROOT });
  const temperatureVoice = temperatureVoiceAutomation || new TemperatureVoiceAutomation({ store: sensorThresholdStore, publish: event => {
    const payload = `event: voice\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of temperatureVoiceEventClients) { try { client.write(payload); } catch { temperatureVoiceEventClients.delete(client); } }
  } });
  const publishDoorVoice = event => {
    const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of temperatureVoiceEventClients) { try { client.write(payload); } catch { temperatureVoiceEventClients.delete(client); } }
  };
  const doorVoice = new DoorVoiceAutomation({ settings: { ...DEFAULT_DOOR_VOICE }, publish: publishDoorVoice });
  const doorVoiceReady = sensorThresholdStore.read().then(config => { doorVoice.configure(config.doorVoice || { ...DEFAULT_DOOR_VOICE }); doorVoice.connection(zigbeeRuntime?.connected === true); });
  const unsubscribeDoorVoice = zigbeeRuntime?.subscribeDoorEvent?.((contact, retained) => { void doorVoiceReady.then(() => doorVoice.observe(contact, retained)); });
  const cameraAutomation = cameraAlarmAutomation || new CameraAlarmAutomation({ alarmStore, cameraRuntime: cameras, store: cameraAlarmAutomationStore, logError: message => console.error(message) });
  const wakeScheduler = cameraWakeScheduler || new CameraWakeScheduler({
    cameraRuntime: cameras,
    logError: message => console.error(message),
  });
  const unsubscribeCameraAutomation = cameraAutomation.subscribe(publishCameraAutomationState);
  let activePlugRuntime = plugRuntime; let pondController = null; let activePondHeatingController = pondHeatingController; let pondPollingStarted = false; let pondConfigFault = false;
  let pondRevision = 0;
  let pondCommands = Promise.resolve();
  const ownerEnabled = () => pondOwner() === 'home';
  const requireOwner = () => requirePondPlugOwner(pondOwner());
  const getPlugRuntime = async () => { requireOwner(); return activePlugRuntime ||= createPondPlugRuntime({ devices: (await hardwareStore.read()).devices, username: process.env.TAPO_USERNAME, password: process.env.TAPO_PASSWORD }); };
  const getPondController = async () => pondController ||= createPondController({ runtime: await getPlugRuntime(), roleStore, readDeviceIds: async () => (await hardwareStore.read()).devices.map(device => device.id), isConfigurationSafe: () => !pondConfigFault });
  const runPondCommand = operation => {
    const pending = pondCommands.then(operation);
    pondCommands = pending.catch(() => {});
    return pending;
  };
  const getPondHeatingController = async () => {
    if (!ownerEnabled()) return null;
    activePondHeatingController ||= new PondHeatingController({
      pondController: await getPondController(),
      store: pondHeatingStore,
      readS5: () => zigbeeRuntime?.readSnapshot?.().S5 || null,
      runCommand: runPondCommand,
      publish: async () => { await publishPondState(); },
    });
    await activePondHeatingController.initialize();
    return activePondHeatingController;
  };
  const readPondState = async () => {
    const registry = await hardwareStore.read();
    const ids = registry.devices.map(device => device.id);
    const assignments = await roleStore.read(ids);
    const runtime = ownerEnabled() ? await getPlugRuntime() : null;
    return {
      ownership: pondOwner(),
      revision: ++pondRevision,
      observedAt: new Date().toISOString(),
      plugs: registry.devices.filter(isPondPlug).map(device => ({ ...device, role: assignments[device.id] || 'none', runtime: runtime?.hasDevice(device.id) ? runtime.snapshot(device.id) : null })),
      heating: activePondHeatingController ? await activePondHeatingController.snapshot() : null,
    };
  };
  const publishPondState = async () => {
    const snapshot = await readPondState();
    const payload = `id: ${snapshot.revision}\ndata: ${JSON.stringify(snapshot)}\n\n`;
    for (const client of pondEventClients) { try { client.write(payload); } catch { pondEventClients.delete(client); } }
    return snapshot;
  };
  const startPondRuntime = async () => {
    if (!ownerEnabled() || pondPollingStarted) return;
    const runtime = await getPlugRuntime(); const controller = await getPondController(); const heating = await getPondHeatingController(); pondPollingStarted = true;
    void runtime.startPolling(async () => {
      const monitoring = await runPondCommand(() => controller.monitor());
      await heating.observePondState(await readPondState(), monitoring);
      await publishPondState();
    }).catch(() => {});
  };
  const reconcilePlugs = async () => { if (!ownerEnabled()) return null; const runtime = await getPlugRuntime(); runtime.reconcileDevices((await hardwareStore.read()).devices.filter(isPondPlug).filter(device => device.verificationStatus === 'verified').map(runtimeDevice)); await startPondRuntime(); return runtime; };
  const commitPlugConfiguration = async (before, beforeRoles, devices, roles) => {
    try {
      await hardwareStore.write({ ...before, devices });
      await roleStore.write(roles, devices.map(device => device.id));
      await reconcilePlugs();
    } catch (error) {
      pondConfigFault = true;
      try { await hardwareStore.write(before); await roleStore.write(beforeRoles, before.devices.map(device => device.id)); } catch { /* Remain fail-closed on an uncertain rollback. */ }
      try { await reconcilePlugs(); } catch { /* The configuration fault still blocks heater ON. */ }
      throw error;
    }
  };
  const commitPondRole = async (id, role, ids) => {
    try { return await roleStore.assignPondPlug(id, role, ids); }
    catch (error) { if (error.code !== 'POND_ROLE_CONFLICT') pondConfigFault = true; throw error; }
  };
  const activeWeatherService = weatherService || new WeatherService({ config: WEATHER_CONFIG, logError: message => console.error(message) });
  homeStatus = new HomeStatusRuntime({ hardwareStore, roleStore, createSensorRuntime,
    readZigbeeSensors: zigbeeRuntime ? () => zigbeeRuntime.readSnapshot() : null,
    readZigbeeDoorContacts: zigbeeRuntime ? () => zigbeeRuntime.readDoorContactSnapshot() : null,
    readZigbeeMotionSensor: zigbeeRuntime ? () => zigbeeRuntime.readMotionSensorSnapshot() : null,
    readZigbeeSiren: zigbeeRuntime ? () => zigbeeRuntime.readSirenSnapshot() : null,
    readZigbeeLedbar: zigbeeRuntime ? () => zigbeeRuntime.readLedbarSnapshot() : null,
    readZigbeeLights: zigbeeRuntime ? () => zigbeeRuntime.readLightsSnapshot() : null,
    readCameras: () => cameras.snapshot(),
    readHood: () => getHoodRuntime().getState(),
    // Retain the existing WT200 configuration path; never use its env ID for Dewin roles.
    readThermostat: () => getThermostatRuntime().readSnapshot(),
  });

  const synchronizeAlarmSensors = () => {
    const pending = alarmStore.syncSensors?.({
      doorContacts: zigbeeRuntime?.readDoorContactSnapshot?.() || {},
      motionSensor: zigbeeRuntime?.readMotionSensorSnapshot?.() || null,
      siren: zigbeeRuntime?.readSirenSnapshot?.() || null,
    });
    pending?.catch(() => {});
  };
  const synchronizeTemperatureVoiceSensors = () => {
    const sensors = zigbeeRuntime?.readSnapshot?.() || {}; const now = Date.now();
    for (const id of ['S1', 'S2', 'S4', 'S5']) {
      const sensor = sensors[id]; const age = now - Date.parse(sensor?.updatedAt);
      void temperatureVoice.observe(id, { temperature: sensor?.temperature, online: sensor?.online === true && age >= 0 && age <= ZIGBEE_SENSOR_CONFIG.freshnessMs, available: sensor?.available !== false });
    }
  };
  const unsubscribeZigbee = zigbeeRuntime?.subscribeState(kind => {
    homeStatus?.invalidate();
    if (kind === 'connection') { const connected = zigbeeRuntime?.connected === true; void doorVoiceReady.then(() => doorVoice.connection(connected)); }
    if (kind === 'connection' && zigbeeRuntime?.connected === true) void sirenController.retryPendingStop?.();
    if (kind === 'ledbar' || kind === 'connection') publishLedbarState();
    if (kind === 'lights' || kind === 'connection') publishLightState();
    if (kind === 'doorContacts' || kind === 'connection') publishDoorContactState();
    if (kind === 'motionSensor' || kind === 'connection') publishMotionSensorState();
    if (kind === 'sensors' || kind === 'connection') publishSensorState();
    if (kind === 'siren' || kind === 'connection') publishAlarmSirenState();
    if (kind === 'sensors') {
      synchronizeTemperatureVoiceSensors();
      if (ownerEnabled()) void getPondHeatingController().then(controller => controller?.observeS5(zigbeeRuntime?.readSnapshot?.().S5)).catch(() => {});
    }
    if (kind === 'doorContacts' || kind === 'motionSensor' || kind === 'siren' || kind === 'connection') void synchronizeAlarmSensors();
  });
  void synchronizeAlarmSensors();
  if (ownerEnabled()) void startPondRuntime();
  const handleRequest = async (request, response) => {
    const url = new URL(request.url || '/', 'http://localhost');
    if (url.pathname === '/api/thermostat/events') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      getThermostatRuntime();
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      });
      response.write('retry: 2000\n\n');
      thermostatEventClients.add(response);
      request.on('close', () => thermostatEventClients.delete(response));
      return;
    }
    if (url.pathname === '/api/thermostat/live') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try {
        const snapshot = await getThermostatRuntime().readSnapshot();
        homeStatus.invalidate();
        return sendJson(response, 200, normalizeThermostat(snapshot));
      } catch {
        return sendJson(response, 503, { error: 'Termostato non disponibile' });
      }
    }
    if (url.pathname === '/api/home/status') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try {
        const snapshot = await homeStatus.readSnapshot();
        return sendJson(response, 200, snapshot);
      }
      catch { return sendJson(response, 503, { error: 'Stato casa non disponibile' }); }
    }
    if (url.pathname === '/api/pond/events') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      try {
        const snapshot = await readPondState();
        response.write(`retry: 2000\nid: ${snapshot.revision}\ndata: ${JSON.stringify(snapshot)}\n\n`);
      } catch {
        response.write('retry: 2000\nevent: unavailable\ndata: {}\n\n');
      }
      pondEventClients.add(response); request.on('close', () => pondEventClients.delete(response)); return;
    }
    if (url.pathname === '/api/sensor-thresholds') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      return sendJson(response, 200, await sensorThresholdStore.read());
    }
    if (url.pathname === '/api/temperature-voice/events') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      response.write('retry: 2000\n\n'); temperatureVoiceEventClients.add(response); request.on('close', () => temperatureVoiceEventClients.delete(response)); return;
    }
    if (url.pathname === '/api/sensors/events') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      response.write(`retry: 2000\ndata: ${JSON.stringify(readSensorEventSnapshot())}\n\n`);
      sensorEventClients.add(response); request.on('close', () => sensorEventClients.delete(response)); return;
    }
    if (url.pathname === '/api/door-contacts/DW1/voice') {
      if (request.method === 'GET') return sendJson(response, 200, (await sensorThresholdStore.read()).doorVoice || DEFAULT_DOOR_VOICE);
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try { const settings = await sensorThresholdStore.setDoorVoice(await readJson(request)); await doorVoiceReady; doorVoice.configure(settings); return sendJson(response, 200, settings); }
      catch (error) { return sendJson(response, 400, { error: error.message || 'Configurazione voce porta non valida' }); }
    }
    const sensorVoiceMatch = /^\/api\/sensors\/(S[1-5])\/temperature-voice$/.exec(url.pathname);
    if (sensorVoiceMatch) {
      if (request.method === 'GET') return sendJson(response, 200, (await sensorThresholdStore.read()).voices?.[sensorVoiceMatch[1]] || { enabled: false, volume: 100 });
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try { const voice = await sensorThresholdStore.setVoice(sensorVoiceMatch[1], await readJson(request)); temperatureVoice.invalidate(sensorVoiceMatch[1]); const payload = `event: config\ndata: ${JSON.stringify({ voices: voice.voices })}\n\n`; for (const client of temperatureVoiceEventClients) { try { client.write(payload); } catch { temperatureVoiceEventClients.delete(client); } } return sendJson(response, 200, voice); }
      catch (error) { return sendJson(response, 400, { error: error.message || 'Configurazione voce non valida' }); }
    }
    const sensorThresholdMatch = /^\/api\/sensors\/(S[1-5])\/minimum-temperature$/.exec(url.pathname);
    if (sensorThresholdMatch) {
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const minimumTemperature = (await readJson(request))?.minimumTemperature;
      try { return sendJson(response, 200, await sensorThresholdStore.set(sensorThresholdMatch[1], minimumTemperature === null ? null : Number(minimumTemperature))); }
      catch (error) { return sendJson(response, 400, { error: error.message }); }
    }
    if (url.pathname === '/api/cameras/event-alerts') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      await cameras.ensureEventState?.();
      return sendJson(response, 200, { alerts: cameras.getCameraEventAlerts?.() || {} });
    }
    if (url.pathname === '/api/ledbar/events') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      response.write(`retry: 2000\ndata: ${JSON.stringify(zigbeeRuntime?.readLedbarSnapshot?.() || null)}\n\n`);
      ledbarEventClients.add(response);
      request.on('close', () => ledbarEventClients.delete(response));
      return;
    }
    if (url.pathname === '/api/lights/events') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      response.write(`retry: 2000\ndata: ${JSON.stringify(zigbeeRuntime?.readLightsSnapshot?.() || {})}\n\n`);
      lightEventClients.add(response);
      request.on('close', () => lightEventClients.delete(response));
      return;
    }
    if (url.pathname === '/api/door-contacts/events') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      response.write(`retry: 2000\ndata: ${JSON.stringify(zigbeeRuntime?.readDoorContactSnapshot?.() || {})}\n\n`);
      doorContactEventClients.add(response);
      request.on('close', () => doorContactEventClients.delete(response));
      return;
    }
    if (url.pathname === '/api/motion-sensor/events') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      response.write(`retry: 2000\ndata: ${JSON.stringify(zigbeeRuntime?.readMotionSensorSnapshot?.() || null)}\n\n`);
      motionSensorEventClients.add(response);
      request.on('close', () => motionSensorEventClients.delete(response));
      return;
    }
    const lightPowerMatch = /^\/api\/lights\/(L\d+)\/power$/.exec(url.pathname);
    if (lightPowerMatch) {
      if (!ZIGBEE_SENSOR_CONFIG.lights.some(light => lightLogicalIds(light).includes(lightPowerMatch[1]))) return sendJson(response, 404, { error: 'Luce Zigbee non configurata' });
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const payload = await readJson(request);
      if (typeof payload?.on !== 'boolean') return sendJson(response, 400, { error: 'Stato luce non valido' });
      try { return sendJson(response, 202, await zigbeeRuntime?.setLightPower(lightPowerMatch[1], payload.on)); }
      catch (error) { return sendJson(response, 503, { error: error.message || 'Comando luce non disponibile' }); }
    }
    if (url.pathname === '/api/ledbar/power') {
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const payload = await readJson(request);
      if (typeof payload?.on !== 'boolean') return sendJson(response, 400, { error: 'Stato LED bar non valido' });
      try { return sendJson(response, 202, await zigbeeRuntime?.setLedbarPower(payload.on)); }
      catch (error) { return sendJson(response, 503, { error: error.message || 'Comando LED bar non disponibile' }); }
    }
    if (url.pathname === '/api/ledbar/brightness') {
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const payload = await readJson(request);
      if (!Number.isInteger(payload?.brightness) || payload.brightness < 0 || payload.brightness > 254) return sendJson(response, 400, { error: 'Luminosita LED bar non valida' });
      try { return sendJson(response, 202, await zigbeeRuntime?.setLedbarBrightness(payload.brightness)); }
      catch (error) { return sendJson(response, 503, { error: error.message || 'Comando LED bar non disponibile' }); }
    }
    if (url.pathname === '/api/weather') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      return sendJson(response, 200, await activeWeatherService.getSnapshot());
    }
    if (url.pathname === '/api/hood') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try { return sendJson(response, 200, await getHoodRuntime().getState()); }
      catch { return sendJson(response, 503, { error: 'Stato cappa non disponibile' }); }
    }
    if (url.pathname === '/api/hood/power') {
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const payload = await readJson(request);
      if (typeof payload?.power !== 'boolean') return sendJson(response, 400, { error: 'Stato power non valido' });
      try { const state = await getHoodRuntime().setPower(payload.power); homeStatus.invalidate(); return sendJson(response, 200, state); }
      catch (error) { homeStatus.invalidate(); return sendJson(response, error?.code === 'CIARRA_WRITE_NOT_CONFIRMED' ? 409 : 503, { state: error.state, error: error.message || 'Comando power non disponibile' }); }
    }
    if (url.pathname === '/api/hood/fan-speed') {
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const payload = await readJson(request);
      if (!Number.isInteger(payload?.fanSpeed) || payload.fanSpeed < 0 || payload.fanSpeed > 4) return sendJson(response, 400, { error: 'Velocita non valida' });
      try { const state = await getHoodRuntime().setFanSpeed(payload.fanSpeed); homeStatus.invalidate(); return sendJson(response, 200, state); }
      catch (error) { homeStatus.invalidate(); return sendJson(response, error?.code === 'CIARRA_WRITE_NOT_CONFIRMED' ? 409 : 503, { state: error.state, error: error.message || 'Comando velocita non disponibile' }); }
    }
    if (url.pathname === '/api/hood/light') {
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const payload = await readJson(request);
      if (!['off', 'level1', 'level2'].includes(payload?.light)) return sendJson(response, 400, { error: 'Luce non valida' });
      try { const state = await getHoodRuntime().setLight(payload.light); homeStatus.invalidate(); return sendJson(response, 200, state); }
      catch (error) { homeStatus.invalidate(); return sendJson(response, error?.code === 'CIARRA_WRITE_NOT_CONFIRMED' ? 409 : 503, { state: error.state, error: error.message || 'Comando luce non disponibile' }); }
    }
    if (url.pathname === '/api/floorplan/assets') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const entries = await readdir(path.join(ROOT, 'design'), { withFileTypes: true }).catch(() => []);
      return sendJson(response, 200, { assets: entries.filter(entry => entry.isFile() && /^[a-zA-Z0-9_-]+\.svg$/.test(entry.name)).map(entry => entry.name) });
    }
    if (url.pathname === '/api/alarm') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      return sendJson(response, 200, { ...(await alarmStore.read()), cameraAutomation: await cameraAutomation.ensureLoaded(), serverNow: Date.now() });
    }
    if (url.pathname === '/api/alarm/camera-automation') {
      if (request.method === 'GET') return sendJson(response, 200, await cameraAutomation.ensureLoaded());
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try { return sendJson(response, 200, await cameraAutomation.setEnabled((await readJson(request))?.enabled)); }
      catch (error) { return sendJson(response, 400, { error: error.message || 'Stato automazione CAM non valido' }); }
    }
    if (url.pathname === '/api/alarm/siren/authorize') {
      if (request.method !== 'POST') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const session = alarmAuthorization.createSirenSession((await readJson(request))?.password, request);
      return session ? sendJson(response, 200, session) : sendJson(response, 401, { error: 'Autorizzazione non valida' });
    }
    if (url.pathname === '/api/alarm/siren/session') {
      if (request.method !== 'DELETE') return sendJson(response, 405, { error: 'Metodo non consentito' });
      alarmAuthorization.revokeSirenSession(String(request.headers.authorization || '').replace(/^Bearer\s+/i, ''));
      return sendJson(response, 204, {});
    }
    if (url.pathname === '/api/alarm/siren/config') {
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const token = String(request.headers.authorization || '').replace(/^Bearer\s+/i, '');
      if (!alarmAuthorization.consumeSirenSession(token)) return sendJson(response, 401, { error: 'Autorizzazione non valida' });
      const payload = await readJson(request);
      try {
        const current = await alarmStore.read(); const settings = normalizeSirenSettings(payload, current.sirenSettings);
        const result = current.intrusion?.active === true ? { pending: true, deferred: true } : await zigbeeRuntime?.setSirenConfiguration(physicalSirenSettings(settings));
        await alarmStore.setSirenSettings(settings);
        return sendJson(response, 202, { ...result, settings });
      }
      catch (error) { return sendJson(response, 400, { error: error.message === 'Sirena non disponibile' ? error.message : 'Configurazione sirena non valida' }); }
    }
    if (url.pathname === '/api/alarm/siren/test') {
      if (!['POST', 'DELETE'].includes(request.method)) return sendJson(response, 405, { error: 'Metodo non consentito' });
      const token = String(request.headers.authorization || '').replace(/^Bearer\s+/i, '');
      if (!alarmAuthorization.hasSirenSession(token)) return sendJson(response, 401, { error: 'Autorizzazione non valida' });
      if (request.method === 'DELETE') {
        const stopped = await sirenController.stopTest?.();
        return sendJson(response, 202, { stopped: stopped === true, message: 'Comando STOP inviato' });
      }
      const snapshot = await alarmStore.read();
      if (snapshot.mode !== 'none' || snapshot.intrusion?.active) return sendJson(response, 409, { error: 'Test consentito soltanto con antifurto disinserito' });
      try {
        const started = await sirenController.startTest?.(snapshot.sirenSettings);
        return started ? sendJson(response, 202, { testActive: true, durationSeconds: snapshot.sirenSettings?.duration || 30 }) : sendJson(response, 409, { error: 'Test sirena non disponibile' });
      } catch { return sendJson(response, 503, { error: 'Sirena non disponibile' }); }
    }
    if (url.pathname === '/api/alarm/events') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const snapshot = await alarmStore.read(); const lastId = Number(request.headers['last-event-id']);
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      response.write('retry: 2000\n\n');
      response.write(`event: state\ndata: ${JSON.stringify({ siren: zigbeeRuntime?.readSirenSnapshot?.() || null })}\n\n`);
      if (Number.isInteger(lastId)) for (const event of snapshot.events.filter(item => Number(item.id) > lastId)) response.write(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
      alarmEventClients.add(response); request.on('close', () => alarmEventClients.delete(response)); return;
    }
    if (url.pathname === '/api/alarm/mode') {
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const payload = await readJson(request);
      if (payload?.mode === 'none' && !alarmAuthorization.verify(payload.password, request)) return sendJson(response, 401, { error: 'Autorizzazione non valida' });
      try { const wasActive = (await alarmStore.read()).intrusion?.active === true; const next = await alarmStore.selectMode(payload?.mode); if (payload?.mode === 'none') void sirenController.stop({ force: wasActive }); return sendJson(response, 200, next); }
      catch (error) { return sendJson(response, 409, { error: error.message, blocked: error.blocked || [] }); }
    }
    if (url.pathname === '/api/alarm/settings') {
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try { return sendJson(response, 200, await alarmStore.setSettings(await readJson(request))); }
      catch (error) { return sendJson(response, 400, { error: error.message }); }
    }
    const cameraImageMatch = /^\/api\/cameras\/(C[12])\/image$/.exec(url.pathname);
    if (cameraImageMatch) {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const role = cameraImageMatch[1];
      try {
        return sendCameraImage(response, await cameras.imagePath(role));
      } catch { return sendJson(response, 503, { error: 'Immagine camera non disponibile' }); }
    }
    const cameraStatusMatch = /^\/api\/cameras\/(C[12])\/status$/.exec(url.pathname);
    if (cameraStatusMatch) {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      return sendJson(response, 200, (await cameras.snapshot())[cameraStatusMatch[1]]);
    }
    const cameraLiveMatch = /^\/api\/cameras\/(C[12])\/live$/.exec(url.pathname);
    if (cameraLiveMatch) {
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try { const payload = await readJson(request); if (typeof payload?.active !== 'boolean') throw new Error('Stato camera non valido'); return sendJson(response, 200, await cameras.setLive(cameraLiveMatch[1], payload.active)); }
      catch (error) { return sendJson(response, 503, { error: error.message || 'Comando camera non disponibile' }); }
    }
    const cameraPrivacyMatch = /^\/api\/cameras\/(C[12])\/privacy$/.exec(url.pathname);
    if (cameraPrivacyMatch) {
      if (request.method === 'GET') {
        try { return sendJson(response, 200, await cameras.getPrivacyMode(cameraPrivacyMatch[1])); }
        catch (error) { return sendJson(response, 503, { error: error.message || 'Privacy non disponibile' }); }
      }
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try {
        const payload = await readJson(request);
        if ((typeof payload?.enabled === 'boolean') === (payload?.toggle === true)) throw new Error('Stato Privacy non valido');
        const privacy = payload.toggle === true ? await cameras.toggleUnknownControl(cameraPrivacyMatch[1], 'privacy') : await cameras.setPrivacyMode(cameraPrivacyMatch[1], payload.enabled);
        homeStatus.invalidate();
        return sendJson(response, 200, privacy);
      } catch (error) { return sendJson(response, 503, { error: error.message || 'Comando Privacy non disponibile' }); }
    }
    const cameraDetectionMatch = /^\/api\/cameras\/(C[12])\/detection$/.exec(url.pathname);
    if (cameraDetectionMatch) {
      if (request.method === 'GET') {
        try { return sendJson(response, 200, await cameras.getDetectionMode(cameraDetectionMatch[1])); }
        catch (error) { return sendJson(response, 503, { error: error.message || 'Rilevazione non disponibile' }); }
      }
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try {
        const payload = await readJson(request);
        if ((typeof payload?.enabled === 'boolean') === (payload?.toggle === true)) throw new Error('Stato Rilevazione non valido');
        const detection = payload.toggle === true ? await cameras.toggleUnknownControl(cameraDetectionMatch[1], 'detection') : await cameras.setDetectionMode(cameraDetectionMatch[1], payload.enabled);
        homeStatus.invalidate();
        return sendJson(response, 200, detection);
      } catch (error) { return sendJson(response, 503, { error: error.message || 'Comando Rilevazione non disponibile' }); }
    }
    const cameraAlarmMatch = /^\/api\/cameras\/(C[12])\/alarm$/.exec(url.pathname);
    if (cameraAlarmMatch) {
      if (request.method === 'GET') {
        try { return sendJson(response, 200, await cameras.getAlarmMode(cameraAlarmMatch[1])); }
        catch (error) { return sendJson(response, 503, { error: error.message || 'Allarme non disponibile' }); }
      }
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try {
        const payload = await readJson(request);
        if ((typeof payload?.enabled === 'boolean') === (payload?.toggle === true)) throw new Error('Stato Allarme non valido');
        const alarm = payload.toggle === true ? await cameras.toggleUnknownControl(cameraAlarmMatch[1], 'alarm') : await cameras.setAlarmMode(cameraAlarmMatch[1], payload.enabled);
        homeStatus.invalidate();
        return sendJson(response, 200, alarm);
      } catch (error) { return sendJson(response, 503, { error: error.message || 'Comando Allarme non disponibile' }); }
    }
    const cameraEventVideoMatch = /^\/api\/cameras\/(C[12])\/events\/(\d+-\d+)\/video$/.exec(url.pathname);
    if (cameraEventVideoMatch) {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try { return sendCameraRecording(request, response, await cameras.getCameraEventVideo(cameraEventVideoMatch[1], cameraEventVideoMatch[2])); }
      catch (error) { return sendJson(response, 503, { error: error.message || 'Video non disponibile' }); }
    }
    const cameraEventAckMatch = /^\/api\/cameras\/(C[12])\/events\/ack$/.exec(url.pathname);
    if (cameraEventAckMatch) {
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try { const result = await cameras.acknowledgeCameraEvents(cameraEventAckMatch[1]); homeStatus.invalidate(); return sendJson(response, 200, result); }
      catch (error) { return sendJson(response, 503, { error: error.message || 'Conferma eventi non disponibile' }); }
    }
    const cameraEventsMatch = /^\/api\/cameras\/(C[12])\/events$/.exec(url.pathname);
    if (cameraEventsMatch) {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const hours = Number(url.searchParams.get('hours') || 12);
      try { return sendJson(response, 200, await cameras.getCameraEvents(cameraEventsMatch[1], hours)); }
      catch (error) { return sendJson(response, 503, { error: error.message || 'Storico non disponibile' }); }
    }
    const cameraVerifyMatch = /^\/api\/hardware\/cameras\/([^/]+)\/verify$/.exec(url.pathname);
    if (cameraVerifyMatch) {
      if (request.method !== 'POST') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try { const registry = await hardwareStore.read(); const id = decodeURIComponent(cameraVerifyMatch[1]); const camera = registry.devices.find(device => device.id === id && device.metadata?.adapter === OWNED_CAMERA_ADAPTER); if (!camera) return sendJson(response, 404, { error: 'Camera non configurata' }); const detected = await cameras.verify(camera); const devices = registry.devices.map(device => device.id === id ? { ...device, verificationStatus: 'verified', verifiedAt: new Date().toISOString() } : device); await hardwareStore.write({ ...registry, devices }); homeStatus.invalidate(); return sendJson(response, 200, { device: devices.find(device => device.id === id), detected }); }
      catch (error) { return sendJson(response, 503, { error: error.message || 'Verifica camera non riuscita' }); }
    }
    const cameraMatch = /^\/api\/hardware\/cameras(?:\/([^/]+))?$/.exec(url.pathname);
    if (cameraMatch) {
      try {
        const registry = await hardwareStore.read(); const deviceIds = registry.devices.map(device => device.id); const id = cameraMatch[1] && decodeURIComponent(cameraMatch[1]);
        if (request.method === 'GET' && !id) { const assignments = await roleStore.read(deviceIds); return sendJson(response, 200, { cameras: registry.devices.filter(device => device.metadata?.adapter === OWNED_CAMERA_ADAPTER).map(device => ({ ...device, role: assignments[device.id] || 'none' })) }); }
        if (request.method === 'POST' && !id) { const payload = await readJson(request); const camera = cameraRecord(payload); await hardwareStore.write({ ...registry, devices: [...registry.devices, camera] }); const ids = [...deviceIds, camera.id]; if (payload?.role && payload.role !== 'none') await roleStore.assignCamera(camera.id, payload.role, ids); else await roleStore.write(await roleStore.read(ids), ids); homeStatus.invalidate(); return sendJson(response, 201, { device: camera }); }
        const previous = registry.devices.find(device => device.id === id && device.metadata?.adapter === OWNED_CAMERA_ADAPTER);
        if (!previous) return sendJson(response, 404, { error: 'Camera non configurata' });
        if (request.method === 'PUT') { const payload = await readJson(request); const camera = cameraRecord(payload, id); await hardwareStore.write({ ...registry, devices: registry.devices.map(device => device.id === id ? camera : device) }); if (payload?.role) await roleStore.assignCamera(id, payload.role, deviceIds); homeStatus.invalidate(); return sendJson(response, 200, { device: camera }); }
        if (request.method === 'DELETE') { const devices = registry.devices.filter(device => device.id !== id); await hardwareStore.write({ ...registry, devices }); await roleStore.write(await roleStore.read(devices.map(device => device.id)), devices.map(device => device.id)); homeStatus.invalidate(); return sendJson(response, 204, {}); }
        return sendJson(response, 405, { error: 'Metodo non consentito' });
      } catch (error) { return sendJson(response, 400, { error: error.message || 'Configurazione camera non valida' }); }
    }
    const verifyMatch = /^\/api\/hardware\/sensors\/([^/]+)\/verify$/.exec(url.pathname);
    if (verifyMatch) {
      if (request.method !== 'POST') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try {
        const registry = await hardwareStore.read();
        const device = registry.devices.find((item) => item.id === decodeURIComponent(verifyMatch[1]));
        if (!device || device.metadata?.adapter !== 'dewin-tuya') return sendJson(response, 404, { error: 'Sensore Dewin non configurato' });
        const detected = await verifySensor(device);
        const devices = registry.devices.map((item) => item.id === device.id ? { ...item, verificationStatus: 'verified', verifiedAt: detected.verifiedAt || new Date().toISOString() } : item);
        await hardwareStore.write({ ...registry, devices });
        homeStatus.invalidate();
        return sendJson(response, 200, { device: { ...devices.find((item) => item.id === device.id), detected } });
      } catch (error) { return sendJson(response, 503, { error: error.message || 'Verifica Dewin non riuscita' }); }
    }
    const sensorMatch = /^\/api\/hardware\/sensors(?:\/([^/]+))?$/.exec(url.pathname);
    if (sensorMatch) {
      try {
        const registry = await hardwareStore.read();
        const deviceIds = registry.devices.map((device) => device.id);
        if (request.method === 'GET' && !sensorMatch[1]) {
          const assignments = await roleStore.read(deviceIds);
          return sendJson(response, 200, { sensors: registry.devices.filter((device) => device.metadata?.adapter === 'dewin-tuya').map((device) => ({ ...device, role: assignments[device.id] || 'none' })) });
        }
        if (request.method === 'POST' && !sensorMatch[1]) {
          const device = dewinRecord(await readJson(request));
          await hardwareStore.write({ ...registry, devices: [...registry.devices, device] });
          await roleStore.write(await roleStore.read([...deviceIds, device.id]), [...deviceIds, device.id]);
          homeStatus.invalidate();
          return sendJson(response, 201, { device: { ...device, role: 'none' } });
        }
        if (request.method === 'PUT' && sensorMatch[1]) {
          const id = decodeURIComponent(sensorMatch[1]); const previous = registry.devices.find((device) => device.id === id);
          if (!previous || previous.metadata?.adapter !== 'dewin-tuya') return sendJson(response, 404, { error: 'Sensore Dewin non configurato' });
          const next = dewinRecord(await readJson(request), id);
          if ((previous.identity?.tuyaDeviceId || previous.tuyaDeviceId) === next.identity.tuyaDeviceId
              && previous.model === next.model && previous.protocol === next.protocol
              && previous.connectionType === next.connectionType && previous.metadata?.adapter === next.metadata?.adapter) {
            next.verificationStatus = previous.verificationStatus;
            next.verifiedAt = previous.verifiedAt;
          }
          await hardwareStore.write({ ...registry, devices: registry.devices.map((device) => device.id === id ? next : device) });
          homeStatus.invalidate();
          return sendJson(response, 200, { device: { ...next, role: (await roleStore.read(deviceIds))[id] || 'none' } });
        }
        if (request.method === 'DELETE' && sensorMatch[1]) {
          const id = decodeURIComponent(sensorMatch[1]);
          const devices = registry.devices.filter((device) => device.id !== id);
          if (devices.length === registry.devices.length) return sendJson(response, 404, { error: 'Sensore Dewin non configurato' });
          await hardwareStore.write({ ...registry, devices });
          await roleStore.write(await roleStore.read(devices.map((device) => device.id)), devices.map((device) => device.id));
          homeStatus.invalidate();
          return sendJson(response, 204, {});
        }
        return sendJson(response, 405, { error: 'Metodo non consentito' });
      } catch (error) { return sendJson(response, 400, { error: error.message || 'Configurazione sensore non valida' }); }
    }
    const plugVerifyMatch = /^\/api\/hardware\/pond-plugs\/([^/]+)\/verify$/.exec(url.pathname);
    if (plugVerifyMatch) {
      if (request.method !== 'POST') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try { requireOwner(); const registry = await hardwareStore.read(); const id = decodeURIComponent(plugVerifyMatch[1]); const device = registry.devices.find(item => item.id === id && isPondPlug(item)); if (!device) return sendJson(response, 404, { error: 'Presa Pond non configurata' }); const detected = await verifyPlug({ ip: device.connection?.ip }, { username: process.env.TAPO_USERNAME, password: process.env.TAPO_PASSWORD }); if (detected.model && detected.model.toUpperCase() !== 'P105') throw new Error('Il modello rilevato non è P105.'); if (device.identity?.mac && (!detected.mac || !matchingMac(device.identity.mac, detected.mac))) throw new Error('MAC rilevato non corrispondente.'); const updated = { ...device, identity: detected.mac ? { ...device.identity, mac: normalizeMac(detected.mac) } : device.identity, verificationStatus: 'verified', verifiedAt: detected.verifiedAt || new Date().toISOString() }; validatePlugIdentity(updated, registry.devices); const roles = await roleStore.read(registry.devices.map(item => item.id)); await commitPlugConfiguration(registry, roles, registry.devices.map(item => item.id === id ? updated : item), roles); return sendJson(response, 200, { device: updated, detected }); } catch (error) { return sendJson(response, error.code === 'POND_PLUG_OWNERSHIP_DISABLED' ? 409 : 503, { error: error.message || 'Verifica presa non riuscita' }); }
    }
    const plugMatch = /^\/api\/hardware\/pond-plugs(?:\/([^/]+))?$/.exec(url.pathname);
    if (plugMatch) {
      try { const registry = await hardwareStore.read(); const ids = registry.devices.map(device => device.id); const id = plugMatch[1] && decodeURIComponent(plugMatch[1]); const assignments = await roleStore.read(ids);
        if (request.method === 'GET' && !id) return sendJson(response, 200, await readPondState());
        if (request.method === 'POST' && !id) { const input = await readJson(request); const device = plugRecord(input); const role = input?.role || 'none'; validatePlugIdentity(device, registry.devices); validatePlugRole(role, device.id, assignments); if (ownerEnabled() && role !== 'none' && await (await getPondController()).heaterIsOn()) throw new Error('Cambio ruoli bloccato finché il vero riscaldatore è ON.'); const devices = [...registry.devices, device]; await commitPlugConfiguration(registry, assignments, devices, { ...assignments, [device.id]: role }); return sendJson(response, 201, { device: { ...device, role } }); }
        const previous = registry.devices.find(device => device.id === id && isPondPlug(device)); if (!previous) return sendJson(response, 404, { error: 'Presa Pond non configurata' });
        if (request.method === 'PUT') { const input = await readJson(request); const next = plugRecord(input, id); const role = input?.role ?? assignments[id] ?? 'none'; validatePlugIdentity(next, registry.devices); validatePlugRole(role, id, assignments); const sameMac = (!previous.identity?.mac && !next.identity?.mac) || (previous.identity?.mac && next.identity?.mac && matchingMac(previous.identity.mac, next.identity.mac)); const physicalChanged = previous.connection?.ip !== next.connection?.ip || !sameMac || previous.model !== next.model; if (!physicalChanged) { next.verificationStatus = previous.verificationStatus; next.verifiedAt = previous.verifiedAt; } if (ownerEnabled() && (physicalChanged || role !== assignments[id]) && ['pump', 'heater'].includes(assignments[id])) await (await getPondController()).protectBeforePumpLoss(); else if (ownerEnabled() && role !== assignments[id] && role !== 'none' && await (await getPondController()).heaterIsOn()) throw new Error('Cambio ruoli bloccato finché il vero riscaldatore è ON.'); await commitPlugConfiguration(registry, assignments, registry.devices.map(device => device.id === id ? next : device), { ...assignments, [id]: role }); return sendJson(response, 200, { device: { ...next, role } }); }
        if (request.method === 'DELETE') { if (ownerEnabled() && ['pump', 'heater'].includes(assignments[id])) await (await getPondController()).protectBeforePumpLoss(); const devices = registry.devices.filter(device => device.id !== id); await commitPlugConfiguration(registry, assignments, devices, assignments); return sendJson(response, 204, {}); }
        return sendJson(response, 405, { error: 'Metodo non consentito' });
      } catch (error) { return sendJson(response, error.code === 'POND_ROLE_CONFLICT' || error.code === 'HEATER_OFF_UNCONFIRMED' ? 409 : 400, { error: error.message || 'Configurazione presa non valida' }); }
    }
    const pondRoleMatch = /^\/api\/pond\/roles$/.exec(url.pathname);
    if (pondRoleMatch) { if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' }); try { const payload = await readJson(request); const registry = await hardwareStore.read(); const device = registry.devices.find(item => item.id === payload?.deviceId && isPondPlug(item)); if (!device) return sendJson(response, 400, { error: 'Presa Pond non valida' }); const roles = await roleStore.read(registry.devices.map(d => d.id)); validatePlugRole(payload.role, device.id, roles); if (ownerEnabled() && roles[device.id] !== payload.role) { const controller = await getPondController(); if (['pump', 'heater'].includes(roles[device.id])) await controller.protectBeforePumpLoss(); else if (payload.role !== 'none' && await controller.heaterIsOn()) return sendJson(response, 409, { error: 'Cambio ruoli bloccato finché il vero riscaldatore è ON.' }); } return sendJson(response, 200, { assignments: await commitPondRole(device.id, payload.role, registry.devices.map(d => d.id)) }); } catch (error) { return sendJson(response, error.code === 'POND_ROLE_CONFLICT' || error.code === 'HEATER_OFF_UNCONFIRMED' ? 409 : 400, { error: error.message || 'Ruolo non valido' }); } }
    if (url.pathname === '/api/pond/heating/config') {
      if (!['GET', 'PUT'].includes(request.method)) return sendJson(response, 405, { error: 'Metodo non consentito' });
      try {
        requireOwner();
        const heating = await getPondHeatingController();
        if (request.method === 'PUT') await heating.setConfig(await readJson(request));
        const pond = await publishPondState();
        return sendJson(response, 200, { heating: pond.heating, pond });
      } catch (error) { return sendJson(response, 409, { error: error.message || 'Configurazione riscaldamento non valida' }); }
    }
    if (url.pathname === '/api/pond/heating/history') {
      if (request.method !== 'DELETE') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try { requireOwner(); const heating = await getPondHeatingController(); await heating.clearHistory(); return sendJson(response, 200, { pond: await publishPondState() }); }
      catch (error) { return sendJson(response, 409, { error: error.message || 'Storico non cancellato' }); }
    }
    const pondCommandMatch = /^\/api\/pond\/(pump|heater)\/power$/.exec(url.pathname);
    if (pondCommandMatch) { if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' }); const payload = await readJson(request); if (typeof payload?.on !== 'boolean') return sendJson(response, 400, { error: 'Stato non valido' }); try { requireOwner(); const heating = await getPondHeatingController(); if ((await heating?.snapshot())?.config?.mode === 'thermostat') return sendJson(response, 409, { error: 'Passare alla modalità Manuale per comandare la presa.' }); const result = await runPondCommand(() => getPondController().then(controller => controller.set(pondCommandMatch[1], payload.on))); const pond = await publishPondState().catch(() => null); return sendJson(response, 200, { ...result, pond }); } catch (error) { return sendJson(response, 409, { error: error.message }); } }
    if (url.pathname === '/api/thermostat') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      try {
        return sendJson(response, 200, (await homeStatus.readSnapshot()).thermostat);
      } catch {
        return sendJson(response, 503, { error: 'Termostato non disponibile' });
      }
    }
    if (url.pathname === '/api/thermostat/schedule') {
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const payload = await readJson(request);
      if (!isSchedulePayload(payload)) return sendJson(response, 400, { error: 'Programmazione non valida' });
      try {
        homeStatus.invalidate();
        return sendJson(response, 200, { schedule: await getThermostatRuntime().updateSchedule(payload) });
      } catch (error) {
        if (['SCHEDULE_UNAVAILABLE', 'SCHEDULE_NOT_CONFIRMED'].includes(error?.code)) return sendJson(response, 409, { error: error.message });
        if (error?.code === 'LAN_UNAVAILABLE') return sendJson(response, 503, { error: error.message });
        if (error?.code === 'SCHEDULE_INVALID') return sendJson(response, 400, { error: 'Programmazione non valida' });
        if (error?.code === 'SCHEDULE_WRITE_FAILED') return sendJson(response, 503, { error: 'Invio della programmazione al WT200 non riuscito. Riprova.' });
        return sendJson(response, 500, { error: 'Errore interno durante il salvataggio della programmazione.' });
      }
    }
    if (url.pathname === '/api/thermostat/week-pattern') {
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const payload = await readJson(request);
      if (!['5+2', '6+1', '7'].includes(payload?.weekPattern)) return sendJson(response, 400, { error: 'Modalita settimanale non valida' });
      try {
        const schedule = await getThermostatRuntime().setWeekPattern(payload.weekPattern);
        homeStatus.invalidate();
        return sendJson(response, 200, { schedule });
      } catch (error) {
        if (error?.code === 'WEEK_PATTERN_INVALID') return sendJson(response, 400, { error: error.message });
        if (error?.code === 'WEEK_PATTERN_NOT_CONFIRMED') return sendJson(response, 409, { error: error.message });
        if (error?.code === 'LAN_UNAVAILABLE') return sendJson(response, 503, { error: error.message });
        return sendJson(response, 503, { error: 'Modalita settimanale WT200 non disponibile' });
      }
    }
    if (url.pathname === '/api/thermostat/mode') {
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const payload = await readJson(request);
      if (!['manual', 'auto'].includes(payload?.mode)) return sendJson(response, 400, { error: 'Modalita non valida' });
      try {
        homeStatus.invalidate();
        const confirmed = await getThermostatRuntime().setMode(payload.mode);
        homeStatus.invalidate();
        return sendJson(response, 200, { mode: payload.mode, snapshot: normalizeThermostat(confirmed) });
      } catch (error) {
        homeStatus.invalidate();
        if (error?.code === 'MODE_INVALID') return sendJson(response, 400, { error: error.message });
        if (error?.code === 'LAN_UNAVAILABLE') return sendJson(response, 503, { error: error.message });
        const notConfirmed = error?.code === 'MODE_NOT_CONFIRMED';
        const snapshot = error?.snapshot ? normalizeThermostat(error.snapshot) : null;
        return sendJson(response, notConfirmed ? 409 : 503, { error: notConfirmed ? error.message : 'Modalita WT200 non disponibile', snapshot });
      }
    }
    if (url.pathname === '/api/thermostat/setpoint') {
      if (request.method !== 'PUT') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const payload = await readJson(request);
      const raw = Number(payload?.temperature) * 10;
      if (!Number.isFinite(payload?.temperature) || payload.temperature < 0 || payload.temperature > 30 || !Number.isInteger(raw) || raw % 5 !== 0) return sendJson(response, 400, { error: 'Setpoint non valido' });
      try {
        homeStatus.invalidate();
        const confirmed = await getThermostatRuntime().setSetpointTemperature(payload.temperature);
        homeStatus.invalidate();
        return sendJson(response, 200, { temperature: payload.temperature, snapshot: normalizeThermostat(confirmed) });
      } catch (error) {
        homeStatus.invalidate();
        if (error?.code === 'SETPOINT_INVALID') return sendJson(response, 400, { error: error.message });
        const snapshot = error?.snapshot ? normalizeThermostat(error.snapshot) : null;
        const notConfirmed = error?.code === 'SETPOINT_NOT_CONFIRMED';
        return sendJson(response, notConfirmed ? 409 : 503, { error: notConfirmed ? error.message : 'Setpoint WT200 non disponibile', snapshot });
      }
    }
    if (url.pathname === '/api/hardware') {
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const registry = await hardwareStore.read();
      const assignments = await roleStore.read(registry.devices.map((device) => device.id));
      return sendJson(response, 200, {
        version: registry.version,
        devices: registry.devices.map((device) => ({
          ...device,
          role: assignments[device.id] || 'none',
          runtimeActive: false,
          online: false,
          state: null,
          rssi: null,
        })),
        roles: assignments,
      });
    }
    if (url.pathname === '/api/device-roles') {
      if (request.method === 'PUT') {
        try {
          const payload = await readJson(request); const registry = await hardwareStore.read();
          const device = registry.devices.find((item) => item.id === payload?.deviceId);
          if (!device || device.metadata?.adapter !== 'dewin-tuya') return sendJson(response, 400, { error: 'Sensore Dewin non valido' });
          const assignments = await roleStore.assignSensor(device.id, payload.role, registry.devices.map((item) => item.id));
          homeStatus.invalidate();
          return sendJson(response, 200, { assignments });
        } catch (error) { return sendJson(response, 400, { error: error.message || 'Ruolo non valido' }); }
      }
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'Metodo non consentito' });
      const registry = await hardwareStore.read();
      return sendJson(response, 200, {
        validRoles: Object.values(HOME_ROLES),
        sensorRoles: HOME_SENSOR_ROLE_LABELS,
        assignments: await roleStore.read(registry.devices.map((device) => device.id)),
      });
    }
    if (await serveStatic(response, url.pathname)) return;

    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Pagina non trovata');
  };
  // Serialize the complete hardware/role read-modify-write transaction, including
  // slow verification. Serializing only file writes permits stale snapshots to win.
  let hardwareTransactions = Promise.resolve();
  const runPlugConfiguration = operation => runPondCommand(async () => {
    const runtime = activePlugRuntime;
    if (runtime && pondPollingStarted) {
      runtime.stop(); pondPollingStarted = false;
      await runtime.pollPromise?.catch(() => {});
    }
    try { return await operation(); }
    finally { if (ownerEnabled() && activePlugRuntime && !pondPollingStarted) await startPondRuntime(); }
  });
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url || '/', 'http://localhost').pathname;
    const mutation = !['GET', 'HEAD'].includes(request.method) && (pathname.startsWith('/api/hardware/') || pathname === '/api/device-roles' || pathname.startsWith('/api/pond/'));
    const plugConfiguration = mutation && (pathname === '/api/pond/roles' || pathname.startsWith('/api/hardware/pond-plugs'));
    const run = () => plugConfiguration ? runPlugConfiguration(() => handleRequest(request, response)) : handleRequest(request, response);
    const operation = mutation ? hardwareTransactions.then(run) : run();
    if (mutation) hardwareTransactions = operation.catch(() => {});
    void operation.catch(() => { if (!response.headersSent) sendJson(response, 500, { error: 'Operazione non riuscita' }); });
  });
  server.once('listening', () => { wakeScheduler.start(); void cameraAutomation.start({ observeAlarm: false }).catch(error => console.error(`AUT-002 non disponibile: ${error.message || error}`)); });
  const alarmClock = setInterval(() => { void alarmStore.read().catch(() => {}); }, 1_000);
  server.on('close', () => {
    wakeScheduler.stop();
    unsubscribeZigbee?.();
    unsubscribeDoorVoice?.(); doorVoice.close();
    for (const client of lightEventClients) { try { client.end(); } catch {} }
    for (const client of doorContactEventClients) { try { client.end(); } catch {} }
    for (const client of motionSensorEventClients) { try { client.end(); } catch {} }
    for (const client of sensorEventClients) { try { client.end(); } catch {} }
    for (const client of pondEventClients) { try { client.end(); } catch {} }
    for (const client of temperatureVoiceEventClients) { try { client.end(); } catch {} }
    clearInterval(alarmClock); unsubscribeAlarm(); unsubscribeCameraAutomation(); cameraAutomation.close(); for (const client of alarmEventClients) { try { client.end(); } catch {} }
    zigbeeRuntime?.close();
    void cameras.close().catch(() => {});
    activePondHeatingController?.dispose?.();
    activePlugRuntime?.stop(); pondPollingStarted = false;
  });
  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const zigbeeRuntime = new HomeZigbeeSensorRuntime({ connect: connectMqtt });
  zigbeeRuntime.start();
  const server = createHomeControlServer({
    zigbeeRuntime,
    hoodRuntime: createHomeCiarraRuntime({
      deviceId: process.env.TUYA_CAPPA_ID,
      lanIp: process.env.TUYA_CAPPA_IP,
      localKey: process.env.TUYA_CAPPA_LOCAL_KEY,
    }),
  });
  server.listen(PORT, HOST, () => {
    console.log(`Home Control disponibile su http://${HOST}:${PORT}`);
  });
  const shutdown = () => {
    zigbeeRuntime.close();
    server.close(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
