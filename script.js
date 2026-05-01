// ============================================================
// STATE — single source of truth
// ============================================================
const STATE = {
  sidebarCollapsed: false,
  btDevice: null,
  btTx: null,
  btNotifyChar: null,
  btConnected: false,
  btReconnecting: false,
  btReconnectAttempts: 0,
  uartBuffer: '',
  alertCount: 0,
  alerts: [],
  eventHistory: [],
  gmailToken: null,
  gmailEmail: null,
  gmailKnownIds: new Set(),
  gmailBaselineDone: false,
  gmailMessages: [],
  currentAlertId: null,
  currentGmailId: null,
  pollingTimer: null,
  heartbeatTimer: null,
  reconnectTimer: null,
};

const NUS_SERVICE_UUID = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const NUS_RX_CHAR_UUID = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
const NUS_TX_CHAR_UUID = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
const HEARTBEAT_INTERVAL = 10000;   // 10s ping to detect silent drops
const MAX_RECONNECT_ATTEMPTS = 5;
const RECONNECT_BASE_DELAY = 2000;

const GOOGLE_CLIENT_ID = "768854227704-2mc6bip356pa56ejomb9lss8noc1b82c.apps.googleusercontent.com";
const SCOPES = "https://www.googleapis.com/auth/gmail.readonly";
let tokenClient;

const sourceConfig = {
  call:    { icon: '📞', title: 'Incoming Call',    urgency: 'h', cmd: 'CALL:HIGH' },
  message: { icon: '💬', title: 'New Message',       urgency: 'm', cmd: 'MSG:MED'  },
  email:   { icon: '✉️', title: 'Email Received',   urgency: 'l', cmd: 'EMAIL:LOW' },
  notif:   { icon: '🔔', title: 'Notification',      urgency: 'l', cmd: 'NOTIF:LOW' },
};

// ============================================================
// INIT
// ============================================================
STATE.alerts = [{
  id: 1,
  icon: '✅', lvl: 'info',
  title: 'App Ready',
  src: 'VigilBoard',
  time: '--:--',
  urgency: 'l', unread: false,
  body: 'Connect Bluetooth and choose sources to start sending alerts to your micro:bit.',
}];

// ============================================================
// UTILITIES
// ============================================================
function nowTime() {
  return new Date().toLocaleTimeString('en-SG', { hour12: false });
}

function escapeHtml(t = '') {
  return t.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

function toggleSidebar() {
  STATE.sidebarCollapsed = !STATE.sidebarCollapsed;
  document.getElementById('sidebar').classList.toggle('collapsed', STATE.sidebarCollapsed);
}

// ============================================================
// PAGE NAVIGATION
// ============================================================
const pageMeta = {
  dashboard: ['Dashboard', 'PHONE ALERTS → MICRO:BIT'],
  bluetooth: ['Bluetooth', 'DEVICE CONFIGURATION'],
  sources:   ['Sources',   'CONFIGURE INPUT SOURCES'],
  settings:  ['Settings',  'PREFERENCES & DEVICE'],
};

function switchPage(name, navEl) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (navEl) navEl.classList.add('active');
  else {
    const el = document.querySelector(`[data-page="${name}"]`);
    if (el) el.classList.add('active');
  }
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  const page = document.getElementById('page-' + name);
  if (page) page.classList.add('active');
  const [title, sub] = pageMeta[name] || [name, ''];
  document.getElementById('pageTitle').textContent = title;
  document.getElementById('pageSub').textContent = sub;
}

