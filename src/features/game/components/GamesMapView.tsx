// Mapovy rezim zobrazeni dostupnych her
// Zobrazuje hry na mape s markery v tezisti checkpointu

import {
  Close as CloseIcon,
  LocationOn as LocationIcon,
  MyLocation as MyLocationIcon,
  PlayArrow as PlayIcon,
} from '@mui/icons-material';
import {
  Box,
  Button,
  Card,
  CardActions,
  CardContent,
  Chip,
  IconButton,
  Tooltip,
  Typography,
} from '@mui/material';
import { Feature } from 'ol';
import { createEmpty, extend, isEmpty } from 'ol/extent';
import type { FeatureLike } from 'ol/Feature';
import { Point } from 'ol/geom';
import TileLayer from 'ol/layer/Tile';
import VectorLayer from 'ol/layer/Vector';
import OLMap from 'ol/Map';
import { fromLonLat } from 'ol/proj';
import Cluster from 'ol/source/Cluster';
import OSM from 'ol/source/OSM';
import VectorSource from 'ol/source/Vector';
import { Circle, Fill, Stroke, Style, Text } from 'ol/style';
import View from 'ol/View';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import 'ol/ol.css';
import { brandColors } from '../../../theme';
import type { GameWithCheckpointSummary, GeoLocation, GPSPosition } from '../../../types';
import { DEFAULT_MAP_CENTER, DEFAULT_MAP_ZOOM } from '../../../utils/constants';
import { calculateCentroid } from '../../../utils/geo';

// Hra s checkpointy a vypoctenym teziskem
interface GameWithCentroid extends GameWithCheckpointSummary {
  centroid: GeoLocation | null;
}

// Blízké hry se shlukují do jednoho markeru s počtem – jinak se překrývají a nejdou trefit
const CLUSTER_DISTANCE = 40;

const singleStyleCache = new Map<string, Style>();
const clusterStyleCache = new Map<number, Style>();

function markerStyle(feature: FeatureLike): Style {
  const members = (feature.get('features') as Feature[] | undefined) ?? [];
  if (members.length > 1) {
    const count = members.length;
    let style = clusterStyleCache.get(count);
    if (!style) {
      style = new Style({
        image: new Circle({
          radius: 20,
          fill: new Fill({ color: brandColors.sun }),
          stroke: new Stroke({ color: brandColors.forestDark, width: 3 }),
        }),
        text: new Text({
          text: String(count),
          fill: new Fill({ color: brandColors.forestDark }),
          font: 'bold 14px Inter, sans-serif',
        }),
      });
      clusterStyleCache.set(count, style);
    }
    return style;
  }
  const letter = String(members[0]?.get('gameTitle') ?? '?')
    .charAt(0)
    .toUpperCase();
  let style = singleStyleCache.get(letter);
  if (!style) {
    style = new Style({
      image: new Circle({
        radius: 16,
        fill: new Fill({ color: brandColors.forest }),
        stroke: new Stroke({ color: '#fff', width: 3 }),
      }),
      text: new Text({
        text: letter,
        fill: new Fill({ color: '#fff' }),
        font: 'bold 12px Inter, sans-serif',
      }),
    });
    singleStyleCache.set(letter, style);
  }
  return style;
}

interface GamesMapViewProps {
  games: GameWithCheckpointSummary[];
  userPosition?: GPSPosition | null;
  onRequestLocation?: () => void;
}

