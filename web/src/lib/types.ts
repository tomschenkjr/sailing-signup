export type Role = 'passenger' | 'captain';

export type SailingExperience = 'never' | 'a_few' | 'regular' | 'crew';
export type Seasickness = 'never' | 'sometimes' | 'often' | 'unsure';

export interface Profile {
  id: string;
  email: string;
  full_name: string;
  phone: string | null;
  role: Role;
  status: 'pending' | 'approved' | 'rejected';
  notify_new_sails: boolean;
  notify_my_seat: boolean;
  notify_chat: boolean;
  notify_announcements: boolean;
  previous_emails: string[];     // #30
  // #63 profile setup. Visible to the owner and captains only.
  sailing_experience: SailingExperience | null;
  sailing_note: string | null;
  seasickness: Seasickness | null;
  warn_bumpy: boolean;
  dietary_note: string | null;
  setup_completed_at: string | null;
  created_at: string;
}

export interface Sail {
  id: string;
  title: string;
  starts_at: string;
  ends_at: string;
  event_tag: string | null;
  details: string | null;
  bring_note: string | null;
  held_seats: number;
  status: 'scheduled' | 'cancelled';
  guest_limit: number;
  captain_count: number;
  confirmed_count: number;
  waitlist_count: number;
  passenger_capacity: number;
  location: string | null;
  meeting_latitude: number | null;
  meeting_longitude: number | null;
  lock_hours_before: number | null;   // #60: null means the captains' default
  locks_at: string;
}

export interface Signup {
  id: string;
  sail_id: string;
  user_id: string | null;        // null for a guest, or for someone who has left the app (#53)
  host_user_id: string | null;   // the member who brought this guest (null if they left the app)
  guest_name: string | null;
  confirmed_at: string | null;
  from_hold: boolean;            // #27: a captain's guest in a held seat
  status: 'confirmed' | 'waitlist';
  position: number;
  added_by: string | null;
  created_at: string;
}

export interface Member {
  id: string;
  full_name: string;
  role: Role;
  email: string | null;
}

export interface BringItem {
  id: string;
  sail_id: string;
  label: string;
  claimed_by: string | null;
  created_by: string | null;
}

export interface Announcement {
  id: string;
  sail_id: string | null;
  author_id: string | null;
  body: string;
  created_at: string;
  edited_at: string | null;
}

export interface Forecast {
  sail_id: string;
  fetched_at: string;
  temp_f: number | null;
  wind_kt: number | null;
  gust_kt: number | null;
  wave_ft: number | null;
  wave_min_ft: number | null;
  short_forecast: string | null;
  verdict: string | null;
  flags: string[];
  wind_text: string | null;
  waves_text: string | null;
  alerts: string | null;
  risk_level: string | null;
}

export interface EventType {
  id: string;
  name: string;
  description: string | null;
  details?: string | null;
  image_path?: string | null;
  image_alt_text?: string | null;
}

export interface GuestDetail {
  signup_id: string;
  notes: string | null;
}

export interface PreferenceOption {
  id: string;
  label: string;
  category?: 'food' | 'comfort' | 'other';   // #63
}

export interface ProfilePreference {
  user_id: string;
  option_id: string;
}

export type MusicService = 'tidal' | 'spotify' | 'apple_music' | 'other';

export interface ProfileMusic {
  user_id: string;
  genres: string[];
  artists: string[];
  songs: string[];
  service: MusicService | null;
  service_url: string | null;
  updated_at: string;
}

export interface MusicCount { name: string; count: number }

/** What the people aboard a sail like (sail_music RPC). */
export interface SailMusic {
  aboard: number;
  shared: number;
  genres: MusicCount[];
  artists: MusicCount[];
  songs: MusicCount[];
  services: Partial<Record<MusicService, number>>;
}

export type ConnectService = 'spotify' | 'tidal';

export interface MusicConnection {
  service: ConnectService;
  display_name: string | null;
  connected_at: string;
  last_synced_at: string | null;
  last_error: string | null;
}

export interface MusicImport {
  user_id: string;
  service: ConnectService;
  genres: string[];
  artists: string[];
  songs: string[];
  synced_at: string;
}

/** #64: a passenger's tier. Readable by captains only. */
export interface MemberTier {
  user_id: string;
  tier: number;
}
