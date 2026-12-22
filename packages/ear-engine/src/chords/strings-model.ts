/**
 * Fitted string-level models: logistic over STRING_FEATURE_NAMES (wrong note) / EXTRA_FEATURE_NAMES (extra open string), strings.ts.
 * Fitted on corpus TRAINING seeds 101-102 (synth, learner, confusable, drill, anchor + wrong-finger / extra-string augmentation incl. capo 0-7,
 * plus virtual one-fret-off targets on clean strums); seed 103 held out. Regenerate: HANDOFF-m5.md.
 */
import type { StringModel } from './strings.js';
export const STRING_MODEL: StringModel = {
  wrong: [4.6378, -40.1834, 63.4637, 259.8947, -0.0, -0.0, -11.4633, -4.3736, 0.2176, 0.0, 0.0, 2.5232, 90.9227, 4.8937, 0.0, -0.0852, -0.1068, -0.0, -0.0, 0.3059, -0.688, -3.0025, 3.0871, -71.4245, -0.3643],
  extra: [-15.4259, -1.6251, 1.6816, -0.3312, 7.4512, 11.7369, 2.0196, 1.686, -0.6066, -0.3872],
  // moved(): fitted on synthetic strums (seeds 50001-51080, near neighbours of the nine open chords) plus GuitarSet strums with one expected note
  // shifted 2-3 semitones. Error rates on held-out strums: docs/STRICTNESS-POLICY.md.
  moved: [-2.7699, 1.9877, 3.4697, 0.4561, -1.1946, 2.5461, 0.9074, -0.6346, 4.1806, -0.2501, 0.2892, 0.6727],
};
