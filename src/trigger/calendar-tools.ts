import { createHash } from "node:crypto";
import { logger } from "@trigger.dev/sdk";
import { chat, type ChannelRunSurface } from "@trigger.dev/sdk/ai";
import { tool, type ModelMessage } from "ai";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { auth } from "../auth.js";
import { db } from "../db/index.js";
import { account } from "../db/schema.js";
import { ToolInputError } from "./computer-tools.js";

// Google Calendar for the chat's user, through the Google account they signed in with. Reading is
// free to do; creating an event (which emails invites) only happens after the user taps Approve

const API = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

const userIdOfChat = () => {
  const userId = chat.surface<ChannelRunSurface<{ userId: string }>>()?.userId;
  if (!userId) throw new ToolInputError("The calendar is only available inside a chat.");
  return userId;
};

const notConnected = () =>
  new ToolInputError(
    `Calendar access isn't connected yet. Ask the user to open ${process.env.BETTER_AUTH_URL}/device/google, sign in with Google and allow calendar access, then try again.`
  );

// Better Auth keeps the Google tokens and refreshes the access token when it has expired. The
// account's stored scope list isn't checked: signing in again refreshes the tokens but not that
// list, so Google's own answer is what says whether calendar access was granted
const googleToken = async (userId: string) => {
  const [row] = await db
    .select({ id: account.id })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, "google")))
    .limit(1);
  if (!row) throw notConnected();
  const { accessToken } = await auth.api.getAccessToken({ body: { accountId: row.id, userId } });
  return accessToken;
};

