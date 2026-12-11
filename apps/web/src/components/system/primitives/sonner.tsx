'use client';

import { useTheme } from 'next-themes';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Toaster as Sonner, ToasterProps } from 'sonner';
import { cn } from '@/lib/utils';
import { CopyIconButton } from './copy-icon-button';
import './sonner.css';

function ToastCopyButton({ element }: { element: HTMLElement }) {
  return (
    <CopyIconButton
      className="roomote-toast-copy"
      tooltip="Copy notification"
      onClick={(event) => event.stopPropagation()}
      content={() => {
        // Read the rendered content at click time, including promise updates and
        // rich text, without action labels or copy feedback.
        const content = element.querySelector('[data-content]');
        return ['[data-title]', '[data-description]']
          .map((selector) => {
            const node = content?.querySelector<HTMLElement>(selector);
            return node?.innerText ?? node?.textContent ?? '';
          })
          .filter(Boolean)
          .join('\n\n');
      }}
    />
  );
}

const Toaster = ({ className, ...props }: ToasterProps) => {
  const { theme = 'system' } = useTheme();
  const ref = useRef<HTMLElement>(null);
  const [targets, setTargets] = useState<HTMLElement[]>([]);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    // Sonner exposes no per-toast render slot. Scope portals to this toaster
    // and its standard markup so custom/unstyled toasts retain their own UI.
    const sync = () => {
      const next = Array.from(
        root.querySelectorAll<HTMLElement>(
          '[data-sonner-toast][data-styled="true"]',
        ),
      ).filter((element) =>
        element.querySelector(':scope > [data-content] > [data-title]'),
      );
      setTargets((previous) =>
        previous.length === next.length &&
        previous.every((element, index) => element === next[index])
          ? previous
          : next,
      );
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-styled'],
    });
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <Sonner
        ref={ref}
        theme={theme as ToasterProps['theme']}
        className={cn('toaster group', className)}
        style={
          {
            '--normal-bg': 'var(--popover)',
            '--normal-text': 'var(--popover-foreground)',
            '--normal-border': 'var(--border)',
          } as React.CSSProperties
        }
        {...props}
      />
      {targets.map((element, index) =>
        createPortal(
          <ToastCopyButton element={element} />,
          element,
          String(index),
        ),
      )}
    </>
  );
};

export { Toaster };
