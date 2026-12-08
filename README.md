<div align="center">

<img src="logo.svg" alt="Personal AI Assistant logo" width="128" height="128" />

# Personal AI Assistant

### The open source personal AI assistant you can text

Message it on Telegram or iMessage and it searches the web, works on a computer of its own and sends files back to you.

[![Watch the full tutorial on YouTube](https://img.shields.io/badge/Watch_the_full_tutorial-FF0000?style=for-the-badge&logo=youtube&logoColor=white)](https://www.youtube.com/watch?v=5B1FGk3CMyg)

[![Trigger.dev](https://img.shields.io/badge/Trigger.dev-121317?style=for-the-badge&labelColor=121317&color=41FF54)](https://cwa.run/trigger-2)
[![Greptile](https://img.shields.io/badge/Greptile-0B0B0B?style=for-the-badge)](https://cwa.run/greptile)
[![Neon](https://img.shields.io/badge/Neon-00E599?style=for-the-badge&logo=neon&logoColor=black)](https://cwa.run/neon-1)
[![Firecrawl](https://img.shields.io/badge/Firecrawl-FF4C00?style=for-the-badge)](https://cwa.run/firecrawl)
[![Better Auth](https://img.shields.io/badge/Better_Auth-000000?style=for-the-badge)](https://www.better-auth.com)
[![Sentry](https://img.shields.io/badge/Sentry-362D59?style=for-the-badge&logo=sentry&logoColor=white)](https://cwa.run/sentry)
[![Vercel](https://img.shields.io/badge/Vercel-000000?style=for-the-badge&logo=vercel&logoColor=white)](https://vercel.com)

</div>

An assistant works best when it lives where you already are. You text it the way you text a friend, and it texts back when the job is done.

This project is a working version of that idea. You chat with it over Telegram or iMessage, and behind each message is an agent with live web access and a Linux computer of its own. Sign in, a paid plan and error tracking are already set up, so you start from a working product and change whatever you like.

## Watch it being built

[![I Built a Personal AI Assistant You Can Text (Open Source)](https://img.youtube.com/vi/5B1FGk3CMyg/maxresdefault.jpg)](https://www.youtube.com/watch?v=5B1FGk3CMyg)

## Features

- Private chats on Telegram and iMessage, with the same agent behind both
- Live web search, page reading and structured data from marketplaces, travel sites and listings
- A Linux sandbox per user with a shell and files that stay between chats and platforms
- Send it a PDF, photo or document and it can send files and screenshots back
- The first message gets a sign in link, so every chat belongs to an account
- Only Google accounts listed in `ALLOWED_EMAILS` can sign up, so strangers can't spend your credits
- Each chat remembers the conversation without an extra database
- Long tasks run as background jobs with retries, up to 30 minutes per turn
- Errors, logs, traces and AI spans from the server and every agent run

## Built with

| Product                                      | What it does here                                                            |
| -------------------------------------------- | ---------------------------------------------------------------------------- |
| [**Trigger.dev**](https://cwa.run/trigger-2) | Runs the chat agent, the webhook endpoints it listens on and account linking |
| [**Greptile**](https://cwa.run/greptile)     | Reviews every change to the security critical code before it ships           |
| [**Neon**](https://cwa.run/neon-1)           | Serverless Postgres for linked accounts and auth sessions                   |
| [**Firecrawl**](https://cwa.run/firecrawl)   | Web search, page scraping and structured data sources for the agent          |
| [**Better Auth**](https://www.better-auth.com) | Google sign in through an OAuth device flow, hosted in the Hono server     |
| [**Sentry**](https://cwa.run/sentry)         | Errors, logs, traces and AI monitoring from the server and every task run    |
| [**Vercel**](https://vercel.com)             | Hosts the Hono server that receives the Telegram and iMessage webhooks       |
| [**Daytona**](https://cwa.run/daytona)       | One cloud sandbox per user with a shell and files                            |

Also uses Hono, AI SDK 7, Drizzle ORM, the Telegram Bot API and [Linq](https://linqapp.com) for iMessage.

## How it works

```mermaid
flowchart LR
    U([You]) --> TG[Telegram]
    U --> IM[iMessage via Linq]

    TG -- webhook --> APP
    IM -- webhook --> APP

    subgraph Vercel
        APP[Hono server<br/>verify, gate & Better Auth]
    end

    APP -- linked accounts --> DB[(Neon Postgres)]
    APP -- forward message --> AGENT

    subgraph Trigger.dev
        AGENT[chat agent<br/>per channel]
        LINK[link-channel-account]
    end

    APP -- unlinked user --> LINK
    LINK -- device flow --> APP
    APP -- sign in --> GOOGLE[Google]
    LINK --> DB

    AGENT -- model --> GEMINI[Gemini API free tier]
    AGENT -- search & scrape --> FC[Firecrawl]
    AGENT -- shell & files --> SANDBOX[Daytona sandbox]
    AGENT -- reply --> TG
    AGENT -- reply --> IM

    APP -. errors, traces, logs .-> SENTRY[Sentry]
    AGENT -. errors, logs, AI spans .-> SENTRY
```

Every message lands on the Hono server first (`src/telegram-webhook.ts`, `src/linq-webhook.ts`). It checks the secret or signature of the platform, ignores group chats and passes the sender through the channel gate (`src/channel-gate.ts`).

The gate decides who reaches the agent. An unknown sender starts the `link-channel-account` task (`src/trigger/link-account.ts`), which texts them a sign in link to the `/device` page (`src/device-page.tsx`, Better Auth in `src/auth.ts`) and saves the account once they approve it. Only emails in `ALLOWED_EMAILS` can create an account. Linked users are forwarded to the Trigger.dev endpoint of their channel.

Each turn (`src/trigger/channel-agent.ts`) streams a reply with the web tools (`src/trigger/web-tools.ts`) and the computer tools (`src/trigger/computer-tools.ts`) and stops after 40 steps. The sandbox is named after the user, so the same files are there on both platforms.

## Getting started

You need Node.js 20.12+ and an account with [Neon](https://cwa.run/neon-1), [Trigger.dev](https://cwa.run/trigger-2), [Daytona](https://cwa.run/daytona) and [Firecrawl](https://cwa.run/firecrawl), a Google OAuth client, plus a Telegram bot from [@BotFather](https://t.me/BotFather). [Linq](https://linqapp.com) (for iMessage) and [Sentry](https://cwa.run/sentry) are optional.

**1. Clone and install**

```bash
git clone https://github.com/code-with-antonio/ai-personal-assistant.git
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

Use a fresh database. Upgrading a deployment that used Clerk is not supported: `channel_identifiers` now references Better Auth users, so empty that table first and have everyone link again.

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

## Contributing

Issues and pull requests are welcome. Run `npm run build` before opening one. Changes to webhooks, access gating, account linking, agent tools or secrets get a [Greptile](https://cwa.run/greptile) review first.

<div align="center">

Built by [Code With Antonio](https://www.codewithantonio.com)

</div>
