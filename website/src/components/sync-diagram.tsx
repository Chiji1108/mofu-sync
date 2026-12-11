// The picture on the front page: each app has its own SQLite, and all of
// them talk to one sync actor.
const devices = [
  { x: 130, language: 'Swift', library: 'SQLiteData' },
  { x: 360, language: 'Rust', library: 'SeaORM' },
  { x: 590, language: 'Kotlin', library: 'Room' },
];

export function SyncDiagram() {
  return (
    <svg
      viewBox="0 0 720 318"
      role="img"
      aria-labelledby="sync-diagram-title sync-diagram-desc"
      className="mx-auto w-full max-w-3xl [--mofu:#e8913a]"
    >
      <title id="sync-diagram-title">How Mofu Sync is laid out</title>
      <desc id="sync-diagram-desc">
        Three apps, in Swift, Rust and Kotlin, each keep their own SQLite database. All three are
        connected to one sync actor, a Durable Object with a SQLite of its own.
      </desc>
      <g
        fill="none"
        stroke="var(--mofu)"
        strokeWidth="2.5"
        strokeDasharray="7 7"
        strokeLinecap="round"
      >
        <path d="M130 118V142q0 20 20 20H340q20 0 20 20V206" />
        <path d="M590 118V142q0 20-20 20H380q-20 0-20 20V206" />
        <path d="M360 118V206" />
      </g>
      {devices.map(({ x, language, library }) => (
        <g key={language}>
          <rect
            x={x - 95}
            y="6"
            width="190"
            height="112"
            rx="14"
            className="fill-fd-card stroke-fd-border"
            strokeWidth="1.5"
          />
          <g fill="color-mix(in srgb, var(--mofu) 18%, transparent)" stroke="var(--mofu)" strokeWidth="2">
            <path d={`M${x - 20} 30v22a20 7 0 0 0 40 0V30`} />
            <path d={`M${x - 20} 41a20 7 0 0 0 40 0`} />
            <ellipse cx={x} cy="30" rx="20" ry="7" />
          </g>
          <text x={x} y="86" textAnchor="middle" className="fill-fd-foreground text-[17px] font-semibold">
            {language}
          </text>
          <text x={x} y="104" textAnchor="middle" className="fill-fd-muted-foreground text-[13px]">
            {library}
          </text>
        </g>
      ))}
      <rect
        x="220"
        y="206"
        width="280"
        height="104"
        rx="16"
        fill="color-mix(in srgb, var(--mofu) 10%, var(--color-fd-background))"
        stroke="var(--mofu)"
        strokeWidth="2"
      />
      <text x="360" y="252" textAnchor="middle" className="fill-fd-foreground text-[22px] font-semibold">
        Sync actor
      </text>
      <text x="360" y="278" textAnchor="middle" className="fill-fd-muted-foreground text-[13px]">
        A Durable Object with its own SQLite
      </text>
    </svg>
  );
}
