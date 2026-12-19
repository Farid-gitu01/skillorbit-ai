/**
 * env.ts — Environment variable validation
 *
 * Runs at application startup (before any other module).
 * Reads from process.env (populated by dotenv in server.ts).
 * Fails fast with a clear message when a required variable is absent.
 *
 * AI_PROVIDER and AI_API_KEY are optional at startup — they are only
 * required when the AI service layer is activated.  The validation
 * below warns when they are absent but does NOT crash the server.
 */

type NodeEnv = 'development' | 'production' | 'test';

interface Env {
  NODE_ENV: NodeEnv;
  PORT: number;
  MONGODB_URI: string;
  JWT_SECRET: string;
  JWT_EXPIRES_IN: string;
  JWT_EXPIRES_IN_SECONDS: number;
  CLIENT_URL: string;
  SMTP_HOST?: string;
  SMTP_PORT?: number;
  SMTP_SECURE?: boolean;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  EMAIL_FROM?: string;
  AI_PROVIDER: string | undefined;
  AI_API_KEY: string | undefined;
  AI_MODEL: string | undefined;
  AI_BASE_URL: string | undefined;
  AI_TIMEOUT_MS: number | undefined;
  AI_MAX_RETRIES: number | undefined;
}

function assertRequired(name: string, value: string | undefined): string {
  if (!value || value.trim() === '') {
    console.error(`[env] FATAL: Required environment variable "${name}" is missing or empty.`);
    process.exit(1);
  }
  return value;
}

function assertMongoUri(value: string | undefined): string {
  const uri = assertRequired('MONGODB_URI', value).trim();
  if (!/^mongodb(\+srv)?:\/\//i.test(uri)) {
    console.error('[env] FATAL: MONGODB_URI must start with "mongodb://" or "mongodb+srv://".');
    process.exit(1);
  }
  return uri;
}

function assertJwtSecret(value: string | undefined): string {
  const secret = assertRequired('JWT_SECRET', value);
  if (secret.trim().length < 32) {
    console.error('[env] FATAL: JWT_SECRET must be at least 32 characters long.');
    process.exit(1);
  }
  return secret;
}

function parseClientUrl(raw: string | undefined, nodeEnv: NodeEnv): string {
  const trimmed = raw?.trim();
  if (!trimmed) {
    if (nodeEnv === 'production') {
      console.warn(
        '[env] WARNING: CLIENT_URL is not set in production. Defaulting to "http://localhost:5173"; set CLIENT_URL to your deployed HTTPS frontend origin before launching.'
      );
    }
    return 'http://localhost:5173';
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    console.error('[env] FATAL: CLIENT_URL must be a valid absolute HTTP/HTTPS URL.');
    process.exit(1);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    console.error('[env] FATAL: CLIENT_URL must use the http:// or https:// protocol.');
    process.exit(1);
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    console.error('[env] FATAL: CLIENT_URL must not contain credentials, query strings, or fragments.');
    process.exit(1);
  }

  const normalized = trimmed.replace(/\/+$/, '');
  if (nodeEnv === 'production') {
    const isLocalHost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol !== 'https:' || isLocalHost) {
      console.warn(
        '[env] WARNING: CLIENT_URL in production should be a non-localhost HTTPS origin.'
      );
    }
  }

  return normalized;
}

const jwtDurationMultipliers: Record<string, number> = {
  ms: 0.001,
  s: 1,
  m: 60,
  h: 60 * 60,
  d: 24 * 60 * 60,
  w: 7 * 24 * 60 * 60,
  y: 365.25 * 24 * 60 * 60,
};

export function parseJwtExpiresInSeconds(value: string): number {
  const match = /^(\d+)(ms|s|m|h|d|w|y)?$/i.exec(value.trim());
  if (!match) {
    throw new Error('Invalid JWT_EXPIRES_IN format');
  }

  const amount = Number(match[1]);
  const unit = (match[2] ?? 's').toLowerCase();
  const seconds = amount * jwtDurationMultipliers[unit]!;
  const maxAgeMs = seconds * 1000;

  if (
    !Number.isSafeInteger(seconds) ||
    seconds < 1 ||
    !Number.isSafeInteger(maxAgeMs)
  ) {
    throw new Error('JWT_EXPIRES_IN must be a positive whole-second duration');
  }

  return seconds;
}

function parseJwtExpiration(raw: string | undefined): { value: string; seconds: number } {
  const value = raw ?? '7d';
  try {
    return { value, seconds: parseJwtExpiresInSeconds(value) };
  } catch {
    console.error(
      '[env] FATAL: JWT_EXPIRES_IN must be a positive duration such as 7d, 24h, 3600s, or 5000ms.'
    );
    process.exit(1);
  }
}

