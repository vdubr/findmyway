// @vitest-environment node
// Scénáře nad skutečným Postgresem (PGlite v paměti): projdou všechny migrace tak, jak jsou
// v repozitáři, a pak se ověřuje, kdo smí co číst a zapisovat.
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  hashDms,
  hashLooseAnswer,
  hashPuzzleAnswer,
  normalizeLooseAnswer,
} from '../utils/answerCheck';

const migrations = import.meta.glob<string>('/supabase/migrations/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
});

const CREATOR = 'aaaaaaaa-0000-4000-8000-00000000000a';
const PLAYER = 'bbbbbbbb-0000-4000-8000-00000000000b';
const RIVAL = 'cccccccc-0000-4000-8000-00000000000c';

// To, co na Supabase existuje ještě před migracemi
const SUPABASE_BASE = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
  CREATE SCHEMA auth; CREATE SCHEMA storage; CREATE SCHEMA extensions;
  CREATE PUBLICATION supabase_realtime;
  CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
    $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
  CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_user::text $$;
  CREATE TABLE storage.buckets (
    id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]
  );
  CREATE TABLE storage.objects (id uuid DEFAULT gen_random_uuid(), bucket_id text, name text);
  ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
  GRANT USAGE ON SCHEMA auth, storage, extensions, public TO anon, authenticated, service_role;
  GRANT ALL ON storage.objects TO anon, authenticated;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
