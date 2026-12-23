// Pomůcky pro scénáře: skutečné stránky aplikace nad falešným serverem, GPS a zařízením.
// Testy musí samy mockovat ../lib/supabase, mapy a constants (viz scenarios/*.test.tsx).
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, vi } from 'vitest';
import AdminEditPage from '../features/admin/pages/AdminEditPage';
import { AuthProvider } from '../features/auth/AuthContext';
import GameDetailPage from '../features/game/pages/GameDetailPage';
import HomePage from '../features/game/pages/HomePage';
import PlayerPage from '../features/player/pages/PlayerPage';
import type { SaveCheckpointInput } from '../types';
import { server } from './fakeSupabase';

// Scénáře čekají na celé řetězy načítání a ukládání, na vytíženém stroji přes výchozí 1 s
configure({ asyncUtilTimeout: 5000 });

// === GPS ===

class FakeGps {
  denied = false;
  private watchers = new Map<
    number,
    [PositionCallback, PositionErrorCallback | null | undefined]
  >();
  private nextId = 1;
  private last: GeolocationPosition | null = null;

  reset(): void {
    this.denied = false;
    this.watchers.clear();
    this.last = null;
  }

  get isWatched(): boolean {
    return this.watchers.size > 0;
  }

  moveTo(point: { latitude: number; longitude: number }, accuracy = 5): void {
    this.last = {
      coords: { latitude: point.latitude, longitude: point.longitude, accuracy },
      timestamp: Date.now(),
    } as GeolocationPosition;
    act(() => {
      for (const [onSuccess] of this.watchers.values()) {
        if (this.last) onSuccess(this.last);
      }
    });
  }

  install(): void {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: () => undefined,
        watchPosition: (onSuccess: PositionCallback, onError?: PositionErrorCallback | null) => {
          const id = this.nextId++;
          this.watchers.set(id, [onSuccess, onError]);
          queueMicrotask(() => {
            if (this.denied) {
              act(() =>
                onError?.({
                  code: 1,
                  PERMISSION_DENIED: 1,
                  POSITION_UNAVAILABLE: 2,
                  TIMEOUT: 3,
                  message: 'denied',
                })
              );
            }
          });
          return id;
        },
        clearWatch: (id: number) => this.watchers.delete(id),
      },
    });
  }
}

export const gps = new FakeGps();

// === ZAŘÍZENÍ ===

const devices = new Map<string, Record<string, string>>();
let currentDevice = 'telefon';

// Přepne na jiný telefon: každý má vlastní úložiště
export function switchDevice(name: string): void {
  cleanup();
  devices.set(currentDevice, { ...localStorage });
  localStorage.clear();
  for (const [key, value] of Object.entries(devices.get(name) ?? {})) {
    localStorage.setItem(key, value);
  }
  currentDevice = name;
}

export function resetWorld(): void {
  cleanup();
  localStorage.clear();
  devices.clear();
  currentDevice = 'telefon';
  server.reset();
  gps.reset();
  gps.install();
  // Úkol bez úvodního videa (nastavení „omezit pohyb“)
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('reduced-motion'),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
}

// === APLIKACE ===

// Otevře aplikaci na adrese; předchozí okno zavře, takže slouží i jako obnovení stránky
export function openApp(path: string) {
  cleanup();
  const router = createMemoryRouter(
    [
      { path: '/games', element: <HomePage /> },
      { path: '/games/:gameId', element: <GameDetailPage /> },
      { path: '/games/:gameId/game', element: <PlayerPage /> },
      { path: '/games/:gameId/edit/:tab', element: <AdminEditPage /> },
    ],
    { initialEntries: [path] }
  );
  render(
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  );
  return router;
}

export const button = (name: string | RegExp) => screen.findByRole('button', { name });

export async function click(name: string | RegExp): Promise<void> {
  fireEvent.click(await button(name));
}

// === HRA ===

export const START = { latitude: 50, longitude: 14 };

// Bod na trase, sousední jsou od sebe zhruba 111 m
export const spot = (n: number) => ({ latitude: 50 + n / 1000, longitude: 14 });

