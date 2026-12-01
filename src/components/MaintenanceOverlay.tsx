import React from "react";
import { Wrench, ShieldCheck, AlertTriangle, LogOut, Lock, RefreshCw } from "lucide-react";
import { BINGO_LOGO_SRC } from "../constants/logo";

interface Props {
  onLogout?: () => void;
  onAdminLogin?: () => void;
}

export const MaintenanceOverlay: React.FC<Props> = ({ onLogout, onAdminLogin }) => {
  return (null);
