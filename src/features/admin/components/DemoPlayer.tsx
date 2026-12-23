// Ukázkové hraní v editoru. Běží na stejném herním stavu a komponentách jako skutečná hra,
// jen se nic neukládá a příchod na bod jde nahradit tlačítkem.

import { PlayArrow as PlayIcon, SkipNext as SkipNextIcon } from '@mui/icons-material';
import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import { useEffect, useRef, useState } from 'react';
import VictoryScreen from '../../../components/VictoryScreen';
import { useDeviceOrientation } from '../../../hooks/useDeviceOrientation';
import { useGeolocation } from '../../../hooks/useGeolocation';
import type { Checkpoint, Game } from '../../../types';
import { hashDms, hashLooseAnswer, hashPuzzleAnswer } from '../../../utils/answerCheck';
import { calculateBearing, routeLength } from '../../../utils/geo';
import type { MapZoomRef } from '../../map/hooks/useMapZoom';
import CheckpointContentDialog from '../../player/components/CheckpointContentDialog';
import DistanceIndicator from '../../player/components/DistanceIndicator';
import GameMap from '../../player/components/GameMap';
import PlayerAlerts from '../../player/components/PlayerAlerts';
import { useGamePlayStore } from '../../player/store/gamePlayStore';
import type { TempCheckpoint } from '../store/gameEditorStore';

interface DemoPlayerProps {
  game: Game;
  tempCheckpoints: TempCheckpoint[];
  onExit: () => void;
}

// Prevod TempCheckpoint na Checkpoint pro pouziti v hracskych komponentach.
// Řešení se zahashuje stejně jako v DB (trigger z migrací 007 a 011), takže ukázka ověřuje
// odpovědi stejnou cestou jako skutečný hráč.
async function toCheckpoint(tc: TempCheckpoint, gameId: string): Promise<Checkpoint> {
  const now = new Date().toISOString();
  const [answer_hash, answer_hash_loose, solution_lat_hash, solution_lng_hash] = await Promise.all([
    hashPuzzleAnswer(tc.puzzle_answer),
    hashLooseAnswer(tc.puzzle_answer),
    tc.secret_solution ? hashDms(tc.secret_solution.latitude) : null,
    tc.secret_solution ? hashDms(tc.secret_solution.longitude) : null,
  ]);
  return {
    id: tc.id || tc.tempId,
    game_id: gameId,
    order_index: tc.order_index,
    latitude: tc.latitude,
    longitude: tc.longitude,
    radius: tc.radius,
    type: tc.type,
    content: tc.content,
    is_fake: tc.is_fake ?? false,
    answer_hash,
    answer_hash_loose,
    solution_lat_hash,
    solution_lng_hash,
    created_at: now,
    updated_at: now,
  };
}

