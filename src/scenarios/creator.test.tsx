// Scénáře tvůrce: od prázdného formuláře po hru, kterou dohraje někdo jiný
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useGameEditorStore } from '../features/admin/store/gameEditorStore';
import { server } from '../test/fakeSupabase';
import {
  answer,
  button,
  click,
  editGame,
  expectVictory,
  finishInfo,
  finishPuzzle,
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
// Klik do mapy přidá bod na další místo trasy (viz spot)
const map = vi.hoisted(() => ({ clicks: 0 }));
vi.mock('../features/map/components/MapComponent', () => ({
  default: ({ onMapClick }: { onMapClick?: (at: object) => void }) =>
    onMapClick ? (
      <button
        type="button"
        onClick={() => onMapClick({ latitude: 50 + map.clicks++ / 1000, longitude: 14 })}
      >
        mapa
      </button>
    ) : null,
}));
vi.mock('../features/map/components/MiniMapPicker', () => ({ default: () => null }));
vi.mock('../features/game/components/GamesMapView', () => ({ default: () => null }));
vi.mock('../features/admin/components/LivePlayersMap', () => ({ default: () => null }));

const editorClosed = () =>
  waitFor(() => expect(screen.queryByLabelText(/Název checkpointu/)).not.toBeInTheDocument());

async function savePoint(): Promise<void> {
  fireEvent.click(await button('Uložit'));
  await editorClosed();
}

async function chooseType(option: RegExp): Promise<void> {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: /Typ checkpointu/ }));
  fireEvent.click(await screen.findByRole('option', { name: option }));
}

async function addPoint(title: string): Promise<void> {
  await click('mapa');
  fireEvent.change(await screen.findByLabelText(/Název checkpointu/), { target: { value: title } });
}

// Otevře editor n-tého bodu v seznamu
async function editPoint(index: number): Promise<void> {
  const buttons = await screen.findAllByRole('button', { name: 'Editovat' });
  fireEvent.click(buttons[index] as HTMLElement);
  await screen.findByLabelText(/Název checkpointu/);
}

const publishSwitch = () => screen.findByRole('switch', { name: /ublikováno/ });

beforeEach(() => {
  resetWorld();
  map.clicks = 0;
  useGameEditorStore.getState().reset();
  server.addUser('tvurce', 'Tvůrce');
  server.addUser('hrac', 'Hráč');
  server.userId = 'tvurce';
});

