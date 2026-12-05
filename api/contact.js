// api/contact.js — Vercel serverless function (Node runtime).
//
// Accepts a POST from the Bloods R Us contact form and forwards it as an email
// via the Resend REST API. No npm dependency: uses the global fetch available
// on the Vercel Node 18+ runtime.
//
// Required env var (set in the Vercel "bloods-r-us" project):
//   RESEND_API_KEY  — Resend API key. If absent, the function returns 503 so the
//                     frontend can fall back to WhatsApp / phone / email.
//
// Recipients are fixed, as given by Dr Suparno by email on 4 Dec 2026.

const crypto = require("node:crypto");
const { put } = require("@vercel/blob");

const { TO_EMAIL } = require("../lib/recipients");
const CC_EMAIL = "halfmatchtx@gmail.com";
// Futurise copy on mail sent from this account (house rule).
const STUDIO_CC = "shivam@futurise.co.in";
// Spam guard: a filled honeypot, or a form sent faster than a person can type,
// is dropped with a normal "ok" so the bot learns nothing.
const MIN_FILL_MS = 3000;
// Resend requires a verified sender domain: bloodsrus.com (its SPF/DKIM records
// were added 5 Dec 2026). Overridable via the CONTACT_FROM env var.
const FROM_EMAIL =
  process.env.CONTACT_FROM || "Bloods R Us Website <enquiries@bloodsrus.com>";

// Every submission is kept in a private Blob store, so a mail failure cannot
// lose one. The kind is in the file name so counts never need the contents.
// A storage failure is logged (no personal data) and never blocks the email.
async function saveEnquiry(kind, body, req) {
  const field = (v) => (v == null ? "" : String(v)).trim().slice(0, 5000);
  const at = new Date().toISOString();
  const env = process.env.VERCEL_ENV || "development";
  const record = {
    kind,
    at,
    page: field(body.page) || field(req.headers.referer),
    name: field(body.name),
    email: field(body.email),
    phone: field(body.phone),
    topic: field(body.topic),
    doctor: field(body.doctor),
    message: field(body.message),
  };
  try {
    await put(
      `enquiries/${env}/${at.slice(0, 10)}/${at.replace(/[:.]/g, "-")}-${kind}-${crypto.randomUUID()}.json`,
      JSON.stringify(record),
      { access: "private", contentType: "application/json", abortSignal: AbortSignal.timeout(4000) }
    );
  } catch (err) {
    console.error("contact: enquiry not saved", err && err.name, err && err.message);
  }
}

function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function readBody(req) {
  // Vercel may pre-parse JSON/urlencoded into req.body. Fall back to raw stream.
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && req.body.length) {
    try {
      return JSON.parse(req.body);
    } catch {
      return Object.fromEntries(new URLSearchParams(req.body));
    }
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  const ct = (req.headers["content-type"] || "").toLowerCase();
  if (ct.includes("application/json")) {
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return Object.fromEntries(new URLSearchParams(raw));
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ ok: false, error: "Method not allowed" });
    return;
  }

  let body;
  try {
    body = await readBody(req);
  } catch {
    res.status(400).json({ ok: false, error: "Could not read submission." });
    return;
  }

  const filledMs = Number(body.elapsed);
  if ((body.bru_ref || "").toString().trim() || !(filledMs >= MIN_FILL_MS)) {
    console.log("contact: dropped as bot", body.bru_ref ? "honeypot" : "too fast");
    await saveEnquiry("dropped", body, req);
    res.status(200).json({ ok: true });
    return;
  }

  const name = (body.name || "").toString().trim();
  const email = (body.email || "").toString().trim();
  const phone = (body.phone || "").toString().trim();
  const topic = (body.topic || "").toString().trim();
  const doctor = (body.doctor || "").toString().trim();
  const message = (body.message || "").toString().trim();

  if (!name) {
    res.status(400).json({ ok: false, error: "Name is required." });
    return;
  }

  await saveEnquiry("enquiry", body, req);

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    res.status(503).json({
      ok: false,
      error:
        "Email service is not configured yet. Please reach us directly via WhatsApp, phone, or email.",
    });
    return;
  }

  const rows = [
    ["Name", name],
    ["Email", email || "—"],
    ["Phone", phone || "—"],
    ["Enquiry for", topic || "—"],
    ["Preferred doctor", doctor || "—"],
    ["Message", message || "—"],
  ];

  const html =
    `<h2 style="font-family:Arial,sans-serif;">New enquiry from bloodsrus.com</h2>` +
    `<table style="font-family:Arial,sans-serif;border-collapse:collapse;">` +
    rows
      .map(
        ([k, v]) =>
          `<tr><td style="padding:6px 12px;font-weight:bold;vertical-align:top;border-bottom:1px solid #eee;">${escapeHtml(
            k
          )}</td><td style="padding:6px 12px;border-bottom:1px solid #eee;">${escapeHtml(
            v
          ).replace(/\n/g, "<br>")}</td></tr>`
      )
      .join("") +
    `</table>`;

  const text = rows.map(([k, v]) => `${k}: ${v}`).join("\n");

  try {
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: FROM_EMAIL,
        to: [TO_EMAIL],
        cc: [CC_EMAIL, STUDIO_CC],
        reply_to: email || undefined,
        subject: `Website enquiry — ${name}${topic ? ` (${topic})` : ""}`,
        html,
        text,
      }),
    });

    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      res.status(502).json({
        ok: false,
        error: "Email could not be sent. Please reach us directly.",
        detail: detail.slice(0, 300),
      });
      return;
    }

    res.status(200).json({ ok: true });
  } catch (err) {
    res.status(502).json({
      ok: false,
      error: "Email could not be sent. Please reach us directly.",
    });
  }
};
