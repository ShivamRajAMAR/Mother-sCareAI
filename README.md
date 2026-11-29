# MothersCare Voice

A mobile-first, installable PWA prototype for a student to ask for help by voice, hear a linked parent's saved care plan, and confirm a dose. It includes a parent dashboard, encrypted local persistence, a seeded demo family, and configurable WhatsApp delivery.

> **Safety and scope:** This demo only reads back parent-entered instructions. It does not diagnose, prescribe, or replace a doctor. The seeded Paracetamol plan is sample data, not a recommendation. Do not use this demo for real medical decisions. Phone/OTP authentication, real account linking/consent, and production-grade authorization still need to be added before deployment.

## Run locally

Requirements: Node.js 22.13+ (Node 24 recommended; the API uses Node's built-in SQLite module).

```bash
npm install
Copy-Item .env.example .env
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). The API runs at `http://localhost:8787`. On first start it creates `data/motherscare.sqlite` and seeds:

- Parent: Meera Sharma (`+91 98765 43210`)
- Student: Aarav Sharma (`+91 98765 12345`)
- Invite code: `CARE-4829`
- Fever plan: Paracetamol 500 mg, every 6 hours after food, maximum 4 doses per 24 hours, for 3 days

Use the **Student view / Parent view** switch in the top-right to try both sides. In the parent view, edit the plan and the personal note; return to the student view to ask for the plan or confirm a dose. Without WhatsApp credentials, notifications are clearly marked as demo alerts in the parent dashboard.

## Deploying to Vercel

The `api/index.ts` function serves the Express API alongside the Vite frontend, and `vercel.json` routes `/api/*` requests to it. Use a Node.js 22.13+ runtime and configure a unique `DATA_ENCRYPTION_KEY` in the Vercel project's environment variables before using the deployment. The serverless demo database is stored under `/tmp`, which is temporary and may be reset between function instances or deployments. Do not use this deployment for real personal or medical data; use a durable database and production-grade authorization before any real use.

## Environment

Copy `.env.example` to `.env`. Never commit `.env` or use the development encryption key for personal data.

| Variable | Purpose |
| --- | --- |
| `PORT` | API port (default `8787`) |
| `DATABASE_PATH` | SQLite database file (default `./data/motherscare.sqlite`) |
| `DATA_ENCRYPTION_KEY` | Secret used to derive the AES-256-GCM key for health data; required in production |
| `LLM_API_URL`, `LLM_API_KEY`, `LLM_MODEL` | Optional OpenAI-compatible intent-classification endpoint |
| `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN` | WhatsApp Business Cloud API credentials |
| `WHATSAPP_RECIPIENT_PHONE` | Optional verified WhatsApp recipient; otherwise the demo parent's phone is used |
| `WHATSAPP_GRAPH_VERSION` | Graph API version (default `v23.0`) |
| `APP_ORIGIN` | Allowed API origin (default `http://localhost:5173`) |

Keep the LLM variables unset to classify Hindi, Hinglish, and English commands locally. If configured, recognized text is sent to that endpoint for intent classification; its prompt permits only the six supported intent labels and no medical advice. Provider privacy and retention policies then apply.

WhatsApp Cloud API delivery requires a configured sender, access token, and recipient that is opted in and permitted by Meta's template/session rules. Delivery failures are shown in the parent dashboard; missing credentials produce demo alerts, not a false “sent” status.

## Voice

- **Browser voice** uses the Web Speech API when available. Browser support and microphone permission vary; typing remains available.
- **Wispr Flow** has no official SDK/API wired into this prototype. The adapter focuses ordinary text fields so Wispr Flow's system-wide dictation can insert text without a custom input blocker. In Wispr mode, dictate into the focused field and tap Send.
- Parent message dictation has a browser microphone button; medicine fields can use system dictation or normal text input.
- Replies use browser speech synthesis. Language options are English (India), Hindi, and Hinglish; voices available depend on the device.

## PWA, offline use, and privacy

The service worker precaches the app shell. The latest bootstrap (including the care plan) is additionally AES-GCM encrypted with a per-browser key before it is saved to local storage, so the student can still read the cached plan when the API is unreachable. Offline dose confirmations and alerts are not recorded or represented as delivered. Local browser storage is not protection against a compromised browser or device.

On the server, care plans, medicine and schedule details, dose logs, symptom reports, reminders, and notification text are encrypted with AES-256-GCM in SQLite. User names and phone numbers needed for the demo remain plaintext. Protect the database and back up the encryption key securely. Deleting demo data in Settings removes the local linked demo account and its records; because this is a seeded demo, restart the API to recreate the sample account.

## Safety behavior

- Medicine responses come only from the linked saved plan. Allergy and never-take entries are checked before reading or logging a medicine.
- Dose confirmation enforces the saved per-medicine minimum interval, rolling 24-hour maximum, and duration measured from the first logged dose.
- Red-flag phrases (including fever of at least 103°F, breathing difficulty, chest pain, fainting, blood, severe vomiting, and lasting symptoms) create an urgent parent alert and show call shortcuts. India emergency number 112 is provided.
- No-plan reports alert the parent without making up a medicine or dosage.
- A background check marks a dose missed after the due time plus a 30-minute grace period. “Remind me later” schedules a 30-minute reminder, surfaced in the PWA while it is open or next time it connects.
- Every screen includes a clear reminder that parent guidance is not medical advice.

These are demo guardrails, not a substitute for clinical or security review. Intent matching is not a validated clinical triage system; contact a clinician or emergency services for urgent symptoms.

## API and implementation

- React + TypeScript + Vite, Tailwind CSS, Framer Motion, Lucide icons, and `vite-plugin-pwa`
- Express API with Node's built-in SQLite and AES-GCM encryption
- Core routes: `GET /api/bootstrap`, `PUT /api/care-plan`, `POST /api/intent`, `POST /api/symptoms`, `POST /api/doses/confirm`, `POST /api/doses/snooze`, `GET /api/reminders/pending`, `PUT /api/voice-settings`, `DELETE /api/data`
- `npm run build` type-checks the frontend and API and creates the PWA build; `npm run lint` runs Oxlint.

## Replacing the Wispr Flow adapter

Implement `VoiceInputAdapter` in `src/App.tsx` with Wispr Flow's official SDK/API when one is available. Replace `WisprFlowAdapter.start()` with the SDK's capture subscription and send its finalized transcript to the existing `sayCommand()` handler. Keep text fields usable, retain `WebSpeechAdapter` as a fallback, and store any SDK key in an authenticated server-side integration—not in frontend environment variables. No Wispr credentials are needed for the current system-dictation adapter.

## Production work still required

This prototype intentionally ships with a single seeded family and no real authentication. Before any real use, add phone/OTP authentication, per-user authorization and consent-based account linking, secure session management, production Postgres or managed database, parent-configurable notification preferences/quiet hours, delivery templates and verified recipient management, clinical validation, and an independent privacy/security review.
