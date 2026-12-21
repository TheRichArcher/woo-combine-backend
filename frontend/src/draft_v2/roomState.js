export function normalizeRoom(raw) {
  if (!raw) return null;
  const room = raw.room || raw.state || raw;
  const teams = (room.teams || []).map((team, index) => ({
    id: team.id || team.team_id || `team-${index + 1}`,
    name: team.name || `Team ${index + 1}`,
    coach_name: team.coach_name || team.coachName || '',
    players: team.players || team.roster || team.picks || [],
  }));

  const players = (room.players || room.player_pool || []).map((player, index) => ({
    id: player.id || player.player_id || `player-${index + 1}`,
    name: player.name || player.player_name || '',
    division: player.division || '',
    rank: player.rank ?? null,
    score: player.score ?? null,
    sibling_group: player.sibling_group || '',
    coach_kid_team: player.coach_kid_team || '',
    buddy_request: player.buddy_request || '',
    notes: player.notes || '',
    drafted_by_team_id: player.drafted_by_team_id || player.team_id || null,
    safe_pick: Boolean(player.safe_pick || player.safePick),
  }));

  const picks = room.picks || room.pick_history || [];
  const status = String(room.status || 'SETUP').toUpperCase();

  return {
    id: room.id || room.room_id,
    name: room.name || 'Woo Draft',
    status,
    source: room.source || 'standalone',
    join_code: room.join_code || room.joinCode || '',
    draft_type: room.draft_type || room.draftType || 'snake',
    pick_timer_seconds: Number(room.pick_timer_seconds || room.pickTimerSeconds || 0),
    timer_ends_at: room.timer_ends_at || room.timerEndsAt || null,
    current_team_id: room.current_team_id || room.currentTeamId || null,
    current_pick_number: room.current_pick_number || room.currentPickNumber || picks.length + 1,
    paused: Boolean(room.paused || status === 'PAUSED'),
    teams,
    players,
    picks,
    queues: room.queues || room.queue || {},
    viewer: room.viewer || raw.viewer || null,
  };
}

export function availablePlayers(room) {
  if (!room) return [];
  const drafted = new Set();
  (room.picks || []).forEach((pick) => {
    if (pick.player_id) drafted.add(pick.player_id);
  });
  (room.teams || []).forEach((team) => {
    (team.players || []).forEach((player) => {
      if (player.id) drafted.add(player.id);
    });
  });
  return (room.players || []).filter((player) => !player.drafted_by_team_id && !drafted.has(player.id));
}

export function currentTeam(room) {
  if (!room) return null;
  return (room.teams || []).find((team) => team.id === room.current_team_id) || null;
}

export function isCommissioner(session, room) {
  const role = session?.role || room?.viewer?.role;
  return role === 'commissioner' || role === 'organizer';
}

export function coachTeamId(session, room) {
  return session?.team_id || room?.viewer?.team_id || null;
}

export function canCoachPick(session, room) {
  if (!room || room.status !== 'LIVE' || room.paused) return false;
  if (isCommissioner(session, room)) return true;
  const teamId = coachTeamId(session, room);
  return Boolean(teamId && teamId === room.current_team_id);
}
