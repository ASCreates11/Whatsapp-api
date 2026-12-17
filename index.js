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
  if (isConnected) {
    return res.send('<h2>WhatsApp API is Connected &amp; Ready!</h2>');
  }
  if (latestQr) {
    return res.send(
      `<h2>Scan QR Code with WhatsApp</h2><img src="${latestQr}" style="width:280px;height:280px"/><p>Refresh after scanning.</p>`
    );
  }
  return res.send(
    `<meta http-equiv="refresh" content="4"><h2>Starting WhatsApp... Auto-refreshing in 4 seconds.</h2>${lastError ? `<p style="color:red">Status: ${lastError}</p>` : ''}`
  );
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
