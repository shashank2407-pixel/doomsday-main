import { env } from '../../config/env';
import {
  parseApiKeyPool,
  parseRetryAfterMs,
  TextAiProvider,
  TextAiResponse,
  TextGenerationMessage,
  TextGenerationOptions,
} from './aiProvider.interface';

export class GeminiAdapter implements TextAiProvider {
  readonly name = 'gemini';

  getApiKeys(): string[] {
    return parseApiKeyPool(process.env.GEMINI_API_KEYS ?? env.GEMINI_API_KEYS, process.env.GEMINI_API_KEY ?? env.GEMINI_API_KEY);
  }

  isConfigured(): boolean {
    return this.getApiKeys().length > 0;
  }

  async generate(messages: TextGenerationMessage[], options?: TextGenerationOptions): Promise<TextAiResponse> {
    const apiKey = options?.apiKey ?? this.getApiKeys()[0];
    if (!apiKey) throw Object.assign(new Error('GEMINI_API_KEY not configured'), { statusCode: 503 });
    const t0 = Date.now();

    const systemMsg = messages.find((m) => m.role === 'system')?.content;
    const contents = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));

    const targetModel = options?.model || env.GEMINI_MODEL;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      signal: AbortSignal.timeout(12_000),
      body: JSON.stringify({
        ...(systemMsg ? { systemInstruction: { parts: [{ text: systemMsg }] } } : {}),
        contents,
        generationConfig: {
          maxOutputTokens: options?.maxTokens ?? 250,
          temperature: options?.temperature ?? 0.7,
          ...(options?.jsonMode ? { responseMimeType: 'application/json' } : {}),
        },
      }),
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'), txt);
      throw Object.assign(new Error(`Gemini HTTP ${res.status}: ${txt.slice(0, 140)}`), {
        statusCode: res.status,
        retryAfterMs,
      });
    }
    const data = (await res.json()) as any;
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    if (!text) throw new Error('Empty response from Gemini');

    return {
      text: text.trim(),
      provider: this.name,
      model: targetModel,
      latencyMs: Date.now() - t0,
      isSimulated: false,
    };
  }
}
