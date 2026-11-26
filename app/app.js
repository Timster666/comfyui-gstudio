// gstudio: a simple prompt builder for MiniMax H3 videos.
// Rendering, the video list and models go through MiniMax H3 Vision's routes (/mmflow/api, see Vision's API.md).
// The prompt library and the subjects are gstudio's own (/gstudio/api), saved on the pod and in Google Drive.
"use strict";

const $ = (id) => document.getElementById(id);
const CLIENT = "gstudio-" + Math.random().toString(36).slice(2, 10);
const PAGE = 12;
const MAX_PICTURES = 9;
const MAX_PARTS = 10;
const NOUN = { woman: "woman", man: "man", person: "person" };
const PRONOUNS = {
  woman: { they: "she", them: "her", their: "her" },
  man: { they: "he", them: "him", their: "his" },
  person: { they: "they", them: "them", their: "their" },
};
const QUALITY = [["low", "Low"], ["medium", "Medium"], ["high", "High"]];

// Per-browser choices (what's picked, the video settings). The library and subjects are on the pod and Drive.
const PREFS_KEY = "gstudio.prefs.v1";
const P = Object.assign({
  model: null, len: 5, aspect: "16:9", quality: "medium", grid: 1,
  subjects: [], picks: {}, prompt: "", edited: false,
  qualityMP: { low: 0.3, medium: 0.6, high: 1.0 },
  steps: null, seedMode: "random", seed: 48213, sound: true, realismOn: false, loras: [],
}, readPrefs());
delete P.realism; // the old setting, which was on by default

function readPrefs() {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch { return {}; }
}
let prefsTimer = null;
function savePrefs() {
  clearTimeout(prefsTimer);
  prefsTimer = setTimeout(() => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(P)); } catch { /* private window */ } }, 200);
}

const S = {
  opt: null, clips: [], images: [], visionError: null,
  lib: { categories: [] }, defaults: null, subjects: [], refs: {}, drive: null,
  editing: false, shown: PAGE, previews: {}, cards: new Map(), drag: null, busy: false,
};

// ---------------------------------------------------------------- helpers
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k === "html") el.innerHTML = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}

async function api(method, url, body) {
  const opts = { method, headers: {} };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers["Content-Type"] = "application/json"; }
  const res = await fetch(url, opts);
  const type = res.headers.get("content-type") || "";
  if (!res.ok) {
    const err = new Error(type.includes("json") ? JSON.stringify(await res.json()) : (await res.text()).trim() || res.statusText);
    err.status = res.status;
    throw err;
  }
  return type.includes("json") ? res.json() : res.text();
}

function toast(text, bad) {
  const el = h("div", { class: bad ? "bad" : "", text });
  $("toast").append(el);
  setTimeout(() => el.remove(), bad ? 6000 : 3000);
}

const rid = (p) => p + Math.random().toString(36).slice(2, 12);
const view = (subfolder, filename) => `/view?type=output&subfolder=${encodeURIComponent(subfolder || "")}&filename=${encodeURIComponent(filename)}`;
const picture = (file) => "/gstudio/api/pictures/" + encodeURIComponent(file);
const joinAnd = (a) => a.length <= 1 ? (a[0] || "") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
const cap = (s) => s ? s[0].toUpperCase() + s.slice(1) : s;
const ago = (t) => {
  const s = Math.max(0, Date.now() / 1000 - t);
  return s < 60 ? "just now" : s < 3600 ? Math.round(s / 60) + " min ago" : s < 86400 ? Math.round(s / 3600) + " h ago" : new Date(t * 1000).toLocaleDateString();
};
const bytes = (n) => !n ? "0 B" : n < 1e6 ? (n / 1e3).toFixed(0) + " KB" : n < 1e9 ? (n / 1e6).toFixed(0) + " MB" : (n / 1e9).toFixed(1) + " GB";
const ICON = {
  copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.3 5.9.9-4.2 4.1 1 5.8L12 16.8l-5.3 2.8 1-5.8-4.2-4.1 5.9-.9z"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M12 4v11m-5-5l5 5 5-5M5 20h14"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  mute: '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H3v6h3l5 4zM22 9l-6 6m0-6l6 6"/></svg>',
  sound: '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>',
};

// ---------------------------------------------------------------- loading
async function loadVision() {
  try {
    const st = await api("GET", "/mmflow/api/state");
    S.opt = st.options;
    S.clips = (st.clips || []).filter((c) => c.kind === "video");
    S.images = st.images || [];
    S.visionError = null;
  } catch (e) {
    S.visionError = e.status === 404
      ? "MiniMax H3 Vision isn't installed in this ComfyUI (or is an older version): gstudio renders through it."
      : "Couldn't reach MiniMax H3 Vision: " + e.message;
  }
}

async function loadOwn() {
  const all = await api("GET", "/gstudio/api/all");
  S.lib = all.library;
  S.defaults = all.defaults;
  S.subjects = all.subjects;
  S.refs = all.refs || {};
  S.drive = all.drive;
}

async function start() {
  try {
    await Promise.all([loadVision(), loadOwn()]);
  } catch (e) {
    toast("gstudio couldn't load its data: " + e.message, true);
  }
  // Drop what's picked that isn't in the library or subjects any more.
  P.subjects = P.subjects.filter((id) => S.subjects.some((s) => s.id === id));
  for (const cid of Object.keys(P.picks)) if (!S.lib.categories.some((c) => c.id === cid)) delete P.picks[cid];
  renderAll();
  $("prompt").value = P.edited ? P.prompt : build();
  updatePromptNote();
  connect();
  setInterval(() => { if (S.drive && ["pulling", "pushing", "waiting"].includes(S.drive.state)) refreshDrive(); }, 2000);
}

function renderAll() {
  renderDrive();
  renderSubjects();
  renderCats();
  renderVideoSettings();
  renderGrid();
  renderVideos();
}

// ---------------------------------------------------------------- Drive badge
function setDrive(d) { if (d) { S.drive = d; renderDrive(); } }
async function refreshDrive() { try { setDrive(await api("GET", "/gstudio/api/drive")); } catch { /* next time */ } }

function renderDrive() {
  const b = $("driveBadge"), d = S.drive;
  b.className = "badge";
  b.onclick = null;
  if (!d || !d.on) { b.textContent = "Saved on pod"; b.title = "Google Drive isn't set up (GDRIVE_FOLDER, GDRIVE_TOKEN): saved on this pod only."; return; }
  if (d.problem || d.state === "error") {
    b.textContent = "Drive: problem"; b.classList.add("bad"); b.title = d.problem || d.error;
    b.onclick = () => openSettings("drive");
    return;
  }
  const busy = { pulling: "Drive: loading…", pushing: "Drive: saving…", waiting: "Drive: saving…" }[d.state];
  if (busy) { b.textContent = busy; b.classList.add("busy"); b.title = "Google Drive, folder gstudio"; return; }
  b.textContent = "Drive: saved"; b.classList.add("ok");
  b.title = "Saved in Google Drive (folder gstudio)" + (d.last ? ", " + ago(d.last) : "");
}

// ---------------------------------------------------------------- the prompt
function picturePlan() {
  // The chosen subjects in the order they were picked, each with its picture numbers (<Picture n>).
  let n = 0;
  const plan = [], files = [];
  for (const id of P.subjects) {
    const s = S.subjects.find((x) => x.id === id);
    if (!s) continue;
    const nums = [];
    for (const f of s.images) {
      if (n >= MAX_PICTURES) break;
      nums.push(++n);
      files.push({ file: f, subject: s });
    }
    plan.push({ s, nums });
  }
  return { plan, files };
}

