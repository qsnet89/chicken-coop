const $ = (id) => document.getElementById(id);
const API_ENDPOINT = 'api';
const HISTORY_LIMIT = 24;
const ACTIVITY_KEY = 'coopRecentActivity';
const state = { mode: 'cloud', auto: true, lights: false, fan: false, status: null, history: [], timer: null, demoTick: 0, connected: false, lightFault: null };

function notifyActivity(title, detail) {
  if ('Notification' in window && Notification.permission === 'granted') {
    try { new Notification(title, { body: detail, tag: 'coop-' + title.toLowerCase().replace(/[^a-z0-9]+/g, '-') }); } catch { /* Tab may be closing. */ }
  }
}

function refreshNotificationButton() {
  const button = $('notificationButton');
  if (!('Notification' in window)) { button.textContent = 'Notifikasi tidak didukung'; button.disabled = true; return; }
  button.textContent = Notification.permission === 'granted' ? 'Notifikasi aktif' : Notification.permission === 'denied' ? 'Izin diblokir' : 'Aktifkan notifikasi';
  button.disabled = Notification.permission !== 'default';
}

function setButtonState(buttonId, active) {
  const button = $(buttonId);
  button.classList.toggle('is-selected', active);
  button.setAttribute('aria-pressed', String(active));
}

function setIndicator(id, active, text) {
  const indicator = $(id);
  indicator.classList.toggle('is-on', active);
  indicator.classList.toggle('is-off', !active);
  indicator.querySelector('span').textContent = text;
}

function setControlAvailability(auto, connected) {
  const locked = state.mode === 'cloud' && !connected;
  $('autoButton').disabled = locked;
  $('manualButton').disabled = locked;
  $('lampOnButton').disabled = auto || locked;
  $('lampOffButton').disabled = auto || locked;
  $('fanOnButton').disabled = auto || locked;
  $('fanOffButton').disabled = auto || locked;
}

function recordActivity(title, detail, warning = false, notify = true) {
  const list = $('activityList');
  if (list.querySelector('li[data-empty]')) list.innerHTML = '';
  const item = document.createElement('li');
  const mark = document.createElement('span');
  mark.className = `activity-mark${warning ? ' warn' : ''}`;
  mark.textContent = warning ? '!' : '•';
  const copy = document.createElement('span');
  const strong = document.createElement('strong');
  strong.textContent = title;
  const small = document.createElement('small');
  small.textContent = detail;
  copy.append(strong, small);
  const time = document.createElement('time');
  const createdAt = new Date();
  time.textContent = 'sekarang';
  time.dateTime = createdAt.toISOString();
  item.append(mark, copy, time);
  list.prepend(item);
  while (list.children.length > 4) list.lastElementChild.remove();
  try {
    const entries = JSON.parse(localStorage.getItem(ACTIVITY_KEY) || '[]');
    entries.unshift({ title, detail, warning, at: createdAt.toISOString() });
    localStorage.setItem(ACTIVITY_KEY, JSON.stringify(entries.slice(0, 4)));
  } catch { /* Keep the activity visible for this page session. */ }
  if (notify) notifyActivity(title, detail);
}

function restoreActivities() {
  try {
    const entries = JSON.parse(localStorage.getItem(ACTIVITY_KEY) || '[]');
    if (!Array.isArray(entries) || entries.length === 0) return;
    const list = $('activityList');
    list.replaceChildren();
    entries.slice(0, 4).forEach((entry) => {
      const item = document.createElement('li');
      const mark = document.createElement('span'); mark.className = `activity-mark${entry.warning ? ' warn' : ''}`; mark.textContent = entry.warning ? '!' : '•';
      const copy = document.createElement('span'); const title = document.createElement('strong'); title.textContent = entry.title; const detail = document.createElement('small'); detail.textContent = entry.detail; copy.append(title, detail);
      const time = document.createElement('time'); const date = new Date(entry.at); time.dateTime = entry.at; time.textContent = Number.isNaN(date.valueOf()) ? '' : date.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
      item.append(mark, copy, time); list.append(item);
    });
  } catch { /* Ignore malformed local activity history. */ }
}

