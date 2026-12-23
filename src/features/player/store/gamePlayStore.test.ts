// Jádro hry: detekce příchodu na checkpoint, postup a ukládání
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../../../lib/api';
import { DEFAULT_GAME_SETTINGS } from '../../../lib/mappers';
import type { Checkpoint, Game, GameSession } from '../../../types';
import { useGamePlayStore } from './gamePlayStore';

vi.mock('../../../lib/api', () => ({
  updateSessionProgress: vi.fn().mockResolvedValue(undefined),
  completeGameSession: vi.fn().mockResolvedValue(undefined),
}));

const game = { id: 'g1', settings: { ...DEFAULT_GAME_SETTINGS } } as Game;
const checkpoints = ['a', 'b'].map(
  (id, i) => ({ id, order_index: i, latitude: 50 + i, longitude: 14, radius: 10 }) as Checkpoint
);
const session = (overrides: Partial<GameSession> = {}) =>
  ({
    id: 's1',
    current_checkpoint_index: 0,
    metadata: { hints_used: 0, wrong_attempts: 0, checkpoints_completed: [] },
    ...overrides,
  }) as GameSession;

const at = (latitude: number, accuracy: number, approximate = false) => ({
  latitude,
  longitude: 14,
  accuracy,
  approximate,
  timestamp: 0,
});

const state = () => useGamePlayStore.getState();

beforeEach(() => {
  vi.clearAllMocks();
  state().resetGame();
  state().initGame(game, checkpoints, session());
});

describe('detekce checkpointu', () => {
  it('přesná poloha v radiusu bod uzná', () => {
    state().updateUserPosition(at(50, 8));
    expect(state()).toMatchObject({ isInCheckpointRadius: true, showCheckpointContent: true });
  });

  it('přesná poloha mimo radius bod neuzná', () => {
    state().updateUserPosition(at(50.001, 8));
    expect(state().checkpointReached).toBe(false);
  });

  it.each([
    ['nepřesná GPS', at(50, 300)],
    ['hrubý odhad z Wi-Fi', at(50, 20, true)],
  ])('%s bod neuzná, jen upozorní, a přesný fix ho pak uzná', (_name, position) => {
    state().updateUserPosition(position);
    expect(state()).toMatchObject({ checkpointReached: false, isArrivalUncertain: true });
    state().updateUserPosition(at(50, 10));
    expect(state()).toMatchObject({ checkpointReached: true, isArrivalUncertain: false });
  });
});

describe('postup hry', () => {
  it('posune na další bod a uloží postup', async () => {
    state().completeCurrentCheckpoint('a');
    expect(state().currentCheckpoint?.id).toBe('b');
    await vi.waitFor(() =>
      expect(api.updateSessionProgress).toHaveBeenCalledWith(
        's1',
        1,
        expect.objectContaining({ checkpoints_completed: ['a'] })
      )
    );
  });

  it('dvojí splnění téhož bodu se ignoruje', () => {
    state().completeCurrentCheckpoint('a');
    state().completeCurrentCheckpoint('a');
    expect(state().currentCheckpointIndex).toBe(1);
  });

  it('poslední bod už jednou započtený se do skóre nepočítá podruhé', async () => {
    const metadata = { hints_used: 0, wrong_attempts: 0, checkpoints_completed: ['a', 'b'] };
    state().initGame(game, checkpoints, session({ current_checkpoint_index: 1, metadata }));
    state().completeCurrentCheckpoint('b');
    expect(state().showVictory).toBe(true);
    await vi.waitFor(() => expect(api.completeGameSession).toHaveBeenCalledWith('s1', 2));
  });

  it('přeskočení funguje jen s povolením a do skóre se nepočítá', async () => {
    state().skipCheckpoint('a');
    expect(state().currentCheckpointIndex).toBe(0);

    const skippable = { ...game, settings: { ...game.settings, allow_skip: true } };
    state().initGame(skippable, checkpoints, session());
    state().skipCheckpoint('a');
    state().completeCurrentCheckpoint('b');
    await vi.waitFor(() => expect(api.completeGameSession).toHaveBeenCalledWith('s1', 1));
  });
});