function subjectWords(plan, first) {
  if (!plan.length) return first ? "a person" : "the person";
  if (!first) return joinAnd(plan.map(({ s }) => "the " + NOUN[s.gender]));
  const one = ({ s, nums }) => "the " + NOUN[s.gender] + (nums.length ? " in " + joinAnd(nums.map((n) => `<Picture ${n}>`)) : "");
  // Several subjects: "the woman in <Picture 1>, together with the man in <Picture 2>," so a verb after it still fits.
  return plan.length === 1 ? one(plan[0]) : one(plan[0]) + ", together with " + joinAnd(plan.slice(1).map(one)) + ",";
}

function chosenParts() {
  const out = [];
  for (const cat of S.lib.categories) {
    for (const pick of P.picks[cat.id] || []) {
      const ch = cat.choices.find((c) => c.id === pick.c);
      if (ch && ch.parts.length) out.push(ch.parts[pick.p % ch.parts.length]);
    }
  }
  return out;
}

function build() {
  const { plan } = picturePlan();
  const parts = chosenParts();
  if (plan.length && !parts.some((p) => /\{subject\}/i.test(p))) parts.unshift("The video shows {subject}.");
  const pro = plan.length === 1 ? PRONOUNS[plan[0].s.gender] : PRONOUNS.person;
  let first = true;
  return parts.map((part) => {
    let t = part.replace(/\{(subject|they|them|their)\}/gi, (m, word) => {
      const lower = word.toLowerCase();
      let out;
      if (lower === "subject") { out = subjectWords(plan, first); first = false; } else out = pro[lower];
      return word[0] === word[0].toUpperCase() ? cap(out) : out;
    }).trim();
    t = cap(t);
    if (t && !/[.!?…"')\]]$/.test(t)) t += ".";
    return t;
  }).filter(Boolean).join(" ");
}

function rebuild() {
  if (P.edited) { updatePromptNote(true); return; }
  $("prompt").value = build();
  P.prompt = $("prompt").value;
  savePrefs();
  updatePromptNote();
}

function updatePromptNote(choicesChanged) {
  const { files } = picturePlan();
  const note = [];
  if (files.length) note.push(files.length + (files.length === 1 ? " picture" : " pictures"));
  if (P.edited) note.push("edited by hand");
  $("promptNote").textContent = note.join(" · ");
  $("rebuild").hidden = !P.edited;
  if (choicesChanged) $("rebuild").textContent = "Choices changed: rebuild";
  else $("rebuild").textContent = "Rebuild from choices";
}

function randomPart(ch, not) {
  const n = ch.parts.length;
  if (n <= 1) return 0;
  let p = Math.floor(Math.random() * n);
  if (p === not) p = (p + 1 + Math.floor(Math.random() * (n - 1))) % n;
  return p;
}

// ---------------------------------------------------------------- subjects
function renderSubjects() {
  const box = $("subjects");
  box.replaceChildren();
  const { plan, files } = picturePlan();
  S.subjects.forEach((s) => {
    const at = plan.findIndex((x) => x.s.id === s.id);
    const tile = h("button", {
      class: "subj" + (at >= 0 ? " on" : ""), title: `${s.name} (${s.gender})` + (at >= 0 ? "" : ": click to use"),
      draggable: "true",
      onclick: () => toggleSubject(s.id),
      ondragstart: (e) => { S.drag = { type: "subject", id: s.id }; e.dataTransfer.effectAllowed = "move"; },
      ondragover: (e) => { if (S.drag?.type === "subject") e.preventDefault(); },
      ondrop: (e) => { e.preventDefault(); dropSubject(s.id); },
    },
    s.images.length ? h("img", { src: picture(s.images[0]), alt: "", loading: "lazy" }) : h("div", { class: "noimg", text: "?" }),
    h("div", { class: "name", text: s.name }),
    at >= 0 && plan.length > 1 ? h("span", { class: "num", text: String(at + 1) }) : null,
    h("span", { class: "edit", title: "Edit subject", text: "✎", onclick: (e) => { e.stopPropagation(); openSubject(s); } }));
    box.append(tile);
  });
  box.append(h("button", { class: "subj add", title: "Add a subject", text: "+", onclick: () => openSubject(null) }));
  $("subjHint").textContent = files.length ? `${files.length} of ${MAX_PICTURES} pictures` : S.subjects.length ? "none chosen" : "";
}

function toggleSubject(id) {
  const at = P.subjects.indexOf(id);
  if (at >= 0) P.subjects.splice(at, 1);
  else {
    const s = S.subjects.find((x) => x.id === id);
    const used = picturePlan().files.length;
    if (used + s.images.length > MAX_PICTURES) toast(`H3 takes ${MAX_PICTURES} pictures in one video: only the first ${Math.max(0, MAX_PICTURES - used)} of ${s.name}'s are used.`);
    P.subjects.push(id);
  }
  savePrefs();
  renderSubjects();
  rebuild();
}

async function dropSubject(onto) {
  const from = S.drag?.id;
  S.drag = null;
  if (!from || from === onto) return;
  const list = S.subjects.filter((s) => s.id !== from);
  list.splice(list.findIndex((s) => s.id === onto), 0, S.subjects.find((s) => s.id === from));
  S.subjects = list;
  renderSubjects();
  try { setDrive((await api("PUT", "/gstudio/api/subjects/order", { ids: list.map((s) => s.id) })).drive); } catch (e) { toast(e.message, true); }
}

function openSubject(subject) {
  const draft = {
    name: subject?.name || "", gender: subject?.gender || "woman",
    keep: subject ? [...subject.images] : [], added: [],   // added: [{file: File, url}]
  };
  const pics = h("div", { class: "pics" });
  const input = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp", multiple: true, hidden: true,
    onchange: () => { addFiles(input.files); input.value = ""; } });
  function addFiles(list) {
    for (const f of list) {
      if (!/^image\/(png|jpeg|webp)$/.test(f.type)) { toast(f.name + " isn't a PNG, JPEG or WebP picture.", true); continue; }
      if (draft.keep.length + draft.added.length >= MAX_PICTURES) { toast(`A subject has at most ${MAX_PICTURES} pictures.`, true); break; }
      draft.added.push({ file: f, url: URL.createObjectURL(f) });
    }
    drawPics();
  }
  function drawPics() {
    pics.replaceChildren(
      ...draft.keep.map((f) => h("div", { class: "pic" }, h("img", { src: picture(f) }),
        h("button", { title: "Remove", text: "×", onclick: () => { draft.keep = draft.keep.filter((x) => x !== f); drawPics(); } }))),
      ...draft.added.map((a) => h("div", { class: "pic" }, h("img", { src: a.url }),
        h("button", { title: "Remove", text: "×", onclick: () => { draft.added = draft.added.filter((x) => x !== a); drawPics(); } }))),
      draft.keep.length + draft.added.length < MAX_PICTURES ? h("div", {
        class: "pic drop", text: "Add pictures (click or drop)", onclick: () => input.click(),
        ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add("over"); },
        ondragleave: (e) => e.currentTarget.classList.remove("over"),
        ondrop: (e) => { e.preventDefault(); addFiles(e.dataTransfer.files); },
      }) : null);
  }
  drawPics();
  const name = h("input", { value: draft.name, maxlength: "40", placeholder: "Anna" });
  const gender = h("div", { class: "seg" });
  const drawGender = () => gender.replaceChildren(...[["woman", "Woman"], ["man", "Man"], ["person", "Other"]].map(([v, label]) =>
    h("button", { class: draft.gender === v ? "on" : "", text: label, onclick: () => { draft.gender = v; drawGender(); } })));
  drawGender();

  const save = h("button", { class: "primary", text: subject ? "Save" : "Add subject" });
  save.onclick = async () => {
    draft.name = name.value.trim();
    if (!draft.name) { name.focus(); toast("Give the subject a name."); return; }
    if (!draft.keep.length && !draft.added.length) { toast("Add at least one picture of the subject."); return; }
    save.disabled = true;
    try {
      let s;
      if (!subject) {
        const fd = new FormData();
        fd.append("name", draft.name);
        fd.append("gender", draft.gender);
        for (const a of draft.added) fd.append("file", a.file, a.file.name);
        const r = await api("POST", "/gstudio/api/subjects", fd);
        s = r.subject; setDrive(r.drive);
        S.subjects.push(s);
      } else {
        let r = await api("PATCH", "/gstudio/api/subjects/" + subject.id, { name: draft.name, gender: draft.gender, images: draft.keep });
        if (draft.added.length) {
          const fd = new FormData();
          for (const a of draft.added) fd.append("file", a.file, a.file.name);
          r = await api("POST", `/gstudio/api/subjects/${subject.id}/images`, fd);
        }
        s = r.subject; setDrive(r.drive);
        S.subjects = S.subjects.map((x) => x.id === s.id ? s : x);
      }
      closeModal();
      renderSubjects();
      rebuild();
    } catch (e) { toast(e.message, true); save.disabled = false; }
  };
  const del = subject ? h("button", { class: "plain danger", text: "Delete", onclick: async () => {
    if (!confirm(`Delete ${subject.name} and their pictures? On Google Drive the pictures go to the gstudio_trash folder.`)) return;
    try {
      setDrive((await api("DELETE", "/gstudio/api/subjects/" + subject.id)).drive);
      S.subjects = S.subjects.filter((x) => x.id !== subject.id);
      P.subjects = P.subjects.filter((x) => x !== subject.id);
      savePrefs();
      closeModal(); renderSubjects(); rebuild();
    } catch (e) { toast(e.message, true); }
  } }) : null;

  openModal(subject ? "Edit subject" : "New subject", h("div", {},
    h("label", { class: "field" }, h("span", { text: "Name" }), name),
    h("div", { class: "field" }, h("span", { text: "Gender" }), gender),
    h("p", { class: "help", html: "The prompt calls the subject <code>the woman in &lt;Picture 1&gt;</code>, and <code>{they}</code> <code>{their}</code> become she/her, he/his or they/their." }),
    h("div", { class: "field" }, h("span", { text: `Pictures (up to ${MAX_PICTURES})` }), pics, input)),
  [del, h("span", { class: "grow" }), h("button", { class: "plain", text: "Cancel", onclick: closeModal }), save],
  () => draft.added.forEach((a) => URL.revokeObjectURL(a.url)));
  if (!subject) setTimeout(() => name.focus(), 30);
}

