import { ImageResponse } from 'takumi-js/response';
import type { ReactNode } from 'react';
import { appName, siteHost } from './shared';

// The pictures a link to the site is shown with. They are drawn by the
// Worker, with Takumi, when one is asked for: nothing is written at build
// time. The colours are the site's own in the dark, and its one orange.
const ink = '#fafafa';
const muted = '#a1a1a1';
const paper = '#0a0a0a';
const line = '#2a2a2a';
const mofu = '#e8913a';

export const imageSize = { width: 1200, height: 630 };

/** The cat of logo.tsx, in a colour of its own: there is no text colour to take here. */
function Cat({ size }: { size: number }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width={size} height={size}>
      <mask id="face">
        <rect width="64" height="64" fill="#fff" />
        <g fill="#000">
          <ellipse cx="23.5" cy="38.5" rx="2.7" ry="3.8" />
          <ellipse cx="40.5" cy="38.5" rx="2.7" ry="3.8" />
          <path
            d="M27.4 42.5c1.05 2.5 3.55 2.5 4.6 0 1.05 2.5 3.55 2.5 4.6 0"
            fill="none"
            stroke="#000"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      </mask>
      <path
        fill={ink}
        mask="url(#face)"
        d="M9.5 29C9 22.5 10.5 16 13.5 11.5c1.2-1.5 3.3-1.6 4.6-.2L25.5 19c4.2-1 8.8-1 13 0l7.4-7.7c1.3-1.4 3.4-1.3 4.6.2C53.5 16 55 22.5 54.5 29c3.5 0 7 2 7 5 0 2-1.5 3.5-3.5 4 2.5.5 4.5 2.5 4 5-.8 4-5 5-8 4.5C49.5 52.5 41 55 32 55s-17.5-2.5-22-7.5c-3 .5-7.2-.5-8-4.5-.5-2.5 1.5-4.5 4-5-2-.5-3.5-2-3.5-4 0-3 3.5-5 7-5Z"
      />
    </svg>
  );
}

/** What every picture has: the cat and the name above, the address below. */
function Card({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        padding: '64px 72px',
        backgroundColor: paper,
        backgroundImage: `radial-gradient(circle at 100% 0%, rgba(232, 145, 58, 0.22), rgba(232, 145, 58, 0) 55%)`,
        color: ink,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
        <Cat size={64} />
        <span style={{ fontSize: 36, fontWeight: 600, letterSpacing: '-0.01em' }}>{appName}</span>
        {label && (
          <span
            style={{
              marginLeft: 'auto',
              padding: '8px 22px',
              borderRadius: 999,
              border: `2px solid rgba(232, 145, 58, 0.4)`,
              backgroundColor: 'rgba(232, 145, 58, 0.1)',
              color: mofu,
              fontSize: 26,
              fontWeight: 600,
            }}
          >
            {label}
          </span>
        )}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, justifyContent: 'center' }}>
        {children}
      </div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingTop: 28,
          borderTop: `2px solid ${line}`,
          color: muted,
          fontSize: 26,
        }}
      >
        <span>{siteHost}</span>
        <span>Being designed · Nothing is implemented yet</span>
      </div>
    </div>
  );
}

/** At most `lines` lines of text, cut with an ellipsis after that. */
function clamp(lines: number) {
  return {
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: lines,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  } as const;
}

function respond(card: ReactNode) {
  return new ImageResponse(card, {
    ...imageSize,
    format: 'png',
    headers: {
      // The address of a page's picture does not change when the page does,
      // so it is kept for a day, not for good.
      'Cache-Control': 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800',
    },
  });
}

/** The front page's picture: what the page itself says first. */
export function homeImage() {
  return respond(
    <Card>
      <p style={{ margin: 0, fontSize: 84, fontWeight: 600, lineHeight: 1.08, letterSpacing: '-0.03em' }}>
        A sync layer for SQLite in Durable Objects.
      </p>
      <p style={{ margin: 0, marginTop: 28, fontSize: 34, lineHeight: 1.35, color: muted }}>
        Local-first sync between your Durable Objects and the device. Keep Drizzle, SQLiteData,
        Room or SeaORM.
      </p>
    </Card>,
  );
}

/** A page of the docs: its title and its description, and the part of the docs it is in. */
export function pageImage({
  title,
  description,
  label,
}: {
  title: string;
  description?: string;
  label?: string;
}) {
  // A long title is set smaller, so that it and the description both fit.
  const size = title.length > 44 ? 60 : title.length > 26 ? 72 : 88;
  return respond(
    <Card label={label}>
      <p
        style={{
          margin: 0,
          fontSize: size,
          fontWeight: 600,
          lineHeight: 1.1,
          letterSpacing: '-0.03em',
          ...clamp(3),
        }}
      >
        {title}
      </p>
      {description && (
        <p style={{ margin: 0, marginTop: 28, fontSize: 34, lineHeight: 1.35, color: muted, ...clamp(3) }}>
          {description}
        </p>
      )}
    </Card>,
  );
}
