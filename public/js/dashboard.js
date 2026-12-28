import { createCiarraCommands } from './ciarra-commands.js';
import {
  beginModeRequest,
  bindBoilerSetpointSlider,
  beginSetpointInteraction,
  beginSetpointRequest,
  createThermostatMutationState,
  createBoilerSetpointEditor,
  displayedThermostatSetpoint,
  finishThermostatRequest,
  initThermostat,
  isCurrentThermostatRequest,
  mergeConfirmedThermostatSnapshot,
  mergeThermostatRefreshSnapshot,
  runHeatingFastFollow,
  shouldAcceptThermostatStatus,
} from './thermostat.js';
import { initFloorplan, updateFloorplanWeather } from './floorplan.js';
import { createFloorplanState } from './floorplan-state.js';
import { renderWt200Schedule, selectWt200PeriodsForDate } from './boiler-schedule.js';
import { homeControlPath } from '../base-path.js';
import { initSettings } from '../settings.js';

const THERMOSTAT_CACHE_KEY = 'home-control:thermostat-snapshot';
const THERMOSTAT_REFRESH_MS = 5_000;
const THERMOSTAT_FAST_FOLLOW_MS = 5_000;
const THERMOSTAT_FAST_FOLLOW_INTERVAL_MS = 450;
const WEATHER_REFRESH_MS = 15 * 60_000;
let boilerSnapshot = null;
let indoorTemperatureRange = { minimum: null, maximum: null };
let cappaSnapshot = null;
const floorplanStore = createFloorplanState();
let floorplanReady = Promise.resolve();
let boilerEditor = null;
let thermostatMutation = createThermostatMutationState();
const setpointEditor = createBoilerSetpointEditor({ onChange: () => renderBoiler(boilerSnapshot) });
let cancelSetpointPointer = () => {};
let thermostatRefreshPromise = null;
let cappaRevision = 0;
let cappaSliderDraft = null;
let settingsPanelPromise = null;
const FLOORPLAN_VIEWBOX = { x: 1763.5, y: 1736.5, width: 1656, height: 1723 };
const REFERENCE_VIEWBOX = { x: 925, y: 1730, width: 3343, height: 1731 };

const deviceOverlays = [
  { id: 'temperature-cucina', type: 'temperature', room: 'Cucina', x: 3.08, y: 3.25, width: 11.715, height: 11.317 },
  { id: 'temperature-camera-matrimoniale', type: 'temperature', room: 'Camera matrimoniale', x: 84.601, y: 3.25, width: 11.715, height: 11.317 },
  { id: 'temperature-salotto', type: 'temperature', room: 'Salotto', temperatureSource: 'thermostat.currentTemperature', x: 3.08, y: 86.709, width: 11.715, height: 11.259 },
  { id: 'temperature-camera-ragazzi', type: 'temperature', room: 'Camera ragazzi', x: 84.601, y: 86.709, width: 11.715, height: 11.259 },
  { id: 'light-cucina', type: 'light', room: 'Cucina', x: 20.35, y: 16.019, width: 11.715, height: 11.259 },
  { id: 'light-camera-matrimoniale', type: 'light', room: 'Camera matrimoniale', x: 67.452, y: 15.554, width: 11.715, height: 11.259 },
  { id: 'light-disimpegno', type: 'light', room: 'Disimpegno', x: 53.502, y: 47.243, width: 11.775, height: 11.259 },
  { id: 'light-bagno', type: 'light', room: 'Bagno', x: 77.597, y: 47.243, width: 11.715, height: 11.259 },
  { id: 'light-salotto', type: 'light', room: 'Salotto', x: 20.229, y: 63.146, width: 11.775, height: 11.317 },
  { id: 'light-camera-ragazzi', type: 'light', room: 'Camera ragazzi', x: 67.572, y: 76.436, width: 11.775, height: 11.259 },
];

const roomLabels = [
  { id: 'label-cucina', name: 'Cucina', x: 34.8, y: 10.3, compact: false },
  { id: 'label-camera-matrimoniale', name: 'Camera matrimoniale', x: 61.2, y: 10.2, compact: true },
  { id: 'label-salotto', name: 'Salotto', x: 29.5, y: 50.1, compact: false },
  { id: 'label-bagno', name: 'Bagno', x: 87.4, y: 40.4, compact: false },
  { id: 'label-camera-ragazzi', name: 'Camera ragazzi', x: 68.8, y: 68.4, compact: true },
];

const externalLights = [
  { id: 'external-light-garden', title: 'Luce esterna', label: 'Giardino', sourceBox: { x: 9.767, y: 16.551, width: 5.803, height: 11.207 } },
  { id: 'external-light-courtyard', title: 'Luce esterna', label: 'Cortile', sourceBox: { x: 83.832, y: 69.931, width: 5.803, height: 11.207 } },
];

