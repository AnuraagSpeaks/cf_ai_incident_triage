import { LLAMA_MODEL } from "./types";

export interface ChatTurnInput {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * Extracts text safely across Workers AI response shapes ({ response },
 * OpenAI-style { choices }, or plain string).
 */
export function extractAiText(result: unknown): string {
  if (typeof result === "string") {
    return result.trim();
  }
  if (result && typeof result === "object") {
    const obj = result as Record<string, unknown>;
    if (typeof obj.response === "string") {
      return obj.response.trim();
    }
    if (Array.isArray(obj.choices) && obj.choices.length > 0) {
      const first = obj.choices[0] as Record<string, unknown> | undefined;
      const message = first?.message as Record<string, unknown> | undefined;
      if (typeof message?.content === "string") {
        return message.content.trim();
      }
    }
  }
  return "Unable to parse model response.";
}

export async function runLlamaInference(
  ai: Ai,
  messages: ChatTurnInput[],
  maxTokens = 850,
): Promise<string> {
  const result = await ai.run(LLAMA_MODEL, {
    messages,
    max_tokens: maxTokens,
    temperature: 0.2,
  });
  return extractAiText(result);
}
