import { Fault } from '../domain';

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
export async function boundedBytes(response: Response | Request, max: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > max) throw new Fault('response_too_large');
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) { await reader.cancel(); throw new Fault('response_too_large'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result;
}
export async function requestJson(fetcher: Fetch, url: string, init: RequestInit, write = false): Promise<unknown> {
  try {
    const response = await fetcher(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(30000) });
    if (!response.ok) {
      await response.body?.cancel();
      const retry = response.status === 429 || response.status === 408 || response.status >= 500;
      const header = response.headers.get('retry-after');
      const seconds = header && /^\d+$/.test(header) ? Number(header) : header ? Math.ceil((Date.parse(header) - Date.now()) / 1000) : 0;
      throw new Fault(`http_${response.status}`, retry, Number.isFinite(seconds) ? Math.max(0, Math.min(seconds, 86400)) : 0, write && (response.status >= 500 || response.status === 408));
    }
    const data = await boundedBytes(response, 2_000_000);
    return JSON.parse(new TextDecoder().decode(data));
  } catch (error) {
    if (error instanceof Fault) {
      if (write && error.code === 'response_too_large') throw new Fault('write_response', false, 0, true);
      throw error;
    }
    if (error instanceof SyntaxError) throw new Fault('invalid_json', false, 0, write);
    throw new Fault('network', true, 0, write);
  }
}
