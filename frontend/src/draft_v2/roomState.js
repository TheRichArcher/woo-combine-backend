export function normalizeRoom(raw) {
  if (!raw) return null;
  const envelope =
    raw.state && typeof raw.state === 'object' && (raw.state.room || raw.state.athletes || raw.state.teams)
      ? raw.state
      : raw;
  const meta =
    envelope.room && typeof envelope.room === 'object' && (envelope.room.id || envelope.room.status)
      ? envelope.room
      : envelope;

  const athletesSrc = envelope.athletes || envelope.players || meta.athletes || meta.players || [];
  const picksSrc = envelope.picks || meta.picks || envelope.pick_history || meta.pick_history || [];
  const teamsSrc = envelope.teams || meta.teams || [];

  const players = athletesSrc.map((player, index) => ({
    id: player.id || player.player_id || player.athlete_id || `player-${index + 1}`,
    name: player.name || player.player_name || player.athlete_name || '',
    division: player.division || '',
    rank: player.rank ?? player.rank_score ?? null,
    score: player.score ?? player.rank_score ?? null,
    sibling_group: player.sibling_group || '',
    sibling_separated: Boolean(player.sibling_separated),
    coach_kid_team: player.coach_kid_team || player.coach_kid_team_id || '',
    buddy_request: player.buddy_request || '',
    notes: player.notes || '',
    drafted_by_team_id: player.drafted_by_team_id || player.drafted_team_id || player.team_id || null,
    drafted_pick_number: player.drafted_pick_number || player.pick_number || null,
    status: player.status || (player.drafted_team_id || player.drafted_by_team_id ? 'DRAFTED' : 'AVAILABLE'),
    safe_pick: Boolean(player.safe_pick || player.safePick || player.is_safe_pick),
  }));

  const picks = picksSrc.map((pick) => ({
    ...pick,
    player_id: pick.player_id || pick.athlete_id,
    athlete_id: pick.athlete_id || pick.player_id,
    pick_number: pick.pick_number || pick.overall_pick,
  }));

  const teams = teamsSrc.map((team, index) => {
    const rosterFromTeam = team.players || team.roster || team.picks || [];
    const roster =
      rosterFromTeam.length > 0
        ? rosterFromTeam
        : players
            .filter((player) => player.drafted_by_team_id === (team.id || team.team_id))
            .sort((a, b) => (a.drafted_pick_number || 0) - (b.drafted_pick_number || 0));
    return {
      id: team.id || team.team_id || `team-${index + 1}`,
      name: team.name || `Team ${index + 1}`,
      coach_name: team.coach_name || team.coachName || '',
      join_code: team.join_code || '',
      draft_slot: team.draft_slot || index + 1,
      safe_pick_count: team.safe_pick_count || 0,
      players: roster,
    };
  });

  const queues = { ...(envelope.queues || meta.queues || envelope.queue || meta.queue || {}) };
  teamsSrc.forEach((team) => {
    const teamId = team.id || team.team_id;
    if (teamId && Array.isArray(team.coach_queue) && !queues[teamId]) {
      queues[teamId] = team.coach_queue;
    }
  });

  const status = String(meta.status || envelope.status || 'SETUP').toUpperCase();
  const currentPickIndex = meta.current_pick_index ?? envelope.current_pick_index;
  const actor = envelope.actor || raw.actor || envelope.viewer || raw.viewer || meta.viewer || null;

  return {
    id: meta.id || meta.room_id || envelope.id || envelope.room_id,
    name: meta.name || envelope.name || 'Woo Draft',
    status,
    source: meta.source || envelope.source || meta.mode || envelope.mode || 'standalone',
    mode: meta.mode || envelope.mode || null,
    join_code: meta.join_code || envelope.join_code || meta.joinCode || '',
    draft_type: meta.draft_type || envelope.draft_type || meta.order_type || envelope.order_type || 'snake',
    pick_timer_seconds: Number(meta.pick_timer_seconds || envelope.pick_timer_seconds || meta.pickTimerSeconds || 0),
    timer_ends_at: meta.timer_ends_at || envelope.timer_ends_at || meta.pick_deadline || envelope.pick_deadline || meta.timerEndsAt || null,
    current_team_id:
      envelope.on_clock_team_id ||
      meta.on_clock_team_id ||
      meta.current_team_id ||
      envelope.current_team_id ||
      meta.currentTeamId ||
      null,
    current_pick_number:
      meta.current_pick_number ||
      envelope.current_pick_number ||
      meta.currentPickNumber ||
      (currentPickIndex === 0 || currentPickIndex ? Number(currentPickIndex) + 1 : picks.length + 1),
    paused: Boolean(meta.paused || envelope.paused || status === 'PAUSED'),
    teams,
    players,
    picks,
    queues,
    setup_flags: envelope.setup_flags || meta.setup_flags || null,
    viewer: actor
      ? { role: actor.role, team_id: actor.team_id || null }
      : null,
  };
}

export function availablePlayers(room) {
  if (!room) return [];
  const drafted = new Set();
  (room.picks || []).forEach((pick) => {
    if (pick.player_id) drafted.add(pick.player_id);
    if (pick.athlete_id) drafted.add(pick.athlete_id);
  });
  (room.teams || []).forEach((team) => {
    (team.players || []).forEach((player) => {
      if (player.id) drafted.add(player.id);
    });
  });
  return (room.players || []).filter((player) => !player.drafted_by_team_id && !drafted.has(player.id) && player.status !== 'DRAFTED' && player.status !== 'LOCKED');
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