// ============================================================
// ALERTS
// ============================================================
function renderAlerts() {
  const el = document.getElementById('alertList');
  if (!el) return;
  if (!STATE.alerts.length) {
    el.innerHTML = '<div class="empty"><div class="ei">🔕</div><p>No alerts yet</p></div>';
    updateCounts(); return;
  }
  el.innerHTML = STATE.alerts.map(a => `
    <div class="alert-item ${a.unread ? 'unread' : ''}" onclick="modalOpen(${JSON.stringify(a.id)})">
      <div class="a-icon">${a.icon}</div>
      <div class="a-body">
        <div class="a-title">${escapeHtml(a.title)}</div>
        <div class="a-meta">${escapeHtml(a.src)} · ${a.time}</div>
      </div>
      <div class="a-badge ${a.urgency === 'h' ? 'badge-h' : a.urgency === 'm' ? 'badge-m' : 'badge-l'}">
        ${a.urgency === 'h' ? 'HIGH' : a.urgency === 'm' ? 'MED' : 'LOW'}
      </div>
      <button class="ack-btn" onclick="ackAlert(${JSON.stringify(a.id)}, event)">Ack</button>
    </div>
  `).join('');
  updateCounts();
}

function updateCounts() {
  const unreadCount = STATE.alerts.filter(a => a.unread).length;
  const el = {
    total:  document.getElementById('totalAlerts'),
    unread: document.getElementById('unreadAlerts'),
    crit:   document.getElementById('critAlerts'),
    badge:  document.getElementById('navBadge'),
  };
  if (el.total)  el.total.textContent  = STATE.alertCount;
  if (el.unread) el.unread.textContent = unreadCount;
  if (el.crit)   el.crit.textContent   = STATE.btConnected ? 1 : 0;
  if (el.badge)  el.badge.classList.toggle('visible', unreadCount > 0);
}

function addAlert(a) {
  STATE.alertCount++;
  STATE.alerts.unshift({ id: a.id || Date.now(), time: nowTime(), ...a });
  STATE.eventHistory.push(Date.now());
  renderAlerts();
  buildChart();
}

function clearAlerts() {
  STATE.alerts = [];
  STATE.alertCount = 0;
  STATE.eventHistory = [];
  renderAlerts();
  buildChart();
}

function ackAlert(id, event) {
  if (event) event.stopPropagation();
  STATE.alerts = STATE.alerts.map(a => a.id === id ? { ...a, unread: false } : a);
  renderAlerts();
}

// ============================================================
// MODAL
// ============================================================
function modalOpen(id) {
  const a = STATE.alerts.find(x => x.id === id);
  if (!a) return;
  STATE.currentAlertId = id;
  document.getElementById('mIcon').textContent  = a.icon;
  document.getElementById('mTitle').textContent = a.title;
  document.getElementById('mSub').textContent   = `${a.src} · Today at ${a.time}`;
  document.getElementById('mBody').textContent  = a.body;
  document.getElementById('alertModal').classList.add('open');
}

function modalClose(e) {
  if (!e || e.target.id === 'alertModal') {
    document.getElementById('alertModal').classList.remove('open');
  }
}

function modalAck() {
  const id = STATE.currentAlertId || STATE.currentGmailId;
  if (id) {
    STATE.alerts = STATE.alerts.map(a => a.id === id ? { ...a, unread: false } : a);
    renderAlerts();
  }
  STATE.currentAlertId = null;
  STATE.currentGmailId = null;
  document.getElementById('alertModal').classList.remove('open');
}

// ============================================================
// MICRO:BIT DISPLAY
// ============================================================
function buildMicroGrid() {
  const el = document.getElementById('ledMatrix');
  if (!el) return;
  el.innerHTML = ['BT', 'RX', 'TX', 'OK'].map(x => `<div class="led-cell">${x}</div>`).join('');
}

function setLedState(connected) {
  document.querySelectorAll('.led-cell').forEach((c, i) => {
    c.classList.toggle('lit', connected && i < (connected ? 4 : 0));
  });
}

function testFlash() {
  screenFlash('#8b5cf6');
  sendCmd('TEST:ALL');
}

function screenFlash(color = '#8b5cf6') {
  const f = document.getElementById('flashOverlay');
  if (!f) return;
  f.style.background = color;
  f.classList.remove('go');
  void f.offsetWidth;
  f.classList.add('go');
  setTimeout(() => f.classList.remove('go'), 650);
}

