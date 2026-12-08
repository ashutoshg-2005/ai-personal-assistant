import { webhook, webhooks } from "@trigger.dev/sdk";
import { chat } from "@trigger.dev/sdk/ai";
import { approvalText, channelAgent, channelSurface } from "./channel-agent.js";
import { log } from "./log.js";
import {
  channelFileUrls,
  splitMessage,
  toUserMessage,
  type InboundAttachment,
} from "./channel-messages.js";
import {
  downloadFile,
  MAX_DOWNLOAD_BYTES,
  MAX_UPLOAD_BYTES,
  answerCallback,
  editMessage,
  type InlineButton,
  sendFile,
  sendMessage,
  sendTyping,
} from "./telegram-api.js";

type TelegramFile = {
  file_id: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
};

type TelegramMessage = {
  message_id: number;
  // Unix seconds when the user sent it
  date: number;
  chat: { id: number; type: "private" | "group" | "supergroup" | "channel" };
  from?: { id: number };
  text?: string;
  caption?: string;
  document?: TelegramFile;
  // The same photo in increasing sizes
  photo?: (TelegramFile & { width: number; height: number })[];
  audio?: TelegramFile;
  voice?: TelegramFile;
  video?: TelegramFile;
};

type TelegramUpdate = {
  update_id: number;
  message?: TelegramMessage;
  // A tap on an Approve or Cancel button the bot posted. `message` is the bot's message with the buttons
  callback_query?: {
    id: string;
    data?: string;
    message?: TelegramMessage & { reply_markup?: { inline_keyboard: InlineButton[][] } };
  };
  // Added by the Hono webhook, which forwards only updates from Telegram users linked to an account
  userId?: string;
};

// The Hono webhook forwards linked users' updates here with this endpoint's secret in the header
// Telegram itself uses, so the endpoint also keeps accepting Telegram directly until it is switched
export const telegramEndpoint = webhooks.endpoint.define({
  id: "telegram",
  source: webhooks.custom<TelegramUpdate>(
    {
      scheme: "shared-secret",
      placement: "header",
      fieldName: "x-telegram-bot-api-secret-token",
      idempotencyField: { from: "body", name: "update_id" },
    },
    {
      setupPrompt:
        "Register the URL with the Telegram Bot API setWebhook method, passing the endpoint's generated secret as secret_token.",
    }
  ),
});

// Telegram rejects messages over 4096 characters
const TELEGRAM_MAX_LENGTH = 4096;

// Messages left unanswered by a failed or restarted run are replayed when the next run starts.
// inbound runs when a message's turn starts, and an empty result drops the message, so a backlog
// older than this is skipped instead of answered one by one
// ponytail: age cutoff, not "newest only"; a message queued behind a very long turn is dropped too
const STALE_AFTER_SECONDS = 120;

// A Telegram message carries at most one file; albums arrive as one message per item
const attachmentOf = (message: TelegramMessage): InboundAttachment | undefined => {
  const id = message.message_id;
  const fromFile = (file: TelegramFile, fallbackName: string, fallbackType: string) => ({
    id: file.file_id,
    filename: file.file_name ?? fallbackName,
    mediaType: file.mime_type ?? fallbackType,
    size: file.file_size,
  });
  if (message.document) {
    return fromFile(message.document, `file-${id}`, "application/octet-stream");
  }
  if (message.photo?.length) {
    return fromFile(message.photo.at(-1)!, `photo-${id}.jpg`, "image/jpeg");
  }
  if (message.audio) return fromFile(message.audio, `audio-${id}.mp3`, "audio/mpeg");
  if (message.voice) return fromFile(message.voice, `voice-${id}.ogg`, "audio/ogg");
  if (message.video) return fromFile(message.video, `video-${id}.mp4`, "video/mp4");
};

const fileUrls = channelFileUrls("telegram");

const chatIdOf = (update: TelegramUpdate) =>
  (update.message ?? update.callback_query?.message)!.chat.id;

// Button callback data: "<a|d>:<toolCallId>", well under Telegram's 64-byte limit
const decisionOf = (update: TelegramUpdate) => {
  const match = /^([ad]):(.+)$/.exec(update.callback_query?.data ?? "");
  return match ? { toolCallId: match[2]!, approved: match[1] === "a" } : null;
};

