import type { NextFunction, Request, Response } from 'express';

export function logInfo(event: string, data: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ level: 'info', ts: new Date().toISOString(), event, ...data }));
}

export function logError(event: string, error: unknown, data: Record<string, unknown> = {}) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(JSON.stringify({ level: 'error', ts: new Date().toISOString(), event, message, ...data }));
}

export function requestLoggerMiddleware(req: Request, res: Response, next: NextFunction) {
  if (!req.path.startsWith('/api/')) return next();
  const started = Date.now();
  res.on('finish', () => {
    logInfo('http_request', {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      durationMs: Date.now() - started,
    });
  });
  next();
}
