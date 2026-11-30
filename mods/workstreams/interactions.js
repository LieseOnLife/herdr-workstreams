import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { closeOverlay, exec, notify, openOverlay, pickFolder, readTextFile, run, setShared, shared, theme, writeTextFile } from "herdr";
import { editPrefix, editSpaces, parseNote } from "./registry.js";

const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
const revision = () => setShared("workstreams.registryRevision", (Number(shared("workstreams.registryRevision")) || 0) + 1);
const message = error => String(error?.message ?? error);

async function updateNote(path, change) {
  let before = await readTextFile(path);
  if (before === null) throw new Error(`Note not found: ${path}`);
  for (let attempt = 0; attempt < 2; attempt++) {
    const after = change(before);
    if (after === before) return;
    try {
      await writeTextFile(path, after, before);
      revision();
      return;
    } catch (error) {
      if (attempt) throw error;
      const latest = await readTextFile(path);
      if (latest === null || latest === before) throw error;
      before = latest;
    }
  }
}

async function notePaths(dirs) {
  if (!dirs.length) return [];
  const result = await exec("find", [...dirs, "-type", "f", "-name", "*.md", "-print0"], { timeout: 30000 });
  if (result.code !== 0) throw new Error((result.stderr || "Could not list notes").trim());
  return [...new Set(result.stdout.split("\0").filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

async function projectNotes(paths) {
  const projects = [], files = paths.slice();
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(6, files.length) }, async () => {
    while (index < files.length) {
      const path = files[index++];
      const note = parseNote(path, await readTextFile(path), true);
      if (note?.type === "project-index") projects.push(note);
    }
  }));
  return projects.sort((a, b) => a.file.localeCompare(b.file));
}

export async function createWorkstream(name, folder, project) {
  const note = project?.note;
  const prefix = project ? (note?.prefix || note?.file?.replace(EMOJI, "").trim() || project.name) : "";
  const fullName = prefix ? `${prefix}: ${name}` : name;
  if (note && !note.prefix) await updateNote(note.path, text => editSpaces(text, { add: fullName }));
  run("space.new", { name: fullName, folder });
}

export async function renameWorkstream(space, name, dirs) {
  if (name === space.name) return;
  const paths = await notePaths(dirs);
  run("space.rename", { id: space.id, name });
  for (const path of paths) await updateNote(path, text => parseNote(path, text)?.spaces.includes(space.name) ? editSpaces(text, { from: space.name, to: name }) : text);
}

export async function linkWorkstream(name, selected, dirs) {
  const paths = await notePaths(dirs);
  await updateNote(selected, text => editSpaces(text, { add: name }));
  for (const path of paths) if (path !== selected) await updateNote(path, text => parseNote(path, text)?.spaces.includes(name) ? editSpaces(text, { remove: name }) : text);
}

async function openNote(path, root, vault) {
  const base = root.replace(/\/+$/, "") + "/";
  if (!path.startsWith(base)) throw new Error("Note is outside the configured Obsidian vault");
  const file = path.slice(base.length).replace(/\.md$/i, "");
  const result = await exec("open", ["--", `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(file)}`]);
  if (result.code !== 0) throw new Error((result.stderr || "Couldn't open Obsidian").trim());
}

export class WorkstreamDialog {
  constructor(p, cx) {
    this.p = p;
    this.view = "menu";
    this.menu = p.menu;
    this.space = p.space;
    this.project = p.project;
    this.at = 0;
    this.busy = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (p.menu === "new-picker") this.pick("project", cx, p.preselect);
    else if (p.menu === "rename") this.prompt("rename", cx);
    else if (p.menu === "link") this.pick("note", cx);
    else if (p.menu === "new") this.prompt("new", cx);
    else if (p.menu === "prefix") this.pick("prefix", cx);
  }

  close() { closeOverlay(this.p.overlay); }

  menuItems() {
    if (this.menu === "tasks") return [{ label: "New workstream…", action: "choose-project" }];
    if (this.menu === "project") return [
      { label: "New workstream…", action: "new" },
      ...(this.project.note ? [{ label: "Open note", action: "open-project" }] : [{ label: "Link to Obsidian note…", action: "link-project" }]),
    ];
    return [
      { label: "Rename…", action: "rename" },
      { label: "Link to Obsidian note…", action: "link" },
      ...(this.p.note ? [{ label: "Open note", action: "open-space" }] : []),
      { label: "Close…", action: "close" },
    ];
  }

