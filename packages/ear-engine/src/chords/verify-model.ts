/**
 * Fitted decision models for chord verification (logistic regression over `FEATURE_NAMES`).
 * Regenerate with `node packages/bench/dist/src/verify-bench.js fit` (dev split only: synthetic dev guitars + GuitarSet players 00-02).
 */
export interface LogisticPair { accept: number[]; identity: number[] }
export interface VerifyModels { voicing: LogisticPair; pc: LogisticPair }

export const VERIFY_MODELS: VerifyModels = {
  voicing: { accept: [-8.125, 0.317, 1.8, -2.117, 4.293, 13.14, 1.724, -0.506, 0.069, -1.048, 5.919, -4, 0.239, -1.594, -2.569, 2.123, -12.686, -10.009, 0.012, -0.106], identity: [-8.421, 2.776, 0.145, -2.921, 3.778, 13.027, 1.5, -0.056, 1.193, -0.579, 4.678, -3.094, -1.688, -0.441, -1.446, 3.43, -16.126, -3.372, -0.099, -0.799] },
  pc: { accept: [-4.135, 1.496, -1.496, 0, 6.413, -2.776, 1.591, -0.131, -4.506, -1.628, 2.018, 6.256, 0.793, -3.762, -3.925, 8.389, -13.567, -2.856, -0.811, 4.166], identity: [-6.026, 2.533, -2.533, 0, 5.049, 1.653, 1.65, -0.31, -0.321, -1.412, 1.177, 4.176, -0.738, -3.78, -3.421, 10.472, -17.43, -1.839, -0.865, 4.947] },
};
