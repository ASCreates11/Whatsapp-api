const fs = require('fs');
const path = require('path');
const express = require('express');
const pino = require('pino');
const QRCode = require('qrcode');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} = require('@whiskeysockets/baileys');

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3001;
const API_KEY = process.env.API_KEY || '';
const AUTH_DIR = path.join(__dirname, 'auth_info');

let sock = null;
let latestQr = null;
let isConnected = false;
let isStarting = false;
let lastError = null;
let reconnectTimer = null;
let conflictCount = 0;

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect(delayMs = 3000) {
  clearReconnectTimer();
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startWhatsApp();
  }, delayMs);
}

function destroySocket() {
  if (!sock) return;
  try {
    sock.ev.removeAllListeners();
  } catch (e) {}
  try {
    sock.end(new Error('Restarting WhatsApp socket'));
  } catch (e) {}
  sock = null;
}

function clearAuthFolder() {
  try {
    if (fs.existsSync(AUTH_DIR)) {
      fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    }
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    console.log('Cleared stale auth_info folder.');
  } catch (err) {
    console.error('Failed to clear auth_info:', err.message);
  }
}

async function restartWhatsApp({ wipeAuth = false } = {}) {
  clearReconnectTimer();
  isConnected = false;
  latestQr = null;
  conflictCount = 0;
  lastError = null;
  if (wipeAuth) {
    try {
      if (sock) await sock.logout().catch(() => {});
    } catch (e) {}
    destroySocket();
    clearAuthFolder();
  } else {
    destroySocket();
  }
  isStarting = false;
  scheduleReconnect(800);
}

async function startWhatsApp() {
  if (isStarting) return;
  isStarting = true;
  clearReconnectTimer();
  destroySocket();

  try {
    if (!fs.existsSync(AUTH_DIR)) {
      fs.mkdirSync(AUTH_DIR, { recursive: true });
    }
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const { version } = await fetchLatestBaileysVersion();
    const currentSock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: 'silent' }),
      printQRInTerminal: true,
      browser: ['AS DocSlot', 'Chrome', '120.0.0'],
      syncFullHistory: false,
      markOnlineOnConnect: false,
    });
    sock = currentSock;

    currentSock.ev.on('creds.update', saveCreds);

    currentSock.ev.on('connection.update', async (update) => {
      // Ignore events from superseded sockets
      if (sock !== currentSock) return;

      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        latestQr = await QRCode.toDataURL(qr);
        isConnected = false;
        isStarting = false;
        lastError = null;
        conflictCount = 0;
      }
      if (connection === 'open') {
        isConnected = true;
        isStarting = false;
        latestQr = null;
        lastError = null;
        conflictCount = 0;
        console.log('WhatsApp connected!');
      }
      if (connection === 'close') {
        isConnected = false;
        isStarting = false;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const errMsg = lastDisconnect?.error?.message || `Closed (${statusCode || 'unknown'})`;
        lastError = errMsg;
        console.log('WhatsApp connection closed:', statusCode, errMsg);

        const isLoggedOut = statusCode === DisconnectReason.loggedOut || statusCode === 401;
        const isConflict = statusCode === 440 || /conflict|replaced/i.test(errMsg);

        if (isLoggedOut) {
          console.log('Session logged out — clearing auth_info and generating fresh QR...');
          clearAuthFolder();
          latestQr = null;
          lastError = null;
          conflictCount = 0;
          scheduleReconnect(1500);
          return;
        }

        if (isConflict) {
          conflictCount += 1;
          // If conflict repeats 2+ times, wipe stale auth so a clean QR can be scanned
          if (conflictCount >= 2) {
            console.log('Repeated conflict detected — clearing stale session for fresh QR.');
            clearAuthFolder();
            latestQr = null;
            conflictCount = 0;
            lastError = 'Previous session conflicted and was cleared. Generating a fresh QR...';
            scheduleReconnect(2000);
            return;
          }
          scheduleReconnect(5000);
          return;
        }

        scheduleReconnect(3000);
      }
    });
  } catch (err) {
    isStarting = false;
    lastError = err.message;
    console.error('startWhatsApp error:', err.message);
    scheduleReconnect(5000);
  }
}

