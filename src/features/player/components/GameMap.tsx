// Herní mapa: poloha hráče, aktuální bod, spojnice a sledování polohy.
// Sdílí ji hra (PlayerPage) i ukázkové hraní v editoru (DemoPlayer).
import {
  LocationDisabled as LocationDisabledIcon,
  MyLocation as MyLocationIcon,
} from '@mui/icons-material';
import { Box, Fab } from '@mui/material';
import type { RefObject } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Checkpoint, GPSPosition } from '../../../types';
import MapComponent, { type MapMarker } from '../../map/components/MapComponent';
import type { MapZoomRef } from '../../map/hooks/useMapZoom';

interface GameMapProps {
  mapRef: RefObject<MapZoomRef | null>;
  position: GPSPosition | null;
  heading: number | null;
  checkpoint: Checkpoint;
  checkpointIndex: number;
  showRadius: boolean;
}

export default function GameMap({
  mapRef,
  position,
  heading,
  checkpoint,
  checkpointIndex,
  showRadius,
}: GameMapProps) {
  const [followGps, setFollowGps] = useState(false);
  const hasFirstPositionRef = useRef(false);

  // Při první poloze začít sledovat hráče
  useEffect(() => {
    if (!position || hasFirstPositionRef.current) return;
    hasFirstPositionRef.current = true;
    setFollowGps(true);
  }, [position]);

  // Vstupy mapy memoizované – MapComponent při každé nové referenci přestaví své vrstvy,
  // takže bez memo by je přestavoval každý render (např. při každé změně kompasu)
  const userLocation = useMemo(
    () => (position ? { latitude: position.latitude, longitude: position.longitude } : null),
    [position]
  );
  const targetLocation = useMemo(
    () => ({ latitude: checkpoint.latitude, longitude: checkpoint.longitude }),
    [checkpoint]
  );

  // Ve follow režimu držet mapu vycentrovanou na hráči
  useEffect(() => {
    if (followGps && userLocation) mapRef.current?.centerOnLocation(userLocation);
  }, [followGps, userLocation, mapRef]);

  // Ruční posun mapy sledování vypne
  const handleMoveByUser = useCallback(() => setFollowGps(false), []);

  const markers = useMemo<MapMarker[]>(() => {
    const result: MapMarker[] = [];
    if (userLocation) result.push({ id: 'user', location: userLocation, type: 'user' });
    result.push({
      id: checkpoint.id,
      location: targetLocation,
      type: 'target',
      label: `${checkpointIndex + 1}`,
      radius: showRadius ? checkpoint.radius : undefined,
    });
    return result;
  }, [userLocation, checkpoint, targetLocation, checkpointIndex, showRadius]);

  const routeLine = useMemo(
    () => (userLocation ? { from: userLocation, to: targetLocation } : null),
    [userLocation, targetLocation]
  );

  return (
    <Box sx={{ position: 'absolute', inset: 0 }}>
      <MapComponent
        ref={mapRef}
        center={targetLocation}
        zoom={15}
        userLocation={userLocation}
        userAccuracy={position?.accuracy ?? null}
        userHeading={heading}
        markers={markers}
        routeLine={routeLine}
        onMoveByUser={handleMoveByUser}
        height="100%"
      />
      <Fab
        size="small"
        onClick={() => setFollowGps((prev) => !prev)}
        sx={{
          position: 'absolute',
          top: 80,
          right: 16,
          zIndex: 10,
          bgcolor: followGps ? 'primary.main' : 'background.paper',
          color: followGps ? 'white' : 'text.secondary',
          '&:hover': { bgcolor: followGps ? 'primary.dark' : 'grey.200' },
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.2)',
        }}
        aria-label={followGps ? 'Vypnout sledování polohy' : 'Sledovat polohu na mapě'}
      >
        {followGps ? <MyLocationIcon /> : <LocationDisabledIcon />}
      </Fab>
    </Box>
  );
}
