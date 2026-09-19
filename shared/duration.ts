export function formatDurationHuman(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || isNaN(ms)) return 'unknown';
  if (ms < 5_000) return 'just now';
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  if (hours < 24) {
    return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function formatRelativeTime(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || isNaN(ms)) return 'unknown';
  if (ms < 5_000) return 'just now';
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds} seconds ago`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    return totalMinutes === 1 ? '1 minute ago' : `${totalMinutes} minutes ago`;
  }
  const hours = Math.floor(totalMinutes / 60);
  if (hours < 24) {
    return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  }
  const days = Math.floor(hours / 24);
  return days === 1 ? '1 day ago' : `${days} days ago`;
}

export function formatRunningSince(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || isNaN(ms)) return 'unknown';
  const rel = formatRelativeTime(ms);
  if (rel === 'just now') return 'running since just now';
  return `running since ${rel}`;
}

export function formatLastActive(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || isNaN(ms)) return 'unknown';
  const rel = formatRelativeTime(ms);
  if (rel === 'just now') return 'last active just now';
  return `last active ${rel}`;
}