app.get('/', (req, res) => {
  const userName = sock?.user?.name || 'WhatsApp Device';
  const userPhone = sock?.user?.id ? '+' + String(sock.user.id).split(':')[0].split('@')[0] : '';
  const wrap = (body, refresh = false) => `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${refresh ? '<meta http-equiv="refresh" content="4">' : ''}
<title>AS DocSlot WhatsApp Gateway</title>
<style>
  *{box-sizing:border-box;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(circle at top,#eef2ff,#f8fafc 60%);color:#0f172a;padding:20px}
  .card{width:100%;max-width:440px;background:#fff;border:1px solid #e2e8f0;border-radius:22px;padding:28px;text-align:center;box-shadow:0 24px 60px rgba(15,23,42,.08)}
  .brand{display:inline-flex;align-items:center;gap:8px;font-weight:800;font-size:15px;color:#1e293b;margin-bottom:16px}
  .dot{width:10px;height:10px;border-radius:50%;display:inline-block}
  .badge{display:inline-flex;align-items:center;gap:6px;padding:6px 14px;border-radius:99px;font-size:12px;font-weight:700;margin-bottom:14px}
  .ok{background:#dcfce7;color:#15803d}.ok .dot{background:#16a34a}
  .wait{background:#fef3c7;color:#b45309}.wait .dot{background:#d97706}
  .err{background:#fee2e2;color:#dc2626;margin:10px 0 14px;font-size:12px;border-radius:10px;padding:8px 12px;display:block}
  h2{margin:0 0 6px;font-size:21px;font-weight:800}.muted{color:#64748b;font-size:13.5px;margin:0 0 16px;line-height:1.5}
  .qr{padding:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:16px;display:inline-block;margin-bottom:14px}
  .qr img{display:block;width:230px;height:230px;border-radius:8px}
  .device-box{background:#f8fafc;border:1px solid #e2e8f0;border-radius:14px;padding:14px 16px;text-align:left;margin-bottom:16px}
  .device-row{display:flex;justify-content:space-between;align-items:center;font-size:13px;padding:4px 0}
  .device-row span{color:#64748b}.device-row strong{color:#0f172a}
  .btns{display:grid;gap:8px;margin-top:10px}
  .btn-primary{width:100%;padding:11px 14px;border-radius:10px;border:0;background:linear-gradient(135deg,#4338ca,#4f46e5);color:#fff;font-size:13px;font-weight:700;cursor:pointer}
  .btn-primary:hover{filter:brightness(1.06)}
  .btn-out{width:100%;padding:10px 14px;border-radius:10px;border:1px solid #fecdd3;background:#fff1f2;color:#be123c;font-size:13px;font-weight:700;cursor:pointer}
  .btn-out:hover{background:#ffe4e6}
  .modal-bg{display:none;position:fixed;inset:0;background:rgba(15,23,42,.5);backdrop-filter:blur(5px);align-items:center;justify-content:center;padding:20px;z-index:50}
  .modal-card{width:100%;max-width:360px;background:#fff;border-radius:18px;padding:22px;text-align:left;box-shadow:0 24px 60px rgba(15,23,42,.25)}
  .modal-card h3{margin:0 0 6px;font-size:17px}.modal-card p{margin:0 0 16px;font-size:13px;color:#475569;line-height:1.5}
  .modal-actions{display:flex;justify-content:flex-end;gap:8px}
  .m-btn{padding:8px 14px;border-radius:9px;border:0;font-size:13px;font-weight:700;cursor:pointer}
  .m-cancel{background:#f1f5f9;color:#0f172a}.m-ok{background:#be123c;color:#fff}
</style></head><body><div class="card"><div class="brand">AS DocSlot WhatsApp Gateway</div><br>${body}</div>
<div class="modal-bg" id="cfModal" onclick="if(event.target===this)this.style.display='none'">
  <div class="modal-card">
    <h3 id="cfTitle">Confirm Action</h3>
    <p id="cfMsg">Are you sure?</p>
    <div class="modal-actions">
      <button type="button" class="m-btn m-cancel" onclick="document.getElementById('cfModal').style.display='none'">Cancel</button>
      <button type="button" class="m-btn m-ok" id="cfOk">Confirm</button>
    </div>
  </div>
</div>
<script>
let _cfForm = null;
function askConfirm(form, title, msg, okText) {
  _cfForm = form;
  document.getElementById('cfTitle').textContent = title;
  document.getElementById('cfMsg').textContent = msg;
  document.getElementById('cfOk').textContent = okText || 'Confirm';
  document.getElementById('cfModal').style.display = 'flex';
  return false;
}
document.getElementById('cfOk').onclick = function() {
  document.getElementById('cfModal').style.display = 'none';
  if (_cfForm) _cfForm.submit();
};
</script>
</body></html>`;

  if (isConnected) {
    return res.send(wrap(`
      <span class="badge ok"><span class="dot"></span>Connected &amp; Active</span>
      <h2>Gateway Ready</h2>
      <p class="muted">All clinic appointment confirmations, IPD admissions &amp; discharge bills are routing through this device.</p>
      <div class="device-box">
        <div class="device-row"><span>Device Name</span><strong>${userName}</strong></div>
        <div class="device-row"><span>WhatsApp Number</span><strong>${userPhone || 'Linked'}</strong></div>
        <div class="device-row"><span>Endpoint</span><strong>POST /send</strong></div>
      </div>
      <div class="btns">
        <form method="post" action="/restart" onsubmit="return askConfirm(this, 'Restart Gateway & New QR', 'Clear the current session and generate a fresh QR code?', 'Restart & New QR')">
          <button class="btn-primary" type="submit">Restart &amp; Generate New QR</button>
        </form>
        <form method="post" action="/logout" onsubmit="return askConfirm(this, 'Disconnect Device', 'Disconnect this WhatsApp device and clear saved session?', 'Disconnect')">
          <button class="btn-out" type="submit">Disconnect / Switch Device</button>
        </form>
      </div>
    `));
  }
  if (latestQr) {
    return res.send(wrap(`
      <span class="badge wait"><span class="dot"></span>Waiting for Scan</span>
      <h2>Link WhatsApp Device</h2>
      <p class="muted">Open WhatsApp → Linked Devices → Link a Device</p>
      <div class="qr"><img src="${latestQr}" alt="WhatsApp QR"/></div>
      <p class="muted" style="margin:0 0 12px">Auto-refreshing after you scan...</p>
      <div class="btns">
        <form method="post" action="/restart">
          <button class="btn-primary" type="submit">Refresh / Generate New QR</button>
        </form>
      </div>
    `, true));
  }
  return res.send(wrap(`
    <span class="badge wait"><span class="dot"></span>Starting</span>
    <h2>Starting WhatsApp...</h2>
    <p class="muted">Auto-refreshing in 4 seconds.</p>
    ${lastError ? `<div class="err">${lastError}</div>` : ''}
    <div class="btns">
      <form method="post" action="/restart">
        <button class="btn-primary" type="submit">Restart Server &amp; Generate New QR</button>
      </form>
    </div>
  `, true));
});

