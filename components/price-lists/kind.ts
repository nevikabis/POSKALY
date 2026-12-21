import { Building2 } from "@/components/icons/i/building-2";
import { Gift } from "@/components/icons/i/gift";
import { Globe } from "@/components/icons/i/globe";
import { Tags } from "@/components/icons/i/tags";
import { Users } from "@/components/icons/i/users";
import { Wallet } from "@/components/icons/i/wallet";
import type { LucideIcon } from "@/components/icons/types";
import type { PriceListKind } from "./pl-api";

/** The kind's icon (its tile is the kit's grey one). */
export const KIND_ICON: Record<PriceListKind, LucideIcon> = { retail: Tags, wholesale: Building2, member: Users, branch: Wallet, promotion: Gift, currency: Globe };
export const KINDS: PriceListKind[] = ["wholesale", "member", "branch", "promotion", "currency", "retail"];
