'use client';
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';

/** A code block with a copy button. The code is shown as text, never as HTML. */
export function CopySnippet({ code, label = 'Copy snippet', onCopy }: { code: string; label?: string; onCopy?: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative overflow-hidden rounded-2xl border border-line-strong bg-[#0d0a10] text-[#efe6d6] shadow-[var(--shadow-soft)]">
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-2">
        <span className="font-mono text-2xs text-[#bfb3c3]">index.html</span>
        <button type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(code);
            } catch {
              // Clipboard blocked: the text stays selectable.
            }
            setCopied(true);
            onCopy?.();
            setTimeout(() => setCopied(false), 1800);
          }}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold text-[#e4c27a] hover:bg-white/10"
        >
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          {copied ? 'Copied' : label}
        </button>
      </div>
      <pre tabIndex={0} role="region" aria-label="Code to copy" className="overflow-x-auto px-4 py-4 font-mono text-[13px] leading-6 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#e4c27a]">
        <code>{code}</code>
      </pre>
      <span className="sr-only" aria-live="polite">
        {copied ? 'Copied to the clipboard' : ''}
      </span>
    </div>
  );
}
