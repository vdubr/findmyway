// Náhrada Supabase v paměti pro scénářové testy. Napodobuje jen to, co aplikace používá,
// včetně pravidel, na kterých scénáře stojí (kdo co vidí, jedna rozehraná hra, otisky řešení).
// Že se stejně chová skutečná databáze, ověřuje src/scenarios/database.test.ts.
import type { SaveCheckpointInput } from '../types';
import { hashDms, hashLooseAnswer, hashPuzzleAnswer } from '../utils/answerCheck';

type Row = Record<string, unknown> & { id: string };
type Table = 'profiles' | 'games' | 'checkpoints' | 'game_sessions' | 'player_locations';
type AuthListener = (event: string, session: { user: { id: string } } | null) => void;

interface DbError {
  code: string;
  message: string;
}

class FakeServer {
  tables: Record<Table, Row[]> = {
    profiles: [],
    games: [],
    checkpoints: [],
    game_sessions: [],
    player_locations: [],
  };
  secrets = new Map<string, { secret_solution: unknown; puzzle_answer: string | null }>();
  files: string[] = [];
  userId: string | null = null;
  // Hry, jejichž session server právě neumí uložit (dočasná chyba)
  rejectedGameIds = new Set<string>();
  private reachable = true;
  private listeners = new Set<AuthListener>();
  private sequence = 0;

  reset(): void {
    for (const table of Object.keys(this.tables) as Table[]) this.tables[table] = [];
    this.secrets.clear();
    this.files = [];
    this.userId = null;
    this.rejectedGameIds.clear();
    this.listeners.clear();
    this.setOnline(true);
  }

  newId(): string {
    return `00000000-0000-4000-8000-${String(++this.sequence).padStart(12, '0')}`;
  }

  now(): string {
    return new Date(Date.now() + this.sequence++).toISOString();
  }

  addUser(id: string, username: string): void {
    this.tables.profiles.push({ id, username, avatar_url: null });
  }

  signIn(userId: string | null): void {
    this.userId = userId;
    this.emit(userId ? 'SIGNED_IN' : 'SIGNED_OUT');
  }

  // Výpadek signálu, který telefon pozná
  setOnline(online: boolean): void {
    this.reachable = online;
    Object.defineProperty(navigator, 'onLine', { value: online, configurable: true });
    window.dispatchEvent(new Event(online ? 'online' : 'offline'));
  }

  // Telefon hlásí připojení, ale požadavky neprojdou
  setReachable(reachable: boolean): void {
    this.reachable = reachable;
  }

  get isReachable(): boolean {
    return this.reachable;
  }

  subscribe(listener: AuthListener): () => void {
    this.listeners.add(listener);
    queueMicrotask(() => listener('INITIAL_SESSION', this.authSession()));
    return () => this.listeners.delete(listener);
  }

  authSession() {
    return this.userId ? { user: { id: this.userId } } : null;
  }

  canSeeGame(game: Row | undefined): boolean {
    return (
      !!game &&
      (game.creator_id === this.userId || (game.is_public === true && game.status === 'published'))
    );
  }

  ownsGame(gameId: unknown): boolean {
    return this.tables.games.some((g) => g.id === gameId && g.creator_id === this.userId);
  }

  visible(table: Table, row: Row): boolean {
    if (table === 'games') return this.canSeeGame(row);
    if (table === 'checkpoints') {
      return this.canSeeGame(this.tables.games.find((g) => g.id === row.game_id));
    }
    if (table === 'game_sessions') {
      return row.user_id === this.userId || this.ownsGame(row.game_id);
    }
    return true;
  }

  gameCheckpoints(gameId: string): Row[] {
    return this.tables.checkpoints
      .filter((cp) => cp.game_id === gameId)
      .sort((a, b) => Number(a.order_index) - Number(b.order_index));
  }

  sessions(gameId: string): Row[] {
    return this.tables.game_sessions.filter((s) => s.game_id === gameId);
  }

