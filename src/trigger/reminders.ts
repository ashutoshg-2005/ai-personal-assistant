import { task } from "@trigger.dev/sdk";
import { AgentChat } from "@trigger.dev/sdk/chat";
import { tool } from "ai";
import { z } from "zod";
import { ToolInputError } from "./computer-tools.js";

// A reminder is a delayed run that, when due, sends the chat's agent a "reminder" action. The agent
// then runs a turn and answers into the user's chat, so a reminder can also be a task ("check the
// ticket prices") and not just a note

export const reminderActionSchema = z.object({
  type: z.literal("reminder"),
  note: z.string().max(1000),
});

export const deliverReminder = task({
  id: "deliver-reminder",
  run: async ({ agentId, chatId, note }: { agentId: string; chatId: string; note: string }) => {
    const agent = new AgentChat({ agent: agentId, id: chatId });
    // Not closed afterwards: closing would end the user's chat session for good
    await agent.sendAction({ type: "reminder", note });
  },
});

// Trigger.dev's free plan keeps delayed runs for a limited time; a year is a safe upper bound
const MAX_DELAY_MS = 365 * 24 * 60 * 60 * 1000;

export const reminderTool = (agentId: string, chatId: string) =>
  tool({
    description:
      "Schedule a reminder or a later check-in. At the given time you will be woken with the note and can message the user or do the task (for example, check a price again).",
    inputSchema: z.object({
      at: z.iso.datetime({ offset: true }).describe("When, ISO 8601 with UTC offset"),
      note: z.string().min(1).max(1000).describe("What to remind the user of, or what to do then"),
    }),
    execute: async ({ at, note }) => {
      const when = new Date(at);
      const delay = when.getTime() - Date.now();
      if (delay <= 0) throw new ToolInputError("That time has already passed.");
      if (delay > MAX_DELAY_MS) throw new ToolInputError("Reminders can be at most a year ahead.");
      await deliverReminder.trigger({ agentId, chatId, note }, { delay: when });
      return { scheduled: true, at: when.toISOString() };
    },
  });

export const reminderToolInstructions = `
## Reminders

Use scheduleReminder when the user asks to be reminded of something, or when a task is better done later ("check again tomorrow"). Confirm the time in one line. When a reminder comes due you get a message starting with [Reminder]: tell the user, or do the task and report.
`.trim();
