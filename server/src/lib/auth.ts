import type { Request, RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import type { Role } from '@prisma/client';
import { config } from './config';
import { HttpError } from './errors';

export const COOKIE_NAME = 'cf_session';
const ROLES: string[] = ['CENTRE', 'DISTRICT_OFFICER', 'QUALITY', 'STATE'];

export interface Actor {
  id: string;
  name: string;
  role: Role;
  districtId: string | null;
  centreId: string | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: Actor;
      requestId?: string;
    }
  }
}

export function signSession(actor: Actor): string {
  return jwt.sign(
    {
      id: actor.id,
      name: actor.name,
      role: actor.role,
      districtId: actor.districtId,
      centreId: actor.centreId,
    },
    config.jwtSecret,
    { algorithm: 'HS256', expiresIn: 60 * 60 * 8 },
  );
}

// Identity comes only from the signed cookie. Never from headers or the body.
export const requireAuth: RequestHandler = (req, _res, next) => {
  const token = req.cookies?.[COOKIE_NAME];
  if (typeof token !== 'string' || token === '') throw new HttpError(401, 'unauthenticated');

  let decoded: string | jwt.JwtPayload;
  try {
    decoded = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
  } catch {
    throw new HttpError(401, 'invalid_session');
  }
  if (typeof decoded === 'string' || typeof decoded.id !== 'string' || !ROLES.includes(decoded.role)) {
    throw new HttpError(401, 'invalid_session');
  }

  req.user = {
    id: decoded.id,
    name: String(decoded.name ?? ''),
    role: decoded.role as Role,
    districtId: decoded.districtId ?? null,
    centreId: decoded.centreId ?? null,
  };
  next();
};

export const requireRole =
  (...roles: Role[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.user) throw new HttpError(401, 'unauthenticated');
    if (!roles.includes(req.user.role)) throw new HttpError(403, 'forbidden_role');
    next();
  };

export function currentUser(req: Request): Actor {
  if (!req.user) throw new HttpError(401, 'unauthenticated');
  return req.user;
}