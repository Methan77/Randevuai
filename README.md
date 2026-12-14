# RandevuAI

An English-language appointment assistant powered by Google Gemini. Users describe what they need ("a barber in Kadıköy tomorrow after 5 pm", Turkish works too), see real free time slots, and book in one click.

## Features

- **Request analysis** – service, city/district, date and time are extracted from the conversation (Gemini, plus a built-in rule-based parser for English and Turkish).
- **Provider directory** – 66 *sample* providers across 11 categories in Istanbul, Ankara and Izmir (`catalog.js`). These are demo businesses, not real companies.
- **Live availability** – slots are computed from opening hours, appointment length, the current time in Türkiye and existing bookings (`scheduling.js`).
- **Automatic booking** – book from a slot card, or let the AI book via Gemini function calling (`search_availability`, `create_booking`) after the user confirms. Double booking is prevented.
- **Database** – bookings are stored in a JSON file (`store.js`, `DATA_FILE`). Cancel with the private token kept in the browser.
- **Calendar** – "Add to Google Calendar" link and a downloadable `.ics` file (Apple Calendar, Outlook).
- **WhatsApp** – share the booking summary via a `wa.me` link.
- **Graceful fallback** – if the AI key is missing, the quota is hit or Gemini fails, the basic assistant keeps working.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Status |
| GET | `/api/catalog` | Categories and cities |
| GET | `/api/availability?category=&city=&date=&time=&timeMode=` | Providers with free slots |
| GET | `/api/businesses/:id/slots?date=` | Slots for one provider |
| POST | `/api/bookings` | `{businessId,date,time,customerName,note?}` → booking + cancelToken |
| GET | `/api/bookings/:id` · `/api/bookings/:id/calendar.ics` | Booking details / calendar file |
| POST | `/api/bookings/:id/cancel` | `{token}` |
| POST | `/api/chat` | `{message,history}` → reply, options, booking |

## Deploy to Render

1. Connect the repository as a **Web Service** (Node, `npm ci`, `npm start`).
2. Set `GEMINI_API_KEY`; optionally `GEMINI_MODEL` (default `gemini-2.5-flash`).
3. Render's free plan has an ephemeral disk: bookings are lost on restart/redeploy. Attach a persistent disk and point `DATA_FILE` to it (e.g. `/var/data/bookings.json`) to keep them.

## Run locally

Node.js 22+. Copy `.env.example` to `.env`, then `npm ci && npm start` and open http://localhost:3000. `npm test` runs the test suite (Gemini is mocked).

## Not included yet

Real business listings (needs e.g. Google Places API), syncing with providers' own calendars (Google Calendar OAuth), and automated WhatsApp messages (WhatsApp Business API) need external accounts and keys.

## Privacy

Never commit `.env` or API keys. Messages go to Google Gemini; do not enter sensitive information. Bookings store only a name and an optional note.
