"use strict";

const STORAGE_KEY = "workout-log";
const DATA_VERSION = 1;

let state = emptyState();

// True when stored data exists but could not be read. While true, save()
// refuses to write, so the unreadable data is never overwritten.
let loadFailed = false;

function emptyState() {
  return {
    version: DATA_VERSION,
    settings: { unit: "kg" },
    exercises: {},
    sessions: {}
  };
}

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function showError(message) {
  const el = document.getElementById("error");
  el.textContent = message;
  el.hidden = false;
}

function clearError() {
  document.getElementById("error").hidden = true;
}

// Reads stored data into state. Never writes to storage.
function load() {
  try {
    const text = localStorage.getItem(STORAGE_KEY);
    if (text === null) {
      state = emptyState(); // first run
    } else {
      const data = JSON.parse(text);
      if (!isObject(data) || data.version !== DATA_VERSION ||
          !isObject(data.settings) || !isObject(data.exercises) ||
          !isObject(data.sessions)) {
        throw new Error("Unknown data format or version");
      }
      state = data;
    }
    loadFailed = false;
    return true;
  } catch (err) {
    console.error("load failed:", err);
    loadFailed = true;
    showError("Your saved data could not be read. It has not been changed, " +
              "and nothing new will be saved.");
    return false;
  }
}

// Writes state to storage. Returns true only if the write succeeded.
function save() {
  if (loadFailed) {
    showError("Not saved: your existing data could not be read, " +
              "so it was left unchanged.");
    return false;
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    clearError();
    return true;
  } catch (err) {
    console.error("save failed:", err);
    showError("Not saved: your last change could not be stored on this device.");
    return false;
  }
}

// Applies a change to state and saves it. If the save fails the change is
// undone, so the screen never shows something that was not stored.
function commit(change) {
  const before = structuredClone(state);
  change();
  if (save()) return true;
  state = before;
  return false;
}

// ---- Dates ----

function todayKey() {
  const d = new Date();
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatDate(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined, {
    weekday: "long", day: "numeric", month: "long"
  });
}

// ---- Exercises and sets ----

let today = todayKey();
let view = { name: "today" };

// Exercises added to Today that have no set yet: exId -> exercise.
// Kept in memory only. They are stored together with their first set.
const pending = new Map();

function getExercise(exId) {
  return state.exercises[exId] || pending.get(exId);
}

function newExerciseId() {
  const used = [...Object.keys(state.exercises), ...pending.keys()]
    .map(id => Number(id.slice(1)) || 0);
  return "e" + (Math.max(0, ...used) + 1);
}

function todaySets() {
  return state.sessions[today] || [];
}

function todayExerciseIds() {
  return [...new Set([...todaySets().map(set => set.exId), ...pending.keys()])];
}

// Most recent set of an exercise, on any day.
function previousSet(exId) {
  for (const date of Object.keys(state.sessions).sort().reverse()) {
    const set = state.sessions[date].findLast(s => s.exId === exId);
    if (set) return set;
  }
  return null;
}

function addSet(exId, values) {
  const saved = commit(() => {
    if (!state.exercises[exId]) state.exercises[exId] = pending.get(exId);
    if (!state.sessions[today]) state.sessions[today] = [];
    state.sessions[today].push({ exId, ...values });
  });
  if (saved) pending.delete(exId);
  return saved;
}

// Whole number above 0, or null.
function parseCount(text) {
  const value = /^\d+$/.test(text.trim()) ? Number(text) : 0;
  return value > 0 && Number.isSafeInteger(value) ? value : null;
}

// Number of 0 or more, with "." or "," as decimal separator, or null.
function parseLoad(text) {
  const clean = text.trim().replace(",", ".");
  if (!/^(\d+\.?\d*|\.\d+)$/.test(clean)) return null;
  const value = Number(clean);
  return Number.isFinite(value) ? value : null;
}

// ---- Rendering ----

