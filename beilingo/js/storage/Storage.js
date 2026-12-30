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
      this.clearPoemInProgress(poemEntry);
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
      this.clearPoemInProgress(poemEntry);
      state = new UserState(poem, curriculum);
    }
    state.poemEntry = poemEntry;
    this.updatePoemStatus(poemEntry, this.isPoemComplete(poemEntry, state));
    return state;
  }

  static save(userState) {
    localStorage.setItem(this.keyFor(userState.poemId), JSON.stringify(userState.toJSON()));
    this.updatePoemStatus(userState.poemEntry, this.isPoemComplete(userState.poemEntry, userState));
  }

  static keyFor(poemId) {
    return `${STORAGE_KEY}_${poemId}`;
  }

  /** 记录用户当前正在学习的诗（刷新后自动回到该诗的阶段选择界面）。 */
  static getLastPoemEntry() {
    try {
      const raw = localStorage.getItem(`${STORAGE_KEY}_last_poem`);
      if (!raw) return null;
      const entry = JSON.parse(raw);
      if (typeof entry?.level === "string" && typeof entry?.name === "string") return entry;
    } catch { /* 存档损坏时按未记录处理 */ }
    return null;
  }

  static setLastPoemEntry(entry) {
    try {
      if (!entry) localStorage.removeItem(`${STORAGE_KEY}_last_poem`);
      else localStorage.setItem(`${STORAGE_KEY}_last_poem`, JSON.stringify({
        level: entry.level,
        name: entry.name
      }));
    } catch { /* 隐私模式下忽略 */ }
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

  static isPoemMarkedInProgress(poemEntry) {
    return localStorage.getItem(this.inProgressKeyFor(poemEntry)) === "true";
  }

  static markPoemInProgress(poemEntry) {
    if (!poemEntry) return;
    localStorage.setItem(this.inProgressKeyFor(poemEntry), "true");
  }

  static clearPoemInProgress(poemEntry) {
    if (poemEntry) localStorage.removeItem(this.inProgressKeyFor(poemEntry));
  }

  static completionKeyFor({ level, name }) {
    return `${STORAGE_KEY}_complete_${encodeURIComponent(level)}_${encodeURIComponent(name)}`;
  }

  static inProgressKeyFor({ level, name }) {
    return `${STORAGE_KEY}_in_progress_${encodeURIComponent(level)}_${encodeURIComponent(name)}`;
  }

  static updatePoemStatus(poemEntry, isComplete) {
    if (isComplete) {
      this.markPoemComplete(poemEntry);
      this.clearPoemInProgress(poemEntry);
    } else {
      this.clearPoemComplete(poemEntry);
      this.markPoemInProgress(poemEntry);
    }
  }
}
