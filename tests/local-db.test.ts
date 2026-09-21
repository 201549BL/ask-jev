import { it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localDatabase } from '../scripts/local-db';
import { fixtureConfig, Fixtures } from '../scripts/fixtures';
import { Store } from '../src/store';

it('preserves spending across preview restarts so a fresh run cannot reuse the monthly budget', async () => {
  const path = await mkdtemp(join(tmpdir(), 'ask-jev-ledger-'));
  const cfg = { ...fixtureConfig(), monthly: 5001000 };
  let database: Awaited<ReturnType<typeof localDatabase>> | undefined;
  try {
    database = await localDatabase(path);
    let store = new Store(database.db, cfg);
    const event = new Fixtures(cfg).event();
    await store.accept(event, true);
    const first = await store.claim(event.post.id);
    await store.reserve(first!, 'prepare', 1000);
    await database.dispose();
    database = await localDatabase(path);
    store = new Store(database.db, cfg);
    event.post.id = 'next-preview';
    await store.accept(event, true);
    const next = await store.claim(event.post.id);
    await expect(store.reserve(next!, 'prepare', 1)).rejects.toMatchObject({ code: 'budget' });
    expect(await database.db.prepare('SELECT committed,pending FROM monthly_spend').first())
      .toEqual({ committed: 5001000, pending: 1000 });
  } finally {
    await database?.dispose();
    await rm(path, { recursive: true, force: true });
  }
});
