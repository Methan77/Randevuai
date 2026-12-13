import { BUSINESSES, CITIES, findCategory, findCity, normalize } from './catalog.js';

export const TIME_ZONE = 'Europe/Istanbul';
const OFFSET = '+03:00'; // Türkiye has used fixed UTC+3 since 2016
export const MAX_DAYS_AHEAD = 60;
const STEP = 30;

export const todayIn = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
function nowMinutes(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(x => [x.type, x.value]));
  return Number(p.hour) * 60 + Number(p.minute);
}
export function addDays(date, n) { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
export const isValidDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
export const isValidTime = s => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const weekday = date => new Date(`${date}T00:00:00Z`).getUTCDay();
export const toMin = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const fromMin = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export const formatDate = date => new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

export function getSlots(business, date, bookings, now = new Date()) {
  if (!business || !isValidDate(date)) return [];
  const today = todayIn(now);
  if (date < today || date > addDays(today, MAX_DAYS_AHEAD)) return [];
  const hours = business.hours[weekday(date)];
  if (!hours) return [];
  const busy = bookings.filter(b => b.businessId === business.id && b.date === date && b.status === 'confirmed')
    .map(b => [toMin(b.time), toMin(b.time) + b.duration]);
  const earliest = date === today ? nowMinutes(now) + 30 : 0;
  const slots = [];
  for (let t = hours[0]; t + business.duration <= hours[1]; t += STEP) {
    if (t < earliest) continue;
    if (busy.some(([s, e]) => t < e && t + business.duration > s)) continue;
    slots.push(fromMin(t));
  }
  return slots;
}

function pickSlots(slots, time, timeMode, limit) {
  let list = slots;
  if (time && timeMode === 'after') list = slots.filter(s => s >= time);
  else if (time && timeMode === 'before') list = slots.filter(s => s <= time);
  else if (time) list = [...slots].sort((a, b) => Math.abs(toMin(a) - toMin(time)) - Math.abs(toMin(b) - toMin(time)) || a.localeCompare(b)).slice(0, limit).sort();
  return list.slice(0, limit);
}

/** Businesses matching the request with their open slots. Looks ahead up to `searchDays` days when the date is full. */
export function findOptions({ category, city, district, date, time, timeMode, limit = 6, slotLimit = 6, searchDays = 7 }, bookings, now = new Date()) {
  const cat = typeof category === 'string' ? findCategory(category) : category;
  const loc = city ? findCity(`${city} ${district || ''}`) : null;
  const start = isValidDate(date) && date >= todayIn(now) ? date : todayIn(now);
  const candidates = BUSINESSES.filter(b => (!cat || b.category === cat.id) && (!loc || b.city === loc.city))
    .sort((a, b) => Number(Boolean(loc?.district) && b.district === loc.district) - Number(Boolean(loc?.district) && a.district === loc.district) || b.rating - a.rating);
  const results = [];
  for (const b of candidates) {
    for (let i = 0; i < searchDays; i++) {
      const day = addDays(start, i);
      const slots = pickSlots(getSlots(b, day, bookings, now), isValidTime(time) ? time : null, timeMode, slotLimit);
      if (slots.length) { results.push({ ...publicBusiness(b), date: day, slots, requestedDate: i === 0 }); break; }
    }
    if (results.length >= limit) break;
  }
  return results;
}

export function publicBusiness(b) {
  const { hours, ...rest } = b;
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return { ...rest, openingHours: hours.map((h, i) => `${days[i]} ${h ? `${fromMin(h[0])}–${fromMin(h[1])}` : 'closed'}`) };
}

// ---------- Natural-language request analysis (works without AI) ----------
const EN_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const TR_DAYS = ['pazar', 'pazartesi', 'sali', 'carsamba', 'persembe', 'cuma', 'cumartesi'];
const EN_MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const TR_MONTHS = ['ocak', 'subat', 'mart', 'nisan', 'mayis', 'haziran', 'temmuz', 'agustos', 'eylul', 'ekim', 'kasim', 'aralik'];

function nextWeekday(today, dow) { const diff = (dow - weekday(today) + 7) % 7; return addDays(today, diff); }
function makeDate(today, y, m, d) {
  let year = y || Number(today.slice(0, 4));
  let s = `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  if (!isValidDate(s)) return null;
  if (!y && s < today) s = `${year + 1}${s.slice(4)}`;
  return isValidDate(s) ? s : null;
}

export function analyzeRequest(text, now = new Date()) {
  const today = todayIn(now);
  let t = ` ${normalize(text)} `;
  const out = { category: findCategory(text)?.id || null, city: null, district: null, date: null, time: null, timeMode: null };
  const loc = findCity(text); if (loc) Object.assign(out, loc);

  // ----- date -----
  let m;
  const take = (re, fn) => { if (out.date) return; const r = t.match(re); if (r) { const v = fn(r); if (v) { out.date = v; t = t.replace(r[0], ' '); } } };
  take(/\b(\d{4})-(\d{2})-(\d{2})\b/, r => makeDate(today, +r[1], +r[2], +r[3]));
  take(/\b(\d{1,2})[./](\d{1,2})(?:[./](\d{4}))?\b/, r => makeDate(today, r[3] ? +r[3] : 0, +r[2], +r[1]));
  const months = [...EN_MONTHS, ...TR_MONTHS].join('|');
  take(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${months})\\b`), r => makeDate(today, 0, (EN_MONTHS.indexOf(r[2]) + 1) || (TR_MONTHS.indexOf(r[2]) + 1), +r[1]));
  take(new RegExp(`\\b(${months})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`), r => makeDate(today, 0, (EN_MONTHS.indexOf(r[1]) + 1) || (TR_MONTHS.indexOf(r[1]) + 1), +r[2]));
  take(/\b(day after tomorrow|obur gun|yarindan sonra)\b/, () => addDays(today, 2));
  take(/\b(today|tonight|this (?:morning|afternoon|evening)|bugun|bu aksam)\b/, () => today);
  take(/\b(tomorrow|yarin)\b/, () => addDays(today, 1));
  take(/\b(next week|haftaya|gelecek hafta)\b/, () => addDays(today, 7));
  take(new RegExp(`\\b(${[...TR_DAYS, ...EN_DAYS].sort((a, b) => b.length - a.length).join('|')})\\b`), r => {
    const i = EN_DAYS.indexOf(r[1]); return nextWeekday(today, i >= 0 ? i : TR_DAYS.indexOf(r[1]));
  });

  // ----- time -----
  if (/\b(after|from|later than|sonra|itibaren)\b/.test(t)) out.timeMode = 'after';
  else if (/\b(before|until|by|once|kadar)\b/.test(t)) out.timeMode = 'before';
  if ((m = t.match(/\b(\d{1,2})[:.](\d{2})\s*(am|pm)?\b/))) {
    let h = +m[1]; if (m[3] === 'pm' && h < 12) h += 12; if (m[3] === 'am' && h === 12) h = 0;
    if (h < 24 && +m[2] < 60) out.time = fromMin(h * 60 + +m[2]);
  } else if ((m = t.match(/\b(\d{1,2})\s*(am|pm|a\.m\.|p\.m\.)/)) || (m = t.match(/\b(?:at|saat)\s+(\d{1,2})\b/)) || (m = t.match(/\b(\d{1,2})\s*(?:o'?clock|'?(?:te|ta|de|da|ten|tan|den|dan))\b/))) {
    let h = +m[1]; const pm = m[2] && m[2].startsWith('p');
    if (pm && h < 12) h += 12; else if (m[2]?.startsWith('a') && h === 12) h = 0; else if (!m[2] && h >= 1 && h <= 7) h += 12;
    if (h < 24) out.time = fromMin(h * 60);
  } else if (/\b(morning|sabah)\b/.test(t)) { out.time = '09:00'; out.timeMode = 'after'; }
  else if (/\b(afternoon|ogleden sonra|oglen)\b/.test(t)) { out.time = '13:00'; out.timeMode = 'after'; }
  else if (/\b(evening|tonight|aksam)\b/.test(t)) { out.time = '17:00'; out.timeMode = 'after'; }
  if (out.time && !out.timeMode) out.timeMode = 'at';
  if (!out.time) out.timeMode = null;
  return out;
}

