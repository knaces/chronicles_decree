// Accounts, sessions, shared files, archives, and backups.

export interface Account {
  id: number;
  username: string;
  role: "admin" | "user";
  password_set: boolean;
  invite_pending?: boolean;
  created_at: number;
  last_login_at?: number;
}

export interface AuthStatus {
  mode: "single" | "multi";
  setup_required: boolean;
  authenticated: boolean;
  autologin?: boolean;
  user?: Account;
  /** Device/UA/IP change signal; unsafe requests need a password step-up. */
  risk?: string;
}

export interface InviteInfo {
  username: string;
  role: "admin" | "user";
  expires_at: number;
}

export interface SessionInfo {
  id: string;
  created_at: number;
  last_seen_at: number;
  current: boolean;
  /** Empty when the device/UA/IP still match the login binding. */
  risk?: string;
}

export interface SharedFile {
  name: string;
  size: number;
  modified: number;
}

/** One entity installed from a tar.zst archive. */
export interface ArchiveImportItem {
  kind: string;
  name: string;
  action: "added" | "overwritten" | "renamed" | "skipped" | "duplicate" | "updated";
}

/** POST /import/bundle response. */
export interface ArchiveImportReport {
  kind: string;
  items: ArchiveImportItem[];
  added: number;
  overwritten: number;
  renamed: number;
  skipped: number;
  duplicates: number;
  updated: number;
}

export interface SystemInfo {
  auth_mode: "single" | "multi";
  listen: string;
  port: string;
  version?: string;
  sqlite?: {
    synchronous?: string;
    busy_timeout_ms?: number;
    cache_size_kib?: number;
    temp_store?: string;
    mmap_size_mb?: number;
  };
  spaces?: {
    idle_minutes?: number;
  };
}

export interface BackupSummary {
  name: string;
  created_at: string;
  files: number;
}

export interface BackupManifest {
  format: string;
  version: number;
  created_at: string;
  files: string[];
}

export interface PendingRestore {
  source: string;
  staged: string;
  created_at: string;
}
