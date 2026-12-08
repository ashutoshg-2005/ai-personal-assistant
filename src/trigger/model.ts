import { google } from "@ai-sdk/google";

// Gemini API free tier. Reads GOOGLE_GENERATIVE_AI_API_KEY; GEMINI_MODEL overrides the model.
// `gemini-flash-latest` is Google's alias for the current Flash model, which the free tier covers
export const MODEL_ID = process.env.GEMINI_MODEL || "gemini-flash-latest";

export const chatModel = (modelId: string) => google(modelId);
