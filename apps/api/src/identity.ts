import type { MiddlewareHandler } from 'hono';

export interface Identity {
  /** Who made the change, as a label for `updated_by`: an email, or "anonimo". */
  id: string;
  /** 'access' = email from the Cloudflare Access header; 'anonymous' = none (e.g. from the LAN). */
  kind: 'access' | 'anonymous';
}

export type IdentityEnv = { Variables: { identity: Identity } };

/** Label used when the request carries no usable email (direct access from the LAN). */
export const ANONYMOUS = 'anonimo';

/** Plain ASCII addresses only: anything else (a repeated header joined by a comma, markup, control characters) is not a label. */
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}$/;

/**
 * The app does no authentication (D40): access control is Cloudflare Access at the
 * edge for the internet and the home network for the LAN. This only labels who
 * makes a change. Through the tunnel Cloudflare Access adds the user's email in
 * `Cf-Access-Authenticated-User-Email`; it is NOT verified (anyone on the LAN can
 * send it) and must never be used to grant or deny anything.
 */
export function identityLabel(): MiddlewareHandler<IdentityEnv> {
  return async (c, next) => {
    const email = c.req.header('cf-access-authenticated-user-email')?.trim() ?? '';
    c.set('identity', EMAIL.test(email) ? { id: email, kind: 'access' } : { id: ANONYMOUS, kind: 'anonymous' });
    await next();
  };
}