// Creates an element. Strings in children become text, never HTML.
function el(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function button(text, onclick, className = "") {
  return el("button", { type: "button", className, onclick }, text);
}

function field(label, input) {
  return el("label", { className: "field" }, label, input);
}

function numberInput(inputMode, value) {
  return el("input", { type: "text", inputMode, value, autocomplete: "off" });
}

function show(name, exId) {
  view = { name, exId };
  render();
  window.scrollTo(0, 0);
}

function render() {
  const screens = {
    today: todayScreen,
    addExercise: addExerciseScreen,
    addSet: addSetScreen
  };
  document.getElementById("screen").replaceChildren(...screens[view.name]());
}

function describeSet(set) {
  return "seconds" in set
    ? `${set.seconds} s`
    : `${set.load} ${set.unit} × ${set.reps}`;
}

function todayScreen() {
  const sections = todayExerciseIds().map(exId => {
    const sets = todaySets().filter(set => set.exId === exId);
    return el("section", {},
      el("h2", {}, getExercise(exId).name),
      el("ol", {}, ...sets.map(set => el("li", {}, describeSet(set)))),
      button("Add set", () => show("addSet", exId)));
  });
  return [
    el("h1", {}, formatDate(today)),
    ...sections,
    button("Add exercise", () => show("addExercise"), "primary")
  ];
}

function addExerciseScreen() {
  const shown = todayExerciseIds();
  const existing = Object.entries(state.exercises)
    .filter(([exId, ex]) => !ex.deleted && !shown.includes(exId))
    .sort(([, a], [, b]) => a.name.localeCompare(b.name));

  const pick = (exId, exercise) => {
    pending.set(exId, exercise);
    show("today");
  };

  const name = el("input", { type: "text", autocomplete: "off" });
  const type = el("select", {},
    el("option", { value: "weight" }, "Weight and reps"),
    el("option", { value: "time" }, "Time"));
  const message = el("p", { className: "message", role: "alert" });

  const form = el("form", {
    onsubmit: event => {
      event.preventDefault();
      if (!name.value.trim()) {
        message.textContent = "Enter a name.";
        return;
      }
      pick(newExerciseId(), {
        name: name.value.trim(), type: type.value,
        status: "continue", note: "", deleted: false
      });
    }
  },
    field("Name", name),
    field("Type (cannot be changed later)", type),
    message,
    el("button", { type: "submit", className: "primary" }, "Create"));

  const list = existing.length === 0 ? [] : [
    el("h2", {}, "Pick an exercise"),
    el("div", { className: "list" }, ...existing.map(([exId, exercise]) =>
      button(exercise.name, () => pick(exId, exercise))))
  ];

  return [
    el("h1", {}, "Add exercise"),
    ...list,
    el("h2", {}, "New exercise"),
    form,
    button("Cancel", () => show("today"))
  ];
}

function addSetScreen() {
  const { exId } = view;
  const exercise = getExercise(exId);
  const previous = previousSet(exId);
  const unit = state.settings.unit;
  const message = el("p", { className: "message", role: "alert" });

  let fields, read;
  if (exercise.type === "time") {
    const seconds = numberInput("numeric", previous ? previous.seconds : "");
    fields = [field("Seconds", seconds)];
    read = () => {
      const value = parseCount(seconds.value);
      if (value === null) return { error: "Seconds must be a whole number above 0." };
      return { seconds: value };
    };
  } else {
    const load = numberInput("decimal", previous ? previous.load : "");
    const reps = numberInput("numeric", previous ? previous.reps : "");
    fields = [field(`Weight (${unit})`, load), field("Reps", reps)];
    read = () => {
      const loadValue = parseLoad(load.value);
      const repsValue = parseCount(reps.value);
      if (loadValue === null) return { error: "Weight must be a number, 0 or more." };
      if (repsValue === null) return { error: "Reps must be a whole number above 0." };
      return { reps: repsValue, load: loadValue, unit };
    };
  }

  const form = el("form", {
    onsubmit: event => {
      event.preventDefault();
      const values = read();
      message.textContent = values.error || "";
      if (values.error) return;
      if (addSet(exId, values)) show("today");
    }
  },
    ...fields,
    message,
    el("button", { type: "submit", className: "primary" }, "Save"));

  return [
    el("h1", {}, exercise.name),
    form,
    button("Cancel", () => show("today"))
  ];
}

// ---- Start ----

// The app can stay open overnight, so recheck the date when it returns.
// An open form is left alone so typed values are not lost.
document.addEventListener("visibilitychange", () => {
  if (document.hidden || today === todayKey()) return;
  today = todayKey();
  if (view.name === "today") render();
});

load();
render();
