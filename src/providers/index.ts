import type { Config } from '../config';
import { Fault } from '../domain';
import type { Providers } from './types';
import { Models } from './models';
import { bindingRunner, type ModelBinding } from './gateway';
import { XTokens, tokenCredentials } from '../x-tokens';
import { XClient } from './x';
import type { Fetch } from './http';

export function providers(cfg: Config, input: Partial<Omit<Env, 'AI'>> & { AI?: ModelBinding }, fetcher: Fetch = fetch): Providers {
  const env: Record<string, unknown> = Object.fromEntries(Object.entries(input));
  const secret = (key: string) => typeof env[key] === 'string' ? env[key] as string : '';
  const credentials = tokenCredentials(input);
  const tokens = credentials && input.DB ? new XTokens(input.DB, cfg.botId, credentials, fetcher) : null;
  const x = new XClient(cfg, secret('X_READ_TOKEN'), async () => {
    if (!tokens) throw new Fault('credentials');
    return tokens.accessToken();
  }, fetcher);
  const models = new Models(cfg, input.AI ? bindingRunner(cfg, input.AI) : async () => { throw new Fault('credentials'); }, fetcher);
  return {
    checkCredentials(stage = 'processing') {
      const keys = stage === 'reconcile' ? [] : ['X_READ_TOKEN'];
      if ((stage === 'reconcile' || cfg.posting) && !tokens) throw new Fault('credentials');
      if (keys.some(k => !secret(k)) || (stage === 'processing' && !input.AI)) throw new Fault('credentials');
    },
    readPost: id => x.readPost(id), postReply: (id, text) => x.postReply(id, text),
    reconcileReply: (id, text, since) => x.reconcileReply(id, text, since), reconciliationEstimate: () => x.reconciliationEstimate(),
    prepare: (context, condense) => models.prepare(context, condense), preparationEstimate: context => models.preparationEstimate(context),
    evaluate: request => models.evaluate(request), evaluationEstimate: request => models.evaluationEstimate(request),
  };
}