function setConnection(connected, message) {
  const wasConnected = state.connected;
  state.connected = connected;
  const live = state.mode === 'cloud' && connected;
  $('connectionDot').classList.toggle('connected', live);
  $('sidebarConnection').textContent = live ? 'ESP32 tersambung' : state.mode === 'demo' ? 'Mode simulasi' : 'Menunggu ESP32';
  $('modeChip').classList.toggle('live', live);
  $('modeChip').innerHTML = `<i></i>${live ? 'ESP32 TERHUBUNG' : state.mode === 'demo' ? 'MODE SIMULASI' : 'ESP32 OFFLINE'}`;
  $('deviceState').textContent = live ? 'ESP32 terhubung' : state.mode === 'demo' ? 'Mode simulasi aktif' : 'ESP32 offline';
  $('deviceCaption').textContent = message || (live ? 'Data diperbarui melalui server hosting.' : state.mode === 'demo' ? 'Nilai contoh diperbarui otomatis untuk pratinjau.' : 'Menunggu data dari ESP32.');
  setControlAvailability(state.status?.auto ?? true, connected);
  if (!connected && wasConnected && state.mode === 'cloud') recordActivity('Koneksi ESP32 terputus', 'Server belum menerima data baru.', true);
}

function normalizeStatus(input) {
  if (!input || typeof input !== 'object') throw new Error('Status perangkat tidak valid.');
  const sensors = input.sensors;
  const devices = input.devices;
  const mode = input.mode;
  const thresholds = input.thresholds;
  if (!sensors || !devices || !mode || !thresholds) throw new Error('Format status API tidak lengkap.');

  return {
    temperature: Number(sensors.temperature),
    humidity: Number(sensors.humidity),
    lightCurrent: Number(sensors.light_current_a),
    fanCurrent: Number(sensors.fan_current_a),
    lightCount: Math.max(0, Math.min(2, Number(sensors.light_count))),
    lightRelay: Boolean(devices.light_relay),
    fanRelay: Boolean(devices.fan_relay),
    auto: Boolean(mode.auto),
    fanOnTemp: Number(thresholds.fan_on_c),
    fanOffTemp: Number(thresholds.fan_off_c),
  };
}