const calendarFetch = async (userId: string, url: string, init?: RequestInit) => {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${await googleToken(userId)}`,
      "Content-Type": "application/json",
    },
  });
  // 403 here is a token without calendar access (the user signed in before it was requested)
  if (res.status === 401 || res.status === 403) throw notConnected();
  return res;
};

const proposalSchema = z.object({
  title: z.string().min(1).max(200),
  start: z.iso.datetime({ offset: true }).describe("Start, ISO 8601 with UTC offset"),
  end: z.iso.datetime({ offset: true }).describe("End, ISO 8601 with UTC offset"),
  timeZone: z
    .string()
    .optional()
    .describe("The user's IANA time zone, e.g. Asia/Kolkata (listCalendarEvents returns it)"),
  attendees: z.array(z.email()).max(20).optional().describe("Emails to invite"),
  location: z.string().max(300).optional(),
  description: z.string().max(2000).optional(),
});
type Proposal = z.infer<typeof proposalSchema>;

const formatTime = (iso: string, timeZone?: string) => {
  // Without a zone, show the time exactly as it will be sent, with its offset, rather than
  // converting to the worker's own zone (which would show a different clock time)
  if (!timeZone) {
    const offset = /(Z|[+-]\d\d:\d\d)$/.exec(iso)?.[1] ?? "";
    return `${iso.slice(0, 16).replace("T", " ")} (UTC${offset === "Z" ? "" : offset})`;
  }
  try {
    return new Date(iso).toLocaleString("en-GB", {
      timeZone,
      dateStyle: "medium",
      timeStyle: "short",
    });
  } catch {
    return iso;
  }
};

// The approval message is built from the tool's input, not from the model's own wording, so what the
// user approves is exactly what gets created
export const describeProposal = (toolName: string, input: unknown) => {
  if (toolName !== "proposeCalendarEvent") return "Approve this action?";
  const p = input as Proposal;
  return [
    "Add this to your calendar?",
    `- ${p.title}`,
    `- ${formatTime(p.start, p.timeZone)} to ${formatTime(p.end, p.timeZone)}${p.timeZone ? ` (${p.timeZone})` : ""}`,
    p.location && `- Where: ${p.location}`,
    p.attendees?.length && `- Invites will be emailed to: ${p.attendees.join(", ")}`,
    p.description && `- Notes: ${p.description}`,
  ]
    .filter(Boolean)
    .join("\n");
};

// The approved proposal with this id, read from the conversation itself. Tool results only come from
// the runtime (the user's tap), never from text the model or a web page wrote
// The tool output can arrive raw, wrapped as { type: "json", value }, or as JSON text
const isApproved = (output: unknown): boolean => {
  if (typeof output === "string") {
    try {
      return isApproved(JSON.parse(output));
    } catch {
      return false;
    }
  }
  const o = output as { type?: string; value?: unknown; approved?: unknown } | null;
  if (o?.approved === true) return true;
  return o?.type === "json" || o?.type === "text" ? isApproved(o.value) : false;
};

// The approved proposal with this id, or else the latest approved one: the model doesn't always pass
// the exact id back. Either way it is a proposal the user tapped Approve on
const approvedProposal = (messages: ModelMessage[], approvalId?: string) => {
  const proposals = new Map<string, unknown>();
  const approved: string[] = [];
  for (const message of messages) {
    if (typeof message.content === "string") continue;
    for (const part of message.content) {
      if (part.type === "tool-call" && part.toolName === "proposeCalendarEvent") {
        proposals.set(part.toolCallId, part.input);
      }
      if (part.type === "tool-result" && isApproved(part.output)) approved.push(part.toolCallId);
    }
  }
  const ids = approved.filter((id) => proposals.has(id));
  const id = approvalId && ids.includes(approvalId) ? approvalId : ids.at(-1);
  const parsed = id ? proposalSchema.safeParse(proposals.get(id)) : null;
  if (!id || !parsed?.success) {
    logger.warn("No approved calendar proposal found", {
      approvalId,
      parts: messages.flatMap((m) =>
        typeof m.content === "string"
          ? []
          : m.content
              .filter((p) => p.type === "tool-call" || p.type === "tool-result")
              .map((p) => ({
                type: p.type,
                toolName: "toolName" in p ? p.toolName : undefined,
                toolCallId: "toolCallId" in p ? p.toolCallId : undefined,
                output: p.type === "tool-result" ? JSON.stringify(p.output).slice(0, 200) : undefined,
              }))
      ),
    });
    return null;
  }
  return { id, proposal: parsed.data };
};

export const calendarTools = {
  listCalendarEvents: tool({
    description:
      "List events on the user's Google Calendar between two times. Also returns the calendar's time zone.",
    inputSchema: z.object({
      from: z.iso.datetime({ offset: true }),
      to: z.iso.datetime({ offset: true }),
    }),
    execute: async ({ from, to }) => {
      const userId = userIdOfChat();
      const params = new URLSearchParams({
        timeMin: from,
        timeMax: to,
        singleEvents: "true",
        orderBy: "startTime",
        maxResults: "50",
      });
      const res = await calendarFetch(userId, `${API}?${params}`);
      if (!res.ok) throw new Error(`Calendar list failed: ${res.status}`);
      const data = (await res.json()) as {
        timeZone?: string;
        nextPageToken?: string;
        items?: {
          summary?: string;
          start?: { dateTime?: string; date?: string };
          end?: { dateTime?: string; date?: string };
          location?: string;
        }[];
      };
      return {
        timeZone: data.timeZone,
        // ponytail: first 50 events only; narrow the range rather than paging through a busy calendar
        ...(data.nextPageToken && {
          incomplete: "More events exist in this range. Use a narrower range before picking a free time.",
        }),
        events: (data.items ?? []).map((e) => ({
          title: e.summary ?? "(no title)",
          start: e.start?.dateTime ?? e.start?.date,
          end: e.end?.dateTime ?? e.end?.date,
          location: e.location,
        })),
      };
    },
  }),

  // No execute: calling it pauses the turn and shows the user Approve and Cancel buttons. The user's
  // tap comes back as { approved: boolean }
  proposeCalendarEvent: tool({
    description:
      "Ask the user to approve a new calendar event (with invites, if attendees are given). Shows them the details with Approve and Cancel buttons. Wait for the answer; if approved, call createApprovedCalendarEvent.",
    inputSchema: proposalSchema,
    outputSchema: z.object({ approved: z.boolean() }),
  }),

  createApprovedCalendarEvent: tool({
    description:
      "Create the calendar event the user just approved with the Approve button. Call it right after the approval; approvalId is optional.",
    inputSchema: z.object({ approvalId: z.string().optional() }),
    execute: async ({ approvalId }, { messages }) => {
      const userId = userIdOfChat();
      const found = approvedProposal(messages, approvalId);
      if (!found) {
        throw new ToolInputError(
          "No approved proposal found in this conversation. Tell the user the event wasn't added; don't propose it again unless they ask."
        );
      }
      const { proposal } = found;
      // Same approval, same event id: a repeated call can't create a second event
      const id = createHash("sha256").update(`${userId}:${found.id}`).digest("hex").slice(0, 40);
      const event = (time: string) => ({ dateTime: time, timeZone: proposal.timeZone });
      const res = await calendarFetch(userId, `${API}?sendUpdates=all`, {
        method: "POST",
        body: JSON.stringify({
          id,
          summary: proposal.title,
          start: event(proposal.start),
          end: event(proposal.end),
          location: proposal.location,
          description: proposal.description,
          attendees: proposal.attendees?.map((email) => ({ email })),
        }),
      });
      if (res.status === 409) return { created: true, note: "This event was already created." };
      if (!res.ok) throw new Error(`Calendar insert failed: ${res.status}`);
      const created = (await res.json()) as { htmlLink?: string };
      return { created: true, link: created.htmlLink };
    },
  }),
};

export const calendarToolsInstructions = `
## Calendar

You can read and add to the user's Google Calendar.
- To plan a meeting, check their calendar with listCalendarEvents first, then suggest a time that is free.
- Never add an event without approval: call proposeCalendarEvent with the full details and stop. The user sees the details with Approve and Cancel buttons. If they approve, call createApprovedCalendarEvent right away and confirm in one line with the link. If they cancel, say so and ask what to change.
- Use the calendar's time zone for times, unless the user says otherwise.
- If calendar access isn't connected, send the user the link from the error and ask them to try again after.
`.trim();

// For channels without Approve buttons: the calendar can be read, not changed
export const readOnlyCalendarInstructions = `
## Calendar

You can read the user's Google Calendar with listCalendarEvents, for example to find a free time. You can't add events on this platform; suggest the time and let the user add it.
If calendar access isn't connected, send the user the link from the error and ask them to try again after.
`.trim();
