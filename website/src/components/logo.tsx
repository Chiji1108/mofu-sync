// The cat. One shape in the text colour, with the eyes and mouth cut out,
// so it sits on any background.
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
      <mask id="mofu-face">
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
        fill="currentColor"
        mask="url(#mofu-face)"
        d="M9.5 29C9 22.5 10.5 16 13.5 11.5c1.2-1.5 3.3-1.6 4.6-.2L25.5 19c4.2-1 8.8-1 13 0l7.4-7.7c1.3-1.4 3.4-1.3 4.6.2C53.5 16 55 22.5 54.5 29c3.5 0 7 2 7 5 0 2-1.5 3.5-3.5 4 2.5.5 4.5 2.5 4 5-.8 4-5 5-8 4.5C49.5 52.5 41 55 32 55s-17.5-2.5-22-7.5c-3 .5-7.2-.5-8-4.5-.5-2.5 1.5-4.5 4-5-2-.5-3.5-2-3.5-4 0-3 3.5-5 7-5Z"
      />
    </svg>
  );
}