function lightIcon(className = 'device-icon') {
  return `
    <svg class="${className}" viewBox="0 0 64 64" aria-hidden="true">
      <path d="M20 29c0-7.2 5.5-13 12-13s12 5.8 12 13c0 4.2-1.9 7.1-4.4 10.3-1.8 2.3-2.9 4.2-3.3 6.7h-8.6c-.4-2.5-1.5-4.4-3.3-6.7C21.9 36.1 20 33.2 20 29Z"/>
      <path d="M27 50h10M28.5 55h7"/>
    </svg>
  `;
}

function temperatureIcon(className = 'temperature-icon') {
  return `
    <svg class="${className}" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M10 14.2V5.5a2 2 0 1 1 4 0v8.7a4.4 4.4 0 1 1-4 0Z"/>
      <path d="M12 7v8.7"/>
    </svg>
  `;
}

function cameraIcon() {
  return `
    <svg class="widget-icon widget-icon--camera" viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="32" cy="26" r="15"/>
      <circle cx="32" cy="26" r="6"/>
      <path d="M24 45h16M28 45l-4 9M36 45l4 9M24 54h16M32 11v-5"/>
    </svg>
  `;
}

function boilerIcon() {
  return `
    <svg class="widget-icon widget-icon--boiler" viewBox="0 0 64 64" aria-hidden="true">
      <path d="M24 22h16a4 4 0 0 1 4 4v24H20V26a4 4 0 0 1 4-4Z"/>
      <path d="M26 34h12M28 44h8M25 14c-3-4 3-6 0-10M33 14c-3-4 3-6 0-10M41 14c-3-4 3-6 0-10"/>
      <circle cx="40" cy="34" r="1.8"/>
    </svg>
  `;
}

function setPercentBox(element, item) {
  element.style.setProperty('--x', `${item.x}%`);
  element.style.setProperty('--y', `${item.y}%`);
  element.style.setProperty('--w', `${item.width}%`);
  element.style.setProperty('--h', `${item.height}%`);
}

function createLight(item) {
  const element = document.createElement('div');
  element.className = 'floorplan-device floorplan-device--light';
  element.id = item.id;
  element.setAttribute('aria-label', `Placeholder luce ${item.room}`);
  element.setAttribute('data-device-type', item.type);
  setPercentBox(element, item);
  element.innerHTML = lightIcon();
  return element;
}

function createTemperature(item) {
  const element = document.createElement('div');
  element.className = 'floorplan-device floorplan-device--temperature is-unavailable';
  element.id = item.id;
  element.setAttribute('aria-label', `Temperatura ${item.room}: non disponibile`);
  element.setAttribute('data-device-type', item.type);
  if (item.temperatureSource) element.dataset.temperatureSource = item.temperatureSource;
  setPercentBox(element, item);
  element.innerHTML = `${temperatureIcon()}<span>— °C</span>`;
  return element;
}

function createExternalLight(item) {
  const element = document.createElement('article');
  element.className = 'external-light-card neon-card';
  element.id = item.id;
  element.setAttribute('aria-label', `${item.title} ${item.label}`);
  element.setAttribute('data-widget-type', 'external-light');
  element.innerHTML = `
    <div>
      <strong>${item.title}</strong>
      <span>${item.label}</span>
    </div>
    <div class="external-light-bulb" aria-hidden="true">${lightIcon('device-icon device-icon--external')}</div>
  `;
  return element;
}

function renderFloorplan() {
  const deviceLayer = document.querySelector('[data-floorplan-devices]');
  const labelLayer = document.querySelector('[data-floorplan-labels]');
  if (!deviceLayer || !labelLayer) return;

  const fragment = document.createDocumentFragment();
  for (const item of deviceOverlays) {
    fragment.append(item.type === 'light' ? createLight(item) : createTemperature(item));
  }
  deviceLayer.append(fragment);

  const labelFragment = document.createDocumentFragment();
  for (const label of roomLabels) {
    const element = document.createElement('span');
    element.className = `room-label${label.compact ? ' room-label--compact' : ''}`;
    element.id = label.id;
    element.style.setProperty('--x', `${label.x}%`);
    element.style.setProperty('--y', `${label.y}%`);
    element.textContent = label.name;
    labelFragment.append(element);
  }
  labelLayer.append(labelFragment);
}

function renderExternalLights() {
  const slots = document.querySelectorAll('[data-external-light-slot]');
  for (const slot of slots) {
    const light = externalLights.find((item) => item.id === slot.dataset.externalLightSlot);
    if (light) slot.append(createExternalLight(light));
  }
}

function renderWidgetIcons() {
  const cameraSlot = document.querySelector('[data-camera-icon]');
  const boilerSlot = document.querySelector('[data-boiler-icon]');
  if (cameraSlot) cameraSlot.innerHTML = cameraIcon();
  if (boilerSlot) boilerSlot.innerHTML = boilerIcon();
}

function temperatureText(value) {
  if (!Number.isFinite(value)) return '— °C';
  return `${new Intl.NumberFormat('it-IT', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value)} °C`;
}

