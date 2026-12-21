import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import NewDraftPage from '../pages/NewDraftPage';

jest.mock('react-router-dom', () => ({
  __esModule: true,
  Link: ({ children, to }) => <a href={to}>{children}</a>,
  useNavigate: () => jest.fn(),
  useParams: () => ({}),
  useSearchParams: () => [new URLSearchParams(), jest.fn()],
}));

jest.mock('../../lib/api', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    post: jest.fn(),
    patch: jest.fn(),
  },
}));

function uploadCsv(text, name = 'roster.csv') {
  const file = new File([text], name, { type: 'text/csv' });
  const input = document.querySelector('input[type="file"]');
  fireEvent.change(input, { target: { files: [file] } });
}

describe('standalone CSV upload wizard', () => {
  it('shows validation errors when required columns are missing', async () => {
    render(<NewDraftPage />);
    uploadCsv('rank,notes\n1,none\n');

    await waitFor(() => {
      expect(screen.getByTestId('csv-errors')).toHaveTextContent(/player name/i);
    });
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
  });

  it('previews a valid roster and enables continue', async () => {
    render(<NewDraftPage />);
    uploadCsv('player name,division,sibling_group\nAlex Kim,U10,Kim\nJordan Lee,U10,\n');

    await waitFor(() => {
      expect(screen.getByTestId('csv-ok')).toHaveTextContent('2 players ready');
    });
    expect(screen.getByDisplayValue('Alex Kim')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue' })).not.toBeDisabled();
  });
});