  inputFor(value, placeholder, cx) {
    this.input = InputState.new({ value, placeholder });
    if (value) this.input.set_selected_range({ start: 0, end: value.length });
    this.input.on("change", (_e, cx) => { this.at = 0; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.submit(cx));
    this.input.focus();
    cx.timer.after(100, () => this.input.focus());
  }

  prompt(kind, cx) {
    this.view = "prompt";
    this.promptKind = kind;
    this.inputFor(kind === "rename" ? this.space.name : "", "Workstream name", cx);
    cx.notify();
  }

  pick(kind, cx, preselect) {
    this.view = "picker";
    this.pickKind = kind;
    this.choices = null;
    this.at = 0;
    this.inputFor("", kind === "note" ? "Find a note…" : "Find a project…", cx);
    cx.spawn(async cx => {
      try {
        const paths = await notePaths(this.p.dirs);
        if (kind === "note") {
          this.choices = paths.map(path => {
            const dir = this.p.dirs.find(dir => path.startsWith(dir.replace(/\/+$/, "") + "/"));
            return { label: path.split("/").pop().replace(/\.md$/i, ""), detail: dir?.split("/").pop() ?? "Notes", path };
          });
        } else {
          const projects = await projectNotes(paths);
          this.choices = projects.map(note => ({ label: note.file, detail: "Project", note }));
          if (kind === "project") this.choices.unshift({ label: "No project (task)", detail: "Task", note: null });
          const index = this.choices.findIndex(choice => choice.note?.file === preselect);
          if (index >= 0) this.at = index;
        }
      } catch (error) {
        notify({ title: "Couldn't load notes", body: message(error), level: "error" });
        this.error = message(error);
        this.choices = [];
      }
      cx.notify();
    });
    cx.notify();
  }

  filtered() {
    const query = (this.input?.value() ?? "").trim().toLowerCase();
    return (this.choices ?? []).filter(choice => !query || `${choice.label} ${choice.detail}`.toLowerCase().includes(query));
  }

  choose(action, cx) {
    if (["choose-project", "new", "rename", "link", "link-project"].includes(action)) {
      const menu = { "choose-project": "new-picker", new: "new", rename: "rename", link: "link", "link-project": "prefix" }[action];
      this.close();
      openOverlay({ mod: "workstreams", kind: "dialog", width: 440, height: ["new", "rename"].includes(menu) ? 180 : 500, props: { ...this.p, overlay: undefined, menu } });
    }
    else if (action === "close") { this.close(); run("space.close", { id: this.space.id }); }
    else if (action === "open-project" || action === "open-space") {
      const path = action === "open-project" ? this.project.note.path : this.p.note.path;
      cx.spawn(async () => {
        try { await openNote(path, this.p.vaultRoot, this.p.vaultName); }
        catch (error) { notify({ title: "Couldn't open note", body: message(error), level: "error" }); }
      });
      this.close();
    }
  }

  submit(cx) {
    if (this.busy) return;
    if (this.view === "menu") return this.choose(this.menuItems()[this.at]?.action, cx);
    if (this.view === "picker") {
      const choice = this.filtered()[this.at];
      if (!choice) return;
      if (this.pickKind === "project") {
        const project = choice.note ? { name: choice.note.file, note: choice.note } : null;
        this.close();
        openOverlay({ mod: "workstreams", kind: "dialog", width: 440, height: 180, props: { ...this.p, overlay: undefined, menu: "new", project } });
        return;
      }
      const kind = this.pickKind;
      return this.perform(cx, () => kind === "prefix"
        ? updateNote(choice.note.path, text => editPrefix(text, this.project.name))
        : linkWorkstream(this.space.name, choice.path, this.p.dirs));
    }
    const name = this.input.value().trim();
    if (!name) return;
    if (this.promptKind === "rename") return this.perform(cx, () => renameWorkstream(this.space, name, this.p.dirs));
    this.perform(cx, async () => {
      const folder = await pickFolder({ prompt: "Start here" });
      if (!folder) return;
      await createWorkstream(name, folder, this.project);
    });
  }

  perform(cx, work) {
    this.busy = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const done = await work();
        if (done !== false) { this.close(); return; }
      } catch (error) { notify({ title: "Workstream update failed", body: message(error), level: "error" }); }
      this.busy = false;
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const list = this.view === "menu" ? this.menuItems() : this.view === "picker" ? this.filtered() : [];
    const title = this.view === "prompt" ? (this.promptKind === "rename" ? "Rename workstream" : "New workstream")
      : this.pickKind === "note" ? "Link to Obsidian note" : "Choose a project";
    const button = (id, label, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .bg(t.raised).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover)).on_click(action).child(label);
    const rows = list.map((row, i) =>
      h_flex().id(`workstreams-choice-${i}`).h(31).px(8).gap(8).items_center().rounded(7).cursor_pointer()
        .when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { this.at = i; this.submit(cx); })
        .child(div().flex_1().min_w(0).truncate().child(row.label))
        .when(Boolean(row.detail), el => el.child(div().text_size(11).text_color(t.dim).child(row.detail))));
    return v_flex().id("workstreams-dialog").track_focus(this.handle).w_full().when(this.view !== "menu", el => el.h_full()).min_h(0).p(this.view === "menu" ? 5 : 18).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { this.close(); cx.stop_propagation(); return; }
        if (e.key === "enter" && this.view === "menu") { this.submit(cx); cx.stop_propagation(); return; }
        if (this.view === "prompt" || !list.length) return;
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .when(this.view !== "menu", el => el.child(div().pb(10).text_size(15).font_semibold().child(title))
        .child(Input.new(this.input).h(36).px(10).rounded(9).border_1().border_color(t.input).bg(t.background).text_color(t.foreground)))
      .when(this.view === "picker" && this.choices === null, el => el.child(div().pt(10).text_color(t.dim).child("Loading notes…")))
      .when(Boolean(this.error), el => el.child(div().pt(10).text_color(t.blocked).child(this.error)))
      .when(this.view === "menu", el => el.children(rows))
      .when(this.view === "picker", el => el.child(v_flex().flex_1().min_h(0).max_h(380).overflow_y_scrollbar().mode("always").children(rows)))
      .when(this.view === "prompt", el => el.child(h_flex().pt(20).gap(8).justify_end()
        .child(button("workstreams-cancel", "Cancel", () => this.close()))
        .child(button("workstreams-save", this.busy ? "Working…" : "Continue", (_e, cx) => this.submit(cx)))));
  }
}
