import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  UserProfile,
  BingoCard,
  HistoryRecord,
  OnlinePlayer,
  RechargeRequest,
  WithdrawRequest,
  RegisteredUser,
  WonGameRecord,
  WinnerAnnouncement,
  ToastMessage,
  TorneoBilletalConfig,
  AdminGameEarning,
} from "./types";
import { generateAllCartons, evaluateCardFigure, getBallLetter } from "./utils/bingo";
import { audioEngine } from "./utils/audio";
import { DEFAULT_COMMUNITY_USERS, isBotAccount } from "./data/communityUsers";
import {
  subscribeToUsers,
  saveUserToSupabase,
  subscribeToAdminEarnings,
  saveAdminEarningToSupabase,
  subscribeToGlobalGameSync,
  publishGameSyncState,
  trackRealtimePresence,
  subscribeToRealtimePresence,
  GlobalGameSyncSnapshot,
  RealtimePresenceEntry,
  hasExpressBackend,
  saveRechargeRequestToSupabase,
  saveWithdrawRequestToSupabase,
  sendNotificationToSupabase,
  fetchUserFromSupabaseByEmail,
  CLIENT_INSTANCE_ID,
} from "./supabase";
import { AuthScreen } from "./components/AuthScreen";
import { AdminLobby } from "./components/AdminLobby";
import { PlayerLobby } from "./components/PlayerLobby";
import { BannedScreen } from "./components/BannedScreen";
import { MaintenanceOverlay } from "./components/MaintenanceOverlay";
import { ToastContainer } from "./components/ToastContainer";
import { LogoutConfirmModal } from "./components/LogoutConfirmModal";
import { RechargeModal } from "./components/RechargeModal";
import { WithdrawModal } from "./components/WithdrawModal";
import { MyCartonsModal } from "./components/MyCartonsModal";
import { MusicPlayerModal } from "./components/MusicPlayerModal";
import { StatsModal } from "./components/StatsModal";
import { HelpModal } from "./components/HelpModal";
import { WinnerAnnouncementModal } from "./components/WinnerAnnouncementModal";
import { isSpecialLuckyBall, getSpecialBallTitle } from "./components/RotatingMeshTombola";
import confetti from "canvas-confetti";

const DEFAULT_TORNEO_CONFIG: TorneoBilletalConfig = {
  isEnabled: false, // Por defecto cerrado ("acostada usuarios cerrados") hasta que el administrador lo habilite
  title: "Gran Torneo Billetal - Bingo el Chamo",
  prizeVES: 15000,
  entryFeeVES: 100,
  scheduledTime: "Sábado Especial 8:00 PM (Hora de Venezuela)",
  rulesDescription:
    "Modalidad Cartón Lleno de Alta Premiación. Pozo garantizado en Bolívares. El primer participante en cantar Bingo se lleva la premiación oficial.",
  minPlayers: 5,
  maxPlayers: 100,
  registeredCount: 0,
  registeredUsers: [],
  lastUpdated: Date.now(),
  adminNote: "El acceso a usuarios está cerrado temporalmente por la Administración.",
};

const DEFAULT_USER: UserProfile = {
  email: "amilcarrz030201@gmail.com",
  name: "Amilcar (El Chamo)",
  role: "PLAYER",
  balance: 350.0,
  avatar: "🤠",
  gender: "MALE",
  stats: {
    cartones: 12,
    bingos: 3,
    victorias: 3,
  },
};

