// Herní session přihlášených hráčů: nejdřív se uloží v zařízení, do DB se dosynchronizují.
// Hráč tak může hru začít, hrát i dokončit bez signálu a po reloadu pokračuje, kde skončil.
import type { GameSession, SessionMetadata } from '../types';
import { hasLiveSession } from './currentUser';
import type { Json } from './database.types';
import { EMPTY_SESSION_METADATA, toGameSession } from './mappers';
import { errorCode, isNetworkError, isOffline, TimeoutError, withTimeout } from './network';
import { supabase } from './supabase';

const KEY_PREFIX = 'findmyway_session_';
const START_TIMEOUT = 8_000; // ms, pak se hra spustí z lokálních dat
const RETRY_INTERVAL = 30_000; // ms mezi pokusy o odeslání neuloženého postupu

// Chyby, které opakování nespraví (hra smazaná nebo stažená z publikace, neplatná data)
const PERMANENT_ERRORS = new Set(['42501', '23503', '23514', '22P02']);

interface StoredSession {
  session: GameSession;
  // ID řádku v DB; liší se od session.id, jen když se offline session sloučila s jinou aktivní
  remoteId: string;
  created: boolean; // řádek už v DB existuje
  dirty: boolean; // postup ještě není v DB
  revision: number; // roste s každou změnou, pozná změnu během odesílání
  minIndex: number; // sloučená session byla v DB dál – nižším postupem ji nepřepsat
}

// Záloha pro případ, že localStorage nejde zapsat (plné nebo zakázané úložiště)
const memory = new Map<string, StoredSession>();

function write(record: StoredSession): void {
  const key = KEY_PREFIX + record.session.id;
  try {
    localStorage.setItem(key, JSON.stringify(record));
    memory.delete(key);
  } catch (err) {
    console.warn('Postup nejde uložit do zařízení, držím ho jen v paměti:', err);
    memory.set(key, record);
  }
}

function read(sessionId: string): StoredSession | null {
  const key = KEY_PREFIX + sessionId;
  const inMemory = memory.get(key);
  if (inMemory) return inMemory;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as StoredSession) : null;
  } catch (err) {
    console.warn('Neplatná uložená session, přeskakuji:', err);
    return null;
  }
}

function remove(sessionId: string): void {
  const key = KEY_PREFIX + sessionId;
  memory.delete(key);
  try {
    localStorage.removeItem(key);
  } catch (err) {
    console.warn('Nepodařilo se smazat uloženou session:', err);
  }
}

function readAll(): StoredSession[] {
  const keys = new Set(memory.keys());
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(KEY_PREFIX)) keys.add(key);
    }
  } catch {
    // localStorage nedostupný – zbývá paměť
  }
  return [...keys]
    .map((key) => read(key.slice(KEY_PREFIX.length)))
    .filter((record): record is StoredSession => record !== null)
    .sort(
      // Ukončené před rozehranými: v DB smí být aktivní jen jedna session na hru
      (a, b) =>
        Number(a.session.status === 'active') - Number(b.session.status === 'active') ||
        a.session.start_time.localeCompare(b.session.start_time)
    );
}

function findActive(userId: string, gameId: string): StoredSession | null {
  return (
    readAll().find(
      ({ session }) =>
        session.user_id === userId && session.game_id === gameId && session.status === 'active'
    ) ?? null
  );
}

// Postup, se kterým hra začíná (hráč ji rozehrál ještě nepřihlášený)
export type SessionSeed = Pick<GameSession, 'start_time' | 'current_checkpoint_index' | 'metadata'>;

function newSession(userId: string, gameId: string, seed: SessionSeed | null): GameSession {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    user_id: userId,
    game_id: gameId,
    current_checkpoint_index: seed?.current_checkpoint_index ?? 0,
    status: 'active',
    start_time: seed?.start_time ?? now,
    end_time: null,
    score: null,
    metadata: seed?.metadata ?? { ...EMPTY_SESSION_METADATA, checkpoints_completed: [] },
    created_at: now,
    updated_at: now,
  };
}

function store(session: GameSession, state: { created: boolean; dirty: boolean }): StoredSession {
  const record: StoredSession = {
    session,
    remoteId: session.id,
    revision: 0,
    minIndex: 0,
    ...state,
  };
  write(record);
  return record;
}

// ============================================================================
// DB
// ============================================================================

function progressColumns(session: GameSession) {
  return {
    current_checkpoint_index: session.current_checkpoint_index,
    metadata: session.metadata as unknown as Json,
    status: session.status,
    end_time: session.end_time,
    score: session.score,
  };
}