// ---------------------------------------------------------------- categories and choices
function renderCats() {
  const box = $("cats");
  box.classList.toggle("editing", S.editing);
  $("editToggle").textContent = S.editing ? "Done" : "Edit";
  $("editToggle").classList.toggle("on", S.editing);
  $("rollAll").hidden = $("clearPicks").hidden = S.editing;
  box.replaceChildren(...S.lib.categories.map(catView));
  if (S.editing) {
    box.append(h("button", { class: "plain small addCat", text: "+ Add category", onclick: () => {
      const cat = { id: rid("k"), name: "New category", multi: false, choices: [] };
      S.lib.categories.push(cat);
      saveLib();
      renderCats();
      const el = box.querySelector(`[data-cat="${cat.id}"] .cname`);
      el?.focus();
      document.getSelection().selectAllChildren(el);
    } }));
  }
  if (!S.lib.categories.length && !S.editing) box.append(h("p", { class: "hint", text: "No categories yet: press Edit to add some." }));
}

function catView(cat) {
  const picks = P.picks[cat.id] || [];
  const chips = h("div", { class: "chips",
    ondragover: (e) => { if (S.drag?.type === "choice") { e.preventDefault(); e.currentTarget.parentElement.classList.add("dropTarget"); } },
    ondragleave: (e) => e.currentTarget.parentElement.classList.remove("dropTarget"),
    ondrop: (e) => { e.preventDefault(); dropChoice(cat.id, null, e); },
  });
  for (const ch of cat.choices) {
    const pick = picks.find((p) => p.c === ch.id);
    const chip = h("button", {
      class: "chip" + (pick && !S.editing ? " on" : ""), "data-choice": ch.id,
      title: S.editing ? "Click to edit, drag to move" : ch.parts.length ? (pick ? ch.parts[pick.p % ch.parts.length] : `${ch.parts.length} prompt part${ch.parts.length === 1 ? "" : "s"}`) : "No prompt parts yet",
      draggable: S.editing ? "true" : null,
      onclick: () => S.editing ? openChoice(cat, ch) : togglePick(cat, ch),
      ondragstart: (e) => { e.stopPropagation(); S.drag = { type: "choice", cat: cat.id, id: ch.id }; e.dataTransfer.effectAllowed = "move"; e.currentTarget.classList.add("drag"); },
      ondragend: (e) => { e.currentTarget.classList.remove("drag"); document.querySelectorAll(".dropTarget").forEach((x) => x.classList.remove("dropTarget")); },
      ondrop: (e) => { e.preventDefault(); e.stopPropagation(); dropChoice(cat.id, ch.id, e); },
    }, ch.name);
    if (S.editing) chip.append(h("span", { class: "n", text: String(ch.parts.length) }));
    else if (pick && ch.parts.length > 1) {
      chip.append(h("span", { class: "dice", title: "Another prompt part", text: "⟳", onclick: (e) => {
        e.stopPropagation(); pick.p = randomPart(ch, pick.p % ch.parts.length); savePrefs(); renderCats(); rebuild();
      } }));
    }
    chips.append(chip);
  }
  if (S.editing) chips.append(h("button", { class: "chip add", text: "+ Add", onclick: () => openChoice(cat, null) }));

  const name = h("span", { class: "cname", text: cat.name });
  const head = h("div", { class: "catHead" });
  if (S.editing) {
    name.contentEditable = "true";
    name.spellcheck = false;
    name.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); name.blur(); } };
    name.onblur = () => {
      const v = name.textContent.replace(/\s+/g, " ").trim();
      if (!v) { name.textContent = cat.name; return; }
      if (v !== cat.name) { cat.name = v; saveLib(); }
    };
    const multi = h("input", { type: "checkbox", checked: cat.multi, onchange: () => { cat.multi = multi.checked; if (!cat.multi && (P.picks[cat.id] || []).length > 1) P.picks[cat.id] = P.picks[cat.id].slice(0, 1); saveLib(); rebuild(); } });
    head.append(
      h("span", { class: "grip", title: "Drag to move", text: "⋮⋮",
        onmousedown: (e) => e.currentTarget.closest(".cat").setAttribute("draggable", "true") }),
      name, h("span", { class: "spacer" }),
      h("label", { title: "Allow picking several choices in this category" }, multi, "Several"),
      h("button", { class: "link danger", text: "Delete", onclick: () => {
        if (cat.choices.length && !confirm(`Delete the category “${cat.name}” and its ${cat.choices.length} choices?`)) return;
        S.lib.categories = S.lib.categories.filter((c) => c !== cat);
        delete P.picks[cat.id];
        saveLib(); renderCats(); rebuild();
      } }));
  } else {
    head.append(name);
    if (cat.multi) head.append(h("span", { class: "hint", text: "· several" }));
  }
  return h("div", { class: "cat", "data-cat": cat.id,
    ondragstart: (e) => { if (S.drag?.type === "choice") return; S.drag = { type: "cat", id: cat.id }; e.dataTransfer.effectAllowed = "move"; e.currentTarget.classList.add("drag"); },
    ondragend: (e) => { e.currentTarget.classList.remove("drag"); e.currentTarget.removeAttribute("draggable"); },
    ondragover: (e) => { if (S.drag?.type === "cat") e.preventDefault(); },
    ondrop: (e) => {
      if (S.drag?.type !== "cat") return;
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      moveCat(S.drag.id, cat.id, e.clientY > r.top + r.height / 2);
    },
  }, head, chips);
}

