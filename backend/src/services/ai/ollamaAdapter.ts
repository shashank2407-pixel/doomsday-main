import { env } from '../../config/env';
import { TextAiProvider, TextAiResponse, TextGenerationMessage } from './aiProvider.interface';

export class OllamaAdapter implements TextAiProvider {
  readonly name = 'ollama';

  isConfigured(): boolean {
    return Boolean(env.OLLAMA_BASE_URL);
  }

  async generate(
    messages: TextGenerationMessage[],
    options?: { maxTokens?: number; temperature?: number; jsonMode?: boolean }
  ): Promise<TextAiResponse> {
    const t0 = Date.now();
    const res = await fetch(`${env.OLLAMA_BASE_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(18_000),
      body: JSON.stringify({
        model: env.OLLAMA_MODEL,
        messages,
        stream: false,
        ...(options?.jsonMode ? { format: 'json' } : {}),
        options: {
          num_predict: options?.maxTokens ?? 220,
          temperature: options?.temperature ?? 0.7,
        },
      }),
    });
    if (!res.ok) {
      throw Object.assign(new Error(`Ollama HTTP ${res.status}`), { statusCode: res.status });
    }
    const data = (await res.json()) as any;
    const text = data.message?.content ?? '';
    if (!text) throw new Error('Empty response from Ollama');

    return {
      text: text.trim(),
      provider: this.name,
      model: env.OLLAMA_MODEL,
      latencyMs: Date.now() - t0,
      isSimulated: false,
    };
  }
}
