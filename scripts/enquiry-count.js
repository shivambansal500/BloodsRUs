#!/usr/bin/env node
// Weekly count line for Sanctum: counts only, reads no enquiry contents.
// Usage: vercel env pull .env.local && node --env-file=.env.local scripts/enquiry-count.js
const { list } = require("@vercel/blob");

async function main() {
  const today = new Date();
  const since = new Date(today.getTime() - 6 * 86400000).toISOString().slice(0, 10);
  const counts = { enquiry: 0, dropped: 0 };
  let total = 0;
  let cursor;
  do {
    const page = await list({ prefix: "enquiries/production/", cursor });
    for (const b of page.blobs) {
      const m = /^enquiries\/production\/(\d{4}-\d{2}-\d{2})\/.*Z-(enquiry|dropped)-/.exec(b.pathname);
      if (!m) continue;
      if (m[2] === "enquiry") total += 1;
      if (m[1] >= since) counts[m[2]] += 1;
    }
    cursor = page.cursor;
  } while (cursor);
  console.log(
    `BRU website enquiries ${since} to ${today.toISOString().slice(0, 10)} (UTC): ${counts.enquiry}` +
      `; spam dropped: ${counts.dropped}; saved in total: ${total}`
  );
}

main().catch((e) => { console.error(e.message); process.exit(1); });
