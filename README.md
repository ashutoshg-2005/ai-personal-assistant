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
2. An unknown sender gets a sign-in link from `link-channel-account` (`src/trigger/link-account.ts`, `/device` page in `src/device-page.tsx`, auth in `src/auth.ts`). Linked users go to the agent.
3. Each turn (`src/trigger/channel-agent.ts`) streams a reply with the web tools, the sandbox tools, the calendar tools (`src/trigger/calendar-tools.ts`) and the reminder tool (`src/trigger/reminders.ts`).
4. To add an event the agent calls `proposeCalendarEvent`, which has no code behind it: the turn pauses and Telegram shows Approve / Cancel. Only after Approve does `createApprovedCalendarEvent` insert the event, using the details from the approved proposal, never from the model's own text.
5. A reminder is a delayed Trigger.dev run that wakes the same chat at the chosen time.

## Getting started

You need Node.js 20.12+ and an account with [Neon](https://neon.tech), [Trigger.dev](https://trigger.dev), [Daytona](https://daytona.io) and [Firecrawl](https://firecrawl.dev), a Google OAuth client, plus a Telegram bot from [@BotFather](https://t.me/BotFather). [Linq](https://linqapp.com) (for iMessage) and [Sentry](https://sentry.io) are optional.

**1. Clone and install**

```bash
git clone https://github.com/ashutoshg-2005/ai-personal-assistant.git
cd ai-personal-assistant
npm install
```

**2. Create `.env`**

```bash
# Better Auth: a random secret (openssl rand -base64 32) and the server's public URL
# (your ngrok URL locally, your Vercel domain in production)
BETTER_AUTH_SECRET=
BETTER_AUTH_URL=

# Google OAuth client (Web). Redirect URI: <BETTER_AUTH_URL>/api/auth/callback/google
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=

# Comma-separated Google emails allowed to sign up. Empty = nobody
ALLOWED_EMAILS=

# Neon: pooled string for the app, direct string for drizzle-kit
DATABASE_URL=
DATABASE_URL_UNPOOLED=

# Gemini API key from aistudio.google.com (free tier). Optional: GEMINI_MODEL (default gemini-3.5-flash-lite)
# and GEMINI_THINKING (minimal, low, medium or high; default minimal, the fastest)
GOOGLE_GENERATIVE_AI_API_KEY=
GEMINI_MODEL=
GEMINI_THINKING=

# Trigger.dev: the development key and the project ref
TRIGGER_SECRET_KEY=
TRIGGER_PROJECT_REF=

# Telegram: the bot token, and a secret you choose for Telegram -> server
TELEGRAM_BOT_TOKEN=
TELEGRAM_WEBHOOK_SECRET=

# Trigger.dev webhook endpoints: URL and generated secret of the
# `telegram` and `linq` endpoints, shown in the Trigger.dev dashboard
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

**3. Push the schema and run**

Use a fresh Neon database.

```bash
npm run db:push            # create the tables
npm run dev                # terminal 1: Hono server on http://localhost:3000
npx trigger.dev@4.8.3 dev  # terminal 2: Trigger.dev tasks
```

**4. Point Telegram at the server**

Telegram needs a public URL, so expose port 3000 with a tunnel like ngrok or cloudflared and register it:

```bash
curl "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
  -d "url=https://<your-tunnel>/telegram/webhook" \
  -d "secret_token=$TELEGRAM_WEBHOOK_SECRET" \
  -d 'allowed_updates=["message","callback_query"]'
```

`callback_query` delivers taps on the Approve and Cancel buttons the bot shows before adding a calendar event.

For iMessage, set `https://<your-tunnel>/linq/webhook` as the `message.received` webhook in Linq.

Send your bot a message, open the sign in link, sign in with Google, approve, and start chatting.

**5. Calendar (optional)**

Enable the Google Calendar API in the same Google Cloud project as your OAuth client. Sign-in asks for calendar access; a chat that was linked before can grant it at `/device/google`. The bot can then check your calendar, propose meetings (added only after you tap Approve, with invites emailed) and set reminders.

## Deployment

The tasks run on Trigger.dev and the server runs on Vercel. Deploy the tasks first, because the server needs the URLs of their webhook endpoints.

**1. Deploy the tasks to Trigger.dev**

```bash
npx trigger.dev@4.8.3 deploy
```

**2. Give the tasks their variables**

Add these to the production environment of your project in Trigger.dev:

```bash
DATABASE_URL=
BETTER_AUTH_URL=   # your Vercel domain
# Same values as on Vercel: the calendar tools refresh Google tokens through Better Auth
BETTER_AUTH_SECRET=
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_GENERATIVE_AI_API_KEY=
TELEGRAM_BOT_TOKEN=
DAYTONA_API_KEY=
FIRECRAWL_API_KEY=

# Optional, only if you use iMessage or Sentry
LINQ_API_V3_API_KEY=
TRIGGER_SENTRY_DSN=
```

**3. Deploy the server to Vercel**

```bash
npx vercel link
npx vercel env add <NAME> production   # once per variable from .env
npx vercel --prod
```

Add every variable from `.env` except `DATABASE_URL_UNPOOLED`, with `BETTER_AUTH_URL` set to the Vercel domain, and add that domain's `/api/auth/callback/google` to the Google OAuth client. Use your Trigger.dev **production** secret key for `TRIGGER_SECRET_KEY`, and take the `TRIGGER_*_WEBHOOK_*` values from the production `telegram` and `linq` endpoints in Trigger.dev.

**4. Register the production webhooks**

Run the `setWebhook` call from Getting started again with your Vercel domain, and update the webhook URL in Linq.

