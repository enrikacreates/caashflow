/**
 * The picture an UpNext item wears until it gets a real photo: a soft tile from the
 * Caashflow palette with an organic blob, a little dot and the item's first letter.
 * The mix is picked from the item's id, so each item keeps its own look on every visit.
 */

// [ground, blob, dot], all from the app palette (globals.css pill + surface colors)
const PALETTES: [string, string, string][] = [
  ['#e2f2f1', '#7acdc5', '#ffd34f'], // mint, teal, yellow
  ['#dbd4f7', '#e399cc', '#53bed8'], // lavender, mauve, cyan
  ['#ffcbcd', '#ffac97', '#7acdc5'], // pink, coral, teal
  ['#f5f1ed', '#f6c28f', '#40b4f3'], // beige, peach, blue
  ['#b7f0f4', '#53bed8', '#ffac97'], // light cyan, cyan, coral
  ['#e6f5e2', '#bde7b5', '#e399cc'], // soft green, green, mauve
  ['#fff1c4', '#ffd34f', '#dbd4f7'], // butter, yellow, lavender
  ['#f3ead6', '#e0cea2', '#ffac97'], // sand, tan, coral
]

// Loose hand-cut blob outlines in a 200 x 120 box, each tucked off one edge
const BLOBS = [
  'M120 -10 C175 -12 215 25 205 70 C196 112 150 130 112 118 C76 106 70 72 84 44 C94 22 96 -8 120 -10 Z',
  'M-12 60 C-14 20 30 -6 70 6 C108 17 118 52 104 84 C90 116 44 132 14 118 C-8 108 -10 86 -12 60 Z',
  'M60 126 C40 96 54 60 92 52 C130 44 168 58 178 90 C186 116 170 134 140 136 C110 138 76 150 60 126 Z',
]

function hash(s: string) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

export default function UpNextPlaceholder({ seed, name, className = '', letter = true }: {
  seed: string
  name: string
  className?: string
  /** Hide the letter on tiny thumbnails */
  letter?: boolean
}) {
  const h = hash(seed)
  const [ground, blob, dot] = PALETTES[h % PALETTES.length]
  const shape = BLOBS[(h >>> 4) % BLOBS.length]
  const dotX = 30 + ((h >>> 8) % 140)
  const dotY = 30 + ((h >>> 16) % 22)
  const initial = name.trim().charAt(0).toUpperCase()

  return (
    <svg viewBox="0 0 200 120" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
      <rect width="200" height="120" fill={ground} />
      <path d={shape} fill={blob} opacity="0.85" />
      <circle cx={dotX} cy={dotY} r="7" fill={dot} />
      {letter && initial && (
        <text x="100" y="78" textAnchor="middle" fontFamily="'Passion One', sans-serif" fontSize="52" fill="#2b2b2b" opacity="0.8">
          {initial}
        </text>
      )}
    </svg>
  )
}