function togglePick(cat, ch) {
  if (!ch.parts.length) { toast(`“${ch.name}” has no prompt parts yet: press Edit to add some.`); return; }
  const list = P.picks[cat.id] || [];
  const at = list.findIndex((p) => p.c === ch.id);
  if (at >= 0) list.splice(at, 1);
  else if (cat.multi) list.push({ c: ch.id, p: randomPart(ch) });
  else list.splice(0, list.length, { c: ch.id, p: randomPart(ch) });
  P.picks[cat.id] = list;
  savePrefs();
  renderCats();
  rebuild();
}

function moveCat(id, onto, after) {
  S.drag = null;
  if (id === onto) return;
  const cats = S.lib.categories;
  const cat = cats.find((c) => c.id === id);
  cats.splice(cats.indexOf(cat), 1);
  cats.splice(cats.findIndex((c) => c.id === onto) + (after ? 1 : 0), 0, cat);
  saveLib(); renderCats(); rebuild();
}

function dropChoice(catId, ontoId, e) {
  const d = S.drag;
  S.drag = null;
  if (!d || d.type !== "choice" || d.id === ontoId) return;
  const from = S.lib.categories.find((c) => c.id === d.cat), to = S.lib.categories.find((c) => c.id === catId);
  const ch = from.choices.find((c) => c.id === d.id);
  from.choices.splice(from.choices.indexOf(ch), 1);
  let at = to.choices.length;
  if (ontoId) {
    at = to.choices.findIndex((c) => c.id === ontoId);
    const r = e.target.closest(".chip").getBoundingClientRect();
    if (e.clientX > r.left + r.width / 2) at += 1;
  }
  to.choices.splice(at, 0, ch);
  if (from !== to) {
    // A pick moves with its choice.
    const pick = (P.picks[from.id] || []).find((p) => p.c === ch.id);
    if (pick) {
      P.picks[from.id] = P.picks[from.id].filter((p) => p !== pick);
      P.picks[to.id] = to.multi ? [...(P.picks[to.id] || []), pick] : [pick];
      savePrefs();
    }
  }
  saveLib(); renderCats(); rebuild();
}

function openChoice(cat, choice) {
  const parts = choice ? [...choice.parts] : [""];
  const name = h("input", { value: choice?.name || "", maxlength: "80", placeholder: "Dance" });
  const list = h("div", { class: "parts" });
  const addBtn = h("button", { class: "plain small", text: "+ Add prompt part" });
  function draw() {
    list.replaceChildren(...parts.map((text, i) => {
      const ta = h("textarea", { rows: "2", placeholder: "{Subject} dances with energy, spinning on the spot." });
      ta.value = text;
      ta.oninput = () => { parts[i] = ta.value; };
      return h("div", { class: "part" }, ta,
        h("button", { class: "icon", title: "Remove this part", html: ICON.x, onclick: () => { parts.splice(i, 1); if (!parts.length) parts.push(""); draw(); } }));
    }));
    addBtn.disabled = parts.length >= MAX_PARTS;
  }
  addBtn.onclick = () => { parts.push(""); draw(); list.lastChild.querySelector("textarea").focus(); };
  draw();
  const save = h("button", { class: "primary", text: choice ? "Save" : "Add choice", onclick: () => {
    const n = name.value.replace(/\s+/g, " ").trim();
    const clean = parts.map((p) => p.trim()).filter(Boolean);
    if (!n) { name.focus(); toast("Give the choice a name."); return; }
    if (!clean.length) { toast("Write at least one prompt part."); return; }
    if (choice) Object.assign(choice, { name: n, parts: clean });
    else cat.choices.push({ id: rid("c"), name: n, parts: clean });
    closeModal(); saveLib(); renderCats(); rebuild();
  } });
  const del = choice ? h("button", { class: "plain danger", text: "Delete", onclick: () => {
    cat.choices = cat.choices.filter((c) => c !== choice);
    if (P.picks[cat.id]) P.picks[cat.id] = P.picks[cat.id].filter((p) => p.c !== choice.id);
    savePrefs(); closeModal(); saveLib(); renderCats(); rebuild();
  } }) : null;
  openModal(choice ? `Edit choice · ${cat.name}` : `New choice · ${cat.name}`, h("div", {},
    h("label", { class: "field" }, h("span", { text: "Name" }), name),
    h("div", { class: "field" }, h("span", { text: `Prompt parts (1 to ${MAX_PARTS}): one is picked at random when the choice is clicked` }), list),
    addBtn,
    h("p", { class: "help", style: { marginTop: "14px" }, html:
      "<code>{subject}</code> becomes the chosen subjects (<code>the woman in &lt;Picture 1&gt;</code>, later just <code>the woman</code>; with none, <code>a person</code>). " +
      "<code>{they}</code> <code>{them}</code> <code>{their}</code> follow the subject's gender. Capitalised (<code>{Subject}</code>, <code>{Their}</code>) starts with a capital. " +
      "Parts are put together in the order of the categories." })),
  [del, h("span", { class: "grow" }), h("button", { class: "plain", text: "Cancel", onclick: closeModal }), save]);
  setTimeout(() => (choice ? list.querySelector("textarea") : name).focus(), 30);
}

let libTimer = null;
function saveLib() {
  clearTimeout(libTimer);
  if (S.drive?.on) { S.drive.state = "waiting"; renderDrive(); }
  libTimer = setTimeout(async () => {
    try {
      const r = await api("PUT", "/gstudio/api/library", { library: S.lib });
      setDrive(r.drive);
    } catch (e) { toast("The prompt choices weren't saved: " + e.message, true); }
  }, 500);
}

// ---------------------------------------------------------------- video settings
function renderVideoSettings() {
  const opt = S.opt;
  const sel = $("model");
  const models = opt?.models || [];
  sel.replaceChildren(...models.map((m) => h("option", { value: m.name, text: m.name })));
  if (!models.some((m) => m.name === P.model)) P.model = models[0]?.name || null;
  sel.value = P.model || "";
  sel.disabled = !models.length;
  sel.onchange = () => { P.model = sel.value; savePrefs(); };

  const len = opt?.length || { min: 2, max: 20 };
  const range = $("len");
  range.min = len.min; range.max = len.max;
  P.len = Math.min(len.max, Math.max(len.min, P.len));
  range.value = P.len;
  $("lenOut").textContent = P.len + " s";
  range.oninput = () => { P.len = +range.value; $("lenOut").textContent = P.len + " s"; savePrefs(); };

  const aspects = Object.keys(opt?.aspects || { "16:9": 1, "9:16": 1, "1:1": 1 });
  if (!aspects.includes(P.aspect)) P.aspect = aspects[0];
  $("aspects").replaceChildren(...aspects.map((a) => h("button", { class: a === P.aspect ? "on" : "", text: a,
    onclick: () => { P.aspect = a; savePrefs(); renderVideoSettings(); } })));
  $("quality").replaceChildren(...QUALITY.map(([q, label]) => h("button", { class: q === P.quality ? "on" : "", text: label,
    title: P.qualityMP[q] + " MP", onclick: () => { P.quality = q; savePrefs(); renderVideoSettings(); } })));

  const missing = $("missing");
  if (S.visionError) { missing.hidden = false; missing.textContent = S.visionError; }
  else if (!models.length) {
    missing.hidden = false;
    missing.replaceChildren(document.createTextNode(opt?.missing || "No MiniMax H3 video model is installed yet."), " ",
      h("button", { class: "link on", text: "Open Settings → Models", onclick: () => openSettings("models") }));
  } else missing.hidden = true;
  $("go").disabled = !models.length || !!S.visionError;
}

