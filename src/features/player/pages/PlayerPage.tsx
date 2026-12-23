// Hlavní herní stránka pro hráče

import { LocationOn as LocationIcon, SkipNext as SkipNextIcon } from '@mui/icons-material';
import { Box, Button } from '@mui/material';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import ErrorDisplay from '../../../components/ErrorDisplay';
import LoadingSpinner from '../../../components/LoadingSpinner';
import VictoryScreen from '../../../components/VictoryScreen';
import { useDeviceOrientation } from '../../../hooks/useDeviceOrientation';
import { useGeolocation } from '../../../hooks/useGeolocation';
import { isAnonymousSessionId } from '../../../lib/anonymousSessions';
import {
  getCheckpointsByGameId,
  getGameById,
  restartGameSession,
  startGameSession,
} from '../../../lib/api';
import { toUserMessage } from '../../../lib/errors';
import { countCompleted, hasProgress } from '../../../lib/progress';
import { calculateBearing, routeLength } from '../../../utils/geo';
import type { MapZoomRef } from '../../map/hooks/useMapZoom';
import CheckpointContentDialog from '../components/CheckpointContentDialog';
import DistanceIndicator from '../components/DistanceIndicator';
import GameMap from '../components/GameMap';
import PlayerAlerts from '../components/PlayerAlerts';
import StartDialog from '../components/StartDialog';
import { useLocationSharing } from '../hooks/useLocationSharing';
import { useGamePlayStore } from '../store/gamePlayStore';

