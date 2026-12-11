import { focused, notify, run, setShared, shared, terminals } from "herdr";
import { BACK_KEY, remember } from "./history.js";

export function handleLink(click) {
  if (click.link.kind !== "url") return "pass";

  const match = /^herdr:\/\/agent\/((?:[A-Za-z0-9._-]+\/)?t[0-9a-z]+)$/.exec(click.link.url);
  if (!match) return "pass";

  const terminal = !match[1].includes("/") && click.source.machine
    ? `${click.source.machine}/${match[1]}`
    : match[1];
  if (!terminals().some((item) => item.address === terminal && item.state === "live" && item.status)) {
    notify({ title: "Agent not found", body: `Unknown terminal: ${terminal}`, level: "warning" });
  } else {
    // Remember where she was before the jump moves her: the tab bar's Back returns there.
    const history = shared(BACK_KEY), next = remember(history, focused() ?? click.source, terminal);
    if (next !== history) setShared(BACK_KEY, next);
    run("agent.focus", { terminal });
  }
  return "handled";
}
