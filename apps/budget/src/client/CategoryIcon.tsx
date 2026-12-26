import { fluentGlyph } from "../../../../packages/shared/icons/catalog";
import "../../../../packages/shared/icons/font.css";
import {
  Car,
  CircleDollarSign,
  Coffee,
  Film,
  Gift,
  HeartPulse,
  House,
  Plane,
  Shirt,
  ShoppingCart,
  Utensils,
  Zap,
  PawPrint,
  Briefcase,
  Book,
  CircleDot,
  ShoppingBag,
  Leaf,
  GraduationCap,
  Baby,
  Bus,
  Bike,
  Dumbbell,
  Music,
  PiggyBank,
  Smartphone,
} from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import type { Category } from "../model";
import { parentAt } from "../planning";
import "./icons.css";

export const symbols = {
  house: House,
  utensils: Utensils,
  cart: ShoppingCart,
  coffee: Coffee,
  car: Car,
  zap: Zap,
  heart: HeartPulse,
  shirt: Shirt,
  film: Film,
  plane: Plane,
  gift: Gift,
  money: CircleDollarSign,
  paw: PawPrint,
  work: Briefcase,
  book: Book,
  shopping: ShoppingBag,
  garden: Leaf,
  education: GraduationCap,
  baby: Baby,
  bus: Bus,
  bike: Bike,
  gym: Dumbbell,
  music: Music,
  savings: PiggyBank,
  phone: Smartphone,
  other: CircleDot,
};
const known: Record<string, keyof typeof symbols> = {
  housing: "house",
  rent: "house",
  groceries: "cart",
  "dining out": "coffee",
  food: "utensils",
  transport: "car",
  utilities: "zap",
  health: "heart",
  clothing: "shirt",
  personal: "shirt",
  entertainment: "film",
  travel: "plane",
  gifts: "gift",
  salary: "money",
};

const colors: Record<keyof typeof symbols, string> = {
  house: "#3465d9",
  utensils: "#e44b36",
  cart: "#128358",
  coffee: "#de5930",
  car: "#7653bd",
  zap: "#b27305",
  heart: "#d32f61",
  shirt: "#0b8198",
  film: "#983fbc",
  plane: "#147bc2",
  gift: "#cd3c87",
  money: "#128358",
  paw: "#a45b23",
  work: "#4263c5",
  book: "#077f92",
  shopping: "#c73987",
  garden: "#508323",
  education: "#128358",
  baby: "#a442a6",
  bus: "#7553bc",
  bike: "#007e89",
  gym: "#ce5137",
  music: "#9c43c2",
  savings: "#138053",
  phone: "#3465d9",
  other: "#65738a",
};

const avatarColors = [
  "#6c46bf",
  "#b63669",
  "#147367",
  "#b04b20",
  "#2d5ec2",
  "#0c728d",
  "#8e3da0",
  "#427329",
];

export function avatarColor(name: string) {
  let hash = 0;
  for (const c of name.toLowerCase())
    hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return avatarColors[hash % avatarColors.length];
}

export function IconBadge({
  color,
  children,
}: {
  color: string;
  children: ReactNode;
}) {
  return (
    <i
      className="ledger-icon"
      aria-hidden="true"
      style={{ "--icon-color": color } as CSSProperties}
    >
      {children}
    </i>
  );
}

type CategoryProps = {
  category: Pick<
    Category,
    "id" | "name" | "parentId" | "icon" | "color" | "moves"
  >;
  categories?: Category[];
  day?: string;
};
export function categoryAppearance({
  category,
  categories = [],
  day,
}: CategoryProps) {
  let icon = category.icon,
    color = category.color;
  let current: Category | undefined = category;
  let suggested = known[category.name.toLowerCase()];
  let familyName = category.name;
  for (let i = 0; current && i < 3; i++) {
    const parent = parentAt(current, day);
    current = categories.find((c) => c.id === parent);
    if (!current) break;
    suggested ??= known[current.name.toLowerCase()];
    familyName = current.name;
    icon ??= current.icon;
    color ??= current.color;
  }
  const key = icon ?? suggested;
  const glyph = fluentGlyph(key);
  const symbol = Object.hasOwn(symbols, key)
    ? (key as keyof typeof symbols)
    : "other";
  const tint =
    symbol === "other" && (!icon || glyph) && familyName
      ? avatarColor(familyName)
      : colors[symbol];
  return { Icon: symbols[symbol], glyph, color: color ?? tint };
}

export function CategoryIcon(props: CategoryProps) {
  const { Icon, glyph, color } = categoryAppearance(props);
  return (
    <IconBadge color={color}>
      {glyph ? <span className="fluent-glyph">{glyph}</span> : <Icon />}
    </IconBadge>
  );
}