// ---------------------------------------------------------------- generate
async function ensureRefs(files) {
  // Each subject picture is one of Vision's references on this pod: uploaded the first time it's used.
  const known = new Set(S.images.map((i) => i.id));
  const ids = [], newRefs = {};
  for (const { file, subject } of files) {
    let id = S.refs[file];
    if (!id || !known.has(id)) {
      const blob = await (await fetch(picture(file))).blob();
      const fd = new FormData();
      const base = subject.name.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "subject";
      fd.append("file", blob, base + "." + (file.split(".").pop() || "png"));
      const r = await api("POST", "/mmflow/api/images", fd);
      const img = r.images[0];
      S.images.push(img);
      known.add(img.id);
      id = img.id;
      newRefs[file] = id;
      S.refs[file] = id;
    }
    ids.push(id);
  }
  if (Object.keys(newRefs).length) api("PUT", "/gstudio/api/refs", newRefs).catch(() => {});
  return ids;
}

async function generate() {
  const prompt = $("prompt").value.trim();
  if (!prompt) { toast("Pick a few choices, or write a prompt."); return; }
  const model = (S.opt?.models || []).find((m) => m.name === P.model);
  if (!model) { toast("No video model is installed yet."); return; }
  if (S.busy) return;
  S.busy = true;
  const btn = $("go");
  btn.disabled = true;
  btn.firstChild.textContent = "Sending… ";
  try {
    const { files } = picturePlan();
    const pictures = await ensureRefs(files);
    let steps = P.steps ? Math.round(P.steps) : model.steps;
    steps = Math.min(model.maxSteps ?? steps, Math.max(model.minSteps ?? 1, steps));
    const mp = S.opt.videoMP || { min: 0.1, max: 2 };
    const settings = {
      model: model.name, aspect: P.aspect, len: P.len, steps,
      res: Math.min(mp.max, Math.max(mp.min, +P.qualityMP[P.quality] || 0.6)),
      seedMode: P.seedMode, seed: P.seed,
      loras: P.loras.filter((l) => (S.opt.loras || []).includes(l.name)),
      sound: P.sound, sampler: null, scheduler: null,
    };
    if (S.opt.realism?.file) settings.realism = { on: !!P.realismOn, strength: S.opt.realism.strength };
    const body = { kind: "video", prompt, client_id: CLIENT, settings };
    if (pictures.length) body.pictures = pictures;
    const { clip } = await api("POST", "/mmflow/api/generate", body);
    upsertClip(clip);
    $("main").scrollTo({ top: 0, behavior: "smooth" });
  } catch (e) {
    toast(e.message, true);
  } finally {
    S.busy = false;
    btn.disabled = false;
    btn.firstChild.textContent = "Generate ";
  }
}

// ---------------------------------------------------------------- the videos
function renderGrid() {
  $("grid").replaceChildren(...[1, 2, 3, 4].map((n) => h("button", { class: n === P.grid ? "on" : "", text: String(n),
    title: n + (n === 1 ? " video" : " videos") + " per row", onclick: () => { P.grid = n; savePrefs(); renderGrid(); } })));
  $("videos").style.setProperty("--cols", P.grid);
}

function upsertClip(clip) {
  if (clip.kind && clip.kind !== "video") return;
  const at = S.clips.findIndex((c) => c.id === clip.id);
  if (at >= 0) S.clips[at] = { ...S.clips[at], ...clip };
  else S.clips.unshift(clip);
  if (clip.status === "done" || clip.status === "failed") delete S.previews[clip.id];
  renderVideos();
}

function renderVideos() {
  const box = $("videos");
  const list = S.clips.slice(0, S.shown);
  const keep = new Set(list.map((c) => c.id));
  for (const [id, el] of S.cards) if (!keep.has(id)) { el.remove(); S.cards.delete(id); }
  let prev = null;
  for (const clip of list) {
    let el = S.cards.get(clip.id);
    const sig = [clip.status, clip.file, clip.starred, clip.error].join("|");
    if (!el || el.dataset.sig !== sig) {
      const fresh = card(clip);
      fresh.dataset.sig = sig;
      if (el) el.replaceWith(fresh);
      el = fresh;
      S.cards.set(clip.id, el);
    }
    if (clip.status === "queued" || clip.status === "rendering") updateProgress(clip, el);
    const want = prev ? prev.nextSibling : box.firstChild;
    if (want !== el) box.insertBefore(el, want);
    prev = el;
  }
  const rendering = S.clips.filter((c) => c.status === "queued" || c.status === "rendering").length;
  $("count").textContent = S.clips.length ? `${S.clips.length} video${S.clips.length === 1 ? "" : "s"}` + (rendering ? ` · ${rendering} rendering` : "") : "";
  $("empty").hidden = !!S.clips.length || !!S.visionError;
}

function ratio(clip) {
  const [w, hgt] = clip.width && clip.height ? [clip.width, clip.height] : (S.opt?.aspects?.[clip.aspect] || [16, 9]);
  return (hgt / w) * 100 + "%";
}

function card(clip) {
  const media = h("div", { class: "media", style: { paddingTop: ratio(clip) } });
  const el = h("div", { class: "card " + clip.status, "data-id": clip.id }, media);
  const ptext = h("div", { class: "ptext", text: clip.prompt || "", title: clip.prompt || "" });
  const acts = h("div", { class: "acts" });
  const btn = (icon, title, fn, on) => h("button", { title, html: ICON[icon], class: on ? "on" : "", onclick: (e) => { e.stopPropagation(); fn(e); } });
  const usePrompt = btn("copy", "Use this prompt", () => {
    $("prompt").value = clip.prompt || "";
    P.prompt = $("prompt").value; P.edited = true; savePrefs(); updatePromptNote();
    toast("The prompt is in the prompt box.");
  });

  if (clip.status === "done" && clip.file) {
    const src = view(clip.subfolder, clip.file);
    const v = h("video", { src, muted: true, loop: true, playsinline: true, preload: "metadata" });
    v.muted = true;
    media.append(v);
    const sound = h("button", { class: "sound", title: "Sound", html: ICON.mute, onclick: (e) => {
      e.stopPropagation(); v.muted = !v.muted; sound.innerHTML = v.muted ? ICON.mute : ICON.sound; if (!v.muted) v.play().catch(() => {});
    } });
    if (!clip.silent) media.append(sound);
    el.addEventListener("mouseenter", () => v.play().catch(() => {}));
    el.addEventListener("mouseleave", () => { v.pause(); if (!v.muted) { v.muted = true; sound.innerHTML = ICON.mute; } });
    media.append(h("div", { class: "meta" },
      h("span", { text: `${clip.width}×${clip.height}` }), h("span", { text: `${clip.len} s` }),
      clip.model ? h("span", { text: clip.model }) : null, clip.created ? h("span", { text: ago(clip.created) }) : null));
    acts.append(usePrompt,
      btn("star", clip.starred ? "Unstar" : "Star", () => star(clip), clip.starred),
      h("a", { href: src, download: clip.file, title: "Download", onclick: (e) => e.stopPropagation() }, h("button", { html: ICON.down, tabindex: "-1" })),
      btn("trash", "Delete", () => remove(clip, true)));
  } else if (clip.status === "failed") {
    media.append(h("div", { class: "state" }, h("div", {}, h("div", { class: "big", text: "Failed" }), h("div", { text: clip.error || "The render stopped." }))));
    acts.append(usePrompt, btn("trash", "Remove", () => remove(clip, false)));
  } else {
    const pv = S.previews[clip.id];
    media.append(h("div", { class: "state" }, h("div", {}, h("div", { class: "spin" }),
      h("div", { class: "big", "data-role": "label", text: clip.status === "queued" ? "Queued" : "Rendering" }),
      h("div", { "data-role": "sub", text: "" }))));
    const v = h("video", { muted: true, loop: true, autoplay: true, playsinline: true, "data-role": "preview" });
    v.muted = true;
    if (pv) v.src = pv; else v.hidden = true;
    media.append(v, h("div", { class: "progress" }, h("i", { "data-role": "bar" })));
    acts.append(h("button", { title: "Cancel", html: ICON.x, onclick: (e) => { e.stopPropagation(); remove(clip, false); } }));
  }
  media.append(h("div", { class: "overlay" }, ptext, acts));
  return el;
}

