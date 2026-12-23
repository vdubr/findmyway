// TypeScript typy pro GeoQuest aplikaci
// Synchronizováno s databázovým schématem z KROK 2

// ============================================================================
// DATABASE TYPES (odpovídají SQL schématu)
// ============================================================================

export interface Profile {
  id: string;
  username: string | null;
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
}

export type GameStatus = 'draft' | 'published' | 'archived';

export interface Game {
  id: string;
  creator_id: string;
  title: string;
  description: string | null;
  is_public: boolean;
  difficulty: 1 | 2 | 3 | 4 | 5;
  settings: GameSettings;
  tags: string[];
  status: GameStatus;
  created_at: string;
  updated_at: string;
}

export interface GameSettings {
  radius_tolerance: number; // v metrech, výchozí 10m
  allow_skip: boolean;
  max_players: number | null;
  time_limit: number | null; // v minutách
  share_location_required: boolean; // zda admin požaduje sdílení polohy hráčů
  show_radius: boolean; // zda se hráčům zobrazuje kruh radiusu checkpointu
}

export type CheckpointType = 'info' | 'puzzle' | 'input';

export interface Checkpoint {
  id: string;
  game_id: string;
  order_index: number;
  latitude: number;
  longitude: number;
  radius: number; // v metrech
  type: CheckpointType;
  content: CheckpointContent;
  is_fake: boolean; // Falešný checkpoint (zatím bez vlivu na průběh hry)
  // Řešení úkolu dostává hráč jen jako SHA-256 hash (viz utils/answerCheck.ts a migrace 007)
  answer_hash: string | null; // hádanka (type 'puzzle')
  answer_hash_loose?: string | null; // totéž bez diakritiky a nadbytečných mezer
  solution_lat_hash: string | null; // souřadnice dalšího bodu (type 'input')
  solution_lng_hash: string | null;
  created_at: string;
  updated_at: string;
}

export interface CheckpointContent {
  title: string;
  description: string | null;
  image_url: string | null;
  clue: string | null;
}

// Řešení úkolu v plaintextu – tabulka checkpoint_secrets, čte ji jen tvůrce hry (editor)
export interface CheckpointSecret {
  secret_solution: SecretSolution | null; // souřadnice dalšího bodu (type 'input')
  puzzle_answer: string | null; // odpověď na hádanku (type 'puzzle')
}

export interface CheckpointWithSecret extends Checkpoint {
  secret: CheckpointSecret | null;
}

// Secret solution obsahuje OBOJE: latitude a longitude v DMS formátu
export interface SecretSolution {
  latitude: CoordinateDMS;
  longitude: CoordinateDMS;
}

export interface CoordinateDMS {
  degrees: number;
  minutes: number;
  seconds: number;
  direction: 'N' | 'S' | 'E' | 'W';
}

export type GameSessionStatus = 'active' | 'completed' | 'abandoned';

export interface GameSession {
  id: string;
  user_id: string;
  game_id: string;
  current_checkpoint_index: number;
  status: GameSessionStatus;
  start_time: string;
  end_time: string | null;
  score: number | null;
  metadata: SessionMetadata;
  created_at: string;
  updated_at: string;
}

export interface SessionMetadata {
  hints_used: number;
  wrong_attempts: number;
  checkpoints_completed: string[]; // Array of checkpoint IDs
  checkpoints_skipped?: string[]; // přeskočené body (do skóre se nepočítají)
  reached_checkpoint_id?: string | null; // hráč už na bod dorazil, jen nedořešil úkol
}

export interface CheckpointCompletion {
  id: string;
  session_id: string;
  checkpoint_id: string;
  entered_at: string;
  completed_at: string | null;
  attempts: number;
  entry_latitude: number | null;
  entry_longitude: number | null;
  entry_accuracy: number | null;
  created_at: string;
}

export interface PlayerLocation {
  id: string;
  session_id: string;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  current_checkpoint_index: number;
  last_seen_at: string;
  created_at: string;
  updated_at: string;
}

// Aktivni hrac s detaily pro admina (z view active_players_view)
export interface ActivePlayer {
  id: string;
  session_id: string;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  current_checkpoint_index: number;
  last_seen_at: string;
  game_id: string;
  user_id: string;
  username: string | null;
  avatar_url: string | null;
  creator_id: string;
}

// ============================================================================
// HELPER TYPES (pro práci s daty v aplikaci)
// ============================================================================

export interface GeoLocation {
  latitude: number;
  longitude: number;
}

export interface GPSPosition {
  latitude: number;
  longitude: number;
  accuracy: number;
  timestamp: number;
  approximate?: boolean; // rychlý hrubý odhad před prvním GPS fixem
}

// ============================================================================
// API TYPES (pro formuláře a API requesty)
// ============================================================================

export interface CreateGameInput {
  title: string;
  description?: string;
  is_public: boolean;
  difficulty: 1 | 2 | 3 | 4 | 5;
  tags?: string[];
  settings?: Partial<GameSettings>;
}

export interface UpdateGameInput {
  title?: string;
  description?: string | null; // null = smazat popis
  is_public?: boolean;
  difficulty?: 1 | 2 | 3 | 4 | 5;
  tags?: string[];
  settings?: Partial<GameSettings>;
  status?: GameStatus;
}

// Jeden checkpoint pro RPC save_game_checkpoints (bez id = nový)
export interface SaveCheckpointInput {
  id?: string;
  order_index: number;
  latitude: number;
  longitude: number;
  radius: number;
  type: CheckpointType;
  content: CheckpointContent;
  is_fake: boolean;
  secret_solution: SecretSolution | null;
  puzzle_answer: string | null;
}

// ============================================================================
// VIEW MODELS (pro zobrazení v UI)
// ============================================================================

export interface GameWithCreator extends Game {
  creator: Pick<Profile, 'id' | 'username' | 'avatar_url'>;
}

// Detail hry pro hráče: tvůrce + checkpointy seřazené podle order_index (bez řešení úkolů)
export interface GameDetail extends GameWithCreator {
  checkpoints: Checkpoint[];
}

// Checkpoint v seznamu her – jen poloha a pořadí, bez obsahu a řešení úkolů
export type CheckpointSummary = Pick<Checkpoint, 'id' | 'order_index' | 'latitude' | 'longitude'>;

export interface GameWithCheckpointSummary extends Game {
  checkpoints: CheckpointSummary[];
}