function applyStatus(raw, updatedAt = null) {
  const data = normalizeStatus(raw);
  const previous = state.status;
  state.status = data;
  state.auto = data.auto;
  state.lights = data.lightRelay;
  state.fan = data.fanRelay;
  $('temperature').textContent = Number.isFinite(data.temperature) ? data.temperature.toFixed(1) : '--.-';
  $('humidity').textContent = Number.isFinite(data.humidity) ? Math.round(data.humidity) : '--';
  $('lightCurrent').textContent = Number.isFinite(data.lightCurrent) ? data.lightCurrent.toFixed(3) : '0.000';
  $('fanCurrent').textContent = Number.isFinite(data.fanCurrent) ? data.fanCurrent.toFixed(3) : '0.000';
  $('temperatureStatus').textContent = !Number.isFinite(data.temperature) ? 'Data tidak tersedia' : data.temperature >= data.fanOnTemp ? 'Di atas batas kipas' : 'Dalam batas';
  $('temperatureStatus').classList.toggle('warning-text', Number.isFinite(data.temperature) && data.temperature >= data.fanOnTemp);
  $('temperatureRange').style.width = `${Math.max(0, Math.min(100, (data.temperature || 0) * 2.5))}%`;
  $('humidityRange').style.width = `${Math.max(0, Math.min(100, data.humidity || 0))}%`;
  $('fanRange').style.width = `${Math.max(0, Math.min(100, (data.fanCurrent || 0) * 150))}%`;
  $('legendTemp').textContent = `${Number.isFinite(data.temperature) ? data.temperature.toFixed(1) : '--.-'}°`;
  $('legendHum').textContent = `${Number.isFinite(data.humidity) ? Math.round(data.humidity) : '--'}%`;
  $('lightLoad').textContent = data.lightCount === 0 ? 'Tidak ada arus terdeteksi' : `Arus ${data.lightCount} lampu terdeteksi`;
  $('fanLoad').textContent = !data.fanRelay ? 'Relay kipas mati' : data.fanCurrent < 0.06 ? 'Tidak ada arus' : data.fanCurrent > .15 ? 'Overcurrent' : 'Arus normal';
  $('lampCount').setAttribute('aria-label', `${data.lightCount} dari 2 lampu terdeteksi`);
  [...$('lampCount').querySelectorAll('i')].forEach((lamp, index) => lamp.classList.toggle('on', index < data.lightCount));
  $('lampRelayState').textContent = `Relay ${data.lightRelay ? 'menyala' : 'mati'} · ${data.lightCount} dari 2 lampu`;
  $('fanRelayState').textContent = `Relay ${data.fanRelay ? 'menyala' : 'mati'}${data.fanRelay && Number.isFinite(data.fanCurrent) ? ` · ${data.fanCurrent.toFixed(3)} A` : ''}`;
  $('onThreshold').textContent = `${data.fanOnTemp}°C`;
  $('offThreshold').textContent = `${data.fanOffTemp}°C`;
  setButtonState('autoButton', data.auto);
  setButtonState('manualButton', !data.auto);
  setIndicator('modeIndicator', data.auto, data.auto ? 'AUTO' : 'MANUAL');
  setButtonState('lampOnButton', data.lightRelay);
  setButtonState('lampOffButton', !data.lightRelay);
  setIndicator('lampIndicator', data.lightRelay, data.lightRelay ? 'ON' : 'OFF');
  setButtonState('fanOnButton', data.fanRelay);
  setButtonState('fanOffButton', !data.fanRelay);
  setIndicator('fanIndicator', data.fanRelay, data.fanRelay ? 'ON' : 'OFF');
  setControlAvailability(data.auto, state.connected);
  $('controlLock').textContent = data.auto ? 'OTOMATIS' : 'MANUAL';
  $('controlHint').textContent = data.auto ? 'Kontrol manual tersedia saat mode otomatis dimatikan.' : 'Mode manual aktif. Gunakan sakelar untuk mengatur relay.';
  const updateTime = updatedAt ? new Date(updatedAt * 1000) : new Date();
  $('lastUpdated').textContent = `Diperbarui ${updateTime.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
  state.history.push({ temperature: data.temperature, humidity: data.humidity });
  if (state.history.length > HISTORY_LIMIT) state.history.shift();
  $('chartEmpty').hidden = state.history.length > 1;
  drawChart();

  if (previous) {
    if (previous.auto !== data.auto) recordActivity(`Mode ${data.auto ? 'otomatis' : 'manual'}`, 'Mode kendali berubah dari perangkat.');
    if (previous.lightRelay !== data.lightRelay) recordActivity(data.lightRelay ? 'Relay lampu menyala' : 'Lampu mati', data.lightRelay ? 'Relay dua lampu aktif.' : 'Relay lampu tidak aktif.', !data.lightRelay);
    if (previous.fanRelay !== data.fanRelay) recordActivity(`Kipas ${data.fanRelay ? 'menyala' : 'mati'}`, 'Status relay berubah dari perangkat.');
  }
  const currentLightFault = data.lightRelay && data.lightCount < 2 ? (data.lightCount === 0 ? 'none' : 'one') : null;
  if (currentLightFault && currentLightFault !== state.lightFault) {
    recordActivity(currentLightFault === 'none' ? 'Peringatan: lampu mati' : 'Peringatan: satu lampu mati', currentLightFault === 'none' ? 'Relay aktif, tetapi ACS712 tidak mendeteksi arus lampu.' : 'Relay aktif, tetapi arus hanya menunjukkan satu lampu menyala.', true);
  }
  state.lightFault = currentLightFault;
  if (data.fanRelay && data.fanCurrent > .15 && previous?.fanCurrent <= .15) recordActivity('Peringatan: arus kipas tinggi', `Terukur ${data.fanCurrent.toFixed(3)} A.`, true);
}

function drawChart() {
  const canvas = $('historyChart');
  const rect = canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  if (!rect.width || !rect.height) return;
  canvas.width = rect.width * scale;
  canvas.height = rect.height * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const w = rect.width, h = rect.height, pad = { l: 8, r: 8, t: 12, b: 12 };
  ctx.strokeStyle = '#f0f1ed'; ctx.lineWidth = 1;
  for (let i = 0; i < 4; i++) { const y = pad.t + (h - pad.t - pad.b) * i / 3; ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke(); }
  if (state.history.length < 2) return;
  const drawLine = (key, color, min, max) => {
    const values = state.history.map((p) => p[key]);
    ctx.beginPath(); ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    values.forEach((value, i) => { const x = pad.l + i * (w - pad.l - pad.r) / (values.length - 1); const y = h - pad.b - (Math.max(min, Math.min(max, value)) - min) / (max - min) * (h - pad.t - pad.b); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.stroke();
  };
  drawLine('temperature', '#c48d48', 20, 40);
  drawLine('humidity', '#7198a9', 30, 100);
}

async function apiRequest(action, options = {}) {
  const response = await fetch(`${API_ENDPOINT}/${encodeURIComponent(action)}`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(5000),
    ...options,
  });
  let result = {};
  try {
    result = await response.json();
  } catch {
    throw new Error(`Server mengembalikan respons tidak valid (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    const message = result.error === 'command_queue_full'
      ? 'Antrean perintah penuh. Tunggu hingga perangkat memproses perintah.'
      : result.error || `Permintaan API gagal (HTTP ${response.status}).`;
    throw new Error(message);
  }
  return result;
}

