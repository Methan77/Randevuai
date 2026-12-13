import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './server.js';
import { analyzeRequest, getSlots, findOptions, bookingIcs } from './scheduling.js';
import { getBusiness, findCategory, findCity } from './catalog.js';

// Fixed clock: Monday 14 Dec 2026, 10:00 in Istanbul (07:00 UTC)
const NOW = new Date('2026-12-14T07:00:00Z');
const now = () => NOW;

async function setup(t, config = {}) {
  const server = createApp({ dataFile: null, now, ...config });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { base, get: path => fetch(base + path), post, chat: (body, headers) => post('/api/chat', body, headers) };
}

test('request analysis understands service, city, dates and times (EN + TR)', () => {
  assert.deepEqual(analyzeRequest('I need a dentist tomorrow after 3 PM in Kadıköy', NOW),
    { category: 'dentist', city: 'Istanbul', district: 'Kadıköy', date: '2026-12-15', time: '15:00', timeMode: 'after' });
  const tr = analyzeRequest('Cuma günü Ankara Çankaya berber saat 14:30', NOW);
  assert.equal(tr.category, 'barber'); assert.equal(tr.city, 'Ankara'); assert.equal(tr.date, '2026-12-18'); assert.equal(tr.time, '14:30');
  assert.equal(analyzeRequest('haircut on 20 December in izmir', NOW).date, '2026-12-20');
  assert.equal(analyzeRequest('vet 05.01 morning', NOW).date, '2027-01-05');
  assert.equal(analyzeRequest('my cat needs a vet', NOW).category, 'veterinarian');
  assert.equal(analyzeRequest('Pazartesi', NOW).date, '2026-12-14');
  assert.equal(analyzeRequest('Cumartesi', NOW).date, '2026-12-19');
  assert.equal(findCategory('Massage & Spa').id, 'massage-spa');
  assert.equal(findCity('İzmir').city, 'Izmir');
});

test('sample directory is complete and well-formed', async () => {
  const { BUSINESSES, CITIES } = await import('./catalog.js');
  assert.equal(BUSINESSES.length, 11 * 3 * 2);
  assert.equal(new Set(BUSINESSES.map(b => b.id)).size, BUSINESSES.length);
  for (const b of BUSINESSES) {
    assert.ok(CITIES[b.city].includes(b.district), `${b.id} district`);
    assert.ok(!b.name.includes('undefined') && b.sample === true);
  }
});

test('slots respect opening hours, past times, closed days and existing bookings', () => {
  const b = getBusiness('dentist-istanbul-1');
  const today = getSlots(b, '2026-12-14', [], NOW);
  assert.ok(today.length > 0 && today.every(s => s >= '10:30'), 'no slots before now+30min');
  assert.deepEqual(getSlots(b, '2026-12-13', [], NOW), [], 'past date');
  assert.deepEqual(getSlots(b, '2026-12-20', [], NOW), [], 'Sunday closed');
  const busy = [{ businessId: b.id, date: '2026-12-15', time: '11:00', duration: 30, status: 'confirmed' }];
  assert.ok(!getSlots(b, '2026-12-15', busy, NOW).includes('11:00'));
  assert.ok(getSlots(b, '2026-12-15', [{ ...busy[0], status: 'cancelled' }], NOW).includes('11:00'));
  const opts = findOptions({ category: 'barber', city: 'Ankara', date: '2026-12-15', time: '15:00', timeMode: 'after' }, [], NOW);
  assert.ok(opts.length >= 1 && opts.every(o => o.city === 'Ankara' && o.slots.every(s => s >= '15:00')));
});

test('HTML loads, private files hidden, health and catalog', async t => {
  const api = await setup(t, { apiKey: '' });
  assert.match(await (await api.get('/')).text(), /RANDEVU AI/);
  for (const path of ['/.env', '/.env.example', '/server.js', '/package.json', '/data/bookings.json']) assert.equal((await api.get(path)).status, 404);
  const health = await (await api.get('/api/health')).json();
  assert.equal(health.ai, 'missing_key'); assert.equal(health.bookings, true);
  const catalog = await (await api.get('/api/catalog')).json();
  assert.equal(catalog.categories.length, 11); assert.deepEqual(catalog.cities, ['Istanbul', 'Ankara', 'Izmir']);
});

