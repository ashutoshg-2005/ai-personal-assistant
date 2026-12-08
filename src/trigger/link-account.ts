import * as Sentry from "@sentry/node";
import { AbortTaskRunError, idempotencyKeys, schemaTask, wait } from "@trigger.dev/sdk";
import { z } from "zod";
import { DEVICE_CLIENT_ID, findChannelLink, linkIdempotencyKey } from "../db/channel-links.js";
import { db } from "../db/index.js";
import { channelIdentifiers, PLATFORMS } from "../db/schema.js";
import { sendChannelText } from "./channel-messengers.js";
import { log } from "./log.js";

type DeviceAuthorization = {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
};

type TokenResponse = { access_token: string } | { error: string; error_description?: string };

// Better Auth's device-authorization plugin on the Hono server (src/auth.ts)
const authUrl = (path: string) => `${process.env.BETTER_AUTH_URL}/api/auth${path}`;

const oauthRequest = (path: string, body: Record<string, string>) =>
  fetch(authUrl(path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, client_id: DEVICE_CLIENT_ID }),
  });

const startDeviceAuthorization = async () => {
  const res = await oauthRequest("/device/code", {});
  if (!res.ok) {
    throw new Error(`Device authorization failed: ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as DeviceAuthorization;
};

const pollToken = async (deviceCode: string) => {
  const res = await oauthRequest("/device/token", {
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    device_code: deviceCode,
  });
  // Pending, denied and expired requests come back as 400s with an OAuth error code
  if (!res.ok && res.status !== 400) {
    throw new Error(`Token request failed: ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as TokenResponse;
};

const fetchUserInfo = async (accessToken: string) => {
  // The access token is a Better Auth session token; the bearer plugin accepts it here
  const res = await fetch(authUrl("/get-session"), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw new Error(`get-session failed: ${res.status} ${await res.text()}`);
  }
  const session = (await res.json()) as { user: { id: string; email: string } } | null;
  if (!session) throw new Error("get-session returned no session");
  return session.user;
};

export const LINK_ACCOUNT_TASK_ID = "link-channel-account";

// Links a chat platform user to their account: sends them a sign-in link and code, waits for
// them to approve it in the browser, then records which user they are
export const linkChannelAccount = schemaTask({
  id: LINK_ACCOUNT_TASK_ID,
  schema: z.object({
    platform: z.enum(PLATFORMS),
    externalUserId: z.string(),
    chatId: z.string(),
  }),
  // A retry would send a second code; let the user start over by messaging again instead
  retry: { maxAttempts: 1 },
  machine: "micro",
  // Device codes live 10 minutes
  maxDuration: 15 * 60,
  run: async ({ platform, externalUserId, chatId }) => {
    const sendMessage = (text: string) => sendChannelText[platform](chatId, text);
    try {
      if (await findChannelLink(platform, externalUserId)) {
        return { status: "already-linked" as const };
      }

      const device = await startDeviceAuthorization();
      log.info("Account linking started", { "channel.platform": platform });
      await sendMessage(
        [
          "Connect your account to start chatting.",
          "",
          `Open this link and sign in: ${device.verification_uri_complete}`,
          "",
          `Or go to ${device.verification_uri} and enter the code ${device.user_code}`,
          "",
          `The code expires in ${Math.round(device.expires_in / 60)} minutes.`,
        ].join("\n")
      );

      const deadline = Date.now() + device.expires_in * 1000;
      let interval = device.interval;
      while (Date.now() < deadline) {
        // Under a minute, so the run stays warm instead of checkpointing between polls
        await wait.for({ seconds: interval });
        const token = await pollToken(device.device_code);

        if ("access_token" in token) {
          const user = await fetchUserInfo(token.access_token);
          // The unique index keeps an existing link if two flows for the same user both finish
          await db
            .insert(channelIdentifiers)
            .values({ platform, externalUserId, userId: user.id })
            .onConflictDoNothing();
          const link = await findChannelLink(platform, externalUserId);
          // The platform handle isn't logged (a Linq handle is a phone number or email): the
          // user id identifies the user, and the run's tags carry the handle for support lookups
          if (link) Sentry.setUser({ id: link.userId });
          log.info("Account linked", {
            "channel.platform": platform,
            // False when a concurrent flow linked this handle to another user first
            "account.link_new": link?.userId === user.id,
          });
          await sendMessage(
            `You're connected${user.email ? ` as ${user.email}` : ""}. Send me a message to get started.`
          );
          return { status: "linked" as const, userId: link?.userId };
        }

        switch (token.error) {
          case "authorization_pending":
            continue;
          case "slow_down":
            interval += 5;
            continue;
          case "access_denied":
            log.info("Account linking denied", { "channel.platform": platform });
            await sendMessage("Sign-in was cancelled. Send me any message to try again.");
            return { status: "denied" as const };
          case "expired_token":
            break;
          default:
            throw new AbortTaskRunError(
              `Device flow failed: ${token.error} ${token.error_description ?? ""}`
            );
        }
        break;
      }

      // Many expiries mean users get the link but don't finish signing in
      log.info("Account linking expired", { "channel.platform": platform });
      await sendMessage("The sign-in code expired. Send me any message to get a new one.");
      return { status: "expired" as const };
    } finally {
      // The flow is over either way, so the user's next message may start a new one right away
      await idempotencyKeys.reset(LINK_ACCOUNT_TASK_ID, linkIdempotencyKey(platform, externalUserId), {
        scope: "global",
      });
    }
  },
});
