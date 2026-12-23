// Úvod před startem hry – na mobilu bottom sheet
import {
  Flag as FlagIcon,
  LocationOn as LocationIcon,
  Route as RouteIcon,
  Star as StarIcon,
} from '@mui/icons-material';
import { Alert, Box, Button, Dialog, DialogContent, Stack, Typography } from '@mui/material';
import { type ReactNode, useState } from 'react';
import foxTraveling from '../../../assets/fox/liska_na_cestach_sbatohem_a_buzolou.webp';
import { bottomSheetDialogSx } from '../../../components/bottomSheetSx';
import type { Game } from '../../../types';
import { pluralCs } from '../../../utils/format';
import { formatDistance } from '../../../utils/geo';

// Dlaždice s údajem o hře v úvodním dialogu
function StartStat({
  icon,
  value,
  label,
  bg,
}: {
  icon: ReactNode;
  value: string;
  label: string;
  bg: string;
}) {
  return (
    <Box
      sx={{
        flex: 1,
        bgcolor: bg,
        borderRadius: '16px',
        py: 1.25,
        px: 0.5,
        textAlign: 'center',
        color: 'text.primary',
        '& svg': { color: 'primary.main' },
      }}
    >
      {icon}
      <Typography variant="h4" component="p" lineHeight={1.1}>
        {value}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {label}
      </Typography>
    </Box>
  );
}

interface StartDialogProps {
  game: Game;
  checkpointCount: number;
  routeDistance?: number;
  resumeIndex: number | null; // index bodu rozehrané hry, null = nová hra
  shareRequired: boolean;
  isAnonymous: boolean;
  gpsSupported: boolean;
  gpsLoading: boolean;
  gpsError: string | null;
  onStart: () => void;
  onRestart: () => void;
  onBack: () => void;
}

export default function StartDialog({
  game,
  checkpointCount,
  routeDistance,
  resumeIndex,
  shareRequired,
  isAnonymous,
  gpsSupported,
  gpsLoading,
  gpsError,
  onStart,
  onRestart,
  onBack,
}: StartDialogProps) {
  const [confirmRestart, setConfirmRestart] = useState(false);
  const handleRestart = () => {
    setConfirmRestart(false);
    onRestart();
  };

  return (
    <Dialog open maxWidth="sm" fullWidth sx={bottomSheetDialogSx} aria-labelledby="start-title">
      <DialogContent sx={{ pt: 1.5, pb: 'calc(20px + env(safe-area-inset-bottom))' }}>
        <Stack spacing={2} alignItems="center">
          <Box aria-hidden sx={{ width: 44, height: 5, borderRadius: 999, bgcolor: '#CFE6D5' }} />
          <Box
            component="img"
            src={foxTraveling}
            alt="Liška s batohem a buzolou je připravená vyrazit"
            sx={{ width: 120, height: 120, objectFit: 'contain' }}
          />
          <Box sx={{ textAlign: 'center' }}>
            <Typography
              variant="overline"
              sx={{ color: 'secondary.dark', fontWeight: 800, letterSpacing: '0.08em' }}
            >
              Připraven/a?
            </Typography>
            <Typography id="start-title" variant="h2" component="h2">
              {game.title}
            </Typography>
            {game.description && (
              <Typography variant="body1" color="text.secondary" sx={{ mt: 1 }}>
                {game.description}
              </Typography>
            )}
          </Box>

          <Stack direction="row" spacing={1} sx={{ width: '100%' }}>
            <StartStat
              icon={<FlagIcon />}
              value={String(checkpointCount)}
              label={pluralCs(checkpointCount, 'bod', 'body', 'bodů')}
              bg="#E4F3E8"
            />
            <StartStat
              icon={<StarIcon />}
              value={`${game.difficulty}/5`}
              label="obtížnost"
              bg="#FFF4D1"
            />
            {routeDistance !== undefined && (
              <StartStat
                icon={<RouteIcon />}
                value={formatDistance(routeDistance)}
                label="trasa"
                bg="#E4F3E8"
              />
            )}
          </Stack>

          {resumeIndex !== null && (
            <Alert severity="success" sx={{ width: '100%', boxSizing: 'border-box' }}>
              Tuhle stezku už máš rozehranou. Pokračuješ bodem {resumeIndex + 1} z {checkpointCount}
              .
            </Alert>
          )}

          {/* Informace o sdílení polohy */}
          {shareRequired &&
            (isAnonymous ? (
              <Alert severity="warning" sx={{ width: '100%', boxSizing: 'border-box' }}>
                Tahle hra sdílí polohu s organizátorem. Funguje to jen po přihlášení – bez něj tě
                organizátor na mapě neuvidí.
              </Alert>
            ) : (
              <Alert severity="info" sx={{ width: '100%', boxSizing: 'border-box' }}>
                Tahle hra sdílí tvoji polohu s organizátorem – uvidí tě na mapě v reálném čase.
              </Alert>
            ))}

          <Stack
            direction="row"
            spacing={1.5}
            alignItems="center"
            sx={{
              width: '100%',
              boxSizing: 'border-box',
              bgcolor: 'info.light',
              color: 'info.dark',
              borderRadius: '16px',
              px: 1.75,
              py: 1.5,
            }}
          >
            <LocationIcon />
            <Typography variant="body2" sx={{ color: 'inherit' }}>
              Povol prohlížeči polohu a kompas – liška tě pak navede přímo k bodům.
            </Typography>
          </Stack>

          {!gpsSupported && (
            <Alert severity="error" sx={{ width: '100%', boxSizing: 'border-box' }}>
              Tvůj prohlížeč neumí určit polohu.
            </Alert>
          )}

          {gpsError && (
            <Alert severity="error" sx={{ width: '100%', boxSizing: 'border-box' }}>
              {gpsError}
            </Alert>
          )}

          <Button
            variant="contained"
            size="large"
            onClick={onStart}
            disabled={!gpsSupported || gpsLoading}
            fullWidth
          >
            {gpsLoading
              ? 'Hledám, kde přesně jsi…'
              : resumeIndex === null
                ? 'Vyrazit!'
                : 'Pokračovat'}
          </Button>
          {resumeIndex !== null &&
            (confirmRestart ? (
              <Alert
                severity="warning"
                sx={{ width: '100%', boxSizing: 'border-box' }}
                action={
                  <Button color="inherit" size="small" onClick={handleRestart}>
                    Ano, znovu
                  </Button>
                }
              >
                Dosavadní postup se zahodí. Opravdu začít znovu?
              </Alert>
            ) : (
              <Button variant="outlined" onClick={() => setConfirmRestart(true)} fullWidth>
                Začít znovu
              </Button>
            ))}
          <Button variant="text" onClick={onBack}>
            Ještě ne
          </Button>
        </Stack>
      </DialogContent>
    </Dialog>
  );
}
