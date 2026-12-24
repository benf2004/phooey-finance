// Reserved outside all user data and lifecycle prefixes.
export const bucketMarker = ".phooey-workspace-v1";
export const workspaceObject = (key: string) =>
  /^(attachments|imports|exports|sync)\//.test(key);
