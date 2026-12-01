import { createClient, SupabaseClient, RealtimeChannel } from "@supabase/supabase-js";
import {
  UserProfile,
  RegisteredUser,
  ChatMessage,
  AdminGameEarning,
  AppNotification,
  RechargeRequest,
  WithdrawRequest,
  WonGameRecord,
  HistoryRecord,
  WinnerAnnouncement,
  TorneoBilletalConfig,
} from "./types";
import { DEFAULT_COMMUNITY_USERS, isBotAccount } from "./data/communityUsers";

// Clean and validate Supabase URL and Key (strip accidental surrounding quotes, whitespace, or /rest/v1 suffix)
function cleanUrl(raw?: string): string {
  const fallback = "https://ifvbswcynljhggqvwqtr.supabase.co";
  if (!raw || typeof raw !== "string") return fallback;
  const sanitized = raw.trim().replace(/^["']|["']$/g, "").trim();
  try {
    const parsed = new URL(sanitized);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      // Return pure origin so @supabase/supabase-js always builds /rest/v1, /auth/v1, and /realtime/v1 cleanly
      return parsed.origin;
    }
  } catch {}
  return fallback;
}

function cleanKey(raw?: string): string {
  const fallback = "sb_publishable_K9RqWARmSB7l2g6UuGto4w_O7ZNnvv7";
  if (!raw || typeof raw !== "string") return fallback;
  const sanitized = raw.trim().replace(/^["']|["']$/g, "").trim();
  return sanitized || fallback;
}

export const SUPABASE_URL = cleanUrl(import.meta.env.VITE_SUPABASE_URL);
export const SUPABASE_REST_URL = `${SUPABASE_URL}/rest/v1`;
export const SUPABASE_ANON_KEY = cleanKey(import.meta.env.VITE_SUPABASE_ANON_KEY);

export const isSupabaseConfigured = Boolean(
  SUPABASE_URL &&
    SUPABASE_ANON_KEY &&
    !SUPABASE_URL.includes("your-project") &&
    !SUPABASE_ANON_KEY.includes("your-anon-key")
);

// Unique identifier for this device/tab instance to avoid echo loops
export const CLIENT_INSTANCE_ID = `cli-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

// WebView-safe storage adapter (prevents SecurityError if localStorage is restricted in WebIntoApp/FreeWebToApk/WebView)
const memoryFallbackStorage = new Map<string, string>();
const safeWebViewStorage = {
  getItem: (key: string): string | null => {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return memoryFallbackStorage.get(key) ?? null;
    }
  },
  setItem: (key: string, value: string): void => {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      memoryFallbackStorage.set(key, value);
    }
  },
  removeItem: (key: string): void => {
    try {
      window.localStorage.removeItem(key);
    } catch {
      memoryFallbackStorage.delete(key);
    }
  },
};

// Detect if an Express /api backend actually exists (false on GitHub Pages, Netlify, file://, WebIntoApp)
let expressBackendPromise: Promise<boolean> | null = null;
export async function hasExpressBackend(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const proto = window.location.protocol;
  if (proto !== "http:" && proto !== "https:") return false;
  if (
    window.location.hostname.endsWith(".github.io") ||
    window.location.hostname.endsWith(".pages.dev") ||
    window.location.hostname.endsWith(".netlify.app")
  ) {
    return false;
  }
  if (!expressBackendPromise) {
    expressBackendPromise = (async () => {
      try {
        const controller = new AbortController();
        const tid = setTimeout(() => controller.abort(), 2500);
        const res = await fetch("/api/health", { signal: controller.signal });
        clearTimeout(tid);
        if (!res.ok) return false;
        const ct = res.headers.get("content-type") || "";
        if (!ct.includes("application/json")) return false;
        const data = await res.json();
        return Boolean(data && data.status === "ok");
      } catch {
        return false;
      }
    })();
  }
  return expressBackendPromise;
}

// Track tables not yet created in Supabase (PGRST205 / 404) to avoid noisy repeated 404 polling
const unavailableTables = new Set<string>();
function isMissingTableError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || err.details || err.hint || "").toLowerCase();
  return (
    code === "PGRST205" ||
    code === "42P01" ||
    msg.includes("could not find the table") ||
    msg.includes("schema cache") ||
    (msg.includes("relation") && msg.includes("does not exist"))
  );
}
function checkAndMarkTableError(table: string, err: any): boolean {
  if (isMissingTableError(err)) {
    unavailableTables.add(table);
    return true;
  }
  return false;
}

// Safe initialization of Supabase client to prevent any blank screen crash
function initSupabase(): SupabaseClient {
  try {
    return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        storage: safeWebViewStorage,
        // Bypass navigator.locks which can throw or hang on file:// or older Android WebViews
        lock: async <R,>(_name: string, _acquireTimeout: number, fn: () => Promise<R>): Promise<R> => {
          return await fn();
        },
      },
      realtime: {
        params: {
          eventsPerSecond: 10,
        },
      },
    });
  } catch (err) {
    console.warn("Error creando cliente Supabase principal, iniciando cliente fallback:", err);
    return createClient("https://ifvbswcynljhggqvwqtr.supabase.co", "sb_publishable_K9RqWARmSB7l2g6UuGto4w_O7ZNnvv7", {
      auth: {
        persistSession: false,
        storage: safeWebViewStorage,
      },
    });
  }
}

export const supabase: SupabaseClient = initSupabase();

// Compact avatar helper for Broadcast payloads so realtime messages stay lightweight
function compactAvatarForBroadcast(avatar?: string): string | undefined {
  if (!avatar) return undefined;
  if (avatar.length <= 24000) return avatar;
  return "👤";
}

function compactUserForBroadcast(user: RegisteredUser): RegisteredUser {
  return {
    ...user,
    avatar: compactAvatarForBroadcast(user.avatar) || "👤",
  };
}

// =========================================================================
// GLOBAL REALTIME ROOM HUB (Broadcast + Presence + Optional DB State)
// Synchronizes 100% of game state across all Android WebViews / Browsers
// =========================================================================

export interface GlobalGameSyncSnapshot {
  version: number;
  updatedAt: number;
  senderId: string;
  drawnBalls: number[];
  currentBall: number | null;
  autoMode: boolean;
  drawIntervalSeconds: number;
  roomSeconds: number;
  configuredRoomDuration: number;
  isRoomTimerPaused: boolean;
  timerUpdatedAt: number;
  grossPot: number;
  cartonPrice: number;
  purchasedCardIds: number[];
  isMaintenanceMode: boolean;
  torneoConfig: TorneoBilletalConfig;
  winnerAnnouncement: WinnerAnnouncement | null;
  currentWonGame: WonGameRecord | null;
  wonGamesHistory: WonGameRecord[];
  rechargeRequests: RechargeRequest[];
  withdrawRequests: WithdrawRequest[];
}

export interface RealtimePresenceEntry {
  email: string;
  name: string;
  avatar?: string;
  role?: string;
  isOnline: boolean;
  lastActiveAt: number;
}

const GLOBAL_SYNC_LOCAL_KEY = "chamo_global_sync_snapshot_v1";
const ROOM_CHANNEL_NAME = "chamo-global-room-sync-v1";

let globalRoomChannel: RealtimeChannel | null = null;
let isGlobalChannelSubscribed = false;
let pendingPresencePayload: RealtimePresenceEntry | null = null;
let latestPresenceMap: Record<string, RealtimePresenceEntry> = {};

const gameStateListeners = new Set<(snapshot: GlobalGameSyncSnapshot) => void>();
const syncRequestListeners = new Set<(requesterId: string) => void>();
const userBroadcastListeners = new Set<(user: RegisteredUser) => void>();
const chatBroadcastListeners = new Set<(msg: ChatMessage) => void>();
const earningBroadcastListeners = new Set<(earning: AdminGameEarning) => void>();
const notifBroadcastListeners = new Set<(notif: AppNotification) => void>();
const presenceListeners = new Set<(map: Record<string, RealtimePresenceEntry>) => void>();

function sanitizeSnapshotForBroadcast(snapshot: GlobalGameSyncSnapshot): GlobalGameSyncSnapshot {
  return {
    ...snapshot,
    wonGamesHistory: (snapshot.wonGamesHistory || []).slice(0, 20),
    rechargeRequests: (snapshot.rechargeRequests || []).slice(0, 30).map((r) => ({
      ...r,
      voucherImage:
        r.voucherImage && r.voucherImage.length > 25000 ? undefined : r.voucherImage,
    })),
    withdrawRequests: (snapshot.withdrawRequests || []).slice(0, 30),
  };
}

function sendBroadcastEvent(event: string, payload: any) {
  if (!globalRoomChannel || !isGlobalChannelSubscribed) return;
  try {
    globalRoomChannel
      .send({
        type: "broadcast",
        event,
        payload,
      })
      .catch(() => {});
  } catch {}
}

function ensureGlobalRoomChannel() {
  if (!isSupabaseConfigured || globalRoomChannel) return;

  try {
    const channel = supabase.channel(ROOM_CHANNEL_NAME, {
      config: {
        broadcast: { self: false },
        presence: { key: CLIENT_INSTANCE_ID },
      },
    });

    channel
      .on("broadcast", { event: "GAME_STATE_SYNC" }, ({ payload }) => {
        if (!payload || typeof payload !== "object") return;
        const snap = payload as GlobalGameSyncSnapshot;
        if (snap.senderId === CLIENT_INSTANCE_ID) return;
        try {
          safeWebViewStorage.setItem(GLOBAL_SYNC_LOCAL_KEY, JSON.stringify(snap));
        } catch {}
        gameStateListeners.forEach((fn) => fn(snap));
      })
      .on("broadcast", { event: "SYNC_REQUEST" }, ({ payload }) => {
        const reqId = payload?.requesterId;
        if (reqId === CLIENT_INSTANCE_ID) return;
        syncRequestListeners.forEach((fn) => fn(String(reqId || "")));
      })
      .on("broadcast", { event: "USER_SYNC" }, ({ payload }) => {
        if (!payload || !payload.user || payload.senderId === CLIENT_INSTANCE_ID) return;
        const incomingUser = payload.user as RegisteredUser;
        if (incomingUser && incomingUser.email && !isBotAccount(incomingUser.email, incomingUser.id)) {
          mergeUserIntoLocalCaches(incomingUser);
          userBroadcastListeners.forEach((fn) => fn(incomingUser));
        }
      })
      .on("broadcast", { event: "CHAT_MESSAGE" }, ({ payload }) => {
        if (!payload || !payload.message || payload.senderId === CLIENT_INSTANCE_ID) return;
        const msg = payload.message as ChatMessage;
        if (msg && msg.id && msg.text) {
          chatBroadcastListeners.forEach((fn) => fn(msg));
        }
      })
      .on("broadcast", { event: "EARNING_SYNC" }, ({ payload }) => {
        if (!payload || !payload.earning || payload.senderId === CLIENT_INSTANCE_ID) return;
        const earning = payload.earning as AdminGameEarning;
        if (earning && earning.id) {
          earningBroadcastListeners.forEach((fn) => fn(earning));
        }
      })
      .on("broadcast", { event: "NOTIF_SYNC" }, ({ payload }) => {
        if (!payload || !payload.notif || payload.senderId === CLIENT_INSTANCE_ID) return;
        const notif = payload.notif as AppNotification;
        if (notif && notif.id) {
          notifBroadcastListeners.forEach((fn) => fn(notif));
        }
      })
      .on("presence", { event: "sync" }, () => {
        try {
          const state = channel.presenceState() as Record<string, any[]>;
          const nextMap: Record<string, RealtimePresenceEntry> = {};
          Object.values(state).forEach((entries) => {
            if (!Array.isArray(entries)) return;
            entries.forEach((item: any) => {
              if (item && item.email) {
                const clean = String(item.email).toLowerCase().trim();
                const prev = nextMap[clean];
                const ts = Number(item.lastActiveAt) || Date.now();
                if (!prev || ts >= prev.lastActiveAt) {
                  nextMap[clean] = {
                    email: clean,
                    name: item.name || clean.split("@")[0],
                    avatar: item.avatar,
                    role: item.role || "PLAYER",
                    isOnline: true,
                    lastActiveAt: ts,
                  };
                }
              }
            });
          });
          latestPresenceMap = nextMap;
          presenceListeners.forEach((fn) => fn(nextMap));
        } catch {}
      })
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          isGlobalChannelSubscribed = true;
          // Track presence immediately if set
          if (pendingPresencePayload) {
            channel.track(pendingPresencePayload).catch(() => {});
          }
          // Ask currently online phones / Admin for the freshest room state
          sendBroadcastEvent("SYNC_REQUEST", {
            requesterId: CLIENT_INSTANCE_ID,
            ts: Date.now(),
          });
        } else if (status === "CLOSED" || status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          isGlobalChannelSubscribed = false;
        }
      });

    globalRoomChannel = channel;
  } catch (err) {
    console.warn("Error initializing Supabase global sync channel:", err);
  }
}

export async function fetchLatestGlobalStateFromDB(): Promise<GlobalGameSyncSnapshot | null> {
  if (!isSupabaseConfigured || unavailableTables.has("bingo_sync_state")) {
    return null;
  }
  try {
    const { data, error } = await supabase
      .from("bingo_sync_state")
      .select("state, updated_at")
      .eq("id", "global")
      .maybeSingle();

    if (error) {
      checkAndMarkTableError("bingo_sync_state", error);
      return null;
    }
    if (data && data.state) {
      const snap = (typeof data.state === "string" ? JSON.parse(data.state) : data.state) as GlobalGameSyncSnapshot;
      return snap;
    }
  } catch {}
  return null;
}

export async function publishGameSyncState(
  snapshot: GlobalGameSyncSnapshot,
  options: { skipDatabase?: boolean } = {}
): Promise<void> {
  const safeSnap = sanitizeSnapshotForBroadcast({
    ...snapshot,
    senderId: CLIENT_INSTANCE_ID,
    updatedAt: snapshot.updatedAt || Date.now(),
  });

  try {
    safeWebViewStorage.setItem(GLOBAL_SYNC_LOCAL_KEY, JSON.stringify(safeSnap));
  } catch {}

  if (!isSupabaseConfigured) return;

  ensureGlobalRoomChannel();
  sendBroadcastEvent("GAME_STATE_SYNC", safeSnap);

  if (!options.skipDatabase && !unavailableTables.has("bingo_sync_state")) {
    try {
      const { error } = await supabase.from("bingo_sync_state").upsert(
        {
          id: "global",
          state: safeSnap,
          updated_at: new Date(safeSnap.updatedAt).toISOString(),
        },
        { onConflict: "id" }
      );
      if (error) checkAndMarkTableError("bingo_sync_state", error);
    } catch {}
  }
}

export function subscribeToGlobalGameSync(handlers: {
  onGameState: (snapshot: GlobalGameSyncSnapshot) => void;
  onSyncRequest?: (requesterId: string) => void;
}): () => void {
  ensureGlobalRoomChannel();
  gameStateListeners.add(handlers.onGameState);
  if (handlers.onSyncRequest) {
    syncRequestListeners.add(handlers.onSyncRequest);
  }

  // Pull DB snapshot if table exists
  fetchLatestGlobalStateFromDB().then((dbSnap) => {
    if (dbSnap) {
      handlers.onGameState(dbSnap);
    }
  });

  // Also subscribe to postgres_changes on bingo_sync_state if available
  let dbChannel: RealtimeChannel | null = null;
  if (isSupabaseConfigured && !unavailableTables.has("bingo_sync_state")) {
    try {
      dbChannel = supabase
        .channel(`db-sync-state-${Date.now()}`)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "bingo_sync_state" },
          (payload: any) => {
            const raw = payload?.new?.state;
            if (raw) {
              try {
                const parsed = (typeof raw === "string" ? JSON.parse(raw) : raw) as GlobalGameSyncSnapshot;
                if (parsed.senderId !== CLIENT_INSTANCE_ID) {
                  handlers.onGameState(parsed);
                }
              } catch {}
            }
          }
        )
        .subscribe();
    } catch {}
  }

  return () => {
    gameStateListeners.delete(handlers.onGameState);
    if (handlers.onSyncRequest) {
      syncRequestListeners.delete(handlers.onSyncRequest);
    }
    if (dbChannel) {
      try {
        supabase.removeChannel(dbChannel);
      } catch {}
    }
  };
}

export function trackRealtimePresence(user: {
  email: string;
  name?: string;
  avatar?: string;
  role?: string;
}) {
  if (!user || !user.email) return;
  const entry: RealtimePresenceEntry = {
    email: user.email.toLowerCase().trim(),
    name: user.name || user.email.split("@")[0],
    avatar: compactAvatarForBroadcast(user.avatar) || "👤",
    role: user.role || "PLAYER",
    isOnline: true,
    lastActiveAt: Date.now(),
  };
  pendingPresencePayload = entry;
  ensureGlobalRoomChannel();
  if (globalRoomChannel && isGlobalChannelSubscribed) {
    try {
      globalRoomChannel.track(entry).catch(() => {});
    } catch {}
  }
}

export function getLatestPresenceMap(): Record<string, RealtimePresenceEntry> {
  return latestPresenceMap;
}

export function subscribeToRealtimePresence(
  callback: (map: Record<string, RealtimePresenceEntry>) => void
): () => void {
  ensureGlobalRoomChannel();
  presenceListeners.add(callback);
  callback(latestPresenceMap);
  return () => {
    presenceListeners.delete(callback);
  };
}

// =========================================================================
// 0. AUTENTICACIÓN Y PERFILES SUPABASE
// =========================================================================

export async function signUpWithSupabase(
  email: string,
  pass: string,
  metadata?: {
    name?: string;
    pagoMovilPhone?: string;
    pagoMovilBank?: string;
    pagoMovilId?: string;
    gender?: string;
    avatar?: string;
  }
): Promise<{ success: boolean; error?: string; user?: any }> {
  if (!isSupabaseConfigured) {
    return { success: true };
  }
  try {
    const { data, error } = await supabase.auth.signUp({
      email,
      password: pass,
      options: {
        data: metadata || {},
      },
    });
    if (error) {
      return { success: false, error: error.message };
    }
    return { success: true, user: data.user };
  } catch (err: any) {
    return { success: false, error: err?.message || "Error al conectar con Supabase" };
  }
}

export async function signInWithSupabase(
  email: string,
  pass: string
): Promise<{ success: boolean; error?: string; user?: any }> {
  if (!isSupabaseConfigured) {
    return { success: true };
  }
  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password: pass,
    });
    if (error) {
      return { success: false, error: error.message };
    }
    return { success: true, user: data.user };
  } catch (err: any) {
    return { success: false, error: err?.message || "Error al conectar con Supabase" };
  }
}

export async function upsertSupabaseProfile(profile: Partial<UserProfile>): Promise<void> {
  if (!profile.email || !isSupabaseConfigured || unavailableTables.has("profiles")) return;
  try {
    const { error } = await supabase.from("profiles").upsert(
      {
        email: profile.email.toLowerCase().trim(),
        name: profile.name,
        role: profile.role || "PLAYER",
        balance: Number(profile.balance) || 0,
        avatar: profile.avatar || "🤠",
        gender: profile.gender || "MALE",
        pago_movil_phone: profile.pagoMovilPhone || null,
        pago_movil_bank: profile.pagoMovilBank || null,
        pago_movil_id: profile.pagoMovilId || null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "email" }
    );
    if (error) checkAndMarkTableError("profiles", error);
  } catch {}
}

export async function fetchUserFromSupabaseByEmail(email: string): Promise<RegisteredUser | null> {
  if (!email || !isSupabaseConfigured) return null;
  const cleanEmail = email.toLowerCase().trim();

  // Check profiles (primary existing table)
  if (!unavailableTables.has("profiles")) {
    try {
      const { data, error } = await supabase
        .from("profiles")
        .select("*")
        .eq("email", cleanEmail)
        .maybeSingle();
      if (error) {
        checkAndMarkTableError("profiles", error);
      } else if (data) {
        return mapProfileOrUserRow(data);
      }
    } catch {}
  }

  // Check users table (if exists)
  if (!unavailableTables.has("users")) {
    try {
      const { data, error } = await supabase
        .from("users")
        .select("*")
        .eq("email", cleanEmail)
        .maybeSingle();
      if (error) {
        checkAndMarkTableError("users", error);
      } else if (data) {
        return mapProfileOrUserRow(data);
      }
    } catch {}
  }

  return null;
}

function mapProfileOrUserRow(d: any): RegisteredUser {
  const email = String(d.email || "").toLowerCase().trim();
  const isOnlineLive = Boolean(latestPresenceMap[email]);
  return {
    id: d.id || email,
    name: d.name || email.split("@")[0] || "Jugador",
    email,
    balance: Number(d.balance) || 0,
    gender: d.gender === "FEMALE" ? "FEMALE" : "MALE",
    avatar: d.avatar || "👤",
    isBanned: Boolean(d.is_banned),
    bannedReason: d.banned_reason || undefined,
    bannedAt: d.banned_at || undefined,
    registeredAt: d.registered_at || d.created_at || new Date().toISOString(),
    lastActiveAt: latestPresenceMap[email]?.lastActiveAt || d.updated_at || Date.now(),
    isOnline: isOnlineLive || d.is_online === true,
    pagoMovilPhone: d.pago_movil_phone || undefined,
    pagoMovilBank: d.pago_movil_bank || undefined,
    pagoMovilId: d.pago_movil_id || undefined,
    stats: {
      cartones: Number(d.stats_cartones) || 0,
      bingos: Number(d.stats_bingos) || 0,
      victorias: Number(d.stats_victorias) || Number(d.stats_bingos) || 0,
    },
  };
}

function mergeUserIntoLocalCaches(user: RegisteredUser) {
  if (!user || !user.email || isBotAccount(user.email, user.id)) return;
  const cleanEmail = user.email.toLowerCase().trim();
  ["chamo_registered_users_v1", "chamo_registered_users_v2"].forEach((key) => {
    try {
      const stored = safeWebViewStorage.getItem(key);
      const list: RegisteredUser[] = stored ? JSON.parse(stored) : [...DEFAULT_COMMUNITY_USERS];
      const idx = list.findIndex((u) => u?.email?.toLowerCase().trim() === cleanEmail);
      if (idx >= 0) {
        list[idx] = { ...list[idx], ...user };
      } else {
        list.push(user);
      }
      safeWebViewStorage.setItem(key, JSON.stringify(list));
    } catch {}
  });
}

// =========================================================================
// 1. USUARIOS REGISTRADOS (Sync desde profiles + users + Realtime Broadcast)
// =========================================================================

export function subscribeToUsers(
  callback: (users: RegisteredUser[]) => void
): () => void {
  const loadLocal = (): RegisteredUser[] => {
    const map = new Map<string, RegisteredUser>();
    DEFAULT_COMMUNITY_USERS.forEach((u) => map.set(u.email.toLowerCase().trim(), { ...u }));
    ["chamo_registered_users_v1", "chamo_registered_users_v2"].forEach((key) => {
      try {
        const stored = safeWebViewStorage.getItem(key);
        if (stored) {
          const parsed = JSON.parse(stored);
          if (Array.isArray(parsed)) {
            parsed.forEach((u) => {
              if (u && u.email && !isBotAccount(u.email, u.id)) {
                const clean = u.email.toLowerCase().trim();
                map.set(clean, { ...map.get(clean), ...u });
              }
            });
          }
        }
      } catch {}
    });
    return Array.from(map.values());
  };

  let currentList = loadLocal();
  callback(currentList);

  if (!isSupabaseConfigured) {
    return () => {};
  }

  ensureGlobalRoomChannel();

  const handleBroadcastUser = (incomingUser: RegisteredUser) => {
    const clean = incomingUser.email.toLowerCase().trim();
    const map = new Map<string, RegisteredUser>();
    currentList.forEach((u) => map.set(u.email.toLowerCase().trim(), u));
    const existing = map.get(clean);
    map.set(clean, {
      ...existing,
      ...incomingUser,
      avatar:
        incomingUser.avatar && incomingUser.avatar !== "👤"
          ? incomingUser.avatar
          : existing?.avatar || incomingUser.avatar || "👤",
    });
    currentList = Array.from(map.values()).filter((u) => u && u.email && !isBotAccount(u.email, u.id));
    callback(currentList);
  };
  userBroadcastListeners.add(handleBroadcastUser);

  const fetchUsers = async () => {
    const mergedMap = new Map<string, RegisteredUser>();
    DEFAULT_COMMUNITY_USERS.forEach((u) => mergedMap.set(u.email.toLowerCase().trim(), { ...u }));

    // Retain existing known fields (like full local avatars or ban flags if DB lacks column)
    currentList.forEach((u) => {
      if (u && u.email && !isBotAccount(u.email, u.id)) {
        mergedMap.set(u.email.toLowerCase().trim(), u);
      }
    });

    let fetchedAny = false;

    // 1. Fetch from 'profiles' table (active PostgreSQL table in Supabase)
    if (!unavailableTables.has("profiles")) {
      try {
        const { data, error } = await supabase
          .from("profiles")
          .select("*")
          .order("updated_at", { ascending: false });

        if (error) {
          checkAndMarkTableError("profiles", error);
        } else if (Array.isArray(data)) {
          fetchedAny = true;
          data.forEach((row: any) => {
            if (!row || !row.email) return;
            if (String(row.role || "").toUpperCase() === "ADMIN") return;
            const mapped = mapProfileOrUserRow(row);
            if (!isBotAccount(mapped.email, mapped.id)) {
              const prev = mergedMap.get(mapped.email);
              mergedMap.set(mapped.email, {
                ...prev,
                ...mapped,
                // Keep richer stats/ban state if profiles table doesn't store those columns yet
                isBanned: prev?.isBanned ?? mapped.isBanned,
                bannedReason: prev?.bannedReason ?? mapped.bannedReason,
                stats: prev?.stats && (prev.stats.victorias || prev.stats.bingos) ? prev.stats : mapped.stats,
              });
            }
          });
        }
      } catch {}
    }

    // 2. Fetch from 'users' table (if created via supabase_setup.sql)
    if (!unavailableTables.has("users")) {
      try {
        const { data, error } = await supabase
          .from("users")
          .select("*")
          .order("registered_at", { ascending: false });

        if (error) {
          checkAndMarkTableError("users", error);
        } else if (Array.isArray(data)) {
          fetchedAny = true;
          data.forEach((row: any) => {
            if (!row || !row.email) return;
            const mapped = mapProfileOrUserRow(row);
            if (!isBotAccount(mapped.email, mapped.id)) {
              const prev = mergedMap.get(mapped.email);
              mergedMap.set(mapped.email, { ...prev, ...mapped });
            }
          });
        }
      } catch {}
    }

    if (fetchedAny) {
      const clean = Array.from(mergedMap.values()).filter(
        (u) => u && u.email && !isBotAccount(u.email, u.id)
      );
      if (clean.length > 0) {
        currentList = clean;
        try {
          safeWebViewStorage.setItem("chamo_registered_users_v1", JSON.stringify(clean));
          safeWebViewStorage.setItem("chamo_registered_users_v2", JSON.stringify(clean));
        } catch {}
        callback(clean);
      }
    }
  };

  fetchUsers();

  const channelName = `realtime-users-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  let channel: RealtimeChannel | null = null;
  try {
    let builder = supabase.channel(channelName);
    if (!unavailableTables.has("profiles")) {
      builder = builder.on(
        "postgres_changes",
        { event: "*", schema: "public", table: "profiles" },
        () => fetchUsers()
      );
    }
    if (!unavailableTables.has("users")) {
      builder = builder.on(
        "postgres_changes",
        { event: "*", schema: "public", table: "users" },
        () => fetchUsers()
      );
    }
    channel = builder.subscribe();
  } catch {}

  const intervalId = setInterval(fetchUsers, 12000);

  return () => {
    clearInterval(intervalId);
    userBroadcastListeners.delete(handleBroadcastUser);
    if (channel) {
      try {
        supabase.removeChannel(channel);
      } catch {}
    }
  };
}

export async function saveUserToSupabase(user: RegisteredUser): Promise<void> {
  if (!user || !user.email) return;
  const cleanEmail = user.email.toLowerCase().trim();
  const normalizedUser: RegisteredUser = {
    ...user,
    email: cleanEmail,
  };

  mergeUserIntoLocalCaches(normalizedUser);

  if (!isSupabaseConfigured) return;

  // 1. Instant Realtime Broadcast across all connected phones
  ensureGlobalRoomChannel();
  sendBroadcastEvent("USER_SYNC", {
    senderId: CLIENT_INSTANCE_ID,
    user: compactUserForBroadcast(normalizedUser),
  });

  // 2. Persist in 'profiles' (existing PostgreSQL table — NEVER pass non-UUID id!)
  if (!unavailableTables.has("profiles")) {
    try {
      const { error } = await supabase.from("profiles").upsert(
        {
          email: cleanEmail,
          name: normalizedUser.name || cleanEmail.split("@")[0] || "Jugador",
          role: "PLAYER",
          balance: Number(normalizedUser.balance) || 0,
          gender: normalizedUser.gender || "MALE",
          avatar: normalizedUser.avatar || "👤",
          pago_movil_phone: normalizedUser.pagoMovilPhone || null,
          pago_movil_bank: normalizedUser.pagoMovilBank || null,
          pago_movil_id: normalizedUser.pagoMovilId || null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "email" }
      );
      if (error) checkAndMarkTableError("profiles", error);
    } catch {}
  }

  // 3. Persist in 'users' (if created via supabase_setup.sql)
  if (!unavailableTables.has("users")) {
    try {
      const payload = {
        id: normalizedUser.id || cleanEmail,
        email: cleanEmail,
        name: normalizedUser.name || cleanEmail.split("@")[0] || "Jugador",
        balance: Number(normalizedUser.balance) || 0,
        gender: normalizedUser.gender || "MALE",
        avatar: normalizedUser.avatar || "👤",
        is_banned: Boolean(normalizedUser.isBanned),
        banned_reason: normalizedUser.bannedReason || null,
        registered_at: normalizedUser.registeredAt || new Date().toISOString(),
        is_online: normalizedUser.isOnline !== false,
        pago_movil_phone: normalizedUser.pagoMovilPhone || null,
        pago_movil_bank: normalizedUser.pagoMovilBank || null,
        pago_movil_id: normalizedUser.pagoMovilId || null,
        stats_cartones: Number(normalizedUser.stats?.cartones) || 0,
        stats_bingos: Number(normalizedUser.stats?.bingos) || 0,
        stats_victorias:
          Number(normalizedUser.stats?.victorias) || Number(normalizedUser.stats?.bingos) || 0,
        updated_at: new Date().toISOString(),
      };

      const { error } = await supabase.from("users").upsert(payload, { onConflict: "email" });
      if (error) checkAndMarkTableError("users", error);
    } catch {}
  }
}

// =========================================================================
// 2. CHAT DE JUGADORES EN VIVO (Supabase Realtime Broadcast + PostgreSQL)
// =========================================================================

export function getLatestSundayMidnight(now: Date = new Date()): number {
  const d = new Date(now);
  const day = d.getDay();
  d.setDate(d.getDate() - day);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function subscribeToChatMessages(
  callback: (messages: ChatMessage[]) => void
): () => void {
  const loadLocal = (): ChatMessage[] => {
    try {
      const stored =
        safeWebViewStorage.getItem("chamo_chat_messages_v1") ||
        safeWebViewStorage.getItem("chamo_player_chat_messages_v2");
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}
    return [
      {
        id: "welcome-supa-1",
        senderEmail: "admin@bingoelchamo.com",
        senderName: "Administrador Chamo",
        senderAvatar: "🤠",
        role: "ADMIN",
        text: "¡Bienvenidos al Chat de Jugadores! Los mensajes están conectados en tiempo real con Supabase.",
        timestamp: new Date().toISOString(),
        createdAt: Date.now() - 60000,
      },
    ];
  };

  let currentMsgs = loadLocal();
  callback(currentMsgs);

  if (!isSupabaseConfigured) {
    return () => {};
  }

  ensureGlobalRoomChannel();

  const onBroadcastMsg = (msg: ChatMessage) => {
    if (currentMsgs.some((m) => m.id === msg.id)) return;
    currentMsgs = [...currentMsgs, msg].slice(-100);
    try {
      const serialized = JSON.stringify(currentMsgs);
      safeWebViewStorage.setItem("chamo_chat_messages_v1", serialized);
      safeWebViewStorage.setItem("chamo_player_chat_messages_v2", serialized);
    } catch {}
    callback(currentMsgs);
  };
  chatBroadcastListeners.add(onBroadcastMsg);

  const fetchMessages = async () => {
    if (unavailableTables.has("chat_messages")) return;
    try {
      const sundayCutoff = getLatestSundayMidnight();
      const { data, error } = await supabase
        .from("chat_messages")
        .select("*")
        .gte("created_at", sundayCutoff)
        .order("created_at", { ascending: true })
        .limit(100);

      if (error) {
        checkAndMarkTableError("chat_messages", error);
        return;
      }

      if (Array.isArray(data) && data.length > 0) {
        const mapped: ChatMessage[] = data.map((d: any) => ({
          id: d.id || `msg-${d.created_at}`,
          senderEmail: d.sender_email,
          senderName: d.sender_name,
          senderAvatar: d.sender_avatar,
          role: d.role || "PLAYER",
          text: d.text,
          timestamp: d.timestamp || new Date(d.created_at).toISOString(),
          createdAt: Number(d.created_at) || Date.now(),
        }));
        currentMsgs = mapped;
        try {
          const serialized = JSON.stringify(mapped);
          safeWebViewStorage.setItem("chamo_chat_messages_v1", serialized);
          safeWebViewStorage.setItem("chamo_player_chat_messages_v2", serialized);
        } catch {}
        callback(mapped);
      }
    } catch {}
  };

  fetchMessages();

  let channel: RealtimeChannel | null = null;
  if (!unavailableTables.has("chat_messages")) {
    const channelName = `realtime-chat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    try {
      channel = supabase
        .channel(channelName)
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "chat_messages" },
          () => {
            fetchMessages();
          }
        )
        .subscribe();
    } catch {}
  }

  const intervalId = setInterval(() => {
    if (!unavailableTables.has("chat_messages")) {
      fetchMessages();
    }
  }, 10000);

  return () => {
    clearInterval(intervalId);
    chatBroadcastListeners.delete(onBroadcastMsg);
    if (channel) {
      try {
        supabase.removeChannel(channel);
      } catch {}
    }
  };
}

export async function sendMessageToSupabase(msg: ChatMessage): Promise<void> {
  const safeMsg: ChatMessage = {
    ...msg,
    senderAvatar: compactAvatarForBroadcast(msg.senderAvatar) || "👤",
    createdAt: Number(msg.createdAt) || Date.now(),
  };

  // Update local caches
  ["chamo_chat_messages_v1", "chamo_player_chat_messages_v2"].forEach((key) => {
    try {
      const stored = safeWebViewStorage.getItem(key);
      const current: ChatMessage[] = stored ? JSON.parse(stored) : [];
      if (!current.some((m) => m.id === safeMsg.id)) {
        current.push(safeMsg);
        safeWebViewStorage.setItem(key, JSON.stringify(current.slice(-100)));
      }
    } catch {}
  });

  if (!isSupabaseConfigured) return;

  // Broadcast instantly to all connected phones
  ensureGlobalRoomChannel();
  sendBroadcastEvent("CHAT_MESSAGE", {
    senderId: CLIENT_INSTANCE_ID,
    message: safeMsg,
  });

  if (unavailableTables.has("chat_messages")) return;

  try {
    const payload = {
      id: safeMsg.id,
      sender_email: safeMsg.senderEmail,
      sender_name: safeMsg.senderName,
      sender_avatar: safeMsg.senderAvatar || "👤",
      role: safeMsg.role || "PLAYER",
      text: safeMsg.text,
      timestamp: String(safeMsg.timestamp),
      created_at: Number(safeMsg.createdAt) || Date.now(),
    };

    const { error } = await supabase.from("chat_messages").insert([payload]);
    if (error) checkAndMarkTableError("chat_messages", error);
  } catch {}
}

export async function purgeSundayHistoryFromSupabase(): Promise<number> {
  const sundayCutoff = getLatestSundayMidnight();
  ["chamo_chat_messages_v1", "chamo_player_chat_messages_v2"].forEach((key) => {
    try {
      const stored = safeWebViewStorage.getItem(key);
      if (stored) {
        const parsed: ChatMessage[] = JSON.parse(stored);
        const filtered = parsed.filter((m) => Number(m.createdAt || 0) >= sundayCutoff);
        safeWebViewStorage.setItem(key, JSON.stringify(filtered));
      }
    } catch {}
  });

  if (!isSupabaseConfigured || unavailableTables.has("chat_messages")) return 0;

  try {
    const { error } = await supabase
      .from("chat_messages")
      .delete()
      .lt("created_at", sundayCutoff);
    if (error) {
      checkAndMarkTableError("chat_messages", error);
      return 0;
    }
    return 1;
  } catch {
    return 0;
  }
}

// =========================================================================
// 3. DINERO POR PARTIDA DEL ADMINISTRADOR (Comisión del 20%)
// =========================================================================

export function subscribeToAdminEarnings(
  callback: (earnings: AdminGameEarning[]) => void
): () => void {
  const loadLocal = (): AdminGameEarning[] => {
    try {
      const stored = safeWebViewStorage.getItem("chamo_admin_dinero_por_partida_v1");
      if (stored) return JSON.parse(stored);
    } catch {}
    return [];
  };

  let currentEarnings = loadLocal();
  callback(currentEarnings);

  if (!isSupabaseConfigured) {
    return () => {};
  }

  ensureGlobalRoomChannel();

  const onBroadcastEarning = (earning: AdminGameEarning) => {
    currentEarnings = [earning, ...currentEarnings.filter((e) => e.id !== earning.id)];
    try {
      safeWebViewStorage.setItem("chamo_admin_dinero_por_partida_v1", JSON.stringify(currentEarnings));
    } catch {}
    callback(currentEarnings);
  };
  earningBroadcastListeners.add(onBroadcastEarning);

  const fetchEarnings = async () => {
    if (unavailableTables.has("admin_earnings")) return;
    try {
      const { data, error } = await supabase
        .from("admin_earnings")
        .select("*")
        .order("timestamp", { ascending: false });

      if (error) {
        checkAndMarkTableError("admin_earnings", error);
        return;
      }

      if (Array.isArray(data) && data.length > 0) {
        const mapped: AdminGameEarning[] = data.map((d: any) => ({
          id: d.id,
          gameId: d.game_id || d.id,
          gameType: d.game_type === "TORNEO_BILLETAL" ? "TORNEO_BILLETAL" : "JUEGO_NORMAL",
          date: d.date || new Date(d.timestamp).toLocaleDateString("es-VE"),
          timestamp: Number(d.timestamp) || Date.now(),
          grossPot: Number(d.gross_pot) || 0,
          netPlataEnJuego: Number(d.net_plata_en_juego) || 0,
          winnerPrize: Number(d.winner_prize) || 0,
          winnerEmail: d.winner_email || "",
          winnerName: d.winner_name || "Ganador",
          winnerAvatar: d.winner_avatar || "👤",
          adminEarnings20: Number(d.admin_earnings_20) || 0,
          cartonId: Number(d.carton_id) || 1,
          patternName: d.pattern_name || "Línea",
          isDuoWin: Boolean(d.is_duo_win),
          duoPartnerEmail: d.duo_partner_email || undefined,
          duoPartnerName: d.duo_partner_name || undefined,
        }));

        currentEarnings = mapped;
        try {
          safeWebViewStorage.setItem("chamo_admin_dinero_por_partida_v1", JSON.stringify(mapped));
        } catch {}
        callback(mapped);
      }
    } catch {}
  };

  fetchEarnings();

  let channel: RealtimeChannel | null = null;
  if (!unavailableTables.has("admin_earnings")) {
    const channelName = `realtime-earnings-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    try {
      channel = supabase
        .channel(channelName)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "admin_earnings" },
          () => {
            fetchEarnings();
          }
        )
        .subscribe();
    } catch {}
  }

  const intervalId = setInterval(() => {
    if (!unavailableTables.has("admin_earnings")) {
      fetchEarnings();
    }
  }, 15000);

  return () => {
    clearInterval(intervalId);
    earningBroadcastListeners.delete(onBroadcastEarning);
    if (channel) {
      try {
        supabase.removeChannel(channel);
      } catch {}
    }
  };
}

export async function saveAdminEarningToSupabase(
  earning: AdminGameEarning
): Promise<void> {
  const safeEarning: AdminGameEarning = {
    ...earning,
    winnerAvatar: compactAvatarForBroadcast(earning.winnerAvatar) || "👤",
  };

  try {
    const stored = safeWebViewStorage.getItem("chamo_admin_dinero_por_partida_v1");
    const current: AdminGameEarning[] = stored ? JSON.parse(stored) : [];
    const updated = [safeEarning, ...current.filter((e) => e.id !== safeEarning.id)];
    safeWebViewStorage.setItem("chamo_admin_dinero_por_partida_v1", JSON.stringify(updated));
  } catch {}

  if (!isSupabaseConfigured) return;

  ensureGlobalRoomChannel();
  sendBroadcastEvent("EARNING_SYNC", {
    senderId: CLIENT_INSTANCE_ID,
    earning: safeEarning,
  });

  if (unavailableTables.has("admin_earnings")) return;

  try {
    const payload = {
      id: safeEarning.id,
      game_id: safeEarning.gameId,
      game_type: safeEarning.gameType,
      date: safeEarning.date,
      timestamp: safeEarning.timestamp,
      gross_pot: safeEarning.grossPot,
      net_plata_en_juego: safeEarning.netPlataEnJuego,
      winner_prize: safeEarning.winnerPrize,
      winner_email: safeEarning.winnerEmail,
      winner_name: safeEarning.winnerName,
      winner_avatar: safeEarning.winnerAvatar || "👤",
      admin_earnings_20: safeEarning.adminEarnings20,
      carton_id: safeEarning.cartonId,
      pattern_name: safeEarning.patternName,
      is_duo_win: Boolean(safeEarning.isDuoWin),
      duo_partner_email: safeEarning.duoPartnerEmail || null,
      duo_partner_name: safeEarning.duoPartnerName || null,
    };

    const { error } = await supabase.from("admin_earnings").upsert(payload, { onConflict: "id" });
    if (error) checkAndMarkTableError("admin_earnings", error);
  } catch {}
}

// =========================================================================
// 4. NOTIFICACIONES EN VIVO
// =========================================================================

export async function sendNotificationToSupabase(
  notif: AppNotification
): Promise<void> {
  const safeNotif: AppNotification = {
    ...notif,
    senderAvatar: compactAvatarForBroadcast(notif.senderAvatar),
  };

  try {
    const stored = safeWebViewStorage.getItem("chamo_notifications_v1");
    const current: AppNotification[] = stored ? JSON.parse(stored) : [];
    const updated = [safeNotif, ...current.filter((n) => n.id !== safeNotif.id)];
    safeWebViewStorage.setItem("chamo_notifications_v1", JSON.stringify(updated));
  } catch {}

  if (!isSupabaseConfigured) return;

  ensureGlobalRoomChannel();
  sendBroadcastEvent("NOTIF_SYNC", {
    senderId: CLIENT_INSTANCE_ID,
    notif: safeNotif,
  });

  if (unavailableTables.has("notifications")) return;

  try {
    const payload = {
      id: safeNotif.id,
      user_email: safeNotif.recipientEmail.toLowerCase().trim(),
      type: safeNotif.type,
      title: safeNotif.title,
      message: safeNotif.message,
      read: Boolean(safeNotif.read),
      timestamp: safeNotif.createdAt || Date.now(),
      from_email: safeNotif.senderEmail || null,
      from_name: safeNotif.senderName || null,
      from_avatar: safeNotif.senderAvatar || null,
      data: safeNotif.data ? JSON.stringify(safeNotif.data) : null,
    };

    const { error } = await supabase.from("notifications").upsert(payload, { onConflict: "id" });
    if (error) checkAndMarkTableError("notifications", error);
  } catch {}
}

export function subscribeToUserNotifications(
  userEmail: string,
  callback: (notifications: AppNotification[]) => void
): () => void {
  const cleanEmail = userEmail.toLowerCase().trim();

  const loadLocal = (): AppNotification[] => {
    try {
      const stored = safeWebViewStorage.getItem("chamo_notifications_v1");
      if (stored) {
        const parsed: AppNotification[] = JSON.parse(stored);
        return parsed.filter(
          (n) =>
            n &&
            ((n.recipientEmail && n.recipientEmail.toLowerCase().trim() === cleanEmail) ||
              n.recipientEmail === "ALL")
        );
      }
    } catch {}
    return [];
  };

  let currentNotifs = loadLocal();
  callback(currentNotifs);

  if (!isSupabaseConfigured) return () => {};

  ensureGlobalRoomChannel();

  const onBroadcastNotif = (notif: AppNotification) => {
    const target = notif.recipientEmail?.toLowerCase().trim();
    if (target === cleanEmail || notif.recipientEmail === "ALL") {
      currentNotifs = [notif, ...currentNotifs.filter((n) => n.id !== notif.id)];
      callback(currentNotifs);
    }
  };
  notifBroadcastListeners.add(onBroadcastNotif);

  const fetchNotifs = async () => {
    if (unavailableTables.has("notifications")) return;
    try {
      const { data, error } = await supabase
        .from("notifications")
        .select("*")
        .or(`user_email.eq.${cleanEmail},user_email.eq.ALL`)
        .order("timestamp", { ascending: false });

      if (error) {
        checkAndMarkTableError("notifications", error);
        return;
      }

      if (Array.isArray(data)) {
        const mapped: AppNotification[] = data.map((d: any) => ({
          id: d.id,
          recipientEmail: d.user_email,
          type: d.type || "SYSTEM",
          title: d.title,
          message: d.message,
          read: Boolean(d.read),
          createdAt: Number(d.timestamp) || Date.now(),
          senderEmail: d.from_email,
          senderName: d.from_name,
          senderAvatar: d.from_avatar,
          data: d.data ? (typeof d.data === "string" ? JSON.parse(d.data) : d.data) : undefined,
        }));
        currentNotifs = mapped;
        callback(mapped);
      }
    } catch {}
  };

  fetchNotifs();

  let channel: RealtimeChannel | null = null;
  if (!unavailableTables.has("notifications")) {
    const channelName = `realtime-notifs-${cleanEmail.replace(/[^a-zA-Z0-9]/g, "_")}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    try {
      channel = supabase
        .channel(channelName)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "notifications" },
          () => {
            fetchNotifs();
          }
        )
        .subscribe();
    } catch {}
  }

  const intervalId = setInterval(() => {
    if (!unavailableTables.has("notifications")) {
      fetchNotifs();
    }
  }, 15000);

  return () => {
    clearInterval(intervalId);
    notifBroadcastListeners.delete(onBroadcastNotif);
    if (channel) {
      try {
        supabase.removeChannel(channel);
      } catch {}
    }
  };
}

export async function markNotificationAsReadInSupabase(
  notifId: string
): Promise<void> {
  try {
    const stored = safeWebViewStorage.getItem("chamo_notifications_v1");
    if (stored) {
      const current: AppNotification[] = JSON.parse(stored);
      const updated = current.map((n) =>
        n.id === notifId ? { ...n, read: true } : n
      );
      safeWebViewStorage.setItem("chamo_notifications_v1", JSON.stringify(updated));
    }
  } catch {}

  if (!isSupabaseConfigured || unavailableTables.has("notifications")) return;

  try {
    const { error } = await supabase.from("notifications").update({ read: true }).eq("id", notifId);
    if (error) checkAndMarkTableError("notifications", error);
  } catch {}
}

export async function markAllNotificationsAsReadInSupabase(
  userEmail: string
): Promise<void> {
  const cleanEmail = userEmail.toLowerCase().trim();
  try {
    const stored = safeWebViewStorage.getItem("chamo_notifications_v1");
    if (stored) {
      const current: AppNotification[] = JSON.parse(stored);
      const updated = current.map((n) =>
        n && n.recipientEmail && n.recipientEmail.toLowerCase().trim() === cleanEmail
          ? { ...n, read: true }
          : n
      );
      safeWebViewStorage.setItem("chamo_notifications_v1", JSON.stringify(updated));
    }
  } catch {}

  if (!isSupabaseConfigured || unavailableTables.has("notifications")) return;

  try {
    const { error } = await supabase
      .from("notifications")
      .update({ read: true })
      .eq("user_email", cleanEmail);
    if (error) checkAndMarkTableError("notifications", error);
  } catch {}
}

export async function deleteNotificationFromSupabase(
  notifId: string
): Promise<void> {
  try {
    const stored = safeWebViewStorage.getItem("chamo_notifications_v1");
    if (stored) {
      const current: AppNotification[] = JSON.parse(stored);
      const updated = current.filter((n) => n.id !== notifId);
      safeWebViewStorage.setItem("chamo_notifications_v1", JSON.stringify(updated));
    }
  } catch {}

  if (!isSupabaseConfigured || unavailableTables.has("notifications")) return;

  try {
    const { error } = await supabase.from("notifications").delete().eq("id", notifId);
    if (error) checkAndMarkTableError("notifications", error);
  } catch {}
}

// =========================================================================
// 5. SOLICITUDES Y JUEGO
// =========================================================================

export async function saveRechargeRequestToSupabase(
  req: RechargeRequest
): Promise<void> {
  try {
    const stored = safeWebViewStorage.getItem("chamo_recharges_v1");
    const current: RechargeRequest[] = stored ? JSON.parse(stored) : [];
    const updated = [req, ...current.filter((r) => r.id !== req.id)];
    safeWebViewStorage.setItem("chamo_recharges_v1", JSON.stringify(updated));
  } catch {}

  if (!isSupabaseConfigured || unavailableTables.has("recharge_requests")) return;

  try {
    const { error } = await supabase.from("recharge_requests").upsert({
      id: req.id,
      email: req.email.toLowerCase().trim(),
      monto: Number(req.monto) || 0,
      ref: req.ref,
      bank: req.bank || null,
      estado: req.estado,
      fecha: req.fecha,
      notes: req.notes || null,
      created_at: Date.now(),
    });
    if (error) checkAndMarkTableError("recharge_requests", error);
  } catch {}
}

export async function saveWithdrawRequestToSupabase(
  req: WithdrawRequest
): Promise<void> {
  try {
    const stored = safeWebViewStorage.getItem("chamo_withdraws_v1");
    const current: WithdrawRequest[] = stored ? JSON.parse(stored) : [];
    const updated = [req, ...current.filter((w) => w.id !== req.id)];
    safeWebViewStorage.setItem("chamo_withdraws_v1", JSON.stringify(updated));
  } catch {}

  if (!isSupabaseConfigured || unavailableTables.has("withdraw_requests")) return;

  try {
    const { error } = await supabase.from("withdraw_requests").upsert({
      id: req.id,
      email: req.email.toLowerCase().trim(),
      user_name: req.userName || req.email.split("@")[0],
      monto: Number(req.monto) || 0,
      datos: req.datos,
      estado: req.estado,
      fecha: req.fecha,
      notes: req.notes || null,
      created_at: Date.now(),
    });
    if (error) checkAndMarkTableError("withdraw_requests", error);
  } catch {}
}

export async function savePurchasedCartonsToSupabase(
  cardIds: number[]
): Promise<void> {
  try {
    safeWebViewStorage.setItem("chamo_purchased_cartons_v1", JSON.stringify(cardIds));
  } catch {}
}

export async function saveWonGameToSupabase(game: WonGameRecord): Promise<void> {
  try {
    const stored = safeWebViewStorage.getItem("chamo_won_games_v1");
    const current: WonGameRecord[] = stored ? JSON.parse(stored) : [];
    const updated = [game, ...current.filter((g) => g.id !== game.id)];
    safeWebViewStorage.setItem("chamo_won_games_v1", JSON.stringify(updated.slice(0, 50)));
  } catch {}
}

export async function saveHistoryRecordToSupabase(rec: HistoryRecord): Promise<void> {
  try {
    const stored = safeWebViewStorage.getItem("chamo_history_v1");
    const current: HistoryRecord[] = stored ? JSON.parse(stored) : [];
    const updated = [rec, ...current.filter((h) => h.id !== rec.id)];
    safeWebViewStorage.setItem("chamo_history_v1", JSON.stringify(updated.slice(0, 50)));
  } catch {}
}

export async function broadcastWinnerToSupabase(announcement: WinnerAnnouncement): Promise<void> {
  try {
    safeWebViewStorage.setItem("chamo_winner_announcement_v1", JSON.stringify(announcement));
  } catch {}
}

export async function clearWinnerInSupabase(): Promise<void> {
  try {
    safeWebViewStorage.removeItem("chamo_winner_announcement_v1");
  } catch {}
}
