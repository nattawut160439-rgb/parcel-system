const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

console.log("ENV CHECK");
console.log("BOT:", process.env.BOT_TOKEN);
console.log("STRIPE:", process.env.STRIPE_SECRET);

const express = require("express");
const sharp = require("sharp");
const jsQR = require("jsqr");
const cors = require("cors");
const axios = require("axios");
const stripe = require("stripe")(process.env.STRIPE_SECRET);

const app = express();

app.use(cors());
app.use(express.json());

// ================= STATE =================
let paymentStatus = {}; // { order_id: true }
const processed = new Map();

// กัน QR ซ้ำ (10 วินาที)
function isDuplicate(qr) {
  if (processed.has(qr)) return true;

  processed.set(qr, Date.now());

  setTimeout(() => {
    processed.delete(qr);
  }, 10000);

  return false;
}

// ================= TELEGRAM =================
const BOT_TOKEN = process.env.BOT_TOKEN;
const CHAT_ID = process.env.CHAT_ID;
const FormData = require("form-data");

async function sendTelegramImage(imageBuffer, caption) {
  try {
    const form = new FormData();
    form.append("chat_id", CHAT_ID);
    form.append("photo", imageBuffer, {
      filename: "scan.jpg",
      contentType: "image/jpeg",
    });
    form.append("caption", caption);

    await axios.post(
      `https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`,
      form,
      { headers: form.getHeaders() }
    );
  } catch (err) {
    console.log("Telegram image error:", err.message);
  }
}

// ================= LOCKER =================
function openDoor() {
  console.log("🔓 OPEN LOCKER");
  setTimeout(() => console.log("🔒 CLOSE LOCKER"), 3000);
}

// ================= CREATE PAYMENT =================
app.post("/create-payment", async (req, res) => {
  const { order_id } = req.body;

  const session = await stripe.checkout.sessions.create({
    payment_method_types: ["card"],
    mode: "payment",
    line_items: [
      {
        price_data: {
          currency: "thb",
          product_data: {
            name: `Parcel ${order_id}`,
          },
          unit_amount: 5000,
        },
        quantity: 1,
      },
    ],
    metadata: { order_id },
    success_url: "http://localhost:3000/success",
    cancel_url: "http://localhost:3000/cancel",
  });

  res.json({ url: session.url });
});

// ================= STRIPE WEBHOOK =================
app.post("/webhook", express.raw({ type: "application/json" }), (req, res) => {
  let event;

  try {
    event = JSON.parse(req.body.toString());
  } catch (err) {
    return res.sendStatus(400);
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    const order_id = session.metadata?.order_id;

    if (!order_id) return res.sendStatus(200);

    paymentStatus[order_id] = true;

    console.log("💰 PAID:", order_id);
    sendTelegram(`💰 Payment success\nOrder: ${order_id}`);
  }

  res.sendStatus(200);
});

// ================= QR SCAN (ESP32 SEND JPEG) =================
app.post("/scan", express.raw({ type: "image/jpeg", limit: "10mb" }), async (req, res) => {
  console.log("📥 scan request");

  try {
    const { data, info } = await sharp(req.body)
      .resize(600, 600, { fit: "inside" })
      .raw()
      .ensureAlpha()
      .toBuffer({ resolveWithObject: true });

    const code = jsQR(
      new Uint8ClampedArray(data),
      info.width,
      info.height
    );

    if (!code) {
      return res.json({ status: "no_qr" });
    }

    const qr = code.data;
    console.log("📦 QR:", qr);
    await sendTelegramImage(req.body, `📦 New Parcel\nQR: ${qr}`);
    await sendTelegram(`💸 Scan to pay:\nhttp://192.168.1.111:3000/payment-qr/${qr}`);

    // ================= DUPLICATE CHECK =================
    if (isDuplicate(qr)) {
      return res.json({ status: "duplicate" });
    }

    // ================= PAYMENT CHECK =================
    if (!paymentStatus[qr]) {
  await sendTelegram(`❌ Unpaid parcel\nQR: ${qr}`);

  return res.json({
    status: "unpaid",
    qr,
    pay_url: `http://192.168.1.111:3000/payment-qr/${qr}`
  });
}

    // ================= SUCCESS =================
    openDoor();
    await sendTelegram(`📦 Open locker\nQR: ${qr}`);

    return res.json({ status: "ok", qr });

  } catch (err) {
    console.log(err);
    res.status(500).send("error");
  }
});

// ================= SERVER =================
app.listen(3000, () => {
  console.log("🚀 Server running http://localhost:3000");
});