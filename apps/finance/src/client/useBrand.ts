import { useEffect, useState } from "react";
import { loadBrand, sampleBrand } from "../../../../packages/shared/brands";
import { useWorkspace } from "./context";
export function useBrand(
  name: string,
  domain: string | undefined,
  demo: boolean,
  search: boolean,
) {
  const { brandSearch, username } = useWorkspace();
  const [value, set] = useState<{
    name: string;
    domain?: string;
    logo?: string;
  }>();
  useEffect(() => {
    if (demo || !brandSearch) return;
    let current = true;
    const timer = setTimeout(() => {
      loadBrand("/api/brand", name, domain, search, username).then((logo) => {
        if (current) set({ name, domain, logo });
      });
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [name, domain, demo, brandSearch, search, username]);
  return demo
    ? sampleBrand(name)
    : value && value.name === name && value.domain === domain
      ? value.logo
      : undefined;
}
