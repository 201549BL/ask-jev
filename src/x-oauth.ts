import { z } from 'zod';

export const xScopes = ['tweet.read', 'users.read', 'tweet.write', 'offline.access'] as const;
const tokenSchema = z.object({
  token_type: z.string().refine(value => value.toLowerCase() === 'bearer'),
  access_token: z.string().min(1).max(8192), refresh_token: z.string().min(1).max(8192),
  expires_in: z.number().int().min(60).max(86400), scope: z.string(),
});
export function tokenSecrets(raw: unknown, now = Date.now()) {
  const parsed = tokenSchema.safeParse(raw);
  if (!parsed.success) throw new Error('Invalid token response');
  const token = parsed.data;
  const granted = new Set(token.scope.split(/\s+/).filter(Boolean));
  if (granted.size !== xScopes.length || xScopes.some(scope => !granted.has(scope))) throw new Error('Unexpected token permissions');
  return { X_USER_TOKEN: token.access_token, X_REFRESH_TOKEN: token.refresh_token, X_TOKEN_EXPIRES_AT: String(now + token.expires_in * 1000) };
}
