/** Pure music arithmetic. No DOM, no Node. */

export const A4_MIDI = 69;
export const A4_HZ = 440;
export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export function midiToHz(midi: number, a4Hz = A4_HZ): number {
  return a4Hz * Math.pow(2, (midi - A4_MIDI) / 12);
}

export function hzToMidi(hz: number, a4Hz = A4_HZ): number {
  return A4_MIDI + 12 * Math.log2(hz / a4Hz);
}

/** Signed distance from `targetHz` to `hz`, in cents. */
export function centsBetweenHz(hz: number, targetHz: number): number {
  return 1200 * Math.log2(hz / targetHz);
}

export function pitchClass(midi: number): number {
  return ((Math.round(midi) % 12) + 12) % 12;
}

export function midiToName(midi: number): string {
  const m = Math.round(midi);
  return `${NOTE_NAMES[pitchClass(m)]}${Math.floor(m / 12) - 1}`;
}

/** Parse "A4", "C#3", "Bb2" (sharps/flats) to a MIDI number. */
export function nameToMidi(name: string): number {
  const m = /^([A-Ga-g])([#b]?)(-?\d+)$/.exec(name.trim());
  if (!m) throw new Error(`Not a note name: ${JSON.stringify(name)}`);
  const base: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const acc = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0;
  return (Number(m[3]) + 1) * 12 + base[m[1]!.toUpperCase()]! + acc;
}

/** Wrap a cents value into [-600, 600): the distance to the nearest pitch-class-equivalent pitch. */
export function wrapCentsToPitchClass(cents: number): number {
  return ((((cents + 600) % 1200) + 1200) % 1200) - 600;
}