async function fetchActiveRemote(userId: string, gameId: string): Promise<GameSession | null> {
  const { data, error } = await supabase
    .from('game_sessions')
    .select('*')
    .eq('user_id', userId)
    .eq('game_id', gameId)
    .eq('status', 'active')
    .maybeSingle();
  if (error) throw error;
  return data ? toGameSession(data) : null;
}

async function insertRemote(session: GameSession): Promise<void> {
  const { error } = await supabase.from('game_sessions').insert({
    id: session.id,
    user_id: session.user_id,
    game_id: session.game_id,
    start_time: session.start_time,
    ...progressColumns(session),
  });
  if (error) throw error;
}

// false = řádek v DB není (smazaná hra nebo session)
async function updateRemote(remoteId: string, session: GameSession): Promise<boolean> {
  const { data, error } = await supabase
    .from('game_sessions')
    .update(progressColumns(session))
    .eq('id', remoteId)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return data !== null;
}

type PushResult = Pick<StoredSession, 'remoteId' | 'created' | 'minIndex'>;

async function push(record: StoredSession): Promise<PushResult> {
  const { session, remoteId, minIndex } = record;

  if (record.created) {
    const behind = session.status === 'active' && session.current_checkpoint_index < minIndex;
    if (!behind && !(await updateRemote(remoteId, session))) {
      console.warn('Session už v databázi není, postup zůstává jen v zařízení');
    }
    return { remoteId, created: true, minIndex };
  }

  let duplicate: unknown;
  try {
    await insertRemote(session);
    return { remoteId, created: true, minIndex };
  } catch (err) {
    if (errorCode(err) !== '23505') throw err;
    duplicate = err;
  }

  // Duplicita: buď dřívější insert prošel a ztratila se jen odpověď, …
  if (await updateRemote(session.id, session)) return { remoteId, created: true, minIndex };

  // … nebo má hráč stejnou hru rozehranou jinde. V DB smí být jen jedna aktivní session,
  // proto se postup zapíše do ní; vyhrává ten, kdo došel dál.
  const other = await fetchActiveRemote(session.user_id, session.game_id);
  if (!other) throw duplicate; // mezitím skončila – zkusit znovu
  if (session.current_checkpoint_index >= other.current_checkpoint_index) {
    await updateRemote(other.id, session);
  }
  return { remoteId: other.id, created: true, minIndex: other.current_checkpoint_index };
}

// ============================================================================
// SYNCHRONIZACE
// ============================================================================

async function flushRecord(sessionId: string): Promise<void> {
  for (;;) {
    const record = read(sessionId);
    if (!record?.dirty) return;

    let result: PushResult;
    try {
      result = await push(record);
    } catch (err) {
      const code = errorCode(err);
      if (!isNetworkError(err) && code && PERMANENT_ERRORS.has(code)) {
        console.warn('Databáze postup odmítla, zůstává jen v zařízení:', err);
        const latest = read(sessionId);
        if (latest?.revision === record.revision) write({ ...latest, dirty: false });
        return;
      }
      throw err;
    }

    const latest = read(sessionId);
    if (!latest) return;
    const unchanged = latest.revision === record.revision;
    if (unchanged && latest.session.status !== 'active') {
      remove(sessionId);
      return;
    }
    write({ ...latest, ...result, dirty: !unchanged });
  }
}

// Odesílání běží vždy jen jedno, jinak by starší stav mohl přepsat novější
let running: Promise<void> | null = null;

async function flushAll(): Promise<void> {
  // Hry, u kterých starší session neprošla: novější musí počkat, jinak by v DB narazila
  // na pořád aktivní starou a sloučila se s ní
  const blockedGames = new Set<string>();
  for (const { session, dirty } of readAll()) {
    if (!dirty || blockedGames.has(session.game_id)) continue;
    if (!(await hasLiveSession(session.user_id))) continue;
    try {
      await flushRecord(session.id);
    } catch (err) {
      if (isNetworkError(err)) throw err; // bez sítě neprojdou ani ostatní
      console.warn('Postup jedné hry se nepodařilo odeslat, pokračuji dalšími:', err);
      blockedGames.add(session.game_id);
    }
  }
}

