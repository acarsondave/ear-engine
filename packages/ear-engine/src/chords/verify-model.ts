/**
 * Fitted decision models for chord verification (logistic regression over `FEATURE_NAMES`).
 * `pc`: `node packages/bench/dist/src/verify-bench.js fit` (synthetic dev guitars + all six GuitarSet players).
 * `voicing`: the corpus refit in docs/corpus-m4.md. The command above overwrites it with a synthetic-only fit, so put the corpus one back after.
 */
export interface LogisticPair { accept: number[]; identity: number[] }
export interface VerifyModels { voicing: LogisticPair; pc: LogisticPair }

export const VERIFY_MODELS: VerifyModels = {
  voicing: { accept: [-2.697, 3.343, 2.59, -5.934, 6.764, -7.173, -0.038, 0.672, 1.488, -0.73, 3.041, 0.066, -2.774, -0.453, -1.595, 2.231, 4.086, -3.479, 1.674, 0.872, 4.801, 3.911, -1.33, 9.042, 0.018, -1.339], identity: [0.223, 3.84, 1.735, -5.575, 6.391, -5.624, -0.555, 0.994, 1.454, -0.568, 3.34, -0.462, -5.843, 1.326, -0.497, 3.28, 1.437, -1.513, 1.758, 0.301, -0.226, 7.608, 0.382, 9.321, -0.404, -1.154] },
  pc: { accept: [-1.222, -1.845, 1.845, 0, 3.836, -5.802, 1.432, 0.015, -4.318, -1.032, 2.948, 6.561, -2.553, -2.178, -4.845, 7.731, -6.576, 1.721, -0.912, 0.752, 4.907, 3.884, 0.752, 6.572, 0, 0], identity: [1.438, -0.914, 0.914, 0, 2.346, -2.981, 0.69, -0.274, 0.034, -0.836, 2.127, 2.856, -5.657, -0.923, -3.8, 9.465, -8.116, 1.272, -0.81, 0.588, 1.385, 8.206, 2.64, 7.546, 0, 0] },
};