app.post('/restart', async (req, res) => {
  console.log('Manual restart requested — wiping stale session & generating new QR.');
  await restartWhatsApp({ wipeAuth: true });
  res.redirect('/');
});

app.post('/logout', async (req, res) => {
  console.log('Manual logout requested — disconnecting and clearing auth_info.');
  await restartWhatsApp({ wipeAuth: true });
  res.redirect('/');
});

app.get('/status', (req, res) => {
  res.json({
    connected: isConnected,
    hasQr: Boolean(latestQr),
    lastError,
    conflictCount,
  });
});

app.post('/send', async (req, res) => {
  if (API_KEY && req.headers.authorization !== `Bearer ${API_KEY}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  if (!isConnected || !sock) {
    return res.status(503).json({ error: 'WhatsApp not connected. Scan QR at / first.' });
  }
  const rawPhone = String(req.body.phone || '').replace(/\D+/g, '');
  const message = String(req.body.message || '').trim();
  if (!rawPhone || !message) {
    return res.status(400).json({ error: 'phone and message are required' });
  }
  try {
    const [check] = await sock.onWhatsApp(rawPhone);
    const jid = check?.jid || `${rawPhone}@s.whatsapp.net`;
    await sock.sendMessage(jid, { text: message });
    res.json({ ok: true, to: rawPhone });
  } catch (err) {
    console.error('Send error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`WhatsApp API listening on port ${PORT}`);
  startWhatsApp();
});
