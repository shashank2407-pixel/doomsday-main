import { env } from '../../config/env';
import { DEFAULT_CLOUDFLARE_IMAGE_MODEL, generateImageWithCloudflareWorkersAi } from '../shared/cloudflareImageService';
import { ImageAiProvider, ImageAiResponse } from './aiProvider.interface';

export class CloudflareImageAdapter implements ImageAiProvider {
  readonly name = 'cloudflare';

  isConfigured(): boolean {
    return Boolean((process.env.CF_ACCOUNT_ID || env.CF_ACCOUNT_ID) && (process.env.CF_API_TOKEN || env.CF_API_TOKEN));
  }

  async generate(prompt: string, _params: { width: number; height: number; steps: number }): Promise<ImageAiResponse> {
    const out = await generateImageWithCloudflareWorkersAi({
      prompt,
      model: DEFAULT_CLOUDFLARE_IMAGE_MODEL,
    });
    return {
      buffer: out.buffer,
      provider: this.name,
      model: out.model,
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
