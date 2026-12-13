import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const html = readFileSync(new URL('./index.html', import.meta.url));
const DEFAULT_MODEL = 'gemini-4-hydrogen';
const instruction = `Sen RANDEVU AI adlı akademik prototipin randevu planlama asistanısın.
Kullanıcının dilinde (Türkçe veya İngilizce) kısa, doğal ve anlaşılır yanıt ver.
Hizmet türü, şehir/ilçe, tarih ve saat tercihini konuşmadan çıkar; yalnızca eksik bilgileri sor.
Göreli tarihleri verilen Türkiye tarihine göre yorumla; belirsizse kullanıcıya sor.
Bilgiler tamamlanınca talebi özetle ve gerçek randevunun nasıl araştırılabileceğini anlat.
Gerçek işletme, fiyat, puan, boş saat, adres ve rezervasyon veritabanına erişimin YOK. Bunları uydurma;
randevu alındı, onaylandı ya da işletmeyle iletişime geçildi deme. Bu sohbet yalnızca planlama desteğidir.
Tıbbi teşhis veya tedavi verme; acil sağlık durumunda 112'ye yönlendir. Kimlik, telefon, açık adres,
sağlık kayıtları, ödeme bilgisi veya diğer hassas kişisel verileri isteme. Konu dışı talepleri kibarca randevu planlamaya yönlendir.
Düz metin kullan; Markdown tablosu kullanma.`;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function readJson(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    throw new HttpError(415, 'JSON biçiminde bir istek gönder.');
  }
  const chunks = []; let size = 0; let oversized = false;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 65536) oversized = true;
    else chunks.push(chunk);
  }
  if (oversized) throw new HttpError(413, 'İstek çok büyük.');
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'Geçersiz JSON.'); }
}

function cleanHistory(history) {
  const clean = [];
  if (!Array.isArray(history)) return clean;
  for (const item of history.slice(-12)) {
    const role = item?.role;
    const text = typeof item?.text === 'string' ? item.text.trim().slice(0, 2000) : '';
    if (!text || !['user','model'].includes(role)) continue;
    const expected = clean.length % 2 === 0 ? 'user' : 'model';
    if (role === expected) clean.push({ role, parts: [{ text }] });
  }
  if (clean.length % 2) clean.pop();
  return clean;
}

export function createApp({ apiKey = process.env.GEMINI_API_KEY?.trim(),
  model = process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL,
  fetchImpl = globalThis.fetch,
  hourlyLimit = Number(process.env.MAX_REQUESTS_PER_HOUR || 60) } = {}) {
  const configured = Boolean(apiKey) && !/^(YOUR_|BURAYA|AIza\.\.\.)/i.test(apiKey);
  const selectedModel = model.replace(/^models\//, '');
  const maxRequests = Number.isInteger(hourlyLimit) && hourlyLimit > 0 ? hourlyLimit : 60;
  let windowStart = Date.now(), used = 0, inFlight = 0;
  let aiState = configured ? 'configured' : 'missing_key';
  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cache-Control', 'no-store');
    const json = (status, data) => { res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify(data)); };
    try {
      const pathname = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'GET' && ['/', '/index.html'].includes(pathname)) {
        res.writeHead(200, {'Content-Type':'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});
        return res.end(html);
      }
      if (req.method === 'GET' && pathname === '/api/health') return json(200, { ok:true, ai:aiState, model:selectedModel });
      if (pathname !== '/api/chat') return json(404, {error:'Sayfa bulunamadı.'});
      if (req.method !== 'POST') { res.setHeader('Allow','POST'); return json(405,{error:'POST kullan.'}); }
      // Browser requests must originate from the app itself. No permissive CORS.
      const origin = req.headers.origin;
      if (origin) {
        const expected = new URL(origin);
        if (!['http:','https:'].includes(expected.protocol) || expected.host !== req.headers.host) throw new HttpError(403,'Bu kaynaktan istek kabul edilmiyor.');
      }
      if (!configured) throw new HttpError(503,'Gemini API anahtarı tanımlanmamış. Render Environment bölümünü kontrol et.');
      if (!/^[a-zA-Z0-9._-]+$/.test(selectedModel)) throw new HttpError(503,'Gemini model adı geçersiz.');
      const body = await readJson(req);
      const message = typeof body?.message === 'string' ? body.message.trim() : '';
      if (!message || message.length > 2000) throw new HttpError(400,'Mesaj 1–2000 karakter olmalı.');
      if (Date.now() - windowStart >= 3600000) { windowStart = Date.now(); used = 0; }
      if (used >= maxRequests || inFlight >= 3) throw new HttpError(429,'Demo kullanım sınırına ulaşıldı. Daha sonra tekrar dene.');
      used++; inFlight++;
      try {
        const today = new Intl.DateTimeFormat('tr-TR', {timeZone:'Europe/Istanbul', dateStyle:'full'}).format(new Date());
        const payload = {
          systemInstruction: {parts:[{text: `${instruction}\nTürkiye'de bugün: ${today}.`}]},
          contents: [...cleanHistory(body.history), {role:'user', parts:[{text:message}]}],
          generationConfig: {temperature:0.4, maxOutputTokens:2048}
        };
        const response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${selectedModel}:generateContent`, {
          method:'POST', headers:{'Content-Type':'application/json','x-goog-api-key':apiKey},
          body:JSON.stringify(payload), signal:AbortSignal.timeout(45000)
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          aiState = 'error';
          console.error('Gemini HTTP status:', response.status);
          if (response.status === 429) throw new HttpError(429,'Gemini kullanım kotası doldu. AI Studio kotanı kontrol et.');
          if ([401,403].includes(response.status) || data.error?.details?.some(d => d.reason === 'API_KEY_INVALID')) throw new HttpError(503,'Gemini anahtarı geçersiz veya yetkisiz. Yeni anahtar oluşturup Render ayarına ekle.');
          if (response.status === 404) throw new HttpError(503,'Gemini modeli kullanılamıyor. GEMINI_MODEL ayarını kontrol et.');
          throw new HttpError(502,'Gemini isteği başarısız oldu. Sunucu kayıtlarını ve model ayarını kontrol et.');
        }
        const reply = data.candidates?.[0]?.content?.parts?.filter(p => !p.thought && typeof p.text === 'string').map(p => p.text).join('\n').trim();
        if (!reply) throw new HttpError(502,'Gemini metin yanıtı üretmedi. İsteğini farklı biçimde yaz.');
        aiState = 'connected';
        return json(200,{reply, model:selectedModel});
      } catch (err) {
        if (err instanceof HttpError) throw err;
        aiState = 'error';
        console.error('Gemini request failed:', err.name);
        throw new HttpError(502,'Gemini bağlantısı kurulamadı veya zaman aşımına uğradı. Tekrar dene.');
      } finally { inFlight--; }
    } catch (err) {
      return json(err instanceof HttpError ? err.status : 500, {error:err instanceof HttpError ? err.message : 'Sunucuda beklenmeyen bir hata oluştu.'});
    }
  });
  server.requestTimeout = 60000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3000);
  createApp().listen(port,'0.0.0.0', () => console.log(`RandevuAI listening on port ${port}`));
}
