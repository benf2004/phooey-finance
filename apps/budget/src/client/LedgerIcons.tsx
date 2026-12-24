import { Context } from "./workspace";
import { loadBrand, sampleBrand } from "../../../../packages/shared/brands";
import { useContext, useEffect, useState } from "react";
import {
  ArrowLeftRight,
  Banknote,
  CreditCard,
  Ellipsis,
  Landmark,
  PiggyBank,
  Split,
  Store,
  Wallet,
} from "lucide-react";
import type { Account, Data, Transaction } from "../model";
import { findPayee } from "../server/categorization";
import { CategoryIcon, IconBadge, avatarColor } from "./CategoryIcon";

const accounts = {
  cash: { icon: Wallet, color: "#3165e2" },
  credit: { icon: CreditCard, color: "#7647c2" },
  asset: { icon: PiggyBank, color: "#07826c" },
  loan: { icon: Landmark, color: "#b65a12" },
};

export function AccountIcon({ account }: { account?: Pick<Account, "kind"> }) {
  const { icon: Icon, color } = accounts[account?.kind ?? "cash"];
  return (
    <IconBadge color={color}>
      <Icon />
    </IconBadge>
  );
}

export function PayeeIcon({
  data,
  name,
  payeeId,
  lookup = true,
}: {
  data: Pick<Data, "payees">;
  name: string;
  payeeId?: string;
  lookup?: boolean;
}) {
  const [failed, setFailed] = useState<string>();
  const payee =
    (payeeId && data.payees?.find((p) => p.id === payeeId)) ||
    findPayee(data.payees, name);
  const label = (payee?.name || name).trim();
  const initial = label.match(/[\p{L}\p{N}]/u)?.[0].toUpperCase();
  const workspace = useContext(Context);
  const household = workspace?.household?.id;
  const search = lookup && workspace?.session?.brandSearch && !workspace?.demo;
  const manual = payee?.logo;
  const [auto, setAuto] = useState<{
    label: string;
    household: string;
    logo?: string;
  }>();
  useEffect(() => {
    if (!search || !household || manual || !label) return;
    let active = true;
    const timer = setTimeout(() => {
      loadBrand(
        import.meta.env.BASE_URL +
          "api/households/" +
          encodeURIComponent(household) +
          "/brand",
        label,
      ).then((logo) => {
        if (active) setAuto({ label, household, logo });
      });
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [search, household, label, manual]);
  // An explicit logo takes priority. A remote editor link is never requested
  // directly by the register, including if the automatic provider is offline.
  const logo = manual
    ? typeof location !== "undefined" &&
      manual.startsWith(location.origin + "/")
      ? manual
      : undefined
    : workspace?.demo
      ? sampleBrand(label)
      : search && auto && auto.label === label && auto.household === household
        ? auto.logo
        : undefined;
  const localLogo = logo && logo !== failed;
  return (
    <IconBadge color={avatarColor(label)}>
      {localLogo ? (
        <img
          alt=""
          src={logo}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setFailed(logo)}
        />
      ) : (
        initial || <Store />
      )}
    </IconBadge>
  );
}

export function TransactionIcon({
  data,
  transaction: t,
}: {
  data: Pick<Data, "categories">;
  transaction: Pick<Transaction, "type" | "date" | "categoryId" | "splits">;
}) {
  if (t.type === "transfer")
    return (
      <IconBadge color="#617080">
        <ArrowLeftRight />
      </IconBadge>
    );
  if (t.splits?.length)
    return (
      <IconBadge color="#7148be">
        <Split />
      </IconBadge>
    );
  const category = data.categories.find((c) => c.id === t.categoryId);
  if (category)
    return (
      <CategoryIcon
        category={category}
        categories={data.categories}
        day={t.date}
      />
    );
  return t.type === "income" ? (
    <IconBadge color="#10764d">
      <Banknote />
    </IconBadge>
  ) : (
    <IconBadge color="#677684">
      <Ellipsis />
    </IconBadge>
  );
}