/** Merge facts from a whole conversation (later messages override earlier ones). */
export function analyzeConversation(messages, now = new Date()) {
  const merged = { category: null, city: null, district: null, date: null, time: null, timeMode: null };
  for (const msg of messages) {
    const a = analyzeRequest(msg, now);
    if (a.city) { merged.city = a.city; merged.district = a.district; }
    if (a.time) { merged.time = a.time; merged.timeMode = a.timeMode; }
    if (a.category) merged.category = a.category;
    if (a.date) merged.date = a.date;
  }
  const missing = [];
  if (!merged.category) missing.push('service');
  if (!merged.city) missing.push('city');
  if (!merged.date) missing.push('date');
  return { ...merged, missing };
}

export const SUPPORTED_CITIES = Object.keys(CITIES);

// ---------- Calendar / sharing helpers ----------
const utcStamp = d => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
export function bookingTimes(b) {
  const start = new Date(`${b.date}T${b.time}:00${OFFSET}`);
  return { start, end: new Date(start.getTime() + b.duration * 60000) };
}
const icsEscape = s => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
export function bookingIcs(b) {
  const { start, end } = bookingTimes(b);
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//RandevuAI//Appointments//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    `UID:${b.id}@randevuai`, `DTSTAMP:${utcStamp(new Date(b.createdAt))}`, `DTSTART:${utcStamp(start)}`, `DTEND:${utcStamp(end)}`,
    `SUMMARY:${icsEscape(`${b.categoryName} appointment – ${b.businessName}`)}`, `LOCATION:${icsEscape(`${b.district}, ${b.city}`)}`,
    `DESCRIPTION:${icsEscape(`Booked with RANDEVU AI for ${b.customerName}. Reference: ${b.id.slice(0, 8).toUpperCase()}`)}`,
    `STATUS:${b.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED'}`, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
}
export function bookingSummary(b) {
  return `${b.categoryName} appointment at ${b.businessName} (${b.district}, ${b.city}) on ${formatDate(b.date)} at ${b.time}. Ref: ${b.id.slice(0, 8).toUpperCase()}`;
}
export function bookingLinks(b) {
  const { start, end } = bookingTimes(b);
  const g = new URLSearchParams({ action: 'TEMPLATE', text: `${b.categoryName} appointment – ${b.businessName}`, dates: `${utcStamp(start)}/${utcStamp(end)}`, details: `Booked with RANDEVU AI. Reference: ${b.id.slice(0, 8).toUpperCase()}`, location: `${b.district}, ${b.city}` });
  return {
    googleCalendar: `https://calendar.google.com/calendar/render?${g}`,
    ics: `/api/bookings/${b.id}/calendar.ics`,
    whatsapp: `https://wa.me/?text=${encodeURIComponent(`My appointment: ${bookingSummary(b)}`)}`
  };
}
