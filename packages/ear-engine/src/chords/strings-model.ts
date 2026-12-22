/**
 * Fitted string-level models: logistic over STRING_FEATURE_NAMES (wrong note) / EXTRA_FEATURE_NAMES (extra open string), strings.ts.
 * Fitted on corpus TRAINING seeds 101-102 (synth, learner, confusable, drill, anchor + wrong-finger / extra-string augmentation incl. capo 0-7,
 * plus virtual one-fret-off targets on clean strums); seed 103 held out. Regenerate: docs/corpus-m5.md, "Refit".
 */
import type { StringModel } from './strings.js';
export const STRING_MODEL: StringModel = {
  wrong: [4.6378, -40.1834, 63.4637, 259.8947, -0.0, -0.0, -11.4633, -4.3736, 0.2176, 0.0, 0.0, 2.5232, 90.9227, 4.8937, 0.0, -0.0852, -0.1068, -0.0, -0.0, 0.3059, -0.688, -3.0025, 3.0871, -71.4245, -0.3643],
  extra: [-15.4259, -1.6251, 1.6816, -0.3312, 7.4512, 11.7369, 2.0196, 1.686, -0.6066, -0.3872],
  // moved(): fitted on synthetic strums, isolated GuitarSet strums, and GuitarSet strums where all that sounds belongs to the chord (scripts/moved-note).
  // Fitted without that last set and cut at 0.6, it turned down 132 of 470 right chords there. Rates: docs/STRICTNESS-POLICY.md.
  moved: [-3.8421, 1.5992, 7.2878, -0.1152, -0.4843, 3.0232, 0.1835, -0.0484, 3.3937, 0.4681, -2.2692, 1.3999],
  // The same for a note above the chord's top one (Am with the high e at the third fret is Am7), fitted apart: scripts/moved-note/fit.mjs, UP=1 WA=4.
  movedUp: [-2.446, 4.9425, 2.971, 1.4965, 0.8089, 3.7573, 0.1551, 0.4287, 2.8238, 1.839, -6.5571, -4.0285],
};