function booleanText(value) {
  if (value === true) return 'Attivo';
  if (value === false) return 'Disattivo';
  return '—';
}

function updatedAtText(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('it-IT', { dateStyle: 'short', timeStyle: 'short' }).format(date);
}

function periodsForDate(schedule, date) {
  return selectWt200PeriodsForDate(schedule, date);
}

function activeScheduleTemperature(schedule, now = new Date()) {
  const periods = periodsForDate(schedule, now);
  if (!Array.isArray(periods) || !periods.length) return null;
  const currentMinute = now.getHours() * 60 + now.getMinutes();
  const active = periods.filter((period) => period.hour * 60 + period.minute <= currentMinute).at(-1);
  if (active) return active.temperature;
  const previousDay = new Date(now);
  previousDay.setDate(now.getDate() - 1);
  return periodsForDate(schedule, previousDay)?.at(-1)?.temperature ?? null;
}

function renderFloorplanThermostatTemperature(snapshot) {
  const marker = document.querySelector('[data-temperature-source="thermostat.currentTemperature"]');
  if (!marker) return;

  const value = snapshot?.thermostat?.currentTemperature;
  const available = Number.isFinite(value);
  marker.classList.toggle('is-unavailable', !available);
  marker.querySelector('span').textContent = available ? temperatureText(value) : '— °C';
  marker.setAttribute('aria-label', available ? `Temperatura Salotto: ${temperatureText(value)}` : 'Temperatura Salotto: non disponibile');
}

function snapshotForThermostatDisplay(snapshot) {
  const displayedSetpoint = displayedThermostatSetpoint(snapshot, thermostatMutation);
  if (!snapshot || displayedSetpoint === snapshot?.thermostat?.setpointTemperature) return snapshot;
  return { ...snapshot, thermostat: { ...snapshot.thermostat, setpointTemperature: displayedSetpoint } };
}

function applyThermostatSnapshot(snapshot, { preserveSetpoint = false, preserveMissing = false } = {}) {
  setpointEditor.observe(snapshot);
  boilerSnapshot = mergeThermostatRefreshSnapshot(boilerSnapshot, snapshot, { mutation: thermostatMutation, preserveSetpoint, preserveMissing });
  floorplanStore.applyThermostatSnapshot(boilerSnapshot);
  renderBoiler(boilerSnapshot);
  boilerEditor?.updateSnapshot(snapshotForThermostatDisplay(boilerSnapshot));
}

function requestLiveThermostatSnapshot() {
  thermostatRefreshPromise ||= fetch(homeControlPath('/api/thermostat/live'), { cache: 'no-store', signal: AbortSignal.timeout(3_000) })
    .then(async response => {
      if (!response.ok) throw new Error('Termostato non disponibile');
      return response.json();
    })
    .finally(() => { thermostatRefreshPromise = null; });
  return thermostatRefreshPromise;
}

async function fastFollowHeatingState(previousHeatingActive) {
  await runHeatingFastFollow({
    previousHeatingActive,
    readSnapshot: requestLiveThermostatSnapshot,
    applySnapshot: snapshot => applyThermostatSnapshot(snapshot, { preserveSetpoint: true }),
    currentHeatingActive: () => boilerSnapshot?.heatingActive,
    durationMs: THERMOSTAT_FAST_FOLLOW_MS,
    intervalMs: THERMOSTAT_FAST_FOLLOW_INTERVAL_MS,
  });
}

async function loadThermostatSnapshot() {
  const requestedRevision = thermostatMutation.revision;
  try {
    const snapshot = await requestLiveThermostatSnapshot();
    const preserveSetpoint = thermostatMutation.phase !== 'idle' || requestedRevision !== thermostatMutation.revision;
    applyThermostatSnapshot(snapshot, { preserveSetpoint });
  } catch { /* /api/home/status mantiene la gestione offline generale. */ }
  finally { setTimeout(loadThermostatSnapshot, THERMOSTAT_REFRESH_MS); }
}

function connectThermostatEvents() {
  if (typeof EventSource === 'undefined') return;
  const events = new EventSource(homeControlPath('/api/thermostat/events'));
  events.addEventListener('message', (event) => {
    try { applyThermostatSnapshot(JSON.parse(event.data), { preserveSetpoint: true, preserveMissing: true }); } catch { /* Evento incompleto: attende il prossimo refresh LAN. */ }
  });
}

function connectZigbeeSensorEvents() {
  if (typeof EventSource === 'undefined') return;
  const events = new EventSource(homeControlPath('/api/sensors/events'));
  events.addEventListener('message', event => {
    try { floorplanStore.applyZigbeeSensorsSnapshot(JSON.parse(event.data)); } catch { /* The next HTTP refresh remains the recovery path. */ }
  });
}

