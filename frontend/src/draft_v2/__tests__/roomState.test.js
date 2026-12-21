import { availablePlayers, normalizeRoom } from '../roomState';

describe('normalizeRoom Track B canonical state', () => {
  it('maps nested room, athletes, and on-clock fields into the live board model', () => {
    const room = normalizeRoom({
      room: {
        id: 'room_1',
        name: 'U10 Draft',
        status: 'LIVE',
        join_code: 'ABC123',
        order_type: 'snake',
        pick_timer_seconds: 0,
        current_pick_index: 1,
        pick_deadline: null,
        mode: 'standalone_csv',
      },
      teams: [
        { id: 'team_a', name: 'Hawks', coach_queue: ['ath_2'] },
        { id: 'team_b', name: 'Owls', coach_queue: [] },
      ],
      athletes: [
        {
          id: 'ath_1',
          name: 'Alex Kim',
          division: 'U10',
          rank_score: 91,
          sibling_group: 'Kim',
          drafted_team_id: 'team_a',
          drafted_pick_number: 1,
          status: 'DRAFTED',
          is_safe_pick: true,
        },
        {
          id: 'ath_2',
          name: 'Jordan Lee',
          division: 'U10',
          rank_score: 80,
          status: 'AVAILABLE',
        },
      ],
      picks: [{ athlete_id: 'ath_1', team_id: 'team_a', overall_pick: 1 }],
      on_clock_team_id: 'team_b',
      actor: { role: 'commissioner', team_id: null },
    });

    expect(room.id).toBe('room_1');
    expect(room.current_team_id).toBe('team_b');
    expect(room.current_pick_number).toBe(2);
    expect(room.players).toHaveLength(2);
    expect(room.players[0].safe_pick).toBe(true);
    expect(room.teams[0].players[0].name).toBe('Alex Kim');
    expect(room.queues.team_a).toEqual(['ath_2']);
    expect(availablePlayers(room).map((player) => player.id)).toEqual(['ath_2']);
    expect(room.viewer.role).toBe('commissioner');
  });
});
