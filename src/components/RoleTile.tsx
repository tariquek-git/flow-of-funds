"use client";

import { createElement } from "react";
import {
  ArrowLeftRight,
  Cpu,
  Globe,
  Landmark,
  Network,
  Shield,
  Store,
  User,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import type { PartyRole } from "@/lib/diagram/roles";

/** One inline line icon per party role (Lucide, 1.5px stroke). The role comes
    from partyRole(), which reads only existing node fields. */
const ROLE_ICON: Record<PartyRole, LucideIcon> = {
  person: User,
  merchant: Store,
  bank: Landmark,
  "central-bank": Landmark,
  network: Network,
  processor: Cpu,
  wallet: Wallet,
  settlement: ArrowLeftRight,
  regulator: Shield,
  correspondent: Globe,
};

/** Look v2: a tinted tile in the role's colour (tokens keyed off data-role,
    globals.css). The central bank is the one filled tile: charcoal with a
    cream icon in light, light with a charcoal icon in dark. */
export function RoleTile({ role, size = 28 }: { role: PartyRole; size?: number }) {
  const radius = size >= 36 ? 10 : size >= 26 ? 8 : 6;
  return (
    <span
      aria-hidden
      data-role={role}
      className="fof-role-tile grid shrink-0 place-items-center"
      style={{ width: size, height: size, borderRadius: radius }}
    >
      {createElement(ROLE_ICON[role], { size: Math.round(size * 0.52), strokeWidth: 1.7 })}
    </span>
  );
}
