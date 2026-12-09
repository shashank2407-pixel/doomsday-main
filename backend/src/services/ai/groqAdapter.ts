import { env } from '../../config/env';
import { TextAiProvider, TextAiResponse, TextGenerationMessage } from './aiProvider.interface';

export class GroqAdapter implements TextAiProvider {
  readonly name = 'groq';

  isConfigured(): boolean {
    return Boolean(env.GROQ_API_KEY && env.GROQ_API_KEY.trim().length > 0);
  }

  async generate(
    messages: TextGenerationMessage[],
    options?: { maxTokens?: number; temperature?: number; jsonMode?: boolean }
  ): Promise<TextAiResponse> {
    if (!this.isConfigured()) throw new Error('GROQ_API_KEY not configured');
    const t0 = Date.now();

    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.GROQ_API_KEY}`,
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
      throw Object.assign(new Error(`Groq HTTP ${res.status}: ${txt.slice(0, 120)}`), { statusCode: res.status });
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
