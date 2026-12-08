import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer, deviceAuthorization } from "better-auth/plugins";
import { DEVICE_CLIENT_ID } from "./db/channel-links.js";
import { db } from "./db/index.js";
import * as schema from "./db/schema.js";

// Personal deployment: only these Google accounts may sign up. Empty or unset = nobody (fail closed)
const allowedEmails = () =>
  new Set(
    (process.env.ALLOWED_EMAILS ?? "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );

export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: schema.user,
      session: schema.session,
      account: schema.account,
      verification: schema.verification,
      deviceCode: schema.deviceCode,
    },
  }),
  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
      // Calendar access for the assistant's calendar tools. Offline + consent returns a refresh token,
      // so the agent can keep using the calendar after the hour-long access token expires
      scope: ["https://www.googleapis.com/auth/calendar.events"],
      accessType: "offline",
      prompt: "consent",
    },
  },
  databaseHooks: {
    user: {
      create: {
        before: async (user) => {
          if (!user.emailVerified || !allowedEmails().has(user.email.toLowerCase())) {
            throw new APIError("FORBIDDEN", { message: "This assistant is private." });
          }
        },
      },
    },
  },
  plugins: [
    deviceAuthorization({
      verificationUri: "/device",
      // Matches the task's idempotency key TTL in channel-gate.ts
      expiresIn: "10m",
      validateClient: (clientId) => clientId === DEVICE_CLIENT_ID,
    }),
    bearer(),
  ],
});
