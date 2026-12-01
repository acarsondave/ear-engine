/**
 * Fitted decision models for chord verification (logistic regression over `FEATURE_NAMES`).
 * Regenerate with `node packages/bench/dist/src/verify-bench.js fit` (synthetic dev guitars + all six GuitarSet players).
 */
export interface LogisticPair { accept: number[]; identity: number[] }
export interface VerifyModels { voicing: LogisticPair; pc: LogisticPair }

export const VERIFY_MODELS: VerifyModels = {
  voicing: { accept: [-11.049, -1.013, 2.806, -1.793, 4.195, 3.28, 0.847, -0.664, -0.583, -0.837, 6.745, -2.45, 1.268, -3.681, -3.343, 2.949, -5.291, -3.068, 0.703, 1.502, 9.018, 5.792, -0.034, 1.729], identity: [-9.083, 1.11, 2.876, -3.987, 3.976, 4.624, 1.09, -0.382, 0.688, -0.127, 4.776, -0.738, -2.861, -2.577, -2.267, 4.829, -6.785, -1.009, 1.137, 0.539, 5.766, 10.618, 1.204, 1.922] },
  pc: { accept: [-1.222, -1.845, 1.845, 0, 3.836, -5.802, 1.432, 0.015, -4.318, -1.032, 2.948, 6.561, -2.553, -2.178, -4.845, 7.731, -6.576, 1.721, -0.912, 0.752, 4.907, 3.884, 0.752, 6.572], identity: [1.438, -0.914, 0.914, 0, 2.346, -2.981, 0.69, -0.274, 0.034, -0.836, 2.127, 2.856, -5.657, -0.923, -3.8, 9.465, -8.116, 1.272, -0.81, 0.588, 1.385, 8.206, 2.64, 7.546] },
};
