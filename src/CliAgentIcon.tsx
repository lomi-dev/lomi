import type { CSSProperties } from "react";
import { monochromeClis, type CliAgent } from "./cli-agents";
import { Terminal } from "./icons";

const icons = import.meta.glob<string>("./cli-icons/*.svg", {
  eager: true,
  import: "default",
});

export function CliAgentIcon({
  cli,
  className = "",
}: {
  cli: CliAgent;
  className?: string;
}) {
  const src = icons[`./cli-icons/${cli}.svg`];
  return (
    <span className={`cli-agent-icon ${className}`} aria-hidden="true">
      {!src ? (
        <Terminal size={24} />
      ) : monochromeClis.includes(cli) ? (
        <span
          className="cli-agent-icon-mask"
          style={{ "--cli-agent-icon": `url("${src}")` } as CSSProperties}
        />
      ) : (
        <img src={src} alt="" width={24} height={24} />
      )}
    </span>
  );
}
