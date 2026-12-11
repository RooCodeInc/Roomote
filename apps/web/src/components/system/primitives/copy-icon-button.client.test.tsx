import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { copyToClipboard } from '@/lib/clipboard';
import { CopyIconButton } from './copy-icon-button';

vi.mock('@/lib/clipboard', () => ({ copyToClipboard: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(copyToClipboard).mockResolvedValue(true);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('preserves tooltip and callback conventions with two-second accessible success feedback', async () => {
  const onCopied = vi.fn();
  render(
    <CopyIconButton
      content="Report details"
      tooltip="Copy report"
      onCopied={onCopied}
    />,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Copy report' }));
  });
  expect(copyToClipboard).toHaveBeenCalledWith('Report details');
  expect(onCopied).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Copied' })).toBeEnabled();
  expect(screen.getByRole('status')).toHaveTextContent('Copied');
  act(() => {
    vi.advanceTimersByTime(2000);
  });
  expect(
    screen.getByRole('button', { name: 'Copy report' }),
  ).toBeInTheDocument();
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});

it('guards pending copies without dropping keyboard focus and reads fresh content on the next copy', async () => {
  let resolve!: (success: boolean) => void;
  vi.mocked(copyToClipboard).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  let content = 'Loading';
  render(<CopyIconButton content={() => content} />);
  const button = screen.getByRole('button', { name: 'Copy' });
  button.focus();
  fireEvent.click(button);
  expect(button).toHaveAttribute('aria-busy', 'true');
  expect(button).toHaveFocus();
  fireEvent.click(button);
  expect(copyToClipboard).toHaveBeenCalledOnce();
  await act(async () => {
    resolve(true);
  });
  content = 'Complete';
  await act(async () => {
    fireEvent.click(button);
  });
  expect(copyToClipboard).toHaveBeenLastCalledWith('Complete');
  expect(button).toHaveFocus();
});

it('shows failure inline, retries, and restores focus after the clipboard fallback', async () => {
  vi.mocked(copyToClipboard).mockImplementationOnce(async () => {
    (document.activeElement as HTMLElement).blur();
    return false;
  });
  const onCopied = vi.fn();
  render(<CopyIconButton content="Error details" onCopied={onCopied} />);
  const button = screen.getByRole('button', { name: 'Copy' });
  button.focus();
  await act(async () => {
    fireEvent.click(button);
  });
  expect(button).toHaveAccessibleName('Copy failed. Try again.');
  expect(screen.getByRole('status')).toHaveTextContent(
    'Copy failed. Try again.',
  );
  expect(button).toHaveFocus();
  expect(onCopied).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(button);
  });
  expect(button).toHaveAccessibleName('Copied');
  expect(onCopied).toHaveBeenCalledOnce();
});

it('honors disabled and cancelled clicks and does not steal focus moved during copying', async () => {
  const { rerender } = render(<CopyIconButton content="Details" disabled />);
  fireEvent.click(screen.getByRole('button'));
  expect(copyToClipboard).not.toHaveBeenCalled();
  rerender(
    <CopyIconButton
      content="Details"
      onClick={(event) => event.preventDefault()}
    />,
  );
  fireEvent.click(screen.getByRole('button'));
  expect(copyToClipboard).not.toHaveBeenCalled();
  let resolve!: (success: boolean) => void;
  vi.mocked(copyToClipboard).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  rerender(
    <>
      <CopyIconButton content="Details" />
      <input aria-label="Next field" />
    </>,
  );
  fireEvent.click(screen.getByRole('button'));
  screen.getByRole('textbox').focus();
  await act(async () => {
    resolve(true);
  });
  expect(screen.getByRole('textbox')).toHaveFocus();
});