// ============================================================
// BLUETOOTH LOGGING
// ============================================================
function btLog(msg, cls = '') {
  const log = document.getElementById('btLog');
  if (!log) return;
  const line = document.createElement('div');
  line.className = 'log-line ' + cls;
  line.innerHTML = `<span class="log-time">${nowTime()}</span>${escapeHtml(msg)}`;
  log.appendChild(line);
  log.scrollTop = log.scrollHeight;
  // Cap log at 200 lines
  while (log.children.length > 200) log.removeChild(log.firstChild);
}

function clearLog() {
  const log = document.getElementById('btLog');
  if (!log) return;
  log.innerHTML = '';
  btLog('Log cleared.', 'info');
}

// ============================================================
// UART NOTIFICATION HANDLER
// ============================================================
function handleUartNotification(event) {
  const value = event.target.value;
  if (!value) return;
  STATE.uartBuffer += new TextDecoder().decode(value);
  let idx;
  while ((idx = STATE.uartBuffer.indexOf('\n')) !== -1) {
    const raw = STATE.uartBuffer.slice(0, idx).trim();
    STATE.uartBuffer = STATE.uartBuffer.slice(idx + 1);
    if (raw) btLog(`RX ← ${raw}`, 'info');
  }
}

// ============================================================
// BLUETOOTH — STABLE CONNECTION WITH AUTO-RECONNECT & HEARTBEAT
// ============================================================
async function btScan() {
  if (!navigator.bluetooth) {
    btLog('Web Bluetooth not supported in this browser.', 'err');
    setBtUI('error', 'Bluetooth Unavailable', 'Use Chrome or Edge on desktop');
    return;
  }
  setBtUI('scanning', 'Scanning…', 'Looking for nearby micro:bit devices');
  btLog('Scanning for Bluetooth devices…', 'info');

  try {
    const dev = await navigator.bluetooth.requestDevice({
      filters: [
        { namePrefix: 'BBC micro:bit' },
        { namePrefix: 'micro:bit' },
        { namePrefix: 'AlertBridge' },
      ],
      optionalServices: [NUS_SERVICE_UUID],
    }).catch(async e => {
      if (e.name === 'NotFoundError') {
        btLog('No filtered match — trying broad scan…', 'info');
        return await navigator.bluetooth.requestDevice({
          acceptAllDevices: true,
          optionalServices: [NUS_SERVICE_UUID],
        });
      }
      throw e;
    });

    window.__btLastDevice = dev;
    btLog(`Found: ${dev.name || 'Unknown'}`, 'ok');
    renderAvailableDevice(dev);
    await btConnectDevice(dev);
  } catch (e) {
    if (e.name === 'NotFoundError' || e.name === 'NotAllowedError') {
      btLog('Scan cancelled.', 'info');
    } else {
      btLog(`Scan failed: ${e.message}`, 'err');
    }
    setBtUI('disconnected', 'No Device Connected', 'Scan to find your micro:bit');
    renderDeviceEmptyState('Scan failed or cancelled');
  }
}

async function btConnectDevice(dev) {
  if (!dev) return;
  btLog(`Connecting to ${dev.name || 'device'}…`, 'info');
  setBtUI('scanning', 'Connecting…', dev.name || 'micro:bit');

  try {
    const server = await dev.gatt.connect();

    // Retry service discovery — GATT can take a moment after connect
    const service = await retryAsync(() => server.getPrimaryService(NUS_SERVICE_UUID), 8, 400);

    const tx = await service.getCharacteristic(NUS_RX_CHAR_UUID);
    const rx = await service.getCharacteristic(NUS_TX_CHAR_UUID);

    STATE.btTx = tx;
    STATE.btNotifyChar = rx;

    await STATE.btNotifyChar.startNotifications();
    STATE.btNotifyChar.addEventListener('characteristicvaluechanged', handleUartNotification);

    STATE.btDevice = dev;
    STATE.btConnected = true;
    STATE.btReconnectAttempts = 0;
    STATE.btReconnecting = false;

    syncBtUI(dev.name || 'micro:bit');
    btLog('Connected ✓', 'ok');
    setLedState(true);

    await sendCmd('PING');

    // Heartbeat: detect silent GATT drops
    startHeartbeat();

    // Reconnect on unexpected disconnect
    dev.addEventListener('gattserverdisconnected', onGattDisconnected);

  } catch (e) {
    btLog(`Connection failed: ${e.message}`, 'err');
    addAlert({ icon: '❌', lvl: 'crit', title: 'Bluetooth connection failed', src: 'Bluetooth', urgency: 'h', unread: false, body: e.message });
    setBtUI('disconnected', 'Connection Failed', 'Please try again');
  }
}

