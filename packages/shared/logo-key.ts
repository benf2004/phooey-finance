// Only publishable CDN keys may cross the Worker/session boundary.
export function logoKey(value?: string) {
  const key = value?.trim();
  return key && /^pk_[A-Za-z0-9_-]+$/.test(key) ? key : undefined;
}
