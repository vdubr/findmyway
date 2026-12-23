// Session přihlášeného hráče bez signálu: hra se musí dát začít, hrát i dokončit
// a postup se po návratu sítě musí dostat do DB. DB nahrazuje jednoduchá paměťová tabulka.
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Row {
  id: string;
  user_id: string;
  game_id: string;
  current_checkpoint_index: number;
  status: string;
  score: number | null;
  [key: string]: unknown;
}

const db = vi.hoisted(() => ({
  rows: [] as Row[],
  online: true,
  authenticated: true,
  // Insert v DB proběhne, ale odpověď se ztratí
  loseInsertResponse: false,
  insertError: null as { code: string } | null,
}));

vi.mock('./supabase', () => {
  const from = () => {
    let action: 'select' | 'update' | 'insert' = 'select';
    let values: Partial<Row> = {};
    const filters: [string, unknown][] = [];

    const run = () => {
      if (!db.online) return { data: null, error: { message: 'Failed to fetch', code: '' } };
      if (action === 'insert') {
        if (db.insertError) return { data: null, error: db.insertError };
        const row = values as Row;
        const duplicate = db.rows.some(
          (r) =>
            r.id === row.id ||
            (r.user_id === row.user_id &&
              r.game_id === row.game_id &&
              r.status === 'active' &&
              row.status === 'active')
        );
        if (duplicate) return { data: null, error: { code: '23505' } };
        db.rows.push({ ...row });
        if (db.loseInsertResponse) {
          db.loseInsertResponse = false;
          return { data: null, error: { message: 'Failed to fetch', code: '' } };
        }
        return { data: null, error: null };
      }
      const found = db.rows.filter((r) => filters.every(([key, value]) => r[key] === value));
      if (action === 'update') for (const row of found) Object.assign(row, values);
      return { data: found[0] ? { ...found[0] } : null, error: null };
    };

    const query = {
      select: () => query,
      insert: (v: Partial<Row>) => {
        action = 'insert';
        values = v;
        return query;
      },
      update: (v: Partial<Row>) => {
        action = 'update';
        values = v;
        return query;
      },
      eq: (key: string, value: unknown) => {
        filters.push([key, value]);
        return query;
      },
      maybeSingle: async () => run(),
      then: (resolve: (result: unknown) => void) => resolve(run()),
    };
    return query;
  };
  const getSession = async () => ({
    data: { session: db.online && db.authenticated ? { user: { id: 'u1' } } : null },
    error: db.online ? null : { name: 'AuthRetryableFetchError' },
  });
  return { supabase: { from, auth: { getSession } } };
});

import { getCurrentUserId, rememberUserId } from './currentUser';
import {
  getRemoteSessionId,
  savePlayerSession,
  startPlayerSession,
  syncPendingSessions,
} from './playerSessions';

function remoteRow(overrides: Partial<Row>): Row {
  return {
    id: 'remote-1',
    user_id: 'u1',
    game_id: 'g1',
    current_checkpoint_index: 0,
    status: 'active',
    start_time: '2026-01-01T00:00:00Z',
    end_time: null,
    score: null,
    metadata: { hints_used: 0, wrong_attempts: 0, checkpoints_completed: [] },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

beforeEach(async () => {
  await syncPendingSessions(); // doběhnutí odesílání z předchozího testu
  localStorage.clear();
  Object.assign(db, {
    rows: [],
    online: true,
    authenticated: true,
    loseInsertResponse: false,
    insertError: null,
  });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('session přihlášeného hráče', () => {
  it('online založí session v DB a další start vrátí tutéž', async () => {
    const first = await startPlayerSession('u1', 'g1');
    const second = await startPlayerSession('u1', 'g1');
    expect(second.id).toBe(first.id);
    expect(db.rows).toHaveLength(1);
  });

  it('hra začatá i dokončená offline se po návratu sítě uloží do DB', async () => {
    db.online = false;
    const session = await startPlayerSession('u1', 'g1');
    expect(getRemoteSessionId(session.id)).toBeNull();
    savePlayerSession(session.id, { current_checkpoint_index: 2 });
    savePlayerSession(session.id, { status: 'completed', score: 3 });
    await syncPendingSessions();
    expect(db.rows).toHaveLength(0);

    db.online = true;
    await syncPendingSessions();
    expect(db.rows).toEqual([
      expect.objectContaining({ id: session.id, status: 'completed', score: 3 }),
    ]);
  });

  it('reload bez signálu pokračuje od uloženého checkpointu', async () => {
    const session = await startPlayerSession('u1', 'g1');
    db.online = false;
    savePlayerSession(session.id, { current_checkpoint_index: 2 });
    const resumed = await startPlayerSession('u1', 'g1');
    expect(resumed).toMatchObject({ id: session.id, current_checkpoint_index: 2 });
  });

  it('ztracená odpověď na insert nevytvoří druhou session', async () => {
    db.online = false;
    const session = await startPlayerSession('u1', 'g1');
    db.online = true;
    db.loseInsertResponse = true;
    await syncPendingSessions();
    savePlayerSession(session.id, { current_checkpoint_index: 1 });
    await syncPendingSessions();
    await syncPendingSessions();
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]).toMatchObject({ id: session.id, current_checkpoint_index: 1 });
  });

  it('nižší offline postup nepřepíše vyšší postup z jiného zařízení', async () => {
    db.online = false;
    const session = await startPlayerSession('u1', 'g1');
    savePlayerSession(session.id, { current_checkpoint_index: 1 });
    db.rows.push(remoteRow({ current_checkpoint_index: 4 }));
    db.online = true;
    await syncPendingSessions();
    expect(db.rows[0]?.current_checkpoint_index).toBe(4);

    savePlayerSession(session.id, { current_checkpoint_index: 5 });
    await syncPendingSessions();
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]?.current_checkpoint_index).toBe(5);
  });

  it('převezme postup, který hráč udělal na jiném zařízení', async () => {
    db.rows.push(remoteRow({ current_checkpoint_index: 3 }));
    const session = await startPlayerSession('u1', 'g1');
    expect(session.current_checkpoint_index).toBe(3);
  });

  it('bez platného přihlášení nic neodešle ani nezahodí', async () => {
    const session = await startPlayerSession('u1', 'g1');
    db.authenticated = false;
    savePlayerSession(session.id, { current_checkpoint_index: 1 });
    await syncPendingSessions();
    expect(db.rows[0]?.current_checkpoint_index).toBe(0);
    db.authenticated = true;
    await syncPendingSessions();
    expect(db.rows[0]?.current_checkpoint_index).toBe(1);
  });

  it('chybu oprávnění při startu online ukáže, nezamaskuje ji offline hrou', async () => {
    db.insertError = { code: '42501' };
    await expect(startPlayerSession('u1', 'g1')).rejects.toMatchObject({ code: '42501' });
  });
});

describe('getCurrentUserId', () => {
  it('při vypršelém tokenu bez sítě vrátí naposledy přihlášeného hráče', async () => {
    expect(await getCurrentUserId()).toBe('u1');
    db.online = false;
    expect(await getCurrentUserId()).toBe('u1');
  });

  it('po odhlášení vrátí null', async () => {
    rememberUserId('u1');
    db.authenticated = false;
    expect(await getCurrentUserId()).toBeNull();
    db.online = false;
    expect(await getCurrentUserId()).toBeNull();
  });
});
