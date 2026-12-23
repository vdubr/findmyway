// Editor pro editaci checkpointu (obsah, typ, řešení)

import {
  Close as CloseIcon,
  Delete as DeleteIcon,
  Image as ImageIcon,
  Save as SaveIcon,
} from '@mui/icons-material';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  CardMedia,
  Divider,
  Drawer,
  FormControl,
  FormControlLabel,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { useEffect, useRef, useState } from 'react';
import { uploadCheckpointImage } from '../../../lib/api';
import type { CheckpointType, CoordinateDMS } from '../../../types';
import MiniMapPicker from '../../map/components/MiniMapPicker';
import { type TempCheckpoint, useGameEditorStore } from '../store/gameEditorStore';

interface CheckpointEditorProps {
  open: boolean;
  onClose: () => void;
}

// Typy, které přijme úložiště (viz migrace 010)
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

export default function CheckpointEditor({ open, onClose }: CheckpointEditorProps) {
  const { tempCheckpoints, selectedCheckpointId, updateTempCheckpoint, currentGame } =
    useGameEditorStore();

  const selectedCheckpoint = tempCheckpoints.find((cp) => cp.tempId === selectedCheckpointId);

  const [formData, setFormData] = useState<Partial<TempCheckpoint>>(
    selectedCheckpoint || ({} as Partial<TempCheckpoint>)
  );
  const [hasSecretSolution, setHasSecretSolution] = useState(!!selectedCheckpoint?.secret_solution);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(
    selectedCheckpoint?.content?.image_url || null
  );
  const [uploadingImage, setUploadingImage] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Synchronizovat formData s aktualnim checkpointem pri zmene vyberu
  // biome-ignore lint/correctness/useExhaustiveDependencies: záměrně pouze selectedCheckpointId – chceme sync pouze při přepnutí checkpointu, ne při každé editaci
  useEffect(() => {
    if (selectedCheckpoint) {
      setFormData(selectedCheckpoint);
      setHasSecretSolution(!!selectedCheckpoint.secret_solution);
      setImagePreview(selectedCheckpoint.content?.image_url || null);
      setImageFile(selectedCheckpoint.pendingImage ?? null);
      setImageError(null);
    }
  }, [selectedCheckpointId]);

  // Náhled vybraného, zatím nenahraného souboru
  useEffect(() => {
    if (!imageFile) return;
    let cancelled = false;
    const reader = new FileReader();
    reader.onloadend = () => {
      if (!cancelled) setImagePreview(reader.result as string);
    };
    reader.readAsDataURL(imageFile);
    return () => {
      cancelled = true;
    };
  }, [imageFile]);

  if (!selectedCheckpoint) return null;

  const handleChange = (field: keyof TempCheckpoint, value: unknown) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
  };

  const handleContentChange = (field: string, value: unknown) => {
    setFormData((prev) => ({
      ...prev,
      content: { ...prev.content!, [field]: value },
    }));
  };

  const handleSecretSolutionChange = (
    coord: 'latitude' | 'longitude',
    field: keyof CoordinateDMS,
    value: number | string
  ) => {
    setFormData((prev) => ({
      ...prev,
      secret_solution: {
        latitude:
          coord === 'latitude'
            ? { ...(prev.secret_solution?.latitude || defaultDMS('N')), [field]: value }
            : prev.secret_solution?.latitude || defaultDMS('N'),
        longitude:
          coord === 'longitude'
            ? { ...(prev.secret_solution?.longitude || defaultDMS('E')), [field]: value }
            : prev.secret_solution?.longitude || defaultDMS('E'),
      },
    }));
  };

  const handleSave = async () => {
    if (!formData || !selectedCheckpointId) return;

    // Nejdřív nahrajeme obrázek, pokud existuje. Při selhání drawer nezavírat –
    // jinak by se chyba nezobrazila a přepsal by se i odkaz na původní obrázek.
    const upload = await handleImageUpload();
    if (!upload.ok) return;
    const imageUrl = upload.url;

    // Aktualizujeme formData s URL obrázku
    const finalFormData = {
      ...formData,
      content: {
        ...formData.content!,
        image_url: imageUrl,
      },
      secret_solution: hasSecretSolution ? formData.secret_solution || null : null,
      pendingImage: currentGame?.id ? null : imageFile,
    };

    updateTempCheckpoint(selectedCheckpointId, finalFormData);
    onClose();
  };

  const handleToggleSecretSolution = (enabled: boolean) => {
    setHasSecretSolution(enabled);
    if (enabled && !formData.secret_solution) {
      // Initialize with default values
      setFormData((prev) => ({
        ...prev,
        secret_solution: {
          latitude: defaultDMS('N'),
          longitude: defaultDMS('E'),
        },
      }));
    }
  };

  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Validace typu souboru
    if (!IMAGE_TYPES.includes(file.type)) {
      setImageError('Vyberte prosím obrázek JPG, PNG, WebP nebo GIF.');
      return;
    }

    // Validace velikosti (max 5MB)
    if (file.size > 5 * 1024 * 1024) {
      setImageError('Obrázek je příliš velký. Maximum je 5MB.');
      return;
    }

    setImageFile(file);
    setImageError(null);
  };

  const handleImageDelete = () => {
    // Ze storage se nemaže hned: po Zrušit nebo neuložené hře by v DB zůstal odkaz
    // na smazaný soubor a hráči by viděli rozbitý obrázek
    setImageFile(null);
    setImagePreview(null);
    handleContentChange('image_url', null);
  };

  const handleImageUpload = async (): Promise<{ ok: true; url: string | null } | { ok: false }> => {
    // U neuložené hry obrázek počká v editoru, nahraje ho až uložení hry (useSaveGame)
    if (!imageFile || !currentGame?.id) {
      return { ok: true, url: formData.content?.image_url || null };
    }

    setUploadingImage(true);
    setImageError(null);

    try {
      const checkpointId = selectedCheckpointId || 'temp';

      const imageUrl = await uploadCheckpointImage(currentGame.id, checkpointId, imageFile);
      setUploadingImage(false);
      return { ok: true, url: imageUrl };
    } catch (err) {
      console.error('Image upload failed:', err);
      setImageError('Nahrání obrázku selhalo. Zkuste to znovu.');
      setUploadingImage(false);
      return { ok: false };
    }
  };

  return (
    <Drawer anchor="right" open={open} onClose={onClose} key={selectedCheckpointId}>
      <Box sx={{ width: { xs: '100vw', sm: 500 }, p: 3 }}>
        {/* Header */}
        <Stack direction="row" justifyContent="space-between" alignItems="center" mb={3}>
          <Typography variant="h5" color="primary">
            Checkpoint {selectedCheckpoint.order_index + 1}
          </Typography>
          <IconButton onClick={onClose}>
            <CloseIcon />
          </IconButton>
        </Stack>

        <Stack spacing={3}>
          {/* Pozice checkpointu - mini mapa + souradnice */}
          <Card variant="outlined">
            <CardContent>
              <Typography variant="subtitle2" color="primary" gutterBottom>
                Pozice
              </Typography>
              <MiniMapPicker
                latitude={formData.latitude ?? selectedCheckpoint.latitude}
                longitude={formData.longitude ?? selectedCheckpoint.longitude}
                label={`${(formData.order_index ?? selectedCheckpoint.order_index) + 1}`}
                onChange={(lat, lng) => {
                  setFormData((prev) => ({
                    ...prev,
                    latitude: Math.round(lat * 1_000_000) / 1_000_000,
                    longitude: Math.round(lng * 1_000_000) / 1_000_000,
                  }));
                }}
                height={200}
              />
              <Stack direction="row" spacing={1} mt={1.5}>
                <TextField
                  label="Latitude"
                  type="number"
                  size="small"
                  value={formData.latitude ?? selectedCheckpoint.latitude}
                  onChange={(e) => handleChange('latitude', Number(e.target.value))}
                  inputProps={{ step: 0.000001 }}
                  fullWidth
                />
                <TextField
                  label="Longitude"
                  type="number"
                  size="small"
                  value={formData.longitude ?? selectedCheckpoint.longitude}
                  onChange={(e) => handleChange('longitude', Number(e.target.value))}
                  inputProps={{ step: 0.000001 }}
                  fullWidth
                />
              </Stack>
            </CardContent>
          </Card>

          {/* Typ checkpointu */}
          <FormControl fullWidth>
            <InputLabel id="checkpoint-type-label">Typ checkpointu</InputLabel>
            <Select
              labelId="checkpoint-type-label"
              value={formData.type || 'info'}
              onChange={(e) => handleChange('type', e.target.value as CheckpointType)}
              label="Typ checkpointu"
            >
              <MenuItem value="info">Info - Pouze informace</MenuItem>
              <MenuItem value="puzzle">Puzzle - Hádanka</MenuItem>
              <MenuItem value="input">Input - Zadání souřadnic</MenuItem>
            </Select>
          </FormControl>

          {/* Název */}
          <TextField
            label="Název checkpointu"
            value={formData.content?.title || ''}
            onChange={(e) => handleContentChange('title', e.target.value)}
            required
            fullWidth
          />

          {/* Popis */}
          <TextField
            label="Popis / Úkol"
            value={formData.content?.description || ''}
            onChange={(e) => handleContentChange('description', e.target.value)}
            multiline
            rows={4}
            fullWidth
            helperText="Co má hráč udělat na tomto checkpointu?"
          />

          {/* Nápověda */}
          <TextField
            label="Nápověda"
            value={formData.content?.clue || ''}
            onChange={(e) => handleContentChange('clue', e.target.value)}
            multiline
            rows={2}
            fullWidth
            helperText="Volitelná nápověda pro hráče"
          />

          {/* Puzzle Answer - pouze pro typ 'puzzle' */}
          {formData.type === 'puzzle' && (
            <TextField
              label="Správná odpověď"
              value={formData.puzzle_answer || ''}
              onChange={(e) => handleChange('puzzle_answer', e.target.value)}
              fullWidth
              required
              error={!formData.puzzle_answer?.trim()}
              helperText={
                formData.puzzle_answer?.trim()
                  ? 'Odpověď, kterou musí hráč zadat (na velikosti písmen a háčcích nezáleží). Hráč dostane jen její otisk, ne text.'
                  : 'Bez odpovědi nepůjde hru zveřejnit.'
              }
            />
          )}

          {/* Radius */}
          <TextField
            label="Radius detekce (m)"
            type="number"
            value={formData.radius || 10}
            onChange={(e) => handleChange('radius', Number(e.target.value))}
            inputProps={{ min: 5, max: 100 }}
            helperText="Jak blízko musí hráč být (5-100m)"
          />

          {/* Obrázek */}
          <Card variant="outlined">
            <CardContent>
              <Stack spacing={2}>
                <Stack direction="row" alignItems="center" spacing={2}>
                  <ImageIcon color="primary" />
                  <Typography variant="subtitle2" color="primary">
                    Obrázek checkpointu
                  </Typography>
                </Stack>

                {imageError && (
                  <Alert severity="error" onClose={() => setImageError(null)}>
                    {imageError}
                  </Alert>
                )}

                {imagePreview && (
                  <Box>
                    <CardMedia
                      component="img"
                      image={imagePreview}
                      alt="Preview"
                      sx={{
                        borderRadius: 2,
                        maxHeight: 200,
                        objectFit: 'cover',
                        width: '100%',
                      }}
                    />
                    <Button
                      variant="outlined"
                      color="error"
                      size="small"
                      startIcon={<DeleteIcon />}
                      onClick={handleImageDelete}
                      sx={{ mt: 1 }}
                      fullWidth
                    >
                      Odstranit obrázek
                    </Button>
                  </Box>
                )}

                {!imagePreview && (
                  <>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept={IMAGE_TYPES.join(',')}
                      onChange={handleImageSelect}
                      style={{ display: 'none' }}
                    />
                    <Button
                      variant="outlined"
                      startIcon={<ImageIcon />}
                      onClick={() => fileInputRef.current?.click()}
                      fullWidth
                    >
                      Vybrat obrázek
                    </Button>
                  </>
                )}

                <Typography variant="caption" color="text.secondary">
                  Doporučená velikost: 800x600px, max 5MB
                </Typography>
              </Stack>
            </CardContent>
          </Card>

          <Divider />

          {/* Secret Solution (pouze pro typ 'input') */}
          {formData.type === 'input' && (
            <>
              <FormControlLabel
                control={
                  <Switch
                    checked={hasSecretSolution}
                    onChange={(e) => handleToggleSecretSolution(e.target.checked)}
                  />
                }
                label="Přidat tajné řešení (souřadnice dalšího bodu)"
              />
              {!hasSecretSolution && (
                <Alert severity="warning">Bez řešení nepůjde hru zveřejnit.</Alert>
              )}

              {hasSecretSolution && (
                <Card variant="outlined">
                  <CardContent>
                    <Typography variant="subtitle2" gutterBottom color="primary">
                      Tajné řešení (DMS formát)
                    </Typography>

                    {/* Latitude */}
                    <Typography variant="caption" display="block" mb={1} mt={2}>
                      Zeměpisná šířka (Latitude)
                    </Typography>
                    <Stack direction="row" spacing={1}>
                      <TextField
                        label="Stupně"
                        type="number"
                        size="small"
                        value={formData.secret_solution?.latitude.degrees || 0}
                        onChange={(e) =>
                          handleSecretSolutionChange('latitude', 'degrees', Number(e.target.value))
                        }
                        inputProps={{ min: 0, max: 90 }}
                      />
                      <TextField
                        label="Minuty"
                        type="number"
                        size="small"
                        value={formData.secret_solution?.latitude.minutes || 0}
                        onChange={(e) =>
                          handleSecretSolutionChange('latitude', 'minutes', Number(e.target.value))
                        }
                        inputProps={{ min: 0, max: 59 }}
                      />
                      <TextField
                        label="Vteřiny"
                        type="number"
                        size="small"
                        value={formData.secret_solution?.latitude.seconds || 0}
                        onChange={(e) =>
                          handleSecretSolutionChange('latitude', 'seconds', Number(e.target.value))
                        }
                        inputProps={{ min: 0, max: 59 }}
                      />
                      <FormControl size="small" sx={{ minWidth: 80 }}>
                        <InputLabel>Směr</InputLabel>
                        <Select
                          value={formData.secret_solution?.latitude.direction || 'N'}
                          onChange={(e) =>
                            handleSecretSolutionChange('latitude', 'direction', e.target.value)
                          }
                          label="Směr"
                        >
                          <MenuItem value="N">N</MenuItem>
                          <MenuItem value="S">S</MenuItem>
                        </Select>
                      </FormControl>
                    </Stack>

                    {/* Longitude */}
                    <Typography variant="caption" display="block" mb={1} mt={2}>
                      Zeměpisná délka (Longitude)
                    </Typography>
                    <Stack direction="row" spacing={1}>
                      <TextField
                        label="Stupně"
                        type="number"
                        size="small"
                        value={formData.secret_solution?.longitude.degrees || 0}
                        onChange={(e) =>
                          handleSecretSolutionChange('longitude', 'degrees', Number(e.target.value))
                        }
                        inputProps={{ min: 0, max: 180 }}
                      />
                      <TextField
                        label="Minuty"
                        type="number"
                        size="small"
                        value={formData.secret_solution?.longitude.minutes || 0}
                        onChange={(e) =>
                          handleSecretSolutionChange('longitude', 'minutes', Number(e.target.value))
                        }
                        inputProps={{ min: 0, max: 59 }}
                      />
                      <TextField
                        label="Vteřiny"
                        type="number"
                        size="small"
                        value={formData.secret_solution?.longitude.seconds || 0}
                        onChange={(e) =>
                          handleSecretSolutionChange('longitude', 'seconds', Number(e.target.value))
                        }
                        inputProps={{ min: 0, max: 59 }}
                      />
                      <FormControl size="small" sx={{ minWidth: 80 }}>
                        <InputLabel>Směr</InputLabel>
                        <Select
                          value={formData.secret_solution?.longitude.direction || 'E'}
                          onChange={(e) =>
                            handleSecretSolutionChange('longitude', 'direction', e.target.value)
                          }
                          label="Směr"
                        >
                          <MenuItem value="E">E</MenuItem>
                          <MenuItem value="W">W</MenuItem>
                        </Select>
                      </FormControl>
                    </Stack>
                  </CardContent>
                </Card>
              )}
            </>
          )}

          {/* Action buttons */}
          <Stack direction="row" spacing={2} justifyContent="flex-end" mt={2}>
            <Button variant="outlined" onClick={onClose}>
              Zrušit
            </Button>
            <Button
              variant="contained"
              startIcon={<SaveIcon />}
              onClick={handleSave}
              disabled={uploadingImage}
            >
              {uploadingImage ? 'Nahrávání...' : 'Uložit'}
            </Button>
          </Stack>
        </Stack>
      </Box>
    </Drawer>
  );
}

// Helper pro výchozí DMS hodnoty
function defaultDMS(direction: 'N' | 'S' | 'E' | 'W'): CoordinateDMS {
  return {
    degrees: 0,
    minutes: 0,
    seconds: 0,
    direction,
  };
}