function renderBoiler(snapshot = null) {
  const thermostat = snapshot?.thermostat || {};
  const online = snapshot?.online === true;
  const onlineElement = document.querySelector('[data-boiler-online]');
  const setpoint = document.querySelector('[data-boiler-setpoint]');
  const current = document.querySelector('[data-boiler-current]');
  const frost = document.querySelector('[data-boiler-frost]');
  const lock = document.querySelector('[data-boiler-lock]');
  const updated = document.querySelector('[data-boiler-updated]');
  const rawMode = document.querySelector('[data-boiler-raw-mode]');
  const heating = document.querySelector('[data-boiler-heating]');
  const heatingIcon = document.querySelector('[data-boiler-heating-icon]');
  const schedule = document.querySelector('[data-boiler-schedule]');
  const minmax = document.querySelector('.boiler-minmax');

  if (onlineElement) {
    onlineElement.textContent = online ? 'Online' : 'Offline';
    onlineElement.classList.toggle('static-status--online', online);
    onlineElement.classList.toggle('static-status--offline', !online);
  }
  const editor = setpointEditor.state();
  const displayedSetpoint = editor.phase === 'view' ? (editor.confirmed ?? thermostat.setpointTemperature) : editor.draft;
  if (setpoint) setpoint.textContent = temperatureText(displayedSetpoint);
  const setpointControl = document.querySelector('[data-boiler-setpoint-control]');
  if (setpointControl) {
    setpointControl.disabled = thermostat.mode !== 'manual' || editor.phase === 'saving' || thermostatMutation.phase === 'pending' || !Number.isFinite(editor.confirmed) || editor.confirmed < 5 || editor.confirmed > 30;
    if (Number.isFinite(displayedSetpoint)) setpointControl.value = displayedSetpoint;
  }
  const setpointCard = document.querySelector('.boiler-temperature--setpoint');
  setpointCard?.classList.toggle('is-editing', editor.phase === 'editing');
  for (const button of document.querySelectorAll('[data-boiler-setpoint-save], [data-boiler-setpoint-cancel]')) {
    button.hidden = editor.phase === 'view';
    button.disabled = editor.phase === 'saving' || (button.hasAttribute('data-boiler-setpoint-save') && (editor.conflict || editor.uncertain || editor.dragging));
  }
  const setpointMessage = document.querySelector('[data-boiler-setpoint-message]');
  if (setpointMessage) {
    const message = editor.phase === 'saving' ? 'Salvataggio in corso...' : editor.conflict ? 'Il setpoint e cambiato: annulla e riprova.' : editor.error || (Number.isFinite(editor.confirmed) && (editor.confirmed < 5 || editor.confirmed > 30) ? 'Setpoint fuori intervallo regolabile (5-30 °C).' : null);
    setpointMessage.hidden = !message; setpointMessage.textContent = message || '';
  }
  if (current) current.textContent = temperatureText(thermostat.currentTemperature);
  if (frost) frost.textContent = booleanText(thermostat.frostProtection);
  if (lock) lock.textContent = booleanText(thermostat.childLock);
  if (heating) heating.textContent = snapshot?.heatingActive === true ? 'Attivo' : snapshot?.heatingActive === false ? 'Inattivo' : 'Non disponibile';
  if (heatingIcon) heatingIcon.src = homeControlPath('/design/' + (snapshot?.heatingActive === true ? 'fire.svg' : 'nofire.svg'));
  if (updated) updated.textContent = updatedAtText(snapshot?.updatedAt);
  renderWt200Schedule(schedule, snapshot?.schedule);
  renderFloorplanThermostatTemperature(snapshot);

  if (minmax) minmax.textContent = `Min/max: ${temperatureText(indoorTemperatureRange.minimum)} / ${temperatureText(indoorTemperatureRange.maximum)}`;

  const mode = thermostat.mode;
  for (const option of document.querySelectorAll('[data-boiler-mode-option]')) {
    option.classList.toggle('is-active', option.dataset.boilerModeOption === mode);
    option.classList.toggle('boiler-mode--disabled', thermostatMutation.phase !== 'idle');
  }
  if (rawMode) {
    const isKnown = mode === 'manual' || mode === 'auto';
    rawMode.hidden = !mode || isKnown;
    rawMode.textContent = isKnown || !mode ? '' : `Stato WT200: ${mode}`;
  }
}

const cappaAsset = name => homeControlPath('/design/' + name);

function syncCappaFanPresentation(fanSpeed) {
  const speed = Number.isInteger(fanSpeed) && fanSpeed >= 0 && fanSpeed <= 4 ? fanSpeed : 0;
  for (const button of document.querySelectorAll('[data-cappa-fan-speed]')) {
    button.classList.toggle('is-active', Number(button.dataset.cappaFanSpeed) === fanSpeed);
  }
  const slider = document.querySelector('[data-cappa-fan-slider]');
  if (slider) {
    slider.value = String(cappaSliderDraft ?? speed);
    slider.style.setProperty('--fan-speed', String(Number(slider.value) / 4 * 100) + '%');
  }
}

