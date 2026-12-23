// Kde hráč ve hře je. Tvůrce může hru upravit, zatímco ji někdo hraje, proto se postup drží
// podle ID splněných bodů, ne podle pořadového čísla.
import type { Checkpoint, SessionMetadata } from '../types';

function visitedIds(metadata: SessionMetadata): Set<string> {
  return new Set([...metadata.checkpoints_completed, ...(metadata.checkpoints_skipped ?? [])]);
}

// Index prvního nesplněného bodu od pozice `from`, nebo počet bodů, když už žádný nezbývá
export function nextUnvisitedIndex(
  checkpoints: Checkpoint[],
  metadata: SessionMetadata,
  from: number
): number {
  const visited = visitedIds(metadata);
  const index = checkpoints.findIndex((cp, i) => i >= from && !visited.has(cp.id));
  return index === -1 ? checkpoints.length : index;
}

// Index bodu, ke kterému hráč právě jde; počet bodů = hra je hotová
export function resolveCheckpointIndex(
  checkpoints: Checkpoint[],
  savedIndex: number,
  metadata: SessionMetadata
): number {
  const visited = visitedIds(metadata);
  // Hráč už na bodě stojí a řeší úkol – tam zůstane, ať tvůrce pořadí změnil jakkoli
  const reached = checkpoints.findIndex((cp) => cp.id === metadata.reached_checkpoint_id);
  if (reached !== -1 && !visited.has(checkpoints[reached]?.id ?? '')) return reached;

  // Jinak první nesplněný za posledním splněným. Pořadí ze session (opravené o mezitím smazané
  // body) rozhoduje u starších session, které si přeskočené body nepamatují.
  const ids = new Set(checkpoints.map((cp) => cp.id));
  const removed = [...visited].filter((id) => !ids.has(id)).length;
  const lastVisited = checkpoints.reduce((last, cp, i) => (visited.has(cp.id) ? i : last), -1);
  const from = Math.max(savedIndex - removed, lastVisited + 1, 0);

  const next = nextUnvisitedIndex(checkpoints, metadata, from);
  // Po přeházení bodů může nesplněný bod zůstat před už splněnými
  return next < checkpoints.length ? next : nextUnvisitedIndex(checkpoints, metadata, 0);
}

// Kolik z bodů hry má hráč splněno; mezitím smazané body se nepočítají
export function countCompleted(checkpoints: Checkpoint[], metadata: SessionMetadata): number {
  return checkpoints.filter((cp) => metadata.checkpoints_completed.includes(cp.id)).length;
}

export function hasProgress(session: {
  current_checkpoint_index: number;
  metadata: SessionMetadata;
}): boolean {
  return (
    session.current_checkpoint_index > 0 ||
    session.metadata.checkpoints_completed.length > 0 ||
    !!session.metadata.reached_checkpoint_id
  );
}