describe('tvůrce', () => {
  it('založí hru s obrázkem a hádankou, doplní chybějící odpověď, zveřejní ji a hráč ji dohraje', async () => {
    const router = openApp('/games/new/edit/base');
    fireEvent.change(await screen.findByLabelText(/Název hry/), {
      target: { value: 'Za pokladem' },
    });
    await click('Pokračovat na mapu');

    // Bod s obrázkem
    await addPoint('Brána');
    const file = new File(['obrazek'], 'brana.png', { type: 'image/png' });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });
    await savePoint();

    // Hádanka, u které zapomene odpověď
    await addPoint('Kašna');
    await chooseType(/Hádanka/);
    expect(await screen.findByText(/Bez odpovědi nepůjde hru zveřejnit/)).toBeInTheDocument();
    await savePoint();
    await addPoint('Věž');
    await savePoint();

    // Rozdělaný koncept uložit jde
    await click('Uložit hru');
    await waitFor(() => expect(router.state.location.search).toBe('?draft=true'));
    const [game] = server.tables.games;
    const gameId = String(game?.id);
    expect(server.files).toHaveLength(1);
    expect(server.files[0]).toMatch(new RegExp(`^${gameId}/.+\\.png$`));
    expect(server.gameCheckpoints(gameId)[0]).toMatchObject({
      content: { image_url: expect.stringContaining(gameId) },
    });

    // Zveřejnit ale ne, dokud hádanka nemá odpověď
    openApp(`/games/${gameId}/edit/base`);
    fireEvent.click(await publishSwitch());
    expect(await screen.findByText(/chybí řešení.*bod 2/)).toBeInTheDocument();
    expect(server.tables.games[0]?.status).toBe('draft');

    openApp(`/games/${gameId}/edit/checkpoints`);
    await editPoint(1);
    fireEvent.change(screen.getByLabelText(/Správná odpověď/), { target: { value: 'Kapr' } });
    await savePoint();
    await click('Uložit hru');
    await waitFor(() => expect(server.gameCheckpoints(gameId)[1]?.answer_hash).toBeTruthy());

    const editor = openApp(`/games/${gameId}/edit/base`);
    fireEvent.click(await publishSwitch());
    await waitFor(() => expect(server.tables.games[0]?.status).toBe('published'));
    // Zveřejnění se nepočítá jako neuložená změna
    await editor.navigate('/games');
    await waitFor(() => expect(editor.state.location.pathname).toBe('/games'));

    // Jiný hráč hru najde a dohraje
    server.userId = 'hrac';
    openApp('/games');
    fireEvent.click(await screen.findByText('Za pokladem'));
    await click('Hrát');
    await startPlaying();
    await finishInfo(0, 'Brána');
    await finishPuzzle(1, 'Kašna', 'KAPR');
    await finishInfo(2, 'Věž');
    await expectVictory(3, 3);
  }, 30_000);

  it('při výpadku během ukládání o nic nepřijde a po návratu signálu uloží', async () => {
    const router = openApp('/games/new/edit/base');
    fireEvent.change(await screen.findByLabelText(/Název hry/), { target: { value: 'Bouřka' } });
    await click('Pokračovat na mapu');
    await addPoint('Brána');
    await savePoint();

    server.setReachable(false);
    await click('Uložit hru');
    expect(await screen.findByText(/Server není dostupný/)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/games/new/edit/checkpoints');

    server.setReachable(true);
    await click('Uložit hru');
    await waitFor(() => expect(router.state.location.pathname).toBe('/games'));
    expect(server.tables.games).toHaveLength(1);
    expect(server.tables.checkpoints).toHaveLength(1);
  });

  it('odchod s neuloženou prací se zeptá, přepínání záložek ne', async () => {
    const gameId = await seedGame([point('Brána', 0), point('Věž', 1)], { status: 'draft' });
    const router = openApp(`/games/${gameId}/edit/checkpoints`);
    await screen.findByText('Brána');

    // Beze změn se odchází volně
    await router.navigate('/games');
    await waitFor(() => expect(router.state.location.pathname).toBe('/games'));
    await router.navigate(`/games/${gameId}/edit/checkpoints`);
    await editPoint(0);
    fireEvent.change(screen.getByLabelText(/Název checkpointu/), { target: { value: 'Vrata' } });
    await savePoint();

    fireEvent.click(await screen.findByRole('tab', { name: /Základní/ }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/base$/));

    // Rozdělanou práci nejde ani omylem zveřejnit ve staré podobě
    fireEvent.click(await publishSwitch());
    expect(await screen.findByText(/Nejdřív uložte změny/)).toBeInTheDocument();

    void router.navigate('/games');
    await click('Zůstat v editoru');
    expect(router.state.location.pathname).toMatch(/base$/);
    const closing = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(closing);
    expect(closing.defaultPrevented).toBe(true);
    await waitFor(() => expect(screen.queryByText('Odejít bez uložení?')).not.toBeInTheDocument());

    void router.navigate('/games');
    await click('Zahodit změny');
    await waitFor(() => expect(router.state.location.pathname).toBe('/games'));
    expect(server.gameCheckpoints(gameId)[0]).toMatchObject({ content: { title: 'Brána' } });
  }, 20_000);

  it('zveřejněnou hru nejde uložit s úkolem bez řešení ani bez bodů', async () => {
    const gameId = await seedGame([
      point('Brána', 0),
      point('Kašna', 1, { type: 'puzzle', puzzle_answer: 'kapr' }),
    ]);
    openApp(`/games/${gameId}/edit/checkpoints`);
    await editPoint(1);
    fireEvent.change(screen.getByLabelText(/Správná odpověď/), { target: { value: '  ' } });
    await savePoint();
    await click('Uložit hru');
    expect(await screen.findByText(/chybí řešení.*bod 2/)).toBeInTheDocument();
    expect(server.gameCheckpoints(gameId)[1]?.answer_hash).toBeTruthy();

    await editGame(gameId, () => []);
    openApp(`/games/${gameId}/edit/base`);
    await click('Uložit změny');
    expect(await screen.findByText(/nemá žádné body/)).toBeInTheDocument();
  }, 20_000);

  it('v ukázkovém hraní projde celou hru od stolu a nic se neuloží', async () => {
    const gameId = await seedGame(
      [point('Brána', 0), point('Kašna', 1, { type: 'puzzle', puzzle_answer: 'Kapr' })],
      { status: 'draft' }
    );
    openApp(`/games/${gameId}/edit/demo`);
    await click('Spustit demo');
    await click('Objevit checkpoint 1');
    press(await openTask('Brána'), 'Pokračovat');
    await click('Objevit checkpoint 2');
    await answer(await openTask('Kašna'), 'kapr');
    await expectVictory(2, 2);
    expect(server.tables.game_sessions).toEqual([]);
  }, 20_000);

  it('cizí hru neotevře v editoru', async () => {
    const gameId = await seedGame([point('Brána', 0)]);
    server.userId = 'hrac';
    const router = openApp(`/games/${gameId}/edit/base`);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/games/${gameId}`));
  });
});
