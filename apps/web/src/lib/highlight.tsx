import React from 'react';
import type { MatchedGlossaryTerm } from '@nch/shared';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Highlights detected medical glossary terms inline within source or Vietnamese subtitle text.
 */
export function renderHighlightedMedicalText(
  text: string,
  matchedTerms: MatchedGlossaryTerm[],
  variant: 'source' | 'target',
  onSelectTerm?: (term: MatchedGlossaryTerm) => void
): React.ReactNode {
  if (!text || matchedTerms.length === 0) return text;

  const lookup = new Map<string, MatchedGlossaryTerm>();
  const tokens: string[] = [];

  for (const term of matchedTerms) {
    const candidates =
      variant === 'source'
        ? [term.sourceTerm, term.abbreviation ?? '', term.vietnameseTerm]
        : [term.vietnameseTerm, term.sourceTerm, term.abbreviation ?? ''];

    for (const c of candidates) {
      const clean = c.trim();
      if (clean.length >= 2) {
        const key = clean.toLowerCase();
        if (!lookup.has(key)) {
          lookup.set(key, term);
          tokens.push(clean);
        }
      }
    }
  }

  if (tokens.length === 0) return text;
  tokens.sort((a, b) => b.length - a.length);

  const regex = new RegExp(`(${tokens.map(escapeRegex).join('|')})`, 'gi');
  const parts = text.split(regex);

  return parts.map((part, idx) => {
    const hit = lookup.get(part.toLowerCase());
    if (!hit) return <React.Fragment key={idx}>{part}</React.Fragment>;

    return (
      <mark
        key={idx}
        className={`med-term-mark med-term-mark--${variant}`}
        title={`${hit.sourceTerm} → ${hit.vietnameseTerm}${hit.notes ? ` (${hit.notes})` : ''}`}
        onClick={() => onSelectTerm?.(hit)}
      >
        {part}
      </mark>
    );
  });
}