  // Atomické uložení bodů jako RPC save_game_checkpoints
  async saveCheckpoints(gameId: string, items: SaveCheckpointInput[]): Promise<Row[]> {
    const saved = await Promise.all(
      items.map(async (item): Promise<Row> => {
        const { secret_solution, puzzle_answer, id, ...columns } = item;
        const existing = this.tables.checkpoints.find((cp) => cp.id === id);
        const newId = existing?.id ?? this.newId();
        this.secrets.set(newId, { secret_solution, puzzle_answer });
        return {
          created_at: this.now(),
          updated_at: this.now(),
          ...structuredClone(columns),
          id: newId,
          game_id: gameId,
          answer_hash: await hashPuzzleAnswer(puzzle_answer),
          answer_hash_loose: await hashLooseAnswer(puzzle_answer),
          solution_lat_hash: secret_solution ? await hashDms(secret_solution.latitude) : null,
          solution_lng_hash: secret_solution ? await hashDms(secret_solution.longitude) : null,
        };
      })
    );
    this.tables.checkpoints = [
      ...this.tables.checkpoints.filter((cp) => cp.game_id !== gameId),
      ...saved,
    ];
    return this.gameCheckpoints(gameId);
  }

  private emit(event: string): void {
    for (const listener of this.listeners) listener(event, this.authSession());
  }
}

export const server = new FakeServer();

const denied: DbError = { code: '42501', message: 'permission denied' };

class Query implements PromiseLike<{ data: unknown; error: DbError | null; count?: number }> {
  private action: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select';
  private values: Record<string, unknown> = {};
  private filters: [string, unknown][] = [];
  private columns = '*';
  private newestFirst = false;
  private mode: 'many' | 'single' | 'maybeSingle' = 'many';

  private table: Table;

  constructor(table: Table) {
    this.table = table;
  }

  select(columns = '*') {
    this.columns = columns;
    return this;
  }
  insert(values: Record<string, unknown>) {
    this.action = 'insert';
    this.values = values;
    return this;
  }
  update(values: Record<string, unknown>) {
    this.action = 'update';
    this.values = values;
    return this;
  }
  upsert(values: Record<string, unknown>) {
    this.action = 'upsert';
    this.values = values;
    return this;
  }
  delete() {
    this.action = 'delete';
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push([column, value]);
    return this;
  }
  order(column: string, options: { ascending?: boolean } = {}) {
    this.newestFirst = column === 'created_at' && options.ascending === false;
    return this;
  }
  single() {
    this.mode = 'single';
    return this;
  }
  maybeSingle() {
    this.mode = 'maybeSingle';
    return this;
  }

  then<A, B>(
    resolve?: ((value: { data: unknown; error: DbError | null }) => A | PromiseLike<A>) | null,
    reject?: ((reason: unknown) => B | PromiseLike<B>) | null
  ): Promise<A | B> {
    return Promise.resolve()
      .then(() => this.run())
      .then(resolve, reject);
  }

  private run(): { data: unknown; error: DbError | null; count?: number } {
    if (!server.isReachable) {
      return { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } };
    }
    const result = this.execute();
    if (!Array.isArray(result)) return { data: null, error: result };