export default function GamesMapView({
  games,
  userPosition,
  onRequestLocation,
}: GamesMapViewProps) {
  const navigate = useNavigate();
  const mapRef = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<OLMap | null>(null);
  const [selectedGame, setSelectedGame] = useState<GameWithCentroid | null>(null);
  const markersSourceRef = useRef<VectorSource | null>(null);
  const validGamesRef = useRef<GameWithCentroid[]>([]);
  // Množina her, na kterou byl naposledy proveden fit – GPS update mění jen pořadí her,
  // takže fit se provede jen při skutečné změně seznamu (první načtení, filtr, hledání)
  const lastFitKeyRef = useRef<string | null>(null);

  // Vycentrovat mapu na polohu uzivatele
  const handleCenterOnUser = () => {
    if (userPosition && map) {
      map.getView().animate({
        center: fromLonLat([userPosition.longitude, userPosition.latitude]),
        zoom: 14,
        duration: 500,
      });
    } else {
      onRequestLocation?.();
    }
  };

  // Vypocet teziště pro kazdu hru
  const gamesWithCentroids: GameWithCentroid[] = useMemo(() => {
    return games.map((game) => ({
      ...game,
      centroid: calculateCentroid(game.checkpoints),
    }));
  }, [games]);

  // Hry s validnim teziskem (maji alespon jeden checkpoint)
  const validGames = useMemo(() => {
    return gamesWithCentroids.filter((g) => g.centroid !== null);
  }, [gamesWithCentroids]);

  // Ref vždy ukazuje na aktuální seznam her (pro click handler v mapě)
  validGamesRef.current = validGames;

  // Inicializace mapy (záměrně jednou – guard `map` zabraňuje re-inicializaci)
  // biome-ignore lint/correctness/useExhaustiveDependencies: záměrně prázdné deps – mapa se inicializuje pouze jednou
  useEffect(() => {
    if (!mapRef.current || map) return;

    // Vrstva s markery her (shlukovanými)
    const markersSource = new VectorSource();
    markersSourceRef.current = markersSource;
    const markersLayer = new VectorLayer({
      source: new Cluster({ distance: CLUSTER_DISTANCE, source: markersSource }),
      style: markerStyle,
    });

    // Vypocet vychoziho centra mapy - stred vsech her nebo default
    let initialCenter = DEFAULT_MAP_CENTER;
    if (validGames.length > 0) {
      const allCentroids = validGames.map((g) => g.centroid!);
      const mapCentroid = calculateCentroid(allCentroids);
      if (mapCentroid) {
        initialCenter = mapCentroid;
      }
    }

    const initialMap = new OLMap({
      target: mapRef.current,
      layers: [
        new TileLayer({
          source: new OSM(),
        }),
        markersLayer,
      ],
      view: new View({
        center: fromLonLat([initialCenter.longitude, initialCenter.latitude]),
        zoom: DEFAULT_MAP_ZOOM,
        enableRotation: false,
      }),
    });

    // Klik na marker
    initialMap.on('click', (event) => {
      const clusterFeature = initialMap.forEachFeatureAtPixel(event.pixel, (f) => f);
      const members = (clusterFeature?.get('features') as Feature[] | undefined) ?? [];
      // Shluk: přiblížit na jeho hry, ať se rozpadne na jednotlivé markery
      if (members.length > 1) {
        const extent = createEmpty();
        for (const member of members) {
          const geometry = member.getGeometry();
          if (geometry) extend(extent, geometry.getExtent());
        }
        if (!isEmpty(extent)) {
          initialMap.getView().fit(extent, {
            padding: [80, 80, 80, 80],
            maxZoom: 15,
            duration: 500,
          });
        }
        return;
      }
      const feature = members[0];
      if (feature) {
        const gameId = feature.get('gameId');
        const game = validGamesRef.current.find((g) => g.id === gameId);
        if (game) {
          setSelectedGame(game);
          // Vycentrovat na vybranou hru
          if (game.centroid) {
            initialMap.getView().animate({
              center: fromLonLat([game.centroid.longitude, game.centroid.latitude]),
              zoom: 14,
              duration: 500,
            });
          }
        }
      }
    });

    // Zmena kurzoru nad markery
    initialMap.on('pointermove', (event) => {
      const hit = initialMap.hasFeatureAtPixel(event.pixel);
      const target = initialMap.getTargetElement();
      if (target) target.style.cursor = hit ? 'pointer' : '';
    });

    setMap(initialMap);

    return () => {
      initialMap.setTarget(undefined);
      initialMap.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Aktualizace markeru pri zmene her
  useEffect(() => {
    const source = markersSourceRef.current;
    if (!source) return;

    source.clear();

    validGames.forEach((game) => {
      if (!game.centroid) return;

      const feature = new Feature({
        geometry: new Point(fromLonLat([game.centroid.longitude, game.centroid.latitude])),
        gameId: game.id,
        gameTitle: game.title,
      });

      source.addFeature(feature);
    });

    // Fit view na vsechny markery jen pri zmene mnoziny her (ne pri GPS updatu)
    const fitKey = validGames
      .map((g) => g.id)
      .sort()
      .join(',');
    if (validGames.length > 0 && map && fitKey !== lastFitKeyRef.current) {
      const extent = source.getExtent();
      if (extent && extent[0] !== Infinity) {
        lastFitKeyRef.current = fitKey;
        map.getView().fit(extent, {
          padding: [50, 50, 50, 50],
          maxZoom: 14,
          duration: 500,
        });
      }
    }
  }, [validGames, map]);

  return (
    <Box sx={{ position: 'relative', height: '60vh', minHeight: 400 }}>
      {/* Mapa */}
      <Box
        ref={mapRef}
        sx={{
          width: '100%',
          height: '100%',
          borderRadius: 2,
          overflow: 'hidden',
        }}
      />

      {/* Tlacitko vycentrovat na polohu uzivatele */}
      <Tooltip title={userPosition ? 'Moje poloha' : 'Povolit polohu'}>
        <IconButton
          onClick={handleCenterOnUser}
          sx={{
            position: 'absolute',
            top: 8,
            right: 8,
            bgcolor: 'background.paper',
            boxShadow: 2,
            zIndex: 1000,
            '&:hover': { bgcolor: 'action.hover' },
          }}
        >
          <MyLocationIcon color={userPosition ? 'primary' : 'action'} />
        </IconButton>
      </Tooltip>

      {/* Info karta vybrane hry */}
      {selectedGame && (
        <Card
          sx={{
            position: 'absolute',
            bottom: 16,
            left: 16,
            right: 16,
            maxWidth: 400,
            mx: 'auto',
            zIndex: 1000,
          }}
        >
          <CardContent sx={{ pb: 1 }}>
            <Box
              sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}
            >
              <Typography variant="h6" color="primary">
                {selectedGame.title}
              </Typography>
              <Button
                size="small"
                onClick={() => setSelectedGame(null)}
                sx={{ minWidth: 'auto', p: 0.5 }}
              >
                <CloseIcon fontSize="small" />
              </Button>
            </Box>

            {selectedGame.description && (
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                {selectedGame.description}
              </Typography>
            )}

            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              <Chip
                icon={<LocationIcon />}
                label={`${selectedGame.checkpoints.length} checkpointů`}
                size="small"
                color="primary"
                variant="outlined"
              />
              <Chip
                label={`Obtížnost: ${'*'.repeat(selectedGame.difficulty)}`}
                size="small"
                variant="outlined"
              />
            </Box>
          </CardContent>

          <CardActions>
            <Button
              variant="contained"
              startIcon={<PlayIcon />}
              onClick={() => navigate(`/games/${selectedGame.id}`)}
              fullWidth
            >
              Detail
            </Button>
          </CardActions>
        </Card>
      )}

      {/* Info pokud nejsou zadne hry na mape */}
      {validGames.length === 0 && games.length > 0 && (
        <Box
          sx={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            bgcolor: 'background.paper',
            p: 2,
            borderRadius: 2,
            textAlign: 'center',
          }}
        >
          <Typography color="text.secondary">Žádná hra nemá definované checkpointy</Typography>
        </Box>
      )}
    </Box>
  );
}