function onGattDisconnected() {
  clearHeartbeat();
  STATE.btConnected = false;

  if (STATE.btNotifyChar) {
    try { STATE.btNotifyChar.removeEventListener('characteristicvaluechanged', handleUartNotification); } catch (_) {}
    STATE.btNotifyChar = null;
  }
  STATE.btTx = null;
  STATE.uartBuffer = '';
  setLedState(false);

  const autoReconnect = document.getElementById('autoReconnectToggle')?.classList.contains('on');

  if (autoReconnect && STATE.btDevice && STATE.btReconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
    scheduleReconnect();
  } else {
    STATE.btDevice = null;
    syncBtUI(null);
    addAlert({ icon: '⚠️', lvl: 'warn', title: 'Bluetooth disconnected', src: 'Bluetooth', urgency: 'm', unread: false, body: 'The micro:bit was disconnected.' });
    btLog('Disconnected.', 'err');
  }
}

function scheduleReconnect() {
  STATE.btReconnecting = true;
  STATE.btReconnectAttempts++;
  const delay = RECONNECT_BASE_DELAY * Math.pow(1.8, STATE.btReconnectAttempts - 1);
  btLog(`Reconnecting in ${(delay / 1000).toFixed(1)}s… (attempt ${STATE.btReconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})`, 'warn');

  document.getElementById('btReconnectStatus').textContent = `Attempt ${STATE.btReconnectAttempts}/${MAX_RECONNECT_ATTEMPTS}…`;
  setBtUI('scanning', 'Reconnecting…', `Attempt ${STATE.btReconnectAttempts} of ${MAX_RECONNECT_ATTEMPTS}`);

  clearTimeout(STATE.reconnectTimer);
  STATE.reconnectTimer = setTimeout(async () => {
    if (!STATE.btDevice) { syncBtUI(null); return; }
    try {
      await btConnectDevice(STATE.btDevice);
    } catch (_) {
      if (STATE.btReconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
        scheduleReconnect();
      } else {
        STATE.btDevice = null;
        STATE.btReconnecting = false;
        syncBtUI(null);
        addAlert({ icon: '❌', lvl: 'crit', title: 'Reconnect failed', src: 'Bluetooth', urgency: 'h', unread: false, body: `Could not reconnect after ${MAX_RECONNECT_ATTEMPTS} attempts.` });
        btLog('Auto-reconnect exhausted. Please scan manually.', 'err');
        document.getElementById('btReconnectStatus').textContent = 'Failed — scan manually';
      }
    }
  }, delay);
}

function startHeartbeat() {
  clearHeartbeat();
  STATE.heartbeatTimer = setInterval(async () => {
    if (!STATE.btConnected || !STATE.btTx) return;
    try {
      // Confirm GATT is still alive
      if (!STATE.btDevice?.gatt?.connected) {
        btLog('Heartbeat: GATT disconnected silently.', 'warn');
        onGattDisconnected();
        return;
      }
      const encoded = new TextEncoder().encode('PING\n');
      await STATE.btTx.writeValue(encoded);
    } catch (e) {
      btLog(`Heartbeat failed: ${e.message}`, 'warn');
      onGattDisconnected();
    }
  }, HEARTBEAT_INTERVAL);
}

