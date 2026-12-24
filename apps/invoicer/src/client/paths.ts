const buildPrefix = import.meta.env.BASE_URL.replace(/\/$/, "");
const legacyPrefix = location.pathname.startsWith('/invoicer/') ? '/invoicer' : '';
const prefix = buildPrefix || legacyPrefix;
export const invoicePath = (path: string) => prefix + path;
export const currentPath = () => location.pathname.slice(prefix.length) || "/";
export const bundled = import.meta.env.VITE_HOSTED === 'true' || prefix === '/invoicer';
export const loginUrl = bundled && !prefix ? '/auth/login' : bundled ? '/' : invoicePath('/');
export const budgetUrl = bundled ? import.meta.env.VITE_BUDGET_URL || "" : "";
export const financeUrl = prefix === '/invoicer' ? '/' : import.meta.env.VITE_HOSTED === 'true' ? 'https://finance.phooey.foo/' : import.meta.env.VITE_FINANCE_URL || '';
