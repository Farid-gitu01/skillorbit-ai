/**
 * database.ts — MongoDB Atlas connection via Mongoose
 *
 * Usage: import connectDatabase from './config/database.js' then await connectDatabase()
 *        in server.ts before app.listen().
 *
 * Design decisions:
 *  - MONGODB_URI is read from env.ts (validated at startup — missing URI crashes early).
 *  - Connection options use Mongoose 8 defaults (no deprecated flags needed).
 *  - Duplicate connection guard: if Mongoose is already connected, returns immediately.
 *  - Connection events are logged without revealing credentials.
 *  - A failed connection exits the process — the server must not start without a database.
 */
import mongoose from 'mongoose';
import { MONGODB_URI, NODE_ENV } from './constants.js';

let isConnected = false;

const connectDatabase = async (): Promise<void> => {
  // Guard against duplicate connections (e.g. hot-reload during development)
  if (isConnected) {
    if (NODE_ENV === 'development') {
      console.log('[db] Reusing existing MongoDB connection.');
    }
    return;
  }

  try {
    await mongoose.connect(MONGODB_URI, {
      // Mongoose 8 has sensible defaults — only override what is needed
      maxPoolSize: 10,          // Maximum number of sockets in the pool
      serverSelectionTimeoutMS: 5000,  // Fail fast if Atlas is unreachable
      socketTimeoutMS: 45000,   // Close sockets that are idle for 45 s
    });

    isConnected = true;

    // Log host only — never log the full URI which contains credentials
    const host = mongoose.connection.host;
    console.log(`[db] MongoDB connected — host: ${host}`);

    // Handle unexpected disconnection after initial connect
    mongoose.connection.on('disconnected', () => {
      console.warn('[db] MongoDB disconnected.');
      isConnected = false;
    });

    mongoose.connection.on('error', (err: Error) => {
      console.error('[db] MongoDB connection error:', err.name);
    });
  } catch (error) {
    const sanitizeMessage = (value: unknown): string | undefined => {
      if (typeof value !== 'string' || !value.trim()) return undefined;
      return value
        .replace(/(mongodb(?:\+srv)?:\/\/)[^/\s@]+@/gi, '$1[REDACTED]@')
        .replace(/(mongodb(?:\+srv)?:\/\/)[^\s]+/gi, '$1[REDACTED]')
        .replace(/\b(password|passwd|pwd|secret|token|user(?:name)?)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
        .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.mongodb\.net(?::\d+)?\b/gi, '[REDACTED_HOST]')
        .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '[REDACTED_IP]')
        .replace(/\[[0-9a-f:]+\](?::\d+)?/gi, '[REDACTED_IP]')
        .slice(0, 300);
    };

    const summarizeError = (
      err: unknown,
      depth = 0
    ): Record<string, unknown> | undefined => {
      if (!err || typeof err !== 'object' || depth > 3) return undefined;
      const e = err as Record<string, unknown>;
      const summary: Record<string, unknown> = {};
      if (typeof e.name === 'string') summary.name = e.name;
      if (typeof e.code === 'string' || typeof e.code === 'number') summary.code = e.code;
      if (typeof e.codeName === 'string') summary.codeName = e.codeName;
      if (typeof e.syscall === 'string') summary.syscall = e.syscall;
      const message = sanitizeMessage(e.message);
      if (message) summary.message = message;
      if (depth < 3 && e.cause && e.cause !== err) {
        const cause = summarizeError(e.cause, depth + 1);
        if (cause) summary.cause = cause;
      }
      return Object.keys(summary).length > 0 ? summary : undefined;
    };

    const diagnostics: Record<string, unknown> =
      summarizeError(error) ?? { name: 'UnknownError' };

    const reason =
      error && typeof error === 'object' && 'reason' in error
        ? (error as { reason?: Record<string, unknown> }).reason
        : undefined;

    if (reason && typeof reason === 'object') {
      const reasonSummary: Record<string, unknown> = {};
      if (typeof reason.type === 'string') reasonSummary.type = reason.type;
      const reasonError = summarizeError(reason.error);
      if (reasonError) reasonSummary.error = reasonError;

      if (reason.servers instanceof Map) {
        const serverErrors: Record<string, unknown>[] = [];
        for (const desc of reason.servers.values()) {
          const sdError =
            desc && typeof desc === 'object'
              ? summarizeError((desc as { error?: unknown }).error)
              : undefined;
          if (sdError) serverErrors.push(sdError);
          if (serverErrors.length >= 3) break;
        }
        if (serverErrors.length > 0) reasonSummary.serverErrors = serverErrors;
      }

      if (Object.keys(reasonSummary).length > 0) diagnostics.reason = reasonSummary;
    }

    console.error('[db] FATAL: MongoDB connection failed', diagnostics);
    // Exit so that the process manager (PM2 / Docker) can restart cleanly
    process.exit(1);
  }
};

export default connectDatabase;
