"use strict";

const STORAGE_KEY = "workout-log";
const DATA_VERSION = 1;
const LB_PER_KG = 2.20462;
const STATUS_LABELS = {
  continue: "Continue", increase: "Increase", decrease: "Decrease"
};

let state = emptyState();

// True when stored data exists but could not be read. While true, save()
// refuses to write, so the unreadable data is not overwritten. Only a backup
// import that the user confirmed may replace it.
let loadFailed = false;

function emptyState() {
  return {
    version: DATA_VERSION,
    settings: { unit: "kg" },
    exercises: {},
    sessions: {},
    completed: {}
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
      // Data from before exercises could be completed has no such list.
      if (isObject(data) && !("completed" in data)) data.completed = {};
      if (!isObject(data) || data.version !== DATA_VERSION ||
          !isObject(data.settings) || !isObject(data.exercises) ||
          !isObject(data.sessions) || !isObject(data.completed)) {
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
              "and nothing new will be saved. If you have a backup, you can " +
              "import it in Settings.");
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
  return dateKey(new Date());
}

function dateKey(d) {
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

// Completed exercises whose sets are shown in Today. The others are collapsed.
const opened = new Set();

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

// Unfinished exercises first: those without a set, last added on top, then the
// others in the order of their first set, as in History. After them the completed
// ones, last completed on top, then those deleted by older versions.
function todayExerciseIds() {
  const withSets = [...new Set(todaySets().map(set => set.exId))];
  const deleted = withSets.filter(exId => getExercise(exId).deleted);
  const completed = (state.completed[today] || [])
    .filter(exId => !deleted.includes(exId));
  const unfinished = [...[...pending.keys()].toReversed(), ...withSets]
    .filter(exId => !deleted.includes(exId) && !completed.includes(exId));
  return [...unfinished, ...completed.toReversed(), ...deleted.toReversed()];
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
// Exercises that get new sets are not complete any more.
function copyIntoToday(date) {
  const copies = structuredClone(copyableSets(date));
  const saved = commit(() => {
    state.sessions[today] = [...todaySets(), ...copies];
    copies.forEach(set => unmarkComplete(today, set.exId));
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

// A day without sets is removed. An exercise without sets cannot be complete.
function deleteSet(date, index) {
  return commit(() => {
    const [{ exId }] = state.sessions[date].splice(index, 1);
    if (!state.sessions[date].some(set => set.exId === exId)) {
      unmarkComplete(date, exId);
    }
    if (state.sessions[date].length === 0) delete state.sessions[date];
  });
}

function isComplete(date, exId) {
  return (state.completed[date] || []).includes(exId);
}

// Only changes state, so call it inside commit().
function unmarkComplete(date, exId) {
  if (!isComplete(date, exId)) return;
  const others = state.completed[date].filter(id => id !== exId);
  if (others.length > 0) state.completed[date] = others;
  else delete state.completed[date];
}

// Marks an exercise as complete on one day, or not. The last one is at the end.
function setComplete(date, exId, complete, values = {}) {
  const saved = commit(() => {
    unmarkComplete(date, exId);
    if (complete) {
      state.completed[date] = [...(state.completed[date] || []), exId];
    }
    Object.assign(state.exercises[exId], values); // status and note
  });
  if (saved) opened.delete(exId);
  return saved;
}

// Stores an exercise without a set, so it can be picked later.
function addExercise(exercise) {
  const exId = newExerciseId();
  return commit(() => { state.exercises[exId] = exercise; });
}

// Exercises that can be picked, as [exId, exercise], sorted by name.
function availableExercises() {
  return Object.entries(state.exercises)
    .filter(([, exercise]) => !exercise.deleted)
    .sort(([, a], [, b]) => a.name.localeCompare(b.name));
}

// Changes the name, status or note of an exercise.
function updateExercise(exId, values) {
  if (state.exercises[exId]) {
    return commit(() => Object.assign(state.exercises[exId], values));
  }
  Object.assign(pending.get(exId), values); // not stored yet
  return true;
}

// How many sets an exercise has in total, and on how many days.
function countSets(exId) {
  const counts = Object.values(state.sessions)
    .map(sets => sets.filter(set => set.exId === exId).length)
    .filter(count => count > 0);
  return { sets: counts.reduce((sum, n) => sum + n, 0), days: counts.length };
}

// Removes an exercise and all its sets for good. Days left without sets are
// removed. Older versions only set deleted: true and kept the sets, so stored
// data and backups can still hold such exercises.
function deleteExercise(exId) {
  const done = !state.exercises[exId] || commit(() => {
    delete state.exercises[exId];
    for (const [date, sets] of Object.entries(state.sessions)) {
      const kept = sets.filter(set => set.exId !== exId);
      if (kept.length > 0) state.sessions[date] = kept;
      else delete state.sessions[date];
    }
    Object.keys(state.completed).forEach(date => unmarkComplete(date, exId));
  });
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

// ---- Export and import ----

function backupText() {
  return JSON.stringify(
    { ...state, exportedAt: new Date().toISOString() }, null, 2);
}

// A name starting with = + - @ gets a leading ' so that a spreadsheet does not
// run it as a formula.
function csvName(name) {
  return /^[=+\-@]/.test(name) ? "'" + name : name;
}

function csvField(value) {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

// One row per set, oldest day first, with loads and units as stored.
function csvText() {
  const rows = [
    ["date", "exercise", "type", "set", "reps", "load", "unit", "seconds"]
  ];
  for (const date of Object.keys(state.sessions).sort()) {
    const counts = {};
    for (const set of state.sessions[date]) {
      const { name, type } = state.exercises[set.exId];
      counts[set.exId] = (counts[set.exId] || 0) + 1;
      rows.push([date, csvName(name), type, counts[set.exId],
        set.reps ?? "", set.load ?? "", set.unit ?? "", set.seconds ?? ""]);
    }
  }
  return rows.map(row => row.map(csvField).join(",") + "\r\n").join("");
}

// Opens the share sheet, or downloads the file where sharing is not possible.
async function exportFile(name, type, text) {
  const file = new File([text], name, { type });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (err) {
      // Closed by the user, or a share sheet is already open.
      if (err.name === "AbortError" || err.name === "InvalidStateError") return;
      console.error("share failed:", err);
    }
  }
  const url = URL.createObjectURL(file);
  el("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function isDateKey(key) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const [year, month, day] = key.split("-").map(Number);
  const date = new Date(2000, 0, 1);
  date.setFullYear(year, month - 1, day);
  return date.getMonth() === month - 1 && date.getDate() === day;
}

// Checks every part of a backup and returns it as a new state, holding only
// the known fields. Throws an Error with a readable reason if anything is wrong.
function parseBackup(text) {
  const check = (valid, reason) => { if (!valid) throw new Error(reason); };
  const isCount = value => Number.isSafeInteger(value) && value > 0;
  const isUnit = value => value === "kg" || value === "lb";

  let data = null;
  try { data = JSON.parse(text); } catch { /* reported by the next check */ }
  check(isObject(data), "It is not a backup file.");
  check(data.version === DATA_VERSION, "Its version is unknown.");
  check(isObject(data.settings) && isUnit(data.settings.unit),
    "Its settings are not valid.");
  check(isObject(data.exercises) && isObject(data.sessions),
    "Exercises or sets are missing.");

  const result = emptyState();
  result.settings.unit = data.settings.unit;

  for (const [exId, exercise] of Object.entries(data.exercises)) {
    check(/^e[1-9]\d{0,14}$/.test(exId) && isObject(exercise),
      `Exercise "${exId}" is not valid.`);
    const { name, type, status, note, deleted } = exercise;
    check(typeof name === "string" && name.trim() !== "" &&
      (type === "weight" || type === "time") &&
      typeof status === "string" && Object.hasOwn(STATUS_LABELS, status) &&
      typeof note === "string" && typeof deleted === "boolean",
      `Exercise "${exId}" is not valid.`);
    result.exercises[exId] = { name, type, status, note, deleted };
  }

  for (const [date, sets] of Object.entries(data.sessions)) {
    check(isDateKey(date), `"${date}" is not a valid date.`);
    check(Array.isArray(sets) && sets.length > 0,
      `The sets of ${date} are not valid.`);
    result.sessions[date] = sets.map((set, index) => {
      const reason = `Set ${index + 1} of ${date} is not valid.`;
      check(isObject(set) && typeof set.exId === "string" &&
        Object.hasOwn(result.exercises, set.exId), reason);
      const { exId, reps, load, unit, seconds } = set;
      if (result.exercises[exId].type === "time") {
        check(isCount(seconds) && !("reps" in set) && !("load" in set) &&
          !("unit" in set), reason);
        return { exId, seconds };
      }
      check(isCount(reps) && Number.isFinite(load) && load >= 0 &&
        isUnit(unit) && !("seconds" in set), reason);
      return { exId, reps, load, unit };
    });
  }

  // Missing in backups made before exercises could be completed.
  const completed = "completed" in data ? data.completed : {};
  check(isObject(completed), "Its completed exercises are not valid.");
  for (const [date, exIds] of Object.entries(completed)) {
    const reason = `The completed exercises of ${date} are not valid.`;
    check(isDateKey(date) && Object.hasOwn(result.sessions, date) &&
      Array.isArray(exIds) && exIds.length > 0 &&
      new Set(exIds).size === exIds.length, reason);
    check(exIds.every(exId =>
      result.sessions[date].some(set => set.exId === exId)), reason);
    result.completed[date] = [...exIds];
  }
  return result;
}

// Also replaces stored data that could not be read, so ask the user first.
function replaceAllData(data) {
  const wasUnreadable = loadFailed;
  loadFailed = false;
  const saved = commit(() => { state = data; });
  if (saved) {
    pending.clear();
    opened.clear();
  } else {
    loadFailed = wasUnreadable;
  }
  return saved;
}

// ---- Chart data ----

// The same day some months earlier, or the last day of that month if shorter.
function monthsBefore(key, months) {
  const [year, month, day] = key.split("-").map(Number);
  const first = new Date(year, month - 1 - months, 1);
  const length = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return dateKey(new Date(first.getFullYear(), first.getMonth(),
    Math.min(day, length)));
}

// One { date, value } per day with sets of the exercise, oldest first, up to
// today. metric is "max" or "total"; months is null for all days. Loads are
// converted first, so the values match the sets as shown.
function chartPoints(exId, metric, months) {
  const start = months === null ? "" : monthsBefore(today, months);
  const points = [];
  for (const date of Object.keys(state.sessions).sort()) {
    if (date < start || date > today) continue;
    const sets = state.sessions[date].filter(set => set.exId === exId);
    if (sets.length === 0) continue;
    const values = sets.map(set => {
      if ("seconds" in set) return set.seconds;
      return metric === "max" ? displayLoad(set) : set.reps * displayLoad(set);
    });
    const value = metric === "max"
      ? Math.max(...values)
      : Number(values.reduce((sum, v) => sum + v, 0).toFixed(2));
    points.push({ date, value });
  }
  return points;
}

// 2 to 6 round axis values, the outer ones enclosing all given values.
function axisTicks(values) {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const rough = (high - low || high / 5 || 3) / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = power * [1, 2, 5, 10].find(n => n * power >= rough);
  let from = Math.floor(low / step);
  let to = Math.ceil(high / step);
  if (from === to) {
    from = Math.max(0, from - 1);
    to += 1;
  }
  const ticks = [];
  for (let i = from; i <= to; i++) ticks.push(Number((i * step).toPrecision(12)));
  return ticks;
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
    exercises: exercisesScreen,
    addExercise: addExerciseScreen,
    editExercise: editExerciseScreen,
    completeExercise: completeExerciseScreen,
    chart: chartScreen,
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
  else show("history", { date, expanded: view.expanded });
}

function describeSet(set) {
  return "seconds" in set
    ? `${set.seconds} s`
    : `${displayLoad(set)} ${state.settings.unit} × ${set.reps}`;
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

// The sets of one exercise on one day. Tap a set to edit it.
function setList(date, exId) {
  const rows = (state.sessions[date] || []).flatMap((set, index) =>
    set.exId !== exId ? [] : [
      el("li", {}, button(describeSet(set),
        () => show("editSet", { date, index, expanded: view.expanded }), "row"))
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
    const complete = isComplete(today, exId);
    if (complete && !opened.has(exId)) {
      return el("section", {}, completedHeading(exId));
    }

    const edit = () => show("editExercise", { exId });
    const add = button("Add set", () => show("addSet", { exId }));
    const pair = (...buttons) => el("div", { className: "pair" }, ...buttons);
    const note = exercise.note
      ? [el("p", { className: "note" }, exercise.note)] : [];

    let actions = [add];
    if (complete) {
      actions = [
        pair(add, button("Edit exercise", edit)),
        button("Not complete", () => {
          if (setComplete(today, exId, false)) render();
        })
      ];
    } else if (todaySets().some(set => set.exId === exId)) {
      const ask = () => show("completeExercise", { exId, date: today });
      actions = [pair(add, button("Complete", ask))];
    }

    return el("section", {},
      complete
        ? completedHeading(exId)
        : el("h2", {}, button(exercise.name, edit, "row")),
      el("p", { className: "status" },
        `Status: ${STATUS_LABELS[exercise.status]}`),
      ...note,
      list,
      ...actions);
  });
  return [
    el("h1", {}, formatDate(today)),
    ...sections,
    button("Add exercise", () => show("addExercise"), "primary")
  ];
}

function completedHeading(exId) {
  return collapsibleHeading(`✓ ${getExercise(exId).name}`, today, exId, opened);
}

// A title and the number of sets of an exercise on one day. Tapping it adds the
// exercise to `expanded` or removes it, which shows or hides the rest.
function collapsibleHeading(title, date, exId, expanded) {
  const count = state.sessions[date].filter(set => set.exId === exId).length;
  const node = button("", () => {
    if (!expanded.delete(exId)) expanded.add(exId);
    render();
  }, "row collapsible");
  node.append(
    el("span", {}, title),
    el("span", { className: "count" }, plural(count, "set")));
  node.setAttribute("aria-expanded", String(expanded.has(exId)));
  return el("h2", {}, node);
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

  // Kept in the view, so another day starts collapsed but editing a set does not
  // collapse this one.
  view.expanded ||= new Set();

  const step = (arrow, label, target) => {
    const node = button(arrow, () => show("history", { date: target }), "arrow");
    node.setAttribute("aria-label", label);
    node.disabled = !target;
    return node;
  };

  const exIds = [...new Set(state.sessions[date].map(set => set.exId))];
  const sections = exIds.map(exId => el("section", {},
    collapsibleHeading(getExercise(exId).name, date, exId, view.expanded),
    ...(view.expanded.has(exId) ? [setList(date, exId)] : [])));

  const copy = () => {
    const question = "Today already has sets. Add these to them?";
    if (todaySets().length > 0 && !confirm(question)) return;
    if (copyIntoToday(date)) show("today");
  };

  return [
    el("div", { className: "day" },
      step("‹", "Previous day", days[position - 1]),
      el("h1", {}, formatDate(date)),
      step("›", "Next day", days[position + 1])),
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

  const message = el("p", { className: "message", role: "alert" });

  // Without readable data an export would be an empty file that looks valid.
  const exportAs = (name, type, makeText) => {
    message.textContent = loadFailed
      ? "Not exported: your saved data could not be read." : "";
    if (!loadFailed) exportFile(name, type, makeText());
  };

  const importFrom = async file => {
    message.textContent = "";
    let data;
    try {
      data = parseBackup(await file.text());
    } catch (err) {
      message.textContent = `Not imported, nothing was changed. ${err.message}`;
      return;
    }
    const describe = ({ exercises, sessions }) => {
      const kept = Object.values(exercises).filter(ex => !ex.deleted).length;
      return `Exercises: ${kept}, days with sets: ${Object.keys(sessions).length}`;
    };
    const current = loadFailed
      ? "Data that could not be read. It will be lost for good."
      : describe(state);
    const question = "Replace all data on this device with this backup? " +
      "This cannot be undone.\n\n" +
      `On this device:\n${current}\n\nIn the backup:\n${describe(data)}`;
    if (confirm(question) && replaceAllData(data)) {
      show("settings", { notice: "Backup imported." });
    }
  };

  const picker = el("input", {
    type: "file", accept: ".json,application/json", hidden: true,
    onchange: () => {
      const file = picker.files[0];
      if (file) importFrom(file);
      picker.value = ""; // so the same file can be picked again
    }
  });

  return [
    el("h1", {}, "Settings"),
    field("Weight unit", unit),
    el("section", { className: "actions" },
      el("h2", {}, "Exercises"),
      button("Manage exercises", () => show("exercises"))),
    el("section", { className: "actions" },
      el("h2", {}, "Backup"),
      button("Export backup", () => exportAs(
        `workout-backup-${todayKey()}.json`, "application/json", backupText)),
      button("Import backup", () => picker.click()),
      picker),
    el("section", { className: "actions" },
      el("h2", {}, "Spreadsheet"),
      button("Export CSV", () => exportAs(
        `workout-sets-${todayKey()}.csv`, "text/csv", csvText))),
    message,
    el("p", { role: "status" }, view.notice || "")
  ];
}

// Inputs for a new exercise. read() returns the exercise, or { error }.
function exerciseFields() {
  const name = el("input", { type: "text", autocomplete: "off" });
  const type = select({ weight: "Weight and reps", time: "Time" }, "weight");
  const read = () => name.value.trim()
    ? {
      name: name.value.trim(), type: type.value,
      status: "continue", note: "", deleted: false
    }
    : { error: "Enter a name." };
  const nodes = [
    field("Name", name), field("Type (cannot be changed later)", type)
  ];
  return { nodes, type, read };
}

// All exercises, to add, rename or delete them without logging a set.
function exercisesScreen() {
  const { nodes, read } = exerciseFields();
  const message = el("p", { className: "message", role: "alert" });
  const form = el("form", {
    onsubmit: event => {
      event.preventDefault();
      const exercise = read();
      message.textContent = exercise.error || "";
      if (exercise.error) return;
      if (addExercise(exercise)) {
        show("exercises", { notice: `"${exercise.name}" added.` });
      }
    }
  },
    ...nodes,
    message,
    el("button", { type: "submit", className: "primary" }, "Add"));

  const rows = availableExercises().map(([exId, exercise]) =>
    button(exercise.name,
      () => show("editExercise", { exId, from: "exercises" })));

  return [
    el("h1", {}, "Exercises"),
    el("h2", {}, "New exercise"),
    form,
    el("p", { role: "status" }, view.notice || ""),
    el("h2", {}, "Your exercises"),
    rows.length > 0
      ? el("div", { className: "list" }, ...rows)
      : el("p", {}, "No exercises yet."),
    button("Back", () => show("settings"))
  ];
}

function addExerciseScreen() {
  const shown = todayExerciseIds();
  const existing = availableExercises().filter(([exId]) => !shown.includes(exId));

  // Cancelling the set leaves the exercise in Today without one.
  const pick = (exId, exercise) => {
    pending.set(exId, exercise);
    show("addSet", { exId });
  };

  const { nodes, type, read } = exerciseFields();
  const message = el("p", { className: "message", role: "alert" });

  // Both kinds are kept, so switching the type back does not lose typed values.
  const firstSet = {
    weight: setFields("weight", null), time: setFields("time", null)
  };
  const setArea = el("div", {}, ...firstSet[type.value].nodes);
  type.onchange = () => {
    setArea.replaceChildren(...firstSet[type.value].nodes);
    message.textContent = "";
  };

  // Returns true if done. An exercise without a set is not stored yet.
  const create = (exercise, values) => {
    const exId = newExerciseId();
    pending.set(exId, exercise);
    if (!values || addSet(exId, values)) return true;
    pending.delete(exId); // the form stays open, to try again
    return false;
  };

  const form = el("form", {
    onsubmit: event => {
      event.preventDefault();
      const exercise = read();
      const fields = firstSet[type.value];
      const values = fields.isEmpty() ? null : fields.read();
      message.textContent = exercise.error || values?.error || "";
      if (message.textContent) return;
      if (create(exercise, values)) show("today");
    }
  },
    ...nodes,
    el("h3", {}, "First set (optional)"),
    setArea,
    message,
    el("button", { type: "submit", className: "primary" }, "Create"));

  const picker = select({
    "": "Choose…",
    ...Object.fromEntries(existing.map(([exId, { name }]) => [exId, name]))
  }, "");
  picker.onchange = () => {
    if (picker.value) pick(picker.value, state.exercises[picker.value]);
  };
  const list = existing.length === 0
    ? [] : [field("Pick one of your exercises", picker)];

  return [
    el("h1", {}, "Add exercise"),
    ...list,
    el("h2", {}, "New exercise"),
    form,
    button("Cancel", () => show("today"))
  ];
}

// Asks for the status and note before completing an exercise. The view holds the
// day, so a form left open past midnight still completes the right one.
function completeExerciseScreen() {
  const { exId, date } = view;
  const exercise = getExercise(exId);
  let status = exercise.status;

  // The chosen button is marked without rendering, which would lose the typed note.
  const options = Object.entries(STATUS_LABELS).map(([key, label]) => {
    const node = button(label, () => { status = key; markChosen(); });
    return [key, node];
  });
  const markChosen = () => options.forEach(([key, node]) =>
    node.setAttribute("aria-pressed", String(key === status)));
  markChosen();

  const group = el("div", { className: "pair" }, ...options.map(([, node]) => node));
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Status");
  const note = el("textarea", { value: exercise.note, rows: 3 });

  return [
    el("h1", {}, exercise.name),
    el("form", {
      onsubmit: event => {
        event.preventDefault();
        const values = { status, note: note.value.trim() };
        if (setComplete(date, exId, true, values)) show("today");
      }
    },
      el("p", { className: "group-label" }, "Status for next time"),
      group,
      field("Note", note),
      el("button", { type: "submit", className: "primary" }, "Complete")),
    button("Cancel", () => show("today"))
  ];
}

function editExerciseScreen() {
  const { exId, from = "today" } = view; // from: the screen to return to
  const exercise = getExercise(exId);
  const shown = view.draft || exercise; // draft: unsaved input, back from chart
  const name = el("input", {
    type: "text", value: shown.name, autocomplete: "off"
  });
  const status = select(STATUS_LABELS, shown.status);
  const note = el("textarea", { value: shown.note, rows: 3 });
  const message = el("p", { className: "message", role: "alert" });

  const form = el("form", {
    onsubmit: event => {
      event.preventDefault();
      const values = {
        name: name.value.trim(), status: status.value, note: note.value.trim()
      };
      message.textContent = values.name ? "" : "Enter a name.";
      if (values.name && updateExercise(exId, values)) show(from);
    }
  },
    field("Name", name),
    field("Status", status),
    field("Note", note),
    message,
    el("button", { type: "submit", className: "primary" }, "Save"));

  const remove = () => {
    const { sets, days } = countSets(exId);
    const lost = sets === 0 ? "It has no sets."
      : `${plural(sets, "set")} on ${plural(days, "day")} will be deleted too.`;
    const question = `Delete "${exercise.name}"? ${lost} This cannot be undone.`;
    if (confirm(question) && deleteExercise(exId)) show(from);
  };

  const openChart = () => show("chart", {
    exId, from, metric: "max", range: "3m",
    draft: { name: name.value, status: status.value, note: note.value }
  });

  return [
    el("h1", {}, "Edit exercise"),
    button("Show chart", openChart, "chart-link"),
    form,
    button("Cancel", () => show(from)),
    button("Delete exercise", remove, "danger")
  ];
}

const CHART_RANGES = {
  "3m": { label: "3 months", months: 3 },
  "1y": { label: "1 year", months: 12 },
  all: { label: "All", months: null }
};

function chartScreen() {
  const { exId, from, metric, range, draft } = view;
  const exercise = getExercise(exId);
  const isTime = exercise.type === "time";
  const unit = isTime ? "s" : state.settings.unit;
  const points = chartPoints(exId, metric, CHART_RANGES[range].months);

  // One button of a group; the chosen one is marked.
  const option = (label, change) => {
    const node = button(label, () => {
      Object.assign(view, change);
      render();
    });
    const [[key, value]] = Object.entries(change);
    node.setAttribute("aria-pressed", String(view[key] === value));
    return node;
  };

  const titles = isTime
    ? { max: "Longest time per day", total: "Total time per day" }
    : { max: "Heaviest load per day", total: "Total per day, reps × load" };

  const content = points.length === 0
    ? [el("p", {}, "No sets in this range.")]
    : [
      ...lineChart(points, unit, `${titles[metric]} (${unit})`),
      el("details", {},
        el("summary", {}, "All values"),
        el("table", {}, ...points.toReversed().map(({ date, value }) =>
          el("tr", {},
            el("td", {}, shortDate(date)),
            el("td", {}, `${value} ${unit}`)))))
    ];

  return [
    el("h1", {}, exercise.name),
    el("div", { className: "pair" },
      option("Max", { metric: "max" }),
      option("Total", { metric: "total" })),
    el("div", { className: "pair" },
      ...Object.entries(CHART_RANGES).map(([key, { label }]) =>
        option(label, { range: key }))),
    el("h2", {}, `${titles[metric]} (${unit})`),
    ...content,
    button("Back", () => show("editExercise", { exId, from, draft }))
  ];
}

function shortDate(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined,
    { day: "numeric", month: "short", year: "numeric" });
}

function svg(tag, attributes, ...children) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) {
    node.setAttribute(name, value);
  }
  node.append(...children);
  return node;
}

// A line chart of one or more points, and a line of text with the value of the
// selected one. Tap or drag on the chart to select; the latest is selected first.
function lineChart(points, unit, title) {
  const width = 343;
  const height = 230;
  const ticks = axisTicks(points.map(point => point.value));
  const labelWidth = Math.max(...ticks.map(tick => String(tick).length)) * 7;
  const left = labelWidth + 14;
  const right = width - 10;
  const top = 12;
  const bottom = height - 30;

  // Whole days, counted in UTC so that clock changes do not matter.
  const dayNumber = key => Date.parse(key) / 86400000;
  const firstDay = dayNumber(points[0].date);
  const days = dayNumber(points.at(-1).date) - firstDay;
  const x = date => days === 0
    ? (left + right) / 2
    : left + (dayNumber(date) - firstDay) / days * (right - left);
  const lowest = ticks[0];
  const y = value =>
    bottom - (value - lowest) / (ticks.at(-1) - lowest) * (bottom - top);

  const grid = ticks.flatMap(tick => [
    svg("line", { class: "grid", x1: left, x2: right, y1: y(tick), y2: y(tick) }),
    svg("text", { x: left - 8, y: y(tick) + 4, "text-anchor": "end" }, String(tick))
  ]);
  const dateLabel = (point, anchor) => svg("text",
    { x: x(point.date), y: height - 8, "text-anchor": anchor },
    shortDate(point.date));
  const dates = days === 0
    ? [dateLabel(points[0], "middle")]
    : [dateLabel(points[0], "start"), dateLabel(points.at(-1), "end")];

  const line = svg("polyline", {
    class: "line",
    points: points.map(p => `${x(p.date)},${y(p.value)}`).join(" ")
  });
  const radius = points.length > 40 ? 2 : 4;
  const dots = points.map(p =>
    svg("circle", { class: "dot", cx: x(p.date), cy: y(p.value), r: radius }));

  const guide = svg("line", { class: "guide", y1: top, y2: bottom });
  const marker = svg("circle", { class: "dot selected", r: 6 });
  const selected = el("p", { className: "selected-value", role: "status" });
  const choose = point => {
    guide.setAttribute("x1", x(point.date));
    guide.setAttribute("x2", x(point.date));
    marker.setAttribute("cx", x(point.date));
    marker.setAttribute("cy", y(point.value));
    selected.replaceChildren(
      el("strong", {}, `${point.value} ${unit}`), ` on ${shortDate(point.date)}`);
  };
  choose(points.at(-1));

  const chart = svg("svg", {
    class: "chart", viewBox: `0 0 ${width} ${height}`, role: "img",
    "aria-label": `${title}. All values are listed below the chart.`
  }, ...grid, ...dates, guide, line, ...dots, marker);

  const pick = event => {
    const box = chart.getBoundingClientRect();
    const tapped = (event.clientX - box.left) / box.width * width;
    const distance = point => Math.abs(x(point.date) - tapped);
    choose(points.reduce((best, point) =>
      distance(point) < distance(best) ? point : best));
  };
  chart.onpointerdown = pick;
  chart.onpointermove = pick;

  return [selected, chart];
}

function addSetScreen() {
  const { exId } = view;
  // For the first set of the day, reps or seconds are left for the user to enter.
  let initial = previousSet(exId);
  if (initial && !todaySets().some(set => set.exId === exId)) {
    initial = { ...initial, reps: "", seconds: "" };
  }
  return [
    el("h1", {}, getExercise(exId).name),
    setForm(getExercise(exId).type, initial,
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

// Inputs for one set, filled from initial (a set or null), with the weight in
// the chosen unit. read() returns the checked values, or { error }.
function setFields(type, initial) {
  const unit = state.settings.unit;
  let inputs, nodes, read;
  if (type === "time") {
    const seconds = numberInput("numeric", initial ? initial.seconds : "");
    inputs = [seconds];
    nodes = [field("Seconds", seconds)];
    read = () => {
      const value = parseCount(seconds.value);
      if (value === null) return { error: "Seconds must be a whole number above 0." };
      return { seconds: value };
    };
  } else {
    const load = numberInput("decimal", initial ? displayLoad(initial) : "");
    const reps = numberInput("numeric", initial ? initial.reps : "");
    inputs = [load, reps];
    nodes = [field(`Weight (${unit})`, load), field("Reps", reps)];
    read = () => {
      const loadValue = parseLoad(load.value);
      const repsValue = parseCount(reps.value);
      if (loadValue === null) return { error: "Weight must be a number, 0 or more." };
      if (repsValue === null) return { error: "Reps must be a whole number above 0." };
      return { reps: repsValue, load: loadValue, unit };
    };
  }
  const isEmpty = () => inputs.every(input => input.value.trim() === "");
  return { nodes, read, isEmpty };
}

// Form for one set. onSave receives the checked values and returns true if they
// were stored; then onDone runs.
function setForm(type, initial, onSave, onDone) {
  const { nodes, read } = setFields(type, initial);
  const message = el("p", { className: "message", role: "alert" });

  return el("form", {
    onsubmit: event => {
      event.preventDefault();
      const values = read();
      message.textContent = values.error || "";
      if (values.error) return;
      if (onSave(values)) onDone();
    }
  },
    ...nodes,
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

// Makes the app work offline. Without it the app still works while online.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js")
    .catch(err => console.error("offline setup failed:", err));
}
