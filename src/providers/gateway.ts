import type { Config } from '../config';
import { Fault } from '../domain';
import { requestJson, type Fetch } from './http';

export type ModelBinding = { run: (...args: Parameters<Env['AI']['run']>) => Promise<unknown> };
export type RunModel = (model: string, input: Record<string, unknown>) => Promise<unknown>;

// Production authenticates with the binding; no provider or Cloudflare token is
// installed in the Worker. Both routes retain each model's native input schema.
export function bindingRunner(cfg: Config, ai: ModelBinding): RunModel {
  return async (model, input) => {
    try {
      return await ai.run(model, input, {
        gateway: { id: cfg.gatewayId, skipCache: true, collectLog: false },
        signal: AbortSignal.timeout(30000), extraHeaders: { 'cf-aig-max-attempts': '1' },
      });
    } catch {
      // Do not persist SDK exception messages: they may include request content.
      throw new Fault('gateway_inference', true);
    }
  };
}

// Local previews use the same models via Cloudflare's account REST endpoint.
export function restRunner(cfg: Config, token: string, fetcher: Fetch = fetch): RunModel {
  return async (model, input) => {
    if (!token || cfg.gatewayAccount === 'unconfigured') throw new Fault('credentials');
    const workersModel = model.startsWith('@cf/');
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${cfg.gatewayAccount}/ai/run${workersModel ? '/' + model : ''}`;
    const raw = await requestJson(fetcher, endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`, 'content-type': 'application/json',
        'cf-aig-gateway-id': cfg.gatewayId, 'cf-aig-skip-cache': 'true', 'cf-aig-collect-log': 'false',
        'cf-aig-max-attempts': '1',
      },
      body: JSON.stringify(workersModel ? input : { model, input }),
    });
    // Cloudflare account responses may wrap the provider result. Never treat a
    // failed envelope as model output or fall back to a direct provider request.
    if (raw && typeof raw === 'object' && 'success' in raw) {
      if (raw.success !== true || !('result' in raw)) throw new Fault('gateway_response');
      return raw.result;
    }
    return raw;
  };
}
