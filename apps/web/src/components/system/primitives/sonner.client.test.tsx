import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { toast } from 'sonner';
import { Toaster } from './sonner';
import { copyToClipboard } from '@/lib/clipboard';

vi.mock('@/lib/clipboard', () => ({ copyToClipboard: vi.fn() }));

beforeEach(() => vi.mocked(copyToClipboard).mockResolvedValue(true));
afterEach(() => {
  act(() => {
    toast.dismiss();
  });
  cleanup();
  vi.clearAllMocks();
});

it('copies full rendered title and description without action labels, and preserves actions', async () => {
  const action = vi.fn();
  render(<Toaster closeButton />);
  act(() => {
    toast.error(
      <>
        Upload <strong>failed</strong>
      </>,
      {
        description: (
          <>
            Request abc123: <code>Connection reset</code>
          </>
        ),
        duration: Infinity,
        action: { label: 'Retry', onClick: action },
      },
    );
  });
  const copy = await screen.findByRole('button', { name: 'Copy notification' });
  fireEvent.click(copy);
  await screen.findByRole('button', { name: 'Copied' });
  expect(copyToClipboard).toHaveBeenCalledWith(
    'Upload failed\n\nRequest abc123: Connection reset',
  );
  expect(
    screen.getAllByText('Upload', { exact: false }).length,
  ).toBeGreaterThan(0);
  expect(screen.getAllByRole('status')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(action).toHaveBeenCalledOnce();
});

it('reports failure inline and allows retry without creating another toast', async () => {
  vi.mocked(copyToClipboard)
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  render(<Toaster />);
  act(() => {
    toast('Connection failed', { duration: Infinity });
  });
  fireEvent.click(
    await screen.findByRole('button', { name: 'Copy notification' }),
  );
  const retry = await screen.findByRole('button', {
    name: 'Copy failed. Try again.',
  });
  expect(copyToClipboard).toHaveBeenLastCalledWith('Connection failed');
  expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(1);
  fireEvent.click(retry);
  await screen.findByRole('button', { name: 'Copied' });
  expect(copyToClipboard).toHaveBeenLastCalledWith('Connection failed');
});

it('copies current promise content after loading resolves and keeps dismissal', async () => {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>((done) => {
    resolve = done;
  });
  render(<Toaster closeButton />);
  act(() => {
    toast.promise(promise, {
      loading: 'Uploading…',
      success: (name) => `${name} uploaded`,
      description: 'Request abc123',
      duration: Infinity,
    });
  });
  fireEvent.click(
    await screen.findByRole('button', { name: 'Copy notification' }),
  );
  await waitFor(() =>
    expect(copyToClipboard).toHaveBeenCalledWith(
      'Uploading…\n\nRequest abc123',
    ),
  );
  await act(async () => {
    resolve('report.txt');
    await promise;
  });
  await screen.findByText('report.txt uploaded');
  fireEvent.click(
    screen.getByRole('button', { name: /Copied|Copy notification/ }),
  );
  await waitFor(() =>
    expect(copyToClipboard).toHaveBeenLastCalledWith(
      'report.txt uploaded\n\nRequest abc123',
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Close toast' }));
  await waitFor(() =>
    expect(screen.queryByText('report.txt uploaded')).not.toBeInTheDocument(),
  );
});

it('leaves custom and unstyled toast layouts alone', async () => {
  render(<Toaster />);
  act(() => {
    toast.custom(() => <div>Custom notification</div>, { duration: Infinity });
    toast('Unstyled notification', { unstyled: true, duration: Infinity });
  });
  await screen.findByText('Custom notification');
  await screen.findByText('Unstyled notification');
  expect(
    screen.queryByRole('button', { name: 'Copy notification' }),
  ).not.toBeInTheDocument();
});
