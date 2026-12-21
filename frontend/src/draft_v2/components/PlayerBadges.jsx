import React from 'react';

export default function PlayerBadges({ player }) {
  if (!player) return null;
  const badges = [];

  if (player.sibling_group) {
    badges.push({ key: 'sibling', label: `Sibling lock ${player.sibling_group}`, className: 'bg-indigo-100 text-indigo-900' });
  }
  if (player.coach_kid_team) {
    badges.push({ key: 'coach-kid', label: `Coach kid ${player.coach_kid_team}`, className: 'bg-amber-100 text-amber-900' });
  }
  if (player.safe_pick) {
    badges.push({ key: 'safe', label: 'Safe Pick', className: 'bg-emerald-100 text-emerald-900' });
  }
  if (player.buddy_request) {
    badges.push({ key: 'buddy', label: `Buddy request: ${player.buddy_request}`, className: 'bg-rose-100 text-rose-900' });
  }

  if (badges.length === 0) return null;

  return (
    <div className="mt-2 flex flex-wrap gap-1">
      {badges.map((badge) => (
        <span key={badge.key} className={`rounded-md px-2 py-0.5 text-xs font-semibold ${badge.className}`}>
          {badge.label}
        </span>
      ))}
    </div>
  );
}
