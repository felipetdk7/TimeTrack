import type {
  D1Database,
  ExecutionContext,
  Fetcher,
} from '@cloudflare/workers-types';

export type { ExecutionContext };

export type Env = {
  DB: D1Database;
  ASSETS: Fetcher;
  ENVIRONMENT: string;
  SESSION_SECRET: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;
  ALLOWED_DOMAIN: string;
  ADMIN_EMAILS: string;
};

export type AppVars = {
  userId: string;
  userRole: 'admin' | 'employee';
  userEmail: string;
};