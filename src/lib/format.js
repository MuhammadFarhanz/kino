export function formatRuntime(ticks) {
  if (!ticks) return '';
  const mins = Math.round(ticks / 600_000_000);
  if (mins <= 0) return '';
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

export function formatSeconds(sec) {
  if (!sec || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function progressPercent(item) {
  const pos = item?.UserData?.PlaybackPositionTicks ?? 0;
  const total = item?.RunTimeTicks ?? 0;
  if (pos <= 0 || total <= 0) return 0;
  return Math.min(100, Math.max(2, Math.round((pos / total) * 100)));
}

export function remainingText(item) {
  const pos = item?.UserData?.PlaybackPositionTicks ?? 0;
  const total = item?.RunTimeTicks ?? 0;
  if (pos <= 0 || total <= pos) return '';
  return `${formatRuntime(total - pos)} left`;
}

export function episodeCode(item) {
  if (item?.Type !== 'Episode') return '';
  const s = item.ParentIndexNumber ?? 1;
  const e = item.IndexNumber ?? 1;
  return `S${s} E${e}`;
}

export function itemMeta(item) {
  if (!item) return '';
  const parts = [];
  if (item.Type === 'Episode' && item.SeriesName) {
    parts.push(`${item.SeriesName} · ${episodeCode(item)}`);
  } else if (item.ProductionYear) {
    parts.push(String(item.ProductionYear));
  }
  const rt = formatRuntime(item.RunTimeTicks);
  if (rt) parts.push(rt);
  if (item.CommunityRating) parts.push(`★ ${Number(item.CommunityRating).toFixed(1)}`);
  return parts.join('  •  ');
}

export function episodeLabel(item) {
  if (item?.Type !== 'Episode') {
    return item?.ProductionYear ? String(item.ProductionYear) : '';
  }
  return episodeCode(item);
}

export function seasonCountText(count) {
  if (!count) return '';
  return count === 1 ? '1 Season' : `${count} Seasons`;
}

export function hostOf(server) {
  return String(server ?? '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
}
