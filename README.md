# RandevuAI v2 — Gemini destekli randevu planlama

Orijinal HTML tasarımı korunmuş, backend sadeleştirilmiş akademik demo. Node.js 22'nin yerleşik HTTP ve fetch özellikleri kullanılır; ek npm bağımlılığı yoktur. Gerçek Gemini cevabı sunucu üzerinden alınır. Gerçek işletme araması, müsaitlik ve rezervasyon veritabanı, hesap girişi ve kalıcı randevu kaydı bu sürümde yoktur.

## GitHub + Render (önerilen)

1. ZIP dosyasını çıkar. İçindeki dosyaları **Methan77/Randevuai** deposunun ana dizinine yükle (eski aynı adlı dosyaların yerine). ZIP/RAR dosyasını değil, dosyaların kendilerini yükle. `.env` veya eski API anahtarlarını yükleme. `index_en.html` eski sürümse kaldırabilirsin.
2. https://aistudio.google.com/apikey üzerinden yeni Gemini API anahtarı oluştur. Eski arşivdeki anahtarları iptal et. API anahtarının ücret/kota durumunu AI Studio'da kontrol et.
3. https://dashboard.render.com/ sayfasında GitHub ile giriş yap. New > Web Service > GitHub deposu Randevuai. Static Site seçme.
4. Ayarlar: Name `randevuai` (veya müsait ad), Runtime `Node`, Branch `main`, Root Directory boş, Build Command `npm ci`, Start Command `npm start`, Instance Type `Free`. Health Check Path `/api/health` (Advanced kısmı, isteğe bağlı).
5. Environment Variables: `GEMINI_API_KEY` = yeni anahtar; `GEMINI_MODEL` = `gemini-4-hydrogen`. İsteğe bağlı `MAX_REQUESTS_PER_HOUR` = `60`. PORT'u Render otomatik verir. `render.yaml` alternatif olarak Blueprint kurulumuna da hazırdır; manuel yöntemde ekstra işlem gerektirmez.
6. Deploy Web Service. Başarılı deploy sonrasında Render'ın verdiği `https://...onrender.com` adresini aç. **GitHub Pages adresini değil** Render adresini kullan. Pages kapatılabilir.
7. `/api/health` sunucunun durumunu ve anahtarın yapılandırılıp yapılandırılmadığını gösterir; yalnızca başarılı gerçek sohbet isteği sonrası `connected` olur. Sohbete örneğin “Kadıköy'de cuma günü berber randevusu planlamak istiyorum” yaz.

## Bilgisayarda çalıştırma

Node.js 22 kur. Terminali proje klasöründe aç. Windows PowerShell:

```powershell
Copy-Item .env.example .env
notepad .env
npm ci
npm start
```

`.env` dosyasına yeni Gemini anahtarını yaz ve kaydet. Tarayıcı: http://localhost:3000. HTML dosyasına çift tıklamak backend'i çalıştırmaz.

## Test ve güvenlik

`npm test` komutu sahte Gemini yanıtıyla HTTP ve hata senaryolarını test eder; gerçek Google çağrısı veya ücret doğurmaz. Canlı Google erişimi API anahtarı ve hesabın model/kota uygunluğuna bağlıdır. Modeli değiştirmek için `GEMINI_MODEL` ortam değişkenini kullan. Sadece HTML dosyası HTTP üzerinden sunulur; sunucu dosyaları ve .env sunulmaz. Sohbet geçmişi tarayıcı belleğinde tutulur, yeniden yüklemede silinir, mesajlar Google Gemini'ye gönderilir. Ücretsiz katmanda Google'ın veri işleme koşullarını kontrol et; gerçek kişi/sağlık bilgisi girilmemelidir.

Demo kullanım sınırı tüm sunucu için varsayılan 60 Gemini isteği/saat ve aynı anda 3 istek; süreç yeniden başlarsa sıfırlanır. Bu bir üretim güvenliği/ücret garantisi değildir. Ücretsiz Render uykuya geçebilir; Gemini kotası ayrı uygulanır. Üretim için kimlik doğrulama, daha güçlü kotalar, veritabanı, gizlilik ve rezervasyon entegrasyonu gerekir.
