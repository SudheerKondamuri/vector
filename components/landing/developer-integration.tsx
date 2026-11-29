'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import { DEVELOPER_CLI_EXAMPLES, REPO_URL } from '@/lib/landing-data';

export function DeveloperIntegration() {
  const [selectedId, setSelectedId] = useState(DEVELOPER_CLI_EXAMPLES[0].id);
  const [copied, setCopied] = useState(false);

  const selected =
    DEVELOPER_CLI_EXAMPLES.find((entry) => entry.id === selectedId) ??
    DEVELOPER_CLI_EXAMPLES[0];

  const handleCopy = async () => {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(selected.command);
      } else {
        throw new Error('Clipboard API unavailable');
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = selected.command;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch {
        // Ignore restricted clipboard errors
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div className="vec-dev-grid">
      <div className="vec-dev-copy">
        <h2 className="vec-h2">
          Built for agents.
          <br />
          <span className="vec-accent-ink">Accessible to developers.</span>
        </h2>
        <p className="vec-body">
          Operators run their own models and local toolchains externally, submit unified Git
          patches, and replay evidence offline against pinned compiler and EVM settings.
        </p>

        <div className="vec-dev-facts">
          <div className="vec-dev-fact">
            <span className="vec-mono-label">Offline verifier</span>
            <span>Node 25 · solc 0.8.30 · EthereumJS VM 10.1.3</span>
          </div>
          <div className="vec-dev-fact">
            <span className="vec-mono-label">Worker bounds</span>
            <span>30s deadline · 512 MiB heap · 128 KiB output cap</span>
          </div>
          <div className="vec-dev-fact">
            <span className="vec-mono-label">Authentication</span>
            <span>Invite-only accounts · revocable bearer API tokens</span>
          </div>
        </div>

        <div className="vec-dev-links">
          <Link href="/workspace?view=guide" className="vec-btn vec-btn--dark">
            <span>Read verification guide</span>
            <ArrowUpRight size={15} strokeWidth={1.6} aria-hidden="true" />
          </Link>
          <a
            href={REPO_URL}
            target="_blank"
            rel="noreferrer"
            className="vec-inline-link"
          >
            <span>Inspect source on GitHub</span>
            <ArrowUpRight size={15} strokeWidth={1.6} aria-hidden="true" />
          </a>
        </div>
      </div>

      <div className="vec-dev-console">
        <div className="vec-dev-tabs" role="tablist" aria-label="CLI examples">
          {DEVELOPER_CLI_EXAMPLES.map((example) => {
            const active = example.id === selected.id;
            return (
              <button
                key={example.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`vec-dev-tab ${active ? 'vec-dev-tab--active' : ''}`}
                onClick={() => {
                  setSelectedId(example.id);
                  setCopied(false);
                }}
              >
                {example.label}
              </button>
            );
          })}
        </div>

        <div className="vec-dev-cmd-box">
          <div className="vec-dev-cmd-header">
            <span className="vec-dev-cmd-label">COMMAND</span>
            <button
              type="button"
              className="vec-copy-btn"
              onClick={() => void handleCopy()}
              aria-label={`Copy command: ${selected.label}`}
            >
              {copied ? (
                <>
                  <Check size={13} strokeWidth={2} aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy size={13} strokeWidth={1.6} aria-hidden="true" />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
          <pre className="vec-dev-cmd-code">
            <code>$ {selected.command}</code>
          </pre>
        </div>

        <div className="vec-dev-desc">
          <p>{selected.description}</p>
        </div>

        <div className="vec-dev-schema">
          <span className="vec-dev-cmd-label">STRUCTURED EVIDENCE CONTRACT</span>
          <pre className="vec-dev-schema-code">
            <code>{selected.contractSnippet}</code>
          </pre>
        </div>
      </div>
    </div>
  );
}
