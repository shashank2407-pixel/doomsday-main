import { Request, Response, NextFunction } from 'express';
import { ZodSchema } from 'zod';

export function validateBody<T>(schema: ZodSchema<T>) {
  return (req: Request, res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(422).json({
        error: 'VALIDATION_ERROR',
        message: 'Request payload validation failed.',
        details: parsed.error.flatten().fieldErrors,
      });
    }
    req.body = parsed.data;
    return next();
  };
}
