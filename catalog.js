// Sample provider directory. These are demo businesses generated for the prototype,
// not real companies. Replace with a real provider source (e.g. Google Places) later.

export const normalize = s => String(s ?? '').toLocaleLowerCase('tr').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ı/g, 'i');

export const CITIES = {
  Istanbul: ['Kadıköy', 'Beşiktaş', 'Şişli', 'Üsküdar'],
  Ankara: ['Çankaya', 'Kızılay', 'Bahçelievler'],
  Izmir: ['Karşıyaka', 'Alsancak', 'Bornova']
};

const W = (s) => new RegExp(`(?<![a-z])(?:${s})`, 'i');
export const CATEGORIES = [
  { id: 'psychologist', name: 'Psychologist', duration: 50, price: 1500, labels: ['Mind Clinic', 'Counselling Centre'], match: W('psycholog|therap|counsel|psikolog|terapi') },
  { id: 'dentist', name: 'Dentist', duration: 30, price: 1000, labels: ['Dental Care', 'Smile Dental'], match: W('dentist|dental|tooth|teeth|dis hekim|disci|dis agri') },
  { id: 'veterinarian', name: 'Veterinarian', duration: 30, price: 800, labels: ['Pet Clinic', 'Animal Hospital'], match: W('vet|pets?(?![a-z])|dogs?(?![a-z])|cats?(?![a-z])|puppy|kitten|kopek|kedi') },
  { id: 'doctor', name: 'Doctor', duration: 20, price: 900, labels: ['Family Practice', 'Health Clinic'], match: W('doctor|physician|gp(?![a-z])|check-?up|doktor|hekim|muayene') },
  { id: 'barber', name: 'Barber', duration: 30, price: 400, labels: ['Barber Studio', 'Classic Cuts'], match: W('barber|beard|shave|berber|tiras|sakal') },
  { id: 'hair-salon', name: 'Hair Salon', duration: 60, price: 800, labels: ['Hair Atelier', 'Hair Lounge'], match: W('hair|kuafor|sac') },
  { id: 'beauty-salon', name: 'Beauty Salon', duration: 45, price: 700, labels: ['Beauty Room', 'Skin & Nails'], match: W('beauty|nail|manicure|pedicure|facial|wax|guzellik|manikur|cilt') },
  { id: 'massage-spa', name: 'Massage & Spa', duration: 60, price: 1200, labels: ['Spa House', 'Wellness Spa'], match: W('massage|spa(?![a-z])|masaj|hamam|wellness') },
  { id: 'auto-service', name: 'Auto Service', duration: 60, price: 1500, labels: ['Auto Care', 'Car Service'], match: W('cars?(?![a-z])|auto|mechanic|tyre|tire|oil change|oto(?![a-z])|araba|arac|tamirci|lastik') },
  { id: 'fitness', name: 'Sports & Fitness', duration: 60, price: 500, labels: ['Fitness Club', 'PT Studio'], match: W('gym|fitness|trainer|yoga|pilates|sports?(?![a-z])|spor') },
  { id: 'other', name: 'Other Services', duration: 60, price: 600, labels: ['Service Point', 'Home Services'], match: W('cleaning|tailor|photograph|plumber|electrician|temizlik|terzi|tesisat') }
];

export function findCategory(text) {
  const t = normalize(text);
  if (!t) return null;
  return CATEGORIES.find(c => c.id === t || normalize(c.name) === t) || CATEGORIES.find(c => c.match.test(t)) || null;
}

export function findCity(text) {
  const t = normalize(text);
  for (const [city, districts] of Object.entries(CITIES)) {
    if (new RegExp(`(?<![a-z])${normalize(city)}`).test(t)) return { city, district: null };
    for (const d of districts) if (new RegExp(`(?<![a-z])${normalize(d)}`).test(t)) return { city, district: d };
  }
  return null;
}

function hash(s) { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return h >>> 0; }

const LATE = new Set(['barber', 'fitness', 'massage-spa', 'hair-salon', 'beauty-salon']);
function hoursFor(cat, h) {
  // index 0 = Sunday ... 6 = Saturday, values [open, close] in minutes or null (closed)
  const open = cat.id === 'fitness' ? 7 * 60 : (h % 2 ? 9 * 60 : 10 * 60);
  const close = cat.id === 'fitness' ? 22 * 60 : LATE.has(cat.id) ? 20 * 60 : (h % 2 ? 18 * 60 : 19 * 60);
  const sat = cat.id === 'psychologist' ? null : [10 * 60, 16 * 60];
  const sun = LATE.has(cat.id) && h % 3 === 0 ? [11 * 60, 17 * 60] : null;
  return [sun, [open, close], [open, close], [open, close], [open, close], [open, close], sat];
}

export const BUSINESSES = CATEGORIES.flatMap(cat => Object.entries(CITIES).flatMap(([city, districts]) =>
  cat.labels.map((label, i) => {
    const h = hash(`${cat.id}|${city}|${i}`);
    const district = districts[(h >>> 3) % districts.length];
    return {
      id: `${cat.id}-${normalize(city)}-${i + 1}`,
      name: `${district} ${label}`,
      category: cat.id, categoryName: cat.name, city, district,
      rating: Math.round((4.2 + (h % 8) / 10) * 10) / 10,
      priceFrom: cat.price + (h % 4) * 100,
      duration: cat.duration,
      hours: hoursFor(cat, h),
      sample: true
    };
  })));

export const getBusiness = id => BUSINESSES.find(b => b.id === id) || null;
