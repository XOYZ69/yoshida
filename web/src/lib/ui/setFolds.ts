// Which set groups are folded shut: one memory for the set lists and the
// toolbar's set picker. A key is `<project>|<group>`.
import { Folds } from "./folds.svelte";

export const setFolds = new Folds("sets");