export default function DemoPlayer({ game, tempCheckpoints, onExit }: DemoPlayerProps) {
  const mapRef = useRef<MapZoomRef>(null);
  const [demoStarted, setDemoStarted] = useState(false);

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
    initGame,
    updateUserPosition,
    reachCheckpoint,
    completeCurrentCheckpoint,
    skipCheckpoint,
    showCheckpoint,
    hideCheckpoint,
    resetGame,
  } = useGamePlayStore();

  // Hashování řešení je asynchronní. V ukázce jde přeskočit vždy, ať tvůrce projde celou hru.
  useEffect(() => {
    let cancelled = false;
    const sorted = [...tempCheckpoints].sort((a, b) => a.order_index - b.order_index);
    Promise.all(sorted.map((tc) => toCheckpoint(tc, game.id || 'demo'))).then((result) => {
      if (cancelled) return;
      initGame({ ...game, settings: { ...game.settings, allow_skip: true } }, result, null);
    });
    return () => {
      cancelled = true;
      resetGame();
    };
  }, [tempCheckpoints, game, initGame, resetGame]);

  useEffect(() => {
    if (position && demoStarted) updateUserPosition(position);
  }, [position, demoStarted, updateUserPosition]);

  const handleStartDemo = () => {
    // iOS povolí kompas jen přímo v obsluze kliknutí, proto jako první
    if (orientationSupported) void requestOrientationPermission();
    setDemoStarted(true);
    if (gpsSupported) void requestPermission();
  };

  if (tempCheckpoints.length === 0) {
    return (
      <Box sx={{ py: 4, textAlign: 'center' }}>
        <Alert severity="warning" sx={{ mb: 2 }}>
          Hra nemá žádné checkpointy. Přidejte je v editoru mapy.
        </Alert>
        <Button variant="outlined" onClick={onExit}>
          Zpět
        </Button>
      </Box>
    );
  }

  // Startovaci obrazovka
  if (!demoStarted || !currentCheckpoint) {
    return (
      <Box sx={{ py: 4, maxWidth: 500, mx: 'auto' }}>
        <Stack spacing={3} alignItems="center">
          <Typography variant="h5" color="primary" textAlign="center">
            Demo: {game.title}
          </Typography>
          <Typography variant="body1" color="text.secondary" textAlign="center">
            Simulace hry z pohledu hráče. Začnete na své pozici a postupně procházíte checkpointy.
          </Typography>
          <Alert severity="info">
            Tlačítkem „Objevit checkpoint“ simulujete dosažení checkpointu bez nutnosti fyzické
            přítomnosti.
          </Alert>
          <Typography variant="body2" color="text.secondary">
            Počet checkpointů: {tempCheckpoints.length}
          </Typography>
          <Button
            variant="contained"
            size="large"
            startIcon={<PlayIcon />}
            onClick={handleStartDemo}
            fullWidth
          >
            Spustit demo
          </Button>
          <Button variant="outlined" onClick={onExit} fullWidth>
            Zpět
          </Button>
        </Stack>
      </Box>
    );
  }

  // Herni rozhrani
  return (
    <Box
      sx={{
        height: 'calc(100vh - 200px)',
        minHeight: 400,
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
      }}
    >
      <Box sx={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <PlayerAlerts
          position={position}
          gpsLoading={gpsLoading}
          gpsError={gpsError && `${gpsError} (ukázka pokračuje i bez GPS)`}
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

      {/* Ovladaci prvky - dole */}
      <Box sx={{ px: 2, pb: 2, pt: 1 }}>
        <DistanceIndicator
          distance={distanceToCheckpoint}
          isInRadius={isInCheckpointRadius}
          checkpointReached={checkpointReached}
          currentIndex={currentCheckpointIndex}
          totalCheckpoints={checkpoints.length}
          bearing={userPosition ? calculateBearing(userPosition, currentCheckpoint) : null}
          heading={heading}
          onNavigationClick={() => mapRef.current?.zoomToLocation(currentCheckpoint)}
        />

        {!checkpointReached && !showVictory && (
          <Button
            variant="contained"
            color="secondary"
            size="large"
            onClick={reachCheckpoint}
            startIcon={<SkipNextIcon />}
            fullWidth
            sx={{ mt: 1 }}
          >
            Objevit checkpoint {currentCheckpointIndex + 1}
          </Button>
        )}

        {/* Bod je dosažený, ale dialog zavřený */}
        {checkpointReached && !showCheckpointContent && !showVictory && (
          <Button
            variant="contained"
            size="large"
            onClick={showCheckpoint}
            fullWidth
            sx={{ mt: 1 }}
          >
            Zobrazit checkpoint
          </Button>
        )}
      </Box>

      <CheckpointContentDialog
        open={showCheckpointContent}
        checkpoint={currentCheckpoint}
        checkpointIndex={currentCheckpointIndex}
        totalCheckpoints={checkpoints.length}
        onClose={hideCheckpoint}
        onComplete={completeCurrentCheckpoint}
        canSkip
        onSkip={skipCheckpoint}
      />

      {/* Vítězná obrazovka – náhled toho, co uvidí hráč */}
      <VictoryScreen
        open={showVictory}
        gameTitle={game.title}
        completed={checkpoints.length}
        total={checkpoints.length}
        routeDistance={routeLength(checkpoints)}
        note="Takhle dokončení hry uvidí hráč."
        primaryLabel="Zpět do editace"
        onPrimary={onExit}
      />
    </Box>
  );
}
