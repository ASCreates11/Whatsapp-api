const express = require('express');
const pino = require('pino');
const QRCode = require('qrcode');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
} = require('@whiskeysockets/baileys');

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3001;
const API_KEY = process.env.API_KEY || '';

let sock = null;
let latestQr = null;
let isConnected = false;

async function startWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState('./auth_info');
  sock = makeWASocket({
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: true,
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) {
      latestQr = await QRCode.toDataURL(qr);
      isConnected = false;
    }
    if (connection === 'open') {
      isConnected = true;
      latestQr = null;
      console.log('WhatsApp connected!');
    }
    if (connection === 'close') {
      isConnected = false;
      const shouldReconnect =
        lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
      if (shouldReconnect) {
        setTimeout(startWhatsApp, 3000);
      }
    }
  });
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
  return res.send('<h2>Starting WhatsApp... Refresh in 5 seconds.</h2>');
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
  const jid = `${rawPhone}@s.whatsapp.net`;
  try {
    await sock.sendMessage(jid, { text: message });
    res.json({ ok: true, to: rawPhone });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`WhatsApp API listening on port ${PORT}`);
  startWhatsApp();
});
