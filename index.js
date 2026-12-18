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
  const wrap = (body, refresh = false) => `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${refresh ? '<meta http-equiv="refresh" content="4">' : ''}
<title>CareLine WhatsApp Gateway</title>
<style>
  *{box-sizing:border-box;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:linear-gradient(135deg,#f8fafc,#eef2ff);color:#0f172a;padding:20px}
  .card{width:100%;max-width:420px;background:#fff;border:1px solid #e2e8f0;border-radius:20px;padding:28px;text-align:center;box-shadow:0 20px 50px rgba(15,23,42,.08)}
  .badge{display:inline-block;padding:5px 12px;border-radius:99px;font-size:12px;font-weight:700;margin-bottom:14px}
  .ok{background:#dcfce7;color:#15803d}.wait{background:#fef3c7;color:#b45309}.err{background:#fee2e2;color:#dc2626}
  h2{margin:0 0 8px;font-size:20px}.muted{color:#64748b;font-size:13.5px;margin:0 0 18px}
  .qr{padding:12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:16px;display:inline-block;margin-bottom:14px}
  .qr img{display:block;width:240px;height:240px;border-radius:8px}
</style></head><body><div class="card">${body}</div></body></html>`;

  if (isConnected) {
    return res.send(wrap('<span class="badge ok">● Connected</span><h2>WhatsApp Gateway Ready</h2><p class="muted">Your CareLine SaaS WhatsApp API is linked and actively sending messages.</p>'));
  }
  if (latestQr) {
    return res.send(wrap(`<span class="badge wait">● Waiting for Scan</span><h2>Link WhatsApp Device</h2><p class="muted">Open WhatsApp → Linked Devices → Link a Device</p><div class="qr"><img src="${latestQr}" alt="WhatsApp QR"/></div><p class="muted" style="margin:0">Refresh after scanning.</p>`));
  }
  return res.send(wrap(`<span class="badge wait">● Starting</span><h2>Starting WhatsApp...</h2><p class="muted">Auto-refreshing in 4 seconds.</p>${lastError ? `<span class="badge err">${lastError}</span>` : ''}`, true));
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
