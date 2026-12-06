// Light theme. Ink on white, one tinted band for the recorder deck, and three signal
// colors that each mean one thing: red is the microphone, blue is the network, green is
// a healthy input level.
export const colors = {
  background: '#F3F4F6', // recorder deck band
  card: '#FFFFFF', // page surface
  cardRaised: '#E9EBEF', // tracks and quiet fills
  border: '#DCDFE4',
  text: '#15171C',
  muted: '#5E6672',
  faint: '#8C93A0',
  record: '#D7261E',
  play: '#1E9E57',
  upload: '#1F5FD1',
  warn: '#C9820A',
  danger: '#C4281F',
  onAccent: '#FFFFFF',
} as const;

export const spacing = { xs: 4, sm: 8, md: 12, lg: 20, xl: 28 } as const;
export const radius = { sm: 6, md: 10, lg: 14, pill: 999 } as const;

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function basename(path: string): string {
  const index = path.lastIndexOf('/');
  return index >= 0 ? path.slice(index + 1) : path;
}
