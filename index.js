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

let sock = null;
let latestQr = null;
let isConnected = false;
let lastError = null;

async function startWhatsApp() {
  try {
    const { state, saveCreds } = await useMultiFileAuthState('./auth_info');
    const { version } = await fetchLatestBaileysVersion();
    sock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: 'silent' }),
      printQRInTerminal: true,
      browser: ['Ubuntu', 'Chrome', '20.0.04'],
      syncFullHistory: false,
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        latestQr = await QRCode.toDataURL(qr);
        isConnected = false;
        lastError = null;
      }
      if (connection === 'open') {
        isConnected = true;
        latestQr = null;
        lastError = null;
        console.log('WhatsApp connected!');
      }
      if (connection === 'close') {
        isConnected = false;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        lastError = lastDisconnect?.error?.message || `Closed (${statusCode || 'unknown'})`;
        const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
        if (shouldReconnect) {
          setTimeout(startWhatsApp, 3000);
        }
      }
    });
  } catch (err) {
    lastError = err.message;
    setTimeout(startWhatsApp, 5000);
  }
}

app.get('/', (req, res) => {
  const userName = sock?.user?.name || 'WhatsApp Device';
  const userPhone = sock?.user?.id ? '+' + String(sock.user.id).split(':')[0].split('@')[0] : '';
  const wrap = (body, refresh = false) => `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${refresh ? '<meta http-equiv="refresh" content="4">' : ''}
<title>CareLine WhatsApp Gateway</title>
<style>
  *{box-sizing:border-box;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(circle at top,#eef2ff,#f8fafc 60%);color:#0f172a;padding:20px}
  .card{width:100%;max-width:440px;background:#fff;border:1px solid #e2e8f0;border-radius:22px;padding:28px;text-align:center;box-shadow:0 24px 60px rgba(15,23,42,.08)}
  .brand{display:inline-flex;align-items:center;gap:8px;font-weight:800;font-size:15px;color:#1e293b;margin-bottom:16px}
  .dot{width:10px;height:10px;border-radius:50%;display:inline-block}
  .badge{display:inline-flex;align-items:center;gap:6px;padding:6px 14px;border-radius:99px;font-size:12px;font-weight:700;margin-bottom:16px}
  .ok{background:#dcfce7;color:#15803d}.ok .dot{background:#16a34a}
  .wait{background:#fef3c7;color:#b45309}.wait .dot{background:#d97706}
  .err{background:#fee2e2;color:#dc2626;margin-top:8px}
  h2{margin:0 0 6px;font-size:21px;font-weight:800}.muted{color:#64748b;font-size:13.5px;margin:0 0 18px;line-height:1.5}
  .qr{padding:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:16px;display:inline-block;margin-bottom:14px}
  .qr img{display:block;width:230px;height:230px;border-radius:8px}
  .device-box{background:#f8fafc;border:1px solid #e2e8f0;border-radius:14px;padding:14px 16px;text-align:left;margin-bottom:16px}
  .device-row{display:flex;justify-content:space-between;align-items:center;font-size:13px;padding:4px 0}
  .device-row span{color:#64748b}.device-row strong{color:#0f172a}
  .btn-out{width:100%;padding:10px 14px;border-radius:10px;border:1px solid #fecdd3;background:#fff1f2;color:#be123c;font-size:13px;font-weight:700;cursor:pointer}
  .btn-out:hover{background:#ffe4e6}
</style></head><body><div class="card"><div class="brand">CareLine WhatsApp Gateway</div><br>${body}</div></body></html>`;

  if (isConnected) {
    return res.send(wrap(`
      <span class="badge ok"><span class="dot"></span>Connected &amp; Active</span>
      <h2>Gateway Ready</h2>
      <p class="muted">All clinic appointment confirmations are routing through this device.</p>
      <div class="device-box">
        <div class="device-row"><span>Device Name</span><strong>${userName}</strong></div>
        <div class="device-row"><span>WhatsApp Number</span><strong>${userPhone || 'Linked'}</strong></div>
        <div class="device-row"><span>Endpoint</span><strong>POST /send</strong></div>
      </div>
      <form method="post" action="/logout" onsubmit="return confirm('Disconnect this WhatsApp device?')">
        <button class="btn-out" type="submit">Disconnect / Switch Device</button>
      </form>
    `));
  }
  if (latestQr) {
    return res.send(wrap(`<span class="badge wait"><span class="dot"></span>Waiting for Scan</span><h2>Link WhatsApp Device</h2><p class="muted">Open WhatsApp → Linked Devices → Link a Device</p><div class="qr"><img src="${latestQr}" alt="WhatsApp QR"/></div><p class="muted" style="margin:0">Refresh after scanning.</p>`));
  }
  return res.send(wrap(`<span class="badge wait"><span class="dot"></span>Starting</span><h2>Starting WhatsApp...</h2><p class="muted">Auto-refreshing in 4 seconds.</p>${lastError ? `<span class="badge err">${lastError}</span>` : ''}`, true));
});

app.post('/logout', async (req, res) => {
  try {
    if (sock) await sock.logout();
  } catch (e) {}
  isConnected = false;
  latestQr = null;
  setTimeout(startWhatsApp, 1500);
  res.redirect('/');
});

app.get('/status', (req, res) => {
  res.json({ connected: isConnected });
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