test('booking flow: availability → book → double-booking blocked → ics/links → cancel', async t => {
  const api = await setup(t, { apiKey: '' });
  const { options } = await (await api.get('/api/availability?category=dentist&city=Istanbul&date=2026-12-15')).json();
  assert.ok(options.length > 0);
  const [o] = options; const time = o.slots[0];
  const res = await api.post('/api/bookings', { businessId: o.id, date: o.date, time, customerName: 'Ayşe Yılmaz' });
  assert.equal(res.status, 201);
  const { booking, cancelToken } = await res.json();
  assert.equal(booking.status, 'confirmed'); assert.ok(cancelToken); assert.equal(booking.cancelToken, undefined);
  assert.match(booking.links.googleCalendar, /^https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE/);
  assert.match(booking.links.whatsapp, /^https:\/\/wa\.me\/\?text=/);

  assert.equal((await api.post('/api/bookings', { businessId: o.id, date: o.date, time, customerName: 'Mehmet' })).status, 409);
  const slots = await (await api.get(`/api/businesses/${o.id}/slots?date=${o.date}`)).json();
  assert.ok(!slots.slots.includes(time));

  const ics = await api.get(booking.links.ics);
  assert.match(ics.headers.get('content-type'), /text\/calendar/);
  const icsText = await ics.text();
  assert.match(icsText, /BEGIN:VEVENT/); assert.match(icsText, new RegExp(`DTSTART:20261215T${String(Number(time.slice(0, 2)) - 3).padStart(2, '0')}${time.slice(3)}00Z`));

  assert.equal((await api.post(`/api/bookings/${booking.id}/cancel`, { token: 'wrong' })).status, 403);
  const cancelled = await (await api.post(`/api/bookings/${booking.id}/cancel`, { token: cancelToken })).json();
  assert.equal(cancelled.booking.status, 'cancelled');
  assert.ok((await (await api.get(`/api/businesses/${o.id}/slots?date=${o.date}`)).json()).slots.includes(time), 'slot freed after cancel');
});

test('booking validation, origin check and rate limit', async t => {
  const api = await setup(t, { apiKey: '', bookingLimit: 1 });
  const id = 'barber-izmir-1';
  assert.equal((await api.post('/api/bookings', { businessId: 'nope', date: '2026-12-15', time: '10:00', customerName: 'Ali' })).status, 404);
  assert.equal((await api.post('/api/bookings', { businessId: id, date: '15-12-2026', time: '10:00', customerName: 'Ali' })).status, 400);
  assert.equal((await api.post('/api/bookings', { businessId: id, date: '2026-12-15', time: '12:00', customerName: '1234' })).status, 400);
  assert.equal((await api.post('/api/bookings', { businessId: id, date: '2026-12-13', time: '12:00', customerName: 'Ali' })).status, 409);
  assert.equal((await api.post('/api/bookings', { businessId: id, date: '2026-12-15', time: '12:00', customerName: 'Ali' }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await api.post('/api/bookings', { businessId: id, date: '2026-12-15', time: '12:00', customerName: 'Ali' })).status, 201);
  assert.equal((await api.post('/api/bookings', { businessId: id, date: '2026-12-15', time: '13:00', customerName: 'Ali' })).status, 429);
});

test('bookings persist in the JSON database file', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'randevuai-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dataFile = join(dir, 'db.json');
  const api = await setup(t, { apiKey: '', dataFile });
  const r = await api.post('/api/bookings', { businessId: 'doctor-ankara-1', date: '2026-12-16', time: '10:00', customerName: 'Zeynep' });
  assert.equal(r.status, 201);
  const { booking } = await r.json();
  assert.equal(JSON.parse(readFileSync(dataFile, 'utf8')).bookings[0].id, booking.id);
  const api2 = await setup(t, { apiKey: '', dataFile });
  assert.equal((await (await api2.get(`/api/bookings/${booking.id}`)).json()).booking.customerName, 'Zeynep');
});

