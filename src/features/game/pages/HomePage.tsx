import {
  Add as AddIcon,
  ViewModule as CardsIcon,
  Map as MapIcon,
  Search as SearchIcon,
} from '@mui/icons-material';
import {
  Alert,
  Box,
  Button,
  Chip,
  Container,
  InputAdornment,
  Snackbar,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from '@mui/material';
import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import ErrorDisplay from '../../../components/ErrorDisplay';
import FoxMessage from '../../../components/FoxMessage';
import LoadingSpinner from '../../../components/LoadingSpinner';
import { useGeolocation } from '../../../hooks/useGeolocation';
import { getMyDraftGamesWithCheckpoints, getPublicGamesWithCheckpoints } from '../../../lib/api';
import { brandColors } from '../../../theme';
import type { GameWithCheckpointSummary } from '../../../types';
import { GAME_TAGS } from '../../../utils/constants';
import { calculateDistance } from '../../../utils/geo';
import { useAuth } from '../../auth/AuthContext';
import GamesCardView from '../components/GamesCardView';
import GamesMapView from '../components/GamesMapView';

type ViewMode = 'cards' | 'map';

// Hra s checkpointy v seznamu (jen poloha a pořadí – viz CHECKPOINT_SUMMARY_SELECT v api.ts)
type GameWithCheckpoints = GameWithCheckpointSummary;

export default function HomePage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [games, setGames] = useState<GameWithCheckpoints[]>([]);
  const [draftGames, setDraftGames] = useState<GameWithCheckpoints[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('cards');
  const [searchQuery, setSearchQuery] = useState('');
  // Filtr konceptů jde zapnout i z URL (?draft=true) – sem posílá editor po uložení hry
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeTag, setActiveTagState] = useState<string | null>(() =>
    searchParams.get('draft') === 'true' ? 'drafts' : null
  );
  const setActiveTag = (tag: string | null) => {
    setActiveTagState(tag);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (tag === 'drafts') next.set('draft', 'true');
        else next.delete('draft');
        return next;
      },
      { replace: true }
    );
  };

  // Hláška z editoru po uložení. Zkopírovat do stavu a z historie smazat – jinak by se
  // ukázala znovu po reloadu nebo návratu zpět (setSearchParams state stejně zahodí).
  const location = useLocation();
  const [successMessage, setSuccessMessage] = useState<string | null>(
    () => (location.state as { successMessage?: string } | null)?.successMessage ?? null
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: jen při mountu
  useEffect(() => {
    if (successMessage) navigate(`${location.pathname}${location.search}`, { replace: true });
  }, []);

  // Geolokace pro razeni podle vzdalenosti
  const { position, requestPermission } = useGeolocation();

  // biome-ignore lint/correctness/useExhaustiveDependencies: loadGames je stabilni funkce, spousti se pouze pri mountu
  useEffect(() => {
    loadGames();
    requestPermission();
  }, []);

  const loadGames = async () => {
    try {
      setLoading(true);
      setError(null);
      const [publicData, draftData] = await Promise.all([
        getPublicGamesWithCheckpoints(),
        // Nedostupné koncepty nesmí schovat veřejné hry
        getMyDraftGamesWithCheckpoints().catch((err) => {
          console.warn('Koncepty se nepodařilo načíst:', err);
          return [];
        }),
      ]);
      setGames(publicData);
      setDraftGames(draftData);
    } catch (err) {
      console.error('Error loading games:', err);
      setError('Nepodařilo se načíst hry');
    } finally {
      setLoading(false);
    }
  };

  const handleViewModeChange = (_: React.MouseEvent<HTMLElement>, newMode: ViewMode | null) => {
    if (newMode !== null) {
      setViewMode(newMode);
    }
  };

  // Má uživatel koncepty? Bez nich se filtr konceptů nezobrazí.
  const hasDrafts = !!user && draftGames.length > 0;

  // Má uživatel vlastní hry?
  const hasOwnGames = useMemo(
    () => user && games.some((g) => g.creator_id === user.id),
    [games, user]
  );

  // Vzdalenosti her od aktualni pozice uzivatele (game.id → metry)
  const distances = useMemo<Record<string, number>>(() => {
    if (!position) return {};
    const map: Record<string, number> = {};
    for (const game of games) {
      const first = game.checkpoints?.slice().sort((a, b) => a.order_index - b.order_index)[0];
      if (first) {
        map[game.id] = calculateDistance(
          { latitude: position.latitude, longitude: position.longitude },
          { latitude: first.latitude, longitude: first.longitude }
        );
      }
    }
    return map;
  }, [games, position]);

  const filteredGames = useMemo(() => {
    // Draftované hry přihlášeného uživatele
    const isDrafts = activeTag === 'drafts' && user;
    let result = isDrafts ? draftGames : games;

    // Tag filter (jen pro veřejné hry)
    if (!isDrafts) {
      if (activeTag === 'my-games' && user) {
        result = result.filter((g) => g.creator_id === user.id);
      } else if (activeTag) {
        result = result.filter((g) => g.tags?.includes(activeTag));
      }
    }

    // Search filter
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      result = result.filter((g) => g.title.toLowerCase().includes(q));
    }

    // Razeni podle vzdalenosti (hry bez pozice jdou na konec)
    if (position) {
      result = [...result].sort((a, b) => {
        const da = distances[a.id] ?? Number.POSITIVE_INFINITY;
        const db = distances[b.id] ?? Number.POSITIVE_INFINITY;
        return da - db;
      });
    }

    return result;
  }, [games, draftGames, searchQuery, activeTag, user, position, distances]);

  if (loading) {
    return <LoadingSpinner />;
  }

  return (
    <>
      {/* Fixní toolbar pod AppBarem */}
      {(games.length > 0 || hasDrafts) && (
        <Box
          sx={{
            position: 'sticky',
            top: { xs: 56, sm: 64 },
            zIndex: 1100,
            bgcolor: brandColors.appBackground,
            borderBottom: '1px solid',
            borderColor: 'divider',
            px: 2,
            pt: 2,
            pb: 1.5,
          }}
        >
          <Container maxWidth="lg" disableGutters>
            <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', mb: 1.5, flexWrap: 'wrap' }}>
              <TextField
                placeholder="Hledat hru..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                size="small"
                autoComplete="off"
                slotProps={{
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">
                        <SearchIcon color="action" />
                      </InputAdornment>
                    ),
                  },
                }}
                sx={{ flexGrow: 1, width: { xs: '100%', sm: 'auto' } }}
              />
              <ToggleButtonGroup
                value={viewMode}
                exclusive
                onChange={handleViewModeChange}
                size="small"
                aria-label="režim zobrazení"
              >
                <ToggleButton value="cards" aria-label="karty">
                  <CardsIcon sx={{ mr: 0.5 }} />
                  Karty
                </ToggleButton>
                <ToggleButton value="map" aria-label="mapa">
                  <MapIcon sx={{ mr: 0.5 }} />
                  Mapa
                </ToggleButton>
              </ToggleButtonGroup>
              {user && (
                <Button
                  variant="contained"
                  size="small"
                  startIcon={<AddIcon />}
                  onClick={() => navigate('/games/new/edit/base')}
                  sx={{ height: 40 }}
                >
                  Nová hra
                </Button>
              )}
            </Box>
            {/* Tag filtry */}
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              {hasOwnGames && (
                <Chip
                  label="Moje hry"
                  color={activeTag === 'my-games' ? 'primary' : 'default'}
                  variant={activeTag === 'my-games' ? 'filled' : 'outlined'}
                  onClick={() => setActiveTag(activeTag === 'my-games' ? null : 'my-games')}
                />
              )}
              {hasDrafts && (
                <Chip
                  label={`Draftované (${draftGames.length})`}
                  color={activeTag === 'drafts' ? 'warning' : 'default'}
                  variant={activeTag === 'drafts' ? 'filled' : 'outlined'}
                  onClick={() => setActiveTag(activeTag === 'drafts' ? null : 'drafts')}
                />
              )}
              {GAME_TAGS.map((tag) => (
                <Chip
                  key={tag.id}
                  label={tag.label}
                  color={activeTag === tag.id ? 'primary' : 'default'}
                  variant={activeTag === tag.id ? 'filled' : 'outlined'}
                  onClick={() => setActiveTag(activeTag === tag.id ? null : tag.id)}
                />
              ))}
            </Box>
          </Container>
        </Box>
      )}

      {/* Obsah */}
      <Container maxWidth="lg" sx={{ py: 3 }}>
        {/* Při chybě načítání jen chyba – hláška o prázdném seznamu by byla zavádějící */}
        {error ? (
          <ErrorDisplay message={error} onRetry={loadGames} />
        ) : games.length === 0 && !(activeTag === 'drafts' && hasDrafts) ? (
          <FoxMessage
            fox="puzzle"
            title="Zatím tu nevede žádná stezka"
            message={user ? 'Buď první, kdo nějakou vyznačí!' : 'Brzy tu nějaká přibude.'}
            minHeight="40vh"
            action={
              user && (
                <Button
                  variant="contained"
                  startIcon={<AddIcon />}
                  onClick={() => navigate('/games/new/edit/base')}
                >
                  Vytvořit hru
                </Button>
              )
            }
          />
        ) : filteredGames.length === 0 ? (
          <FoxMessage
            fox="standing"
            title="Tahle stopa nikam nevede"
            message={
              searchQuery.trim()
                ? `Žádná hra neodpovídá „${searchQuery}“. Zkus jiné hledání.`
                : 'Pro tenhle filtr tu zatím nic není.'
            }
            minHeight="40vh"
          />
        ) : viewMode === 'cards' ? (
          <GamesCardView games={filteredGames} distances={distances} userId={user?.id} />
        ) : (
          <GamesMapView
            games={filteredGames}
            userPosition={position}
            onRequestLocation={requestPermission}
          />
        )}
      </Container>

      <Snackbar
        open={!!successMessage}
        autoHideDuration={6000}
        onClose={() => setSuccessMessage(null)}
      >
        <Alert severity="success" onClose={() => setSuccessMessage(null)}>
          {successMessage}
        </Alert>
      </Snackbar>
    </>
  );
}
