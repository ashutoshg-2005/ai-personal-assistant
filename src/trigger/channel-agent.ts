import * as Sentry from "@sentry/node";
import { chat, defaultStorage, type AnyChannelConnector } from "@trigger.dev/sdk/ai";
import { stepCountIs } from "ai";
import { log } from "./log.js";
import { chatModel, MODEL_ID, modelProviderOptions } from "./model.js";
import { computerTools, computerToolsInstructions, type ComputerSurface } from "./computer-tools.js";
import { webTools, webToolsInstructions } from "./web-tools.js";
import {
  calendarTools,
  calendarToolsInstructions,
  describeProposal,
  readOnlyCalendarInstructions,
} from "./calendar-tools.js";
import { reminderActionSchema, reminderTool, reminderToolInstructions } from "./reminders.js";

// The approval message a channel shows when a turn pauses on a tool that needs the user's OK
export const approvalText = (pending: { toolName: string; input?: unknown }[]) =>
  pending
    .map((call, i) => {
      const text = describeProposal(call.toolName, call.input);
      return pending.length > 1 ? `${i + 1}. ${text}` : text;
    })
    .join("\n\n");

// What a channel's surface() hands the agent: the computer tools' surface, plus who the chat
// belongs to so errors, logs and AI spans can be attributed to the user
export type ChannelSurface = ComputerSurface & {
  userId: string;
  // Optional live feedback while a turn runs: a "typing" indicator and the list of steps so far
  typing?: () => Promise<void>;
  // Posts the steps (no ref yet) or updates the message it posted; returns that message's ref
  showSteps?: (text: string, ref?: string) => Promise<string>;
};

// How a tool call is shown to the user: plain words, no tool or vendor names
const describeStep = (toolName: string, input: unknown): string => {
  const args = (input ?? {}) as Record<string, unknown>;
  const str = (value: unknown) => (typeof value === "string" ? value.slice(0, 80) : "");
  switch (toolName) {
    case "searchWeb":
      return `Searching: ${str(args.query)}`;
    case "readWebPage": {
      try {
        return `Reading ${new URL(String(args.url)).hostname}`;
      } catch {
        return "Reading a page";
      }
    }
    case "findDataSources":
    case "runDataSource":
      return "Checking live listings";
    case "inspectSavedResult":
      return "Going through the results";
    case "runCommand":
      return "Working on the computer";
    case "loadAttachment":
      return `Opening ${str(args.filename) || "your file"}`;
    case "viewFile":
      return "Checking the output";
    case "sendFile":
      return "Sending the file";
    case "computer":
      return "Using an app on the computer";
    case "listCalendarEvents":
      return "Checking your calendar";
    case "proposeCalendarEvent":
      return "Asking you to approve";
    case "createApprovedCalendarEvent":
      return "Adding it to your calendar";
    case "scheduleReminder":
      return "Setting a reminder";
    default:
      return "Working on it";
  }
};

// Telegram's typing indicator lasts about 5 seconds, so it is renewed until the turn ends
const TYPING_INTERVAL_MS = 4_000;

// The sandbox belongs to the user, so the same files are there whichever platform they
// write from
export const channelSurface = ({
  userId,
  ...surface
}: Omit<ChannelSurface, "sandboxName">): ChannelSurface => ({
  sandboxName: `user-${userId}`,
  userId,
  ...surface,
});