function clearHeartbeat() {
  clearInterval(STATE.heartbeatTimer);
  STATE.heartbeatTimer = null;
}

async function btDisconnect() {
  clearHeartbeat();
  clearTimeout(STATE.reconnectTimer);
  STATE.btReconnecting = false;
  STATE.btReconnectAttempts = 0;

  if (STATE.btDevice?.gatt?.connected) {
    try { STATE.btDevice.gatt.disconnect(); } catch (_) {}
  }
  if (STATE.btNotifyChar) {
    try { STATE.btNotifyChar.removeEventListener('characteristicvaluechanged', handleUartNotification); } catch (_) {}
    STATE.btNotifyChar = null;
  }
  STATE.btConnected = false;
  STATE.btDevice = null;
  STATE.btTx = null;
  STATE.uartBuffer = '';
  setLedState(false);
  syncBtUI(null);
  btLog('Disconnected.', 'info');
  renderDeviceEmptyState('Disconnected');
}

// Retry helper
async function retryAsync(fn, retries = 6, delay = 300) {
  for (let i = 0; i < retries; i++) {
    try { return await fn(); } catch (e) {
      if (i === retries - 1) throw e;
      await new Promise(r => setTimeout(r, delay));
    }
  }
}

// ============================================================
// UI SYNC — single function, always in sync
// ============================================================
function syncBtUI(deviceName) {
  const connected = !!deviceName;

  // Sidebar dot
  const sidebarDot = document.getElementById('sidebarBtDot');
  if (sidebarDot) sidebarDot.classList.toggle('connected', connected);

  // Sidebar bottom indicator
  const ind = document.getElementById('connIndicator');
  const lbl = document.getElementById('connLabel');
  const sub = document.getElementById('connSub');
  if (ind) ind.classList.toggle('disconnected', !connected);
  if (lbl) lbl.textContent = connected ? deviceName : 'No Device';
  if (sub) sub.textContent = connected ? 'Bluetooth active' : 'Bluetooth offline';

  // Topbar chip
  const chip = document.getElementById('btChip');
  const chipLbl = document.getElementById('btChipLabel');
  const chipDot = document.getElementById('btChipDot');
  if (chip) chip.classList.toggle('connected', connected);
  if (chipLbl) chipLbl.textContent = connected ? 'BT CONNECTED' : 'NO DEVICE';

  // BT page card
  setBtUI(connected ? 'connected' : 'disconnected',
    connected ? 'Connected' : 'No Device Connected',
    connected ? deviceName : 'Scan to find your micro:bit');

  // BT info table
  const info = document.getElementById('btInfoStatus');
  if (info) { info.textContent = connected ? 'Connected ✓' : 'Disconnected'; info.style.color = connected ? 'var(--green)' : 'var(--red)'; }

  const recon = document.getElementById('btReconnectStatus');
  if (recon && connected) { recon.textContent = 'Active'; recon.style.color = 'var(--green)'; }
  else if (recon && !STATE.btReconnecting) { recon.textContent = 'Idle'; recon.style.color = 'var(--muted)'; }

  // Settings page
  const settingsBt = document.getElementById('settingsBtStatus');
  if (settingsBt) settingsBt.textContent = connected ? deviceName : 'No device connected';

  // Command note
  const note = document.getElementById('btCmdNote');
  if (note) note.style.display = connected ? 'none' : '';

  // Scan / Disconnect buttons
  const scanBtn = document.getElementById('btScanBtn');
  const discBtn = document.getElementById('btDisconnectBtn');
  if (scanBtn) scanBtn.style.display = connected ? 'none' : '';
  if (discBtn) discBtn.style.display = connected ? '' : 'none';

  updateCounts();
}