export default function PlayerPage() {
  const { gameId } = useParams<{ gameId: string }>();
  const navigate = useNavigate();
  const mapRef = useRef<MapZoomRef>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [gameStarted, setGameStarted] = useState(false);

  const {
    position,
    error: gpsError,
    loading: gpsLoading,
    isSupported: gpsSupported,
    requestPermission,
  } = useGeolocation();

  const {
    heading,
    error: orientationError,
    isSupported: orientationSupported,
    requestPermission: requestOrientationPermission,
  } = useDeviceOrientation();

  const {
    game,
    checkpoints,
    currentCheckpoint,
    currentCheckpointIndex,
    userPosition,
    distanceToCheckpoint,
    isInCheckpointRadius,
    isArrivalUncertain,
    checkpointReached,
    showCheckpointContent,
    showVictory,
    session,
    initGame,
    updateUserPosition,
    completeCurrentCheckpoint,
    skipCheckpoint,
    showCheckpoint,
    hideCheckpoint,
    resetGame,
  } = useGamePlayStore();

  // Odpověď, která dorazí po odchodu ze stránky, změně hry nebo novém pokusu, se zahodí
  const loadIdRef = useRef(0);
  const loadGameData = useCallback(async () => {
    if (!gameId) return;
    const loadId = ++loadIdRef.current;
    const isStale = () => loadId !== loadIdRef.current;

    try {
      setIsLoading(true);
      setError(null);

      const [gameData, checkpointsData] = await Promise.all([
        getGameById(gameId),
        getCheckpointsByGameId(gameId),
      ]);
      if (isStale()) return;

      if (checkpointsData.length === 0) {
        setError('Tato hra nemá žádné checkpointy.');
        return;
      }

      // Vrátí aktivní session, nebo založí novou
      const loadedSession = await startGameSession(gameId);
      if (isStale()) return;
      initGame(gameData, checkpointsData, loadedSession);

      // Obrázky úkolů stáhnout předem – u bodu už nemusí být signál (uloží je Service Worker)
      for (const { content } of checkpointsData) {
        if (content.image_url) new Image().src = content.image_url;
      }
    } catch (err) {
      if (!isStale()) setError(toUserMessage(err, 'Chyba při načítání hry'));
    } finally {
      if (!isStale()) setIsLoading(false);
    }
  }, [gameId, initGame]);

  useEffect(() => {
    void loadGameData();
    return () => {
      loadIdRef.current++;
      resetGame();
    };
  }, [loadGameData, resetGame]);

  useEffect(() => {
    if (position && gameStarted) updateUserPosition(position);
  }, [position, gameStarted, updateUserPosition]);

  const shareRequired = game?.settings.share_location_required ?? false;
  // Poloha jde uložit jen k DB session přihlášeného hráče (RLS + UUID sloupec)
  const isAnonymous = session !== null && isAnonymousSessionId(session.id);
  useLocationSharing(
    shareRequired && !isAnonymous && gameStarted && !showVictory,
    session?.id ?? null,
    position,
    currentCheckpointIndex
  );

  // Start hry: povolení kompasu a GPS
  const handleStartGame = () => {
    // iOS povolí kompas jen přímo v obsluze kliknutí, proto jako první a bez čekání.
    // Chyby si hook zpracuje sám, hra může běžet i bez kompasu.
    if (orientationSupported) void requestOrientationPermission();
    setGameStarted(true);
    void requestPermission();
  };

  const handleRestart = async () => {
    if (!game || !session) return;
    try {
      initGame(game, checkpoints, await restartGameSession(session));
    } catch (err) {
      setError(toUserMessage(err, 'Novou hru se nepodařilo začít'));
    }
  };

  const handleBackToHome = () => navigate(gameId ? `/games/${gameId}` : '/games');

  // Zoom na aktualni checkpoint pri kliknuti na polokouli
  const handleNavigationClick = useCallback(() => {
    if (currentCheckpoint) mapRef.current?.zoomToLocation(currentCheckpoint);
  }, [currentCheckpoint]);

  // Azimut k aktuálnímu checkpointu pro šipku v navigační polokouli
  const bearingToCheckpoint = useMemo(
    () =>
      userPosition && currentCheckpoint ? calculateBearing(userPosition, currentCheckpoint) : null,
    [userPosition, currentCheckpoint]
  );

  // Statistiky pro vítěznou obrazovku
  const routeDistance = useMemo(() => routeLength(checkpoints), [checkpoints]);
  const sessionStart = session?.start_time;
  const victoryDurationMs = useMemo(() => {
    if (!showVictory || !sessionStart) return null;
    const started = Date.parse(sessionStart);
    return Number.isNaN(started) ? null : Date.now() - started;
  }, [showVictory, sessionStart]);

  if (isLoading) return <LoadingSpinner />;
  if (error) return <ErrorDisplay message={error} onRetry={() => void loadGameData()} />;
  if (!game || !currentCheckpoint) return null;

  return (
    <Box
      sx={{
        height: {
          xs: 'calc(100dvh - 56px - env(safe-area-inset-top))',
          sm: 'calc(100dvh - 64px - env(safe-area-inset-top))',
        },
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {!gameStarted && !showVictory && (
        <StartDialog
          game={game}
          checkpointCount={checkpoints.length}
          routeDistance={routeDistance}
          resumeIndex={session && hasProgress(session) ? currentCheckpointIndex : null}
          shareRequired={shareRequired}
          isAnonymous={isAnonymous}
          gpsSupported={gpsSupported}
          gpsLoading={gpsLoading}
          gpsError={gpsError}
          onStart={handleStartGame}
          onRestart={() => void handleRestart()}
          onBack={handleBackToHome}
        />
      )}

      {gameStarted && (
        <Box sx={{ flex: 1, height: '100%', display: 'flex', flexDirection: 'column' }}>
          {/* Mapa - vyplní celou obrazovku */}
          <Box sx={{ flex: 1, px: 2, minHeight: 0, position: 'relative' }}>
            <PlayerAlerts
              position={position}
              gpsLoading={gpsLoading}
              gpsError={gpsError}
              onRetryGps={() => void requestPermission()}
              orientationError={orientationError}
              isArrivalUncertain={isArrivalUncertain}
            />
            <GameMap
              mapRef={mapRef}
              position={userPosition}
              heading={heading}
              checkpoint={currentCheckpoint}
              checkpointIndex={currentCheckpointIndex}
              showRadius={game.settings.show_radius ?? true}
            />
          </Box>

          {/* Distance indicator - fixed na spodku obrazovky */}
          <Box sx={{ position: 'fixed', bottom: 0, left: 0, right: 0, px: 2, pb: 2, zIndex: 100 }}>
            <DistanceIndicator
              distance={distanceToCheckpoint}
              isInRadius={isInCheckpointRadius}
              checkpointReached={checkpointReached}
              currentIndex={currentCheckpointIndex}
              totalCheckpoints={checkpoints.length}
              bearing={bearingToCheckpoint}
              heading={heading}
              onNavigationClick={handleNavigationClick}
            />

            {checkpointReached && !showCheckpointContent && (
              <Button
                variant="contained"
                size="large"
                startIcon={<LocationIcon />}
                onClick={showCheckpoint}
                fullWidth
                sx={{ mt: 1 }}
              >
                Podívej se, co tu je
              </Button>
            )}

            {/* Přeskočení – jen pokud ho hra povoluje */}
            {game.settings.allow_skip && !showCheckpointContent && (
              <Button
                variant="outlined"
                size="large"
                startIcon={<SkipNextIcon />}
                onClick={() => skipCheckpoint(currentCheckpoint.id)}
                fullWidth
                sx={{ mt: 1, bgcolor: 'background.paper' }}
              >
                Přeskočit bod
              </Button>
            )}
          </Box>
        </Box>
      )}

      <CheckpointContentDialog
        open={showCheckpointContent}
        checkpoint={currentCheckpoint}
        checkpointIndex={currentCheckpointIndex}
        totalCheckpoints={checkpoints.length}
        onClose={hideCheckpoint}
        onComplete={completeCurrentCheckpoint}
        canSkip={game.settings.allow_skip}
        onSkip={skipCheckpoint}
      />

      <VictoryScreen
        open={showVictory}
        gameTitle={game.title}
        completed={session ? countCompleted(checkpoints, session.metadata) : 0}
        total={checkpoints.length}
        routeDistance={routeDistance}
        durationMs={victoryDurationMs}
        shareUrl={`${window.location.origin}/games/${game.id}`}
        primaryLabel="Zahrát další hru"
        onPrimary={() => navigate('/games')}
        secondaryLabel="Zpět na detail hry"
        onSecondary={handleBackToHome}
      />
    </Box>
  );
}
