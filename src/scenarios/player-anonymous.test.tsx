// Scénáře nepřihlášeného hráče a seznamu her: skutečné stránky, herní stav i offline úložiště.
// Falešné je jen to, co v testu být nemůže – server, GPS a mapa.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installSessionSync, syncPendingSessions } from '../lib/playerSessions';
import { server } from '../test/fakeSupabase';
import {
  answer,
  arriveAt,
  button,
  click,
  confirmCoordinates,
  expectVictory,
  finishInfo,
  finishPuzzle,
  gps,
  openApp,
  openTask,
  point,
  press,
  resetWorld,
  seedGame,
  spot,
  startPlaying,
  taskClosed,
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

describe('nepřihlášený hráč', () => {
  it('projde celou stezku od seznamu her po poklad, s nepřesnou GPS, chybami i obnovením stránky', async () => {
    const gameId = await seedGame(LONG_TRAIL, { title: 'Hradní okruh', allowSkip: true });

    // Najde hru v seznamu a otevře ji
    const router = openApp('/games');
    fireEvent.click(await screen.findByText('Hradní okruh'));
    await click('Hrát');
    expect(router.state.location.pathname).toBe(playUrl(gameId));
    expect(screen.queryByRole('button', { name: 'Začít znovu' })).not.toBeInTheDocument();
    await startPlaying();

    // Příliš hrubá poloha bod neuzná, jen to vysvětlí
    gps.moveTo(spot(0), 200);
    expect(await screen.findByText(/Už jsi blízko/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Brána' })).not.toBeInTheDocument();
    await finishInfo(0, 'Brána');

    // Špatná odpověď nepustí dál, správná bez háčků a s mezerami ano
    const task = await arriveAt(1, 'Kašna');
    await answer(task, 'orel');
    expect(await within(task).findByText(/Skoro/)).toBeInTheDocument();

    // Uprostřed hádanky se stránka obnoví a hráč už stojí jinde: úkol zůstane dostupný
    openApp(playUrl(gameId));
    expect(await screen.findByText(/Pokračuješ bodem 2 z 5/)).toBeInTheDocument();
    await startPlaying('Pokračovat');
    gps.moveTo({ latitude: 50.02, longitude: 14 });
    await click('Podívej se, co tu je');
    await answer(await openTask('Kašna'), '  LVI   hlava ');
    await taskClosed('Kašna');

    // Souřadnice
    await confirmCoordinates(2, 'Rozcestí');

    // Studnu přeskočí, takže se nezapočítá
    const well = await arriveAt(3, 'Studna');
    press(well, 'Přeskočit úkol');
    await finishInfo(4, 'Věž');
    await expectVictory(4, 5);

    // Nic nešlo do databáze a příště začíná od začátku
    expect(server.tables.game_sessions).toEqual([]);
    openApp(playUrl(gameId));
    expect(await button('Vyrazit!')).toBeInTheDocument();
  }, 20_000);

  it('po zákazu polohy dostane nový pokus a po povolení hraje dál', async () => {
    const gameId = await seedGame(SHORT_TRAIL);
    gps.denied = true;
    openApp(playUrl(gameId));
    await startPlaying();
    expect(await screen.findByText(/Přístup k poloze byl zamítnut/)).toBeInTheDocument();

    // Druhý marný pokus chybu znovu ukáže
    await click('Zkusit znovu');
    expect(await screen.findByText(/Přístup k poloze byl zamítnut/)).toBeInTheDocument();

    gps.denied = false;
    await click('Zkusit znovu');
    await finishInfo(0, 'Brána');
    expect(screen.queryByText(/zamítnut/)).not.toBeInTheDocument();
  });

  it('dohraje i v prohlížeči, který nedovolí nic uložit', async () => {
    const gameId = await seedGame(SHORT_TRAIL);
    const refuse = () => {
      throw new DOMException('denied', 'SecurityError');
    };
    const spies = (['getItem', 'setItem', 'removeItem'] as const).map((method) =>
      vi.spyOn(Storage.prototype, method).mockImplementation(refuse)
    );
    try {
      openApp(playUrl(gameId));
      await startPlaying();
      await finishInfo(0, 'Brána');
      await finishInfo(1, 'Kašna');
      await finishInfo(2, 'Věž');
      await expectVictory(3, 3);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('přihlásí se uprostřed hry a pokračuje pod účtem tam, kde byl', async () => {
    const gameId = await seedGame(LONG_TRAIL);
    openApp(playUrl(gameId));
    await startPlaying();
    await finishInfo(0, 'Brána');
    await finishPuzzle(1, 'Kašna', 'lví hlava');
    const anonymous = Object.entries({ ...localStorage }).find(([, v]) => v.includes('"anonymous'));
    expect(anonymous).toBeDefined();

    server.signIn('hrac');
    openApp(playUrl(gameId));
    expect(await screen.findByText(/Pokračuješ bodem 3 z 5/)).toBeInTheDocument();
    await sync();
    expect(server.sessions(gameId)).toEqual([
      expect.objectContaining({ user_id: 'hrac', status: 'active', current_checkpoint_index: 2 }),
    ]);

    // Po odhlášení na stejném telefonu už anonymní postup nezůstal
    server.signIn(null);
    openApp(playUrl(gameId));
    expect(await button('Vyrazit!')).toBeInTheDocument();
  }, 20_000);
});

describe('seznam her bez signálu', () => {
  it('ukáže naposledy stažené hry a dovolí vybranou rozehrát', async () => {
    const gameId = await seedGame(SHORT_TRAIL, { title: 'Lesní stezka' });
    openApp('/games');
    fireEvent.click(await screen.findByText('Lesní stezka'));
    await button('Hrát');

    act(() => server.setOnline(false));
    openApp('/games');
    fireEvent.click(await screen.findByText('Lesní stezka'));
    await click('Hrát');
    await startPlaying();
    await finishInfo(0, 'Brána');
    expect(gameId).toBeTruthy();
  });

  it('koncepty z telefonu neuvidí nikdo jiný než jejich autor', async () => {
    await seedGame(SHORT_TRAIL, { title: 'Tajný koncept', status: 'draft' });
    server.userId = 'tvurce';
    openApp('/games?draft=true');
    expect(await screen.findByText('Tajný koncept')).toBeInTheDocument();

    act(() => server.setOnline(false));
    openApp('/games?draft=true');
    expect(await screen.findByText('Tajný koncept')).toBeInTheDocument();

    act(() => server.setOnline(true));
    server.userId = 'hrac';
    openApp('/games?draft=true');
    await waitFor(() => expect(screen.queryByRole('progressbar')).not.toBeInTheDocument());
    expect(screen.queryByText('Tajný koncept')).not.toBeInTheDocument();
  });
});