function setBtUI(state, title, sub) {
  // state: 'connected' | 'disconnected' | 'scanning' | 'error'
  const titleEl = document.getElementById('btStateTitle');
  const subEl   = document.getElementById('btStateSub');
  const iconEl  = document.getElementById('btIconWrap');
  if (titleEl) titleEl.textContent = title;
  if (subEl)   subEl.textContent   = sub;
  if (iconEl) {
    iconEl.className = 'bt-icon-wrap';
    if (state === 'connected')    iconEl.classList.add('connected-icon');
    if (state === 'scanning')     iconEl.classList.add('scanning-icon');
  }
}

// ============================================================
// DEVICE LIST RENDERING
// ============================================================
function renderDeviceEmptyState(msg = 'No device found') {
  const list = document.getElementById('btDeviceList');
  if (!list) return;
  list.innerHTML = `<div class="empty"><div class="ei">📡</div><p>${msg}</p><span>Turn on Bluetooth and scan again.</span></div>`;
}

function renderAvailableDevice(dev) {
  const list = document.getElementById('btDeviceList');
  if (!list) return;
  list.innerHTML = `
    <div class="bt-device-item paired" onclick="btConnectDevice(window.__btLastDevice)">
      <div class="bt-dev-icon">📟</div>
      <div>
        <div class="bt-dev-name">${escapeHtml(dev.name || 'Unknown device')}</div>
        <div class="bt-dev-sub">Tap to connect</div>
      </div>
      <div class="bt-signal"><span></span><span></span><span></span></div>
    </div>
  `;
}

// ============================================================
// COMMAND SENDING
// ============================================================
async function sendCmd(cmd) {
  btLog(`TX → ${cmd}`, 'info');
  if (!STATE.btConnected || !STATE.btTx || !STATE.btDevice?.gatt?.connected) {
    if (cmd !== 'PING') btLog('Not connected — command skipped.', 'warn');
    return;
  }
  try {
    await STATE.btTx.writeValue(new TextEncoder().encode(cmd + '\n'));
    if (cmd !== 'PING') btLog(`Sent: ${cmd}`, 'ok');
  } catch (e) {
    btLog(`Send failed: ${e.message}`, 'err');
    // Detect silent disconnects via write failure
    if (e.name === 'NetworkError' || e.message.includes('disconnected')) {
      onGattDisconnected();
    }
    return;
  }
  const [type, urg, src] = cmd.split(':');
  if (type && type !== 'TEST' && type !== 'PING' && type !== 'FIND') {
    triggerAlert(type.toLowerCase(), urg || 'l', src || 'PHONE');
  }
  if (type === 'TEST') screenFlash('#8b5cf6');
}

function sendCustomCmd() {
  const v = document.getElementById('customCmd').value.trim();
  if (v) sendCmd(v);
}

// ============================================================
// ALERT TRIGGERING
// ============================================================
function triggerAlert(type, urgency = 'l', src = 'PHONE') {
  const cfg = sourceConfig[type.toLowerCase()] || { icon: '🔔', title: 'Alert', urgency: 'l' };
  addAlert({
    icon: cfg.icon,
    lvl: urgency === 'h' ? 'crit' : urgency === 'm' ? 'warn' : 'info',
    title: cfg.title,
    src, urgency, unread: true,
    body: `${cfg.title} from ${src}. Command: ${type.toUpperCase()}:${urgency.toUpperCase()}`,
  });
  screenFlash(urgency === 'h' ? '#f43f5e' : urgency === 'm' ? '#f59e0b' : '#6366f1');
}

// ============================================================
// CHART
// ============================================================
function buildChart() {
  const el = document.getElementById('miniChart');
  if (!el) return;
  const now = Date.now();
  const hourAgo = now - 3600000;
  const bucketSize = 3600000 / 8;
  const buckets = Array.from({ length: 8 }, () => 0);
  STATE.eventHistory = STATE.eventHistory.filter(ts => ts >= hourAgo);
  STATE.eventHistory.forEach(ts => {
    const i = Math.min(7, Math.max(0, Math.floor((ts - hourAgo) / bucketSize)));
    buckets[i]++;
  });
  const max = Math.max(...buckets, 1);
  el.innerHTML = buckets.map(c =>
    `<div class="bar ${c > 0 ? 'hi' : ''}" style="height:${Math.round(c / max * 100)}%"></div>`
  ).join('');
}

