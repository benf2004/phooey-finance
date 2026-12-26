import { fluentGlyph } from "../../../../packages/shared/icons/catalog";
import "../../../../packages/shared/icons/font.css";
import {
  BriefcaseBusiness,
  Coffee,
  Folder,
  Home,
  Laptop,
  Package,
  PenTool,
  Plane,
  ShoppingBag,
  Truck,
  Wrench,
  Building2,
  Camera,
  Car,
  CreditCard,
  Coins,
  DollarSign,
  Fuel,
  GraduationCap,
  HeartPulse,
  Landmark,
  Megaphone,
  Monitor,
  Music,
  Palette,
  Phone,
  PiggyBank,
  Printer,
  Receipt,
  Scissors,
  Shield,
  ShoppingCart,
  Store,
  Tag,
  TrainFront,
  Utensils,
  Wallet,
  Wifi,
  Zap,
} from "lucide-react";

export const categoryIcons = {
  BriefcaseBusiness,
  Building2,
  Camera,
  Car,
  Coffee,
  CreditCard,
  Coins,
  DollarSign,
  Folder,
  Fuel,
  GraduationCap,
  HeartPulse,
  Home,
  Landmark,
  Laptop,
  Megaphone,
  Monitor,
  Music,
  Package,
  Palette,
  PenTool,
  Phone,
  PiggyBank,
  Plane,
  Printer,
  Receipt,
  Scissors,
  Shield,
  ShoppingBag,
  ShoppingCart,
  Store,
  Tag,
  TrainFront,
  Truck,
  Utensils,
  Wallet,
  Wifi,
  Wrench,
  Zap,
};
export function CategorySymbol({
  icon,
  name,
  color,
}: {
  name: string;
  color?: string;
  icon?: string;
}) {
  const glyph = icon && fluentGlyph(icon);
  const Icon =
    icon && Object.hasOwn(categoryIcons, icon)
      ? categoryIcons[icon as keyof typeof categoryIcons]
      : /suppl|office|stationery/i.test(name)
        ? PenTool
        : /flight|travel|hotel|transport/i.test(name)
          ? Plane
          : /software|tech|web|cloud/i.test(name)
            ? Laptop
            : /rent|housing|utilit/i.test(name)
              ? Home
              : /food|meal|cafe|coffee/i.test(name)
                ? Coffee
                : /product|stock|print/i.test(name)
                  ? Package
                  : /ship|freight|deliver/i.test(name)
                    ? Truck
                    : /repair|equipment|tool/i.test(name)
                      ? Wrench
                      : /contract|business|service/i.test(name)
                        ? BriefcaseBusiness
                        : /shop|grocer/i.test(name)
                          ? ShoppingBag
                          : Folder;
  return (
    <span
      className="finance-symbol"
      aria-hidden="true"
      data-icon={icon || "automatic"}
      style={{ "--category-color": color } as React.CSSProperties}
    >
      {glyph ? (
        <span className="fluent-glyph">{glyph}</span>
      ) : (
        <Icon size={17} />
      )}
    </span>
  );
}
