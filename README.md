# RandevuAI

An English-language appointment planning prototype powered by Google Gemini. It collects service, location and time preferences through conversation. It does not access live availability or book appointments.

## Deploy to Render

1. Upload the extracted project files to the root of your GitHub repository.
2. In Render, create a **Web Service** connected to the repository (`main` branch).
3. Runtime: Node; build command: `npm ci`; start command: `npm start`.
4. Set `GEMINI_API_KEY` to a new Google AI Studio API key. Optional: set `GEMINI_MODEL` to an available model (default: `gemini-4-hydrogen`).
5. Deploy and open the Render URL. GitHub Pages cannot run the Node.js backend.

## Run locally

Node.js 22 is required. Copy `.env.example` to `.env`, enter your API key, then run:

```sh
npm ci
npm start
```

Open http://localhost:3000. Run `npm test` for automated tests with mocked Gemini responses.

## Privacy and limitations

Never commit `.env` or API keys. Messages are sent to Google Gemini; do not enter sensitive information. API usage and hosting are subject to provider limits and pricing. No real bookings are made. Live AI requires a valid key and available model quota.
