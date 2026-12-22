'use client';

import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import { cn } from '@/lib/utils';
import { copyToClipboard } from '@/lib/clipboard';

import { Button, type ButtonAsButtonProps } from './button';
import { CheckIcon, CopyIcon, XIcon, type LucideIcon } from './icons';
import { BasicTooltip } from './tooltip';

type CopyIconButtonProps = Omit<ButtonAsButtonProps, 'children' | 'content'> & {
  content: string | (() => string);
  icon?: LucideIcon;
  tooltip?: ReactNode;
  iconClassName?: string;
  onCopied?: () => void;
};

export const CopyIconButton = ({
  content,
  icon: Icon = CopyIcon,
  tooltip,
  className,
  iconClassName,
  onCopied,
  onClick,
  variant = 'ghost',
  size = 'icon',
  ...props
}: CopyIconButtonProps) => {
  const [feedback, setFeedback] = useState<'copied' | 'failed' | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const copiedContentRef = useRef<string | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout>>(null);
  const isCopied = feedback === 'copied';
  const feedbackLabel = isCopied
    ? 'Copied'
    : feedback === 'failed'
      ? 'Copy failed. Try again.'
      : '';

  useEffect(
    () => () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    },
    [],
  );

  const handleCopy = useCallback(
    async (e: React.MouseEvent<HTMLButtonElement>) => {
      onClick?.(e);

      if (e.defaultPrevented || pendingRef.current) return;

      const value = typeof content === 'function' ? content() : content;
      if (isCopied && copiedContentRef.current === value) return;
      const button = e.currentTarget;
      pendingRef.current = true;
      setPending(true);
      setFeedback(null);
      const success = await copyToClipboard(value);
      pendingRef.current = false;
      setPending(false);
      setFeedback(success ? 'copied' : 'failed');
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(() => setFeedback(null), 2000);

      if (success) {
        copiedContentRef.current = value;
        onCopied?.();
      }
      // The clipboard fallback temporarily focuses a textarea. Restore keyboard
      // focus only when the user has not moved to another control meanwhile.
      if (button.isConnected && document.activeElement === document.body) {
        button.focus({ preventScroll: true });
      }
    },
    [content, isCopied, onClick, onCopied],
  );

  const iconCn = iconClassName ?? 'size-3';

  const button = (
    <Button
      className={cn(
        'relative focus-visible:ring-2 focus-visible:ring-ring',
        className,
      )}
      onClick={handleCopy}
      size={size}
      type="button"
      variant={variant}
      {...props}
      aria-label={
        feedbackLabel ||
        props['aria-label'] ||
        (typeof tooltip === 'string' ? tooltip : 'Copy')
      }
      aria-busy={pending || undefined}
      aria-disabled={pending || props.disabled || undefined}
    >
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none grid place-items-center overflow-hidden',
          iconCn,
        )}
      >
        {feedback === 'failed' ? (
          <XIcon className={cn('col-start-1 row-start-1', iconCn)} />
        ) : (
          <Icon
            className={cn(
              'col-start-1 row-start-1 transition-all',
              isCopied
                ? 'opacity-50 translate-y-5'
                : 'opacity-100 translate-y-0',
              iconCn,
            )}
          />
        )}
        <CheckIcon
          className={cn(
            'col-start-1 row-start-1 transition-all text-green-600',
            isCopied ? 'opacity-100 scale-110' : 'opacity-50 scale-0',
            iconCn,
          )}
        />
      </span>
      <span className="sr-only">
        {typeof tooltip === 'string' ? tooltip : 'Copy'}
      </span>
      <span className="sr-only" role="status">
        {feedbackLabel}
      </span>
    </Button>
  );

  if (tooltip) {
    return (
      <BasicTooltip content={feedbackLabel || tooltip}>{button}</BasicTooltip>
    );
  }

  return button;
};
