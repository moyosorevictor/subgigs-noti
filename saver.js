// saver.js: clicks "Save a spot", then checks the spot is really yours.
const SITE = (process.env.SITE_URL || 'https://subsgigs-alpha.vercel.app').replace(/\/+$/, '');
const DB = 'https://kemvnhqbfaztwyhcerqh.supabase.co';
const KEY = 'sb_publishable_p1bpyo6pXEiVtXTVso4W_A_XYfLmOqv'; // public key, same as subgigs_script.js

const recent = new Map(); // campaign id -> last try, so we never double click
const resaves = new Map(); // campaign id -> times we saved it again
const MAX_RESAVES = 3; // change this to hold a spot longer or shorter

// Ask the site's database whether YOU hold a spot (uses your login cookie)
async function holdsSpot(context, id) {
  const cookies = await context.cookies(SITE);
  let raw = cookies
    .filter((c) => /^sb-[a-z0-9]+-auth-token(\.\d+)?$/.test(c.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    .map((c) => decodeURIComponent(c.value))
    .join('');
  if (raw.startsWith('base64-')) raw = Buffer.from(raw.slice(7), 'base64url').toString();
  const token = JSON.parse(raw).access_token;
  const me = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub;

  const res = await fetch(
    `${DB}/rest/v1/campaign_spot_reservations?select=expires_at&campaign_id=eq.${id}&profile_id=eq.${me}&released_at=is.null`,
    { headers: { apikey: KEY, Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) throw new Error(`could not check reservation (${res.status})`);
  const rows = await res.json();
  // when your hold ends (0 = you have no spot)
  return Math.max(0, ...rows.map((r) => Date.parse(r.expires_at)).filter((t) => t > Date.now()));
}

async function saveSpot(getContext, title, text, telegram, telegramPhoto) {
  const link = String(text).split('\n')[0];
  const id = link.split('/campaigns/')[1];
  if (!id || Date.now() - (recent.get(id) || 0) < 5 * 60 * 1000) return;
  recent.set(id, Date.now());

  const available = title.replace(/\D+/g, '');
  let tab;
  const report = async (heading) => {
    const msg = `${heading}\nSpots that were available: ${available}\n${link}`;
    const shot = tab ? await tab.screenshot({ type: 'jpeg', quality: 60 }).catch(() => null) : null;
    if (!(shot && (await telegramPhoto(shot, msg)))) await telegram(msg);
  };

  try {
    const context = getContext(); // always the current browser, even after a restart
    tab = await context.newPage();
    tab.on('dialog', (d) => d.accept().catch(() => {}));
    await tab.goto(link, { waitUntil: 'domcontentloaded', timeout: 30000 });

    const entered = await tab.getByText(/already entered this campaign/i).count();
    if (entered) return; // you already submitted, nothing to save

    const button = tab.getByRole('button', { name: /save a spot/i }).first();
    const found = await button.waitFor({ timeout: 8000 }).then(() => true, () => false);
    if (!found) return console.log('False alert, no save button:', link);

    await button.click({ timeout: 5000 });
    for (let i = 0; i < 6; i++) {
      await tab.waitForTimeout(1000);
      const until = await holdsSpot(context, id);
      if (!until) continue;

      const time = new Date(until).toLocaleTimeString('en-GB', { timeZone: 'Africa/Lagos' });
      await report(`✅ SPOT SAVED: 1 for you. Submit before ${time}`);

      // save it again when the hold runs out
      const count = resaves.get(id) || 0;
      if (count < MAX_RESAVES) {
        setTimeout(() => {
          resaves.set(id, count + 1);
          recent.delete(id);
          saveSpot(getContext, title, text, telegram, telegramPhoto);
        }, until - Date.now() + 2000);
      }
      return;
    }
    await report('❌ Clicked, but the spot is NOT confirmed. Check now');
  } catch (e) {
    await report(`❌ Spot available, NOT saved (${e.message.split('\n')[0]})`);
  } finally {
    if (tab) await tab.close().catch(() => {});
  }
}

module.exports = { saveSpot };
