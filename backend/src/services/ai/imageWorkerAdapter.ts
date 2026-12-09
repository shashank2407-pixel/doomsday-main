import { env } from '../../config/env';
import { ImageAiProvider, ImageAiResponse } from './aiProvider.interface';

export class CloudflareImageAdapter implements ImageAiProvider {
  readonly name = 'cloudflare';

  isConfigured(): boolean {
    return Boolean(env.CF_ACCOUNT_ID && env.CF_API_TOKEN);
  }

  async generate(prompt: string, params: { width: number; height: number; steps: number }): Promise<ImageAiResponse> {
    if (!this.isConfigured()) throw new Error('Cloudflare credentials missing');
    const model = '@cf/black-forest-labs/flux-1-schnell';
    const url = `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/ai/run/${model}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.CF_API_TOKEN}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({ prompt, steps: params.steps, width: params.width, height: params.height }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw Object.assign(new Error(`Cloudflare AI HTTP ${res.status}: ${txt.slice(0, 120)}`), {
        statusCode: res.status,
        policyError: res.status === 400,
      });
    }
    const data = (await res.json()) as any;
    const b64 = data.result?.image;
    if (!b64) throw new Error('No image payload returned from Cloudflare Workers AI');
    return {
      buffer: Buffer.from(b64, 'base64'),
      provider: this.name,
      model,
    };
  }
}

export class LocalGpuImageAdapter implements ImageAiProvider {
  readonly name = 'local_gpu';

  isConfigured(): boolean {
    return Boolean(env.LOCAL_IMAGE_API_URL);
  }

  async generate(prompt: string, params: { width: number; height: number; steps: number; seed?: number }): Promise<ImageAiResponse> {
    if (!this.isConfigured()) throw new Error('LOCAL_IMAGE_API_URL not set');
    // Compatible with AUTOMATIC1111 / SD.Next / local FastAPI wrapper /sdapi/v1/txt2img
    const res = await fetch(`${env.LOCAL_IMAGE_API_URL}/sdapi/v1/txt2img`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(45_000),
      body: JSON.stringify({
        prompt,
        width: params.width,
        height: params.height,
        steps: params.steps,
        seed: params.seed ?? 42,
      }),
    });
    if (!res.ok) {
      throw Object.assign(new Error(`Local GPU API HTTP ${res.status}`), { statusCode: res.status });
    }
    const data = (await res.json()) as any;
    const b64 = data.images?.[0];
    if (!b64) throw new Error('Local GPU returned no image');
    return {
      buffer: Buffer.from(b64, 'base64'),
      provider: this.name,
      model: 'local-sdxl-turbo',
    };
  }
}