export function point(
  title: string,
  n: number,
  extra: Partial<SaveCheckpointInput> = {}
): SaveCheckpointInput {
  return {
    order_index: 0,
    ...spot(n),
    radius: 10,
    type: 'info',
    content: { title, description: null, image_url: null, clue: null },
    is_fake: false,
    secret_solution: null,
    puzzle_answer: null,
    ...extra,
  };
}

interface GameOptions {
  title?: string;
  allowSkip?: boolean;
  shareLocation?: boolean;
  status?: 'draft' | 'published';
}

export async function seedGame(
  points: SaveCheckpointInput[],
  { title = 'Stezka', allowSkip = false, shareLocation = false, status }: GameOptions = {}
): Promise<string> {
  const id = server.newId();
  server.tables.games.push({
    id,
    creator_id: 'tvurce',
    title,
    description: null,
    is_public: true,
    difficulty: 2,
    tags: [],
    settings: {
      radius_tolerance: 10,
      allow_skip: allowSkip,
      max_players: null,
      time_limit: null,
      share_location_required: shareLocation,
      show_radius: true,
    },
    status: status ?? 'published',
    created_at: server.now(),
    updated_at: server.now(),
  });
  await editGame(id, () => points);
  return id;
}

// Tvůrce upraví body hry, zatímco ji někdo hraje
export async function editGame(
  gameId: string,
  edit: (points: SaveCheckpointInput[]) => SaveCheckpointInput[]
): Promise<void> {
  const current = server.gameCheckpoints(gameId).map((row) => ({
    ...(row as unknown as SaveCheckpointInput),
    ...(server.secrets.get(row.id) as Pick<
      SaveCheckpointInput,
      'secret_solution' | 'puzzle_answer'
    >),
  }));
  const next = edit(current).map((cp, order_index) => ({ ...cp, order_index }));
  await server.saveCheckpoints(gameId, next);
}

// Spustí hru z úvodního dialogu a počká, až se rozběhne GPS
export async function startPlaying(name: 'Vyrazit!' | 'Pokračovat' = 'Vyrazit!'): Promise<void> {
  await click(name);
  await waitFor(() => expect(gps.isWatched).toBe(true));
}

// Dojde na n-tý bod a vrátí jeho otevřený úkol
export async function arriveAt(n: number, title: string): Promise<HTMLElement> {
  gps.moveTo(spot(n));
  return openTask(title);
}

// Úkol se hledá podle textu nadpisu, ne podle role: dialog se souřadnicemi má stovky prvků
// a výpočet rolí nad ním trvá i sekundu
const taskTitle = { selector: 'h2' };

export async function openTask(title: string): Promise<HTMLElement> {
  const heading = await screen.findByText(title, taskTitle);
  const dialog = heading.closest<HTMLElement>('[role="dialog"]');
  if (!dialog) throw new Error(`Úkol „${title}“ není v dialogu`);
  return dialog;
}

export function press(task: HTMLElement, label: string): void {
  fireEvent.click(within(task).getByText(label, { selector: 'button' }));
}

export const taskClosed = (title: string) =>
  waitFor(() => expect(screen.queryByText(title, taskTitle)).not.toBeInTheDocument());

export async function finishInfo(n: number, title: string): Promise<void> {
  press(await arriveAt(n, title), 'Pokračovat');
  await taskClosed(title);
}

// Souřadnice jsou v pickeru předvyplněné na 50° N 14° E, stačí je potvrdit
export async function confirmCoordinates(n: number, title: string): Promise<void> {
  press(await arriveAt(n, title), 'Potvrdit');
  await taskClosed(title);
}

export async function answer(task: HTMLElement, text: string): Promise<void> {
  fireEvent.change(within(task).getByLabelText('Tvoje odpověď'), { target: { value: text } });
  press(task, 'Potvrdit');
}

export async function finishPuzzle(n: number, title: string, text: string): Promise<void> {
  await answer(await arriveAt(n, title), text);
  await taskClosed(title);
}

export async function expectVictory(completed: number, total: number): Promise<void> {
  expect(await screen.findByText(`${completed}/${total}`)).toBeInTheDocument();
}