function updateProgress(clip, el) {
  const label = el.querySelector('[data-role="label"]'), sub = el.querySelector('[data-role="sub"]'), bar = el.querySelector('[data-role="bar"]');
  const step = clip.step || 0, steps = clip.steps || 0;
  if (label) label.textContent = clip.status === "queued" ? "Queued" : "Rendering";
  if (sub) sub.textContent = clip.status === "rendering" && steps ? `Step ${step} of ${steps}` : clip.status === "queued" ? "Waiting for the GPU" : "Starting…";
  if (bar) bar.style.width = (steps ? Math.min(100, (step / steps) * 100) : 0) + "%";
  const v = el.querySelector('[data-role="preview"]');
  const pv = S.previews[clip.id];
  if (v && pv && v.dataset.src !== pv) {
    v.dataset.src = pv; v.src = pv; v.hidden = false; v.play().catch(() => {});
    el.querySelector(".state").style.visibility = "hidden";
  }
}

async function star(clip) {
  try {
    const r = await api("PATCH", "/mmflow/api/clips/" + clip.id, { starred: !clip.starred });
    upsertClip(r.clip || { ...clip, starred: !clip.starred });
  } catch (e) { toast(e.message, true); }
}

async function remove(clip, ask) {
  if (ask && !confirm("Delete this video? Its file is deleted too, and it's gone from MiniMax H3 Vision as well.")) return;
  try {
    await api("DELETE", "/mmflow/api/clips/" + clip.id);
    S.clips = S.clips.filter((c) => c.id !== clip.id);
    delete S.previews[clip.id];
    renderVideos();
  } catch (e) { toast(e.message, true); }
}

new IntersectionObserver((entries) => {
  if (entries.some((e) => e.isIntersecting) && S.shown < S.clips.length) { S.shown += PAGE; renderVideos(); }
}, { root: null, rootMargin: "600px" }).observe($("more"));

// ---------------------------------------------------------------- live updates (ComfyUI's WebSocket)
let wsDelay = 1000;
function connect() {
  const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws?clientId=" + CLIENT);
  ws.onopen = () => { wsDelay = 1000; };
  ws.onmessage = (e) => {
    if (typeof e.data !== "string") return;
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    const d = msg.data || {};
    if (msg.type === "mmflow.clip" && d.clip) upsertClip(d.clip);
    else if (msg.type === "progress" && String(d.node) === "15") {
      const clip = S.clips.find((c) => c.prompt_id && c.prompt_id === d.prompt_id);
      if (clip) { clip.step = d.value; clip.steps = d.max; if (clip.status === "queued") clip.status = "rendering"; renderVideos(); }
    } else if (msg.type === "mmvision_preview") {
      const clip = S.clips.find((c) => c.prompt_id && c.prompt_id === d.prompt_id);
      if (clip && clip.status !== "done") {
        S.previews[clip.id] = view(d.subfolder, d.filename);
        if (d.step && d.total) { clip.step = d.step; clip.steps = d.total; }
        renderVideos();
      }
    } else if (msg.type === "mmflow.models") {
      refreshVision();
      if (SET.tab === "models") loadModels();
    }
  };
  ws.onclose = () => {
    setTimeout(async () => { await refreshVision(); connect(); }, wsDelay);
    wsDelay = Math.min(wsDelay * 2, 15000);
  };
}

async function refreshVision() {
  await loadVision();
  renderVideoSettings();
  renderVideos();
}

// ---------------------------------------------------------------- modal
let onClose = null;
function openModal(title, body, footer, closing, wide) {
  const m = $("modal"), d = m.firstElementChild;
  d.className = "dialog" + (wide ? " wide" : "");
  d.replaceChildren(
    h("header", {}, h("h3", { text: title }), h("button", { class: "icon", title: "Close", html: ICON.x, onclick: closeModal })),
    body);
  if (footer) d.append(h("footer", {}, ...footer));
  if (!body.classList.contains("body") && !body.classList.contains("set-wrap")) body.classList.add("body");
  onClose = closing || null;
  m.hidden = false;
}
function closeModal() {
  $("modal").hidden = true;
  $("modal").firstElementChild.replaceChildren();
  if (onClose) { const f = onClose; onClose = null; f(); }
}
$("modal").addEventListener("mousedown", (e) => { if (e.target === $("modal")) closeModal(); });

// ---------------------------------------------------------------- settings
const SET = { tab: null, models: null, timer: null };
const TABS = [["video", "Video"], ["models", "Models"], ["drive", "Google Drive"], ["library", "Library"], ["comfy", "ComfyUI"]];

function openSettings(tab) {
  SET.tab = tab || SET.tab || "video";
  const tabs = h("div", { class: "tabs" });
  const body = h("div", { class: "body set" });
  const draw = () => {
    tabs.replaceChildren(...TABS.map(([id, label]) => h("button", { class: id === SET.tab ? "on" : "", text: label, onclick: () => { SET.tab = id; draw(); } })));
    clearInterval(SET.timer);
    body.replaceChildren();
    ({ video: setVideo, models: setModels, drive: setDrive2, library: setLibrary, comfy: setComfy })[SET.tab](body);
  };
  const wrap = h("div", { class: "set-wrap", style: { display: "flex", flexDirection: "column", minHeight: "0" } }, tabs, body);
  openModal("Settings", wrap, null, () => { clearInterval(SET.timer); SET.tab = null; renderVideoSettings(); }, true);
  draw();
}

function line(label, ...kids) { return h("div", { class: "line" }, h("span", { text: label }), ...kids); }

