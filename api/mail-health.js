"use strict";

const { TO_EMAIL } = require("../lib/recipients");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "public, s-maxage=3600");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, reason: "method-not-allowed" });
  }
  // The contact form key can only send; delivery status needs its own key that can read.
  const key = process.env.RESEND_READ_KEY || process.env.RESEND_API_KEY;
  if (!key) return res.status(503).json({ ok: false, reason: "no-key" });
  const counts = { bounced: 0, suppressed: 0, failed: 0, complained: 0, delayed: 0 };
  const cutoff = Date.now() - 7 * 86400000;
  let after = null;
  try {
    for (let page = 0; page < 20; page++) {
      if (page) await new Promise(resolve => setTimeout(resolve, 600));
      const url = "https://api.resend.com/emails?limit=100" + (after ? "&after=" + encodeURIComponent(after) : "");
      const response = await fetch(url, { headers: { Authorization: `Bearer ${key}` } });
      if (response.status === 401 || response.status === 403) return res.status(502).json({ ok: false, reason: "key-cannot-read" });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (!Array.isArray(result.data) || typeof result.has_more !== "boolean") throw new Error();
      let older = false;
      for (const item of result.data) {
        const date = Date.parse(item.created_at);
        if (!Number.isFinite(date)) throw new Error();
        if (date < cutoff) { older = true; break; }
        if (typeof item.subject !== "string" || !Array.isArray(item.to)) continue;
        if (item.subject.startsWith("Website enquiry") && item.to.some(to => typeof to === "string" && to.toLowerCase() === TO_EMAIL.toLowerCase()) && Object.prototype.hasOwnProperty.call(counts, item.last_event)) counts[item.last_event]++;
      }
      if (older || !result.has_more) return res.status(200).json({ ok: true, days: 7, complete: true, ...counts });
      const last = result.data[result.data.length - 1];
      if (!last || typeof last.id !== "string" || !last.id || last.id === after) throw new Error();
      after = last.id;
    }
    return res.status(200).json({ ok: true, days: 7, complete: false, ...counts });
  } catch (_) {
    return res.status(502).json({ ok: false, reason: "provider-error" });
  }
};