function renderCappa(snapshot = cappaSnapshot) {
  const online = snapshot?.online === true;
  const power = typeof snapshot?.power === 'boolean' ? snapshot.power : null;
  const light = ['off', 'level1', 'level2'].includes(snapshot?.light) ? snapshot.light : null;
  const disabled = !online;
  const onlineElement = document.querySelector('[data-cappa-online]');
  if (onlineElement) {
    onlineElement.textContent = online ? 'Online' : 'Offline';
    onlineElement.classList.toggle('static-status--online', online);
    onlineElement.classList.toggle('static-status--offline', !online);
  }
  const mainIcon = document.querySelector('[data-cappa-main-icon]');
  if (mainIcon && power !== null) mainIcon.src = cappaAsset(power ? 'CAPPAON.svg' : 'CAPPAOFF.svg');
  const powerButton = document.querySelector('[data-cappa-power]');
  if (powerButton) {
    powerButton.disabled = disabled || power === null;
    powerButton.setAttribute('aria-pressed', String(power === true));
    powerButton.setAttribute('aria-busy', String(cappaCommands.requested('power') !== undefined));
  }
  const powerIcon = document.querySelector('[data-cappa-power-icon]');
  if (powerIcon && power !== null) powerIcon.src = cappaAsset(power ? 'poweron.svg' : 'poweroff.svg');
  const powerLabel = document.querySelector('[data-cappa-power-label]');
  if (powerLabel) powerLabel.textContent = power === null ? 'Non disponibile' : power ? 'SPEGNI' : 'ACCENDI';
  for (const button of document.querySelectorAll('[data-cappa-fan-speed]')) {
    button.disabled = disabled;
    button.setAttribute('aria-busy', String(Number(button.dataset.cappaFanSpeed) === cappaCommands.requested('fanSpeed')));
  }
  syncCappaFanPresentation(snapshot?.fanSpeed);
  const fanSlider = document.querySelector('[data-cappa-fan-slider]');
  if (fanSlider) fanSlider.disabled = disabled;
  const lightIcon = document.querySelector('[data-cappa-light-icon]');
  if (lightIcon && light) lightIcon.src = cappaAsset(light === 'off' ? 'lampoff.svg' : 'lampon.svg');
  for (const button of document.querySelectorAll('[data-cappa-light]')) {
    button.disabled = disabled;
    button.setAttribute('aria-busy', String(button.dataset.cappaLight === cappaCommands.requested('light')));
    button.classList.toggle('is-active', button.dataset.cappaLight === light);
  }
  const operatingStatus = document.querySelector('[data-cappa-operating-status]');
  if (operatingStatus) operatingStatus.textContent = snapshot?.operatingStatus === 'on' ? 'Operativa' : snapshot?.operatingStatus === 'off' ? 'Spenta' : '—';
  const updated = document.querySelector('[data-cappa-updated]');
  if (updated) updated.textContent = updatedAtText(snapshot?.updatedAt);
}

function applyCappa(state) {
  cappaRevision++;
  cappaSnapshot = state;
  floorplanStore.applyHoodSnapshot(state);
}

const cappaCommands = createCiarraCommands({
  async write(path, field, value, signal) {
    const response = await fetch(homeControlPath(path), { method: 'PUT', signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [field]: value }) });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error || 'Comando cappa non riuscito'), { state: result.state });
    return result;
  },
  async read(signal) {
    const response = await fetch(homeControlPath('/api/hood'), { signal, cache: 'no-store' });
    if (!response.ok) throw new Error('Lettura cappa non disponibile');
    return response.json();
  },
  confirmed: applyCappa,
  unavailable() { applyCappa({ ...cappaSnapshot, online: false }); },
  changed(message) {
    const element = document.querySelector('[data-cappa-message]');
    if (element) element.textContent = message;
    renderCappa();
  },
});