test('basic assistant (no AI) analyses the conversation and returns real slots', async t => {
  const api = await setup(t, { apiKey: '' });
  let d = await (await api.chat({ message: 'Hello' })).json();
  assert.equal(d.mode, 'basic'); assert.match(d.reply, /Which service/);
  d = await (await api.chat({ message: 'I need a barber tomorrow after 5 pm' })).json();
  assert.match(d.reply, /Which city/);
  d = await (await api.chat({ message: 'Izmir', history: [{ role: 'user', text: 'I need a barber tomorrow after 5 pm' }, { role: 'model', text: d.reply }] })).json();
  assert.ok(d.options.length > 0);
  assert.ok(d.options.every(o => o.category === 'barber' && o.city === 'Izmir' && o.date === '2026-12-15' && o.slots.every(s => s >= '17:00')));
  assert.equal((await api.chat({ message: '' })).status, 400);
  assert.equal((await api.chat({ message: 'x' }, { Origin: 'https://example.org' })).status, 403);
});

test('Gemini function calling: search then book via tools', async t => {
  const calls = [];
  const api = await setup(t, { apiKey: 'test-key', fetchImpl: async (url, options) => {
    assert.match(url, /gemini-2\.5-flash:generateContent$/);
    assert.equal(options.headers['x-goog-api-key'], 'test-key');
    const body = JSON.parse(options.body); calls.push(body);
    assert.ok(body.tools[0].functionDeclarations.some(f => f.name === 'create_booking'));
    const last = body.contents.at(-1);
    if (calls.length === 1) return Response.json({ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'search_availability', args: { service: 'Dentist', city: 'Istanbul', date: '2026-12-15', time: '15:00', timeMode: 'after' } } }] } }] });
    if (calls.length === 2) {
      const opt = last.parts[0].functionResponse.response.options[0];
      assert.ok(opt.freeTimes.every(s => s >= '15:00'));
      return Response.json({ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'create_booking', args: { businessId: opt.businessId, date: opt.date, time: opt.freeTimes[0], customerName: 'Ayşe' } } }] } }] });
    }
    assert.equal(last.parts[0].functionResponse.response.ok, true);
    return Response.json({ candidates: [{ content: { parts: [{ thought: true, text: 'hidden' }, { text: 'Booked for you!' }] } }] });
  } });
  const d = await (await api.chat({ message: 'Book a dentist in Istanbul tomorrow after 3pm, my name is Ayşe, yes confirm', history: [{ role: 'user', text: 'Hi' }, { role: 'model', text: 'Hello' }] })).json();
  assert.equal(d.mode, 'ai'); assert.equal(d.reply, 'Booked for you!');
  assert.equal(d.booking.status, 'confirmed'); assert.ok(d.cancelToken); assert.ok(d.options.length > 0);
  assert.deepEqual(calls[0].contents.map(c => c.role), ['user', 'model', 'user']);
  assert.equal((await (await api.get('/api/health')).json()).ai, 'connected');
});

test('Gemini errors and quota fall back to the basic assistant', async t => {
  const api = await setup(t, { apiKey: 'test-key', hourlyLimit: 1, fetchImpl: async () => Response.json({ error: {} }, { status: 429 }) });
  let d = await (await api.chat({ message: 'dentist in Ankara' })).json();
  assert.equal(d.mode, 'basic'); assert.match(d.notice, /Gemini usage limit/); assert.ok(d.options.length > 0);
  d = await (await api.chat({ message: 'again' })).json();
  assert.match(d.notice, /demo limit/);
  assert.equal((await (await api.get('/api/health')).json()).ai, 'error');
});

test('ics output is well-formed', () => {
  const ics = bookingIcs({ id: '12345678-aaaa-bbbb-cccc-1234567890ab', createdAt: NOW.toISOString(), date: '2026-12-15', time: '09:30', duration: 30, categoryName: 'Dentist', businessName: 'A, B; C', district: 'Kadıköy', city: 'Istanbul', customerName: 'X', status: 'confirmed' });
  assert.match(ics, /DTSTART:20261215T063000Z\r\nDTEND:20261215T070000Z/);
  assert.match(ics, /A\\, B\\; C/);
});
