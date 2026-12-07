import { STORAGE_KEY } from "../config.js";
import { UserState } from "../models/UserState.js";

export class Storage {
  static load(poem, curriculum, poemEntry) {
    const storageKey = this.keyFor(poem.id);
    let raw = localStorage.getItem(storageKey);
    if (!raw && poem.legacyId) {
      raw = localStorage.getItem(this.keyFor(poem.legacyId));
      if (raw) localStorage.setItem(storageKey, raw);
    }
    if (!raw) {
      this.clearPoemComplete(poemEntry);
      const state = new UserState(poem, curriculum);
      state.poemEntry = poemEntry;
      return state;
    }
    let state;
    try {
      state = UserState.fromJSON(JSON.parse(raw), poem, curriculum);
    } catch (error) {
      console.warn("存档损坏，已重置。", error);
      this.clearPoemComplete(poemEntry);
      state = new UserState(poem, curriculum);
    }
    state.poemEntry = poemEntry;
    if (this.isPoemComplete(poemEntry, state)) this.markPoemComplete(poemEntry);
    else this.clearPoemComplete(poemEntry);
    return state;
  }

  static save(userState) {
    localStorage.setItem(this.keyFor(userState.poemId), JSON.stringify(userState.toJSON()));
    if (this.isPoemComplete(userState.poemEntry, userState)) {
      this.markPoemComplete(userState.poemEntry);
    } else {
      this.clearPoemComplete(userState.poemEntry);
    }
  }

  static keyFor(poemId) {
    return `${STORAGE_KEY}_${poemId}`;
  }

  static isPoemComplete(poemEntry, userState) {
    return Boolean(poemEntry && userState &&
      userState.curriculum.sections.every(({ id }) =>
        userState.sections[id]?.allCompleted === true
      ));
  }

  static markPoemComplete(poemEntry) {
    if (!poemEntry) return;
    localStorage.setItem(this.completionKeyFor(poemEntry), "true");
  }

  static isPoemMarkedComplete(poemEntry) {
    return localStorage.getItem(this.completionKeyFor(poemEntry)) === "true";
  }

  static clearPoemComplete(poemEntry) {
    if (poemEntry) localStorage.removeItem(this.completionKeyFor(poemEntry));
  }

  static completionKeyFor({ level, name }) {
    return `${STORAGE_KEY}_complete_${encodeURIComponent(level)}_${encodeURIComponent(name)}`;
  }
}