async function saveSetpoint() {
  if (boilerSnapshot?.thermostat?.mode !== 'manual' || thermostatMutation.phase !== 'idle') return;
  const pending = setpointEditor.beginSave();
  if (!pending) return;
  const { id, value: temperature } = pending;
  if (temperature === setpointEditor.state().confirmed) { setpointEditor.saved(id, { thermostat: { setpointTemperature: temperature } }); return; }
  const previousHeatingActive = boilerSnapshot?.heatingActive;
  thermostatMutation = beginSetpointRequest(beginSetpointInteraction(thermostatMutation, temperature));
  const requestId = thermostatMutation.requestId;
  renderBoiler(boilerSnapshot);
  try {
    const response = await fetch(homeControlPath('/api/thermostat/setpoint'), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ temperature }), signal: AbortSignal.timeout(30_000) });
    const result = await response.json();
    if (!response.ok || result.snapshot?.thermostat?.setpointTemperature !== temperature) {
      const error = new Error(result.error || 'Il WT200 non ha confermato il setpoint richiesto'); error.snapshot = result.snapshot; error.requestCompleted = true; throw error;
    }
    if (!isCurrentThermostatRequest(thermostatMutation, requestId, 'setpoint')) return;
    boilerSnapshot = mergeConfirmedThermostatSnapshot(boilerSnapshot, result.snapshot);
    thermostatMutation = finishThermostatRequest(thermostatMutation, requestId, 'setpoint');
    setpointEditor.saved(id, result.snapshot);
    floorplanStore.applyThermostatSnapshot(boilerSnapshot);
    sessionStorage.setItem(THERMOSTAT_CACHE_KEY, JSON.stringify(boilerSnapshot)); renderBoiler(boilerSnapshot);
    boilerEditor?.updateSnapshot(boilerSnapshot); void fastFollowHeatingState(previousHeatingActive);
  } catch (error) {
    if (!isCurrentThermostatRequest(thermostatMutation, requestId, 'setpoint')) return;
    if (error.snapshot) boilerSnapshot = mergeConfirmedThermostatSnapshot(boilerSnapshot, error.snapshot);
    thermostatMutation = finishThermostatRequest(thermostatMutation, requestId, 'setpoint');
    setpointEditor.failed(id, !error.requestCompleted ? 'Esito incerto: annulla e verifica il setpoint prima di riprovare.' : error.message, error.snapshot, { uncertain: !error.requestCompleted });
    if (boilerSnapshot?.thermostat?.mode === 'auto' || !document.querySelector('[data-boiler-modal]')?.open) setpointEditor.cancel();
    floorplanStore.applyThermostatSnapshot(boilerSnapshot); boilerEditor?.updateSnapshot(boilerSnapshot); renderBoiler(boilerSnapshot);
  }
}

function bindSetpointControls() {
  const control = document.querySelector('[data-boiler-setpoint-control]');
  if (!control) return;
  cancelSetpointPointer = bindBoilerSetpointSlider(control, setpointEditor, () => boilerSnapshot?.thermostat?.mode);
  document.querySelector('[data-boiler-setpoint-save]')?.addEventListener('click', () => void saveSetpoint());
  document.querySelector('[data-boiler-setpoint-cancel]')?.addEventListener('click', () => setpointEditor.cancel());
}

async function loadHomeSnapshot() {
  const requestedAt = Date.now();
  const hoodRevision = cappaRevision;
  const requestedThermostatRevision = thermostatMutation.revision;
  try {
    await floorplanReady;
    const response = await fetch(homeControlPath('/api/home/status'), { cache: 'no-store', signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error('Stato casa non disponibile');
    const home = await response.json();
    const acceptThermostat = shouldAcceptThermostatStatus({ requestedRevision: requestedThermostatRevision, currentRevision: thermostatMutation.revision });
    if (acceptThermostat) applyThermostatSnapshot(home.thermostat);
    if (hoodRevision === cappaRevision && !cappaCommands.busy && !(Date.parse(home.hood?.updatedAt) < Date.parse(cappaSnapshot?.updatedAt))) cappaSnapshot = home.hood;
    floorplanStore.applyHomeSnapshot({ ...home, hood: cappaSnapshot, thermostat: boilerSnapshot }, requestedAt);
    indoorTemperatureRange = {
      minimum: Number.isFinite(home.indoorMinimumTemperature) ? home.indoorMinimumTemperature : null,
      maximum: Number.isFinite(home.indoorMaximumTemperature) ? home.indoorMaximumTemperature : null,
    };
    renderBoiler(boilerSnapshot);
    renderCappa(cappaSnapshot);
    if (acceptThermostat) boilerEditor?.updateSnapshot(snapshotForThermostatDisplay(boilerSnapshot));
    const average = document.querySelector('.boiler-temperature--home');
    average.querySelector('strong').textContent = temperatureText(home.averageTemperature);
    average.querySelector('em').textContent = home.indoorSensorCount ? home.indoorSensorCount + ' sensori interni disponibili' : 'Sensori non disponibili';
  } catch {
    if (hoodRevision === cappaRevision && !cappaCommands.busy && cappaSnapshot) cappaSnapshot = { ...cappaSnapshot, online: false };
    floorplanStore.applyHomeSnapshot({ thermostat: boilerSnapshot, hood: cappaSnapshot });
    indoorTemperatureRange = { minimum: null, maximum: null };
    renderBoiler(boilerSnapshot);
    renderCappa(cappaSnapshot);
    const average = document.querySelector('.boiler-temperature--home');
    average.querySelector('strong').textContent = '— °C';
    average.querySelector('em').textContent = 'Sensori non disponibili';
  } finally {
    setTimeout(loadHomeSnapshot, 30_000);
  }
}

async function loadWeatherSnapshot() {
  try {
    const response = await fetch(homeControlPath('/api/weather'), { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error('Meteo non disponibile');
    updateFloorplanWeather(await response.json());
  } catch {
    // The floorplan keeps the last valid snapshot (or its unavailable placeholder).
  } finally {
    setTimeout(loadWeatherSnapshot, WEATHER_REFRESH_MS);
  }
}

function showModeMessage(message) {
  const element = document.querySelector('[data-boiler-raw-mode]');
  if (!element) return;
  element.hidden = false;
  element.textContent = message;
}

async function setBoilerMode(mode) {
  if (setpointEditor.state().phase === 'saving' || thermostatMutation.phase !== 'idle') return;
  if (setpointEditor.state().phase === 'editing') { if (mode !== 'auto') return; setpointEditor.cancel(); }
  const previousSnapshot = boilerSnapshot;
  const previousHeatingActive = boilerSnapshot?.heatingActive;
  thermostatMutation = beginModeRequest(thermostatMutation);
  const requestId = thermostatMutation.requestId;
  renderBoiler(boilerSnapshot);
  try {
    const response = await fetch(homeControlPath('/api/thermostat/mode'), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }) });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(result.error || 'Cambio modalita non riuscito');
      error.snapshot = result.snapshot;
      throw error;
    }
    if (!isCurrentThermostatRequest(thermostatMutation, requestId, 'mode')) return;
    boilerSnapshot = mergeConfirmedThermostatSnapshot(boilerSnapshot, result.snapshot);
    setpointEditor.observe(result.snapshot);
    thermostatMutation = finishThermostatRequest(thermostatMutation, requestId, 'mode');
    floorplanStore.applyThermostatSnapshot(boilerSnapshot);
    sessionStorage.setItem(THERMOSTAT_CACHE_KEY, JSON.stringify(boilerSnapshot));
    renderBoiler(boilerSnapshot);
    boilerEditor?.updateSnapshot(boilerSnapshot);
    void fastFollowHeatingState(previousHeatingActive);
  } catch (error) {
    if (!isCurrentThermostatRequest(thermostatMutation, requestId, 'mode')) return;
    boilerSnapshot = error.snapshot || boilerSnapshot || previousSnapshot;
    setpointEditor.observe(boilerSnapshot);
    thermostatMutation = finishThermostatRequest(thermostatMutation, requestId, 'mode');
    floorplanStore.applyThermostatSnapshot(boilerSnapshot);
    boilerEditor?.updateSnapshot(boilerSnapshot);
    renderBoiler(boilerSnapshot);
    showModeMessage(error.message);
  }
}