// The assistant on one chat platform: every channel gets the same model, tools and instructions,
// and only says which platform it is chatting over
export const channelAgent = <TId extends string>({
  id,
  channel,
  platformName,
  approvals,
}: {
  id: TId;
  channel: AnyChannelConnector;
  // How the platform is named to the model, e.g. "Telegram" or "iMessage"
  platformName: string;
  // Whether the channel can show Approve/Cancel controls (renderInteraction + onInteraction). Without
  // them, tools that wait on an approval could never finish, so they are left out
  approvals: boolean;
}) => {
  const { proposeCalendarEvent, createApprovedCalendarEvent, ...readOnlyCalendarTools } =
    calendarTools;
  return chat.agent({
    id,
    channels: [channel],
    // Turns that work on files run many tool calls, well past the project's 5 minute default
    maxDuration: 30 * 60,
    // The platform's transcript snapshot: a run that boots after the previous one ended
    // loads the conversation from it, so the agent remembers the chat without a database
    storage: defaultStorage,
    tools: {
      ...webTools,
      ...computerTools,
      ...readOnlyCalendarTools,
      ...(approvals && { proposeCalendarEvent, createApprovedCalendarEvent }),
    },
    // A reminder coming due: hand the note to the model as a user-role message and run a turn, which
    // answers into the chat the session is bound to
    actionSchema: reminderActionSchema,
    onAction: ({ action }) => {
      chat.inject([{ role: "user", content: `[Reminder] ${action.note}` }]);
      return chat.turn();
    },
    run: async ({ messages, tools, signal, streamText, chatId, channel: surface }) => {
      const live = surface as Partial<ChannelSurface> | undefined;
      const userId = live?.userId;

      // Live feedback is best effort: a failed indicator or step update never fails the turn
      const quietly = (work: () => Promise<void> | undefined) =>
        Promise.resolve()
          .then(work)
          .catch((error) => log.warn("Live feedback failed", { error: String(error) }));
      const typing = live?.typing;
      void quietly(() => typing?.());
      const typingTimer = typing
        ? setInterval(() => void quietly(typing), TYPING_INTERVAL_MS)
        : undefined;
      const stopTyping = () => clearInterval(typingTimer);
      signal?.addEventListener("abort", stopTyping);

      // Updates run one at a time so an edit never races the message it edits
      const steps: string[] = [];
      let stepsRef: string | undefined;
      let stepUpdates = Promise.resolve();
      const addStep = (step: string) => {
        const showSteps = live?.showSteps;
        if (!showSteps || steps.at(-1) === step) return;
        steps.push(step);
        const text = steps.map((s) => `- ${s}`).join("\n");
        stepUpdates = stepUpdates.then(() =>
          quietly(async () => {
            stepsRef = await showSteps(text, stepsRef);
          })
        );
      };
      // Opaque user id only: shows up as the user on this turn's errors, logs and AI spans
      if (userId) Sentry.setUser({ id: userId });
      const attributes = {
        "gen_ai.agent.name": id,
        "gen_ai.request.model": MODEL_ID,
        "channel.platform": platformName,
      };

      return streamText({
        model: chatModel(MODEL_ID),
        // Names the agent on its gen_ai spans in Sentry. Content recording is decided by the
        // Sentry integration in init.ts, so the Trigger.dev run view still shows full turns
        experimental_telemetry: { isEnabled: true, functionId: id },
        // Set per turn so relative requests like "tonight" or "this weekend" resolve correctly
        system: [
          `You are a helpful, concise personal assistant chatting over ${platformName}.`,
          `Today is ${new Date().toUTCString()}.`,
          webToolsInstructions,
          computerToolsInstructions,
          approvals ? calendarToolsInstructions : readOnlyCalendarInstructions,
          reminderToolInstructions,
        ].join("\n\n"),
        messages,
        tools: { ...tools, scheduleReminder: reminderTool(id, chatId) },
        abortSignal: signal,
        stopWhen: stepCountIs(40),
        providerOptions: modelProviderOptions,
        onChunk: ({ chunk }) => {
          if (chunk.type === "tool-call") addStep(describeStep(chunk.toolName, chunk.input));
        },
        // One record per turn, so token use and cost per user stay complete even where traces
        // aren't kept. Hitting the step cap (finish reason "tool-calls" at 40 steps) means the
        // turn was cut short
        onFinish: ({ totalUsage, steps, finishReason }) => {
          stopTyping();
          log.info("Agent turn finished", {
            ...attributes,
            "gen_ai.response.finish_reasons": finishReason,
            "gen_ai.usage.input_tokens": totalUsage.inputTokens,
            "gen_ai.usage.input_tokens.cached": totalUsage.inputTokenDetails?.cacheReadTokens,
            "gen_ai.usage.output_tokens": totalUsage.outputTokens,
            "agent.steps": steps.length,
            "agent.tool_calls": steps.reduce((count, step) => count + step.toolCalls.length, 0),
          });
        },
        // A turn that errors mid-stream (model API failure, rate limit) doesn't fail the run: the
        // user just gets the channel's error message. Report it so it isn't silent
        onError: ({ error }) => {
          stopTyping();
          Sentry.captureException(error, { tags: { "gen_ai.agent.name": id } });
          log.error("Agent turn failed", attributes);
        },
      });
    },
  });
};