    const rows = result.map((row) => this.embed(structuredClone(row)));
    if (this.mode === 'many') return { data: rows, error: null, count: rows.length };
    if (this.mode === 'single' && rows.length !== 1) {
      return { data: null, error: { code: 'PGRST116', message: 'no rows' } };
    }
    return { data: rows[0] ?? null, error: null };
  }

  private execute(): Row[] | DbError {
    const rows = server.tables[this.table];
    const matching = rows.filter(
      (row) =>
        server.visible(this.table, row) &&
        this.filters.every(([column, value]) => row[column] === value)
    );
    if (this.action === 'select') {
      if (!this.newestFirst) return matching;
      return [...matching].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    }
    if (this.action === 'insert') return this.insertRow(rows);
    if (this.action === 'upsert') {
      const existing = rows.find((row) => row.session_id === this.values.session_id);
      if (existing) return [Object.assign(existing, this.values)];
      return this.insertRow(rows);
    }

    const writable = matching.filter((row) => this.canWrite(row));
    if (this.action === 'delete') {
      server.tables[this.table] = rows.filter((row) => !writable.includes(row));
      return writable;
    }
    if (writable.some((row) => server.rejectedGameIds.has(String(row.game_id)))) {
      return { code: 'XX000', message: 'internal error' };
    }
    return writable.map((row) => Object.assign(row, structuredClone(this.values)));
  }

  private canWrite(row: Row): boolean {
    if (this.table === 'games') return row.creator_id === server.userId;
    if (this.table === 'game_sessions') return row.user_id === server.userId;
    return true;
  }

  private insertRow(rows: Row[]): Row[] | DbError {
    if (this.table === 'game_sessions') {
      const { user_id, game_id } = this.values;
      const game = server.tables.games.find((g) => g.id === game_id);
      if (!server.userId || user_id !== server.userId || !server.canSeeGame(game)) return denied;
      if (server.rejectedGameIds.has(String(game_id))) {
        return { code: 'XX000', message: 'internal error' };
      }
      const duplicate = rows.some(
        (row) =>
          row.id === this.values.id ||
          (this.values.status === 'active' &&
            row.user_id === user_id &&
            row.game_id === game_id &&
            row.status === 'active')
      );
      if (duplicate) return { code: '23505', message: 'duplicate key' };
    }
    if (this.table === 'games' && !server.userId) return denied;
    const defaults =
      this.table === 'games'
        ? { creator_id: server.userId, status: 'draft', tags: [], description: null }
        : {};
    const row: Row = {
      id: server.newId(),
      created_at: server.now(),
      updated_at: server.now(),
      ...defaults,
      ...structuredClone(this.values),
    };
    rows.push(row);
    return [row];
  }

  private embed(row: Row): Row {
    if (this.table === 'games' && this.columns.includes('checkpoints(')) {
      row.checkpoints = structuredClone(server.gameCheckpoints(row.id));
      row.creator = server.tables.profiles.find((p) => p.id === row.creator_id) ?? null;
    }
    if (this.table === 'checkpoints' && this.columns.includes('checkpoint_secrets')) {
      row.secret = server.ownsGame(row.game_id) ? (server.secrets.get(row.id) ?? null) : null;
    }
    return row;
  }
}

const networkFailure = { code: '', message: 'TypeError: Failed to fetch' };

export const supabase = {
  from: (table: Table) => new Query(table),

  rpc: async (_name: string, args: { p_game_id: string; p_checkpoints: SaveCheckpointInput[] }) => {
    if (!server.isReachable) return { data: null, error: networkFailure };
    if (!server.ownsGame(args.p_game_id)) return { data: null, error: denied };
    return {
      data: structuredClone(await server.saveCheckpoints(args.p_game_id, args.p_checkpoints)),
      error: null,
    };
  },

  auth: {
    getSession: async () => ({ data: { session: server.authSession() }, error: null }),
    onAuthStateChange: (listener: AuthListener) => ({
      data: { subscription: { unsubscribe: server.subscribe(listener) } },
    }),
    signOut: async () => {
      server.signIn(null);
      return { error: null };
    },
  },

  storage: {
    from: (bucket: string) => ({
      upload: async (path: string) => {
        if (!server.isReachable) return { error: networkFailure };
        if (!server.ownsGame(path.split('/')[0])) {
          return { error: { message: 'new row violates row-level security policy' } };
        }
        server.files.push(path);
        return { error: null };
      },
      getPublicUrl: (path: string) => ({
        data: { publicUrl: `https://uloziste.test/${bucket}/${path}` },
      }),
    }),
  },
};