`;

let db: PGlite;

// Dotaz s právy daného uživatele (null = nepřihlášený)
async function as<T = Record<string, unknown>>(
  userId: string | null,
  sql: string,
  params: unknown[] = []
): Promise<T[]> {
  await db.query(`SELECT set_config('test.uid', $1, false)`, [userId ?? '']);
  await db.exec(`SET ROLE ${userId ? 'authenticated' : 'anon'}`);
  try {
    return (await db.query<T>(sql, params)).rows;
  } finally {
    await db.exec('RESET ROLE');
  }
}

const DENIED = { code: '42501' };

function checkpoint(order: number, extra: Record<string, unknown> = {}) {
  return {
    order_index: order,
    latitude: 50 + order / 1000,
    longitude: 14,
    radius: 15,
    type: 'info',
    content: { title: `Bod ${order + 1}` },
    ...extra,
  };
}

interface SavedCheckpoint {
  id: string;
  order_index: number;
  answer_hash: string | null;
  answer_hash_loose: string | null;
  solution_lat_hash: string | null;
}

const saveCheckpoints = (userId: string | null, gameId: string, items: unknown[]) =>
  as<SavedCheckpoint>(userId, 'SELECT * FROM save_game_checkpoints($1, $2::jsonb)', [
    gameId,
    JSON.stringify(items),
  ]);

async function createGame(title: string): Promise<string> {
  const rows = await as<{ id: string }>(
    CREATOR,
    'INSERT INTO games (creator_id, title) VALUES ($1, $2) RETURNING id',
    [CREATOR, title]
  );
  return rows[0]?.id ?? '';
}

beforeAll(async () => {
  db = await PGlite.create({ extensions: { pgcrypto, uuid_ossp } });
  await db.exec(SUPABASE_BASE);
  for (const file of Object.keys(migrations).sort()) {
    await db.exec(migrations[file] ?? '').catch((err: Error) => {
      throw new Error(`${file}: ${err.message}`);
    });
  }
  for (const [id, email] of [
    [CREATOR, 'tajny.tvurce@example.com'],
    [PLAYER, 'hrac@example.com'],
    [RIVAL, 'cizi@example.com'],
  ]) {
    await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [id, email]);
  }
}, 60_000);

afterAll(() => db.close());

describe('život hry od konceptu po dohrání', () => {
  let gameId: string;
  let saved: SavedCheckpoint[];

  it('tvůrce založí koncept s body, nikdo jiný ho nevidí ani neupraví', async () => {
    gameId = await createGame('Hradní stezka');
    const dms = (degrees: number, direction: string) => ({
      degrees,
      minutes: 5,
      seconds: 10,
      direction,
    });
    saved = await saveCheckpoints(CREATOR, gameId, [
      checkpoint(0),
      checkpoint(1, { type: 'puzzle', puzzle_answer: '  Stará Kašna! ' }),
      checkpoint(2, {
        type: 'input',
        secret_solution: { latitude: dms(50, 'N'), longitude: dms(14, 'E') },
      }),
    ]);
    expect(saved.map((cp) => cp.order_index)).toEqual([0, 1, 2]);

    for (const stranger of [PLAYER, null]) {
      expect(await as(stranger, 'SELECT id FROM games WHERE id = $1', [gameId])).toEqual([]);
      expect(await as(stranger, 'SELECT id FROM checkpoints WHERE game_id = $1', [gameId])).toEqual(
        []
      );
    }
    await expect(saveCheckpoints(RIVAL, gameId, [])).rejects.toMatchObject(DENIED);
    await expect(saveCheckpoints(null, gameId, [])).rejects.toMatchObject(DENIED);
    await expect(
      as(PLAYER, 'INSERT INTO game_sessions (user_id, game_id) VALUES ($1, $2)', [PLAYER, gameId])
    ).rejects.toMatchObject(DENIED);
  });

  it('otisky řešení z databáze odpovídají tomu, co počítá aplikace', async () => {
    expect(saved[1]?.answer_hash).toBe(await hashPuzzleAnswer('Stará Kašna!'));
    expect(saved[1]?.answer_hash_loose).toBe(await hashLooseAnswer('stara kasna'));
    expect(saved[2]?.solution_lat_hash).toBe(
      await hashDms({ degrees: 50, minutes: 5, seconds: 10, direction: 'N' })
    );
  });

  it('po zveřejnění hru čte každý, řešení ale jen tvůrce', async () => {
    await as(CREATOR, `UPDATE games SET status = 'published', is_public = true WHERE id = $1`, [
      gameId,
    ]);
    for (const reader of [PLAYER, null]) {
      expect(
        await as(reader, 'SELECT id FROM checkpoints WHERE game_id = $1', [gameId])
      ).toHaveLength(3);
    }
    expect(await as(PLAYER, 'SELECT * FROM checkpoint_secrets')).toEqual([]);
    expect(await as(CREATOR, 'SELECT * FROM checkpoint_secrets')).toHaveLength(2);
  });

  it('hráč má jednu rozehranou hru, cizí ji nevidí a do cizích sloupců nezapíše', async () => {
    const insert = 'INSERT INTO game_sessions (user_id, game_id) VALUES ($1, $2) RETURNING id';
    const [session] = await as<{ id: string }>(PLAYER, insert, [PLAYER, gameId]);
    await expect(as(PLAYER, insert, [PLAYER, gameId])).rejects.toMatchObject({ code: '23505' });
    await expect(as(RIVAL, insert, [PLAYER, gameId])).rejects.toMatchObject(DENIED);

    const metadata = { checkpoints_completed: [saved[0]?.id], reached_checkpoint_id: saved[1]?.id };
    const update =
      'UPDATE game_sessions SET current_checkpoint_index = 1, metadata = $2 WHERE id = $1 RETURNING id';
    expect(await as(PLAYER, update, [session?.id, metadata])).toHaveLength(1);
    expect(await as(RIVAL, update, [session?.id, {}])).toEqual([]);
    expect(await as(RIVAL, 'SELECT * FROM game_sessions')).toEqual([]);
    // Tvůrce vidí, kdo jeho hru hraje
    expect(await as(CREATOR, 'SELECT * FROM game_sessions')).toHaveLength(1);
    await expect(
      as(PLAYER, 'UPDATE game_sessions SET start_time = now() WHERE id = $1', [session?.id])
    ).rejects.toMatchObject(DENIED);

    // „Začít znovu“: opuštěná session uvolní místo nové
    await as(PLAYER, `UPDATE game_sessions SET status = 'abandoned' WHERE id = $1`, [session?.id]);
    expect(await as(PLAYER, insert, [PLAYER, gameId])).toHaveLength(1);
  });

  it('tvůrce během hry prohodí, smaže a přidá body; zbylým zůstane ID a řešení', async () => {
    const [first, puzzle] = saved;
    const updated = await saveCheckpoints(CREATOR, gameId, [
      checkpoint(0, { type: 'puzzle', id: puzzle?.id, puzzle_answer: 'věž' }),
      checkpoint(1),
      checkpoint(2, { id: first?.id }),
    ]);
    expect(updated[0]?.id).toBe(puzzle?.id);
    expect(updated[2]?.id).toBe(first?.id);
    expect(updated[0]?.answer_hash_loose).toBe(await hashLooseAnswer('vez'));
    // Smazaný bod vzal své řešení s sebou
    expect(await as(CREATOR, 'SELECT * FROM checkpoint_secrets')).toHaveLength(1);

    // Hádanka změněná na informaci přijde o oba otisky
    const [info] = await saveCheckpoints(CREATOR, gameId, [checkpoint(0, { id: puzzle?.id })]);
    expect(info).toMatchObject({ answer_hash: null, answer_hash_loose: null });
  });

  it('chyba uprostřed ukládání nechá hru beze změny', async () => {
    const before = await as(CREATOR, 'SELECT * FROM checkpoints WHERE game_id = $1', [gameId]);
    await expect(
      saveCheckpoints(CREATOR, gameId, [checkpoint(0), checkpoint(1, { type: 'nesmysl' })])
    ).rejects.toMatchObject({ code: '23514' });
    expect(await as(CREATOR, 'SELECT * FROM checkpoints WHERE game_id = $1', [gameId])).toEqual(
      before
    );
  });
});

describe('obrázky bodů', () => {
  const upload = (userId: string | null, bucket: string, name: string) =>
    as(userId, 'INSERT INTO storage.objects (bucket_id, name) VALUES ($1, $2) RETURNING name', [
      bucket,
      name,
    ]);

  it('nahraje, vypíše a smaže je jen tvůrce hry', async () => {
    const gameId = await createGame('Hra s obrázkem');
    const path = `${gameId}/bod/foto.jpg`;
    expect(await upload(CREATOR, 'checkpoint-images', path)).toHaveLength(1);

    await expect(upload(RIVAL, 'checkpoint-images', path)).rejects.toMatchObject(DENIED);
    await expect(upload(null, 'checkpoint-images', path)).rejects.toMatchObject(DENIED);
    await expect(upload(CREATOR, 'checkpoint-images', 'jinam/foto.jpg')).rejects.toMatchObject(
      DENIED
    );
    await expect(upload(CREATOR, 'jiny-bucket', path)).rejects.toMatchObject(DENIED);

    const remove = 'DELETE FROM storage.objects WHERE name = $1 RETURNING name';
    expect(await as(RIVAL, remove, [path])).toEqual([]);
    await expect(
      as(CREATOR, `UPDATE storage.objects SET name = 'jinam/x.jpg' WHERE name = $1`, [path])
    ).rejects.toMatchObject(DENIED);
    expect(await as(CREATOR, remove, [path])).toHaveLength(1);
  });

  it('úložiště přijme jen obrázky do 5 MB', async () => {
    const { rows } = await db.query(
      `SELECT file_size_limit::int AS size, allowed_mime_types AS types
       FROM storage.buckets WHERE id = 'checkpoint-images'`
    );
    expect(rows[0]).toEqual({
      size: 5 * 1024 * 1024,
      types: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
    });
  });
});

describe('shovívavé porovnání odpovědí', () => {
  it.each([
    'Kašna',
    '  PŘÍLIŠ   žluťoučký\u00a0kůň!? ',
    'věž.',
    '1 234,5',
    'Ångström',
    '...',
    ' ! ',
    '',
    'řeka\tVltava\n',
    '„uvozovky“',
  ])('databáze a aplikace upraví %j stejně', async (answer) => {
    const { rows } = await db.query<{ text: string; hash: string | null }>(
      'SELECT normalize_loose_answer($1) AS text, puzzle_answer_loose_hash($1) AS hash',
      [answer]
    );
    expect(rows[0]?.text).toBe(normalizeLooseAnswer(answer));
    expect(rows[0]?.hash).toBe(await hashLooseAnswer(answer));
  });
});

describe('soukromí a úklid', () => {
  it('výchozí jméno hráče neprozradí e-mail a e-mail nikdo nepřečte', async () => {
    const [profile] = await as<{ username: string }>(
      null,
      'SELECT username FROM profiles WHERE id = $1',
      [CREATOR]
    );
    expect(profile?.username).toMatch(/^hrac_/);
    expect(profile?.username).not.toContain('tvurce');
    await expect(as(PLAYER, 'SELECT email FROM profiles')).rejects.toMatchObject(DENIED);
  });

  it('cizí profil nejde přejmenovat', async () => {
    const rename = 'UPDATE profiles SET username = $2 WHERE id = $1 RETURNING id';
    expect(await as(RIVAL, rename, [PLAYER, 'ukradeno'])).toEqual([]);
    expect(await as(PLAYER, rename, [PLAYER, 'Pátrač'])).toHaveLength(1);
  });

  it('pomocné funkce nejdou volat z klienta', async () => {
    await expect(as(PLAYER, 'SELECT can_access_game(gen_random_uuid())')).rejects.toMatchObject(
      DENIED
    );
  });

  it('polohu hráče vidí on sám a tvůrce hry', async () => {
    const [session] = await as<{ id: string }>(
      PLAYER,
      `SELECT id FROM game_sessions WHERE status = 'active'`
    );
    await as(
      PLAYER,
      'INSERT INTO player_locations (session_id, latitude, longitude) VALUES ($1, 50, 14)',
      [session?.id]
    );
    const select = 'SELECT session_id FROM player_locations';
    expect(await as(PLAYER, select)).toHaveLength(1);
    expect(await as(CREATOR, select)).toHaveLength(1);
    expect(await as(RIVAL, select)).toEqual([]);
  });

  it('všechna pravidla vyhodnotí přihlášeného jen jednou na dotaz', async () => {
    const { rows } = await db.query(
      `SELECT policyname FROM pg_policies
       WHERE schemaname = 'public' AND concat(qual, with_check) LIKE '%auth.uid()%'
         AND concat(qual, with_check) NOT ILIKE '%select auth.uid()%'`
    );
    expect(rows).toEqual([]);
  });
});
