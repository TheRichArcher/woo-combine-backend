import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import JoinDraftPage from '../pages/JoinDraftPage';
import { joinDraftRoom } from '../api';

const mockNavigate = jest.fn();

jest.mock('react-router-dom', () => ({
  __esModule: true,
  Link: ({ children, to }) => <a href={to}>{children}</a>,
  useNavigate: () => mockNavigate,
  useParams: () => ({ code: 'HAWKS1' }),
  useSearchParams: () => [new URLSearchParams(), jest.fn()],
}));

jest.mock('../api', () => ({
  __esModule: true,
  joinDraftRoom: jest.fn(),
  draftErrorMessage: (err, fallback) => err?.message || fallback,
}));

describe('coach join flow', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
  });

  it('joins with a shareable code and opens the room after a team seat is chosen', async () => {
    joinDraftRoom
      .mockResolvedValueOnce({
        room_id: 'room-9',
        needs_team: true,
        teams: [
          { id: 'team-1', name: 'Hawks' },
          { id: 'team-2', name: 'Bears' },
        ],
      })
      .mockResolvedValueOnce({
        room_id: 'room-9',
        token: 'coach-token',
        role: 'coach',
        team_id: 'team-1',
        join_code: 'HAWKS1',
      });

    render(<JoinDraftPage />);
    expect(screen.getByDisplayValue('HAWKS1')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Coach name'), { target: { value: 'Coach Riley' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join draft room' }));

    await waitFor(() => {
      expect(screen.getByText('Hawks')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Hawks' }));
    fireEvent.click(screen.getByRole('button', { name: 'Join draft room' }));

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/draft-v2/rooms/room-9');
    });
    expect(joinDraftRoom).toHaveBeenLastCalledWith({
      join_code: 'HAWKS1',
      team_id: 'team-1',
      display_name: 'Coach Riley',
    });
  });
});
