// Sdílení polohy hráče s organizátorem, dokud hra běží
import { useEffect, useRef } from 'react';
import { deletePlayerLocation, updatePlayerLocation } from '../../../lib/api';
import type { GPSPosition } from '../../../types';
import { LOCATION_UPDATE_INTERVAL } from '../../../utils/constants';

export function useLocationSharing(
  enabled: boolean,
  sessionId: string | null,
  position: GPSPosition | null,
  checkpointIndex: number
): void {
  // Aktuální poloha a index v refech – efekt se kvůli nim nesmí restartovat
  // (restart = DELETE + UPSERT při každém GPS fixu)
  const positionRef = useRef(position);
  positionRef.current = position;
  const checkpointIndexRef = useRef(checkpointIndex);
  checkpointIndexRef.current = checkpointIndex;
  const isActive = enabled && position !== null;

  useEffect(() => {
    if (!isActive || !sessionId) return;
    let cancelled = false;

    const sendLocation = async () => {
      const current = positionRef.current;
      if (cancelled || !current) return;
      try {
        await updatePlayerLocation(
          sessionId,
          current.latitude,
          current.longitude,
          current.accuracy ?? null,
          checkpointIndexRef.current
        );
      } catch (err) {
        console.warn('Chyba při odesílání pozice:', err);
      }
    };

    // Poslat pozici hned a pak v intervalu
    sendLocation();
    const intervalId = setInterval(sendLocation, LOCATION_UPDATE_INTERVAL);

    // Při odchodu nebo konci hry pozici smazat
    return () => {
      cancelled = true;
      clearInterval(intervalId);
      deletePlayerLocation(sessionId).catch((err) => {
        console.warn('Chyba při mazání pozice:', err);
      });
    };
  }, [isActive, sessionId]);
}
