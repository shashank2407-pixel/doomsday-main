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

export interface TextAiProvider {
  readonly name: string;
  isConfigured(): boolean;
  generate(messages: TextGenerationMessage[], options?: { maxTokens?: number; temperature?: number; jsonMode?: boolean }): Promise<TextAiResponse>;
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