// One durable session per user, in their private chat: messages (text and files) become turns,
// replies are posted back
const telegramChannel = chat.channels.custom({
  id: "telegram",
  endpoint: telegramEndpoint,
  // Closed sessions can't be reopened and their keys can't be reused, so changing this prefix
  // is how to start every user over with a fresh session
  key: "telegram-chat-{event.userId}",
  filter:
    "event.userId != null && (event.callback_query != null || (event.message != null && event.message.chat.type == 'private' && (event.message.text != null || event.message.caption != null || event.message.document != null || event.message.photo != null || event.message.audio != null || event.message.voice != null || event.message.video != null)))",
  inbound: (update) => {
    const message = update.message;
    // A button tap that resolved nothing (an old or already used button) is not a message
    if (!message) return "";
    if (Date.now() / 1000 - message.date > STALE_AFTER_SECONDS) {
      log.info("Skipped stale message", {
        "channel.platform": "telegram",
        "channel.event_id": update.update_id,
      });
      return "";
    }
    const attachment = attachmentOf(message);
    return {
      message: toUserMessage({
        platform: "telegram",
        text: message.text ?? message.caption,
        attachments: attachment ? [attachment] : [],
        maxDownloadBytes: MAX_DOWNLOAD_BYTES,
      }),
      externalUserId: message.from && String(message.from.id),
      externalMessageId: String(message.message_id),
    };
  },
  bind: (update) => ({ chatId: chatIdOf(update), userId: update.userId! }),
  download: async (url) => {
    const fileId = fileUrls.fromUrl(url);
    return fileId === null ? null : { data: await downloadFile(fileId) };
  },
  surface: (ctx) => {
    const chatId = ctx.handle?.chatId ?? chatIdOf(ctx.event!);
    return channelSurface({
      userId: ctx.handle?.userId ?? ctx.event!.userId!,
      maxSendBytes: MAX_UPLOAD_BYTES,
      loadAttachment: downloadFile,
      sendFile: async (file, caption) => {
        await sendFile(chatId, file, caption);
      },
      typing: () => sendTyping(chatId),
      // One message per turn, edited as steps are added, so the work shows without flooding the chat
      showSteps: async (steps, ref) => {
        const text = `Working on it:\n${steps}`.slice(0, TELEGRAM_MAX_LENGTH);
        if (!ref) return String(await sendMessage(chatId, text));
        await editMessage(chatId, Number(ref), text);
        return ref;
      },
    });
  },
  outbound: (reply) => (reply.text ? { text: reply.text } : null),
  // An action that needs the user's OK pauses the turn: post what will happen, with two buttons
  // One row per pending action, numbered when there are several, so each can be answered
  renderInteraction: (pending) => ({
    text: approvalText(pending),
    buttons: pending.map(({ toolCallId }, i) => {
      const n = pending.length > 1 ? ` ${i + 1}` : "";
      return [
        { text: `Approve${n}`, callback_data: `a:${toolCallId}` },
        { text: `Cancel${n}`, callback_data: `d:${toolCallId}` },
      ];
    }),
  }),
  // Only the tapping user's own session receives the tap (the session key is their user id), so a
  // tap can only resolve their own pending action
  onInteraction: (update) => {
    const decision = decisionOf(update);
    return decision && { toolCallId: decision.toolCallId, output: { approved: decision.approved } };
  },
  // Swap the tapped row for the outcome so it can't be tapped twice; other pending rows stay
  finalizeInteraction: async (update) => {
    const query = update.callback_query!;
    const decision = decisionOf(update)!;
    await answerCallback(query.id).catch(() => undefined);
    if (!query.message) return;
    const rows = query.message.reply_markup?.inline_keyboard ?? [];
    const tapped = rows.find((row) => row.some((b) => b.callback_data === query.data));
    const label = tapped?.[0]?.text.replace(/^Approve/, "") ?? "";
    const outcome = `\n\n${decision.approved ? "Approved" : "Cancelled"}${label}`;
    await editMessage(
      query.message.chat.id,
      query.message.message_id,
      // Keep the edit under Telegram's limit, or it fails and the buttons stay
      (query.message.text ?? "").slice(0, TELEGRAM_MAX_LENGTH - outcome.length) + outcome,
      rows.filter((row) => row !== tapped)
    );
  },
  send: async (message, ctx) => {
    const chatId = ctx.handle?.chatId ?? chatIdOf(ctx.event!);
    const buttons = message.buttons as InlineButton[][] | undefined;
    const chunks = splitMessage(message.text, TELEGRAM_MAX_LENGTH);
    let messageId = 0;
    for (const [i, chunk] of chunks.entries()) {
      messageId = await sendMessage(chatId, chunk, i === chunks.length - 1 ? buttons : undefined);
    }
    return { ref: String(messageId) };
  },
  errorMessage: "Sorry, something went wrong. Please try again.",
});

export const telegramAgent = channelAgent({
  id: "telegram-agent",
  channel: telegramChannel,
  platformName: "Telegram",
  approvals: true,
});

// Stickers, locations, contacts and the like have no text or file to work with; say so instead of
// silently dropping them
export const telegramUnsupportedMessage = webhook({
  id: "telegram-unsupported-message",
  endpoint: telegramEndpoint,
  filter:
    "event.userId != null && event.message != null && event.message.chat.type == 'private' && event.message.text == null && event.message.caption == null && event.message.document == null && event.message.photo == null && event.message.audio == null && event.message.voice == null && event.message.video == null",
  onEvent: async ({ event }) => {
    log.info("Unsupported message type", {
      "channel.platform": "telegram",
      "channel.event_id": event.update_id,
    });
    await sendMessage(
      event.message!.chat.id,
      "I can read text, photos, documents, audio and video, but not this kind of message."
    );
  },
});
