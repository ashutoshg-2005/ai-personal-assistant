<div align="center">

<img src="logo.svg" alt="Personal AI Assistant logo" width="128" height="128" />

# Personal AI Assistant

### My own AI assistant that I text on Telegram

It searches the web, runs code on a computer of its own, checks my Google Calendar, books meetings after I approve them and reminds me of things later.

</div>

This is a personal project that runs entirely on free tiers: Gemini's free API, Trigger.dev, Neon, Vercel Hobby, Daytona and Firecrawl free credits. Only the Google accounts I list can use it.

## What it can do

- **Chat on Telegram** (iMessage through Linq also works, without the calendar buttons)
- **Search and read the web** with Firecrawl: search, scrape pages, pull structured data from listings and travel sites
- **Use a Linux sandbox** (Daytona) with a shell and files that persist between chats; send it a PDF or photo and it can send files and screenshots back
- **Read your Google Calendar** and find free times
- **Add events with invites**, but only after you tap **Approve** on the exact details it shows you
- **Set reminders** ("remind me in 2 hours to call mom") that message you at that time
- **Show its work live**: a "Working on it" message lists each step while it runs, with a typing indicator
- **Answer only the latest message**: messages older than two minutes that were never answered are skipped, so a backlog doesn't replay
- **Sign in once**: the first message gets a Google sign-in link; only emails in `ALLOWED_EMAILS` can create an account

## Stack

