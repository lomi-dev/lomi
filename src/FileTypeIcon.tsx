import { useId, type SVGProps } from "react";
import { File, Image, type LucideProps } from "lucide-react";
import { fileBadge, type FileBadge } from "./file-badges";

export function Badge({
  badge,
  ...props
}: SVGProps<SVGSVGElement> & { badge: FileBadge }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      {badge.logo ? (
        <>
          {badge.ink && (
            <rect x="1" y="1" width="22" height="22" fill={badge.ink} />
          )}
          <path d={badge.logo} fill={badge.color} />
        </>
      ) : (
        <>
          <rect width="24" height="24" rx="5.6" fill={badge.color} />
          <text
            className="file-badge-text"
            x="12"
            y="17.6"
            textAnchor="middle"
            fontSize={badge.text!.length > 1 ? 15.2 : 17.6}
            fill={badge.ink}
          >
            {badge.text}
          </text>
        </>
      )}
    </svg>
  );
}

/** File icon with its extension's badge; the badge overhangs the box so names stay aligned. */
export default function FileTypeIcon({
  path,
  size,
  ...props
}: LucideProps & { path: string }) {
  const id = useId();
  const badge = fileBadge(path);
  if (!badge || badge === "image") {
    const Icon = badge ? Image : File;
    return <Icon size={size} aria-hidden="true" {...props} />;
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      {...props}
      className={`resource-icon ${props.className ?? ""}`}
    >
      <mask id={id} maskUnits="userSpaceOnUse" width="24" height="24">
        <rect width="24" height="24" fill="#fff" />
        <rect x="9.5" y="9.5" width="18" height="18" rx="4.5" fill="#000" />
      </mask>
      <g mask={`url(#${id})`}>
        <File size={24} />
      </g>
      <Badge badge={badge} x="11" y="11" width="15" height="15" />
    </svg>
  );
}