async function fetchStatus() {
  if (state.mode === 'demo') return updateDemo();
  if (state.mode !== 'cloud') return;
  try {
    const result = await apiRequest('status');
    if (result.status) applyStatus(result.status, result.updated_at);
    setConnection(Boolean(result.online), result.online ? undefined : 'Belum ada laporan terbaru dari ESP32.');
  } catch (error) {
    setConnection(false, `Gagal membaca server API: ${error.message}`);
  }
}

function updateDemo() {
  state.demoTick += 1;
  const wave = Math.sin(state.demoTick / 7);
  const temperature = 29.2 + wave * 1.7;
  const fan = state.auto
    ? temperature >= 28 ? true : temperature <= 24 ? false : state.fan
    : state.fan;
  applyStatus({ sensors: { temperature, humidity: 68 + Math.cos(state.demoTick / 8) * 5, light_current_a: state.lights ? .045 : 0, fan_current_a: fan ? .075 : 0, light_count: state.lights ? 2 : 0 }, devices: { light_relay: state.lights, fan_relay: fan }, mode: { auto: state.auto }, thresholds: { fan_on_c: 28, fan_off_c: 24 } });
  setConnection(true, 'Nilai contoh diperbarui otomatis untuk pratinjau.');
}

function schedulePolling() {
  clearInterval(state.timer);
  fetchStatus();
  state.timer = setInterval(fetchStatus, state.mode === 'demo' ? 2200 : 3000);
}

async function sendControl(payload) {
  if (state.mode === 'demo') {
    if ('auto' in payload) state.auto = payload.auto;
    if ('lights' in payload) state.lights = payload.lights;
    if ('fan' in payload) state.fan = payload.fan;
    recordActivity(payload.auto !== undefined ? `Mode ${payload.auto ? 'otomatis' : 'manual'}` : `${payload.lights !== undefined ? 'Lampu' : 'Kipas'} ${Object.values(payload)[0] ? 'dinyalakan' : 'dimatikan'}`, 'Perubahan pada simulasi.');
    updateDemo();
    return;
  }
  if (!state.connected) {
    recordActivity('Perintah belum dikirim', 'ESP32 sedang offline.', true);
    return;
  }
  try {
    const result = await apiRequest('control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!result.queued || !Number.isInteger(result.id)) throw new Error('Server tidak mengonfirmasi antrean perintah.');
    recordActivity('Perintah masuk antrean', `Perintah #${result.id} menunggu ESP32.`);
    setTimeout(fetchStatus, 800);
  } catch (error) { recordActivity('Perintah gagal', error.message, true); }
}

$('autoButton').addEventListener('click', () => sendControl({ auto: true }));
$('manualButton').addEventListener('click', () => sendControl({ auto: false }));
$('lampOnButton').addEventListener('click', () => sendControl({ lights: true }));
$('lampOffButton').addEventListener('click', () => sendControl({ lights: false }));
$('fanOnButton').addEventListener('click', () => sendControl({ fan: true }));
$('fanOffButton').addEventListener('click', () => sendControl({ fan: false }));
$('clearActivity').addEventListener('click', () => { localStorage.removeItem(ACTIVITY_KEY); $('activityList').innerHTML = '<li data-empty><span class="activity-mark info">i</span><span><strong>Belum ada aktivitas</strong><small>Perubahan perangkat akan muncul di sini</small></span><time></time></li>'; });
$('notificationButton').addEventListener('click', async () => {
  if (!('Notification' in window)) return;
  try { await Notification.requestPermission(); } catch { /* Browser rejected the permission prompt. */ }
  refreshNotificationButton();
});
window.addEventListener('resize', drawChart);

function initialize() {
  refreshNotificationButton();
  restoreActivities();
  schedulePolling();
}
initialize();
