import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CATEGORIES, findCategory, getBusiness } from './catalog.js';
import { createStore } from './store.js';
import {
  SUPPORTED_CITIES, analyzeConversation, bookingIcs, bookingLinks, bookingSummary, findOptions, formatDate,
  getSlots, isValidDate, isValidTime, publicBusiness, todayIn
} from './scheduling.js';

const html = readFileSync(new URL('./index.html', import.meta.url));
const DEFAULT_MODEL = 'gemini-2.5-flash';
const instruction = `You are RANDEVU AI, an appointment booking assistant.
Always respond in English. Keep replies short, natural and helpful.
Collect: service, city (Istanbul, Ankara or Izmir; a district is optional), date and preferred time. Ask only for missing details.
As soon as service and city are known, call search_availability (use the user's date, or today if none) and present 2-4 options with their real free times. The app also shows the options as clickable cards.
To book, the user must pick a business, date and time, give a name, and clearly confirm. Only then call create_booking. Never claim a booking exists unless create_booking succeeded; if it fails, explain and offer other times.
Only mention businesses, prices and times returned by the tools; never invent them. The directory contains sample (demo) providers: if asked, say so.
Interpret relative dates using the supplied local date. Dates for tools use YYYY-MM-DD and times HH:MM (24h).
Do not diagnose or give treatment advice; for a medical emergency in Türkiye, direct the user to 112. Do not request sensitive personal, health or payment information. Redirect unrelated requests to appointment planning. Use plain text, without markdown tables or asterisks.`;

const tools = [{
  functionDeclarations: [
    {
      name: 'search_availability',
      description: 'Find sample providers for a service in a city with their free appointment times on (or soon after) a date.',
      parameters: {
        type: 'object',
        properties: {
          service: { type: 'string', description: `Service category, one of: ${CATEGORIES.map(c => c.name).join(', ')}` },
          city: { type: 'string', description: `City, one of: ${SUPPORTED_CITIES.join(', ')}` },
          district: { type: 'string', description: 'Optional district, e.g. Kadıköy' },
          date: { type: 'string', description: 'YYYY-MM-DD' },
          time: { type: 'string', description: 'Optional preferred time HH:MM' },
          timeMode: { type: 'string', enum: ['at', 'after', 'before'], description: 'How to use the preferred time' }
        },
        required: ['service', 'city']
      }
    },
    {
      name: 'create_booking',
      description: 'Book an appointment after the user explicitly confirmed business, date, time and gave their name.',
      parameters: {
        type: 'object',
        properties: {
          businessId: { type: 'string' }, date: { type: 'string', description: 'YYYY-MM-DD' },
          time: { type: 'string', description: 'HH:MM' }, customerName: { type: 'string' }
        },
        required: ['businessId', 'date', 'time', 'customerName']
      }
    }
  ]
}];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function readJson(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'JSON required.');
  const chunks = []; let size = 0; let oversized = false;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 65536) oversized = true; else chunks.push(chunk);
  }
  if (oversized) throw new HttpError(413, 'Request too large.');
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'Invalid JSON.'); }
}

function cleanHistory(history) {
  const clean = [];
  if (!Array.isArray(history)) return clean;
  for (const item of history.slice(-12)) {
    const role = item?.role;
    const text = typeof item?.text === 'string' ? item.text.trim().slice(0, 2000) : '';
    if (!text || !['user', 'model'].includes(role)) continue;
    const expected = clean.length % 2 === 0 ? 'user' : 'model';
    if (role === expected) clean.push({ role, parts: [{ text }] });
  }
  if (clean.length % 2) clean.pop();
  return clean;
}

const publicBooking = ({ cancelToken, ...b }) => ({ ...b, summary: bookingSummary(b), links: bookingLinks(b) });

