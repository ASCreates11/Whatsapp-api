# CareLine WhatsApp API

Lightweight Node.js WhatsApp Gateway built with Baileys & Express.

## Deploy on Render.com (Free Tier)

1. Push this `WHATSAPP API` folder to a GitHub repository.
2. Go to **render.com** → **New +** → **Web Service**.
3. Connect your GitHub repo and set:
   - **Root Directory**: `WHATSAPP API` (if in the same repo)
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Instance Type**: **Free** ($0/month)
4. After deploy, open your Render URL (`https://your-app.onrender.com/`) in a browser and **scan the QR code** with WhatsApp.
5. In CareLine **Settings & Profile**, set:
   - **How Messages Are Sent**: `Automatic WhatsApp / SMS API Webhook`
   - **Webhook URL**: `https://your-app.onrender.com/send`
