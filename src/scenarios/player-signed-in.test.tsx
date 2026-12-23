// Scénáře přihlášeného hráče: výpadky signálu, víc zařízení a synchronizace do databáze.
// Falešné je jen to, co v testu být nemůže – server, GPS a mapa.
import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installSessionSync, syncPendingSessions } from '../lib/playerSessions';
import { server } from '../test/fakeSupabase';
import {
  button,
  click,
  confirmCoordinates,
  expectVictory,
  finishInfo,
  finishPuzzle,
  openApp,
  point,
  resetWorld,
  seedGame,
  startPlaying,
  switchDevice,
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

const riddle = (title: string, n: number, puzzle_answer: string) =>
  point(title, n, { type: 'puzzle', puzzle_answer });

const dms = (degrees: number, direction: 'N' | 'E') => ({
  degrees,
  minutes: 0,
  seconds: 0,
  direction,
});

// Pět bodů všech typů
const LONG_TRAIL = [
  point('Brána', 0),
  riddle('Kašna', 1, 'Lví hlava'),
  // CoordinatePicker začíná na 50° N 14° E, takže jde rovnou potvrdit správně
  point('Rozcestí', 2, {
    type: 'input',
    secret_solution: { latitude: dms(50, 'N'), longitude: dms(14, 'E') },
  }),
  riddle('Studna', 3, '12'),
  point('Věž', 4),
];

const SHORT_TRAIL = [point('Brána', 0), point('Kašna', 1), point('Věž', 2)];

const playUrl = (gameId: string) => `/games/${gameId}/game`;
const sync = () => act(() => syncPendingSessions());

let stopSync: () => void;

beforeEach(async () => {
  resetWorld();
  await syncPendingSessions(); // doběhnutí z předchozího testu
  server.addUser('tvurce', 'Tvůrce');
  server.addUser('hrac', 'Hráč');
  stopSync = installSessionSync();
});

afterEach(() => stopSync());

describe('přihlášený hráč', () => {
  beforeEach(() => {
    server.userId = 'hrac';
  });

  it('ztratí signál, obnoví stránku, dohraje bez sítě a výsledek se po návratu signálu uloží', async () => {
    const gameId = await seedGame(LONG_TRAIL);
    openApp(playUrl(gameId));
    await startPlaying();
    await finishInfo(0, 'Brána');
    await waitFor(() =>
      expect(server.sessions(gameId)[0]).toMatchObject({ current_checkpoint_index: 1 })
    );

    // Nejdřív slabý signál (telefon hlásí připojení), pak úplný výpadek
    server.setReachable(false);
    await finishPuzzle(1, 'Kašna', 'lvi hlava');
    act(() => server.setOnline(false));
    openApp(playUrl(gameId));
    expect(await screen.findByText(/Pokračuješ bodem 3 z 5/)).toBeInTheDocument();
    await startPlaying('Pokračovat');
    await confirmCoordinates(2, 'Rozcestí');
    await finishPuzzle(3, 'Studna', '12.');
    await finishInfo(4, 'Věž');
    await expectVictory(5, 5);
    expect(server.sessions(gameId)[0]).toMatchObject({
      status: 'active',
      current_checkpoint_index: 1,
    });

    act(() => server.setOnline(true));
    await waitFor(() =>
      expect(server.sessions(gameId)).toEqual([
        expect.objectContaining({ status: 'completed', score: 5, end_time: expect.any(String) }),
      ])
    );
  }, 20_000);

  it('začne hru úplně bez signálu a začne ji znovu dřív, než se připojí', async () => {
    const gameId = await seedGame(SHORT_TRAIL);
    // Hru si doma jen prohlédne, tím se uloží do telefonu
    openApp(`/games/${gameId}`);
    await button('Hrát');
    act(() => server.setOnline(false));

    openApp(playUrl(gameId));
    await startPlaying();
    await finishInfo(0, 'Brána');
    await finishInfo(1, 'Kašna');

    openApp(playUrl(gameId));
    await click('Začít znovu');
    await click('Ano, znovu');
    await startPlaying('Vyrazit!');
    await finishInfo(0, 'Brána');
    expect(server.sessions(gameId)).toEqual([]);

    act(() => server.setOnline(true));
    await waitFor(() => expect(server.sessions(gameId)).toHaveLength(2));
    await sync();
    const byStatus = Object.fromEntries(server.sessions(gameId).map((s) => [s.status, s]));
    expect(byStatus.abandoned).toMatchObject({ current_checkpoint_index: 2 });
    expect(byStatus.active).toMatchObject({ current_checkpoint_index: 1 });
  }, 20_000);

  it('začne znovu při výpadku hru, kterou server pořád vede jako rozehranou', async () => {
    const gameId = await seedGame(SHORT_TRAIL);
    openApp(playUrl(gameId));
    await startPlaying();
    await finishInfo(0, 'Brána');
    await finishInfo(1, 'Kašna');
    await waitFor(() =>
      expect(server.sessions(gameId)[0]).toMatchObject({ current_checkpoint_index: 2 })
    );

    server.setReachable(false);
    openApp(playUrl(gameId));
    await click('Začít znovu');
    await click('Ano, znovu');
    expect(await button('Vyrazit!')).toBeInTheDocument();

    // Signál se vrátí a hráč stránku obnoví: stará hra nesmí ožít
    server.setReachable(true);
    openApp(playUrl(gameId));
    expect(await button('Vyrazit!')).toBeInTheDocument();
    await startPlaying();
    await finishInfo(0, 'Brána');
    await sync();
    await waitFor(() =>
      expect(server.sessions(gameId)).toEqual([
        expect.objectContaining({ status: 'abandoned', current_checkpoint_index: 2 }),
        expect.objectContaining({ status: 'active', current_checkpoint_index: 1 }),
      ])
    );
  }, 20_000);

  it('začne znovu online, i když server ukončení staré hry napoprvé odmítne', async () => {
    const gameId = await seedGame(SHORT_TRAIL);
    openApp(playUrl(gameId));
    await startPlaying();
    await finishInfo(0, 'Brána');
    await sync();

    // Bez potíží: stará hra se ukončí a hned běží nová
    openApp(playUrl(gameId));
    await click('Začít znovu');
    await click('Ano, znovu');
    await startPlaying();
    await finishInfo(0, 'Brána');
    await finishInfo(1, 'Kašna');
    await sync();
    expect(server.sessions(gameId).map((s) => s.status)).toEqual(['abandoned', 'active']);

    // Server chvíli vrací chybu: stará hra je u něj dál rozehraná, ale ožít nesmí
    server.rejectedGameIds.add(gameId);
    openApp(playUrl(gameId));
    await click('Začít znovu');
    await click('Ano, znovu');
    await startPlaying();
    await finishInfo(0, 'Brána');
    server.rejectedGameIds.clear();
    await sync();
    expect(server.sessions(gameId)).toEqual([
      expect.objectContaining({ status: 'abandoned', current_checkpoint_index: 1 }),
      expect.objectContaining({ status: 'abandoned', current_checkpoint_index: 2 }),
      expect.objectContaining({ status: 'active', current_checkpoint_index: 1 }),
    ]);
  }, 20_000);

  it('střídá dva telefony a vždy platí ten postup, který je dál', async () => {
    const gameId = await seedGame(LONG_TRAIL);
    openApp(playUrl(gameId));
    await startPlaying();
    await finishInfo(0, 'Brána');
    await sync();

    // Tablet převezme postup a dojde dál
    switchDevice('tablet');
    openApp(playUrl(gameId));
    expect(await screen.findByText(/Pokračuješ bodem 2 z 5/)).toBeInTheDocument();
    await startPlaying('Pokračovat');
    await finishPuzzle(1, 'Kašna', 'lví hlava');
    await confirmCoordinates(2, 'Rozcestí');
    await waitFor(() =>
      expect(server.sessions(gameId)[0]).toMatchObject({ current_checkpoint_index: 3 })
    );

    // Telefon se vrátí, převezme postup z tabletu a hru dohraje
    switchDevice('telefon');
    openApp(playUrl(gameId));
    expect(await screen.findByText(/Pokračuješ bodem 4 z 5/)).toBeInTheDocument();
    await startPlaying('Pokračovat');
    await finishPuzzle(3, 'Studna', '12');
    await finishInfo(4, 'Věž');
    await expectVictory(5, 5);
    await waitFor(() =>
      expect(server.sessions(gameId)).toEqual([
        expect.objectContaining({ status: 'completed', score: 5 }),
      ])
    );

    // Na tabletu dokončená hra znovu neožije
    switchDevice('tablet');
    openApp(playUrl(gameId));
    expect(await button('Vyrazit!')).toBeInTheDocument();
  }, 20_000);

  it('jedna hra, kterou server odmítá, nezdrží odeslání ostatních', async () => {
    const broken = await seedGame(SHORT_TRAIL, { title: 'Vadná' });
    const healthy = await seedGame(SHORT_TRAIL, { title: 'Zdravá' });
    for (const gameId of [broken, healthy]) {
      openApp(playUrl(gameId));
      await startPlaying();
      await finishInfo(0, 'Brána');
      await sync();
    }
    server.setReachable(false);
    for (const gameId of [broken, healthy]) {
      openApp(playUrl(gameId));
      await startPlaying('Pokračovat');
      await finishInfo(1, 'Kašna');
    }

    server.rejectedGameIds.add(broken);
    server.setReachable(true);
    await sync();
    expect(server.sessions(healthy)[0]).toMatchObject({ current_checkpoint_index: 2 });
    expect(server.sessions(broken)[0]).toMatchObject({ current_checkpoint_index: 1 });

    // Nic se nezahodilo: jakmile překážka zmizí, odejde i ta první
    server.rejectedGameIds.clear();
    await sync();
    expect(server.sessions(broken)[0]).toMatchObject({ current_checkpoint_index: 2 });
  }, 20_000);

  it('sdílí polohu s organizátorem jen během hry', async () => {
    const gameId = await seedGame(SHORT_TRAIL, { shareLocation: true });
    openApp(playUrl(gameId));
    expect(await screen.findByText(/sdílí tvoji polohu/)).toBeInTheDocument();
    await startPlaying();
    expect(server.tables.player_locations).toEqual([]);
    await finishInfo(0, 'Brána');
    await waitFor(() => expect(server.tables.player_locations).toHaveLength(1));
    await finishInfo(1, 'Kašna');
    await finishInfo(2, 'Věž');
    await expectVictory(3, 3);
    await waitFor(() => expect(server.tables.player_locations).toEqual([]));
  }, 20_000);
});
