import * as Sentry from "@sentry/node";
import { Hono } from "hono";
import { forwardToTrigger, gateInbound, secretMatches } from "./channel-gate.js";
import { log } from "./log.js";

type TelegramChatMessage = {
  chat: { id: number; type: "private" | "group" | "supergroup" | "channel" };
  from?: { id: number };
};

type TelegramUpdate = {
  update_id: number;
  message?: TelegramChatMessage;
  // A tap on a button the bot posted (approvals). `from` is who tapped, `message` the bot's message
  callback_query?: { from: { id: number }; message?: TelegramChatMessage };
};

const SECRET_HEADER = "x-telegram-bot-api-secret-token";

// Telegram's webhook lands here first, and only private-chat messages that pass the channel gate
// are forwarded to the Trigger.dev endpoint
export const telegramWebhook = new Hono().post("/", async (c) => {
  if (!secretMatches(c.req.header(SECRET_HEADER), process.env.TELEGRAM_WEBHOOK_SECRET)) {
    // Either a misconfigured secret (every message stops reaching the agent) or someone probing
    log.warn("Webhook rejected: secret mismatch", { "channel.platform": "telegram" });
    return c.text("Unauthorized", 401);
  }

  const update = await c.req.json<TelegramUpdate>();
  // A button tap is gated on who tapped it, like a message is on who sent it
  const sender = update.message?.from ?? update.callback_query?.from;
  const chat = update.message?.chat ?? update.callback_query?.message?.chat;
  // Private chats only; other updates are acknowledged so Telegram doesn't redeliver them
  if (!sender || !chat || chat.type !== "private") {
    return c.body(null, 200);
  }

  let gate;
  try {
    gate = await gateInbound({
      platform: "telegram",
      externalUserId: String(sender.id),
      chatId: String(chat.id),
    });
  } catch (error) {
    // Telegram redelivers on a non-2xx, so a database outage retries instead of dropping the message
    Sentry.captureException(error);
    log.error("Channel gate failed", {
      "channel.platform": "telegram",
      "channel.event_id": update.update_id,
    });
    return c.text("Upstream error", 502);
  }

  log.info("Channel message gated", {
    "channel.platform": "telegram",
    "channel.event_id": update.update_id,
    "channel.gate_status": gate.status,
  });

  switch (gate.status) {
    case "linking":
      return c.body(null, 200);
    case "allowed": {
      const forwarded = await forwardToTrigger({
        platform: "telegram",
        url: process.env.TRIGGER_TELEGRAM_WEBHOOK_URL!,
        secretHeader: SECRET_HEADER,
        secret: process.env.TRIGGER_TELEGRAM_WEBHOOK_SECRET!,
        body: { ...update, userId: gate.userId },
      });
      return forwarded ? c.body(null, 200) : c.text("Upstream error", 502);
    }
  }
});