| Piece | Role |
| --- | --- |
| [Trigger.dev](https://trigger.dev) | Runs the chat agent per channel, account linking and delayed reminders |
| [Gemini API](https://ai.google.dev) | The model (`gemini-3.5-flash-lite` by default, minimal thinking for fast replies) |
| [Better Auth](https://www.better-auth.com) | Google sign-in through an OAuth device flow; keeps and refreshes Google tokens for the calendar |
| [Neon](https://neon.tech) | Postgres for users, sessions and linked chats |
| [Vercel](https://vercel.com) | Hosts the Hono server that receives the webhooks |
| [Firecrawl](https://firecrawl.dev) | Web search and scraping |
| [Daytona](https://daytona.io) | One sandbox per user |
| [Sentry](https://sentry.io) | Optional errors and traces |

Also Hono, AI SDK 7, Drizzle ORM and the Telegram Bot API.

## How it works

```mermaid
flowchart LR
    U([You]) --> TG[Telegram]
    TG -- webhook --> APP

    subgraph Vercel
        APP[Hono server<br/>verify, gate & Better Auth]
    end

    APP -- linked accounts --> DB[(Neon Postgres)]
    APP -- forward message --> AGENT
    APP -- unlinked user --> LINK

    subgraph Trigger.dev
        AGENT[chat agent]
        LINK[link-channel-account]
        REM[deliver-reminder]
    end

    LINK -- device flow --> APP
    APP -- sign in --> GOOGLE[Google]

    AGENT -- model --> GEMINI[Gemini]
    AGENT -- search & scrape --> FC[Firecrawl]
    AGENT -- shell & files --> SANDBOX[Daytona]
    AGENT -- events --> CAL[Google Calendar]
    AGENT -- schedule --> REM
    REM -- wake up --> AGENT
    AGENT -- reply & buttons --> TG
```

1. Telegram sends each message (and each button tap) to the Hono server (`src/telegram-webhook.ts`). It checks the webhook secret, ignores group chats and runs the sender through the gate (`src/channel-gate.ts`).
2. An unknown sender gets a sign-in link from `link-channel-account` (`src/trigger/link-account.ts`, `/device` page in `src/device-page.ts`, auth in `src/auth.ts`). Linked users go to the agent.
3. Each turn (`src/trigger/channel-agent.ts`) streams a reply with the web tools, the sandbox tools, the calendar tools (`src/trigger/calendar-tools.ts`) and the reminder tool (`src/trigger/reminders.ts`).
4. To add an event the agent calls `proposeCalendarEvent`, which has no code behind it: the turn pauses and Telegram shows Approve / Cancel. Only after Approve does `createApprovedCalendarEvent` insert the event, using the details from the approved proposal, never from the model's own text.
5. A reminder is a delayed Trigger.dev run that wakes the same chat at the chosen time.

## Using the bot

The live bot is **Personal Ai assistant** on Telegram: [@lummen_runner_bot](https://t.me/lummen_runner_bot). It's private: only the Google accounts in `ALLOWED_EMAILS` can sign in, so anyone else just gets a sign-in link that won't let them through. To have your own, deploy a copy with the steps below.

1. Open a private chat with the bot and send any message.
2. It replies with a sign-in link. Open it, sign in with Google, allow calendar access and tap **Approve**.
3. Chat normally. Some things to try:
   - "What are the best-rated ramen places near Dubai Marina?"
   - "Download this page as a PDF and send it to me: https://..."
   - "What's on my calendar tomorrow?"
   - "Set up a call with alex@example.com on Friday at 4pm for 30 minutes" (it shows the details with **Approve** / **Cancel**; nothing is added until you approve)
   - "Remind me in 2 hours to call mom"

If the bot says calendar access isn't connected, open the link it sends (`/device/google`), sign in again and allow calendar access.

## Run your own copy

### What you need

All of these have a free tier that is enough for personal use:

| Service | What to get |
| --- | --- |
| [Telegram @BotFather](https://t.me/BotFather) | `/newbot` gives you the bot token |
| [Google AI Studio](https://aistudio.google.com/apikey) | A Gemini API key |
| [Google Cloud console](https://console.cloud.google.com) | An OAuth client for sign-in and the calendar (steps below) |
| [Neon](https://neon.tech) | A Postgres database: the pooled and the direct connection strings |
| [Trigger.dev](https://trigger.dev) | A project: its ref (`proj_...`) and the dev and prod secret keys |
| [Daytona](https://daytona.io) | An API key |
| [Firecrawl](https://firecrawl.dev) | An API key |
| [Vercel](https://vercel.com) | A Hobby account, for the deployed server |
| [ngrok](https://ngrok.com) or cloudflared | A public URL for local development |

Plus Node.js 20.12 or newer. [Linq](https://linqapp.com) (iMessage) and [Sentry](https://sentry.io) are optional.

### 1. Clone and install

```bash
git clone https://github.com/ashutoshg-2005/ai-personal-assistant.git
cd ai-personal-assistant
npm install
```

### 2. Set up Google sign-in and the calendar

In the [Google Cloud console](https://console.cloud.google.com), in one project:

1. **APIs & Services → Library**: enable the **Google Calendar API**.
2. **Google Auth Platform → Branding / Audience**: create the consent screen as **External**, leave it in **Testing**, and add every Google account that will use the bot under **Test users**. Without this Google shows "Access blocked" for the calendar permission.
3. **Data access**: add the scope `https://www.googleapis.com/auth/calendar.events`.
4. **Clients → Create client → Web application**. Add these **Authorised redirect URIs**:
   - `http://localhost:3000/api/auth/callback/google`
   - `https://<your-ngrok-domain>/api/auth/callback/google`
   - `https://<your-vercel-domain>/api/auth/callback/google` (add it once you have the domain)
5. Copy the client ID and secret into `.env`.

### 3. Create the Trigger.dev webhook endpoints

The `telegram` and `linq` webhook endpoints are declared in the code, so they appear in the Trigger.dev dashboard under **Webhooks** after the first `npx trigger.dev@4.8.3 dev` (development) or `deploy` (production). For each environment:

1. Open the **telegram** endpoint and copy its URL into `TRIGGER_TELEGRAM_WEBHOOK_URL`.
2. Its signing secret starts as "Needs secret": generate one there and copy it into `TRIGGER_TELEGRAM_WEBHOOK_SECRET`.
3. Do the same for **linq** only if you use iMessage.

Development and production have different endpoint URLs and secrets.

### 4. Create `.env`

```bash
# Better Auth: a random secret (openssl rand -base64 32) and the server's public URL
# (your ngrok URL locally, your Vercel domain in production)
BETTER_AUTH_SECRET=
BETTER_AUTH_URL=

# Google OAuth client from step 2
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=

# Comma-separated Google emails allowed to sign up. Empty = nobody
ALLOWED_EMAILS=

# Neon: pooled string for the app, direct string for drizzle-kit
DATABASE_URL=
DATABASE_URL_UNPOOLED=

# Gemini API key (free tier). Optional: GEMINI_MODEL (default gemini-3.5-flash-lite)
# and GEMINI_THINKING (minimal, low, medium or high; default minimal, the fastest)
GOOGLE_GENERATIVE_AI_API_KEY=
GEMINI_MODEL=
GEMINI_THINKING=

# Trigger.dev: the DEVELOPMENT secret key and the project ref
TRIGGER_SECRET_KEY=
TRIGGER_PROJECT_REF=

# Telegram: the bot token, and any random string you choose (Telegram -> server)
TELEGRAM_BOT_TOKEN=
TELEGRAM_WEBHOOK_SECRET=

# Trigger.dev webhook endpoints from step 3 (development values)
TRIGGER_TELEGRAM_WEBHOOK_URL=
TRIGGER_TELEGRAM_WEBHOOK_SECRET=
TRIGGER_LINQ_WEBHOOK_URL=
TRIGGER_LINQ_WEBHOOK_SECRET=

# Linq (iMessage): optional
LINQ_API_V3_API_KEY=
LINQ_WEBHOOK_SECRET=

# Daytona and Firecrawl
DAYTONA_API_KEY=
FIRECRAWL_API_KEY=

# Sentry: optional. Without a DSN nothing is reported. The other three
# upload the task source maps on deploy
SENTRY_DSN=
TRIGGER_SENTRY_DSN=
SENTRY_ORG=
SENTRY_PROJECT=
SENTRY_AUTH_TOKEN=
```

### 5. Create the tables and run locally

```bash
npm run db:push                               # create the tables (no migrations)
npm run dev                                   # terminal 1: server on http://localhost:3000
npx trigger.dev@4.8.3 dev --env-file .env     # terminal 2: the tasks
ngrok http 3000 --url=<your-ngrok-domain>     # terminal 3: public URL
```

### 6. Point Telegram at your server

```bash
curl "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
  -d "url=https://<your-ngrok-domain>/telegram/webhook" \
  -d "secret_token=$TELEGRAM_WEBHOOK_SECRET" \
  -d 'allowed_updates=["message","callback_query"]'
```

`callback_query` delivers the taps on the **Approve** / **Cancel** buttons. Check it with `https://api.telegram.org/bot<token>/getWebhookInfo`.

For iMessage, set `https://<your-ngrok-domain>/linq/webhook` as the `message.received` webhook in Linq.

Now message your bot and follow [Using the bot](#using-the-bot).

## Deploy

The tasks run on Trigger.dev and the server on Vercel.

**1. Deploy the tasks**

```bash
npx trigger.dev@4.8.3 deploy --env-file .env
```

**2. Add the tasks' production variables** in Trigger.dev → your project → **Production → Environment Variables**:

```bash
DATABASE_URL=
BETTER_AUTH_URL=          # https://<your-vercel-domain>
BETTER_AUTH_SECRET=       # same as Vercel: the calendar tools refresh Google tokens through Better Auth
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_GENERATIVE_AI_API_KEY=
GEMINI_MODEL=             # optional
TELEGRAM_BOT_TOKEN=
DAYTONA_API_KEY=
FIRECRAWL_API_KEY=

# Optional, only if you use iMessage or Sentry
LINQ_API_V3_API_KEY=
TRIGGER_SENTRY_DSN=
```

Then set up the **production** webhook endpoints as in step 3.

**3. Deploy the server to Vercel**

```bash
npx vercel link
npx vercel env add <NAME> production   # once per variable
npx vercel --prod
```

Add every variable from `.env` except `DATABASE_URL_UNPOOLED`, with these production values:

- `BETTER_AUTH_URL`: your Vercel domain
- `TRIGGER_SECRET_KEY`: the Trigger.dev **production** secret key (`tr_prod_...`), never the dev one
- `TRIGGER_TELEGRAM_WEBHOOK_URL` / `_SECRET`: from the production `telegram` endpoint

Add `https://<your-vercel-domain>/api/auth/callback/google` to the Google OAuth client. Once the repo is connected to Vercel, every push to `main` redeploys the server; the tasks still deploy with `npx trigger.dev@4.8.3 deploy`.

**4. Point Telegram at Vercel**

Run the `setWebhook` call from step 6 with `url=https://<your-vercel-domain>/telegram/webhook`. Your local setup stops receiving messages until you point it back at ngrok.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| No reply at all | `getWebhookInfo` shows the last error. Check the webhook URL, `TELEGRAM_WEBHOOK_SECRET`, and that the Trigger.dev endpoint secret matches `TRIGGER_TELEGRAM_WEBHOOK_SECRET` |
| "Sorry, something went wrong" | Read the failed run in the Trigger.dev dashboard. A 503 from Gemini means the model is overloaded: set `GEMINI_MODEL` to another model |
| "Access blocked" when signing in | Add the account as a **Test user** on the Google consent screen |
| Calendar "isn't connected" | Open `/device/google`, sign in again and allow calendar access |
| Production replies don't arrive | `TRIGGER_SECRET_KEY` on Vercel must be the production key, and the production tasks need their own env vars |
| Slow replies | Keep `GEMINI_THINKING=minimal` and a flash-lite model |
