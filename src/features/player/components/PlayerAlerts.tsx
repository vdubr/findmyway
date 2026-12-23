// Upozornění nad herní mapou: hledání polohy, nepřesná nebo nedostupná GPS, kompas
import { LocationOn as LocationIcon } from '@mui/icons-material';
import { Alert, type AlertProps, Box, Button } from '@mui/material';
import { useEffect, useState } from 'react';
import type { GPSPosition } from '../../../types';

// Jak dlouho zůstane viditelné upozornění na nedostupný kompas (ms)
const COMPASS_ALERT_DURATION = 6000;

interface PlayerAlertsProps {
  position: GPSPosition | null;
  gpsLoading: boolean;
  gpsError: string | null;
  onRetryGps: () => void;
  orientationError: string | null;
  isArrivalUncertain: boolean;
}

function MapAlert(props: AlertProps) {
  return (
    <Alert {...props} sx={{ mb: 1, boxShadow: '0 2px 8px rgba(0, 0, 0, 0.15)', borderRadius: 3 }} />
  );
}

export default function PlayerAlerts({
  position,
  gpsLoading,
  gpsError,
  onRetryGps,
  orientationError,
  isArrivalUncertain,
}: PlayerAlertsProps) {
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const dismiss = (id: string) => setDismissed((prev) => new Set(prev).add(id));

  // Nedostupný kompas není kritický – upozornění samo zmizí, ať trvale nezakrývá mapu
  useEffect(() => {
    if (!orientationError) return;
    const timer = setTimeout(
      () => setDismissed((prev) => new Set(prev).add('orientation-error')),
      COMPASS_ALERT_DURATION
    );
    return () => clearTimeout(timer);
  }, [orientationError]);

  return (
    <Box sx={{ position: 'absolute', top: 8, left: 8, right: 8, zIndex: 10 }}>
      {gpsLoading && !position && !dismissed.has('gps-loading') && (
        <MapAlert severity="info" icon={<LocationIcon />} onClose={() => dismiss('gps-loading')}>
          Hledám, kde přesně jsi… Nezapomeň prohlížeči povolit polohu.
        </MapAlert>
      )}

      {/* Nízká přesnost (IP lokace na desktopu) */}
      {position && position.accuracy > 500 && !dismissed.has('low-accuracy') && (
        <MapAlert severity="warning" onClose={() => dismiss('low-accuracy')}>
          Přibližná poloha (~{Math.round(position.accuracy / 100) * 100} m). GPS není dostupné —
          vzdálenosti a detekce checkpointů nemusí být přesné.
        </MapAlert>
      )}

      {/* Hráč je nejspíš na místě, ale poloha je příliš hrubá na uznání bodu */}
      {isArrivalUncertain && position && (
        <MapAlert severity="info" icon={<LocationIcon />}>
          Už jsi blízko! Zpřesňuju polohu (±{Math.round(position.accuracy)} m), zkus chvíli postát
          pod otevřeným nebem.
        </MapAlert>
      )}

      {/* Bez polohy hrát nejde, proto nejde zavřít a nabízí nový pokus */}
      {gpsError && (
        <MapAlert
          severity="error"
          action={
            <Button color="inherit" size="small" onClick={onRetryGps}>
              Zkusit znovu
            </Button>
          }
        >
          {gpsError}
        </MapAlert>
      )}

      {orientationError && !dismissed.has('orientation-error') && (
        <MapAlert severity="warning" onClose={() => dismiss('orientation-error')}>
          Kompas není dostupný: {orientationError}
        </MapAlert>
      )}
    </Box>
  );
}
