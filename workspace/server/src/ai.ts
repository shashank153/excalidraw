import Anthropic from "@anthropic-ai/sdk";

import { HttpError } from "./util.ts";

/**
 * Where AI requests can go. The addresses are fixed: anyone who can create a
 * workspace can configure this, and mustn't be able to make the server call
 * hosts of their choice.
 */
export const PROVIDERS: Record<
  string,
  { label: string; url?: string; model: string }
> = {
  gemini: {
    label: "Google Gemini",
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    model: "gemini-3.8-flash",
  },
  anthropic: { label: "Anthropic", model: "claude-opus-5-6" },
  openai: {
    label: "OpenAI",
    url: "https://api.openai.com/v1/chat/completions",
    model: "",
  },
  openrouter: {
    label: "OpenRouter",
    url: "https://openrouter.ai/api/v1/chat/completions",
    model: "",
  },
  grok: {
    label: "xAI Grok",
    url: "https://api.x.ai/v1/chat/completions",
    model: "",
  },
};

export const DEFAULT_PROVIDER = "gemini";

export type AiMessage = { role: "user" | "assistant"; content: string };

export type AiRequest = {
  provider: string;
  model: string;
  key: string;
  system: string;
  messages: AiMessage[];
  /** a data URL, shown along with the last message */
  image?: string;
  signal: AbortSignal;
};

const parseImage = (dataUrl: string) => {
  const match = /^data:(image\/(?:png|jpeg));base64,([\w+/=]+)$/.exec(dataUrl);
  if (!match) {
    throw new HttpError(400, "The image must be a PNG or JPEG");
  }
  return {
    mediaType: match[1] as "image/png" | "image/jpeg",
    data: match[2],
  };
};

async function* askAnthropic(request: AiRequest): AsyncGenerator<string> {
  const client = new Anthropic({ apiKey: request.key });
  const last = request.messages.length - 1;
  const messages = request.messages.map(
    (message, i): Anthropic.Beta.BetaMessageParam => {
      if (i !== last || !request.image) {
        return message;
      }
      const image = parseImage(request.image);
      return {
        role: "user",
        content: [
          {
            type: "image",
            source: {
              type: "base64",
              media_type: image.mediaType,
              data: image.data,
            },
          },
          { type: "text", text: message.content },
        ],
      };
    },
  );
  try {
    const stream = client.beta.messages.stream(
      {
        model: request.model,
        max_tokens: 64_000,
        system: request.system,
        messages,
        output_config: { effort: "medium" },
        // a declined request is answered by the model Anthropic recommends
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      },
      { signal: request.signal },
    );
    for await (const event of stream) {
      if (
        event.type === "content_block_delta" &&
        event.delta.type === "text_delta"
      ) {
        yield event.delta.text;
      }
    }
    const { stop_reason } = await stream.finalMessage();
    if (stop_reason === "refusal") {
      throw new HttpError(422, "The AI declined this request");
    }
    if (stop_reason === "max_tokens") {
      throw new HttpError(
        422,
        "The answer was too long. Ask for less at once.",
      );
    }
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      throw new HttpError(502, "The workspace's Anthropic key was rejected");
    }
    if (error instanceof Anthropic.NotFoundError) {
      throw new HttpError(502, `Anthropic doesn't know "${request.model}"`);
    }
    if (error instanceof Anthropic.RateLimitError) {
      throw new HttpError(503, "Anthropic is rate limiting this key");
    }
    if (error instanceof Anthropic.APIError) {
      throw new HttpError(502, `Anthropic: ${error.message}`);
    }
    throw error;
  }
}

/** what went wrong, in words that are safe to show to the whole team */
const explainFailure = (
  label: string,
  request: AiRequest,
  status: number,
  body: string,
) => {
  let message = "";
  try {
    // Gemini wraps its errors in a list
    const parsed = [JSON.parse(body)].flat()[0];
    message = String(parsed?.error?.message ?? "");
  } catch {}
  if (status === 401 || status === 403 || /api key/i.test(message)) {
    return new HttpError(502, `The workspace's ${label} key was rejected`);
  }
  if (status === 404) {
    return new HttpError(502, `${label} doesn't know "${request.model}"`);
  }
  if (status === 429) {
    return new HttpError(503, `The ${label} key has reached its limit for now`);
  }
  if (status >= 500) {
    return new HttpError(503, `${label} isn't available right now`);
  }
  const detail = message.replaceAll(request.key, "[key]").slice(0, 300);
  return new HttpError(502, `${label}: ${detail || `error ${status}`}`);
};

async function* askChatCompletions(
  { label, url }: { label: string; url: string },
  request: AiRequest,
): AsyncGenerator<string> {
  if (request.image) {
    parseImage(request.image);
  }
  const last = request.messages.length - 1;
  const response = await fetch(url, {
    method: "POST",
    signal: request.signal,
    // the key must not follow a redirect to another host
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${request.key}`,
    },
    body: JSON.stringify({
      model: request.model,
      stream: true,
      messages: [
        { role: "system", content: request.system },
        ...request.messages.map((message, i) =>
          i === last && request.image
            ? {
                role: "user",
                content: [
                  { type: "image_url", image_url: { url: request.image } },
                  { type: "text", text: message.content },
                ],
              }
            : message,
        ),
      ],
    }),
  });
  if (!response.ok || !response.body) {
    throw explainFailure(
      label,
      request,
      response.status,
      await response.text(),
    );
  }
  let buffer = "";
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk as Uint8Array, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const data = line.startsWith("data: ") ? line.slice(6).trim() : "";
      if (!data || data === "[DONE]") {
        continue;
      }
      const event = JSON.parse(data);
      if (event.error) {
        throw explainFailure(label, request, Number(event.error.code), data);
      }
      const choice = event.choices?.[0];
      if (choice?.delta?.content) {
        yield choice.delta.content;
      }
      if (choice?.finish_reason === "content_filter") {
        throw new HttpError(422, "The AI declined this request");
      }
      if (choice?.finish_reason === "length") {
        throw new HttpError(
          422,
          "The answer was too long. Ask for less at once.",
        );
      }
    }
  }
}

export const ask = (request: AiRequest) => {
  const { label, url } = PROVIDERS[request.provider];
  return url
    ? askChatCompletions({ label, url }, request)
    : askAnthropic(request);
};

export const TEXT_TO_DIAGRAM = `You turn descriptions into Mermaid diagrams for a hand-drawn whiteboard.

Answer with one Mermaid definition and nothing else: no explanation, no code fence. Prefer flowchart, sequenceDiagram, classDiagram, stateDiagram-v2 or erDiagram, whichever suits the request. Quote labels that contain punctuation. Keep labels short. When the person asks for a change, answer with the whole updated definition.`;

export const DIAGRAM_TO_CODE = `You turn wireframes into working web page prototypes.

You get a picture of a wireframe and the text found in it. Answer with a single complete HTML document and nothing else: no explanation, no code fence. Use Tailwind from https://cdn.tailwindcss.com, and inline JavaScript to make controls respond. Follow the layout in the picture, use its text word for word, and treat annotations outside the wireframe as instructions rather than content. Fill gaps with sensible, realistic content.`;