function setVideo(body) {
  const mp = S.opt?.videoMP || { min: 0.1, max: 2 };
  body.append(h("h4", { text: "Quality (size in megapixels)" }));
  for (const [q, label] of QUALITY) {
    const i = h("input", { type: "number", min: mp.min, max: mp.max, step: "0.05", value: P.qualityMP[q] });
    i.onchange = () => { const v = Math.min(mp.max, Math.max(mp.min, +i.value || P.qualityMP[q])); i.value = v; P.qualityMP[q] = v; savePrefs(); };
    body.append(line(label, i, h("span", { class: "hint", text: "MP" })));
  }
  body.append(h("p", { class: "help", text: `1 MP is about 1344×768 at 16:9. The range is ${mp.min} to ${mp.max} MP.` }));

  body.append(h("h4", { text: "Steps" }));
  const model = (S.opt?.models || []).find((m) => m.name === P.model);
  const own = h("input", { type: "checkbox", checked: !P.steps });
  const steps = h("input", { type: "number", min: model?.minSteps ?? 1, max: model?.maxSteps ?? 50, step: model?.stepSize ?? 1, value: P.steps || model?.steps || 8, disabled: !P.steps });
  own.onchange = () => { steps.disabled = own.checked; P.steps = own.checked ? null : +steps.value; savePrefs(); };
  steps.onchange = () => { P.steps = +steps.value; savePrefs(); };
  body.append(line("Model's own", own, h("span", { class: "hint", text: model ? `${model.name}: ${model.steps} steps` : "" })), line("Steps", steps));

  body.append(h("h4", { text: "Seed" }));
  const fixed = h("input", { type: "checkbox", checked: P.seedMode === "fixed" });
  const seed = h("input", { type: "number", min: "0", step: "1", value: P.seed, disabled: P.seedMode !== "fixed" });
  fixed.onchange = () => { P.seedMode = fixed.checked ? "fixed" : "random"; seed.disabled = !fixed.checked; savePrefs(); };
  seed.onchange = () => { P.seed = Math.max(0, Math.round(+seed.value || 0)); savePrefs(); };
  body.append(line("Fixed seed", fixed, seed));

  body.append(h("h4", { text: "Output" }));
  const sound = h("input", { type: "checkbox", checked: P.sound, onchange: () => { P.sound = sound.checked; savePrefs(); } });
  body.append(line("Sound", sound, h("span", { class: "hint", text: "Off saves the video without sound." })));
  if (S.opt?.realism?.file) {
    const real = h("input", { type: "checkbox", checked: P.realismOn, onchange: () => { P.realismOn = real.checked; savePrefs(); } });
    body.append(line("Realism LoRA", real, h("span", { class: "hint", text: S.opt.realism.file })));
  }

  body.append(h("h4", { text: "LoRAs" }));
  const box = h("div", { class: "loras" });
  const loras = (S.opt?.loras || []).filter((n) => !/klein|moss/i.test(n));
  const drawLoras = () => {
    box.replaceChildren(...P.loras.map((l) => {
      const on = h("input", { type: "checkbox", checked: l.on, onchange: () => { l.on = on.checked; savePrefs(); } });
      const st = h("input", { type: "number", step: "0.05", min: "-3", max: "3", value: l.strength, style: { width: "70px" },
        onchange: () => { l.strength = +st.value || 0; savePrefs(); } });
      const gone = !(S.opt?.loras || []).includes(l.name);
      return h("div", { class: "lora" }, on, h("span", { class: "lname" + (gone ? " err" : ""), text: l.name, title: gone ? "Not on this pod" : l.name }), st,
        h("button", { class: "link danger", text: "Remove", onclick: () => { P.loras = P.loras.filter((x) => x !== l); savePrefs(); drawLoras(); } }));
    }));
    const add = h("select", {}, h("option", { value: "", text: loras.length ? "Add a LoRA…" : "No LoRAs in models/loras" }),
      ...loras.filter((n) => !P.loras.some((l) => l.name === n)).map((n) => h("option", { value: n, text: n })));
    add.onchange = () => { if (add.value) { P.loras.push({ name: add.value, strength: 1.0, on: true }); savePrefs(); drawLoras(); } };
    box.append(h("div", { class: "field" }, add));
  };
  drawLoras();
  body.append(box);
}

async function loadModels() {
  try { SET.models = await api("GET", "/mmflow/api/models"); } catch (e) { SET.models = { error: e.message }; }
  if (SET.tab === "models" && SET.draw) SET.draw();
}

function setModels(body) {
  const list = h("div", { class: "models" });
  const tokenBox = h("div");
  SET.draw = () => {
    const m = SET.models;
    if (!m) { list.replaceChildren(h("p", { class: "hint", text: "Loading…" })); return; }
    if (m.error) { list.replaceChildren(h("p", { class: "err", text: m.error })); return; }
    const groups = m.groups.filter((g) => g.tab === "video");
    list.replaceChildren(...groups.map((g) => {
      const job = m.job && m.job.group === g.id ? m.job : null;
      let st, acts = [];
      if (g.state === "installed") st = h("span", { class: "st ok", text: "Installed · " + bytes(g.bytes) });
      else if (g.state === "downloading") st = h("span", { class: "st", text: job && job.total ? `File ${job.index} of ${job.count} · ${bytes(job.done)} of ${bytes(job.total)}` + (job.speed ? ` · ${bytes(job.speed)}/s` : "") : "Downloading…" });
      else if (g.state === "queued") st = h("span", { class: "st", text: "Queued" });
      else st = h("span", { class: "st", text: (g.state === "partly" ? "Partly there · " : "") + (g.unknownSize ? "size unknown" : bytes(g.missingBytes) + " to download") });
      if (g.error) st = h("span", { class: "st err", text: g.error });
      const act = (label, fn, danger) => h("button", { class: "plain small" + (danger ? " danger" : ""), text: label, onclick: fn });
      if (g.state === "downloading" || g.state === "queued") acts.push(act("Cancel", () => modelAction(g, "cancel")));
      else if (g.state !== "installed") acts.push(act("Download", () => modelAction(g, "download")));
      if (g.state === "installed" || g.state === "partly") acts.push(act("Delete", () => {
        if (confirm(`Delete ${g.name}'s files (${bytes(g.bytes - g.missingBytes)}) from the pod? This can't be undone; you can download it again.`)) modelAction(g, "delete");
      }, true));
      const pct = job && job.total ? Math.min(100, (job.done / job.total) * 100) : 0;
      return h("div", { class: "model" },
        h("div", { class: "grow" }, h("div", { class: "mname", text: g.name + (g.gated ? " 🔒" : "") }), g.about ? h("div", { class: "about", text: g.about }) : null,
          job ? h("div", { class: "bar2" }, h("i", { style: { width: pct + "%" } })) : null),
        st, ...acts);
    }));
    const t = m.token || {};
    const input = h("input", { type: "password", placeholder: "hf_…", autocomplete: "off", style: { flex: "1" } });
    const remember = h("input", { type: "checkbox", checked: true });
    tokenBox.replaceChildren(
      h("h4", { text: "Hugging Face token" }),
      h("p", { class: "help", text: t.from === "pod" ? "Set on the pod (HF_TOKEN)." : t.from ? `In use (${t.from})${t.user ? " · " + t.user : ""}. Gated models (🔒) need one.` : "Gated models (🔒) need a token from huggingface.co/settings/tokens." }),
      t.from === "pod" ? "" : h("div", { class: "line" }, input, h("label", { class: "hint" }, remember, " Remember"),
        h("button", { class: "plain small", text: "Use", onclick: async () => {
          try { SET.models = await api("POST", "/mmflow/api/models-token", { token: input.value.trim(), remember: remember.checked }); SET.draw(); toast("Token in use."); } catch (e) { toast(e.message, true); }
        } }),
        t.from ? h("button", { class: "plain small danger", text: "Forget", onclick: async () => {
          try { SET.models = await api("DELETE", "/mmflow/api/models-token"); SET.draw(); } catch (e) { toast(e.message, true); }
        } }) : ""));
    if (m.disk) list.append(h("p", { class: "hint", text: `Free on the pod: ${bytes(m.disk.free)} of ${bytes(m.disk.total)}` }));
  };
  body.append(h("p", { class: "help", text: "MiniMax H3 Vision's model downloader: the video models. New models show in the Model menu when they're in." }), list, tokenBox);
  SET.draw();
  loadModels();
  SET.timer = setInterval(() => { if (SET.models && (SET.models.job || (SET.models.queue || []).length)) loadModels(); }, 1500);
}