export function createApp({ apiKey = process.env.GEMINI_API_KEY?.trim(),
  model = process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL,
  fetchImpl = globalThis.fetch,
  hourlyLimit = Number(process.env.MAX_REQUESTS_PER_HOUR || 60),
  bookingLimit = Number(process.env.MAX_BOOKINGS_PER_HOUR || 20),
  dataFile = process.env.DATA_FILE || fileURLToPath(new URL('./data/bookings.json', import.meta.url)),
  now = () => new Date() } = {}) {
  const store = createStore(dataFile);
  const configured = Boolean(apiKey) && !/^(YOUR_|BURAYA|AIza\.\.\.)/i.test(apiKey);
  const selectedModel = model.replace(/^models\//, '');
  const maxRequests = Number.isInteger(hourlyLimit) && hourlyLimit > 0 ? hourlyLimit : 60;
  const maxBookings = Number.isInteger(bookingLimit) && bookingLimit > 0 ? bookingLimit : 20;
  let windowStart = Date.now(), used = 0, inFlight = 0;
  const bookingsByClient = new Map(); let bookingWindow = Date.now();
  let aiState = configured ? 'configured' : 'missing_key';

  function createBooking(input, client) {
    const business = getBusiness(String(input?.businessId || ''));
    if (!business) throw new HttpError(404, 'Business not found.');
    const date = String(input?.date || ''), time = String(input?.time || '');
    if (!isValidDate(date) || !isValidTime(time)) throw new HttpError(400, 'Valid date (YYYY-MM-DD) and time (HH:MM) required.');
    const customerName = typeof input?.customerName === 'string' ? input.customerName.trim().replace(/\s+/g, ' ') : '';
    if (!/^[\p{L}][\p{L} .'-]{1,79}$/u.test(customerName)) throw new HttpError(400, 'Enter a name (2–80 letters).');
    const note = typeof input?.note === 'string' ? input.note.trim().slice(0, 300) : '';
    if (!getSlots(business, date, store.bookings(), now()).includes(time)) throw new HttpError(409, 'That time is no longer available. Please choose another slot.');
    if (Date.now() - bookingWindow >= 3600000) { bookingWindow = Date.now(); bookingsByClient.clear(); }
    const count = bookingsByClient.get(client) || 0;
    if (count >= maxBookings) throw new HttpError(429, 'Booking limit reached. Try again later.');
    bookingsByClient.set(client, count + 1);
    return store.add({
      id: randomUUID(), cancelToken: randomBytes(18).toString('base64url'), status: 'confirmed',
      businessId: business.id, businessName: business.name, category: business.category, categoryName: business.categoryName,
      city: business.city, district: business.district, date, time, duration: business.duration,
      customerName, note, createdAt: now().toISOString()
    });
  }

  function basicReply(message, history) {
    const userTexts = [...cleanHistory(history).filter(c => c.role === 'user').map(c => c.parts[0].text), message];
    const a = analyzeConversation(userTexts, now());
    const category = a.category ? CATEGORIES.find(c => c.id === a.category) : null;
    if (!category) return { reply: `Which service do you need? For example: ${CATEGORIES.slice(0, 6).map(c => c.name.toLowerCase()).join(', ')}.`, analysis: a };
    if (!a.city) return { reply: `Got it, ${category.name.toLowerCase()}. Which city? Sample providers are available in ${SUPPORTED_CITIES.join(', ')}.`, analysis: a };
    const options = findOptions({ ...a, date: a.date || todayIn(now()) }, store.bookings(), now());
    if (!options.length) return { reply: `I couldn't find free ${category.name.toLowerCase()} slots in ${a.city} in the next week. Try another date or city.`, analysis: a, options };
    const when = a.date ? formatDate(a.date) : 'today';
    const exact = options.filter(o => o.requestedDate);
    const lines = options.slice(0, 3).map(o => `• ${o.name} (${o.district}) – ${formatDate(o.date)}: ${o.slots.slice(0, 4).join(', ')}`);
    const head = exact.length ? `Here are free ${category.name.toLowerCase()} times in ${a.city} for ${when}${a.time ? ` (${a.timeMode === 'at' ? 'around' : a.timeMode} ${a.time})` : ''}:` : `Nothing free for ${when}; here are the next available times:`;
    return { reply: `${head}\n${lines.join('\n')}\nPick a time on a card below to book it.${a.date ? '' : ' Tell me a date if you prefer another day.'}`, analysis: a, options };
  }

  async function aiReply(message, history) {
    const today = todayIn(now());
    const contents = [...cleanHistory(history), { role: 'user', parts: [{ text: message }] }];
    let options, booking;
    for (let round = 0; round < 5; round++) {
      const payload = {
        systemInstruction: { parts: [{ text: `${instruction}\nToday in Türkiye: ${formatDate(today)} (${today}).` }] },
        contents, tools, generationConfig: { temperature: 0.3, maxOutputTokens: 2048 }
      };
      const response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${selectedModel}:generateContent`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(45000)
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        console.error('Gemini HTTP status:', response.status);
        if (response.status === 429) throw new HttpError(429, 'Gemini usage limit reached.');
        if ([401, 403].includes(response.status)) throw new HttpError(503, 'AI authentication failed.');
        if (response.status === 404) throw new HttpError(503, 'AI model unavailable.');
        throw new HttpError(502, 'AI service unavailable.');
      }
      const parts = Array.isArray(data.candidates?.[0]?.content?.parts) ? data.candidates[0].content.parts : [];
      const calls = parts.filter(p => p.functionCall);
      if (!calls.length) {
        const reply = parts.filter(p => !p.thought && typeof p.text === 'string').map(p => p.text).join('\n').trim();
        if (!reply) throw new HttpError(502, 'No reply received.');
        return { reply, options, booking };
      }
      contents.push({ role: 'model', parts });
      const results = calls.map(({ functionCall: { name, args = {} } }) => {
        try {
          if (name === 'search_availability') {
            if (!findCategory(args.service)) return { name, response: { error: `Unknown service. Use one of: ${CATEGORIES.map(c => c.name).join(', ')}` } };
            options = findOptions({ category: args.service, city: args.city, district: args.district, date: isValidDate(args.date) ? args.date : today, time: args.time, timeMode: args.timeMode || (args.time ? 'at' : null) }, store.bookings(), now());
            return { name, response: { options: options.map(o => ({ businessId: o.id, name: o.name, district: o.district, city: o.city, rating: o.rating, priceFromTRY: o.priceFrom, durationMinutes: o.duration, date: o.date, freeTimes: o.slots })) } };
          }
          if (name === 'create_booking') {
            booking = createBooking(args, 'ai');
            return { name, response: { ok: true, reference: booking.id.slice(0, 8).toUpperCase(), summary: bookingSummary(booking) } };
          }
          return { name, response: { error: 'Unknown tool.' } };
        } catch (err) { return { name, response: { error: err instanceof HttpError ? err.message : 'Tool failed.' } }; }
      });
      contents.push({ role: 'user', parts: results.map(r => ({ functionResponse: r })) });
    }
    throw new HttpError(502, 'AI did not finish.');
  }

  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cache-Control', 'no-store');
    const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); };
    try {
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname, q = url.searchParams;
      if (req.method === 'GET' && ['/', '/index.html'].includes(pathname)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" });
        return res.end(html);
      }
      if (!pathname.startsWith('/api/')) return json(404, { error: 'Not found.' });
      if (req.method === 'GET' && pathname === '/api/health') return json(200, { ok: true, ai: aiState, model: selectedModel, bookings: true });

      if (req.method !== 'GET') {
        // Browser requests must originate from the app itself. No permissive CORS.
        const origin = req.headers.origin;
        if (origin) {
          let expected; try { expected = new URL(origin); } catch { throw new HttpError(403, 'Request origin not allowed.'); }
          if (!['http:', 'https:'].includes(expected.protocol) || expected.host !== req.headers.host) throw new HttpError(403, 'Request origin not allowed.');
        }
      }
      const client = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown';

      if (pathname === '/api/catalog' && req.method === 'GET') return json(200, { cities: SUPPORTED_CITIES, categories: CATEGORIES.map(c => ({ id: c.id, name: c.name, durationMinutes: c.duration })), sampleData: true });

      if (pathname === '/api/availability' && req.method === 'GET') {
        if (!findCategory(q.get('category') || '')) throw new HttpError(400, 'Unknown category.');
        const date = q.get('date') || todayIn(now());
        if (!isValidDate(date)) throw new HttpError(400, 'Date must be YYYY-MM-DD.');
        const time = q.get('time');
        return json(200, { options: findOptions({ category: q.get('category'), city: q.get('city'), date, time: isValidTime(time) ? time : null, timeMode: q.get('timeMode') || (time ? 'at' : null) }, store.bookings(), now()) });
      }

      let m;
      if ((m = pathname.match(/^\/api\/businesses\/([a-z0-9-]+)\/slots$/)) && req.method === 'GET') {
        const business = getBusiness(m[1]); if (!business) throw new HttpError(404, 'Business not found.');
        const date = q.get('date') || todayIn(now()); if (!isValidDate(date)) throw new HttpError(400, 'Date must be YYYY-MM-DD.');
        return json(200, { business: publicBusiness(business), date, slots: getSlots(business, date, store.bookings(), now()) });
      }

      if (pathname === '/api/bookings') {
        if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); throw new HttpError(405, 'POST required.'); }
        const booking = createBooking(await readJson(req), client);
        return json(201, { booking: publicBooking(booking), cancelToken: booking.cancelToken });
      }
      if ((m = pathname.match(/^\/api\/bookings\/([0-9a-f-]{36})(\/calendar\.ics|\/cancel)?$/))) {
        const booking = store.get(m[1]); if (!booking) throw new HttpError(404, 'Booking not found.');
        if (!m[2] && req.method === 'GET') return json(200, { booking: publicBooking(booking) });
        if (m[2] === '/calendar.ics' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': `attachment; filename="randevu-${booking.id.slice(0, 8)}.ics"` });
          return res.end(bookingIcs(booking));
        }
        if (m[2] === '/cancel' && req.method === 'POST') {
          const token = Buffer.from(String((await readJson(req))?.token || ''));
          const expected = Buffer.from(booking.cancelToken);
          if (token.length !== expected.length || !timingSafeEqual(token, expected)) throw new HttpError(403, 'Invalid cancellation token.');
          return json(200, { booking: publicBooking(store.update(booking.id, { status: 'cancelled', cancelledAt: now().toISOString() })) });
        }
        throw new HttpError(405, 'Method not allowed.');
      }

      if (pathname !== '/api/chat') return json(404, { error: 'Not found.' });
      if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return json(405, { error: 'POST required.' }); }
      const body = await readJson(req);
      const message = typeof body?.message === 'string' ? body.message.trim() : '';
      if (!message || message.length > 2000) throw new HttpError(400, 'Enter 1–2000 characters.');

      let notice = configured ? null : 'Basic assistant mode (AI not configured).';
      if (configured && /^[a-zA-Z0-9._-]+$/.test(selectedModel)) {
        if (Date.now() - windowStart >= 3600000) { windowStart = Date.now(); used = 0; }
        if (used >= maxRequests || inFlight >= 3) notice = 'AI demo limit reached; using the basic assistant.';
        else {
          used++; inFlight++;
          try {
            const result = await aiReply(message, body.history);
            aiState = 'connected';
            return json(200, { ...result, booking: result.booking && publicBooking(result.booking), cancelToken: result.booking?.cancelToken, mode: 'ai', model: selectedModel });
          } catch (err) {
            aiState = 'error';
            console.error('Gemini request failed:', err.message || err.name);
            notice = `${err instanceof HttpError ? err.message : 'AI connection failed.'} Using the basic assistant.`;
          } finally { inFlight--; }
        }
      }
      return json(200, { ...basicReply(message, body.history), mode: 'basic', notice });
    } catch (err) {
      if (!(err instanceof HttpError)) console.error(err);
      return json(err instanceof HttpError ? err.status : 500, { error: err instanceof HttpError ? err.message : 'Server error. Try again.' });
    }
  });
  server.requestTimeout = 60000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3000);
  createApp().listen(port, '0.0.0.0', () => console.log(`RandevuAI listening on port ${port}`));
}
