export interface TextGenerationMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface TextAiResponse {
  text: string;
  provider: string;
  model: string;
  latencyMs: number;
  isSimulated: boolean;
}

export interface TextGenerationOptions {
  maxTokens?: number;
  temperature?: number;
  jsonMode?: boolean;
  apiKey?: string;
  model?: string;
}

export interface TextAiProvider {
  readonly name: string;
  isConfigured(): boolean;
  getApiKeys?(): string[];
  generate(messages: TextGenerationMessage[], options?: TextGenerationOptions): Promise<TextAiResponse>;
}

export interface ImageAiResponse {
  buffer: Buffer;
  provider: string;
  model: string;
  requestId?: string;
}

export interface ImageAiProvider {
  readonly name: string;
  isConfigured(): boolean;
  generate(prompt: string, params: { width: number; height: number; steps: number; seed?: number }): Promise<ImageAiResponse>;
}

export function parseApiKeyPool(...rawValues: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const raw of rawValues) {
    if (!raw) continue;
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (trimmed.length > 0 && !seen.has(trimmed)) {
        seen.add(trimmed);
        keys.push(trimmed);
      }
    }
  }
  return keys;
}

export function parseRetryAfterMs(headerVal: string | null, errorBodyText = ''): number | undefined {
  if (headerVal) {
    const numSec = Number(headerVal);
    if (Number.isFinite(numSec) && numSec > 0) {
      return Math.min(120_000, Math.ceil(numSec * 1000));
    }
    const dateMs = Date.parse(headerVal);
    if (Number.isFinite(dateMs) && dateMs > Date.now()) {
      return Math.min(120_000, dateMs - Date.now());
    }
  }
  const match = errorBodyText.match(/retryDelay["']?\s*:\s*["']?(\d+(?:\.\d+)?)s/i);
  if (match) {
    const sec = Number(match[1]);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(120_000, Math.ceil(sec * 1000));
    }
  }
  return undefined;
}
