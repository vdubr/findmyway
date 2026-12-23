// Scénáře, kdy tvůrce mění hru, zatímco ji někdo hraje.
// Falešné je jen to, co v testu být nemůže – server, GPS a mapa.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installSessionSync, syncPendingSessions } from '../lib/playerSessions';
import { server } from '../test/fakeSupabase';
import {
  arriveAt,
  click,
  editGame,
  expectVictory,
  finishInfo,
  openApp,
  openTask,
  point,
  press,
  resetWorld,
  seedGame,
  startPlaying,
} from '../test/scenarioApp';

vi.mock('../lib/supabase', () => import('../test/fakeSupabase'));
vi.mock('../utils/constants', async (original) => ({
  ...(await original<typeof import('../utils/constants')>()),
  CHECKPOINT_COMPLETE_DELAY: 0,
}));
vi.mock('../features/map/components/MapComponent', () => ({ default: () => null }));
vi.mock('../features/map/components/MiniMapPicker', () => ({ default: () => null }));
vi.mock('../features/game/components/GamesMapView', () => ({ default: () => null }));
vi.mock('../features/admin/components/LivePlayersMap', () => ({ default: () => null }));

const SHORT_TRAIL = [point('Brána', 0), point('Kašna', 1), point('Věž', 2)];

const playUrl = (gameId: string) => `/games/${gameId}/game`;

let stopSync: () => void;

beforeEach(async () => {
  resetWorld();
  await syncPendingSessions(); // doběhnutí z předchozího testu
  server.addUser('tvurce', 'Tvůrce');
  server.addUser('hrac', 'Hráč');
  stopSync = installSessionSync();
});

afterEach(() => stopSync());

describe('tvůrce mění hru, zatímco ji někdo hraje', () => {
  // Hráč má za sebou Bránu a Kašnu a míří ke třetímu bodu
  async function playTwoPoints(): Promise<string> {
    server.userId = 'hrac';
    const gameId = await seedGame([...SHORT_TRAIL, point('Most', 3)]);
    openApp(playUrl(gameId));
    await startPlaying();
    await finishInfo(0, 'Brána');
    await finishInfo(1, 'Kašna');
    return gameId;
  }

  it('bod vložený na začátek hráče nevrátí ke splněným bodům', async () => {
    const gameId = await playTwoPoints();
    await editGame(gameId, (points) => [point('Novinka', 9), ...points]);
    openApp(playUrl(gameId));
    expect(await screen.findByText(/Pokračuješ bodem 4 z 5/)).toBeInTheDocument();
    await startPlaying('Pokračovat');
    await finishInfo(2, 'Věž');
    await finishInfo(3, 'Most');
    await expectVictory(4, 5);
  });

  it('smazání splněného bodu nepřeskočí ten, ke kterému hráč jde', async () => {
    const gameId = await playTwoPoints();
    await editGame(gameId, (points) => points.slice(1));
    openApp(playUrl(gameId));
    expect(await screen.findByText(/Pokračuješ bodem 2 z 3/)).toBeInTheDocument();
    await startPlaying('Pokračovat');
    await finishInfo(2, 'Věž');
    await finishInfo(3, 'Most');
    await expectVictory(3, 3);
    await waitFor(() => expect(server.sessions(gameId)[0]).toMatchObject({ score: 3 }));
  });

  it('cíl přesunutý na konec a nový bod před ním nepřipraví hráče o žádný bod', async () => {
    const gameId = await playTwoPoints();
    // Nové pořadí: Brána, Kašna, Lávka (nová), Most, Věž
    await editGame(gameId, ([gate, fountain, tower, bridge]) =>
      [gate, fountain, point('Lávka', 9), bridge, tower].filter((cp) => cp !== undefined)
    );
    openApp(playUrl(gameId));
    expect(await screen.findByText(/Pokračuješ bodem 3 z 5/)).toBeInTheDocument();
    await startPlaying('Pokračovat');
    await finishInfo(9, 'Lávka');
    await finishInfo(3, 'Most');
    await finishInfo(2, 'Věž');
    await expectVictory(5, 5);
  });

  it('rozdělaný úkol zůstane otevřený, i když tvůrce mezitím změní pořadí', async () => {
    const gameId = await playTwoPoints();
    await arriveAt(2, 'Věž');
    await editGame(gameId, ([gate, fountain, tower, bridge]) =>
      [gate, fountain, point('Lávka', 9), bridge, tower].filter((cp) => cp !== undefined)
    );
    openApp(playUrl(gameId));
    await startPlaying('Pokračovat');
    await click('Podívej se, co tu je');
    press(await openTask('Věž'), 'Pokračovat');
    await expectVictory(3, 5);
  });

  it('smazání cílového bodu pošle hráče na další nesplněný', async () => {
    const gameId = await playTwoPoints();
    await editGame(gameId, (points) => points.filter((cp) => cp.content.title !== 'Věž'));
    openApp(playUrl(gameId));
    await startPlaying('Pokračovat');
    await finishInfo(3, 'Most');
    await expectVictory(3, 3);
  });

  it('po přeházení bodů se žádný splněný nehraje podruhé', async () => {
    const gameId = await playTwoPoints();
    // Nové pořadí: Věž, Brána, Most, Kašna
    await editGame(gameId, ([gate, fountain, tower, bridge]) =>
      [tower, gate, bridge, fountain].filter((cp) => cp !== undefined)
    );
    openApp(playUrl(gameId));
    await startPlaying('Pokračovat');
    await finishInfo(2, 'Věž');
    await finishInfo(3, 'Most');
    await expectVictory(4, 4);
  });

  it('když tvůrce smaže všechny zbývající body, hra je dokončená', async () => {
    const gameId = await playTwoPoints();
    await editGame(gameId, (points) => points.slice(0, 2));
    openApp(playUrl(gameId));
    await expectVictory(2, 2);
    expect(screen.queryByRole('button', { name: 'Pokračovat' })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(server.sessions(gameId)[0]).toMatchObject({ status: 'completed', score: 2 })
    );
  });

  it('úkol bez řešení hráče nezastaví', async () => {
    const gameId = await seedGame([
      point('Brána', 0),
      point('Hádanka bez odpovědi', 1, { type: 'puzzle' }),
      point('Souřadnice bez řešení', 2, { type: 'input' }),
    ]);
    openApp(playUrl(gameId));
    await startPlaying();
    await finishInfo(0, 'Brána');
    const task = await arriveAt(1, 'Hádanka bez odpovědi');
    expect(within(task).getByText(/chybí řešení/)).toBeInTheDocument();
    await finishInfo(1, 'Hádanka bez odpovědi');
    await finishInfo(2, 'Souřadnice bez řešení');
    await expectVictory(3, 3);
  });
});
