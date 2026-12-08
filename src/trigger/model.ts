import { google } from "@ai-sdk/google";

// Gemini API free tier. Reads GOOGLE_GENERATIVE_AI_API_KEY; GEMINI_MODEL overrides the model.
// Flash-Lite answers in about a second; the full Flash alias was 5-10x slower and often overloaded
export const MODEL_ID = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

export const chatModel = (modelId: string) => google(modelId);

// Thinking before every reply was most of the wait. GEMINI_THINKING raises it (low, medium, high)
export const modelProviderOptions = {
  google: {
    thinkingConfig: {
      thinkingLevel: (process.env.GEMINI_THINKING || "minimal") as
        | "minimal"
        | "low"
        | "medium"
        | "high",
    },
  },
};