// ============================================================
// SETTINGS
// ============================================================
function resetSettings() {
  if (confirm('Reset all settings to defaults?')) location.reload();
}

// ============================================================
// GMAIL INTEGRATION
// ============================================================
document.getElementById('googleSignInBtn').onclick = () => {
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: GOOGLE_CLIENT_ID,
    scope: SCOPES,
    callback: async (resp) => {
      STATE.gmailToken = resp.access_token;
      const badge = document.getElementById('gmailStatusBadge');
      if (badge) { badge.textContent = 'Connected'; badge.classList.add('connected'); }
      await fetchGmailProfile();
      await fetchGmail();
      startGmailPolling();
    },
  });
  tokenClient.requestAccessToken();
};

document.getElementById('googleSignOutBtn').onclick = () => {
  clearInterval(STATE.pollingTimer);
  STATE.gmailToken = null;
  STATE.gmailEmail = null;
  STATE.gmailKnownIds.clear();
  STATE.gmailBaselineDone = false;
  STATE.gmailMessages = [];
  const badge = document.getElementById('gmailStatusBadge');
  if (badge) { badge.textContent = 'Not connected'; badge.classList.remove('connected'); }
  document.getElementById('connectedEmail').textContent = '—';
  document.getElementById('googleSignInBtn').style.display = '';
  document.getElementById('googleSignOutBtn').style.display = 'none';
  document.getElementById('gmailFeed').innerHTML = `<div class="empty"><div class="ei">📭</div><p>Disconnected</p></div>`;
  updateCounts();
};

async function fetchGmailProfile() {
  try {
    const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
      headers: { Authorization: `Bearer ${STATE.gmailToken}` },
    });
    const data = await res.json();
    STATE.gmailEmail = data.emailAddress;
    document.getElementById('connectedEmail').textContent = STATE.gmailEmail || '—';
    document.getElementById('googleSignInBtn').style.display = 'none';
    document.getElementById('googleSignOutBtn').style.display = '';
  } catch (e) {
    console.error('Gmail profile error:', e);
  }
}

function startGmailPolling() {
  clearInterval(STATE.pollingTimer);
  STATE.pollingTimer = setInterval(fetchGmail, 15000);
}

async function fetchGmail() {
  if (!STATE.gmailToken) return;
  try {
    const res = await fetch('https://www.googleapis.com/gmail/v1/users/me/messages?q=is:unread', {
      headers: { Authorization: `Bearer ${STATE.gmailToken}` },
    });
    const data = await res.json();

    if (data.error) {
      btLog(`Gmail error: ${data.error.message}`, 'err');
      return;
    }

    const messages = data.messages || [];
    const newIds = new Set();

    if (!STATE.gmailBaselineDone) {
      messages.forEach(m => STATE.gmailKnownIds.add(m.id));
      STATE.gmailBaselineDone = true;
    } else {
      messages.forEach(m => {
        if (!STATE.gmailKnownIds.has(m.id)) {
          STATE.gmailKnownIds.add(m.id);
          newIds.add(m.id);
        }
      });
    }

    if (!messages.length) {
      document.getElementById('gmailFeed').innerHTML = `<div class="empty"><div class="ei">📭</div><p>No unread emails</p></div>`;
      return;
    }

    const details = await Promise.all(
      messages.slice(0, 10).map(m =>
        fetch(`https://www.googleapis.com/gmail/v1/users/me/messages/${m.id}`, {
          headers: { Authorization: `Bearer ${STATE.gmailToken}` },
        }).then(r => r.json())
      )
    );

    STATE.gmailMessages = details.map(msg => {
      const h = msg.payload?.headers || [];
      const subject  = h.find(x => x.name === 'Subject')?.value || '(No subject)';
      const from     = h.find(x => x.name === 'From')?.value || 'Unknown';
      const intDate  = msg.internalDate ? parseInt(msg.internalDate, 10) : null;
      const sentAt   = intDate ? new Date(intDate).toLocaleString('en-SG', { hour12: false }) : '';
      const content  = getMessageBody(msg.payload) || msg.snippet || '';
      const isNew    = newIds.has(msg.id);

      if (isNew) {
        if (STATE.btConnected) sendCmd('EMAIL:LOW');
        else addAlert({ id: msg.id, icon: '✉️', lvl: 'warn', title: 'Email received', src: 'Gmail', urgency: 'l', unread: true, body: `New email from ${from}.` });
      }
      return { id: msg.id, subject, from, sentAt, content, isNew };
    });

    document.getElementById('gmailFeed').innerHTML = STATE.gmailMessages.map(m => `
      <div class="gmail-item" onclick="openGmailMessage('${escapeHtml(m.id)}')">
        <div class="gmail-subject">${escapeHtml(m.subject)}</div>
        <div class="gmail-meta">From: ${escapeHtml(m.from)}</div>
        <div class="gmail-snippet">${escapeHtml(m.sentAt)}</div>
      </div>
    `).join('');

  } catch (e) {
    console.error('Gmail fetch error:', e);
  }
}

