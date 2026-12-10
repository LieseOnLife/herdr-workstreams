import { notify, run, terminals } from "herdr";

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
    run("agent.focus", { terminal });
  }
  return "handled";
}
