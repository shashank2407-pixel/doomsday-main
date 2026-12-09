import { env } from '../../config/env';
import {
  parseApiKeyPool,
  parseRetryAfterMs,
  TextAiProvider,
  TextAiResponse,
  TextGenerationMessage,
  TextGenerationOptions,
} from './aiProvider.interface';

export class GroqAdapter implements TextAiProvider {
  readonly name = 'groq';

  getApiKeys(): string[] {
    return parseApiKeyPool(process.env.GROQ_API_KEYS ?? env.GROQ_API_KEYS, process.env.GROQ_API_KEY ?? env.GROQ_API_KEY);
  }

  isConfigured(): boolean {
    return this.getApiKeys().length > 0;
  }

  async generate(messages: TextGenerationMessage[], options?: TextGenerationOptions): Promise<TextAiResponse> {
    const apiKey = options?.apiKey ?? this.getApiKeys()[0];
    if (!apiKey) throw Object.assign(new Error('GROQ_API_KEY not configured'), { statusCode: 503 });
    const t0 = Date.now();

    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        model: env.GROQ_MODEL,
        messages,
        max_tokens: options?.maxTokens ?? 250,
        temperature: options?.temperature ?? 0.7,
        ...(options?.jsonMode ? { response_format: { type: 'json_object' } } : {}),
      }),
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'), txt);
      throw Object.assign(new Error(`Groq HTTP ${res.status}: ${txt.slice(0, 140)}`), {
        statusCode: res.status,
        retryAfterMs,
      });
    }
    const data = (await res.json()) as any;
    const text = data.choices?.[0]?.message?.content ?? '';
    if (!text) throw new Error('Empty response from Groq');

    return {
      text: text.trim(),
      provider: this.name,
      model: env.GROQ_MODEL,
      latencyMs: Date.now() - t0,
      isSimulated: false,
    };
  }
}
