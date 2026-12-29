"use strict";

const STORAGE_KEY = "workout-log";
const DATA_VERSION = 1;
const LB_PER_KG = 2.20462;
const STATUS_LABELS = {
  continue: "Continue", increase: "Increase", decrease: "Decrease"
};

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
  const options = { weekday: "long", day: "numeric", month: "long" };
  if (year !== new Date().getFullYear()) options.year = "numeric";
  return new Date(year, month - 1, day).toLocaleDateString(undefined, options);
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

// Days before today that have sets, oldest first.
function pastDays() {
  return Object.keys(state.sessions).filter(date => date < today).sort();
}

// Sets of a day that can be copied: those of exercises that still exist.
function copyableSets(date) {
  return state.sessions[date].filter(set => !getExercise(set.exId).deleted);
}

// Appends independent copies, so editing them never changes the original day.
function copyIntoToday(date) {
  const copies = structuredClone(copyableSets(date));
  const saved = commit(() => {
    state.sessions[today] = [...todaySets(), ...copies];
  });
  if (saved) copies.forEach(set => pending.delete(set.exId));
  return saved;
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

function updateSet(date, index, values) {
  return commit(() => Object.assign(state.sessions[date][index], values));
}

// A day without sets is removed.
function deleteSet(date, index) {
  return commit(() => {
    state.sessions[date].splice(index, 1);
    if (state.sessions[date].length === 0) delete state.sessions[date];
  });
}

// Changes the name, status or note of an exercise.
function updateExercise(exId, values) {
  if (state.exercises[exId]) {
    return commit(() => Object.assign(state.exercises[exId], values));
  }
  Object.assign(pending.get(exId), values); // not stored yet
  return true;
}

// A stored exercise is only marked as deleted, so its sets keep their name.
function deleteExercise(exId) {
  const done = !state.exercises[exId] ||
    commit(() => { state.exercises[exId].deleted = true; });
  if (done) pending.delete(exId);
  return done;
}

// Changes only how loads are shown. Stored sets keep their load and unit.
function setUnit(unit) {
  return commit(() => { state.settings.unit = unit; });
}

// The load of a weight set in the chosen unit. A converted load is rounded to
// 1 decimal; one already in that unit is returned exactly as stored.
function displayLoad(set) {
  const unit = state.settings.unit;
  if (set.unit === unit) return set.load;
  const load = unit === "lb" ? set.load * LB_PER_KG : set.load / LB_PER_KG;
  return Math.round(load * 10) / 10;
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

function select(labels, value) {
  const node = el("select", {}, ...Object.entries(labels).map(([key, label]) =>
    el("option", { value: key }, label)));
  node.value = value;
  return node;
}

function numberInput(inputMode, value) {
  return el("input", { type: "text", inputMode, value, autocomplete: "off" });
}

function show(name, params) {
  view = { name, ...params };
  render();
  window.scrollTo(0, 0);
}

function render() {
  const screens = {
    today: todayScreen,
    history: historyScreen,
    settings: settingsScreen,
    addExercise: addExerciseScreen,
    editExercise: editExerciseScreen,
    addSet: addSetScreen,
    editSet: editSetScreen
  };
  document.getElementById("screen").replaceChildren(...screens[view.name]());
  renderTabs();
}

// Tabs are hidden while a form is open.
function renderTabs() {
  const tabs = [
    ["today", "Today"], ["history", "History"], ["settings", "Settings"]
  ];
  const nav = document.getElementById("tabs");
  nav.hidden = !tabs.some(([name]) => name === view.name);
  nav.replaceChildren(...tabs.map(([name, label]) => {
    const tab = button(label, () => show(name));
    if (name === view.name) tab.setAttribute("aria-current", "page");
    return tab;
  }));
}

// Shows the main screen that a day belongs to.
function showDay(date) {
  if (date === today) show("today");
  else show("history", { date });
}

function describeSet(set) {
  return "seconds" in set
    ? `${set.seconds} s`
    : `${displayLoad(set)} ${state.settings.unit} × ${set.reps}`;
}

// The sets of one exercise on one day. Tap a set to edit it.
function setList(date, exId) {
  const rows = (state.sessions[date] || []).flatMap((set, index) =>
    set.exId !== exId ? [] : [
      el("li", {}, button(describeSet(set),
        () => show("editSet", { date, index }), "row"))
    ]);
  return el("ol", {}, ...rows);
}

function todayScreen() {
  const sections = todayExerciseIds().map(exId => {
    const exercise = getExercise(exId);
    const list = setList(today, exId);
    if (exercise.deleted) {
      return el("section", {}, el("h2", {}, exercise.name), list);
    }
    const note = exercise.note
      ? [el("p", { className: "note" }, exercise.note)] : [];
    return el("section", {},
      el("h2", {}, button(exercise.name,
        () => show("editExercise", { exId }), "row")),
      el("p", { className: "status" },
        `Status: ${STATUS_LABELS[exercise.status]}`),
      ...note,
      list,
      button("Add set", () => show("addSet", { exId })));
  });
  return [
    el("h1", {}, formatDate(today)),
    ...sections,
    button("Add exercise", () => show("addExercise"), "primary")
  ];
}

function historyScreen() {
  const days = pastDays();
  if (days.length === 0) {
    return [el("h1", {}, "History"), el("p", {}, "No past days with sets yet.")];
  }

  // Without a date, or if that day is gone, show the closest earlier day.
  const wanted = view.date || today;
  const position = Math.max(0, days.findLastIndex(date => date <= wanted));
  const date = days[position];

  const step = (label, target) => {
    const node = button(label, () => show("history", { date: target }));
    node.disabled = !target;
    return node;
  };

  const exIds = [...new Set(state.sessions[date].map(set => set.exId))];
  const sections = exIds.map(exId => el("section", {},
    el("h2", {}, getExercise(exId).name),
    setList(date, exId)));

  const copy = () => {
    const question = "Today already has sets. Add these to them?";
    if (todaySets().length > 0 && !confirm(question)) return;
    if (copyIntoToday(date)) show("today");
  };

  return [
    el("h1", {}, formatDate(date)),
    el("div", { className: "pair" },
      step("Previous day", days[position - 1]),
      step("Next day", days[position + 1])),
    ...sections,
    copyableSets(date).length > 0
      ? button("Copy into today", copy, "primary")
      : el("p", {}, "Nothing to copy: these exercises were deleted.")
  ];
}

function settingsScreen() {
  const unit = select({ kg: "Kilograms (kg)", lb: "Pounds (lb)" },
    state.settings.unit);
  unit.onchange = () => {
    if (!setUnit(unit.value)) unit.value = state.settings.unit;
  };
  return [el("h1", {}, "Settings"), field("Weight unit", unit)];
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
  const type = select({ weight: "Weight and reps", time: "Time" }, "weight");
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

function editExerciseScreen() {
  const { exId } = view;
  const exercise = getExercise(exId);
  const name = el("input", {
    type: "text", value: exercise.name, autocomplete: "off"
  });
  const status = select(STATUS_LABELS, exercise.status);
  const note = el("textarea", { value: exercise.note, rows: 3 });
  const message = el("p", { className: "message", role: "alert" });

  const form = el("form", {
    onsubmit: event => {
      event.preventDefault();
      const values = {
        name: name.value.trim(), status: status.value, note: note.value.trim()
      };
      message.textContent = values.name ? "" : "Enter a name.";
      if (values.name && updateExercise(exId, values)) show("today");
    }
  },
    field("Name", name),
    field("Status", status),
    field("Note", note),
    message,
    el("button", { type: "submit", className: "primary" }, "Save"));

  const remove = () => {
    const question = `Delete "${exercise.name}"? This cannot be undone. ` +
      "Sets already logged are kept.";
    if (confirm(question) && deleteExercise(exId)) show("today");
  };

  return [
    el("h1", {}, "Edit exercise"),
    form,
    button("Cancel", () => show("today")),
    button("Delete exercise", remove, "danger")
  ];
}

function addSetScreen() {
  const { exId } = view;
  return [
    el("h1", {}, getExercise(exId).name),
    setForm(getExercise(exId).type, previousSet(exId),
      values => addSet(exId, values), () => show("today")),
    button("Cancel", () => show("today"))
  ];
}

function editSetScreen() {
  const { date, index } = view;
  const set = state.sessions[date][index];
  const exercise = getExercise(set.exId);

  // If the weight shown was not changed, the stored load and unit are kept, so
  // rounding a converted load never alters them.
  const save = values => {
    const { load, unit, ...others } = values;
    const keepLoad = exercise.type === "weight" && load === displayLoad(set);
    return updateSet(date, index, keepLoad ? others : values);
  };

  const remove = () => {
    const question = `Delete this set (${describeSet(set)})? ` +
      "This cannot be undone.";
    if (confirm(question) && deleteSet(date, index)) showDay(date);
  };

  return [
    el("h1", {}, exercise.name),
    setForm(exercise.type, set, save, () => showDay(date)),
    button("Cancel", () => showDay(date)),
    button("Delete set", remove, "danger")
  ];
}

// Form for one set, filled from initial (a set or null), with the weight in the
// chosen unit. onSave receives the checked values and returns true if they were
// stored; then onDone runs.
function setForm(type, initial, onSave, onDone) {
  const unit = state.settings.unit;
  const message = el("p", { className: "message", role: "alert" });

  let fields, read;
  if (type === "time") {
    const seconds = numberInput("numeric", initial ? initial.seconds : "");
    fields = [field("Seconds", seconds)];
    read = () => {
      const value = parseCount(seconds.value);
      if (value === null) return { error: "Seconds must be a whole number above 0." };
      return { seconds: value };
    };
  } else {
    const load = numberInput("decimal", initial ? displayLoad(initial) : "");
    const reps = numberInput("numeric", initial ? initial.reps : "");
    fields = [field(`Weight (${unit})`, load), field("Reps", reps)];
    read = () => {
      const loadValue = parseLoad(load.value);
      const repsValue = parseCount(reps.value);
      if (loadValue === null) return { error: "Weight must be a number, 0 or more." };
      if (repsValue === null) return { error: "Reps must be a whole number above 0." };
      return { reps: repsValue, load: loadValue, unit };
    };
  }

  return el("form", {
    onsubmit: event => {
      event.preventDefault();
      const values = read();
      message.textContent = values.error || "";
      if (values.error) return;
      if (onSave(values)) onDone();
    }
  },
    ...fields,
    message,
    el("button", { type: "submit", className: "primary" }, "Save"));
}

// ---- Start ----

// The app can stay open overnight, so recheck the date when it returns.
// An open form is left alone so typed values are not lost.
document.addEventListener("visibilitychange", () => {
  if (document.hidden || today === todayKey()) return;
  today = todayKey();
  if (view.name === "today" || view.name === "history") render();
});

load();
render();