export default function App() {
  // 1. Current Authenticated User (Initializes with Amilcar by default so Bingo el Chamo opens immediately)
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(() => {
    try {
      const stored = localStorage.getItem("chamo_current_user_v1");
      if (stored) return JSON.parse(stored);
    } catch {}
    return DEFAULT_USER;
  });

  // 2. All 200 Bingo Cartons (deterministic generation)
  const allCards = useMemo<BingoCard[]>(() => generateAllCartons(200), []);
  const [activeCartonId, setActiveCartonId] = useState<number>(1);
  const [purchasedCardIds, setPurchasedCardIds] = useState<number[]>(() => {
    try {
      const stored = localStorage.getItem("chamo_purchased_cartons_v1");
      if (stored) return JSON.parse(stored);
    } catch {}
    return [1];
  });
  const [favoriteCardIds, setFavoriteCardIds] = useState<number[]>(() => {
    try {
      const stored = localStorage.getItem("chamo_fav_cartons_v1");
      if (stored) return JSON.parse(stored);
    } catch {}
    return [];
  });

  // 3. Tombola State
  const [drawnBalls, setDrawnBalls] = useState<number[]>([]);
  const [currentBall, setCurrentBall] = useState<number | null>(null);
  const [autoMode, setAutoMode] = useState<boolean>(false);
  const [drawIntervalSeconds, setDrawIntervalSeconds] = useState<number>(4);
  const [cartonPrice, setCartonPrice] = useState<number>(() => {
    try {
      const stored = localStorage.getItem("chamo_carton_price_v1");
      if (stored) {
        const val = Number(stored);
        if (!isNaN(val) && val > 0) return val;
      }
    } catch {}
    return 60;
  });
  // Pozo total bruto (ej: 1000 VES). Plata en juego muestra 800 VES (80%), Admin gana 20% (200 VES)
  const [grossPot, setGrossPot] = useState<number>(() => {
    try {
      const stored = localStorage.getItem("chamo_gross_pot_v1");
      if (stored) {
        const val = Number(stored);
        if (!isNaN(val) && val > 0) return val;
      }
    } catch {}
    return 1000;
  });
  const plataEnJuego = useMemo(() => Number((grossPot * 0.8).toFixed(2)), [grossPot]);

  // 4. Room Countdown Timer State
  const [roomSeconds, setRoomSeconds] = useState<number>(1800);
  const [configuredRoomDuration, setConfiguredRoomDuration] = useState<number>(1800);
  const [isRoomTimerPaused, setIsRoomTimerPaused] = useState<boolean>(false);

  // 5. Game Records & Financial Requests
  const [rechargeRequests, setRechargeRequests] = useState<RechargeRequest[]>(() => {
    try {
      const stored = localStorage.getItem("chamo_recharges_v1");
      if (stored) return JSON.parse(stored);
    } catch {}
    return [];
  });

  const [withdrawRequests, setWithdrawRequests] = useState<WithdrawRequest[]>(() => {
    try {
      const stored = localStorage.getItem("chamo_withdraws_v1");
      if (stored) return JSON.parse(stored);
    } catch {}
    return [];
  });

  const [history, setHistory] = useState<HistoryRecord[]>(() => {
    try {
      const stored = localStorage.getItem("chamo_history_v1");
      if (stored) return JSON.parse(stored);
    } catch {}
    return [];
  });

  const [registeredUsers, setRegisteredUsers] = useState<RegisteredUser[]>(() => {
    try {
      const stored = localStorage.getItem("chamo_registered_users_v1");
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          const clean = parsed.filter((u) => u && u.email && !isBotAccount(u.email, u.id));
          if (clean.length > 0) return clean;
        }
      }
    } catch {}
    return DEFAULT_COMMUNITY_USERS;
  });

  const [realtimePresenceMap, setRealtimePresenceMap] = useState<
    Record<string, RealtimePresenceEntry>
  >({});

  const [wonGamesHistory, setWonGamesHistory] = useState<WonGameRecord[]>(() => {
    try {
      const stored = localStorage.getItem("chamo_won_games_v1");
      if (stored) return JSON.parse(stored);
    } catch {}
    return [];
  });
  const [currentWonGame, setCurrentWonGame] = useState<WonGameRecord | null>(null);
  const [winnerAnnouncement, setWinnerAnnouncement] = useState<WinnerAnnouncement | null>(null);

  // Menú del Administrador: Dinero por Partida (Comisión 20% de cada partida)
  const [adminEarnings, setAdminEarnings] = useState<AdminGameEarning[]>(() => {
    try {
      const stored = localStorage.getItem("chamo_admin_dinero_por_partida_v1");
      if (stored) return JSON.parse(stored);
    } catch {}
    return [];
  });

  useEffect(() => {
    const unsubscribe = subscribeToAdminEarnings((earnings) => {
      if (earnings && earnings.length > 0) {
        setAdminEarnings(earnings);
        try {
          localStorage.setItem("chamo_admin_dinero_por_partida_v1", JSON.stringify(earnings));
        } catch {}
      }
    });
    return () => unsubscribe();
  }, []);

  // 6. Maintenance Mode
  const [isMaintenanceMode, setIsMaintenanceMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem("chamo_maintenance_v1") === "true";
    } catch {
      return false;
    }
  });

  // 7. Torneo Billetal State (Synchronized with Supabase & optional Express backend)
  const [torneoConfig, setTorneoConfig] = useState<TorneoBilletalConfig>(() => {
    try {
      const stored = localStorage.getItem("chamo_torneo_config_v1");
      if (stored) return JSON.parse(stored);
    } catch {}
    return DEFAULT_TORNEO_CONFIG;
  });

  // Live Snapshot Ref for real-time bidirectional synchronization with Supabase
  const syncVersionRef = useRef<number>(0);
  const lastSyncAtRef = useRef<number>(0);
  const lastLocalUserUpdateRef = useRef<number>(0);
  const timerUpdatedAtRef = useRef<number>(Date.now());
  const latestRoomSnapshotRef = useRef<GlobalGameSyncSnapshot>({
    version: 0,
    updatedAt: 0,
    senderId: CLIENT_INSTANCE_ID,
    drawnBalls: [],
    currentBall: null,
    autoMode: false,
    drawIntervalSeconds: 4,
    roomSeconds: 1800,
    configuredRoomDuration: 1800,
    isRoomTimerPaused: false,
    timerUpdatedAt: Date.now(),
    grossPot: 1000,
    cartonPrice: 60,
    purchasedCardIds: [1],
    isMaintenanceMode: false,
    torneoConfig: DEFAULT_TORNEO_CONFIG,
    winnerAnnouncement: null,
    currentWonGame: null,
    wonGamesHistory: [],
    rechargeRequests: [],
    withdrawRequests: [],
  });

  // Keep snapshot ref synced with latest React state
  latestRoomSnapshotRef.current = {
    version: syncVersionRef.current,
    updatedAt: lastSyncAtRef.current,
    senderId: CLIENT_INSTANCE_ID,
    drawnBalls,
    currentBall,
    autoMode,
    drawIntervalSeconds,
    roomSeconds,
    configuredRoomDuration,
    isRoomTimerPaused,
    timerUpdatedAt: timerUpdatedAtRef.current,
    grossPot,
    cartonPrice,
    purchasedCardIds,
    isMaintenanceMode,
    torneoConfig,
    winnerAnnouncement,
    currentWonGame,
    wonGamesHistory,
    rechargeRequests,
    withdrawRequests,
  };

  const emitRoomSync = useCallback(
    (overrides: Partial<GlobalGameSyncSnapshot> = {}, skipDatabase = false) => {
      const now = Date.now();
      syncVersionRef.current += 1;
      lastSyncAtRef.current = now;
      if (
        overrides.roomSeconds !== undefined ||
        overrides.isRoomTimerPaused !== undefined ||
        overrides.configuredRoomDuration !== undefined
      ) {
        timerUpdatedAtRef.current = now;
      }
      const nextSnap: GlobalGameSyncSnapshot = {
        ...latestRoomSnapshotRef.current,
        ...overrides,
        version: syncVersionRef.current,
        updatedAt: now,
        senderId: CLIENT_INSTANCE_ID,
        timerUpdatedAt: overrides.timerUpdatedAt ?? timerUpdatedAtRef.current,
      };
      latestRoomSnapshotRef.current = nextSnap;
      publishGameSyncState(nextSnap, { skipDatabase }).catch(() => {});
    },
    []
  );

  const handleUpdatePlataEnJuego = useCallback(
    (newPlata: number) => {
      const newGross = Number((newPlata / 0.8).toFixed(2));
      setGrossPot(newGross);
      try {
        localStorage.setItem("chamo_gross_pot_v1", String(newGross));
      } catch {}
      emitRoomSync({ grossPot: newGross });
    },
    [emitRoomSync]
  );

  // 8. Toast Notifications
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const addToast = useCallback((toast: Omit<ToastMessage, "id" | "timestamp">) => {
    const newToast: ToastMessage = {
      ...toast,
      id: `toast-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      timestamp: Date.now(),
    };
    setToasts((prev) => [newToast, ...prev.slice(0, 4)]);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // 9. Modals State
  const [rechargeModalOpen, setRechargeModalOpen] = useState(false);
  const [withdrawModalOpen, setWithdrawModalOpen] = useState(false);
  const [myCartonsModalOpen, setMyCartonsModalOpen] = useState(false);
  const [musicModalOpen, setMusicModalOpen] = useState(false);
  const [statsModalOpen, setStatsModalOpen] = useState(false);
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);

  // 10. Sync Current User in localStorage
  useEffect(() => {
    if (currentUser) {
      try {
        localStorage.setItem("chamo_current_user_v1", JSON.stringify(currentUser));
      } catch {}
    } else {
      try {
        localStorage.removeItem("chamo_current_user_v1");
      } catch {}
    }
  }, [currentUser]);

  // 11. Purge legacy mock bots on boot and sync Registered Users in localStorage
  useEffect(() => {
    try {
      const purgeBotsFromStorageKey = (key: string) => {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            const cleaned = parsed.filter((item) => {
              if (typeof item === "string") return !isBotAccount(item);
              if (item && item.email) return !isBotAccount(item.email, item.id);
              return true;
            });
            localStorage.setItem(key, JSON.stringify(cleaned));
          }
        }
      };
      purgeBotsFromStorageKey("chamo_registered_users_v1");
      purgeBotsFromStorageKey("chamo_registered_users_v2");
      purgeBotsFromStorageKey("chamo_received_friend_reqs_v1");
      purgeBotsFromStorageKey("chamo_sent_friend_reqs_v1");
    } catch {}
  }, []);

  // 11b. Real-time Supabase Users Listener: Syncs all genuinely registered users across devices
  useEffect(() => {
    const unsubscribe = subscribeToUsers((remoteUsers) => {
      if (remoteUsers && Array.isArray(remoteUsers)) {
        setRegisteredUsers((prev) => {
          const map = new Map<string, RegisteredUser>();
          DEFAULT_COMMUNITY_USERS.forEach((u) => {
            map.set(u.email.toLowerCase().trim(), { ...u });
          });
          prev.forEach((u) => {
            if (u && u.email && !isBotAccount(u.email, u.id)) {
              const key = u.email.toLowerCase().trim();
              const existing = map.get(key);
              map.set(key, { ...existing, ...u });
            }
          });
          remoteUsers.forEach((u) => {
            if (u && u.email && !isBotAccount(u.email, u.id)) {
              const key = u.email.toLowerCase().trim();
              const existing = map.get(key);
              map.set(key, {
                ...existing,
                ...u,
                avatar:
                  u.avatar && u.avatar !== "👤"
                    ? u.avatar
                    : existing?.avatar || u.avatar || "👤",
                id: u.id || existing?.id || `user-${key}`,
              });
            }
          });
          return Array.from(map.values());
        });
      }
    });
    return () => unsubscribe();
  }, []);

  // 11c. Hydrate & live-sync currentUser balance/ban state from Supabase registeredUsers
  useEffect(() => {
    if (!currentUser || currentUser.role !== "PLAYER") return;
    if (Date.now() - lastLocalUserUpdateRef.current < 2500) return;

    const cleanEmail = currentUser.email.toLowerCase().trim();
    const remote = registeredUsers.find(
      (u) => u.email?.toLowerCase().trim() === cleanEmail
    );
    if (!remote) return;

    const nextBalance =
      typeof remote.balance === "number" ? Number(remote.balance) : currentUser.balance;
    const nextBanned = Boolean(remote.isBanned);

    if (
      nextBalance !== currentUser.balance ||
      nextBanned !== Boolean(currentUser.isBanned) ||
      remote.bannedReason !== currentUser.bannedReason
    ) {
      setCurrentUser((prev) => {
        if (!prev || prev.email.toLowerCase().trim() !== cleanEmail) return prev;
        return {
          ...prev,
          balance: nextBalance,
          isBanned: nextBanned,
          bannedReason: remote.bannedReason,
          bannedAt: remote.bannedAt,
          stats: remote.stats || prev.stats,
        };
      });
    }
  }, [registeredUsers, currentUser?.email]);

  // 11c-2. Fetch fresh profile from Supabase on initial boot for current player
  useEffect(() => {
    if (!currentUser || currentUser.role !== "PLAYER") return;
    let active = true;
    fetchUserFromSupabaseByEmail(currentUser.email).then((remote) => {
      if (!active || !remote) return;
      if (Date.now() - lastLocalUserUpdateRef.current < 2500) return;
      setCurrentUser((prev) => {
        if (!prev || prev.email.toLowerCase().trim() !== remote.email.toLowerCase().trim()) {
          return prev;
        }
        return {
          ...prev,
          name: remote.name || prev.name,
          balance: typeof remote.balance === "number" ? remote.balance : prev.balance,
          avatar: remote.avatar && remote.avatar !== "👤" ? remote.avatar : prev.avatar,
          isBanned: remote.isBanned ?? prev.isBanned,
          bannedReason: remote.bannedReason ?? prev.bannedReason,
          pagoMovilPhone: remote.pagoMovilPhone || prev.pagoMovilPhone,
          pagoMovilBank: remote.pagoMovilBank || prev.pagoMovilBank,
          pagoMovilId: remote.pagoMovilId || prev.pagoMovilId,
        };
      });
    });
    return () => {
      active = false;
    };
  }, [currentUser?.email]);

  // 11d. Sync Registered Users in localStorage
  useEffect(() => {
    try {
      const cleanUsers = registeredUsers.filter((u) => u && u.email && !isBotAccount(u.email, u.id));
      localStorage.setItem("chamo_registered_users_v1", JSON.stringify(cleanUsers));
    } catch {}
  }, [registeredUsers]);

  // 12. Sync Recharges & Withdrawals
  useEffect(() => {
    try {
      localStorage.setItem("chamo_recharges_v1", JSON.stringify(rechargeRequests));
    } catch {}
  }, [rechargeRequests]);

  useEffect(() => {
    try {
      localStorage.setItem("chamo_withdraws_v1", JSON.stringify(withdrawRequests));
    } catch {}
  }, [withdrawRequests]);

  useEffect(() => {
    try {
      localStorage.setItem("chamo_history_v1", JSON.stringify(history));
    } catch {}
  }, [history]);

  // 12b. MASTER SUPABASE REALTIME SYNC (Tombola, Timer, Pot, Cartons, Torneo, Recharges, Withdraws, Maintenance, Winners)
  useEffect(() => {
    const unsubscribePresence = subscribeToRealtimePresence((map) => {
      setRealtimePresenceMap(map);
    });

    const unsubscribeRoom = subscribeToGlobalGameSync({
      onGameState: (snap) => {
        if (!snap || typeof snap !== "object") return;
        if (snap.updatedAt && snap.updatedAt < lastSyncAtRef.current) return;

        const prevSnap = latestRoomSnapshotRef.current;
        lastSyncAtRef.current = Math.max(lastSyncAtRef.current, snap.updatedAt || Date.now());
        syncVersionRef.current = Math.max(syncVersionRef.current, snap.version || 0);

        // Tombola sync + ball draw notification/sound for players
        if (Array.isArray(snap.drawnBalls)) {
          setDrawnBalls(snap.drawnBalls);
        }
        if (snap.currentBall !== undefined) {
          if (
            snap.currentBall !== null &&
            snap.currentBall !== prevSnap.currentBall &&
            (snap.drawnBalls?.length || 0) > (prevSnap.drawnBalls?.length || 0)
          ) {
            const isLucky = isSpecialLuckyBall(snap.currentBall);
            if (isLucky) {
              audioEngine.playSpecialBallFanfare();
            } else {
              audioEngine.playBallDrawn(snap.currentBall);
            }
          }
          setCurrentBall(snap.currentBall);
        }
        if (typeof snap.autoMode === "boolean") setAutoMode(snap.autoMode);
        if (typeof snap.drawIntervalSeconds === "number") {
          setDrawIntervalSeconds(snap.drawIntervalSeconds);
        }

        // Room countdown timer sync
        if (typeof snap.configuredRoomDuration === "number") {
          setConfiguredRoomDuration(snap.configuredRoomDuration);
        }
        if (typeof snap.isRoomTimerPaused === "boolean") {
          setIsRoomTimerPaused(snap.isRoomTimerPaused);
        }
        if (typeof snap.roomSeconds === "number") {
          const dur = Math.max(10, snap.configuredRoomDuration || 1800);
          let syncedSeconds = snap.roomSeconds;
          if (!snap.isRoomTimerPaused && snap.timerUpdatedAt) {
            const elapsedSec = Math.floor(Math.max(0, Date.now() - snap.timerUpdatedAt) / 1000);
            syncedSeconds = ((syncedSeconds - elapsedSec) % dur + dur) % dur || dur;
          }
          timerUpdatedAtRef.current = Date.now();
          setRoomSeconds(syncedSeconds);
        }

        // Economy, Pot & Cartons sync
        if (typeof snap.grossPot === "number" && snap.grossPot > 0) {
          setGrossPot(snap.grossPot);
          try {
            localStorage.setItem("chamo_gross_pot_v1", String(snap.grossPot));
          } catch {}
        }
        if (typeof snap.cartonPrice === "number" && snap.cartonPrice > 0) {
          setCartonPrice(snap.cartonPrice);
          try {
            localStorage.setItem("chamo_carton_price_v1", String(snap.cartonPrice));
          } catch {}
        }
        if (Array.isArray(snap.purchasedCardIds)) {
          setPurchasedCardIds(snap.purchasedCardIds);
          try {
            localStorage.setItem("chamo_purchased_cartons_v1", JSON.stringify(snap.purchasedCardIds));
          } catch {}
        }

        // Maintenance sync
        if (typeof snap.isMaintenanceMode === "boolean") {
          setIsMaintenanceMode(snap.isMaintenanceMode);
          try {
            localStorage.setItem("chamo_maintenance_v1", snap.isMaintenanceMode ? "true" : "false");
          } catch {}
        }

        // Torneo Billetal sync
        if (snap.torneoConfig && typeof snap.torneoConfig.isEnabled === "boolean") {
          setTorneoConfig((prev) => {
            if (
              currentUser &&
              currentUser.role === "PLAYER" &&
              prev.isEnabled !== snap.torneoConfig.isEnabled
            ) {
              if (snap.torneoConfig.isEnabled) {
                addToast({
                  title: "🏆 ¡Torneo Billetal Habilitado!",
                  message: `El Administrador ha abierto el Torneo Billetal. Pozo: ${(snap.torneoConfig.prizeVES || 15000).toLocaleString()} VES.`,
                  type: "ball",
                  ballLetter: "B",
                  ballNumber: 7,
                });
              } else {
                addToast({
                  title: "🔒 Torneo Billetal Cerrado",
                  message: "El Administrador ha cerrado el Torneo Billetal para los usuarios.",
                  type: "warning",
                });
              }
            }
            try {
              localStorage.setItem("chamo_torneo_config_v1", JSON.stringify(snap.torneoConfig));
            } catch {}
            return snap.torneoConfig;
          });
        }

        // Recharges & Withdrawals sync (preserving any large local voucherImage if broadcast stripped it)
        if (Array.isArray(snap.rechargeRequests)) {
          setRechargeRequests((prev) => {
            const voucherMap = new Map<string, string>();
            prev.forEach((r) => {
              if (r.voucherImage) voucherMap.set(r.id, r.voucherImage);
            });
            return snap.rechargeRequests.map((r) => ({
              ...r,
              voucherImage: r.voucherImage || voucherMap.get(r.id),
            }));
          });
        }
        if (Array.isArray(snap.withdrawRequests)) {
          setWithdrawRequests(snap.withdrawRequests);
        }

        // Winner announcements & history sync
        if (Array.isArray(snap.wonGamesHistory)) {
          setWonGamesHistory(snap.wonGamesHistory);
          try {
            localStorage.setItem("chamo_won_games_v1", JSON.stringify(snap.wonGamesHistory));
          } catch {}
        }
        if (snap.currentWonGame !== undefined) {
          setCurrentWonGame(snap.currentWonGame);
        }
        if (snap.winnerAnnouncement !== undefined) {
          if (
            snap.winnerAnnouncement &&
            snap.winnerAnnouncement.id !== prevSnap.winnerAnnouncement?.id
          ) {
            const isSelfWinner = Boolean(
              currentUser &&
                snap.winnerAnnouncement.winnerEmail?.toLowerCase() ===
                  currentUser.email.toLowerCase()
            );
            setWinnerAnnouncement({
              ...snap.winnerAnnouncement,
              isSelf: isSelfWinner,
            });
            audioEngine.playBingoWin();
          } else if (!snap.winnerAnnouncement) {
            setWinnerAnnouncement(null);
          }
        }
      },
      onSyncRequest: () => {
        const snap = latestRoomSnapshotRef.current;
        const hasState =
          currentUser?.role === "ADMIN" ||
          lastSyncAtRef.current > 0 ||
          snap.drawnBalls.length > 0 ||
          snap.rechargeRequests.length > 0 ||
          snap.withdrawRequests.length > 0 ||
          snap.purchasedCardIds.length > 1;
        if (!hasState) return;
        const delay = currentUser?.role === "ADMIN" ? 60 : 300 + Math.random() * 450;
        setTimeout(() => {
          publishGameSyncState(latestRoomSnapshotRef.current, { skipDatabase: true }).catch(() => {});
        }, delay);
      },
    });

    return () => {
      unsubscribePresence();
      unsubscribeRoom();
    };
  }, [currentUser?.email, currentUser?.role, addToast]);

  // 13. Optional Express Backend Torneo Sync (skipped automatically on GitHub Pages / WebIntoApp)
  useEffect(() => {
    let isMounted = true;
    let interval: ReturnType<typeof setInterval> | null = null;

    hasExpressBackend().then((hasBackend) => {
      if (!isMounted || !hasBackend) return;

      const fetchTorneoStatus = async () => {
        try {
          const res = await fetch("/api/torneo");
          if (res.ok) {
            const data = await res.json();
            if (isMounted && data && typeof data.isEnabled === "boolean") {
              setTorneoConfig((prev) => {
                if (
                  prev.isEnabled !== data.isEnabled ||
                  prev.prizeVES !== data.prizeVES ||
                  prev.registeredCount !== data.registeredCount ||
                  prev.lastUpdated !== data.lastUpdated
                ) {
                  try {
                    localStorage.setItem("chamo_torneo_config_v1", JSON.stringify(data));
                  } catch {}
                  return data;
                }
                return prev;
              });
            }
          }
        } catch {}
      };

      fetchTorneoStatus();
      interval = setInterval(fetchTorneoStatus, 6000);
    });

    return () => {
      isMounted = false;
      if (interval) clearInterval(interval);
    };
  }, []);

  // 14. Presence Heartbeat (Supabase Realtime Presence ALWAYS + Express fallback if available)
  useEffect(() => {
    if (!currentUser) return;

    const sendHeartbeat = async () => {
      trackRealtimePresence({
        email: currentUser.email,
        name: currentUser.name || currentUser.email.split("@")[0],
        avatar: currentUser.avatar || "👤",
        role: currentUser.role,
      });

      const hasBackend = await hasExpressBackend();
      if (!hasBackend) return;
      try {
        await fetch("/api/presence/heartbeat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: currentUser.email,
            name: currentUser.name || currentUser.email.split("@")[0],
            avatar: currentUser.avatar || "👤",
            isOnline: true,
            role: currentUser.role,
          }),
        });
      } catch {}
    };

    sendHeartbeat();
    const timer = setInterval(sendHeartbeat, 15000);
    return () => clearInterval(timer);
  }, [currentUser?.email, currentUser?.name, currentUser?.avatar, currentUser?.role]);

  // 15. Countdown Timer Logic
  useEffect(() => {
    if (isRoomTimerPaused) return;
    const interval = setInterval(() => {
      setRoomSeconds((prev) => {
        if (prev <= 1) return configuredRoomDuration;
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [isRoomTimerPaused, configuredRoomDuration]);

  const formattedCountdown = useMemo(() => {
    const m = Math.floor(roomSeconds / 60);
    const s = roomSeconds % 60;
    return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  }, [roomSeconds]);

  // 16. Tombola Ball Drawer (Broadcasts instantly to all phones via Supabase)
  const handleDrawNextBall = useCallback(() => {
    setDrawnBalls((prev) => {
      const remainingBalls = Array.from({ length: 75 }, (_, i) => i + 1).filter(
        (b) => !prev.includes(b)
      );
      if (remainingBalls.length === 0) {
        addToast({
          title: "Fin del Juego",
          message: "Se han extraído las 75 bolas de la tómbola.",
          type: "info",
        });
        return prev;
      }
      const randomIdx = Math.floor(Math.random() * remainingBalls.length);
      const nextBall = remainingBalls[randomIdx];
      const updatedDrawn = [...prev, nextBall];
      setCurrentBall(nextBall);

      // Sync to all connected devices via Supabase Realtime
      emitRoomSync({ drawnBalls: updatedDrawn, currentBall: nextBall });

      // Check if this new ball triggers a win or is a Venezuelan lucky ball
      const isLucky = isSpecialLuckyBall(nextBall);
      let isWin = false;
      for (const cardId of purchasedCardIds) {
        const card = allCards.find((c) => c.id === cardId);
        if (card && evaluateCardFigure(card, updatedDrawn).isWinner) {
          isWin = true;
          break;
        }
      }

      if (isWin || isLucky) {
        audioEngine.playSpecialBallFanfare();
        const letter = getBallLetter(nextBall);
        addToast({
          title: isWin ? "🏆 ¡BOLA GANADORA EXTRAÍDA!" : "✨ ¡BOLA DE LA SUERTE EXTRAÍDA!",
          message: isWin
            ? `¡La bola ${letter}-${nextBall} completa una figura ganadora! Lluvia de confeti 3D en la tómbola.`
            : `${getSpecialBallTitle(nextBall)} • ¡Partículas de confeti 3D activadas!`,
          type: "ball",
          ballLetter: letter,
          ballNumber: nextBall,
        });
      } else {
        audioEngine.playBallDrawn(nextBall);
      }

      return updatedDrawn;
    });
  }, [addToast, purchasedCardIds, allCards, emitRoomSync]);

  // Check if currentBall is a Winning Ball or Special Lucky Ball
  const { isWinningBall, isSpecialBall, specialBallLabel } = useMemo(() => {
    if (!currentBall || drawnBalls.length === 0) {
      return { isWinningBall: false, isSpecialBall: false, specialBallLabel: "" };
    }

    let winningCardId: number | null = null;
    let winningPattern = "";

    for (const cardId of purchasedCardIds) {
      const card = allCards.find((c) => c.id === cardId);
      if (card) {
        const evalRes = evaluateCardFigure(card, drawnBalls);
        if (evalRes.isWinner) {
          winningCardId = cardId;
          winningPattern = evalRes.patternName;
          break;
        }
      }
    }

    const hasWonGame = Boolean(currentWonGame || winningCardId !== null);
    const isLucky = isSpecialLuckyBall(currentBall);

    let label = "";
    if (hasWonGame) {
      label = `🏆 ¡BOLA GANADORA! (Cartón #${winningCardId ?? currentWonGame?.cartonId ?? "Ganador"} - ${winningPattern || "¡BINGO!"})`;
    } else if (isLucky) {
      label = getSpecialBallTitle(currentBall);
    }

    return {
      isWinningBall: hasWonGame,
      isSpecialBall: Boolean(isLucky || hasWonGame),
      specialBallLabel: label,
    };
  }, [currentBall, drawnBalls, purchasedCardIds, allCards, currentWonGame]);

  const handleResetTombola = useCallback(() => {
    setDrawnBalls([]);
    setCurrentBall(null);
    setAutoMode(false);
    emitRoomSync({ drawnBalls: [], currentBall: null, autoMode: false });
    addToast({
      title: "Tómbola Reiniciada",
      message: "Se han regresado las 75 bolas a la tómbola.",
      type: "info",
    });
  }, [addToast, emitRoomSync]);

  // Auto Tombola interval (Only ADMIN drives automatic draws so clients don't race/duplicate balls)
  useEffect(() => {
    if (!autoMode || currentUser?.role !== "ADMIN") return;
    const interval = setInterval(() => {
      handleDrawNextBall();
    }, drawIntervalSeconds * 1000);
    return () => clearInterval(interval);
  }, [autoMode, drawIntervalSeconds, handleDrawNextBall, currentUser?.role]);

  // 17. Admin Updates Torneo Billetal Handler
  const handleUpdateTorneoConfig = async (newConfig: TorneoBilletalConfig) => {
    setTorneoConfig(newConfig);
    try {
      localStorage.setItem("chamo_torneo_config_v1", JSON.stringify(newConfig));
    } catch {}

    emitRoomSync({ torneoConfig: newConfig });

    if (await hasExpressBackend()) {
      try {
        await fetch("/api/torneo", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(newConfig),
        });
      } catch {}
    }

    if (newConfig.isEnabled) {
      addToast({
        title: "🏆 Torneo Billetal Habilitado",
        message: "El Torneo Billetal ahora está ACTIVO para todos los usuarios en Bingo el Chamo.",
        type: "game_won",
      });
    } else {
      addToast({
        title: "🔒 Torneo Billetal Deshabilitado",
        message: "El Torneo Billetal ahora aparece como 'Usuarios Cerrados' para todos los jugadores.",
        type: "warning",
      });
    }
  };

  // 18. Player Enrolls / Buys Cartons in Torneo Billetal Handler (Validación de saldo fijado por el Administrador)
  const handleEnrollTorneo = async (cartonCount: number = 1, totalAmount?: number) => {
    if (!currentUser || currentUser.role !== "PLAYER") return;
    const unitPrice = torneoConfig.entryFeeVES || 100;
    const totalRequired = totalAmount ?? (unitPrice * cartonCount);
    const userBal = currentUser.balance || 0;

    // Validación estricta: El usuario debe tener disponible el dinero fijado por el administrador
    if (userBal < totalRequired) {
      const missing = Number((totalRequired - userBal).toFixed(2));
      addToast({
        title: "Saldo Insuficiente para Torneo Billetal",
        message: `El precio fijado por el Administrador es de ${unitPrice.toFixed(2)} VES por cartón. Total requerido: ${totalRequired.toFixed(2)} VES. Te faltan ${missing.toFixed(2)} VES.`,
        type: "warning",
      });
      setRechargeModalOpen(true);
      return;
    }

    // Deduct exact total and update player
    const newBal = Number((userBal - totalRequired).toFixed(2));
    lastLocalUserUpdateRef.current = Date.now();
    const updatedUser: UserProfile = {
      ...currentUser,
      balance: newBal,
    };
    setCurrentUser(updatedUser);

    const cleanEmail = currentUser.email.toLowerCase().trim();
    setRegisteredUsers((prev) =>
      prev.map((u) => (u.email.toLowerCase().trim() === cleanEmail ? { ...u, balance: newBal } : u))
    );
    saveUserToSupabase({
      id: cleanEmail,
      name: currentUser.name || cleanEmail.split("@")[0],
      email: cleanEmail,
      balance: newBal,
      gender: currentUser.gender || "MALE",
      avatar: currentUser.avatar || "👤",
      pagoMovilPhone: currentUser.pagoMovilPhone,
      pagoMovilBank: currentUser.pagoMovilBank,
      pagoMovilId: currentUser.pagoMovilId,
      registeredAt: new Date().toISOString(),
      isOnline: true,
      stats: {
        cartones: currentUser.stats?.cartones || 0,
        bingos: currentUser.stats?.bingos || 0,
        victorias: currentUser.stats?.victorias || 0,
      },
    }).catch(() => {});

    const currentReg = torneoConfig.registeredUsers || [];
    const isAlreadyReg = currentReg.includes(cleanEmail);
    const updatedConfig: TorneoBilletalConfig = {
      ...torneoConfig,
      registeredCount: (torneoConfig.registeredCount || 0) + cartonCount,
      registeredUsers: isAlreadyReg ? currentReg : [...currentReg, cleanEmail],
      lastUpdated: Date.now(),
    };
    setTorneoConfig(updatedConfig);
    emitRoomSync({ torneoConfig: updatedConfig });

    if (await hasExpressBackend()) {
      try {
        await fetch("/api/torneo", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(updatedConfig),
        });
      } catch {}
    }

    // Record transaction
    const newTx: HistoryRecord = {
      id: `trx-${Date.now()}`,
      tipo: "COMPRA",
      monto: totalRequired,
      detalles: `Compra de ${cartonCount} ${cartonCount === 1 ? 'cartón' : 'cartones'} para el ${torneoConfig.title} (${unitPrice.toFixed(2)} VES c/u)`,
      fecha: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    };
    setHistory((prev) => [newTx, ...prev]);

    addToast({
      title: "🎉 ¡Compra de Cartones Exitosa!",
      message: `Has adquirido ${cartonCount} ${cartonCount === 1 ? 'cartón' : 'cartones'} por ${totalRequired.toFixed(2)} VES para el Torneo Billetal. ¡Mucha suerte!`,
      type: "bingo_claim",
    });
  };

  // 19. Login / Logout Handlers
  const handleLoginSuccess = (user: UserProfile) => {
    setCurrentUser(user);
    addToast({
      title: "Bienvenido",
      message: `Hola ${user.name || user.email}, acceso concedido a Bingo el Chamo.`,
      type: "info",
    });
  };

  const handleLogout = () => {
    setLogoutConfirmOpen(true);
  };

  const confirmLogout = () => {
    setCurrentUser(null);
    setLogoutConfirmOpen(false);
    addToast({
      title: "Sesión Finalizada",
      message: "Has cerrado sesión correctamente.",
      type: "info",
    });
  };

  // Switch to Player mode helper (used by Admin)
  const handleSwitchToPlayer = () => {
    setCurrentUser(DEFAULT_USER);
    addToast({
      title: "Modo Jugador",
      message: "Has cambiado a la vista de Jugador.",
      type: "info",
    });
  };

  // 20. Carton Buying and Interaction
  const handleBuyCarton = (id: number) => {
    if (!currentUser || currentUser.role !== "PLAYER") return;
    const userBal = currentUser.balance || 0;
    if (userBal < cartonPrice) {
      addToast({
        title: "Saldo Insuficiente",
        message: `El cartón cuesta ${cartonPrice.toFixed(2)} VES. Por favor realiza una recarga.`,
        type: "warning",
      });
      setRechargeModalOpen(true);
      return;
    }

    if (purchasedCardIds.includes(id)) {
      addToast({
        title: "Cartón ya adquirido",
        message: `Ya tienes en tu poder el cartón #${id}.`,
        type: "info",
      });
      return;
    }

    const newBalance = Number((userBal - cartonPrice).toFixed(2));
    lastLocalUserUpdateRef.current = Date.now();
    const updatedUser = { ...currentUser, balance: newBalance };
    setCurrentUser(updatedUser);

    const cleanEmail = currentUser.email.toLowerCase().trim();
    setRegisteredUsers((prev) =>
      prev.map((u) => (u.email.toLowerCase().trim() === cleanEmail ? { ...u, balance: newBalance } : u))
    );
    saveUserToSupabase({
      id: cleanEmail,
      name: currentUser.name || cleanEmail.split("@")[0],
      email: cleanEmail,
      balance: newBalance,
      gender: currentUser.gender || "MALE",
      avatar: currentUser.avatar || "👤",
      pagoMovilPhone: currentUser.pagoMovilPhone,
      pagoMovilBank: currentUser.pagoMovilBank,
      pagoMovilId: currentUser.pagoMovilId,
      registeredAt: new Date().toISOString(),
      isOnline: true,
      stats: {
        cartones: (currentUser.stats?.cartones || 0) + 1,
        bingos: currentUser.stats?.bingos || 0,
        victorias: currentUser.stats?.victorias || 0,
      },
    }).catch(() => {});

    const nextPurchased = [...purchasedCardIds, id];
    const nextGross = Number((grossPot + cartonPrice).toFixed(2));
    setPurchasedCardIds(nextPurchased);
    setGrossPot(nextGross);
    try {
      localStorage.setItem("chamo_purchased_cartons_v1", JSON.stringify(nextPurchased));
      localStorage.setItem("chamo_gross_pot_v1", String(nextGross));
    } catch {}

    emitRoomSync({ purchasedCardIds: nextPurchased, grossPot: nextGross });

    const newTx: HistoryRecord = {
      id: `trx-${Date.now()}`,
      tipo: "COMPRA",
      monto: cartonPrice,
      detalles: `Compra del Cartón #${id}`,
      fecha: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    };
    setHistory((prev) => [newTx, ...prev]);

    addToast({
      title: "¡Cartón Adquirido!",
      message: `Has comprado el Cartón #${id} por ${cartonPrice.toFixed(2)} VES.`,
      type: "info",
    });
  };

  const handleToggleFavorite = (cartonId: number) => {
    setFavoriteCardIds((prev) => {
      const next = prev.includes(cartonId)
        ? prev.filter((id) => id !== cartonId)
        : [...prev, cartonId];
      try {
        localStorage.setItem("chamo_fav_cartons_v1", JSON.stringify(next));
      } catch {}
      return next;
    });
  };

  const handleToggleCell = (_row: number, _col: number, cartonId?: number) => {
    if (cartonId) {
      setActiveCartonId(cartonId);
    }
  };

  const handleAutoDaub = (cartonId?: number) => {
    addToast({
      title: "Marcado Automático",
      message: `Cartón #${cartonId || activeCartonId} actualizado con las bolas cantadas.`,
      type: "info",
    });
  };

  const handleCheckBingo = (cartonId?: number) => {
    const targetId = cartonId || activeCartonId;
    const card = allCards.find((c) => c.id === targetId) || allCards[0];
    const evalResult = evaluateCardFigure(card, drawnBalls);

    if (evalResult.isWinner) {
      confetti({ particleCount: 120, spread: 80, origin: { y: 0.5 } });

      // Breakdown 80% / 20%:
      // Gross Pot (ej: 1000 VES)
      // Plata en Juego (80% = 800 VES)
      // Admin gana 20% (200 VES) y se suma en "Dinero por Partida"
      // El jugador ganador gana el 80% y se acredita automáticamente a su cuenta
      // Todos los cartones vuelven a la tienda
      const currentGross = grossPot;
      const prize80 = Number((currentGross * 0.8).toFixed(2));
      const adminCommission20 = Number((currentGross * 0.2).toFixed(2));
      const lastBall = drawnBalls[drawnBalls.length - 1] || 1;
      const winnerEmail = currentUser?.email || "";
      const winnerName = currentUser?.name || currentUser?.email.split("@")[0] || "Ganador";
      const winnerAvatar = currentUser?.avatar || "🤠";

      // Verificar si está jugando en Dúo
      const duoPartnerEmail = currentUser?.duoPartnerEmail;
      const isDuoWin = !!(duoPartnerEmail && duoPartnerEmail.trim().length > 0);
      const duoPartner = isDuoWin
        ? registeredUsers.find((u) => u.email.toLowerCase() === duoPartnerEmail!.toLowerCase())
        : null;
      const duoPartnerName = duoPartner?.name || duoPartnerEmail?.split("@")[0] || "Compañero Dúo";

      const soloPrize = prize80;
      const duoEachPrize = Number((prize80 * 0.5).toFixed(2)); // 40% cada uno
      const winnerPrizeToCredit = isDuoWin ? duoEachPrize : soloPrize;

      // 1. ACREDITACIÓN AUTOMÁTICA AL SALDO DEL JUGADOR GANADOR EN BINGO EL CHAMO:
      lastLocalUserUpdateRef.current = Date.now();
      const updatedBalance = Number(((currentUser?.balance || 0) + winnerPrizeToCredit).toFixed(2));
      const updatedWins = ((currentUser?.stats?.victorias ?? currentUser?.stats?.bingos ?? 0) + 1);

      const updatedUser: UserProfile = {
        ...currentUser!,
        balance: updatedBalance,
        stats: {
          ...currentUser?.stats,
          cartones: 0,
          bingos: updatedWins,
          victorias: updatedWins,
        },
      };
      setCurrentUser(updatedUser);
      try {
        localStorage.setItem("chamo_current_user_v1", JSON.stringify(updatedUser));
      } catch {}

      // Actualizar en la lista de usuarios registrados
      setRegisteredUsers((prevUsers) => {
        const nextUsers = prevUsers.map((u) => {
          if (u.email.toLowerCase() === winnerEmail.toLowerCase()) {
            return {
              ...u,
              balance: updatedBalance,
              stats: {
                ...u.stats,
                bingos: updatedWins,
                victorias: updatedWins,
                cartones: 0,
              },
            };
          }
          if (isDuoWin && duoPartnerEmail && u.email.toLowerCase() === duoPartnerEmail.toLowerCase()) {
            const partnerNewBal = Number(((u.balance || 0) + duoEachPrize).toFixed(2));
            const partnerNewWins = ((u.stats?.victorias ?? u.stats?.bingos ?? 0) + 1);
            return {
              ...u,
              balance: partnerNewBal,
              stats: {
                ...u.stats,
                bingos: partnerNewWins,
                victorias: partnerNewWins,
                cartones: 0,
              },
            };
          }
          return u;
        });
        try {
          localStorage.setItem("chamo_registered_users_v1", JSON.stringify(nextUsers));
        } catch {}
        return nextUsers;
      });

      // Guardar en Supabase
      saveUserToSupabase({
        ...updatedUser,
        id: updatedUser.email,
        name: updatedUser.name || updatedUser.email.split("@")[0] || "Jugador",
        gender: updatedUser.gender || "MALE",
        registeredAt: new Date().toISOString(),
        stats: {
          cartones: 0,
          bingos: updatedWins,
          victorias: updatedWins,
        },
      }).catch(() => {});
      if (isDuoWin && duoPartner) {
        saveUserToSupabase({
          ...duoPartner,
          balance: Number(((duoPartner.balance || 0) + duoEachPrize).toFixed(2)),
          stats: {
            ...duoPartner.stats,
            bingos: ((duoPartner.stats?.victorias ?? duoPartner.stats?.bingos ?? 0) + 1),
            victorias: ((duoPartner.stats?.victorias ?? duoPartner.stats?.bingos ?? 0) + 1),
            cartones: 0,
          },
        }).catch(() => {});
      }

      // Registro en historial de transacciones
      const newTx: HistoryRecord = {
        id: `trx-${Date.now()}`,
        tipo: "BINGO",
        monto: winnerPrizeToCredit,
        detalles: isDuoWin
          ? `¡Victoria en Dúo con Cartón #${targetId}! Acreditación automática del 40% (+${winnerPrizeToCredit.toFixed(2)} VES).`
          : `¡Bingo Ganado con Cartón #${targetId}! Acreditación automática del 80% (+${winnerPrizeToCredit.toFixed(2)} VES).`,
        fecha: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      };
      setHistory((prev) => {
        const nextHist = [newTx, ...prev];
        try {
          localStorage.setItem("chamo_history_v1", JSON.stringify(nextHist));
        } catch {}
        return nextHist;
      });

      // 2. EL ADMIN GANA EL 20% Y SE SUMA EN EL MENÚ "DINERO POR PARTIDA":
      const newEarning: AdminGameEarning = {
        id: `earning-${Date.now()}`,
        gameId: `game-${Date.now()}`,
        gameType: "JUEGO_NORMAL",
        date: new Date().toLocaleDateString("es-VE"),
        timestamp: Date.now(),
        grossPot: currentGross,
        netPlataEnJuego: prize80,
        winnerPrize: prize80,
        winnerEmail,
        winnerName,
        winnerAvatar,
        adminEarnings20: adminCommission20,
        cartonId: targetId,
        patternName: evalResult.patternName,
        isDuoWin,
        duoPartnerEmail: isDuoWin ? duoPartnerEmail : undefined,
        duoPartnerName: isDuoWin ? duoPartnerName : undefined,
      };

      setAdminEarnings((prev) => {
        const next = [newEarning, ...prev];
        try {
          localStorage.setItem("chamo_admin_dinero_por_partida_v1", JSON.stringify(next));
        } catch {}
        return next;
      });
      saveAdminEarningToSupabase(newEarning).catch(() => {});

      const wonRec: WonGameRecord = {
        id: `won-${Date.now()}`,
        gameId: newEarning.gameId,
        winnerName,
        winnerEmail,
        winnerAvatar,
        cartonId: targetId,
        patternName: evalResult.patternName,
        winningBall: lastBall,
        winningBallLetter: getBallLetter(lastBall),
        missedBalls: 0,
        wonAt: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        timestamp: Date.now(),
        prizeAmountVES: winnerPrizeToCredit,
        plataEnJuego: prize80,
        status: "PAID",
        isDuoWin,
        duoPartnerEmail: isDuoWin ? duoPartnerEmail : undefined,
        duoPartnerName: isDuoWin ? duoPartnerName : undefined,
        winnerPrizeVES: winnerPrizeToCredit,
        duoPartnerPrizeVES: isDuoWin ? duoEachPrize : undefined,
      };
      const nextWonHistory = [wonRec, ...wonGamesHistory].slice(0, 30);
      setWonGamesHistory(nextWonHistory);
      try {
        localStorage.setItem("chamo_won_games_v1", JSON.stringify(nextWonHistory));
      } catch {}

      // 3. TODOS LOS CARTONES VUELVEN A LA TIENDA:
      setPurchasedCardIds([]);
      try {
        localStorage.setItem("chamo_purchased_cartons_v1", "[]");
      } catch {}

      // Reiniciar tómbola para la próxima partida
      setDrawnBalls([]);
      setCurrentBall(null);
      setAutoMode(false);

      // Desplegar anuncio del ganador
      const announcement: WinnerAnnouncement = {
        id: `win-${Date.now()}`,
        winnerName,
        winnerEmail,
        winnerAvatar,
        cartonId: targetId,
        patternName: evalResult.patternName,
        winningBall: lastBall,
        winningBallLetter: getBallLetter(lastBall),
        prizeAmount: winnerPrizeToCredit,
        plataEnJuego: prize80,
        missedBalls: 0,
        claimedAt: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        isSelf: true,
        prizeStatus: "PAID",
        isDuoWin,
        duoPartnerName: isDuoWin ? duoPartnerName : undefined,
        duoPartnerPrizeVES: isDuoWin ? duoEachPrize : undefined,
        winnerPrizeVES: winnerPrizeToCredit,
      };
      setWinnerAnnouncement(announcement);
      audioEngine.playBingoWin();

      emitRoomSync({
        purchasedCardIds: [],
        drawnBalls: [],
        currentBall: null,
        autoMode: false,
        wonGamesHistory: nextWonHistory,
        winnerAnnouncement: { ...announcement, isSelf: false },
      });

      addToast({
        title: "🎉 ¡BINGO GANADO! Saldo Acreditado",
        message: `¡Felicidades! Se han acreditado +${winnerPrizeToCredit.toFixed(2)} VES (80%) automáticamente a tu cuenta. Ganancia Admin: 20% registrada. Todos los cartones han vuelto a la tienda.`,
        type: "game_won",
      });
    } else {
      addToast({
        title: "Aún no hay Bingo",
        message: `Cartón #${targetId}: Tiene ${evalResult.matchedCells} aciertos en la figura requerida.`,
        type: "warning",
      });
    }
  };

  // Friend Management Handlers
  const handleAddFriend = useCallback((email: string) => {
    if (!currentUser) return;
    const cleanEmail = email.toLowerCase().trim();
    const currentFriends = currentUser.friends || [];
    if (!currentFriends.includes(cleanEmail)) {
      const updatedFriends = [...currentFriends, cleanEmail];
      const updatedUser = { ...currentUser, friends: updatedFriends };
      setCurrentUser(updatedUser);
      try {
        localStorage.setItem("chamo_current_user_v1", JSON.stringify(updatedUser));
      } catch {}
      addToast({
        title: "¡Amigo Agregado! 👥",
        message: `Ahora eres amigo de ${cleanEmail}. ¡Pueden jugar juntos en Dúo!`,
        type: "info",
      });
    }
  }, [currentUser, addToast]);

  const handleRemoveFriend = useCallback((email: string) => {
    if (!currentUser) return;
    const cleanEmail = email.toLowerCase().trim();
    const currentFriends = currentUser.friends || [];
    const updatedFriends = currentFriends.filter((f) => f.toLowerCase() !== cleanEmail);
    const updatedUser = { ...currentUser, friends: updatedFriends };
    setCurrentUser(updatedUser);
    try {
      localStorage.setItem("chamo_current_user_v1", JSON.stringify(updatedUser));
    } catch {}
    addToast({
      title: "Amigo Eliminado",
      message: `Has eliminado a ${cleanEmail} de tus amigos.`,
      type: "info",
    });
  }, [currentUser, addToast]);

  // 21. Recharges Submission
  const handleRechargeSubmit = (data: {
    transactionId: string;
    monto: number;
    ref: string;
    bank: string;
    voucherImage?: string;
  }) => {
    if (!currentUser) return;
    const newReq: RechargeRequest = {
      id: data.transactionId,
      transactionId: data.transactionId,
      email: currentUser.email,
      monto: data.monto,
      ref: data.ref,
      bank: data.bank,
      fecha: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      estado: "PENDIENTE",
      voucherImage: data.voucherImage,
    };
    const nextRecharges = [newReq, ...rechargeRequests];
    setRechargeRequests(nextRecharges);
    setRechargeModalOpen(false);
    saveRechargeRequestToSupabase(newReq).catch(() => {});
    emitRoomSync({ rechargeRequests: nextRecharges });
    addToast({
      title: "Solicitud de Recarga Enviada",
      message: `Tu pago de ${data.monto.toFixed(2)} VES fue recibido y está en verificación.`,
      type: "info",
    });
  };

  // 22. Withdrawal Submission
  const handleWithdrawSubmit = (data: {
    transactionId: string;
    monto: number;
    datos: string;
    userName?: string;
  }) => {
    if (!currentUser) return;
    const userBal = currentUser.balance || 0;
    if (userBal < data.monto) {
      addToast({
        title: "Saldo Insuficiente",
        message: `No posees saldo suficiente para retirar ${data.monto.toFixed(2)} VES.`,
        type: "warning",
      });
      return;
    }

    const newBal = Number((userBal - data.monto).toFixed(2));
    lastLocalUserUpdateRef.current = Date.now();
    const updatedUser = { ...currentUser, balance: newBal };
    setCurrentUser(updatedUser);

    const cleanEmail = currentUser.email.toLowerCase().trim();
    setRegisteredUsers((prev) =>
      prev.map((u) => (u.email.toLowerCase().trim() === cleanEmail ? { ...u, balance: newBal } : u))
    );
    saveUserToSupabase({
      id: cleanEmail,
      name: currentUser.name || cleanEmail.split("@")[0],
      email: cleanEmail,
      balance: newBal,
      gender: currentUser.gender || "MALE",
      avatar: currentUser.avatar || "👤",
      pagoMovilPhone: currentUser.pagoMovilPhone,
      pagoMovilBank: currentUser.pagoMovilBank,
      pagoMovilId: currentUser.pagoMovilId,
      registeredAt: new Date().toISOString(),
      isOnline: true,
      stats: currentUser.stats,
    }).catch(() => {});

    const newReq: WithdrawRequest = {
      id: data.transactionId,
      transactionId: data.transactionId,
      email: currentUser.email,
      userName: data.userName || currentUser.name || currentUser.email.split("@")[0],
      monto: data.monto,
      datos: data.datos,
      fecha: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      estado: "PENDIENTE",
    };
    const nextWithdraws = [newReq, ...withdrawRequests];
    setWithdrawRequests(nextWithdraws);
    setWithdrawModalOpen(false);
    saveWithdrawRequestToSupabase(newReq).catch(() => {});
    emitRoomSync({ withdrawRequests: nextWithdraws });

    const newTx: HistoryRecord = {
      id: `trx-${Date.now()}`,
      tipo: "RETIRO",
      monto: data.monto,
      detalles: `Solicitud de retiro a ${data.datos}`,
      fecha: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    };
    setHistory((prev) => [newTx, ...prev]);

    addToast({
      title: "Solicitud de Retiro Enviada",
      message: `Tu solicitud de ${data.monto.toFixed(2)} VES ha sido enviada al administrador.`,
      type: "info",
    });
  };

  // 23. Admin Approvals
  const handleApproveRecharge = (id: string, approvedAmount?: number) => {
    const target = rechargeRequests.find((r) => r.id === id);
    const nextRecharges = rechargeRequests.map((r) => {
      if (r.id !== id) return r;
      const finalMonto = approvedAmount !== undefined ? approvedAmount : r.monto;
      return { ...r, estado: "APROBADO" as const, monto: finalMonto };
    });
    setRechargeRequests(nextRecharges);
    emitRoomSync({ rechargeRequests: nextRecharges });

    if (target) {
      const finalMonto = approvedAmount !== undefined ? approvedAmount : target.monto;
      const updatedReq: RechargeRequest = { ...target, estado: "APROBADO", monto: finalMonto };
      saveRechargeRequestToSupabase(updatedReq).catch(() => {});

      const targetEmail = target.email.toLowerCase().trim();
      let creditedUser: RegisteredUser | null = null;
      setRegisteredUsers((users) =>
        users.map((u) => {
          if (u.email.toLowerCase().trim() === targetEmail) {
            creditedUser = { ...u, balance: Number(((u.balance || 0) + finalMonto).toFixed(2)) };
            return creditedUser;
          }
          return u;
        })
      );
      if (creditedUser) {
        saveUserToSupabase(creditedUser).catch(() => {});
      } else {
        saveUserToSupabase({
          id: targetEmail,
          name: targetEmail.split("@")[0],
          email: targetEmail,
          balance: finalMonto,
          gender: "MALE",
          registeredAt: new Date().toISOString(),
        }).catch(() => {});
      }

      if (currentUser && currentUser.email.toLowerCase().trim() === targetEmail) {
        lastLocalUserUpdateRef.current = Date.now();
        setCurrentUser((u) =>
          u ? { ...u, balance: Number(((u.balance || 0) + finalMonto).toFixed(2)) } : null
        );
      }

      sendNotificationToSupabase({
        id: `notif-rec-${Date.now()}`,
        recipientEmail: targetEmail,
        type: "PAYMENT",
        title: "✅ Recarga Aprobada",
        message: `Tu recarga de ${finalMonto.toFixed(2)} VES (Ref: ${target.ref}) ha sido acreditada.`,
        createdAt: Date.now(),
        read: false,
      }).catch(() => {});
    }

    addToast({
      title: "Recarga Aprobada",
      message: `Se ha acreditado el saldo al jugador con éxito en Supabase.`,
      type: "game_won",
    });
  };

  const handleRejectRecharge = (id: string, reason?: string) => {
    const target = rechargeRequests.find((r) => r.id === id);
    const nextRecharges = rechargeRequests.map((r) =>
      r.id === id ? { ...r, estado: "RECHAZADO" as const, notes: reason } : r
    );
    setRechargeRequests(nextRecharges);
    emitRoomSync({ rechargeRequests: nextRecharges });
    if (target) {
      saveRechargeRequestToSupabase({ ...target, estado: "RECHAZADO", notes: reason }).catch(() => {});
    }
    addToast({
      title: "Recarga Rechazada",
      message: `La solicitud fue declinada.`,
      type: "info",
    });
  };

  const handleApproveWithdraw = (id: string, approvedAmount?: number) => {
    const target = withdrawRequests.find((w) => w.id === id);
    const nextWithdraws = withdrawRequests.map((w) => {
      if (w.id !== id) return w;
      const finalMonto = approvedAmount !== undefined ? approvedAmount : w.monto;
      return { ...w, estado: "APROBADO" as const, monto: finalMonto };
    });
    setWithdrawRequests(nextWithdraws);
    emitRoomSync({ withdrawRequests: nextWithdraws });
    if (target) {
      const finalMonto = approvedAmount !== undefined ? approvedAmount : target.monto;
      saveWithdrawRequestToSupabase({ ...target, estado: "APROBADO", monto: finalMonto }).catch(() => {});
      sendNotificationToSupabase({
        id: `notif-ret-${Date.now()}`,
        recipientEmail: target.email.toLowerCase().trim(),
        type: "PAYMENT",
        title: "✅ Retiro Pagado",
        message: `Tu retiro de ${finalMonto.toFixed(2)} VES fue aprobado y transferido.`,
        createdAt: Date.now(),
        read: false,
      }).catch(() => {});
    }
    addToast({
      title: "Retiro Aprobado",
      message: `Se ha procesado la transferencia del retiro.`,
      type: "game_won",
    });
  };

  const handleRejectWithdraw = (id: string, reason?: string) => {
    const target = withdrawRequests.find((w) => w.id === id);
    const nextWithdraws = withdrawRequests.map((w) =>
      w.id === id ? { ...w, estado: "RECHAZADO" as const, notes: reason } : w
    );
    setWithdrawRequests(nextWithdraws);
    emitRoomSync({ withdrawRequests: nextWithdraws });

    if (target) {
      saveWithdrawRequestToSupabase({ ...target, estado: "RECHAZADO", notes: reason }).catch(() => {});
      const targetEmail = target.email.toLowerCase().trim();
      let refundedUser: RegisteredUser | null = null;
      setRegisteredUsers((users) =>
        users.map((u) => {
          if (u.email.toLowerCase().trim() === targetEmail) {
            refundedUser = { ...u, balance: Number(((u.balance || 0) + target.monto).toFixed(2)) };
            return refundedUser;
          }
          return u;
        })
      );
      if (refundedUser) {
        saveUserToSupabase(refundedUser).catch(() => {});
      }
      if (currentUser && currentUser.email.toLowerCase().trim() === targetEmail) {
        lastLocalUserUpdateRef.current = Date.now();
        setCurrentUser((u) =>
          u ? { ...u, balance: Number(((u.balance || 0) + target.monto).toFixed(2)) } : null
        );
      }
    }
    addToast({
      title: "Retiro Rechazado",
      message: `El retiro fue rechazado y el saldo se reintegró al jugador.`,
      type: "warning",
    });
  };

  // 23b. Admin User Balance Adjustment, Ban Manager & Profile Update (Synced to Supabase)
  const handleAdjustUserBalance = useCallback(
    (email: string, mode: "SET" | "ADD" | "SUBTRACT", amountVES: number, notes?: string) => {
      const cleanEmail = email.toLowerCase().trim();
      let updatedUserRecord: RegisteredUser | null = null;

      setRegisteredUsers((prev) =>
        prev.map((u) => {
          if (u.email.toLowerCase().trim() !== cleanEmail) return u;
          const currentBal = Number(u.balance || 0);
          let nextBal = currentBal;
          if (mode === "SET") nextBal = Math.max(0, Number(amountVES.toFixed(2)));
          if (mode === "ADD") nextBal = Number((currentBal + amountVES).toFixed(2));
          if (mode === "SUBTRACT") nextBal = Number(Math.max(0, currentBal - amountVES).toFixed(2));
          updatedUserRecord = { ...u, balance: nextBal };
          return updatedUserRecord;
        })
      );

      if (updatedUserRecord) {
        saveUserToSupabase(updatedUserRecord).catch(() => {});
      }

      if (currentUser && currentUser.email.toLowerCase().trim() === cleanEmail) {
        lastLocalUserUpdateRef.current = Date.now();
        setCurrentUser((u) => {
          if (!u) return null;
          const currentBal = Number(u.balance || 0);
          let nextBal = currentBal;
          if (mode === "SET") nextBal = Math.max(0, Number(amountVES.toFixed(2)));
          if (mode === "ADD") nextBal = Number((currentBal + amountVES).toFixed(2));
          if (mode === "SUBTRACT") nextBal = Number(Math.max(0, currentBal - amountVES).toFixed(2));
          return { ...u, balance: nextBal };
        });
      }

      addToast({
        title: "💰 Saldo Actualizado en Vivo",
        message: `${cleanEmail}: ${notes || `Ajuste (${mode}) de ${amountVES.toFixed(2)} VES sincronizado con Supabase.`}`,
        type: "info",
      });
    },
    [currentUser, addToast]
  );

  const handleToggleBanUser = useCallback(
    (email: string, ban: boolean, reason?: string) => {
      const cleanEmail = email.toLowerCase().trim();
      const bannedAt = ban ? new Date().toLocaleDateString("es-VE") : undefined;

      try {
        if (ban) {
          localStorage.setItem(
            `chamo_banned_${cleanEmail}`,
            JSON.stringify({ isBanned: true, bannedReason: reason, bannedAt })
          );
        } else {
          localStorage.removeItem(`chamo_banned_${cleanEmail}`);
        }
      } catch {}

      let updatedUserRecord: RegisteredUser | null = null;
      setRegisteredUsers((prev) =>
        prev.map((u) => {
          if (u.email.toLowerCase().trim() !== cleanEmail) return u;
          updatedUserRecord = {
            ...u,
            isBanned: ban,
            bannedReason: ban ? reason : undefined,
            bannedAt,
          };
          return updatedUserRecord;
        })
      );

      if (updatedUserRecord) {
        saveUserToSupabase(updatedUserRecord).catch(() => {});
      } else {
        saveUserToSupabase({
          id: cleanEmail,
          name: cleanEmail.split("@")[0],
          email: cleanEmail,
          balance: 0,
          gender: "MALE",
          isBanned: ban,
          bannedReason: ban ? reason : undefined,
          bannedAt,
          registeredAt: new Date().toISOString(),
        }).catch(() => {});
      }

      addToast({
        title: ban ? "🚫 Usuario Baneado" : "✅ Baneo Removido",
        message: ban
          ? `Se suspendió la cuenta ${cleanEmail} en tiempo real.`
          : `Se reactivó la cuenta ${cleanEmail}.`,
        type: ban ? "warning" : "info",
      });
    },
    [addToast]
  );

  const handleUpdateProfile = useCallback(
    (updates: {
      name?: string;
      avatar?: string;
      pagoMovilPhone?: string;
      pagoMovilBank?: string;
      pagoMovilId?: string;
    }) => {
      if (!currentUser) return;
      lastLocalUserUpdateRef.current = Date.now();
      const updatedUser: UserProfile = {
        ...currentUser,
        name: updates.name ?? currentUser.name,
        avatar: updates.avatar ?? currentUser.avatar,
        pagoMovilPhone: updates.pagoMovilPhone ?? currentUser.pagoMovilPhone,
        pagoMovilBank: updates.pagoMovilBank ?? currentUser.pagoMovilBank,
        pagoMovilId: updates.pagoMovilId ?? currentUser.pagoMovilId,
      };
      setCurrentUser(updatedUser);

      if (updatedUser.role === "PLAYER") {
        const cleanEmail = updatedUser.email.toLowerCase().trim();
        const regEntry: RegisteredUser = {
          id: cleanEmail,
          name: updatedUser.name || cleanEmail.split("@")[0],
          email: cleanEmail,
          balance: Number(updatedUser.balance) || 0,
          gender: updatedUser.gender || "MALE",
          avatar: updatedUser.avatar || "👤",
          pagoMovilPhone: updatedUser.pagoMovilPhone,
          pagoMovilBank: updatedUser.pagoMovilBank,
          pagoMovilId: updatedUser.pagoMovilId,
          registeredAt: new Date().toISOString(),
          isOnline: true,
          stats: {
            cartones: updatedUser.stats?.cartones || 0,
            bingos: updatedUser.stats?.bingos || 0,
            victorias: updatedUser.stats?.victorias || 0,
          },
        };
        setRegisteredUsers((prev) =>
          prev.map((u) => (u.email.toLowerCase().trim() === cleanEmail ? { ...u, ...regEntry } : u))
        );
        saveUserToSupabase(regEntry).catch(() => {});
      }

      addToast({
        title: "Perfil Actualizado",
        message: "Tus datos se sincronizaron en la nube.",
        type: "info",
      });
    },
    [currentUser, addToast]
  );

  // 24. Maintenance Mode Toggle
  const handleToggleMaintenance = (enabled: boolean) => {
    setIsMaintenanceMode(enabled);
    try {
      localStorage.setItem("chamo_maintenance_v1", enabled ? "true" : "false");
    } catch {}
    emitRoomSync({ isMaintenanceMode: enabled });
    addToast({
      title: enabled ? "Modo Mantenimiento Activado" : "Mantenimiento Desactivado",
      message: enabled
        ? "La aplicación ahora está bloqueada para los jugadores regulares."
        : "La aplicación ha sido reabierta a todos los jugadores.",
      type: enabled ? "warning" : "info",
    });
  };

  // 25. Active Carton selection
  const activeCarton = useMemo(() => {
    return allCards.find((c) => c.id === activeCartonId) || allCards[0];
  }, [allCards, activeCartonId]);

  // Online players list (Zero bots: combines Supabase Presence + registered players)
  const onlinePlayers: OnlinePlayer[] = useMemo(() => {
    return registeredUsers
      .filter((u) => u && u.email && !isBotAccount(u.email, u.id) && (u as any).role !== "ADMIN")
      .slice(0, 25)
      .map((u, i) => {
        const clean = u.email.toLowerCase().trim();
        const isLiveOnline = Boolean(realtimePresenceMap[clean]) || u.isOnline === true;
        return {
          id: u.id || `p-${i}`,
          name: u.name || clean.split("@")[0],
          email: u.email,
          avatar: u.avatar || "👤",
          isOnline: isLiveOnline,
          status: isLiveOnline ? "En Sala" : "Desconectado",
          cartonesCount: u.stats?.cartones || 1,
        };
      });
  }, [registeredUsers, realtimePresenceMap]);

  // Not authenticated
  if (!currentUser) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-center">
        <AuthScreen onLoginSuccess={handleLoginSuccess} />
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      </div>
    );
  }

  // Banned user screen
  if (currentUser.isBanned) {
    return (
      <BannedScreen
        user={currentUser}
        onLogout={confirmLogout}
      />
    );
  }

  // Maintenance screen (Blocks regular players, admin has full bypass)
  if (isMaintenanceMode && currentUser.role !== "ADMIN") {
    return (
      <MaintenanceOverlay
        onLogout={confirmLogout}
        onAdminLogin={() => {
          setCurrentUser(null);
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col selection:bg-yellow-400 selection:text-slate-950 relative">
      {/* Botón de cambio de vista (Solo visible si es ADMIN, estrictamente oculto para jugadores regulares) */}
      {currentUser.role === "ADMIN" && (
        <div className="fixed bottom-3 right-3 z-50 flex items-center gap-2 bg-slate-900/90 border border-amber-500/50 backdrop-blur-md rounded-2xl p-1.5 shadow-2xl">
          <span className="text-[10px] font-fredoka text-yellow-300 px-2 font-bold hidden sm:inline">
            Modo Admin Activo
          </span>
          <button
            type="button"
            onClick={handleSwitchToPlayer}
            className="bg-emerald-600 hover:bg-emerald-500 text-white font-fredoka font-black text-xs px-3 py-1.5 rounded-xl shadow transition cursor-pointer active:scale-95"
            title="Cambiar a la vista de Jugador"
          >
            👤 Ver como Jugador
          </button>
        </div>
      )}

      {/* 1. Admin Lobby Interface */}
      {currentUser.role === "ADMIN" ? (
        <AdminLobby
          user={currentUser}
          drawnBalls={drawnBalls}
          currentBall={currentBall}
          totalBalls={75}
          allCards={allCards}
          plataEnJuego={plataEnJuego}
          totalCartonesEnJuego={purchasedCardIds.length}
          cartonPrice={cartonPrice}
          onUpdateCartonPrice={(newPrice) => {
            setCartonPrice(newPrice);
            try {
              localStorage.setItem("chamo_carton_price_v1", String(newPrice));
            } catch {}
            emitRoomSync({ cartonPrice: newPrice });
          }}
          onUpdatePlataEnJuego={handleUpdatePlataEnJuego}
          adminEarnings={adminEarnings}
          rechargeRequests={rechargeRequests}
          withdrawRequests={withdrawRequests}
          history={history}
          registeredUsers={registeredUsers}
          onRefreshUsers={() => {
            emitRoomSync({}, true);
          }}
          currentWonGame={currentWonGame}
          wonGamesHistory={wonGamesHistory}
          onSetPrizeAndPay={(gameId, amountVES) => {
            const winnerAmount = amountVES !== undefined ? amountVES : plataEnJuego;
            const gross = Number((winnerAmount / 0.8).toFixed(2));
            const adminFee = Number((gross * 0.2).toFixed(2));
            const targetWinnerEmail = currentWonGame?.winnerEmail || "";
            const targetWinnerName = currentWonGame?.winnerName || "Ganador";

            // Acreditación automática al saldo del jugador ganador
            if (targetWinnerEmail) {
              setRegisteredUsers((users) => {
                const next = users.map((u) => {
                  if (u.email.toLowerCase() === targetWinnerEmail.toLowerCase()) {
                    const newBal = Number(((u.balance || 0) + winnerAmount).toFixed(2));
                    const newWins = (u.stats?.victorias ?? u.stats?.bingos ?? 0) + 1;
                    const updated = {
                      ...u,
                      balance: newBal,
                      stats: { ...u.stats, victorias: newWins, bingos: newWins, cartones: 0 },
                    };
                    saveUserToSupabase(updated).catch(() => {});
                    return updated;
                  }
                  return u;
                });
                try {
                  localStorage.setItem("chamo_registered_users_v1", JSON.stringify(next));
                } catch {}
                return next;
              });

              if (currentUser && currentUser.email.toLowerCase() === targetWinnerEmail.toLowerCase()) {
                lastLocalUserUpdateRef.current = Date.now();
                const newBal = Number(((currentUser.balance || 0) + winnerAmount).toFixed(2));
                const newWins = (currentUser.stats?.victorias ?? currentUser.stats?.bingos ?? 0) + 1;
                const updated = {
                  ...currentUser,
                  balance: newBal,
                  stats: { ...currentUser.stats, victorias: newWins, bingos: newWins, cartones: 0 },
                };
                setCurrentUser(updated);
                try {
                  localStorage.setItem("chamo_current_user_v1", JSON.stringify(updated));
                } catch {}
              }
            }

            // Registrar 20% en Dinero por Partida
            const earning: AdminGameEarning = {
              id: `earning-${Date.now()}`,
              gameId: gameId || `game-${Date.now()}`,
              gameType: "JUEGO_NORMAL",
              date: new Date().toLocaleDateString("es-VE"),
              timestamp: Date.now(),
              grossPot: gross,
              netPlataEnJuego: winnerAmount,
              winnerPrize: winnerAmount,
              winnerEmail: targetWinnerEmail,
              winnerName: targetWinnerName,
              winnerAvatar: currentWonGame?.winnerAvatar || "👤",
              adminEarnings20: adminFee,
              cartonId: currentWonGame?.cartonId || 1,
              patternName: currentWonGame?.patternName || "Línea Horizontal",
            };

            setAdminEarnings((prev) => {
              const next = [earning, ...prev];
              try {
                localStorage.setItem("chamo_admin_dinero_por_partida_v1", JSON.stringify(next));
              } catch {}
              return next;
            });
            saveAdminEarningToSupabase(earning).catch(() => {});

            // Todos los cartones vuelven a la tienda
            setPurchasedCardIds([]);
            try {
              localStorage.setItem("chamo_purchased_cartons_v1", "[]");
            } catch {}
            setDrawnBalls([]);
            setCurrentBall(null);
            setAutoMode(false);
            setCurrentWonGame(null);

            emitRoomSync({
              purchasedCardIds: [],
              drawnBalls: [],
              currentBall: null,
              autoMode: false,
              currentWonGame: null,
            });

            addToast({
              title: "🎉 Premio Liquidado y Acreditado (80%)",
              message: `Se han acreditado +${winnerAmount.toFixed(2)} VES automáticamente al ganador. Ganancia Admin: +${adminFee.toFixed(2)} VES (20%) registrada en Dinero por Partida. Todos los cartones han vuelto a la tienda.`,
              type: "game_won",
            });
          }}
          onRejectWin={(_gameId) => {
            setCurrentWonGame(null);
            emitRoomSync({ currentWonGame: null });
            addToast({
              title: "Victoria Declinada",
              message: `Se ha declinado la ganancia del juego.`,
              type: "info",
            });
          }}
          roomCountdown={formattedCountdown}
          roomSeconds={roomSeconds}
          configuredRoomDuration={configuredRoomDuration}
          isRoomTimerPaused={isRoomTimerPaused}
          onUpdateRemainingSeconds={(sec) => {
            setRoomSeconds(sec);
            emitRoomSync({ roomSeconds: sec });
          }}
          onUpdateConfiguredRoomDuration={(dur) => {
            setConfiguredRoomDuration(dur);
            emitRoomSync({ configuredRoomDuration: dur });
          }}
          onTogglePauseRoomTimer={() => {
            setIsRoomTimerPaused((p) => {
              const next = !p;
              emitRoomSync({ isRoomTimerPaused: next, roomSeconds });
              return next;
            });
          }}
          onResetRoomTimer={() => {
            setRoomSeconds(configuredRoomDuration);
            emitRoomSync({ roomSeconds: configuredRoomDuration });
          }}
          onAdjustRemainingSeconds={(delta) => {
            setRoomSeconds((prev) => {
              const next = Math.max(10, prev + delta);
              emitRoomSync({ roomSeconds: next });
              return next;
            });
          }}
          autoMode={autoMode}
          drawIntervalSeconds={drawIntervalSeconds}
          onChangeDrawInterval={(sec) => {
            setDrawIntervalSeconds(sec);
            emitRoomSync({ drawIntervalSeconds: sec });
          }}
          onDrawNextBall={handleDrawNextBall}
          onResetTombola={handleResetTombola}
          onToggleAutoMode={() => {
            setAutoMode((a) => {
              const next = !a;
              emitRoomSync({ autoMode: next });
              return next;
            });
          }}
          onApproveRecharge={handleApproveRecharge}
          onRejectRecharge={handleRejectRecharge}
          onApproveWithdraw={handleApproveWithdraw}
          onRejectWithdraw={handleRejectWithdraw}
          onAdjustUserBalance={handleAdjustUserBalance}
          onToggleBanUser={handleToggleBanUser}
          onUpdateProfile={handleUpdateProfile}
          isMaintenanceMode={isMaintenanceMode}
          onToggleMaintenance={handleToggleMaintenance}
          torneoConfig={torneoConfig}
          onUpdateTorneoConfig={handleUpdateTorneoConfig}
          isSpecialBall={isSpecialBall}
          isWinningBall={isWinningBall}
          specialBallLabel={specialBallLabel}
          onLogout={handleLogout}
        />
      ) : (
        /* 2. Regular Player Lobby Interface */
        <PlayerLobby
          user={currentUser}
          activeCarton={activeCarton}
          purchasedCardIds={purchasedCardIds}
          drawnBalls={drawnBalls}
          currentBall={currentBall}
          history={history}
          allCards={allCards}
          roomCountdown={formattedCountdown}
          roomSeconds={roomSeconds}
          isRoomTimerPaused={isRoomTimerPaused}
          onlinePlayers={onlinePlayers}
          friendEmails={currentUser.friends || []}
          registeredUsers={registeredUsers}
          rechargeRequests={rechargeRequests}
          withdrawRequests={withdrawRequests}
          currentWonGame={currentWonGame}
          wonGamesHistory={wonGamesHistory}
          cartonPrice={cartonPrice}
          winnerAnnouncement={winnerAnnouncement}
          plataEnJuego={plataEnJuego}
          favoriteCardIds={favoriteCardIds}
          isSpecialBall={isSpecialBall}
          isWinningBall={isWinningBall}
          specialBallLabel={specialBallLabel}
          onToggleFavorite={handleToggleFavorite}
          onToggleCell={handleToggleCell}
          onAutoDaub={handleAutoDaub}
          onCheckBingo={handleCheckBingo}
          onBuyCarton={handleBuyCarton}
          onSelectCartonId={setActiveCartonId}
          onUpdateProfile={handleUpdateProfile}
          onOpenRecharge={() => setRechargeModalOpen(true)}
          onOpenWithdraw={() => setWithdrawModalOpen(true)}
          onOpenMyCartons={() => setMyCartonsModalOpen(true)}
          onOpenMusic={() => setMusicModalOpen(true)}
          onOpenStats={() => setStatsModalOpen(true)}
          onOpenHelp={() => setHelpModalOpen(true)}
          onLogout={handleLogout}
          onAddFriend={handleAddFriend}
          onRemoveFriend={handleRemoveFriend}
          torneoConfig={torneoConfig}
          onEnrollTorneo={handleEnrollTorneo}
        />
      )}

      {/* Global Modals */}
      <RechargeModal
        isOpen={rechargeModalOpen}
        onClose={() => setRechargeModalOpen(false)}
        onSubmit={handleRechargeSubmit}
      />

      <WithdrawModal
        isOpen={withdrawModalOpen}
        userBalance={currentUser.balance || 0}
        userName={currentUser.name}
        userEmail={currentUser.email}
        onClose={() => setWithdrawModalOpen(false)}
        onSubmit={handleWithdrawSubmit}
      />

      <MyCartonsModal
        isOpen={myCartonsModalOpen}
        onClose={() => setMyCartonsModalOpen(false)}
        purchasedCardIds={purchasedCardIds}
        allCards={allCards}
        drawnBalls={drawnBalls}
        history={history}
        cartonPrice={cartonPrice}
        onSelectCarton={(id) => {
          setActiveCartonId(id);
          setMyCartonsModalOpen(false);
        }}
      />

      <MusicPlayerModal
        isOpen={musicModalOpen}
        onClose={() => setMusicModalOpen(false)}
      />

      <StatsModal
        isOpen={statsModalOpen}
        onClose={() => setStatsModalOpen(false)}
        user={currentUser}
        drawnBallsCount={drawnBalls.length}
      />

      <HelpModal
        isOpen={helpModalOpen}
        onClose={() => setHelpModalOpen(false)}
      />

      <WinnerAnnouncementModal
        announcement={winnerAnnouncement}
        onClose={() => setWinnerAnnouncement(null)}
      />

      <LogoutConfirmModal
        isOpen={logoutConfirmOpen}
        user={currentUser}
        onConfirm={confirmLogout}
        onCancel={() => setLogoutConfirmOpen(false)}
      />

      {/* Non-intrusive Toast Notifications */}
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