function bindBoilerModeControls() {
  for (const option of document.querySelectorAll('[data-boiler-mode-option]')) {
    option.tabIndex = 0;
    option.setAttribute('role', 'button');
    option.addEventListener('click', () => void setBoilerMode(option.dataset.boilerModeOption));
    option.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); void setBoilerMode(option.dataset.boilerModeOption); } });
  }
}


function initBoilerModal() {
  const modal = document.querySelector('[data-boiler-modal]');
  const host = modal.querySelector('[data-boiler-editor-host]');
  let editorPromise;
  const loadEditor = () => editorPromise ||= (async () => {
    const response = await fetch(homeControlPath('/thermostat.html'), { cache: 'no-store' });
    if (!response.ok) throw new Error('Programmazione non disponibile');
    const page = new DOMParser().parseFromString(await response.text(), 'text/html');
    const editor = page.querySelector('.thermostat-editor');
    if (!editor) throw new Error('Editor programmazione non disponibile');
    host.replaceChildren(document.importNode(editor, true));
    boilerEditor = initThermostat(modal, {
      initialSnapshot: boilerSnapshot || {},
      onSaved(snapshot) {
        boilerSnapshot = { ...boilerSnapshot, schedule: snapshot.schedule };
        sessionStorage.setItem(THERMOSTAT_CACHE_KEY, JSON.stringify(boilerSnapshot));
        renderBoiler(boilerSnapshot);
      },
    });
  })().catch(error => {
    const message = document.createElement('p');
    message.setAttribute('role', 'status');
    message.textContent = error.message;
    host.replaceChildren(message);
    editorPromise = null;
  });
  const open = async section => {
    if (!modal.open) modal.showModal();
    if (section !== 'programming') modal.scrollTop = 0;
    await loadEditor();
    if (modal.open && section === 'programming') {
      host.scrollIntoView({ block: 'start', behavior: 'smooth' });
      host.querySelector('input, button')?.focus({ preventScroll: true });
    }
  };
  modal.addEventListener('close', () => { setpointEditor.close(); cancelSetpointPointer(); boilerEditor?.cancelEditing(); });
  modal.querySelector('[data-boiler-modal-close]').addEventListener('click', () => modal.close());
  modal.addEventListener('click', event => {
    if (event.target !== modal) return;
    const box = modal.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) modal.close();
  });
  document.addEventListener('home-control:open-boiler', event => void open(event.detail?.section));
}

