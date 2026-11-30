import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Request, Response } from 'express';
import { createApp } from './app';
import { DatabaseConfigurationError } from './db/supabaseError';

let cachedApp: ReturnType<typeof createApp> | null = null;

function sendJsonError(res: ServerResponse, statusCode: number, error: string): void {
  if (res.headersSent || res.writableEnded) {
    return;
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ error }));
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  try {
    if (!cachedApp) {
      cachedApp = createApp();
    }
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      res.on('finish', done);
      res.on('close', done);
      res.on('error', done);
      try {
        cachedApp!(req as Request, res as Response);
      } catch (dispatchError) {
        if (!settled) {
          settled = true;
          reject(dispatchError);
        }
      }
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Server configuration error.';
    const statusCode =
      error instanceof DatabaseConfigurationError
        ? error.statusCode
        : /Missing required production environment variables|Invalid environment configuration/i.test(
              message
            )
          ? 503
          : 500;
    sendJsonError(res, statusCode, message);
  }
}
