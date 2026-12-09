import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { z } from 'zod';

const PROJECT_ROOT = path.resolve(__dirname, '../../..');
const rootEnvPath = path.join(PROJECT_ROOT, '.env');
if (fs.existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath });
} else {
  dotenv.config();
}

const emptyToUndefined = (val: unknown) => (typeof val === 'string' && val.trim() === '' ? undefined : val);

const rawEnv: Record<string, string | undefined> = {
  ...process.env,
  FRONTEND_ORIGIN:
    process.env.FRONTEND_ORIGIN?.trim() ||
    process.env.RENDER_EXTERNAL_URL?.trim() ||
    (process.env.RAILWAY_PUBLIC_DOMAIN?.trim() ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN.trim()}` : undefined),
};

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.string().min(1).default('postgresql://doomsday_app:dev@127.0.0.1:5432/operation_doomsday'),
  DATABASE_SSL: z.enum(['false', 'true', 'no-verify']).default('false'),
  FRONTEND_ORIGIN: z.string().url().default('http://localhost:5173'),
  SESSION_SECRET: z.string().min(32).default('dev_only_secret_replace_in_production_64_chars_minimum_0123456789'),
  GEMINI_KEY_ENCRYPTION_SECRET: z.preprocess(emptyToUndefined, z.string().min(32).optional()),
  UPLOAD_ROOT: z.string().default('./uploads'),
  SERVE_FRONTEND: z.enum(['true', 'false']).default('false'),
  AUTO_MIGRATE: z.enum(['true', 'false']).default('false'),
  BOOTSTRAP_SUPER_ADMIN_USERNAME: z.preprocess(emptyToUndefined, z.string().min(2).max(64).optional()),
  BOOTSTRAP_SUPER_ADMIN_PASSWORD: z.preprocess(emptyToUndefined, z.string().min(12).max(128).optional()),

  TEXT_AI_PRIMARY: z.enum(['groq', 'gemini', 'ollama', 'simulation']).default('gemini'),
  TEXT_AI_FALLBACK: z.enum(['groq', 'gemini', 'ollama', 'simulation']).default('ollama'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_API_KEYS: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-2.5-flash-lite'),
  GEMINI_IMAGE_MODEL: z.string().default('gemini-2.5-flash-image'),
  GEMINI_RPM_LIMIT: z.coerce.number().int().min(0).max(10000).default(0),
  GROQ_API_KEY: z.string().optional(),
  GROQ_API_KEYS: z.string().optional(),
  GROQ_MODEL: z.string().default('llama-3.1-8b-instant'),
  GROQ_RPM_LIMIT: z.coerce.number().int().min(0).max(10000).default(0),
  OLLAMA_ENABLED: z.enum(['true', 'false', 'auto']).default('auto'),
  OLLAMA_BASE_URL: z.string().url().default('http://127.0.0.1:11434'),
  OLLAMA_MODEL: z.string().default('llama3.2:3b'),
  AI_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(10),
  R2_CHAT_COOLDOWN_MS: z.coerce.number().int().min(500).max(30000).default(4000),
  R2_AI_EXHAUSTED_MODE: z.enum(['RETRY_429', 'SIMULATION_FALLBACK']).default('RETRY_429'),

  IMAGE_AI_PROVIDER: z.enum(['local_gpu', 'cloudflare', 'pollinations', 'manual']).default('local_gpu'),
  LOCAL_IMAGE_API_URL: z.string().optional(),
  CF_ACCOUNT_ID: z.string().optional(),
  CF_API_TOKEN: z.string().optional(),
});

const parsed = envSchema.safeParse(rawEnv);
if (!parsed.success) {
  console.error('FATAL: Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

if (parsed.data.NODE_ENV === 'production' && parsed.data.SESSION_SECRET.startsWith('dev_only_secret')) {
  console.error('FATAL: Must set a unique strong SESSION_SECRET in production.');
  process.exit(1);
}

const resolvedUploadRoot = path.isAbsolute(parsed.data.UPLOAD_ROOT)
  ? parsed.data.UPLOAD_ROOT
  : path.resolve(PROJECT_ROOT, parsed.data.UPLOAD_ROOT);

export const env = {
  ...parsed.data,
  UPLOAD_ROOT: resolvedUploadRoot,
  PROJECT_ROOT,
};