async function modelAction(g, action) {
  try {
    SET.models = { ...SET.models, ...(await api("POST", `/mmflow/api/models/${encodeURIComponent(g.id)}/${action}`, {})) };
    SET.draw();
    if (action === "delete") refreshVision();
  } catch (e) { toast(e.message, true); }
}

function setDrive2(body) {
  const draw = () => {
    const d = S.drive || {};
    body.replaceChildren();
    if (!d.on) {
      body.append(h("p", {}, "Google Drive isn't set up, so the prompt choices and subjects are saved on this pod only."),
        h("p", { class: "help", html: "gstudio uses the same Drive folder as MiniMax H3 Vision: set <code>GDRIVE_FOLDER</code> (the folder's link) and <code>GDRIVE_TOKEN</code> (what <code>rclone authorize \"drive\"</code> prints) on the pod, then restart it." }));
      return;
    }
    const state = d.problem ? "Can't be used" : { idle: "Saved", pulling: "Loading from Drive…", pushing: "Saving…", waiting: "Saving soon…", error: "Problem" }[d.state] || d.state;
    body.append(
      h("p", { class: "kv" }, "Folder: ", h("b", { text: "gstudio" }), " inside your GDRIVE_FOLDER (deleted pictures go to ", h("b", { text: "gstudio_trash" }), ")."),
      h("p", { class: "kv" }, "State: ", h("b", { text: state }), d.last ? ` · last in step ${ago(d.last)}` : ""),
      d.problem || d.error ? h("p", { class: "err", text: d.problem || d.error }) : "",
      !d.pulled && !d.problem ? h("p", { class: "help", text: "Nothing is sent to Drive until its copy has been loaded once, so nothing there is overwritten." }) : "",
      h("p", { class: "help", text: "library.json (the prompt choices), subjects.json and the subjects' pictures are saved there a few seconds after each change, and loaded when ComfyUI starts." }),
      h("button", { class: "plain", text: "Sync now", disabled: !!d.problem, onclick: async (e) => {
        e.target.disabled = true; e.target.textContent = "Syncing…";
        try { setDrive(await api("POST", "/gstudio/api/drive/sync", {})); toast("In step with Google Drive."); } catch (err) { toast(err.message, true); }
        draw();
      } }));
  };
  draw();
  SET.timer = setInterval(async () => { await refreshDrive(); if (SET.tab === "drive" && !body.querySelector("button:disabled")) draw(); }, 2000);
}

function setLibrary(body) {
  const nCh = S.lib.categories.reduce((n, c) => n + c.choices.length, 0);
  const nP = S.lib.categories.reduce((n, c) => n + c.choices.reduce((m, ch) => m + ch.parts.length, 0), 0);
  const file = h("input", { type: "file", accept: ".json,application/json", hidden: true, onchange: async () => {
    const f = file.files[0]; file.value = "";
    if (!f) return;
    try {
      const lib = JSON.parse(await f.text());
      if (!Array.isArray(lib.categories)) throw new Error("That file isn't a gstudio prompt library.");
      if (!confirm(`Replace the prompt choices with the ${lib.categories.length} categories in ${f.name}?`)) return;
      const r = await api("PUT", "/gstudio/api/library", { library: lib });
      S.lib = r.library; setDrive(r.drive); P.picks = {}; savePrefs(); renderCats(); rebuild(); closeModal(); toast("Library loaded.");
    } catch (e) { toast(e.message, true); }
  } });
  body.append(
    h("p", { class: "kv" }, h("b", { text: String(S.lib.categories.length) }), " categories · ", h("b", { text: String(nCh) }), " choices · ", h("b", { text: String(nP) }), " prompt parts"),
    h("p", { class: "help", text: "To change them, press Edit above the prompt choices: rename, delete and drag categories and choices, or click a choice to edit its prompt parts." }),
    h("div", { class: "line" },
      h("button", { class: "plain", text: "Download library (.json)", onclick: () => {
        const a = h("a", { href: URL.createObjectURL(new Blob([JSON.stringify(S.lib, null, 1)], { type: "application/json" })), download: "gstudio-library.json" });
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      } }),
      h("button", { class: "plain", text: "Load a library…", onclick: () => file.click() }), file),
    h("h4", { text: "Start again" }),
    h("div", { class: "line" }, h("button", { class: "plain danger", text: "Restore the starter library", onclick: async () => {
      if (!confirm("Replace all prompt choices with gstudio's starter library? Download yours first if you want to keep it.")) return;
      try {
        const r = await api("PUT", "/gstudio/api/library", { library: S.defaults });
        S.lib = r.library; setDrive(r.drive); P.picks = {}; savePrefs(); renderCats(); rebuild(); closeModal();
      } catch (e) { toast(e.message, true); }
    } })));
}

function setComfy(body) {
  body.append(
    h("p", { class: "help", text: "gstudio renders with MiniMax H3 Vision: its videos show in Vision's gallery too, and the other way round." }),
    h("div", { class: "line" },
      h("a", { href: "/mmflow/app", target: "_blank" }, h("button", { class: "plain", text: "Open MiniMax H3 Vision", tabindex: "-1" })),
      h("a", { href: "/", target: "_blank" }, h("button", { class: "plain", text: "Open ComfyUI", tabindex: "-1" }))),
    h("h4", { text: "Restart" }),
    h("p", { class: "help", text: "Restarts ComfyUI in place, for example after updating gstudio with git pull." }),
    h("button", { class: "plain danger", text: "Restart ComfyUI", onclick: async (e) => {
      const go = async (force) => api("POST", "/mmflow/api/restart", { force });
      try { await go(false); }
      catch (err) {
        let busy = null;
        try { busy = JSON.parse(err.message).busy; } catch { /* plain text */ }
        if (err.status !== 409) { toast(err.message, true); return; }
        if (!confirm(`${busy || "Some"} render(s) are running or queued. Restart anyway and stop them?`)) return;
        try { await go(true); } catch (err2) { toast(err2.message, true); return; }
      }
      e.target.disabled = true; e.target.textContent = "Restarting…";
      const wait = async () => { try { await fetch("/gstudio/api/drive", { cache: "no-store" }).then((r) => { if (!r.ok) throw 0; }); location.reload(); } catch { setTimeout(wait, 2000); } };
      setTimeout(wait, 4000);
    } }));
}

// ---------------------------------------------------------------- wiring
$("settingsBtn").onclick = () => openSettings();
$("editToggle").onclick = () => { S.editing = !S.editing; renderCats(); };
$("clearPicks").onclick = () => { P.picks = {}; savePrefs(); renderCats(); rebuild(); };
$("rollAll").onclick = () => {
  for (const cat of S.lib.categories) for (const pick of P.picks[cat.id] || []) {
    const ch = cat.choices.find((c) => c.id === pick.c);
    if (ch) pick.p = randomPart(ch, pick.p % ch.parts.length);
  }
  savePrefs(); renderCats(); rebuild();
};
$("rebuild").onclick = () => { P.edited = false; rebuild(); };
$("prompt").addEventListener("input", () => {
  P.prompt = $("prompt").value;
  P.edited = P.prompt.trim() !== "" && P.prompt !== build();
  savePrefs(); updatePromptNote();
});
$("go").onclick = generate;
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("modal").hidden) closeModal();
  else if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && $("modal").hidden) { e.preventDefault(); generate(); }
});

start();