// Odešle neuložený postup do DB. Nikdy nevyhazuje chybu – co neprojde, zkusí se později.
export function syncPendingSessions(): Promise<void> {
  if (running) return running;
  if (isOffline() || !readAll().some((record) => record.dirty)) return Promise.resolve();
  running = flushAll()
    .catch((err) => console.warn('Postup se zatím nepodařilo odeslat, zkusím později:', err))
    .finally(() => {
      running = null;
    });
  return running;
}

// Zkoušet odeslání po návratu signálu, po probuzení aplikace a pravidelně
export function installSessionSync(): () => void {
  const sync = () => void syncPendingSessions();
  const onVisible = () => {
    if (document.visibilityState === 'visible') sync();
  };
  window.addEventListener('online', sync);
  document.addEventListener('visibilitychange', onVisible);
  const timer = setInterval(sync, RETRY_INTERVAL);
  sync();
  return () => {
    window.removeEventListener('online', sync);
    document.removeEventListener('visibilitychange', onVisible);
    clearInterval(timer);
  };
}

// ============================================================================
// VEŘEJNÉ OPERACE
// ============================================================================

async function startOnline(
  userId: string,
  gameId: string,
  fresh: GameSession,
  isLate: () => boolean
): Promise<GameSession> {
  if (!(await hasLiveSession(userId))) throw new TimeoutError();
  await syncPendingSessions();
  const remote = await fetchActiveRemote(userId, gameId);
  if (isLate()) throw new TimeoutError();

  const local = findActive(userId, gameId);
  // Neodeslaný postup v zařízení má přednost, s DB se sloučí při synchronizaci
  if (local?.dirty) return local.session;

  if (remote) {
    // V zařízení je tahle session už ukončená, jen se to do DB ještě nedostalo. Nesmí ožít,
    // nová hra zatím poběží z dat v zařízení.
    const isClosing = readAll().some(
      (r) => r.dirty && r.remoteId === remote.id && r.session.status !== 'active'
    );
    if (isClosing) throw new TimeoutError();
    if (local?.remoteId === remote.id) {
      const session = { ...remote, id: local.session.id };
      write({ ...local, session });
      return session;
    }
    if (local) remove(local.session.id);
    return store(remote, { created: true, dirty: false }).session;
  }

  // V DB aktivní session není (dokončená nebo smazaná jinde)
  if (local) remove(local.session.id);
  try {
    await insertRemote(fresh);
  } catch (err) {
    // Souběžný start (dvě záložky, StrictMode) – aktivní session mezitím vznikla jinde
    if (errorCode(err) !== '23505') throw err;
    const concurrent = await fetchActiveRemote(userId, gameId);
    if (!concurrent) throw err;
    if (isLate()) throw new TimeoutError();
    return store(concurrent, { created: true, dirty: false }).session;
  }
  if (isLate()) throw new TimeoutError();
  return store(fresh, { created: true, dirty: false }).session;
}

// Vrátí rozehranou session, nebo založí novou. Bez signálu pracuje jen s daty v zařízení.
export async function startPlayerSession(
  userId: string,
  gameId: string,
  seed: SessionSeed | null = null
): Promise<GameSession> {
  // Stejné ID pro online i offline cestu: když insert projde až po vypršení limitu,
  // pozdější synchronizace pozná vlastní řádek
  const fresh = newSession(userId, gameId, seed);

  if (!isOffline()) {
    let late = false;
    try {
      return await withTimeout(
        startOnline(userId, gameId, fresh, () => late),
        START_TIMEOUT
      );
    } catch (err) {
      late = true;
      if (!isNetworkError(err)) throw err;
      console.warn('Server není dostupný, hra běží z dat v zařízení:', err);
    }
  }

  return (findActive(userId, gameId) ?? store(fresh, { created: false, dirty: true })).session;
}

// Uloží změnu hned do zařízení a odeslání do DB spustí na pozadí
export function savePlayerSession(
  sessionId: string,
  changes: Partial<
    Pick<GameSession, 'current_checkpoint_index' | 'status' | 'end_time' | 'score'> & {
      metadata: SessionMetadata;
    }
  >
): GameSession {
  const record = read(sessionId);
  if (!record) throw new Error('Rozehraná hra v zařízení není uložená');
  const session = { ...record.session, ...changes, updated_at: new Date().toISOString() };
  write({ ...record, session, dirty: true, revision: record.revision + 1 });
  void syncPendingSessions();
  return session;
}

// ID řádku v DB, nebo null, dokud session v DB není
export function getRemoteSessionId(sessionId: string): string | null {
  const record = read(sessionId);
  return record?.created ? record.remoteId : null;
}