function parsePort(raw: string | undefined): number {
  const port = parseInt(raw ?? '5000', 10);
  if (isNaN(port) || port < 1 || port > 65535) {
    console.error(`[env] FATAL: PORT must be a valid number between 1 and 65535. Got: "${raw}"`);
    process.exit(1);
  }
  return port;
}

function parseNodeEnv(raw: string | undefined): NodeEnv {
  const valid: NodeEnv[] = ['development', 'production', 'test'];
  const value = (raw ?? 'development') as NodeEnv;
  if (!valid.includes(value)) {
    console.warn(`[env] WARNING: Unknown NODE_ENV "${raw}". Defaulting to "development".`);
    return 'development';
  }
  return value;
}

function parseSmtpSettings(nodeEnv: NodeEnv) {
  const values = {
    host: process.env.SMTP_HOST?.trim(),
    port: process.env.SMTP_PORT,
    secure: process.env.SMTP_SECURE?.trim() || undefined,
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    from: process.env.EMAIL_FROM?.trim(),
  };
  const anyConfigured = Object.values(values).some((value) => value !== undefined && value !== '');
  if (!anyConfigured) {
    if (nodeEnv === 'production') {
      console.warn(
        '[env] WARNING: SMTP is not configured. Email delivery features will be unavailable until SMTP settings are provided.'
      );
    }
    return {};
  }

  const requiredNames = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'EMAIL_FROM'] as const;
  const missing = requiredNames.filter((name) => !process.env[name]?.trim());
  if (missing.length > 0) {
    console.error(`[env] FATAL: Email delivery configuration is incomplete (${missing.join(', ')}).`);
    process.exit(1);
  }

  const smtpPort = Number(values.port);
  if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
    console.error('[env] FATAL: SMTP_PORT must be an integer between 1 and 65535.');
    process.exit(1);
  }
  if (values.secure !== undefined && !['true', 'false'].includes(values.secure.toLowerCase())) {
    console.error('[env] FATAL: SMTP_SECURE must be true or false.');
    process.exit(1);
  }

  return {
    SMTP_HOST: values.host!,
    SMTP_PORT: smtpPort,
    SMTP_SECURE: values.secure === undefined ? smtpPort === 465 : values.secure.toLowerCase() === 'true',
    SMTP_USER: values.user!,
    SMTP_PASS: values.pass!,
    EMAIL_FROM: values.from!,
  };
}

function parseOptionalAiInteger(name: string, raw: string | undefined): number | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (!/^-?\d+$/.test(trimmed)) {
    console.warn(`[env] WARNING: ${name} is not a valid integer. AI configuration will be marked invalid.`);
    return Number.NaN;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed)) {
    console.warn(`[env] WARNING: ${name} is out of safe integer range. AI configuration will be marked invalid.`);
    return Number.NaN;
  }
  return parsed;
}

const jwtExpiration = parseJwtExpiration(process.env.JWT_EXPIRES_IN);
const nodeEnv = parseNodeEnv(process.env.NODE_ENV);
const port = parsePort(process.env.PORT);
const smtpSettings = parseSmtpSettings(nodeEnv);

export const env: Env = {
  NODE_ENV: nodeEnv,
  PORT: port,
  MONGODB_URI: assertMongoUri(process.env.MONGODB_URI),
  JWT_SECRET: assertJwtSecret(process.env.JWT_SECRET),
  JWT_EXPIRES_IN: jwtExpiration.value,
  JWT_EXPIRES_IN_SECONDS: jwtExpiration.seconds,
  CLIENT_URL: parseClientUrl(process.env.CLIENT_URL, nodeEnv),
  ...smtpSettings,
  AI_PROVIDER: process.env.AI_PROVIDER?.trim() || undefined,
  AI_API_KEY: process.env.AI_API_KEY?.trim() || undefined,
  AI_MODEL: process.env.AI_MODEL?.trim() || undefined,
  AI_BASE_URL: process.env.AI_BASE_URL?.trim() || undefined,
  AI_TIMEOUT_MS: parseOptionalAiInteger('AI_TIMEOUT_MS', process.env.AI_TIMEOUT_MS),
  AI_MAX_RETRIES: parseOptionalAiInteger('AI_MAX_RETRIES', process.env.AI_MAX_RETRIES),
};

// Warn (not crash) when AI config is absent — it is optional until the AI service is activated
if (!env.AI_PROVIDER || !env.AI_API_KEY) {
  console.warn('[env] AI_PROVIDER and/or AI_API_KEY are not set. AI features will be unavailable.');
}

// Warn in production if JWT_SECRET appears to use an example placeholder (without logging the value)
if (
  env.NODE_ENV === 'production' &&
  /(replace_with|your_jwt_secret|changeme|change-me|example-secret)/i.test(env.JWT_SECRET)
) {
  console.warn('[env] WARNING: JWT_SECRET appears to contain a placeholder value. Generate a cryptographically random secret.');
}
