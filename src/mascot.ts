/** The groundhog as pixel art: one letter per pixel, two pixel rows per line of the terminal. */
const PIXELS = [
  '.BB.......BB.',
  '.BBBBBBBBBBB.',
  'BBBBBBBBBBBBB',
  'BBBDBBBBBDBBB',
  'BBDBDBBBDBDBB',
  'BBBBLLDLLBBBB',
  'BBBBLLLLLBBBB',
  '.BBBBWLWBBBB.',
  '.BBBBWLWBBBB.',
  '..BBBBBBBBB..',
]

/** The 256-colour codes of the pixels: fur, eyes and nose, teeth, snout. Any other letter is empty. */
const PALETTE: Record<string, number> = { B: 137, D: 235, W: 230, L: 180 }

/** Cells every line of the mascot takes. */
export const MASCOT_WIDTH = 13

/** The lines of the mascot, in colour, each `MASCOT_WIDTH` cells wide. */
export const MASCOT: string[] = PIXELS.flatMap((top, row) => {
  const bottom = PIXELS[row + 1]
  if (row % 2 || !bottom) return []
  const cells = [...top].map((letter, column) => {
    const upper = PALETTE[letter]
    const lower = PALETTE[bottom[column] ?? '']
    if (upper && lower) return `\x1b[38;5;${upper};48;5;${lower}m▀\x1b[0m`
    if (upper) return `\x1b[38;5;${upper}m▀\x1b[0m`
    return lower ? `\x1b[38;5;${lower}m▄\x1b[0m` : ' '
  })
  return [cells.join('')]
})