function clearGmailFeed() {
  STATE.gmailMessages = [];
  document.getElementById('gmailFeed').innerHTML = `<div class="empty"><div class="ei">📭</div><p>Gmail feed cleared</p></div>`;
}

function openGmailMessage(id) {
  const m = STATE.gmailMessages.find(x => x.id === id);
  if (!m) return;
  STATE.currentGmailId = id;
  STATE.currentAlertId = null;
  document.getElementById('mIcon').textContent  = '✉️';
  document.getElementById('mTitle').textContent = m.subject;
  document.getElementById('mSub').textContent   = `${m.from} · ${m.sentAt}`;
  document.getElementById('mBody').innerHTML = `
    <div style="display:flex;flex-direction:column;gap:10px;font-family:var(--mono);font-size:12px;color:var(--text);line-height:1.7">
      <div><strong>From:</strong> ${escapeHtml(m.from)}</div>
      <div><strong>Sent:</strong> ${escapeHtml(m.sentAt)}</div>
      <div style="padding-top:8px;border-top:1px solid rgba(255,255,255,0.07);white-space:pre-wrap;word-break:break-word;">${escapeHtml(m.content.slice(0, 800))}${m.content.length > 800 ? '…' : ''}</div>
    </div>`;
  document.getElementById('alertModal').classList.add('open');
}

function getMessageBody(payload) {
  if (!payload) return '';
  if (payload.parts) {
    for (const p of payload.parts) { const t = getMessageBody(p); if (t) return t; }
  }
  if ((payload.mimeType === 'text/plain' || payload.mimeType === 'text/html') && payload.body?.data) {
    const raw = decodeGmailBase64(payload.body.data);
    return payload.mimeType === 'text/html' ? raw.replace(/<[^>]+>/g, '') : raw;
  }
  if (payload.body?.data) return decodeGmailBase64(payload.body.data);
  return '';
}

function decodeGmailBase64(data) {
  try {
    const b = atob(data.replace(/-/g, '+').replace(/_/g, '/'));
    return decodeURIComponent(b.split('').map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join(''));
  } catch (_) {
    try { return atob(data.replace(/-/g, '+').replace(/_/g, '/')); } catch (_2) { return ''; }
  }
}

// ============================================================
// CLOCK
// ============================================================
function tickClock() {
  const el = document.getElementById('clock');
  if (el) el.textContent = nowTime();
}
tickClock();
setInterval(tickClock, 1000);

// ============================================================
// INIT
// ============================================================
buildMicroGrid();
buildChart();
renderAlerts();
syncBtUI(null);
renderDeviceEmptyState('No device found. Click Scan.');
setInterval(buildChart, 60000);
switchPage('dashboard', document.querySelector('[data-page="dashboard"]'));
