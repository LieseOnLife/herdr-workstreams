// Based on Herdr's shipped menu. The terminal menu replaces, rather than extends, it.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, run, props, closeOverlay, openOverlay, theme, keys, terminals, spaces, panes, exec, shared, setShared } from "herdr";
import { menuItems } from "./items.js";

function place(s) {
  const tabs = new Set((s.tabs ?? []).map(c => c.id));
  return panes().find(p => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

async function checkout(folder, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on });
  const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on });
  if (top.code !== 0 || common.code !== 0) return null;
  return common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
}

function items(p, git) { return menuItems(p, git, terminals(), panes(), agents(), shared("workstreams.acks") ?? {}); }

function menuIcon(command, args) {
  const name = command === "workstreams.copy-link" ? "files" : command.endsWith(".close") ? "x" : command.endsWith(".rename") ? "square-pen" : command.endsWith(".new") ? "plus" : command === "worktree" ? "git-branch" : command === "app.help" ? "terminal" : command === "app.theme" ? "settings" : command === "pane.split" ? (args?.direction === "down" ? "panel-bottom" : "panel-right") : command === "pane.zoom" ? "square" : "terminal";
  return `mods/workspace-chrome/${name}.svg`;
}

function shortcut(name, args) {
  const value = args && Object.values(args)[0];
  const k = keys().find(b => b.section === "global" && (b.action === name || b.action === `${name}:${value}`));
  return k ? k.keys : "";
}

export default class Menu extends View {
  init(_props, cx) {
    this.at = 0;
    this.git = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    const p = props();
    this.list = items(p, this.git);
    const space = p?.tab === "space" && spaces().find(s => s.id === p.target?.id);
    const folder = space && place(space);
    if (folder) cx.spawn(async cx => {
      this.git = await checkout(folder, space.machine).catch(() => null);
      this.list = items(p, this.git);
      this.at = Math.min(this.at, this.list.length - 1);
      cx.notify();
    });
  }

  choose(it, cx) {
    if (!it) return;
    closeOverlay(props()?.overlay);
    if (it[1] === "worktree") openOverlay({ mod: "worktree", kind: "dialog", ...(it[2].action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }), props: it[2] });
    else if (it[1] === "workstreams.move-terminal") {
      setShared("workstreams.moveTerminal", it[2].terminal);
      run("workstreams.move-terminal");
    } else if (it[1] === "workstreams.copy-link") cx.write_to_clipboard(it[2].text);
    else if (it[1] === "workstreams.mark-done") {
      const pending = shared("workstreams.markDone");
      setShared("workstreams.markDone", [...(Array.isArray(pending) ? pending : []), { address: it[2].terminal, token: it[2].token }]);
      run("workstreams.mark-done");
    } else run(it[1], it[2]);
  }

  render(cx) {
    const t = theme();
    const list = this.list;
    return v_flex().id("menu").track_focus(this.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.choose(list[this.at], cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      .children(list.map((it, i) => v_flex()
        .when(i > 0 && (it[1].endsWith(".close") || it[1] === "app.help" || (it[1] === "app.theme" && list[i - 1][1] !== "app.theme")), el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(h_flex().id(`mi-${i}`).h(31).px(8).gap(9).rounded(7).items_center().justify_between().text_color(t.foreground)
          .when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).on_click((_e, cx) => this.choose(it, cx))
          .child(svg(menuIcon(it[1], it[2])).size(14).flex_none().text_color(t.muted))
          .child(div().flex_1().child(it[0]))
          .child(div().text_size(11).text_color(t.dim).child(shortcut(it[1], it[2]))))));
  }
}