function initCappaModal() {
  const modal = document.querySelector('[data-cappa-modal]');
  if (!modal) return;
  const close = () => modal.close();
  modal.querySelector('[data-cappa-modal-close]').addEventListener('click', close);
  modal.addEventListener('click', event => {
    if (event.target !== modal) return;
    const box = modal.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
  });
  document.addEventListener('home-control:open-cappa', () => { renderCappa(); if (!modal.open) modal.showModal(); });
  modal.querySelector('[data-cappa-power]').addEventListener('click', () => {
    if (typeof cappaSnapshot?.power === 'boolean') void cappaCommands.submit('/api/hood/power', 'power', !(cappaCommands.requested('power') ?? cappaSnapshot.power));
  });
  for (const button of modal.querySelectorAll('[data-cappa-fan-speed]')) button.addEventListener('click', () => {
    const fanSpeed = Number(button.dataset.cappaFanSpeed);
    if (cappaCommands.busy || fanSpeed !== cappaSnapshot?.fanSpeed) cappaCommands.submit('/api/hood/fan-speed', 'fanSpeed', fanSpeed);
  });
  const fanSlider = modal.querySelector('[data-cappa-fan-slider]');
  fanSlider.addEventListener('input', () => { cappaSliderDraft = Number(fanSlider.value); syncCappaFanPresentation(cappaSnapshot?.fanSpeed); });
  fanSlider.addEventListener('pointercancel', () => { cappaSliderDraft = null; renderCappa(); });
  fanSlider.addEventListener('change', () => {
    const fanSpeed = Number(fanSlider.value);
    cappaSliderDraft = null;
    renderCappa();
    if (cappaCommands.busy || fanSpeed !== cappaSnapshot?.fanSpeed) cappaCommands.submit('/api/hood/fan-speed', 'fanSpeed', fanSpeed);
  });
  for (const button of modal.querySelectorAll('[data-cappa-light]')) button.addEventListener('click', () => {
    const light = button.dataset.cappaLight;
    if (cappaCommands.busy || light !== cappaSnapshot?.light) cappaCommands.submit('/api/hood/light', 'light', light);
  });
}

function initSettingsModal() {
  const modal = document.querySelector('[data-settings-modal]');
  if (!modal) return;
  const content = modal.querySelector('[data-settings-modal-content]');
  const close = () => modal.close();
  modal.querySelector('[data-settings-modal-close]').addEventListener('click', close);
  modal.addEventListener('click', event => {
    if (event.target !== modal) return;
    const box = modal.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
  });

  const loadPanel = () => {
    if (settingsPanelPromise) return settingsPanelPromise;
    settingsPanelPromise = fetch(homeControlPath('/settings'), { cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const page = new DOMParser().parseFromString(await response.text(), 'text/html');
        const settingsContent = page.querySelector('[data-settings-content]');
        if (!settingsContent) throw new Error('Contenuto impostazioni non disponibile');
        content.replaceChildren(document.importNode(settingsContent, true));
        initSettings(content.querySelector('[data-settings-content]'));
      })
      .catch(error => {
        settingsPanelPromise = null;
        content.textContent = `Impossibile caricare le impostazioni: ${error.message}`;
      });
    return settingsPanelPromise;
  };

  const open = async () => {
    if (!modal.open) modal.showModal();
    await loadPanel();
  };
  document.addEventListener('click', event => {
    const trigger = event.target.closest('.floorplan-integration-options');
    if (!trigger) return;
    event.preventDefault();
    void open();
  });
}

function fitFloorplanToViewport() {
  const stage = document.querySelector('[data-layered-floorplan]');
  const shell = document.querySelector('.dashboard-shell');
  const panel = document.querySelector('.floorplan-dashboard');

  const fit = () => {
    const stageStyle = getComputedStyle(stage);
    const bottomSpace = [shell, panel].reduce((space, element) => {
      const style = getComputedStyle(element);
      return space + parseFloat(style.paddingBottom) + parseFloat(style.borderBottomWidth);
    }, parseFloat(getComputedStyle(document.body).paddingBottom));
    const top = stage.getBoundingClientRect().top + window.scrollY;
    const available = window.innerHeight - top - parseFloat(stageStyle.marginBottom) - bottomSpace;
    stage.style.setProperty('--floorplan-available-height', Math.max(100, available) + 'px');
  };
  for (const element of [document.querySelector('[data-floorplan-status]')].filter(Boolean)) new ResizeObserver(fit).observe(element);
  window.addEventListener('resize', fit);
  fit();
}

function renderDashboard() {
  initBoilerModal();
  initCappaModal();
  initSettingsModal();
  fitFloorplanToViewport();
  floorplanReady = initFloorplan({ store: floorplanStore });
  renderExternalLights();
  renderWidgetIcons();
  renderBoiler();
  renderCappa();
  bindBoilerModeControls();
  bindSetpointControls();
  void loadHomeSnapshot();
  void loadWeatherSnapshot();
  setTimeout(loadThermostatSnapshot, THERMOSTAT_REFRESH_MS);
  connectThermostatEvents();
  connectZigbeeSensorEvents();
}

window.homeControlFloorplan = {
  floorplanViewBox: FLOORPLAN_VIEWBOX,
  referenceViewBox: REFERENCE_VIEWBOX,
  deviceOverlays,
  externalLights,
  roomLabels,
};

renderDashboard();
