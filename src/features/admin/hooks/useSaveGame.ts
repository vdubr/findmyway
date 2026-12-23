// Hook pro uložení hry a checkpointů do databáze
// Sdílená logika pro vytvoření i aktualizaci hry (AdminEditPage)

import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  createGame,
  deleteGame,
  saveGameCheckpoints,
  updateGame,
  uploadCheckpointImage,
} from '../../../lib/api';
import { toUserMessage } from '../../../lib/errors';
import {
  describeUnplayable,
  type TempCheckpoint,
  toSaveCheckpointInput,
  useGameEditorStore,
} from '../store/gameEditorStore';

// Přehled her se zapnutým filtrem konceptů (viz HomePage)
export const SAVED_DRAFTS_URL = '/games?draft=true';

// Nahraje obrázky vybrané ještě před založením hry a doplní jejich URL
function uploadPendingImages(gameId: string, checkpoints: TempCheckpoint[]) {
  return Promise.all(
    checkpoints.map(async (cp) => {
      if (!cp.pendingImage) return cp;
      const imageUrl = await uploadCheckpointImage(gameId, cp.tempId, cp.pendingImage);
      return { ...cp, content: { ...cp.content, image_url: imageUrl }, pendingImage: null };
    })
  );
}

interface UseSaveGameReturn {
  isSaving: boolean;
  errorMessage: string | null;
  saveNewGame: () => Promise<void>;
  updateExistingGame: () => Promise<void>;
  clearMessages: () => void;
}

export function useSaveGame(): UseSaveGameReturn {
  const navigate = useNavigate();
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const saveNewGame = async () => {
    const { currentGame, tempCheckpoints } = useGameEditorStore.getState();
    if (!currentGame) return;

    try {
      setIsSaving(true);
      setErrorMessage(null);

      // 1. Vytvořit hru
      const createdGame = await createGame({
        title: currentGame.title,
        description: currentGame.description || undefined,
        is_public: currentGame.is_public,
        difficulty: currentGame.difficulty,
        tags: currentGame.tags,
        settings: currentGame.settings,
      });

      // 2. Obrázky a pak checkpointy jedním RPC (transakce) – při selhání smazat hru, ať nezůstane prázdná
      try {
        const checkpoints = await uploadPendingImages(createdGame.id, tempCheckpoints);
        await saveGameCheckpoints(createdGame.id, checkpoints.map(toSaveCheckpointInput));
      } catch (checkpointErr) {
        await deleteGame(createdGame.id).catch(() => {
          // Rollback selhal – hra zůstane v DB bez checkpointů, uživatel ji může smazat ručně
        });
        throw checkpointErr;
      }

      // Do přehledu na koncepty (nová hra je vždy draft). Store před navigací neresetovat:
      // prázdný store na /games/new/edit/checkpoints spustí v AdminEditPage návrat na prázdný
      // formulář nové hry, který by tuto navigaci přebil. Store vyčistí AdminEditPage při odchodu.
      useGameEditorStore.getState().markSaved(); // odchod už se neptá na neuložené změny
      navigate(SAVED_DRAFTS_URL, {
        state: { successMessage: `Hra "${createdGame.title}" byla úspěšně vytvořena!` },
      });
    } catch (err) {
      setErrorMessage(toUserMessage(err, 'Chyba při ukládání hry'));
    } finally {
      setIsSaving(false);
    }
  };

  const updateExistingGame = async () => {
    const { currentGame, tempCheckpoints } = useGameEditorStore.getState();
    if (!currentGame?.id) return;

    // Formulář základního info se synchronizuje průběžně, validace ale běží jen při jeho odeslání
    if (currentGame.title.trim().length < 3) {
      setErrorMessage('Název hry musí mít alespoň 3 znaky (záložka Základní info).');
      return;
    }

    // Koncept se smí uložit rozdělaný, hra dostupná hráčům ne
    const problem = describeUnplayable(tempCheckpoints);
    if (currentGame.status === 'published' && problem) {
      setErrorMessage(problem);
      return;
    }

    try {
      setIsSaving(true);
      setErrorMessage(null);

      // 1. Údaje hry (null = popis smazaný, undefined by sloupec nezměnil)
      await updateGame(currentGame.id, {
        title: currentGame.title,
        description: currentGame.description || null,
        is_public: currentGame.is_public,
        difficulty: currentGame.difficulty,
        settings: currentGame.settings,
        tags: currentGame.tags,
      });

      // 2. Všechny checkpointy jedním RPC v jedné transakci: update, insert, delete i řešení úkolů
      await saveGameCheckpoints(currentGame.id, tempCheckpoints.map(toSaveCheckpointInput));

      // Do přehledu – koncept rovnou ve filtru konceptů, publikovaná hra mezi ostatními.
      // Store vyčistí AdminEditPage při odchodu z editoru.
      useGameEditorStore.getState().markSaved();
      navigate(currentGame.status === 'draft' ? SAVED_DRAFTS_URL : '/games', {
        state: { successMessage: `Hra "${currentGame.title}" byla úspěšně aktualizována!` },
      });
    } catch (err) {
      setErrorMessage(toUserMessage(err, 'Chyba při ukládání změn'));
    } finally {
      setIsSaving(false);
    }
  };

  const clearMessages = () => setErrorMessage(null);

  return {
    isSaving,
    errorMessage,
    saveNewGame,
    updateExistingGame,
    clearMessages,
  };
}
