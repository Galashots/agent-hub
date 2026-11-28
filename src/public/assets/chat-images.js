export const MAX_SCREENSHOTS = 8;
export const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;
export const MAX_GALLERY_BYTES = 24 * 1024 * 1024;

export function screenshotUrl(seq, index, workspaceId) {
  const query = new URLSearchParams({ workspace_id: workspaceId || 'default' });
  if (index > 0) query.set('index', String(index));
  return `/api/messages/${Number(seq)}/screenshot?${query}`;
}
