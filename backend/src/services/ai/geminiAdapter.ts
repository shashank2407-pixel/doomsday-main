import { env } from '../../config/env';
import { TextAiProvider, TextAiResponse, TextGenerationMessage } from './aiProvider.interface';

export class GeminiAdapter implements TextAiProvider {
  readonly name = 'gemini';

  isConfigured(): boolean {
    return Boolean(env.GEMINI_API_KEY && env.GEMINI_API_KEY.trim().length > 0);
  }

  async generate(
    messages: TextGenerationMessage[],
    options?: { maxTokens?: number; temperature?: number; jsonMode?: boolean }
  ): Promise<TextAiResponse> {
    if (!this.isConfigured()) throw new Error('GEMINI_API_KEY not configured');
    const t0 = Date.now();

    const systemMsg = messages.find((m) => m.role === 'system')?.content;
    const contents = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(env.GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY!)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
      throw Object.assign(new Error(`Gemini HTTP ${res.status}: ${txt.slice(0, 120)}`), { statusCode: res.status });
    }
    const data = (await res.json()) as any;
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    if (!text) throw new Error('Empty response from Gemini');

    return {
      text: text.trim(),
      provider: this.name,
      model: env.GEMINI_MODEL,
      latencyMs: Date.now() - t0,
      isSimulated: false,
    };
  }
}
