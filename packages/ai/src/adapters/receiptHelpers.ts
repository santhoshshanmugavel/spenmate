import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI, ApiError } from "@google/genai";
import OpenAI from "openai";
import {
  MalformedProviderResponseError,
  ProviderAuthenticationError,
  ProviderInvalidRequestError,
  ProviderModelNotFoundError,
  ProviderOutageError,
  ProviderPermissionError,
  ProviderRateLimitError,
} from "../provider.js";
import { OPENCODE_CONSOLE_CHAT_BASE_URL } from "./opencodeAdapter.js";

type SupportedMimeType = "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "application/pdf";
type ImageMimeType = Exclude<SupportedMimeType, "application/pdf">;

export async function callAnthropicForReceipt(
  apiKey: string,
  imageBase64: string,
  mimeType: SupportedMimeType,
  prompt: string,
  model = "claude-haiku-5-5",
  baseURL?: string,
): Promise<string | null> {
  const client = new Anthropic({ apiKey, ...(baseURL ? { baseURL } : {}) });
  const response = await client.messages.create({
    model,
    max_tokens: 2500,
    messages: [
      {
        role: "user",
        content: [
          mimeType === "application/pdf"
            ? { type: "document", source: { type: "base64", media_type: mimeType, data: imageBase64 } }
            : { type: "image", source: { type: "base64", media_type: mimeType, data: imageBase64 } },
          { type: "text", text: prompt },
        ],
      },
    ],
  });
  const textBlock = response.content.find((b) => b.type === "text");
  return textBlock?.type === "text" ? textBlock.text : null;
}

export async function callGeminiForReceipt(
  apiKey: string,
  model: string,
  imageBase64: string,
  mimeType: SupportedMimeType,
  prompt: string,
): Promise<string | null> {
  try {
    const ai = new GoogleGenAI({ apiKey });
    const response = await ai.models.generateContent({
      model,
      contents: [
        {
          role: "user",
          parts: [
            { inlineData: { mimeType, data: imageBase64 } },
            { text: prompt },
          ],
        },
      ],
    });
    return response.text ?? null;
  } catch (err) {
    if (err instanceof ApiError) {
      const status = err.status;
      if (status === 401) throw new ProviderAuthenticationError(err.message);
      if (status === 403) throw new ProviderPermissionError(err.message);
      if (status === 404) throw new ProviderModelNotFoundError(err.message);
      if (status === 429) throw new ProviderRateLimitError();
      if (status === 400 || status === 422) throw new ProviderInvalidRequestError(err.message);
      if (status !== undefined && status >= 500) throw new ProviderOutageError();
      throw new MalformedProviderResponseError(err.message);
    }
    throw err;
  }
}

/**
 * Managed-path receipt extraction via OpenCode Console's OpenAI-compatible
 * Chat Completions endpoint. MiniMax M3.1 Flash supports image/* but not
 * application/pdf; callers must reject PDFs before invoking this function.
 */
export async function callOpenCodeForReceipt(
  apiKey: string,
  model: string,
  imageBase64: string,
  mimeType: ImageMimeType,
  prompt: string,
): Promise<string | null> {
  const client = new OpenAI({ apiKey, baseURL: OPENCODE_CONSOLE_CHAT_BASE_URL });
  try {
    const response = await client.chat.completions.create({
      model,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: { url: `data:${mimeType};base64,${imageBase64}` },
            },
            { type: "text", text: prompt },
          ],
        },
      ],
      stream: false,
    });
    return response.choices[0]?.message?.content ?? null;
  } catch (err) {
    if (err instanceof OpenAI.RateLimitError) throw new ProviderRateLimitError();
    if (err instanceof OpenAI.AuthenticationError) throw new ProviderAuthenticationError(err.message);
    if (err instanceof OpenAI.PermissionDeniedError) throw new ProviderPermissionError(err.message);
    if (err instanceof OpenAI.NotFoundError) throw new ProviderModelNotFoundError(err.message);
    if (err instanceof OpenAI.BadRequestError || err instanceof OpenAI.UnprocessableEntityError) {
      throw new ProviderInvalidRequestError(err.message);
    }
    if (err instanceof OpenAI.APIConnectionError || err instanceof OpenAI.InternalServerError) {
      throw new ProviderOutageError();
    }
    if (err instanceof OpenAI.APIError) throw new MalformedProviderResponseError(err.message);
    throw err;
  }
}
